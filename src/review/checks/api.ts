import { closest } from "../../api/api.js";
import { resolveResPath } from "../../project/files.js";
import { comesIn, newerNote, versionNote } from "../../api/history.js";
import { removedMember, renamedMember } from "../../api/removed.js";
import { NEWEST_GODOT } from "../../version.js";
import { matchingParen, splitAnnotations, splitStatements, type FunctionInfo, type LogicalLine } from "../../godot/gdscript.js";
import { finding, type Finding } from "../rules.js";
import { docType, native, VALUE_TYPES, type ClassModel, type GType, type MemberResult, type ProjectModel } from "../model.js";
import { closeIndex, isIdent, KEYWORDS, tokenize, type Token } from "../tokens.js";

interface Value {
  type?: GType;
  /** True when the runtime type is exactly the static type (self, singletons, autoloads, class access). */
  exact: boolean;
  /** True for a local declared without a type (`var t = Thread.new()`): it can hold another type later. */
  weak?: boolean;
}

/** Object methods whose first argument names a member: what kind of member it names. */
const NAMED_BY = new Map<string, "method" | "property" | "signal">([
  ["call", "method"],
  ["call_deferred", "method"],
  ["callv", "method"],
  ["set", "property"],
  ["set_deferred", "property"],
  ["get", "property"],
  ["connect", "signal"],
  ["disconnect", "signal"],
  ["is_connected", "signal"],
  ["emit_signal", "signal"],
]);

/** Engine classes whose members are not in the class reference: any setting name, or the methods of a JavaScript or Java object. */
const OPEN_MEMBERS = new Set(["ProjectSettings", "EditorSettings", "JavaScriptObject", "JavaObject", "JavaClass", "JavaClassWrapper"]);

/** What Godot 3 passed at an argument whose kind changed in Godot 4 (checked against the Godot 3.6 class reference). */
const GODOT3_ARGUMENTS = new Map<string, { at: number; hint: string }>([
  ["ResourceSaver.save", { at: 0, hint: "Godot 3 had save(path, resource); Godot 4 takes save(resource, path)." }],
  ["OS.execute", { at: 2, hint: "Godot 3 had the bool `blocking` here; remove it: execute(path, arguments, output)." }],
  ["Thread.start", { at: 0, hint: 'Godot 3 had start(object, "method"); pass a Callable: start(_work) or start(_work.bind(arg)).' }],
  ["Object.disconnect", { at: 1, hint: 'Godot 3 had disconnect("signal", target, "method"); pass a Callable: disconnect("signal", target.method).' }],
  ["Object.is_connected", { at: 1, hint: 'Godot 3 had is_connected("signal", target, "method"); pass a Callable: is_connected("signal", target.method).' }],
]);

/** Godot 3 code that does not exist in Godot 4, with the Godot 4 way. */
const GODOT3_SYNTAX: [RegExp, string][] = [
  // Only with `var`: `export` is no keyword in Godot 4, so `export("user://x.json")` may call a method of that name.
  [/^export(?:\s+|\s*\(.*\)\s*)(?:onready\s+)?var\b/, "`export var` is `@export var` in Godot 4"],
  [/^onready\s+var\b/, "`onready var` is `@onready var` in Godot 4"],
  [/^tool\s*$/, "`tool` is `@tool` in Godot 4"],
  [/\bsetget\b/, "`setget` is gone in Godot 4; use `var x: T: set = _set_x, get = _get_x` or set()/get blocks"],
  [/\byield\s*\(/, "`yield()` is `await` in Godot 4, e.g. `await get_tree().create_timer(1.0).timeout`"],
  [/^(remote|master|puppet|remotesync|mastersync|puppetsync|sync|slave)\s+(func|var)\b/, "network keywords are `@rpc(...)` annotations in Godot 4"],
  [/\bfuncref\s*\(/, "`funcref()` is a Callable in Godot 4: `object.method` or `Callable(object, \"method\")`"],
  [/\bconnect\(\s*"[^"]*"\s*,\s*[^,()"]+\s*,\s*"[^"]*"/, "`connect(\"signal\", target, \"method\")` is `signal_name.connect(target.method)` in Godot 4"],
  [/^\.[A-Za-z_]\w*\s*\(/, "`.method()` super calls are `super.method()` in Godot 4"],
];

/** Godot 3 members that moved to another class in Godot 4. */
export const MOVED: Record<string, string> = {
  "OS.get_ticks_msec": "Time.get_ticks_msec()",
  "OS.get_ticks_usec": "Time.get_ticks_usec()",
  "OS.get_unix_time": "Time.get_unix_time_from_system()",
  "OS.get_system_time_msecs": "int(Time.get_unix_time_from_system() * 1000)",
  "OS.get_datetime": "Time.get_datetime_dict_from_system()",
  "OS.get_date": "Time.get_date_dict_from_system()",
  "OS.get_time": "Time.get_time_dict_from_system()",
  "OS.window_fullscreen": "DisplayServer.window_set_mode()",
  "OS.window_size": "DisplayServer.window_get_size() / window_set_size()",
  "OS.window_position": "get_window().position",
  "OS.min_window_size": "get_window().min_size",
  "OS.max_window_size": "get_window().max_size",
  "OS.window_borderless": "get_window().borderless",
  "OS.set_window_title": "DisplayServer.window_set_title() or get_window().title",
  "OS.get_screen_size": "DisplayServer.screen_get_size()",
  "OS.vsync_enabled": "DisplayServer.window_set_vsync_mode()",
  "Engine.editor_hint": "Engine.is_editor_hint()",
  "OS.get_system_time_secs": "int(Time.get_unix_time_from_system())",
  "OS.set_window_fullscreen": "get_window().mode = Window.MODE_FULLSCREEN (Window.MODE_WINDOWED to leave it)",
  "OS.window_maximized": "get_window().mode = Window.MODE_MAXIMIZED",
  "OS.set_window_resizable": "get_window().unresizable = not b",
  "OS.set_window_size": "DisplayServer.window_get_size() / window_set_size()",
  "OS.get_window_size": "DisplayServer.window_get_size() / window_set_size()",
  "OS.set_use_vsync": "DisplayServer.window_set_vsync_mode()",
  "OS.get_screen_dpi": "DisplayServer.screen_get_dpi()",
  "OS.get_clipboard": "DisplayServer.clipboard_get()",
  "OS.set_clipboard": "DisplayServer.clipboard_set()",
  "Input.get_mouse_speed": "Input.get_last_mouse_velocity()",
  "Array.invert": "reverse() on the same array",
  "JSON.print": "JSON.stringify()",
};

/**
 * Godot 3 global functions removed without a one-to-one rename, so Godot's rename table does not know them.
 * `canvas` marks functions that only mean this on a CanvasItem.
 */
export const REMOVED_FUNCTIONS: Record<string, { to: string; canvas?: boolean }> = {
  to_json: { to: "JSON.stringify(v)" },
  parse_json: { to: "JSON.parse_string(s)" },
  polar2cartesian: { to: "Vector2.from_angle(a) * r" },
  cartesian2polar: { to: "Vector2(x, y).length() and Vector2(x, y).angle()" },
  ColorN: { to: 'Color("red") or Color.RED' },
  update: { to: "queue_redraw()", canvas: true },
};

/**
 * Godot 3 classes removed without a simple one-to-one rename, or whose replacement is abstract.
 */
export const REMOVED_CLASSES: Record<string, { to: string; onlyNew?: boolean }> = {
  File: { to: "FileAccess.open(path, mode)" },
  Directory: { to: "DirAccess.open(path)", onlyNew: true },
};

/** `.instance()` is Godot 3's PackedScene call. Scripts may define their own `instance()`, so see checkScriptApi. */
const PACKED_INSTANCE = /\.instance\(\s*\)/;

// A string literal is a name only when it is the whole argument: `"move_" + dir` and `"p%d_jump" % id` are computed
// names, so the literal must be followed by `,` or `)`.
const INPUT_ONE = /\b(?:is_action_pressed|is_action_just_pressed|is_action_just_released|is_action_released|get_action_strength|get_action_raw_strength|is_action|action_press|action_release)\s*\(\s*&?"([^"]+)"(?=\s*[,)])/g;
const INPUT_AXIS = /\bget_axis\s*\(\s*&?"([^"]+)"\s*,\s*&?"([^"]+)"(?=\s*[,)])/g;
const INPUT_VECTOR = /\bget_vector\s*\(\s*&?"([^"]+)"\s*,\s*&?"([^"]+)"\s*,\s*&?"([^"]+)"\s*,\s*&?"([^"]+)"(?=\s*[,)])/g;
const SIGNAL_BY_NAME = /(^|[^.\w])(emit_signal|connect|disconnect|is_connected)\s*\(\s*&?"([^"]+)"(?=\s*[,)])/g;
const ADD_USER_SIGNAL = /\badd_user_signal\s*\(\s*&?"([^"]+)"/g;

export interface ApiCheckOptions {
  /** Project uses C# or GDExtension, so unknown class names may be real. */
  foreignClasses: boolean;
  inputActions: Set<string>;
  /** An action is added under a name built at runtime, so a name that is not in the Input Map may still exist. */
  inputActionsOpen?: boolean;
  /** The project moves to Godot 4.7 from an older release: also report what only may break (see checks/version.ts). */
  migrating?: boolean;
}

