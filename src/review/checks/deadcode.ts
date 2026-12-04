/**
 * Dead code, found without running Godot: private functions nobody calls, parameters and local variables nobody reads,
 * private members nobody reads, and statements after an unconditional return, break or continue.
 *
 * Names are resolved the way `godotwright usages` does it (src/usages/usages.ts): identifier tokens of the code with
 * strings blanked, then the strings themselves, where Godot looks names up at run time (call("name"),
 * Callable(self, "name"), connect("sig", self, "name"), has_method, tween and animation tracks), then the scenes and
 * resources (connections, method tracks, `method = &"name"`) and C# code. A name that turns up in any of them counts as
 * used. Public functions are never reported: anything may call them by name.
 *
 * Every rule here gives up rather than guess: a class whose base is not known, a name that is not plain ASCII, a name
 * built at run time ("_on_" + state), a function another class also declares, or a project with shipped files whose
 * contents are unknown.
 */
import type { GodotApi } from "../../api/api.js";
import type { FunctionInfo, LogicalLine, ScriptOutline } from "../../godot/gdscript.js";
import type { Variant } from "../../godot/variant.js";
import type { ClassModel, ProjectModel } from "../model.js";
import { finding, type Finding } from "../rules.js";
import { tokenize, type Token } from "../tokens.js";
import { bodyOf } from "./performance.js";

/** Functions Godot calls by name that the class reference does not list as virtual on a class. */
const SPECIAL_FUNCTIONS = [
  "_init",
  "_static_init",
  "_to_string",
  "_get",
  "_set",
  "_get_property_list",
  "_notification",
  "_validate_property",
  "_property_can_revert",
  "_property_get_revert",
  "_iter_init",
  "_iter_next",
  "_iter_get",
  "_ready",
  "_process",
  "_physics_process",
  "_enter_tree",
  "_exit_tree",
  "_input",
  "_unhandled_input",
  "_unhandled_key_input",
  "_shortcut_input",
  "_draw",
  "_run",
  "_initialize",
  "_finalize",
];

const virtualCache = new WeakMap<GodotApi, Set<string>>();

/**
 * Every name the engine may call on a script: the virtual methods of every class in the bundled class reference (and
 * its other methods that start with an underscore), plus the callbacks of Object and GDScript itself.
 */
export function engineVirtuals(api: GodotApi): Set<string> {
  let names = virtualCache.get(api);
  if (!names) {
    names = new Set(SPECIAL_FUNCTIONS);
    for (const cls of api.classes.values()) {
      for (const m of cls.methods ?? []) if (m.name.startsWith("_") || m.qualifiers?.includes("virtual")) names.add(m.name);
    }
    virtualCache.set(api, names);
  }
  return names;
}

const ASCII_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const DECLARES = new Set(["func", "var", "const", "signal", "class", "class_name", "enum"]);
const BLOCK_HEADS = new Set(["if", "elif", "else", "for", "while"]);
/** Calls that take the name of a method or property as a string. */
const BY_NAME = /\b(?:call|call_deferred|callv|Callable|has_method|connect|is_connected|disconnect|get|set|set_deferred|get_indexed|set_indexed|bind|rpc|rpc_id|funcref|tween_method|tween_callback|tween_property)\b/;

