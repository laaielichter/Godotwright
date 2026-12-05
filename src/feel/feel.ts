import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Diagnostic } from "../check/log.js";
import { saveScenario, type SaveResult } from "../ci/scenario.js";
import { inputReads } from "../explore/plan.js";
import { outlineScript } from "../godot/gdscript.js";
import { parseProjectSettings } from "../godot/project-settings.js";
import { parseResourceText, type ResourceFile } from "../godot/scene.js";
import { stats } from "../perf/perf.js";
import { playScene, PlayError, type PlayOptions, type PlayReport, type ProbeSample } from "../play/play.js";
import { fromResPath, listProjectFiles, readResourceAt, resolveExtResourcePath } from "../project/files.js";
import { resolveScenePath } from "../project/scene-path.js";
import { projectRootOf } from "../scan/scan.js";
import { cameraJerk, jumpArc, jumpTriggered, latencyFrames, windowFrames, type JumpArc, type Sample } from "./analyze.js";
import { ARENA, arenaScene, baseSweep, CYCLE_FRAMES, SETTLE, windowSweep, type Actions, type CycleName, type Dimension } from "./probe.js";
import { GENRES, loadFeelConfig, METRICS, targetsFor, verdictOf, type Genre, type Range, type Verdict } from "./targets.js";

/**
 * godot_feel: measures how a character controller feels, in numbers. The actor scene is put in an arena (see probe.ts)
 * and played with input sweeps headless at a fixed frame rate, so every number but pacing is the same on every run and
 * every machine: input latency, acceleration, stopping and turning, the jump arc (apex, time to apex, airtime, rise and
 * fall gravity, hang, variable jump), coyote time and the jump buffer, the camera, and hit-stop. Each number is judged
 * against a genre's ranges (or the project's own in .godotwright/feel.json), with a hint that names the value to change.
 */

export class FeelError extends Error {}

export type FeelProbe = "move" | "jump" | "coyote" | "buffer" | "camera" | "hitstop" | "pacing";
export const FEEL_PROBES: FeelProbe[] = ["move", "jump", "coyote", "buffer", "camera", "hitstop", "pacing"];

export interface FeelOptions {
  godot?: string;
  /** The actor: a res:// scene, or the path or name of an instanced node in `scene`. Default: found from the project. */
  actor?: string;
  /** The level the actor is instanced in (for `actor` as a node, and for `save`); default the main scene. */
  scene?: string;
  genre?: Genre;
  probes?: FeelProbe[];
  /** Input actions; default the ones the actor's script reads (move_left/move_right/jump and the like). */
  actions?: { left?: string; right?: string; jump?: string; hit?: string };
  /** Tile size in units: adds apex_tiles. */
  tile?: number;
  /** Also run on a screen with the project's renderer in real time: frame pacing and GPU time (never a failure). */
  display?: boolean;
  /** Save the jump as a regression scenario (.godotwright/scenarios/<name>.json) in `scene`. */
  save?: string;
  overwrite?: boolean;
  import?: boolean;
  timeoutMs?: number;
  /** Stand-in for Godot in tests. */
  play?: (path: string, options: PlayOptions) => Promise<PlayReport>;
}

export interface FeelMetric {
  name: string;
  value: number;
  unit: string;
  target?: Range;
  verdict: Verdict;
  /** False for numbers that never fail a check (pacing, GPU). */
  gates: boolean;
}

export interface FeelReport {
  actor: string;
  dimension: Dimension;
  type: string;
  physicsHz: number;
  genre: Genre;
  actions: Actions;
  metrics: FeelMetric[];
  /** Probes asked for that could not be measured, with the reason. */
  unmeasured: { probe: string; why: string }[];
  arcs: { full?: JumpArc; tap?: JumpArc };
  /** CSV of every probed frame (cycle, frame, x, y, vx, vy, floor, camera). */
  curves?: string;
  hints: string[];
  diagnostics: Diagnostic[];
  saved?: { file?: string; ok: boolean; message?: string };
  /** True when a gating metric is outside its target, or the run had errors. */
  failed: boolean;
}

