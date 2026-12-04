import type { ClassOutline, FunctionInfo, LogicalLine, ScriptOutline } from "../godot/gdscript.js";
import { outlineScript } from "../godot/gdscript.js";
import { bodyOf } from "../review/checks/performance.js";
import { KEYWORDS, isIdent, tokenize } from "../review/tokens.js";
import { complexityOfScript } from "./complexity.js";
import { countLines, type LineCount } from "./stats.js";

/**
 * Maintainability of a GDScript file, without Godot.
 *
 * Cognitive complexity (per function) measures how hard the control flow is to follow, after SonarSource's definition:
 *   +1 for each `if`, `for`, `while` and `match`, and +1 more for every block it is nested in;
 *   +1 for each `elif` and `else` (no nesting bonus: they continue a decision that was already counted);
 *   +1 for each ternary `a if c else b`, and +1 more for every block it is nested in;
 *   +1 for each run of the same boolean operator (`a and b and c` is 1, `a and b or c` is 2).
 * A `match` counts once however many arms it has (a lookup reads as one decision); its arms are not a level of their
 * own, the `match` is. A lambda over several lines is a level. An early exit (`return`, `break`, `continue`) costs
 * nothing: a guard clause makes code easier to read, not harder.
 *
 * The maintainability score (per script, 0 to 100, higher is better) is the maintainability index as radon and Visual
 * Studio compute it, with its comment bonus:
 *   MI = 100 / 171 * (171 - 5.2 * ln(V) - 0.23 * G - 16.2 * ln(L) + 50 * sin(sqrt(2.4 * C)))
 * clamped to 0..100, where V is the Halstead volume of the script ((N1 + N2) * log2(n1 + n2): operators and operands,
 * total and distinct), G the summed cyclomatic complexity of its functions (src/metrics/complexity.ts; 1 for a script
 * without functions), L its lines of code, and C the share of its lines that are comments, in radians
 * (comment lines / total lines * pi / 180 * 100). A script without code scores 100.
 */

export interface Contributor {
  line: number;
  points: number;
  /** What adds the points, e.g. "`if` nested 3 deep". */
  what: string;
}

export interface FunctionCognitive {
  /** `name`, or `Inner.name` for a function of an inner class. */
  name: string;
  line: number;
  endLine: number;
  /** Lines from the `func` line to the last statement. */
  lines: number;
  cognitive: number;
  /** Every statement that adds to the total, in line order. */
  contributors: Contributor[];
}

export interface ScriptMetrics {
  lines: LineCount;
  functions: number;
  longestFunction?: { name: string; line: number; lines: number };
  /** Deepest level of blocks in any function: 0 for flat bodies. */
  maxNesting: number;
  cyclomatic: { total: number; max: number; average: number };
  /** Worst function first. */
  cognitive: { total: number; max: number; functions: FunctionCognitive[] };
  halsteadVolume: number;
  /** 0 to 100, higher is easier to maintain. */
  maintainability: number;
}

export const COGNITIVE_INFO = 15;
export const COGNITIVE_WARNING = 30;

const isMatch = (code: string): boolean => /^match\b/.test(code) && code.endsWith(":") && !/^match\s*(?::?=|\.|\[|,)/.test(code);
const AND = new Set(["and", "&&"]);
const OR = new Set(["or", "||"]);

/** Cognitive complexity of one function, from the statements of its body (see the rules at the top of this file). */
export function cognitiveOfBody(body: LogicalLine[]): { cognitive: number; contributors: Contributor[] } {
  const contributors: Contributor[] = [];
  const blocks: { indent: number; nests: boolean }[] = [];
  const matches: { indent: number; arms?: number }[] = [];
  for (const ll of body) {
    while (matches.length && ll.indent <= matches[matches.length - 1]!.indent) matches.pop();
    while (blocks.length && ll.indent <= blocks[blocks.length - 1]!.indent) blocks.pop();
    const nesting = blocks.filter((b) => b.nests).length;
    const open = matches[matches.length - 1];
    if (open && open.arms === undefined) open.arms = ll.indent;
    const arm = open !== undefined && ll.indent === open.arms;
    const tokens = tokenize(ll.code);
    const first = tokens[0]?.t;
    const deep = (word: string) => `\`${word}\`${nesting ? ` nested ${nesting} deep` : ""}`;
    const parts: { points: number; what: string }[] = [];
    if (!arm) {
      if (isMatch(ll.code)) {
        matches.push({ indent: ll.indent });
        parts.push({ points: 1 + nesting, what: deep("match") });
      } else if (first === "if" || first === "for" || first === "while") parts.push({ points: 1 + nesting, what: deep(first) });
      else if (first === "elif" || first === "else") parts.push({ points: 1, what: `\`${first}\`` });
    }
    let last = "";
    let runs = 0;
    let ternaries = 0;
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i]!.t;
      if (tokens[i - 1]?.t === ".") continue;
      if (t === "if" && i > 0) {
        ternaries++;
        last = "";
      } else if (t === "," || t === "else") last = "";
      const op = AND.has(t) ? "and" : OR.has(t) ? "or" : "";
      if (op && op !== last) runs++;
      if (op) last = op;
    }
    if (ternaries) parts.push({ points: ternaries * (1 + nesting), what: ternaries === 1 ? deep("a if c else b") : `${ternaries} ternaries${nesting ? ` nested ${nesting} deep` : ""}` });
    if (runs) parts.push({ points: runs, what: runs === 1 ? "`and`/`or`" : `${runs} runs of \`and\`/\`or\`` });
    if (parts.length) contributors.push({ line: ll.line, points: parts.reduce((n, p) => n + p.points, 0), what: parts.map((p) => p.what).join(" with ") });
    if (ll.code.endsWith(":")) blocks.push({ indent: ll.indent, nests: !arm });
  }
  return { cognitive: contributors.reduce((n, c) => n + c.points, 0), contributors };
}

