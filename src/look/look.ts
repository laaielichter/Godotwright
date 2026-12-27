import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { chooseArchetype } from "../archetype/check.js";
import { findGodot, runGodot } from "../check/godot.js";
import { fitRunners } from "../check/runner-file.js";
import { parseGodotLog, type Diagnostic } from "../check/log.js";
import { IGNORE_WARNINGS } from "../check/script-warnings.js";
import { writeCommonScript } from "../common/scripts.js";
import { parseProjectSettings } from "../godot/project-settings.js";
import { liveCall } from "../live/client.js";
import { fromResPath } from "../project/files.js";
import { assertWritable, ProtectedPathError } from "../project/protect.js";
import { resolveScenePath } from "../project/scene-path.js";
import { projectRootOf } from "../scan/scan.js";
import { decodePng, encodePng, type RgbaImage } from "../screenshot/png.js";
import { baselineKey, screen } from "../screenshot/screenshot.js";
import { gameRequest } from "../session/session.js";
import { annotate, MARK_COLORS, type Mark } from "./annotate.js";
import { deltaE, lookFrame } from "./metrics.js";
import { contrastAgainstRing, lumaStats, meanLab, type Lab } from "./palette.js";
import { checkClaims, judge, score, type EnvironmentFacts, type LightFacts, type LookReport, type NodeLook, type Verdict } from "./verdicts.js";

/**
 * godot_look: renders a scene (or the running session or live game) through the passes of data/common/look.gd and
 * judges what it sees: exposure, objects hidden behind others, objects that blend in, wrong sizes, floating objects
 * and missing contact shadows, texel density and colour drift against a baseline. Gives a score from 0 to 100, an
 * annotated picture and checked claims.
 */

export class LookError extends Error {}

export type LookTarget = "scene" | "session" | "live";

export interface LookOptions {
  godot?: string;
  /** scene (default): render the scene once; session: the running godot_session (started with render); live: the game run with F5. */
  target?: LookTarget;
  scene?: string;
  width?: number;
  height?: number;
  /** Frames to run before the passes (default 10). */
  frames?: number;
  /** Only objects whose name or path matches one of these globs (default: the biggest on screen). */
  nodes?: string[];
  maxNodes?: number;
  expect?: string[];
  /** compat (default, also software GL) or project (the project's renderer, for SSAO, SDFGI and the real tonemap). */
  renderer?: "compat" | "project";
  /** Write the colours of this frame as the palette baseline (.godotwright/look/). */
  updateBaseline?: boolean;
  /** Skip the second render without shadows. */
  shadows?: boolean;
  /** Live: which game, by process id, when several run. */
  instance?: number;
  timeoutMs?: number;
}

/** What look.gd reports before the pixel work. */
export interface RawLook {
  ok: boolean;
  error?: string;
  width: number;
  height: number;
  renderer: string;
  adapter?: string;
  mode: "3d" | "2d";
  images: { beauty?: string; id?: string; silhouettes?: { file: string; nodes: number[] }[]; noshadow?: string };
  environment?: EnvironmentFacts;
  lights?: LightFacts[];
  nodes: RawNode[];
}

export interface RawNode {
  path: string;
  name: string;
  class: string;
  id: [number, number, number];
  box?: { x: number; y: number; z: number; w: number; h: number; d: number };
  screen: number[];
  cast_shadow?: boolean;
  below?: { node: string; gap: number };
  band?: number[];
  albedo?: string;
  texture?: [number, number];
  area?: number;
}

const MARK = "GODOTWRIGHT_LOOK";
const LEVEL = [0, 128, 255];

/** The ID colour codes of look.gd (r + 3g + 9b over 0, 128, 255) to object numbers; grey (13) is "something else". */
const CODE_INDEX: Map<number, number> = (() => {
  const out = new Map<number, number>();
  let n = 0;
  for (let code = 1; code < 27; code++) {
    if (code === 13) continue;
    out.set(code, n++);
  }
  return out;
})();
export const OTHER = -2;
export const BACKGROUND = -1;
export const UNKNOWN = -3;

