import { existsSync, readFileSync } from "node:fs";
import { posix } from "node:path";
import { GLOBAL_SCOPES, GodotApi } from "../api/api.js";
import { parseResourceFile } from "../godot/resource-file.js";
import { formatVariant } from "../godot/variant.js";
import { JournalWriter } from "../journal/journal.js";
import { codeMask } from "../migrate/migrate.js";
import { fromResPath, isInside, resolveExtResourcePath, withoutSubResource } from "../project/files.js";
import { assertWritable } from "../project/protect.js";
import { reviewProject } from "../review/review.js";
import { KEYWORDS } from "../review/tokens.js";
import { loadProject, projectRootOf, type ProjectData } from "../scan/scan.js";
import { findUsages, relativeResourcePaths, type Usage, type UsageKind } from "../usages/usages.js";
import { nodePathTokens, Receivers, renamePathSegments, type Verdict } from "./receivers.js";
import { extTarget, renameActionValues, renameNodePaths, renameSavedProperty, renameScriptClass, sceneTree, scriptsWithVariable } from "./scenes.js";

export class RenameError extends Error {}

/** One line that changes. */
export interface RenameEdit {
  file: string;
  line: number;
  before: string;
  after: string;
}

export interface RenamePlan {
  from: string;
  to: string;
  kind: "symbol" | "file";
  edits: RenameEdit[];
  /** Files that move (a file rename moves the file and its .uid and .import companions). */
  moves: { from: string; to: string }[];
  /** Usages the rename could not rewrite safely; they need a look by hand. */
  skipped: Usage[];
  written: boolean;
  /** The journal entry of the write (godot_undo). */
  journal?: number;
  /** Review errors before and after, when written. */
  review?: { before: number; after: number };
  /** For a C# symbol: what was renamed, and what the language server and the compiler said. */
  csharp?: {
    kind: "class" | "method" | "property" | "signal";
    /** The declaring class and its res:// file. */
    className: string;
    file: string;
    /** Names Godot's source generators make that followed (SignalName.X, EmitSignalX, the signal's event). */
    generated: number;
    /** Compile errors the rename would leave, by the language server; a write is refused while there are any. */
    problems: string[];
  };
  notes?: string[];
}

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Why a name in code cannot be called `to`: it is a GDScript keyword, or a Godot class, global function or global
 * constant it would hide. Names that live only in scenes and settings (a node, a group, an input action) are free.
 */
function reservedName(to: string, usages: Usage[]): string | undefined {
  if (!usages.some((u) => u.kind === "definition" || u.kind === "reference" || u.kind === "autoload")) return undefined;
  if (KEYWORDS.has(to)) return `"${to}" is a GDScript keyword; pick another name`;
  const api = GodotApi.load();
  const global = GLOBAL_SCOPES.flatMap((scope) => {
    const cls = api.getClass(scope);
    return cls ? api.ownMembers(cls, to) : [];
  })[0];
  const what = api.getClass(to)?.name === to ? "Godot class" : global ? `global ${global.kind === "method" ? "function" : "constant"} of Godot` : undefined;
  if (!what) return undefined;
  const word = /^\s*(?:static\s+)?(func|signal|var|const|enum|class_name|class)\b/.exec(usages.find((u) => u.kind === "definition")?.text ?? "")?.[1];
  const kind = { func: "function", signal: "signal", var: "variable", const: "constant", enum: "enum", class_name: "class", class: "class" }[word ?? ""] ?? "name";
  return `"${to}" is a ${what}; a ${kind} with that name would hide it`;
}
const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const swapSegments = (path: string, from: string, to: string): string =>
  path
    .split("/")
    .map((p) => (p === from ? to : p))
    .join("/");

/**
 * Replaces the name where it is code (not in strings or comments) on one GDScript line. `rename`, when given, says for
 * each place (by its offset in `line`) whether to rename it there.
 */
export function replaceInCode(line: string, from: string, to: string, rename?: (offset: number) => boolean): string {
  const mask = codeMask(line, {});
  const re = new RegExp(`(?<![\\w$%])${esc(from)}(?!\\w)`, "g");
  return line.replace(re, (m: string, offset: number) => (mask[offset] && (!rename || rename(offset)) ? to : m));
}

