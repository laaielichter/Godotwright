import { createHash } from "node:crypto";
import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, join, relative } from "node:path";
import { applyLearningUndo, saveLearning, type LearningUndo } from "../learn/store.js";
import { fromResPath, isInside, leavesProject, toResPath } from "../project/files.js";
import { localDataDir } from "../project/local-dir.js";
import { assertWritable } from "../project/protect.js";
import { projectRootOf } from "../scan/scan.js";

/**
 * Every file a Godotwright write touches is kept as it was before, one entry per call, in .godot/godotwright/journal/,
 * so the last writes can be undone: an agent that did not commit between steps gets its project back, and the
 * journal says which tool changed which files. A file changed again after the write is left alone unless forced.
 */

const DIR = [".godot", "godotwright", "journal"];
/** Entries kept; older ones are removed. */
const KEEP = 40;
/** Files larger than this are written without a copy of what they were (a big model, say). */
const MAX_COPY = 64 * 1024 * 1024;

export interface JournalFile {
  /** res:// path. */
  file: string;
  /** Whether the file existed before the write, and the copy of it when it did. */
  existed: boolean;
  copy?: string;
  /** Hash of the file after the write, or "" when the write removed or moved it away. */
  after: string;
  /** No copy was kept (too big): undo cannot restore it. */
  notKept?: boolean;
}

/**
 * A file the write renamed and did not otherwise touch: undo renames it back, so no copy is needed and a file of any
 * size can be undone. Entries written before moves were recorded have none (their moves are copies in `files`).
 */
export interface JournalMove {
  /** res:// paths: where the file was, and where the write put it. */
  from: string;
  to: string;
  /** Hash of the file at `to` after the write. */
  hash: string;
}

export interface JournalEntry {
  id: number;
  tool: string;
  summary: string;
  date: string;
  files: JournalFile[];
  /** Renamed files (never also in `files`); undone first, newest first. */
  moves?: JournalMove[];
  /** What undo cannot put back by itself, said after undoing (e.g. a reimport is needed). */
  note?: string;
  /** What the write changed in the local learning file (lessons kept or retired by `godotwright dream`). */
  learning?: LearningUndo;
}

/** One undone write, as `godotwright dream` reads it back: which tool, which kinds of file, when. No names or paths. */
export interface UndoneWrite {
  tool: string;
  /** File kinds by extension (".tscn", ".gd"; "project.godot" as itself). */
  kinds: string[];
  /** When the write was made, and when it was undone. */
  date: string;
  undoneAt: string;
}

/** Undone writes kept for `godotwright dream`. */
const KEEP_UNDONE = 200;

/** The hash of a file as it is now, or "" when it is not there. Read in parts, so a file of any size has one. */
function fileHash(full: string): string {
  let fd: number;
  try {
    fd = openSync(full, "r");
  } catch {
    return "";
  }
  try {
    const sha = createHash("sha1");
    const chunk = Buffer.allocUnsafe(1024 * 1024);
    for (let n = readSync(fd, chunk); n > 0; n = readSync(fd, chunk)) sha.update(chunk.subarray(0, n));
    return sha.digest("hex");
  } catch {
    return "";
  } finally {
    closeSync(fd);
  }
}

const isFile = (full: string) => {
  try {
    return statSync(full).isFile();
  } catch {
    return false;
  }
};

function journalDir(root: string): string {
  return join(root, ...DIR);
}

/**
 * The journal's folders: the project's, and the private one for writes that must never land in a repository
 * (dreaming), which is the same folder unless git tracks the project's .godot.
 */
function journalDirs(root: string): string[] {
  return [...new Set([journalDir(root), privateJournalDir(root)])];
}

/** Where journal entries of private writes (dreaming) and the log of undone writes are kept. */
export function privateJournalDir(root: string): string {
  return join(localDataDir(root), "journal");
}

function idsIn(dir: string): number[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((d) => /^\d+$/.test(d) && existsSync(join(dir, d, "entry.json")))
    .map(Number);
}

/** Every entry id with its folder, oldest first. */
function entryIds(root: string): { id: number; dir: string }[] {
  return journalDirs(root)
    .flatMap((dir) => idsIn(dir).map((id) => ({ id, dir: join(dir, String(id)) })))
    .sort((a, b) => a.id - b.id);
}

/** A write the journal refused or the disk failed, after the call's earlier writes were put back. */
export class JournalWriteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JournalWriteError";
  }
}

