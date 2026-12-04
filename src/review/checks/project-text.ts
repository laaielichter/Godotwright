import { closeSync, fstatSync, openSync, readFileSync } from "node:fs";
import { maskCSharp } from "../../godot/csharp.js";
import { parseProjectSettings, type ProjectSettings } from "../../godot/project-settings.js";
import { isCall, isObject, type Variant } from "../../godot/variant.js";
import { fromResPath } from "../../project/files.js";
import { uncollapsed } from "../long-lines.js";
import type { ProjectModel } from "../model.js";

/**
 * What the project-wide audits (input map, audio buses, addons, RPCs, animation tracks) share: the project's own
 * project.godot with the line of each setting, and every string the project's code and resources hold. Each is read
 * once per review.
 */

export interface AuditOptions {
  /** Unsaved file contents by `res://` path (ReviewOptions.overrides): project.godot is read from here first. */
  overrides?: Record<string, string>;
}

export const PROJECT_FILE = "res://project.godot";

const settingsOf = new WeakMap<ProjectModel, ProjectSettings | null>();

/** The project's own project.godot (not a base project's), with setting lines. Undefined when it cannot be read. */
export function ownSettings(pm: ProjectModel, options: AuditOptions = {}): ProjectSettings | undefined {
  let found = settingsOf.get(pm);
  if (found === undefined) {
    try {
      found = parseProjectSettings(options.overrides?.[PROJECT_FILE] ?? readFileSync(fromResPath(pm.data.root, PROJECT_FILE), "utf8"));
    } catch {
      found = null;
    }
    settingsOf.set(pm, found);
  }
  return found ?? undefined;
}

/** A string literal in a script. */
export interface CodeLiteral {
  value: string;
  file: string;
  line: number;
  /** Part of a name built at run time: next to `+` or `%`, formatted with `.format()`, interpolated, or holding a placeholder. */
  computed: boolean;
}

const literalsOf = new WeakMap<ProjectModel, CodeLiteral[]>();

/** Every string literal of the project's GDScript and C# code (comments left out). */
export function codeLiterals(pm: ProjectModel): CodeLiteral[] {
  let list = literalsOf.get(pm);
  if (list) return list;
  list = [];
  for (const [file, outline] of pm.data.scripts) {
    for (const statement of outline.logicalLines) {
      // A data table the review emptied (long-lines.ts) still names things: its strings are read as written, in one pass.
      const ll = uncollapsed(statement);
      const { code, text } = ll;
      if (code.length !== text.length) continue;
      let i = 0;
      while (i < code.length) {
        const ch = code[i]!;
        if (ch !== '"' && ch !== "'") {
          i++;
          continue;
        }
        const quote = code.startsWith(ch.repeat(3), i) ? ch.repeat(3) : ch;
        const close = code.indexOf(quote, i + quote.length);
        if (close < 0) break;
        const value = text.slice(i + quote.length, close);
        let b = i - 1;
        if (code[b] === "&" || code[b] === "^") b--;
        while (b >= 0 && code[b] === " ") b--;
        let a = close + quote.length;
        while (a < code.length && code[a] === " ") a++;
        const before = b >= 0 ? code[b]! : "";
        const joined = before === "+" || before === "%" || code[a] === "+" || code[a] === "%" || code.startsWith(".format", a) || code.startsWith(".join", a);
        list.push({ value, file, line: ll.line, computed: joined || PLACEHOLDER.test(value) });
        i = close + quote.length;
      }
    }
  }
  for (const [file, { source }] of pm.data.csharp) {
    const masked = maskCSharp(source);
    for (const lit of masked.literals.values()) {
      let b = lit.start - 1;
      while (b >= 0 && (masked.code[b] === "$" || masked.code[b] === "@")) b--;
      while (b >= 0 && /\s/.test(masked.code[b]!)) b--;
      let a = lit.end + 1;
      while (a < masked.code.length && /\s/.test(masked.code[a]!)) a++;
      const joined = lit.interpolated || masked.code[b] === "+" || masked.code[a] === "+";
      list.push({ value: lit.value, file, line: lit.line, computed: joined || PLACEHOLDER.test(lit.value) });
    }
  }
  literalsOf.set(pm, list);
  return list;
}

const PLACEHOLDER = /%[-+ 0-9.*]{0,8}[sdfcxXov]|\{[^{}]{0,40}\}/;
const PLACEHOLDERS = new RegExp(PLACEHOLDER.source, "g");

