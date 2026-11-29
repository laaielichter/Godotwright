import { closeSync, existsSync, fstatSync, openSync, readFileSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import { allClasses, formatCsMethod, formatCsParams, outlineCSharp, scriptClass, type CSharpOutline } from "../godot/csharp.js";
import { formatParams, formatSignature, outlineScript, type ScriptOutline } from "../godot/gdscript.js";
import { KEY_SETTINGS, parseProjectSettings, type ProjectSettings } from "../godot/project-settings.js";
import { parseResourceFile } from "../godot/resource-file.js";
import { parseResourceText, type ResourceFile } from "../godot/scene.js";
import { asString, VariantParseError } from "../godot/variant.js";
import { ASSET_KINDS, extension, findProjectRoot, fromResPath, listProjectFiles, realResPath, resolveLoadPath, resolveResPath, withLoadPaths, withoutSubResource } from "../project/files.js";
import type { CSharpScriptInfo, ProjectMap, ResourceInfo, SceneInfo, ScriptInfo, ShaderInfo, Warning } from "./types.js";

export class ProjectNotFoundError extends Error {
  constructor(path: string) {
    super(`No project.godot found in ${path} or its parent directories.`);
    this.name = "ProjectNotFoundError";
  }
}

/**
 * Parsed files kept between scans in one process (the MCP server, a test run), keyed by the absolute path and checked
 * against the file's size and modification time: a long-running server reads and parses only what changed. Parsed
 * values are shared, so nothing may change them.
 */
const parseCache = new Map<string, { mtimeMs: number; size: number; value: unknown }>();
const PARSE_CACHE_MAX = 50_000;

function cachedParse<T>(kind: string, file: string, parse: (text: string) => T): T {
  // One open file for the stat and the read, so the cached version is the version that was read. A file that cannot
  // be opened throws here with the real error (ENOENT, EACCES), as a plain read would.
  const fd = openSync(file, "r");
  try {
    const stat = fstatSync(fd);
    const key = `${kind}\u0000${file}`;
    const hit = parseCache.get(key);
    if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit.value as T;
    const value = parse(readFileSync(fd, "utf8"));
    if (parseCache.size >= PARSE_CACHE_MAX) parseCache.clear();
    parseCache.set(key, { mtimeMs: stat.mtimeMs, size: stat.size, value });
    return value;
  } finally {
    closeSync(fd);
  }
}

/** Everything read from disk during a scan, kept for later analysis (review, checks). */
export interface ProjectData {
  root: string;
  files: string[];
  map: ProjectMap;
  /** Parsed scripts by `res://` path. */
  scripts: Map<string, ScriptOutline>;
  /** Script sources by `res://` path. */
  sources: Map<string, string>;
  /** C# scripts by `res://` path: the source and its outline. GDScript-only code never sees them. */
  csharp: Map<string, { source: string; outline: CSharpOutline }>;
  /** Parsed .tscn/.tres files by `res://` path. */
  resources: Map<string, ResourceFile>;
  /**
   * Shader code by `res://` path: .gdshader and .gdshaderinc files, and Shader resources stored in a scene or resource
   * (`res://scene.tscn::Shader_id`, or the .tres itself when its root is a Shader).
   */
  shaders: Map<string, ShaderSource>;
  /** `uid://` to `res://` path. */
  uids: Map<string, string>;
  /**
   * Every uid a file claims, valid or not, with where it is written: its own header, a `.uid` file or a `.import` file.
   * `uids` keeps one file per uid; this keeps them all, so duplicates show.
   */
  uidClaims: UidClaim[];
  /** `.uid` files whose file is gone (deleted, or moved outside the editor): Godot gives their uid to no file. */
  orphanUids: OrphanUid[];
  /** Files that come only from a base project (see LoadOptions.base). */
  external: Set<string>;
  /** Files only the shipped game holds (from LoadOptions.baseFiles): present, but their contents are unknown. */
  shipped: Set<string>;
}

export interface ShaderSource {
  source: string;
  /** A .gdshaderinc file: code that shaders include. */
  include?: boolean;
  /** Code stored in a scene or resource: the 1-based line of `code = "` there (shader line 1 is on that line). */
  embedded?: number;
  /** Comes from a base project, not from this one. */
  external?: boolean;
}

export interface UidClaim {
  uid: string;
  /** The file the uid belongs to (not the .uid or .import file). */
  file: string;
  from: "header" | "uid" | "import";
}

export interface OrphanUid {
  /** The `.uid` file. */
  file: string;
  /** The file it was written for, which is not there. */
  owner: string;
  /** Its text, trimmed: a uid, or what stands there instead ("" when it cannot be read). */
  uid: string;
}

export interface LoadOptions {
  /** File contents by `res://` path that replace (or add to) what is on disk. */
  overrides?: Record<string, string>;
  /**
   * Base projects this project is laid over, like a mod or patch over a game:
   * their files count as present at the same `res://` paths, and the project's
   * own files win. Also read from `godotwright.json` (`{"base": ["../game"]}`).
   */
  base?: string[];
  /**
   * Lists of files a shipped game holds (e.g. a .pck manifest), for files that are
   * not in any source folder. Text with one path per line, or JSON (strings, or
   * objects with a path, resource or file key). Also from godotwright.json (`baseFiles`).
   */
  baseFiles?: string[];
}

/** Config file in a project root, e.g. {"base": ["../game"]}; paths are relative to the root. */
export const CONFIG_FILE = "godotwright.json";

/** The system error code of a failed file operation, such as EACCES, when `error` is one. */
function errorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | undefined)?.code;
  return typeof code === "string" ? code : undefined;
}

