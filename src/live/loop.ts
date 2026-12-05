import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Diagnostic } from "../check/log.js";
import { editorCall } from "../editor/bridge.js";
import { playCursor, readGameLog } from "../logs/logs.js";
import { look, type LookTarget } from "../look/look.js";
import { diffImages } from "../screenshot/diff.js";
import { decodePng, encodePng } from "../screenshot/png.js";
import { readSession, reloadScripts, request } from "../session/session.js";
import { liveCall, pickGame } from "./client.js";
import { LIVE_DIR } from "./discovery.js";
import { msStats } from "./live.js";

/**
 * The auto-loop: what the agent's edit did to the running game, without a tool call. Before an edit of a Godot file
 * (the pre-edit hook) it freezes the game the user runs (F5, with the live addon) and keeps a picture, the frame times
 * and the monitors. After the edit (the post-edit hook, once the review passed) it reloads the script, or names the
 * restart a scene or resource needs, lets 10 frames or more run, and compares: new errors in the game's log, the
 * pixels that changed (where, and a diff picture), p95 frame time, draw calls, video memory and nodes. Only what
 * changed goes back, in a few lines; new errors block. Without a live game a running godot_session (headless: no
 * pixels or GPU) is used, else nothing. Every step has a budget (3 s) and fails open: a hook never hangs the agent.
 * godotwright.json `"live": {"loop": "off"}` or GODOTWRIGHT_LIVE=0 turns it off.
 */

export type LoopMode = "auto" | "off";
export const LOOP_BUDGET_MS = 3000;
/** At most this many lines go back to the agent. */
export const LOOP_MAX_LINES = 12;

