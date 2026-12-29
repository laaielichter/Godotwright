import { lessonHintsForMessages } from "../lessons/hints.js";
import { PlayError, type PlayReport } from "../play/play.js";
import { projectRootOf } from "../scan/scan.js";
import { resolveBreakpoint, Scripts, type Breakpoint } from "./breakpoints.js";
import type { StackVariable } from "./link.js";
import { DebugRun, type Asked, type DebugStop, type Shown } from "./run.js";
import { valueText } from "./variant.js";

/**
 * godot_debug: Godot's own debugger, without the editor. Runs a scene headless with an input timeline, stops at
 * breakpoints and at every script error, and says what the code held there. `debugScene` does it in one call: it stops,
 * writes down and goes on by itself; src/debug/session.ts keeps a game standing still between calls.
 */

export interface DebugOptions {
  godot?: string;
  scene?: string;
  input?: string;
  /** Frames to run (default 300). */
  frames?: number;
  /** "player.gd:42", "Player.take_damage if amount > 5", "enemy.gd:30 log hp, target". */
  breaks?: string[];
  /** Expressions to work out at every stop. */
  eval?: string[];
  /** After the first stop, run this many lines one by one and say what each changed. */
  follow?: number;
  /** Follow into the functions that are called, too. */
  into?: boolean;
  /** Stops to report per breakpoint (default 3), and rows per `log` (default 40). */
  hits?: number;
  timeoutMs?: number;
}

export interface LogRow {
  frame?: number;
  values: Asked[];
}

export interface BreakpointReport extends Breakpoint {
  /** Times the line was reached with its condition true; counting stops at the limit. */
  hits: number;
  /** Times it was reached with its condition false. */
  skipped: number;
  full: boolean;
  rows?: LogRow[];
}

export interface TraceLine {
  file: string;
  line: number;
  func: string;
  code: string;
  /** Calls deeper than where the trace began. */
  depth: number;
  /** What this line changed. */
  changed: Shown[];
}

export interface DebugReport {
  scene: string;
  frames: number;
  godot?: string;
  stops: (DebugStop & { spec?: string; hit?: number; count?: number })[];
  breakpoints: BreakpointReport[];
  trace?: { lines: TraceLine[]; end: string };
  notes: string[];
  lessons: string[];
  run: PlayReport;
}

/** Different errors reported in full; a game with more has one cause for most of them. */
const MAX_ERRORS = 6;
/** Conditions worked out before giving up: each takes the game a pause. */
const MAX_CHECKS = 3000;

export const EXAMPLE = '"player.gd:42", "Player.take_damage if amount > 5" or "enemy.gd:30 log hp, target"';

export function prepare(path: string, breaks: readonly string[]): { root: string; scripts: Scripts; breakpoints: Breakpoint[] } {
  const root = projectRootOf(path);
  const scripts = new Scripts(root);
  return { root, scripts, breakpoints: breaks.map((b) => resolveBreakpoint(scripts, b)) };
}

export function checkVersion(run: Pick<DebugRun, "canEvaluate" | "version">, breakpoints: readonly Breakpoint[]): void {
  const conditional = breakpoints.find((b) => b.condition);
  if (conditional && !run.canEvaluate) throw new PlayError(`"${conditional.spec}" needs Godot 4.4 or newer: ${run.version ?? "this Godot"} cannot work out a condition in a stopped game. Leave the condition out, or run a newer Godot`);
}

