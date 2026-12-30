import { readFileSync, writeFileSync } from "node:fs";
import { posix, resolve } from "node:path";
import { JournalWriter } from "../journal/journal.js";
import { GodotApi } from "../api/api.js";
import type { ApiMethod } from "../api/types.js";
import { logicalLines, matchingParen, outlineScript, parseParams, splitAnnotations, type LogicalLine, type ScriptOutline } from "../godot/gdscript.js";
import { findProjectRoot, fromResPath, listProjectFiles, toResPath } from "../project/files.js";
import { checkFiles } from "../project/options.js";
import { assertPathExists, ProjectNotFoundError } from "../scan/scan.js";
import { MOVED } from "../review/checks/api.js";
import { assertWritable } from "../project/protect.js";
import { DOTNET_TARGET_FRAMEWORK, GODOT_NET_SDK } from "../scaffold/project.js";
import { csharpMigrationContext, migrateCSharp, migrateCsproj, type CSharpMigrationContext } from "./csharp.js";
import { FORCE_RENAMES, functionRename, propertyRename, signalRename } from "../api/renames.js";
import { TREE_SIGNALS_GONE } from "./renames.js";
import { migrateShader } from "./shader.js";

/** One mechanical rewrite in a script. */
export interface Change {
  /** The line in the migrated code (`code`), which is what --write puts on disk. */
  line: number;
  rule: string;
  from: string;
  to: string;
}

/** Godot 3 code the migration saw but cannot rewrite safely. */
export interface Leftover {
  /** The line in the migrated code (`code`). */
  line: number;
  message: string;
}

export interface ScriptMigration {
  code: string;
  changes: Change[];
  left: Leftover[];
  notes?: string[];
}

export interface FileMigration extends ScriptMigration {
  file: string;
  written: boolean;
}

export interface ProjectMigration {
  project: string;
  files: FileMigration[];
  changes: number;
  left: number;
  written: boolean;
  /** The journal entry of the write (godot_undo). */
  journal?: number;
  /**
   * The trial build of the migrated C# (migrateProjectChecked): dotnet build on a temp copy of the project's C# with
   * the migrated text, so every compiler error left is listed as a TO DO.
   */
  build?: { status: string; errors: number; note: string };
}

/** Godot 3 method names that the bundled rename table does not carry, with the Godot 4 name. */
const EXTRA_FUNCTIONS: Record<string, string> = {
  call_func: "call",
  call_funcv: "callv",
  empty: "is_empty",
  invert: "reverse",
  is_valid_integer: "is_valid_int",
  http_escape: "uri_encode",
  http_unescape: "uri_decode",
  percent_encode: "uri_encode",
  percent_decode: "uri_decode",
};

/** The force calls of Godot 3 by their Godot 4 name in 2D and in 3D (FORCE_RENAMES in src/api/renames.ts). */
const FORCES = FORCE_RENAMES;

/**
 * Functions calls() rewrites with their arguments: the rename table's name alone would be wrong (dectime is not
 * move_toward with the same arguments, a 2D add_force is not apply_force), so the plain function rename leaves them
 * to calls(). A call calls() cannot rewrite (over several lines, or a dimension it cannot tell) keeps its Godot 3 name
 * with a TO DO, so the TO DO still holds on the next run.
 */
const CALL_REWRITES = new Set(["dectime", ...Object.keys(FORCES)]);

/** The functions whose value is what the called function returns: a coroutine's state, when it is one. */
const CALLS_THROUGH = new Set(["call", "callv", "call_func", "call_funcv"]);

/** Godot 3 built-in signal names of the SceneTree, with the Godot 4 name. */
const TREE_SIGNALS: Record<string, string> = { idle_frame: "process_frame" };

/** Godot 3 SceneTree signals that live on the MultiplayerAPI (`multiplayer` on a node) in Godot 4. */
const TREE_NETWORK_SIGNALS: Record<string, string> = {
  network_peer_connected: "peer_connected",
  network_peer_disconnected: "peer_disconnected",
  connected_to_server: "connected_to_server",
  connection_failed: "connection_failed",
  server_disconnected: "server_disconnected",
};

/** Godot 3 SceneTree calls that live on the MultiplayerAPI in Godot 4, with their Godot 4 form there. */
const TREE_NETWORK_CALLS: Record<string, string> = {
  get_network_unique_id: "get_unique_id()",
  is_network_server: "is_server()",
  get_rpc_sender_id: "get_remote_sender_id()",
  get_network_connected_peers: "get_peers()",
  has_network_peer: "has_multiplayer_peer()",
  get_network_peer: "multiplayer_peer",
};

/** Godot 3 RPC calls with no Godot 4 form of the same name. */
const RPC_GONE: Record<string, string> = {
  rset: "properties are synchronised with a MultiplayerSynchronizer, or set by an @rpc function",
  rset_id: "properties are synchronised with a MultiplayerSynchronizer, or set by an @rpc function (rpc_id)",
  rset_unreliable: 'properties are synchronised with a MultiplayerSynchronizer, or set by an @rpc("unreliable") function',
  rset_unreliable_id: 'properties are synchronised with a MultiplayerSynchronizer, or set by an @rpc("unreliable") function (rpc_id)',
  rset_config: "properties are synchronised with a MultiplayerSynchronizer",
  rpc_unreliable: 'mark the function @rpc("unreliable") (with its other @rpc arguments) and call rpc()',
  rpc_unreliable_id: 'mark the function @rpc("unreliable") (with its other @rpc arguments) and call rpc_id()',
};

/** A first argument that is certainly a zero vector: then a Godot 3 (position, impulse) pair can lose it. */
const ZERO_VECTOR = /^Vector[23](?:\.ZERO|\(\s*\)|\(\s*0(?:\.0*)?\s*,\s*0(?:\.0*)?\s*(?:,\s*0(?:\.0*)?\s*)?\))$/;

/** Godot 4 flags of Object.connect(): `connect("sig", callable, CONNECT_DEFERRED)` is already Godot 4 code. */
const CONNECT_FLAGS = /^(?:(?:Object\.)?CONNECT_\w+|\d+)(?:\s*\|\s*(?:(?:Object\.)?CONNECT_\w+|\d+))*$/;

/**
 * True at every index of `line` that is code: not inside a string or a comment.
 * `state.triple` carries an open triple-quoted string across lines.
 */
export function codeMask(line: string, state: { triple?: string }): boolean[] {
  const mask = new Array<boolean>(line.length).fill(false);
  let i = 0;
  while (i < line.length) {
    if (state.triple) {
      const end = line.indexOf(state.triple, i);
      if (end < 0) return mask;
      i = end + 3;
      state.triple = undefined;
      continue;
    }
    const c = line[i] as string;
    if (c === "#") return mask;
    if (c === '"' || c === "'") {
      const triple = line.startsWith(c.repeat(3), i) ? c.repeat(3) : undefined;
      if (triple) {
        const end = line.indexOf(triple, i + 3);
        if (end < 0) {
          state.triple = triple;
          return mask;
        }
        i = end + 3;
        continue;
      }
      let j = i + 1;
      while (j < line.length && line[j] !== c) j += line[j] === "\\" ? 2 : 1;
      i = Math.min(j + 1, line.length);
      continue;
    }
    mask[i] = true;
    i++;
  }
  return mask;
}

/** The one-line string literals of `line` as [opening quote, closing quote], and where its comment starts. */
function lineParts(line: string): { strings: [number, number][]; comment: number } {
  const strings: [number, number][] = [];
  let i = 0;
  while (i < line.length) {
    const c = line[i] as string;
    if (c === "#") return { strings, comment: i };
    if (c === '"' || c === "'") {
      if (line.startsWith(c.repeat(3), i)) {
        const end = line.indexOf(c.repeat(3), i + 3);
        if (end < 0) return { strings, comment: line.length };
        i = end + 3;
        continue;
      }
      let j = i + 1;
      while (j < line.length && line[j] !== c) j += line[j] === "\\" ? 2 : 1;
      strings.push([i, Math.min(j, line.length - 1)]);
      i = j + 1;
      continue;
    }
    i++;
  }
  return { strings, comment: line.length };
}

/** Start index of the expression that ends right before `end` (an identifier chain with calls, indexes and node paths). */
function exprStart(line: string, end: number, mask: boolean[]): number {
  let i = end;
  while (i > 0) {
    const c = line[i - 1] as string;
    if (c === ")" || c === "]") {
      const open = c === ")" ? "(" : "[";
      let depth = 0;
      let j = i - 1;
      for (; j >= 0; j--) {
        if (!mask[j]) continue;
        if (line[j] === c) depth++;
        else if (line[j] === open && --depth === 0) break;
      }
      if (j < 0) return i;
      i = j;
      continue;
    }
    // A string ends here: $"../Player", %"Unique Name", ^"path", &"name" or a plain "text".
    if ((c === '"' || c === "'") && !mask[i - 1]) {
      const span = lineParts(line).strings.find(([, close]) => close === i - 1);
      if (!span) break;
      i = span[0];
      if (i > 0 && /[$%^&@]/.test(line[i - 1] as string)) i--;
      continue;
    }
    if (/[\w.$%/]/.test(c)) i--;
    else break;
  }
  return i;
}

/** The receiver of the member that starts at `index` (`a.b` for `a.b.c`), or "" when the member has no dot before it. */
function receiverAt(line: string, index: number, mask: boolean[]): string {
  if (index < 1 || line[index - 1] !== ".") return "";
  return line.slice(exprStart(line, index - 1, mask), index - 1).trim();
}

/** Index of the parenthesis that closes the one at `open`, or -1. */
function closeParen(line: string, open: number, mask: boolean[]): number {
  let depth = 0;
  for (let j = open; j < line.length; j++) {
    if (!mask[j]) continue;
    if (line[j] === "(" || line[j] === "[" || line[j] === "{") depth++;
    else if ((line[j] === ")" || line[j] === "]" || line[j] === "}") && --depth === 0) return j;
  }
  return -1;
}

/** Splits `a, b, "c, d"` on top-level commas. */
function splitArgs(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  const mask = codeMask(text, {});
  for (let i = 0; i < text.length; i++) {
    if (!mask[i]) continue;
    const c = text[i];
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (c === "," && depth === 0) {
      out.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  const last = text.slice(start).trim();
  if (last || out.length) out.push(last);
  return out;
}

const quoted = (s: string): string | undefined => (/^&?"[^"]*"$/.test(s) || /^&?'[^']*'$/.test(s) ? s.replace(/^&?["']|["']$/g, "") : undefined);

