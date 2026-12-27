import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findGodot, runGodot, type RunResult } from "../check/godot.js";
import { fitRunners } from "../check/runner-file.js";
import { parseGodotLog, type Diagnostic } from "../check/log.js";
import { parseProjectSettings } from "../godot/project-settings.js";
import { fromResPath } from "../project/files.js";
import { resolveScenePath } from "../project/scene-path.js";
import { projectRootOf } from "../scan/scan.js";
import { screen } from "../screenshot/screenshot.js";
import { auditWorld, place, WORLD_RULES, type WorldAudit, type WorldFacts, type WorldInstance, type WorldRule } from "./audit.js";
import type { NavFacts } from "./navigation.js";
import { probeScript, WORLD_MARK } from "./probe.js";

/** A request the audit cannot carry out: no scene, a scene that does not load. */
export class WorldError extends Error {}

export interface WorldOptions {
  godot?: string;
  /** Default the main scene. */
  scene?: string;
  /** Frames to run before the geometry is read, for worlds that code builds (default 10). */
  frames?: number;
  /** Node names or paths to leave out, as globs. */
  ignore?: string[];
  rules?: WorldRule[];
  /** Import the project first (default true). */
  import?: boolean;
  timeoutMs?: number;
}

export interface WorldReport extends WorldAudit {
  scene: string;
  ok: boolean;
  /** Script errors of the run: what the scene could not build is not in the audit. */
  errors: Diagnostic[];
}

const MAX_INSTANCES = 50_000;
const MAX_TRIANGLES = 500_000;
const DIR = ".godot/godotwright/world";

export async function worldReport(path: string, options: WorldOptions = {}): Promise<WorldReport> {
  const root = projectRootOf(path);
  const frames = options.frames ?? 10;
  if (!(Number.isInteger(frames) && frames >= 0 && frames <= 100_000)) throw new WorldError("frames must be a whole number from 0 to 100000");
  for (const rule of options.rules ?? []) if (!Object.hasOwn(WORLD_RULES, rule)) throw new WorldError(`"${rule}" is not a rule of the world audit; use ${Object.keys(WORLD_RULES).join(", ")}`);
  const settings = parseProjectSettings(readFileSync(join(root, "project.godot"), "utf8"));
  const named = options.scene || settings.mainScene;
  if (!named) throw new WorldError("no scene: name one (res://...), or set a main scene (application/run/main_scene)");
  const scene = resolveScenePath(root, named);
  if (!scene) throw new WorldError(`${named}: no file in the project has this uid`);
  if (!existsSync(fromResPath(root, scene))) throw new WorldError(`${scene} does not exist in the project`);
  const bin = findGodot(options.godot);
  const timeoutMs = options.timeoutMs ?? 5 * 60_000;
  if (options.import !== false) await runGodot(bin, ["--headless", "--path", root, "--import"], { cwd: root, timeoutMs });

  const dir = join(root, ...DIR.split("/"));
  mkdirSync(dir, { recursive: true });
  const out = mkdtempSync(join(tmpdir(), "godotwright-world-"));
  const script = join(dir, "world.gd");
  /** One run of the scene, with its own files: what the probe read, or undefined when it did not get that far. */
  const read = async (name: string, program: string, before: string[]): Promise<{ run: RunResult; raw?: RawWorld; bytes?: Buffer }> => {
    const json = join(out, `${name}.json`);
    const data = join(out, `${name}.bin`);
    writeFileSync(script, probeScript({ scene, frames, json: json.replace(/\\/g, "/"), data: data.replace(/\\/g, "/"), maxInstances: MAX_INSTANCES, maxTriangles: MAX_TRIANGLES }));
    await fitRunners(bin, script);
    const run = await runGodot(program, [...before, "--path", root, "--fixed-fps", "60", "--script", `res://${DIR}/world.gd`], { cwd: root, timeoutMs });
    try {
      return { run, raw: JSON.parse(readFileSync(json, "utf8")) as RawWorld, bytes: readFileSync(data) };
    } catch {
      return { run };
    }
  };
  try {
    let result = await read("headless", bin, ["--headless"]);
    // Without a window Godot does not know where the copies of a MultiMesh are: read the scene again with one.
    const how = result.raw?.blind ? screen() : undefined;
    if (how && !("error" in how)) {
      const drawn = await read("window", how.command || bin, [...how.prefix, ...(how.command ? [bin] : []), "--rendering-driver", "opengl3", "--rendering-method", "gl_compatibility", "--resolution", "320x180", "--audio-driver", "Dummy"]);
      // No window after all: the first reading stands, with its note.
      if (drawn.raw) result = drawn;
    }
    const { run, raw, bytes } = result;
    const errors = parseGodotLog(`${run.stdout}\n${run.stderr}`, "world").filter((d) => d.severity === "error" && !d.file?.includes(DIR) && !/in use at exit|leaked at exit|in use exist at exit/.test(d.message));
    if (!raw || !bytes) {
      const said = new RegExp(`^${WORLD_MARK} error (.*)$`, "m").exec(run.stdout)?.[1];
      throw new WorldError(`${scene}: ${said ?? (run.timedOut ? `it did not finish in ${Math.round(timeoutMs / 1000)} s` : (errors[0]?.message ?? "Godot stopped before the geometry was read"))}`);
    }
    const { facts, notes } = readFacts(raw, bytes);
    const audit = auditWorld(facts, { ...(options.ignore ? { ignore: options.ignore } : {}), ...(options.rules ? { rules: options.rules } : {}) });
    return { scene, ok: !audit.findings.some((f) => f.severity === "warning"), ...audit, notes: [...notes, ...audit.notes], errors };
  } finally {
    rmSync(script, { force: true });
    rmSync(`${script}.uid`, { force: true });
    rmSync(out, { recursive: true, force: true });
  }
}

