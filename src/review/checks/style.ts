/**
 * Style rules that match what gdlint and the official GDScript style guide ask for, each only in the form that leaves no
 * doubt: an `else` after a branch that always leaves, the same file loaded twice, lines over 120 columns, members out of
 * the style guide's order, a bool compared with `true` or `false`, and an expression whose value is thrown away.
 */
import type { FunctionInfo, LogicalLine } from "../../godot/gdscript.js";
import { ignoreComments } from "../control.js";
import type { ClassModel, ProjectModel } from "../model.js";
import { finding, type Finding } from "../rules.js";
import { closeIndex, isIdent, KEYWORDS, tokenize, type Token } from "../tokens.js";
import { engineVirtuals, unknownBase } from "./deadcode.js";
import { bodyOf } from "./performance.js";

export const MAX_LINE_LENGTH = 120;

const JUMP = /^(?:return\b|break$|continue$)/;
const VALUE_WORDS = new Set(["self", "true", "false", "null", "PI", "TAU", "INF", "NAN"]);

export function checkScriptStyle(pm: ProjectModel, path: string): Finding[] {
  const script = pm.data.scripts.get(path);
  if (!script) return [];
  const source = pm.data.sources.get(path) ?? "";
  const out: Finding[] = [];
  for (const model of pm.modelsOf(path)) {
    for (const fn of model.outline.functions) {
      const body = bodyOf(script.logicalLines, fn);
      out.push(...elseAfterReturn(path, body), ...booleanComparisons(pm, path, model, fn, body), ...lostExpressions(path, body));
    }
  }
  out.push(...duplicatedLoads(pm, path), ...longLines(path, source));
  const top = pm.scripts.get(path);
  // With an unknown base class its callbacks are unknown too, and they would count as private methods.
  if (top && !path.startsWith("res://addons/") && !unknownBase(pm, top)) out.push(...memberOrder(pm, path, top));
  return out;
}

interface Branch {
  header: LogicalLine;
  body: LogicalLine[];
}

/** quality/else-after-return: the branches before an `elif` or `else` all end in return, break or continue. */
function elseAfterReturn(path: string, body: LogicalLine[]): Finding[] {
  const out: Finding[] = [];
  // How often each name is declared with `var` in the function, made once (not once per if-chain).
  const declaredAll = new Map<string, number>();
  for (const ll of body) {
    const name = declaredName(ll);
    if (name) declaredAll.set(name, (declaredAll.get(name) ?? 0) + 1);
  }
  for (let i = 0; i < body.length; i++) {
    const head = body[i]!;
    if (!/^if\b/.test(head.code) || !head.code.endsWith(":")) continue;
    const branches: Branch[] = [{ header: head, body: [] }];
    let k = i + 1;
    let block = true;
    for (; k < body.length; k++) {
      const ll = body[k]!;
      if (ll.indent > head.indent) branches[branches.length - 1]!.body.push(ll);
      else if (ll.indent === head.indent && /^(?:elif|else)\b/.test(ll.code)) {
        // `else: return x` on one line is a table, not a block to dedent.
        if (!ll.code.endsWith(":")) block = false;
        branches.push({ header: ll, body: [] });
      } else break;
    }
    if (!block || branches.length < 2) continue;
    const leaves = (b: Branch): boolean => {
      const last = b.body[b.body.length - 1];
      return last !== undefined && last.indent === b.body[0]!.indent && JUMP.test(last.code) && !last.code.includes(";") && !last.code.endsWith(":");
    };
    if (!leaves(branches[0]!)) continue;
    // A guard table: every branch is one or two lines and leaves. It reads as a table; leave it.
    if (branches.every((b) => b.body.length <= 2 && leaves(b))) continue;
    // Dedenting a branch moves its variables into the outer block: not safe when the name is declared there too.
    const inBranches = new Set(branches.slice(1).flatMap((b) => b.body.filter((ll) => ll.indent === b.body[0]!.indent).flatMap((ll) => declaredName(ll) ?? [])));
    if (inBranches.size) {
      // Declarations outside the chain: all of the function's, less those in the chain (counted once per function).
      const here = new Map<string, number>();
      for (const b of branches) for (const ll of b.body) {
        const name = declaredName(ll);
        if (name) here.set(name, (here.get(name) ?? 0) + 1);
      }
      if ([...inBranches].some((name) => (declaredAll.get(name) ?? 0) > (here.get(name) ?? 0))) continue;
    }
    const next = branches[1]!.header;
    const word = /^\w+/.exec(next.code)![0];
    const jump = /^\w+/.exec(branches[0]!.body[branches[0]!.body.length - 1]!.code)![0];
    out.push(
      finding(
        "quality/else-after-return",
        path,
        next.line,
        word === "else"
          ? `\`else\` after \`${jump}\`: the \`if\` branch on line ${head.line} always leaves, so the code under this \`else\` can move one level out and the \`else\` can go.`
          : `\`elif\` after \`${jump}\`: the \`if\` branch on line ${head.line} always leaves, so this can be a plain \`if\`.`,
      ),
    );
  }
  return out;
}

