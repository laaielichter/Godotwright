import { readFileSync } from "node:fs";
import { join } from "node:path";
import { exportedAsResource, matchesFilter, parsePresets, type ExportPreset } from "../../export/export.js";
import type { LogicalLine } from "../../godot/gdscript.js";
import { parseProjectSettings } from "../../godot/project-settings.js";
import { parseResourceFile } from "../../godot/resource-file.js";
import { asString, type Variant } from "../../godot/variant.js";
import { resolveLoadPath, resolveResPath } from "../../project/files.js";
import type { ProjectModel } from "../model.js";
import { finding, type Finding } from "../rules.js";

/** What export_presets.cfg and project.godot say about where the game ships. */
export interface Targets {
  presets: TargetPreset[];
  /** Every setting of project.godot. */
  settings: Record<string, Variant>;
  /** Why the project counts as a mobile one, or undefined: an Android or iOS preset, or a handheld orientation. */
  mobile?: string;
}

export interface TargetPreset extends ExportPreset {
  /** `custom_features`, split. */
  customFeatures: string[];
  /** Web: `variant/thread_support`; undefined when the preset does not say. */
  threadSupport?: boolean;
}

const cache = new WeakMap<ProjectModel, Targets>();

const read = (file: string): string => {
  try {
    return readFileSync(file, "utf8").replace(/^﻿/, "");
  } catch {
    return "";
  }
};

/** Reads the export presets and all project settings, once per review. A file that does not parse counts as absent. */
export function projectTargets(pm: ProjectModel): Targets {
  const hit = cache.get(pm);
  if (hit) return hit;
  const root = pm.data.root;
  let presets: TargetPreset[] = [];
  try {
    const text = read(join(root, "export_presets.cfg"));
    const sections = parseResourceFile(text);
    presets = parsePresets(text).map((p) => {
      const own = sections.find((s) => s.tag === `preset.${p.index}`)?.props ?? {};
      const options = sections.find((s) => s.tag === `preset.${p.index}.options`)?.props ?? {};
      const thread = options["variant/thread_support"];
      return {
        ...p,
        customFeatures: (asString(own["custom_features"]) ?? "").split(",").map((f) => f.trim()).filter(Boolean),
        ...(typeof thread === "boolean" ? { threadSupport: thread } : {}),
      };
    });
  } catch {
    presets = [];
  }
  let settings: Record<string, Variant> = {};
  try {
    settings = parseProjectSettings(read(join(root, "project.godot"))).values;
  } catch {
    settings = {};
  }
  const mobilePresets = presets.filter(isMobile);
  const mobile = mobilePresets.length
    ? `export preset "${mobilePresets[0]!.name}"`
    : settings["display/window/handheld/orientation"] !== undefined
      ? "display/window/handheld/orientation is set"
      : undefined;
  const out: Targets = { presets, settings, ...(mobile ? { mobile } : {}) };
  cache.set(pm, out);
  return out;
}

