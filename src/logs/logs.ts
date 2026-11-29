import { formatDiagnostic, parseGodotLog, type Diagnostic } from "../check/log.js";
import { throwIfCancelled, currentRun } from "../check/progress.js";
import { lessonHintsForMessages } from "../lessons/hints.js";
import { projectRootOf } from "../scan/scan.js";
import { cursorIn, decodeCursor, encodeCursor, endCursor, fingerprintAt, fingerprintOf, olderRuns, planRead, readBytes, rotatedLogs, statOf, type LogCursor, type Segment } from "./follow.js";
import { FLATHUB_GODOT_IDS, flatpakDataHome, gameLogLocation, type GameLogLocation, type UserDirOptions } from "./userdir.js";

/**
 * The errors of a game the user ran (from the editor with F5/F6, or any other way), read from the log file the game
 * writes itself: no editor UI, no debugger connection, no language. The game is another process than the editor,
 * and its errors reach the editor only as debugger messages a plugin cannot read; its log file has them all.
 */

export interface LogRun {
  /** File name: the live log (`godot.log`) or a rotated copy (`godot2026-11-28T12.34.56.log`). */
  file: string;
  current: boolean;
  /** Bytes read: from, to. */
  from: number;
  to: number;
  /** Continues the run the cursor was in (false: a run that started after it, read from its start). */
  continued: boolean;
  /** A run of Godotwright's own headless tools (godot_check, godot_play, godot_session ...): not shown. */
  tool: boolean;
  /**
   * It has a GDScript runtime error (a `SCRIPT ERROR:` that is not a parse or compile error). From Godot 4.5 on the
   * GDScript VM prints it and then calls debug_break (modules/gdscript/gdscript_vm.cpp), so a game started from the
   * editor stops in its debugger and the error is in the log. Godot 4.4 and older print it only when the debugger does
   * not take it: a game started from the editor (--remote-debug) sends it to the editor's debugger alone.
   */
  breaks: boolean;
  /** The Godot version in the run's first line (`Godot Engine v4.4.1.stable...`), e.g. "4.4.1". */
  godot?: string;
  /** Last write to the file (ms); for a rotated copy, the moment it was copied. */
  mtimeMs: number;
  diagnostics: Diagnostic[];
}

export interface GameLogReport {
  location: GameLogLocation;
  /** The log file or one of its rotated copies exists. */
  exists: boolean;
  runs: LogRun[];
  /** Errors and warnings of the runs shown (not those of Godotwright's tools). */
  diagnostics: Diagnostic[];
  /** The cursor to pass as `since` next time. */
  next: string;
  /** More than one call reads: the rest comes with `next`. */
  more: boolean;
  notes: string[];
  /** Set when the game started from the editor (a play cursor) has not written to its log yet: the start time. */
  waitingSince?: number;
  /** The cursor this report started from, if any. */
  since?: LogCursor;
  /** The Godot version of the newest run shown (its first line), else the project's (application/config/features). */
  godot?: string;
  /**
   * Set when that Godot is older than 4.5 and the runs shown have no GDScript runtime error: Godot 4.4 and older send
   * a SCRIPT ERROR of a game started from the editor to the editor's debugger only, never to the log, so "no errors"
   * is no all-clear for those.
   */
  debuggerOnly?: boolean;
}

/** What Godot 4.4 and older do with a GDScript runtime error of a game started from the editor. */
export function debuggerOnlyNote(godot: string): string {
  return `Godot ${godot} sends a GDScript runtime error (SCRIPT ERROR) of a game started from the editor to the editor's debugger only (Debugger > Stack Trace), never to this log (Godot 4.5 and later write it here too): look there, or run the scene with godot_play or godot_session (CLI: play, session), which report it. Engine errors, push_error() and push_warning() reach the log on every version.`;
}

const HEADER_VERSION = /^Godot Engine v(\d+\.\d+(?:\.\d+)?)/m;

