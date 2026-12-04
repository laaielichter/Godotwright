import type { ProjectData } from "../scan/scan.js";

/** A statement longer than this is data (a table, base64 in a constant), not code somebody reads. */
export const LONG_STATEMENT = 20_000;

/** How far into a statement its one big literal may start: `const NAME: Type = `, `return `, `x.y = `. */
const HEAD = 300;

const CLOSER: Record<string, string> = { "[": "]", "{": "}" };

/** The index just past the string literal that starts at `at`, or -1 when it does not close. */
function stringEnd(code: string, at: number): number {
  const ch = code[at]!;
  const quote = code.startsWith(ch.repeat(3), at) ? ch.repeat(3) : ch;
  for (let i = at + quote.length; i < code.length; i++) {
    if (code[i] === "\\") i++;
    else if (code.startsWith(quote, i)) return i + quote.length;
  }
  return -1;
}

/** The index just past the bracket that opens at `at`, or -1 when it does not close. One pass. */
function bracketEnd(code: string, at: number): number {
  const stack: string[] = [];
  for (let i = at; i < code.length; i++) {
    const ch = code[i]!;
    if (ch === '"' || ch === "'") {
      const end = stringEnd(code, i);
      if (end < 0) return -1;
      i = end - 1;
    } else if (ch === "#") {
      const nl = code.indexOf("\n", i);
      if (nl < 0) return -1;
      i = nl;
    } else if (ch === "[" || ch === "{" || ch === "(") {
      stack.push(ch === "(" ? ")" : CLOSER[ch]!);
    } else if (ch === "]" || ch === "}" || ch === ")") {
      if (stack.pop() !== ch) return -1;
      if (stack.length === 0) return i + 1;
    }
  }
  return -1;
}

/**
 * A long statement that ends in one big literal (`const DATA = "<200 KB of base64>"`, `var table = [ ... ]`), with
 * the literal emptied: `const DATA = ""`, `var table = []`. The name, the declared type and the kind of value stay,
 * which is all the review reads from such a line. Undefined when the statement is anything else.
 */
export function collapseLiteral(code: string): string | undefined {
  if (code.length <= LONG_STATEMENT) return undefined;
  const head = code.slice(0, HEAD);
  const at = head.search(/["'[{]/);
  if (at < 0) return undefined;
  const ch = code[at]!;
  const end = ch === "[" || ch === "{" ? bracketEnd(code, at) : stringEnd(code, at);
  if (end !== code.length) return undefined;
  const empty = ch === "[" ? "[]" : ch === "{" ? "{}" : ch + ch;
  return code.slice(0, at) + empty;
}

/** The statement as written, for each statement collapseLongLiterals emptied. */
const before = new WeakMap<object, { text: string; code: string; line: number }>();

/** The statement as the script has it, before collapseLongLiterals emptied its literal (or the statement itself). */
export function uncollapsed<T extends { text: string; code: string }>(ll: T): T {
  return (before.get(ll) as T | undefined) ?? ll;
}

/**
 * Empties the big literals of a project's scripts before the review reads them, so a constant of 200 KB costs what a
 * short one costs. Only the review's own copy of the project changes; the files are never touched.
 */
export function collapseLongLiterals(data: ProjectData): void {
  for (const [path, outline] of data.scripts) {
    if (!outline.logicalLines.some((ll) => ll.text.length > LONG_STATEMENT)) continue;
    const source = data.sources.get(path);
    const physical = source === undefined ? undefined : source.replace(/^﻿/, "").replace(/\r\n?/g, "\n").split("\n");
    let changed = false;
    const lines = outline.logicalLines.map((ll) => {
      const short = collapseLiteral(ll.text);
      if (short === undefined) return ll;
      changed = true;
      if (physical) {
        const indent = /^[ \t]*/.exec(physical[ll.line - 1] ?? "")![0];
        physical[ll.line - 1] = indent + short;
        for (let n = ll.line; n < ll.endLine && n < physical.length; n++) physical[n] = "";
      }
      const collapsed = { ...ll, text: short, code: short };
      before.set(collapsed, ll);
      return collapsed;
    });
    if (!changed) continue;
    data.scripts.set(path, { ...outline, logicalLines: lines });
    if (physical) data.sources.set(path, physical.join("\n"));
  }
}
