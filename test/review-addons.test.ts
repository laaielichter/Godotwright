import { describe, expect, it } from "vitest";
import { formatFinding } from "../src/review/format.js";
import { reviewProject, type ReviewOptions } from "../src/review/review.js";
import { RULES } from "../src/review/rules.js";
import { makeProject } from "./helpers.js";

/**
 * Addons and GDExtension (src/review/checks/addons.ts): enabled plugins that are missing, plugin.cfg files Godot cannot
 * use, plugins that are installed but off, and .gdextension files whose libraries are missing or too new.
 */

const project = (plugins: string[] | undefined, version = "4.7") =>
  `config_version=5\n\n[application]\n\nconfig/name="T"\nconfig/features=PackedStringArray("${version}")\n${plugins ? `\n[editor_plugins]\n\nenabled=PackedStringArray(${plugins.map((p) => `"${p}"`).join(", ")})\n` : ""}`;
const CFG = '[plugin]\n\nname="Tool"\ndescription="A tool."\nauthor="me"\nversion="1.0"\nscript="plugin.gd"\n';
const PLUGIN_GD = "@tool\nextends EditorPlugin\n";

function lines(files: Record<string, string>, rule: string, options: ReviewOptions = {}): string[] {
  return reviewProject(makeProject({ ".gitignore": ".godot/\n", ...files }), options)
    .findings.filter((f) => f.rule === rule)
    .map(formatFinding);
}

describe("rules are registered", () => {
  it("has the plugin and GDExtension rules", () => {
    expect(RULES["structure/plugin-missing"]).toMatchObject({ category: "structure", severity: "error" });
    expect(RULES["structure/plugin-cfg-invalid"]).toMatchObject({ category: "structure", severity: "warning" });
    expect(RULES["structure/plugin-not-enabled"]).toMatchObject({ category: "structure", severity: "info" });
    expect(RULES["structure/gdextension-library-missing"]).toMatchObject({ category: "structure", severity: "warning" });
    expect(RULES["structure/gdextension-compat"]).toMatchObject({ category: "structure", severity: "error" });
  });
});

describe("structure/plugin-missing", () => {
  const rule = "structure/plugin-missing";

  it("reports an enabled plugin whose plugin.cfg is not in the project, at the setting", () => {
    const found = lines({ "project.godot": project(["res://addons/tool/plugin.cfg", "res://addons/gone/plugin.cfg"]), "addons/tool/plugin.cfg": CFG, "addons/tool/plugin.gd": PLUGIN_GD }, rule);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^res:\/\/project\.godot:10: error \[structure\/plugin-missing\] editor_plugins\/enabled lists res:\/\/addons\/gone\/plugin\.cfg/);
  });

  it("is quiet when every enabled plugin is there (also nested, also by its folder name), and without plugins", () => {
    const files = { "addons/tool/plugin.cfg": CFG, "addons/tool/plugin.gd": PLUGIN_GD, "addons/kit/sub/plugin.cfg": CFG, "addons/kit/sub/plugin.gd": PLUGIN_GD };
    expect(lines({ "project.godot": project(["res://addons/tool/plugin.cfg", "res://addons/kit/sub/plugin.cfg"]), ...files }, rule)).toEqual([]);
    expect(lines({ "project.godot": project(undefined) }, rule)).toEqual([]);
    // The older form names the folder: it is addons/<name>/plugin.cfg.
    expect(lines({ "project.godot": project(["tool"]), ...files }, rule)).toEqual([]);
    expect(lines({ "project.godot": project(["tool"]), ...files }, "structure/plugin-not-enabled")).toHaveLength(1);
    expect(lines({ "project.godot": project(["gone"]) }, rule)).toHaveLength(1);
    expect(lines({ "project.godot": project(["res://addons/tool/readme.txt"]) }, rule)).toEqual([]);
  });

  it("counts a plugin the shipped game holds", () => {
    const root = makeProject({ "project.godot": project(["res://addons/tool/plugin.cfg"]), ".gitignore": ".godot/\n", "files.txt": "res://addons/tool/plugin.cfg\n" });
    expect(reviewProject(root, { baseFiles: [`${root}/files.txt`] }).findings.filter((f) => f.rule === rule)).toEqual([]);
  });
});