/** Removes a folder and the folders in it when none of them holds a file. */
function removeEmptyDirs(dir: string): void {
  try {
    for (const e of readdirSync(dir, { withFileTypes: true })) if (e.isDirectory()) removeEmptyDirs(join(dir, e.name));
    rmdirSync(dir);
  } catch {
    // Something is in it, or it is gone: it stays.
  }
}

/** One call's writes. Writes go through it; commit() stores the entry when anything was written. */
export class JournalWriter {
  private readonly root: string;
  private readonly tool: string;
  private readonly summary: string;
  private readonly note: string | undefined;
  private readonly before = new Map<string, { existed: boolean; data?: Buffer; notKept?: boolean }>();
  /**
   * Files this call only renamed (res:// paths): neither path is in `before`, `to` was not there, and nothing else of
   * this call touched them. A later write to either path turns the move back into copies (see `unmove`).
   */
  private readonly moves: { from: string; to: string }[] = [];
  private dir: string | undefined;
  private id = 0;
  private learning: LearningUndo | undefined;
  /** Files outside the project this call may write and keep (the dream's files in the private state folder). */
  private readonly outside = new Set<string>();
  /** Folders this call made for its files, first made first. */
  private readonly madeDirs: string[] = [];

  /** The folder this call's entry goes into (the project's journal, or the private one). */
  private readonly entriesDir: string;

  constructor(root: string, tool: string, summary: string, note?: string, options: { private?: boolean } = {}) {
    this.root = root;
    this.tool = tool;
    this.summary = summary;
    this.note = note;
    this.entriesDir = options.private ? privateJournalDir(root) : journalDir(root);
  }

  /** Lets this call keep a file outside the project in the journal, such as a dream file in the private state folder. */
  allowOutside(full: string): void {
    this.outside.add(full);
  }

  /** Records what this call changed in the learning file, so undo can put it back. */
  recordLearning(undo: LearningUndo): void {
    if (!undo.lessons.length && !Object.keys(undo.dismissed ?? {}).length && !Object.keys(undo.verified ?? {}).length) return;
    this.learning = {
      lessons: [...(this.learning?.lessons ?? []), ...undo.lessons],
      dismissed: { ...undo.dismissed, ...this.learning?.dismissed },
      verified: { ...undo.verified, ...this.learning?.verified },
    };
  }

  /** The res:// path of a file the journal keeps, or undefined for one it leaves to the caller (outside the project). */
  private tracked(full: string): string | undefined {
    // Only files in the project: a model written elsewhere is the caller's own.
    if (!isInside(this.root, full) && !this.outside.has(full)) return undefined;
    return toResPath(this.root, full);
  }

  /** The file as it is now: a copy, or (too big) only that it was there. */
  private static state(full: string): { existed: boolean; data?: Buffer; notKept?: boolean } {
    // One open file for the size and the copy, so the copy is the file as it was measured.
    let fd: number;
    try {
      fd = openSync(full, "r");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return { existed: false };
    }
    try {
      const size = fstatSync(fd).size;
      return size > MAX_COPY ? { existed: true, notKept: true } : { existed: true, data: readFileSync(fd) };
    } finally {
      closeSync(fd);
    }
  }

  /**
   * Turns the moves that involve `res` into copies, before this call touches either path again: the file at `to` is
   * what `from` was, and `to` was not there. A rename and then a write to the new file (an .import that names its
   * source) is undone like any write.
   */
  private unmove(res: string): void {
    for (let i = this.moves.length - 1; i >= 0; i--) {
      const m = this.moves[i]!;
      if (m.from !== res && m.to !== res) continue;
      this.moves.splice(i, 1);
      const state = JournalWriter.state(fromResPath(this.root, m.to));
      // Gone since (removed outside the journal): there is nothing to copy back.
      this.before.set(m.from, state.existed ? state : { existed: true, notKept: true });
      this.before.set(m.to, { existed: false });
    }
  }

  /** Remember the file as it is now, the first time this call touches it (before a write made elsewhere). */
  remember(full: string): void {
    this.boundary(full);
    // Reading the file as it was can fail (a folder in its place, a locked file): that rolls back as a failed write does.
    this.disk(full, this.before.size + this.moves.length, () => this.keepBefore(full));
  }

  private keepBefore(full: string): void {
    const res = this.tracked(full);
    if (res === undefined) return;
    this.unmove(res);
    if (this.before.has(res)) return;
    this.before.set(res, JournalWriter.state(full));
  }

