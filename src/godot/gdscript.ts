/**
 * Lightweight GDScript outline extractor. It reads the structure of a script
 * (class, signals, functions, variables) without a full GDScript parser.
 */

export interface LogicalLine {
  /** Code of the statement with comments removed and continuation lines joined. */
  text: string;
  /**
   * Same as `text`, with string contents blanked to spaces (same length, quotes kept),
   * so tokens inside strings are ignored and positions still match `text`.
   */
  code: string;
  /** 1-based first physical line. */
  line: number;
  /** 1-based last physical line. */
  endLine: number;
  /** Offsets in the trimmed code where scanning resumes on later physical lines. */
  lineStarts?: { offset: number; line: number }[];
  /** Indentation width of the first physical line (tab = 4). */
  indent: number;
}

export interface Param {
  name: string;
  type?: string;
  /** True for `name := default`. */
  inferred: boolean;
  hasDefault: boolean;
  default?: string;
  /** True for a rest parameter, `...args: Array` (Godot 4.5+). */
  rest?: boolean;
}

export interface FunctionInfo {
  name: string;
  /** The positional parameters. A rest parameter is not one of them (Godot keeps it apart too): see `rest`. */
  params: Param[];
  /** The rest parameter, `...args: Array`: the function takes any number of arguments after `params`. */
  rest?: Param;
  returnType?: string;
  static: boolean;
  annotations: string[];
  line: number;
  endLine: number;
  indent: number;
}

export interface VariableInfo {
  name: string;
  type?: string;
  /** True for `var x := value`. */
  inferred: boolean;
  hasDefault: boolean;
  static: boolean;
  /** The `@export...` annotation, if any (e.g. `@export_range(0, 10)`). */
  exportAnnotation?: string;
  onready: boolean;
  annotations: string[];
  line: number;
}

export interface SignalInfo {
  name: string;
  params: Param[];
  line: number;
}

export interface ConstantInfo {
  name: string;
  type?: string;
  line: number;
}

export interface EnumInfo {
  name?: string;
  values: string[];
  line: number;
}

export interface ClassOutline {
  className?: string;
  extends?: string;
  signals: SignalInfo[];
  functions: FunctionInfo[];
  variables: VariableInfo[];
  constants: ConstantInfo[];
  enums: EnumInfo[];
  innerClasses: InnerClass[];
}

export interface InnerClass extends ClassOutline {
  name: string;
  line: number;
  endLine: number;
}

export interface ResourceRef {
  path: string;
  kind: "preload" | "load" | "change_scene_to_file" | "load_threaded_request";
  line: number;
}

export interface ScriptOutline extends ClassOutline {
  tool: boolean;
  abstract: boolean;
  icon?: string;
  preloads: ResourceRef[];
  lineCount: number;
  logicalLines: LogicalLine[];
}

/** A GDScript identifier: a Unicode XID start or `_`, then XID continue characters. */
export const IDENT = String.raw`[\p{XID_Start}_]\p{XID_Continue}*`;

/** Builds a regex with the `u` flag (needed for `\p{...}`). Values are inserted as written. */
function re(strings: TemplateStringsArray, ...values: string[]): RegExp {
  return new RegExp(String.raw(strings, ...values), "u");
}

/**
 * Statements joined with `;` on one line (`var a := f(); var b := g()`) as statements of their own, so a local declared
 * after a `;` is known. `code` has string contents blanked, so a `;` inside a string does not split.
 */
export function splitStatements(lines: LogicalLine[]): LogicalLine[] {
  return Array.from(statementSpans(lines), ({ line, start, end }) => {
    if (start === 0 && end === line.code.length) return line;
    return {
      text: line.text.slice(start, end),
      code: line.code.slice(start, end),
      line: line.line,
      endLine: line.endLine,
      indent: line.indent,
    };
  });
}

/** The trimmed statement spans in each original logical line. */
export function* statementSpans(lines: LogicalLine[]): Iterable<{ line: LogicalLine; start: number; end: number }> {
  for (const ll of lines) {
    if (!ll.code.includes(";")) {
      yield { line: ll, start: 0, end: ll.code.length };
      continue;
    }
    let depth = 0;
    let start = 0;
    for (let i = 0; i <= ll.code.length; i++) {
      const c = ll.code[i];
      if (i === ll.code.length || (c === ";" && depth === 0)) {
        const code = ll.code.slice(start, i);
        const offset = i - code.trimStart().length;
        const text = ll.text.slice(offset, i).trimEnd();
        if (text) yield { line: ll, start: offset, end: offset + text.length };
        start = i + 1;
      } else if (c === "(" || c === "[" || c === "{") depth++;
      else if (c === ")" || c === "]" || c === "}") depth = Math.max(0, depth - 1);
    }
  }
}