describe("structure/plugin-cfg-invalid", () => {
  const rule = "structure/plugin-cfg-invalid";
  const on = project(["res://addons/tool/plugin.cfg"]);

  it("reports an enabled plugin without [plugin], without script=, or whose script is missing", () => {
    expect(lines({ "project.godot": on, "addons/tool/plugin.cfg": 'name="Tool"\n' }, rule)[0]).toMatch(/^res:\/\/project\.godot:10: warning .*res:\/\/addons\/tool\/plugin\.cfg is not valid: it has no \[plugin\] section/);
    expect(lines({ "project.godot": on, "addons/tool/plugin.cfg": '[plugin]\n\nname="Tool"\n' }, rule)[0]).toContain("has no script= entry");
    expect(lines({ "project.godot": on, "addons/tool/plugin.cfg": CFG }, rule)[0]).toContain("its script res://addons/tool/plugin.gd does not exist");
  });

  it("reports a plugin that is not enabled on its own file, which is under addons/", () => {
    const files = { "project.godot": project(undefined), "addons/tool/plugin.cfg": CFG };
    expect(lines(files, rule)).toEqual([]);
    const found = lines(files, rule, { includeAddons: true });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^res:\/\/addons\/tool\/plugin\.cfg:1: warning \[structure\/plugin-cfg-invalid\] This plugin\.cfg is not valid/);
  });

  it("is quiet for a valid plugin: a script next to it, a res:// script, an empty script, a subfolder", () => {
    const base = { "project.godot": on };
    expect(lines({ ...base, "addons/tool/plugin.cfg": CFG, "addons/tool/plugin.gd": PLUGIN_GD }, rule)).toEqual([]);
    expect(lines({ ...base, "addons/tool/plugin.cfg": CFG.replace("plugin.gd", "res://addons/tool/src/main.gd"), "addons/tool/src/main.gd": PLUGIN_GD }, rule)).toEqual([]);
    expect(lines({ ...base, "addons/tool/plugin.cfg": CFG.replace("plugin.gd", "src/main.gd"), "addons/tool/src/main.gd": PLUGIN_GD }, rule)).toEqual([]);
    expect(lines({ ...base, "addons/tool/plugin.cfg": CFG.replace("plugin.gd", "") }, rule)).toEqual([]);
  });

  it("does not take a plugin.cfg outside addons/ for a plugin", () => {
    expect(lines({ "project.godot": project(undefined), "docs/plugin.cfg": "hello\n" }, rule, { includeAddons: true })).toEqual([]);
  });
});

describe("structure/plugin-not-enabled", () => {
  const rule = "structure/plugin-not-enabled";
  const files = { "addons/tool/plugin.cfg": CFG, "addons/tool/plugin.gd": PLUGIN_GD, "addons/other/plugin.cfg": CFG.replace("Tool", "Other"), "addons/other/plugin.gd": PLUGIN_GD };

  it("reports each installed plugin that is off, once", () => {
    const found = lines({ "project.godot": project(["res://addons/tool/plugin.cfg"]), ...files }, rule);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^res:\/\/project\.godot:10: info \[structure\/plugin-not-enabled\] The plugin "Other" \(res:\/\/addons\/other\/plugin\.cfg\) is installed but not enabled/);
    expect(lines({ "project.godot": project(undefined), ...files }, rule)).toHaveLength(2);
  });

  it("is quiet when all are enabled, and for an invalid plugin.cfg (reported as that)", () => {
    expect(lines({ "project.godot": project(["res://addons/tool/plugin.cfg", "res://addons/other/plugin.cfg"]), ...files }, rule)).toEqual([]);
    expect(lines({ "project.godot": project(undefined), "addons/tool/plugin.cfg": "[plugin]\n" }, rule)).toEqual([]);
  });
});