const LEFT = ["move_left", "left", "walk_left", "run_left", "ui_left"];
const RIGHT = ["move_right", "right", "walk_right", "run_right", "ui_right"];
const JUMP = ["jump", "move_jump", "player_jump", "ui_accept", "ui_up"];
const ACTOR_TYPES: Record<string, Dimension> = { CharacterBody2D: "2d", CharacterBody3D: "3d", RigidBody2D: "2d", RigidBody3D: "3d" };

interface ActorInfo {
  scene: string;
  dimension: Dimension;
  type: string;
  script?: string;
  mask: number;
  /** Where the actor is instanced in the level, when known (for save). */
  node?: string;
}

/** The type a scene's root node is (its own, or through the script's extends, or the scene it instances). */
function rootTypeOf(root: string, scene: string, depth = 0): { type?: string; script?: string; mask: number } {
  let file: ResourceFile;
  try {
    file = readResourceAt(root, scene);
  } catch {
    return { mask: 1 };
  }
  const node = file.nodes[0];
  if (!node) return { mask: 1 };
  const ext = (id?: string) => (id ? file.extResources.find((e) => e.id === id)?.path : undefined);
  const script = ext(node.scriptRef);
  const mask = typeof node.props["collision_mask"] === "number" ? (node.props["collision_mask"] as number) : 1;
  if (node.type) return { type: node.type, ...(script ? { script } : {}), mask };
  const base = ext(node.instanceRef);
  if (base && depth < 4) {
    const inner = rootTypeOf(root, base, depth + 1);
    return { ...inner, ...(script ? { script } : {}), mask: typeof node.props["collision_mask"] === "number" ? mask : inner.mask };
  }
  return { ...(script ? { script } : {}), mask };
}

/** The Godot class a script extends, following project scripts by path or class_name. */
function scriptBase(root: string, script: string, depth = 0): string | undefined {
  try {
    const outline = outlineScript(readFileSync(fromResPath(root, script), "utf8"));
    const ext = outline.extends?.replace(/^"|"$/g, "");
    if (!ext) return undefined;
    if (ACTOR_TYPES[ext] || !/[/.]/.test(ext)) return ext;
    if (depth > 4) return undefined;
    return scriptBase(root, ext.startsWith("res://") ? ext : resolveExtResourcePath(script, ext) ?? ext, depth + 1);
  } catch {
    return undefined;
  }
}

function actorInfo(root: string, scene: string, node?: string): ActorInfo | undefined {
  const t = rootTypeOf(root, scene);
  let type = t.type;
  if ((!type || !ACTOR_TYPES[type]) && t.script) type = scriptBase(root, t.script) ?? type;
  const dimension = type ? ACTOR_TYPES[type] : undefined;
  if (!type || !dimension) return undefined;
  return { scene, dimension, type, mask: t.mask, ...(t.script ? { script: t.script } : {}), ...(node ? { node } : {}) };
}

/** Where `actorScene` is instanced in `level`: the node path, or undefined. */
function instanceIn(root: string, level: string, actorScene: string): string | undefined {
  try {
    const file = readResourceAt(root, level);
    const id = file.extResources.find((e) => e.path === actorScene)?.id;
    return id ? file.nodes.find((n) => n.instanceRef === id)?.path : undefined;
  } catch {
    return undefined;
  }
}