interface RawWorld {
  meshes: { name: string; triangles: number; offset: number }[];
  instances: WorldInstance[];
  movers: number;
  dropped: number;
  too_big: number;
  blind: number;
  double: boolean;
  /** `late`: the map was not ready in time. */
  navigation?: NavFacts | { late: true };
}

function readFacts(raw: RawWorld, bytes: Buffer): { facts: WorldFacts; notes: string[] } {
  // A copy, so the floats start on a boundary of four whatever the buffer's place in its pool.
  const floats = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const notes: string[] = [];
  if (raw.blind) notes.push(`${raw.blind} MultiMesh nodes were not looked at: Godot only knows where their copies are when it can open a window${process.platform === "linux" ? " (install xvfb)" : ""}`);
  if (raw.dropped) notes.push(`${raw.dropped} objects past the first ${MAX_INSTANCES} were not looked at`);
  if (raw.too_big) notes.push(`${raw.too_big} object${raw.too_big === 1 ? "" : "s"} with an empty mesh or more than ${MAX_TRIANGLES} triangles: not looked at`);
  const navigation = raw.navigation && "islands" in raw.navigation ? raw.navigation : undefined;
  if (raw.navigation && !navigation) notes.push("the navigation mesh was not looked at: Godot did not have its map ready in 20 seconds");
  return {
    facts: {
      meshes: raw.meshes.map((m) => ({ name: m.name, tris: floats.subarray(m.offset, m.offset + m.triangles * 9) })),
      instances: raw.instances,
      movers: raw.movers,
      double: raw.double,
      ...(navigation ? { navigation } : {}),
    },
    notes,
  };
}

/** One line per finding, warnings first. `limit` keeps the answer small. */
export function formatWorld(r: WorldReport, limit = 30): string {
  const warnings = r.findings.filter((f) => f.severity === "warning").length;
  const infos = r.findings.length - warnings;
  const size = r.box ? [r.box[3] - r.box[0], r.box[4] - r.box[1], r.box[5] - r.box[2]].map((n) => (n >= 10 ? Math.round(n) : n.toFixed(1))).join(" x ") : "empty";
  const out = [`world ${r.scene}: ${r.instances} meshes, ${r.triangles} triangles, ${size} m: ${warnings} warning${warnings === 1 ? "" : "s"}, ${infos} info${infos === 1 ? "" : "s"}`];
  for (const f of r.findings.slice(0, limit)) {
    out.push(`${f.severity} [${f.rule}] ${f.message}, at ${place(f.at)}${f.count > 1 && f.also ? `; ${f.count} like this: ${f.also.join(", ")}${f.count - 1 > f.also.length ? ", ..." : ""}` : ""}`);
  }
  if (r.findings.length > limit) out.push(`+${r.findings.length - limit} more`);
  const rules = [...new Set(r.findings.slice(0, limit).map((f) => f.rule))];
  for (const rule of rules) out.push(`fix ${rule}: ${WORLD_RULES[rule].fix}`);
  for (const n of r.notes) out.push(`note: ${n}`);
  if (r.errors.length) out.push(`note: ${r.errors.length} script error${r.errors.length === 1 ? "" : "s"} while the scene ran, so something may be missing: ${r.errors[0]!.message}`);
  if (!r.instances) out.push("note: no 3D mesh was visible: name the scene with the world, or give code that builds it more frames");
  return `${out.join("\n")}\n`;
}