/** True for a Godot version before 4.5 ("4.4.1", "4.3"); false for 4.5 and later and anything else. */
function beforeLoggedScriptErrors(version: string): boolean {
  const m = /^(\d+)\.(\d+)/.exec(version);
  if (!m) return false;
  const major = Number(m[1]);
  return major === 4 ? Number(m[2]) < 5 : major < 4;
}

export interface GameLogOptions extends UserDirOptions {
  /** The cursor of the last answer. Without it the newest run is read. */
  since?: string;
  /** For tests: the time now (ms). */
  now?: number;
}

/** At most this much of a run per call; the rest comes with the next cursor. */
const MAX_READ = 8 * 1024 * 1024;
/** A log written to this recently may be in the middle of an error (its lines are flushed one by one). */
const FRESH_MS = 1000;
const HEAD = /^(?:SCRIPT ERROR|USER ERROR|SHADER ERROR|ERROR|SCRIPT WARNING|USER WARNING|SHADER WARNING|WARNING):/;
/** Output of Godotwright's own runner scripts: their marker lines, or their scripts under .godot/godotwright/. */
const TOOL_MARKER = /^\s*GODOTWRIGHT_[A-Z]/m;
const TOOL_SCRIPT = /res:\/\/\.godot\/godotwright\//;
const isToolRun = (text: string) => TOOL_MARKER.test(text) || TOOL_SCRIPT.test(text);

/** Reads a segment: complete lines only, without an error block that may still be written. */
function readSegment(seg: Segment, now: number): { text: string; to: number; fp: string; more: boolean; mtimeMs: number; head: string } {
  const st = statOf(seg.path);
  const size = st?.size ?? 0;
  const mtimeMs = st?.mtimeMs ?? 0;
  if (!st || size <= seg.from) {
    const to = Math.min(seg.from, size);
    return { text: "", to, fp: fingerprintAt(seg.path, to) ?? "0", more: false, mtimeMs, head: "" };
  }
  const length = Math.min(size - seg.from, MAX_READ);
  const bytes = readBytes(seg.path, seg.from, length);
  let end = bytes.lastIndexOf(10) + 1;
  // A rotated copy or a log nobody writes to any more is complete, a last line without a newline too.
  const fresh = seg.current && now - mtimeMs < FRESH_MS;
  if (!fresh && length === size - seg.from) end = bytes.length;
  let text = bytes.subarray(0, end).toString("utf8");
  if (fresh) {
    // Hold back the last error when nothing but its own lines follow it: its "at:" line may not be written yet.
    const lines = text.split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i]!;
      if (HEAD.test(line)) {
        text = lines.slice(0, i).map((l) => `${l}\n`).join("");
        end = Buffer.byteLength(text, "utf8");
        break;
      }
      if (line !== "" && !/^\s/.test(line)) break;
    }
  }
  const head = seg.from > 0 ? readBytes(seg.path, 0, Math.min(seg.from, 64 * 1024)).toString("utf8") : "";
  // The fingerprint of what was read, before the file can change again.
  const fp = end >= 64 || seg.from === 0 ? fingerprintOf(bytes.subarray(0, end)) : (fingerprintAt(seg.path, seg.from + end) ?? "0");
  return { text, to: seg.from + end, fp, more: length < size - seg.from, mtimeMs, head };
}

/** The version in a run's first line. */
const versionOf = (text: string): string | undefined => HEADER_VERSION.exec(text.slice(0, 4096))?.[1];

function runOf(seg: Segment, now: number): { run: LogRun; more: boolean; fp: string } {
  const r = readSegment(seg, now);
  const tool = isToolRun(r.head) || isToolRun(r.text);
  const godot = versionOf(r.head || r.text);
  return {
    run: {
      file: seg.name,
      current: seg.current,
      from: seg.from,
      to: r.to,
      continued: seg.continued,
      tool,
      breaks: !tool && /^SCRIPT ERROR: (?!Parse Error|Compile Error)/m.test(r.text),
      ...(godot ? { godot } : {}),
      mtimeMs: r.mtimeMs,
      diagnostics: tool ? [] : parseGodotLog(r.text, "run"),
    },
    more: r.more,
    fp: r.fp,
  };
}