describe("structure/gdextension-library-missing", () => {
  const rule = "structure/gdextension-library-missing";
  const ext = (libs: Record<string, string>, minimum = "4.1") =>
    `[configuration]\n\nentry_symbol = "example_init"\ncompatibility_minimum = "${minimum}"\n\n[libraries]\n\n${Object.entries(libs).map(([k, v]) => `${k} = "${v}"`).join("\n")}\n`;
  const LIBS = { "linux.debug.x86_64": "res://bin/libgame.linux.debug.x86_64.so", "windows.debug.x86_64": "res://bin/libgame.windows.debug.x86_64.dll", "macos.debug": "res://bin/libgame.macos.debug.framework", "android.debug.arm64": "res://bin/libgame.android.debug.arm64.so" };
  const P = project(undefined);

  it("warns when every desktop library is missing", () => {
    const found = lines({ "project.godot": P, "game.gdextension": ext(LIBS) }, rule);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^res:\/\/game\.gdextension:8: warning \[structure\/gdextension-library-missing\] None of the Windows, Linux or macOS libraries/);
    expect(found[0]).toContain("linux.debug.x86_64 (res://bin/libgame.linux.debug.x86_64.so)");
  });

  it("lists missing platforms as info when a desktop library is there", () => {
    const found = lines({ "project.godot": P, "game.gdextension": ext(LIBS), "bin/libgame.linux.debug.x86_64.so": "x" }, rule);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^res:\/\/game\.gdextension:9: info /);
    expect(found[0]).toContain("windows.debug.x86_64");
    expect(found[0]).toContain("android.debug.arm64");
    expect(found[0]).not.toContain("linux.debug.x86_64 (");
  });

  it("is quiet when every library is there: files, a framework folder, a path next to the .gdextension, a folder with .gdignore", () => {
    const files = { "bin/libgame.linux.debug.x86_64.so": "x", "bin/libgame.windows.debug.x86_64.dll": "x", "bin/libgame.macos.debug.framework/libgame.macos.debug": "x", "bin/libgame.android.debug.arm64.so": "x" };
    expect(lines({ "project.godot": P, "game.gdextension": ext(LIBS), ...files }, rule)).toEqual([]);
    expect(lines({ "project.godot": P, "ext/game.gdextension": ext({ "linux.x86_64": "bin/libgame.so" }), "ext/bin/libgame.so": "x" }, rule)).toEqual([]);
    expect(lines({ "project.godot": P, "game.gdextension": ext({ "linux.x86_64": "res://native/libgame.so" }), "native/.gdignore": "", "native/libgame.so": "x" }, rule)).toEqual([]);
  });

  it("is quiet without a [libraries] section, and hides an extension under addons/ unless addons are reviewed", () => {
    expect(lines({ "project.godot": P, "game.gdextension": '[configuration]\n\nentry_symbol = "init"\n' }, rule)).toEqual([]);
    const files = { "project.godot": P, "addons/phys/phys.gdextension": ext(LIBS) };
    expect(lines(files, rule)).toEqual([]);
    expect(lines(files, rule, { includeAddons: true })).toHaveLength(1);
  });
});

describe("structure/gdextension-compat", () => {
  const rule = "structure/gdextension-compat";
  const ext = (minimum: string) => `[configuration]\n\nentry_symbol = "init"\ncompatibility_minimum = ${minimum}\n`;

  it("reports an extension that needs a newer Godot than the project's", () => {
    const found = lines({ "project.godot": project(undefined, "4.2"), "game.gdextension": ext('"4.3"') }, rule);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^res:\/\/game\.gdextension:4: error \[structure\/gdextension-compat\] This extension needs Godot 4\.3 or later \(compatibility_minimum\), but the project is on Godot 4\.2/);
    expect(lines({ "project.godot": project(undefined, "4.9"), "game.gdextension": ext('"4.10"') }, rule)).toHaveLength(1);
  });

  it("is quiet for the same or an older minimum, a patch level, no minimum, and a project without a version", () => {
    expect(lines({ "project.godot": project(undefined, "4.3"), "game.gdextension": ext('"4.3"') }, rule)).toEqual([]);
    expect(lines({ "project.godot": project(undefined, "4.3"), "game.gdextension": ext('"4.1"') }, rule)).toEqual([]);
    expect(lines({ "project.godot": project(undefined, "4.3"), "game.gdextension": ext('"4.3.1"') }, rule)).toEqual([]);
    expect(lines({ "project.godot": project(undefined, "4.10"), "game.gdextension": ext('"4.9"') }, rule)).toEqual([]);
    expect(lines({ "project.godot": project(undefined, "4.3"), "game.gdextension": '[configuration]\n\nentry_symbol = "init"\n' }, rule)).toEqual([]);
    expect(lines({ "project.godot": 'config_version=5\n\n[application]\n\nconfig/name="T"\n', "game.gdextension": ext('"4.3"') }, rule)).toEqual([]);
  });
});