/** Finds the actor: as given, or the scene whose root is a character body and whose script reads a jump or move action. */
export function findActor(root: string, options: { actor?: string; scene?: string } = {}): ActorInfo {
  const settings = parseProjectSettings(existsSync(join(root, "project.godot")) ? readFileSync(join(root, "project.godot"), "utf8") : "");
  const level = options.scene ? resolveScenePath(root, options.scene) : settings.mainScene ? resolveScenePath(root, settings.mainScene) : undefined;
  const given = options.actor;
  if (given) {
    if (/\.(tscn|scn)$/.test(given) || given.startsWith("res://") || given.startsWith("uid://")) {
      const scene = resolveScenePath(root, given);
      if (!scene || !existsSync(fromResPath(root, scene))) throw new FeelError(`${given} is not a scene in the project`);
      const info = actorInfo(root, scene, level ? instanceIn(root, level, scene) : undefined);
      if (!info) throw new FeelError(`${scene}: its root is not a CharacterBody2D/3D or RigidBody2D/3D, so there is nothing to move`);
      return info;
    }
    if (!level) throw new FeelError(`actor "${given}" names a node, but there is no scene to find it in: pass scene, or the actor's own .tscn`);
    const file = readResourceAt(root, level);
    const node = file.nodes.find((n) => n.path === given || n.name === given);
    if (!node) throw new FeelError(`${level} has no node "${given}"`);
    const inst = node.instanceRef ? file.extResources.find((e) => e.id === node.instanceRef)?.path : undefined;
    if (!inst) throw new FeelError(`${given} in ${level} is not an instanced scene: godot_feel measures the actor's own scene in an arena, so pass that .tscn as actor (save it as a scene of its own first)`);
    const info = actorInfo(root, inst, node.path);
    if (!info) throw new FeelError(`${inst}: its root is not a CharacterBody2D/3D or RigidBody2D/3D`);
    return info;
  }
  const files = listProjectFiles(root);
  const reads = inputReads(root, files);
  const readers = new Set([...reads.actions.values()].map((p) => p.file));
  const candidates: { info: ActorInfo; score: number }[] = [];
  for (const f of files) {
    if (!f.endsWith(".tscn") || f.startsWith("res://addons/")) continue;
    const info = actorInfo(root, f);
    if (!info || info.type.startsWith("Rigid")) continue;
    let score = 0;
    if (info.script && readers.has(info.script)) score += 4;
    if (/player|hero|character|courier|avatar/i.test(f)) score += 2;
    if (level && instanceIn(root, level, f)) score += 1;
    candidates.push({ info, score });
  }
  candidates.sort((a, b) => b.score - a.score || a.info.scene.localeCompare(b.info.scene));
  const best = candidates[0];
  if (!best) throw new FeelError("no actor found: no scene has a CharacterBody2D/3D root. Pass actor (the player's .tscn)");
  return { ...best.info, ...(level && !best.info.node ? { node: instanceIn(root, level, best.info.scene) } : {}) } as ActorInfo;
}

/** The input actions to press: given, from feel.json, or the usual names among those in the Input Map. */
export function pickActions(root: string, given: FeelOptions["actions"] = {}, script?: string): Actions {
  const settings = parseProjectSettings(existsSync(join(root, "project.godot")) ? readFileSync(join(root, "project.godot"), "utf8") : "");
  const mapped = new Set(settings.inputActions.map((a) => a.name));
  let read = new Set<string>();
  if (script && existsSync(fromResPath(root, script))) {
    const text = readFileSync(fromResPath(root, script), "utf8");
    read = new Set([...text.matchAll(/"([A-Za-z_][\w]*)"/g)].map((m) => m[1]!));
  }
  const pick = (names: string[], re: RegExp): string | undefined =>
    names.find((n) => read.has(n) && (mapped.has(n) || n.startsWith("ui_"))) ??
    [...read].find((n) => mapped.has(n) && re.test(n)) ??
    names.find((n) => mapped.has(n)) ??
    names.find((n) => n.startsWith("ui_"));
  const left = given.left ?? pick(LEFT, /left/i);
  const right = given.right ?? pick(RIGHT, /right/i);
  const jump = given.jump ?? pick(JUMP.filter((j) => !j.startsWith("ui_")), /jump/i);
  if (!left || !right) throw new FeelError("no left/right input actions found; pass actions: {left, right, jump}");
  return { left, right, ...(jump ? { jump } : {}), ...(given.hit ? { hit: given.hit } : {}) };
}

const toSamples = (list: ProbeSample[]): Sample[] => list.map((s) => ({ frame: s.frame, x: s.x, y: s.y, vx: s.vx, vy: s.vy, onFloor: s.onFloor }));
const round = (v: number, digits = 3) => Math.round(v * 10 ** digits) / 10 ** digits;