/**
 * The member declarations of one line at class level: `var a: Node; var b := 0` holds two. A line that opens a block (a
 * function, a class, a property with an accessor) stays whole: what follows its `;` belongs to the block.
 */
function memberStatements(ll: LogicalLine): LogicalLine[] {
  if (!ll.code.includes(";")) return [ll];
  const out: LogicalLine[] = [];
  for (const { start, end } of statementSpans([ll])) {
    const opensBlock = /\b(?:func|class)\b|:\s*(?:get|set)\b/.test(ll.code.slice(start, end));
    const stop = opensBlock ? ll.code.length : end;
    out.push({ ...ll, text: ll.text.slice(start, stop), code: ll.code.slice(start, stop) });
    if (opensBlock) break;
  }
  return out;
}

/** The text after `var name` or `const name` where that member is declared, also when it is not the first on its line. */
export function declarationTail(script: ScriptOutline, line: number, name: string): string | undefined {
  const ll = script.logicalLines.find((l) => l.line === line);
  if (!ll) return undefined;
  for (const statement of memberStatements(ll)) {
    const match = re`\b(?:var|const)\s+(${IDENT})\s*`.exec(statement.text);
    if (match?.[1] === name) return statement.text.slice(match.index + match[0].length);
  }
  return undefined;
}

/** Splits source into logical statements, joining bracketed and `\`-continued lines. */
export function logicalLines(source: string): LogicalLine[] {
  const out: LogicalLine[] = [];
  const src = source.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  let text = "";
  let code = "";
  let depth = 0;
  let line = 1;
  let start = 1;
  let indent = 0;
  let atLineStart = true;
  let i = 0;
  let lineStarts: LogicalLine["lineStarts"];

  const recordLineStart = () => {
    (lineStarts ??= []).push({ offset: code.length, line });
  };

  const flush = (endLine: number) => {
    const trimmed = text.trim();
    if (trimmed !== "") {
      const trimmedCode = code.trim();
      const logical: LogicalLine = { text: trimmed, code: trimmedCode, line: start, endLine, indent };
      if (lineStarts) {
        const leading = code.length - code.trimStart().length;
        logical.lineStarts = lineStarts.map(({ offset, line }) => ({ offset: offset - leading, line }));
      }
      out.push(logical);
    }
    text = "";
    code = "";
    lineStarts = undefined;
  };

  while (i < src.length) {
    const ch = src[i]!;

    if (atLineStart) {
      let width = 0;
      while (src[i] === " " || src[i] === "\t") {
        width += src[i] === "\t" ? 4 : 1;
        i++;
      }
      atLineStart = false;
      if (text === "" && depth === 0) {
        indent = width;
        start = line;
      } else {
        recordLineStart();
        text += " ";
        code += " ";
      }
      continue;
    }

    if (ch === "#") {
      while (i < src.length && src[i] !== "\n") i++;
      continue;
    }

    if (ch === '"' || ch === "'") {
      const raw = src[i - 1] === "r" && !/[A-Za-z0-9_]/.test(src[i - 2] ?? "");
      const triple = src.startsWith(ch.repeat(3), i);
      const quote = triple ? ch.repeat(3) : ch;
      let j = i + quote.length;
      // Godot 4 also lets a plain string run over lines; one that never closes ends at its line.
      let firstBreak = -1;
      while (j < src.length && !src.startsWith(quote, j)) {
        // A raw string keeps its backslashes, but `\"` and `\\` still do not end it (Godot's tokenizer reads them as pairs).
        if (src[j] === "\\" && (!raw || src[j + 1] === ch || src[j + 1] === "\\")) j++;
        else if (src[j] === "\n" && !triple && firstBreak < 0) firstBreak = j;
        j++;
      }
      if (j >= src.length && firstBreak >= 0) j = firstBreak;
      const end = Math.min(j + quote.length, src.length);
      const literal = src.slice(i, end);
      const breaks = (literal.match(/\n/g) ?? []).length;
      line += breaks;
      const shown = literal.replace(/\n/g, "\\n");
      text += shown;
      const closed = src.startsWith(quote, j);
      const inner = shown.length - quote.length - (closed ? quote.length : 0);
      code += quote + " ".repeat(Math.max(0, inner)) + (closed ? quote : "");
      if (breaks > 0) recordLineStart();
      i = end;
      continue;
    }

    if (ch === "\\" && src[i + 1] === "\n") {
      i += 2;
      line++;
      atLineStart = true;
      continue;
    }

    if (ch === "\n") {
      i++;
      if (depth === 0) flush(line);
      line++;
      atLineStart = true;
      continue;
    }

    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if ((ch === ")" || ch === "]" || ch === "}") && depth > 0) depth--;
    text += ch;
    code += ch;
    i++;
  }
  flush(line);
  return out;
}

