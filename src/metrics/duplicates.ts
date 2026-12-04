import type { ScriptOutline } from "../godot/gdscript.js";
import { withoutSubResource } from "../project/files.js";
import { tokenize } from "../review/tokens.js";

/**
 * Duplicate code in the project's own GDScript, without Godot.
 *
 * Every script becomes one row of tokens (src/review/tokens.ts). The first token of a statement also carries how far
 * the statement is indented compared with the one before, so two pieces only match when their blocks nest alike (the
 * first statement of a piece is free: what came before it is not part of the copy). In
 * "exact" mode names and literals are kept as written; in "structural" mode strings and numbers are replaced by a
 * placeholder, so copies that differ only in their values match too.
 *
 * A window of `minTokens` tokens that starts at a statement is hashed with a polynomial rolling hash (one pass of
 * prefix hashes over all tokens, so every window costs O(1)); a window whose hash was seen before is compared token by
 * token and then grown forward for as long as both sides stay the same, which merges all overlapping windows into one
 * maximal clone. Copies that cover the same code are put in one group. Linear in the size of the project.
 */

export type DuplicateMode = "exact" | "structural";

export interface DuplicateOptions {
  /** The least tokens a clone has (default 60). */
  minTokens?: number;
  /** The least lines a clone spans (default 6). */
  minLines?: number;
  /** "exact" (default): names and literals as written. "structural": strings and numbers replaced. */
  mode?: DuplicateMode;
  /** Also look in res://addons/ (default false). */
  includeAddons?: boolean;
  /** Also look in tests: a `test` or `tests` folder, `test_*.gd` and `*_test.gd` (default false). */
  includeTests?: boolean;
  /** The most groups returned, largest first (default: all). */
  maxGroups?: number;
}

export interface CloneOccurrence {
  file: string;
  startLine: number;
  endLine: number;
  tokens: number;
  lines: number;
}

export interface CloneGroup {
  /** Size of the largest copy. */
  tokens: number;
  lines: number;
  /** Every place the code is, by file and line; at least two. */
  occurrences: CloneOccurrence[];
  /** What to do about it. */
  suggestion: string;
}

export interface DuplicateReport {
  mode: DuplicateMode;
  minTokens: number;
  minLines: number;
  /** Scripts looked at. */
  files: number;
  /** Tokens looked at. */
  tokens: number;
  /** All groups found, before `maxGroups`. */
  total: number;
  /** Lines that are a copy of other lines: every occurrence but the first of each group. */
  duplicatedLines: number;
  /** Largest first. */
  groups: CloneGroup[];
}

export const DEFAULT_MIN_TOKENS = 60;
export const DEFAULT_MIN_LINES = 6;

/** The scripts to compare: `scripts` by res:// path, and the files that come from a base project (never compared). */
export interface DuplicateSource {
  scripts: ReadonlyMap<string, ScriptOutline>;
  external?: ReadonlySet<string>;
}

const TEST_PATH = /(?:^|\/)tests?\/|(?:^|\/)test_[^/]*\.gd$|_test\.gd$/i;
const HASH_BASE = 1_000_003;
/** A clone of fewer different tokens than this is a table of values, not code. */
const MIN_DISTINCT = 10;

interface Region {
  start: number;
  end: number;
  run: number;
}

