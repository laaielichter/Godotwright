import { createHash } from "node:crypto";
import { closeSync, openSync, readdirSync, readSync, statSync, type Stats } from "node:fs";
import { basename, dirname, join } from "node:path";

/**
 * Follows a Godot log file across runs. Godot's RotatedFileLogger (core/io/logger.cpp) does this when a game starts:
 * when the log exists and max_log_files > 1 it copies it to `<name><date>T<hh.mm.ss>.<ext>` next to it and deletes the
 * oldest copies beyond max_log_files - 1; then it opens the log for writing, which empties it (same file, same inode).
 * Errors are flushed as they are written. So a run is either the current log or one of the copies, and a cursor says
 * how far into which run a reader got.
 */

/** Where a reader stopped: `offset` bytes into the run that followed the rotated copy `last`. */
export interface LogCursor {
  offset: number;
  /** Hash of up to 64 bytes before `offset` ("0" at offset 0), to know the run again. */
  fp: string;
  /** When the cursor was made (ms): for a play cursor, the moment the game was started from the editor. */
  t: number;
  /** Identity (device and inode) of the log file when the cursor was made, "0" when unknown. */
  ino: string;
  /** Made when the game was started, before it wrote anything. */
  play: boolean;
  /** Date part of the newest rotated copy when the cursor was made ("" when there was none). */
  last: string;
}

export class LogCursorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LogCursorError";
  }
}

const FP_BYTES = 64;
/** File times can be coarser than the clock (1 s on HFS+, a few ms on Linux): a write this close to a cursor counts as after it. */
const MTIME_SLACK_MS = 1000;

/** The cursor as text: `offset.fp.time.inode.flag.last`, e.g. `4180.9f2c1a77.mii2b1xk.4k2l9.-.2026-11-28T12.34.56`. */
export function encodeCursor(c: LogCursor): string {
  return [String(c.offset), c.fp, c.t.toString(36), c.ino, c.play ? "p" : "-", c.last].join(".");
}

export function decodeCursor(text: string): LogCursor {
  const parts = text.trim().split(".");
  const [offset, fp, t, ino, flag] = parts;
  const last = parts.slice(5).join(".");
  const bad = () => new LogCursorError(`"${text}" is not a cursor of godot_logs: pass the "since" of its last answer, or leave it out for the newest run`);
  if (parts.length < 6 || !/^\d+$/.test(offset ?? "") || !/^(?:0|[0-9a-f]{8})$/.test(fp ?? "") || !/^[0-9a-z]+$/.test(t ?? "") || !/^[0-9a-z]+$/.test(ino ?? "") || (flag !== "p" && flag !== "-")) throw bad();
  // Any file next to the log that starts with its name counts as a copy (as clear_old_backups counts it), so the
  // date part can hold more than Godot's own dates.
  if (/[\u0000-\u001f]/.test(last)) throw bad();
  return { offset: Number(offset), fp: fp!, t: parseInt(t!, 36), ino: ino!, play: flag === "p", last };
}

/** A rotated copy of the log. */
export interface RotatedLog {
  name: string;
  /** The part Godot added: the date and time of the rotation, e.g. `2026-11-28T12.34.56`. */
  stamp: string;
  path: string;
}

/** String::get_basename and get_extension of a file name. */
function splitName(name: string): { stem: string; ext: string } {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? { stem: name, ext: "" } : { stem: name.slice(0, dot), ext: name.slice(dot + 1) };
}

/** The rotated copies next to a log, oldest first: the files clear_old_backups counts (name starts like the log, same extension). */
export function rotatedLogs(logFile: string): RotatedLog[] {
  const dir = dirname(logFile);
  const base = basename(logFile);
  const { stem, ext } = splitName(base);
  let names: string[];
  try {
    names = readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => e.name);
  } catch {
    return [];
  }
  const tail = ext ? ext.length + 1 : 0;
  return names
    .filter((n) => n !== base && n.startsWith(stem) && splitName(n).ext === ext && n.length > stem.length + tail)
    .sort()
    .map((name) => ({ name, stamp: name.slice(stem.length, name.length - tail), path: join(dir, name) }));
}