/** Everything the base sweep shows, as metrics, plus the frames the ledge cycle left and landed. */
export function analyzeSweep(byCycle: Map<CycleName, ProbeSample[]>, hz: number, dim: Dimension, tile?: number): { values: Record<string, number>; arcs: FeelReport["arcs"]; leave?: number; land?: number; v0?: number; notes: { probe: string; why: string }[] } {
  const values: Record<string, number> = {};
  const notes: { probe: string; why: string }[] = [];
  const arcs: FeelReport["arcs"] = {};
  const S = SETTLE;
  const eps = ARENA[dim].epsilon;
  const run = byCycle.get("run");
  if (run?.length) {
    const t = toSamples(run);
    if (!t.find((s) => s.frame === S - 1)?.onFloor) notes.push({ probe: "move", why: "the actor was not standing on the arena floor when the input started (is its collision mask set?)" });
    const lat = latencyFrames(t, S, "x", eps);
    if (lat < 0) notes.push({ probe: "move", why: "the actor did not move when left was held" });
    else {
      values.latency_frames = lat;
      const held = t.filter((s) => s.frame >= S && s.frame < S + 60);
      const top = Math.max(...held.map((s) => -s.vx));
      if (top > 0) {
        values.top_speed = round(top, 2);
        const fast = held.find((s) => -s.vx >= 0.9 * top);
        if (fast) values.accel_frames = fast.frame - S;
        const stop = t.find((s) => s.frame >= S + 60 && Math.abs(s.vx) <= 0.1 * top);
        if (stop) values.stop_frames = stop.frame - (S + 60);
        const turn = byCycle.get("turn");
        const back = turn && toSamples(turn).find((s) => s.frame >= S + 60 && s.vx >= 0.9 * top);
        if (back) values.turn_frames = back.frame - (S + 60);
      }
      // Camera: when it first follows, and how smooth it is while running.
      const cam = run.filter((s) => s.camX !== undefined);
      if (cam.length > 10) {
        const firstCam = cam.find((s, i) => i > 0 && s.frame >= S && Math.hypot(s.camX! - cam[i - 1]!.camX!, s.camY! - cam[i - 1]!.camY!) > eps);
        if (firstCam) values.camera_lag_frames = Math.max(0, firstCam.frame - (S + lat));
        values.camera_jerk = round(cameraJerk(cam.filter((s) => s.frame >= S && s.frame < S + 120).map((s) => ({ x: s.camX!, y: s.camY! })), hz), 1);
      } else notes.push({ probe: "camera", why: "no active Camera2D/Camera3D in the actor scene" });
    }
  }
  let v0: number | undefined;
  const jump = byCycle.get("jump");
  if (jump?.length) {
    const t = toSamples(jump);
    const arc = jumpArc(t, hz);
    if (!arc) notes.push({ probe: "jump", why: "the actor did not leave the floor when jump was held" });
    else {
      arcs.full = arc;
      v0 = arc.v0;
      values.jump_latency_frames = Math.max(0, arc.takeoff - S);
      values.apex = round(arc.apex, 3);
      if (tile) values.apex_tiles = round(arc.apex / tile, 3);
      values.time_to_apex = round(arc.timeToApex, 4);
      if (arc.airtime !== undefined) values.airtime = round(arc.airtime, 4);
      values.gravity_ratio = round(arc.gravityRatio, 3);
      values.apex_hang = arc.apexHang;
      const tap = byCycle.get("tap");
      const tapArc = tap?.length ? jumpArc(toSamples(tap), hz) : undefined;
      if (tapArc) {
        arcs.tap = tapArc;
        values.jump_cut_ratio = round(tapArc.apex / arc.apex, 3);
      }
    }
  }
  let leave: number | undefined;
  let land: number | undefined;
  const ledge = byCycle.get("ledge");
  if (ledge?.length) {
    const t = toSamples(ledge);
    leave = t.find((s) => s.frame > S && !s.onFloor)?.frame;
    if (leave !== undefined) land = t.find((s) => s.frame > leave! && s.onFloor)?.frame;
    if (leave === undefined) notes.push({ probe: "coyote", why: "holding right never took the actor off the arena's ledge" });
    else if (land === undefined) notes.push({ probe: "buffer", why: "the actor never landed on the arena's lower floor" });
  }
  const hit = byCycle.get("hit");
  if (hit?.length) {
    const slowed = hit.filter((s) => s.frame >= S && s.frame <= S + 90 && (s.timeScale < 0.999 || s.paused)).length;
    values.hitstop_ms = round((slowed * 1000) / hz, 1);
  }
  return { values, arcs, ...(leave !== undefined ? { leave } : {}), ...(land !== undefined ? { land } : {}), ...(v0 !== undefined ? { v0 } : {}), notes };
}