  /** Refuses a protected path (godotwright.json "protect"); what this call wrote before is kept in the journal, so undo still works. */
  private guard(full: string): void {
    try {
      assertWritable(full);
    } catch (error) {
      if (this.before.size || this.moves.length) this.commit();
      throw error;
    }
  }

  /**
   * Refuses a path that is in the project by name but not in fact: a folder or file on the way is a symbolic link that
   * leaves the project, so the write would land outside it. What this call wrote before is put back first.
   */
  private boundary(full: string): void {
    if (this.outside.has(full) || !isInside(this.root, full)) return;
    const real = leavesProject(this.root, full);
    if (real === undefined) return;
    this.fail(`${toResPath(this.root, full)} is a link that leaves the project, or lies behind one (it really is ${real}); Godotwright writes only inside ${this.root}`);
  }

  /** Makes the folder of a file, and remembers the folders it had to make (a rollback removes them again). */
  private folderFor(full: string): void {
    const made = mkdirSync(dirname(full), { recursive: true });
    if (made) this.madeDirs.push(made);
  }

  /**
   * Puts every file this call touched back as it was, newest move first. Returns the res:// paths it could not put
   * back (no copy was kept, or the disk refused again).
   */
  private rollback(): string[] {
    const failed: string[] = [];
    for (const m of [...this.moves].reverse()) {
      const from = fromResPath(this.root, m.from);
      try {
        mkdirSync(dirname(from), { recursive: true });
        renameSync(fromResPath(this.root, m.to), from);
      } catch {
        failed.push(m.to);
      }
    }
    for (const [file, b] of this.before) {
      const full = fromResPath(this.root, file);
      try {
        if (!b.existed) rmSync(full, { force: true });
        else if (b.data) {
          // Only a file that differs is written: one that was remembered and never reached stays untouched.
          const now = JournalWriter.state(full);
          if (!now.data || !now.data.equals(b.data)) {
            mkdirSync(dirname(full), { recursive: true });
            writeFileSync(full, b.data);
          }
        } else failed.push(file);
      } catch {
        failed.push(file);
      }
    }
    for (const dir of this.madeDirs.reverse()) removeEmptyDirs(dir);
    this.madeDirs.length = 0;
    return failed;
  }