/** A method of this object called by a name that is not a literal: `call(method)`, `self.callv(name, args)`, `Callable(self, name)`, `has_method(name)`. */
const DYNAMIC_CALL =
  /(?<![\w.])(?:self\s*\.\s*)?(?:call|callv|call_deferred)\s*\(\s*(?!["'&)])\S|(?<!\w)has_method\s*\(\s*(?!["'&)])\S|(?<!\w)Callable\s*\(\s*\w+\s*,\s*(?!["'&])\S/;
/** A property of this object read or written by a name that is not a literal: `get(name)`, `set(name, value)`. */
const DYNAMIC_PROPERTY = /(?<![\w.])(?:self\s*\.\s*)?(?:get|set|set_deferred|get_indexed|set_indexed)\s*\(\s*(?!["'&)])\S/;

/** The contents of the string literals of a statement: `code` has them blanked, `text` has them. */
export function stringContents(ll: Pick<LogicalLine, "text" | "code">): { start: number; text: string }[] {
  const out: { start: number; text: string }[] = [];
  const code = ll.code;
  for (let i = 0; i < code.length; i++) {
    const ch = code[i]!;
    if (ch !== '"' && ch !== "'") continue;
    const quote = code.startsWith(ch.repeat(3), i) ? ch.repeat(3) : ch;
    const close = code.indexOf(quote, i + quote.length);
    if (close < 0) break;
    out.push({ start: i + quote.length, text: ll.text.slice(i + quote.length, close) });
    i = close + quote.length - 1;
  }
  return out;
}

/** True when the token at `i` is the target of a plain assignment that starts a statement: its value is not read. */
function isPlainWrite(tokens: Token[], i: number): boolean {
  if (tokens[i + 1]?.t !== "=") return false;
  let first = i;
  if (tokens[i - 1]?.t === "." && tokens[i - 2]?.t === "self") first = i - 2;
  else if (tokens[i - 1]?.t === ".") return false;
  if (first === 0) return true;
  const prev = tokens[first - 1]!.t;
  return prev === ";" || (prev === ":" && BLOCK_HEADS.has(tokens[0]!.t));
}

interface NameIndex {
  /** Per script file: private names (`_x`) read or called there without an object in front (or on `self`). */
  bare: Map<string, Set<string>>;
  /** Private names read or called on another object (`other._x`), anywhere in the project. */
  dotted: Set<string>;
  /** Function names used as a value somewhere: passed to connect(), bind(), sort_custom(), a setter or getter. */
  callables: Set<string>;
  /** Words in the strings of scripts, scenes and resources, and in C# code. */
  words: Set<string>;
  /** Pieces of names built at run time: "_on_" from `call("_on_" + state)`. A name that starts or ends with one may be used. */
  fragments: string[];
  /** A name is built from a leading "_" and a variable (`"_" + state`, "_%s"): any private name may be used. */
  wild: boolean;
  /** Script files that call a method whose name is a variable (`call(method)`, `Callable(self, name)`, `has_method(name)`). */
  dynamicCalls: Set<string>;
  /** Script files that read or write a property whose name is a variable (`get(name)`, `set(name, value)`). */
  dynamicProperties: Set<string>;
  /** How many classes declare a function of this name. */
  declared: Map<string, number>;
  children: Map<ClassModel, ClassModel[]>;
}

const indexCache = new WeakMap<ProjectModel, NameIndex>();

function addWords(words: Set<string>, text: string): void {
  if (text.length > 200_000) return;
  for (const m of text.matchAll(/[A-Za-z_][A-Za-z0-9_]*/g)) words.add(m[0]);
}

function variantWords(words: Set<string>, value: Variant, depth = 0): void {
  if (depth > 12 || value === null) return;
  if (typeof value === "string") addWords(words, value);
  else if (Array.isArray(value)) for (const v of value) variantWords(words, v, depth + 1);
  else if (typeof value === "object") {
    const record = value as { args?: Variant[]; props?: Record<string, Variant> } & Record<string, Variant>;
    for (const [key, v] of Object.entries(record)) {
      if (key === "$type" || key === "class") continue;
      if (!Array.isArray(record.args) && key !== "props") addWords(words, key);
      variantWords(words, v, depth + 1);
    }
  }
}

/** Reads every script, scene, resource and C# file of the project once. Built only when a rule needs it. */
function nameIndex(pm: ProjectModel): NameIndex {
  const cached = indexCache.get(pm);
  if (cached) return cached;
  const index: NameIndex = { bare: new Map(), dotted: new Set(), callables: new Set(), words: new Set(), fragments: [], wild: false, dynamicCalls: new Set(), dynamicProperties: new Set(), declared: new Map(), children: new Map() };
  for (const model of pm.allModels()) {
    for (const fn of model.outline.functions) index.declared.set(fn.name, (index.declared.get(fn.name) ?? 0) + 1);
    if (model.parent) {
      const list = index.children.get(model.parent);
      if (list) list.push(model);
      else index.children.set(model.parent, [model]);
    }
  }
  const fragments = new Set<string>();
  for (const [path, script] of pm.data.scripts) {
    const bare = new Set<string>();
    index.bare.set(path, bare);
    for (const ll of script.logicalLines) {
      const tokens = tokenize(ll.code);
      for (let i = 0; i < tokens.length; i++) {
        const t = tokens[i]!.t;
        const c = t.charCodeAt(0);
        // Identifiers only: a letter or an underscore first.
        if (!(c === 95 || (c >= 65 && c <= 90) || (c >= 97 && c <= 122))) continue;
        const prev = tokens[i - 1]?.t;
        if (prev !== undefined && DECLARES.has(prev)) continue;
        if (tokens[i + 1]?.t !== "(" && index.declared.has(t)) index.callables.add(t);
        if (c !== 95 || isPlainWrite(tokens, i)) continue;
        if (prev === "." && tokens[i - 2]?.t !== "self") index.dotted.add(t);
        else bare.add(t);
      }
      if (DYNAMIC_CALL.test(ll.code)) index.dynamicCalls.add(path);
      if (DYNAMIC_PROPERTY.test(ll.code)) index.dynamicProperties.add(path);
      if (!ll.code.includes('"') && !ll.code.includes("'")) continue;
      const byName = BY_NAME.test(ll.code);
      const joins = /[+%]|\bformat\b|\bjoin\b/.test(ll.code);
      for (const s of stringContents(ll)) {
        addWords(index.words, s.text);
        if (!s.text.includes("_")) continue;
        if (s.text === "_") {
          // `"_" + state` starts a private name; `a + "_" + b` joins two words and does not.
          const before = ll.code.slice(0, s.start - 1).trimEnd();
          if (/^["']\s*\+/.test(ll.code.slice(s.start + 1)) && !before.endsWith("+")) index.wild = true;
          continue;
        }
        if (/^_(?:%[sd]|\{)/.test(s.text)) index.wild = true;
        // "_on_%s", "_state_{name}" and "_on_" + x: the fixed pieces of a name that is put together at run time.
        const pieces = s.text.split(/%[sd]|\{[^{}]*\}/);
        const built = pieces.length > 1 || joins;
        if (!built) continue;
        for (const piece of pieces) {
          if (!/^[A-Za-z0-9_]+$/.test(piece) || piece.length < 2) continue;
          if (piece.startsWith("_") || piece.endsWith("_") || byName) fragments.add(piece);
        }
      }
    }
  }
  index.fragments = [...fragments];
  for (const { source } of pm.data.csharp.values()) addWords(index.words, source);
  for (const res of pm.data.resources.values()) {
    for (const c of res.connections) index.words.add(c.method);
    for (const n of res.nodes) for (const v of Object.values(n.props)) variantWords(index.words, v);
    for (const s of res.subResources) for (const v of Object.values(s.props)) variantWords(index.words, v);
    for (const v of Object.values(res.resource?.props ?? {})) variantWords(index.words, v);
  }
  indexCache.set(pm, index);
  return index;
}

/** True when the class, or a class it extends, has a base the project and the class reference do not know. */
export function unknownBase(pm: ProjectModel, model: ClassModel): boolean {
  return pm.chain(model).some((m) => m.extendsRaw !== undefined && !m.parent && !m.renamedBase && pm.resolveClassRef(m.extendsRaw, m) === undefined);
}

/** The script files a private member of this class can be used from without naming an object: its own, its parents' and its subclasses'. */
function familyPaths(pm: ProjectModel, index: NameIndex, model: ClassModel): Set<string> {
  const paths = new Set<string>();
  for (const m of pm.chain(model)) paths.add(m.path);
  const queue = [model];
  for (let i = 0; i < queue.length && i < 2000; i++) {
    paths.add(queue[i]!.path);
    for (const child of index.children.get(queue[i]!) ?? []) if (!queue.includes(child)) queue.push(child);
  }
  return paths;
}

/** True when a parent or a subclass declares a function of this name. */
function overridesOrOverridden(pm: ProjectModel, index: NameIndex, model: ClassModel, name: string): boolean {
  const has = (m: ClassModel) => m.outline.functions.some((f) => f.name === name);
  if (pm.chain(model).slice(1).some(has)) return true;
  const queue = [...(index.children.get(model) ?? [])];
  for (let i = 0; i < queue.length && i < 2000; i++) {
    if (has(queue[i]!)) return true;
    for (const child of index.children.get(queue[i]!) ?? []) if (!queue.includes(child)) queue.push(child);
  }
  return false;
}

/** True when the private name may be used somewhere the tokens of the family's scripts do not show. */
function namedElsewhere(index: NameIndex, name: string): boolean {
  if (index.wild || index.dotted.has(name) || index.words.has(name)) return true;
  return index.fragments.some((f) => name.startsWith(f) || name.endsWith(f));
}

const ignoresWarning = (annotations: string[]): boolean => annotations.some((a) => a.startsWith("@warning_ignore"));

/** A body that does nothing with its parameters on purpose: a stub to override, or a placeholder. */
function isStub(body: LogicalLine[]): boolean {
  return body.every((ll) => STUB.test(ll.code));
}

const STUB =
  /^(?:pass|breakpoint|return)$|^return\s+(?:-?[\d.]+|true|false|null|self|""|''|"\s*"|\[\s*\]|\{\s*\}|[A-Z]\w*(?:\.[A-Z][A-Z0-9_]*)?|[A-Z]\w*\(\s*\))$|^["']|^(?:push_error|push_warning|printerr|print|print_debug)\s*\(\s*["'][^"']*["']\s*\)$|^assert\s*\(\s*false\b/;

/** True when body[i] is a pattern of a `match` (the block it sits in is the match statement). */
function isMatchPattern(body: LogicalLine[], i: number): boolean {
  const indent = body[i]!.indent;
  for (let k = i - 1; k >= 0; k--) if (body[k]!.indent < indent) return /^match\b/.test(body[k]!.code);
  return false;
}

interface FunctionTokens {
  fn: FunctionInfo;
  body: LogicalLine[];
  tokens: Token[][];
}

/** How often `name` is read in these statements: not after a dot, and not as the target of a plain assignment. */
function readsIn(tokens: Token[][], name: string, from = 0, skipFirst = false): number {
  let n = 0;
  for (let k = from; k < tokens.length; k++) {
    const line = tokens[k]!;
    let skip = skipFirst && k === from;
    for (let i = 0; i < line.length; i++) {
      if (line[i]!.t !== name) continue;
      if (skip) {
        // The declaration itself: `var name`.
        skip = false;
        continue;
      }
      if (line[i - 1]?.t === "." || isPlainWrite(line, i)) continue;
      n++;
    }
  }
  return n;
}

const HIGH = "Confidence: high";
const MEDIUM = "Confidence: medium";

/** The dead-code rules for one script. */
export function checkDeadCode(pm: ProjectModel, path: string): Finding[] {
  const script = pm.data.scripts.get(path);
  if (!script) return [];
  const out: Finding[] = [];
  const virtuals = engineVirtuals(pm.api);
  const shipped = [...pm.data.shipped].some((f) => /\.(?:gd|tscn|scn|tres|res|cs)$/.test(f));
  let own: Set<string> | undefined;
  /** Private names read in this file, from its own tokens: enough to clear most members without the project index. */
  const ownReads = (): Set<string> => {
    if (!own) {
      own = new Set();
      for (const ll of script.logicalLines) {
        if (!ll.code.includes("_")) continue;
        const tokens = tokenize(ll.code);
        for (let i = 0; i < tokens.length; i++) {
          const t = tokens[i]!.t;
          if (t.charCodeAt(0) !== 95 || DECLARES.has(tokens[i - 1]?.t ?? "") || isPlainWrite(tokens, i)) continue;
          own.add(t);
        }
      }
    }
    return own;
  };
  /** `dynamic`: the files of the class family that look members of this kind up by a name in a variable. */
  const usedPrivate = (model: ClassModel, name: string, dynamic: (index: NameIndex) => Set<string>): boolean => {
    if (ownReads().has(name)) return true;
    const index = nameIndex(pm);
    if (namedElsewhere(index, name)) return true;
    for (const file of familyPaths(pm, index, model)) if (index.bare.get(file)?.has(name) || dynamic(index).has(file)) return true;
    return false;
  };

  for (const model of pm.modelsOf(path)) {
    const known = !unknownBase(pm, model);
    const nativeBase = pm.nativeOf(model);
    for (const fn of model.outline.functions) {
      const body = bodyOf(script.logicalLines, fn);
      const ft: FunctionTokens = { fn, body, tokens: body.map((ll) => tokenize(ll.code)) };
      out.push(...unreachable(path, ft), ...unusedLocals(path, ft));
      if (!known || !ASCII_NAME.test(fn.name)) continue;
      const engine = virtuals.has(fn.name) || pm.api.hasMethod(nativeBase, fn.name);
      if (!engine && fn.annotations.length === 0) out.push(...unusedParameters(pm, path, model, ft, script));
      if (engine || shipped || !fn.name.startsWith("_") || fn.name.length < 2 || ignoresWarning(fn.annotations)) continue;
      if (usedPrivate(model, fn.name, (index) => index.dynamicCalls) || overridesOrOverridden(pm, nameIndex(pm), model, fn.name)) continue;
      out.push(
        finding(
          "quality/unused-private-function",
          path,
          fn.line,
          `${fn.name}() is never called: no script of this class or its subclasses uses the name, no scene connects to it and no string in the project names it. Remove it, or call it. ${MEDIUM} (a name built at run time in a way this check does not know is not seen).`,
        ),
      );
    }
    if (!known || shipped || pm.chain(model).some((m) => m.dynamic)) continue;
    const members = [
      ...model.outline.variables.map((v) => ({ name: v.name, line: v.line, kind: "Variable", skip: Boolean(v.exportAnnotation) || v.onready || ignoresWarning(v.annotations) })),
      ...model.outline.constants.map((c) => ({ name: c.name, line: c.line, kind: "Constant", skip: false })),
    ];
    for (const m of members) {
      if (m.skip || !m.name.startsWith("_") || m.name.length < 2 || !ASCII_NAME.test(m.name)) continue;
      const decl = pm.lineAt(script, m.line);
      // A setter or getter runs code on every assignment, and a preload keeps its resource loaded: both are uses.
      if (!decl || /\b(?:set|get)\b/.test(decl.code) || /:\s*$/.test(decl.code) || /\b(?:preload|load)\s*\(/.test(decl.code) || decl.code.startsWith("@")) continue;
      if (usedPrivate(model, m.name, (index) => index.dynamicProperties)) continue;
      out.push(
        finding(
          "quality/unused-private-variable",
          path,
          m.line,
          `${m.kind} "${m.name}" is never read: no script of this class or its subclasses uses its value, and no string, scene or animation track names it. Remove it${m.kind === "Variable" ? " and the assignments to it" : ""}. ${MEDIUM} (a name built at run time is not seen).`,
        ),
      );
    }
  }
  return out;
}

function unusedParameters(pm: ProjectModel, path: string, model: ClassModel, ft: FunctionTokens, script: ScriptOutline): Finding[] {
  const { fn, body, tokens } = ft;
  if (fn.params.length === 0 || body.length === 0 || isStub(body)) return [];
  const header = pm.lineAt(script, fn.line);
  if (!header) return [];
  const headerTokens = tokenize(header.code);
  const unread = fn.params.filter((p) => {
    if (p.name.startsWith("_") || !ASCII_NAME.test(p.name)) return false;
    if (readsIn(tokens, p.name) > 0) return false;
    // Named twice in the header: its declaration, and the default value of a later parameter (`b = a`).
    const body0 = headerTokens.filter((t) => t.t === p.name).length;
    return body0 <= 1;
  });
  if (unread.length === 0) return [];
  // The signature is not this function's own choice when something else calls it by name or as a value: a signal
  // handler (a scene connection, connect(handler), Callable(self, "name")), a callback, an override, or one of several
  // functions of the same name that are called alike.
  const index = nameIndex(pm);
  const named = fn.name.startsWith("_") ? namedElsewhere(index, fn.name) : index.words.has(fn.name) || index.fragments.some((f) => fn.name.startsWith(f) || fn.name.endsWith(f));
  if ((index.declared.get(fn.name) ?? 0) > 1 || index.callables.has(fn.name) || named) return [];
  if (overridesOrOverridden(pm, index, model, fn.name)) return [];
  return unread.map((p) =>
    finding(
      "quality/unused-parameter",
      path,
      fn.line,
      `Parameter "${p.name}" of ${fn.name}() is never read in its body. Remove it and the argument its callers pass, or name it "_${p.name}" when it has to stay. ${HIGH} (the function is no engine callback, override or signal handler, and nothing names it as a callback).`,
    ),
  );
}

function unusedLocals(path: string, ft: FunctionTokens): Finding[] {
  const { body, tokens } = ft;
  const out: Finding[] = [];
  for (let i = 0; i < body.length; i++) {
    const ll = body[i]!;
    const decl = /^var\s+([A-Za-z_][A-Za-z0-9_]*)(?![\p{XID_Continue}])/u.exec(ll.code);
    if (!decl || decl[1]!.startsWith("_")) continue;
    if (isMatchPattern(body, i) || body[i - 1]?.code.startsWith("@warning_ignore")) continue;
    const name = decl[1]!;
    // The variable lives until its block ends: the first statement that is indented less.
    let end = i + 1;
    while (end < body.length && body[end]!.indent >= ll.indent) end++;
    if (readsIn(tokens.slice(i, end), name, 0, true) > 0) continue;
    // A call after the `=` (or an await): linear, as `=.*\(` backtracks from every `=` of a long line.
    const eq = ll.code.indexOf("=");
    const called = eq >= 0 && (ll.code.indexOf("(", eq) >= 0 || /=\s*await\b/.test(ll.code));
    out.push(
      finding(
        "quality/unused-local-variable",
        path,
        ll.line,
        `Local variable "${name}" is never read after it is declared. Remove it${called ? " (keep the call on its own line if it is needed for what it does)" : ""}, or name it "_${name}" when it is kept on purpose. ${HIGH} (every statement up to the end of its block was checked, lambdas included).`,
      ),
    );
  }
  return out;
}

const JUMP = /^(?:return\b|break$|continue$)/;

function unreachable(path: string, ft: FunctionTokens): Finding[] {
  const { body } = ft;
  const out: Finding[] = [];
  for (let i = 0; i + 1 < body.length; i++) {
    const ll = body[i]!;
    const next = body[i + 1]!;
    if (!JUMP.test(ll.code) || next.indent !== ll.indent || next.line === ll.line) continue;
    // `return; x` on one line and a `return` that opens a block (a lambda over several lines) are left alone.
    if (ll.code.includes(";") || ll.code.endsWith(":") || isMatchPattern(body, i)) continue;
    if (body[i - 1]?.code.startsWith("@warning_ignore") || next.code.startsWith("@warning_ignore")) continue;
    const word = /^\w+/.exec(ll.code)![0];
    out.push(
      finding(
        "quality/unreachable-code",
        path,
        next.line,
        `This statement never runs: the \`${word}\` on line ${ll.line} always leaves the block first. Remove the code after it, or move the \`${word}\` to the end. ${HIGH} (same block, same indentation, no condition in between).`,
      ),
    );
    // One finding for the run of dead statements.
    while (i + 1 < body.length && body[i + 1]!.indent >= ll.indent) i++;
  }
  return out;
}