/** The fixed parts of the names the code builds at run time: `"move_" + dir` gives `move_`, `"p%d_jump"` gives `p` and `_jump`. */
export function computedPieces(pm: ProjectModel): string[] {
  const out = new Set<string>();
  for (const lit of codeLiterals(pm)) {
    if (!lit.computed) continue;
    for (const piece of lit.value.split(PLACEHOLDERS)) if (piece !== "") out.add(piece);
  }
  return [...out];
}

/** True when a name may be one the code builds at run time: it holds a fixed part of such a name. */
export function maybeComputed(name: string, pieces: string[]): boolean {
  return pieces.some((p) => name.includes(p));
}

/** Adds every string in a value (dictionary keys too) to `out`. */
export function collectStrings(value: Variant | undefined, out: Set<string>, depth = 0): void {
  if (value === undefined || value === null || depth > 24) return;
  if (typeof value === "string") out.add(value);
  else if (Array.isArray(value)) for (const v of value) collectStrings(v, out, depth + 1);
  else if (typeof value === "object") {
    if (isObject(value)) {
      for (const v of Object.values(value.props)) collectStrings(v, out, depth + 1);
    } else if (isCall(value)) {
      for (const v of value.args) collectStrings(v, out, depth + 1);
    } else {
      for (const [k, v] of Object.entries(value)) {
        out.add(k);
        collectStrings(v as Variant, out, depth + 1);
      }
    }
  }
}

const resourceStringsOf = new WeakMap<ProjectModel, Map<string, Set<string>>>();

/** Every string value stored in each scene and resource of the project, by file. */
export function resourceStrings(pm: ProjectModel): Map<string, Set<string>> {
  let map = resourceStringsOf.get(pm);
  if (map) return map;
  map = new Map();
  for (const [path, file] of pm.data.resources) {
    const set = new Set<string>();
    for (const node of file.nodes) for (const v of Object.values(node.props)) collectStrings(v, set);
    for (const sub of file.subResources) for (const v of Object.values(sub.props)) collectStrings(v, set);
    for (const v of Object.values(file.resource?.props ?? {})) collectStrings(v, set);
    map.set(path, set);
  }
  resourceStringsOf.set(pm, map);
  return map;
}

const DATA_FILE = /\.(json|cfg|ini|txt|csv|ya?ml|toml|xml)$/;
const MAX_DATA_FILE = 512 * 1024;
const dataTextOf = new WeakMap<ProjectModel, string>();

/** The text of the project's small data files (JSON, cfg, csv, ...): a name listed there may be used through it. */
export function dataFilesText(pm: ProjectModel): string {
  let text = dataTextOf.get(pm);
  if (text !== undefined) return text;
  const parts: string[] = [];
  for (const file of pm.data.files) {
    if (!DATA_FILE.test(file) || file === PROJECT_FILE || pm.data.external.has(file)) continue;
    try {
      // One open file for the size check and the read, so the two cannot see different files.
      const fd = openSync(fromResPath(pm.data.root, file), "r");
      try {
        if (fstatSync(fd).size <= MAX_DATA_FILE) parts.push(readFileSync(fd, "utf8"));
      } finally {
        closeSync(fd);
      }
    } catch {
      // Not readable: it names nothing.
    }
  }
  text = parts.join("\n");
  dataTextOf.set(pm, text);
  return text;
}

/**
 * True when part of the project cannot be read, so "nothing uses it" cannot be said: a scene or resource that does not
 * parse, files only the shipped game holds (LoadOptions.baseFiles), or a GDExtension library with code of its own.
 */
export function hasUnreadableResource(pm: ProjectModel): boolean {
  if (pm.data.shipped.size > 0 || pm.data.files.some((f) => f.endsWith(".gdextension"))) return true;
  return pm.data.map.warnings.some((w) => /^could not (parse|read) (file|folder)/.test(w.message));
}

/** All GDScript and C# source of the project as one text, for "does the project ever call X" questions. */
export function allCode(pm: ProjectModel): string {
  let text = codeOf.get(pm);
  if (text === undefined) {
    text = [...pm.data.sources.values(), ...[...pm.data.csharp.values()].map((c) => c.source)].join("\n");
    codeOf.set(pm, text);
  }
  return text;
}
const codeOf = new WeakMap<ProjectModel, string>();