/** The name a `var` statement declares, or undefined. */
function declaredName(ll: LogicalLine): string | undefined {
  return /^var\s+([A-Za-z_]\w*)/.exec(ll.code)?.[1];
}

/** quality/duplicated-load: one res:// path in two or more load() or preload() calls of a script. */
function duplicatedLoads(pm: ProjectModel, path: string): Finding[] {
  const script = pm.data.scripts.get(path)!;
  const byPath = new Map<string, number[]>();
  for (const ref of script.preloads) {
    if ((ref.kind !== "load" && ref.kind !== "preload") || !ref.path.startsWith("res://")) continue;
    // load() with a cache mode asks for a fresh copy on purpose.
    if (/\bCACHE_MODE_/.test(pm.lineAt(script, ref.line)?.code ?? "")) continue;
    const lines = byPath.get(ref.path);
    if (lines) lines.push(ref.line);
    else byPath.set(ref.path, [ref.line]);
  }
  const out: Finding[] = [];
  for (const [res, lines] of byPath) {
    if (lines.length < 2) continue;
    out.push(
      finding(
        "quality/duplicated-load",
        path,
        lines[1],
        `"${res}" is loaded ${lines.length} times in this script (lines ${lines.slice(0, 6).join(", ")}${lines.length > 6 ? ", ..." : ""}). Load it once into a constant (\`const NAME := preload("${res}")\`) and use the constant.`,
      ),
    );
  }
  return out;
}

/** Columns of a line, a tab counted as 4. */
function width(line: string): number {
  let n = 0;
  for (let i = 0; i < line.length; i++) n += line.charCodeAt(i) === 9 ? 4 : 1;
  return n;
}