/** The game's errors since a cursor (or of its newest run), with the next cursor. */
export function readGameLog(project: string, options: GameLogOptions = {}): GameLogReport {
  const root = projectRootOf(project);
  const now = options.now ?? Date.now();
  const location = locateGameLog(root, options);
  const since = options.since ? decodeCursor(options.since) : undefined;
  const plan = planRead(location.logFile, since, location.maxFiles);
  const exists = statOf(location.logFile) !== undefined || plan.segments.length > 0 || olderRuns(location.logFile, plan).length > 0;
  const runs: LogRun[] = [];
  let more = false;
  let stop: { seg: Segment; offset: number; fp: string } | undefined;
  for (const seg of plan.segments) {
    const { run, more: rest, fp } = runOf(seg, now);
    runs.push(run);
    stop = { seg, offset: run.to, fp };
    if (rest) {
      more = true;
      break;
    }
  }
  // Without a cursor the newest run is the one asked for; when it is one of Godotwright's own, the user's run is
  // the newest one before it.
  if (!since && runs.length === 1 && runs[0]!.tool) {
    for (const seg of olderRuns(location.logFile, plan).slice(0, Math.max(1, location.maxFiles) + 4)) {
      const { run } = runOf(seg, now);
      runs.unshift(run);
      if (!run.tool) break;
    }
  }
  // A play cursor stays one until its game writes: it holds the start time that tells the old run from the new one.
  const next = encodeCursor(plan.waiting && since ? since : stop ? cursorIn(plan, stop.seg, stop.offset, stop.fp, now) : endCursor(location.logFile, now));
  const shown = runs.filter((r) => !r.tool);
  const godot = [...shown].reverse().find((r) => r.godot)?.godot ?? location.godotVersion;
  // Only for a log that could be read: otherwise the answer is why it cannot.
  const debuggerOnly = exists && location.enabled && godot !== undefined && beforeLoggedScriptErrors(godot) && !shown.some((r) => r.breaks);
  return {
    location,
    exists,
    runs,
    diagnostics: shown.flatMap((r) => r.diagnostics),
    next,
    more,
    notes: plan.notes,
    ...(plan.waiting && since ? { waitingSince: since.t } : {}),
    ...(since ? { since } : {}),
    ...(godot ? { godot } : {}),
    ...(debuggerOnly ? { debuggerOnly } : {}),
  };
}

/** Whether the log or a rotated copy of it is there. */
const hasLog = (logFile: string): boolean => statOf(logFile) !== undefined || rotatedLogs(logFile).length > 0;

/**
 * Where the game writes its log: where Godot puts user:// on this machine, or, on Linux when no log is there, in the
 * sandbox of a Flathub Godot editor that has one (a game the editor starts gets its XDG_DATA_HOME, ~/.var/app/<id>/data).
 */
export function locateGameLog(root: string, options: UserDirOptions = {}): GameLogLocation {
  const location = gameLogLocation(root, options);
  if (options.userDir !== undefined || (options.platform ?? process.platform) !== "linux" || hasLog(location.logFile)) return location;
  const env = options.env ?? process.env;
  for (const id of FLATHUB_GODOT_IDS) {
    const data = flatpakDataHome(id, env);
    if (data === undefined) continue;
    const sandboxed = gameLogLocation(root, { ...options, env: { ...env, XDG_DATA_HOME: data } });
    if (sandboxed.logFile !== location.logFile && hasLog(sandboxed.logFile)) return { ...sandboxed, userDirFrom: `${sandboxed.userDirFrom}, in the sandbox of the Flathub editor ${id}` };
  }
  return location;
}