/** The object number a pixel of an ID picture belongs to: 0.., OTHER, BACKGROUND, or UNKNOWN (a blend at an edge). */
export function idOf(r: number, g: number, b: number): number {
  const q = (v: number) => (v < 64 ? 0 : v < 192 ? 1 : 2);
  const qr = q(r), qg = q(g), qb = q(b);
  if (Math.abs(r - LEVEL[qr]!) > 40 || Math.abs(g - LEVEL[qg]!) > 40 || Math.abs(b - LEVEL[qb]!) > 40) return UNKNOWN;
  const code = qr + 3 * qg + 9 * qb;
  if (code === 0) return BACKGROUND;
  if (code === 13) return OTHER;
  return CODE_INDEX.get(code) ?? UNKNOWN;
}

/** The ID of every pixel. */
export function idMap(img: RgbaImage): Int8Array {
  const out = new Int8Array(img.width * img.height);
  for (let i = 0; i < out.length; i++) out[i] = idOf(img.rgba[i * 4]!, img.rgba[i * 4 + 1]!, img.rgba[i * 4 + 2]!);
  return out;
}

/** The SceneTree script of a one-shot look: load the scene, settle, run the passes, print the report. */
export function lookScript(o: { scene: string; frames: number; options: Record<string, unknown> }): string {
  return `extends SceneTree
# Written by godotwright look; removed after the run.
${IGNORE_WARNINGS}

const LookPasses := preload("res://.godot/godotwright/look.gd")
const FRAMES := ${o.frames}

var _frame := 0
var _content: Node
var _started := false


func _initialize() -> void:
	seed(1)
	node_added.connect(_fix_seed)
	var packed := load(${JSON.stringify(o.scene)}) as PackedScene
	_content = packed.instantiate() if packed != null else null
	if _content == null:
		printerr("${MARK}_FAILED could not load ${o.scene}")
		quit(1)
		return
	root.add_child(_content)
	current_scene = _content
	process_frame.connect(_tick)


func _fix_seed(node: Node) -> void:
	if node is GPUParticles2D or node is GPUParticles3D or node is CPUParticles2D or node is CPUParticles3D:
		if not node.get("use_fixed_seed"):
			node.set("use_fixed_seed", true)
			node.set("seed", 1)


func _tick() -> void:
	_frame += 1
	if _frame < FRAMES or _started:
		return
	_started = true
	var report: Dictionary = await LookPasses.new().run(self, _content, ${JSON.stringify(o.options)})
	print("${MARK} ", JSON.stringify(report))
	quit()
`;
}

/** Runs the passes and judges the frame. */
export async function look(path: string, options: LookOptions = {}): Promise<LookReport & { diagnostics: Diagnostic[] }> {
  const root = projectRootOf(path);
  const target = options.target ?? "scene";
  const out = join(root, ".godot", "godotwright", "look");
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const passOptions = { out, max_nodes: options.maxNodes ?? 24, nodes: options.nodes ?? [], shadows: options.shadows !== false };
  let raw: RawLook;
  let scene = "";
  let diagnostics: Diagnostic[] = [];
  if (target === "session") {
    const { reply, diagnostics: d, info } = await gameRequest(root, "look", { options: passOptions }, options.timeoutMs ?? 120_000);
    if (!reply["ok"]) throw new LookError(String(reply["error"] ?? "the session refused the look"));
    raw = reply as unknown as RawLook;
    diagnostics = d;
    scene = info.scene;
  } else if (target === "live") {
    const { result, game } = await liveCall(root, "look", { options: passOptions }, { timeoutMs: options.timeoutMs ?? 60_000, ...(options.instance ? { instance: options.instance } : {}) });
    raw = result as RawLook;
    if (!raw.ok) throw new LookError(String(raw.error ?? "the game refused the look"));
    scene = game.scene ?? "";
  } else {
    const r = await renderOnce(root, options, passOptions);
    raw = r.raw;
    scene = r.scene;
    diagnostics = r.diagnostics;
  }
  return { ...analyzeLook(raw, out, { root, scene, ...options }), diagnostics };
}

