import { existsSync, readFileSync } from "node:fs";
import { parseResourceFile, type Section } from "../../godot/resource-file.js";
import { asString } from "../../godot/variant.js";
import { fromResPath, resolveResPath } from "../../project/files.js";
import { finding, type Finding } from "../rules.js";
import type { ProjectModel } from "../model.js";
import { ownSettings, PROJECT_FILE, type AuditOptions } from "./project-text.js";

/**
 * Addons and GDExtension libraries, from the files alone: plugins project.godot enables that are not there, plugin.cfg
 * files Godot cannot use, plugins that are installed but off, and .gdextension files whose libraries are missing or
 * need a newer Godot than the project's.
 */

const PLUGIN_CFG = /^res:\/\/addons\/(?:.+\/)?plugin\.cfg$/;
const DESKTOP = new Set(["windows", "linux", "macos"]);

export function checkAddons(pm: ProjectModel, options: AuditOptions = {}): Finding[] {
  const { data } = pm;
  const out: Finding[] = [];
  const files = new Set(data.files);
  const read = (file: string): Section[] | undefined => {
    try {
      return parseResourceFile(options.overrides?.[file] ?? readFileSync(fromResPath(data.root, file), "utf8"));
    } catch {
      return undefined;
    }
  };

  // Plugins.
  const settings = ownSettings(pm, options);
  if (settings) {
    const line = settings.lines["editor_plugins/enabled"] || undefined;
    // Godot 4 writes the path of each plugin.cfg; a bare folder name (the older form) still means addons/<name>/plugin.cfg.
    const enabled = new Set(settings.plugins.map((p) => (p.startsWith("res://") ? p : `res://addons/${p}/plugin.cfg`)));
    for (const plugin of enabled) {
      if (!PLUGIN_CFG.test(plugin) || files.has(plugin) || data.shipped.has(plugin)) continue;
      out.push(finding("structure/plugin-missing", PROJECT_FILE, line, `editor_plugins/enabled lists ${plugin}, but that file is not in the project. Godot cannot load the plugin: install the addon in ${plugin.slice(0, plugin.lastIndexOf("/") + 1)}, or remove the entry (Project Settings > Plugins).`));
    }
    for (const cfg of data.files) {
      if (!PLUGIN_CFG.test(cfg) || data.external.has(cfg)) continue;
      const on = enabled.has(cfg);
      const sections = read(cfg);
      const plugin = sections?.find((s) => s.tag === "plugin");
      let problem: string | undefined;
      if (!sections) problem = "it cannot be read as a config file";
      else if (!plugin) problem = "it has no [plugin] section";
      else if (!("script" in plugin.props)) problem = "its [plugin] section has no script= entry";
      else {
        // An empty script is allowed (a plugin without code); a named one is read from the plugin's folder.
        const script = asString(plugin.props["script"]) ?? "";
        const path = script === "" ? undefined : resolveResPath(cfg, script);
        if (path && !files.has(path) && !data.shipped.has(path)) problem = `its script ${path} does not exist`;
      }
      if (problem) {
        const fix = "Godot cannot enable the plugin. A plugin.cfg needs a [plugin] section with name, description, author, version and script (a file in the same folder).";
        // An enabled plugin is the project's business; one that is only installed is reported on its own file.
        out.push(on ? finding("structure/plugin-cfg-invalid", PROJECT_FILE, line, `The enabled plugin ${cfg} is not valid: ${problem}. ${fix}`) : finding("structure/plugin-cfg-invalid", cfg, plugin?.line || undefined, `This plugin.cfg is not valid: ${problem}. ${fix}`));
        continue;
      }
      if (!on) {
        const name = asString(plugin?.props["name"]);
        out.push(finding("structure/plugin-not-enabled", PROJECT_FILE, line, `The plugin ${name ? `"${name}" (${cfg})` : cfg} is installed but not enabled, so its EditorPlugin script does not run. Enable it in Project Settings > Plugins, or remove the addon if it is not used.`));
      }
    }
  }

  // GDExtension libraries.
  const exists = (path: string): boolean => {
    if (files.has(path) || data.shipped.has(path)) return true;
    // A framework is a folder, and a folder with a .gdignore is not in the file list but still loads.
    if (data.files.some((f) => f.startsWith(`${path}/`))) return true;
    try {
      return existsSync(fromResPath(data.root, path));
    } catch {
      return false;
    }
  };
  const projectVersion = /^(\d+)\.(\d+)/.exec(data.map.project.godotVersion ?? "");
  for (const file of data.files) {
    if (!file.endsWith(".gdextension") || data.external.has(file)) continue;
    const sections = read(file);
    if (!sections) continue;
    const configuration = sections.find((s) => s.tag === "configuration");
    const minimum = /^(\d+)\.(\d+)/.exec(asString(configuration?.props["compatibility_minimum"]) ?? "");
    if (minimum && projectVersion) {
      const [needMajor, needMinor] = [Number(minimum[1]), Number(minimum[2])];
      const [major, minor] = [Number(projectVersion[1]), Number(projectVersion[2])];
      if (needMajor > major || (needMajor === major && needMinor > minor)) {
        out.push(
          finding(
            "structure/gdextension-compat",
            file,
            configuration?.propLines["compatibility_minimum"] || undefined,
            `This extension needs Godot ${minimum[0]} or later (compatibility_minimum), but the project is on Godot ${projectVersion[0]} (config/features). Godot ${projectVersion[0]} refuses to load it: use a build of the extension for ${projectVersion[0]}, or move the project to Godot ${minimum[0]}.`,
          ),
        );
      }
    }
    const libraries = sections.find((s) => s.tag === "libraries");
    if (!libraries) continue;
    const missing: { key: string; path: string }[] = [];
    let desktop = 0;
    let desktopMissing = 0;
    for (const [key, value] of Object.entries(libraries.props)) {
      const raw = asString(value);
      if (!raw) continue;
      const path = resolveResPath(file, raw);
      const isDesktop = DESKTOP.has(key.split(".")[0]!);
      if (isDesktop) desktop++;
      if (!path.startsWith("res://") || exists(path)) continue;
      missing.push({ key, path });
      if (isDesktop) desktopMissing++;
    }
    if (missing.length === 0) continue;
    const first = missing[0]!;
    const line = libraries.propLines[first.key] || libraries.line || undefined;
    const list = missing.slice(0, 6).map((m) => `${m.key} (${m.path})`).join(", ") + (missing.length > 6 ? ` and ${missing.length - 6} more` : "");
    if (desktop > 0 && desktopMissing === desktop) {
      out.push(finding("structure/gdextension-library-missing", file, line, `None of the Windows, Linux or macOS libraries of this extension are in the project: ${list}. Its classes do not exist until the library is built or downloaded into place.`));
    } else {
      out.push(finding("structure/gdextension-library-missing", file, line, `Libraries of this extension that are not in the project: ${list}. The extension does not load on those platforms until the files are there.`, "info"));
    }
  }
  return out;
}