export async function debugScene(path: string, options: DebugOptions = {}): Promise<DebugReport> {
  const { root, scripts, breakpoints } = prepare(path, options.breaks ?? []);
  const limit = options.hits;
  if (limit !== undefined && !(Number.isInteger(limit) && limit >= 1 && limit <= 1000)) throw new PlayError("hits must be a whole number from 1 to 1000");
  const follow = options.follow ?? 0;
  if (!(Number.isInteger(follow) && follow >= 0 && follow <= 500)) throw new PlayError("follow must be a whole number from 0 to 500");
  if (follow && !breakpoints.some((b) => !b.log)) throw new PlayError(`follow starts at a breakpoint: give one, e.g. ${EXAMPLE}`);
  const run = await DebugRun.start(
    root,
    scripts,
    {
      ...(options.godot ? { godot: options.godot } : {}),
      ...(options.scene ? { scene: options.scene } : {}),
      ...(options.input ? { input: options.input } : {}),
      frames: options.frames ?? 300,
      every: options.frames ?? 300,
      ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
    },
    breakpoints,
  );
  const points: BreakpointReport[] = breakpoints.map((b) => ({ ...b, hits: 0, skipped: 0, full: false, ...(b.log ? { rows: [] } : {}) }));
  const stops: DebugReport["stops"] = [];
  const notes: string[] = [];
  let trace: DebugReport["trace"];
  let checks = 0;
  try {
    checkVersion(run, breakpoints);
    const errors = new Map<string, DebugReport["stops"][number]>();
    let left = 0;
    const onError = async (at: NonNullable<Awaited<ReturnType<DebugRun["next"]>>>) => {
      const top = at.stack[0];
      const key = `${top?.file}:${top?.line}:${at.stop.reason}`;
      const known = errors.get(key);
      if (known) known.count = (known.count ?? 1) + 1;
      else if (errors.size >= MAX_ERRORS) left++;
      else {
        const stop = await run.describe(at, options.eval);
        errors.set(key, stop);
        stops.push(stop);
      }
    };
    /** Writes down the values of the log points on this line; also while the game goes line by line. */
    const due = async (point: BreakpointReport): Promise<boolean> => {
      if (point.condition) {
        if (++checks > MAX_CHECKS) {
          point.full = true;
          notes.push(`"${point.spec}": stopped looking after ${MAX_CHECKS} checks of the condition`);
          return false;
        }
        if (!(await run.holds(point.condition))) {
          point.skipped++;
          return false;
        }
      }
      point.hits++;
      return true;
    };
    const pointsAt = (at: At) => points.filter((p) => p.file === at.stack[0]?.file && p.line === at.stack[0].line && !p.full);
    const writeDown = async (at: At) => {
      for (const point of pointsAt(at)) {
        if (!point.log || !(await due(point))) continue;
        const vars = run.canEvaluate ? undefined : await run.link.variables(0);
        point.rows!.push({ ...(run.frame !== undefined ? { frame: run.frame } : {}), values: await run.ask(point.log, 0, vars) });
        if (point.hits >= (limit ?? 40)) point.full = true;
      }
    };
    for (let at = await run.next(); at; at = await run.next()) {
      const isError = !/^Breakpoint/.test(at.stop.reason);
      const top = at.stack[0];
      if (isError || !top) {
        await onError(at);
        run.link.go("continue");
        continue;
      }
      const onLine = points.some((p) => p.file === top.file && p.line === top.line);
      if (!onLine) {
        // The `breakpoint` keyword in the script.
        const seen = stops.filter((s) => !s.spec && s.kind === "breakpoint" && s.file === top.file && s.line === top.line);
        if (seen.length < (limit ?? 3)) stops.push({ ...(await run.describe(at, options.eval)), hit: seen.length + 1 });
      }
      let began = false;
      await writeDown(at);
      for (const point of pointsAt(at)) {
        if (point.log || !(await due(point))) continue;
        stops.push({ ...(await run.describe(at, options.eval)), spec: point.spec, hit: point.hits });
        if (point.hits >= (limit ?? 3)) point.full = true;
        if (follow && !trace) began = true;
      }
      // A breakpoint nobody waits for any more only costs time.
      if (onLine && !pointsAt(at).length) run.link.breakpoint(top.file, top.line, false);
      if (began) {
        const walked = await walk(run, at, follow, options.into === true, { onLine: writeDown });
        trace = { lines: walked.lines, end: walked.end };
        // An error ended the trace: the game still stands there.
        if (walked.at && !/^Breakpoint/.test(walked.at.stop.reason)) await onError(walked.at);
        if (!walked.at) break;
      }
      run.link.go("continue");
    }
    if (left) notes.push(`${left} more stops at other errors were not looked at: fix these first`);
  } catch (error) {
    await run.stop();
    throw error;
  }
  await run.done;
  const report = run.finished();
  for (const p of points) if (!p.hits) notes.push(neverHit(p, report));
  const lessons = lessonHintsForMessages(stops.flatMap((s) => (s.error ? [s.error] : [])));
  return { scene: report.scene, frames: report.frames, ...(run.version ? { godot: run.version } : {}), stops, breakpoints: points, ...(trace ? { trace } : {}), notes, lessons, run: report };
}

function neverHit(p: BreakpointReport, report: PlayReport): string {
  if (p.skipped) return `"${p.spec}": reached ${p.skipped} times, and the condition was never true`;
  return `"${p.spec}": ${p.file}:${p.line} was never reached in ${report.frames} frames: ${p.func}() did not run, or left before that line. Check who calls it (godot_usages), and that the input and frames get there`;
}