const STANDALONE_ANNOTATIONS = new Set([
  "tool",
  "icon",
  "static_unload",
  "export_group",
  "export_subgroup",
  "export_category",
]);

/** Splits leading annotations off a statement: `@export var x` -> ["@export"], "var x". */
export function splitAnnotations(text: string): { annotations: string[]; rest: string } {
  const annotations: string[] = [];
  let rest = text;
  for (;;) {
    const match = re`^@${IDENT}`.exec(rest);
    if (!match) break;
    let end = match[0].length;
    let j = end;
    while (rest[j] === " " || rest[j] === "\t") j++;
    if (rest[j] === "(") {
      const close = matchingParen(rest, j);
      end = close + 1;
    }
    annotations.push(rest.slice(0, end).trim());
    rest = rest.slice(end).trim();
  }
  return { annotations, rest };
}

/** Index of the parenthesis that closes the one at `open`, skipping string contents. */
export function matchingParen(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"' || ch === "'") {
      i++;
      while (i < text.length && text[i] !== ch) {
        if (text[i] === "\\") i++;
        i++;
      }
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return text.length - 1;
}

/** Splits on commas that are not inside brackets or strings. */
export function splitTopLevel(text: string, sep = ","): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < text.length && text[j] !== ch) {
        if (text[j] === "\\") j++;
        j++;
      }
      current += text.slice(i, j + 1);
      i = j;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth--;
    if (ch === sep && depth === 0) {
      parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim() !== "") parts.push(current.trim());
  return parts;
}

export function parseParams(text: string): Param[] {
  return splitTopLevel(text).map((raw) => {
    const match = re`^(\.\.\.\s*)?(${IDENT})\s*(.*)$`.exec(raw);
    if (!match) return { name: raw, inferred: false, hasDefault: false };
    const param: Param = { name: match[2]!, inferred: false, hasDefault: false };
    if (match[1]) param.rest = true;
    let rest = match[3]!.trim();
    if (rest.startsWith(":=")) {
      param.inferred = true;
      param.hasDefault = true;
      param.default = rest.slice(2).trim();
      return param;
    }
    if (rest.startsWith(":")) {
      rest = rest.slice(1);
      const eq = splitTopLevel(rest, "=");
      param.type = eq[0]?.trim() || undefined;
      rest = eq.length > 1 ? `=${rest.slice(rest.indexOf("=") + 1)}` : "";
    }
    if (rest.startsWith("=")) {
      param.hasDefault = true;
      param.default = rest.slice(1).trim();
    }
    return param;
  });
}