async function renderOnce(root: string, options: LookOptions, passOptions: Record<string, unknown>): Promise<{ raw: RawLook; scene: string; diagnostics: Diagnostic[] }> {
  const width = options.width ?? 640;
  const height = options.height ?? 360;
  if (!(width >= 64 && width <= 3840 && height >= 64 && height <= 2160)) throw new LookError("size must be from 64x64 to 3840x2160");
  const settings = parseProjectSettings(readFileSync(join(root, "project.godot"), "utf8"));
  const named = options.scene || settings.mainScene;
  if (!named) throw new LookError("no scene: pass scene (a res:// path), or set a main scene (application/run/main_scene)");
  const scene = resolveScenePath(root, named);
  if (!scene) throw new LookError(`${named}: no file in the project has this uid`);
  if (!existsSync(fromResPath(root, scene))) throw new LookError(`${scene} does not exist in the project`);
  const how = screen();
  if ("error" in how) throw new LookError(how.error);
  const dir = join(root, ".godot", "godotwright");
  mkdirSync(dir, { recursive: true });
  const helper = join(dir, "look.gd");
  const script = join(dir, "look-run.gd");
  // A running session uses the same helper: leave it there when it was there before.
  const madeHelper = writeCommonScript(helper, "look.gd");
  writeFileSync(script, lookScript({ scene, frames: Math.max(3, options.frames ?? 10), options: passOptions }));
  const bin = findGodot(options.godot);
  const timeoutMs = options.timeoutMs ?? 3 * 60_000;
  try {
    await fitRunners(bin, helper, script);
    await runGodot(bin, ["--headless", "--path", root, "--import"], { cwd: root, timeoutMs });
    const renderer = (options.renderer ?? "compat") === "compat" ? ["--rendering-driver", "opengl3", "--rendering-method", "gl_compatibility"] : [];
    const godotArgs = ["--path", root, ...renderer, "--resolution", `${width}x${height}`, "--fixed-fps", "60", "--audio-driver", "Dummy", "-s", "res://.godot/godotwright/look-run.gd"];
    const result = how.command ? await runGodot(how.command, [...how.prefix, bin, ...godotArgs], { cwd: root, timeoutMs }) : await runGodot(bin, godotArgs, { cwd: root, timeoutMs });
    const line = new RegExp(`^${MARK} (.+)$`, "m").exec(result.stdout);
    const diagnostics = parseGodotLog(result.stderr, "look").filter((d) => d.severity === "error" && !/V-Sync|ALSA|audio/i.test(d.message));
    if (!line) {
      const why = result.stderr.includes(`${MARK}_FAILED`) ? `Godot could not load ${scene}` : `Godot did not finish the look (exit code ${result.code}${result.timedOut ? ", timed out" : ""})`;
      throw new LookError(`${why}${diagnostics.length ? `: ${diagnostics.slice(0, 3).map((d) => d.message).join("; ")}` : ""}`);
    }
    return { raw: JSON.parse(line[1]!) as RawLook, scene, diagnostics };
  } finally {
    rmSync(script, { force: true });
    if (madeHelper) rmSync(helper, { force: true });
  }
}

function readImage(dir: string, file: string | undefined): RgbaImage | undefined {
  if (!file) return undefined;
  const full = join(dir, file);
  return existsSync(full) ? decodePng(readFileSync(full)) : undefined;
}

/** The palette baseline of a scene for a renderer: .godotwright/look/<scene>@<size>_<renderer>.json. */
export function lookBaselineFile(root: string, scene: string, width: number, height: number, renderer: string): string {
  return join(root, ".godotwright", "look", `${baselineKey(scene || "scene", width, height, [])}${renderer.replace(/[^a-z0-9_]/gi, "_")}.json`);
}