/** Replaces the name inside string literals where Godot looks it up: "name", &"name", and as a segment of a node path. */
export function replaceInStrings(line: string, from: string, to: string): string {
  return line.replace(/(&?)(["'])([^"'\n]*)\2/g, (m: string, amp: string, q: string, body: string) =>
    body.split("/").includes(from) ? `${amp}${q}${swapSegments(body, from, to)}${q}` : m,
  );
}

/** Replaces a node name inside the $Path/To/Node and %Unique tokens of the code; `$Sprite.play()` keeps its `.play()`. */
function replaceInNodePaths(line: string, from: string, to: string): string {
  let out = "";
  let at = 0;
  for (const t of nodePathTokens(line)) {
    out += `${line.slice(at, t.start)}${t.sigil}${renamePathSegments(t.written, from, to)}`;
    at = t.end;
  }
  return out + line.slice(at);
}

/** In a scene or resource file: the attribute that holds a node name, signal, method or group. */
function replaceInScene(line: string, u: Usage, from: string, to: string): string {
  const attr = (name: string) => new RegExp(`(\\b${name}=")([^"]*)(")`, "g");
  const exact = (name: string) => line.replace(attr(name), (m: string, a: string, v: string, b: string) => (v === from ? `${a}${to}${b}` : m));
  switch (u.kind) {
    case "signal connection":
      return exact("signal");
    case "method connection":
      return exact("method");
    case "scene node":
      return exact("name");
    case "group":
      return line.replace(/groups=\[([^\]]*)\]/, (_m: string, list: string) => `groups=[${list.replace(new RegExp(`"${esc(from)}"`, "g"), `"${to}"`)}]`);
    default:
      return line;
  }
}

/** What a name is in the project; it decides which strings in code are uses of it. */
interface Roles {
  /** Declared in GDScript: a function, signal, variable, constant, enum or class. */
  code: boolean;
  /** A node in a scene, or an autoload (a node under /root): node paths in strings name it. */
  node: boolean;
  /** An input action: Input, InputMap and InputEvent calls look it up. */
  action: boolean;
  /** A group: the group calls of Node and SceneTree look it up. */
  group: boolean;
  /** A Godot class or global that the project does not declare itself: code that names it means Godot's. */
  engine: boolean;
}

const pascal = (name: string): string => name.replace(/(?:^|_)([a-z0-9])/g, (_m: string, c: string) => c.toUpperCase());
/** A table of method names (with their C# names) to the positions of the arguments that hold a name. */
const argTable = (entries: [string, number[]][]): Map<string, number[]> => new Map(entries.flatMap(([name, at]): [string, number[]][] => [[name, at], [pascal(name), at]]));

/** Calls whose string arguments Godot looks up as a method, signal or property of the object. */
const LOOKUP_CALLS = new Set([
  ..."call callv call_deferred has_method connect disconnect is_connected emit_signal has_signal has_user_signal add_user_signal set get set_deferred get_indexed set_indexed Callable Signal rpc rpc_id tween_property tween_method call_group call_group_flags set_group set_group_flags".split(" "),
  ..."Call Callv CallDeferred HasMethod Connect Disconnect IsConnected EmitSignal HasSignal HasUserSignal AddUserSignal Set Get SetDeferred GetIndexed SetIndexed Rpc RpcId TweenProperty TweenMethod CallGroup CallGroupFlags SetGroup SetGroupFlags".split(" "),
]);
/** Lookups whose first argument is the object that has the member the second one names (Callable(obj, "m")). */
const OBJECT_ARG = new Set(["Callable", "Signal", "tween_property"]);
/**
 * The first argument of the call whose name starts at `nameAt`, as an expression receiverAt reads: as written when it is
 * a plain name, path or chain, else in parentheses (which reads as an object of unknown type).
 */
function firstArg(line: string, nameAt: number): string | undefined {
  const open = line.indexOf("(", nameAt);
  if (open < 0) return undefined;
  let depth = 0;
  for (let i = open + 1; i < line.length; i++) {
    const c = line[i]!;
    if (c === '"' || c === "'") {
      const close = line.indexOf(c, i + 1);
      if (close < 0) return undefined;
      i = close;
    } else if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      if (depth === 0) return undefined;
      depth--;
    } else if (c === "," && depth === 0) {
      const arg = line.slice(open + 1, i).trim();
      if (!arg) return undefined;
      const plain = /^(?:[$%][^\s()]+|(?:get_node(?:_or_null)?\(\s*\^?(["'])[^"'\n]*\1\s*\)|[A-Za-z_]\w*(?:\([^()]*\))?)(?:\s*\.\s*[A-Za-z_]\w*(?:\([^()]*\))?)*)$/;
      return plain.test(arg) ? arg : `(${arg})`;
    }
  }
  return undefined;
}
/** Object.get and Object.set (and their C# names): a Dictionary has a get and a set of its own, whose keys are no members. */
const GET_SET = new Set(["get", "set", "Get", "Set"]);
/** Methods that take an input action name, by argument (Input, InputMap and InputEvent in Godot 4.7). */
const ACTION_ARGS = argTable([
  ...[
    "action_press", "action_release", "get_action_raw_strength", "get_action_strength", "is_action_just_pressed", "is_action_just_pressed_by_event", "is_action_just_released",
    "is_action_just_released_by_event", "is_action_pressed", "is_action", "is_action_released", "action_add_event", "action_erase_event", "action_erase_events",
    "action_get_deadzone", "action_get_events", "action_has_event", "action_set_deadzone", "add_action", "erase_action", "get_action_description", "has_action",
  ].map((name): [string, number[]] => [name, [0]]),
  ["get_axis", [0, 1]],
  ["get_vector", [0, 1, 2, 3]],
  ["event_is_action", [1]],
]);
/** Methods that take a group name, by argument (Node and SceneTree in Godot 4.7). */
const GROUP_ARGS = argTable([
  ...["add_to_group", "is_in_group", "remove_from_group", "call_group", "get_first_node_in_group", "get_node_count_in_group", "get_nodes_in_group", "notify_group", "set_group", "has_group"].map((name): [string, number[]] => [name, [0]]),
  ...["call_group_flags", "notify_group_flags", "set_group_flags"].map((name): [string, number[]] => [name, [1]]),
]);
/** Calls that look a node up by its path or name (Node in Godot 4.7, and the NodePath constructor). */
const NODE_ARGS = argTable(["get_node", "get_node_or_null", "has_node", "get_node_and_resource", "has_node_and_resource", "find_child", "find_children"].map((name): [string, number[]] => [name, [0]]));
NODE_ARGS.set("NodePath", [0]);

/** The call whose arguments hold the string literal that starts at `at`: its name, where the name starts, which argument it is and how many there are. */
interface CallAround {
  name: string;
  nameAt: number;
  arg: number;
  /** Arguments of the call; undefined when the call goes on past the line. */
  args?: number;
  /** The receiver before the name: none, the object itself (self, this, base, super) or another. */
  receiver: "none" | "self" | "other";
}

function callAround(line: string, at: number): CallAround | undefined {
  let depth = 0;
  let commas = 0;
  for (let i = at - 1; i >= 0; i--) {
    const c = line[i];
    if (c === '"' || c === "'") {
      const open = line.lastIndexOf(c, i - 1);
      if (open < 0) return undefined;
      i = open;
    } else if (c === ")" || c === "]" || c === "}") depth++;
    else if (c === "(" || c === "[" || c === "{") {
      if (depth > 0) {
        depth--;
        continue;
      }
      if (c !== "(") return undefined;
      const head = line.slice(0, i);
      const name = /([A-Za-z_]\w*)\s*(?:<[^<>()]*>\s*)?$/.exec(head);
      if (!name) return undefined;
      const before = head.slice(0, name.index).trimEnd();
      const receiver = !before.endsWith(".") ? "none" : /(?<![\w.$%])(?:self|super|this|base)\s*\.$/.test(before) ? "self" : "other";
      return { name: name[1]!, nameAt: name.index, arg: commas, receiver, ...argsOf(line, i) };
    } else if (c === "," && depth === 0) commas++;
  }
  return undefined;
}

/** How many arguments the call whose `(` is at `open` has, when it closes on the line. */
function argsOf(line: string, open: number): { args?: number } {
  let depth = 0;
  let commas = 0;
  let any = false;
  for (let i = open + 1; i < line.length; i++) {
    const c = line[i]!;
    if (c === '"' || c === "'") {
      const close = line.indexOf(c, i + 1);
      if (close < 0) return {};
      i = close;
      any = true;
    } else if (c === "(" || c === "[" || c === "{") {
      depth++;
      any = true;
    } else if (c === ")" || c === "]" || c === "}") {
      if (depth === 0) return { args: any ? commas + 1 : 0 };
      depth--;
    } else if (c === "," && depth === 0) commas++;
    else if (c !== " " && c !== "\t") any = true;
  }
  return {};
}

/** How a line of code is read for a rename: who a member belongs to, and which spans are node paths. */
interface LineContext {
  /** The verdict for the use of the name at `at` (a member name, or the name of a lookup call), in `text`. */
  verdict?: (text: string, at: number) => Verdict;
  /** Spans of `$Path` and `%Name` tokens; their quoted parts are left to replaceInNodePaths. */
  nodePaths?: { start: number; end: number }[];
}

/**
 * Renames the name in the string literals of one line of code where Godot looks it up as what is renamed, and says
 * whether a literal that may mean it was left as it is (a person must look). A literal equal to the name is a use only as
 * the argument Godot reads it from: an input action in Input, InputMap and InputEvent calls (and `.action =`), a group
 * in the group calls of Node and SceneTree, a node in get_node, has_node, find_child and NodePath (and `^"..."`), and
 * something declared in code in call(), connect(), emit_signal(), set() and the like (not Dictionary.get(key, default),
 * and not a member of the same name of another object's Godot class). anim.play("attack"), print("attack") and
 * {"attack": 3} are not. A segment of a path in a string is a use when the name is a node. A res:// or uid:// path is
 * never changed here.
 */
function replaceLiterals(line: string, from: string, to: string, roles: Roles, context: LineContext = {}): { text: string; left: boolean } {
  let left = false;
  const text = line.replace(/([&^]?)(["'])([^"'\n]*)\2/g, (m: string, prefix: string, q: string, body: string, at: number) => {
    if (body.includes("://")) return m;
    if (context.nodePaths?.some((p) => at >= p.start && at < p.end)) return m;
    const nodePath = prefix === "^";
    const renamed = (b: string) => `${prefix}${q}${b}${q}`;
    if (body === from || body === `%${from}`) {
      const call = callAround(line, at);
      const argOf = (table: Map<string, number[]>) => call !== undefined && (table.get(call.name)?.includes(call.arg) ?? false);
      if (roles.node && (nodePath || argOf(NODE_ARGS))) return renamed(body === from ? to : `%${to}`);
      if (body !== from) {
        // "%Name" outside get_node(): a node path kept somewhere, to look at.
        if (roles.node) left = true;
        return m;
      }
      if (roles.action && (argOf(ACTION_ARGS) || /\b[Aa]ction\s*[!=]?=\s*$/.test(line.slice(0, at)))) return renamed(to);
      if (roles.group && argOf(GROUP_ARGS)) return renamed(to);
      if (roles.code && call && LOOKUP_CALLS.has(call.name) && call.arg <= 2) {
        const getSet = GET_SET.has(call.name);
        // Object.get takes one argument: get(key, default) is a Dictionary's, whose keys are not members.
        if (/^[Gg]et$/.test(call.name) && call.args !== 1) {
          left = true;
          return m;
        }
        // Callable(obj, "m"), Signal(obj, "s") and tween_property(obj, "p") name a member of their first argument, not
        // of the call's receiver: judge that object, as if it were written obj.m.
        const object = OBJECT_ARG.has(call.name) && call.arg === 1 && context.verdict ? firstArg(line, call.nameAt) : undefined;
        const verdict = object !== undefined && context.verdict
          ? context.verdict(`${object}.${from}`, object.length + 1)
          : context.verdict
            ? context.verdict(line, call.nameAt)
            : getSet && call.receiver === "other"
              ? "unsure"
              : "own";
        if (verdict === "keep" || (getSet && call.receiver === "other" && verdict !== "own")) {
          left = true;
          return m;
        }
        if (verdict === "unsure") left = true;
        return renamed(to);
      }
      left = true;
      return m;
    }
    const parts = body.split("/");
    if (parts.length < 2 || !parts.some((p) => p === from || p === `%${from}`)) return m;
    if (!roles.node) {
      left = true;
      return m;
    }
    return renamed(parts.map((p) => (p === from ? to : p === `%${from}` ? `%${to}` : p)).join("/"));
  });
  return { text, left };
}

/** Whether a script of the project declares the name (an @export var is not a definition to findUsages). */
function declaredInScripts(data: ProjectData, name: string): boolean {
  return data.map.scripts.some(
    (s) => s.className === name || s.functions.some((f) => f.name === name) || s.variables.some((v) => v.name === name) || s.signals.some((g) => g.name === name) || s.constants.includes(name) || s.enums.includes(name) || s.innerClasses.includes(name),
  );
}

/** The path to write for `target` in a file at `holder` (both res://): relative when the file wrote it relative, else res://. */
function pathFor(holder: string, target: string, relative: boolean): string {
  if (!relative) return target;
  const rel = posix.relative(posix.dirname(holder.replace(/^res:\/\//, "")), target.replace(/^res:\/\//, ""));
  return rel === "" ? posix.basename(target) : rel;
}

/** Moves the owner and the target of each written fallback independently. */
function moveResourcePaths(text: string, owner: string, from: string, to: string, savedPaths: (text: string) => string): { text: string; handled: Set<number> } {
  const destination = owner === from ? to : owner;
  const handled = new Set<number>();
  let out = "";
  let at = 0;
  for (const { attrs, extResourceHeader: header, line } of parseResourceFile(text, "resource")) {
    if (!header) continue;
    const { start, end, path } = header;
    // Saved properties use the existing path substitution, outside external-resource headers and their comments.
    out += savedPaths(text.slice(at, start));
    at = end;

    const written = attrs["path"];
    if (!path || typeof written !== "string") {
      if (typeof written !== "string") handled.add(line); // UID-only usage
      out += text.slice(start, end);
      continue;
    }
    handled.add(line);
    const originalTarget = resolveExtResourcePath(owner, written);
    const target = originalTarget === from ? to : originalTarget;
    if (target === undefined || resolveExtResourcePath(destination, written) === target) {
      out += text.slice(start, end);
      continue;
    }
    const replacement = pathFor(destination, target, !written.startsWith("res://"));
    out += text.slice(start, path.start) + formatVariant(replacement) + text.slice(path.end, end);
  }
  return { text: out + savedPaths(text.slice(at)), handled };
}

/** The `[global_group]` entry of a group in project.godot (Godot 4.3+), as a 1-based line, or undefined. */
function globalGroupLine(lines: string[], name: string): number | undefined {
  let section = "";
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] ?? "").trim();
    const head = /^\[([^\]]+)\]$/.exec(line);
    if (head) section = head[1] ?? "";
    else if (section === "global_group" && new RegExp(`^"?${esc(name)}"?\\s*=`).test(line)) return i + 1;
  }
  return undefined;
}

/**
 * Refuses a node rename that gives a node the name of a sibling: in its own scene, or in a scene that instances or
 * inherits it and adds a child of that name under the same parent. Godot keeps only one child per name (the editor
 * renames the incoming one, a game loses the other from get_node), so NodePaths would reach the wrong node.
 */
function refuseSiblingClash(data: ProjectData, from: string, to: string, inScope: (file: string) => boolean, trees: Map<string, Map<string, boolean>>): void {
  for (const [file, res] of data.resources) {
    if (res.kind !== "scene") continue;
    const tree = sceneTree(data, file, from, inScope, trees);
    for (const [path, renamed] of tree) {
      if (!renamed || path === ".") continue;
      const parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ".";
      const sibling = parent === "." ? to : `${parent}/${to}`;
      if (!tree.has(sibling)) continue;
      const here = res.nodes.some((n) => n.path === sibling && (n.type !== undefined || n.instanceRef !== undefined));
      throw new RenameError(`${file}: ${parent} already has a child called ${to}${here ? "" : " (from the scene it instances)"}, so ${path} cannot take that name; pick another name`);
    }
  }
}

/**
 * The nodes of a scene that hold a %unique name under its root, by path, with the file that names them: the ones it
 * makes or marks unique itself, and (for an inherited scene) those of the scene it inherits, which its root owns too.
 */
function uniqueNodes(data: ProjectData, file: string, stack: string[] = []): Map<string, { name: string; maker: string }> {
  const out = new Map<string, { name: string; maker: string }>();
  const res = data.resources.get(file);
  if (!res || res.kind !== "scene" || stack.includes(file) || stack.length > 16) return out;
  const root = res.nodes.find((n) => n.path === ".");
  const base = root?.instanceRef ? extTarget(data, res, root.instanceRef) : undefined;
  if (base) for (const [path, node] of uniqueNodes(data, base, [...stack, file])) out.set(path, node);
  // Nodes inside an instance (not the root) belong to that scene's own root, so their unique names live there.
  const instances = res.nodes.filter((n) => n.instanceRef && n.path !== ".").map((n) => `${n.path}/`);
  for (const n of res.nodes) {
    if (n.path === "." || instances.some((i) => n.path.startsWith(i))) continue;
    const madeHere = n.type !== undefined || n.instanceRef !== undefined;
    const known = out.get(n.path);
    if (n.uniqueName) out.set(n.path, madeHere || !known ? { name: n.name, maker: file } : known);
    else if (madeHere) out.delete(n.path);
  }
  return out;
}

/**
 * Refuses a node rename that gives a node with a %unique name the unique name another node under the same owner has.
 * Godot lets the first node keep it and drops the second claim (Node::_acquire_unique_name_in_owner), so %Name in code
 * would reach the other node.
 */
function refuseUniqueClash(data: ProjectData, from: string, to: string, inScope: (file: string) => boolean): void {
  for (const [file, res] of data.resources) {
    if (res.kind !== "scene") continue;
    const unique = [...uniqueNodes(data, file)];
    const renamed = unique.filter(([, n]) => n.name === from && inScope(n.maker));
    const holder = unique.find(([, n]) => n.name === to);
    if (!renamed.length || !holder) continue;
    throw new RenameError(`${file}: ${holder[0]} already has the %unique name ${to}, so ${renamed[0]![0]} cannot take it (Godot drops the second claim, and %${to} would reach ${holder[0]}); pick another name`);
  }
}

/** Every file a rename writes, moves or moves to must be writable: checked before the first write, so a protected one changes nothing. */
export function assertRenameWritable(root: string, newText: Map<string, string>, moves: { from: string; to: string }[]): void {
  for (const full of newText.keys()) assertWritable(full);
  for (const m of moves) for (const p of [m.from, m.to]) assertWritable(fromResPath(root, p));
}

/**
 * Plans (and with `write`, applies) a rename across the project: a symbol (function, signal, variable, class_name,
 * autoload, input action, group, node name) or a file (a res:// path, moved with its .uid and .import files).
 * It is built on `findUsages`, so it changes what `usages` shows and nothing else, and lists what it could not change.
 */
export function renameInProject(path: string, from: string, to: string, options: { write?: boolean } = {}): RenamePlan {
  const root = projectRootOf(path);
  const { plan, newText } = planRename(root, from, to);
  if (!options.write) return plan;
  return applyRename(root, plan, newText);
}

/** The plan of a rename and the new text of every file it changes (by absolute path); nothing is written. */
export function planRename(root: string, from: string, to: string): { plan: RenamePlan; newText: Map<string, string> } {
  const isFile = from.startsWith("res://");
  if (isFile !== to.startsWith("res://")) throw new RenameError("rename a res:// path to another res:// path, or a name to another name");
  if (!isFile && (!IDENT.test(from) || !IDENT.test(to))) throw new RenameError(`"${from}" and "${to}" must both be plain names (letters, digits and _)`);
  if (from === to) throw new RenameError("the new name is the same as the old one");

  const report = findUsages(root, from);
  const data = loadProject(root);
  const inScope = (file: string): boolean => !data.external.has(withoutSubResource(file)) && !file.startsWith("res://addons/");

  /** The files the rename reads and changes, line for line, by res:// path. */
  const files = new Map<string, { full: string; original: string[]; lines: string[] }>();
  const open = (file: string) => {
    let f = files.get(file);
    if (f) return f;
    const full = fromResPath(root, file);
    let text: string;
    try {
      text = readFileSync(full, "utf8");
    } catch {
      return undefined; // not there (or not readable): nothing of it to rename
    }
    const original = text.split("\n");
    f = { full, original, lines: [...original] };
    files.set(file, f);
    return f;
  };
  const settingsLines = open("res://project.godot")?.lines ?? [];

  const usages = [...report.usages];
  let receivers: Receivers | undefined;
  let roles: Roles = { code: false, node: false, action: false, group: false, engine: false };
  let sceneNode = false;
  if (isFile) {
    if (!report.resource?.exists) throw new RenameError(`${from} does not exist in the project`);
    if (to.split("/").includes("..") || !isInside(root, fromResPath(root, to)) || fromResPath(root, to) === root) throw new RenameError(`${to} is outside the project at ${root}; a file is renamed to a place inside the project`);
    if (existsSync(fromResPath(root, to))) throw new RenameError(`${to} already exists`);
  } else {
    // A global group (Godot 4.3+) is declared in project.godot, used in scenes or not.
    const group = globalGroupLine(settingsLines, from);
    if (group !== undefined) usages.push({ file: "res://project.godot", line: group, kind: "group", text: `global group "${from}"` });
    if (usages.length === 0) throw new RenameError(`"${from}" is not used anywhere in the project (see godotwright usages)`);
    // A C# symbol is renamed by the C# language server (renameAnywhere in csharp.ts), never by replacing text.
    const declared = usages.find((u) => u.kind === "definition" && /\.cs$/i.test(u.file));
    if (declared) throw new RenameError(`"${from}" is declared in C# (${declared.file}:${declared.line}); a C# symbol is renamed through the C# language server, not as text`);
    const code = usages.some((u) => u.kind === "definition" && !/\.cs$/i.test(u.file)) || declaredInScripts(data, from);
    const api = GodotApi.load();
    const engine = !code && (api.getClass(from)?.name === from || GLOBAL_SCOPES.some((scope) => {
      const cls = api.getClass(scope);
      return cls !== undefined && api.ownMembers(cls, from).length > 0;
    }));
    const kinds = new Set(usages.map((u) => u.kind));
    roles = { code, node: kinds.has("scene node") || kinds.has("autoload"), action: kinds.has("input action"), group: kinds.has("group"), engine };
    sceneNode = kinds.has("scene node");
    // A node named after its class (Sprite2D, Timer): the class in code stays Godot's, so it is not a name in code to check.
    const reserved = reservedName(to, engine ? usages.filter((u) => u.kind !== "reference") : usages);
    if (reserved) throw new RenameError(reserved);
    const taken = findUsages(root, to).usages.filter((u) => u.kind === "definition" || u.kind === "autoload" || u.kind === "input action");
    if (taken.length) throw new RenameError(`"${to}" is already defined at ${taken[0]?.file}:${taken[0]?.line}; pick another name`);
    // A member of the Godot class its script extends (position in a Node2D, queue_free in a Node) cannot be redefined.
    if (code) {
      for (const u of usages) {
        if (u.kind !== "definition" || !/\.gd$/i.test(u.file) || !inScope(u.file)) continue;
        const clash = (receivers ??= new Receivers(data, from)).engineClash(u.file, u.line, to);
        if (clash) throw new RenameError(clash);
      }
    }
    if (group !== undefined && globalGroupLine(settingsLines, to) !== undefined) throw new RenameError(`"${to}" is already a global group in project.godot; pick another name`);
  }

  const skipped: Usage[] = [];
  const byLine = new Map<string, Map<number, Usage[]>>();
  for (const u of usages) {
    const lines = byLine.get(u.file) ?? new Map<number, Usage[]>();
    lines.set(u.line, [...(lines.get(u.line) ?? []), u]);
    byLine.set(u.file, lines);
  }
  /** Where a renamed scene node is, by file: the [node] lines whose name= changes (another scene's node keeps its name). */
  const nodeRenames = new Map<string, Set<number>>();
  if (!isFile && sceneNode) {
    const trees = new Map<string, Map<string, boolean>>();
    refuseSiblingClash(data, from, to, inScope, trees);
    refuseUniqueClash(data, from, to, inScope);
    for (const [file] of data.resources) {
      if (!inScope(file) || !/\.(tscn|tres)$/.test(file)) continue;
      const f = open(file);
      if (!f) continue;
      const done = renameNodePaths(data, file, f.lines, from, to, inScope, trees);
      skipped.push(...done.skipped);
      nodeRenames.set(file, done.renamedAt);
    }
  }
  /**
   * A line of a GDScript file at `holder` with its relative paths pointing where they did before the move: preload()
   * and extends paths start from the script's folder, load() paths from res://.
   */
  const moveRelative = (holder: string, text: string): string => {
    const mask = codeMask(text, {});
    const code = text.split("").map((c, i) => (mask[i] ? c : " ")).join("");
    const place = holder === from ? to : holder;
    let out = "";
    let at = 0;
    for (const p of relativeResourcePaths(holder, text, code)) {
      const target = p.path === from ? to : p.path;
      if (target === p.path && (place === holder || !p.fromScript)) continue;
      out += `${text.slice(at, p.start)}${p.fromScript ? pathFor(place, target, true) : target.slice("res://".length)}`;
      at = p.end;
    }
    return out + text.slice(at);
  };
  /** `from` as a whole quoted res:// path (or one with ::sub_resource, or an autoload's "*res://..."). */
  const resPath = () => new RegExp(`(["']\\*?)${esc(from)}(?=["']|::)`, "g");
  const uids = isFile ? [...data.uids].filter(([, p]) => p === from).map(([u]) => u) : [];

  for (const [file, lines] of byLine) {
    if (isFile && data.resources.has(file)) continue; // handled by the external-resource header pass below
    // A built-in script lives inside its scene; its lines are not lines of the .tscn, so leave it to a person.
    const f = file.includes("::") ? undefined : open(file);
    if (!f) {
      for (const uses of lines.values()) skipped.push(...uses);
      continue;
    }
    const isScene = /\.(tscn|tres)$/.test(file);
    const isSettings = file === "res://project.godot";
    const isCSharp = /\.cs$/i.test(file);
    for (const [line, uses] of lines) {
      const before = f.lines[line - 1];
      if (before === undefined) {
        skipped.push(...uses);
        continue;
      }
      const kinds = new Set<UsageKind>(uses.map((u) => u.kind));
      let after = before;
      let left = false;
      let leftCode = false;
      if (isFile) {
        after = before.replace(resPath(), `$1${to}`);
        if (/\.gd$/.test(file)) after = moveRelative(file, after);
      } else if (isScene) {
        for (const u of uses) {
          // A node of another scene that keeps its name (an addon's) is not renamed where this scene changes it.
          if (u.kind === "scene node" && nodeRenames.has(file) && !nodeRenames.get(file)!.has(u.line)) continue;
          after = replaceInScene(after, u, from, to);
        }
        if (after === before && uses.every((u) => u.kind === "scene node" && nodeRenames.has(file) && !nodeRenames.get(file)!.has(u.line))) continue;
      } else if (isSettings) after = before.replace(new RegExp(`^(\\s*"?)${esc(from)}("?\\s*=)`), `$1${to}$2`);
      else if (isCSharp) {
        if (kinds.has("string") || kinds.has("node path")) ({ text: after, left } = replaceLiterals(before, from, to, roles));
        else if (roles.engine) continue;
      } else {
        const inCode = [...kinds].some((k) => k !== "string" && k !== "node path");
        // Whose member each use is: Godot's own member of the same name (anim.play() on an AnimationPlayer) stays.
        const verdict = roles.code ? (text: string, at: number): Verdict => (receivers ??= new Receivers(data, from)).verdict(file, line, text, at) : undefined;
        ({ text: after, left } = replaceLiterals(before, from, to, roles, { ...(verdict ? { verdict } : {}), nodePaths: nodePathTokens(before) }));
        if (inCode && !roles.engine) {
          const text = after;
          after = replaceInCode(text, from, to, (at) => {
            const v = verdict?.(text, at) ?? "own";
            if (v === "keep" || v === "unsure") leftCode = true;
            return v !== "keep";
          });
        }
        if (roles.node) after = replaceInNodePaths(after, from, to);
        else if (nodePathTokens(after).some((t) => renamePathSegments(t.written, from, to) !== t.written)) leftCode = true;
        // Godot's own class on a line that does not name the node: not a use of what is renamed.
        if (after === before && !left && !leftCode && roles.engine && [...kinds].every((k) => k === "reference")) continue;
      }
      // A file named by its uid only (run/main_scene="uid://...") is still found there after the move.
      if (isFile && after === before && uids.some((u) => before.includes(`"${u}"`)) && !before.includes(from)) continue;
      if (after !== before) f.lines[line - 1] = after;
      if (after === before) skipped.push(uses[0]!);
      else if (leftCode) skipped.push(uses.find((u) => u.kind !== "string") ?? uses[0]!);
      else if (left) skipped.push({ ...uses[0]!, kind: "string" });
    }
  }

  if (!isFile) {
    // What scenes and resources store about the name beyond what usages lists.
    const variables = roles.code ? scriptsWithVariable(data, from) : new Set<string>();
    const classDeclared = usages.some((u) => u.kind === "definition" && new RegExp(`^\\s*class_name\\s+${esc(from)}\\b`).test(u.text));
    const action = usages.some((u) => u.kind === "input action");
    if (variables.size || classDeclared || action) {
      for (const [file, res] of data.resources) {
        if (!inScope(file)) continue;
        const props = [...res.nodes.map((n) => n.props), ...res.subResources.map((r) => r.props), ...(res.resource ? [res.resource.props] : [])];
        const mentions = props.some((p) => (variables.size && from in p) || (action && p["action"] === from)) || (classDeclared && res.kind === "resource");
        if (!mentions) continue;
        const f = open(file);
        if (!f) continue;
        if (variables.size) renameSavedProperty(data, file, f.lines, from, to, variables);
        if (action) renameActionValues(data, file, f.lines, from, to);
        if (classDeclared) renameScriptClass(data, file, f.lines, from, to);
      }
    }
  } else {
    // Rewrite each external-resource header once, along with res:// paths saved as properties.
    const savedPaths = (text: string): string => text.replace(resPath(), (_match, quote: string) => quote + to);
    for (const [file] of data.resources) {
      if (!inScope(file)) continue;
      const f = open(file);
      const uses = byLine.get(file);
      if (!f) {
        if (uses) for (const lineUses of uses.values()) skipped.push(...lineUses);
        continue;
      }
      const { text, handled } = moveResourcePaths(f.original.join("\n"), file, from, to, savedPaths);
      f.lines = text.split("\n");
      if (uses) for (const [line, lineUses] of uses) if (!handled.has(line)) skipped.push(...lineUses);
    }
    // A script that moves: its preload() and extends paths written relative to its folder must start from the new one.
    const script = data.sources.has(from) && /\.gd$/.test(from) ? open(from) : undefined;
    if (script) script.lines = script.lines.map((l, i) => (l === script.original[i] ? moveRelative(from, l) : l));
  }

  const edits: RenameEdit[] = [];
  const newText = new Map<string, string>();
  for (const [file, f] of files) {
    f.lines.forEach((l, i) => {
      if (l !== f.original[i]) edits.push({ file, line: i + 1, before: (f.original[i] ?? "").trim(), after: l.trim() });
    });
    if (f.lines.some((l, i) => l !== f.original[i])) newText.set(f.full, f.lines.join("\n"));
  }
  edits.sort((a, b) => fileOrder(usages, a.file) - fileOrder(usages, b.file) || a.file.localeCompare(b.file) || a.line - b.line);

  const moves: { from: string; to: string }[] = [];
  if (isFile) for (const ext of ["", ".uid", ".import"]) if (existsSync(fromResPath(root, from) + ext)) moves.push({ from: from + ext, to: to + ext });

  return { plan: { from, to, kind: isFile ? "file" : "symbol", edits, moves, skipped, written: false }, newText };
}

/** Files in the order usages lists them (definitions first), then the others. */
function fileOrder(usages: Usage[], file: string): number {
  const at = usages.findIndex((u) => u.file === file);
  return at < 0 ? usages.length : at;
}

/** Writes a planned rename through the journal: every file or none (godot_undo reverts it), with the review errors before and after. */
export function applyRename(root: string, plan: RenamePlan, newText: Map<string, string>): RenamePlan {
  const { from, to, moves } = plan;
  assertRenameWritable(root, newText, moves);
  const errors = () => reviewProject(root).categories.reduce((n, c) => n + c.errors, 0);
  const before = errors();
  const journal = new JournalWriter(root, "rename", `${from} -> ${to}`);
  for (const [full, text] of newText) journal.write(full, text);
  for (const m of moves) journal.move(fromResPath(root, m.from), fromResPath(root, m.to));
  // An .import file names its source file; point it at the new path.
  const imported = moves.find((m) => m.to.endsWith(".import"));
  if (imported) {
    const f = fromResPath(root, imported.to);
    journal.write(f, readFileSync(f, "utf8").split(imported.from.replace(/\.import$/, "")).join(imported.to.replace(/\.import$/, "")));
  }
  const id = journal.commit();
  return { ...plan, written: true, ...(id ? { journal: id } : {}), review: { before, after: errors() } };
}

/** The plan as a compact diff: one - and + pair per changed line, grouped by file, then what needs a hand. */
export function formatRename(plan: RenamePlan): string {
  const out: string[] = [];
  const files = new Set(plan.edits.map((e) => e.file)).size;
  out.push(
    `rename ${plan.from} -> ${plan.to}: ${plan.edits.length} line${plan.edits.length === 1 ? "" : "s"} in ${files} file${files === 1 ? "" : "s"}` +
      `${plan.moves.length ? `, ${plan.moves.length} file${plan.moves.length === 1 ? "" : "s"} moved` : ""}${plan.written ? ` (written${plan.journal ? `, journal #${plan.journal}: godot_undo reverts it` : ""})` : " (dry run: add --write to apply)"}`,
  );
  for (const m of plan.moves) out.push(`  move ${m.from} -> ${m.to}`);
  let current = "";
  for (const e of plan.edits) {
    if (e.file !== current) {
      out.push(e.file);
      current = e.file;
    }
    out.push(`  ${String(e.line).padStart(4)}  - ${e.before}`, `        + ${e.after}`);
  }
  for (const s of plan.skipped) out.push(`  CHECK BY HAND ${s.file}:${s.line}  ${s.kind}  ${s.text}`);
  if (plan.csharp) {
    out.push(`C# ${plan.csharp.kind} of ${plan.csharp.className} (${plan.csharp.file}): the C# code was renamed by the language server${plan.csharp.generated ? `, and ${plan.csharp.generated} use${plan.csharp.generated === 1 ? "" : "s"} of the names Godot generates for it followed` : ""}`);
    for (const p of plan.csharp.problems) out.push(`  WOULD NOT COMPILE ${p}`);
    if (plan.csharp.problems.length && !plan.written) out.push("  the rename is refused while the compiler reports these: nothing would be written");
  }
  for (const n of plan.notes ?? []) out.push(`note: ${n}`);
  if (plan.review) out.push(`review errors: ${plan.review.before} before, ${plan.review.after} after${plan.review.after > plan.review.before ? "  <- the rename broke something: run godotwright review" : ""}`);
  return `${out.join("\n")}\n`;
}
