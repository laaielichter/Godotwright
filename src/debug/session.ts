import { PlayError } from "../play/play.js";
import { projectRootOf } from "../scan/scan.js";
import { resolveBreakpoint, type Breakpoint } from "./breakpoints.js";
import { checkVersion, formatDiagnosticsOf, formatStop, formatTrace, prepare, walk, type DebugOptions } from "./debug.js";
import { DebugRun, type DebugStop } from "./run.js";

/**
 * A debugged game that stands still between calls: the MCP server (and `godotwright debug --interactive`) keeps the
 * connection, so an agent can look, step and ask, one call at a time. One game per project; it ends when nobody asks
 * anything for a while, and with the process that holds it.
 */

export const DEBUG_OPS = ["start", "step", "next", "out", "continue", "pause", "look", "eval", "break", "clear", "stop"] as const;
export type DebugOp = (typeof DEBUG_OPS)[number];

export interface DebugCall {
  /** step and next: lines to run (default 1). */
  count?: number;
  /** eval: the expressions; look: the frame of the call stack, 0 is the innermost. */
  exprs?: string[];
  level?: number;
  /** break and clear: places. */
  breaks?: string[];
  /** Seconds to wait for the next stop (default 30). */
  waitSeconds?: number;
}

export interface DebugAnswer {
  state: "stopped" | "running" | "ended";
  text: string;
  stop?: DebugStop;
}

type At = NonNullable<Awaited<ReturnType<DebugRun["next"]>>>;

interface Live {
  run: DebugRun;
  at?: At;
  breakpoints: Breakpoint[];
  idle?: NodeJS.Timeout;
  idleMs: number;
  /** Calls take turns: two at once would read each other's answers. */
  turn: Promise<unknown>;
}

const games = new Map<string, Live>();
const IDLE_MS = 10 * 60_000;
/** Lines run one by one to leave a function, for a Godot that has no step out. */
const OUT_LINES = 2000;

function touch(root: string, live: Live): void {
  clearTimeout(live.idle);
  live.idle = setTimeout(() => void end(root, live), live.idleMs);
  live.idle.unref();
}

async function end(root: string, live: Live): Promise<void> {
  clearTimeout(live.idle);
  if (games.get(root) === live) games.delete(root);
  await live.run.stop();
}

/** Ends every debugged game this process holds. */
export async function stopDebugSessions(): Promise<void> {
  await Promise.all([...games].map(([root, live]) => end(root, live)));
}

export async function startDebugSession(path: string, options: DebugOptions & { waitSeconds?: number; idleMs?: number } = {}): Promise<DebugAnswer> {
  const { root, scripts, breakpoints } = prepare(path, options.breaks ?? []);
  noLogs(breakpoints);
  const old = games.get(root);
  if (old) await end(root, old);
  const frames = options.frames ?? 36_000;
  // The game outlives this call, so the call's own cancel must not end it later: DebugRun reads the run context.
  const run = await DebugRun.start(
    root,
    scripts,
    {
      ...(options.godot ? { godot: options.godot } : {}),
      ...(options.scene ? { scene: options.scene } : {}),
      ...(options.input ? { input: options.input } : {}),
      frames,
      every: frames,
      timeoutMs: options.timeoutMs ?? 6 * 60 * 60_000,
    },
    breakpoints,
    { detached: true },
  );
  const live: Live = { run, breakpoints, idleMs: options.idleMs ?? IDLE_MS, turn: Promise.resolve() };
  games.set(root, live);
  touch(root, live);
  void run.done.then(() => {
    clearTimeout(live.idle);
  });
  try {
    checkVersion(run, breakpoints);
    return await arrive(root, live, options.waitSeconds ?? 60, options.eval);
  } catch (error) {
    await end(root, live);
    throw error;
  }
}

function noLogs(breakpoints: readonly Breakpoint[]): void {
  const log = breakpoints.find((b) => b.log);
  if (log) throw new PlayError(`"${log.spec}": log is for op run, which writes the values down and goes on; here the game stops, so ask with eval`);
}

/** Waits for the next stop that counts (a breakpoint whose condition holds, or an error) and tells about it. */
async function arrive(root: string, live: Live, waitSeconds: number, exprs: readonly string[] = []): Promise<DebugAnswer> {
  const until = Date.now() + waitSeconds * 1000;
  live.at = undefined;
  for (;;) {
    const at = await live.run.next(Math.max(1, until - Date.now()));
    if (!at) return missing(root, live, waitSeconds);
    const top = at.stack[0];
    if (top && /^Breakpoint/.test(at.stop.reason)) {
      const here = live.breakpoints.filter((b) => b.file === top.file && b.line === top.line);
      // A line with conditions only counts when one of them holds.
      if (here.length && here.every((b) => b.condition)) {
        let holds = false;
        for (const b of here) holds ||= await live.run.holds(b.condition!);
        if (!holds) {
          live.run.link.go("continue");
          continue;
        }
      }
    }
    live.at = at;
    const stop = await live.run.describe(at, exprs);
    return { state: "stopped", stop, text: `${formatStop(stop).join("\n")}\n` };
  }
}

async function missing(root: string, live: Live, waitSeconds: number): Promise<DebugAnswer> {
  if (live.run.running) return { state: "running", text: `the game runs on, no stop in ${waitSeconds} s${live.run.frame !== undefined ? ` (frame ${live.run.frame})` : ""}: op pause stops it where it is, op break sets a breakpoint, op continue waits longer\n` };
  games.delete(root);
  const report = live.run.finished();
  return { state: "ended", text: `the game ended${report.finished ? ` after ${report.frames} frames` : ""}\n${formatDiagnosticsOf(report)}` };
}