const TWEEN_PROPERTY = /^\$Tween\s*\.\s*interpolate_property\s*\(/;
const TWEEN_START = /^\$Tween\s*\.\s*start\s*\(\s*\)$/;

/** Only a complete statement: a return value, another call on the same line or a missing argument needs a hand rewrite. */
function tweenProperty(statement: LogicalLine, continuation: string): string | undefined {
  const { code, text } = statement;
  const head = TWEEN_PROPERTY.exec(code);
  if (!head || !code.endsWith(")") || closeParen(text, head[0].length - 1, codeMask(text, {})) !== text.length - 1) return undefined;
  const args = splitArgs(text.slice(head[0].length, -1));
  if (args.at(-1) === "") args.pop(); // trailing comma
  if (args.length < 5 || args.length > 8 || args.includes("")) return undefined;
  const [target, property, initial, final, duration, trans, ease, delay] = args;
  // null asked Godot 3 to use the property's current value, already the default in Godot 4.
  let chain = initial === "null" ? "" : `.from(${initial})`;
  if (trans) chain += `.set_trans(${trans})`;
  if (ease) chain += `.set_ease(${ease})`;
  if (delay) chain += `.set_delay(${delay})`;
  const wrap = statement.line !== statement.endLine && chain ? continuation : "";
  return `tween_property(${target}, ${property}, ${final}, ${duration})${wrap}${chain}`;
}

/** Only consecutive tracks at the same indentation ending with a bare start(). */
function tweenTracks(statements: LogicalLine[], first: number, lines: string[], continuation: string): string[] | undefined {
  const begin = statements[first]!;
  const tracks: string[] = [];
  for (let i = first; i < statements.length; i++) {
    const call = statements[i]!;
    if (call.indent !== begin.indent) return undefined;
    if (TWEEN_START.test(call.code)) {
      // Never fold away a comment, or change the contents of a multi-line string.
      const span = lines.slice(begin.line - 1, call.endLine);
      if (span.some((s) => lineParts(s).comment < s.length || /"""|'''/.test(s))) return undefined;
      return tracks;
    }
    const track = tweenProperty(call, continuation);
    if (!track) return undefined;
    tracks.push(track);
  }
  return undefined;
}

/** `a * b` keeps its meaning around another operator: a plain name, number or call stays as it is, the rest gets parentheses. */
const operand = (s: string): string => (/^[\w.]+(?:\([^()]*\))?$/.test(s) ? s : `(${s})`);

/**
 * MOVED entries whose Godot 4 form is not a plain member, so movedMembers() cannot write it: the Godot 4 call,
 * with $ where the arguments of the Godot 3 call go.
 */
const MOVED_CALLS: Record<string, string> = {
  "OS.get_system_time_msecs": "int(Time.get_unix_time_from_system() * 1000)",
  // OS.get_unix_time() returned an int in Godot 3; Time.get_unix_time_from_system() returns a float.
  "OS.get_unix_time": "int(Time.get_unix_time_from_system())",
  "OS.set_window_title": "DisplayServer.window_set_title($)",
};

const RIGID_MODE_TODO =
  "RigidBody.mode is gone in Godot 4: use freeze = true with freeze_mode = FREEZE_MODE_STATIC (or FREEZE_MODE_KINEMATIC), freeze = false for a body that simulates, and lock_rotation = true for MODE_CHARACTER";

/** Lines that use the body's mode. A local hides the bare name only in its block, never self.mode or set_mode(). */
function rigidModeLines(source: string): Set<number> {
  const uses = new Set<number>();
  if (!/\b(?:mode|[sg]et_mode)\b/.test(source)) return uses;
  const { innerClasses, logicalLines } = outlineScript(source);
  const otherClasses = innerClasses.filter((c) => !/^RigidBody(?:[23]D)?$/.test(c.extends ?? ""));
  let localIndent = Infinity;
  for (const { code, indent, line, endLine } of logicalLines) {
    if (indent < localIndent) localIndent = Infinity;
    if (!code.includes("mode") || otherClasses.some((c) => line >= c.line && line <= c.endLine)) continue;
    const { rest } = splitAnnotations(code);
    if (/^signal\b/.test(rest)) continue;
    // Godot 3 RPC keywords can come before func. Read the parameter list even on those declarations.
    const fn = /\bfunc\s*(?:\w+\s*)?\(/.exec(rest);
    const open = fn ? fn.index + fn[0].length - 1 : -1;
    const param = open >= 0 && parseParams(rest.slice(open + 1, matchingParen(rest, open))).some((p) => p.name === "mode");
    // Parameters, loop variables and pattern bindings belong to the indented body, a local to the rest of this block.
    if (param || /^for\s+mode\b/.test(rest) || (rest.endsWith(":") && /\bvar\s+mode\b/.test(rest))) {
      localIndent = Math.min(localIndent, indent + 1);
    } else if (/^(?:var|const)\s+mode\b/.test(rest)) localIndent = Math.min(localIndent, indent);
    const access = rest.replace(/\.\s+/g, ".");
    const explicit = /(?<![\w.$])(?:self\s*\.mode\b|(?:self\s*\.)?[sg]et_mode\s*\()/.test(access);
    if (explicit || (localIndent === Infinity && /(?<![\w.$])mode\b/.test(access))) {
      for (let i = line; i <= endLine; i++) uses.add(i);
    }
  }
  return uses;
}

/** What one script declares, for the migration of the scripts that extend or call it. */
export interface GDScriptFacts {
  /** What it extends: a res:// script path, or a class name (an engine class or a project class_name). */
  base?: { path: string } | { name: string };
  className?: string;
  /** Functions (also of its inner classes). */
  funcs: Set<string>;
  /** The static ones among them: called on the class, not on a value. */
  statics: Set<string>;
  /** Variables and constants of the script itself. */
  members: Set<string>;
  signals: Set<string>;
  /** Enums and inner classes: names that can stand as a type. */
  types: Set<string>;
}

/** What the GDScript migration of one file must know of the rest of the project. */
export interface GDScriptMigrationContext {
  /** Every script by res:// path. */
  scripts: Map<string, GDScriptFacts>;
  /** class_name -> res:// path. */
  classes: Map<string, string>;
  /** Functions that are not static, variables and constants, and signals declared anywhere in the project. */
  funcs: Set<string>;
  members: Set<string>;
  signals: Set<string>;
}

/** A path in `extends "..."` as a res:// path: relative paths are relative to the script's folder, as in Godot. */
function scriptPath(path: string, res: string | undefined): string | undefined {
  if (path.startsWith("res://")) return `res://${posix.normalize(path.slice("res://".length)).replace(/^\/+/, "")}`;
  if (!res?.startsWith("res://")) return undefined;
  return `res://${posix.normalize(posix.join(posix.dirname(res.slice("res://".length)), path))}`;
}

/** What a script declares, read from its text (res is its res:// path, for a relative `extends "..."`). */
export function gdscriptFacts(source: string, res?: string): GDScriptFacts {
  const names = (re: RegExp) => new Set([...source.matchAll(re)].map((m) => m[1] as string));
  const ext = /^\s*(?:class_name\s+\w+\s+)?extends\s+(?:"([^"]+)"|'([^']+)'|([A-Za-z_][\w.]*))/m.exec(source);
  const path = ext?.[1] ?? ext?.[2];
  const resolved = path !== undefined ? scriptPath(path, res) : undefined;
  const base = path !== undefined ? { path: resolved ?? `?${path}` } : ext?.[3] !== undefined ? { name: ext[3] } : undefined;
  const className = /^class_name\s+(\w+)/m.exec(source)?.[1];
  return {
    ...(base ? { base } : {}),
    ...(className ? { className } : {}),
    funcs: names(/^\s*(?:static\s+)?func\s+(\w+)/gm),
    statics: names(/^\s*static\s+func\s+(\w+)/gm),
    // A variable or constant of the script itself (not indented), after its keywords and annotations.
    members: names(/^(?=\S)(?:[^#"'\n]*?\s)?(?:var|const)\s+(\w+)/gm),
    signals: names(/^\s*signal\s+(\w+)/gm),
    types: names(/^\s*(?:enum|class)\s+(\w+)/gm),
  };
}

/** What the scripts of a project declare (see gdscriptFacts). */
export function gdscriptMigrationContext(scripts: Iterable<{ res: string; source: string }>): GDScriptMigrationContext {
  const ctx: GDScriptMigrationContext = { scripts: new Map(), classes: new Map(), funcs: new Set(), members: new Set(), signals: new Set() };
  for (const { res, source } of scripts) {
    const facts = gdscriptFacts(source, res);
    ctx.scripts.set(res, facts);
    if (facts.className) ctx.classes.set(facts.className, res);
    for (const f of facts.funcs) if (!facts.statics.has(f)) ctx.funcs.add(f);
    for (const m of facts.members) ctx.members.add(m);
    for (const s of facts.signals) ctx.signals.add(s);
  }
  return ctx;
}

/** The Godot 4 API names the migration checks against, by kind; built once per loaded API. */
interface ApiNames {
  methods: Set<string>;
  /** Properties, constants and signals. */
  members: Set<string>;
  /** Signal name -> the classes that declare it. */
  signals: Map<string, string[]>;
}
const API_NAMES = new WeakMap<GodotApi, ApiNames>();
function apiNames(api: GodotApi): ApiNames {
  let names = API_NAMES.get(api);
  if (names) return names;
  names = { methods: new Set(), members: new Set(), signals: new Map() };
  for (const cls of api.classes.values()) {
    for (const item of cls.methods ?? []) names.methods.add(item.name);
    for (const list of [cls.members, cls.signals, cls.constants]) for (const item of list ?? []) names.members.add(item.name);
    for (const s of cls.signals ?? []) names.signals.set(s.name, [...(names.signals.get(s.name) ?? []), cls.name]);
  }
  API_NAMES.set(api, names);
  return names;
}

/** True when `before` ends where a node path continues: `$A/` or `$A/B/` (a path), or a lone `%` (a unique node name). */
function inNodePath(before: string): boolean {
  // Identifiers can hold any Unicode letter or digit ($Café/Color.red), which `\w` does not match.
  if (before.endsWith("/")) return /(?:^|[^\p{L}\p{N}_)\]"'])[$%][\p{L}\p{N}_.%]*(?:\/[\p{L}\p{N}_.%]*)*\/$/u.test(before);
  if (!before.endsWith("%")) return false;
  const operand = before.slice(0, -1).trimEnd();
  return !/(?:[\p{L}\p{N}_)\]}"']$)/u.test(operand) || /(?<![\p{L}\p{N}_.$])(?:return|if|elif|while|and|or|not|in|await|else|match)$/u.test(operand);
}

const COLOUR_CONSTANTS = new WeakMap<GodotApi, Map<string, string>>();
/**
 * The named colours of Godot 3 by their Godot 4 constant, read from the bundled class reference (`Color` constants):
 * Godot 3 wrote the name in lower case without the underscores (DARK_RED was `darkred`, ALICE_BLUE was `aliceblue`).
 * Source: the "Constants" of Color in the Godot 4.7 class reference (doc/classes/Color.xml), which lists the named
 * colours of the CSS and X11 set.
 */
function colourConstants(api: GodotApi): Map<string, string> {
  let map = COLOUR_CONSTANTS.get(api);
  if (map) return map;
  map = new Map();
  for (const c of api.getClass("Color")?.constants ?? []) {
    if (/^[A-Z][A-Z0-9_]*$/.test(c.name)) map.set(c.name.toLowerCase().replaceAll("_", ""), c.name);
  }
  COLOUR_CONSTANTS.set(api, map);
  return map;
}

export interface MigrateScriptOptions {
  /** What the rest of the project declares: its class_names, the scripts this one extends, their members. */
  context?: GDScriptMigrationContext;
  /** The script's own res:// path (for a relative `extends "..."`). */
  res?: string;
  /**
   * The project is still a Godot 3 project (its project.godot has config_version 4): its scripts are Godot 3 code, so a
   * TO DO that only holds for Godot 3 code is given even where nothing else in the script is Godot 3 any more.
   */
  godot3Project?: boolean;
}

class Migrator {
  private readonly changes: Change[] = [];
  private readonly left: Leftover[] = [];
  /** TO DOs that only hold for Godot 3 code: kept when the script has other Godot 3 code (a change or another TO DO). */
  private readonly maybe: Leftover[] = [];
  private readonly notes: string[] = [];
  /** Lines added above the first line: script annotations (@tool, @icon), which Godot 4 wants before extends and class_name. */
  private readonly header: string[] = [];
  /** Changes that moved a whole line into the header, by their line there (0-based). */
  private readonly moved = new Map<Change, number>();
  private line = 0;
  private index = 0;
  private lines: string[] = [];
  /** The line goes on from the line before (an open bracket, or a line that ends with `\`). */
  private continuation = false;
  /** The code the line before ends with (without a `\`): where it ends tells whether a `.f()` here starts an expression. */
  private before = "";
  /** An extends or class_name line came before this one. */
  private headerSeen = false;
  private readonly names: ApiNames;
  private readonly ctx: GDScriptMigrationContext | undefined;
  private readonly godot3Project: boolean;
  /** Functions of this script and the project scripts it extends. */
  private readonly defined: Set<string>;
  /** The ones of them that are not static: what a call on a value of this class can reach. */
  private readonly methods: Set<string>;
  /** Variables and constants of this script and the project scripts it extends. */
  private readonly members: Set<string>;
  /** Signals of this script and the project scripts it extends. */
  private readonly signals: Set<string>;
  /** Names that stand as a type here: this script's enums, inner classes and class_name, the project's class_names. */
  private readonly types: Set<string>;
  /** This script's class names and the project's: a Godot 3 class name that is also one of these is not renamed. */
  private readonly classNames: Set<string>;
  /** The engine class the script ends up extending (through the project scripts it extends); undefined when unknown. */
  private readonly engineBase: string | undefined;
  private readonly isCanvasItem: boolean;
  /** The script extends something the migration cannot follow to an engine class (a path or a name it does not know). */
  private readonly baseUnknown: boolean;
  /** Lines that refer to the Godot 3 RigidBody property, if the script inherits it. */
  private rigidMode?: Set<number>;
  /** One level of indentation in this script. */
  private readonly indentUnit: string;
  /** Variables this script declares with a type (`var agent: NavigationAgent2D`), by name. */
  private readonly typedVars: Map<string, string>;
  /** Variables this script declares with get_tree() as their value (`var tree = get_tree()`). */
  private readonly treeVars: Set<string>;
  /** A space state can have the same local name in functions that query different worlds. */
  private readonly rayScript?: ScriptOutline;

  constructor(
    private readonly api: GodotApi,
    source: string,
    options: MigrateScriptOptions = {},
  ) {
    this.names = apiNames(api);
    this.ctx = options.context;
    this.godot3Project = options.godot3Project === true;
    const own = gdscriptFacts(source, options.res);
    this.defined = new Set(own.funcs);
    this.methods = new Set([...own.funcs].filter((f) => !own.statics.has(f)));
    this.members = new Set(own.members);
    this.signals = new Set(own.signals);
    this.types = new Set([...own.types, ...(own.className ? [own.className] : []), ...(this.ctx?.classes.keys() ?? [])]);
    this.classNames = new Set([...[...source.matchAll(/^class(?:_name)?\s+(\w+)/gm)].map((m) => m[1] as string), ...(this.ctx?.classes.keys() ?? [])]);
    // Follow `extends` through the project's scripts to the engine class, collecting what they declare on the way.
    let engineBase: string | undefined;
    let base = own.base;
    const seen = new Set<string>();
    for (let depth = 0; depth < 64; depth++) {
      if (!base) {
        // No extends: Reference in Godot 3, RefCounted in Godot 4.
        engineBase = "RefCounted";
        break;
      }
      const head = "name" in base ? (base.name.split(".")[0] as string) : undefined;
      const path = "path" in base ? base.path : this.ctx?.classes.get(head as string);
      if (path === undefined) {
        // Not a project class: an engine class (by its Godot 3 or Godot 4 name), or a name migrate does not know.
        const renamed = this.api.renamedClass(head as string)?.to ?? (head as string);
        engineBase = this.api.classes.has(renamed) ? renamed : undefined;
        break;
      }
      // A path that is not a project script (or a loop): the base is unknown.
      const facts = seen.has(path) ? undefined : this.ctx?.scripts.get(path);
      if (!facts) break;
      seen.add(path);
      for (const f of facts.funcs) this.defined.add(f);
      for (const f of facts.funcs) if (!facts.statics.has(f)) this.methods.add(f);
      for (const m of facts.members) this.members.add(m);
      for (const s of facts.signals) this.signals.add(s);
      for (const t of facts.types) this.types.add(t);
      base = facts.base;
    }
    this.engineBase = engineBase;
    this.baseUnknown = engineBase === undefined;
    this.isCanvasItem = engineBase !== undefined && this.api.inheritsFrom(engineBase, "CanvasItem");
    if (source.includes("intersect_ray")) this.rayScript = outlineScript(source);
    this.typedVars = new Map([...source.matchAll(/^[ \t]*(?:[^#"'\n]*?[ \t])?var\s+(\w+)\s*:\s*([A-Za-z_]\w*)\b(?!\s*\.)/gm)].map((m) => [m[1] as string, m[2] as string]));
    this.treeVars = new Set([...source.matchAll(/^\s*(?:@?onready\s+)?var\s+(\w+)\s*(?::\s*SceneTree\s*)?:?=\s*get_tree\s*\(\s*\)\s*(?:#.*)?$/gm)].map((m) => m[1] as string));
    // Comment lines are left out: a comment can be indented by anything.
    const indents = [...source.matchAll(/^([ \t]+)[^\s#]/gm)].map((m) => m[1] as string);
    this.indentUnit = indents.some((i) => i.startsWith("\t")) || indents.length === 0 ? "\t" : " ".repeat(Math.min(...indents.map((i) => i.length)));
  }

  /**
   * Godot 3 queued tracks until start(). Only replace a whole run of statements, never the tail of a mixed
   * batch. Do this before the line rules so they see the new line numbers and can still migrate the arguments.
   */
  private tweenNodes(source: string, keep: Set<number>): string {
    const statements = logicalLines(source);
    const lines = source.split("\n");
    const newline = source.includes("\r\n") ? "\r\n" : "\n";
    const used = new Set(statements.flatMap((s) => s.code.match(/\btween\d*\b/g) ?? []));
    const shadowed =
      this.types.has("Tween") || this.defined.has("create_tween") || this.members.has("create_tween") ||
      this.methods.has("interpolate_property") || this.ctx?.funcs.has("interpolate_property");
    const out: string[] = [];
    let cursor = 0;
    let pending = false;
    let number = 1;
    for (let i = 0; i < statements.length; i++) {
      const statement = statements[i]!;
      const { code, line, endLine } = statement;
      if (/^(?:\w+\s+)?func\b/.test(code)) pending = false;
      if (!code.includes("$Tween")) continue;
      const member = /\$Tween\s*\.\s*(\w+)/.exec(code)?.[1] ?? "";
      const queue = /^(?:interpolate_(?:property|method|callback|deferred_callback)|(?:follow|targeting)_(?:property|method))$/.test(member);
      const wait = /\byield\s*\(\s*\$Tween\s*[,)]/.test(code);
      const signal =
        /^tween_(?:all_completed|completed|started|step)$/.test(member) ||
        (/^(?:connect|disconnect|is_connected)$/.test(member) && /["']tween_(?:all_completed|completed|started|step)["']/.test(statement.text));
      if (!queue && !wait && !signal && !/^(?:start|stop_all|remove_all)$/.test(member)) continue;
      out.push(...lines.slice(cursor, line - 1));
      this.line = out.length + 1;
      const indent = /^[ \t]*/.exec(lines[line - 1]!)![0];
      if (TWEEN_PROPERTY.test(code) && !pending && !shadowed) {
        const tracks = tweenTracks(statements, i, lines, ` \\${newline}${indent}${this.indentUnit.repeat(2)}`);
        if (tracks) {
          let name = "tween";
          while (used.has(name) || this.members.has(name)) name = `tween${++number}`;
          used.add(name);
          const create = `var ${name} = create_tween()${tracks.length > 1 ? ".set_parallel()" : ""}`;
          const calls = tracks.map((track) => `${name}.${track}`);
          const group = statements.slice(i, i + tracks.length + 1);
          this.note("tween", group.map((s) => s.text).join("; "), [create, ...calls].join("; ").replace(/ \\\r?\n\s*/g, ""));
          i += tracks.length;
          cursor = statements[i]!.endLine;
          const cr = lines[cursor - 1]!.endsWith("\r") ? "\r" : "";
          const replacement = [create, ...calls].map((s) => indent + s).join(newline) + cr;
          out.push(...replacement.split("\n"));
          continue;
        }
      }
      // Leave the statement intact, especially yield and connect: the ordinary signal rules would still refer to
      // a node that no longer exists.
      if (wait) this.todo("yield on $Tween needs a reference to the new Tween. Use var tween = create_tween() and await tween.finished for the whole animation");
      else if (member === "interpolate_method") this.todo("$Tween.interpolate_method() becomes create_tween().tween_method(object.method, initial, final, duration)");
      else if (member === "stop_all" || member === "remove_all") this.todo(`$Tween.${member}() needs the Tween returned by create_tween(). Use tween.kill() to cancel it`);
      else if (signal) this.todo("Replace $Tween.tween_all_completed with tween.finished on the Tween returned by create_tween() (tween.finished.connect(callback)). Check individual tracks by hand");
      else if (member.includes("callback")) this.todo("Use create_tween().tween_callback(object.method).set_delay(delay) for a delayed callback");
      else if (member === "start") this.todo("$Tween.start() has no separate step in Godot 4. A Tween made with create_tween() starts automatically");
      else this.todo("Godot 4 has no Tween node. Replace the whole group through $Tween.start() with var tween = create_tween() and tween.tween_property(object, property, final, duration).from(initial). Use set_parallel() for simultaneous tracks");
      if (queue) pending = true;
      if (TWEEN_START.test(code)) pending = false;
      for (let k = line; k <= endLine; k++) keep.add(this.line + k - line);
      out.push(...lines.slice(line - 1, endLine));
      cursor = endLine;
    }
    return out.concat(lines.slice(cursor)).join("\n");
  }

  migrate(source: string): ScriptMigration {
    const keep = new Set<number>();
    if (source.includes("$Tween")) source = this.tweenNodes(source, keep);
    const engineBase = this.engineBase;
    const isRigidBody = engineBase !== undefined && (this.api.inheritsFrom(engineBase, "RigidBody2D") || this.api.inheritsFrom(engineBase, "RigidBody3D"));
    if (isRigidBody && !this.members.has("mode") && !this.defined.has("set_mode") && !/^(?:export\b.*|onready\s+|@\w+.*)?\b(?:var|const)\s+mode\b/m.test(source)) {
      this.rigidMode = rigidModeLines(source);
    }
    const state: { triple?: string } = {};
    let depth = 0;
    let backslash = false;
    let ends = "";
    this.lines = source.split("\n");
    const out = this.lines.map((line, index) => {
      this.line = index + 1;
      this.index = index;
      const before = { ...state };
      const mask = codeMask(line, state);
      // Leave multi-line strings and Tween statements that need a hand rewrite intact.
      if (before.triple || keep.has(this.line)) return line;
      this.continuation = depth > 0 || backslash;
      this.before = ends;
      const migrated = this.migrateLine(line);
      // Where the next line starts: inside brackets that are still open, or after a `\`; and what this line ends with
      // (a string literal counts: `("text"` + `.format(...)` is the string's method).
      for (let i = 0; i < line.length; i++) {
        if (!mask[i]) continue;
        const c = line[i] as string;
        if (c === "(" || c === "[" || c === "{") depth++;
        else if (c === ")" || c === "]" || c === "}") depth = Math.max(0, depth - 1);
      }
      const text = line.slice(0, lineParts(line).comment).trimEnd();
      if (text.trim()) {
        backslash = text.endsWith("\\") && mask[text.length - 1] === true;
        ends = (backslash ? text.slice(0, -1) : text).trimEnd();
      } else backslash = false;
      if (!this.continuation && /^(?:extends|class_name)\b/.test(line)) this.headerSeen = true;
      return migrated;
    });
    // Line numbers of the migrated code, which --write puts on disk and the C# trial build reports in: the script
    // annotations moved above line 1, and the lines super() and freeze add below theirs, push the lines after them down.
    const lineOf: number[] = [];
    let shift = this.header.length;
    for (const [i, text] of out.entries()) {
      lineOf[i + 1] = i + 1 + shift;
      shift += text.split("\n").length - 1;
    }
    if (this.header.length > 0) out[0] = [...this.header, out[0]].join("\n");
    // A TO DO that only holds for Godot 3 code: the script has other Godot 3 code, or its project is still Godot 3's.
    if (this.godot3Project || this.changes.length > 0 || this.left.length > 0) for (const l of this.maybe) this.left.push(l);
    for (const item of [...this.changes, ...this.left]) item.line = lineOf[item.line] ?? item.line;
    for (const [change, at] of this.moved) change.line = at + 1;
    if (this.changes.some((c) => c.rule === "tween")) this.changes.sort((a, b) => a.line - b.line);
    this.left.sort((a, b) => a.line - b.line);
    return {
      code: out.join("\n"),
      changes: this.changes,
      left: this.left,
      ...(this.notes.length > 0 ? { notes: this.notes } : {}),
    };
  }

  private note(rule: string, from: string, to: string): void {
    if (from !== to) this.changes.push({ line: this.line, rule, from, to });
  }

  private todo(message: string): void {
    if (!this.left.some((l) => l.line === this.line && l.message === message)) this.left.push({ line: this.line, message });
  }

  /** A TO DO that only holds when the script is Godot 3 code: it has other Godot 3 code, or its project is Godot 3's. */
  private todoIfGodot3(message: string): void {
    if (!this.maybe.some((l) => l.line === this.line && l.message === message)) this.maybe.push({ line: this.line, message });
  }

  /** Replaces every match of `re` that starts in code; `fn` returns the replacement or undefined to keep the match. */
  private sub(line: string, re: RegExp, rule: string, fn: (m: RegExpExecArray, mask: boolean[]) => string | undefined): string {
    let from = 0;
    for (;;) {
      const mask = codeMask(line, {});
      re.lastIndex = from;
      const m = re.exec(line);
      if (!m) return line;
      if (!mask[m.index]) {
        from = m.index + Math.max(1, m[0].length);
        continue;
      }
      const to = fn(m, mask);
      if (to === undefined) {
        from = m.index + Math.max(1, m[0].length);
        continue;
      }
      this.note(rule, m[0], to);
      line = line.slice(0, m.index) + to + line.slice(m.index + m[0].length);
      from = m.index + to.length;
    }
  }

  /** A receiver that is a class of this project (a static call): its class_name, or one of this script's own classes, not shadowed by a variable or constant of that name. */
  private projectClass(receiver: string): boolean {
    return this.types.has(receiver) && !this.members.has(receiver);
  }

  /**
   * A receiver that is never a project object: the tree, the viewport, the window, an engine class or singleton, or a
   * variable this script declares with an engine type.
   */
  private engineReceiver(receiver: string): boolean {
    if (/(?:^|\.)get_(?:tree|viewport|window|world|world_2d|world_3d)\s*\(\s*\)$/.test(receiver)) return true;
    const engine = (name: string) => !this.types.has(name) && (this.api.classes.has(name) || this.api.renamedClass(name) !== undefined);
    const typed = this.typedVars.get(receiver.replace(/^self\./, ""));
    if (typed !== undefined) return engine(typed);
    return !this.projectClass(receiver) && !this.members.has(receiver) && engine(receiver);
  }

  /** The functions of a project class (with the project scripts it extends), or of this script for its own class names. */
  private classFuncs(name: string): Set<string> {
    const path = this.ctx?.classes.get(name);
    if (path === undefined || !this.ctx) return this.defined;
    const out = new Set<string>();
    let facts = this.ctx.scripts.get(path);
    for (let depth = 0; facts && depth < 64; depth++) {
      for (const f of facts.funcs) out.add(f);
      const base = facts.base;
      const next: string | undefined = base === undefined ? undefined : "path" in base ? base.path : this.ctx.classes.get(base.name);
      facts = next === undefined ? undefined : this.ctx.scripts.get(next);
    }
    return out;
  }

  /**
   * Whether `name`, a Godot 3 engine name that Godot 4 renamed, is the project's own on this receiver, so it is not
   * renamed: on the script itself (no receiver, self or super) when this script or a project script it extends
   * declares it, on a project class (a static member) when the project declares it, and on another value when the
   * project declares the name too, which gets a TO DO because it can be either. The tree, the viewport and engine
   * classes are Godot's.
   */
  private projectsOwn(name: string, receiver: string, own: Set<string>, ownOnValue: Set<string>, project: Set<string> | undefined, what: string): boolean {
    if (receiver === "" || receiver === "self" || receiver === "super") return own.has(name);
    if (this.engineReceiver(receiver)) return false;
    if (this.projectClass(receiver)) return own.has(name) || project?.has(name) === true || this.classFuncs(receiver).has(name);
    if (!ownOnValue.has(name) && project?.has(name) !== true) return false;
    this.todo(`${receiver}.${name}: ${what}, but this project declares a ${name} of its own: check which one this is, and rename it by hand if it is Godot's`);
    return true;
  }

  private migrateLine(line: string): string {
    const api = this.api;
    const r = api.data.renames;

    // Statements: not on a line that goes on from the one before (`.set_ease(...)` of a chained call is not super).
    if (!this.continuation) {
      // Godot 4 refuses a script annotation after extends or class_name: there it goes to the top of the script.
      const tool = /^(\s*)tool(?=\s*(?:#.*)?$)/.exec(line);
      if (tool && (!this.headerSeen || tool[1] !== "")) line = this.sub(line, /^(\s*)tool(?=\s*(?:#.*)?$)/g, "annotation", (m) => `${m[1]}@tool`);
      else if (tool) {
        this.header.push("@tool");
        this.note("annotation", "tool", "@tool (moved to the top of the script, before extends and class_name)");
        this.moved.set(this.changes[this.changes.length - 1]!, this.header.length - 1);
        line = line.slice(tool[0].length).trimStart();
      }
      // class_name Enemy, "res://icon.svg": the icon is the @icon annotation, at the top of the script.
      const icon = /^class_name(\s+\w+)\s*,\s*("[^"]*"|'[^']*')/.exec(line);
      if (icon && codeMask(line, {})[0]) {
        this.header.push(`@icon(${icon[2]})`);
        this.note("annotation", icon[0], `@icon(${icon[2]}) (at the top of the script); class_name${icon[1]}`);
        line = `class_name${icon[1]}${line.slice(icon[0].length)}`;
      }
      line = this.initChain(line);
      line = this.sub(line, /^(\s*)onready\s+var\b/g, "annotation", (m) => `${m[1]}@onready var`);
      line = this.sub(line, /^(\s*)export\s*\(([^)]*)\)\s*var\s+(\w+)(\s*:\s*[\w[\]]+)?(\s*:=)?/g, "annotation", (m) =>
        this.exportHint(m[1] as string, m[2] as string, m[3] as string, m[4], m[5], m.input.slice(m.index + m[0].length)),
      );
      line = this.sub(line, /^(\s*)export\s+var\b/g, "annotation", (m) => `${m[1]}@export var`);
      // @rpc is for functions only; a network variable (set with rset) gets a TO DO in leftovers().
      line = this.sub(line, /^(\s*)remotesync\s+func\b/g, "annotation", (m) => `${m[1]}@rpc("any_peer", "call_local") func`);
      line = this.sub(line, /^(\s*)remote\s+func\b/g, "annotation", (m) => `${m[1]}@rpc("any_peer") func`);
      line = this.sub(line, /^(\s*)puppetsync\s+func\b/g, "annotation", (m) => `${m[1]}@rpc("call_local") func`);
      line = this.sub(line, /^(\s*)puppet\s+func\b/g, "annotation", (m) => `${m[1]}@rpc func`);
      line = this.sub(line, /^(\s*)sync\s+func\b/g, "annotation", (m) => `${m[1]}@rpc("any_peer", "call_local") func`);
      line = this.sub(line, /^(\s*)slave\s+func\b/g, "annotation", (m) => `${m[1]}@rpc func`);
    }
    // `.f()` at the start of a statement is a call of the base class; on a line that goes on from the one before only
    // where an expression starts (after `[`, `(`, `,` or an operator), not in a chain `a.b() \` + `.c()`.
    if (!this.continuation || /(?:[[({,=+\-*/%<>!&|^~:]|(?<![\w.$])(?:return|if|elif|while|and|or|not|in|await|else))$/.test(this.before)) {
      line = this.sub(line, /^(\s*)\.(\w+)\s*\(/g, "super", (m) => `${m[1]}super.${m[2]}(`);
    }
    // `.f()` where an expression starts (return .f(), var x = .f(), if .f():) is a call of the base class too.
    line = this.sub(line, /\.([A-Za-z_]\w*)\s*\(/g, "super", (m, mask) => {
      let j = m.index - 1;
      while (j >= 0 && /\s/.test(m.input[j] as string)) j--;
      if (j < 0 || !mask[j]) return undefined;
      const before = m.input.slice(0, j + 1);
      if (/[=(,[{+\-*/%<>!&|^~:]$/.test(before) || /(?<![\w.$])(?:return|if|elif|while|and|or|not|in|await|else)$/.test(before)) return `super.${m[1]}(`;
      return undefined;
    });
    // PackedScene.instance() is instantiate(); a script's own instance() (a singleton, a pool) stays, and so does one
    // on a value that can be the project's when the project declares an instance() (with a TO DO). load(...),
    // preload(...) and ResourceLoader.load(...) give the PackedScene.
    line = this.sub(line, /\.instance\s*\(/g, "rename", (m, mask) => {
      const receiver = receiverAt(m.input, m.index + 1, mask);
      if (receiver === "self" && this.defined.has("instance")) return undefined;
      if (this.projectClass(receiver) && this.classFuncs(receiver).has("instance")) return undefined;
      if (!/^(?:(?:pre)?load|ResourceLoader\s*\.\s*load)\s*\(/.test(receiver) && this.projectsOwn("instance", receiver, this.defined, this.methods, this.ctx?.funcs, "instance() of a PackedScene is instantiate() in Godot 4")) return undefined;
      return ".instantiate(";
    });

    line = this.sub(line, /\s*\bsetget\b(?:\s+([a-zA-Z0-9_]+))?(?:\s*,\s*([a-zA-Z0-9_]+))?/g, "property", (m) => {
      const setter = m[1];
      const getter = m[2];
      if (!setter && !getter) return undefined;
      const parts: string[] = [];
      if (setter) parts.push(`set = ${setter}`);
      if (getter) parts.push(`get = ${getter}`);
      const noteMsg = "setters in Godot 4 run on assignment inside the script (in Godot 3 they required self.)";
      if (!this.notes.includes(noteMsg)) this.notes.push(noteMsg);
      return `: ${parts.join(", ")}`;
    });

    line = this.treeMultiplayer(line);
    line = this.calls(line);
    line = this.jsonParseResult(line);

    // Members that moved to another class: OS.get_ticks_msec() is Time.get_ticks_msec().
    line = this.movedMembers(line);

    line = this.movedCalls(line);

    // Renamed classes and built-in types, only when the Godot 3 name does not exist in Godot 4 or this project.
    line = this.sub(line, /(?<![$/%.\w])[A-Z]\w*\b/g, "class", (m) => {
      if (m[0] === "Directory" && /^\s*\.\s*new\s*\(/.test(m.input.slice(m.index + m[0].length))) return undefined;
      const to = r.classes?.[m[0]] ?? r.builtinTypes?.[m[0]];
      return to && !api.classes.has(m[0]) && !this.classNames.has(m[0]) ? to : undefined;
    });
    // Renamed functions and methods: deg2rad() is deg_to_rad(), items.empty() is items.is_empty(). Only where Godot 4
    // has no method of the Godot 3 name, and the name is not the project's own.
    line = this.sub(line, /\b([a-z_]\w*)(?=\s*\()/g, "rename", (m, mask) => {
      const name = m[1] as string;
      const to = functionRename(r, name) ?? (Object.hasOwn(EXTRA_FUNCTIONS, name) ? EXTRA_FUNCTIONS[name] : undefined);
      if (!to || this.names.methods.has(name) || CALL_REWRITES.has(name)) return undefined;
      return this.projectsOwn(name, receiverAt(m.input, m.index, mask), this.defined, this.methods, this.ctx?.funcs, `${name}() is ${to}() in Godot 4`) ? undefined : to;
    });
    // Named colours: Godot 3 wrote them in lower case (Color.darkred), Godot 4 as constants (Color.DARK_RED). `Color.`
    // always names the class, so no receiver check is needed. After `/` or `%` it is still a node path ($A/Color,
    // %Color) unless the character is a binary operator ("%s" % Color.red, c / Color.white).
    line = this.sub(line, /(?<![\w.$])(?<!\.[ \t]*)Color[ \t]*\.[ \t]*([a-z]\w*)\b(?!\s*\()/g, "rename", (m) => {
      // At the start of a line that goes on from the one before, what comes before is the end of that line:
      // `other.` + `Color.red` is a member of `other`, `$A/` + `Color.red` a node path.
      const head = m.input.slice(0, m.index);
      const prefix = this.continuation && head.trim() === "" ? this.before : head;
      if (this.classNames.has("Color") || prefix.endsWith(".") || inNodePath(prefix)) return undefined;
      const to = colourConstants(api).get(m[1] as string);
      return to && api.member("Color", m[1] as string).length === 0 ? `Color.${to}` : undefined;
    });
    // Renamed properties: only where Godot 4 has no property, constant or signal of the Godot 3 name, and it is not
    // the project's own.
    line = this.sub(line, /(?<=\.)([a-z_]\w*)\b(?!\s*\()/g, "rename", (m, mask) => {
      const name = m[1] as string;
      const to = propertyRename(r, name);
      if (!to || this.names.members.has(name)) return undefined;
      return this.projectsOwn(name, receiverAt(m.input, m.index, mask), this.members, this.members, this.ctx?.members, `.${name} is .${to} on Godot's classes in Godot 4`) ? undefined : to;
    });
    const rigid = this.rigidBodyMode(line);
    line = rigid.line;
    line = this.sub(line, /\b([A-Z][A-Z0-9_]{2,})\b/g, "rename", (m) => {
      const to = r.constants?.[m[1] as string];
      // On a line that still uses RigidBody.mode, MODE_STATIC must not become FREEZE_MODE_STATIC: `mode` takes neither.
      if (rigid.left && /^MODE_/.test(m[1] as string)) return undefined;
      return to && !this.names.members.has(m[1] as string) ? to : undefined;
    });

    this.leftovers(line);
    return line;
  }

  /**
   * `func _init(a).(b):` called the base class's _init with b: in Godot 4 that is `super(b)`, the first line of the
   * body. A body on the same line cannot get it first: a TO DO.
   */
  private initChain(line: string): string {
    const mask = codeMask(line, {});
    const head = /^(\s*)func\s+_init\s*\(/.exec(line);
    if (!head || !mask[head[1]!.length]) return line;
    const paramsClose = closeParen(line, head[0].length - 1, mask);
    if (paramsClose < 0) return line;
    const chain = /^\s*\.\s*\(/.exec(line.slice(paramsClose + 1));
    if (!chain) return line;
    const superOpen = paramsClose + chain[0].length;
    const superClose = closeParen(line, superOpen, mask);
    if (superClose < 0) return line;
    const args = line.slice(superOpen + 1, superClose);
    const rest = line.slice(superClose + 1);
    const end = /^(\s*(?:->\s*[\w.[\]]+\s*)?:)(\s*(?:#.*)?)$/.exec(rest);
    const from = line.slice(paramsClose + 1, superClose + 1);
    if (!end) {
      this.todo(`_init(...)${from.trim()}: the base class's _init is called with super(${args}) in Godot 4, as the first line of _init; move the body to its own lines and write it there`);
      return line;
    }
    // super() goes in at the indentation of the body: the first line below that holds code (a comment can be indented
    // by anything, and so can the lines inside brackets elsewhere in the script).
    let indent = `${head[1]}${this.indentUnit}`;
    for (let k = this.index + 1; k < this.lines.length; k++) {
      const next = this.lines[k] as string;
      if (!next.trim() || /^\s*#/.test(next)) continue;
      const lead = /^[ \t]*/.exec(next)![0];
      if (lead.length > head[1]!.length && lead.startsWith(head[1]!)) indent = lead;
      break;
    }
    const to = `${line.slice(0, paramsClose + 1)}${end[1]}${end[2]}\n${indent}super(${args})`;
    this.note("super", line.slice(head[1]!.length).trim(), to.trim().replace(/\n\s*/, "; "));
    return to;
  }

  /**
   * The networking members of Godot 3's SceneTree are on the MultiplayerAPI in Godot 4, which a node reaches as
   * `multiplayer`: get_tree().is_network_server() is multiplayer.is_server().
   */
  private treeMultiplayer(line: string): string {
    const tree = String.raw`\bget_tree\s*\(\s*\)\s*\.\s*`;
    line = this.sub(line, new RegExp(`${tree}(${Object.keys(TREE_NETWORK_CALLS).join("|")})\\s*\\(\\s*\\)`, "g"), "multiplayer", (m) => `multiplayer.${TREE_NETWORK_CALLS[m[1] as string]}`);
    // get_tree().set_network_peer(peer) as a statement is an assignment of the property; elsewhere the setter.
    const set = new RegExp(`^(\\s*)${tree}set_network_peer\\s*\\(`).exec(line);
    const setMask = codeMask(line, {});
    if (set && setMask[set[1]!.length]) {
      const open = set[0].length - 1;
      const close = closeParen(line, open, setMask);
      if (close >= 0 && /^\s*(?:#.*)?$/.test(line.slice(close + 1))) {
        const to = `${set[1]}multiplayer.multiplayer_peer = ${line.slice(open + 1, close).trim()}`;
        this.note("multiplayer", line.slice(set[1]!.length, close + 1), to.trim());
        line = to + line.slice(close + 1);
      }
    }
    line = this.sub(line, new RegExp(`${tree}set_network_peer\\s*\\(`, "g"), "multiplayer", () => "multiplayer.set_multiplayer_peer(");
    line = this.sub(line, new RegExp(`${tree}network_peer\\b(?!\\s*\\()`, "g"), "multiplayer", () => "multiplayer.multiplayer_peer");
    // Godot 3's MultiplayerAPI had network_peer too.
    line = this.sub(line, /(?<![\w$])multiplayer\s*\.\s*network_peer\b(?!\s*\()/g, "multiplayer", () => "multiplayer.multiplayer_peer");
    return line;
  }

  /**
   * RigidBody.mode became freeze and freeze_mode in Godot 4. A plain `mode = MODE_RIGID / MODE_STATIC / MODE_KINEMATIC`
   * statement is rewritten; every other use (set_mode(), a comparison, MODE_CHARACTER) gets a TO DO and is `left`.
   */
  private rigidBodyMode(line: string): { line: string; left: boolean } {
    const mask = codeMask(line, {});
    const code = [...line].map((c, i) => (mask[i] ? c : " ")).join("");
    const own = this.rigidMode?.has(this.line);
    // Keep the whole statement intact. Its first line already has the TO DO.
    if (own && this.continuation) return { line, left: true };
    const named = /(?:\.mode\b|\.[sg]et_mode\s*\().*\bRigidBody[23]D\.MODE_(?:RIGID|STATIC|KINEMATIC|CHARACTER)\b/.test(code);
    if (!own && !named) return { line, left: false };
    const m = /^(\s*)((?:[\w.]+\.)?)mode\s*=\s*((?:RigidBody[23]D\.)?)MODE_(RIGID|STATIC|KINEMATIC)(?=\s*$)/.exec(code);
    if (!m || !(m[2] === "" || m[2] === "self." ? own : m[3])) {
      this.todo(RIGID_MODE_TODO);
      return { line, left: true };
    }
    const start = `${m[1]}${m[2]}`;
    const to = m[4] === "RIGID" ? `${start}freeze = false` : `${start}freeze_mode = ${m[3]}FREEZE_MODE_${m[4]}${line.slice(m[0].length)}\n${start}freeze = true`;
    this.note("rename", m[0].trim(), to.trim().replace(/\n\s*/, "; "));
    return { line: m[4] === "RIGID" ? to + line.slice(m[0].length) : to, left: false };
  }

  /** Members that moved to another class (the MOVED table): the Godot 4 name replaces the old
   * one. A call keeps its arguments inside the Godot 4 call (OS.get_datetime(true) is
   * Time.get_datetime_dict_from_system(true)); a property whose Godot 4 form is a method with a
   * required parameter is left alone, so leftovers() explains it (#142). */
  private movedMembers(line: string): string {
    for (const [from, to] of Object.entries(MOVED)) {
      // MOVED_CALLS writes these around their arguments.
      if (!/^[\w.()]+$/.test(to) || from === "JSON.print" || Object.hasOwn(MOVED_CALLS, from)) continue;
      // DisplayServer.window_set_mode() and friends take an argument no property use can give
      // them: writing the method form would produce code that does not parse or lies.
      if (to.endsWith("()") && this.needsArgument(to)) continue;
      const [cls, name] = from.split(".") as [string, string];
      const re = new RegExp(`\\b${cls}\\.${name}\\b(\\s*\\(\\s*\\))?`, "g");
      let at = 0;
      for (;;) {
        const mask = codeMask(line, {});
        re.lastIndex = at;
        const m = re.exec(line);
        if (!m) break;
        if (!mask[m.index]) {
          at = m.index + Math.max(1, m[0].length);
          continue;
        }
        let toText = to;
        let end = m.index + m[0].length;
        if (to.endsWith("()")) {
          const open = line.indexOf("(", end);
          if (open >= end && /^\s*$/.test(line.slice(end, open))) {
            const close = closeParen(line, open, mask);
            if (close > open) {
              toText = `${to.slice(0, -2)}(${line.slice(open + 1, close)})`;
              end = close + 1;
            }
          }
        }
        this.note("moved", m[0], toText);
        line = line.slice(0, m.index) + toText + line.slice(end);
        at = m.index + toText.length;
      }
    }
    return line;
  }

  /** Calls of the MOVED table whose Godot 4 form is an expression (MOVED_CALLS): rewritten around their arguments. */
  private movedCalls(line: string): string {
    for (const [from, to] of Object.entries(MOVED_CALLS)) {
      const re = new RegExp(`\\b${from.replace(".", "\\.")}\\s*\\(`, "g");
      let at = 0;
      for (;;) {
        const mask = codeMask(line, {});
        re.lastIndex = at;
        const m = re.exec(line);
        if (!m) break;
        at = m.index + m[0].length;
        if (!mask[m.index]) continue;
        const open = at - 1;
        const close = closeParen(line, open, mask);
        if (close < 0) {
          // The call goes on over more lines: say what it becomes instead of guessing where it ends.
          this.todo(`${from}() is gone in Godot 4: use ${to.replaceAll("$", "...")}`);
          continue;
        }
        const toText = to.replaceAll("$", () => line.slice(open + 1, close));
        this.note("moved", line.slice(m.index, close + 1), toText);
        line = line.slice(0, m.index) + toText + line.slice(close + 1);
        at = m.index + toText.length;
      }
    }
    return line;
  }

  /** True when the Godot 4 member behind a `Class.method()` form has a parameter with no default. */
  private needsArgument(to: string): boolean {
    const [cls, name] = to.slice(0, -2).split(".");
    for (const e of this.api.member(cls as string, name as string)) {
      if (e.kind !== "method") continue;
      const params = (e.item as ApiMethod).params ?? [];
      if (params.some((p) => p.default === undefined)) return true;
    }
    return false;
  }

  /**
   * `export(hint) var name` as the Godot 4 annotation. `typed` is an explicit `: Type` after the name, `inferred` a
   * `:=` right after it, and `after` the rest of the line.
   */
  private exportHint(indent: string, hint: string, name: string, typed: string | undefined, inferred: string | undefined, after: string): string {
    const args = splitArgs(hint);
    const type = args[0] ?? "";
    const rest = args.slice(1);
    const renamed = this.api.data.renames.builtinTypes?.[type] ?? this.api.data.renames.classes?.[type] ?? type;
    // An engine type, or an enum or class this script or the project declares (NamedEnum, Other.Kind).
    const known =
      /^(int|float|bool|String|StringName|NodePath|Color|Vector2|Vector2i|Vector3|Vector3i|Vector4|Vector4i|Rect2|Transform2D|Transform3D|Array|Dictionary|PackedScene|Resource|Texture2D|AudioStream)$/.test(renamed) ||
      this.api.classes.has(renamed) ||
      this.types.has(renamed.split(".")[0] as string);
    // `var x: int := 5` does not parse: with `:=` the type is inferred, and no type is added.
    const suffix = typed ?? (known && !inferred ? `: ${renamed}` : "");
    const tail = inferred ?? "";
    const declared = (annotation: string) => `${indent}${annotation} var ${name}${suffix}${tail}`;
    if (rest.length === 0) {
      // A plain `@export var x` with no type and no value does not compile in Godot 4.
      if (!known && !typed && !inferred && !/^\s*=/.test(after)) {
        this.todo(`export(${hint}) var ${name}: Godot 4 needs a type or a value for @export: write @export var ${name}: ${type} if ${type} is a class or an enum`);
      }
      return declared("@export");
    }
    if ((renamed === "int" || renamed === "float") && rest.length >= 2 && rest.every((a) => /^-?[\d.]+$/.test(a))) return declared(`@export_range(${rest.join(", ")})`);
    // In Godot 3 a range hint with one number meant 0 to that number.
    if ((renamed === "int" || renamed === "float") && rest.length === 1 && /^-?[\d.]+$/.test(rest[0] as string)) return declared(`@export_range(0, ${rest[0]})`);
    if (renamed === "int" && rest.every((a) => quoted(a) !== undefined)) return declared(`@export_enum(${rest.join(", ")})`);
    if (renamed === "String" && rest.every((a) => quoted(a) !== undefined)) return declared(`@export_enum(${rest.join(", ")})`);
    if (renamed === "int" && rest[0] === "FLAGS" && rest.slice(1).every((a) => quoted(a) !== undefined)) return declared(`@export_flags(${rest.slice(1).join(", ")})`);
    if (renamed === "Color" && rest.length === 1 && rest[0] === "RGB") return declared("@export_color_no_alpha");
    if (renamed === "Color" && rest.length === 1 && rest[0] === "RGBA") return declared("@export");
    const layers = renamed === "int" && rest.length === 1 ? /^LAYERS_(2D|3D)_(PHYSICS|RENDER|NAVIGATION)$/.exec(rest[0] as string) : null;
    if (layers) return declared(`@export_flags_${layers[1]!.toLowerCase()}_${layers[2]!.toLowerCase()}`);
    if (renamed === "float" && rest[0] === "EXP" && rest.length >= 3 && rest.length <= 4 && rest.slice(1).every((a) => /^-?[\d.]+$/.test(a))) {
      // The step was optional in Godot 3 (the inspector used 0.001); Godot 4's third argument is the step, so "exp"
      // cannot take its place.
      return declared(`@export_range(${[...rest.slice(1), ...(rest.length === 3 ? ["0.001"] : [])].join(", ")}, "exp")`);
    }
    if (renamed === "float" && rest.length === 1 && rest[0] === "EASE") return declared("@export_exp_easing");
    if (renamed === "String" && rest[0] === "FILE") {
      // FILE GLOBAL is the machine-wide file picker; Godot 4 gives it its own annotation.
      if (rest[1] === "GLOBAL") return declared(`@export_global_file${rest[2] ? `(${rest[2]})` : ""}`);
      return declared(`@export_file${rest[1] ? `(${rest[1]})` : ""}`);
    }
    if (renamed === "String" && rest[0] === "DIR") {
      if (rest[1] === "GLOBAL") return declared("@export_global_dir");
      return declared("@export_dir");
    }
    if (renamed === "String" && rest[0] === "MULTILINE") return declared("@export_multiline");
    if (renamed === "Array" && rest.length === 1 && this.api.classes.has(this.api.data.renames.classes?.[rest[0] as string] ?? (rest[0] as string))) {
      // The element type is the point of the hint, so it stays: `:=` becomes `=`.
      return `${indent}@export var ${name}: Array[${this.api.data.renames.classes?.[rest[0] as string] ?? rest[0]}]${inferred ? inferred.replace(/\s*:=/, " =") : ""}`;
    }
    this.todo(`export hint (${hint}) dropped: write the Godot 4 annotation by hand (@export_range, @export_enum, @export_flags, ...)`);
    return declared("@export");
  }

  /** Rewrites JSON.parse(x).result to JSON.parse_string(x). */
  private jsonParseResult(line: string): string {
    const re = /\bJSON\.parse\s*\(/g;
    let from = 0;
    for (;;) {
      const mask = codeMask(line, {});
      re.lastIndex = from;
      const m = re.exec(line);
      if (!m) return line;
      const open = m.index + m[0].length - 1;
      const close = closeParen(line, open, mask);
      if (!mask[m.index] || close < 0) {
        from = open + 1;
        continue;
      }
      const tail = line.slice(close + 1);
      const dotResult = /^\s*\.\s*result\b/.exec(tail);
      if (dotResult) {
        const args = splitArgs(line.slice(open + 1, close));
        if (args.length === 1) {
          const end = close + 1 + dotResult[0].length;
          const whole = line.slice(m.index, end);
          const to = `JSON.parse_string(${args[0]})`;
          this.note("rename", whole, to);
          line = line.slice(0, m.index) + to + line.slice(end);
          from = m.index + to.length;
          continue;
        }
      }
      from = close + 1;
    }
  }

  /**
   * The code of this line and the next ones, up to the parenthesis that closes the one at `open` (comments left out),
   * or undefined when it does not close within 30 lines.
   */
  private joinedCall(line: string, open: number): string | undefined {
    let text = line.slice(0, lineParts(line).comment).replace(/\\\s*$/, "");
    for (let k = this.index + 1; k < this.lines.length && k <= this.index + 30; k++) {
      const next = this.lines[k] as string;
      text += ` ${next.slice(0, lineParts(next).comment).replace(/\\\s*$/, "").trim()}`;
      const close = closeParen(text, open, codeMask(text, {}));
      if (close >= 0) return text.slice(0, close + 1);
    }
    return undefined;
  }

  /** yield(), connect(), disconnect(), is_connected(), emit_signal(), funcref(), JSON, ColorN, polar2cartesian, update, print, dectime, impulse, force and ray calls. */
  private calls(line: string): string {
    const re = /\b(yield|connect|disconnect|is_connected|emit_signal|funcref|sort_custom|to_json|parse_json|ColorN|polar2cartesian|update|print|dectime|apply_impulse|body_apply_impulse|add_force|add_central_force|add_torque|body_add_force|body_add_central_force|body_add_torque|intersect_ray)\s*\(/g;
    let from = 0;
    for (;;) {
      const mask = codeMask(line, {});
      re.lastIndex = from;
      const m = re.exec(line);
      if (!m) return line;
      const name = m[1] as string;
      const open = m.index + m[0].length - 1;
      if (!mask[m.index]) {
        from = open + 1;
        continue;
      }
      const dotted = m.index > 0 && line[m.index - 1] === ".";
      const receiverStart = dotted ? exprStart(line, m.index - 1, mask) : m.index;
      const receiver = dotted ? line.slice(receiverStart, m.index - 1) : "";
      if (dotted && receiver.trim() === "") {
        // A receiver the migration cannot read: rewriting would cut it off.
        if (/^(yield|connect|disconnect|is_connected|emit_signal)$/.test(name)) this.todo(`${line.slice(m.index - 1).trim()}: ${name}() on a value migrate cannot read: rewrite it by hand (signal.connect(callable), signal.emit())`);
        from = open + 1;
        continue;
      }
      const close = closeParen(line, open, mask);
      if (close < 0) {
        // The call goes on over more lines: say what it becomes, rather than guess at a rewrite over several lines.
        // (emit_signal("name", ...) still works in Godot 4.)
        const joined = name === "emit_signal" ? undefined : this.joinedCall(line, open);
        if (joined !== undefined) {
          const tidy = (s: string) => s.replace(/\s+/g, " ").replace(/\(\s+/g, "(").replace(/\s+\)/g, ")");
          const whole = tidy(joined.slice(receiverStart));
          const joinedArgs = splitArgs(joined.slice(open + 1, -1));
          // A force whose Godot 4 form only has another name: renamed here, the arguments stay where they are.
          const force = Object.hasOwn(FORCES, name) ? this.forceCall(name, receiver, joinedArgs, whole) : undefined;
          if (force && !force.args) {
            this.note("rename", name, force.name);
            line = line.slice(0, m.index) + force.name + line.slice(m.index + name.length);
            from = m.index + force.name.length;
            continue;
          }
          // Otherwise the TO DO says what it becomes, and the Godot 3 name stays (CALL_REWRITES), so the TO DO holds
          // until the call is rewritten: joined into one line, a second run rewrites it.
          const to = force?.args ? `${receiver ? `${receiver}.` : ""}${force.name}(${force.args.join(", ")})` : Object.hasOwn(FORCES, name) ? undefined : this.call(name, receiver, joinedArgs, whole);
          if (to !== undefined) this.todo(`${whole}: this call goes on over more lines; in Godot 4 it is ${tidy(to)}: join it into one line and run migrate again, or write it by hand`);
        }
        from = open + 1;
        continue;
      }
      const args = splitArgs(line.slice(open + 1, close));
      const whole = line.slice(receiverStart, close + 1);
      const to = this.call(name, receiver, args, whole);
      if (to === undefined) {
        from = open + 1;
        continue;
      }
      const renamedOnly = Object.hasOwn(FORCES, name) && to.slice(to.indexOf("(", receiver.length)).replace(/\s+/g, "") === whole.slice(whole.indexOf("(", receiver.length)).replace(/\s+/g, "");
      const rule = name === "yield" ? "await" : renamedOnly ? "rename" : /^(intersect_ray|apply_impulse|body_apply_impulse|add_force|body_add_force)$/.test(name) ? "arguments" : /^(connect|disconnect|is_connected|emit_signal|funcref)$/.test(name) ? "signal" : "rename";
      this.note(rule, whole, to);
      line = line.slice(0, receiverStart) + to + line.slice(close + 1);
      // A ray can be inside another rewrite (emit_signal) and contain one itself (polar2cartesian).
      // Resume at the ray: its single-argument Godot 4 form lets the scan continue into its arguments.
      const ray = to.indexOf(".intersect_ray");
      from = receiverStart + (ray < 0 ? to.length : ray + 1);
    }
  }

  /**
   * 2 for a 2D body or server, 3 for a 3D one: from a server class in the receiver, else the vectors in the arguments,
   * else the script's own base class (a 2D script works with 2D bodies); undefined when none of them tells.
   */
  private dimension(receiver: string, args: string[], base = this.engineBase): 2 | 3 | undefined {
    if (/\b(?:Physics2DServer|PhysicsServer2D|Physics2DDirectBodyState|PhysicsDirectBodyState2D)\b/.test(receiver)) return 2;
    if (/\b(?:PhysicsServer|PhysicsServer3D|PhysicsDirectBodyState|PhysicsDirectBodyState3D)\b/.test(receiver)) return 3;
    // A variable this script declares with a body type (`var ball: RigidBody2D`).
    const typed = this.typedVars.get(receiver.replace(/^self\./, ""));
    if (typed !== undefined) {
      const cls = this.api.renamedClass(typed)?.to ?? typed;
      if (this.api.inheritsFrom(cls, "CollisionObject2D") || this.api.inheritsFrom(cls, "PhysicsDirectBodyState2D")) return 2;
      if (this.api.inheritsFrom(cls, "CollisionObject3D") || this.api.inheritsFrom(cls, "PhysicsDirectBodyState3D")) return 3;
    }
    const text = args.join(" ");
    if (/\bVector2i?\b/.test(text) && !/\bVector3i?\b/.test(text)) return 2;
    if (/\bVector3i?\b/.test(text) && !/\bVector2i?\b/.test(text)) return 3;
    if (base !== undefined && this.api.inheritsFrom(base, "CanvasItem")) return 2;
    if (base !== undefined && this.api.inheritsFrom(base, "Node3D")) return 3;
    return undefined;
  }

  /** The state itself tells more than the script's base: a 3D script can query a 2D world and vice versa. */
  private rayDimension(receiver: string, args: string[], whole: string): 2 | 3 | undefined {
    const script = this.rayScript;
    if (!script || !receiver || receiver === "self" || receiver === "super" || this.projectClass(receiver)) return undefined;

    const here = (part: { line: number; endLine: number }) => part.line <= this.line && this.line <= part.endLine;
    const inner = script.innerClasses.find(here);
    const owner = inner ?? script;
    const fn = owner.functions.find(here);
    const name = receiver.replace(/^self\./, "");
    let state = receiver;
    if (/^\w+$/.test(name)) {
      const param = receiver === name && fn?.params.find((p) => p.name === name);
      const member = owner.variables.find((v) => v.name === name);
      const declaration = new RegExp(`\\bvar\\s+${name}\\b\\s*(?::\\s*(\\w+))?\\s*(?::?=\\s*(.*))?$`);
      const local = receiver === name && fn && script.logicalLines.findLast((l) => l.line > fn.line && l.line < this.line && declaration.test(l.code));
      const decl = local || (!param && member && script.logicalLines.find((l) => l.line === member.line));
      const match = decl ? declaration.exec(decl.code) : undefined;
      const type = param ? param.type : match?.[1];
      if (type) {
        if (this.types.has(type)) return undefined;
        const cls = this.api.renamedClass(type)?.to ?? type;
        if (cls === "PhysicsDirectSpaceState2D") return 2;
        if (cls === "PhysicsDirectSpaceState3D") return 3;
        return undefined;
      }
      state = match?.[2] ?? receiver;
    }
    const world = /(?:^|\.)get_world(?:_([23])d)?\s*\(\s*\)\s*\.\s*(?:direct_space_state|get_direct_space_state\s*\(\s*\))$/.exec(state);
    if (world) return world[1] === "2" ? 2 : 3;

    // Without a known space state, leave the project's own methods alone, including calls through an instance.
    if (this.defined.has("intersect_ray") || this.ctx?.funcs.has("intersect_ray")) return undefined;
    if (!/(?:^|\.)(?:space|space_state|state|direct_space_state|get_direct_space_state\(\))$/.test(state)) return undefined;
    const base = inner ? (this.api.renamedClass(inner.extends ?? "")?.to ?? inner.extends ?? "RefCounted") : this.engineBase;
    const endpoints = args.slice(0, 2).join(" ");
    const mask = codeMask(endpoints, {});
    const dimension = this.dimension("", [endpoints.replace(/./g, (c, i) => mask[i] ? c : " ")], base);
    if (!dimension) {
      this.todo(`${whole}: migrate cannot tell 2D from 3D. Pass one PhysicsRayQueryParameters2D or PhysicsRayQueryParameters3D to intersect_ray(), using create(from, to, mask, exclude) with RIDs in exclude`);
    }
    return dimension;
  }

  /** Godot 4 takes one query. Keep it inline so that a return, a condition or two rays on one line need no new names. */
  private rayCall(receiver: string, args: string[], whole: string): string | undefined {
    if (args.at(-1) === "") args.pop();
    if (args.length < 2) return undefined;
    const dimension = this.rayDimension(receiver, args, whole);
    if (!dimension) return undefined;
    const query = `PhysicsRayQueryParameters${dimension}D.create`;
    if (args.length > 4) {
      this.todo(`${whole}: use ${query}(from, to, mask, exclude) with RIDs in exclude, set collide_with_bodies and collide_with_areas on the query, then pass it to intersect_ray()`);
      return undefined;
    }
    // Godot 3.6's intersect_ray default in both dimensions. Godot 4's create() also includes layer 32.
    const [from, to, exclude, mask = "2147483647"] = args;
    const params = [from, to, mask];
    if (exclude !== undefined) {
      const items = exclude.startsWith("[") && closeParen(exclude, 0, codeMask(exclude, {})) === exclude.length - 1 ? splitArgs(exclude.slice(1, -1)) : undefined;
      if (items?.at(-1) === "") items.pop();
      if (!items || items.some((item) => item !== "self" && !/(?:^|\.)get_rid\s*\(\s*\)$/.test(item))) {
        this.todo(`${whole}: pass ${query}(from, to, mask, exclude) to intersect_ray(). The exclude array must contain RIDs (use get_rid() for self and body.get_rid() for a body)`);
        return undefined;
      }
      params.push(`[${items.map((item) => item === "self" ? "get_rid()" : item).join(", ")}]`);
    }
    return `${receiver}.intersect_ray(${query}(${params.join(", ")}))`;
  }

  /**
   * apply_impulse(position, impulse) of Godot 3 is apply_impulse(impulse, position = zero) in Godot 4, on RigidBody,
   * RigidBody2D, PhysicalBone and the direct body states (and body_apply_impulse(body, position, impulse) on the
   * physics servers). A zero position is dropped; any other pair gets a TO DO, because the name did not change: a
   * swap would swap back on a second run, and the pair may already be in the Godot 4 order.
   */
  private impulse(name: string, on: string, args: string[], whole: string): string | undefined {
    const at = name === "apply_impulse" ? 0 : 1;
    if (args.length !== at + 2) return undefined;
    const position = args[at] as string;
    if (ZERO_VECTOR.test(position)) return `${on}${name}(${[...args.slice(0, at), args[at + 1]].join(", ")})`;
    // SoftBody3D.apply_impulse(point_index, impulse) is Godot 4's own.
    if (/^\d+$/.test(position)) return undefined;
    this.todoIfGodot3(`${whole}: ${name}(${at ? "body, " : ""}position, impulse) of Godot 3 is ${name}(${at ? "body, " : ""}impulse, position) in Godot 4: check the order (swap the two if this is the Godot 3 order)`);
    return undefined;
  }

  /**
   * The Godot 4 form of a Godot 3 force call (FORCES): in 2D the constant force, with add_force(offset, force) and
   * body_add_force(body, offset, force) in the (force, position) order of Godot 4 (a zero offset is dropped); in 3D the
   * apply_ force, whose order did not change. `args` is set only when the arguments change. Undefined when the call is
   * the project's own, is not a Godot 3 force call, or its dimension is unknown (with a TO DO; the Godot 3 name stays,
   * see CALL_REWRITES). The new names are not Godot 3 names, so the rewrite is safe to run twice.
   */
  private forceCall(name: string, receiver: string, args: string[], whole: string): { name: string; args?: string[] } | undefined {
    const f = FORCES[name]!;
    if (this.projectsOwn(name, receiver, this.defined, this.methods, this.ctx?.funcs, `${name}() is ${f.two}() on a 2D body and ${f.three}() on a 3D one in Godot 4`)) return undefined;
    if (args.length !== f.count) return undefined;
    const body = f.at ? "body, " : "";
    const dimension = this.dimension(receiver, args.slice(f.at));
    if (dimension === undefined) {
      const two = f.swap ? `${f.two}(${body}force, position) (Godot 3 had (${body}offset, force))` : `${f.two}()`;
      this.todo(
        `${whole}: on a 2D body this is ${two} in Godot 4, a force that stays until it is removed as Godot 3's 2D forces did (${f.three}() lasts one physics step); on a 3D body it is ${f.three}()${f.swap ? " with the same arguments" : ""}: migrate cannot tell which this is, rewrite it by hand`,
      );
      return undefined;
    }
    if (dimension === 3) return { name: f.three };
    if (!f.swap) return { name: f.two };
    const offset = args[f.at] as string;
    return { name: f.two, args: [...args.slice(0, f.at), args[f.at + 1] as string, ...(ZERO_VECTOR.test(offset) ? [] : [offset])] };
  }

  /**
   * What `yield(call, "completed")` waited for: "call" for the end of a coroutine (the call is the project's function,
   * one migrate does not know, or call()/callv(), which return the called function's state), "signal" for the completed
   * signal of the object an engine method returns (get_node(), get_parent()), or `either` with the function's name when
   * it can be both (Godot's and the project's).
   */
  private completedOf(target: string): "call" | "signal" | { either: string } {
    const mask = codeMask(target, {});
    let depth = 0;
    let open = -1;
    for (let j = target.length - 1; j >= 0; j--) {
      if (!mask[j]) continue;
      if (target[j] === ")") depth++;
      else if (target[j] === "(" && --depth === 0) {
        open = j;
        break;
      }
    }
    const head = open < 0 ? null : /([A-Za-z_]\w*)\s*$/.exec(target.slice(0, open));
    if (!head) return "call";
    const name = head[1] as string;
    if (CALLS_THROUGH.has(name)) return "call";
    const receiver = receiverAt(target, open - head[0].length, mask);
    const engine = this.names.methods.has(name);
    if (receiver === "" || receiver === "self" || receiver === "super") {
      if (this.defined.has(name) || !engine) return "call";
      if (this.engineBase !== undefined && this.api.member(this.engineBase, name).some((e) => e.kind === "method")) return "signal";
      // A base migrate cannot follow may declare it.
      return this.baseUnknown ? { either: name } : "call";
    }
    const project = this.methods.has(name) || this.ctx?.funcs.has(name) === true;
    if (engine && project && !this.engineReceiver(receiver)) return { either: name };
    return engine ? "signal" : "call";
  }

  /** The value is the SceneTree: get_tree(), a variable this script sets to it or types as one, or the script itself when it extends SceneTree. */
  private isTree(target: string): boolean {
    const t = target.trim();
    if (/(?:^|\.)get_tree\s*\(\s*\)$/.test(t)) return true;
    const name = t.replace(/^self\./, "");
    if (this.treeVars.has(name) || this.typedVars.get(name) === "SceneTree") return true;
    return (t === "" || t === "self") && this.engineBase !== undefined && this.api.inheritsFrom(this.engineBase, "SceneTree");
  }

  /**
   * A signal of Godot 3's SceneTree that Godot 4's SceneTree does not have, named on the tree: the gone ones
   * (TREE_SIGNALS_GONE), and the network signals where the tree is not a plain get_tree(), which treeNetwork() rewrites
   * to the node's `multiplayer`. Gives the TO DO and returns true; the call stays as it is.
   */
  private treeSignalGone(target: string, s: string | undefined, whole: string): boolean {
    const q = s === undefined ? undefined : quoted(s);
    if (q === undefined || !this.isTree(target)) return false;
    const gone = Object.hasOwn(TREE_SIGNALS_GONE, q) ? TREE_SIGNALS_GONE[q] : undefined;
    if (gone) {
      this.todo(`${whole}: SceneTree has no ${q} signal in Godot 4: ${gone.gdscript}`);
      return true;
    }
    const network = Object.hasOwn(TREE_NETWORK_SIGNALS, q) ? TREE_NETWORK_SIGNALS[q] : undefined;
    if (network && !/(?:^|\.)get_tree\s*\(\s*\)$/.test(target.trim())) {
      this.todo(`${whole}: "${q}" is a signal of the MultiplayerAPI in Godot 4, not of SceneTree: multiplayer.${network} on a node, or get_multiplayer().${network} on the tree; rewrite it by hand`);
      return true;
    }
    return false;
  }

  /** The Godot 4 name of a signal named in a Godot 3 call on `receiver` ("" for the script itself). */
  private signalName(s: string | undefined, receiver: string, whole: string): string | undefined {
    const q = s === undefined ? undefined : quoted(s);
    if (q === undefined) return undefined;
    const self = receiver === "" || receiver === "self";
    // The script's own signal (or one of the project script it extends) keeps its name.
    if (self && this.signals.has(q)) return q;
    if (TREE_SIGNALS[q]) return TREE_SIGNALS[q];
    const to = signalRename(this.api.data.renames, q);
    if (!to) return q;
    // A new name no Godot 4 class has as a signal would never connect: the table is not followed blindly, and the
    // Godot 3 call stays with a TO DO.
    if (!this.names.signals.has(to)) {
      if (this.names.signals.has(q)) return q;
      this.todo(`${whole}: "${q}" is a Godot 3 signal, and no Godot 4 class has a signal "${to}" (its name in Godot's rename table): check what it is called on this class in Godot 4`);
      return undefined;
    }
    if (!self && this.ctx?.signals.has(q)) {
      this.todo(`${whole}: "${q}" is "${to}" on Godot's classes in Godot 4, but this project declares a signal ${q} of its own: check which one this is`);
      return q;
    }
    // A name Godot 4 still has as a signal of other classes (EditorSettings.settings_changed, while TileMap's is
    // `changed`): only renamed where the class is certain.
    const keeps = this.names.signals.get(q);
    if (!keeps) return to;
    const renamedOn = this.names.signals.get(to) ?? [];
    // The classes that still have the old name declare the new one too (Skeleton3D): the table's rename holds.
    if (keeps.every((c) => renamedOn.includes(c))) return to;
    if (self && this.engineBase !== undefined) {
      if (this.api.member(this.engineBase, q).some((e) => e.kind === "signal")) return q;
      if (this.api.member(this.engineBase, to).some((e) => e.kind === "signal")) return to;
    }
    const names = (c: string) => receiver.includes(c) || receiver.toLowerCase().includes(c.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase());
    if (keeps.some(names)) return q;
    if (renamedOn.some(names)) return to;
    this.todo(`${whole}: Godot 3's "${q}" signal is "${to}" in Godot 4 on some classes (${renamedOn.join(", ")}), while ${keeps.join(" and ")} still ${keeps.length === 1 ? "has" : "have"} "${q}": check which class this is`);
    return q;
  }

  private call(name: string, receiver: string, args: string[], whole: string): string | undefined {
    if (name === "intersect_ray") return this.rayCall(receiver, args, whole);
    if (name === "print") {
      if (receiver !== "JSON") return undefined;
      if (args.length === 1) return `JSON.stringify(${args[0]}, "", false)`;
      if (args.length === 2) return `JSON.stringify(${args[0]}, ${args[1]}, false)`;
      if (args.length === 3) return `JSON.stringify(${args[0]}, ${args[1]}, ${args[2]})`;
      return undefined;
    }
    if (name === "to_json") {
      if (receiver || this.defined.has("to_json")) return undefined;
      if (args.length === 1) return `JSON.stringify(${args[0]}, "", false)`;
      return undefined;
    }
    if (name === "parse_json") {
      if (receiver || this.defined.has("parse_json")) return undefined;
      if (args.length === 1) return `JSON.parse_string(${args[0]})`;
      return undefined;
    }
    if (name === "ColorN") {
      if (receiver || this.defined.has("ColorN")) return undefined;
      if (args.length >= 1 && args.length <= 2) return `Color(${args.join(", ")})`;
      return undefined;
    }
    if (name === "polar2cartesian") {
      if (receiver || this.defined.has("polar2cartesian")) return undefined;
      if (args.length === 2) return `(Vector2.from_angle(${args[1]}) * ${args[0]})`;
      return undefined;
    }
    if (name === "dectime") {
      // dectime(value, amount, step) was sign(value) * max(abs(value) - amount * step, 0): move_toward() with 0 as the target.
      // (Godot's rename table makes it move_toward(value, amount, step), which computes something else.)
      if (receiver || this.defined.has("dectime") || args.length !== 3) return undefined;
      return `move_toward(${args[0]}, 0, ${operand(args[1] as string)} * ${operand(args[2] as string)})`;
    }
    if (name === "update") {
      if (receiver || this.defined.has("update") || args.length > 0) return undefined;
      if (this.isCanvasItem) return "queue_redraw()";
      return undefined;
    }
    const self = receiver === "" || receiver === "self";
    const on = receiver ? `${receiver}.` : "";
    if (name === "apply_impulse" || name === "body_apply_impulse") {
      if (self && this.defined.has(name)) return undefined;
      return this.impulse(name, on, args, whole);
    }
    if (Object.hasOwn(FORCES, name)) {
      const force = this.forceCall(name, receiver, args, whole);
      if (!force) return undefined;
      // Only the name changes: the arguments keep their text.
      return force.args ? `${on}${force.name}(${force.args.join(", ")})` : `${on}${force.name}${whole.slice(on.length + name.length)}`;
    }
    // The network signals of Godot 3's SceneTree are the MultiplayerAPI's in Godot 4.
    const treeNetwork = (target: string, s: string | undefined): { on: string; signal: string } | undefined => {
      const q = s === undefined ? undefined : quoted(s);
      const to = q === undefined ? undefined : TREE_NETWORK_SIGNALS[q];
      if (to === undefined || !/(?:^|\.)get_tree\s*\(\s*\)$/.test(target.trim())) return undefined;
      return { on: target.trim().replace(/get_tree\s*\(\s*\)$/, "multiplayer"), signal: to };
    };
    if (name === "yield") {
      if (args.length === 2) {
        if (this.treeSignalGone(args[0] as string, args[1], whole)) return undefined;
        const network = treeNetwork(args[0] as string, args[1]);
        if (network) return `await ${network.on}.${network.signal}`;
        // yield(f(), "completed") waited for the function f to end: in Godot 4 that is `await f()`, and
        // `await f().completed` does not compile (a coroutine must be called with await). On what an engine method
        // returns (get_node(), get_parent()) or a node path it waited for that object's own completed signal.
        if (quoted(args[1] as string) === "completed" && !(args[0] === "self" && this.signals.has("completed"))) {
          const target = args[0] as string;
          const waits = /^[$%](?:"[^"]*"|'[^']*'|[\w/]+)$/.test(target) ? "signal" : /\)$/.test(target) ? this.completedOf(target) : "state";
          if (waits === "call") return `await ${target}`;
          if (waits === "signal") return `await ${target}.completed`;
          if (waits === "state") this.todo(`${whole}: waiting for a function state stored earlier: Godot 4 has no function state, await the call itself (await f())`);
          else this.todo(`${whole}: if ${waits.either}() is this project's function, this waits for it to end (await ${target} in Godot 4); if it is Godot's, for the completed signal of what it returns (await ${target}.completed): check which one this is`);
          return undefined;
        }
        const before = this.left.length;
        const s = this.signalName(args[1], args[0] as string, whole);
        if (s) return `await ${args[0]}.${s}`;
        if (this.left.length > before) return undefined;
      }
      if (args.length > 0) this.todo(`${whole}: yield() is await in Godot 4; this form needs a hand rewrite`);
      return undefined;
    }
    if (name === "funcref") {
      const method = args.length === 2 ? quoted(args[1] as string) : undefined;
      if (method) return `${on}${args[0]}.${method}`;
      this.todo(`${whole}: funcref() is a Callable in Godot 4 (object.method)`);
      return undefined;
    }
    if (name === "sort_custom") {
      const method = args.length === 2 ? quoted(args[1] as string) : undefined;
      if (method) return `${on}sort_custom(${args[0]}.${method})`;
      if (args.length > 1) this.todo(`${whole}: sort_custom() takes a Callable in Godot 4 (array.sort_custom(object.method)); this form needs a hand rewrite`);
      return undefined;
    }
    if (name === "emit_signal") {
      if (this.treeSignalGone(receiver, args[0], whole)) return undefined;
      const s = this.signalName(args[0], receiver, whole);
      if (s) return `${on}${s}.emit(${args.slice(1).join(", ")})`;
      return undefined;
    }
    // connect("sig", target, "method", [binds], flags) and friends.
    if (this.treeSignalGone(receiver, args[0], whole)) return undefined;
    const network = treeNetwork(receiver, args[0]);
    const s = network ? network.signal : this.signalName(args[0], receiver, whole);
    const method = args.length >= 3 ? quoted(args[2] as string) : undefined;
    if (!s || !method) {
      if (s === undefined && args.length >= 1 && !/^[\w.]+$/.test(args[0] as string)) return undefined;
      // connect("sig", callable, CONNECT_DEFERRED) is Godot 4's own form.
      if (args.length === 3 && CONNECT_FLAGS.test(args[2] as string)) return undefined;
      if (args.length >= 3) this.todo(`${whole}: connect() with a dynamic signal or method name needs a hand rewrite (signal.connect(callable))`);
      return undefined;
    }
    let callable = `${args[1]}.${method}`;
    if (args.length >= 4) {
      const binds = args[3] as string;
      if (/^\[.*\]$/.test(binds)) callable += binds.slice(1, -1).trim() ? `.bind(${binds.slice(1, -1).trim()})` : "";
      else {
        this.todo(`${whole}: connect() binds that are not a literal array need a hand rewrite (callable.bind(...))`);
        return undefined;
      }
    }
    if (args.length >= 5) this.todo(`${whole}: connect() flags are the last argument of signal.connect() in Godot 4 (CONNECT_ONE_SHOT, CONNECT_DEFERRED); check them`);
    const flags = args.length >= 5 ? `, ${args[4]}` : "";
    return `${network ? `${network.on}.` : on}${s}.${name}(${callable}${flags})`;
  }

  private leftovers(line: string): void {
    const mask = codeMask(line, {});
    const at = (re: RegExp) => {
      re.lastIndex = 0;
      const m = re.exec(line);
      return m && mask[m.index] ? m : null;
    };
    if (at(/\bsetget\b/g)) this.todo("setget is gone in Godot 4: use `var x: T: set = _set_x, get = _get_x`, or set/get blocks");
    const slide = at(/\bmove_and_slide\s*\(\s*[^)\s]/g);
    if (slide) this.todo("move_and_slide() takes no arguments in Godot 4: set `velocity` first, call move_and_slide(), and read `velocity` back");
    if (at(/\bmove_and_slide_with_snap\s*\(/g)) this.todo("move_and_slide_with_snap() is gone: set `floor_snap_length` and call move_and_slide()");
    if (at(/^\s*(master|mastersync)\s+func\b/g)) this.todo("master and mastersync ran on the master when called by others in Godot 3: in Godot 4 use @rpc(\"any_peer\") (with \"call_local\" for mastersync) and check if not is_multiplayer_authority()");
    const networkVar = at(/^\s*(remote|remotesync|puppet|puppetsync|sync|slave|master|mastersync)\s+var\b/g);
    if (networkVar) {
      this.todo(`${networkVar[1]} var is gone in Godot 4 (@rpc is for functions only, and rset() is gone): synchronise the variable with a MultiplayerSynchronizer, or set it from an @rpc function, and remove the keyword`);
    }
    for (const [call, how] of Object.entries(RPC_GONE)) {
      if (!this.defined.has(call) && at(new RegExp(`\\b${call}\\s*\\(`, "g"))) this.todo(`${call}() is gone in Godot 4: ${how}`);
    }
    if (at(/\byield\s*\(\s*\)/g)) this.todo("yield() with no arguments (a resumable function) has no direct Godot 4 form: use await on a signal");
    if (at(/\bOS\.window_(fullscreen|size|borderless)\b/g) || at(/\bOS\.vsync_enabled\b/g)) this.todo("window settings moved to DisplayServer.window_set_mode() / window_set_size() / window_set_vsync_mode(), or get_window()");
    if (at(/\bget_tree\(\)\.set_input_as_handled\(/g)) this.todo("set_input_as_handled() is on the Viewport in Godot 4: get_viewport().set_input_as_handled()");
    if (at(/\.rotate\s*\(\s*Vector3\.(UP|RIGHT|FORWARD|BACK|LEFT|DOWN)/g)) this.todo("rotate(axis, angle) is unchanged, but Vector3 constants are the same; check rotation order if the result differs");
    if (at(/\bcartesian2polar\s*\(/g) && !this.defined.has("cartesian2polar")) this.todo("cartesian2polar(x, y) is gone in Godot 4: use Vector2(x, y).length() for radius and Vector2(x, y).angle() for angle");
    if (this.baseUnknown && at(/(?<!\.)\bupdate\s*\(\s*\)/g) && !this.defined.has("update")) {
      this.todo("update() is queue_redraw() in CanvasItem scripts: check whether this script's base class is a CanvasItem");
    }
    if (at(/\bJSON\.parse\s*\(/g)) {
      this.todo("JSON.parse() returns an Error in Godot 4: use JSON.parse_string(x) (null on error), or var json = JSON.new(); json.parse(x) with json.data and json.get_error_message()");
    }
    if (at(/\bFile\.new\s*\(/g)) this.todo("File.new() is gone in Godot 4: FileAccess is abstract, use FileAccess.open(path, mode)");
    if (at(/\bDirectory\.new\s*\(/g)) this.todo("Directory.new() is gone in Godot 4: DirAccess is abstract, use DirAccess.open(path)");
    if (at(/\bFileAccess\.new\s*\(/g)) this.todo("FileAccess is abstract in Godot 4: use FileAccess.open(path, mode)");
    if (at(/\bDirAccess\.new\s*\(/g)) this.todo("DirAccess is abstract in Godot 4: use DirAccess.open(path)");
  }
}

/**
 * Rewrites one GDScript source from Godot 3 to Godot 4 where that is mechanical, and lists what is left to do by hand.
 * `options.context` (gdscriptMigrationContext) tells it what the rest of the project declares.
 */
export function migrateScript(source: string, api: GodotApi = GodotApi.load(), options: MigrateScriptOptions = {}): ScriptMigration {
  return new Migrator(api, source, options).migrate(source);
}

export interface MigrateOptions {
  /** Write the migrated scripts to disk (default false: only report). */
  write?: boolean;
  /** Also migrate scripts in res://addons/ (default false). */
  includeAddons?: boolean;
  /** Only these res:// files (default: every .gd, .cs, .csproj, .gdshader and .gdshaderinc in the project). */
  files?: string[];
}

const SHADER_FILE = /\.gdshader(inc)?$/;
const CSHARP_FILE = /\.(cs|csproj)$/i;

/**
 * Migrates every GDScript, C# and shader file of a project and its .csproj (or one .gd, .cs, .csproj or .gdshader
 * file), and writes the result when asked.
 */
export function migrateProject(path: string, options: MigrateOptions = {}): ProjectMigration {
  const api = GodotApi.load();
  assertPathExists(path);
  const single = path.endsWith(".gd") || SHADER_FILE.test(path) || CSHARP_FILE.test(path);
  // The project the file or folder is in: one file inside a project is migrated with what the project declares, and
  // written through the journal like the rest (godot_undo reverts it).
  const root = findProjectRoot(path);
  if (!single && !root) throw new ProjectNotFoundError(path);
  // `./a.gd` and `res://./a.gd` name the same file as `res://a.gd`.
  const named = options.files && !single && root ? checkFiles(root, options.files).map((f) => `res://${posix.normalize(f.slice("res://".length)).replace(/^\/+/, "")}`) : undefined;
  const targets = single
    ? [{ res: path, full: resolve(path), own: root ? toResPath(root, resolve(path)) : undefined }]
    : listProjectFiles(root as string)
        .filter((f) => (f.endsWith(".gd") || SHADER_FILE.test(f) || CSHARP_FILE.test(f)) && (options.includeAddons || !f.startsWith("res://addons/")))
        .filter((f) => !named || named.includes(f))
        .map((res) => ({ res, full: fromResPath(root as string, res), own: res }));
  const files: FileMigration[] = [];
  // One .gd file outside a project is written as it is; inside one, the write goes in the journal.
  const journal = root ? new JournalWriter(root, "migrate", "Godot 3 code rewritten for Godot 4") : undefined;
  const read = (f: string): string[] => {
    try {
      return [readFileSync(fromResPath(root as string, f), "utf8")];
    } catch {
      return [];
    }
  };
  // C# needs to know what the whole project declares (its classes and signals), also when only some files are migrated.
  let csharp: CSharpMigrationContext | undefined;
  const csharpContext = (own: string): CSharpMigrationContext => {
    if (!root) return csharpMigrationContext([own]);
    csharp ??= csharpMigrationContext(listProjectFiles(root).filter((f) => /\.cs$/i.test(f)).flatMap(read));
    return csharp;
  };
  // Godot 3 wrote config_version=4 in project.godot, Godot 4 writes 5 (and converts the file when it opens the project).
  let godot3Project = false;
  try {
    const version = root ? /^config_version\s*=\s*(\d+)/m.exec(readFileSync(resolve(root, "project.godot"), "utf8"))?.[1] : undefined;
    godot3Project = version !== undefined && Number(version) < 5;
  } catch {
    // No readable project.godot: not known to be Godot 3's.
  }
  // So does GDScript: the class_names, the scripts a script extends and what they declare (addons included).
  let gdscript: GDScriptMigrationContext | undefined;
  const gdscriptContext = (): GDScriptMigrationContext | undefined => {
    if (!root) return undefined;
    gdscript ??= gdscriptMigrationContext(listProjectFiles(root).filter((f) => f.endsWith(".gd")).flatMap((res) => read(res).map((source) => ({ res, source }))));
    return gdscript;
  };
  for (const t of targets) {
    const source = readFileSync(t.full, "utf8");
    const context = t.res.endsWith(".gd") ? gdscriptContext() : undefined;
    const result = SHADER_FILE.test(t.res)
      ? migrateShader(source, api)
      : /\.csproj$/i.test(t.res)
        ? migrateCsproj(source, GODOT_NET_SDK, DOTNET_TARGET_FRAMEWORK)
        : /\.cs$/i.test(t.res)
          ? migrateCSharp(source, api, csharpContext(source), { godot3Project })
          : migrateScript(source, api, { ...(context ? { context } : {}), ...(t.own ? { res: t.own } : {}), godot3Project });
    if (result.changes.length === 0 && result.left.length === 0) continue;
    const written = options.write === true && result.changes.length > 0;
    if (written) {
      if (journal) journal.write(t.full, result.code);
      else {
        assertWritable(t.full);
        writeFileSync(t.full, result.code);
      }
    }
    files.push({ file: t.res, ...result, written });
  }
  const id = journal?.commit();
  return {
    ...(id ? { journal: id } : {}),
    project: single ? path : (root as string),
    files,
    changes: files.reduce((n, f) => n + f.changes.length, 0),
    left: files.reduce((n, f) => n + f.left.length, 0),
    written: options.write === true,
  };
}

/**
 * migrateProject, then for a C# project a trial build: its .cs files (with the migrated text where it changed),
 * .csproj, .sln, project.godot and build files are copied to a temp folder and built there, so the project's own folder
 * gets no obj/ and nothing is written without `write`. Every compiler error left becomes a TO DO on its file and
 * line, so nothing that does not build in Godot 4 is left unreported. Without dotnet the result says so.
 */
export async function migrateProjectChecked(path: string, options: MigrateOptions = {}): Promise<ProjectMigration> {
  const result = migrateProject(path, options);
  const root = findProjectRoot(path);
  if (!root || !listProjectFiles(root).some((f) => /\.cs$/i.test(f))) return result;
  const { buildCSharp, findCSharpProject, findDotnet } = await import("../check/csharp-build.js");
  const found = findCSharpProject(root);
  if (!found.csproj && !found.sln) {
    result.build = { status: "no-project", errors: 0, note: "no .csproj or .sln in the project root: the migrated C# was not built" };
    return result;
  }
  if (!findDotnet()) {
    result.build = { status: "no-dotnet", errors: 0, note: "dotnet is not on PATH, so the migrated C# was not built: compiler errors left after the migration are not listed (install the .NET SDK 8 or later)" };
    return result;
  }
  const { cpSync, mkdirSync, mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { dirname, join } = await import("node:path");
  const temp = mkdtempSync(join(tmpdir(), "godotwright-migrate-"));
  try {
    // A file is listed by its path as given when it was migrated on its own (`migrate Player.cs`): by its res:// path
    // here, so the build gets its migrated text and its compiler errors go to its entry.
    const resOf = (file: string) => (file.startsWith("res://") ? file : toResPath(root, resolve(file)));
    const migrated = new Map(result.files.map((f) => [resOf(f.file), f.code]));
    for (const f of listProjectFiles(root)) {
      if (!/\.(cs|csproj)$/i.test(f) && !/^res:\/\/[^/]+\.slnx?$/i.test(f) && !/^res:\/\/(?:Directory\.Build\.(?:props|targets)|global\.json|nuget\.config|project\.godot)$/i.test(f)) continue;
      const target = join(temp, f.slice("res://".length));
      mkdirSync(dirname(target), { recursive: true });
      const text = migrated.get(f);
      if (text !== undefined && !options.write) writeFileSync(target, text);
      else cpSync(fromResPath(root, f), target);
    }
    const build = await buildCSharp(temp);
    result.build = { status: build.status, errors: build.errors, note: (build.note ?? "").split(temp).join("the migrated copy") };
    for (const d of build.diagnostics) {
      if (d.severity !== "error" || !d.file) continue;
      let entry = result.files.find((f) => resOf(f.file) === d.file);
      if (!entry) {
        entry = { file: d.file, code: readFileSync(fromResPath(root, d.file), "utf8"), changes: [], left: [], written: false };
        result.files.push(entry);
      }
      const message = `does not build in Godot 4 yet: ${d.message}`;
      if (!entry.left.some((l) => l.line === (d.line ?? 1) && l.message === message)) entry.left.push({ line: d.line ?? 1, message });
    }
    for (const f of result.files) f.left.sort((a, b) => a.line - b.line);
    result.left = result.files.reduce((n, f) => n + f.left.length, 0);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  return result;
}

/** The migration as text: a compact diff per file (changed lines only) and what is left to do by hand. */
export function formatMigration(m: ProjectMigration, detail: "brief" | "full" = "brief"): string {
  const out: string[] = [];
  const changed = m.files.filter((f) => f.changes.length > 0).length;
  out.push(`migrate: ${changed} script${changed === 1 ? "" : "s"} with ${m.changes} change${m.changes === 1 ? "" : "s"}, ${m.left} thing${m.left === 1 ? "" : "s"} to do by hand${m.written ? ` (written${m.journal ? `, journal #${m.journal}: godot_undo reverts it` : ""})` : m.changes ? " (dry run: add --write to apply)" : ""}`);
  for (const f of m.files) {
    out.push(`${f.file}${f.changes.length ? ` (${f.changes.length} change${f.changes.length === 1 ? "" : "s"})` : ""}`);
    const limit = detail === "full" ? f.changes.length : 12;
    for (const c of f.changes.slice(0, limit)) out.push(`  ${String(c.line).padStart(4)}: ${c.from.trim()}  ->  ${c.to.trim()}`);
    if (f.changes.length > limit) out.push(`  +${f.changes.length - limit} more changes (use --detail full)`);
    for (const l of f.left) out.push(`  ${String(l.line).padStart(4)}: TO DO: ${l.message}`);
    for (const n of f.notes ?? []) out.push(`  note: ${n}`);
  }
  if (m.build) out.push(`C#: trial build of the migrated code: ${m.build.status === "ok" ? "it builds" : m.build.status === "failed" ? `${m.build.errors} compiler error${m.build.errors === 1 ? "" : "s"} left (the TO DOs that say "does not build")` : m.build.note}`);
  if (m.files.length === 0) out.push("Nothing to migrate: no Godot 3 code found.");
  else out.push("", "Next: run `godotwright review` for what is still wrong, then `godotwright check` with Godot 4. Scenes and project settings are not migrated here; Godot's own `--convert-3to4` does those.");
  return `${out.join("\n")}\n`;
}
