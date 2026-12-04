import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { allClasses, maskCSharp } from "../godot/csharp.js";
import { logicalLines } from "../godot/gdscript.js";
import { parseProjectSettings } from "../godot/project-settings.js";
import { tokenize } from "../review/tokens.js";
import { loadProject, type LoadOptions } from "../scan/scan.js";
import { withoutSubResource } from "../project/files.js";

/** What kind of place a name turns up in. */
export type UsageKind =
  | "definition"
  | "reference"
  | "string"
  | "node path"
  | "signal connection"
  | "method connection"
  | "scene node"
  | "group"
  | "autoload"
  | "input action"
  | "resource";

export interface Usage {
  file: string;
  line: number;
  kind: UsageKind;
  /** The line (or a short description for scene and settings entries), trimmed. */
  text: string;
}

export interface UsageReport {
  name: string;
  /** For a res:// path or uid://: the file it names, and whether that file is in the project. */
  resource?: { path?: string; exists: boolean };
  project: string;
  usages: Usage[];
  /** Files with at least one usage. */
  files: number;
}

export interface UsageOptions extends LoadOptions {
  /** Also look in res://addons/ (default false). */
  includeAddons?: boolean;
}

// Annotations on the same line come first: `@export var speed`, `@export_range(0, 10) var speed`, `@onready var x`.
const DEFINITION = (name: string) => new RegExp(`^\\s*(?:@\\w+(?:\\([^()]*\\))?\\s+)*(?:static\\s+)?(?:func|signal|var|const|enum|class_name|class)\\s+${name}\\b`);
const clip = (s: string): string => {
  const t = s.trim().replace(/\s+/g, " ");
  return t.length > 140 ? `${t.slice(0, 137)}...` : t;
};
const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A path written without a scheme in GDScript, as Godot resolves it. */
export interface RelativePath {
  /** Where the path's text is on the line (inside the quotes). */
  start: number;
  end: number;
  written: string;
  /** The res:// path it names. */
  path: string;
  /** True when it starts from the script's folder (preload, extends); false when it starts from res:// (load). */
  fromScript: boolean;
}

/**
 * The paths without a scheme in one line of GDScript (`text`, and `code`: the same text with strings and comments
 * blanked) and the res:// file each names. Godot reads preload("x") and extends "x" from the script's folder
 * (gdscript_analyzer.cpp: `script_path.get_base_dir().path_join(path)`), and load("x") and ResourceLoader.load("x")
 * from res:// (ResourceLoader::_validate_local_path). A path that climbs out of the project names nothing.
 */
