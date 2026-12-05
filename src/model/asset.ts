import { existsSync, readFileSync } from "node:fs";
import { extname } from "node:path";
import type { ResolvedArchetype } from "../archetype/types.js";
import { parseResourceFile } from "../godot/resource-file.js";
import type { Variant } from "../godot/variant.js";
import { JournalWriter } from "../journal/journal.js";
import { toResPath } from "../project/files.js";
import { formatHunks, lineDiff, type Hunk } from "../resource/diff.js";
import { reimport, type ReimportResult } from "../resource/edit.js";
import { destMd5, meshNames, planImport, sceneNodePaths } from "../resource/import.js";
import type { ResourceOp } from "../resource/types.js";
import type { ModelContract } from "./contract.js";
import { ModelError, type Gltf } from "./gltf.js";
import { inspectModel, transformPoint, type ModelInfo } from "./inspect.js";
import { MODEL_RULES, type ModelFinding, type ModelSeverity } from "./rules.js";

/**
 * godot_asset: a .glb or .gltf as Godot will import it. Six rules on top of the model lint: the scale it ends up at
 * (a centimetre export is 100 times too big), the origin against the bottom centre, which way the front faces, whether
 * the import makes collision, LOD generation on heavy meshes, and draw calls (surfaces and duplicate materials).
 * `fixAsset` prefers the .import file (nodes/root_scale, meshes/generate_lods, generate/physics per node, every key
 * checked like godot_resource_edit checks it) and touches the model itself only to move the origin: it rewrites the
 * root translation in the glTF JSON and keeps the binary chunk byte for byte. A dry run unless `write`; a write is one
 * journal entry (godot_undo takes it back) and Godot reimports the asset.
 */

export const ASSET_RULES = ["asset/scale", "asset/pivot", "asset/forward-axis", "asset/no-collision", "asset/no-lod", "asset/draw-calls"] as const;
export type AssetRule = (typeof ASSET_RULES)[number];

export interface AssetFix {
  /** import: options in the .import; pivot: the root translation in the glTF JSON. */
  kind: "import" | "pivot";
  summary: string;
  ops?: ResourceOp[];
  /** pivot: what is added to the translation of every root node, in the file's units. */
  offset?: [number, number, number];
}

export interface AssetFinding extends ModelFinding {
  fix?: AssetFix;
  /** Why there is no fix, when one could be expected. */
  noFix?: string;
}

/** What the .import says about the scene import (defaults when there is none). */
export interface ImportState {
  file: string;
  exists: boolean;
  importer?: string;
  rootScale: number;
  generateLods: boolean;
  useNameSuffixes: boolean;
  /** Importer mesh names with generate/lods set to Disable. */
  lodsOff: string[];
  /** Node paths (PATH:...) with generate/physics on. */
  physics: string[];
}

export interface AssetCheck {
  file: string;
  res: string;
  info: Pick<ModelInfo, "triangles" | "nodes" | "materials" | "bounds" | "animations">;
  import: ImportState;
  /** Size in metres after the import's root scale. */
  size?: [number, number, number];
  surfaces: number;
  findings: AssetFinding[];
}

export interface AssetCheckOptions {
  archetype?: ResolvedArchetype;
  contract?: ModelContract;
  /** A mesh with more triangles than this should have LODs (default 5000). */
  lodTriangles?: number;
  /** More surfaces than this is a draw-call warning (default 32). */
  maxSurfaces?: number;
}

const r2 = (v: number) => Math.round(v * 100) / 100;
const m = (v: number) => (Math.abs(v) >= 10 ? Math.round(v).toString() : r2(v).toString());

function isRecord(v: Variant | undefined): v is { [key: string]: Variant } {
  return typeof v === "object" && v !== null && !Array.isArray(v) && !("$type" in v);
}