/** The pixel work: masks from the ID pass and silhouettes, then the measures, verdicts, score, claims and annotation. */
export function analyzeLook(raw: RawLook, dir: string, ctx: { root: string; scene: string; expect?: string[]; updateBaseline?: boolean }): LookReport {
  const beauty = readImage(dir, raw.images.beauty);
  if (!beauty) throw new LookError("the look passes wrote no frame");
  const frame = lookFrame(beauty);
  const total = beauty.width * beauty.height;
  const ids = raw.images.id ? readImage(dir, raw.images.id) : undefined;
  const idm = ids && ids.width === beauty.width && ids.height === beauty.height ? idMap(ids) : undefined;
  const noshadow = readImage(dir, raw.images.noshadow);
  const notes: string[] = [];
  if (ids && !idm) notes.push("the ID pass has another size than the frame; per-object measures are left out");
  // Silhouette pixel counts and frame-edge cuts per object.
  const sil = new Map<number, { count: number; cut: boolean; covered: Map<number, number> }>();
  for (const pass of raw.images.silhouettes ?? []) {
    const img = readImage(dir, pass.file);
    if (!img || img.width !== beauty.width || img.height !== beauty.height) continue;
    const want = new Set(pass.nodes);
    for (const i of pass.nodes) sil.set(i, { count: 0, cut: false, covered: new Map() });
    for (let p = 0; p < total; p++) {
      const id = idOf(img.rgba[p * 4]!, img.rgba[p * 4 + 1]!, img.rgba[p * 4 + 2]!);
      if (!want.has(id)) continue;
      const s = sil.get(id)!;
      s.count++;
      const x = p % img.width;
      const y = (p - x) / img.width;
      if (x === 0 || y === 0 || x === img.width - 1 || y === img.height - 1) s.cut = true;
      const owner = idm?.[p];
      if (owner !== undefined && owner !== id && owner !== BACKGROUND && owner !== UNKNOWN) s.covered.set(owner, (s.covered.get(owner) ?? 0) + 1);
    }
  }
  const baselineFile = lookBaselineFile(ctx.root, ctx.scene, raw.width, raw.height, raw.renderer);
  let baseline: Record<string, Lab> | undefined;
  if (!ctx.updateBaseline && existsSync(baselineFile)) {
    try {
      baseline = (JSON.parse(readFileSync(baselineFile, "utf8")) as { nodes?: Record<string, Lab> }).nodes;
    } catch {
      notes.push(`the palette baseline ${baselineFile} is not JSON; ignored`);
    }
  }
  const nodes: NodeLook[] = raw.nodes.map((n, i) => {
    const mask = new Uint8Array(total);
    let count = 0;
    let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
    if (idm) {
      for (let p = 0; p < total; p++) {
        if (idm[p] !== i) continue;
        mask[p] = 1;
        count++;
        const x = p % beauty.width;
        const y = (p - x) / beauty.width;
        if (x < x0) x0 = x;
        if (y < y0) y0 = y;
        if (x > x1) x1 = x;
        if (y > y1) y1 = y;
      }
    }
    const s = sil.get(i);
    const silhouette = s ? s.count : count;
    const hidden = silhouette > 0 ? Math.max(0, 1 - count / silhouette) : 0;
    let hiddenBy: string | undefined;
    if (s && s.covered.size) {
      const [owner] = [...s.covered.entries()].sort((a, b) => b[1] - a[1])[0]!;
      hiddenBy = owner === OTHER ? "an object outside the measured set" : raw.nodes[owner]?.path;
    }
    const lab = count ? meanLab(beauty, mask) : undefined;
    const node: NodeLook = {
      index: i + 1,
      path: n.path,
      name: n.name,
      class: n.class,
      visible: Math.round((1000 * 100 * count) / total) / 1000,
      silhouette: Math.round((1000 * 100 * silhouette) / total) / 1000,
      hidden: Math.round(hidden * 1000) / 1000,
      ...(hiddenBy ? { hiddenBy } : {}),
      ...(count ? { box: [x0, y0, x1, y1] as [number, number, number, number] } : {}),
      cut: s?.cut ?? false,
      ...(count ? { luma: lumaStats(beauty, mask)! } : {}),
      ...(count ? { contrast: contrastAgainstRing(beauty, mask)! } : {}),
      ...(lab ? { lab } : {}),
      ...(n.cast_shadow !== undefined ? { castShadow: n.cast_shadow } : {}),
      ...(n.below ? { below: { node: n.below.node, gap: Math.round(n.below.gap * 1000) / 1000 } } : {}),
    };
    if (lab && baseline?.[n.path]) node.drift = Math.round(deltaE(lab, baseline[n.path]!) * 10) / 10;
    if (n.box) {
      node.height = Math.round(n.box.h * 1000) / 1000;
      const choice = chooseArchetype(n.name);
      const range = choice.archetype.scale?.height;
      if (!choice.generic && range && n.box.h > 0) {
        const ratio = n.box.h < range[0] ? n.box.h / range[0] : n.box.h > range[1] ? n.box.h / range[1] : 1;
        node.scale = { archetype: choice.archetype.name, range: [range[0], range[1]], ratio: Math.round(ratio * 1000) / 1000 };
      }
    }
    if (n.texture && n.area && n.area > 0) node.texel = Math.round(Math.sqrt((n.texture[0] * n.texture[1]) / n.area));
    if (noshadow && idm && n.band && n.band.length === 4 && n.below && n.below.gap <= 0.05 && count >= 20) {
      const delta = contactShadow(beauty, noshadow, idm, n.band as [number, number, number, number], i, raw.nodes.findIndex((o) => o.path === n.below!.node));
      if (delta !== undefined) node.shadowDelta = delta;
    }
    return node;
  });
  const partial = { frame, nodes, mode: raw.mode, renderer: raw.renderer, ...(raw.environment ? { environment: raw.environment } : {}), ...(raw.lights ? { lights: raw.lights } : {}) };
  const verdicts = judge(partial);
  const { score: total100, parts } = score(partial, verdicts);
  const claims = checkClaims({ frame, nodes, score: total100 }, verdicts, ctx.expect ?? []);
  // The annotated picture: numbered boxes in the colour of each object's worst verdict.
  const worst = (path: string): Verdict["severity"] | "ok" => {
    const mine = verdicts.filter((v) => v.node === path);
    return mine.some((v) => v.severity === "error") ? "error" : mine.some((v) => v.severity === "warning") ? "warning" : "ok";
  };
  const marks: Mark[] = nodes.filter((n) => n.box).map((n) => {
    const w = worst(n.path);
    return { label: String(n.index), box: n.box!, color: w === "error" ? MARK_COLORS.error : w === "warning" ? MARK_COLORS.warning : MARK_COLORS.ok };
  });
  const annotated = annotate(beauty, marks);
  const annotatedFile = join(dir, "annotated.png");
  writeFileSync(annotatedFile, encodePng(annotated.width, annotated.height, annotated.rgba, 4));
  let baselineInfo: LookReport["baseline"];
  if (ctx.updateBaseline) {
    try {
      assertWritable(baselineFile);
    } catch (error) {
      if (error instanceof ProtectedPathError) throw new LookError(error.message);
      throw error;
    }
    mkdirSync(dirname(baselineFile), { recursive: true });
    const colours = Object.fromEntries(nodes.filter((n) => n.lab).map((n) => [n.path, n.lab!.map((v) => Math.round(v * 10000) / 10000)]));
    writeFileSync(baselineFile, `${JSON.stringify({ scene: ctx.scene, renderer: raw.renderer, width: raw.width, height: raw.height, nodes: colours }, null, 2)}\n`);
    baselineInfo = { file: baselineFile, written: true };
  } else if (baseline) baselineInfo = { file: baselineFile, written: false };
  if (raw.mode === "2d") notes.push("2D: objects are Sprite2D, Polygon2D, TileMapLayer and drawing Controls; scale, shadow and texel checks are 3D only");
  return {
    scene: ctx.scene,
    width: raw.width,
    height: raw.height,
    renderer: raw.renderer,
    ...(raw.adapter ? { adapter: raw.adapter } : {}),
    mode: raw.mode,
    frame,
    ...(raw.environment ? { environment: raw.environment } : {}),
    ...(raw.lights ? { lights: raw.lights } : {}),
    nodes,
    verdicts,
    score: total100,
    parts,
    claims,
    files: { beauty: join(dir, raw.images.beauty!), ...(raw.images.id ? { id: join(dir, raw.images.id) } : {}), annotated: annotatedFile },
    ...(baselineInfo ? { baseline: baselineInfo } : {}),
    notes,
  };
}