/** quality/line-too-long: one finding per script, for the lines that could be shorter. */
function longLines(path: string, source: string): Finding[] {
  const long: number[] = [];
  const lines = source.replace(/^﻿/, "").split(/\r\n?|\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.length * 4 <= MAX_LINE_LENGTH) continue;
    const w = width(line);
    if (w <= MAX_LINE_LENGTH || line.length > 2000) continue;
    // A URL (in a comment or a string), a resource path and a directive for a tool cannot be wrapped.
    if (line.includes("://") || /\b(?:preload|load)\s*\(/.test(line) || /#.*\b(?:godotwright-ignore|warning-ignore|gdlint)/.test(line)) continue;
    // A line that is long because of one string literal: without the text of its longest string it fits.
    let longest = 0;
    for (const m of line.matchAll(/"[^"]*"|'[^']*'/g)) longest = Math.max(longest, m[0].length - 2);
    if (w - longest <= MAX_LINE_LENGTH && longest >= 40) continue;
    long.push(i + 1);
  }
  if (!long.length) return [];
  // A string over several lines: its lines are text, not code.
  const inText = multilineStringLines(source);
  const flagged = long.filter((n) => !inText.has(n));
  if (!flagged.length) return [];
  // One finding for the script, as quality/untyped: a godotwright-ignore comment covers the lines of its statement.
  const ignores = ignoreComments(source).filter((c) => c.rules.includes("quality/line-too-long"));
  const covered = (line: number) => ignores.some((c) => c.from <= line && line <= c.to);
  const out: Finding[] = [];
  for (const group of [flagged.filter((n) => !covered(n)), flagged.filter(covered)]) {
    if (!group.length) continue;
    const list = `${group.slice(0, 8).join(", ")}${group.length > 8 ? ` and ${group.length - 8} more` : ""}`;
    out.push(
      finding(
        "quality/line-too-long",
        path,
        group[0],
        group.length === 1
          ? `Line ${list} is longer than ${MAX_LINE_LENGTH} columns (a tab counts as 4). Break it inside its brackets, after a comma or an operator.`
          : `${group.length} lines are longer than ${MAX_LINE_LENGTH} columns (a tab counts as 4): lines ${list}. Break them inside their brackets, after a comma or an operator.`,
      ),
    );
  }
  return out;
}

/** The lines that are inside a triple-quoted string that runs over several lines (its first line too). */
function multilineStringLines(source: string): Set<number> {
  const out = new Set<number>();
  if (!source.includes('"""') && !source.includes("'''")) return out;
  let line = 1;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!;
    if (ch === "\n") line++;
    else if (ch === "#") {
      const end = source.indexOf("\n", i);
      i = (end < 0 ? source.length : end) - 1;
    } else if (ch === '"' || ch === "'") {
      const triple = source.startsWith(ch.repeat(3), i);
      const quote = triple ? ch.repeat(3) : ch;
      const first = line;
      let j = i + quote.length;
      for (; j < source.length && !source.startsWith(quote, j); j++) {
        if (source[j] === "\\") {
          if (source[j + 1] === "\n") line++;
          j++;
        } else if (source[j] === "\n") {
          if (!triple) break;
          line++;
        }
      }
      if (triple && line > first) for (let n = first; n <= line; n++) out.add(n);
      i = source.startsWith(quote, j) ? j + quote.length - 1 : j - 1;
    }
  }
  return out;
}

const MEMBER_ORDER = "signals, enums, constants, @export variables, public variables, private variables, @onready variables, then _init(), _ready() and the other engine callbacks, public methods, private methods";

/** quality/class-member-order: the first member of the script that comes after a member the style guide puts later. */
function memberOrder(pm: ProjectModel, path: string, model: ClassModel): Finding[] {
  const virtuals = engineVirtuals(pm.api);
  const o = model.outline;
  const parents = pm.chain(model).slice(1);
  const members: { line: number; rank: number; what: string }[] = [];
  for (const s of o.signals) members.push({ line: s.line, rank: 1, what: `signal ${s.name}` });
  for (const e of o.enums) members.push({ line: e.line, rank: 2, what: e.name ? `enum ${e.name}` : "an enum" });
  for (const c of o.constants) members.push({ line: c.line, rank: 3, what: `const ${c.name}` });
  for (const v of o.variables) {
    // Static variables have a place of their own in the guide (before @export); they are not ordered here.
    if (v.static) continue;
    const rank = v.onready ? 7 : v.exportAnnotation ? 4 : v.name.startsWith("_") ? 6 : 5;
    members.push({ line: v.line, rank, what: `${v.onready ? "@onready " : v.exportAnnotation ? "@export " : ""}var ${v.name}` });
  }
  for (const fn of o.functions) {
    // Static methods and overrides of the project's own base classes have other places in the guide: not ordered here.
    if (fn.static || parents.some((p) => p.outline.functions.some((f) => f.name === fn.name))) continue;
    const rank = virtuals.has(fn.name) ? 8 : fn.name.startsWith("_") ? 10 : 9;
    members.push({ line: fn.line, rank, what: `${fn.name}()` });
  }
  members.sort((a, b) => a.line - b.line);
  let highest = members[0];
  for (const m of members) {
    if (highest && m.rank < highest.rank) {
      const kind = (rank: number): string => ["", "a signal", "an enum", "a constant", "an @export variable", "a public variable", "a private variable", "an @onready variable", "an engine callback", "a public method", "a private method"][rank]!;
      return [
        finding(
          "quality/class-member-order",
          path,
          m.line,
          `${m.what} (${kind(m.rank)}) comes after ${highest.what} (${kind(highest.rank)}, line ${highest.line}). The GDScript style guide orders a script: ${MEMBER_ORDER}. Only the first member out of order is named.`,
        ),
      ];
    }
    if (!highest || m.rank > highest.rank) highest = m;
  }
  return [];
}

const BEFORE_OPERAND = new Set(["(", ",", "and", "or", "not", "if", "elif", "while", "return", "=", ":=", "&&", "||", "!", "[", ":", "else", "when"]);
const AFTER_CONSTANT = new Set([")", ",", "and", "or", ":", "&&", "||", "]", "if", "else"]);

/** quality/comparison-with-boolean: `x == true` where x is a bool by its declared type. */
function booleanComparisons(pm: ProjectModel, path: string, model: ClassModel, fn: FunctionInfo, body: LogicalLine[]): Finding[] {
  const out: Finding[] = [];
  for (let n = 0; n < body.length; n++) {
    const ll = body[n]!;
    if (!/[=!]=\s*(?:true|false)\b/.test(ll.code)) continue;
    const tokens = tokenize(ll.code);
    // A lambda has parameters of its own: which `x` is meant is not worked out here.
    if (tokens.some((t) => t.t === "func")) continue;
    for (let i = 1; i + 1 < tokens.length; i++) {
      const op = tokens[i]!.t;
      const constant = tokens[i + 1]!.t;
      if ((op !== "==" && op !== "!=") || (constant !== "true" && constant !== "false")) continue;
      const after = tokens[i + 2]?.t;
      if (after !== undefined && !AFTER_CONSTANT.has(after)) continue;
      const operand = boolOperand(pm, model, fn, body, n, tokens, i);
      if (!operand) continue;
      const plain = (op === "==") === (constant === "true");
      out.push(
        finding(
          "quality/comparison-with-boolean",
          path,
          ll.line,
          `\`${operand} ${op} ${constant}\` compares a bool with ${constant}: write \`${plain ? operand : `not ${operand}`}\`.`,
        ),
      );
    }
  }
  return out;
}

/** The text of the operand left of the operator at `at`, when it is a name or a call of this class with the static type bool. */
function boolOperand(pm: ProjectModel, model: ClassModel, fn: FunctionInfo, body: LogicalLine[], n: number, tokens: Token[], at: number): string | undefined {
  const self = { kind: "script" as const, model, meta: false };
  const isBool = (name: string, kind: "method" | "property"): boolean => {
    const member = pm.memberOf(self, name);
    return member?.kind === kind && member.type?.kind === "native" && member.type.name === "bool" && !member.type.meta;
  };
  const last = tokens[at - 1]!.t;
  let first = at - 1;
  let name: string;
  let call = false;
  if (last === ")") {
    // name(...) == true
    let depth = 0;
    let open = -1;
    for (let j = at - 1; j >= 0; j--) {
      if (tokens[j]!.t === ")") depth++;
      else if (tokens[j]!.t === "(" && --depth === 0) {
        open = j;
        break;
      }
    }
    if (open < 1 || closeIndex(tokens, open) !== at - 1) return undefined;
    first = open - 1;
    name = tokens[first]!.t;
    call = true;
  } else name = last;
  if (!isIdent(name) || KEYWORDS.has(name)) return undefined;
  const before = tokens[first - 1]?.t;
  if (before !== undefined && !BEFORE_OPERAND.has(before)) return undefined;
  const text = call ? `${name}(...)` : name;
  if (call) return isBool(name, "method") ? text : undefined;
  // A parameter, a local variable, a loop variable or a pattern binding of this name hides the member.
  const param = fn.params.find((p) => p.name === name) ?? (fn.rest?.name === name ? fn.rest : undefined);
  if (param) return param.type === "bool" || (param.inferred && /^(?:true|false)$/.test(param.default?.trim() ?? "")) ? text : undefined;
  let local: boolean | undefined;
  for (const e of nameEvents(body, name)) {
    if (e.kind === "hide" || e.line > body[n]!.line || !e.ok || local !== undefined) return undefined;
    local = true;
  }
  if (local) return text;
  return isBool(name, "property") ? text : undefined;
}

type NameEvent = { kind: "decl"; line: number; ok: boolean } | { kind: "hide" };

/** What the lines of a function say about a name, made once per function and name (boolOperand reads it per comparison). */
const nameEventCache = new WeakMap<LogicalLine[], Map<string, NameEvent[]>>();

/**
 * The declarations of `name` in a function body (`ok`: a plain `var` typed or inferred as bool) and the lines that hide
 * it (a lambda parameter, a loop variable), in order, up to the first one that decides boolOperand's answer.
 */
function nameEvents(body: LogicalLine[], name: string): NameEvent[] {
  let byName = nameEventCache.get(body);
  if (!byName) nameEventCache.set(body, (byName = new Map()));
  const known = byName.get(name);
  if (known) return known;
  const events: NameEvent[] = [];
  const word = new RegExp(`(?<![\\w.])${name}(?!\\w)`);
  const declRe = new RegExp(`\\bvar\\s+${name}(?!\\w)\\s*(.*)$`);
  let decls = 0;
  for (const ll of body) {
    const decl = declRe.exec(ll.code);
    if (decl) {
      const typed = /^:\s*bool\b/.test(decl[1]!) || /^:=\s*(?:true|false)\s*$/.test(decl[1]!);
      const ok = typed && /^var\b/.test(ll.code);
      events.push({ kind: "decl", line: ll.line, ok });
      if (!ok || ++decls > 1) break;
    } else if ((/\bfunc\b/.test(ll.code) && word.test(ll.code)) || (/^for\b/.test(ll.code) && word.test(ll.code.slice(0, ll.code.search(/\bin\b/) >>> 0)))) {
      events.push({ kind: "hide" });
      break;
    }
  }
  byName.set(name, events);
  return events;
}

const VALUE_OPERATORS = new Set(["==", "!=", "<", ">", "<=", ">=", "+", "-", "*", "/", "**"]);

/** quality/expression-not-assigned: a statement that is only a comparison or arithmetic, so its value is lost. */
function lostExpressions(path: string, body: LogicalLine[]): Finding[] {
  const out: Finding[] = [];
  for (let n = 0; n < body.length; n++) {
    const ll = body[n]!;
    const code = ll.code;
    if (code.length > 400 || !/[=<>+\-*\/]/.test(code) || /[:;,{}=%$@](?!=)/.test(code.replace(/[=!<>]=/g, "~"))) continue;
    if (body[n - 1]?.code.startsWith("@warning_ignore")) continue;
    const tokens = tokenize(code);
    let binary = "";
    let depth = 0;
    let pure = true;
    for (let i = 0; i < tokens.length && pure; i++) {
      const t = tokens[i]!.t;
      const prev = tokens[i - 1]?.t;
      const endsValue = prev !== undefined && (prev === ")" || prev === "]" || /^[\w"']/.test(prev)) && !VALUE_OPERATORS.has(prev);
      if (t === "(") {
        // A call: it may do something.
        if (endsValue) pure = false;
        depth++;
      } else if (t === ")") depth--;
      else if (t === "[" || t === "]" || t === ".") continue;
      else if (VALUE_OPERATORS.has(t)) {
        if (endsValue && depth === 0 && i + 1 < tokens.length && !binary) binary = t;
      } else if (isIdent(t)) {
        if (KEYWORDS.has(t) && !VALUE_WORDS.has(t)) pure = false;
      } else if (!/^[\d"']/.test(t)) pure = false;
    }
    if (!pure || !binary) continue;
    const shown = ll.text.length > 60 ? `${ll.text.slice(0, 57)}...` : ll.text;
    const meant = binary === "==" && /^[A-Za-z_][\w.\[\]]*\s*==/.test(code) ? " If an assignment was meant, write `=`." : "";
    out.push(
      finding(
        "quality/expression-not-assigned",
        path,
        ll.line,
        `\`${shown}\` computes a value and throws it away: nothing is assigned and nothing is called.${meant} Assign the result, use it in a condition, or remove the line.`,
      ),
    );
  }
  return out;
}