export function readImportState(full: string): ImportState {
  const file = `${full}.import`;
  const state: ImportState = { file, exists: false, rootScale: 1, generateLods: true, useNameSuffixes: true, lodsOff: [], physics: [] };
  if (!existsSync(file)) return state;
  state.exists = true;
  try {
    const sections = parseResourceFile(readFileSync(file, "utf8"));
    const remap = sections.find((s) => s.tag === "remap");
    const params = sections.find((s) => s.tag === "params")?.props ?? {};
    const importer = remap?.props["importer"];
    if (typeof importer === "string") state.importer = importer;
    const scale = params["nodes/root_scale"];
    if (typeof scale === "number" && scale > 0) state.rootScale = scale;
    if (params["meshes/generate_lods"] === false) state.generateLods = false;
    if (params["nodes/use_name_suffixes"] === false) state.useNameSuffixes = false;
    const subs = params["_subresources"];
    if (isRecord(subs)) {
      const meshes = subs["meshes"];
      if (isRecord(meshes)) for (const [name, o] of Object.entries(meshes)) if (isRecord(o) && o["generate/lods"] === 2) state.lodsOff.push(name);
      const nodes = subs["nodes"];
      if (isRecord(nodes)) for (const [name, o] of Object.entries(nodes)) if (isRecord(o) && o["generate/physics"] === true) state.physics.push(name);
    }
  } catch {
    // An .import Godotwright cannot read: the defaults hold.
  }
  return state;
}

/** The power of ten a ratio is close to (within a factor 2), or undefined when it is not near one other than 1. */
export function unitFactor(ratio: number): number | undefined {
  if (!(ratio > 0) || !Number.isFinite(ratio)) return undefined;
  const power = Math.pow(10, Math.round(Math.log10(ratio)));
  if (power === 1) return undefined;
  return Math.abs(Math.log10(ratio / power)) < Math.log10(2) ? power : undefined;
}

/** A root scale written the way it reads: 0.01, not 0.009999999. */
const scaleText = (v: number) => String(Number(v.toPrecision(6)));

const FRONT = /(?:^|[^a-z])(front|nose|head_?lights?|head_?lamps?|grill?e|wind_?(?:shield|screen)|hood|bonnet|bow|cockpit|muzzle|face)(?:$|[^a-z])/i;
const REAR = /(?:^|[^a-z])(rear|back|tail|tail_?lights?|exhaust|stern|trunk|boot|spoiler)(?:$|[^a-z])/i;
const COLLISION_SUFFIX = /[-_$](?:col|convcol|colonly|convcolonly|rigid)(?:$|[^a-z])/i;

