import { GodotApi } from "../api/api.js";
import type { FunctionInfo } from "../godot/gdscript.js";
import { codeMask } from "../migrate/migrate.js";
import { ProjectModel, native, type ClassModel, type GType } from "../review/model.js";
import { KEYWORDS } from "../review/tokens.js";
import type { ProjectData } from "../scan/scan.js";

/**
 * Whose member a name in GDScript code is, so a rename by name changes the project's own member and never a Godot
 * member of the same name (`anim.play("run")` on an AnimationPlayer when the project declares `func play()`).
 */

/**
 * What a rename does with one use of the name:
 * - `own`: the receiver is the script itself (or there is none), or a project script that declares the name;
 * - `rename`: no Godot class has a member of that name that the receiver could be;
 * - `unsure`: the receiver is not known and a Godot class has such a member: renamed, and listed to check by hand;
 * - `keep`: the receiver is a Godot class (or a node of one) that has the member: it is Godot's, so it stays (and is listed).
 */
export type Verdict = "own" | "rename" | "unsure" | "keep";

const SEGMENT = String.raw`%?(?:[A-Za-z_]\w*|"[^"\n]*"|'[^'\n]*')`;
/**
 * A get_node shorthand as GDScript parses it (gdscript_parser.cpp, parse_get_node): `$` or `%`, then node names or
 * strings split by `/`, each name may start with `%`. A `.` after it is member access (`$Sprite.play()`), not part of it.
 */
const NODE_PATH = new RegExp(String.raw`([$%])(\/?${SEGMENT}(?:\/${SEGMENT})*)`, "y");
const VALUE_KEYWORDS = new Set(["self", "super", "true", "false", "null", "PI", "TAU", "INF", "NAN"]);

export interface NodePathToken {
  start: number;
  end: number;
  sigil: "$" | "%";
  /** The path as written after the sigil, quotes included. */
  written: string;
}

/** Whether the `%` at `at` is the modulo operator: it follows a value (a name, a number, a closing bracket or a string). */
function isModulo(line: string, at: number): boolean {
  const before = line.slice(0, at).trimEnd();
  if (!/[\w)\]}"']$/.test(before)) return false;
  const word = /([A-Za-z_]\w*)$/.exec(before)?.[1];
  return !word || !KEYWORDS.has(word) || VALUE_KEYWORDS.has(word);
}

/** The `$Path` and `%Unique` tokens of one line of GDScript code (not in strings or comments). */
export function nodePathTokens(line: string): NodePathToken[] {
  const mask = codeMask(line, {});
  const out: NodePathToken[] = [];
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if ((c !== "$" && c !== "%") || !mask[i]) continue;
    if (c === "%" && isModulo(line, i)) continue;
    NODE_PATH.lastIndex = i;
    const m = NODE_PATH.exec(line);
    if (!m) continue;
    out.push({ start: i, end: i + m[0].length, sigil: c, written: m[2]! });
    i += m[0].length - 1;
  }
  return out;
}

