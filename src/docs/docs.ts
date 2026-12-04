/**
 * Project API docs from `##` doc comments, read from the scripts without Godot.
 *
 * For every project script: class_name, extends, the script description (the first `##` block that is not directly
 * above a member), and each signal, enum, constant, public variable and public function with the `##` comment directly
 * above it (or, for variables, constants, signals and enum values, at the end of its line), as Godot's own doc
 * comments work. Public means the name does not start with `_`.
 */
import { resolve } from "node:path";
import { nearest } from "../api/api.js";
import type { ClassOutline, LogicalLine, Param, ScriptOutline } from "../godot/gdscript.js";
import { splitTopLevel } from "../godot/gdscript.js";
import { toResPath } from "../project/files.js";
import { loadProject, type LoadOptions, type ProjectData } from "../scan/scan.js";

export interface DocText {
  /** The description as Markdown (BBCode converted); "" when there is none. */
  text: string;
  /** `@deprecated`, with its note when it has one. */
  deprecated?: string | true;
  /** `@experimental`, with its note when it has one. */
  experimental?: string | true;
  /** `@tutorial: url` and `@tutorial(Title): url`. */
  tutorials?: { title?: string; url: string }[];
}

export type MemberKind = "signal" | "enum" | "constant" | "variable" | "function";

export interface MemberDoc {
  kind: MemberKind;
  name: string;
  /** The declaration as one line of GDScript, e.g. `func hit(amount: int, from: Node = null) -> void`. */
  signature: string;
  line: number;
  documented: boolean;
  doc: DocText;
  /** Variables and constants: the declared type. Functions: the return type. */
  type?: string;
  /** Variables and constants: the value after `=`, as written. */
  default?: string;
  static?: boolean;
  /** Variables: the `@export...` annotation. */
  export?: string;
  /** Functions and signals: the parameters. */
  params?: { name: string; type?: string; default?: string; rest?: boolean }[];
  /** Enums: the values, each with its own doc comment when it has one. */
  values?: { name: string; value?: string; doc?: string }[];
}

export interface Coverage {
  documented: number;
  total: number;
  /** `kind name` of every public member without a doc comment, in file order. */
  undocumented: string[];
}

export interface ClassDoc {
  /** The class_name, or the file name without its extension; an inner class as `Outer.Inner`. */
  name: string;
  /** `res://` path of the script. */
  path: string;
  line: number;
  className?: string;
  extends?: string;
  tool?: boolean;
  abstract?: boolean;
  /** The script (or inner class) description. */
  doc: DocText;
  signals: MemberDoc[];
  enums: MemberDoc[];
  constants: MemberDoc[];
  variables: MemberDoc[];
  functions: MemberDoc[];
  inner: ClassDoc[];
  /** Public members of this class and its inner classes; the description itself is not counted. */
  coverage: Coverage;
}

export interface DocsReport {
  project: string;
  classes: ClassDoc[];
  coverage: { documented: number; total: number; percent: number; describedClasses: number };
  /** C# scripts in scope: not read (their docs are XML comments). */
  csharp: number;
}

export interface DocsOptions extends LoadOptions {
  /** Also document scripts under res://addons/. */
  includeAddons?: boolean;
  /** Only this class: a class_name, a `res://` path or a file name (with or without .gd). */
  class?: string;
}

export class DocsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DocsError";
  }
}

const isPublic = (name: string): boolean => !name.startsWith("_");

/** Index of the `#` that starts the comment of a physical line, skipping strings; -1 when there is none. */
export function commentStart(line: string): number {
  let quote = "";
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "#") return i;
  }
  return -1;
}

/** The text of a `##` doc comment line (one leading space dropped), or undefined when the line is something else. */
function docLine(line: string): string | undefined {
  const t = line.trimStart();
  if (!t.startsWith("##")) return undefined;
  return t.slice(2).replace(/^ /, "").trimEnd();
}