/** The world-space centre of each node's own triangles. */
function nodeCentres(info: ModelInfo): Map<number, [number, number, number]> {
  const box = new Map<number, { min: number[]; max: number[] }>();
  for (const p of info.primitives) {
    const b = box.get(p.node) ?? { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
    for (let i = 0; i + 2 < p.positions.length; i += 3) {
      const w = transformPoint(p.world, p.positions[i]!, p.positions[i + 1]!, p.positions[i + 2]!);
      for (let a = 0; a < 3; a++) {
        b.min[a] = Math.min(b.min[a]!, w[a]!);
        b.max[a] = Math.max(b.max[a]!, w[a]!);
      }
    }
    box.set(p.node, b);
  }
  const out = new Map<number, [number, number, number]>();
  for (const [node, b] of box) if (Number.isFinite(b.min[0])) out.set(node, [(b.min[0]! + b.max[0]!) / 2, (b.min[1]! + b.max[1]!) / 2, (b.min[2]! + b.max[2]!) / 2]);
  return out;
}

const mean = (list: [number, number, number][], axis: number) => list.reduce((s, p) => s + p[axis]!, 0) / list.length;

/** Checks a .glb or .gltf as Godot imports it. */
export function checkAsset(root: string, full: string, options: AssetCheckOptions = {}): AssetCheck {
  const ext = extname(full).toLowerCase();
  if (ext !== ".glb" && ext !== ".gltf") throw new ModelError(`${full}: godot_asset checks .glb and .gltf files`);
  const info = inspectModel(full);
  const json = loadJson(full);
  const state = readImportState(full);
  const res = toResPath(root, full);
  const findings: AssetFinding[] = [];
  const add = (rule: AssetRule, message: string, extra: Partial<AssetFinding> = {}, severity?: ModelSeverity) => {
    const def = MODEL_RULES[rule]!;
    findings.push({ rule, category: def.category, severity: severity ?? def.severity, file: res, message, ...extra });
  };
  const surfaces = info.primitives.filter((p) => p.mode >= 4 && p.triangles > 0).length;
  const bounds = info.bounds;
  const k = state.rootScale;
  const size = bounds ? ([bounds.size[0] * k, bounds.size[1] * k, bounds.size[2] * k] as [number, number, number]) : undefined;
  const sheet = options.archetype?.sheet === true;
  const notImported = "not imported yet (no .import file): import it once (godot_check, or open the editor), then fix";

  // Scale: against the archetype, the contract, or (without either) what a game asset can plausibly be.
  if (size) {
    const largest = Math.max(...size);
    let typical: number | undefined;
    let reference = "";
    const s = options.archetype?.scale;
    if (s) {
      const ranges = [s.length, s.width, s.height].filter((r): r is [number, number] => Array.isArray(r));
      if (ranges.length) {
        const lo = Math.max(...ranges.map((r) => r[0]));
        const hi = Math.max(...ranges.map((r) => r[1]));
        if (largest > 3 * hi || largest < lo / 3) {
          typical = (lo + hi) / 2;
          reference = `a ${options.archetype!.name} is about ${m(lo)} to ${m(hi)} m`;
        }
      }
    } else if (options.contract?.size) {
      const want = Math.max(...(["x", "y", "z"] as const).map((a) => options.contract!.size?.[a]?.value ?? 0));
      if (want > 0 && (largest > 3 * want || largest < want / 3)) {
        typical = want;
        reference = `the contract says ${m(want)} m`;
      }
    } else if (largest > 500) {
      typical = largest / 100 >= 0.05 && largest / 100 <= 200 ? largest / 100 : undefined;
      reference = "no game object this size is usual (a terrain or a whole level aside)";
      if (!typical) add("asset/scale", `The largest dimension is ${m(largest)} m: ${reference}. Check the export unit.`, { noFix: "no clear unit factor" });
    } else if (largest > 0 && largest < 0.005) {
      typical = largest * 100;
      reference = "smaller than 5 mm, so it is likely exported in a unit 100 times too large (metres read as centimetres)";
    }
    if (typical) {
      const factor = unitFactor(largest / typical);
      const unit = factor === 100 ? " (centimetres exported as metres)" : factor === 1000 ? " (millimetres exported as metres)" : "";
      const message = `The largest dimension is ${m(largest)} m after import${k !== 1 ? ` (root scale ${scaleText(k)})` : ""}, but ${reference}${factor ? `: ${factor >= 1 ? factor : `1/${Math.round(1 / factor)}`} times off${unit}` : ""}.`;
      if (factor) {
        const next = scaleText(k / factor);
        add("asset/scale", message, state.exists ? { fix: { kind: "import", summary: `set nodes/root_scale ${scaleText(k)} -> ${next}`, ops: [{ op: "set", key: "nodes/root_scale", value: next }] } } : { noFix: notImported });
      } else add("asset/scale", message, { noFix: "the size is off, but not by a power of ten: rescale the model where it was made" });
    }
  }

  // Pivot: the origin against the bottom centre of the bounding box.
  if (bounds && size && !sheet && info.triangles > 0) {
    const c: [number, number, number] = [(bounds.min[0] + bounds.max[0]) / 2, bounds.min[1], (bounds.min[2] + bounds.max[2]) / 2];
    const across = Math.max(bounds.size[0], bounds.size[2]);
    const largest = Math.max(...bounds.size);
    const side = Math.hypot(c[0], c[2]);
    const up = Math.abs(c[1]);
    if ((side > 0.25 * across || up > 0.25 * Math.max(bounds.size[1], 0.1 * largest)) && Math.max(side, up) * k > 0.05) {
      const where = [side > 0.25 * across ? `${m(side * k)} m beside` : "", up > 0.25 * Math.max(bounds.size[1], 0.1 * largest) ? `${m(up * k)} m ${c[1] > 0 ? "below" : "above"}` : ""].filter(Boolean).join(" and ");
      const message = `The origin is ${where} the bottom centre of the model, so it stands, turns and scales about a point off the model.`;
      const why = pivotBlocked(json);
      add("asset/pivot", message, why ? { noFix: why } : { fix: { kind: "pivot", summary: `move the origin to the bottom centre (root translation + (${c.map((v) => m(-v * k)).join(", ")}) m)`, offset: [-c[0], -c[1], -c[2]] } });
    }
  }

  // Forward axis: from parts named front or rear. Information only.
  if (bounds && !sheet) {
    const centres = nodeCentres(info);
    const at = (re: RegExp) => info.nodes.filter((n) => re.test(n.name)).map((n) => centres.get(n.index) ?? n.origin);
    const front = at(FRONT);
    const rear = at(REAR);
    if (front.length || rear.length) {
      const mid = [(bounds.min[0] + bounds.max[0]) / 2, 0, (bounds.min[2] + bounds.max[2]) / 2];
      const fx = front.length ? mean(front, 0) : mid[0]!;
      const fz = front.length ? mean(front, 2) : mid[2]!;
      const dx = fx - (rear.length ? mean(rear, 0) : mid[0]!);
      const dz = fz - (rear.length ? mean(rear, 2) : mid[2]!);
      const names = info.nodes.filter((n) => FRONT.test(n.name) || REAR.test(n.name)).slice(0, 3).map((n) => n.name).join(", ");
      if (Math.abs(dz) >= Math.abs(dx) && Math.abs(dz) > 1e-6) {
        if (dz > 0) add("asset/forward-axis", `The front faces +Z (from ${names}): glTF's convention and Vector3.MODEL_FRONT. Node3D.look_at() and movement along -basis.z treat -Z as forward: call look_at(target, Vector3.UP, true) (use_model_front), or turn the model 180 degrees about Y in the scene that instances it.`);
        else add("asset/forward-axis", `The front faces -Z (from ${names}): Godot's forward for look_at() and -basis.z, but glTF and Vector3.MODEL_FRONT say +Z, so archetype checks and other tools read it backwards. Keep it if your code moves along -basis.z.`);
      } else if (Math.abs(dx) > 1e-6) add("asset/forward-axis", `The front faces ${dx > 0 ? "+X" : "-X"} (from ${names}): sideways for Godot (-Z) and glTF (+Z). Turn it 90 degrees about Y where it was made.`);
    }
  }

  // Collision: a -col/-colonly name or generate/physics in the import.
  const skinned = (json.skins?.length ?? 0) > 0;
  if (info.triangles > 0 && !skinned && !sheet) {
    const named = info.nodes.some((n) => COLLISION_SUFFIX.test(n.name)) && state.useNameSuffixes;
    if (!named && !state.physics.length) {
      const meshNodes = new Set(info.nodes.filter((n) => n.mesh !== undefined).map((n) => n.index));
      const paths = sceneNodePaths(json).filter((p) => meshNodes.has(p.index)).slice(0, 16);
      const ops: ResourceOp[] = paths.map((p) => ({ op: "set", key: "generate/physics", value: "true", sub: `nodes/${p.path}` }));
      const message = `Nothing in it makes collision on import: no node named with -col or -colonly${state.useNameSuffixes ? "" : " (and nodes/use_name_suffixes is off, so such names would not count)"}, and generate/physics is off for every mesh. A player walks through it unless a scene adds a body.`;
      if (!paths.length) add("asset/no-collision", message, { noFix: "no mesh node to give a body" });
      else add("asset/no-collision", message, state.exists ? { fix: { kind: "import", summary: `turn on generate/physics for ${paths.length} mesh node${paths.length === 1 ? "" : "s"} (each becomes a StaticBody3D with the mesh under it: node paths change)`, ops } } : { noFix: notImported });
    }
  }

  // LODs: a heavy mesh while LOD generation is off.
  const limit = options.lodTriangles ?? 5000;
  if (state.exists && !json.extensionsUsed?.includes("MSFT_lod")) {
    const perMesh = new Map<number, number>();
    for (const n of info.nodes) {
      const mesh = json.nodes?.[n.index]?.mesh;
      if (typeof mesh === "number") perMesh.set(mesh, Math.max(perMesh.get(mesh) ?? 0, n.triangles));
    }
    const names = meshNames(full, json);
    const heavy = [...perMesh].filter(([, t]) => t > limit);
    if (heavy.length && !state.generateLods) {
      add("asset/no-lod", `meshes/generate_lods is off, and ${heavy.length} mesh${heavy.length === 1 ? " has" : "es have"} more than ${limit.toLocaleString("en-US")} triangles (the largest ${Math.max(...heavy.map(([, t]) => t)).toLocaleString("en-US")}): every copy draws all of them, however far away.`, {
        fix: { kind: "import", summary: "set meshes/generate_lods true", ops: [{ op: "set", key: "meshes/generate_lods", value: "true" }] },
      });
    } else if (heavy.length && names) {
      const off = heavy.map(([i]) => names[i]).filter((n): n is string => n !== undefined && state.lodsOff.includes(n));
      if (off.length) {
        add("asset/no-lod", `LOD generation is set to Disable for ${off.join(", ")}, each over ${limit.toLocaleString("en-US")} triangles.`, {
          fix: { kind: "import", summary: `set generate/lods Enable for ${off.join(", ")}`, ops: off.map((name) => ({ op: "set", key: "generate/lods", value: "Enable", sub: `meshes/${name}` })) },
        });
      }
    }
  }

  // Draw calls: surfaces per instance, and materials that are the same under different names.
  const maxSurfaces = options.maxSurfaces ?? 32;
  if (surfaces > maxSurfaces) add("asset/draw-calls", `${surfaces} surfaces: every instance costs ${surfaces} draw calls (or more with shadows). Merge meshes that share a material, and materials that share a texture atlas.`);
  const groups = new Map<string, string[]>();
  for (const [i, mat] of (json.materials ?? []).entries()) {
    const { name: _name, ...rest } = mat;
    const key = JSON.stringify(rest);
    groups.set(key, [...(groups.get(key) ?? []), mat.name || `material ${i}`]);
  }
  const same = [...groups.values()].filter((g) => g.length > 1);
  if (same.length) add("asset/draw-calls", `Materials that are the same under different names: ${same.slice(0, 3).map((g) => g.slice(0, 4).join(" = ")).join("; ")}. Use one material for each group, so their meshes can share a draw call.`, {}, "info");

  return { file: full, res, info: { triangles: info.triangles, nodes: info.nodes, materials: info.materials, bounds: info.bounds, animations: info.animations }, import: state, ...(size ? { size } : {}), surfaces, findings };
}

function loadJson(full: string): Gltf {
  return parseGltfBytes(full, readFileSync(full)).json;
}

/** Why the root translation cannot move the origin: an animation drives it, or a skinned mesh ignores it. */
function pivotBlocked(json: Gltf): string | undefined {
  const roots = rootNodes(json);
  for (const a of json.animations ?? []) for (const c of a.channels ?? []) if (c.target?.node !== undefined && roots.includes(c.target.node) && c.target.path === "translation") return "an animation moves a root node, so its translation is not where the origin can be moved";
  if (roots.some((r) => json.nodes?.[r]?.skin !== undefined)) return "a skinned mesh is a root node, and glTF ignores a skinned mesh's own transform";
  return undefined;
}

function rootNodes(json: Gltf): number[] {
  const out = new Set<number>();
  for (const s of json.scenes ?? []) for (const n of s.nodes ?? []) out.add(n);
  return [...out];
}

const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;

/** The JSON of a .glb or .gltf, and where it sits, so it can be written back around the same binary chunk. */
function parseGltfBytes(file: string, data: Buffer): { json: Gltf; glb: boolean; jsonStart: number; jsonEnd: number } {
  if (data.length >= 12 && data.readUInt32LE(0) === GLB_MAGIC) {
    const length = Math.min(data.readUInt32LE(8), data.length);
    for (let pos = 12; pos + 8 <= length; ) {
      const size = data.readUInt32LE(pos);
      const type = data.readUInt32LE(pos + 4);
      const end = pos + 8 + size + ((4 - (size % 4)) % 4);
      if (type === CHUNK_JSON) return { json: JSON.parse(data.subarray(pos + 8, pos + 8 + size).toString("utf8")) as Gltf, glb: true, jsonStart: pos, jsonEnd: Math.min(end, length) };
      pos = end;
    }
    throw new ModelError(`${file}: GLB has no JSON chunk`);
  }
  return { json: JSON.parse(data.toString("utf8")) as Gltf, glb: false, jsonStart: 0, jsonEnd: data.length };
}

/**
 * Adds `offset` to the translation of every root node of a .glb or .gltf (a matrix gets it in its last column), and
 * returns the new file. In a .glb only the JSON chunk changes: every other chunk, the binary one included, is copied
 * byte for byte, and the lengths in the header follow the new JSON.
 */
export function shiftRoots(file: string, data: Buffer, offset: [number, number, number]): Buffer {
  const parsed = parseGltfBytes(file, data);
  const json = parsed.json;
  const why = pivotBlocked(json);
  if (why) throw new ModelError(`${file}: ${why}`);
  for (const index of rootNodes(json)) {
    const node = json.nodes?.[index];
    if (!node) continue;
    if (Array.isArray(node.matrix) && node.matrix.length === 16) {
      for (let a = 0; a < 3; a++) node.matrix[12 + a] = clean(node.matrix[12 + a]! + offset[a]!);
    } else {
      const t = Array.isArray(node.translation) && node.translation.length === 3 ? node.translation : [0, 0, 0];
      node.translation = t.map((v, a) => clean(v + offset[a]!));
    }
  }
  if (!parsed.glb) {
    const text = data.toString("utf8");
    const indent = /^\{\s*\n(\s+)"/.exec(text)?.[1];
    return Buffer.from(`${JSON.stringify(json, null, indent ?? undefined)}${text.endsWith("\n") ? "\n" : ""}`, "utf8");
  }
  let body = Buffer.from(JSON.stringify(json), "utf8");
  if (body.length % 4) body = Buffer.concat([body, Buffer.alloc(4 - (body.length % 4), 0x20)]);
  const chunkHeader = Buffer.alloc(8);
  chunkHeader.writeUInt32LE(body.length, 0);
  chunkHeader.writeUInt32LE(CHUNK_JSON, 4);
  const before = data.subarray(12, parsed.jsonStart);
  const after = data.subarray(parsed.jsonEnd, Math.min(data.readUInt32LE(8), data.length));
  const header = Buffer.from(data.subarray(0, 12));
  const total = 12 + before.length + 8 + body.length + after.length;
  header.writeUInt32LE(total, 8);
  return Buffer.concat([header, before, chunkHeader, body, after]);
}

/** Rounds away float noise (0.30000000000000004), keeping 9 significant digits. */
const clean = (v: number) => (Math.abs(v) < 1e-12 ? 0 : Number(v.toPrecision(9)));

export interface AssetFixOptions extends AssetCheckOptions {
  write?: boolean;
  /** Fix only these rules; default every error and warning that has a fix (info fixes, such as collision, only when named). */
  rules?: string[];
  godot?: string;
  /** Reimport after writing (default true). */
  reimport?: boolean;
  timeoutMs?: number;
}

export interface AssetFixResult {
  check: AssetCheck;
  fixed: AssetFinding[];
  skipped: { finding: AssetFinding; why: string }[];
  /** The .import diff. */
  importHunks: Hunk[];
  importFile?: string;
  pivot?: { offset: [number, number, number]; bytes: [number, number] };
  warnings: string[];
  written: boolean;
  journal?: number;
  reimport?: ReimportResult;
}

/** Plans (and with `write` applies) the fixes of a check. */
export async function fixAsset(root: string, full: string, options: AssetFixOptions = {}): Promise<AssetFixResult> {
  const check = checkAsset(root, full, options);
  const unknown = (options.rules ?? []).filter((r) => !(ASSET_RULES as readonly string[]).includes(r));
  if (unknown.length) throw new ModelError(`unknown rule ${unknown.join(", ")}; godot_asset fixes ${ASSET_RULES.join(", ")}`);
  const wanted = (f: AssetFinding) => (options.rules?.length ? options.rules.includes(f.rule) : f.severity !== "info");
  const fixed: AssetFinding[] = [];
  const skipped: { finding: AssetFinding; why: string }[] = [];
  for (const f of check.findings) {
    if (!wanted(f)) continue;
    if (f.fix) fixed.push(f);
    else skipped.push({ finding: f, why: f.noFix ?? "no automatic fix: see the rule's advice" });
  }
  const ops = fixed.flatMap((f) => (f.fix?.kind === "import" ? (f.fix.ops ?? []) : []));
  const pivot = fixed.find((f) => f.fix?.kind === "pivot")?.fix?.offset;
  const result: AssetFixResult = { check, fixed, skipped, importHunks: [], warnings: [], written: false };
  let importText: string | undefined;
  let importOriginal = "";
  let expect: Parameters<typeof reimport>[2] = [];
  if (ops.length) {
    importOriginal = readFileSync(check.import.file, "utf8");
    const plan = planImport(root, `${check.res}.import`, full, importOriginal, ops);
    importText = plan.text;
    expect = plan.expect;
    result.warnings.push(...plan.warnings);
    const eol = importOriginal.includes("\r\n") ? "\r\n" : "\n";
    result.importHunks = lineDiff(importOriginal.split(eol), importText.split(eol));
    result.importFile = `${check.res}.import`;
  }
  let model: Buffer | undefined;
  if (pivot) {
    const before = readFileSync(full);
    model = shiftRoots(full, before, pivot);
    result.pivot = { offset: pivot, bytes: [before.length, model.length] };
    result.warnings.push("the model's origin moves: places that put this model by its old origin (scenes, scripts, animations of its parent) shift by the same amount");
  }
  if (!options.write || (!importText && !model)) return result;

  const summary = fixed.map((f) => f.fix!.summary).join("; ");
  const journal = new JournalWriter(root, "asset fix", `${check.res}: ${summary}`, `the imported ${check.res} stays as last imported until Godot imports it again (godot_check, or the editor)`);
  const before = check.import.exists ? destMd5(root, importOriginal || readFileSync(check.import.file, "utf8")) : undefined;
  if (importText !== undefined) journal.write(check.import.file, importText);
  if (model) journal.write(full, model);
  if (check.import.exists && options.reimport !== false) {
    result.reimport = await reimport(root, check.import.file, expect, { ...(options.godot ? { godot: options.godot } : {}), ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}) }, before);
  }
  // Committed after the import, as godot_resource_edit does: Godot rewrites the .import, and undo compares with that.
  const id = journal.commit();
  result.written = true;
  if (id) result.journal = id;
  result.warnings.push("an editor open on this project shows the old import until it reimports (or restarts)");
  return result;
}

