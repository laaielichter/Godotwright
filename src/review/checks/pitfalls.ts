import type { ApiMethod } from "../../api/types.js";
import { functionArity, IDENT, matchingParen, splitAnnotations, splitStatements, statementSpans, type FunctionInfo, type LogicalLine } from "../../godot/gdscript.js";
import { finding, type Finding } from "../rules.js";
import type { ClassModel, ProjectModel } from "../model.js";
import { bodyOf } from "./performance.js";

/**
 * Mistakes that real projects made and Godot only shows at runtime (or not at all): each rule here comes from a
 * lesson in data/lessons.json, where the symptom, the cause and the fix are written down.
 */

const IMAGE_FILE = /\.(?:png|jpe?g|webp|bmp|tga|svg|exr|hdr|ktx2?|dds)$/i;
const MOJIBAKE = /Ã[\u0080-¿]|Â[ -¿]|â€/;
const TICK_CALLBACKS = new Set(["_physics_process", "_process"]);

export function checkScriptPitfalls(pm: ProjectModel, path: string): Finding[] {
  const script = pm.data.scripts.get(path);
  const source = pm.data.sources.get(path) ?? "";
  if (!script) return [];
  const out: Finding[] = [];
  const lines = script.logicalLines;

  for (const ll of lines) {
    // `x is T and is_instance_valid(x)`: the type test on a freed object is the error, so the guard never runs.
    const order = /(?<![\w.])([A-Za-z_][\w.]*)\s+is\s+(?:not\s+)?[A-Za-z_][\w.]*\s+and\s+is_instance_valid\s*\(\s*([A-Za-z_][\w.]*)\s*\)/.exec(ll.code);
    if (order && order[1] === order[2]) {
      out.push(
        finding(
          "api/freed-check-order",
          path,
          ll.line,
          `"${order[1]} is ..." runs before is_instance_valid(${order[1]}); when it was freed, the type test itself is an error ("Left operand of 'is' is a previously freed instance"). Check is_instance_valid first.`,
        ),
      );
    }

    if (/\bget_meta\s*\(\s*(?:&?"[^"]*"|[\w.]+)\s*,\s*null\s*\)/.test(ll.code)) {
      out.push(finding("api/get-meta-null-default", path, ll.line, "get_meta() with a null default prints an error when the entry is missing (a null default means no default). Check has_meta() first."));
    }

    const parsed = /^(?:@\w+(?:\([^)]*\))?\s+)*(?:static\s+)?var\s+([A-Za-z_]\w*)\s*:\s*(Array|Dictionary)\b[^=]*=\s*(JSON\s*\.\s*parse_string|str_to_var|bytes_to_var(?:_with_objects)?)\s*\(/.exec(ll.code);
    if (parsed) {
      out.push(
        finding(
          "api/parse-into-typed",
          path,
          ll.line,
          `${parsed[3]!.replace(/\s+/g, "")}() returns null for a missing or broken input, and null cannot be a ${parsed[2]}, so the function stops right here. Parse into a Variant and check it with \`is ${parsed[2]}\` first.`,
        ),
      );
    }

    for (const m of ll.text.matchAll(/(?:\b(Image)\s*\.\s*load_from_file|\b([A-Za-z_]\w*)\s*\.\s*load)\s*\(\s*"(res:\/\/[^"]+)"/g)) {
      const receiver = m[1] ?? m[2]!;
      if (receiver === "ResourceLoader" || !IMAGE_FILE.test(m[3]!)) continue;
      out.push(
        finding(
          "api/image-load-res",
          path,
          ll.line,
          `${receiver}.${m[1] ? "load_from_file" : "load"}("${m[3]}") reads the source image, which an exported game does not contain (it ships the imported texture), and skips mipmaps and VRAM compression. Use load("${m[3]}") as Texture2D.`,
        ),
      );
    }

    if (MOJIBAKE.test(ll.text)) {
      const sample = MOJIBAKE.exec(ll.text)![0];
      out.push(finding("quality/mojibake", path, ll.line, `"${sample}" is text that was encoded twice (UTF-8 read as Latin-1), so players see it as written. Retype the characters and save the file as UTF-8.`));
    }
  }

  // A glTF turned into a scene at runtime keeps its images as they are: no mipmaps and no VRAM compression.
  const generates = lines.find((l) => /\.\s*generate_scene\s*\(/.test(l.code));
  if (generates && /\bGLTF(?:Document|State)\b/.test(source) && !/\bgenerate_mipmaps\s*\(/.test(source) && !/^\s*extends\s+Editor\w*/m.test(source)) {
    out.push(
      finding(
        "performance/runtime-gltf-mipmaps",
        path,
        generates.line,
        "A glTF loaded at runtime gets textures without mipmaps or VRAM compression (the import step never runs): they shimmer at a distance and take several times the video memory. Call Image.generate_mipmaps() on its images, or bake the model into a scene with imported textures.",
      ),
    );
  }

  // Moving platforms switched off and never switched back on.
  const off = lines.filter((l) => /\bplatform_floor_layers\s*=\s*0\s*$/.test(l.code));
  const restored = lines.some((l) => /\bplatform_floor_layers\s*=(?!=)\s*(?!0\s*$)\S/.test(l.code));
  if (off.length && !restored) {
    out.push(
      finding(
        "quality/platform-layers-not-restored",
        path,
        off[0]!.line,
        "platform_floor_layers is set to 0 here and never set back, so the body will not ride any moving platform again. Save the old value and restore it when your own carrying ends.",
      ),
    );
  }

  for (const model of pm.modelsOf(path)) {
    for (const fn of model.outline.functions) {
      if (!TICK_CALLBACKS.has(fn.name)) continue;
      const body = bodyOf(lines, fn);
      out.push(...awaitInProcess(body, fn.name, path));
      // reset_physics_interpolation() on every tick: the node draws at the raw physics pose and jitters.
      for (const ll of body) {
        if (!/\breset_physics_interpolation\s*\(\s*\)/.test(ll.code) || conditional(body, ll)) continue;
        out.push(
          finding(
            "quality/interpolation-reset-every-tick",
            path,
            ll.line,
            `reset_physics_interpolation() runs on every ${fn.name === "_process" ? "frame" : "tick"}, so the node is drawn at its raw physics pose and jitters next to interpolated nodes. Call it only after a teleport.`,
          ),
        );
      }
    }
  }

  // A GPU texture read back on every pass of a loop: each get_image() waits for the GPU. Test runners and editor
  // scripts read textures on purpose, and a screenshot (a viewport's texture) can only be read back.
  for (const model of pm.modelsOf(path).filter((m) => !["SceneTree", "EditorScript"].includes(pm.nativeOf(m)) && !script.tool)) {
    for (const fn of model.outline.functions) {
      const body = bodyOf(lines, fn);
      const read = body.find((ll) => /\.\s*get_image\s*\(\s*\)/.test(ll.code) && !/get_texture\s*\(\s*\)\s*\.\s*get_image/.test(ll.code) && insideLoop(body, ll));
      if (read) {
        out.push(
          finding(
            "performance/get-image-in-loop",
            path,
            read.line,
            "get_image() inside a loop reads a texture back from the GPU on every pass, and each read waits for the GPU (stalls of milliseconds each). Keep the Image you uploaded, or read back once outside the loop.",
          ),
        );
      }
    }
  }

  out.push(...treeTestReadsTooEarly(pm, path, lines));
  out.push(...overrideSignatures(pm, path));
  out.push(...duplicateDeclarations(pm, path));
  out.push(...voidReturnValues(pm, path, lines));
  out.push(...integerDivisions(pm, path, lines));
  out.push(...selfComparisons(pm, path, lines));
  out.push(...connectCalledHandlers(pm, path, lines));
  if (lines.some((ll) => /\.\s*(?:erase|remove_at)\s*\(/.test(ll.code))) {
    for (const model of pm.modelsOf(path)) {
      for (const fn of model.outline.functions) {
        out.push(...eraseWhileIterating(path, fn, bodyOf(lines, fn)));
      }
    }
  }
  return out;
}

function awaitInProcess(body: LogicalLine[], callback: string, path: string): Finding[] {
  if (!body.some((ll) => ll.code.includes("await"))) return [];
  const out: Finding[] = [];
  const statements = splitStatements([...outsideLambdas(body)]);
  for (const [i, ll] of statements.entries()) {
    const wait = /(?<![\p{XID_Continue}.$%])await(?!\p{XID_Continue})/u.exec(ll.code);
    if (!wait || reentryBlocked(statements, i, callback)) continue;
    const line = ll.lineStarts?.findLast((start) => start.offset <= wait.index)?.line ?? ll.line;
    const tick = callback === "_process" ? "frame" : "physics tick";
    out.push(
      finding(
        "quality/await-in-process",
        path,
        line,
        `${callback}() can start a new wait every ${tick} while the previous one is still pending. Use a Timer or count time with delta.`,
      ),
    );
  }
  return out;
}

const FLAG_TEST = new RegExp(String.raw`^if\s+(?:\(\s*)?(not\s+|!\s*)?(?:self\s*\.\s*)?(${IDENT})(?:\s*\))?\s*:\s*(return)?$`, "u");
const FLAG_SET = new RegExp(String.raw`^(?:self\s*\.\s*)?(${IDENT})\s*=(?!=)\s*(.*)$`, "u");

/** Walk back along the path to the await. A sibling block cannot guarantee a guard, and the last assignment wins. */
function reentryBlocked(body: LogicalLine[], at: number, callback: string): boolean {
  const flags = new Map<string, string>();
  let sawToggle = false;
  let indent = body[at]!.indent;
  for (let i = at - 1; i >= 0; i--) {
    const ll = body[i]!;
    if (ll.indent > indent) continue;
    const enclosing = ll.indent < indent;
    indent = ll.indent;
    const toggle = /^(?:self\s*\.\s*)?set(_(?:physics_)?process)\s*\((.*)\)$/.exec(ll.code);
    if (!sawToggle && toggle?.[1] === callback) {
      if (toggle[2]!.trim() === "false") return true;
      sawToggle = true;
    }
    const set = FLAG_SET.exec(ll.code);
    if (set && !flags.has(set[1]!)) flags.set(set[1]!, set[2]!);
    const test = FLAG_TEST.exec(ll.code);
    if (!test) continue;
    const next = body[i + 1]!;
    const returns = test[3] || (next.indent > indent && next.code === "return");
    if (!enclosing && !returns) continue;
    // "if busy: return" and the body of "if not busy:" both close when busy becomes true.
    const blocksWhenTrue = enclosing ? !!test[1] : !test[1];
    if (flags.get(test[2]!) === (blocksWhenTrue ? "true" : "false")) return true;
  }
  return false;
}

const ARRAY_PATH = String.raw`${IDENT}(?:\s*\.\s*${IDENT})*`;
const ARRAY_NAME = new RegExp(`^${ARRAY_PATH}$`, "u");
const REMOVE = new RegExp(String.raw`^(${ARRAY_PATH})\s*\.\s*(erase|remove_at)\s*\(`, "u");
const BINDING = new RegExp(String.raw`^(?:(var|const)\s+)?(${ARRAY_PATH})\s*(?::[^=]*)?=(?!=)\s*(.*)$`, "u");
const FOR = new RegExp(String.raw`^for\s+(${IDENT})(?:\s*:[^:]+?)?\s+in\s+([^:]+):`, "u");
const WHILE = new RegExp(String.raw`^while\s+(${IDENT})\s*<\s*([^:]+):`, "u");
const SIZE = new RegExp(String.raw`^(${ARRAY_PATH})\s*\.\s*size\s*\(\s*\)$`, "u");

interface ArrayScope {
  indent: number;
  names: Map<string, string>;
  loop?: { source?: string; array?: string; index?: string; manual: boolean };
  lambda?: boolean;
}

/** An unqualified member and self.member agree unless a parameter, local or loop variable shadows it. */
function arrayKey(names: Map<string, string>, ref: string): string {
  const name = ref.replace(/\s/g, "");
  const [root, ...members] = name.split(".");
  if (!members.length) return names.has(name) ? name : `self.${name}`;
  const owner = root === "self" ? root : names.get(root!) ?? `self.${root}`;
  return [owner, ...members].join(".");
}

function arrayValue(names: Map<string, string>, ref: string): string {
  const key = arrayKey(names, ref);
  return names.get(key) ?? key;
}

function bindArray(scopes: ArrayScope[], binding: RegExpExecArray, at: number): void {
  const names = scopes.at(-1)!.names;
  const key = binding[1] ? binding[2]! : arrayKey(names, binding[2]!);
  const rhs = binding[3]!;
  const value = ARRAY_NAME.test(rhs) ? arrayValue(names, rhs) : `assignment:${at}`;
  // After a conditional reassignment neither the old nor the new alias is certain.
  if (!binding[1] && value !== names.get(key)) {
    for (let b = scopes.length - 2; b >= 0; b--) {
      const parent = scopes[b]!.names;
      if (scopes[b + 1]!.lambda || parent.get(key) !== names.get(key)) break;
      parent.set(key, `unknown:${at}`);
    }
  }
  names.set(key, value);
}

/** Keep the array the loop started with, even if a local is later rebound to another array. */
function eraseWhileIterating(path: string, fn: FunctionInfo, body: LogicalLine[]): Finding[] {
  if (!body.some((ll) => /^(?:for|while)\b/.test(ll.code))) return [];
  const out: Finding[] = [];
  const statements = splitStatements(body);
  const params = new Map(fn.params.map((p) => [p.name, p.name]));
  const blocks: ArrayScope[] = [{ indent: -1, names: params }];
  for (const [i, ll] of statements.entries()) {
    while (blocks.at(-1)!.indent >= ll.indent) blocks.pop();
    const names = blocks.at(-1)!.names;
    let code = ll.code;
    if (opensMultilineLambda(code)) {
      blocks.push({ indent: ll.indent, names: new Map(), lambda: true });
      continue;
    }
    if (/^(?:for|while)\b/.test(code)) {
      const each = FOR.exec(code);
      const header = each ?? WHILE.exec(code);
      const expression = header?.[2]?.trim() ?? "";
      const range = each && /^range\s*\(\s*(?:0\s*,\s*)?(.+?)\s*\)$/.exec(expression);
      const size = SIZE.exec(range?.[1] ?? expression);
      const ref = size?.[1] ?? (each && ARRAY_NAME.test(expression) ? expression : undefined);
      const source = ref?.replace(/\s/g, "");
      const loop = { source, array: source && arrayValue(names, source), index: size ? header?.[1] : undefined, manual: !each };
      const inner = new Map(names);
      if (each) inner.set(each[1]!, `loop:${i}`);
      blocks.push({ indent: ll.indent, names: inner, loop });
      if (!header) continue;
      code = code.slice(header[0].length).trim();
    } else if (code.endsWith(":")) {
      blocks.push({ indent: ll.indent, names: new Map(names) });
      continue;
    }

    const binding = BINDING.exec(code);
    if (binding) {
      bindArray(blocks, binding, i);
      continue;
    }
    code = code.replace(/^(?:if|elif|else)\b.*:\s*/, "");
    const call = REMOVE.exec(code);
    if (!call) continue;
    const receiver = call[1]!.replace(/\s/g, "");
    const array = arrayValue(blocks.at(-1)!.names, receiver);
    const next = statements[i + 1];
    for (let b = blocks.length - 1; b >= 0; b--) {
      const { loop, indent, lambda } = blocks[b]!;
      if (lambda) break;
      if (!loop?.source || loop.array !== array) continue;
      // A forward range can still remove in reverse order by computing an index from the end.
      if (loop.index && call[2] === "remove_at" && firstCallArgument(code, call[0].length - 1) !== loop.index) continue;
      if (next && (next.indent > indent || next.line === ll.line)) {
        if (/^return\b/.test(next.code)) break;
        if (next.code === "break" && !blocks.slice(b + 1).some((block) => block.loop)) continue;
      }
      if (loop.manual && (!loop.index || !advancesIndex(statements, i, indent, loop.index))) continue;
      out.push(
        finding(
          "api/erase-while-iterating",
          path,
          ll.line,
          `${receiver}.${call[2]}() shifts elements while you loop over ${loop.source}, so you can skip the next element. Loop over ${loop.source}.duplicate(), go backwards by index, or use ${loop.source}.filter(...).`,
        ),
      );
      break;
    }
  }
  return out;
}

/** A while loop can safely keep the same index after removal. Only warn when it advances on this path. */
function advancesIndex(body: LogicalLine[], at: number, loopIndent: number, index: string): boolean {
  let indent = body[at]!.indent;
  for (let i = at + 1; i < body.length; i++) {
    const ll = body[i]!;
    if (ll.indent <= loopIndent) break;
    if (ll.indent > indent) continue;
    indent = ll.indent;
    if (/^(?:break|continue|return)\b/.test(ll.code)) break;
    const step = ll.code.replace(/\s/g, "");
    if (step === `${index}+=1` || step === `${index}=${index}+1`) return true;
    if (step.startsWith(`${index}=`) || step.startsWith(`${index}-=`)) break;
  }
  return false;
}

const DECLARATION = new RegExp(String.raw`^(?:static\s+)?(var|const)\s+(${IDENT})(?:\s*:\s*([^:=]+?))?\s*(?:(:?=)\s*(.*))?$`, "u");
const LOOP_VARIABLE = new RegExp(String.raw`^for\s+(${IDENT})(?:\s*:\s*(${IDENT}))?\s+in\b`, "u");
const ASSIGNMENT = new RegExp(String.raw`^((?:self\.)?${IDENT})\s*=(?!=)\s*(.*)$`, "u");
const OPERAND = new RegExp(String.raw`^(self\.)?(${IDENT})(\(\))?$`, "u");
const INTEGER = /^[+-]?\d(?:_?\d)*$/;

/** Only a division that directly supplies a float. A nested division may deliberately produce an integer. */
function integerDivisions(pm: ProjectModel, path: string, lines: LogicalLine[]): Finding[] {
  if (!lines.some((ll) => ll.code.includes("/"))) return [];
  const out: Finding[] = [];
  const locals: { indent: number; name: string; type?: string }[] = [];
  let currentFn: FunctionInfo | undefined;
  let lambdaIndent: number | undefined;
  for (const { line, start, end } of statementSpans(lines)) {
    if (lambdaIndent !== undefined && line.indent > lambdaIndent) continue;
    lambdaIndent = undefined;
    while (locals.length && locals.at(-1)!.indent > line.indent) locals.pop();

    let { rest: code } = splitAnnotations(line.code.slice(start, end));
    if (/^(?:static\s+)?func\s+/.test(code)) {
      const colon = code.indexOf(":", matchingParen(code, code.indexOf("(")));
      if (colon < 0) continue;
      code = code.slice(colon + 1).trim();
    } else if (code.includes("func") && opensMultilineLambda(code)) {
      lambdaIndent = line.indent;
    }

    const decl = DECLARATION.exec(code);
    const loop = LOOP_VARIABLE.exec(code);
    if (!decl && !loop && !code.includes("/")) continue;
    const scope = pm.scopeAt(path, line.line);
    if (!scope) continue;
    const { model, fn } = scope;
    const literalType = (expr: string) => {
      const type = pm.literalType(expr, model);
      return type?.kind === "native" ? type.name : undefined;
    };
    if (fn !== currentFn) {
      currentFn = fn;
      locals.length = 0;
      for (const p of fn?.params ?? []) {
        const type = p.type ?? (p.inferred && p.default ? literalType(p.default) : undefined);
        locals.push({ indent: fn!.indent, name: p.name, type });
      }
    }
    if (fn && loop) locals.push({ indent: line.indent + 1, name: loop[1]!, type: loop[2] });
    if (fn && decl) {
      // A plain var x = 5 is still a Variant. Record unknown types too, so they hide a member of the same name.
      const inferred = decl[4] === ":=" || decl[1] === "const";
      const type = decl[3] ?? (inferred && decl[5] ? literalType(decl[5]) : undefined);
      locals.push({ indent: line.indent, name: decl[2]!, type });
    }
    if (!code.includes("/")) continue;

    const typeOf = (expr: string): string | undefined => {
      if (INTEGER.test(expr)) return "int";
      const operand = OPERAND.exec(expr);
      if (!operand) return undefined;
      const [, self, name, call] = operand;
      const local = !self && locals.findLast((v) => v.name === name);
      if (local) return call ? undefined : local.type;
      const member = pm.memberOf({ kind: "script", model, meta: false }, name!);
      if (!member || (call ? member.kind !== "method" : member.kind !== "property" && member.kind !== "constant")) return undefined;
      return member.type?.kind === "native" ? member.type.name : undefined;
    };

    const assignment = ASSIGNMENT.exec(code);
    let value: string | undefined;
    if (decl) {
      if (decl[3] === "float") value = decl[5];
    } else if (assignment) {
      if (typeOf(assignment[1]!) === "float") value = assignment[2];
    } else if (fn?.returnType === "float") {
      value = returnValueOnLine(withoutInlineLambdaBodies(code));
    }
    if (!value) continue;
    const message = integerDivisionMessage(value, typeOf);
    if (!message) continue;
    const offset = end - value.length + value.indexOf("/");
    const at = line.lineStarts?.findLast((s) => s.offset <= offset)?.line ?? line.line;
    out.push(finding("quality/integer-division", path, at, message));
  }
  return out;
}

interface SelfBlock {
  indent: number;
  /** Locals, parameters and loop variables in scope, with their declared type when known. */
  names: Map<string, string | undefined>;
  /** Names that hide a member without being plain locals themselves (local constants, a setter's parameter). */
  shadowed: Set<string>;
  /** True inside a function, lambda or property accessor, where a `var` is a local. */
  localScope: boolean;
}

interface SelfRef {
  kind: "local" | "member";
  name: string;
  display: string;
  type?: string;
}

const SELF_KEYWORDS = new Set(["and", "or", "not", "in", "is", "as", "await", "return", "if", "elif", "else", "while", "for", "match", "func", "var", "const", "static", "self", "super", "true", "false", "null", "pass", "break", "continue", "void"]);
const SELF_OPERAND = new RegExp(String.raw`^(self\s*\.\s*)?(${IDENT})$`, "u");
const SELF_ASSIGNMENT = new RegExp(String.raw`(?:^|:\s*)(\(?\s*(?:self\s*\.\s*)?${IDENT}\s*\)?)\s*=(?!=)\s*(\(?\s*(?:self\s*\.\s*)?${IDENT}\s*\)?)\s*$`, "u");
const ACCESSOR_HEAD = new RegExp(String.raw`^(?:set|get)\s*(?:\(\s*(${IDENT})(?:\s*:[^)]*)?\))?\s*:$`, "u");
const LAMBDA_PARAMS = /(?<![\p{XID_Continue}.])func(?![\p{XID_Continue}])\s*(?:[\p{XID_Start}_][\p{XID_Continue}_]*\s*)?\(([^)]*)\)/u;

/**
 * `a == a` and `hp = hp`: both sides are the same name, so the comparison tells nothing and the assignment
 * changes nothing; almost always one side was meant to be another value (`hp = value`). It stays quiet
 * whenever the name might be a property: declared in this file with a `set` or `get`, or not declared in
 * this file at all (it can come from a parent class, a native class or an autoload). Only a local, a
 * parameter, a loop variable, or a plain member variable declared in this file can fire, and a float
 * compared with itself is the NaN test, like `x != x`.
 */
function selfComparisons(pm: ProjectModel, path: string, lines: LogicalLine[]): Finding[] {
  if (!lines.some((ll) => ll.code.includes("==") || ll.code.includes("="))) return [];
  const out: Finding[] = [];
  const seen = new Set<string>();
  const plainByModel = new Map<string, Map<string, string | undefined>>();

  const plainMembers = (model: ClassModel): Map<string, string | undefined> => {
    let plain = plainByModel.get(model.id);
    if (plain) return plain;
    plain = new Map();
    const accessor = new Set<string>();
    for (const v of model.outline.variables) {
      if (hasAccessor(lines, v.name, v.line)) accessor.add(v.name);
      else if (!plain.has(v.name)) plain.set(v.name, v.type);
    }
    for (const name of accessor) plain.delete(name);
    plainByModel.set(model.id, plain);
    return plain;
  };

  let scopeKey = "";
  let blocks: SelfBlock[] = [];
  for (const ll of splitStatements(lines)) {
    const scope = pm.scopeAt(path, ll.line);
    if (!scope) continue;
    const { model, fn } = scope;
    const key = `${model.id}:${fn?.line ?? 0}`;
    if (key !== scopeKey) {
      scopeKey = key;
      const names = new Map<string, string | undefined>();
      for (const p of fn?.params ?? []) names.set(p.name, p.type);
      if (fn?.rest) names.set(fn.rest.name, fn.rest.type);
      blocks = [{ indent: -1, names, shadowed: new Set(), localScope: fn !== undefined }];
    }
    while (blocks.length > 1 && blocks.at(-1)!.indent >= ll.indent) blocks.pop();
    const block = blocks.at(-1)!;
    const plain = plainMembers(model);

    const resolve = (operand: string, at: SelfBlock = block): SelfRef | undefined => {
      const m = SELF_OPERAND.exec(operand.replace(/\s+/g, ""));
      if (!m || SELF_KEYWORDS.has(m[2]!)) return undefined;
      const name = m[2]!;
      if (m[1]) {
        if (fn?.static || !plain.has(name)) return undefined;
        return { kind: "member", name, display: `self.${name}`, type: plain.get(name) };
      }
      if (at.names.has(name)) return { kind: "local", name, display: name, type: at.names.get(name) };
      if (at.shadowed.has(name) || !plain.has(name)) return undefined;
      return { kind: "member", name, display: name, type: plain.get(name) };
    };
    const report = (message: string) => {
      const at = `${ll.line}:${message}`;
      if (seen.has(at)) return;
      seen.add(at);
      out.push(finding("quality/self-comparison", path, ll.line, message));
    };
    const scan = (code: string, at: SelfBlock = block) => {
      const resolveAt = (operand: string) => resolve(operand, at);
      // A self-assignment is a whole statement (or the body after a colon), so on a very long line only
      // its tail can hold one; scanning the whole line would make the review quadratic on long lines.
      const assign = SELF_ASSIGNMENT.exec(code.length <= 4096 ? code : code.slice(-512));
      if (assign) {
        const left = resolveAt(unwrapOperand(assign[1]!));
        const right = resolveAt(unwrapOperand(assign[2]!));
        if (left && right && left.kind === right.kind && left.name === right.name) {
          report(`"${left.display} = ${right.display}" assigns "${left.name}" to itself, so nothing changes. Did you mean to assign a different value?`);
        }
      }
      for (let i = code.indexOf("=="); i >= 0; i = code.indexOf("==", i + 2)) {
        if (/[=!<>]/.test(code[i - 1] ?? "") || code[i + 2] === "=") continue;
        // Only a window around the operator: an operand longer than this is not a plain name anyone
        // writes, and slicing the whole line per operator is quadratic on a line of comparisons.
        const leftText = operandBefore(code.slice(Math.max(0, i - 160), i));
        const rightText = operandAfter(code.slice(i + 2, i + 162));
        if (!leftText || !rightText) continue;
        const left = resolveAt(leftText);
        const right = resolveAt(rightText);
        if (!left || !right || left.kind !== right.kind || left.name !== right.name) continue;
        if (left.type === "float" || right.type === "float") continue;
        report(`"${left.display} == ${right.display}" compares "${left.name}" with itself. Did you mean to compare it with a different value?`);
      }
    };
    const pushBlock = (names: Map<string, string | undefined>, shadowed: Set<string>, localScope: boolean): SelfBlock => {
      const inner: SelfBlock = { indent: ll.indent, names, shadowed, localScope };
      blocks.push(inner);
      return inner;
    };
    const copyBlock = (localScope = block.localScope): SelfBlock => pushBlock(new Map(block.names), new Set(block.shadowed), localScope);

    let { rest: code } = splitAnnotations(ll.code.trim());
    code = code.trim();
    if (!code || /^(?:extends|class_name|signal|enum|class)\b/.test(code)) continue;

    if (/^(?:static\s+)?func\s+/.test(code) && fn && ll.line === fn.line) {
      const colon = code.indexOf(":", matchingParen(code, code.indexOf("(")));
      if (colon >= 0) scan(withoutInlineLambdaBodies(code.slice(colon + 1).trim()));
      continue;
    }
    const accessor = ACCESSOR_HEAD.exec(code);
    if (accessor) {
      const inner = copyBlock(true);
      if (accessor[1]) inner.shadowed.add(accessor[1]);
      continue;
    }
    if (opensMultilineLambda(code)) {
      const lambda = LAMBDA_PARAMS.exec(code);
      scan(withoutInlineLambdaBodies(code.slice(0, lambda?.index ?? code.length)));
      const decl = DECLARATION.exec(code);
      if (decl && block.localScope) block.names.set(decl[2]!, decl[3]);
      const inner = copyBlock(true);
      for (const param of (lambda?.[1] ?? "").split(",")) {
        const p = new RegExp(String.raw`^(?:\.\.\.)?(${IDENT})(?:\s*:\s*(${IDENT}))?`, "u").exec(param.trim());
        if (p) inner.names.set(p[1]!, p[2]);
      }
      continue;
    }
    code = withoutInlineLambdaBodies(code);
    const loop = FOR.exec(code);
    if (loop) {
      scan(code.slice(0, loop[0].length));
      const inner = copyBlock(true);
      inner.names.set(loop[1]!, LOOP_VARIABLE.exec(code)?.[2]);
      const rest = code.slice(loop[0].length).trim();
      if (rest) scan(rest, inner);
      continue;
    }
    if (/^for\b/.test(code)) {
      scan(code);
      copyBlock(true);
      continue;
    }
    scan(code);
    if (code.endsWith(":")) {
      // A property block at class level is not a local scope; its set/get heads push their own.
      copyBlock(block.localScope && !/^(?:@\w+(?:\([^)]*\))?\s+)*(?:static\s+)?var\s+/.test(code));
      continue;
    }
    const decl = DECLARATION.exec(code);
    if (decl && block.localScope) {
      if (decl[1] === "const") block.shadowed.add(decl[2]!);
      else block.names.set(decl[2]!, decl[3]);
    }
  }
  return out;
}

/** True when the member variable declared at `line` has a `set` or `get`, in any of GDScript's forms. */
function hasAccessor(lines: LogicalLine[], name: string, line: number): boolean {
  const i = lines.findIndex((l) => l.line === line);
  if (i < 0) return true;
  const decl = new RegExp(String.raw`\bvar\s+${name}\b(.*)$`, "u").exec(lines[i]!.code);
  if (decl && /(?:^|[:,])\s*(?:set|get)\s*(?:=|\(|:)/.test(decl[1]!)) return true;
  for (let k = i + 1; k < lines.length && lines[k]!.indent > lines[i]!.indent; k++) {
    if (/^\s*(?:set|get)\s*(?:\(|:)/.test(lines[k]!.code)) return true;
  }
  return false;
}

/** The operand text without one pair of wrapping parentheses, or "" when the parentheses do not pair up. */
function unwrapOperand(operand: string): string {
  const text = operand.trim();
  const open = text.startsWith("(");
  const close = text.endsWith(")");
  if (open !== close) return "";
  return open ? text.slice(1, -1).trim() : text;
}

/** A plain name or `self.name` (optionally parenthesised) at the end of `prefix`, or undefined. */
function operandBefore(prefix: string): string | undefined {
  let text = prefix.trimEnd();
  let parenthesised = false;
  if (text.endsWith(")")) {
    parenthesised = true;
    text = text.slice(0, -1).trimEnd();
  }
  const m = new RegExp(String.raw`(self\s*\.\s*)?(${IDENT})$`, "u").exec(text);
  if (!m) return undefined;
  let before = text.slice(0, m.index).trimEnd();
  if (parenthesised) {
    if (!before.endsWith("(")) return undefined;
    before = before.slice(0, -1).trimEnd();
  }
  if (!before) return text.slice(m.index);
  // The name must be the whole left operand: after an operator it is only part of a larger expression
  // (`hp + 1 == hp` is a real comparison), so only a statement or expression start may precede it.
  if (/[([{:;,]$/.test(before)) return text.slice(m.index);
  if (before.endsWith("=") && !/[=!<>+\-*/%&|^]$/.test(before.slice(0, -1).trimEnd())) return text.slice(m.index);
  const word = new RegExp(String.raw`(${IDENT})$`, "u").exec(before)?.[1];
  if (word && ["return", "not", "and", "or", "if", "elif", "while", "match", "await", "in", "is", "as"].includes(word)) return text.slice(m.index);
  return undefined;
}

/** A plain name or `self.name` (optionally parenthesised) at the start of `suffix`, or undefined. */
function operandAfter(suffix: string): string | undefined {
  let text = suffix.trimStart();
  let parenthesised = false;
  if (text.startsWith("(")) {
    parenthesised = true;
    text = text.slice(1).trimStart();
  }
  const m = new RegExp(String.raw`^(self\s*\.\s*)?(${IDENT})`, "u").exec(text);
  if (!m) return undefined;
  let after = text.slice(m[0].length).trimStart();
  if (parenthesised) {
    if (!after.startsWith(")")) return undefined;
    after = after.slice(1).trimStart();
  }
  if (!after || /^[)\]},;:]/.test(after) || /^(?:==|!=|<=|>=|<|>)/.test(after)) return text.slice(0, m[0].length);
  const word = new RegExp(String.raw`^(${IDENT})`, "u").exec(after)?.[1];
  if (word && ["and", "or", "if", "else", "is", "in", "as"].includes(word)) return text.slice(0, m[0].length);
  return undefined;
}

function integerDivisionMessage(value: string, typeOf: (expr: string) => string | undefined): string | undefined {
  const parts = unwrapParentheses(value).split("/");
  if (parts.length !== 2) return undefined;
  const left = unwrapParentheses(parts[0]!);
  const right = unwrapParentheses(parts[1]!);
  if (typeOf(left) !== "int" || typeOf(right) !== "int") return undefined;

  let fix = `float(${right})`;
  if (INTEGER.test(right)) {
    // Use integer arithmetic even for GDScript literals beyond JavaScript's safe integer range.
    const divisor = BigInt(right.replaceAll("_", ""));
    if (divisor === 0n || divisor === 1n || divisor === -1n) return undefined;
    if (INTEGER.test(left) && BigInt(left.replaceAll("_", "")) % divisor === 0n) return undefined;
    fix = `${right}.0`;
  }
  return `"${left} / ${right}" divides two integers and drops the fractional part before conversion to float. Write ${left} / ${fix}, or use int for the result if truncation is intended.`;
}

/** A signal needs a Callable, not the result of immediately calling a local no-value handler. */
function connectCalledHandlers(pm: ProjectModel, path: string, lines: LogicalLine[]): Finding[] {
  const out: Finding[] = [];
  for (const model of pm.modelsOf(path)) {
    const handlers = new Set(model.outline.functions.filter((fn) => returnsNoValue(lines, fn)).map((fn) => fn.name));
    if (handlers.size === 0) continue;

    for (const fn of model.outline.functions) {
      for (const ll of bodyOf(lines, fn)) {
        const connect = /\.\s*connect\s*\(/g;
        for (let match = connect.exec(ll.code); match !== null; match = connect.exec(ll.code)) {
          const open = match.index + match[0].lastIndexOf("(");
          const argument = firstCallArgument(ll.code, open);
          const called = argument === undefined ? undefined : exactHandlerCall(argument);
          // `code` keeps quote positions but blanks their contents. Match the call
          // there, then inspect the original text to tell whether it had explicit
          // arguments without ever copying masked spaces into a recommendation.
          const sourceArgument = firstCallArgument(ll.text, open);
          const sourceCall = sourceArgument === undefined ? undefined : exactHandlerCall(sourceArgument);
          if (!called || !sourceCall || !handlers.has(called.name)) continue;
          const handler = `${called.onSelf ? "self." : ""}${called.name}`;
          const recommendation =
            sourceCall.args === undefined
              ? `Pass the function itself: connect(${handler}).`
              : "Pass a Callable, not the function result. Match its parameters to the signal's emitted arguments; bind only fixed values the signal does not provide.";
          out.push(
            finding(
              "api/connect-called-handler",
              path,
              ll.line,
              `connect() gets the result of ${handler}(), not the function: the handler runs now, and the signal has nothing to call. ${recommendation}`,
            ),
          );
        }
      }
    }
  }
  return out;
}

function returnsNoValue(lines: LogicalLine[], fn: FunctionInfo): boolean {
  if (fn.returnType !== undefined) return fn.returnType.trim() === "void";
  return !hasValueReturn(lines, fn);
}

function hasValueReturn(lines: LogicalLine[], fn: FunctionInfo): boolean {
  for (const ll of outsideLambdas(bodyOf(lines, fn))) {
    if (hasValueReturnOnLine(ll.code)) return true;
  }
  return false;
}

/** Skip indented lambda bodies and mask inline ones without moving tokens in the enclosing function. */
function* outsideLambdas(body: LogicalLine[]): Iterable<LogicalLine> {
  let lambdaIndent = Infinity;
  for (const ll of body) {
    if (ll.indent > lambdaIndent) continue;
    const lambda = LAMBDA_DECLARATION.test(ll.code);
    lambdaIndent = lambda && opensMultilineLambda(ll.code) ? ll.indent : Infinity;
    yield lambda ? { ...ll, code: withoutInlineLambdaBodies(ll.code) } : ll;
  }
}

function hasValueReturnOnLine(code: string): boolean {
  const returned = /(?<![\p{XID_Continue}.])return(?![\p{XID_Continue}])/gu;
  for (let match = returned.exec(code); match !== null; match = returned.exec(code)) {
    let index = match.index + match[0].length;
    const openers: string[] = [];
    const closers: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
    for (; index < code.length; index++) {
      const char = code[index]!;
      if (char === "\"" || char === "'") {
        index = afterString(code, index) - 1;
        continue;
      }
      if (char === ";" && openers.length === 0) break;
      const close = closers[char];
      if (close) openers.push(close);
      else if (char === ")" || char === "]" || char === "}") {
        if (openers.at(-1) === char) openers.pop();
      }
    }
    if (code.slice(match.index + match[0].length, index).trim()) return true;
    returned.lastIndex = index < code.length ? index + 1 : code.length;
  }
  return false;
}

function firstCallArgument(code: string, open: number): string | undefined {
  const closers: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
  const stack: string[] = [];
  const start = open + 1;
  for (let index = start; index < code.length; ) {
    const char = code[index]!;
    if (char === "\"" || char === "'") {
      index = afterString(code, index);
      continue;
    }
    const close = closers[char];
    if (close) {
      stack.push(close);
      index++;
      continue;
    }
    if (char === ")" || char === "]" || char === "}") {
      if (stack.length === 0) return char === ")" ? code.slice(start, index).trim() || undefined : undefined;
      if (stack.pop() !== char) return undefined;
      index++;
      continue;
    }
    if (char === "," && stack.length === 0) return code.slice(start, index).trim() || undefined;
    index++;
  }
  return undefined;
}

function exactHandlerCall(argument: string): { name: string; onSelf: boolean; args?: string } | undefined {
  const match = /^(?:(self)\s*\.\s*)?([\p{XID_Start}_][\p{XID_Continue}_]*)\s*\(/u.exec(argument);
  if (!match) return undefined;
  const open = match[0].lastIndexOf("(");
  const close = matchingCallParen(argument, open);
  if (close < 0 || argument.slice(close + 1).trim() !== "") return undefined;
  const args = argument.slice(open + 1, close).trim();
  return { name: match[2]!, onSelf: match[1] !== undefined, args: args || undefined };
}

function matchingCallParen(code: string, open: number): number {
  let depth = 0;
  for (let index = open; index < code.length; ) {
    const char = code[index]!;
    if (char === "\"" || char === "'") {
      index = afterString(code, index);
      continue;
    }
    if (char === "(") depth++;
    else if (char === ")" && --depth === 0) return index;
    index++;
  }
  return -1;
}

function afterString(code: string, start: number): number {
  const quote = code[start]!;
  const triple = code.startsWith(quote.repeat(3), start);
  const delimiter = triple ? quote.repeat(3) : quote;
  for (let index = start + delimiter.length; index < code.length; ) {
    if (code[index] === "\\") index += 2;
    else if (code.startsWith(delimiter, index)) return index + delimiter.length;
    else index++;
  }
  return code.length;
}

/** True when a line runs inside a for or while loop of its function. */
function insideLoop(body: LogicalLine[], ll: LogicalLine): boolean {
  let indent = ll.indent;
  for (const prev of [...body].filter((l) => l.line < ll.line).reverse()) {
    if (prev.indent >= indent) continue;
    if (/^(?:for|while)\b/.test(prev.code)) return true;
    indent = prev.indent;
  }
  return false;
}

/** A value returned from a function declared `-> void` prevents the script from loading. */
function voidReturnValues(pm: ProjectModel, path: string, lines: LogicalLine[]): Finding[] {
  const out: Finding[] = [];
  for (const model of pm.modelsOf(path)) {
    for (const fn of model.outline.functions) {
      if (fn.returnType !== "void") continue;
      for (const ll of outsideLambdas(bodyOf(lines, fn))) {
        const value = returnValueOnLine(ll.code);
        if (!value || isDirectCall(value)) continue;
        out.push(
          finding(
            "api/void-return-value",
            path,
            ll.line,
            `${fn.name}() is declared \"-> void\", so Godot cannot return a value from it. Remove the value, or give the function a return type.`,
          ),
        );
      }
    }
  }
  return out;
}

const LAMBDA_DECLARATION = /(?<![\p{XID_Continue}.])func(?![\p{XID_Continue}])\s*(?:[\p{XID_Start}_][\p{XID_Continue}_]*\s*)?\(/u;

export function opensMultilineLambda(code: string): boolean {
  const declaration = new RegExp(LAMBDA_DECLARATION, "gu");
  for (let match = declaration.exec(code); match !== null; match = declaration.exec(code)) {
    let depth = 0;
    let close = -1;
    for (let index = declaration.lastIndex - 1; index < code.length; index++) {
      if (code[index] === "(") depth++;
      else if (code[index] === ")" && --depth === 0) {
        close = index;
        break;
      }
    }
    if (close < 0) continue;
    const bodyColon = code.indexOf(":", close + 1);
    if (bodyColon >= 0 && code.slice(bodyColon + 1).trim() === "") return true;
  }
  return false;
}

/** Masks inline lambda bodies so their returns do not hide or impersonate enclosing-function returns. */
export function withoutInlineLambdaBodies(code: string): string {
  const masked = code.split("");
  const declaration = new RegExp(LAMBDA_DECLARATION, "gu");
  // The brackets open before the current lambda, carried forward from one lambda to the next (one pass, not one per
  // lambda), and the end of the last masked body: a lambda inside it is masked already.
  const openers: string[] = [];
  let scanned = 0;
  let maskedTo = -1;
  for (let match = declaration.exec(code); match !== null; match = declaration.exec(code)) {
    if (match.index < maskedTo) continue;
    let depth = 0;
    let close = -1;
    for (let index = declaration.lastIndex - 1; index < code.length; index++) {
      if (code[index] === "(") depth++;
      else if (code[index] === ")" && --depth === 0) {
        close = index;
        break;
      }
    }
    if (close < 0) continue;
    const bodyColon = code.indexOf(":", close + 1);
    if (bodyColon < 0 || code.slice(bodyColon + 1).trim() === "") continue;
    const bodyStart = bodyColon + 1;
    for (; scanned < bodyStart; scanned++) updateOpeners(openers, code[scanned]!);
    const bodyEnd = inlineLambdaBodyEnd(code, bodyStart, [...openers]);
    for (let index = bodyStart; index < bodyEnd; index++) masked[index] = " ";
    maskedTo = Math.max(maskedTo, bodyEnd);
  }
  return masked.join("");
}

const CLOSES = new Map([
  [")", "("],
  ["]", "["],
  ["}", "{"],
]);

/** The open brackets after one more character: an opener is pushed, the closer of the last one pops it. */
function updateOpeners(openers: string[], char: string): void {
  if (char === "(" || char === "[" || char === "{") openers.push(char);
  else if (CLOSES.get(char) === openers.at(-1)) openers.pop();
}

/** Ends an inline lambda before its containing delimiter or sibling argument; `openers` are the brackets open at `bodyStart`. */
function inlineLambdaBodyEnd(code: string, bodyStart: number, openers: string[]): number {
  const closes = CLOSES;
  const updateStack = (index: number): void => updateOpeners(openers, code[index]!);
  const enclosingDepth = openers.length;
  let matchHeader = false;
  let matchBody = false;
  for (let index = bodyStart; index < code.length; index++) {
    const char = code[index]!;
    if (char === "\"" || char === "'") {
      index = afterQuotedString(code, index) - 1;
      continue;
    }
    if (
      openers.length === enclosingDepth &&
      code.startsWith("match", index) &&
      !/[\p{XID_Continue}_]/u.test(code[index - 1] ?? "") &&
      !/[\p{XID_Continue}_]/u.test(code[index + 5] ?? "")
    ) {
      matchHeader = true;
      index += "match".length - 1;
      continue;
    }
    if (
      char === "," &&
      openers.length === enclosingDepth &&
      (!matchBody || !isMatchPatternComma(code, index))
    ) {
      return index;
    }
    if (closes.has(char) && openers.length === enclosingDepth) return index;
    if (char === ":" && openers.length === enclosingDepth && matchHeader) {
      matchHeader = false;
      matchBody = true;
    } else if (char === ";" && openers.length === enclosingDepth) {
      matchHeader = false;
    }
    updateStack(index);
  }
  return code.length;
}

/** A comma in a match arm's pattern list is not an argument separator. */
function isMatchPatternComma(code: string, comma: number): boolean {
  const declaration = new RegExp(LAMBDA_DECLARATION, "uy");
  const openers: string[] = [];
  const closes = new Map([
    [")", "("],
    ["]", "["],
    ["}", "{"],
  ]);
  let argumentStart = comma + 1;
  for (let index = argumentStart; index < code.length; index++) {
    const char = code[index]!;
    if (char === "\"" || char === "'") {
      index = afterQuotedString(code, index) - 1;
      continue;
    }
    if (openers.length === 0) {
      if (char === ":") return code.slice(comma + 1, index).trim().length > 0;
      if (char === ";" || closes.has(char)) return false;
      if (char === ",") argumentStart = index + 1;
      // A sibling lambda starts an argument. A lambda in a match guard follows its pattern.
      if (char === "f" && code.slice(argumentStart, index).trim() === "") {
        declaration.lastIndex = index;
        if (declaration.test(code)) return false;
      }
    }
    if (char === "(" || char === "[" || char === "{") openers.push(char);
    else if (closes.get(char) === openers.at(-1)) openers.pop();
  }
  return false;
}

/** Reads only the current return statement, stopping at a top-level semicolon. */
function returnValueOnLine(code: string): string | undefined {
  const returned = /(?<![\p{XID_Continue}.])return(?![\p{XID_Continue}])\s*/u.exec(code);
  if (!returned) return undefined;

  const start = returned.index + returned[0].length;
  const openers: string[] = [];
  const closes = new Map([
    [")", "("],
    ["]", "["],
    ["}", "{"],
  ]);
  for (let index = start; index < code.length; index++) {
    const char = code[index]!;
    if (char === "\"" || char === "'") {
      index = afterQuotedString(code, index) - 1;
      continue;
    }
    if (char === ";" && openers.length === 0) return code.slice(start, index).trim() || undefined;
    if (char === "(" || char === "[" || char === "{") openers.push(char);
    else if (closes.get(char) === openers.at(-1)) openers.pop();
  }
  return code.slice(start).trim() || undefined;
}

function afterQuotedString(code: string, start: number): number {
  const quote = code[start]!;
  const delimiter = code.startsWith(quote.repeat(3), start) ? quote.repeat(3) : quote;
  for (let index = start + delimiter.length; index < code.length; ) {
    if (code[index] === "\\") index += 2;
    else if (code.startsWith(delimiter, index)) return index + delimiter.length;
    else index++;
  }
  return code.length;
}

/** Calls can themselves be void, so leave direct call returns for a separate check. */
function isDirectCall(value: string): boolean {
  const awaitKeyword = /^await(?![\p{XID_Continue}_])/u;
  let expression = unwrapParentheses(value);
  const awaited = awaitKeyword.exec(expression);
  if (awaited) expression = unwrapParentheses(expression.slice(awaited[0].length));
  if (awaitKeyword.test(expression)) return false;
  let index = 0;
  const readIdentifier = (): boolean => {
    const identifier = /^[\p{XID_Start}_][\p{XID_Continue}_]*/u.exec(expression.slice(index));
    if (!identifier) return false;
    index += identifier[0].length;
    return true;
  };
  const skipWhitespace = (): void => {
    while (/\s/.test(expression[index] ?? "")) index++;
  };
  const readBalanced = (open: string, close: string): boolean => {
    if (expression[index] !== open) return false;
    let depth = 0;
    for (; index < expression.length; index++) {
      if (expression[index] === open) depth++;
      else if (expression[index] === close && --depth === 0) {
        index++;
        return true;
      }
    }
    return false;
  };
  const readQuotedString = (): boolean => {
    const quote = expression[index];
    if (quote !== "\"" && quote !== "'") return false;
    index++;
    while (index < expression.length) {
      if (expression[index] === "\\") index += 2;
      else if (expression[index++] === quote) return true;
    }
    return false;
  };
  const readPrimary = (): boolean => {
    skipWhitespace();
    if (expression[index] === "(") return readBalanced("(", ")");
    if (expression[index] === "[") return readBalanced("[", "]");
    if (expression[index] === "{") return readBalanced("{", "}");
    if (expression[index] === "\"" || expression[index] === "'") return readQuotedString();
    if (expression[index] === "$" || expression[index] === "%") {
      index++;
      if (expression[index] === "\"" || expression[index] === "'") return readQuotedString();
      if (!readIdentifier()) return false;
      while (expression[index] === "/") {
        index++;
        if (!readIdentifier()) return false;
      }
      return true;
    }
    return readIdentifier();
  };
  if (!readPrimary()) return false;

  let called = false;
  let endsInCall = false;
  for (;;) {
    skipWhitespace();
    if (expression[index] === ".") {
      index++;
      skipWhitespace();
      if (!readIdentifier()) return false;
      endsInCall = false;
      continue;
    }
    if (expression[index] === "[") {
      if (!readBalanced("[", "]")) return false;
      endsInCall = false;
      continue;
    }
    if (expression[index] !== "(") break;
    if (!readBalanced("(", ")")) return false;
    called = true;
    endsInCall = true;
  }

  return called && endsInCall && expression.slice(index).trim() === "";
}

function unwrapParentheses(value: string): string {
  let expression = value.trim();
  while (isWrappedInParentheses(expression)) expression = expression.slice(1, -1).trim();
  return expression;
}

function isWrappedInParentheses(value: string): boolean {
  if (!value.startsWith("(") || !value.endsWith(")")) return false;
  let depth = 0;
  for (let i = 0; i < value.length; i++) {
    if (value[i] === "(") depth++;
    else if (value[i] === ")") {
      depth--;
      if (depth === 0 && i !== value.length - 1) return false;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

/**
 * A test script that extends SceneTree adds its scene in _initialize(), but the nodes are only inside the tree after
 * the first frame: global positions read before an await are identity, and every call prints !is_inside_tree().
 */
function treeTestReadsTooEarly(pm: ProjectModel, path: string, lines: LogicalLine[]): Finding[] {
  const model = pm.modelsOf(path).find((m) => !m.owner);
  if (!model || pm.nativeOf(model) !== "SceneTree") return [];
  const fn = model.outline.functions.find((f) => f.name === "_initialize");
  if (!fn) return [];
  let added = false;
  for (const ll of bodyOf(lines, fn)) {
    if (/\bawait\b/.test(ll.code)) return [];
    if (/\b(?:root|get_root\s*\(\s*\))\s*\.\s*add_child\s*\(/.test(ll.code)) {
      added = true;
      continue;
    }
    if (added && /\.\s*(?:global_(?:position|transform|rotation|rotation_degrees|basis)\b|to_global\s*\(|to_local\s*\(|get_global_transform\s*\()/.test(ll.code)) {
      return [
        finding(
          "quality/tree-test-reads-too-early",
          path,
          ll.line,
          "This reads a global transform in _initialize() right after adding the scene to the root, before the nodes are inside the tree: the values are identity and Godot prints !is_inside_tree() for each call. Await process_frame after add_child() first.",
        ),
      ];
    }
  }
  return [];
}

/**
 * An override with fewer parameters than the function it overrides, or extra ones without a default: Godot stops with
 * "The function signature doesn't match the parent". A base class that gains a parameter does this to every override.
 */
function overrideSignatures(pm: ProjectModel, path: string): Finding[] {
  const out: Finding[] = [];
  for (const model of pm.modelsOf(path)) {
    for (const fn of model.outline.functions) {
      if (fn.static || fn.name === "_init" || fn.name === "_static_init") continue;
      const parent = parentSignature(pm, model, fn.name);
      if (!parent) continue;
      // Godot: the arguments the override accepts must include every call the parent accepts.
      const own = functionArity(fn);
      if (own.min <= parent.min && own.max >= parent.max) continue;
      const count = fn.params.length;
      const extra = count - parent.count;
      const s = (n: number) => (n === 1 ? "" : "s");
      const why =
        own.max < parent.max && parent.max === Number.POSITIVE_INFINITY
          ? `has no rest parameter, but ${parent.where} takes any number of extra arguments`
          : own.max < parent.max
            ? `takes ${count} parameter${s(count)} here, but ${parent.where} takes ${parent.count}`
            : extra > 0
              ? `adds ${extra} parameter${s(extra)} to ${parent.where} without a default`
              : `needs ${own.min} argument${s(own.min)}, but ${parent.where} can be called with ${parent.min}`;
      out.push(
        finding(
          "api/override-signature",
          path,
          fn.line,
          `${fn.name}() ${why}. Godot stops with "The function signature doesn't match the parent". Keep the parent's parameters; extra ones need a default value.`,
        ),
      );
    }
  }
  return out;
}

/** The parameters of the function a method overrides: in a script it extends, or a virtual method of the engine class. */
function parentSignature(pm: ProjectModel, model: ClassModel, name: string): { count: number; min: number; max: number; where: string } | undefined {
  for (const m of pm.chain(model).slice(1)) {
    const f = m.outline.functions.find((x) => x.name === name && !x.static);
    if (f) return { count: f.params.length, ...functionArity(f), where: `the version in ${m.name ?? m.path}` };
  }
  const base = pm.nativeOf(model);
  const method = pm.api.member(base, name).find((e) => e.kind === "method")?.item as ApiMethod | undefined;
  if (!method || !/\bvirtual\b/.test(method.qualifiers ?? "") || /\bvararg\b/.test(method.qualifiers ?? "")) return undefined;
  const params = method.params ?? [];
  return { count: params.length, min: params.filter((p) => p.default === undefined).length, max: params.length, where: `${base}.${name}()` };
}


/** True when a line only runs under a condition: inside an if, elif, else, match or while, or after an early return. */
function conditional(body: LogicalLine[], ll: LogicalLine): boolean {
  let indent = ll.indent;
  for (const prev of [...body].filter((l) => l.line < ll.line).reverse()) {
    if (/\breturn\b/.test(prev.code)) return true;
    if (prev.indent < indent) {
      if (/^(?:if|elif|else|match|while)\b/.test(prev.code) || /:\s*$/.test(prev.code) && !/^for\b/.test(prev.code)) return true;
      indent = prev.indent;
    }
  }
  return false;
}

/** The same member twice in one class: Godot stops with a parse error. A merge or a patch that adds code twice does this. */
function duplicateDeclarations(pm: ProjectModel, path: string): Finding[] {
  const out: Finding[] = [];
  for (const model of pm.modelsOf(path)) {
    const o = model.outline;
    const members = [
      ...o.functions.map((f) => ({ name: f.name, line: f.line, kind: "function" })),
      ...o.variables.map((v) => ({ name: v.name, line: v.line, kind: "variable" })),
      ...o.constants.map((c) => ({ name: c.name, line: c.line, kind: "constant" })),
      ...o.signals.map((s) => ({ name: s.name, line: s.line, kind: "signal" })),
    ].sort((a, b) => a.line - b.line);
    const first = new Map<string, { line: number; kind: string }>();
    for (const m of members) {
      const before = first.get(m.name);
      if (!before) {
        first.set(m.name, m);
        continue;
      }
      out.push(
        finding(
          "api/duplicate-declaration",
          path,
          m.line,
          `"${m.name}" is declared twice in this class: as a ${before.kind} on line ${before.line} and as a ${m.kind} here. Godot stops with a parse error; remove one (a merge or a patch often adds the same code twice).`,
        ),
      );
    }
  }
  return out;
}

/** Small omni lights with a cube shadow: six shadow passes each, for a light that lights almost nothing. */
export function checkScenePitfalls(pm: ProjectModel): Finding[] {
  const out: Finding[] = [];
  for (const [path, file] of pm.data.resources) {
    if (file.kind !== "scene") continue;
    for (const n of file.nodes) {
      if (n.type !== "OmniLight3D" || n.props["shadow_enabled"] !== true) continue;
      const range = typeof n.props["omni_range"] === "number" ? n.props["omni_range"] : 5;
      const mode = typeof n.props["omni_shadow_mode"] === "number" ? n.props["omni_shadow_mode"] : 1;
      if (range > 3 || mode === 0) continue;
      out.push(
        finding(
          "performance/small-light-cube-shadow",
          path,
          n.line,
          `"${n.name}" lights ${range} m around it and casts a cube shadow: six shadow passes for a fill light. Turn its shadow off, or set omni_shadow_mode to dual paraboloid (two passes).`,
        ),
      );
    }
  }
  return out;
}