/** Cognitive complexity of every function of a parsed script (inner classes too), worst first. */
export function cognitiveOfScript(script: ScriptOutline): FunctionCognitive[] {
  const out: FunctionCognitive[] = [];
  const walk = (cls: ClassOutline, prefix: string): void => {
    for (const fn of cls.functions) out.push(cognitiveOfFunction(script, fn, prefix + fn.name));
    for (const inner of cls.innerClasses) walk(inner, `${prefix}${inner.name}.`);
  };
  walk(script, "");
  return out.sort((a, b) => b.cognitive - a.cognitive || a.line - b.line);
}

export function cognitiveOfFunction(script: ScriptOutline, fn: FunctionInfo, name = fn.name): FunctionCognitive {
  return { name, line: fn.line, endLine: fn.endLine, lines: fn.endLine - fn.line + 1, ...cognitiveOfBody(bodyOf(script.logicalLines, fn)) };
}

/** The contributors that add most, biggest first (the earlier line first on a tie). */
export function biggestContributors(fn: Pick<FunctionCognitive, "contributors">, count = 3): Contributor[] {
  return [...fn.contributors].sort((a, b) => b.points - a.points || a.line - b.line).slice(0, count);
}

/** Halstead volume of the code: (N1 + N2) * log2(n1 + n2), with names, numbers, strings and node paths as operands. */
export function halsteadVolume(lines: LogicalLine[]): number {
  const distinct = new Set<string>();
  let total = 0;
  for (const ll of lines) {
    for (const tok of tokenize(ll.code)) {
      const c = tok.t[0]!;
      const literal = c === '"' || c === "'";
      const operand = literal || /\d/.test(c) || ((c === "$" || c === "%") && tok.t.length > 1) || (isIdent(tok.t) && !KEYWORDS.has(tok.t));
      // Strings are blanked in `code`: tell them apart by their text.
      distinct.add(`${operand ? "v" : "o"}${literal ? ll.text.slice(tok.i, tok.i + tok.t.length) : tok.t}`);
      total++;
    }
  }
  return distinct.size > 1 ? total * Math.log2(distinct.size) : 0;
}

/** The maintainability index, 0 to 100 (the formula is at the top of this file). */
export function maintainabilityIndex(volume: number, cyclomatic: number, lines: Pick<LineCount, "total" | "code" | "comment">): number {
  if (lines.code === 0 || volume <= 0) return 100;
  const comments = lines.total ? ((lines.comment / lines.total) * 100 * Math.PI) / 180 : 0;
  const raw = 171 - 5.2 * Math.log(volume) - 0.23 * cyclomatic - 16.2 * Math.log(lines.code) + 50 * Math.sin(Math.sqrt(2.4 * comments));
  return Math.round(Math.max(0, Math.min(100, (raw * 100) / 171)) * 10) / 10;
}

/** The maintainability metrics of one script: pass its source, and its outline when it is already parsed. */
export function scriptMetrics(source: string, outline?: ScriptOutline): ScriptMetrics {
  const script = outline ?? outlineScript(source);
  const lines = countLines(source);
  const cyclomatic = complexityOfScript(script);
  const cognitive = cognitiveOfScript(script);
  const total = cyclomatic.reduce((n, f) => n + f.complexity, 0);
  const longest = [...cyclomatic].sort((a, b) => b.lines - a.lines || a.line - b.line)[0];
  const volume = halsteadVolume(script.logicalLines);
  return {
    lines,
    functions: cyclomatic.length,
    ...(longest ? { longestFunction: { name: longest.name, line: longest.line, lines: longest.lines } } : {}),
    maxNesting: cyclomatic.reduce((n, f) => Math.max(n, f.nesting), 0),
    cyclomatic: { total, max: cyclomatic[0]?.complexity ?? 0, average: cyclomatic.length ? Math.round((total / cyclomatic.length) * 100) / 100 : 0 },
    cognitive: { total: cognitive.reduce((n, f) => n + f.cognitive, 0), max: cognitive[0]?.cognitive ?? 0, functions: cognitive },
    halsteadVolume: Math.round(volume * 10) / 10,
    maintainability: maintainabilityIndex(volume, Math.max(1, total), lines),
  };
}
