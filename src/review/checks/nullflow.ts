import { matchingParen, type LogicalLine } from "../../godot/gdscript.js";
import type { ClassModel, ProjectModel } from "../model.js";
import { VALUE_TYPES } from "../model.js";
import { finding, type Finding } from "../rules.js";
import { bodyOf } from "./performance.js";

/**
 * null/*: a value from a call that can return null, used without a check in straight-line code of the same block.
 *
 * Conservative on purpose: only a local `var` that takes the whole result of such a call, followed (at the same
 * indentation, before the block ends) by a statement whose every mention of the variable is a member access, call or
 * index. Any other mention first (`if x:`, `x == null`, `is_instance_valid(x)`, `assert(x)`, `x and x.foo`, a new
 * value, passing it on) ends the tracking, and so does any mention in a nested block. A call used directly
 * (`get_node_or_null("HUD").show()`) is reported when no line before it in the function names a guard for it.
 * A lookup whose node the scenes that use the script do have (a literal path or name) is not reported.
 */
export function checkNullFlow(pm: ProjectModel, path: string): Finding[] {
  const script = pm.data.scripts.get(path);
  if (!script) return [];
  const out: Finding[] = [];
  // Cheap first: a script that calls none of the sources has nothing to follow.
  if (!script.logicalLines.some((l) => ANY_SOURCE.test(l.code))) return out;
  for (const model of pm.modelsOf(path)) {
    const members = memberDictionaries(pm, model);
    for (const fn of model.outline.functions) {
      const body = bodyOf(script.logicalLines, fn);
      if (!body.some((l) => ANY_SOURCE.test(l.code))) continue;
      const dictionaries = dictionaryNames(members, fn.params, body);
      const ctx: Ctx = { pm, model, path, dictionaries, params: fn.params };
      for (let i = 0; i < body.length; i++) {
        const ll = body[i]!;
        if (!ANY_SOURCE.test(ll.code)) continue;
        const direct = directUse(ctx, ll, body, i);
        if (direct) {
          out.push(finding(direct.source.rule, path, ll.line, `${direct.source.what} can return null${direct.source.why}, and its result is used directly: ${direct.use}. ${direct.source.advice}`));
          continue;
        }
        const decl = /^var\s+([\p{L}_][\p{L}\p{N}_]*)\s*(?::\s*([^=]*?)\s*)?(:?=)\s*(.+)$/u.exec(ll.code);
        if (!decl) continue;
        const [, name, type, , rhsCode] = decl;
        if (type && !holdsNull(pm, model, type)) continue;
        const offset = ll.code.length - rhsCode!.length;
        const source = sourceOf(ctx, rhsCode!, ll.text.slice(offset));
        if (!source || source.deref) continue;
        if (source.cast && castChecked(ctx, source.cast, fn.params, body.slice(0, i + 1))) continue;
        if (idChecked(rhsCode!, body.slice(0, i))) continue;
        const use = firstUse(body, i, name!);
        if (!use) continue;
        out.push(
          finding(
            source.rule,
            path,
            use.line,
            `"${name}" can be null (${source.what} on line ${ll.line} ${source.cast ? "gives" : "returns"} null${source.why}) and is used without a check: ${use.text}. ${source.advice}`,
          ),
        );
      }
    }
  }
  return out;
}

interface Ctx {
  pm: ProjectModel;
  model: ClassModel;
  path: string;
  /** Names known to hold a Dictionary in this function: typed parameters, locals and members. */
  dictionaries: Set<string>;
  params: { name: string; type?: string }[];
}

interface Source {
  rule: string;
  /** The call as the message names it, e.g. `get_node_or_null()`. */
  what: string;
  /** Why it can be null, as the end of "... returns null": " when the node is not there". */
  why: string;
  advice: string;
  /** The call is followed by `.member`, `(...)` or `[...]` right away. */
  deref?: string;
  /** For an `as` cast: what is cast, and to what. */
  cast?: { operand: string; type: string };
}