/** Coyote and buffer windows from the second sweep. */
export function analyzeWindows(trials: { kind: "coyote" | "buffer"; k: number; press: number }[], byCycle: ProbeSample[][], land: number | undefined, threshold: number): { coyote?: number; buffer?: number } {
  const out: { coyote?: number; buffer?: number } = {};
  for (const kind of ["coyote", "buffer"] as const) {
    const list = trials.map((t, i) => ({ ...t, i })).filter((t) => t.kind === kind);
    if (!list.length) continue;
    const results = list.map((t) => {
      const traj = toSamples(byCycle[t.i] ?? []);
      const from = kind === "coyote" ? t.press : (land ?? t.press);
      return { offset: t.k, triggered: jumpTriggered(traj, from, 3, threshold) };
    });
    out[kind] = Math.max(0, windowFrames(results));
  }
  return out;
}

/** Frame pacing from a display run's clock: deltas between frames. */
export function pacing(samples: ProbeSample[]): Record<string, number> {
  const deltas: number[] = [];
  for (let i = 1; i < samples.length; i++) deltas.push(samples[i]!.usec - samples[i - 1]!.usec);
  if (deltas.length < 10) return {};
  const s = stats(deltas);
  const sorted = [...deltas].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)]!;
  const mean = deltas.reduce((a, b) => a + b, 0) / deltas.length;
  const sd = Math.sqrt(deltas.reduce((a, b) => a + (b - mean) ** 2, 0) / deltas.length);
  const gpu = samples.map((x) => x.gpuMs).filter((v): v is number => v !== undefined);
  return {
    frame_ms_p50: s.p50,
    frame_ms_p95: s.p95,
    frame_jitter_ms: round(sd / 1000, 2),
    late_frames_pct: round((100 * deltas.filter((d) => Math.abs(d - median) > 2000).length) / deltas.length, 1),
    doubled_frames: deltas.filter((d) => d >= 1.5 * median).length,
    ...(gpu.length ? { gpu_ms_p95: round([...gpu].sort((a, b) => a - b)[Math.floor(0.95 * (gpu.length - 1))]!, 2) } : {}),
  };
}

/** A hint per metric outside its range: what to change, with numbers where the physics gives them. */
export function feelHints(metrics: FeelMetric[], arcs: FeelReport["arcs"], hz: number): string[] {
  const out: string[] = [];
  const m = (name: string) => metrics.find((x) => x.name === name);
  const bad = (x?: FeelMetric) => x && (x.verdict === "low" || x.verdict === "high");
  const tta = m("time_to_apex");
  if (bad(tta) && arcs.full && tta!.target) {
    const lo = tta!.target[0] ?? tta!.value;
    const hi = tta!.target[1] ?? tta!.value;
    const t = (lo + hi) / 2;
    const h = arcs.full.apex;
    out.push(`time_to_apex ${tta!.value}s: to keep the height (${round(h, 1)}) and peak at ${round(t, 3)}s, use launch speed ${round((2 * h) / t, 1)} and rise gravity ${round((2 * h) / t ** 2, 1)} (v0 = 2h/t, g = 2h/t^2)`);
  }
  const gr = m("gravity_ratio");
  if (bad(gr) && arcs.full && gr!.target) {
    const want = gr!.target[0] !== null && gr!.value < gr!.target[0] ? gr!.target[0] : (gr!.target[1] ?? gr!.value);
    out.push(`gravity_ratio ${gr!.value}: use a separate fall gravity of about ${round(arcs.full.riseGravity * want, 1)} (${want}x the rise gravity ${round(arcs.full.riseGravity, 1)}) once velocity points down`);
  }
  for (const [name, text] of [
    ["coyote_frames", "count the frames since the actor was last on the floor and allow a jump while that count is within the window"],
    ["buffer_frames", "remember a jump press for some frames and jump on the first frame on the floor within them"],
    ["latency_frames", "read input and set velocity in the same _physics_process before move_and_slide(), with no smoothing on the first frame"],
    ["jump_latency_frames", "apply the jump velocity in the frame the press is seen (is_action_just_pressed in _physics_process)"],
    ["accel_frames", "raise the acceleration (move_toward step) so top speed comes in fewer frames"],
    ["stop_frames", "raise the friction/deceleration when no direction is held"],
    ["turn_frames", "use a higher deceleration (turn speed) when the input points against the velocity"],
    ["jump_cut_ratio", "cut the upward velocity (e.g. halve it) when jump is released while rising, for a variable jump"],
    ["hitstop_ms", `slow Engine.time_scale (or pause the actor) for the hit-stop window, ${round(1000 / hz, 1)} ms per physics frame`],
  ] as const) {
    const x = m(name);
    if (bad(x)) out.push(`${name} ${x!.value} (${x!.verdict}): ${text}`);
  }
  return out;
}