/** The cursor of a game about to start: what the log holds now is the run before it. Never throws. */
export function playCursor(project: string, options: UserDirOptions & { now?: number } = {}): string | undefined {
  try {
    const location = locateGameLog(projectRootOf(project), options);
    if (!location.enabled) return undefined;
    return encodeCursor(endCursor(location.logFile, options.now ?? Date.now(), true));
  } catch {
    return undefined;
  }
}

/** Waits up to `waitMs` for an error or warning in the log, reading again every `pollMs`. */
export async function waitGameLog(project: string, options: GameLogOptions & { waitMs?: number; pollMs?: number } = {}): Promise<GameLogReport> {
  const until = Date.now() + (options.waitMs ?? 0);
  const signal = currentRun()?.signal;
  for (;;) {
    const report = readGameLog(project, options);
    if (report.diagnostics.length || !report.location.enabled || report.more || Date.now() >= until) return report;
    throwIfCancelled(signal);
    await new Promise((resolve) => setTimeout(resolve, Math.min(options.pollMs ?? 500, Math.max(0, until - Date.now()))));
    throwIfCancelled(signal);
  }
}

const clock = (ms: number): string => {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
};

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

function counts(diags: Diagnostic[]): string {
  const errors = diags.filter((d) => d.severity === "error").length;
  const warnings = diags.length - errors;
  return `${plural(errors, "error")}, ${plural(warnings, "warning")}`;
}

/** Where user:// and the log are, and what decided it. */
export function formatLocation(l: GameLogLocation): string[] {
  return [
    `user://: ${l.userDir} (${l.userDirFrom})`,
    `log: ${l.logFile}${l.logFileArg ? "" : ` (debug/file_logging/log_path=${l.logPath})`}`,
    `file logging: ${l.enabled ? "on" : "off"} (${l.enabledBy})`,
    l.maxFiles > 1 ? `rotation: each run starts a new log; the ${l.maxFiles - 1} before it are kept as copies (debug/file_logging/max_log_files=${l.maxFiles})` : "rotation: off; each run empties the log",
    `settings read: ${l.settingsFiles.join(", ") || "none"}`,
  ];
}

/** Why the game's errors cannot be read, or undefined when they can. */
export function logProblem(r: GameLogReport): string | undefined {
  const l = r.location;
  if (!l.enabled) {
    return [
      `the game writes no log file: ${l.enabledBy}, so its errors cannot be read from a file.`,
      `Turn it on: set ${l.enabledBy.split("=")[0]} to true (godot_project_edit, or Project Settings in the editor); the next run then writes ${l.logPath} (${l.logFile}).`,
    ].join("\n");
  }
  if (!r.exists) {
    return `no log yet at ${l.logFile}: the game has not run since file logging is on (it writes the log when it starts), or user:// is somewhere else (${l.userDirFrom}; pass user_dir, or --user-dir in the CLI, when the game runs as another user, in WSL, in a container or in a Flatpak sandbox: a Flathub editor's, ~/.var/app/org.godotengine.Godot/data/godot/app_userdata/<name>, is looked in on Linux).`;
  }
  return undefined;
}

export interface FormatLogOptions {
  /** Errors and warnings to list (default 20). */
  limit?: number;
  /** List where user:// and the log are. */
  where?: boolean;
  /** Add the lessons for the messages (default true). */
  lessons?: boolean;
  /** What to tell the agent to call next (default "since"). */
  nextLabel?: string;
}