/** A line that holds only annotations (`@export`, `@export_range(0, 1)`), which sit between a doc comment and its member. */
const ANNOTATION_ONLY = /^\s*@[A-Za-z_]\w*\s*(?:\([^#]*\))?\s*(?:#(?!#).*)?$/;

/** BBCode of Godot's class reference, as Markdown. Text inside [code] and [codeblock] is kept as written. */
/**
 * Replaces each opening tag `open` matches, the text after it and the first `closeOf(match)` after that (as a lazy
 * `open([\s\S]*?)close` would), in one pass: a tag whose closer is not there is left as it is, and once a closer is
 * missing no later tag looks for it again, so unclosed tags cost no more than closed ones.
 */
function replacePaired(s: string, open: RegExp, closeOf: (m: RegExpExecArray) => string, render: (m: RegExpExecArray, body: string) => string): string {
  let out = "";
  let pos = 0;
  const missing = new Set<string>();
  open.lastIndex = 0;
  for (let m = open.exec(s); m !== null; m = open.exec(s)) {
    const close = closeOf(m);
    if (missing.has(close)) continue;
    const end = s.indexOf(close, open.lastIndex);
    if (end < 0) {
      missing.add(close);
      continue;
    }
    out += s.slice(pos, m.index) + render(m, s.slice(open.lastIndex, end));
    pos = end + close.length;
    open.lastIndex = pos;
  }
  return out + s.slice(pos);
}

export function bbcodeToMarkdown(input: string): string {
  const kept: string[] = [];
  const keep = (text: string): string => `\u0000${kept.push(text) - 1}\u0000`;
  let s = input;
  s = replacePaired(s, /\[(codeblock|gdscript|csharp)(?:\s[^\]]*)?\]/g, (m) => `[/${m[1]}]`, (m, body) =>
    keep(`\n\`\`\`${m[1] === "csharp" ? "csharp" : "gdscript"}\n${body.replace(/^\n/, "").replace(/\n$/, "")}\n\`\`\`\n`),
  );
  s = s.replace(/\[\/?codeblocks\]\n?/g, "");
  s = replacePaired(s, /\[code(?:\s[^\]]*)?\]/g, () => "[/code]", (_m, body) => keep(`\`${body}\``));
  s = replacePaired(s, /\[kbd\]/g, () => "[/kbd]", (_m, body) => keep(`\`${body}\``));
  s = replacePaired(s, /\[url=([^\]\s]+)\]/g, () => "[/url]", (m, label) => keep(`[${label}](${m[1]})`));
  s = s.replace(/\[url\]([^[\]\s]+)\[\/url\]/g, (_m, url: string) => keep(`<${url}>`));
  s = s.replace(/\[(method|constructor|operator)\s+([^\]]+)\]/g, (_m, _tag: string, name: string) => keep(`\`${name.trim()}()\``));
  s = s.replace(/\[(param|member|signal|constant|enum|annotation|theme_item)\s+([^\]]+)\]/g, (_m, _tag: string, name: string) => keep(`\`${name.trim()}\``));
  s = s.replace(/\[\/?b\]/g, "**").replace(/\[\/?i\]/g, "*").replace(/\[\/?s\]/g, "~~").replace(/\[\/?u\]/g, "");
  s = s.replace(/\[br\]\s?/g, "\n");
  s = s.replace(/\[\/?(?:center|left|right|fill|indent|color|bgcolor|fgcolor|font|font_size|opentype_features|lang|table|cell|ul|ol)(?:[= ][^\]]*)?\]/g, "");
  s = s.replace(/\[img(?:[= ][^\]]*)?\]([^[\]]*)\[\/img\]/g, "");
  // [ClassName] and [Class.member]: a reference to a class.
  s = s.replace(/\[(@?[A-Z][A-Za-z0-9_]*(?:\.[A-Za-z_]\w*)*)\]/g, (_m, name: string) => keep(`\`${name}\``));
  s = s.replace(/\[lb\]/g, "[").replace(/\[rb\]/g, "]");
  return s.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => kept[Number(i)] ?? "").replace(/\n{3,}/g, "\n\n").trim();
}