export function statOf(file: string): Stats | undefined {
  try {
    return statSync(file);
  } catch {
    return undefined;
  }
}

export const identity = (st: Stats | undefined): string => (st && (st.ino || st.dev) ? `${st.dev.toString(36)}x${st.ino.toString(36)}` : "0");

/** Reads `length` bytes at `position` (fewer at the end of the file). */
export function readBytes(file: string, position: number, length: number): Buffer {
  if (length <= 0) return Buffer.alloc(0);
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(length);
    let got = 0;
    while (got < length) {
      const n = readSync(fd, buf, got, length - got, position + got);
      if (n === 0) break;
      got += n;
    }
    return buf.subarray(0, got);
  } finally {
    closeSync(fd);
  }
}

/** The fingerprint of the last 64 bytes before a point. */
export const fingerprintOf = (before: Buffer): string => (before.length ? createHash("sha1").update(before.subarray(Math.max(0, before.length - FP_BYTES))).digest("hex").slice(0, 8) : "0");

/** The fingerprint of the bytes before `offset`, or undefined when the file is shorter. */
export function fingerprintAt(file: string, offset: number): string | undefined {
  if (offset === 0) return "0";
  try {
    const from = Math.max(0, offset - FP_BYTES);
    const bytes = readBytes(file, from, offset - from);
    if (bytes.length !== offset - from) return undefined;
    return fingerprintOf(bytes);
  } catch {
    return undefined;
  }
}

/** One piece of the log to read: a run, from a byte on. */
export interface Segment {
  path: string;
  name: string;
  /** The live log file (not a rotated copy). */
  current: boolean;
  from: number;
  /** Continues the run the cursor was in. */
  continued: boolean;
}

export interface Plan {
  segments: Segment[];
  notes: string[];
  /** A play cursor whose game has not written to the log yet. */
  waiting: boolean;
  /** The rotated copies and the log's identity when the plan was made, for the next cursor. */
  rotated: RotatedLog[];
  ino: string;
}

/**
 * Which runs (and from which byte) are new since a cursor. Without a cursor: the newest run, whole; the reader may
 * step back to older runs (for example past runs of Godotwright's own tools) with `olderRuns`.
 */