/** Finds repeated code in the scripts of a loaded project (`loadProject(...)`, or `pm.data`). Pure: reads nothing from disk. */
export function findDuplicates(project: DuplicateSource, options: DuplicateOptions = {}): DuplicateReport {
  const minTokens = Math.max(8, Math.floor(options.minTokens ?? DEFAULT_MIN_TOKENS));
  const minLines = Math.max(1, Math.floor(options.minLines ?? DEFAULT_MIN_LINES));
  const mode = options.mode ?? "exact";
  const files: string[] = [];
  for (const file of project.scripts.keys()) {
    const own = withoutSubResource(file);
    if (project.external?.has(own)) continue;
    if (!options.includeAddons && own.startsWith("res://addons/")) continue;
    if (!options.includeTests && TEST_PATH.test(own.replace(/^res:\/\//, ""))) continue;
    files.push(file);
  }
  files.sort();

  // One row of token ids for the whole project, with a unique negative id after each file so nothing matches across files.
  const ids: number[] = [];
  /** The same, but the first token of a statement without its indentation: what a window starts with. */
  const bare: number[] = [];
  const lineOf: number[] = [];
  const endLineOf: number[] = [];
  const statementStarts: number[] = [];
  const fileStart: number[] = [];
  const idOf = new Map<string, number>();
  const id = (text: string): number => {
    let n = idOf.get(text);
    if (n === undefined) idOf.set(text, (n = idOf.size + 1));
    return n;
  };
  files.forEach((file, f) => {
    fileStart.push(ids.length);
    let indent = 0;
    for (const ll of project.scripts.get(file)!.logicalLines) {
      const tokens = tokenize(ll.code);
      if (!tokens.length) continue;
      const delta = /^(?:static\s+)?func\b/.test(ll.code) ? "f" : String(ll.indent - indent);
      indent = ll.indent;
      statementStarts.push(ids.length);
      for (let i = 0; i < tokens.length; i++) {
        const tok = tokens[i]!;
        const c = tok.t.charCodeAt(0);
        let text = tok.t;
        if (c === 34 || c === 39) text = mode === "exact" ? ll.text.slice(tok.i, tok.i + tok.t.length) : '""';
        else if (c >= 48 && c <= 57 && mode === "structural") text = "0";
        const plain = id(text);
        ids.push(i === 0 ? id(`\n${delta}\n${text}`) : plain);
        bare.push(plain);
        lineOf.push(ll.line);
        endLineOf.push(ll.endLine);
      }
    }
    ids.push(-(f + 1));
    bare.push(-(f + 1));
    lineOf.push(0);
    endLineOf.push(0);
  });
  const n = ids.length;
  const fileAt = (pos: number): number => {
    let lo = 0;
    let hi = fileStart.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (fileStart[mid]! <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const report = (groups: CloneGroup[], total: number, duplicatedLines: number): DuplicateReport => ({ mode, minTokens, minLines, files: files.length, tokens: n - files.length, total, duplicatedLines, groups });
  if (n < 2 * minTokens) return report([], 0, 0);

  // Prefix hashes modulo 2^32: the hash of ids[a..a+len) is prefix[a+len] - prefix[a] * BASE^len.
  const prefix = new Uint32Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = (Math.imul(prefix[i]!, HASH_BASE) + ids[i]!) >>> 0;
  let power = 1;
  for (let i = 0; i < minTokens; i++) power = Math.imul(power, HASH_BASE) >>> 0;
  let lead = 1;
  for (let i = 1; i < minTokens; i++) lead = Math.imul(lead, HASH_BASE) >>> 0;
  /** The hash of the window at a statement start, its first token taken without indentation. */
  const windowHash = (a: number): number => (prefix[a + minTokens]! - Math.imul(prefix[a]!, power) + Math.imul(bare[a]! - ids[a]!, lead)) >>> 0;

  const seen = new Map<number, number>();
  const runs: { a: number; b: number; length: number }[] = [];
  let covered = 0;
  let file = 0;
  for (const p of statementStarts) {
    while (file + 1 < fileStart.length && fileStart[file + 1]! <= p) file++;
    const fileEnd = (file + 1 < fileStart.length ? fileStart[file + 1]! : n) - 1;
    if (p + minTokens > fileEnd) continue;
    const hash = windowHash(p);
    const q = seen.get(hash);
    seen.set(hash, p);
    // Inside the clone found last: the same pair again, one statement on.
    if (q === undefined || p + minTokens <= covered) continue;
    let same = bare[q] === bare[p];
    for (let k = 1; k < minTokens && same; k++) same = ids[q + k] === ids[p + k];
    if (!same) continue;
    let length = minTokens;
    while (p + length < n && ids[q + length] === ids[p + length] && q + length < p) length++;
    // The two copies must not overlap (a repeating table matches itself one row on).
    if (q + length > p) continue;
    covered = p + length;
    runs.push({ a: q, b: p, length });
  }

  // Keep the runs that are long enough in lines and are code, then group the copies that cover the same tokens.
  const spanLines = (start: number, length: number): number => endLineOf[start + length - 1]! - lineOf[start]! + 1;
  const kept = runs.filter((r) => {
    if (spanLines(r.a, r.length) < minLines || spanLines(r.b, r.length) < minLines) return false;
    const distinct = new Set<number>();
    for (let k = 0; k < r.length && distinct.size < MIN_DISTINCT; k++) distinct.add(ids[r.b + k]!);
    return distinct.size >= MIN_DISTINCT;
  });
  const parent = kept.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
    return i;
  };
  const regions: Region[] = kept.flatMap((r, run) => [
    { start: r.a, end: r.a + r.length, run },
    { start: r.b, end: r.b + r.length, run },
  ]);
  regions.sort((x, y) => x.start - y.start || y.end - x.end);
  const sameCode = (x: Region, y: Region): boolean => 2 * (Math.min(x.end, y.end) - Math.max(x.start, y.start)) >= Math.min(x.end - x.start, y.end - y.start);
  for (let i = 0; i < regions.length; i++) {
    for (let j = i + 1; j < regions.length && regions[j]!.start < regions[i]!.end && j < i + 50; j++) {
      if (sameCode(regions[i]!, regions[j]!)) parent[find(regions[j]!.run)] = find(regions[i]!.run);
    }
  }
  const byGroup = new Map<number, Region[]>();
  for (const r of regions) {
    const root = find(r.run);
    const list = byGroup.get(root);
    if (list) list.push(r);
    else byGroup.set(root, [r]);
  }
  const groups: CloneGroup[] = [];
  for (const list of byGroup.values()) {
    // `list` is in order of start: copies of one group that overlap are one occurrence.
    const merged: { start: number; end: number }[] = [];
    for (const r of list) {
      const last = merged[merged.length - 1];
      if (last && r.start < last.end) last.end = Math.max(last.end, r.end);
      else merged.push({ start: r.start, end: r.end });
    }
    if (merged.length < 2) continue;
    const occurrences = merged.map((m): CloneOccurrence => {
      const startLine = lineOf[m.start]!;
      const endLine = endLineOf[m.end - 1]!;
      return { file: files[fileAt(m.start)]!, startLine, endLine, tokens: m.end - m.start, lines: endLine - startLine + 1 };
    });
    occurrences.sort((x, y) => (x.file < y.file ? -1 : x.file > y.file ? 1 : x.startLine - y.startLine));
    const largest = occurrences.reduce((x, y) => (y.tokens > x.tokens ? y : x));
    groups.push({ tokens: largest.tokens, lines: largest.lines, occurrences, suggestion: suggest(occurrences) });
  }
  groups.sort((x, y) => y.tokens - x.tokens || y.occurrences.length - x.occurrences.length || (x.occurrences[0]!.file < y.occurrences[0]!.file ? -1 : x.occurrences[0]!.file > y.occurrences[0]!.file ? 1 : x.occurrences[0]!.startLine - y.occurrences[0]!.startLine));
  const duplicatedLines = groups.reduce((sum, g) => sum + g.occurrences.slice(1).reduce((s, o) => s + o.lines, 0), 0);
  return report(options.maxGroups === undefined ? groups : groups.slice(0, Math.max(0, options.maxGroups)), groups.length, duplicatedLines);
}

function suggest(occurrences: CloneOccurrence[]): string {
  const oneFile = occurrences.every((o) => o.file === occurrences[0]!.file);
  return oneFile
    ? "Extract the repeated code into one function of this script and call it from each place."
    : "Move the repeated code into a shared script (a base class both extend, or a helper with static functions) and call it from each place.";
}

/** `res://a.gd:10-24`. */
export const formatOccurrence = (o: CloneOccurrence): string => `${o.file}:${o.startLine}-${o.endLine}`;

/** The report as compact text, largest group first. */
export function formatDuplicates(r: DuplicateReport): string {
  if (r.total === 0) return `duplicates: none of ${r.minTokens}+ tokens over ${r.minLines}+ lines in ${r.files} script${r.files === 1 ? "" : "s"} (${r.mode})\n`;
  const out = [`duplicates: ${r.total} group${r.total === 1 ? "" : "s"}, ${r.duplicatedLines} duplicated lines in ${r.files} script${r.files === 1 ? "" : "s"} (${r.mode}, ${r.minTokens}+ tokens, ${r.minLines}+ lines)`];
  for (const g of r.groups) {
    out.push(`  ${g.tokens} tokens, ${g.lines} lines, ${g.occurrences.length} places: ${g.suggestion}`);
    for (const o of g.occurrences) out.push(`    ${formatOccurrence(o)}`);
  }
  if (r.groups.length < r.total) out.push(`  ... ${r.total - r.groups.length} more`);
  return `${out.join("\n")}\n`;
}