/** The report as compact text: what is new, each error with its file:line and call chain, then the next cursor. */
export function formatGameLog(r: GameLogReport, options: FormatLogOptions = {}): string {
  const limit = options.limit ?? 20;
  const out: string[] = options.where ? formatLocation(r.location) : [];
  const problem = logProblem(r);
  if (problem) {
    out.push(problem);
    if (r.location.enabled) out.push(`next: ${options.nextLabel ?? "since"} ${r.next}`);
    return `${out.join("\n")}\n`;
  }
  const shown = r.runs.filter((x) => !x.tool);
  const tools = r.runs.length - shown.length;
  const live = r.runs.find((x) => x.current);
  if (!options.where) out.push(`log: ${r.location.logFile}${live ? `, last written ${clock(live.mtimeMs)}` : ""}`);
  out.push(...r.notes);
  if (r.waitingSince !== undefined) out.push(`the game started at ${clock(r.waitingSince)} has not written to its log yet (still starting, or it stopped before its logger started)`);
  if (r.since) {
    const went = shown.filter((x) => x.continued && x.to > x.from);
    const fresh = shown.filter((x) => !x.continued);
    const parts = [
      ...went.map((x) => `the cursor's run went on (${x.file}, from byte ${x.from})`),
      ...(fresh.length ? [`${plural(fresh.length, "new run")} since the cursor: ${fresh.map((x) => x.file).join(", ")}`] : []),
    ];
    if (parts.length) out.push(parts.join("; "));
  } else if (shown.length) out.push(`newest run: ${shown[0]!.file}${shown[0]!.current ? "" : " (a rotated copy)"}`);
  if (tools) out.push(`skipped ${plural(tools, "run")} of Godotwright's own headless tools (their errors are in their own answers)`);
  let listed = 0;
  const total = r.diagnostics.length;
  if (!total) out.push(r.since ? "no new errors or warnings in the game's log" : "no errors or warnings in the game's log");
  for (const run of shown) {
    if (!run.diagnostics.length) continue;
    const errorsFirst = [...run.diagnostics.filter((d) => d.severity === "error"), ...run.diagnostics.filter((d) => d.severity === "warning")];
    out.push(shown.filter((x) => x.diagnostics.length).length > 1 ? `run ${run.file}: ${counts(run.diagnostics)}` : `${counts(run.diagnostics)}:`);
    for (const d of errorsFirst) {
      if (listed >= limit) break;
      out.push(formatDiagnostic(d));
      listed++;
    }
  }
  if (total > listed) out.push(`+${total - listed} more (raise limit)`);
  if (live?.breaks) {
    out.push("a GDScript runtime error (SCRIPT ERROR) stops a game started from the editor in the editor's debugger at that line: stop it (F8) before the next run");
  }
  if (r.debuggerOnly && r.godot) out.push(debuggerOnlyNote(r.godot));
  if (options.lessons !== false && total) out.push(...lessonHintsForMessages(r.diagnostics.map((d) => d.message)));
  if (r.more) out.push("the log has more: call again with the next cursor");
  out.push(`next: ${options.nextLabel ?? "since"} ${r.next}`);
  return `${out.join("\n")}\n`;
}

/** The report as plain data, for --json. */
export function gameLogData(r: GameLogReport): Record<string, unknown> {
  return {
    ok: !logProblem(r),
    log: r.location.logFile,
    user_dir: r.location.userDir,
    file_logging: r.location.enabled,
    file_logging_by: r.location.enabledBy,
    max_log_files: r.location.maxFiles,
    runs: r.runs.map((x) => ({ file: x.file, current: x.current, from: x.from, to: x.to, continued: x.continued, tool: x.tool, written: new Date(x.mtimeMs).toISOString() })),
    errors: r.diagnostics.map((d) => ({
      severity: d.severity,
      ...(d.file ? { file: d.file } : {}),
      ...(d.line ? { line: d.line } : {}),
      ...(d.stack?.[0] ? { function: d.stack[0].function } : {}),
      message: d.message,
      ...(d.stack?.length ? { stack: d.stack } : {}),
      ...(d.count && d.count > 1 ? { count: d.count } : {}),
    })),
    notes: [...r.notes, ...(r.debuggerOnly && r.godot ? [debuggerOnlyNote(r.godot)] : [])],
    ...(r.godot ? { godot: r.godot } : {}),
    ...(r.debuggerOnly ? { script_errors_in_debugger_only: true } : {}),
    ...(r.waitingSince !== undefined ? { waiting_since: new Date(r.waitingSince).toISOString() } : {}),
    more: r.more,
    next: r.next,
  };
}