export function relativeResourcePaths(script: string, text: string, code: string): RelativePath[] {
  const out: RelativePath[] = [];
  const folder = posix.dirname(withoutSubResource(script).replace(/^res:\/\//, ""));
  const add = (m: RegExpExecArray, quote: number, body: number, fromScript: boolean) => {
    const at = m.indices?.[quote]?.[0] ?? -1;
    const span = m.indices?.[body];
    const written = m[body] ?? "";
    // The call or keyword must be code, not text in a string or a comment.
    if (at < 0 || !span || code.slice(m.index, at) !== text.slice(m.index, at)) return;
    if (written === "" || written.startsWith("/") || written.includes(":/") || written.includes(":\\")) return;
    const joined = posix.normalize(fromScript && folder !== "." ? posix.join(folder, written) : written);
    if (joined === ".." || joined.startsWith("../")) return;
    out.push({ start: span[0], end: span[1], written, path: `res://${joined.replace(/^\.\//, "")}`, fromScript });
  };
  for (const m of text.matchAll(/(?<![\w.])(?:ResourceLoader\s*\.\s*)?(preload|load)\s*\(\s*(["'])([^"'\n]*)\2/dg)) add(m, 2, 3, m[1] === "preload" && !m[0].startsWith("ResourceLoader"));
  for (const m of text.matchAll(/(?<![\w.])extends\s+(["'])([^"'\n]*)\1/dg)) add(m, 1, 2, true);
  return out.sort((a, b) => a.start - b.start);
}

/** Whether a string literal's text is the name, `%name`, or a path with the name (or `%name`) as one of its parts. */
function namesIt(body: string, name: string): boolean {
  if (body === name || body === `%${name}`) return true;
  return !body.includes("://") && body.includes("/") && body.split("/").some((p) => p === name || p === `%${name}`);
}

/**
 * Finds every place a name is used in a project, offline and without the editor: in GDScript code (not in comments),
 * as a string where Godot looks names up (signals, input actions, groups, methods, resource paths), in node paths,
 * in scene connections, node names and groups, and in project settings (autoloads, the input map).
 * A `res://` path or `uid://` finds every file that refers to that resource.
 */
export function findUsages(path: string, name: string, options: UsageOptions = {}): UsageReport {
  const data = loadProject(path, options);
  const wanted = name.trim();
  const inScope = (file: string): boolean => !data.external.has(withoutSubResource(file)) && (options.includeAddons || !file.startsWith("res://addons/"));
  const usages: Usage[] = [];
  const add = (u: Usage): void => {
    if (!usages.some((o) => o.file === u.file && o.line === u.line && o.kind === u.kind)) usages.push(u);
  };
  const isResource = wanted.startsWith("res://") || wanted.startsWith("uid://");
  // A resource can be named by its path or by its uid; look for both.
  const resPath = isResource && wanted.startsWith("uid://") ? data.uids.get(wanted) : wanted;
  const resUids = new Set([...data.uids.entries()].filter(([, p]) => p === resPath).map(([u]) => u));
  const resNames = new Set([wanted, ...(resPath ? [resPath] : []), ...resUids]);

  for (const [file, source] of data.sources) {
    if (!inScope(file)) continue;
    for (const ll of logicalLines(source)) {
      if (isResource) {
        for (const r of resNames) if (ll.text.includes(`"${r}"`) || ll.text.includes(`'${r}'`)) add({ file, line: ll.line, kind: "resource", text: clip(ll.text) });
        if (resPath && relativeResourcePaths(file, ll.text, ll.code).some((p) => p.path === resPath)) add({ file, line: ll.line, kind: "resource", text: clip(ll.text) });
        continue;
      }
      if (DEFINITION(escape(wanted)).test(ll.code)) {
        add({ file, line: ll.line, kind: "definition", text: clip(ll.text) });
        continue;
      }
      let found = false;
      for (const tok of tokenize(ll.code)) {
        if (tok.t === wanted) {
          add({ file, line: ll.line, kind: "reference", text: clip(ll.text) });
          found = true;
          break;
        }
        // $Path/To/Node and %UniqueName
        if ((tok.t.startsWith("$") || tok.t.startsWith("%")) && tok.t.slice(1).replace(/^"|"$/g, "").split("/").includes(wanted)) {
          add({ file, line: ll.line, kind: "node path", text: clip(ll.text) });
          found = true;
          break;
        }
      }
      if (found) continue;
      // Names Godot looks up at run time: connect("sig"), emit_signal("sig"), is_action_pressed("jump"), add_to_group("enemies"), get_node("Player"), get_node("%Player"), "Level/Player/Gun".
      if ([...ll.text.matchAll(/(["'])([^"'\n]*)\1/g)].some((m) => namesIt(m[2] ?? "", wanted))) add({ file, line: ll.line, kind: "string", text: clip(ll.text) });
    }
  }

  // C#: the same kinds, read from the outline (strings and comments are told apart there).
  for (const [file, { source, outline }] of data.csharp) {
    if (!inScope(file)) continue;
    const lines = source.split("\n");
    const lineText = (line: number) => clip(lines[line - 1] ?? "");
    if (isResource) {
      for (const l of outline.literals) if (resNames.has(l.value)) add({ file, line: l.line, kind: "resource", text: lineText(l.line) });
      continue;
    }
    // One usage per line, the most telling kind first: a definition, a node path, a reference, a string.
    const taken = new Set<number>();
    const once = (line: number, kind: UsageKind) => {
      if (taken.has(line)) return;
      taken.add(line);
      add({ file, line, kind, text: lineText(line) });
    };
    for (const c of allClasses(outline)) {
      if (c.name === wanted) once(c.line, "definition");
      for (const m of [...c.methods, ...c.members]) if (m.name === wanted) once(m.line, "definition");
      // A signal is found by its name and by its delegate: HealthChanged and HealthChangedEventHandler.
      for (const s of c.signals) if (s.name === wanted || s.delegate === wanted) once(s.line, "definition");
    }
    for (const u of outline.usages) {
      if ((u.kind === "node" || u.kind === "unique node") && u.name.replace(/^%/, "").split("/").includes(wanted)) once(u.line, "node path");
    }
    const word = new RegExp(`(?<![\\w@])${escape(wanted)}(?!\\w)`);
    maskCSharp(source)
      .code.split("\n")
      .forEach((code, i) => {
        if (word.test(code)) once(i + 1, "reference");
      });
    for (const l of outline.literals) {
      if (l.value === wanted || (!l.interpolated && l.value.replace(/^%/, "").split("/").includes(wanted))) once(l.line, "string");
    }
  }

  for (const [file, res] of data.resources) {
    if (!inScope(file)) continue;
    if (isResource) {
      for (const ext of res.extResources) {
        if ((ext.path && resNames.has(ext.path)) || (ext.uid && resNames.has(ext.uid))) add({ file, line: ext.line, kind: "resource", text: `[ext_resource type="${ext.type}" path="${ext.path ?? ""}"]` });
      }
      continue;
    }
    for (const c of res.connections) {
      if (c.signal === wanted) add({ file, line: c.line, kind: "signal connection", text: `${c.from}.${c.signal} -> ${c.to}.${c.method}()` });
      if (c.method === wanted) add({ file, line: c.line, kind: "method connection", text: `${c.from}.${c.signal} -> ${c.to}.${c.method}()` });
    }
    for (const n of res.nodes) {
      if (n.name === wanted) add({ file, line: n.line, kind: "scene node", text: `node "${n.path}"${n.type ? ` (${n.type})` : ""}` });
      if (n.groups.includes(wanted)) add({ file, line: n.line, kind: "group", text: `node "${n.path}" is in group "${wanted}"` });
    }
  }

  // project.godot: autoloads, the input map, and resource paths (main scene, autoload scripts).
  const projectFile = "res://project.godot";
  try {
    const settings = parseProjectSettings(readFileSync(join(data.root, "project.godot"), "utf8"));
    for (const a of settings.autoloads) {
      if (a.name === wanted) add({ file: projectFile, line: settings.lines[`autoload/${a.name}`] ?? 0, kind: "autoload", text: `autoload ${a.name} = ${a.path}` });
      if (isResource && resNames.has(a.path)) add({ file: projectFile, line: settings.lines[`autoload/${a.name}`] ?? 0, kind: "resource", text: `autoload ${a.name} = ${a.path}` });
    }
    for (const act of settings.inputActions) {
      if (act.name === wanted) add({ file: projectFile, line: settings.lines[`input/${act.name}`] ?? 0, kind: "input action", text: `input action "${act.name}"${act.events.length ? `: ${act.events.join(", ")}` : ""}` });
    }
    if (isResource) {
      for (const [key, value] of Object.entries(settings.values)) {
        if (typeof value === "string" && resNames.has(value) && !key.startsWith("autoload/")) add({ file: projectFile, line: settings.lines[key] ?? 0, kind: "resource", text: `${key} = "${value}"` });
      }
    }
  } catch {
    // A project without a readable project.godot has no settings to search.
  }

  const order: Record<UsageKind, number> = { definition: 0, autoload: 1, "input action": 1, reference: 2, "node path": 2, string: 2, "signal connection": 2, "method connection": 2, "scene node": 2, group: 2, resource: 2 };
  usages.sort((a, b) => order[a.kind] - order[b.kind] || a.file.localeCompare(b.file) || a.line - b.line);
  return {
    name: wanted,
    ...(isResource ? { resource: { ...(resPath ? { path: resPath } : {}), exists: resPath !== undefined && data.files.includes(resPath) } } : {}),
    project: data.root,
    usages,
    files: new Set(usages.map((u) => u.file)).size,
  };
}

/** The usages as compact text: definitions first, then one line per use, grouped by file. */
export function formatUsages(report: UsageReport, limit = 200): string {
  const out: string[] = [];
  const defs = report.usages.filter((u) => u.kind === "definition" || u.kind === "autoload" || u.kind === "input action");
  const uses = report.usages.filter((u) => !defs.includes(u));
  const fileCount = new Set(uses.map((u) => u.file)).size;
  if (report.resource) {
    const where = report.resource.path && report.resource.path !== report.name ? ` (${report.resource.path})` : "";
    out.push(`references to ${report.name}${where}: ${uses.length} in ${fileCount} file${fileCount === 1 ? "" : "s"}; ${report.resource.exists ? "the file exists" : "the file does NOT exist in the project: every reference below is broken"}`);
  } else {
    out.push(`usages of "${report.name}": ${uses.length} use${uses.length === 1 ? "" : "s"} in ${fileCount} file${fileCount === 1 ? "" : "s"}${defs.length ? `, defined in ${defs.length} place${defs.length === 1 ? "" : "s"}` : ", no definition found in the project (a Godot class or member, or a typo?)"}`);
  }
  if (defs.length) {
    out.push("defined:");
    for (const d of defs) out.push(`  ${d.file}${d.line ? `:${d.line}` : ""}  ${d.kind}  ${d.text}`);
  }
  let shown = 0;
  let current = "";
  for (const u of uses) {
    if (shown >= limit) break;
    if (u.file !== current) {
      out.push(u.file);
      current = u.file;
    }
    out.push(`  ${String(u.line).padStart(4)}  ${u.kind.padEnd(17)}  ${u.text}`);
    shown++;
  }
  if (uses.length > shown) out.push(`+${uses.length - shown} more (use --json for all)`);
  if (report.usages.length === 0) out.push("No usages found. Names are matched exactly (case-sensitive); strings and comments do not count, except names Godot looks up (signals, actions, groups, methods, paths).");
  return `${out.join("\n")}\n`;
}