type At = NonNullable<Awaited<ReturnType<DebugRun["next"]>>>;

/** The values of a frame by name, as text: enough to see what a line changed. */
async function snapshot(run: DebugRun, at: At): Promise<{ vars: StackVariable[]; values: Map<string, string>; self: string }> {
  const sent = await run.link.variables(0);
  const vars = [...sent, ...(await run.engineValues(at.stack[0]!, sent, 0))];
  const self = vars.find((v) => v.name === "self");
  const values = new Map(vars.filter((v) => v.scope !== "global" && v.name !== "self" && !v.name.startsWith("@")).map((v) => [v.name, valueText(v.value, { chars: 2000, items: 200 })]));
  return { vars, values, self: self ? valueText(self.value) : "" };
}

/**
 * Runs `count` lines one by one from where the game stands. Each line comes with the variables it changed: the values
 * before it against those when the next line of the same function is reached.
 */
export async function walk(run: DebugRun, from: At, count: number, into: boolean, hooks: { onLine?: (at: At) => Promise<void>; timeoutMs?: number } = {}): Promise<{ lines: TraceLine[]; end: string; at?: At }> {
  const lines: TraceLine[] = [];
  const base = from.stack.length;
  const start = from.stack[0]!;
  const frame = run.frame;
  /** The last line and values of each function that is still open, by depth. */
  const open = new Map<number, { row: TraceLine; values: Map<string, string> }>();
  let at: At = from;
  let now = await snapshot(run, at);
  const self = now.self;
  for (;;) {
    const top = at.stack[0]!;
    const depth = at.stack.length - base;
    const before = open.get(depth);
    if (before) await settle(run, before, now);
    if (lines.length >= count) return { lines, end: `stands at ${top.file}:${top.line} after ${count} lines`, at };
    const row: TraceLine = { file: top.file, line: top.line, func: top.func, code: run.scripts.code(top.file, top.line), depth, changed: [] };
    lines.push(row);
    open.set(depth, { row, values: now.values });
    run.link.go(into ? "step" : "next");
    const next = await run.next(hooks.timeoutMs);
    if (!next) return { lines, end: run.running ? "the game runs on" : "the game ended" };
    if (!/^Breakpoint/.test(next.stop.reason)) return { lines, end: `error: ${next.stop.reason}`, at: next };
    const top2 = next.stack[0]!;
    const deeper = next.stack.length - base;
    now = await snapshot(run, next);
    // Out of the function the trace began in: up to its caller, or on to the next callback the engine calls.
    const other = deeper < 0 || (deeper === 0 && (top2.func !== start.func || top2.file !== start.file || now.self !== self || run.frame !== frame));
    if (other) return { lines, end: `${start.func}() returned; the game stands at ${top2.file}:${top2.line} in ${top2.func}()`, at: next };
    for (const d of open.keys()) if (d > deeper) open.delete(d);
    await hooks.onLine?.(next);
    at = next;
  }
}

/** Writes on the row what its line changed. */
async function settle(run: DebugRun, before: { row: TraceLine; values: Map<string, string> }, now: { vars: StackVariable[]; values: Map<string, string> }): Promise<void> {
  const names = [...now.values].filter(([name, value]) => before.values.get(name) !== value).map(([name]) => name);
  // A `var` on this line: also when it is null, as before.
  const made = /^(?:@\w+\s+)*var\s+(\w+)/.exec(before.row.code)?.[1];
  if (made && now.values.has(made) && !names.includes(made)) names.push(made);
  if (!names.length) return;
  const vars = now.vars.filter((v) => names.includes(v.name));
  before.row.changed.push(...(await run.show(vars, 0)));
}

const shown = (list: readonly Shown[]): string => list.map((v) => `${v.name} = ${v.value}`).join(", ");