/** godotwright.json "live": {"loop": "auto"|"off"} in the project or a folder above it; GODOTWRIGHT_LIVE=0 wins. */
export function loopMode(root: string, env: NodeJS.ProcessEnv = process.env): LoopMode {
  if (env["GODOTWRIGHT_LIVE"]?.trim() === "0") return "off";
  let dir = root;
  for (let i = 0; i < 32; i++) {
    const file = join(dir, "godotwright.json");
    if (existsSync(file)) {
      try {
        const live = (JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>)["live"];
        const loop = live && typeof live === "object" ? (live as Record<string, unknown>)["loop"] : undefined;
        if (loop === "off" || loop === "auto") return loop;
      } catch {
        // Not JSON: the default holds.
      }
    }
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return "auto";
}

/** A game the loop talks to: the live game, or a headless session. */
export interface LoopTarget {
  kind: "live" | "session";
  pid: number;
  adapter?: string;
  /** One op; resolves with its result, rejects when the game refuses or does not answer in time. */
  call(op: string, args: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>>;
  /** Session only: reload scripts, with the errors the session printed. */
  reload?(files: string[]): Promise<{ result: Record<string, unknown>; diagnostics: Diagnostic[] }>;
}

export interface LoopOptions {
  userDir?: string;
  budgetMs?: number;
  /** For tests: the game, instead of looking for one. */
  target?: LoopTarget | null;
  /** For tests: the errors in the game's log since a cursor, instead of reading the log. */
  errorsSince?: (cursor: string | undefined) => Diagnostic[];
  cursor?: () => string | undefined;
  /** For tests: restart through the editor bridge (default editorCall stop/play). */
  restart?: (scene: string | undefined) => Promise<boolean>;
  /** Run look before and after an edit of lights, environment or 3D nodes (default when the file names them). */
  look?: boolean;
}

/** The live game, else a running session, else none. */
export function findLoopTarget(root: string, options: { userDir?: string } = {}): LoopTarget | undefined {
  try {
    const game = pickGame(root, options.userDir ? { userDir: options.userDir } : {});
    return {
      kind: "live",
      pid: game.pid,
      ...(game.adapter ? { adapter: game.adapter } : {}),
      call: async (op, args, timeoutMs) => (await liveCall(root, op, args, { timeoutMs, instance: game.pid, ...(options.userDir ? { userDir: options.userDir } : {}) })).result as Record<string, unknown>,
    };
  } catch {
    // No live game: try a session.
  }
  const info = readSession(root);
  if (!info) return undefined;
  return {
    kind: "session",
    pid: info.pid,
    call: async (op, args, timeoutMs) => {
      const reply = await request(info, op, args, timeoutMs);
      if (reply["ok"] === false) throw new Error(String(reply["error"] ?? `the session refused ${op}`));
      return reply;
    },
    reload: async (files) => {
      const r = await reloadScripts(root, files);
      return { result: r.reply, diagnostics: r.diagnostics };
    },
  };
}

/** What the loop keeps from before an edit (in the hook's state file). */
export interface LoopSnapshot {
  kind: "live" | "session";
  pid: number;
  res: string;
  at: number;
  frozen?: boolean;
  shot?: string;
  p95?: number;
  monitors?: Record<string, number>;
  cursor?: string;
  look?: { score: number; verdicts: string[] };
}

/** Files whose edit may change how the 3D scene looks: lights, environment, sky, cameras, 3D nodes. */
const LOOK_FILE = /\b(?:DirectionalLight3D|OmniLight3D|SpotLight3D|WorldEnvironment|Environment|Sky|CameraAttributes|Camera3D|Node3D|MeshInstance3D|StandardMaterial3D)\b/;

function wantsLook(root: string, res: string, options: LoopOptions): boolean {
  if (options.look !== undefined) return options.look;
  if (!/\.(tscn|tres)$/.test(res)) return false;
  try {
    return LOOK_FILE.test(readFileSync(join(root, res.slice("res://".length)), "utf8"));
  } catch {
    return false;
  }
}

/** The folder of the loop's pictures. */
function shotDir(root: string): string {
  const dir = join(root, ...LIVE_DIR.split("/"), "loop");
  mkdirSync(dir, { recursive: true });
  return dir;
}

const shotName = (res: string, when: string) => `${res.replace(/^res:\/\//, "").replace(/[^A-Za-z0-9._-]+/g, "_")}.${when}.png`;

function numbers(o: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (o && typeof o === "object") for (const [k, v] of Object.entries(o as Record<string, unknown>)) if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
  return out;
}

/** Runs `step` when there is time left; a failure or the clock ends the steps, never the hook. */
class Budget {
  constructor(readonly until: number) {}
  left(): number {
    return this.until - Date.now();
  }
  async run<T>(minMs: number, step: (timeoutMs: number) => Promise<T>): Promise<T | undefined> {
    const left = this.left();
    if (left < minMs) return undefined;
    try {
      return await step(left);
    } catch {
      return undefined;
    }
  }
}

/** Before an edit: freeze the game, keep a picture, the frame times and the monitors. Undefined when there is no game. */
export async function loopBefore(root: string, res: string, options: LoopOptions = {}): Promise<LoopSnapshot | undefined> {
  const budget = new Budget(Date.now() + (options.budgetMs ?? LOOP_BUDGET_MS));
  const target = options.target === undefined ? findLoopTarget(root, options) : (options.target ?? undefined);
  if (!target) return undefined;
  const snap: LoopSnapshot = { kind: target.kind, pid: target.pid, res, at: Date.now() };
  if (target.kind === "session") {
    const m = await budget.run(100, (t) => target.call("monitors", {}, t));
    if (m) snap.monitors = numbers(m["monitors"]);
    return snap;
  }
  // The frames before the freeze: the last second, as the game ran.
  const perf = await budget.run(200, (t) => target.call("perf", { seconds: 1 }, t));
  if (perf) {
    const frames = ((perf["samples"] as Record<string, number[]> | undefined)?.["frame_ms"] ?? []).map(Number);
    if (frames.length) snap.p95 = msStats(frames).p95;
    snap.monitors = numbers(perf["monitors"]);
  }
  snap.cursor = options.cursor ? options.cursor() : playCursor(root, options.userDir ? { userDir: options.userDir } : {});
  const frozen = await budget.run(100, (t) => target.call("freeze", { on: true }, t));
  if (frozen) snap.frozen = true;
  const shot = await budget.run(300, (t) => target.call("screenshot", { scale: 0.5, out: join(shotDir(root), shotName(res, "before")) }, t));
  if (shot && typeof shot["file"] === "string") snap.shot = shot["file"];
  if (wantsLook(root, res, options)) {
    const l = await budget.run(1200, (t) => look(root, { target: "live" as LookTarget, instance: target.pid, shadows: false, maxNodes: 8, timeoutMs: t }));
    if (l) snap.look = { score: l.score, verdicts: l.verdicts.filter((v) => v.severity !== "info").map((v) => `${v.rule}${v.node ? ` ${v.node}` : ""}`) };
  }
  return snap;
}

export interface LoopReport {
  lines: string[];
  /** New runtime errors, or the reloaded script did not compile. */
  block: boolean;
}

const r1 = (v: number) => Math.round(v * 10) / 10;
const pct = (a: number, b: number) => (a > 0 ? Math.round(((b - a) / a) * 100) : 0);

/** The change between two monitor readings that is worth a line, by threshold. */
export function monitorDeltas(before: Record<string, number> = {}, after: Record<string, number> = {}): string[] {
  const out: string[] = [];
  const pair = (k: string) => (before[k] !== undefined && after[k] !== undefined ? [before[k]!, after[k]!] : undefined);
  const dc = pair("draw_calls");
  if (dc && Math.abs(dc[1]! - dc[0]!) >= Math.max(5, 0.1 * dc[0]!)) out.push(`draw calls ${Math.round(dc[0]!)} -> ${Math.round(dc[1]!)} (${dc[1]! > dc[0]! ? "+" : ""}${Math.round(dc[1]! - dc[0]!)})`);
  const vram = pair("video_mem_mb");
  if (vram && Math.abs(vram[1]! - vram[0]!) >= 4) out.push(`video memory ${r1(vram[0]!)} -> ${r1(vram[1]!)} MB`);
  const nodes = pair("nodes");
  if (nodes && Math.abs(nodes[1]! - nodes[0]!) >= Math.max(3, 0.02 * nodes[0]!)) out.push(`nodes ${Math.round(nodes[0]!)} -> ${Math.round(nodes[1]!)}`);
  const orphans = pair("orphan_nodes");
  if (orphans && orphans[1]! - orphans[0]! >= 10) out.push(`orphan nodes ${Math.round(orphans[0]!)} -> ${Math.round(orphans[1]!)} (a leak?)`);
  return out;
}

/** The p95 frame time change worth a line: over 20% and 1 ms. */
export function frameDelta(before: number | undefined, after: number | undefined): string | undefined {
  if (before === undefined || after === undefined || before <= 0) return undefined;
  if (Math.abs(after - before) < 1 || Math.abs(after - before) < 0.2 * before) return undefined;
  return `p95 frame ${r1(before)} -> ${r1(after)} ms (${after > before ? "+" : ""}${pct(before, after)}%)`;
}

/** The pixel change between the two pictures worth a line, and the diff picture next to them. */
export function pixelDelta(beforeFile: string, afterFile: string, scale = 0.5): string | undefined {
  const a = decodePng(readFileSync(beforeFile));
  const b = decodePng(readFileSync(afterFile));
  if (a.width !== b.width || a.height !== b.height) return `the window changed size: ${a.width}x${a.height} -> ${b.width}x${b.height}`;
  const { diff, image } = diffImages(a, b, { tolerance: 8, threshold: 0.2 });
  if (diff.ok) return undefined;
  const out = afterFile.replace(/\.after\.png$/, ".diff.png");
  try {
    writeFileSync(out, encodePng(image.width, image.height, image.rgba, 4));
  } catch {
    // The text says it all without the picture.
  }
  const k = 1 / scale;
  const box = diff.boxes[0] ?? (diff.region ? { x0: diff.region.x, y0: diff.region.y, x1: diff.region.x + diff.region.width - 1, y1: diff.region.y + diff.region.height - 1, moved: undefined } : undefined);
  const where = box ? ` in (${Math.round(box.x0 * k)},${Math.round(box.y0 * k)})-(${Math.round((box.x1 + 1) * k)},${Math.round((box.y1 + 1) * k)})${box.moved ? `, moved ${box.moved.dx * k},${box.moved.dy * k}` : ""}` : "";
  return `${diff.percent}% of pixels changed${where}${diff.moreBoxes || diff.boxes.length > 1 ? ` (${diff.boxes.length + diff.moreBoxes} areas)` : ""}; diff ${out}`;
}

const errorLine = (d: Diagnostic) => `  ${d.file ? `${d.file}${d.line ? `:${d.line}` : ""}: ` : ""}${d.message}`;

/**
 * After an edit (the review passed): reload or restart, unfreeze, let frames run, compare. Undefined when nothing worth
 * saying changed, or there is no game. `reviewFailed`: only unfreeze, the broken file is not loaded.
 */
export async function loopAfter(root: string, res: string, snap: LoopSnapshot | undefined, options: LoopOptions & { reviewFailed?: boolean } = {}): Promise<LoopReport | undefined> {
  const budget = new Budget(Date.now() + (options.budgetMs ?? LOOP_BUDGET_MS));
  const target = options.target === undefined ? findLoopTarget(root, options) : (options.target ?? undefined);
  if (!target) return undefined;
  const same = snap && snap.pid === target.pid && snap.kind === target.kind;
  const unfreeze = async () => {
    if (same && snap.frozen) await budget.run(0, (t) => target.call("freeze", { on: false }, Math.max(t, 500)));
  };
  if (options.reviewFailed) {
    await unfreeze();
    return undefined;
  }
  const lines: string[] = [];
  let block = false;
  const who = target.kind === "live" ? `the running game (pid ${target.pid})` : `the godot_session game (headless, pid ${target.pid})`;

  // 1. The change into the game: a script reloads; a scene, resource or shader needs a restart.
  if (res.endsWith(".gd")) {
    if (target.kind === "session" && target.reload) {
      const r = await budget.run(100, () => target.reload!([res]));
      if (r) {
        const failed = (r.result["failed"] as string[] | undefined) ?? [];
        const errors = r.diagnostics.filter((d) => d.severity === "error");
        if (failed.length || errors.length) {
          block = true;
          lines.push(`reload of ${res} failed in ${who}:`, ...failed.slice(0, 3).map((f) => `  ${f}`), ...errors.slice(0, 4).map(errorLine));
        }
      }
    } else {
      const r = await budget.run(100, (t) => target.call("reload", { files: [res] }, t));
      const failed = ((r?.["failed"] as string[] | undefined) ?? []).filter(Boolean);
      if (failed.length) {
        block = true;
        lines.push(`reload of ${res} failed in ${who} (the old code keeps running):`, ...failed.slice(0, 3).map((f) => `  ${f}`));
      }
      const left = ((r?.["left"] as string[] | undefined) ?? []).filter(Boolean);
      if (left.length) lines.push(`new variables ${left.slice(0, 4).join(", ")} start empty on nodes that exist: restart the game (F5) for their real start values`);
    }
  } else if (/\.(tscn|tres|gdshader|gdshaderinc)$/.test(res)) {
    await unfreeze();
    if (target.kind === "live") {
      const restart = options.restart ?? (async (scene: string | undefined) => {
        try {
          await editorCall(root, "stop", {}, { timeoutMs: 1000 });
          await editorCall(root, "play", scene ? { mode: "scene", scene } : {}, { timeoutMs: 1000 });
          return true;
        } catch {
          return false;
        }
      });
      const scene = await budget.run(100, async (t) => String((await target.call("status", {}, t))["scene"] ?? "")) ;
      const done = await budget.run(100, () => restart(scene || undefined));
      lines.push(done ? `restarted the game through the editor bridge to load ${res}; the next edit gets a picture and frame diff` : `restart needed: a running game does not load an edited ${res.slice(res.lastIndexOf(".") + 1)} file (press F5 again, or install the editor bridge so Godotwright restarts it)`);
    } else lines.push(`restart needed: the godot_session game does not load an edited ${res.slice(res.lastIndexOf(".") + 1)} file (godot_session op start with restart)`);
    return { lines: [`Live (${who}, after ${res}):`, ...lines.map((l) => `  ${l}`)].slice(0, LOOP_MAX_LINES), block: false };
  }

  // 2. Let the game run: unfreeze, then 10 frames or more.
  await unfreeze();
  const deltas: string[] = [];
  if (target.kind === "live") {
    const perf = await budget.run(300, (t) => target.call("perf", { seconds: 0.4, wait: true }, t));
    const frames = ((perf?.["samples"] as Record<string, number[]> | undefined)?.["frame_ms"] ?? []).map(Number);
    if (same && frames.length >= 5) {
      const d = frameDelta(snap.p95, msStats(frames).p95);
      if (d) deltas.push(d + (/llvmpipe|swiftshader|software/i.test(target.adapter ?? "") ? " (software GPU)" : ""));
    }
    if (same && perf) deltas.push(...monitorDeltas(snap.monitors, numbers(perf["monitors"])));
    if (same && snap.shot && existsSync(snap.shot)) {
      const shot = await budget.run(300, (t) => target.call("screenshot", { scale: 0.5, out: join(shotDir(root), shotName(res, "after")) }, t));
      if (shot && typeof shot["file"] === "string" && existsSync(shot["file"])) {
        try {
          const d = pixelDelta(snap.shot, shot["file"]);
          if (d) deltas.unshift(d);
        } catch {
          // A picture this reader cannot read: no pixel line.
        }
      }
    }
    // 3. New errors in the game's log since the edit began.
    const errors = (options.errorsSince ? options.errorsSince(snap?.cursor) : logErrors(root, snap?.cursor, options.userDir)).filter((d) => d.severity === "error");
    if (errors.length) {
      block = true;
      lines.push(`${errors.length} new error${errors.length === 1 ? "" : "s"} in ${who}:`, ...errors.slice(0, 4).map(errorLine));
    }
    if (same && snap.look && budget.left() > 1200) {
      const l = await budget.run(1200, (t) => look(root, { target: "live", instance: target.pid, shadows: false, maxNodes: 8, timeoutMs: t }));
      if (l) {
        const now = l.verdicts.filter((v) => v.severity !== "info").map((v) => `${v.rule}${v.node ? ` ${v.node}` : ""}`);
        const added = now.filter((v) => !snap.look!.verdicts.includes(v));
        const gone = snap.look.verdicts.filter((v) => !now.includes(v));
        if (added.length || gone.length || Math.abs(l.score - snap.look.score) >= 3) deltas.push(`look score ${snap.look.score} -> ${l.score}${added.length ? `; new: ${added.slice(0, 3).join(", ")}` : ""}${gone.length ? `; gone: ${gone.slice(0, 3).join(", ")}` : ""}`);
      }
    }
  } else {
    const m = await budget.run(100, (t) => target.call("monitors", {}, t));
    if (same && m) deltas.push(...monitorDeltas(snap.monitors, numbers(m["monitors"])));
  }
  if (!lines.length && !deltas.length) return undefined;
  const first = deltas.shift();
  const head = `Live (${who}, after ${res}):${block ? (first ? ` ${first}` : "") : ` 0 new errors; ${first ?? "no visible change"}`}`;
  return { lines: [head, ...deltas.map((d) => `  ${d}`), ...lines.map((l) => (l.startsWith("  ") ? l : `  ${l}`))].slice(0, LOOP_MAX_LINES), block };
}

/** Errors the game wrote to its log since the cursor (an error block written just now counts as complete). */
function logErrors(root: string, cursor: string | undefined, userDir?: string): Diagnostic[] {
  if (!cursor) return [];
  try {
    return readGameLog(root, { since: cursor, now: Date.now() + 5_000, ...(userDir ? { userDir } : {}) }).diagnostics;
  } catch {
    return [];
  }
}