/**
 * How much darker the ground right under an object is with shadows than without, relative to the same ground a bit
 * further out: 1 - (band / around) with shadows over (band / around) without. Relative, because a renderer may light
 * the whole frame differently when shadows are switched off (Compatibility does). Undefined when too little ground
 * is visible to tell.
 */
export function contactShadow(beauty: RgbaImage, noshadow: RgbaImage, idm: Int8Array, band: [number, number, number, number], self: number, ground: number): number | undefined {
  const owner = ground >= 0 ? ground : OTHER;
  const w = beauty.width, h = beauty.height;
  const [bx0, by0, bx1, by1] = band;
  const bw = bx1 - bx0, bh = by1 - by0;
  const ox0 = Math.max(0, bx0 - Math.ceil(bw / 2)), oy0 = Math.max(0, by0 - Math.ceil(bh / 2));
  const ox1 = Math.min(w, bx1 + Math.ceil(bw / 2)), oy1 = Math.min(h, by1 + Math.ceil(bh / 2));
  const lum = (img: RgbaImage, p: number) => 0.2126 * img.rgba[p * 4]! + 0.7152 * img.rgba[p * 4 + 1]! + 0.0722 * img.rgba[p * 4 + 2]!;
  let inB = 0, inN = 0, nIn = 0, outB = 0, outN = 0, nOut = 0;
  for (let y = oy0; y < oy1; y++) {
    for (let x = ox0; x < ox1; x++) {
      const p = y * w + x;
      if (idm[p] !== owner || idm[p] === self) continue;
      const inside = x >= bx0 && x < bx1 && y >= by0 && y < by1;
      if (inside) {
        inB += lum(beauty, p);
        inN += lum(noshadow, p);
        nIn++;
      } else {
        outB += lum(beauty, p);
        outN += lum(noshadow, p);
        nOut++;
      }
    }
  }
  if (nIn < 20 || nOut < 20 || outB <= 0 || inN <= 0 || outN <= 0) return undefined;
  const withShadow = inB / nIn / (outB / nOut);
  const without = inN / nIn / (outN / nOut);
  return Math.round(Math.max(0, 1 - withShadow / without) * 1000) / 1000;
}