/** Reads a list of paths from godotwright.json, resolved against the project root. */
export function configPaths(root: string, key: "base" | "baseFiles"): string[] {
  const config = resolvePath(root, CONFIG_FILE);
  if (!existsSync(config)) return [];
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(readFileSync(config, "utf8")) as Record<string, unknown>;
  } catch (error) {
    throw new Error(`${CONFIG_FILE}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const value = parsed[key];
  const list = value === undefined ? [] : Array.isArray(value) ? value : [value];
  return list.map((dir) => {
    if (typeof dir !== "string") throw new Error(`${CONFIG_FILE}: ${key} must be a path or a list of paths`);
    return resolvePath(root, dir);
  });
}

/** The base project roots for a project: from the options (relative to the working dir) and godotwright.json. */
export function baseRoots(root: string, base: string[] = []): string[] {
  const dirs = [...base.map((dir) => resolvePath(dir)), ...configPaths(root, "base")];
  const out = [...new Set(dirs)].filter((dir) => dir !== root);
  for (const dir of out) {
    if (!existsSync(resolvePath(dir, "project.godot"))) throw new Error(`base project not found: no project.godot in ${dir}`);
  }
  return out;
}

/**
 * The source file an exported file stands for, as a res:// path: `x.glb.import` and `x.tscn.remap` are `x.glb` and
 * `x.tscn`, `x.gdc` is `x.gd`, `project.binary` is `project.godot`. Godot's own `.godot/` files (exported scenes,
 * import results, caches) stand for no source file: undefined, as for an empty name or a URL.
 */
export function exportedToSource(name: string): string | undefined {
  const trimmed = name.trim().replace(/\\/g, "/").replace(/^res:\/\//, "");
  if (/^[a-z]+:\/\//i.test(trimmed)) return undefined;
  const path = trimmed.replace(/\/{2,}/g, "/").replace(/^\/+/, "");
  if (!path || path.startsWith(".godot/")) return undefined;
  if (path === "project.binary") return "res://project.godot";
  return `res://${path.replace(/\.(import|remap)$/, "").replace(/\.gdc$/, ".gd")}`;
}

/**
 * `res://` paths listed in file lists such as a .pck manifest. Exported forms
 * map back to their source: `x.glb.import` and `x.gd.remap` to `x.glb` and `x.gd`,
 * `x.gdc` to `x.gd`; Godot's own `.godot/` cache is left out.
 */
export function listedFiles(root: string, lists: string[] = []): Set<string> {
  const out = new Set<string>();
  const add = (raw: string) => {
    const source = exportedToSource(raw);
    if (source && source !== "res://project.godot") out.add(source);
  };
  const walk = (value: unknown) => {
    if (typeof value === "string") add(value);
    else if (Array.isArray(value)) value.forEach((v) => (typeof v === "string" ? add(v) : walk(v)));
    else if (value && typeof value === "object") {
      for (const [key, v] of Object.entries(value)) {
        if (typeof v === "string" ? ["path", "resource", "file"].includes(key) : typeof v === "object") walk(v);
      }
    }
  };
  for (const file of [...lists.map((f) => resolvePath(f)), ...configPaths(root, "baseFiles")]) {
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      throw new Error(`base file list not found: ${file}`);
    }
    if (/^\s*[[{]/.test(text)) {
      try {
        walk(JSON.parse(text));
        continue;
      } catch {
        // not JSON after all: read it as lines
      }
    }
    text.split("\n").forEach(add);
  }
  return out;
}

/** Stops with "<path>: no such file or directory" for a path the user named that is not there. */
export function assertPathExists(path: string): void {
  if (!existsSync(path)) throw Object.assign(new ProjectNotFoundError(path), { message: `${path}: no such file or directory` });
}

/**
 * The project root of a path the user named. A path that does not exist is an error, never the project around it:
 * walking up from a typo ends in the working directory's project, and a command that writes would change all of it.
 */
export function projectRootOf(path: string): string {
  assertPathExists(path);
  const root = findProjectRoot(path);
  if (!root) throw new ProjectNotFoundError(path);
  return root;
}

export function scanProject(path: string, options: LoadOptions = {}): ProjectMap {
  return loadProject(path, options).map;
}

export function loadProject(path: string, options: LoadOptions = {}): ProjectData {
  const root = projectRootOf(path);

  const overrides = options.overrides ?? {};
  const warnings: Warning[] = [];
  // Which root each file comes from: base projects first, the project's own files win.
  const bases = baseRoots(root, options.base);
  const origin = new Map<string, string>();
  for (const dir of bases) for (const file of listProjectFiles(dir)) origin.set(file, dir);
  const unreadable = (folder: string, error: unknown) => {
    warnings.push({ file: folder, message: `could not read folder (${errorCode(error) ?? "error"})` });
  };
  for (const file of listProjectFiles(root, unreadable)) origin.set(file, root);
  for (const file of Object.keys(overrides)) origin.set(file, root);
  const files = [...origin.keys()].sort();
  const external = new Set(files.filter((f) => origin.get(f) !== root && f !== "res://project.godot"));
  const fileSet = new Set(files);
  const read = (res: string) => overrides[res] ?? readFileSync(fromResPath(origin.get(res) ?? root, res), "utf8");
  /** A file parsed once per version on disk; unsaved code (overrides) is parsed every time. */
  const parsed = <T>(res: string, kind: string, parse: (text: string) => T): T => {
    const override = overrides[res];
    return override !== undefined ? parse(override) : cachedParse(kind, fromResPath(origin.get(res) ?? root, res), parse);
  };
  const fail = (file: string, error: unknown) => {
    const code = errorCode(error);
    if (code) {
      warnings.push({ file, message: `could not read file (${code})` });
      return;
    }
    const line = error instanceof VariantParseError ? error.line : undefined;
    const message = error instanceof Error ? error.message.replace(/ \(line \d+\)$/, "") : String(error);
    warnings.push({ file, line, message: `could not parse file: ${message}` });
  };

  // The project's own settings, and those with its bases' merged in underneath.
  let ownSettings = parseProjectSettings("");
  let ownFailed = false;
  try {
    ownSettings = parseProjectSettings(overrides["res://project.godot"] ?? readFileSync(fromResPath(root, "res://project.godot"), "utf8"));
  } catch (error) {
    ownFailed = true;
    fail("res://project.godot", error);
  }
  let settings = ownSettings;
  for (const dir of [...bases].reverse()) {
    try {
      settings = mergeSettings(parseProjectSettings(readFileSync(fromResPath(dir, "res://project.godot"), "utf8")), settings);
    } catch {
      // A broken base project.godot only loses its settings.
    }
  }

  const listed = listedFiles(root, options.baseFiles);

  // uid:// -> res:// from .uid sidecars, .import files and resource headers.
  const uids = new Map<string, string>();
  const uidClaims: UidClaim[] = [];
  const orphanUids: OrphanUid[] = [];
  const resources = new Map<string, ResourceFile>();
  const scripts = new Map<string, ScriptOutline>();
  const sources = new Map<string, string>();
  const csharp = new Map<string, { source: string; outline: CSharpOutline }>();
  for (const file of files) {
    const ext = extension(file);
    try {
      if (ext === "uid") {
        // A .uid file left behind by a deleted or moved file gives its uid to no file: Godot reads a .uid only next to
        // its file. So a reference by that uid is as broken as its path (review: structure/orphan-uid).
        const owner = file.slice(0, -".uid".length);
        if (!fileSet.has(owner) && !listed.has(owner)) {
          let text = "";
          try {
            text = read(file).trim();
          } catch {
            // Unreadable: still left behind.
          }
          orphanUids.push({ file, owner, uid: text });
          continue;
        }
        const uid = read(file).trim();
        if (uid.startsWith("uid://")) uids.set(uid, owner);
        if (fileSet.has(owner)) uidClaims.push({ uid, file: owner, from: "uid" });
      } else if (ext === "import") {
        const remap = parsed(file, "import", parseResourceFile).find((s) => s.tag === "remap");
        const uid = asString(remap?.props["uid"]);
        if (uid) {
          uids.set(uid, file.slice(0, -".import".length));
          if (fileSet.has(file.slice(0, -".import".length))) uidClaims.push({ uid, file: file.slice(0, -".import".length), from: "import" });
        }
      } else if (ext === "tscn" || ext === "tres") {
        const resource = withLoadPaths(parsed(file, "resource", parseResourceText), file);
        resources.set(file, resource);
        if (resource.uid) {
          uids.set(resource.uid, file);
          uidClaims.push({ uid: resource.uid, file, from: "header" });
        }
      } else if (ext === "gd") {
        const script = parsed(file, "script", (source) => ({ source, outline: outlineScript(source) }));
        sources.set(file, script.source);
        scripts.set(file, script.outline);
      } else if (ext === "cs") {
        csharp.set(file, parsed(file, "csharp", (source) => ({ source, outline: outlineCSharp(source) })));
      }
    } catch (error) {
      fail(file, error);
    }
  }

  /**
   * Where a `res://` path points: a listed file, or a file on disk inside the project or a base (which
   * covers folders the listing skips, such as .gdignore ones). A path through a folder link resolves to
   * the listed file it reaches. Nothing outside those roots is looked up.
   */
  const locate = (res: string): string | undefined => {
    if (fileSet.has(res) || listed.has(res)) return res;
    for (const dir of [root, ...bases]) {
      const real = realResPath(dir, res);
      if (real !== undefined) return fileSet.has(real) ? real : res;
    }
    return undefined;
  };
  /** Resolves a uid or path reference; returns undefined when neither points to a file. */
  const resolve = (ref: { uid?: string; path?: string }): string | undefined => {
    const byUid = ref.uid ? uids.get(ref.uid) : undefined;
    if (byUid) return byUid;
    if (ref.path?.startsWith("uid://")) return uids.get(ref.path);
    if (ref.path) return locate(ref.path);
    return undefined;
  };

  // Project-level references. A broken one the project inherits from a base is the base's problem.
  let mainScene: string | undefined;
  if (settings.mainScene) {
    mainScene = resolve({ path: settings.mainScene });
    if (!mainScene && ownSettings.mainScene) {
      warnings.push({
        file: "res://project.godot",
        line: settings.lines["application/run/main_scene"],
        message: `main scene not found: ${settings.mainScene}`,
      });
    }
  } else if (!ownFailed) {
    warnings.push({ file: "res://project.godot", message: "no main scene set (application/run/main_scene)" });
  }
  const autoloads = settings.autoloads.map((autoload) => {
    const resolved = resolve({ path: autoload.path });
    if (!resolved && ownSettings.autoloads.some((own) => own.name === autoload.name)) {
      warnings.push({
        file: "res://project.godot",
        line: settings.lines[`autoload/${autoload.name}`],
        message: `autoload ${autoload.name} not found: ${autoload.path}`,
      });
    }
    return { ...autoload, path: resolved ?? autoload.path };
  });

  // Scenes and resources.
  const shaderSources = new Map<string, ShaderSource>();
  const scenes: SceneInfo[] = [];
  const resourceInfos: ResourceInfo[] = [];
  const usedBy = new Map<string, Set<string>>();
  for (const [file, parsed] of resources) {
    const ext = new Map<string, string | undefined>();
    for (const res of parsed.extResources) {
      const resolved = resolve(res);
      ext.set(res.id, resolved ?? res.path);
      if (!resolved) {
        warnings.push({
          file,
          line: res.line,
          message: `missing ${res.type || "resource"}: ${res.path ?? res.uid ?? "?"}`,
        });
      }
    }
    const lookup = (id: string | undefined) => (id === undefined ? undefined : ext.get(id));

    // Shader code stored in the file: as a sub-resource (`res://scene.tscn::Id`), or as the root of a .tres.
    for (const sub of parsed.subResources) {
      const code = sub.props["code"];
      if (sub.type === "Shader" && typeof code === "string") {
        shaderSources.set(`${file}::${sub.id}`, { source: code, embedded: sub.propLines["code"] ?? sub.line, ...(external.has(file) ? { external: true } : {}) });
      }
    }
    const rootCode = parsed.resource?.props["code"];
    if (parsed.resourceType === "Shader" && typeof rootCode === "string") {
      shaderSources.set(file, { source: rootCode, embedded: parsed.resource?.propLines["code"] ?? 1, ...(external.has(file) ? { external: true } : {}) });
    }

    // Built-in scripts live inside the scene; Godot names them `res://scene.tscn::Id`.
    const builtins = new Map<string, string>();
    for (const sub of parsed.subResources) {
      const code = sub.props["script/source"];
      if (sub.type !== "GDScript" || typeof code !== "string") continue;
      const path = `${file}::${sub.id}`;
      builtins.set(sub.id, path);
      sources.set(path, code);
      scripts.set(path, outlineScript(code));
    }

    if (parsed.kind === "resource") {
      resourceInfos.push({
        ...(external.has(file) ? { external: true } : {}),
        path: file,
        uid: parsed.uid,
        type: parsed.resourceType,
        script: lookup(parsed.scriptRef),
      });
      continue;
    }

    const nodes = parsed.nodes.map((node) => {
      const script = lookup(node.scriptRef) ?? (node.builtinScriptRef ? builtins.get(node.builtinScriptRef) : undefined);
      if (script) {
        if (!usedBy.has(script)) usedBy.set(script, new Set());
        usedBy.get(script)!.add(file);
      }
      return {
        path: node.path,
        name: node.name,
        type: node.type,
        script,
        instance: lookup(node.instanceRef),
        groups: node.groups,
        uniqueName: node.uniqueName,
        line: node.line,
      };
    });
    const root = nodes[0];
    scenes.push({
      ...(external.has(file) ? { external: true } : {}),
      path: file,
      uid: parsed.uid,
      rootName: root?.name,
      rootType: root?.type,
      rootScript: root?.script,
      nodes,
      connections: parsed.connections.map((c) => ({ ...c })),
      instances: [...new Set(nodes.flatMap((n) => (n.instance ? [n.instance] : [])))],
      subResourceTypes: [...new Set(parsed.subResources.map((s) => s.type))].sort(),
    });
  }

  // Fill in the type of instanced nodes from the root of the instanced scene.
  const sceneByPath = new Map(scenes.map((scene) => [scene.path, scene]));
  const rootType = (path: string, depth = 0): string | undefined => {
    const scene = sceneByPath.get(path);
    if (!scene || depth > 16) return undefined;
    return scene.rootType ?? (scene.nodes[0]?.instance ? rootType(scene.nodes[0].instance, depth + 1) : undefined);
  };
  for (const scene of scenes) {
    for (const node of scene.nodes) {
      if (!node.type && node.instance) node.type = rootType(node.instance);
    }
    if (!scene.rootType && scene.nodes[0]) scene.rootType = scene.nodes[0].type;
  }

  // Scripts.
  const scriptInfos: ScriptInfo[] = [];
  const scriptUids = new Map([...uids].map(([uid, path]) => [path, uid]));
  for (const [file, outline] of scripts) {
    for (const ref of outline.preloads) {
      // preload() is relative to the script's folder; load() and the other run-time loads to res:// (resolveLoadPath),
      // and they may also open a user:// or file system path, which is not the project's to check.
      if (ref.kind !== "preload" && !/^(?:res|uid):\/\//.test(ref.path) && (/^[/\\]/.test(ref.path) || /:[/\\]/.test(ref.path))) continue;
      const target = ref.kind === "preload" ? resolveResPath(withoutSubResource(file), ref.path) : resolveLoadPath(ref.path);
      if (target === undefined || !resolve({ path: target })) {
        warnings.push({ file, line: ref.line, message: `${ref.kind}() path not found: ${ref.path}` });
      }
    }
    scriptInfos.push({
      ...(external.has(withoutSubResource(file)) ? { external: true } : {}),
      path: file,
      uid: scriptUids.get(file),
      className: outline.className,
      extends: outline.extends,
      tool: outline.tool,
      signals: outline.signals.map((s) => ({
        name: s.name,
        signature: s.params.length ? `${s.name}(${formatParams(s.params)})` : s.name,
        line: s.line,
      })),
      functions: outline.functions.map((fn) => ({
        name: fn.name,
        signature: formatSignature(fn),
        line: fn.line,
        endLine: fn.endLine,
      })),
      variables: outline.variables.map((v) => ({
        name: v.name,
        type: v.type,
        export: v.exportAnnotation,
        onready: v.onready,
        line: v.line,
      })),
      constants: outline.constants.map((c) => c.name),
      enums: outline.enums.map((e) => e.name ?? `{${e.values.join(", ")}}`),
      innerClasses: outline.innerClasses.map((c) => c.name),
      usedBy: [...(usedBy.get(file) ?? [])].sort(),
      lineCount: outline.lineCount,
    });
  }

  // Shaders, C# scripts and other assets.
  const shaders: ShaderInfo[] = [];
  const csharpScripts: CSharpScriptInfo[] = [];
  const assets: Record<string, number> = {};
  for (const file of files) {
    const ext = extension(file);
    if (ext === "gdshader") {
      let source: string;
      try {
        source = read(file);
      } catch (error) {
        fail(file, error);
        continue;
      }
      const match = /^\s*shader_type\s+(\w+)\s*;/m.exec(source);
      shaders.push({ ...(external.has(file) ? { external: true } : {}), path: file, shaderType: match?.[1] });
      shaderSources.set(file, { source, ...(external.has(file) ? { external: true } : {}) });
    } else if (ext === "gdshaderinc") {
      try {
        shaderSources.set(file, { source: read(file), include: true, ...(external.has(file) ? { external: true } : {}) });
      } catch (error) {
        fail(file, error);
      }
    } else if (ext === "cs") {
      const outline = csharp.get(file)?.outline;
      if (!outline) continue;
      // Files a C# script loads by a literal path.
      for (const use of outline.usages) {
        if (use.kind !== "load" || !/^(res|uid):\/\//.test(use.name) || resolve({ path: use.name })) continue;
        warnings.push({ file, line: use.line, message: `${use.call}() path not found: ${use.name}` });
      }
      const cls = scriptClass(outline, file);
      csharpScripts.push({
        ...(external.has(file) ? { external: true } : {}),
        path: file,
        language: "csharp",
        uid: scriptUids.get(file),
        className: cls?.name,
        namespace: cls?.namespace ?? outline.namespace,
        extends: cls?.base,
        partial: cls?.partial ?? false,
        tool: cls?.tool ?? false,
        globalClass: cls?.globalClass ?? false,
        signals: (cls?.signals ?? []).map((s) => ({ name: s.name, signature: `${s.name}(${formatCsParams(s.params)})`, line: s.line })),
        functions: (cls?.methods ?? []).map((m) => ({ name: m.name, signature: formatCsMethod(m), line: m.line, endLine: m.endLine })),
        exports: (cls?.exports ?? []).map((e) => ({ name: e.name, type: e.type, ...(e.hint ? { hint: e.hint } : {}), ...(e.group ? { group: e.group } : {}), line: e.line })),
        otherClasses: allClasses(outline).filter((c) => c !== cls).map((c) => c.name),
        usedBy: [...(usedBy.get(file) ?? [])].sort(),
        lineCount: outline.lineCount,
      });
    } else if (!external.has(file)) {
      const kind = ext === "scn" ? "binary_scene" : ext === "res" ? "binary_resource" : ASSET_KINDS[ext];
      if (kind) assets[kind] = (assets[kind] ?? 0) + 1;
    }
  }

  const keySettings: ProjectMap["settings"] = {};
  for (const key of KEY_SETTINGS) {
    const value = settings.values[key];
    if (value !== undefined) keySettings[key] = value;
  }
  for (const [key, value] of Object.entries(settings.values)) {
    if (key.startsWith("layer_names/")) keySettings[key] = value;
  }

  const map: ProjectMap = {
    project: {
      name: settings.name,
      description: settings.description,
      mainScene,
      icon: settings.icon,
      godotVersion: settings.godotVersion,
      renderer: settings.renderer,
      features: settings.features,
      configVersion: settings.configVersion,
    },
    settings: keySettings,
    autoloads,
    inputActions: settings.inputActions,
    plugins: settings.plugins,
    scenes,
    scripts: scriptInfos,
    resources: resourceInfos,
    shaders,
    assets,
    csharpScripts,
    ...(bases.length || listed.size ? { base: { roots: bases, files: external.size, ...(listed.size ? { listed: listed.size } : {}) } } : {}),
    // A base project's own problems are not this project's.
    warnings: warnings.filter((w) => !external.has(withoutSubResource(w.file))).sort((a, b) => a.file.localeCompare(b.file) || (a.line ?? 0) - (b.line ?? 0)),
  };
  return { root, files, map, scripts, sources, csharp, resources, shaders: shaderSources, uids, uidClaims, orphanUids, external, shipped: new Set([...listed].filter((f) => !fileSet.has(f))) };
}

/** Settings of a base project with the project's own on top; autoloads and input actions add up. */
function mergeSettings(base: ProjectSettings, own: ProjectSettings): ProjectSettings {
  const byName = <T extends { name: string }>(a: T[], b: T[]) => [...new Map([...a, ...b].map((x) => [x.name, x])).values()];
  return {
    ...own,
    values: { ...base.values, ...own.values },
    name: own.name ?? base.name,
    description: own.description ?? base.description,
    mainScene: own.mainScene ?? base.mainScene,
    icon: own.icon ?? base.icon,
    features: own.features.length ? own.features : base.features,
    godotVersion: own.godotVersion ?? base.godotVersion,
    renderer: own.renderer ?? base.renderer,
    configVersion: own.configVersion ?? base.configVersion,
    autoloads: byName(base.autoloads, own.autoloads),
    inputActions: byName(base.inputActions, own.inputActions),
    plugins: [...new Set([...base.plugins, ...own.plugins])],
  };
}