/** The segments of a written node path: `Player/"Sprite 2"` is ["Player", "Sprite 2"], `"A/B"` is ["A", "B"]. */
export function pathText(written: string): string {
  return written.replace(/(["'])([^"'\n]*)\1/g, "$2");
}

/** A node path as written, with every segment called `from` (or `%from`) renamed; quoted parts are renamed inside. */
export function renamePathSegments(written: string, from: string, to: string): string {
  return written.replace(/(["'])([^"'\n]*)\1|%?[A-Za-z_]\w*/g, (m: string, q: string | undefined, body: string | undefined) => {
    if (q !== undefined) return `${q}${(body ?? "").split("/").map((p) => (p === from ? to : p === `%${from}` ? `%${to}` : p)).join("/")}${q}`;
    return m === from ? to : m === `%${from}` ? `%${to}` : m;
  });
}

type Receiver =
  | { kind: "none" }
  | { kind: "self" }
  | { kind: "path"; sigil: "$" | "%"; path: string }
  | { kind: "chain"; parts: { name: string; call: boolean }[] }
  | { kind: "type"; type: GType }
  | { kind: "unknown" };

/** Index of the `(` that opens the `)` at `close`, skipping strings; -1 when there is none on the line. */
function openingParen(text: string, close: number): number {
  let depth = 0;
  for (let i = close; i >= 0; i--) {
    const c = text[i];
    if (c === '"' || c === "'") {
      const open = text.lastIndexOf(c, i - 1);
      if (open < 0) return -1;
      i = open;
    } else if (c === ")" || c === "]" || c === "}") depth++;
    else if (c === "(" || c === "[" || c === "{") {
      depth--;
      if (depth === 0) return c === "(" ? i : -1;
    }
  }
  return -1;
}

/** What the expression before the `.` in front of `at` (the start of a member name) is. */
function receiverAt(text: string, at: number): Receiver {
  let i = at - 1;
  while (i >= 0 && (text[i] === " " || text[i] === "\t")) i--;
  if (text[i] !== ".") return { kind: "none" };
  if (text[i - 1] === ".") return { kind: "unknown" };
  const head = text.slice(0, i).trimEnd();
  const paths = nodePathTokens(head);
  const last = paths.at(-1);
  if (last && last.end === head.length) return { kind: "path", sigil: last.sigil, path: pathText(last.written) };
  const parts: { name: string; call: boolean }[] = [];
  let j = head.length - 1;
  for (;;) {
    let call = false;
    if (head[j] === ")") {
      const open = openingParen(head, j);
      if (open < 0) return { kind: "unknown" };
      const name = /([A-Za-z_]\w*)\s*$/.exec(head.slice(0, open));
      if (!name) {
        // A parenthesized expression: `(body as Player).take_damage()`.
        if (parts.length || head.slice(0, open).trimEnd().endsWith(".")) return { kind: "unknown" };
        const cast = /\bas\s+([A-Za-z_][\w.]*)\s*$/.exec(head.slice(open + 1, j));
        return cast ? { kind: "chain", parts: [{ name: `as ${cast[1]}`, call: false }] } : { kind: "unknown" };
      }
      const args = head.slice(open + 1, j).trim();
      const pathArg = /^\^?(["'])([^"'\n]*)\1$/.exec(args);
      const before = head.slice(0, name.index).trimEnd();
      if ((name[1] === "get_node" || name[1] === "get_node_or_null") && pathArg && (!before.endsWith(".") || /(?<![\w.])self\s*\.$/.test(before)) && !parts.length) {
        return { kind: "path", sigil: "$", path: pathArg[2]! };
      }
      call = true;
      j = name.index + name[1]!.length - 1;
    } else if (head[j] === '"' || head[j] === "'") {
      const open = head.lastIndexOf(head[j]!, j - 1);
      return open >= 0 && !parts.length && !/[$%^&]$/.test(head.slice(0, open)) ? { kind: "type", type: native("String") } : { kind: "unknown" };
    }
    const word = /([A-Za-z_]\w*)$/.exec(head.slice(0, j + 1));
    if (!word || /^\d/.test(word[1]!)) return { kind: "unknown" };
    parts.unshift({ name: word[1]!, call });
    let k = word.index - 1;
    while (k >= 0 && (head[k] === " " || head[k] === "\t")) k--;
    if (head[k] !== ".") {
      if (k >= 0 && /[$%]/.test(head[k]!)) return { kind: "unknown" };
      break;
    }
    if (head[k - 1] === ".") return { kind: "unknown" };
    j = k - 1;
    while (j >= 0 && (head[j] === " " || head[j] === "\t")) j--;
  }
  if (parts.length === 1 && !parts[0]!.call && parts[0]!.name === "self") return { kind: "self" };
  return { kind: "chain", parts };
}

/** Resolves receivers of one renamed name in the scripts of a project (built once per rename, on first use). */
export class Receivers {
  private readonly pm: ProjectModel;
  private readonly api: GodotApi;
  /** Godot classes that have a member (method, property, signal, constant, setter or getter) called `name`. */
  private readonly engineOwners: string[];

  constructor(
    data: ProjectData,
    private readonly name: string,
  ) {
    this.api = GodotApi.forProject(data.map.project.godotVersion);
    this.pm = new ProjectModel(data, this.api);
    this.engineOwners = [...this.api.classes.values()]
      .filter((c) => !c.name.startsWith("@") && (this.api.ownMembers(c, name).some((e) => e.kind !== "theme_item" && e.kind !== "annotation") || (c.members ?? []).some((m) => m.setter === name || m.getter === name)))
      .map((c) => c.name);
  }

  /** Whether a Godot class has a member of this name at all. */
  get engineHasIt(): boolean {
    return this.engineOwners.length > 0;
  }

  /**
   * The verdict for the use of the name whose member access (`x.name`) or call (`x.call("name")`, with `at` at `call`)
   * starts at `at` on a line of `file` (1-based `line`). The text is read as it is now, so it may already hold other edits.
   */
  verdict(file: string, line: number, text: string, at: number): Verdict {
    const scope = this.pm.scopeAt(file, line);
    if (!scope) return this.engineHasIt ? "unsure" : "rename";
    const receiver = receiverAt(text, at);
    if (receiver.kind === "none") return this.bare(scope.model, scope.fn, file, line);
    if (receiver.kind === "self") return this.ofType({ kind: "script", model: scope.model, meta: false });
    if (receiver.kind === "unknown") return this.engineHasIt ? "unsure" : "rename";
    if (receiver.kind === "type") return this.ofType(receiver.type);
    if (receiver.kind === "path") {
      // A node path always names a Node: when its type is not known, only a Node class with the member makes it unsure.
      const node = native("Node");
      const types = this.nodeTypes(scope.model, receiver.sigil, receiver.path);
      if (!types) return this.ofType(node);
      const verdicts = types.map((t) => this.ofType(t ?? node));
      return verdicts.every((v) => v === verdicts[0]) ? verdicts[0]! : verdicts.includes("keep") ? "keep" : "unsure";
    }
    const type = this.chainType(scope.model, receiver.parts, file, line);
    return type ? this.ofType(type) : this.engineHasIt ? "unsure" : "rename";
  }

  /** The name with no receiver: the script's own member, a local, or one it inherits from Godot. */
  private bare(model: ClassModel, fn: FunctionInfo | undefined, file: string, line: number): Verdict {
    if (fn && this.local(model, fn, file, line, this.name)) return "own";
    for (let scope: ClassModel | undefined = model; scope; scope = scope.owner) {
      const member = this.pm.memberOf({ kind: "script", model: scope, meta: false }, this.name);
      if (member) return member.owner.startsWith("res://") ? "own" : scope === model ? "keep" : "own";
    }
    return "rename";
  }

  /**
   * Why a member declared at `line` of `file` cannot be called `to`: the Godot class the script extends has a member
   * of that name already (`var position` in a Node2D script, `func queue_free()` in a Node), which GDScript refuses.
   * Undefined for a local variable, for a virtual method (`_ready`) and when the name is free.
   */
  engineClash(file: string, line: number, to: string): string | undefined {
    if (to.startsWith("_")) return undefined;
    const scope = this.pm.scopeAt(file, line);
    if (!scope) return undefined;
    // Inside a function and not that function's own `func` line: a local, which may shadow.
    if (scope.fn && !(scope.fn.name === this.name && scope.fn.line === line)) return undefined;
    // The Godot class at the top of the script's chain (a script that extends another script has it there).
    const base = this.pm.chain(scope.model).at(-1) ?? scope.model;
    const member = this.pm.memberOf(native(base.native), to);
    if (!member) return undefined;
    return `"${to}" is already a ${member.kind} of ${member.owner}, which ${file} extends; GDScript refuses a member that redefines one of its Godot class. Pick another name`;
  }

  /** Whether the type has the name as its own (a project script's) member, as Godot's, or not at all. */
  private ofType(type: GType): Verdict {
    if (type.kind === "enum") return "rename";
    // `data.speed` on a Dictionary reads the key "speed", not a member: it stays, and is listed to check by hand.
    if (type.kind === "native" && /^Dictionary\b/.test(type.name)) return "keep";
    const member = this.pm.memberOf(type, this.name);
    if (member) return member.owner.startsWith("res://") ? "own" : "keep";
    if (type.kind === "script") return "rename";
    // An engine type without the member: a Godot class below it may have it (a Node that is an AnimationPlayer).
    return this.engineOwners.some((owner) => this.api.inheritsFrom(owner, type.name)) ? "unsure" : "rename";
  }

  /** Types of the node a `$path` or `%Name` names, in each scene the script is attached to; undefined when none is known. */
  private nodeTypes(model: ClassModel, sigil: "$" | "%", path: string): (GType | undefined)[] | undefined {
    if (model.owner) return undefined;
    const places = this.pm.attachments.get(model.path) ?? [];
    const full = sigil === "%" ? `%${path}` : path;
    if (!places.length || full.startsWith("/")) return undefined;
    const out: (GType | undefined)[] = [];
    for (const place of places) {
      let node;
      const parts = full.split("/");
      if (parts[0]!.startsWith("%")) {
        const unique = this.pm.uniqueNode(place.scene, parts[0]!.slice(1));
        if (!unique) return undefined;
        node = parts.length > 1 ? this.pm.resolveNode(place.scene, unique.path, parts.slice(1).join("/"))?.node : unique;
      } else if (parts.some((p) => p.startsWith("%"))) return undefined;
      else node = this.pm.resolveNode(place.scene, place.node, full)?.node;
      if (!node) return undefined;
      out.push(this.pm.nodeType(node) ?? undefined);
    }
    return out;
  }

  /** A local variable, constant, loop variable or parameter of `fn` declared before `line`: its type when one is known. */
  private local(model: ClassModel, fn: FunctionInfo, file: string, line: number, name: string): { type?: GType } | undefined {
    const param = [...fn.params, ...(fn.rest ? [fn.rest] : [])].find((p) => p.name === name);
    let found: { type?: GType } | undefined;
    if (param) {
      const type = param.type ? this.pm.typeFromAnnotation(param.type, model) : param.inferred && param.default ? this.pm.literalType(param.default, model) : undefined;
      found = type ? { type } : {};
    }
    const declare = new RegExp(String.raw`^(?:var|const)\s+${name}\b\s*(?::\s*([^=]*?))?\s*(?::?=\s*(.*?))?\s*$`, "d");
    const loop = new RegExp(String.raw`^for\s+${name}\b`);
    for (const ll of this.pm.data.scripts.get(file)?.logicalLines ?? []) {
      if (ll.line <= fn.line || ll.line > Math.min(line, fn.endLine)) continue;
      if (loop.test(ll.code)) found = {};
      const m = declare.exec(ll.code);
      if (!m) continue;
      const annotation = m[1]?.trim();
      const at = m.indices?.[2];
      const init = at ? ll.text.slice(at[0], at[1]).trim() : undefined;
      const type = annotation ? this.pm.typeFromAnnotation(annotation, model) : init ? this.valueType(model, init) : undefined;
      found = type ? { type } : {};
    }
    return found;
  }

  /** The type of a value as written: a literal, a cast, Type.new(), or a node path ($Path, %Name, get_node("Path")). */
  private valueType(model: ClassModel, value: string): GType | undefined {
    const text = value.trim();
    const literal = this.pm.literalType(text, model);
    if (literal) return literal;
    const path = nodePathTokens(text)[0];
    if (path && path.start === 0 && path.end === text.length) return this.nodeTypes(model, path.sigil, pathText(path.written))?.[0];
    const call = /^(?:self\s*\.\s*)?get_node(?:_or_null)?\s*\(\s*\^?(["'])([^"'\n]*)\1\s*\)$/.exec(text);
    return call ? this.nodeTypes(model, "$", call[2]!)?.[0] : undefined;
  }

  /** The type of `a.b().c`, read from its head (a local, a member, a class) through each member. */
  private chainType(model: ClassModel, parts: { name: string; call: boolean }[], file: string, line: number): GType | undefined {
    const [head, ...rest] = parts;
    if (!head) return undefined;
    let type: GType | undefined;
    const self: GType = { kind: "script", model, meta: false };
    if (head.name.startsWith("as ")) type = this.pm.typeFromAnnotation(head.name.slice(3), model);
    else if (head.call) type = this.pm.memberOf(self, head.name)?.type;
    else if (head.name === "self") type = self;
    else if (head.name === "super") type = model.parent ? { kind: "script", model: model.parent, meta: false } : native(model.native);
    else {
      const fn = this.pm.scopeAt(file, line)?.fn;
      const local = fn ? this.local(model, fn, file, line, head.name) : undefined;
      if (local) type = local.type;
      else {
        const variable = this.pm.chain(model).find((c) => c.outline.variables.some((v) => v.name === head.name));
        const member = this.pm.memberOf(self, head.name);
        if (variable) {
          type = this.pm.varType(variable, head.name);
          if (!type) {
            const v = variable.outline.variables.find((x) => x.name === head.name)!;
            const text = this.pm.lineAt(variable.script, v.line)?.text ?? "";
            const init = /=\s*(.*?)\s*$/.exec(text.replace(/^.*?\bvar\s+\w+\s*(?::\s*[^=]*)?/, ""))?.[1];
            type = init ? this.valueType(variable, init) : undefined;
          }
        } else if (member) type = member.type;
        else type = this.pm.resolveTypeName(head.name, model, true);
      }
    }
    for (const part of rest) {
      if (!type || type.kind === "enum") return undefined;
      type = this.pm.memberOf(type, part.name)?.type;
    }
    return type;
  }
}