const r1 = (v: number) => Math.round(v * 10) / 10;

/** The text of a look: score, frame, verdicts, one line per object, claims. */
/**
 * What godot_check look adds after a check: one render of the scene (default the main scene), its score and the
 * problems seen, in a few lines. A look that cannot run (no Godot, no display or xvfb-run) says why instead.
 */
export async function checkLook(path: string, options: { godot?: string; scene?: string; timeoutMs?: number } = {}): Promise<string[]> {
  try {
    const r = await look(path, { ...(options.godot ? { godot: options.godot } : {}), ...(options.scene ? { scene: options.scene } : {}), ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}) });
    const bad = r.verdicts.filter((v) => v.severity !== "info");
    return [`look of ${r.scene}: score ${r.score}/100${bad.length ? `, ${bad.length} problem${bad.length === 1 ? "" : "s"}:` : ", nothing wrong seen"}`, ...bad.slice(0, 6).map((v) => `  ${v.severity}: ${v.message} [${v.rule}]`), ...(bad.length ? ["  godot_look shows every object and the annotated picture"] : [])];
  } catch (error) {
    return [`look: skipped (${error instanceof Error ? error.message.split("\n")[0] : String(error)})`];
  }
}

export function formatLook(r: LookReport & { diagnostics?: Diagnostic[] }): string {
  const out: string[] = [];
  const parts = Object.entries(r.parts).map(([k, v]) => `${k} ${Math.round(v * 100)}%`).join(", ");
  out.push(`look of ${r.scene || "the game"}: score ${r.score}/100 (${parts})`);
  out.push(`frame ${r.width}x${r.height}, ${r.renderer}${r.adapter ? ` on ${r.adapter}` : ""}: mean luma ${Math.round(r.frame.meanLuma)}, contrast ${r1(r.frame.contrast)}, saturation ${r.frame.saturation.toFixed(2)}, ${r1(r.frame.clipped.dark * 100)}% black, ${r1(r.frame.clipped.bright * 100)}% white`);
  const env = r.environment;
  if (env?.present) out.push(`environment: tonemap ${["linear", "reinhard", "filmic", "aces", "agx"][env.tonemap ?? 0] ?? env.tonemap}, exposure ${env.exposure}, glow ${env.glow ? "on" : "off"}, ssao ${env.ssao ? "on" : "off"}, sdfgi ${env.sdfgi ? "on" : "off"}, fog ${env.fog ? "on" : "off"}`);
  else if (r.mode === "3d") out.push("environment: none (no WorldEnvironment; the default clear colour and no tonemap)");
  if (r.lights?.length) out.push(`lights: ${r.lights.slice(0, 6).map((l) => `${l.path} ${l.class.replace("Light3D", "")} ${r1(l.energy)}${l.shadow ? " shadows" : ""}${l.visible ? "" : " (hidden)"}`).join("; ")}`);
  const errors = r.verdicts.filter((v) => v.severity === "error").length;
  const warnings = r.verdicts.filter((v) => v.severity === "warning").length;
  out.push(r.verdicts.length ? `${errors} error${errors === 1 ? "" : "s"}, ${warnings} warning${warnings === 1 ? "" : "s"}:` : "no problems seen");
  for (const v of r.verdicts) out.push(`  ${v.severity}: ${v.message} [${v.rule}]`);
  if (r.nodes.length) out.push(`objects (numbers as on the annotated picture):`);
  for (const n of r.nodes) {
    const bits = [`${r1(n.visible)}% of frame`];
    if (n.hidden > 0.005) bits.push(`${Math.round(n.hidden * 100)}% hidden${n.hiddenBy ? ` by ${n.hiddenBy}` : ""}`);
    if (n.cut) bits.push("cut by the frame edge");
    if (n.luma) bits.push(`luma ${Math.round(n.luma.mean)}`);
    if (n.contrast) bits.push(`contrast ${n.contrast.luma.toFixed(2)}`);
    if (n.height !== undefined) bits.push(`${n.height} m tall${n.scale ? ` (${n.scale.archetype} ${n.scale.range[0]}-${n.scale.range[1]} m)` : ""}`);
    if (n.below) bits.push(n.below.gap > 0.05 ? `floats ${n.below.gap} m above ${n.below.node}` : `on ${n.below.node}${n.shadowDelta !== undefined ? `, contact shadow ${r1(n.shadowDelta * 100)}%` : ""}`);
    if (n.texel !== undefined) bits.push(`${n.texel} px/m`);
    if (n.drift !== undefined) bits.push(`drift ${n.drift}`);
    out.push(`  ${n.index}. ${n.path} (${n.class}): ${bits.join(", ")}`);
  }
  for (const c of r.claims) out.push(`${c.ok ? "ok" : "FAILED"}: ${c.claim} (${c.detail})`);
  for (const d of (r.diagnostics ?? []).slice(0, 8)) out.push(`  game error: ${d.file ? `${d.file}${d.line ? `:${d.line}` : ""}  ` : ""}${d.message}`);
  for (const n of r.notes) out.push(`note: ${n}`);
  if (r.baseline) out.push(r.baseline.written ? `palette baseline written: ${r.baseline.file}` : `compared with the palette baseline ${r.baseline.file}`);
  out.push(`pictures: ${r.files.annotated} (annotated), ${r.files.beauty}`);
  if (r.renderer === "gl_compatibility") out.push("Rendered with Compatibility: Forward+ effects (SSAO, SDFGI, volumetric fog) are missing here; renderer project shows them on a real GPU.");
  out.push("Next: fix the worst verdict, then look again; godot_tune tries values live before you save them.");
  return `${out.join("\n")}\n`;
}