/** Turns the lines of a doc comment into its text and tags. */
export function parseDoc(lines: readonly string[]): DocText {
  const body: string[] = [];
  const doc: DocText = { text: "" };
  for (const line of lines) {
    const tag = /^\s*@(tutorial|deprecated|experimental)(?:\(([^)]*)\))?\s*(?::\s*(.*))?$/.exec(line);
    if (!tag) {
      body.push(line);
      continue;
    }
    const note = tag[3]?.trim();
    if (tag[1] === "tutorial") {
      if (note) (doc.tutorials ??= []).push({ ...(tag[2]?.trim() ? { title: tag[2].trim() } : {}), url: note });
    } else if (tag[1] === "deprecated") doc.deprecated = note ? bbcodeToMarkdown(note) : true;
    else doc.experimental = note ? bbcodeToMarkdown(note) : true;
  }
  // Godot joins the lines of a paragraph; an empty `##` line or [br] starts a new one. Code blocks keep their lines.
  const paragraphs: string[] = [];
  let current: string[] = [];
  let inCode = false;
  const flush = () => {
    if (current.length) paragraphs.push(current.join(inCode ? "\n" : " "));
    current = [];
  };
  for (const line of body) {
    if (/\[(?:codeblock|gdscript|csharp)(?:\s[^\]]*)?\]/.test(line) && !inCode) {
      flush();
      inCode = true;
    }
    if (inCode) {
      current.push(line);
      if (/\[\/(?:codeblock|gdscript|csharp)\]/.test(line)) {
        flush();
        inCode = false;
      }
    } else if (line.trim() === "") flush();
    else current.push(line.trim());
  }
  flush();
  doc.text = bbcodeToMarkdown(paragraphs.join("\n\n"));
  return doc;
}

const hasDoc = (doc: DocText): boolean => doc.text !== "" || doc.deprecated !== undefined || doc.experimental !== undefined || Boolean(doc.tutorials?.length);

class Source {
  readonly lines: string[];
  private readonly byLine = new Map<number, LogicalLine>();

  constructor(source: string, outline: ScriptOutline) {
    this.lines = source.replace(/^﻿/, "").replace(/\r\n?/g, "\n").split("\n");
    for (const ll of outline.logicalLines) this.byLine.set(ll.line, ll);
  }

  logical(line: number): LogicalLine | undefined {
    return this.byLine.get(line);
  }

  /** The `##` lines directly above a member (annotation lines in between are skipped), with the first line's number. */
  above(line: number): { lines: string[]; first: number } {
    let i = line - 2;
    while (i >= 0 && ANNOTATION_ONLY.test(this.lines[i]!)) i--;
    const out: string[] = [];
    for (; i >= 0; i--) {
      const text = docLine(this.lines[i]!);
      if (text === undefined) break;
      out.unshift(text);
    }
    return { lines: out, first: i + 2 };
  }

  /** A `## text` comment after the code of a statement's last line. */
  trailing(line: number): string | undefined {
    const end = this.logical(line)?.endLine ?? line;
    const text = this.lines[end - 1] ?? "";
    const at = commentStart(text);
    if (at <= 0 || text[at + 1] !== "#" || text.slice(0, at).trim() === "") return undefined;
    return text.slice(at + 2).trim();
  }

  docOf(line: number, trailing: boolean): DocText {
    const above = this.above(line).lines;
    if (above.length) return parseDoc(above);
    const tail = trailing ? this.trailing(line) : undefined;
    return tail ? parseDoc([tail]) : { text: "" };
  }
}

const short = (value: string, max = 80): string => {
  const one = value.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};

