import type { ProjectModel } from "../model.js";
import { finding, type Finding } from "../rules.js";

/**
 * GDScript the review cannot read is not clean GDScript. The review has no full parser, so a file that is not code at
 * all would pass every check and score 100. This is the part that is certain without one: a file that is not text, a
 * string that never closes, brackets that do not pair, git merge markers, and a block header (`if x:`, `func f():`)
 * with no indented body, as a script cut off after one has. Godot stops at each of these; everything else is left to
 * `godot_check`.
 */

export interface ParseProblem {
  line: number;
  message: string;
}

const CLOSER: Record<string, string> = { "(": ")", "[": "]", "{": "}" };

/** The first thing in a script's text that no GDScript parser gets past, or undefined. One pass over the text. */
export function scriptParseProblem(source: string): ParseProblem | undefined {
  const src = source.replace(/^﻿/, "");
  const nul = src.indexOf("\0");
  if (nul >= 0) return { line: lineOf(src, nul), message: "the file holds a NUL byte: it is not a text file, and Godot cannot load it as a script" };
  const open: { ch: string; line: number }[] = [];
  let line = 1;
  // The last character of the current line that is code (not a comment or space), whether the line goes on with a
  // `\`, the indent of the logical line, and a block header still waiting for its body.
  let last = "";
  let continued = false;
  let indent = "";
  let header: { line: number; indent: string } | undefined;
  for (let i = 0; i < src.length; i++) {
    if (i === 0 || src[i - 1] === "\n") {
      const end = src.indexOf("\n", i);
      const text = src.slice(i, end < 0 ? src.length : end);
      if (MERGE_MARKER.test(text)) return { line, message: `"${text.slice(0, 7)}" is a git merge marker: the merge of this file was never finished` };
      const lead = /^[ \t]*/.exec(text)![0];
      const rest = text.slice(lead.length).trim();
      if (rest !== "" && !rest.startsWith("#") && !open.length && !continued) {
        if (header && header.indent.startsWith(lead)) return { line: header.line, message: "the block that opens here has no indented body" };
        header = undefined;
        indent = lead;
      }
    }
    const ch = src[i]!;
    if (ch === "\n") {
      if (!open.length && last === ":") header = { line, indent };
      continued = last === "\\";
      last = "";
      line++;
      continue;
    }
    if (ch !== " " && ch !== "\t" && ch !== "\r" && ch !== "#") last = ch;
    if (ch === "#") {
      const end = src.indexOf("\n", i);
      if (end < 0) break;
      i = end - 1;
    } else if (ch === '"' || ch === "'") {
      // The same reading as the outline (src/godot/gdscript.ts): a plain string may run over lines, `\x` is a pair.
      const raw = src[i - 1] === "r" && !/[A-Za-z0-9_]/.test(src[i - 2] ?? "");
      const quote = src.startsWith(ch.repeat(3), i) ? ch.repeat(3) : ch;
      const start = line;
      let j = i + quote.length;
      while (j < src.length && !src.startsWith(quote, j)) {
        if (src[j] === "\\" && (!raw || src[j + 1] === ch || src[j + 1] === "\\")) j++;
        if (src[j] === "\n") line++;
        j++;
      }
      if (j >= src.length) return { line: start, message: `the string that opens here (${quote}) never closes` };
      i = j + quote.length - 1;
    } else if (ch === "(" || ch === "[" || ch === "{") open.push({ ch, line });
    else if (ch === ")" || ch === "]" || ch === "}") {
      const last = open.pop();
      if (!last) return { line, message: `"${ch}" closes nothing: there is no open bracket before it` };
      if (CLOSER[last.ch] !== ch) return { line, message: `"${ch}" closes the "${last.ch}" opened at line ${last.line}; "${CLOSER[last.ch]}" is missing` };
    }
  }
  const unclosed = open.at(-1);
  if (unclosed) return { line: unclosed.line, message: `the "${unclosed.ch}" opened here is never closed` };
  if (!open.length && last === ":") header = { line, indent };
  if (header) return { line: header.line, message: "the block that opens here has no body: the script ends after it (cut off?)" };
  return undefined;
}

/** A line git writes into a file whose merge stopped at a conflict: `<<<<<<< HEAD`, `|||||||`, `=======`, `>>>>>>> branch`. */
const MERGE_MARKER = /^(?:<{7}|\|{7}|={7}|>{7})(?: |\r?$)/;

function lineOf(text: string, index: number): number {
  let line = 1;
  for (let i = text.indexOf("\n"); i >= 0 && i < index; i = text.indexOf("\n", i + 1)) line++;
  return line;
}

/** `structure/parse-error` for a script Godot cannot parse: the other checks read it as far as they could. */
export function checkScriptParses(pm: ProjectModel, script: string): Finding[] {
  const source = pm.data.sources.get(script);
  if (source === undefined) return [];
  const problem = scriptParseProblem(source);
  if (!problem) return [];
  return [finding("structure/parse-error", script, problem.line, `could not parse file: ${problem.message}. Godot stops at this script, and the review read only what it could: fix it, then review again.`)];
}