/** Strips one pair of quotes (either style) and keeps any text after the closing quote. */
function unquote(text: string): string {
  const match = /^(["'])(.*)\1(.*)$/.exec(text);
  return match ? match[2]! + match[3]! : text;
}

function emptyClass(): ClassOutline {
  return { signals: [], functions: [], variables: [], constants: [], enums: [], innerClasses: [] };
}

type Block =
  | { kind: "class"; indent: number; outline: InnerClass }
  | { kind: "func"; indent: number; info: FunctionInfo }
  | { kind: "property"; indent: number };

/** Start of a resource-loading call, up to its first argument. */
const RESOURCE_CALL = new RegExp(
  String.raw`(?<![\p{XID_Continue}.])(?:(?:ResourceLoader\s*\.\s*)?(preload|load|load_threaded_request)|(?:get_tree\s*\(\s*\)\s*\.\s*)?(change_scene_to_file))\s*\(\s*(?=["'])`,
  "gu",
);

/**
 * Literal paths of resource-loading calls on a statement. The call is found in `code`,
 * where string contents are blanked, so text inside strings is ignored. The path is read
 * from `text` at the same offset. A path that is only part of an expression is skipped.
 */
function resourceRefs(ll: LogicalLine): ResourceRef[] {
  const refs: ResourceRef[] = [];
  for (const match of ll.code.matchAll(RESOURCE_CALL)) {
    const open = match.index! + match[0].length;
    const quote = ll.code[open]!;
    const close = ll.code.indexOf(quote, open + 1);
    if (close < 0 || !/^\s*[,)]/.test(ll.code.slice(close + 1))) continue;
    const path = ll.text.slice(open + 1, close);
    const kind = (match[1] ?? match[2]) as ResourceRef["kind"];
    if (kind === "change_scene_to_file" || kind === "load_threaded_request") {
      // Whitespace after a dot must not turn an unrecognized receiver into a bare call.
      if (ll.code.slice(0, match.index).trimEnd().endsWith(".") || !/^(?:res|uid):\/\//.test(path)) continue;
    }
    refs.push({ path, kind, line: ll.line });
  }
  return refs;
}

export function outlineScript(source: string): ScriptOutline {
  const lines = logicalLines(source);
  const script: ScriptOutline = {
    ...emptyClass(),
    tool: false,
    abstract: false,
    preloads: [],
    lineCount: source.split("\n").length,
    logicalLines: lines,
  };
  const stack: Block[] = [];
  let pending: string[] = [];

  for (const line of lines) {
    script.preloads.push(...resourceRefs(line));

    while (stack.length > 0 && stack[stack.length - 1]!.indent >= line.indent) stack.pop();
    for (const block of stack) {
      if (block.kind === "func") block.info.endLine = line.endLine;
      else if (block.kind === "class") block.outline.endLine = line.endLine;
    }

    const top = stack[stack.length - 1];
    if (top && top.kind !== "class") continue;
    const owner: ClassOutline = top ? top.outline : script;

    for (const ll of memberStatements(line)) {
      const { annotations, rest } = splitAnnotations(ll.text);
      for (const annotation of annotations) {
        const name = re`^@(${IDENT})`.exec(annotation)?.[1] ?? "";
        const args = /\(([\s\S]*)\)$/.exec(annotation)?.[1] ?? "";
        if (!top && name === "tool") script.tool = true;
        else if (!top && name === "icon") script.icon = unquote(args.trim());
        else if (!STANDALONE_ANNOTATIONS.has(name)) pending.push(annotation);
      }
      if (rest === "") continue;
      const ann = pending;
      pending = [];

      const member = parseMember(rest, ll, ann);
      if (!member) continue;
      if (!top && ann.includes("@abstract") && (member.kind === "class_name" || member.kind === "extends")) {
        script.abstract = true;
      }
      switch (member.kind) {
        case "class_name":
          owner.className = member.name;
          if (member.extends) owner.extends = member.extends;
          break;
        case "extends":
          owner.extends = member.extends;
          break;
        case "signal":
          owner.signals.push(member.info);
          break;
        case "enum":
          owner.enums.push(member.info);
          break;
        case "const":
          owner.constants.push(member.info);
          break;
        case "var":
          owner.variables.push(member.info);
          if (member.block) stack.push({ kind: "property", indent: ll.indent });
          break;
        case "func":
          owner.functions.push(member.info);
          stack.push({ kind: "func", indent: ll.indent, info: member.info });
          break;
        case "class": {
          const inner: InnerClass = {
            ...emptyClass(),
            name: member.name,
            extends: member.extends,
            line: ll.line,
            endLine: ll.endLine,
          };
          owner.innerClasses.push(inner);
          stack.push({ kind: "class", indent: ll.indent, outline: inner });
          break;
        }
      }
    }
  }
  return script;
}

type Member =
  | { kind: "class_name"; name: string; extends?: string }
  | { kind: "extends"; extends: string }
  | { kind: "signal"; info: SignalInfo }
  | { kind: "enum"; info: EnumInfo }
  | { kind: "const"; info: ConstantInfo }
  | { kind: "var"; info: VariableInfo; block: boolean }
  | { kind: "func"; info: FunctionInfo }
  | { kind: "class"; name: string; extends?: string };

function parseMember(text: string, ll: LogicalLine, annotations: string[]): Member | undefined {
  let match: RegExpExecArray | null;

  if ((match = re`^class_name\s+(${IDENT})(?:\s+extends\s+(.+?))?\s*$`.exec(text))) {
    return { kind: "class_name", name: match[1]!, extends: match[2] ? unquote(match[2]) : undefined };
  }
  if ((match = /^extends\s+(.+?)\s*$/.exec(text))) {
    return { kind: "extends", extends: unquote(match[1]!) };
  }
  if ((match = re`^signal\s+(${IDENT})\s*(?:\((.*)\))?\s*$`.exec(text))) {
    return {
      kind: "signal",
      info: { name: match[1]!, params: match[2] ? parseParams(match[2]) : [], line: ll.line },
    };
  }
  if ((match = re`^enum\s*(${IDENT})?\s*\{(.*)\}\s*$`.exec(text))) {
    const values = splitTopLevel(match[2]!)
      .map((value) => value.split("=")[0]!.trim())
      .filter(Boolean);
    return { kind: "enum", info: { name: match[1], values, line: ll.line } };
  }
  if ((match = re`^(?:static\s+)?const\s+(${IDENT})\s*(?::\s*([^=]*?))?\s*:?=`.exec(text))) {
    const type = match[2]?.trim();
    return { kind: "const", info: { name: match[1]!, type: type || undefined, line: ll.line } };
  }
  if ((match = re`^(static\s+)?var\s+(${IDENT})\s*(.*)$`.exec(text))) {
    const tail = match[3]!;
    // `var x: get = _get_x, set = _set_x`: an accessor right after the colon, so no type and no value.
    const accessor = /^:\s*(?:get|set)\b/.test(tail);
    // The type ends at the value (`= 1`) or at the colon of an accessor (`var x: int: set = _set_x`) or a property block.
    const typed = accessor ? null : /^:\s*([^=:]+?)\s*(?=:?=|:|$)/.exec(tail);
    const inferred = /^:=/.test(tail);
    const hasDefault = !accessor && (/^(?::\s*[^=:]+?)?\s*:?=/.test(tail) || inferred);
    const exportAnnotation = annotations.find((a) => /^@export\b|^@export_/.test(a));
    return {
      kind: "var",
      block: /:\s*$/.test(tail),
      info: {
        name: match[2]!,
        type: inferred ? undefined : typed?.[1]?.trim() || undefined,
        inferred,
        hasDefault,
        static: match[1] !== undefined,
        exportAnnotation,
        onready: annotations.some((a) => a === "@onready"),
        annotations,
        line: ll.line,
      },
    };
  }
  if ((match = re`^(static\s+)?func\s+(${IDENT})\s*\(`.exec(text))) {
    const open = match[0].length - 1;
    const close = matchingParen(text, open);
    const after = text.slice(close + 1);
    const ret =
      /^\s*->\s*([^:]+?)\s*:/.exec(after) ??
      (annotations.includes("@abstract") ? /^\s*->\s*(.+?)\s*$/.exec(after) : undefined);
    const params = parseParams(text.slice(open + 1, close));
    const rest = params.find((p) => p.rest);
    return {
      kind: "func",
      info: {
        name: match[2]!,
        params: params.filter((p) => !p.rest),
        ...(rest ? { rest } : {}),
        returnType: ret?.[1],
        static: match[1] !== undefined,
        annotations,
        line: ll.line,
        endLine: ll.endLine,
        indent: ll.indent,
      },
    };
  }
  if ((match = re`^class\s+(${IDENT})(?:\s+extends\s+((?:"[^"]*"|'[^']*')(?:\.${IDENT})*|[^:]+?))?\s*:\s*$`.exec(text))) {
    return { kind: "class", name: match[1]!, extends: match[2] ? unquote(match[2]) : undefined };
  }
  return undefined;
}

/** How many arguments a call of the function may pass: the least and the most (Infinity with a rest parameter). */
export function functionArity(fn: Pick<FunctionInfo, "params" | "rest">): { min: number; max: number } {
  const min = fn.params.filter((p) => !p.hasDefault).length;
  return { min, max: fn.rest ? Number.POSITIVE_INFINITY : fn.params.length };
}

export function formatParams(params: Param[], rest?: Param): string {
  return [...params, ...(rest ? [rest] : [])]
    .map((p) => {
      let out = `${p.rest ? "..." : ""}${p.name}`;
      if (p.type) out += `: ${p.type}`;
      if (p.inferred) out += ` := ${p.default ?? ""}`;
      else if (p.hasDefault) out += ` = ${p.default ?? ""}`;
      return out;
    })
    .join(", ");
}

export function formatSignature(fn: FunctionInfo): string {
  return `${fn.static ? "static " : ""}${fn.name}(${formatParams(fn.params, fn.rest)})${fn.returnType ? ` -> ${fn.returnType}` : ""}`;
}