export function formatStop(s: DebugStop & { spec?: string; hit?: number; count?: number }): string[] {
  const out: string[] = [];
  const where = s.file ? `${s.file}:${s.line} in ${s.func}()` : "while a script was loading";
  const frame = s.frame !== undefined ? `, frame ${s.frame}` : "";
  const times = s.count && s.count > 1 ? ` (${s.count} times)` : s.hit !== undefined ? ` (hit ${s.hit})` : "";
  out.push(`${s.kind} ${where}${frame}${times}${s.error ? `: ${s.error}` : ""}`);
  if (s.code) out.push(`  ${s.line} | ${s.code}`);
  if (s.suspects?.length) out.push(`  here: ${s.suspects.map((v) => `${v.name} is ${v.value === "null" ? "null" : "a freed object"}`).join(", ")}`);
  if (s.locals.length) out.push(`  locals: ${shown(s.locals)}`);
  if (s.members.length) out.push(`  members: ${shown(s.members)}`);
  for (const a of s.asked) out.push(`  ${a.expr} -> ${a.value ?? a.error}`);
  for (const c of s.callers) out.push(`  called from ${c.file}:${c.line} in ${c.func}()${c.locals?.length ? `: ${shown(c.locals)}` : ""}`);
  return out;
}

export function formatTrace(trace: { lines: TraceLine[]; end: string }): string[] {
  const out: string[] = [];
  let place = "";
  for (const l of trace.lines) {
    const now = `${l.file} ${l.func}()`;
    if (now !== place) out.push(`${"  ".repeat(l.depth)}${now}`);
    place = now;
    out.push(`${"  ".repeat(l.depth + 1)}${l.line} | ${l.code}${l.changed.length ? `   => ${shown(l.changed)}` : ""}`);
  }
  out.push(trace.end);
  return out;
}

/** The errors of a run that no stop told about, and what the game printed. */
export function formatDiagnosticsOf(run: PlayReport, known: ReadonlySet<string> = new Set()): string {
  const errors = run.diagnostics.filter((d) => d.severity === "error" && !(d.file && known.has(`${d.file}:${d.line}`)));
  const out = errors.slice(0, 10).map((d) => `error: ${d.file ? `${d.file}${d.line ? `:${d.line}` : ""}  ` : ""}${d.message}`);
  const lines = run.output.trim() ? run.output.trim().split("\n") : [];
  if (lines.length) out.push("printed:", ...lines.slice(0, 20), ...(lines.length > 20 ? [`+${lines.length - 20} more lines`] : []));
  return out.length ? `${out.join("\n")}\n` : "";
}

export function formatDebug(r: DebugReport): string {
  const errors = r.stops.filter((s) => s.kind === "error").length;
  const out = [`debug ${r.scene}: ${r.frames} frames, ${r.breakpoints.length} breakpoint${r.breakpoints.length === 1 ? "" : "s"}, ${errors} script error${errors === 1 ? "" : "s"}${r.run.finished ? "" : "; the run did NOT reach the last frame"}`];
  for (const w of r.run.warnings) out.push(`warning: ${w}`);
  for (const b of r.breakpoints) if (b.note) out.push(`"${b.spec}": ${b.note}, so it stops at ${b.line}: ${b.code}`);
  for (const s of r.stops) out.push("", ...formatStop(s));
  for (const b of r.breakpoints) {
    if (!b.rows?.length) continue;
    out.push("", `log ${b.file}:${b.line} in ${b.func}(), ${b.hits} hit${b.hits === 1 ? "" : "s"}${b.full ? " (the limit: raise hits for more)" : ""}`);
    const failed = b.rows[0]!.values.filter((v) => v.error);
    for (const f of failed) out.push(`  ${f.expr}: ${f.error}`);
    // Rows that say the same are one row.
    let last = "";
    let same = 0;
    for (const [i, row] of b.rows.entries()) {
      const values = row.values.filter((v) => v.value !== undefined).map((v) => `${v.expr} = ${v.value}`).join(", ");
      const isLast = i === b.rows.length - 1;
      if (values === last && !isLast) {
        same++;
        continue;
      }
      if (same) out.push(`  … ${same} more the same`);
      same = 0;
      last = values;
      if (values) out.push(`  frame ${row.frame ?? "?"}: ${values}`);
    }
  }
  if (r.trace) out.push("", `line by line (${r.trace.lines.length} lines):`, ...formatTrace(r.trace));
  if (r.notes.length) out.push("", ...r.notes);
  const known = new Set(r.stops.filter((s) => s.kind === "error").map((s) => `${s.file}:${s.line}`));
  const rest = formatDiagnosticsOf(r.run, known);
  if (rest) out.push("", rest.trimEnd());
  if (r.lessons.length) out.push("", ...r.lessons);
  if (!r.stops.length && !r.breakpoints.length) out.push("", `no script error in ${r.frames} frames. Give \`break\` a place to look at: ${EXAMPLE}`);
  return `${out.join("\n")}\n`;
}