/** The value after the top-level `=` of a `var` or `const` statement; a property block or accessor is not part of it. */
function valueOf(ll: LogicalLine | undefined): string | undefined {
  if (!ll) return undefined;
  let depth = 0;
  const code = ll.code;
  for (let i = 0; i < code.length; i++) {
    const ch = code[i]!;
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth--;
    else if (ch === "=" && depth === 0 && code[i + 1] !== "=" && !/[=!<>]/.test(code[i - 1] ?? "")) {
      let value = ll.text.slice(i + 1).trim();
      // `var x: int = 1: set = _set_x` and `var x = 1:` (a property block follows).
      const rest = ll.code.slice(i + 1);
      let d = 0;
      for (let j = 0; j < rest.length; j++) {
        const c = rest[j]!;
        if (c === "(" || c === "[" || c === "{") d++;
        else if (c === ")" || c === "]" || c === "}") d--;
        else if (c === ":" && d === 0) {
          value = ll.text.slice(i + 1, i + 1 + j).trim();
          break;
        }
      }
      return value === "" ? undefined : short(value);
    }
    // An accessor right after the name: `var x: get = _get_x`.
    else if (ch === ":" && depth === 0 && /^\s*(?:get|set)\b/.test(code.slice(i + 1))) return undefined;
  }
  return undefined;
}

const paramText = (p: Param): string =>
  `${p.rest ? "..." : ""}${p.name}${p.type ? `: ${p.type}` : ""}${p.default !== undefined ? (p.type || !p.inferred ? ` = ${short(p.default, 40)}` : ` := ${short(p.default, 40)}`) : ""}`;

const paramData = (p: Param) => ({ name: p.name, ...(p.type ? { type: p.type } : {}), ...(p.default !== undefined ? { default: p.default } : {}), ...(p.rest ? { rest: true } : {}) });