const LOOKUP_ADVICE = "Check it first (`if node:` or an early return), or use get_node() if the node must be there.";
const FREED_ADVICE = "Check it first with is_instance_valid().";

/** A name that is not part of a longer name or a member of something else. */
const word = (name: string) => new RegExp(`(?<![\\p{L}\\p{N}_.$%@])${name}(?![\\p{L}\\p{N}_])`, "gu");

/**
 * What a whole expression is when it is a call that can return null: `get_node_or_null("A")`, `x.find_child("B")`,
 * `d.get(key)`, `y as Player`, `load(path)`. `text` is the same expression with strings kept (same length as `code`).
 */
function sourceOf(ctx: Ctx, code: string, text: string): Source | undefined {
  const expr = code.trim();
  const lead = code.length - code.trimStart().length;
  const raw = text.slice(lead, lead + expr.length);
  const cast = /^(.*?)\s+as\s+([\p{L}_][\p{L}\p{N}_.]*)$/u.exec(expr);
  if (cast && topLevel(expr, cast[1]!.length)) {
    const inner = sourceOf(ctx, cast[1]!, raw.slice(0, cast[1]!.length));
    if (inner) return inner.deref ? undefined : inner;
    return castSource(ctx, cast[1]!, cast[2]!);
  }
  // The first call of one of these names outside brackets, after a plain receiver chain (`$UI.`, `get_tree().`).
  for (const call of expr.matchAll(CALLS)) {
    const at = call.index!;
    if (!topLevel(expr, at)) continue;
    const before = expr.slice(0, at).trimEnd();
    if (before !== "" && !before.endsWith(".")) continue;
    const receiver = before.replace(/\.$/, "").trim();
    if (receiver !== "" && !receiverIsPlain(receiver)) return undefined;
    const open = at + call[0].length - 1;
    const close = matchingParen(expr, open);
    if (close <= open || close >= expr.length) return undefined;
    const rest = expr.slice(close + 1).trim();
    // The call must be the whole expression, or be used right away; anything else (`a + b`, `x or y`) is not followed.
    const deref = /^(?:\.\s*[\p{L}_]|\[)/u.test(rest) ? rest : undefined;
    if (rest !== "" && !deref) return undefined;
    const src = classify(ctx, call[1]!, receiver, expr.slice(open + 1, close), raw.slice(open + 1, close));
    return src ? { ...src, ...(deref ? { deref: `${expr.slice(0, close + 1)}${firstAccess(rest)}` } : {}) } : undefined;
  }
  return undefined;
}

const CALLS = /(?<![\p{L}\p{N}_])(get_node_or_null|find_child|find_parent|get_first_node_in_group|gui_get_focus_owner|instance_from_id|get_ref|get|load)\s*\(/gu;
/** A line that may hold a source: one of the calls, or an `as` cast. */
const ANY_SOURCE = /\b(?:get_node_or_null|find_child|find_parent|get_first_node_in_group|gui_get_focus_owner|instance_from_id|get_ref|get|load)\s*\(|\bas\s+[\p{L}_]/u;

/** A receiver that is a plain chain (`$UI`, `get_tree()`, `self`, `cache.weak`), not an expression with operators. */
function receiverIsPlain(receiver: string): boolean {
  let depth = 0;
  for (const ch of receiver) {
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth--;
    else if (depth === 0 && /[\s+\-*/%<>=!&|,?:]/.test(ch)) return false;
  }
  return depth === 0;
}

function classify(ctx: Ctx, name: string, receiver: string, args: string, argText: string): Omit<Source, "deref"> | undefined {
  const { pm } = ctx;
  const self = receiver === "" || receiver === "self";
  switch (name) {
    case "get_node_or_null":
    case "find_child":
    case "find_parent": {
      if (lookupFound(ctx, name, receiver, argText)) return undefined;
      const why = name === "get_node_or_null" ? " when the node is not there" : " when no node has that name";
      return { rule: "null/node-lookup", what: `${name}()`, why, advice: LOOKUP_ADVICE };
    }
    case "get_first_node_in_group":
      if (self && pm.nativeOf(ctx.model) !== "SceneTree" && !pm.api.inheritsFrom(pm.nativeOf(ctx.model), "SceneTree")) return undefined;
      return { rule: "null/node-lookup", what: "get_first_node_in_group()", why: " when no node in the tree is in the group", advice: LOOKUP_ADVICE };
    case "gui_get_focus_owner":
      if (self) return undefined;
      return { rule: "null/node-lookup", what: "gui_get_focus_owner()", why: " when no Control has the focus", advice: "Check it first (`if focused:`)." };
    case "instance_from_id":
      if (!self || args.trim() === "") return undefined;
      return { rule: "null/freed-object", what: "instance_from_id()", why: " once the object is freed", advice: FREED_ADVICE };
    case "get_ref":
      if (self || args.trim() !== "") return undefined;
      return { rule: "null/freed-object", what: "WeakRef.get_ref()", why: " once the object is freed", advice: FREED_ADVICE };
    case "get": {
      // Only Dictionary.get with one argument; Object.get and calls with a default are something else.
      if (!ctx.dictionaries.has(receiver) || splitArgs(args).length !== 1) return undefined;
      return { rule: "null/dictionary-get", what: `${receiver}.get()`, why: " for a key that is not there", advice: "Pass a default (`get(key, default)`), or check `key in dict` first." };
    }
    case "load": {
      if (!(self || receiver === "ResourceLoader")) return undefined;
      // A literal path is checked against the files (structure/broken-reference). A path made at run time is reported
      // only when no file of the project can match it: then load() returns null whatever the variable parts hold.
      const pattern = pathPattern(splitTop(argText, ",")[0] ?? "");
      if (!pattern) return undefined;
      const target = loadTarget(pattern);
      if (!target) return undefined;
      const re = new RegExp(`^${target.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);
      // The shipped game's files (--base-files) are there too; the literal check counts them as well.
      const present = (f: string) => re.test(f) || re.test(f.replace(/\.(?:import|remap)$/, ""));
      if (pm.data.files.some(present) || [...pm.data.shipped].some(present)) return undefined;
      return { rule: "null/failed-load", what: "load()", why: `: no file of the project matches "${target}"`, advice: "Fix the path, or check the result (`if res:`) or ResourceLoader.exists(path) first." };
    }
  }
  return undefined;
}

/** `x as T` where T is a class (an `as` to a class gives null for a value of another class). */
function castSource(ctx: Ctx, operand: string, type: string): Source | undefined {
  const t = ctx.pm.resolveTypeName(type, ctx.model);
  if (!t || t.kind === "enum") return undefined;
  if (t.kind === "native" && (VALUE_TYPES.has(t.name) || !ctx.pm.api.getClass(t.name))) return undefined;
  // Only a parameter of the function: what a caller or a signal passes in can be of another class. A cast of a call
  // result (`scene.instantiate() as Bullet`, `$Node as Timer`) is decided by the scene, and the type checks of the
  // review cover a wrong one.
  const param = ctx.params.find((p) => p.name === operand.trim());
  if (!param) return undefined;
  return { rule: "null/failed-cast", what: `"as ${type}"`, why: ` when the value is not a ${type}`, advice: `Test it with \`is ${type}\` first, or check the result.`, cast: { operand: operand.trim(), type } };
}

/**
 * A cast the function has made safe: an earlier `operand is ...` test (the enclosing `if event is InputEventKey:`), or
 * an operand whose declared type already is the class or one below it.
 */
function castChecked(ctx: Ctx, cast: { operand: string; type: string }, params: { name: string; type?: string }[], before: LogicalLine[]): boolean {
  const { operand, type } = cast;
  const escaped = operand.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const test = new RegExp(`(?<![\\p{L}\\p{N}_.])${escaped}\\s+is\\b|\\bis_instance_of\\s*\\(\\s*${escaped}\\b|\\btypeof\\s*\\(\\s*${escaped}\\b|\\bget_class\\b|\\bis_class\\s*\\(`, "u");
  if (before.some((l) => test.test(l.code))) return true;
  const declared = params.find((p) => p.name === operand)?.type ?? before.map((l) => new RegExp(`^var\\s+${escaped}\\s*:\\s*([^=]+?)\\s*=`).exec(l.code)?.[1]).find(Boolean);
  if (!declared) return false;
  const from = ctx.pm.resolveTypeName(declared, ctx.model);
  const to = ctx.pm.resolveTypeName(type, ctx.model);
  if (!from || !to || from.kind === "enum" || to.kind === "enum") return false;
  if (from.kind === "native" && to.kind === "native") return from.name === to.name || ctx.pm.api.inheritsFrom(from.name, to.name);
  if (from.kind === "script" && to.kind === "script") return ctx.pm.chain(from.model).includes(to.model);
  if (from.kind === "script" && to.kind === "native") return ctx.pm.api.inheritsFrom(ctx.pm.nativeOf(from.model), to.name) || ctx.pm.nativeOf(from.model) === to.name;
  return false;
}

/**
 * The res:// pattern a run-time load() of `pattern` looks for, as ResourceLoader::_validate_local_path resolves it
 * (core/io/resource_loader.cpp, 4.5 to master): a path without a scheme is `"res://" + path`, simplified, never relative
 * to the script (only preload() is). Undefined when the start is known only at run time (`dir + "/" + file`: the
 * variable may hold any res:// or user:// path), for a file system path or another scheme, and for a `..` that climbs
 * out of res:// or over a run-time part.
 */
function loadTarget(pattern: string): string | undefined {
  if (pattern.startsWith("*")) return undefined;
  let rest = pattern;
  if (pattern.startsWith("res://")) rest = pattern.slice("res://".length);
  // String::is_absolute_path: "/x", "\\x", "user://x", "C:/x".
  else if (/^[/\\]/.test(pattern) || pattern.includes(":/") || pattern.includes(":\\")) return undefined;
  const parts: string[] = [];
  for (const part of rest.replaceAll("\\", "/").split("/")) {
    if (part === "..") {
      if (!parts.length || parts.at(-1)!.includes("*")) return undefined;
      parts.pop();
    } else if (part !== "." && part !== "") parts.push(part);
  }
  return `res://${parts.join("/")}`;
}

/** True when the expression from `at` on is not inside brackets. */
function topLevel(expr: string, at: number): boolean {
  let depth = 0;
  for (let i = 0; i < at; i++) {
    const ch = expr[i]!;
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth--;
  }
  return depth === 0;
}

/**
 * The path a run-time path expression can make, with `*` for the parts known only at run time: `"res://lv_%d.tscn" % n`
 * is `res://lv_*.tscn`, `"res://a/" + name + ".tscn"` is `res://a/*.tscn`. Undefined for a literal path (checked
 * elsewhere), for an expression with no literal part, and for anything else.
 */
function pathPattern(arg: string): string | undefined {
  const expr = arg.trim();
  const parts = splitTop(expr, "+");
  let out = "";
  let literal = false;
  let variable = false;
  for (const raw of parts) {
    const part = raw.trim();
    const str = /^&?(["'])((?:[^"'\\]|\\.)*)\1(.*)$/s.exec(part);
    if (str) {
      const rest = str[3]!.trim();
      let value = str[2]!;
      if (rest === "") {
        literal = true;
      } else if (/^%/.test(rest)) {
        value = value.replace(/%[-+ #0]*\d*(?:\.\d+)?[sdifxXoc]/g, "*");
        literal = true;
        variable = true;
      } else if (/^\.\s*format\s*\(/.test(rest)) {
        value = value.replace(/\{[^}]*\}/g, "*");
        literal = true;
        variable = true;
      } else {
        return undefined;
      }
      if (/[*?[\]]/.test(str[2]!)) return undefined;
      out += value;
    } else {
      out += "*";
      variable = true;
    }
  }
  if (!literal || !variable) return undefined;
  return out.replace(/\*+/g, "*");
}

function splitTop(text: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = "";
  let current = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      current += ch;
      if (ch === "\\") current += text[++i] ?? "";
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth--;
    if (ch === sep && depth === 0) {
      out.push(current);
      current = "";
    } else current += ch;
  }
  out.push(current);
  return out;
}

function splitArgs(args: string): string[] {
  if (args.trim() === "") return [];
  const out: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of args) {
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth--;
    if (ch === "," && depth === 0) {
      out.push(current);
      current = "";
    } else current += ch;
  }
  out.push(current);
  return out;
}

/** The first member access of `.position.x` or `[0]`, for the message. */
function firstAccess(rest: string): string {
  const m = /^\.\s*[\p{L}_][\p{L}\p{N}_]*\s*(?:\()?|^\[[^\]]*\]/u.exec(rest);
  return m ? m[0].replace(/\s+/g, "").replace(/\($/, "()") : rest.slice(0, 20);
}

/** A declared type that can hold null: an Object class, Variant, or a type the review does not know. */
function holdsNull(pm: ProjectModel, model: ClassModel, type: string): boolean {
  const t = type.trim();
  if (t === "" || t === "Variant") return true;
  if (VALUE_TYPES.has(t.replace(/\[.*$/, ""))) return false;
  const resolved = pm.resolveTypeName(t, model);
  return resolved?.kind !== "enum";
}

/** `instance_from_id(id)` after `is_instance_id_valid(id)` on the same id: the script has made sure the object exists. */
function idChecked(rhs: string, before: LogicalLine[]): boolean {
  const call = /\binstance_from_id\s*\(/.exec(rhs);
  if (!call) return false;
  const open = call.index + call[0].length - 1;
  const id = rhs.slice(open + 1, matchingParen(rhs, open)).replace(/\s+/g, "");
  return before.some((l) => {
    for (const m of l.code.matchAll(/\bis_instance_id_valid\s*\(/g)) {
      const at = m.index! + m[0].length - 1;
      if (l.code.slice(at + 1, matchingParen(l.code, at)).replace(/\s+/g, "") === id) return true;
    }
    return false;
  });
}

/**
 * The first statement after body[i] in the same block whose every mention of `name` is a dereference, before any
 * other mention: undefined when the variable is checked, replaced, passed on or only used in a nested block first.
 */
function firstUse(body: LogicalLine[], i: number, name: string): { line: number; text: string } | undefined {
  const decl = body[i]!;
  const re = word(name);
  for (let j = i + 1; j < body.length; j++) {
    const l = body[j]!;
    if (l.indent < decl.indent) return undefined;
    const mentions = [...l.code.matchAll(re)];
    if (l.indent > decl.indent) {
      if (mentions.length) return undefined;
      continue;
    }
    if (mentions.length === 0) {
      if (/^(?:return|break|continue)\b/.test(l.code)) return undefined;
      continue;
    }
    // A lambda may run later, after a check elsewhere.
    if (/\bfunc\b/.test(l.code)) return undefined;
    const derefs = mentions.map((m) => l.code.slice(m.index! + name.length));
    if (!derefs.every((rest) => /^\s*(?:\.\s*[\p{L}_]|\[)/u.test(rest))) return undefined;
    return { line: l.line, text: `${name}${firstAccess(derefs[0]!.trimStart())}` };
  }
  return undefined;
}

/** Calls whose result is used at once: `get_node_or_null("HUD").show()`. */
function directUse(ctx: Ctx, ll: LogicalLine, body: LogicalLine[], at: number): { source: Source; use: string } | undefined {
  const re = /(?<![\p{L}\p{N}_])(get_node_or_null|find_child|find_parent|get_first_node_in_group|gui_get_focus_owner|instance_from_id|get_ref|get|load)\s*\(/gu;
  const code = ll.code;
  // A condition on the same line (`a and a.b`, `x.y if x else z`) may guard it.
  if (/\b(?:if|elif|while|and|or|not)\b|&&|\|\||\bfunc\b/.test(code.replace(/^(?:if|elif|while)\b/, ""))) return undefined;
  for (const m of code.matchAll(re)) {
    const start = expressionStart(code, m.index!);
    const open = m.index! + m[0].length - 1;
    const close = matchingParen(code, open);
    if (close <= open || close >= code.length) continue;
    const rest = code.slice(close + 1);
    const trimmed = rest.trimStart();
    if (!/^(?:\.\s*[\p{L}_]|\[)/u.test(trimmed)) continue;
    const source = sourceOf(ctx, code.slice(start, close + 1), ll.text.slice(start, close + 1));
    if (!source) continue;
    if (guarded(m[1]!, body.slice(0, at))) continue;
    return { source, use: `${ll.text.slice(start, close + 1).replace(/\s+/g, " ")}${firstAccess(trimmed)}` };
  }
  return undefined;
}

/** Start of the receiver chain that ends at `at` (`$UI.find_child`, `get_tree().get_first_node_in_group`). */
function expressionStart(code: string, at: number): number {
  let i = at;
  for (;;) {
    let j = i;
    while (j > 0 && /\s/.test(code[j - 1]!)) j--;
    if (code[j - 1] !== ".") return i;
    j--;
    while (j > 0 && /\s/.test(code[j - 1]!)) j--;
    // A call or index before the dot: walk back over its brackets.
    if (code[j - 1] === ")" || code[j - 1] === "]") {
      let depth = 0;
      let k = j - 1;
      for (; k >= 0; k--) {
        const ch = code[k]!;
        if (ch === ")" || ch === "]") depth++;
        else if (ch === "(" || ch === "[") {
          depth--;
          if (depth === 0) break;
        }
      }
      if (k < 0) return i;
      j = k;
    }
    while (j > 0 && /[\p{L}\p{N}_$%"^/]/u.test(code[j - 1]!)) j--;
    i = j;
  }
}

/** Words on earlier lines that show the script checks this kind of value before using it. */
const GUARDS: Record<string, RegExp> = {
  get_node_or_null: /\b(?:has_node|get_node_or_null|is_instance_valid)\s*\(/,
  find_child: /\b(?:find_child|has_node|is_instance_valid)\s*\(/,
  find_parent: /\b(?:find_parent|is_instance_valid)\s*\(/,
  get_first_node_in_group: /\b(?:get_first_node_in_group|get_nodes_in_group|get_node_count_in_group|has_group|is_instance_valid)\s*\(/,
  gui_get_focus_owner: /\b(?:gui_get_focus_owner|is_instance_valid)\s*\(/,
  instance_from_id: /\b(?:instance_from_id|is_instance_id_valid|is_instance_valid)\s*\(/,
  get_ref: /\b(?:get_ref|is_instance_valid)\s*\(/,
  get: /\b(?:has|has_all|get|find_key)\s*\(|\bin\b/,
  load: /\b(?:exists|file_exists|dir_exists)\s*\(/,
};

function guarded(name: string, before: LogicalLine[]): boolean {
  const re = GUARDS[name];
  return Boolean(re && before.some((l) => re.test(l.code)));
}

/**
 * Whether a lookup with a literal argument finds its node in a scene that uses the script: then the scene has the node
 * and the result is not null there. Only lookups on the script's own node (no receiver, or self).
 */
function lookupFound(ctx: Ctx, name: string, receiver: string, argText: string): boolean {
  const { pm, model, path } = ctx;
  if (model.owner || !(receiver === "" || receiver === "self")) return false;
  const literal = /^\s*[&^]?"([^"\\]*)"\s*(?:,|$)/.exec(argText)?.[1];
  if (literal === undefined) return false;
  const uses = pm.attachments.get(path) ?? [];
  for (const use of uses) {
    if (name === "get_node_or_null") {
      if (literal.startsWith("%") ? pm.uniqueNode(use.scene, literal.slice(1).split("/")[0]!) : pm.resolveNode(use.scene, use.node, literal)) return true;
      continue;
    }
    const pattern = new RegExp(`^${literal.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`);
    if (name === "find_parent") {
      const parts = use.node === "." ? [] : use.node.split("/").slice(0, -1);
      if (parts.some((p) => pattern.test(p))) return true;
      const root = pm.scenes.get(use.scene)?.rootName;
      if (use.node !== "." && root && pattern.test(root)) return true;
      continue;
    }
    if (subtreeNames(pm, use.scene, use.node, 0).some((n) => pattern.test(n))) return true;
  }
  return false;
}

/** Names of the nodes below `node` in a scene, instanced and inherited scenes included. */
function subtreeNames(pm: ProjectModel, scenePath: string, node: string, depth: number): string[] {
  const scene = pm.scenes.get(scenePath);
  if (!scene || depth > 8) return [];
  const out: string[] = [];
  for (const n of scene.nodes) {
    if (n.path === ".") {
      if (n.instance && node === ".") out.push(...subtreeNames(pm, n.instance, ".", depth + 1));
      continue;
    }
    if (node !== "." && !n.path.startsWith(`${node}/`)) {
      if (n.path === node && n.instance) out.push(...subtreeNames(pm, n.instance, ".", depth + 1));
      continue;
    }
    out.push(n.name);
    if (n.instance) out.push(...subtreeNames(pm, n.instance, ".", depth + 1));
  }
  return out;
}

/** Members of a class and its parents typed as Dictionary (or made from a `{}` literal). */
const memberCache = new WeakMap<ClassModel, Set<string>>();
function memberDictionaries(pm: ProjectModel, model: ClassModel): Set<string> {
  let out = memberCache.get(model);
  if (out) return out;
  out = new Set();
  for (const m of pm.chain(model)) {
    for (const v of m.outline.variables) {
      if (v.type ? /^Dictionary\b/.test(v.type.trim()) : v.inferred && pm.varType(m, v.name)?.kind === "native" && (pm.varType(m, v.name) as { name: string }).name === "Dictionary") out.add(v.name);
    }
  }
  memberCache.set(model, out);
  return out;
}

/** Parameters, locals and members typed as Dictionary (or made from a `{}` literal). */
function dictionaryNames(members: Set<string>, params: { name: string; type?: string }[], body: LogicalLine[]): Set<string> {
  const out = new Set(members);
  const isDict = (type: string | undefined) => Boolean(type && /^Dictionary\b/.test(type.trim()));
  // A parameter with the same name hides the member: keep only those that are Dictionaries themselves.
  for (const p of params) {
    if (isDict(p.type)) out.add(p.name);
    else out.delete(p.name);
  }
  for (const l of body) {
    if (!l.code.startsWith("var")) continue;
    const m = /^var\s+([\p{L}_][\p{L}\p{N}_]*)\s*(?::\s*([^=]*?)\s*)?:?=\s*(.*)$/u.exec(l.code) ?? /^var\s+([\p{L}_][\p{L}\p{N}_]*)\s*:\s*(\S[^=]*)$/u.exec(l.code);
    if (m && (isDict(m[2]) || /^\{/.test(m[3] ?? ""))) out.add(m[1]!);
  }
  return out;
}