/** The CSV of probe samples, one line per frame. */
function curvesCsv(cycles: { name: string; samples: ProbeSample[] }[]): string {
  const lines = ["cycle,frame,x,y,vx,vy,floor,cam_x,cam_y,time_scale"];
  for (const c of cycles) for (const s of c.samples) lines.push([c.name, s.frame, s.x, s.y, s.vx, s.vy, s.onFloor ? 1 : 0, s.camX ?? "", s.camY ?? "", s.timeScale].join(","));
  return `${lines.join("\n")}\n`;
}

const ARENA_DIR = ".godot/godotwright/feel";

export async function feel(path: string, options: FeelOptions = {}): Promise<FeelReport> {
  const root = projectRootOf(path);
  const config = loadFeelConfig(root);
  const genre = options.genre ?? config.genre ?? "platformer";
  if (!GENRES.includes(genre)) throw new FeelError(`genre must be one of ${GENRES.join(", ")}`);
  const tile = options.tile ?? config.tile;
  const probes = new Set<FeelProbe>(options.probes?.length ? options.probes : FEEL_PROBES.filter((p) => p !== "pacing" || options.display));
  if (options.display) probes.add("pacing");
  const actor = findActor(root, { ...(options.actor ?? config.actor ? { actor: options.actor ?? config.actor } : {}), ...(options.scene ? { scene: options.scene } : {}) });
  const actions = pickActions(root, { ...config.actions, ...options.actions }, actor.script);
  const settings = parseProjectSettings(readFileSync(join(root, "project.godot"), "utf8"));
  const hz = Number(settings.values["physics/common/physics_ticks_per_second"] ?? 60) || 60;
  const play = options.play ?? playScene;
  const unmeasured: FeelReport["unmeasured"] = [];
  if (!actions.jump && (probes.has("jump") || probes.has("coyote") || probes.has("buffer"))) unmeasured.push({ probe: "jump", why: "no jump action found; pass actions.jump" });
  if (probes.has("hitstop") && !actions.hit && options.probes?.includes("hitstop")) unmeasured.push({ probe: "hitstop", why: "pass actions.hit (the attack input) to measure hit-stop" });

  const dir = join(root, ...ARENA_DIR.split("/"));
  mkdirSync(dir, { recursive: true });
  const arenaFile = join(dir, "arena.tscn");
  writeFileSync(arenaFile, arenaScene(actor.scene, actor.dimension, actor.mask));
  const arena = `res://${ARENA_DIR}/arena.tscn`;
  const timeoutMs = options.timeoutMs ?? 5 * 60_000;
  const diagnostics: Diagnostic[] = [];
  const keep = (r: PlayReport) => {
    for (const d of r.diagnostics) if (d.severity === "error" && !diagnostics.some((x) => x.message === d.message && x.file === d.file && x.line === d.line)) diagnostics.push(d);
  };
  const values: Record<string, number> = {};
  const curves: { name: string; samples: ProbeSample[] }[] = [];
  let arcs: FeelReport["arcs"] = {};
  try {
    const want = { move: probes.has("move") || probes.has("camera"), jump: probes.has("jump") || probes.has("coyote") || probes.has("buffer"), ledge: Boolean(actions.jump) && (probes.has("coyote") || probes.has("buffer")), hit: probes.has("hitstop") && Boolean(actions.hit) };
    const base = baseSweep(actions, want);
    if (base.timelines.length) {
      const r = await play(root, { godot: options.godot, scene: arena, frames: CYCLE_FRAMES, cycles: { count: base.timelines.length, frames: CYCLE_FRAMES, timelines: base.timelines }, probe: { node: "Actor" }, import: options.import !== false, timeoutMs });
      keep(r);
      if (!r.finished) throw new FeelError(`the sweep did not finish in Godot${r.diagnostics[0] ? `: ${r.diagnostics[0].message}` : ""}`);
      if (!r.probe?.length) throw new FeelError(`the arena ran but the actor printed no samples: did ${actor.scene} load in the arena?${r.diagnostics[0] ? ` ${r.diagnostics[0].message}` : ""}`);
      const byCycle = new Map<CycleName, ProbeSample[]>();
      base.names.forEach((name, i) => {
        const samples = (r.probe ?? []).filter((s) => s.cycle === i);
        byCycle.set(name, samples);
        curves.push({ name, samples });
      });
      const a = analyzeSweep(byCycle, hz, actor.dimension, tile);
      Object.assign(values, a.values);
      arcs = a.arcs;
      unmeasured.push(...a.notes.filter((n) => probes.has(n.probe as FeelProbe) || n.probe === "move"));
      if (!probes.has("move")) for (const k of ["latency_frames", "accel_frames", "stop_frames", "turn_frames", "top_speed"]) delete values[k];
      if (!probes.has("camera")) for (const k of ["camera_lag_frames", "camera_jerk"]) delete values[k];
      if (!probes.has("jump")) for (const k of ["jump_latency_frames", "apex", "apex_tiles", "time_to_apex", "airtime", "gravity_ratio", "apex_hang", "jump_cut_ratio"]) delete values[k];
      if (actions.jump && (probes.has("coyote") || probes.has("buffer")) && a.leave !== undefined) {
        const sweep = windowSweep(actions, a.leave, a.land);
        const wanted = sweep.trials.map((t, i) => ({ t, i })).filter(({ t }) => probes.has(t.kind));
        if (wanted.length) {
          const w = await play(root, { godot: options.godot, scene: arena, frames: CYCLE_FRAMES, cycles: { count: wanted.length, frames: CYCLE_FRAMES, timelines: wanted.map(({ i }) => sweep.timelines[i]!) }, probe: { node: "Actor" }, import: false, timeoutMs });
          keep(w);
          const by = wanted.map((_, i) => (w.probe ?? []).filter((s) => s.cycle === i));
          const threshold = 0.3 * (a.v0 ?? ARENA[actor.dimension].jumpSpeed / 0.3);
          const win = analyzeWindows(wanted.map(({ t }) => t), by, a.land, threshold);
          if (win.coyote !== undefined) values.coyote_frames = win.coyote;
          if (win.buffer !== undefined) values.buffer_frames = win.buffer;
          if (probes.has("buffer") && win.buffer === undefined) unmeasured.push({ probe: "buffer", why: "the fall from the ledge is too short to press before landing without coyote time" });
        }
      }
    }
    if (probes.has("pacing")) {
      if (!options.display) unmeasured.push({ probe: "pacing", why: "pacing needs display: true (a screen and the project's renderer)" });
      else {
        const L = actions.left;
        const R = actions.right;
        const r = await play(root, { godot: options.godot, scene: arena, frames: 300, display: true, input: `${SETTLE} press ${L}; 160 release ${L}; 160 press ${R}; 280 release ${R}`, probe: { node: "Actor" }, import: false, timeoutMs });
        keep(r);
        Object.assign(values, pacing((r.probe ?? []).filter((s) => s.frame >= SETTLE)));
      }
    }
  } finally {
    rmSync(arenaFile, { force: true });
  }

  const targets = targetsFor(genre, config.targets);
  const metrics: FeelMetric[] = Object.keys(METRICS)
    .filter((name) => values[name] !== undefined)
    .map((name) => {
      const info = METRICS[name]!;
      const target = targets[name];
      return { name, value: values[name]!, unit: info.unit, ...(target ? { target } : {}), verdict: info.gates ? verdictOf(values[name]!, target) : "info", gates: info.gates };
    });
  let curvesFile: string | undefined;
  if (curves.length) {
    curvesFile = join(dir, "curves.csv");
    writeFileSync(curvesFile, curvesCsv(curves));
  }
  const report: FeelReport = {
    actor: actor.scene,
    dimension: actor.dimension,
    type: actor.type,
    physicsHz: hz,
    genre,
    actions,
    metrics,
    unmeasured,
    arcs,
    ...(curvesFile ? { curves: curvesFile } : {}),
    hints: feelHints(metrics, arcs, hz),
    diagnostics,
    failed: diagnostics.length > 0 || metrics.some((m) => m.gates && (m.verdict === "low" || m.verdict === "high")),
  };
  if (options.save) report.saved = await saveFeel(root, report, actor, options);
  return report;
}

