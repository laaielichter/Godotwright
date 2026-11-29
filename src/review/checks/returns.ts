import type { FunctionInfo, LogicalLine } from "../../godot/gdscript.js";
import type { ProjectModel } from "../model.js";
import { finding, type Finding } from "../rules.js";
import { bodyOf } from "./performance.js";

/**
 * api/missing-return (#190): a function that declares a return type, but whose body does not return a value on every
 * path. Godot refuses the whole script ("Not all code paths return a value").
 *
 * How Godot 4.7.2 decides (modules/gdscript/gdscript_parser.cpp and gdscript_analyzer.cpp): a block "has a return"
 * when one of its own statements is a `return` (with or without a value), an `if` whose `else` and every branch have a
 * return, or a `match` whose every branch has one and that has a `_` branch. Loops never count, and a return inside a
 * lambda belongs to the lambda. The analyzer then reports every function with a declared type other than `void` (and
 * other than `_init`) whose body has no return. `@abstract` functions have no body and are exempt.
 *
 * This check reports only the shapes it is sure of, read from the logical lines: a body with no `return` at all (the
 * `pass` stub), a body that ends in an `if` chain without `else`, and a body that ends in a `for` loop. It stays quiet
 * for `-> Variant` (left out by #190), for `while`, `match`, `await`, `assert(false)` and `breakpoint` anywhere in the
 * body, for stubs that only report an error (an abstract-looking base method), and for anything it cannot follow
 * (several statements on one line, uneven indentation).
 */
export function checkMissingReturn(pm: ProjectModel, path: string): Finding[] {
  const out: Finding[] = [];
  const lines = pm.data.scripts.get(path)?.logicalLines ?? [];
  for (const model of pm.modelsOf(path)) {
    for (const fn of model.outline.functions) {
      const type = fn.returnType?.trim();
      if (!type || type === "void" || type === "Variant") continue;
      if (fn.name === "_init" || fn.name === "_static_init" || fn.annotations.includes("@abstract")) continue;
      const shape = missingReturn(bodyOf(lines, fn));
      if (!shape) continue;
      out.push(finding("api/missing-return", path, fn.line, message(fn, type, shape)));
    }
  }
  return out;
}

type Shape = "never" | "if-without-else" | "for-at-end";

function message(fn: FunctionInfo, type: string, shape: Shape): string {
  const head = `${fn.name}() is declared "-> ${type}", but`;
  switch (shape) {
    case "never":
      return `${head} it never returns a value, so Godot does not load the script ("Not all code paths return a value"). Return a value of that type, or declare it -> void.`;
    case "if-without-else":
      return `${head} not every code path returns a value ("Not all code paths return a value"). Add a return at the end, or an else branch that returns.`;
    case "for-at-end":
      return `${head} it ends in a for loop, and Godot does not count a return inside a loop ("Not all code paths return a value"). Add a return after the loop.`;
  }
}

interface Stmt {
  ll: LogicalLine;
  /** The statement's own code: the line, or for `if x: return 1` the part before the colon. */
  head: string;
  /** The nested block: the indented lines under it, or the statement after the colon on the same line. */
  body: Stmt[];
}

/** Thrown when the lines cannot be read as GDScript blocks with confidence. */
class Unsure extends Error {}