function findingLines(f: AssetFinding): string[] {
  const out = [`  ${f.severity} [${f.rule}] ${f.message}`];
  if (f.fix) out.push(`    fix: ${f.fix.summary}`);
  else if (f.noFix && f.severity !== "info") out.push(`    no automatic fix: ${f.noFix}`);
  return out;
}

export function formatAssetCheck(c: AssetCheck): string {
  const out: string[] = [];
  const size = c.size ? `${c.size.map(m).join(" x ")} m` : "no geometry";
  out.push(`${c.res}: ${c.info.triangles.toLocaleString("en-US")} triangles, ${c.surfaces} surface${c.surfaces === 1 ? "" : "s"}, ${c.info.materials.length} material${c.info.materials.length === 1 ? "" : "s"}, ${size}${c.import.rootScale !== 1 ? ` (root scale ${scaleText(c.import.rootScale)})` : ""}; ${c.import.exists ? `imported${c.import.importer && c.import.importer !== "scene" ? ` as ${c.import.importer}` : ""}` : "not imported yet"}`);
  if (!c.findings.length) out.push("  no asset problems found.");
  for (const f of c.findings) out.push(...findingLines(f));
  const fixable = c.findings.filter((f) => f.fix && f.severity !== "info").length;
  const infoFix = c.findings.filter((f) => f.fix && f.severity === "info").map((f) => f.rule);
  if (fixable || infoFix.length) out.push(`Next: godot_asset op fix shows the changes (dry run)${infoFix.length ? `; name ${[...new Set(infoFix)].join(", ")} in rules to include ${infoFix.length === 1 ? "that one" : "those"}` : ""}; write applies them and godot_undo takes them back.`);
  return `${out.join("\n")}\n`;
}