const isWeb = (p: ExportPreset): boolean => p.platform === "Web";
const isMobile = (p: ExportPreset): boolean => p.platform === "Android" || p.platform === "iOS";
const names = (presets: ExportPreset[]): string => presets.map((p) => `"${p.name}"`).join(", ");
const rel = (res: string): string => res.replace(/^res:\/\//, "");

/**
 * Feature tags Godot 4 sets itself (Feature tags in the manual, and OS::has_feature with the platforms'
 * _check_internal_feature_support). A name that is not here and in no preset's custom_features is reported; a name
 * that is here by mistake only keeps the rule quiet, so doubtful ones are in.
 */
export const BUILTIN_FEATURE_TAGS: ReadonlySet<string> = new Set([
  // Platforms.
  "android", "bsd", "linux", "macos", "ios", "visionos", "windows", "linuxbsd", "web", "freebsd", "netbsd", "openbsd",
  "web_android", "web_ios", "web_linuxbsd", "web_macos", "web_windows", "simulator", "x11", "wayland",
  // Build.
  "debug", "release", "editor", "editor_hint", "editor_runtime", "template", "template_debug", "template_release", "double", "single",
  "movie", "dedicated_server", "shader_baker", "system_fonts", "threads", "nothreads", "dotnet", "mono",
  // Device class.
  "mobile", "pc",
  // Architectures.
  "64", "32", "x86_64", "x86_32", "x86", "arm64", "arm32", "arm", "rv64", "riscv", "ppc64", "ppc32", "ppc", "wasm64", "wasm32", "wasm", "loongarch64",
  // Texture formats.
  "etc", "etc2", "s3tc", "bptc", "astc",
  // Rendering methods and drivers.
  "forward_plus", "gl_compatibility", "vulkan", "d3d12", "metal", "opengl3", "opengl3_es", "opengl3_angle",
]);

interface Call {
  pattern: RegExp;
  what: string;
}

const WEB_CALLS: Call[] = [
  { pattern: /(?<![\w.])OS\s*\.\s*execute(?:_with_pipe)?\s*\(/, what: "OS.execute() starts a program, which a browser cannot do" },
  { pattern: /(?<![\w.])OS\s*\.\s*create_process\s*\(/, what: "OS.create_process() starts a program, which a browser cannot do" },
  { pattern: /(?<![\w.])OS\s*\.\s*get_executable_path\s*\(/, what: "OS.get_executable_path() has no executable file to name in a browser" },
];
const MOBILE_CALLS: Call[] = [
  { pattern: /(?<![\w.])OS\s*\.\s*execute(?:_with_pipe)?\s*\(/, what: "OS.execute() cannot start programs on Android or iOS" },
  { pattern: /(?<![\w.])OS\s*\.\s*create_process\s*\(/, what: "OS.create_process() cannot start programs on Android or iOS" },
  { pattern: /(?<![\w.])DisplayServer\s*\.\s*window_set_size\s*\(/, what: "DisplayServer.window_set_size() does nothing there: the app always fills the screen" },
  { pattern: /(?<![\w.])DisplayServer\s*\.\s*window_set_position\s*\(/, what: "DisplayServer.window_set_position() does nothing there: the app always fills the screen" },
];
const THREAD_NEW = /(?<![\w.])Thread\s*\.\s*new\s*\(/;
/** A file call whose first argument is a string literal; the path is read from the text at the same offset. */
const FILE_CALL = /(?<![\w.])(FileAccess|DirAccess)\s*\.\s*([a-z_]+)\s*\(\s*(?=["'])/g;
const FILE_READS = new Set(["open", "open_compressed", "open_encrypted", "open_encrypted_with_pass", "get_file_as_string", "get_file_as_bytes"]);
const HAS_FEATURE = /(?<![\w.])OS\s*\.\s*has_feature\s*\(\s*&?(?=["'])/g;
/** Code that asks where it runs decides for itself what to call. */
const PLATFORM_CHECK = /\bhas_feature\s*\(|\bOS\s*\.\s*get_name\s*\(|\bEngine\s*\.\s*is_editor_hint\s*\(/;
const MAX_LINE = 4000;

/** The string literal that starts at `open` in a logical line (a whole argument, not part of an expression). */
function literalAt(ll: LogicalLine, open: number): string | undefined {
  const quote = ll.code[open];
  if (quote !== '"' && quote !== "'") return undefined;
  const close = ll.code.indexOf(quote, open + 1);
  if (close < 0 || !/^\s*[,)]/.test(ll.code.slice(close + 1))) return undefined;
  return ll.text.slice(open + 1, close);
}

/**
 * Export-target lint for one script, from export_presets.cfg:
 * structure/web-unsupported-api (a Web preset), structure/mobile-unsupported-api (an Android or iOS preset) and
 * structure/export-feature-tag-unknown (any preset). Editor code (@tool, Editor* classes) and scripts that check the
 * platform themselves (OS.has_feature, OS.get_name) are left alone for the two API rules.
 */
export function checkScriptExportTargets(pm: ProjectModel, path: string): Finding[] {
  const targets = projectTargets(pm);
  if (!targets.presets.length) return [];
  const model = pm.scripts.get(path);
  const source = pm.data.sources.get(path);
  if (!model || source === undefined) return [];
  const out: Finding[] = [];
  const file = rel(path.replace(/::.*$/, ""));
  const shipped = (p: ExportPreset) => !p.exclude.some((f) => matchesFilter(file, f));
  const web = targets.presets.filter(isWeb).filter(shipped);
  const mobile = targets.presets.filter(isMobile).filter(shipped);
  const editorOnly = model.script.tool || pm.nativeOf(model).startsWith("Editor");
  const decides = PLATFORM_CHECK.test(source);
  const custom = new Set(targets.presets.flatMap((p) => p.customFeatures));

  for (const ll of model.script.logicalLines) {
    if (ll.code.length > MAX_LINE) continue;
    if (!editorOnly && !decides) {
      if (web.length) {
        for (const call of WEB_CALLS) {
          if (call.pattern.test(ll.code)) out.push(finding("structure/web-unsupported-api", path, ll.line, `${call.what}, and the project has a Web export preset (${names(web)}). Guard it with OS.has_feature("web"), or leave it out of the Web build.`));
        }
        const noThreads = web.filter((p) => p.threadSupport === false);
        if (noThreads.length && THREAD_NEW.test(ll.code)) {
          out.push(finding("structure/web-unsupported-api", path, ll.line, `Thread.new(): the Web preset ${names(noThreads)} has thread support off (variant/thread_support=false), so a Thread cannot start there. Check OS.has_feature("threads") first, or turn thread support on in the preset.`));
        }
        for (const m of ll.code.matchAll(FILE_CALL)) {
          const literal = literalAt(ll, m.index + m[0].length);
          if (literal === undefined || !(/^\/(?!\/)/.test(literal) || /^[A-Za-z]:[\\/]/.test(literal))) continue;
          out.push(finding("structure/web-unsupported-api", path, ll.line, `${m[1]}.${m[2]}("${literal}") names a path on the computer's disk, which a Web export (${names(web)}) cannot reach: use res:// for files of the game and user:// for saved data.`));
        }
      }
      if (mobile.length) {
        for (const call of MOBILE_CALLS) {
          if (call.pattern.test(ll.code)) out.push(finding("structure/mobile-unsupported-api", path, ll.line, `${call.what}, and the project has a mobile export preset (${names(mobile)}). Guard it with OS.has_feature("mobile"), or leave it out there.`));
        }
      }
    }
    for (const m of ll.code.matchAll(HAS_FEATURE)) {
      const tag = literalAt(ll, m.index + m[0].length);
      // A tag with a dot is a system feature Android looks up itself (android.hardware.camera).
      if (tag === undefined || tag === "" || tag.includes(".") || BUILTIN_FEATURE_TAGS.has(tag) || custom.has(tag)) continue;
      if (pm.data.map.project.features.includes(tag)) continue;
      out.push(finding("structure/export-feature-tag-unknown", path, ll.line, `OS.has_feature("${tag}"): "${tag}" is not a built-in feature tag and no export preset lists it in custom_features (checked ${names(targets.presets)}), so this is false in every export. Fix the name, or add it to the preset's custom features.`));
    }
  }
  return out;
}

/**
 * Export-target lint for the project as a whole: structure/mobile-renderer, structure/web-unsupported-api for a
 * GDExtension without a web library, and structure/export-filter-excludes-used.
 */
export function checkExportTargets(pm: ProjectModel): Finding[] {
  const targets = projectTargets(pm);
  const { data } = pm;
  if (!targets.presets.length) return [];
  const out: Finding[] = [];
  const web = targets.presets.filter(isWeb);
  const mobile = targets.presets.filter(isMobile);

  // Godot's own default for rendering_method.mobile is "mobile": only a project that sets it to forward_plus ships
  // the desktop renderer on phones.
  if (mobile.length && asString(targets.settings["rendering/renderer/rendering_method.mobile"]) === "forward_plus") {
    out.push(
      finding(
        "structure/mobile-renderer",
        "res://project.godot",
        lineOf(read(join(data.root, "project.godot")), "renderer/rendering_method.mobile"),
        `rendering/renderer/rendering_method.mobile is "forward_plus", and the project has a mobile export preset (${names(mobile)}): Forward+ is made for desktop GPUs and is slow or unsupported on many phones. Set it to "mobile" (Godot's default there) or "gl_compatibility".`,
      ),
    );
  }

  if (web.length) {
    for (const f of data.files) {
      if (!f.endsWith(".gdextension")) continue;
      const res = f.startsWith("res://") ? f : `res://${f}`;
      if (data.external.has(res)) continue;
      const presets = web.filter((p) => !p.exclude.some((x) => matchesFilter(rel(res), x)));
      if (!presets.length) continue;
      let libraries: string[] | undefined;
      try {
        libraries = Object.keys(parseResourceFile(read(join(data.root, rel(res)))).find((s) => s.tag === "libraries")?.props ?? {});
      } catch {
        libraries = undefined;
      }
      if (!libraries?.length || libraries.some((k) => k === "web" || k.startsWith("web.") || k.startsWith("wasm"))) continue;
      out.push(finding("structure/web-unsupported-api", res, undefined, `This GDExtension has no web.* library in [libraries] (it has ${libraries.slice(0, 4).join(", ")}${libraries.length > 4 ? ", ..." : ""}), and the project has a Web export preset (${names(web)}): its classes are missing in the Web build. Build the extension for web, or keep code that uses it out of that export.`));
    }
  }

  out.push(...excludedButUsed(pm, targets));
  return out;
}

function lineOf(text: string, key: string): number | undefined {
  const at = text.split(/\r?\n/).findIndex((l) => l.startsWith(`${key}=`) || l.startsWith(`${key} =`));
  return at < 0 ? undefined : at + 1;
}

interface Use {
  from: string;
  line: number;
  /** The file named, as a res:// path. */
  target: string;
  /** Read as a plain file (FileAccess), not loaded as a resource. */
  plain: boolean;
}

function excludedButUsed(pm: ProjectModel, targets: Targets): Finding[] {
  const { data } = pm;
  const uses: Use[] = [];
  const resolveUid = (p: string | undefined): string | undefined => (p?.startsWith("uid://") ? data.uids.get(p) : p);
  for (const [path, outline] of data.scripts) {
    if (data.external.has(path.replace(/::.*$/, ""))) continue;
    for (const ref of outline.preloads) {
      const target = resolveUid(ref.kind === "preload" ? resolveResPath(path.replace(/::.*$/, ""), ref.path) : resolveLoadPath(ref.path));
      if (target?.startsWith("res://")) uses.push({ from: path, line: ref.line, target, plain: false });
    }
    for (const ll of outline.logicalLines) {
      if (ll.code.length > MAX_LINE || !ll.code.includes("FileAccess")) continue;
      for (const m of ll.code.matchAll(FILE_CALL)) {
        if (m[1] !== "FileAccess" || !FILE_READS.has(m[2]!)) continue;
        const literal = literalAt(ll, m.index + m[0].length);
        if (literal?.startsWith("res://")) uses.push({ from: path, line: ll.line, target: resolveLoadPath(literal) ?? literal, plain: true });
      }
    }
  }
  for (const [path, resource] of data.resources) {
    if (data.external.has(path)) continue;
    for (const ext of resource.extResources) {
      // The uid wins when Godot loads; the path is what the file says.
      const target = (ext.uid ? data.uids.get(ext.uid) : undefined) ?? resolveUid(ext.path);
      if (target?.startsWith("res://")) uses.push({ from: path, line: ext.line, target, plain: false });
    }
  }

  const out: Finding[] = [];
  const known = new Set(data.files.map((f) => (f.startsWith("res://") ? f : `res://${f}`)));
  const seen = new Set<string>();
  for (const use of uses) {
    if (!known.has(use.target)) continue;
    const key = `${use.from}|${use.line}|${use.target}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const from = rel(use.from.replace(/::.*$/, ""));
    const target = rel(use.target);
    // Code that is itself left out of a preset does not run in that export.
    const presets = targets.presets.filter((p) => !p.exclude.some((f) => matchesFilter(from, f)));
    const excluded = presets.filter((p) => p.exclude.some((f) => matchesFilter(target, f)));
    if (excluded.length) {
      const filter = excluded[0]!.exclude.find((f) => matchesFilter(target, f))!;
      out.push(finding("structure/export-filter-excludes-used", use.from, use.line, `${use.target} is ${use.plain ? "read" : "loaded"} here, but the exclude_filter of export preset ${names(excluded)} ("${filter}") leaves it out: it works in the editor and is missing in the exported game. Take it out of exclude_filter, or stop loading it.`));
      continue;
    }
    if (!use.plain || exportedAsResource(data.root, target)) continue;
    const missing = presets.filter((p) => p.exportFilter === "all_resources" && !p.include.some((f) => matchesFilter(target, f)));
    if (!missing.length) continue;
    const ext = target.includes(".") ? target.slice(target.lastIndexOf(".") + 1) : "";
    out.push(finding("structure/export-filter-excludes-used", use.from, use.line, `${use.target} is read here, but it is a plain file (not a resource), which export preset ${names(missing)} only packs when include_filter names it: it works in the editor and is missing in the exported game. Add ${ext ? `"*.${ext}"` : `"${target}"`} to the preset's include_filter (Resources > Filters to export non-resource files).`));
  }
  return out;
}