/** The values of an enum with the doc comment of each (`##` above it, or after it on its line). */
function enumValues(src: Source, line: number): { name: string; value?: string; doc?: string }[] {
  const ll = src.logical(line);
  if (!ll) return [];
  const open = ll.text.indexOf("{");
  const close = ll.text.lastIndexOf("}");
  if (open < 0 || close < open) return [];
  const values = splitTopLevel(ll.text.slice(open + 1, close))
    .filter(Boolean)
    .map((raw): { name: string; value?: string; doc?: string } => {
      const eq = raw.indexOf("=");
      return eq < 0 ? { name: raw.trim() } : { name: raw.slice(0, eq).trim(), value: raw.slice(eq + 1).trim() };
    });
  if (ll.endLine > ll.line) {
    let pending: string[] = [];
    for (let n = ll.line; n <= ll.endLine; n++) {
      const text = src.lines[n - 1] ?? "";
      const own = docLine(text);
      if (own !== undefined) {
        pending.push(own);
        continue;
      }
      const at = commentStart(text);
      const code = (at < 0 ? text : text.slice(0, at)).replace(/^[^{]*\{/, "");
      const name = /^\s*([\p{L}_][\p{L}\p{N}_]*)/u.exec(code)?.[1];
      const value = name ? values.find((v) => v.name === name) : undefined;
      if (value) {
        const tail = at >= 0 && text[at + 1] === "#" ? text.slice(at + 2).trim() : "";
        const doc = pending.length ? parseDoc(pending).text : tail ? parseDoc([tail]).text : "";
        if (doc) value.doc = doc;
      }
      pending = [];
    }
  }
  return values;
}

function classDoc(outline: ClassOutline, src: Source, base: { name: string; path: string; line: number; doc: DocText }): ClassDoc {
  const member = (kind: MemberKind, name: string, line: number, signature: string, trailing: boolean, extra: Partial<MemberDoc> = {}): MemberDoc => {
    const doc = src.docOf(line, trailing);
    return { kind, name, signature, line, documented: hasDoc(doc), doc, ...extra };
  };
  const signals = outline.signals
    .filter((s) => isPublic(s.name))
    .map((s) => member("signal", s.name, s.line, `signal ${s.name}(${s.params.map(paramText).join(", ")})`, true, { params: s.params.map(paramData) }));
  const enums = outline.enums
    .filter((e) => !e.name || isPublic(e.name))
    .map((e) => {
      const values = enumValues(src, e.line);
      const name = e.name ?? "(unnamed)";
      return member("enum", name, e.line, `enum ${e.name ? `${e.name} ` : ""}{ ${short((values.length ? values.map((v) => v.name) : e.values).join(", "), 100)} }`, false, {
        values: values.length ? values : e.values.map((v) => ({ name: v })),
      });
    });
  const constants = outline.constants
    .filter((c) => isPublic(c.name))
    .map((c) => {
      const value = valueOf(src.logical(c.line));
      const inferred = /\bconst\s+[^\s:=]+\s*:=/u.test(src.logical(c.line)?.code ?? "");
      return member("constant", c.name, c.line, `const ${c.name}${c.type ? `: ${c.type}` : ""}${value !== undefined ? `${inferred ? " :=" : " ="} ${value}` : ""}`, true, {
        ...(c.type ? { type: c.type } : {}),
        ...(value !== undefined ? { default: value } : {}),
      });
    });
  const variables = outline.variables
    .filter((v) => isPublic(v.name))
    .map((v) => {
      const value = v.hasDefault ? valueOf(src.logical(v.line)) : undefined;
      const prefix = `${v.exportAnnotation ? `${v.exportAnnotation} ` : ""}${v.onready ? "@onready " : ""}${v.static ? "static " : ""}`;
      const signature = `${prefix}var ${v.name}${v.type ? `: ${v.type}` : ""}${value !== undefined ? (v.inferred ? ` := ${value}` : ` = ${value}`) : ""}`;
      return member("variable", v.name, v.line, signature, true, {
        ...(v.type ? { type: v.type } : {}),
        ...(value !== undefined ? { default: value } : {}),
        ...(v.static ? { static: true } : {}),
        ...(v.exportAnnotation ? { export: v.exportAnnotation } : {}),
      });
    });
  const functions = outline.functions
    .filter((f) => isPublic(f.name))
    .map((f) => {
      const params = [...f.params, ...(f.rest ? [f.rest] : [])];
      const signature = `${f.static ? "static " : ""}func ${f.name}(${params.map(paramText).join(", ")})${f.returnType ? ` -> ${f.returnType}` : ""}`;
      return member("function", f.name, f.line, signature, false, {
        ...(f.returnType ? { type: f.returnType } : {}),
        ...(f.static ? { static: true } : {}),
        params: params.map(paramData),
      });
    });
  const inner = outline.innerClasses
    .filter((c) => isPublic(c.name))
    .map((c) => {
      const out = classDoc(c, src, { name: `${base.name}.${c.name}`, path: base.path, line: c.line, doc: src.docOf(c.line, false) });
      if (c.extends) out.extends = c.extends;
      return out;
    });
  const own = [...signals, ...enums, ...constants, ...variables, ...functions].sort((a, b) => a.line - b.line);
  const coverage: Coverage = {
    documented: own.filter((m) => m.documented).length + inner.reduce((n, c) => n + c.coverage.documented, 0),
    total: own.length + inner.reduce((n, c) => n + c.coverage.total, 0),
    undocumented: [...own.filter((m) => !m.documented).map((m) => `${m.kind} ${m.name}`), ...inner.flatMap((c) => c.coverage.undocumented.map((u) => u.replace(/ /, ` ${c.name.slice(base.name.length + 1)}.`)))],
  };
  return { ...base, signals, enums, constants, variables, functions, inner, coverage };
}

/**
 * The script description: the first `##` block that is not directly above a member. A block directly above the first
 * member, with no empty line between, documents that member (as in Godot).
 */
function scriptDoc(outline: ScriptOutline, src: Source): DocText {
  const memberLines = new Set<number>();
  const firstDoc = (line: number) => memberLines.add(src.above(line).first);
  for (const list of [outline.signals, outline.enums, outline.constants, outline.variables, outline.functions, outline.innerClasses]) for (const m of list) firstDoc(m.line);
  const first = Math.min(...[outline.signals, outline.enums, outline.constants, outline.variables, outline.functions, outline.innerClasses].flatMap((l) => l.map((m) => m.line)), src.lines.length + 1);
  for (let i = 0; i < first - 1; i++) {
    if (docLine(src.lines[i]!) === undefined) continue;
    const block: string[] = [];
    const start = i;
    for (; i < src.lines.length; i++) {
      const text = docLine(src.lines[i]!);
      if (text === undefined) break;
      block.push(text);
    }
    if (!memberLines.has(start + 1)) return parseDoc(block);
  }
  return { text: "" };
}

/** The docs of one script from its source. */
export function scriptDocs(path: string, source: string, outline: ScriptOutline): ClassDoc {
  const src = new Source(source, outline);
  const file = path.slice(path.lastIndexOf("/") + 1).replace(/\.gd$/, "");
  const out = classDoc(outline, src, { name: outline.className ?? file, path, line: 1, doc: scriptDoc(outline, src) });
  if (outline.className) out.className = outline.className;
  if (outline.extends) out.extends = outline.extends;
  if (outline.tool) out.tool = true;
  if (outline.abstract) out.abstract = true;
  return out;
}

/** The scripts a docs run covers: the project's own .gd files, without res://addons/ unless asked, under `under` when given. */
function inScope(data: ProjectData, options: DocsOptions, under?: string): string[] {
  return [...data.scripts.keys()]
    .filter((p) => !p.includes("::") && !data.external.has(p))
    .filter((p) => options.includeAddons || !p.startsWith("res://addons/") || (under !== undefined && `${under}/`.startsWith("res://addons/")))
    .filter((p) => under === undefined || p === under || p.startsWith(under.endsWith("/") ? under : `${under}/`))
    .sort();
}

export function docsFromData(data: ProjectData, options: DocsOptions = {}, under?: string): DocsReport {
  let classes = inScope(data, options, under).map((p) => scriptDocs(p, data.sources.get(p) ?? "", data.scripts.get(p)!));
  if (options.class) {
    const want = options.class;
    const key = want.toLowerCase().replace(/\.gd$/, "");
    const all = [...classes, ...classes.flatMap((c) => c.inner)];
    const hit = all.filter((c) => c.name === want || (c.path === want && !c.name.includes(".")));
    const found = hit.length
      ? hit
      : all.filter((c) => {
          if (c.name.toLowerCase() === key) return true;
          const file = c.path.toLowerCase().replace(/\.gd$/, "");
          return !c.name.includes(".") && (file === key || file.endsWith(`/${key}`));
        });
    if (!found.length) {
      const near = nearest(want, all.map((c) => c.name), 3);
      throw new DocsError(`no class "${want}" in the project's scripts${near.length ? `; did you mean ${near.join(", ")}?` : ""} (give a class_name, a res:// path or a file name)`);
    }
    classes = found;
  }
  const documented = classes.reduce((n, c) => n + c.coverage.documented, 0);
  const total = classes.reduce((n, c) => n + c.coverage.total, 0);
  const csharp = [...data.csharp.keys()].filter((p) => !data.external.has(p) && (options.includeAddons || !p.startsWith("res://addons/"))).length;
  return {
    project: data.map.project.name ?? "(unnamed)",
    classes,
    coverage: { documented, total, percent: total === 0 ? 100 : Math.round((100 * documented) / total), describedClasses: classes.filter((c) => hasDoc(c.doc)).length },
    csharp,
  };
}

/** Reads the project and collects its docs. `path` is the project, or a script or folder inside it (then only that). */
export function projectDocs(path: string, options: DocsOptions = {}): DocsReport {
  const data = loadProject(path, { overrides: options.overrides, base: options.base, baseFiles: options.baseFiles });
  const full = resolve(path);
  const res = full === resolve(data.root) || full === resolve(data.root, "project.godot") ? undefined : toResPath(data.root, full);
  return docsFromData(data, options, res);
}