export function formatAssetFix(r: AssetFixResult): string {
  const out: string[] = [];
  if (!r.fixed.length) out.push(`${r.check.res}: nothing to fix${r.skipped.length ? "" : " (godot_asset op check lists the findings)"}.`);
  else out.push(`${r.check.res}: ${r.fixed.map((f) => f.fix!.summary).join("; ")} (${r.written ? `written${r.journal ? `, journal #${r.journal}: godot_undo reverts it` : ""}` : "dry run: add write to apply"})`);
  if (r.importFile && r.importHunks.length) out.push(r.importFile, ...formatHunks(r.importHunks));
  if (r.pivot) out.push(`${r.check.res}: root translation + (${r.pivot.offset.map((v) => m(v)).join(", ")}) in the file's units; JSON chunk rewritten, binary chunk kept (${r.pivot.bytes[0]} -> ${r.pivot.bytes[1]} bytes)`);
  for (const s of r.skipped) out.push(`skipped [${s.finding.rule}]: ${s.why}`);
  for (const w of r.warnings) out.push(`warning: ${w}`);
  if (r.reimport) out.push(`reimport ${r.reimport.status}: ${r.reimport.message}`, ...r.reimport.errors.slice(0, 5).map((e) => `  error: ${e}`));
  else if (r.written) out.push("not reimported: Godot imports it when the editor or godot_check runs next");
  return `${out.join("\n")}\n`;
}