  /**
   * A write of this call failed: the files written before it are put back, so the project is as it was. Only when a
   * file cannot be put back is the entry stored instead, so `undo` can still try.
   */
  private fail(reason: string, touched = this.before.size + this.moves.length): never {
    const failed = this.before.size + this.moves.length ? this.rollback() : [];
    if (failed.length) {
      const id = this.commit();
      throw new JournalWriteError(`${reason}. ${failed.length} file${failed.length === 1 ? "" : "s"} written before it could not be put back (${failed.slice(0, 5).join(", ")})${id === undefined ? "" : `; journal #${id} holds what was kept: godot_undo`}`);
    }
    this.before.clear();
    this.moves.length = 0;
    throw new JournalWriteError(`${reason}. Nothing was changed${touched ? `: what was written before it (${touched} file${touched === 1 ? "" : "s"}) was put back` : ""}`);
  }

  /** Runs one disk operation of this call; when the disk refuses it, the call is rolled back (see `fail`). */
  private disk(full: string, done: number, op: () => void): void {
    try {
      op();
    } catch (error) {
      if (error instanceof JournalWriteError) throw error;
      const res = this.tracked(full) ?? full;
      this.fail(`could not write ${res}: ${error instanceof Error ? error.message : String(error)}`, done);
    }
  }

  write(full: string, data: string | Uint8Array): void {
    this.boundary(full);
    this.guard(full);
    const done = this.before.size + this.moves.length;
    this.remember(full);
    this.disk(full, done, () => {
      this.folderFor(full);
      writeFileSync(full, data);
    });
  }

  /**
   * Renames a file. A file this call did not touch otherwise, moved to a free path, is recorded as a move without a
   * copy (undo renames it back, whatever its size); anything else keeps copies, as a write does.
   */
  move(from: string, to: string): void {
    this.boundary(from);
    this.boundary(to);
    this.guard(from);
    this.guard(to);
    const done = this.before.size + this.moves.length;
    const source = this.tracked(from);
    const target = this.tracked(to);
    const involved = (res: string) => this.moves.some((m) => m.from === res || m.to === res);
    if (source !== undefined && target !== undefined && source !== target) {
      const chained = this.moves.find((m) => m.to === source);
      if (chained && chained.from === target) {
        // Back where it was before this call: nothing left to undo for it.
        this.moves.splice(this.moves.indexOf(chained), 1);
        this.disk(to, done, () => {
          this.folderFor(to);
          renameSync(from, to);
        });
        return;
      }
      const free = !this.before.has(target) && !involved(target) && !existsSync(to);
      if (free && (chained || (!this.before.has(source) && isFile(from)))) {
        this.disk(to, done, () => {
          this.folderFor(to);
          renameSync(from, to);
        });
        if (chained) chained.to = target;
        else this.moves.push({ from: source, to: target });
        return;
      }
    }
    this.remember(from);
    this.remember(to);
    this.disk(to, done, () => {
      this.folderFor(to);
      renameSync(from, to);
    });
  }

  /**
   * Stores the entry; returns its id, or undefined when nothing was written. Calling it again (after a refused write
   * already stored the entry) updates the same entry instead of adding a second one.
   */
  commit(): number | undefined {
    if (!this.before.size && !this.moves.length && !this.learning) return undefined;
    if (this.dir === undefined || !existsSync(this.dir)) {
      const ids = entryIds(this.root);
      this.id = (ids.at(-1)?.id ?? 0) + 1;
      this.dir = join(this.entriesDir, String(this.id));
    }
    mkdirSync(this.dir, { recursive: true });
    const files: JournalFile[] = [];
    let i = 0;
    for (const [file, b] of this.before) {
      const full = fromResPath(this.root, file);
      const after = fileHash(full);
      const entry: JournalFile = { file, existed: b.existed, after };
      if (b.data) {
        entry.copy = `${i++}.before`;
        writeFileSync(join(this.dir, entry.copy), b.data);
      }
      if (b.notKept) entry.notKept = true;
      files.push(entry);
    }
    const entry: JournalEntry = {
      id: this.id,
      tool: this.tool,
      summary: this.summary,
      date: new Date().toISOString(),
      files,
      ...(this.moves.length ? { moves: this.moves.map((m) => ({ ...m, hash: fileHash(fromResPath(this.root, m.to)) })) } : {}),
      ...(this.note ? { note: this.note } : {}),
      ...(this.learning ? { learning: this.learning } : {}),
    };
    writeFileSync(join(this.dir, "entry.json"), `${JSON.stringify(entry, null, 2)}\n`);
    for (const old of entryIds(this.root).slice(0, -KEEP)) rmSync(old.dir, { recursive: true, force: true });
    return this.id;
  }
}

export function readJournal(path: string): { root: string; entries: JournalEntry[] } {
  const root = projectRootOf(path);
  const entries = entryIds(root).map(({ dir }) => JSON.parse(readFileSync(join(dir, "entry.json"), "utf8")) as JournalEntry);
  return { root, entries };
}

export interface UndoResult {
  /** `lessons`: local lessons put back in the learning file; `kept`: lessons left alone because they changed since. */
  undone: { entry: JournalEntry; restored: string[]; removed: string[]; lessons?: { restored: string[]; kept: string[] } }[];
  /**
   * The entry that could not be undone, and why. `outside`: a path of the entry that leaves the project (through `..`
   * or a symbolic link) or a copy name that is not a file of the entry's folder; nothing of such an entry is touched.
   */
  blocked?: { entry: JournalEntry; changed: string[]; notKept: string[]; outside?: string[] };
  left: number;
}

/**
 * Undoes the last `steps` entries, newest first. An entry whose files changed after the write (by hand, or by another
 * tool outside the journal) stops the undo there, unless `force`: then those changes are lost.
 */
export function undoJournal(path: string, options: { steps?: number; force?: boolean } = {}): UndoResult {
  const { root, entries } = readJournal(path);
  const steps = Math.max(1, options.steps ?? 1);
  const undone: UndoResult["undone"] = [];
  let blocked: UndoResult["blocked"];
  for (const entry of entries.slice(-steps).reverse()) {
    const dir = entryIds(root).find((e) => e.id === entry.id)!.dir;
    const changed: string[] = [];
    const notKept: string[] = [];
    const moves = entry.moves ?? [];
    // An entry kept in the project can come with a cloned repository: every path it names must stay in the project
    // (no `..`, no link out of it), and every copy must be a plain file of the entry's folder. An entry in the user's
    // own state folder (outside the project) was written by Godotwright and may name its own files out there.
    const inProject = isInside(root, dir);
    const outside = inProject
      ? [...entry.files.map((f) => f.file), ...moves.flatMap((m) => [m.from, m.to])].filter((p) => typeof p !== "string" || !staysInProject(root, p))
      : [];
    for (const f of entry.files) if (f.copy !== undefined && !plainCopyName(f.copy)) outside.push(`${f.file} (copy ${String(f.copy)})`);
    if (outside.length) {
      blocked = { entry, changed: [], notKept: [], outside };
      break;
    }
    for (const f of entry.files) {
      const full = fromResPath(root, f.file);
      const now = fileHash(full);
      if (now !== f.after) changed.push(f.file);
      if (f.notKept) notKept.push(f.file);
    }
    for (const m of moves) {
      // The renamed file must be as the write left it, and its old name still free.
      if (fileHash(fromResPath(root, m.to)) !== m.hash) changed.push(m.to);
      if (existsSync(fromResPath(root, m.from))) changed.push(m.from);
    }
    if ((changed.length && !options.force) || notKept.length) {
      blocked = { entry, changed, notKept };
      break;
    }
    // Undo writes too: a protected file is refused before any file of the entry is put back.
    for (const f of entry.files) assertWritable(fromResPath(root, f.file));
    for (const m of moves) for (const p of [m.from, m.to]) assertWritable(fromResPath(root, p));
    const restored: string[] = [];
    const removed: string[] = [];
    for (const m of [...moves].reverse()) {
      // Forced, and the file is gone: there is nothing to rename back.
      if (!moveBack(fromResPath(root, m.to), fromResPath(root, m.from))) continue;
      restored.push(m.from);
      removed.push(m.to);
    }
    for (const f of entry.files) {
      const full = fromResPath(root, f.file);
      if (f.existed && f.copy) {
        mkdirSync(dirname(full), { recursive: true });
        writeFileSync(full, readFileSync(join(dir, f.copy)));
        restored.push(f.file);
      } else if (!f.existed) {
        try {
          rmSync(full);
          removed.push(f.file);
        } catch {
          // Already gone.
        }
      }
    }
    let lessons: { restored: string[]; kept: string[] } | undefined;
    if (entry.learning) {
      const undo = entry.learning;
      saveLearning((data) => {
        const r = applyLearningUndo(data, undo, options.force === true);
        lessons = { restored: r.restored, kept: r.skipped };
      });
    }
    rmSync(dir, { recursive: true, force: true });
    logUndone(root, entry);
    undone.push({ entry, restored, removed, ...(lessons ? { lessons } : {}) });
  }
  return { undone, ...(blocked ? { blocked } : {}), left: entryIds(root).length };
}

/** Whether a journal path names a file inside the project, also after the links on the way are followed. */
function staysInProject(root: string, res: string): boolean {
  if (!res.startsWith("res://")) return false;
  const full = fromResPath(root, res);
  return isInside(root, full) && leavesProject(root, full) === undefined;
}

/** A copy name the journal writes (`0.before`): a plain file name, never a path or `..`. */
function plainCopyName(name: unknown): boolean {
  return typeof name === "string" && /^[\w.-]+$/.test(name) && !/^\.+$/.test(name);
}

/** The kind of a file, for the undone log: its extension, or the name for project.godot and files without one. */
function fileKind(file: string): string {
  const name = file.slice(file.lastIndexOf("/") + 1);
  if (name === "project.godot") return name;
  return extname(name).toLowerCase() || "(none)";
}

/** Keeps a short, anonymous record of an undone write (tool and file kinds only) for `godotwright dream`. */
function logUndone(root: string, entry: JournalEntry): void {
  try {
    const file = join(privateJournalDir(root), "undone.jsonl");
    const files = [...entry.files.map((f) => f.file), ...(entry.moves ?? []).map((m) => m.from)];
    const line: UndoneWrite = { tool: entry.tool, kinds: [...new Set(files.map(fileKind))].sort(), date: entry.date, undoneAt: new Date().toISOString() };
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${JSON.stringify(line)}\n`);
    const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
    if (lines.length > KEEP_UNDONE) writeFileSync(file, `${lines.slice(-KEEP_UNDONE).join("\n")}\n`);
  } catch {
    // The log only feeds `godotwright dream`; an undo never fails over it.
  }
}

/** The undone writes of a project, oldest first (empty when there are none). */
export function readUndone(root: string): UndoneWrite[] {
  try {
    const out: UndoneWrite[] = [];
    for (const line of readFileSync(join(privateJournalDir(root), "undone.jsonl"), "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const u = JSON.parse(line) as Partial<UndoneWrite>;
        if (typeof u.tool === "string" && Array.isArray(u.kinds) && typeof u.date === "string" && typeof u.undoneAt === "string") {
          out.push({ tool: u.tool, kinds: u.kinds.filter((k): k is string => typeof k === "string"), date: u.date, undoneAt: u.undoneAt });
        }
      } catch {
        // A broken line is skipped.
      }
    }
    return out;
  } catch {
    return [];
  }
}

const when = (iso: string) => iso.slice(0, 16).replace("T", " ");
/** A file as printed: one outside the project (the dream's private state folder) by its name only, never its path. */
const shown = (file: string) => (file.startsWith("res://../") ? `(private)/${file.slice(file.lastIndexOf("/") + 1)}` : file);

export function formatJournal(entries: JournalEntry[], limit = 15): string {
  if (!entries.length) return "journal: no Godotwright writes to undo in this project\n";
  const out = [`journal: ${entries.length} write${entries.length === 1 ? "" : "s"} can be undone, newest first:`];
  for (const e of entries.slice(-limit).reverse()) {
    const files = [...(e.moves ?? []).map((m) => `${shown(m.from)} -> ${shown(m.to)}`), ...e.files.map((f) => shown(f.file))];
    out.push(`#${e.id} ${when(e.date)} UTC ${e.tool}: ${e.summary} (${files.slice(0, 3).join(", ")}${files.length > 3 ? ` +${files.length - 3} more` : ""})`);
  }
  out.push("Next: godot_undo (steps: n) undoes the newest n writes; a file changed by hand since is left alone unless force.");
  return `${out.join("\n")}\n`;
}

export function formatUndo(r: UndoResult): string {
  const out: string[] = [];
  for (const u of r.undone) {
    const parts = [u.restored.length ? `${u.restored.length} file${u.restored.length === 1 ? "" : "s"} restored` : "", u.removed.length ? `${u.removed.length} new file${u.removed.length === 1 ? "" : "s"} removed` : ""].filter(Boolean);
    if (u.lessons?.restored.length) parts.push(`${u.lessons.restored.length} lesson${u.lessons.restored.length === 1 ? "" : "s"} put back in the learning file`);
    out.push(`undone #${u.entry.id} ${u.entry.tool}: ${u.entry.summary}: ${parts.join(", ") || "nothing left to restore"}`);
    for (const f of [...u.restored, ...u.removed].slice(0, 12)) out.push(`  ${shown(f)}`);
    if (u.lessons?.kept.length) out.push(`  left alone (changed since): ${u.lessons.kept.join(", ")}`);
    if (u.entry.note) out.push(`  note: ${u.entry.note}`);
  }
  if (r.blocked) {
    const b = r.blocked;
    if (b.outside?.length) out.push(`not undone #${b.entry.id} ${b.entry.tool}: the entry names ${b.outside.map((p) => String(p)).join(", ")}, outside the project or behind a link that leaves it; nothing was changed. Remove .godot/godotwright/journal/${b.entry.id} if you did not make this entry`);
    else if (b.notKept.length) out.push(`not undone #${b.entry.id} ${b.entry.tool}: no copy was kept of ${b.notKept.map(shown).join(", ")} (too big); restore it from version control`);
    else out.push(`not undone #${b.entry.id} ${b.entry.tool}: ${b.changed.map(shown).join(", ")} changed after that write; undo with force: true to lose those changes, or edit by hand`);
  }
  if (!r.undone.length && !r.blocked) out.push("nothing to undo: no Godotwright writes are in the journal");
  out.push(`${r.left} older write${r.left === 1 ? "" : "s"} can still be undone.`);
  if (r.undone.length) out.push("Next: godot_review the restored files; a running game session needs a reload or restart to see them.");
  return `${out.join("\n")}\n`;
}

/**
 * Renames a moved file back, making its old folder when that is gone too. False when the file itself is gone (a
 * forced undo of a file deleted since); a folder made for it is removed again. One rename, no exists check first, so
 * nothing can change between a check and the rename.
 */
function moveBack(to: string, from: string): boolean {
  const gone = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
  try {
    renameSync(to, from);
    return true;
  } catch (error) {
    if (!gone(error)) throw error;
  }
  const made = mkdirSync(dirname(from), { recursive: true });
  try {
    renameSync(to, from);
    return true;
  } catch (error) {
    if (made) {
      for (let dir = dirname(from); ; dir = dirname(dir)) {
        try {
          rmdirSync(dir);
        } catch {
          break;
        }
        if (dir === made) break;
      }
    }
    if (gone(error)) return false;
    throw error;
  }
}
