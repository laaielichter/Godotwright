import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { projectKey, stateDir } from "../learn/store.js";
import { findProjectRoot } from "../project/files.js";
import { formatFinding } from "./format.js";
import type { ReviewReport } from "./review.js";
import type { Finding } from "./rules.js";

/** What changed since the previous review of the same project. */
export interface ReviewDelta {
  /** Findings that were not there last time. */
  fresh: Finding[];
  /** Findings that were there last time and still are. */
  open: Finding[];
  /** How many findings of last time are gone. */
  fixed: number;
  /** How many findings there were last time. */
  previous: number;
  /** True when there was no previous review to compare with. */
  first: boolean;
}

/** Where the memory was kept before it moved out of the project; still read when there is no newer one. */
const LEGACY_STORE = join(".godot", "godotwright", "review-last.json");

/** A finding without its line number, so an edit above it does not make it "new". */
const keyOf = (f: Finding): string => `${f.file}|${f.rule}|${f.message}`;

/**
 * The memory of a project's last review: a file in Godotwright's state folder (`$GODOTWRIGHT_HOME`, else the usual
 * place per platform), named by a hash of the project folder. A review reads a project; it writes nothing into it.
 */
export function reviewMemoryFile(path: string): string | undefined {
  const root = findProjectRoot(path);
  return root ? join(stateDir(), "projects", projectKey(root), "review-last.json") : undefined;
}

function legacyPath(path: string): string | undefined {
  const root = findProjectRoot(path);
  return root ? join(root, LEGACY_STORE) : undefined;
}

/** The file of a remembered key (keys are `file|rule|message`). */
const fileOfKey = (key: string): string => key.slice(0, key.indexOf("|"));

export interface DeltaOptions {
  /** Remember this report for the next time (default true; false for unsaved code, a what-if). */
  remember?: boolean;
  /**
   * The files this review looked at (`reviewScope` of its options). Only the remembered findings of these files are
   * compared, and the memory of the others is kept as it was: a review that also looked at a named addon file, or at
   * all of res://addons/, does not make the next review without them report those findings as fixed. Default: all.
   */
  reviewed?: (file: string) => boolean;
}

/**
 * Compares the report with the previous review of this project and remembers the report for the next time.
 * The memory lives in Godotwright's state folder, not in the project (see `reviewMemoryFile`).
 */
export function reviewDelta(path: string, report: ReviewReport, options: DeltaOptions = {}): ReviewDelta {
  const file = reviewMemoryFile(path);
  const legacy = legacyPath(path);
  // A memory an earlier version left in the project's .godot/godotwright/ is read once, and never written again.
  const stored = file && existsSync(file) ? file : legacy && existsSync(legacy) ? legacy : undefined;
  let before: string[] | undefined;
  if (stored) {
    try {
      const data = JSON.parse(readFileSync(stored, "utf8")) as { keys?: unknown };
      if (Array.isArray(data.keys)) before = data.keys.filter((k): k is string => typeof k === "string");
    } catch {
      before = undefined;
    }
  }
  const now = report.findings.map(keyOf);
  const reviewed = options.reviewed;
  // What the last review found in files this one did not look at stays remembered, and is not compared.
  const compared = reviewed && before ? before.filter((k) => reviewed(fileOfKey(k))) : before;
  const kept = reviewed && before ? before.filter((k) => !reviewed(fileOfKey(k))) : [];
  if (file && options.remember !== false) {
    try {
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, `${JSON.stringify({ keys: [...kept, ...now] })}\n`);
    } catch {
      // A state folder that cannot be written: the project is reviewed all the same; only the memory is lost.
    }
  }
  if (!compared) return { fresh: report.findings, open: [], fixed: 0, previous: 0, first: true };
  const seen = new Set(compared);
  const fresh = report.findings.filter((f) => !seen.has(keyOf(f)));
  const open = report.findings.filter((f) => seen.has(keyOf(f)));
  const current = new Set(now);
  const fixed = compared.filter((k) => !current.has(k)).length;
  return { fresh, open, fixed, previous: compared.length, first: false };
}

/** Forgets the previous review of a project (the next delta starts over). */
export function forgetReview(path: string): void {
  for (const file of [reviewMemoryFile(path), legacyPath(path)]) if (file) rmSync(file, { force: true });
}

export interface DeltaFormat {
  /** At most this many new findings in full (default all). */
  cap?: number;
  /** Only findings in these res:// files. */
  focus?: string[];
  /** Leave out infos (default false). */
  noInfos?: boolean;
  indent?: string;
}

/**
 * The findings part of a review as a delta: new findings in full, the ones still open as one short line each,
 * and how many are fixed. Made for an agent in a fix loop, which already read the open ones last time.
 */
export function formatDelta(delta: ReviewDelta, options: DeltaFormat = {}): string {
  const pad = options.indent ?? "";
  const keep = (f: Finding) => (!options.focus?.length || options.focus.includes(f.file)) && !(options.noInfos && f.severity === "info");
  const fresh = delta.fresh.filter(keep);
  const open = delta.open.filter(keep);
  const out: string[] = [];
  if (delta.first) out.push(`${pad}first review of this project: every finding is new (the next review with only-new shows only what changed)`);
  else out.push(`${pad}since the last review: ${fresh.length} new, ${delta.fixed} fixed, ${open.length} still open (${delta.previous} before)`);
  const cap = options.cap ?? fresh.length;
  if (fresh.length) {
    out.push(`${pad}new:`);
    for (const f of fresh.slice(0, cap)) out.push(`${pad}  ${formatFinding(f)}`);
    if (fresh.length > cap) out.push(`${pad}  +${fresh.length - cap} more`);
  }
  if (open.length && !delta.first) {
    out.push(`${pad}still open (as reported before):`);
    for (const f of open.slice(0, Math.max(cap, 40))) out.push(`${pad}  ${f.file}${f.line ? `:${f.line}` : ""} ${f.severity} [${f.rule}]`);
    if (open.length > Math.max(cap, 40)) out.push(`${pad}  +${open.length - Math.max(cap, 40)} more`);
  }
  if (!fresh.length && !open.length) out.push(`${pad}no findings`);
  return `${out.join("\n")}\n`;
}