export function checkScriptApi(pm: ProjectModel, path: string, options: ApiCheckOptions): Finding[] {
  const script = pm.data.scripts.get(path);
  const top = pm.scripts.get(path);
  if (!script || !top) return [];
  const out: Finding[] = [];
  const seen = new Set<string>();
  const report = (rule: string, line: number, message: string, severity?: Finding["severity"]) => {
    const key = `${rule}|${line}|${message}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(finding(rule, path, line, message, severity));
  };
  const api = pm.api;
  /** The release the project is checked against, as the messages name it. */
  const godot = `Godot ${api.minor}`;

  const typeLabel = (type: GType): string =>
    type.kind === "native" ? type.name : type.kind === "script" ? (type.model.name ?? type.model.path) : "enum";

  /** `on` is the class the member is looked up on, which decides a force call's name (add_force) in 2D or 3D. */
  const renameHint = (name: string, kind: "type" | "member" | "function", on?: GType): string => {
    const r = kind === "type" ? api.renamedClass(name) : api.renamedMember(name, on && on.kind !== "enum" ? (on.kind === "native" ? on.name : pm.nativeOf(on.model)) : undefined);
    return r ? ` In Godot 4 it is \`${r.to}\` (Godot 3 name).${r.note ? ` ${r.note}` : ""}` : "";
  };

  /**
   * True when a script in the chain (or around an inner class) extends something that does not resolve: a missing
   * file, or one only the shipped game holds. Its constants, enums and inner classes are unknown, so names that could
   * come from it are not reported; the base itself is reported once (or not at all when the game ships it).
   */
  const unresolvedBase = (model: ClassModel): boolean => {
    for (let scope: ClassModel | undefined = model; scope; scope = scope.owner) {
      if (pm.chain(scope).some((c) => c.extendsRaw && !c.parent && !c.renamedBase && !pm.resolveClassRef(c.extendsRaw, c))) return true;
    }
    return false;
  };
  /** A constant alias of a script, `const Flight = preload("res://missing.gd")`: a broken path is reported on its own. */
  const isConstAlias = (name: string, from: ClassModel): boolean => {
    const head = name.split(".")[0]!;
    for (let scope: ClassModel | undefined = from; scope; scope = scope.owner) {
      const aliases = (c: ClassModel) =>
        c.outline.constants.some((k) => k.name === head && !k.type && /=\s*(?:pre)?load\(/.test(pm.lineAt(c.script, k.line)?.text ?? ""));
      if (pm.chain(scope).some(aliases)) return true;
    }
    return false;
  };

  /**
   * Constants declared in the function being checked, with what they hold. One that holds a script or a class
   * (`const Bullet = preload("res://bullet.gd")`, `const Inner = Sub`) is a type name in the rest of the function.
   */
  let localConsts = new Map<string, GType | undefined>();
  /** The type a local constant names, when it names one (a script, class or enum); undefined when it is not known. */
  const localTypeName = (name: string): GType | undefined => {
    const t = localConsts.get(name.split(".")[0]!);
    return t && (t.kind === "enum" || (t.kind === "script" && t.meta)) && !name.includes(".") ? t : undefined;
  };

  // --- type names -------------------------------------------------------
  const checkTypeName = (raw: string | undefined, line: number, from: ClassModel) => {
    if (!raw) return;
    for (const name of raw.split(/[[\],\s]+/).filter(Boolean)) {
      if (pm.resolveTypeName(name, from) || name === "void" || name === "Variant") continue;
      // A local constant that holds a script or class, or one whose value is unknown (a broken preload is reported on its own).
      const head = name.split(".")[0]!;
      if (localConsts.has(head) && (localConsts.get(head) === undefined || localTypeName(head))) continue;
      if (options.foreignClasses) continue;
      const hint = renameHint(name, "type");
      if (!hint && (isConstAlias(name, from) || unresolvedBase(from))) continue;
      const version = versionNote(api, name);
      const near = hint || version ? "" : suggest(name, [...api.classes.keys(), ...pm.classNames.keys()]);
      report("api/unknown-type", line, `Type "${name}" does not exist in ${godot} or this project.${version}${hint}${near}`);
    }
  };

  /** `extends "res://x.gd"` where only the shipped game holds x.gd (a .pck file list): it exists, its code is unknown. */
  const shippedScript = (model: ClassModel): boolean => {
    const raw = model.extendsRaw!.trim().replace(/^"|"$/g, "");
    if (!/^(res:\/\/|\.\.?\/)|\.gd$/.test(raw)) return false;
    return pm.data.shipped.has(resolveResPath(model.path, raw.split(/(?<=\.gd)\./)[0]!));
  };

  for (const model of pm.modelsOf(path)) {
    if (model.extendsRaw && !pm.resolveClassRef(model.extendsRaw, model) && !options.foreignClasses && !shippedScript(model)) {
      const line = model.owner ? model.firstLine : (script.logicalLines.find((l) => /^(@\w+\s+)*(class_name\b.*\b)?extends\b/.test(l.text))?.line ?? 1);
      const name = model.extendsRaw.replace(/^"|"$/g, "");
      const hint = renameHint(name, "type");
      report("api/unknown-type", line, `Cannot extend "${name}": it does not exist in ${godot} or this project.${versionNote(api, name)}${hint}`);
    }
    for (const fn of model.outline.functions) {
      for (const p of [...fn.params, ...(fn.rest ? [fn.rest] : [])]) checkTypeName(p.type, fn.line, model);
      checkTypeName(fn.returnType, fn.line, model);
    }
    const checkNodeMembers = !options.foreignClasses && !unresolvedBase(model);
    const nativeBase = pm.nativeOf(model);
    const isNodeClass = api.inheritsFrom(nativeBase, "Node");

    const checkRedefine = (name: string, line: number) => {
      if (!checkNodeMembers) return;
      const entry = api.member(nativeBase, name).find((e) => e.kind === "property" || e.kind === "signal" || e.kind === "constant");
      if (entry) {
        report(
          "api/redefines-native-member",
          line,
          `Member "${name}" redefined (original in native class '${entry.owner}'): remove it to use the inherited ${entry.kind}, or rename it.`,
        );
      }
    };

    for (const v of model.outline.variables) {
      checkTypeName(v.type, v.line, model);
      if (v.exportAnnotation === "@export" && !v.type && !v.hasDefault && !v.inferred) {
        report(
          "api/export-without-type",
          v.line,
          `"@export var ${v.name}" needs a type or a default value: Godot 4 cannot infer an export's type without an initializer.`,
        );
      }
      if (checkNodeMembers && !isNodeClass) {
        if (v.onready) {
          report("api/node-only-member", v.line, '"@onready" can only be used in classes that inherit "Node".');
        }
        if (v.exportAnnotation && v.type) {
          const resolved = pm.resolveTypeName(v.type, model);
          const typeIsNode =
            resolved?.kind === "native"
              ? api.inheritsFrom(resolved.name, "Node")
              : resolved?.kind === "script"
                ? api.inheritsFrom(pm.nativeOf(resolved.model), "Node")
                : false;
          if (typeIsNode) {
            report(
              "api/node-only-member",
              v.line,
              `Node export is only supported in Node-derived classes, but the current class inherits "${nativeBase}".`,
            );
          }
        }
      }
      checkRedefine(v.name, v.line);
    }
    for (const c of model.outline.constants) {
      checkTypeName(c.type, c.line, model);
      checkRedefine(c.name, c.line);
    }
    for (const s of model.outline.signals) {
      for (const p of s.params) checkTypeName(p.type, s.line, model);
      checkRedefine(s.name, s.line);
    }
  }

  const source = pm.data.sources.get(path) ?? "";
  const duckTyped = new Set([...source.matchAll(/\b(?:has_method|has_signal|has_meta)\s*\(\s*&?"(\w+)"/g)].map((m) => m[1]!));
  /** Node paths the script tests with has_node() first: they may be missing on purpose. */
  const testedNodes = new Set([...source.matchAll(/\bhas_node\s*\(\s*[\^&]?"([^"]+)"/g)].map((m) => m[1]!));
  /** Signals that a script adds at runtime with add_user_signal(), in it or in a script it extends. */
  const runtimeSignals = (model: ClassModel): Set<string> =>
    new Set(pm.chain(model).flatMap((c) => [...(pm.data.sources.get(c.path) ?? "").matchAll(ADD_USER_SIGNAL)].map((m) => m[1]!)));
  // Without a receiver type, `x.instance()` is Godot 3 only when no script (or foreign class) in the project defines `instance`.
  let definesInstance: boolean | undefined;
  const hasInstanceMethod = (): boolean =>
    (definesInstance ??= options.foreignClasses || [...pm.allModels()].some((m) => m.outline.functions.some((f) => f.name === "instance")));
  /** Signals that any script of the project adds with add_user_signal(), on any object. */
  let addedSignals: Set<string> | undefined;
  const userSignals = (): Set<string> =>
    (addedSignals ??= new Set([...pm.data.sources.values()].flatMap((src) => [...src.matchAll(ADD_USER_SIGNAL)].map((m) => m[1]!))));
  /**
   * True when an object of this type can carry a script that defines _get(), _set() or _get_property_list(), so set()
   * and get() can reach names no class declares: the type's own script chain, a script below it, or (for an engine type)
   * a script on a related engine class.
   */
  const dynamicBelow = (type: GType): boolean => {
    if (type.kind === "enum") return false;
    if (type.kind === "script") return pm.chain(type.model).some((c) => c.dynamic) || [...pm.allModels()].some((m) => m.dynamic && pm.chain(m).includes(type.model));
    return [...pm.allModels()].some((m) => m.dynamic && (api.inheritsFrom(pm.nativeOf(m), type.name) || api.inheritsFrom(type.name, pm.nativeOf(m))));
  };
  /** True when the type declares a signal of this name (an engine class can have a method and a signal of one name). */
  const hasSignal = (type: GType, name: string): boolean => {
    if (type.kind === "enum") return false;
    if (type.kind === "script" && pm.chain(type.model).some((c) => c.outline.signals.some((x) => x.name === name))) return true;
    return api.member(type.kind === "native" ? type.name : pm.nativeOf(type.model), name).some((e) => e.kind === "signal");
  };

  // --- per statement ----------------------------------------------------
  let currentFn: FunctionInfo | undefined;
  let locals = new Map<string, GType | undefined>();
  /** Locals whose static type is Variant: untyped parameters, `var x` without a value, loop variables over untyped collections. */
  let variants = new Set<string>();
  /** Locals that are an untyped Array or Dictionary: their elements are Variant. */
  let containers = new Set<string>();
  /** Locals declared without a type or as Variant (`var t = Thread.new()`): their type is a guess, they can hold anything later. */
  let weakLocals = new Set<string>();
  let currentTokens: Token[] = [];
  let currentOpen = 0;
  /** True while the whole statement is analysed, so a chain at its start can be an assignment target. */
  let statementLevel = false;

  for (const ll of splitStatements(script.logicalLines)) {
    const scope = pm.scopeAt(path, ll.line);
    if (!scope) continue;
    const { model, fn } = scope;
    if (fn !== currentFn) {
      currentFn = fn;
      locals = new Map();
      localConsts = new Map();
      variants = new Set();
      containers = new Set();
      weakLocals = new Set();
      for (const p of fn?.params ?? []) {
        locals.set(p.name, p.type ? pm.typeFromAnnotation(p.type, model) : p.inferred && p.default ? pm.literalType(p.default, model) : undefined);
        if (!p.type && !p.inferred) variants.add(p.name);
        else if (p.type === "Variant") variants.add(p.name);
        else if (p.type === "Array" || p.type === "Dictionary") containers.add(p.name);
      }
      // The rest parameter is always an Array (Godot allows no other type, and no typed Array): its elements are Variant.
      if (fn?.rest) {
        locals.set(fn.rest.name, native("Array"));
        containers.add(fn.rest.name);
      }
    }

    // Matched on the blanked code, so words inside string literals are not syntax.
    let godot3Here = false;
    for (const [re, message] of GODOT3_SYNTAX) {
      if (!re.test(ll.code)) continue;
      report("api/godot3-syntax", ll.line, `Godot 3 syntax: ${message}.`);
      godot3Here = true;
    }
    if (PACKED_INSTANCE.test(ll.code) && !hasInstanceMethod()) {
      report("api/godot3-syntax", ll.line, "Godot 3 syntax: `PackedScene.instance()` is `instantiate()` in Godot 4.");
    }
    for (const name of options.inputActionsOpen ? [] : inputActions(ll.text)) {
      if (!options.inputActions.has(name) && !name.startsWith("ui_")) {
        report("api/unknown-input-action", ll.line, `Input action "${name}" is not in the Input Map.${suggest(name, [...options.inputActions])}`);
      }
    }

    const selfType: GType = { kind: "script", model, meta: false };
    /** A signal named in a string on the script itself: `connect("died", f)`, `self.emit_signal("died")`. */
    const selfSignal = (name: string) => {
      const member = pm.memberOf(selfType, name);
      if (!member && !model.dynamic && !runtimeSignals(model).has(name)) {
        report("api/unknown-signal", ll.line, `Signal "${name}" is not declared on this class or its parents.${suggestSignals(pm, selfType, name)}`);
      } else if (member && member.kind !== "signal" && !hasSignal(selfType, name)) {
        report("api/unknown-signal", ll.line, `"${name}" is a ${member.kind}, not a signal.`);
      }
    };
    for (const m of ll.text.matchAll(SIGNAL_BY_NAME)) selfSignal(m[3]!);

    const { annotations, rest } = splitAnnotations(ll.code);
    const offset = ll.code.length - rest.length;
    const analyze = (from: number, to = rest.length) => analyzeExpr(rest.slice(from, to), offset + from);

    let m: RegExpExecArray | null;
    if ((m = /^(static\s+)?func\b/.exec(rest))) {
      const open = rest.indexOf("(");
      if (open < 0) continue;
      const close = matchingParen(rest, open);
      const colon = rest.indexOf(":", close);
      if (colon >= 0 && rest.slice(colon + 1).trim() !== "") analyze(colon + 1);
      continue;
    }
    if ((m = /^(static\s+)?var\s+([A-Za-z_]\w*)\s*(?::\s*([^=]*?))?\s*(:?=)\s*/.exec(rest))) {
      const body = rest.slice(m[0].length).replace(/:\s*$/, "");
      const inferred = /:\s*=\s*$/.test(m[0]) && !m[3]?.trim();
      if (inferred) {
        checkInferVariant(m[2]!, body, ll.line);
        if (fn) checkInferFromVariant(m[2]!, body, ll.line);
      }
      if (fn) trackVariant(m[2]!, m[3]?.trim() || undefined, inferred ? body : undefined, true);
      const result = analyzeExpr(body, offset + m[0].length);
      if (fn && !annotations.length) {
        checkTypeName(m[3]?.trim() || undefined, ll.line, model);
        const declared = m[3]?.trim() ? annotationType(m[3].trim()) : undefined;
        locals.set(m[2]!, declared ?? result ?? pm.literalType(textOf(ll, offset + m[0].length, body.length), model));
        if ((!m[3]?.trim() && !inferred) || m[3]?.trim() === "Variant") weakLocals.add(m[2]!);
        else weakLocals.delete(m[2]!);
      }
      continue;
    }
    if ((m = /^(static\s+)?var\s+([A-Za-z_]\w*)\s*(?::\s*([^=:]*))?\s*:?\s*$/.exec(rest))) {
      if (fn) trackVariant(m[2]!, m[3]?.trim(), undefined, false);
      if (fn) {
        checkTypeName(m[3]?.trim() || undefined, ll.line, model);
        locals.set(m[2]!, m[3]?.trim() ? annotationType(m[3].trim()) : undefined);
        weakLocals.delete(m[2]!);
      }
      continue;
    }
    if ((m = /^const\s+([A-Za-z_]\w*)\s*(?::\s*([^=]*?))?\s*:?=\s*/.exec(rest))) {
      const result = analyzeExpr(rest.slice(m[0].length), offset + m[0].length);
      if (fn) {
        const value = ll.text.slice(offset + m[0].length).trim();
        // `const Bullet = preload("res://bullet.gd")` or `const Inner = Sub`: the constant holds a script or class.
        const held = m[2]?.trim() ? undefined : constHeld(value);
        localConsts.set(m[1]!, held);
        locals.set(m[1]!, m[2]?.trim() ? pm.typeFromAnnotation(m[2].trim(), model) : (result ?? held));
        weakLocals.delete(m[1]!);
      }
      continue;
    }
    if ((m = /^for\s+([A-Za-z_]\w*)\s*(?::\s*([\w.[\], ]+?))?\s+in\s+/.exec(rest))) {
      checkTypeName(m[2]?.trim() || undefined, ll.line, model);
      if (!m[2]?.trim() && variantElements(rest.slice(m[0].length))) variants.add(m[1]!);
      else variants.delete(m[1]!);
      containers.delete(m[1]!);
      weakLocals.delete(m[1]!);
      locals.set(m[1]!, m[2]?.trim() ? pm.typeFromAnnotation(m[2].trim(), model) : undefined);
      analyze(m[0].length);
      continue;
    }
    if (/^(signal|class_name|extends|enum|class)\b/.test(rest)) continue;
    if ((m = /^(set|get)\b\s*(\([^)]*\))?\s*:/.exec(rest))) {
      if (m[2]) for (const name of m[2].slice(1, -1).split(",")) locals.set(name.split(":")[0]!.trim(), undefined);
      analyze(m[0].length);
      continue;
    }
    // A bare constant name on the left of an assignment: Godot stops with "Cannot assign a new value to a constant".
    // `rest` is the blanked code, so a string or comment holding `MAX_HEALTH = 1` is not syntax here, and the
    // declaration branches above have already taken `const MAX_HEALTH = 100`. A local variable or parameter of the
    // same name shadows the constant; a local constant does not. Only this class's own constants count, so an
    // inner class's constant is not assigned to from out here (and `X[0] = 1` is left alone: the name must be
    // followed straight by the operator).
    const assignToConstant = (name: string) =>
      report(
        "api/assign-to-constant",
        ll.line,
        `"${name}" is a constant, and Godot cannot assign a new value to a constant. Make it a \`var\`, or stop assigning to it.`,
      );
    if ((m = /^([A-Za-z_]\w*)\s*(?:\*\*=|<<=|>>=|[-+*/%&|^]=|=(?!=))/.exec(rest))) {
      const name = m[1]!;
      const shadowed = locals.has(name) && !localConsts.has(name);
      if (!shadowed && (localConsts.has(name) || model.outline.constants.some((c) => c.name === name))) {
        assignToConstant(name);
      }
    }
    // The same assignment through a receiver: `self.MAX_HEALTH = 150`, `Other.MAX_HEALTH = 150`. The receiver
    // must resolve confidently to a script class whose constants are known — `self`, a class_name, an inner
    // class, a constant holding a preloaded script, an autoload, or a typed/inferred local or member holding
    // an instance. Anything else (an untyped local that could hold another type later, an unknown name, a
    // chain through an instance member) stays quiet rather than risk a false alarm. A parameter or local
    // named like the constant does not shadow `self.X`, so that still fires.
    if ((m = /^([A-Za-z_]\w*(?:\s*\.\s*[A-Za-z_]\w*)+)\s*(?:\*\*=|<<=|>>=|[-+*/%&|^]=|=(?!=))/.exec(rest))) {
      const parts = m[1]!.split(".").map((p) => p.trim());
      const name = parts[parts.length - 1]!;
      const receiver = parts.slice(0, -1);
      const head = receiver[0]!;
      let recvType: GType | undefined;
      if (receiver.length === 1 && head === "self") {
        if (!fn?.static) recvType = selfType;
      } else if (receiver.length === 1 && localConsts.has(head)) {
        const held = localConsts.get(head);
        if (held?.kind === "script") recvType = held;
      } else if (receiver.length === 1 && locals.has(head)) {
        const t = locals.get(head);
        if (t?.kind === "script" && !weakLocals.has(head) && !variants.has(head) && !containers.has(head)) recvType = t;
      } else if (!locals.has(head) && !localConsts.has(head)) {
        const member = receiver.length === 1 ? pm.memberOf(selfType, head) : undefined;
        if (member) {
          if ((member.kind === "property" || member.kind === "constant" || member.kind === "class") && member.type?.kind === "script") {
            recvType = member.type;
          }
        } else if (receiver.length > 1 || !member) {
          const t = pm.resolveTypeName(receiver.join("."), model, true);
          if (t?.kind === "script") recvType = t;
        }
      }
      if (recvType?.kind === "script") {
        const member = pm.memberOf(recvType, name);
        // Only a script constant counts: a native class constant of the same name is another rule's business,
        // and memberOf finds a script variable or function of the name first when one shadows it.
        if (member?.kind === "constant" && pm.chain(recvType.model).some((c) => c.id === member.owner)) {
          assignToConstant(name);
        }
      }
    }
    statementLevel = true;
    analyze(0);
    statementLevel = false;

    /** The type a type annotation in the function names: as anywhere in the class, or a local constant that holds a script. */
    function annotationType(annotation: string): GType | undefined {
      const local = localTypeName(annotation);
      if (local) return local.kind === "enum" ? native("int") : { ...local, meta: false };
      return pm.typeFromAnnotation(annotation, model);
    }

    /** What the value of a local constant holds, as far as it is known. */
    function constHeld(value: string): GType | undefined {
      if (!/^[A-Za-z_]\w*$/.test(value)) return pm.literalType(value, model);
      if (localConsts.has(value)) return localConsts.get(value);
      const t = pm.resolveTypeName(value, model, true);
      // An engine class is no constant expression in Godot (`const L = Label` does not compile), so it names no type.
      return t?.kind === "native" ? { ...t, meta: false } : t;
    }

    function textOf(line: LogicalLine, from: number, length: number): string {
      return line.text.slice(from, from + length);
    }

    /** Remembers what a local's static type says about Variant: the type written, or the value of `:=`. */
    function trackVariant(name: string, annotation: string | undefined, inferredFrom: string | undefined, hasValue: boolean): void {
      variants.delete(name);
      containers.delete(name);
      if (annotation === "Variant" || (!annotation && !hasValue)) variants.add(name);
      else if (annotation === "Array" || annotation === "Dictionary" || (!annotation && inferredFrom !== undefined && /^[[{]/.test(inferredFrom.trim()))) containers.add(name);
      else if (!annotation && inferredFrom === undefined && hasValue) containers.add(name);
    }

    /** True when the elements of a `for` loop's collection have no static type: a literal array or an untyped Array or Dictionary. */
    function variantElements(iterable: string): boolean {
      const e = iterable.replace(/:\s*$/, "").trim();
      if (e.startsWith("[")) return true;
      const id = /^([A-Za-z_]\w*)(?:\s*\.\s*(?:keys|values)\s*\(\s*\))?$/.exec(e);
      if (!id) return false;
      const name = id[1]!;
      if (variants.has(name) || containers.has(name)) return true;
      if (locals.has(name)) return false;
      const member = model.outline.variables.find((v) => v.name === name);
      return Boolean(member && (member.type === "Array" || member.type === "Dictionary" || (!member.type && !member.inferred && member.hasDefault)));
    }

    /**
     * `var x := site.x + 1.0` where `site` is a Variant: Godot cannot infer a type from a Variant and stops with
     * "Cannot infer the type of "x" variable because the value doesn't have a set type". Found three times in one
     * project: loop variables over literal arrays, and Dictionary access.
     */
    function checkInferFromVariant(name: string, code: string, line: number): void {
      const expr = code.trim();
      if (/\b(?:as|if|and|or|not|in|is)\b|==|!=|<|>/.test(expr.replace(/"[^"]*"/g, '""'))) return;
      // `"name_%d" % v` formats a String: the result has a type whatever v is.
      if (/^[&^]?(["'])(?:\\.|(?!\1).)*\1\s*%/.test(expr)) return;
      for (const operand of topLevelOperands(expr)) {
        const chain = /^([A-Za-z_]\w*)((?:\s*(?:\.\s*[A-Za-z_]\w*|\[[^\]]*\]))*)$/.exec(operand.replace(/^[-+]\s*/, ""));
        if (!chain) continue;
        const [, root, access] = chain as unknown as [string, string, string];
        const member = locals.has(root) ? undefined : model.outline.variables.find((v) => v.name === root);
        const memberContainer = Boolean(member && (member.type === "Array" || member.type === "Dictionary"));
        let why: string | undefined;
        if (variants.has(root)) why = `"${root}" has no static type (it is a Variant)`;
        else if (access.trim().startsWith("[") && (containers.has(root) || memberContainer)) why = `an element of the untyped Array or Dictionary "${root}" is a Variant`;
        if (!why) continue;
        report("api/infer-variant", line, `Cannot infer the type of "${name}": ${why}, so "${operand.trim()}" has no type. Give "${name}" a type (var ${name}: float = ...) or type the collection (Array[Vector3], for p: Vector3 in ...).`);
        return;
      }
    }

    /** Walks one expression; returns its type when the whole expression is a single chain. */
    /** `var x := abs(v)`: Godot cannot infer a type from a function that returns Variant, and stops with an error. */
    function checkInferVariant(name: string, code: string, line: number): void {
      const call = /^([a-z_]\w*)\s*\(/.exec(code.trim());
      if (!call || !VARIANT_FUNCTIONS.has(call[1]!) || closeParenAt(code.trim(), call[0].length - 1) !== code.trim().length - 1) return;
      if (pm.chain(model).some((c) => c.outline.functions.some((f) => f.name === call[1]))) return;
      const typed = TYPED_VERSIONS[call[1]!];
      report(
        "api/infer-variant",
        line,
        `Cannot infer the type of "${name}": ${call[1]}() returns Variant. Give it a type${typed ? ` or use ${typed}` : ""}.`,
      );
    }

    /**
     * `x is T` and `x as T` where the static type of x can never be a T: two Godot classes where neither inherits from
     * the other, a class and a built-in type, or (for `is` only) two different built-in types. Godot stops with a parse
     * error on these; each case was checked against Godot 4.7.2. Script types are left out:
     * a node may carry a script that extends a base class of the node's own class.
     */
    function checkTypeTest(op: string, expr: string, from: GType, targetName: string): void {
      const to = pm.typeFromAnnotation(targetName, model);
      if (from.kind !== "native" || to?.kind !== "native" || from.meta || to.meta) return;
      const a = from.name;
      const b = to.name;
      if (a === b) return;
      const valueA = VALUE_TYPES.has(a);
      const valueB = VALUE_TYPES.has(b);
      const classA = !valueA && pm.api.getClass(a) !== undefined;
      const classB = !valueB && pm.api.getClass(b) !== undefined;
      if (!(valueA || classA) || !(valueB || classB)) return;
      if (classA && classB && (pm.api.inheritsFrom(a, b) || pm.api.inheritsFrom(b, a))) return;
      // `as` between two built-in types converts (float as int, String as StringName); only `is` cannot match.
      if (op === "as" && valueA && valueB) return;
      const message =
        op === "as"
          ? `Invalid cast: "${expr}" has type ${a}, which can never be converted to ${b}. Godot stops with a parse error.`
          : `"${expr}" has type ${a}, so "${expr} is ${b}" can never be true${classA && classB ? " (neither class inherits from the other)" : ""}. Godot stops with a parse error.`;
      report("api/impossible-type-test", ll.line, message);
    }

    function analyzeExpr(code: string, base: number): GType | undefined {
      const tokens = tokenize(code);
      let whole: GType | undefined;
      // The last name chain, so `x is T` / `x as T` can compare the type of x with T.
      let lastChain: { start: number; end: number; type?: GType } | undefined;
      for (let k = 0; k < tokens.length; k++) {
        const tok = tokens[k]!;
        const prev = tokens[k - 1]?.t;
        if (prev === "." || prev === "@") continue;
        // Lambda, also a named one (`func doubler(x): ...`, the name is only for debugging): its parameters are locals of unknown type.
        const lambdaOpen = tok.t !== "func" ? -1 : tokens[k + 1]?.t === "(" ? k + 1 : isIdent(tokens[k + 1]?.t) && tokens[k + 2]?.t === "(" ? k + 2 : -1;
        if (lambdaOpen >= 0) {
          const close = closeIndex(tokens, lambdaOpen);
          for (let p = lambdaOpen + 1; p < close; p++) if (isIdent(tokens[p]!.t) && tokens[p - 1]!.t !== ":") locals.set(tokens[p]!.t, undefined);
          k = close;
          continue;
        }
        if ((tok.t === "is" || tok.t === "as") && isIdent(tokens[k + 1]?.t)) {
          let name = tokens[k + 1]!.t;
          let j = k + 1;
          while (tokens[j + 1]?.t === "." && isIdent(tokens[j + 2]?.t)) {
            name += `.${tokens[j + 2]!.t}`;
            j += 2;
          }
          if (tok.t === "is" && name === "not") continue;
          checkTypeName(name, ll.line, model);
          if (lastChain && lastChain.end === k - 1 && lastChain.type) checkTypeTest(tok.t, tokens.slice(lastChain.start, k).map((t) => t.t).join(""), lastChain.type, name);
          k = j;
          continue;
        }
        // `var x` in a match pattern (`[var x, var y]:`) binds a local.
        if (prev === "var" && isIdent(tok.t)) {
          locals.set(tok.t, undefined);
          continue;
        }
        // funcref() is already reported as Godot 3 syntax above. Treat its name as a
        // legacy construct rather than also reporting it as an unknown function.
        if (tok.t === "funcref" && tokens[k + 1]?.t === "(") continue;
        const startsChain =
          (isIdent(tok.t) && (!KEYWORDS.has(tok.t) || tok.t === "self" || tok.t === "super")) ||
          tok.t.startsWith("$") ||
          (tok.t.startsWith("%") && tok.t.length > 1);
        if (!startsChain) continue;
        // `{key = value}` dictionary keys are not names.
        if (tokens[k + 1]?.t === "=" && (prev === "{" || prev === ",")) continue;
        const type = walkChain(tokens, k, base);
        lastChain = { start: k, end: type.end, type: type.value?.type };
        if (k === 0) whole = type.end === tokens.length - 1 ? type.value?.type : undefined;
      }
      return whole;
    }

    function walkChain(tokens: Token[], k: number, base: number): { value?: Value; end: number } {
      const t0 = tokens[k]!.t;
      let j = k;
      let value: Value | undefined;
      if (t0 === "self") {
        // `self.x` is checked like any typed value: the node may be a subclass of the script's base.
        value = { type: selfType, exact: false };
      } else if (t0 === "super") {
        if (tokens[k + 1]?.t === "(") {
          // `super(...)` calls this same function on the parent: its value is what that returns.
          const parentType: GType | undefined = model.parent ? { kind: "script", model: model.parent, meta: false } : undefined;
          const found = fn && parentType ? pm.memberOf(parentType, fn.name) : undefined;
          value = found?.kind === "method" && (found.type?.kind === "native" || found.type?.kind === "script") ? { type: found.type, exact: false } : undefined;
          j = closeIndex(tokens, k + 1);
        } else {
          // An unknown base (a missing script) leaves `super` unknown too.
          value = model.parent
            ? { type: { kind: "script", model: model.parent, meta: false }, exact: true }
            : model.dynamic && model.extendsRaw
              ? undefined
              : { type: native(pm.nativeOf(model)), exact: true };
        }
      } else if (t0.startsWith("$") || t0.startsWith("%")) {
        value = nodeRef(t0.startsWith("%") ? "%" : "$", nodeText(tokens[k]!, base));
      } else if (tokens[k + 1]?.t === "(") {
        const close = closeIndex(tokens, k + 1);
        value = selfCall(t0, tokens, k, base);
        j = close;
      } else {
        value = resolveName(t0, tokens[k + 1]?.t === ".", tokens[k + 2]?.t === "new");
        if (!locals.has(t0) && !KEYWORDS.has(t0)) afterProperty({ type: selfType, exact: false }, t0, tokens, k, k);
      }

      while (tokens[j + 1]?.t === "." && isIdent(tokens[j + 2]?.t)) {
        const name = tokens[j + 2]!.t;
        const isCall = tokens[j + 3]?.t === "(";
        currentTokens = tokens;
        currentOpen = j + 3;
        const receiver = value;
        value = member(value, name, isCall);
        if (isCall) {
          imageUnitArgs(receiver, name, tokens, j + 3);
          engineCall(receiver, name, tokens, j + 3, base);
          namedMember(receiver, name, tokens, j + 3, base, t0 === "self" && j === k);
        } else afterProperty(receiver, name, tokens, k, j + 2);
        j = isCall ? closeIndex(tokens, j + 3) : j + 2;
        while (tokens[j + 1]?.t === "[") {
          j = closeIndex(tokens, j + 1);
          value = undefined;
        }
      }
      return { value, end: j };
    }

    /**
     * Godot 4.7 changes for a property read at tokens[at] (verified in 4.6.2 against 4.7.2):
     * - `obj.packed[i] = v` no longer calls the setter: on an engine property the write is lost, and a script
     *   variable's set() block does not run (GH-113228).
     * - keyboard and mouse events have device 16 and 32, so `event.device == 0` is never true for them (GH-116274).
     */
    function afterProperty(receiver: Value | undefined, name: string, tokens: Token[], start: number, at: number): void {
      const type = receiver?.type;
      if (!type || type.kind === "enum" || type.meta) return;
      const found = pm.memberOf(type, name);
      if (found?.kind !== "property") return;
      const engine = api.getClass(found.owner) !== undefined;
      if (statementLevel && start === 0 && tokens[at + 1]?.t === "[") {
        let e = closeIndex(tokens, at + 1);
        // `points[0].x = 1` writes into the element too.
        while (tokens[e + 1]?.t === "[" || (tokens[e + 1]?.t === "." && isIdent(tokens[e + 2]?.t) && tokens[e + 3]?.t !== "(")) {
          e = tokens[e + 1]!.t === "[" ? closeIndex(tokens, e + 1) : e + 2;
        }
        const packed = found.type?.kind === "native" && /^Packed\w+Array$/.test(found.type.name);
        if (packed && assignsAt(tokens, e + 1)) {
          const target = tokens.slice(start, at + 1).map((t) => t.t).join("");
          const owner = engine ? found.owner : undefined;
          if (owner) {
            report(
              "api/packed-element-write",
              ll.line,
              `In Godot 4.7 writing one element of ${owner}.${name} changes a copy: the ${owner} keeps the old array and nothing warns. Copy it, change the copy, assign it back: var p := ${target}; p[...] = ...; ${target} = p.`,
            );
          } else if (type.kind === "script" && hasSetter(pm, type.model, found.owner, name)) {
            report(
              "quality/packed-setter-skipped",
              ll.line,
              `In Godot 4.7 writing one element of "${name}" no longer runs its set() block (it did in 4.6): the array changes, but the setter's work (signals, redraws, saving) does not happen. Assign the whole array: var p := ${target}; p[...] = ...; ${target} = p.`,
            );
          }
        }
      }
      if (name === "device" && engine && (found.owner === "InputEvent" || api.inheritsFrom(found.owner, "InputEvent"))) deviceZero(type, tokens, start, at);
    }

    function deviceZero(type: GType, tokens: Token[], start: number, at: number): void {
      const after = (tokens[at + 1]?.t === "==" || tokens[at + 1]?.t === "!=") && tokens[at + 2]?.t === "0" && !/^[.[(]$/.test(tokens[at + 3]?.t ?? "");
      const before = (tokens[start - 1]?.t === "==" || tokens[start - 1]?.t === "!=") && tokens[start - 2]?.t === "0" && !/^[-+*/%.]$/.test(tokens[start - 3]?.t ?? "");
      if (!after && !before) return;
      if (/\bInputEventJoypad/.test(ll.code)) return;
      if (type.kind === "enum") return;
      const cls = type.kind === "native" ? type.name : pm.nativeOf(type.model);
      const keyOrMouse = (c: string) => c === "InputEventKey" || c === "InputEventMouse" || api.inheritsFrom(c, "InputEventMouse");
      const tested = /\bis\s+(InputEventKey|InputEventMouse\w*)\b/.exec(ll.code)?.[1];
      if (keyOrMouse(cls) || tested) {
        const which = keyOrMouse(cls) ? cls : tested!;
        const id = which === "InputEventKey" ? "DEVICE_ID_KEYBOARD (16)" : "DEVICE_ID_MOUSE (32)";
        report(
          "api/input-device-zero",
          ll.line,
          `In Godot 4.7 an ${which} has device InputEvent.${id}, not 0, so this comparison with 0 never matches a real ${which === "InputEventKey" ? "keyboard" : "mouse"} event. Compare with InputEvent.${id.split(" ")[0]} or test the event type.`,
        );
      } else if (options.migrating && (cls === "InputEvent" || cls === "InputEventWithModifiers" || cls === "InputEventFromWindow")) {
        report(
          "api/input-device-zero",
          ll.line,
          "Before Godot 4.7, device 0 meant keyboard, mouse or the first joypad; in 4.7 keyboard and mouse events have device InputEvent.DEVICE_ID_KEYBOARD (16) and DEVICE_ID_MOUSE (32). If this test means keyboard or mouse, test the event type or compare with those constants.",
          "info",
        );
      }
    }

    /** RichTextLabel.add_image()/update_image(): Godot 4.7 made width_unit and height_unit an ImageUnit enum, and a bool there is a parse error. */
    function imageUnitArgs(receiver: Value | undefined, name: string, tokens: Token[], open: number): void {
      const type = receiver?.type;
      if (type?.kind !== "native" || type.meta || (name !== "add_image" && name !== "update_image")) return;
      if (type.name !== "RichTextLabel" && !api.inheritsFrom(type.name, "RichTextLabel")) return;
      const args = splitArgs(tokens, open);
      const first = name === "add_image" ? 9 : 10;
      for (const i of [first, first + 1]) {
        const arg = args[i];
        if (arg?.length !== 1 || (arg[0]!.t !== "true" && arg[0]!.t !== "false")) continue;
        const param = i === first ? "width_unit" : "height_unit";
        report(
          "api/image-unit-bool",
          ll.line,
          `${name}() argument ${i + 1} is ${param}, a RichTextLabel.ImageUnit in Godot 4.7 (it was the bool ${param.replace("_unit", "_in_percent")}): ${arg[0]!.t} stops the script with "Cannot pass a value of type bool". Pass RichTextLabel.${arg[0]!.t === "true" ? "IMAGE_UNIT_PERCENT" : "IMAGE_UNIT_PIXEL"}.`,
        );
      }
    }

    /** `owner` is the class the method is on ("" for a global function), so a signature that grew later is named. */
    function checkArgs(name: string, args: { min: number; max: number } | undefined, tokens: Token[], open: number, owner?: string): void {
      if (!args || tokens[open]?.t !== "(") return;
      const n = argCount(tokens, open);
      if (n >= args.min && n <= args.max) return;
      const expected = args.min === args.max ? `${args.min}` : args.max === Number.POSITIVE_INFINITY ? `at least ${args.min}` : `${args.min} to ${args.max}`;
      const godot3 = name === "move_and_slide" && n > 0 ? " In Godot 4 set `velocity` and call move_and_slide() without arguments." : "";
      const later =
        owner === undefined || (owner !== "" && !api.getClass(owner))
          ? undefined
          : comesIn(api, owner, name, (m) => n >= (m.params ?? []).filter((p) => p.default === undefined).length && (m.qualifiers?.includes("vararg") || n <= (m.params ?? []).length));
      const newer = later ? ` Godot ${later} takes ${n}; ${godot} does not.` : "";
      report("api/wrong-arguments", ll.line, `${name}() takes ${expected} argument${expected === "1" || expected === "at least 1" ? "" : "s"}, but ${n} ${n === 1 ? "is" : "are"} given.${newer}${godot3}`);
    }

    function nodeText(tok: Token, base: number): string {
      const raw = tok.t.slice(1);
      if (raw.startsWith('"')) return ll.text.slice(base + tok.i + 2, base + tok.i + tok.t.length - 1);
      return raw;
    }

    function nodeRef(kind: "$" | "%", nodePath: string, optional = false): Value | undefined {
      if (model.owner) return undefined;
      const uses = pm.attachments.get(path) ?? [];
      if (uses.length === 0 || nodePath === "") return undefined;
      // `if has_node("Optional"): $Optional...`: the script knows the node may be missing.
      if (testedNodes.has(kind === "%" ? `%${nodePath}` : nodePath)) optional = true;
      const types: (GType | undefined)[] = [];
      for (const use of uses) {
        if (kind === "%" || nodePath.startsWith("%")) {
          const name = nodePath.replace(/^%/, "").split("/")[0]!;
          const node = pm.uniqueNode(use.scene, name);
          if (!node) {
            if (!optional && node === null) report("structure/missing-node", ll.line, `%${name} is not a unique-name node in ${use.scene}.`);
            return undefined;
          }
          types.push(nodePath.includes("/") ? undefined : (pm.nodeType(node) ?? undefined));
          continue;
        }
        const found = pm.resolveNode(use.scene, use.node, nodePath);
        if (found === null) {
          if (!optional) {
            const from = use.node === "." ? "the root node" : `node "${use.node}"`;
            report("structure/missing-node", ll.line, `Node "${nodePath}" does not exist under ${from} in ${use.scene}.`);
          }
          return undefined;
        }
        types.push(found ? (pm.nodeType(found.node) ?? undefined) : undefined);
      }
      const first = types[0];
      const same = types.every((t) => t && first && typeLabel(t) === typeLabel(first));
      return same && first ? { type: first, exact: false } : undefined;
    }

    function selfCall(name: string, tokens: Token[], k: number, base: number): Value | undefined {
      if (locals.has(name)) return undefined;
      const close = closeIndex(tokens, k + 1);
      if ((name === "get_node" || name === "get_node_or_null" || name === "find_child") && tokens[k + 2]?.t.startsWith('"') && close === k + 3) {
        const arg = tokens[k + 2]!;
        const text = ll.text.slice(base + arg.i + 1, base + arg.i + arg.t.length - 1);
        if (name !== "find_child") {
          const ref = nodeRef("$", text, name === "get_node_or_null");
          if (ref) return ref;
        }
      }
      const own = pm.memberOf(selfType, name);
      const found = own ?? outerMember(name);
      if (found) {
        if (found.kind !== "method") return undefined;
        checkArgs(name, found.args, tokens, k + 1, found.owner);
        if (name === "add_image" || name === "update_image") imageUnitArgs({ type: native(pm.nativeOf(model)), exact: false }, name, tokens, k + 1);
        if (own) {
          engineCall({ type: selfType, exact: false }, name, tokens, k + 1, base);
          namedMember({ type: selfType, exact: false }, name, tokens, k + 1, base, true);
        }
        return { type: found.type, exact: false };
      }
      const global = api.globalFunction(name);
      if (global) {
        const vararg = global.qualifiers?.split(" ").includes("vararg") ?? false;
        const params = global.params ?? [];
        checkArgs(name, { min: params.filter((p) => p.default === undefined).length, max: vararg ? Number.POSITIVE_INFINITY : params.length }, tokens, k + 1, "");
        const ret = global.returnEnum ? "int" : global.returns;
        return { type: ret && ret !== "void" && ret !== "Variant" ? native(ret) : undefined, exact: false };
      }
      const ctor = pm.resolveTypeName(name, model);
      if (ctor && ctor.kind !== "enum") return { type: { ...ctor, meta: false }, exact: false };
      if (model.dynamic || (options.foreignClasses && /^[A-Z]/.test(name))) return undefined;
      const removed = REMOVED_FUNCTIONS[name];
      const removedHint =
        removed && (!removed.canvas || api.ancestors(pm.nativeOf(model)).some((c) => c.name === "CanvasItem"))
          ? ` In Godot 4 use \`${removed.to}\`.`
          : "";
      const hint = renameHint(name, "function", selfType) || (/^[A-Z]/.test(name) ? renameHint(name, "type") : "") || removedHint;
      // An unresolved parent class is already reported; only Godot 3 names are certain then.
      const unresolved = pm.chain(model).some((c) => c.extendsRaw && !c.parent && !c.renamedBase && !pm.resolveClassRef(c.extendsRaw, c));
      if (unresolved && !hint) return undefined;
      // One message per name and script: a line can call the same unknown function thousands of times.
      let perScript = unknownFunctionMessages.get(pm);
      if (!perScript) unknownFunctionMessages.set(pm, (perScript = new WeakMap()));
      let said = perScript.get(model);
      if (!said) perScript.set(model, (said = new Map()));
      let message = said.get(name);
      if (message === undefined) {
        const names = [
          ...pm.chain(model).flatMap((c) => c.outline.functions.map((f) => f.name)),
          ...api.ancestors(pm.nativeOf(model)).flatMap((c) => (c.methods ?? []).map((x) => x.name)),
          ...(api.getClass("@GlobalScope")?.methods ?? []).map((x) => x.name),
          ...(api.getClass("@GDScript")?.methods ?? []).map((x) => x.name),
        ];
        const where = model.name ? `"${model.name}"` : `this script (${pm.nativeOf(model)})`;
        const newer = newerNote(api, pm.nativeOf(model), name) || newerNote(api, "", name);
        message = `Function "${name}()" does not exist in ${where}, its parents or the global scope.${newer}${hint}${hint || newer ? "" : suggest(name, names)}`;
        said.set(name, message);
      }
      report("api/unknown-function", ll.line, message);
      return undefined;
    }

    function outerMember(name: string) {
      for (let o = model.owner; o; o = o.owner) {
        const found = pm.memberOf({ kind: "script", model: o, meta: true }, name);
        if (found) return found;
      }
      return undefined;
    }

    function resolveName(name: string, followedByDot: boolean, isNew = false): Value | undefined {
      if (locals.has(name)) return { type: locals.get(name), exact: false, weak: weakLocals.has(name) };
      const own = pm.memberOf(selfType, name) ?? outerMember(name);
      if (own) {
        if (own.kind === "method") return { type: native("Callable"), exact: false };
        return { type: own.type, exact: own.kind === "class" || own.type?.kind === "script" && own.type.meta };
      }
      const autoload = pm.autoloads.get(name);
      if (autoload) return { type: autoload, exact: true };
      if (pm.singletons.has(name)) return { type: native(name), exact: true };
      const cls = pm.resolveTypeName(name, model, true);
      if (cls) return { type: cls, exact: true };
      if (api.globalOwners(name).length > 0) return undefined;
      // `Variant` is the namespace of the dotted global enums (`Variant.Type`, `Variant.Operator`), not a missing class.
      const enumNamespace = [...pm.globalEnums].some((e) => e.startsWith(`${name}.`));
      if (followedByDot && /^[A-Z]/.test(name) && !options.foreignClasses && !enumNamespace) {
        const removed = REMOVED_CLASSES[name];
        const removedHint = removed && (!removed.onlyNew || isNew) ? ` In Godot 4 use \`${removed.to}\`.` : "";
        const hint = removedHint || renameHint(name, "type");
        // A constant or inner class of a base that does not resolve, or a const alias of a broken preload.
        if (!hint && (unresolvedBase(model) || isConstAlias(name, model))) return undefined;
        const version = versionNote(api, name);
        report(
          "api/unknown-type",
          ll.line,
          `"${name}" is not a class, singleton, autoload or variable in ${godot} or this project.${version}${hint}${hint || version ? "" : suggest(name, [...api.classes.keys(), ...pm.classNames.keys()])}`,
        );
      } else {
        bareGodot3Name(name);
      }
      return undefined;
    }

    /**
     * A Godot 3 property or constant written as a bare name (`rect_position = ...`, `BUTTON_LEFT`): no local, member of
     * the class or its parents, autoload, singleton, class or global has the name (resolveName looked), so Godot 4 stops
     * with "Identifier not declared in the current scope". Reported like `self.rect_position`, and only when the class
     * (or the global scope, for a constant) has the Godot 4 name, so the hint is right. A property or constant that a
     * later Godot 4 release brought is reported the same way.
     */
    function bareGodot3Name(name: string): void {
      const newer = newerNote(api, pm.nativeOf(model), name) || newerNote(api, "", name);
      if (newer && !pm.chain(model).some((c) => c.dynamic) && !unresolvedBase(model) && !declaredInChain(name)) {
        report("api/unknown-member", ll.line, `"${name}" does not exist on ${typeLabel(selfType)} in ${godot}.${newer}`);
        return;
      }
      const renamed = api.renamedMember(name);
      if (!renamed || (renamed.kind !== "property" && renamed.kind !== "constant")) return;
      if (pm.chain(model).some((c) => c.dynamic) || unresolvedBase(model) || declaredInChain(name)) return;
      const global = renamed.kind === "constant" && api.globalOwners(renamed.to).includes("@GlobalScope");
      if (!global && !pm.memberOf(selfType, renamed.to)) return;
      report("api/unknown-member", ll.line, `"${name}" does not exist on ${typeLabel(selfType)} in ${godot}.${renameHint(name, "member")}`);
    }

    /**
     * True when a script of the class chain declares the name anywhere, in any form: a variable (also Godot 3's `export
     * var` and `onready var`, which the outline does not read), constant, signal, function, loop variable or parameter,
     * in any function and on any line, also after the use.
     */
    function declaredInChain(name: string): boolean {
      const declares = new RegExp(`\\b(?:var|const|for|signal|func)\\s+${name}\\b|\\bfunc\\b[^(]*\\([^)]*\\b${name}\\b`);
      return pm.chain(model).some((c) => c.script.logicalLines.some((l) => declares.test(l.code)));
    }

    function member(value: Value | undefined, name: string, isCall: boolean): Value | undefined {
      const type = value?.type;
      if (!type || type.kind === "enum") return undefined;
      // `dict.key` reads a key, even when a method has the same name (`dict.size`).
      if (type.kind === "native" && type.name === "Dictionary" && !type.meta && !isCall) return undefined;
      const found = pm.memberOf(type, name);
      if (found) {
        if (isCall && found.kind === "method") checkArgs(name, found.args, currentTokens, currentOpen, found.owner);
        if (isCall) return found.kind === "method" ? { type: found.type?.kind === "native" || found.type?.kind === "script" ? found.type : undefined, exact: false } : undefined;
        if (found.kind === "method") return { type: native("Callable"), exact: false };
        if (found.kind === "class") return { type: found.type, exact: true };
        return { type: found.type, exact: false };
      }
      if (type.kind === "script" && runtimeSignals(type.model).has(name)) return { type: native("Signal"), exact: false };
      if (name === "new" && type.meta) return { type: { ...type, meta: false }, exact: false };
      missingMember(value!, type, name, isCall ? `Method "${name}()"` : `"${name}"`);
      return undefined;
    }

    /**
     * Reports a name that the type does not have: an error when the type is certain, else a warning when no class below
     * has it. `named` is for a name in a string: Godot loads such a script and fails only when the line runs, so it is
     * never an error of api/unknown-member, the rule Godot's own load check confirms (GODOT_CHECKED_RULES).
     */
    function missingMember(value: Value, type: Exclude<GType, { kind: "enum" }>, name: string, what: string, named = false): void {
      if (type.kind === "script" && pm.chain(type.model).some((c) => c.dynamic)) return;
      const label = typeLabel(type);
      const valueType = type.kind === "native" && VALUE_TYPES.has(type.name);
      const certain = valueType || type.meta || value.exact;
      if (!certain) {
        // The object may be a subclass: only report names that no subclass defines,
        // and names the code does not duck-type with has_method()/has_signal().
        if (duckTyped.has(name)) return;
        const below =
          type.kind === "native"
            ? pm.membersBelow(type.name)
            : new Set([...pm.membersBelowScript(type.model), ...pm.membersBelow(pm.nativeOf(type.model))]);
        if (below.has(name)) return;
      }
      const moved = MOVED[`${label}.${name}`];
      const renamed = type.kind === "native" ? renamedMember(api, type.name, name) : undefined;
      const hint = moved ? ` In Godot 4 use ${moved}.` : renamed ? ` Godot ${renamed.to} renamed it to ${renamed.replacement}.` : renameHint(name, "member", type);
      const names =
        type.kind === "native"
          ? api.ancestors(type.name).flatMap((c) => [...(c.methods ?? []), ...(c.members ?? []), ...(c.signals ?? []), ...(c.constants ?? [])].map((x) => x.name))
          : pm.chain(type.model).flatMap((c) => [...c.outline.functions, ...c.outline.variables, ...c.outline.signals, ...c.outline.constants].map((x) => x.name));
      const old = type.kind === "native" ? removedMember(api, type.name, name) : undefined;
      if (old?.compat) {
        report(
          "api/unsafe-member",
          ll.line,
          `${what} on ${label} is an old name: Godot ${old.last} documented it, and Godot ${NEWEST_GODOT} still accepts it only so old projects load. Move to the current name.${hint}${hint ? "" : suggest(name, names)}`,
          "info",
        );
        return;
      }
      const gone = versionNote(api, type.kind === "native" ? type.name : pm.nativeOf(type.model), name);
      const near = hint || gone ? "" : suggest(name, names);
      // A known Godot 3 name that no class below defines is certainly wrong.
      if (certain || hint) {
        report("api/unknown-member", ll.line, `${what} does not exist on ${label} in ${godot}.${gone}${hint}${near}`, named ? "warning" : undefined);
      } else {
        report(
          "api/unsafe-member",
          ll.line,
          `${what} is not a member of ${label} or of any class below it in ${godot} or this project.${gone}${hint}${near}`,
        );
      }
    }

    /**
     * A member named in a string: `timer.call("start")`, `set_deferred("disabled", true)`, `timer.connect("timeout", f)`.
     * When the name is a literal and the receiver's type is known, it is checked like the member written as code (on
     * the static type and every class below it). Only Object's own methods: Dictionary.get(), Callable.call() or a
     * script's own call() take something else.
     */
    function namedMember(receiver: Value | undefined, via: string, tokens: Token[], open: number, base: number, onSelf: boolean): void {
      const kind = NAMED_BY.get(via);
      const type = receiver?.type;
      if (!kind || !receiver || !type || type.kind === "enum" || type.meta || receiver.weak) return;
      if (pm.memberOf(type, via)?.owner !== "Object") return;
      if (type.kind === "native" && OPEN_MEMBERS.has(type.name)) return;
      const name = stringArg(splitArgs(tokens, open)[0], base);
      // Built names, paths ("position:x", "shader_parameter/tint", "metadata/id") and `script`, which every Object takes.
      if (!name || !/^[A-Za-z_]\w*$/.test(name) || name === "script") return;
      if (kind === "signal") {
        // Without a receiver, SIGNAL_BY_NAME above has checked it.
        if (onSelf) {
          if (tokens[open - 2]?.t === ".") selfSignal(name);
        } else namedSignal(receiver, type, name, via);
        return;
      }
      const found = pm.memberOf(type, name) ?? (onSelf ? outerMember(name) : undefined);
      if (found || (type.kind === "script" && runtimeSignals(type.model).has(name))) return;
      if (kind === "property" && dynamicBelow(type)) return;
      // A name an older Godot 4 had (`call("get_zoom_hbox")`): code that supports several versions calls it by name on purpose.
      const nativeName = type.kind === "native" ? type.name : pm.nativeOf(type.model);
      if (removedMember(api, nativeName, name)) return;
      // The same for a name a later release brings, asked for first: `if server.has_method("x"): server.call("x")`.
      if (duckTyped.has(name) && comesIn(api, nativeName, name)) return;
      // A C# or GDExtension class may have it.
      if (!receiver.exact && !onSelf && options.foreignClasses) return;
      if (onSelf && kind === "method") {
        namedSelfFunction(name, via);
        return;
      }
      missingMember(receiver, type, name, `${kind === "method" ? "Method" : "Property"} "${name}" (named in ${via}())`, true);
    }

    /**
     * `call_deferred("_on_timeout")` on the script itself: a function of this script, its parents or a script that
     * extends it. A warning: Godot loads the script and fails when the line runs, and an error of api/unknown-function
     * is one Godot's load check confirms (GODOT_CHECKED_RULES).
     */
    function namedSelfFunction(name: string, via: string): void {
      if (pm.chain(model).some((c) => c.dynamic) || unresolvedBase(model) || duckTyped.has(name)) return;
      if (pm.membersBelowScript(model).has(name) || pm.membersBelow(pm.nativeOf(model)).has(name)) return;
      const names = [
        ...pm.chain(model).flatMap((c) => c.outline.functions.map((f) => f.name)),
        ...api.ancestors(pm.nativeOf(model)).flatMap((c) => (c.methods ?? []).map((x) => x.name)),
      ];
      const where = model.name ? `"${model.name}"` : `this script (${pm.nativeOf(model)})`;
      const hint = renameHint(name, "function", selfType);
      report(
        "api/unknown-function",
        ll.line,
        `Function "${name}()" (named in ${via}()) does not exist in ${where}, its parents or a script that extends it.${hint}${hint ? "" : suggest(name, names)}`,
        "warning",
      );
    }

    /** `timer.connect("timeout", f)`: the signal on the receiver's type, its parents and (unless the type is exact) the classes below it. */
    function namedSignal(receiver: Value, type: Exclude<GType, { kind: "enum" }>, name: string, via: string): void {
      const label = typeLabel(type);
      const found = pm.memberOf(type, name);
      if (found) {
        if (found.kind !== "signal" && !hasSignal(type, name)) report("api/unknown-signal", ll.line, `"${name}" (named in ${via}()) is a ${found.kind} of ${label}, not a signal.`);
        return;
      }
      if (removedMember(api, type.kind === "native" ? type.name : pm.nativeOf(type.model), name)) return;
      if (type.kind === "script" && (pm.chain(type.model).some((c) => c.dynamic) || runtimeSignals(type.model).has(name))) return;
      if (userSignals().has(name) || duckTyped.has(name)) return;
      const certain = receiver.exact;
      if (!certain) {
        if (options.foreignClasses) return;
        const below =
          type.kind === "native" ? pm.membersBelow(type.name) : new Set([...pm.membersBelowScript(type.model), ...pm.membersBelow(pm.nativeOf(type.model))]);
        if (below.has(name)) return;
      }
      // Godot 3 names: a renamed signal, or one of the network signals that moved from SceneTree to MultiplayerAPI.
      const renamed = api.renamedMember(name);
      const to = renamed?.kind === "signal" ? renamed.to : name;
      const moved = type.kind === "native" && type.name === "SceneTree" && api.member("MultiplayerAPI", to).some((e) => e.kind === "signal");
      // Godot's rename table is for all classes at once: name the new signal only where this type has it.
      const hint = moved
        ? ` In Godot 4 it is a signal of MultiplayerAPI: multiplayer.${to}.`
        : to !== name && hasSignal(type, to)
          ? ` In Godot 4 it is \`${to}\` (Godot 3 name).`
          : "";
      const where = certain ? `${label} or its parents` : `${label}, its parents or any class below it in this project`;
      report(
        "api/unknown-signal",
        ll.line,
        `Signal "${name}" (named in ${via}()) is not declared on ${where}.${hint || suggestSignals(pm, type, name)}`,
        certain || hint ? undefined : "warning",
      );
    }

    /** The text of an argument that is one string literal ("x", &"x" or ^"x"); undefined for anything else. */
    function stringArg(arg: Token[] | undefined, base: number): string | undefined {
      const lit = arg?.length === 1 ? arg[0] : arg?.length === 2 && (arg[0]!.t === "&" || arg[0]!.t === "^") ? arg[1] : undefined;
      if (!lit || !/^["']/.test(lit.t) || lit.t.length < 2) return undefined;
      return ll.text.slice(base + lit.i + 1, base + lit.i + lit.t.length - 1);
    }

    /** Checks on the arguments of an engine method called on a value whose type is known. */
    function engineCall(receiver: Value | undefined, name: string, tokens: Token[], open: number, base: number): void {
      const type = receiver?.type;
      if (!receiver || !type || type.kind === "enum" || receiver.weak) return;
      const found = pm.memberOf(type, name);
      if (found?.kind !== "method" || !found.params || !api.getClass(found.owner)) return;
      if (type.meta && !found.static) return;
      const args = splitArgs(tokens, open);
      if (!godot3Here) literalArgs(found, name, args);
      zeroImpulse(found, name, args, base);
    }

    /**
     * A literal that can never be passed to the parameter (#196). GDScript checks a typed call with
     * Variant::can_convert_strict() both ways and stops with "Invalid argument for "f()" function: argument N should be
     * "T" but is "U"" (gdscript_analyzer.cpp validate_call_arg, the same in 4.5 and master); an untyped call fails the
     * same test when it runs. Only literal tokens, and only pairs that test refuses: a String, StringName, NodePath,
     * bool, int or float for an engine class, Callable, Array or Dictionary; a String for a bool, int or float and the
     * other way round; `self` for a built-in type or an engine class unrelated to the script's.
     */
    function literalArgs(found: MemberResult, name: string, args: Token[][]): void {
      const params = found.params!;
      for (let i = 0; i < Math.min(args.length, params.length); i++) {
        const kind = literalKind(args[i]!);
        const p = params[i]!;
        if (!kind || !neverPasses(kind, p)) continue;
        const shown = p.type.endsWith("[]") ? `Array[${p.type.slice(0, -2)}]` : p.type;
        const passed = kind === "self" ? "`self`" : `${/^[aeiou]/i.test(kind) ? "an" : "a"} ${kind}`;
        const godot3 = GODOT3_ARGUMENTS.get(`${found.owner}.${name}`);
        report(
          "api/wrong-argument-type",
          ll.line,
          `${found.owner}.${name}() argument ${i + 1} is "${p.name}: ${shown}" in ${godot}, but ${passed} is passed.${godot3?.at === i ? ` ${godot3.hint}` : ""}`,
        );
        return;
      }
    }

    function neverPasses(kind: string, param: { type: string; enum?: string }): boolean {
      const t = docType(param.type);
      if (param.enum || !t || t === "Variant") return false;
      const engineClass = !VALUE_TYPES.has(t) && api.inheritsFrom(t, "Object");
      if (kind === "self") {
        if (["Callable", "Array", "Dictionary", "String", "StringName", "NodePath", "bool", "int", "float"].includes(t)) return true;
        if (!engineClass || unresolvedBase(model)) return false;
        const own = pm.nativeOf(model);
        return api.getClass(own) !== undefined && !api.inheritsFrom(own, t) && !api.inheritsFrom(t, own);
      }
      if (engineClass || t === "Callable" || t === "Array" || t === "Dictionary") return true;
      const text = kind === "String" || kind === "StringName" || kind === "NodePath";
      return text ? t === "bool" || t === "int" || t === "float" : t === "String" || t === "StringName" || t === "NodePath";
    }

    /**
     * `apply_impulse(Vector3.ZERO, Vector3(0, 10, 0))`: Godot 3's order was (position, impulse), Godot 4's is (impulse,
     * position), so a zero first argument applies no impulse at all (#198).
     */
    function zeroImpulse(found: MemberResult, name: string, args: Token[][], base: number): void {
      const params = found.params!;
      if (name !== "apply_impulse" || params[0]?.name !== "impulse" || params[1]?.name !== "position") return;
      if (args.length !== 2 || !zeroVector(args[0]!) || zeroVector(args[1]!)) return;
      const text = (arg: Token[]) => ll.text.slice(base + arg[0]!.i, base + arg.at(-1)!.i + arg.at(-1)!.t.length);
      report(
        "api/zero-impulse",
        ll.line,
        `apply_impulse(${text(args[0]!)}, ${text(args[1]!)}) applies no impulse: in Godot 4.7 the first argument is the impulse, apply_impulse(impulse, position). Godot 3 had apply_impulse(position, impulse); with the position at zero this is apply_impulse(${text(args[1]!)}).`,
      );
    }
  }
  return out;
}

/** The kind of an argument that is one literal: String, StringName, NodePath, bool, int, float or self. */
function literalKind(arg: Token[]): string | undefined {
  const [a, b] = arg;
  if (arg.length === 1) {
    const t = a!.t;
    if (t === "true" || t === "false") return "bool";
    if (t === "self") return "self";
    if (/^["']/.test(t)) return "String";
    if (/^\d+$/.test(t)) return "int";
    if (/^\d+(?:\.\d*)?(?:[eE][-+]?\d+)?$/.test(t)) return "float";
    return undefined;
  }
  if (arg.length !== 2) return undefined;
  if ((a!.t === "&" || a!.t === "^") && /^["']/.test(b!.t)) return a!.t === "&" ? "StringName" : "NodePath";
  if (a!.t === "-" && /^\d/.test(b!.t)) return /^\d+$/.test(b!.t) ? "int" : "float";
  return undefined;
}

/** True for a literal zero Vector2 or Vector3: `Vector3.ZERO`, `Vector2()`, `Vector3(0, 0, 0)`, `Vector2(0.0, 0.0)`. */
function zeroVector(arg: Token[]): boolean {
  const text = arg.map((t) => t.t).join("");
  return /^Vector[23]\.ZERO$/.test(text) || /^Vector[23]\((?:0(?:\.0*)?(?:,0(?:\.0*)?)*)?\)$/.test(text);
}

/** The tokens of each argument of a call whose `(` is at `open`. */
function splitArgs(tokens: Token[], open: number): Token[][] {
  const close = closeIndex(tokens, open);
  const out: Token[][] = [];
  let current: Token[] = [];
  let depth = 0;
  for (let j = open + 1; j < close; j++) {
    const t = tokens[j]!.t;
    if (t === "(" || t === "[" || t === "{") depth++;
    else if (t === ")" || t === "]" || t === "}") depth--;
    if (t === "," && depth === 0) {
      out.push(current);
      current = [];
    } else current.push(tokens[j]!);
  }
  if (current.length) out.push(current);
  return out;
}

/** True when tokens[i] starts an assignment operator: `=`, `+=`, `<<=`, ... (`==` is one token). */
function assignsAt(tokens: Token[], i: number): boolean {
  const t = tokens[i]?.t;
  if (t === "=") return true;
  return t !== undefined && /^(?:[-+*/%&|^]|\*\*|<<|>>)$/.test(t) && tokens[i + 1]?.t === "=";
}

/** True when the script variable `name` of class `ownerId` (in the chain of `model`) has a setter: a set() block or `set = fn`. */
function hasSetter(pm: ProjectModel, model: ClassModel, ownerId: string, name: string): boolean {
  const owner = pm.chain(model).find((m) => m.id === ownerId);
  const variable = owner?.outline.variables.find((v) => v.name === name);
  if (!owner || !variable) return false;
  const lines = owner.script.logicalLines;
  const i = lines.findIndex((l) => l.line === variable.line);
  if (i < 0) return false;
  if (/\bset\s*=\s*[A-Za-z_]/.test(lines[i]!.code)) return true;
  for (let k = i + 1; k < lines.length && lines[k]!.indent > lines[i]!.indent; k++) if (/^\s*set\s*[(:]/.test(lines[k]!.code)) return true;
  return false;
}

/** Number of arguments in a call whose `(` is at `open`. */
function argCount(tokens: Token[], open: number): number {
  const close = closeIndex(tokens, open);
  if (close === open + 1) return 0;
  let count = 1;
  // Inner brackets are stepped over by their pairs, so nested calls cost one pass in all.
  for (let j = open + 1; j < close; j++) {
    const t = tokens[j]!.t;
    if (t === "(" || t === "[" || t === "{") j = closeIndex(tokens, j);
    else if (t === ",") count++;
  }
  // A trailing comma does not start another argument.
  if (tokens[close - 1]?.t === ",") count--;
  return count;
}

function inputActions(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(INPUT_ONE)) out.push(m[1]!);
  for (const m of text.matchAll(INPUT_AXIS)) out.push(m[1]!, m[2]!);
  for (const m of text.matchAll(INPUT_VECTOR)) out.push(m[1]!, m[2]!, m[3]!, m[4]!);
  return out;
}

function suggestSignals(pm: ProjectModel, type: GType, name: string): string {
  if (type.kind === "enum") return "";
  const names = [
    ...(type.kind === "script" ? pm.chain(type.model).flatMap((c) => c.outline.signals.map((s) => s.name)) : []),
    ...pm.api.ancestors(type.kind === "script" ? pm.nativeOf(type.model) : type.name).flatMap((c) => (c.signals ?? []).map((s) => s.name)),
  ];
  return suggest(name, names);
}

/** The unknown-function message of each name, per review (project model) and script (see selfCall). */
const unknownFunctionMessages = new WeakMap<object, WeakMap<object, Map<string, string>>>();

function suggest(name: string, candidates: string[]): string {
  const near = closest(name, [...new Set(candidates)], 3);
  return near.length ? ` Did you mean: ${near.join(", ")}?` : "";
}

/** Global functions that return Variant, so `var x := f(...)` does not compile. */
const VARIANT_FUNCTIONS = new Set(["abs", "bytes_to_var", "bytes_to_var_with_objects", "ceil", "clamp", "convert", "floor", "lerp", "max", "min", "round", "sign", "snapped", "str_to_var", "type_convert", "weakref", "wrap"]);

const TYPED_VERSIONS: Record<string, string> = {
  abs: "absf() or absi()",
  ceil: "ceilf() or ceili()",
  clamp: "clampf() or clampi()",
  floor: "floorf() or floori()",
  lerp: "lerpf()",
  max: "maxf() or maxi()",
  min: "minf() or mini()",
  round: "roundf() or roundi()",
  sign: "signf() or signi()",
  snapped: "snappedf() or snappedi()",
  wrap: "wrapf() or wrapi()",
};

/** Index of the `)` closing the `(` at `open`, skipping strings; -1 when unclosed. */
/** The operands of `a + b * c` at the top level (not inside brackets or strings). A leading sign stays with its operand. */
function topLevelOperands(expr: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = "";
  let start = 0;
  let lastSignificant = "";
  for (let i = 0; i < expr.length; i++) {
    const c = expr[i]!;
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = "";
      lastSignificant = c;
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth--;
    else if (depth === 0 && "+-*/%".includes(c) && /[\w)\]"']/.test(lastSignificant)) {
      out.push(expr.slice(start, i));
      start = i + 1;
      lastSignificant = c;
      continue;
    }
    if (!/\s/.test(c)) lastSignificant = c;
  }
  out.push(expr.slice(start));
  return out.map((o) => o.trim()).filter(Boolean);
}

function closeParenAt(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"' || ch === "'") {
      const end = text.indexOf(ch, i + 1);
      if (end < 0) return -1;
      i = end;
    } else if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}