/** Markers of the cases #190 lists as unsure: stay quiet when the body holds any of them. */
const UNSURE = /(?:^|[^\w.])(?:while|match|await|breakpoint)\b|\bassert\s*\(\s*false\b/;
/** Calls that only report an error: a body made of these (and pass) is a stub meant to be overridden. */
const STUB_CALL = /^(?:push_error|push_warning|printerr|assert)\s*\(/;

/** The shape of a body that surely does not return on every path, or undefined. */
function missingReturn(body: LogicalLine[]): Shape | undefined {
  if (body.length === 0) return undefined;
  if (body.some((l) => UNSURE.test(l.code))) return undefined;
  let block: Stmt[];
  try {
    block = parseBlock(body, 0, body.length);
  } catch (error) {
    if (error instanceof Unsure) return undefined;
    throw error;
  }
  if (block.length === 0) return undefined;
  if (block.every((s) => s.head === "pass" || STUB_CALL.test(s.head)) && block.some((s) => s.head !== "pass")) return undefined;
  if (returns(block)) return undefined;
  if (!hasReturn(block)) return "never";
  const last = lastStatement(block);
  if (last.kind === "if" && !last.hasElse) return "if-without-else";
  if (last.kind === "for") return "for-at-end";
  return undefined;
}

/** Splits lines[from, to) into the statements of one block (all at the indentation of its first line). */
function parseBlock(lines: LogicalLine[], from: number, to: number): Stmt[] {
  const out: Stmt[] = [];
  const indent = lines[from]?.indent ?? 0;
  let i = from;
  while (i < to) {
    const ll = lines[i]!;
    if (ll.indent !== indent) throw new Unsure();
    // Several statements on one line (`a(); return b`): the reader does not split them.
    if (topLevelIndex(ll.code, ";") >= 0) throw new Unsure();
    let j = i + 1;
    while (j < to && lines[j]!.indent > indent) j++;
    const children = j > i + 1 ? parseBlock(lines, i + 1, j) : [];
    out.push(statement(ll, children));
    i = j;
  }
  return out;
}

const BLOCK_HEAD = /^(?:if|elif|else|for|while|match)\b/;

function statement(ll: LogicalLine, children: Stmt[]): Stmt {
  const code = ll.code;
  if (!BLOCK_HEAD.test(code)) return { ll, head: code, body: children };
  // The colon that ends the head: for `for i: int in list:` the one after `in`, not the type's.
  const from = /^for\b/.test(code) ? / in\b/.exec(code)?.index : 0;
  if (from === undefined) throw new Unsure();
  const after = topLevelIndex(code.slice(from), ":");
  const colon = after < 0 ? -1 : from + after;
  if (colon < 0) throw new Unsure();
  const rest = code.slice(colon + 1).trim();
  if (rest === "") return { ll, head: code, body: children };
  // `if x: return 1`: the statement after the colon is the block. A block statement there, or lines under it too, is
  // more than the reader follows.
  if (children.length > 0 || BLOCK_HEAD.test(rest)) throw new Unsure();
  const inline: LogicalLine = { ...ll, code: rest, text: rest };
  return { ll, head: code.slice(0, colon + 1), body: [statement(inline, [])] };
}

/** Index of `ch` outside brackets (strings are already blanked in `code`), or -1. */
function topLevelIndex(code: string, ch: string): number {
  let depth = 0;
  for (let i = 0; i < code.length; i++) {
    const c = code[i]!;
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (c === ch && depth === 0) return i;
  }
  return -1;
}

const isReturn = (s: Stmt) => /^return\b/.test(s.head);
const kindOf = (s: Stmt) => /^(if|elif|else|for)\b/.exec(s.head)?.[1];

/** Godot's has_return for a block: a return, or an if chain with an else whose branches all have one. */
function returns(block: Stmt[]): boolean {
  for (let i = 0; i < block.length; i++) {
    const s = block[i]!;
    if (isReturn(s)) return true;
    if (kindOf(s) !== "if") continue;
    const chain = [s];
    while (i + 1 < block.length && /^(elif|else)\b/.test(block[i + 1]!.head)) chain.push(block[++i]!);
    if (/^else\b/.test(chain[chain.length - 1]!.head) && chain.every((b) => returns(b.body))) return true;
  }
  return false;
}

/** Whether any `return` statement is in the block or nested under its if and for statements (lambdas left out). */
function hasReturn(block: Stmt[]): boolean {
  return block.some((s) => isReturn(s) || (kindOf(s) !== undefined && hasReturn(s.body)));
}

/** The last statement of a block; for an if chain, its kind and whether it ends in else. */
function lastStatement(block: Stmt[]): { kind?: string; hasElse: boolean } {
  const last = block[block.length - 1]!;
  const kind = kindOf(last);
  if (kind === "else") return { kind: "if", hasElse: true };
  if (kind === "elif") return { kind: "if", hasElse: false };
  return { kind, hasElse: false };
}