export function planRead(logFile: string, cursor: LogCursor | undefined, maxFiles: number): Plan {
  const st = statOf(logFile);
  const rotated = rotatedLogs(logFile);
  const current = (from: number, continued = false): Segment => ({ path: logFile, name: basename(logFile), current: true, from, continued });
  const copy = (r: RotatedLog, from: number, continued = false): Segment => ({ path: r.path, name: r.name, current: false, from, continued });
  const notes: string[] = [];
  const plan = (segments: Segment[], waiting = false): Plan => ({ segments, notes, waiting, rotated, ino: identity(st) });
  if (!cursor) {
    if (st) return plan([current(0)]);
    const newest = rotated.at(-1);
    return plan(newest ? [copy(newest, 0)] : []);
  }
  // A cursor made where there was no log at all (no file, no copy) knows nothing of this log; but a file written before
  // the cursor is no run since it. A rotated copy is written once, when the next run starts (DirAccess::copy keeps no
  // file times), so its time is when its run was over.
  const blind = cursor.ino === "0" && cursor.offset === 0 && cursor.last === "";
  let newer = rotated.filter((r) => r.stamp > cursor.last);
  if (blind) {
    const since = newer.filter((r) => (statOf(r.path)?.mtimeMs ?? 0) >= cursor.t - MTIME_SLACK_MS);
    if (cursor.play && since.length && since.length < newer.length) {
      // Copies older than the cursor: it was made for another place, where there was no log (godot_editor play without
      // the user_dir given here). Here the log was there when the game started, so the first copy since is the run before it.
      since.shift();
      notes.push("the cursor was made where there was no log (pass godot_editor play the same user_dir): the runs before the game it started are left out");
    }
    newer = since;
  }
  if (newer.length) {
    const segments: Segment[] = [];
    const first = newer[0]!;
    if (cursor.offset > 0 && fingerprintAt(first.path, cursor.offset) === cursor.fp) segments.push(copy(first, cursor.offset, true));
    else {
      segments.push(copy(first, 0));
      if (cursor.offset > 0) notes.push(`the run the cursor was in is gone (each run keeps at most ${maxFiles} log files: debug/file_logging/max_log_files); the runs left are shown`);
    }
    for (const r of newer.slice(1)) segments.push(copy(r, 0));
    // The newest copy is made just before the log is emptied: until then the log still holds the run that was copied
    // (written before the copy was made). A new run that happens to print the same bytes is written after it.
    const newest = statOf(newer.at(-1)!.path);
    const copied = st && newest && st.size === newest.size && st.mtimeMs < newest.mtimeMs && fingerprintAt(logFile, st.size) === fingerprintAt(newer.at(-1)!.path, st.size);
    if (st && !copied) segments.push(current(0));
    return plan(segments);
  }
  if (!st) {
    if (!blind) notes.push("the log file is gone since the cursor (deleted, or the log path changed)");
    return plan([]);
  }
  // No log when the cursor was made: written since, it is a run that started after it; older, a run before it.
  if (blind) return st.mtimeMs >= cursor.t - MTIME_SLACK_MS ? plan([current(0)]) : plan([current(st.size, true)], cursor.play);
  const sameFile = cursor.ino === "0" || identity(st) === "0" || identity(st) === cursor.ino;
  const sameRun = sameFile && st.size >= cursor.offset && fingerprintAt(logFile, cursor.offset) === cursor.fp;
  // Without rotation (max_log_files 1) a new run only empties the log. After a play cursor, writes after the start
  // are the new run's, even when it happens to begin with the same bytes.
  const rewritten = !sameRun || (cursor.play && maxFiles <= 1 && cursor.offset > 0 && st.mtimeMs >= cursor.t);
  if (rewritten) return plan([current(0)]);
  return plan([current(cursor.offset, true)], cursor.play && st.mtimeMs < cursor.t && st.size === cursor.offset);
}

/** The runs before the newest one, newest first: for stepping back past runs a reader skips. */
export function olderRuns(logFile: string, plan: Plan): Segment[] {
  const first = plan.segments[0];
  const rotated = rotatedLogs(logFile);
  const before = first && !first.current ? rotated.filter((r) => r.path !== first.path && r.name < first.name) : rotated;
  return before.reverse().map((r) => ({ path: r.path, name: r.name, current: false, from: 0, continued: false }));
}

/** The cursor at the end of the log as it is now: for a game about to start, or when nothing was read. */
export function endCursor(logFile: string, t: number, play = false): LogCursor {
  const st = statOf(logFile);
  const end = st?.size ?? 0;
  return { offset: end, fp: fingerprintAt(logFile, end) ?? "0", t, ino: identity(st), play, last: rotatedLogs(logFile).at(-1)?.stamp ?? "" };
}

/**
 * The cursor `offset` bytes into a segment that was read, with the fingerprint of what was read and the copies as
 * the plan saw them: a game that starts in between makes a copy the next read sees as newer, so nothing is lost.
 */
export function cursorIn(plan: Plan, segment: Segment, offset: number, fp: string, t: number): LogCursor {
  if (segment.current) return { offset, fp, t, ino: plan.ino, play: false, last: plan.rotated.at(-1)?.stamp ?? "" };
  // Inside a rotated copy: the cursor follows the copy before it, so the next read starts with this one.
  const index = plan.rotated.findIndex((r) => r.path === segment.path);
  return { offset, fp, t, ino: plan.ino, play: false, last: index > 0 ? plan.rotated[index - 1]!.stamp : "" };
}