/**
 * Keeps the measured jump as a scenario in the level: jump at frame `SETTLE` held 60 frames, and claims on the height
 * at the apex frame (within 2% of the jump) and on landing, so `godotwright ci` catches a change to the jump.
 */
async function saveFeel(root: string, report: FeelReport, actor: ActorInfo, options: FeelOptions): Promise<{ file?: string; ok: boolean; message?: string }> {
  const name = options.save!;
  const settings = parseProjectSettings(readFileSync(join(root, "project.godot"), "utf8"));
  const level = options.scene ? resolveScenePath(root, options.scene) : settings.mainScene ? resolveScenePath(root, settings.mainScene) : undefined;
  if (!level) return { ok: false, message: "save needs a level the actor is in: pass scene" };
  const node = actor.node ?? instanceIn(root, level, actor.scene);
  if (!node) return { ok: false, message: `save: ${actor.scene} is not instanced in ${level}; pass the scene the actor plays in` };
  if (!report.actions.jump) return { ok: false, message: "save: no jump action" };
  const play = options.play ?? playScene;
  const J = report.actions.jump;
  const input = `${SETTLE} press ${J}; ${SETTLE + 60} release ${J}`;
  const r = await play(root, { godot: options.godot, scene: level, frames: SETTLE + 150, probe: { node }, input, import: false });
  const t = toSamples(r.probe ?? []);
  if (!t.find((s) => s.frame === SETTLE - 1)?.onFloor) return { ok: false, message: `save: ${node} is not standing on the floor at frame ${SETTLE - 1} in ${level}` };
  const arc = jumpArc(t, report.physicsHz);
  if (!arc) return { ok: false, message: `save: ${node} did not jump in ${level}` };
  const apexSample = t.find((s) => s.frame === arc.apexFrame)!;
  // The probe writes 3D as 2D (y is minus the height); the scenario reads the node itself.
  const prop = "global_position.y";
  const y = report.dimension === "3d" ? -apexSample.y : apexSample.y;
  const tol = Math.max(Math.abs(arc.apex) * 0.02, report.dimension === "3d" ? 0.01 : 0.5);
  const expect = [`${node}.${prop} >= ${round(y - tol, 3)} @ ${arc.apexFrame}`, `${node}.${prop} <= ${round(y + tol, 3)} @ ${arc.apexFrame}`];
  const landing = t.find((s) => s.frame > arc.apexFrame && s.onFloor);
  if (landing) expect.push(`${node}.is_on_floor() == true @ ${Math.min(landing.frame + 2, SETTLE + 149)}`);
  let result: SaveResult;
  try {
    result = await saveScenario(root, { name, scene: level, input, frames: SETTLE + 150, expect }, { ...(options.godot ? { godot: options.godot } : {}), ...(options.overwrite ? { overwrite: true } : {}) });
  } catch (error) {
    return { ok: false, message: (error as Error).message };
  }
  return result.file ? { ok: true, file: result.file } : { ok: false, message: `save: the scenario did not pass when run again (${result.result.results.filter((e) => !e.ok).map((e) => e.expect).join("; ")})` };
}