export async function debugSession(path: string, op: Exclude<DebugOp, "start">, call: DebugCall = {}): Promise<DebugAnswer> {
  const root = projectRootOf(path);
  const live = games.get(root);
  if (!live) throw new PlayError("no debugged game here: start one with op start and a breakpoint");
  touch(root, live);
  const turn = live.turn.catch(() => {}).then(() => answer(root, live, op, call));
  live.turn = turn;
  try {
    return await turn;
  } finally {
    if (games.get(root) === live) touch(root, live);
  }
}

async function answer(root: string, live: Live, op: Exclude<DebugOp, "start">, call: DebugCall): Promise<DebugAnswer> {
  const { run } = live;
  const wait = call.waitSeconds ?? 30;
  if (op === "stop") {
    await end(root, live);
    return { state: "ended", text: "the game was stopped\n" };
  }
  if (op === "break" || op === "clear") {
    if (!call.breaks?.length) throw new PlayError(`${op} needs a place, e.g. "player.gd:42"`);
    const points = call.breaks.map((b) => resolveBreakpoint(run.scripts, b));
    noLogs(points);
    checkVersion(run, points);
    for (const p of points) {
      live.breakpoints = live.breakpoints.filter((b) => b.file !== p.file || b.line !== p.line);
      if (op === "break") live.breakpoints.push(p);
      run.link.breakpoint(p.file, p.line, op === "break");
    }
    const list = live.breakpoints.map((b) => `  ${b.file}:${b.line} | ${b.code}${b.condition ? `   if ${b.condition}` : ""}`);
    return { state: live.at ? "stopped" : "running", text: list.length ? `breakpoints:\n${list.join("\n")}\n` : "no breakpoints\n" };
  }
  if (op === "pause") {
    if (!live.at) run.pause();
    return live.at ? tell(live, call) : arrive(root, live, wait, call.exprs);
  }
  if (op === "continue") {
    if (live.at) await run.resume();
    return arrive(root, live, wait, call.exprs);
  }
  if (!live.at) {
    // It may have stopped since the last call.
    const now = await arrive(root, live, 0.05, call.exprs);
    if (now.state !== "stopped") return now;
  }
  const at = live.at!;
  if (op === "look") return tell(live, call);
  if (op === "eval") {
    if (!call.exprs?.length) throw new PlayError("eval needs an expression");
    const level = levelOf(at, call.level);
    const asked = await run.ask(call.exprs, level, run.canEvaluate || run.inCSharp ? undefined : await run.link.variables(level));
    return { state: "stopped", text: `${asked.map((a) => `${a.expr} -> ${a.value ?? a.error}`).join("\n")}\n` };
  }
  if (run.inCSharp) throw new PlayError("C# stops support look, local variables by name and continue. Stepping needs GDScript.");
  // Without a script stack (a script that does not parse) there is no line to go to.
  if (!at.stack.length) throw new PlayError("the game stands still before any script line runs: use op continue");
  if (op === "out") {
    const depth = at.stack.length;
    if (depth === 1) {
      run.link.go("continue");
      return arrive(root, live, wait, call.exprs);
    }
    live.at = undefined;
    for (let i = 0; i < OUT_LINES; i++) {
      run.link.go("next");
      const next = await run.next(wait * 1000);
      if (!next) return missing(root, live, wait);
      live.at = next;
      if (next.stack.length < depth || !/^Breakpoint/.test(next.stop.reason)) break;
    }
    return tell(live, call);
  }
  const count = call.count ?? 1;
  if (!(Number.isInteger(count) && count >= 1 && count <= 500)) throw new PlayError("count must be a whole number from 1 to 500");
  live.at = undefined;
  const walked = await walk(run, at, count, op === "step", { timeoutMs: wait * 1000 });
  const trace = formatTrace(walked).join("\n");
  if (!walked.at) {
    const gone = await missing(root, live, wait);
    return { ...gone, text: `${trace}\n${gone.text}` };
  }
  live.at = walked.at;
  const now = await tell(live, call);
  return { ...now, text: `${trace}\n\n${now.text}` };
}

function levelOf(at: At, level = 0): number {
  if (level < 0 || level >= Math.max(1, at.stack.length)) throw new PlayError(`the call stack has ${at.stack.length} frames: level is 0 to ${at.stack.length - 1}`);
  return level;
}

async function tell(live: Live, call: DebugCall): Promise<DebugAnswer> {
  const at = live.at!;
  const level = levelOf(at, call.level);
  if (level) {
    const entry = at.stack[level]!;
    const { locals, members } = await live.run.look(entry, level);
    const asked = await live.run.ask(call.exprs ?? [], level);
    const stop: DebugStop = { kind: "step", file: entry.file, line: entry.line, func: entry.func, code: live.run.scripts.code(entry.file, entry.line), ...(live.run.frame !== undefined ? { frame: live.run.frame } : {}), locals, members, asked, callers: at.stack.slice(level + 1) };
    return { state: "stopped", stop, text: `${formatStop(stop).join("\n")}\n` };
  }
  const stop = await live.run.describe(at, call.exprs ?? [], "step");
  return { state: "stopped", stop, text: `${formatStop(stop).join("\n")}\n` };
}
