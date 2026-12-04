import { describe, expect, it } from "vitest";
import { BUILTIN_FEATURE_TAGS } from "../src/review/checks/exporttargets.js";
import { formatFinding } from "../src/review/format.js";
import { reviewProject } from "../src/review/review.js";
import { RULES } from "../src/review/rules.js";
import { DEMO, makeProject } from "./helpers.js";

/**
 * Export-target lint (src/review/checks/exporttargets.ts): what export_presets.cfg says about where the game ships,
 * checked against the code. Without a preset for a platform, nothing about that platform is reported.
 */

const PROJECT = '[application]\nconfig/name="T"\nrun/main_scene="res://main.tscn"\nconfig/features=PackedStringArray("4.7")\n';
const SCENE = '[gd_scene format=3]\n\n[ext_resource type="Script" path="res://main.gd" id="1"]\n\n[node name="Main" type="Node2D"]\nscript = ExtResource("1")\n';

function preset(index: number, name: string, platform: string, props: Record<string, string> = {}, options: Record<string, string> = {}): string {
  const own = { export_filter: '"all_resources"', include_filter: '""', exclude_filter: '""', custom_features: '""', ...props };
  return `[preset.${index}]\n\nname="${name}"\nplatform="${platform}"\n${Object.entries(own).map(([k, v]) => `${k}=${v}`).join("\n")}\n\n[preset.${index}.options]\n\n${Object.entries(options).map(([k, v]) => `${k}=${v}`).join("\n")}\n\n`;
}
const WEB = preset(0, "Web", "Web", {}, { "variant/thread_support": "false" });
const DESKTOP = preset(0, "Linux", "Linux");
const ANDROID = preset(0, "Android", "Android");

function findings(files: Record<string, string>, rule: string): string[] {
  return reviewProject(makeProject({ "project.godot": PROJECT, ".gitignore": ".godot/\n", "main.tscn": SCENE, ...files }))
    .findings.filter((f) => f.rule === rule)
    .map(formatFinding);
}

const script = (body: string) => `extends Node2D\n\n\nfunc _ready() -> void:\n${body.split("\n").map((l) => `\t${l}`).join("\n")}\n`;

describe("rules are registered", () => {
  it("has the export-target rules in structure", () => {
    expect(RULES["structure/web-unsupported-api"]).toMatchObject({ category: "structure", severity: "warning" });
    expect(RULES["structure/export-filter-excludes-used"]).toMatchObject({ category: "structure", severity: "warning" });
    for (const id of ["structure/mobile-renderer", "structure/mobile-unsupported-api", "structure/export-feature-tag-unknown"]) expect(RULES[id], id).toMatchObject({ category: "structure", severity: "info" });
  });

  it("stays quiet on the demo fixture", () => {
    expect(reviewProject(DEMO).findings.filter((f) => /web-|mobile-|export-/.test(f.rule))).toEqual([]);
  });
});

describe("structure/web-unsupported-api", () => {
  const rule = "structure/web-unsupported-api";
  const body = 'OS.execute("ls", [])\nOS.create_process("x", [])\nvar exe := OS.get_executable_path()\nvar t := Thread.new()\nvar f := FileAccess.open("/etc/hosts", FileAccess.READ)\nvar d := DirAccess.open("C:/Games")\nOS.shell_open("https://godotengine.org")\nprint(exe, t, f, d)';

  it("reports calls a browser cannot make, with the preset name", () => {
    const out = findings({ "main.gd": script(body), "export_presets.cfg": WEB }, rule);
    expect(out.map((l) => /main\.gd:(\d+)/.exec(l)![1])).toEqual(["5", "6", "7", "8", "9", "10"]);
    expect(out[0]).toContain('OS.execute() starts a program, which a browser cannot do, and the project has a Web export preset ("Web")');
    expect(out[3]).toContain('Thread.new(): the Web preset "Web" has thread support off');
    expect(out[4]).toContain('FileAccess.open("/etc/hosts") names a path on the computer\'s disk');
    expect(out[5]).toContain('DirAccess.open("C:/Games")');
    expect(out.join("\n")).not.toContain("shell_open");
  });

  it("stays quiet without a Web preset, and for Thread when the preset has threads", () => {
    expect(findings({ "main.gd": script(body) }, rule)).toEqual([]);
    expect(findings({ "main.gd": script(body), "export_presets.cfg": DESKTOP }, rule)).toEqual([]);
    const threads = findings({ "main.gd": script("var t := Thread.new()\nprint(t)"), "export_presets.cfg": preset(0, "Web", "Web", {}, { "variant/thread_support": "true" }) }, rule);
    expect(threads).toEqual([]);
    expect(findings({ "main.gd": script("var t := Thread.new()\nprint(t)"), "export_presets.cfg": preset(0, "Web", "Web") }, rule)).toEqual([]);
  });

  it("stays quiet for guarded code, editor code, strings, comments, res:// and user:// paths, other receivers and excluded scripts", () => {
    const quiet = (source: string, presets = WEB, extra: Record<string, string> = {}) => expect(findings({ "main.gd": source, "export_presets.cfg": presets, ...extra }, rule), source).toEqual([]);
    quiet(script('if not OS.has_feature("web"):\n\tOS.execute("ls", [])'));
    quiet(`@tool\n${script('OS.execute("ls", [])')}`);
    quiet(script('print("OS.execute(1)")\n# OS.execute("ls", [])\nvar f := FileAccess.open("res://data.txt", FileAccess.READ)\nvar g := FileAccess.open("user://save.dat", FileAccess.READ)\nprint(f, g)'));
    quiet(script('var path := "/tmp/x"\nvar f := FileAccess.open(path, FileAccess.READ)\nvar g := FileAccess.open("/base" + path, FileAccess.READ)\nprint(f, g)'));
    quiet(script("my_os.execute()\nself.OS.execute()"));
    quiet(script('OS.execute("ls", [])'), preset(0, "Web", "Web", { exclude_filter: '"main.gd"' }));
    quiet("extends Node2D\n", WEB, { "tools/gen.gd": `@tool\nextends EditorScript\n\nfunc _run() -> void:\n\tOS.execute("ls", [])\n` });
  });

  it("reports a GDExtension without a web library", () => {
    const ext = (libs: string) => `[configuration]\nentry_symbol = "init"\ncompatibility_minimum = "4.1"\n\n[libraries]\n${libs}\n`;
    const desktopOnly = ext('linux.x86_64 = "res://bin/lib.so"\nwindows.x86_64 = "res://bin/lib.dll"');
    const out = findings({ "main.gd": "extends Node2D\n", "native/thing.gdextension": desktopOnly, "export_presets.cfg": WEB }, rule);
    expect(out).toHaveLength(1);
    expect(out[0]).toContain("res://native/thing.gdextension");
    expect(out[0]).toContain("has no web.* library in [libraries] (it has linux.x86_64, windows.x86_64)");
    expect(findings({ "main.gd": "extends Node2D\n", "native/thing.gdextension": `${desktopOnly}web.wasm32 = "res://bin/lib.wasm"\n`, "export_presets.cfg": WEB }, rule)).toEqual([]);
    expect(findings({ "main.gd": "extends Node2D\n", "native/thing.gdextension": desktopOnly, "export_presets.cfg": DESKTOP }, rule)).toEqual([]);
    // Third-party addons are out of a default review.
    expect(findings({ "main.gd": "extends Node2D\n", "addons/x/thing.gdextension": desktopOnly, "export_presets.cfg": WEB }, rule)).toEqual([]);
  });
});

describe("structure/mobile-renderer and structure/mobile-unsupported-api", () => {
  it("reports Forward+ forced on mobile, not Godot's default", () => {
    const rule = "structure/mobile-renderer";
    const forced = `${PROJECT}\n[rendering]\n\nrenderer/rendering_method="forward_plus"\nrenderer/rendering_method.mobile="forward_plus"\n`;
    const out = findings({ "project.godot": forced, "main.gd": "extends Node2D\n", "export_presets.cfg": ANDROID }, rule);
    expect(out).toHaveLength(1);
    expect(out[0]).toContain("res://project.godot:9");
    expect(out[0]).toContain('mobile export preset ("Android")');
    // Without the override Godot uses the Mobile renderer on phones by itself.
    expect(findings({ "project.godot": `${PROJECT}\n[rendering]\n\nrenderer/rendering_method="forward_plus"\n`, "main.gd": "extends Node2D\n", "export_presets.cfg": ANDROID }, rule)).toEqual([]);
    expect(findings({ "project.godot": forced, "main.gd": "extends Node2D\n", "export_presets.cfg": DESKTOP }, rule)).toEqual([]);
    expect(findings({ "project.godot": forced.replace('mobile="forward_plus"', 'mobile="gl_compatibility"'), "main.gd": "extends Node2D\n", "export_presets.cfg": ANDROID }, rule)).toEqual([]);
  });

  it("reports calls that do nothing on phones", () => {
    const rule = "structure/mobile-unsupported-api";
    const body = 'OS.execute("ls", [])\nDisplayServer.window_set_size(Vector2i(800, 600))\nDisplayServer.window_set_position(Vector2i.ZERO)\nDisplayServer.window_set_title("x")';
    const out = findings({ "main.gd": script(body), "export_presets.cfg": preset(0, "iPhone", "iOS") }, rule);
    expect(out).toHaveLength(3);
    expect(out[1]).toContain("DisplayServer.window_set_size() does nothing there");
    expect(out[1]).toContain('("iPhone")');
    expect(findings({ "main.gd": script(body), "export_presets.cfg": DESKTOP }, rule)).toEqual([]);
    expect(findings({ "main.gd": script(`if OS.has_feature("pc"):\n\tDisplayServer.window_set_size(Vector2i(800, 600))`), "export_presets.cfg": ANDROID }, rule)).toEqual([]);
  });
});

describe("structure/export-feature-tag-unknown", () => {
  const rule = "structure/export-feature-tag-unknown";

  it("knows the built-in tags", () => {
    for (const tag of ["windows", "linux", "macos", "android", "ios", "web", "debug", "release", "editor", "template", "mobile", "pc", "x86_64", "arm64", "double", "single", "64", "32", "etc2", "s3tc", "astc", "bptc"]) expect(BUILTIN_FEATURE_TAGS.has(tag), tag).toBe(true);
  });

  it("reports a tag that is neither built in nor a custom feature of a preset", () => {
    const presets = DESKTOP + preset(1, "Demo", "Windows Desktop", { custom_features: '"demo,steam"' });
    const body = 'print(OS.has_feature("demo"), OS.has_feature("steam"), OS.has_feature("windows"), OS.has_feature("Windows"), OS.has_feature("relase"))';
    const out = findings({ "main.gd": script(body), "export_presets.cfg": presets }, rule);
    expect(out).toHaveLength(2);
    expect(out[0]).toContain('OS.has_feature("Windows"): "Windows" is not a built-in feature tag and no export preset lists it in custom_features (checked "Linux", "Demo")');
    expect(out[1]).toContain('"relase"');
  });

  it("stays quiet without presets, for computed names, Android system features, strings and comments", () => {
    expect(findings({ "main.gd": script('print(OS.has_feature("relase"))') }, rule)).toEqual([]);
    const body = 'var tag := "relase"\nprint(OS.has_feature(tag), OS.has_feature("re" + "lase"), OS.has_feature("android.hardware.camera"))\nprint("OS.has_feature(\\"nope\\")")\n# OS.has_feature("nope")\nprint(other.has_feature("nope"))';
    expect(findings({ "main.gd": script(body), "export_presets.cfg": DESKTOP }, rule)).toEqual([]);
  });
});

describe("structure/export-filter-excludes-used", () => {
  const rule = "structure/export-filter-excludes-used";
  const files = {
    "main.gd": script('var a := preload("res://dev/debug_menu.tscn")\nvar b := load("res://levels/one.tscn")\nvar c := FileAccess.open("res://data/names.txt", FileAccess.READ)\nvar d := FileAccess.get_file_as_string("res://data/table.csv")\nvar e := FileAccess.open("res://data/config.json", FileAccess.READ)\nvar g := FileAccess.open("res://data/missing.txt", FileAccess.READ)\nprint(a, b, c, d, e, g)'),
    "dev/debug_menu.tscn": '[gd_scene format=3]\n\n[node name="Debug" type="Control"]\n',
    "levels/one.tscn": '[gd_scene format=3]\n\n[ext_resource type="Texture2D" path="res://art/src/tile.png" id="1"]\n\n[node name="One" type="Sprite2D"]\ntexture = ExtResource("1")\n',
    "art/src/tile.png": "x",
    "art/src/tile.png.import": '[remap]\nimporter="texture"\n',
    "data/names.txt": "a\n",
    "data/table.csv": "a,b\n",
    "data/config.json": "{}\n",
  };

  it("reports a loaded file the exclude filter drops, and a plain file no include filter names", () => {
    const presets = preset(0, "Linux", "Linux", { exclude_filter: '"dev/*, art/src/*"' });
    const out = findings({ ...files, "export_presets.cfg": presets }, rule);
    expect(out.map((l) => /^(\S+): warning/.exec(l)![1])).toEqual(["res://levels/one.tscn:3", "res://main.gd:5", "res://main.gd:7", "res://main.gd:8"]);
    expect(out[0]).toContain('res://art/src/tile.png is loaded here, but the exclude_filter of export preset "Linux" ("art/src/*") leaves it out');
    expect(out[1]).toContain('res://dev/debug_menu.tscn is loaded here, but the exclude_filter of export preset "Linux" ("dev/*")');
    expect(out[2]).toContain('res://data/names.txt is read here, but it is a plain file (not a resource), which export preset "Linux" only packs when include_filter names it');
    expect(out[2]).toContain('Add "*.txt"');
    expect(out[3]).toContain("res://data/table.csv");
  });

  it("matches filters like Godot: * crosses folders, patterns are separated by commas, a file name alone matches", () => {
    const at = (include: string, exclude = "") => findings({ ...files, "export_presets.cfg": preset(0, "Linux", "Linux", { include_filter: `"${include}"`, exclude_filter: `"${exclude}"` }) }, rule).map((l) => /^(\S+): /.exec(l)![1]);
    expect(at("*.txt, *.csv")).toEqual([]);
    expect(at("data/*")).toEqual([]);
    expect(at("names.txt,data/table.csv")).toEqual([]);
    expect(at("*.txt")).toEqual(["res://main.gd:8"]);
    expect(at("other/*.txt, *.csv")).toEqual(["res://main.gd:7"]);
    expect(at("*.txt, *.csv", "*.tscn")).toEqual(["res://main.gd:5", "res://main.gd:6"]);
    expect(at("*.txt, *.csv", "debug_menu.tscn")).toEqual(["res://main.gd:5"]);
    expect(at("*.txt, *.csv", "dev")).toEqual([]);
  });

  it("stays quiet without presets, for computed paths, for an excluded script and in a preset that exports selected files", () => {
    expect(findings(files, rule)).toEqual([]);
    const computed = script('var name := "names"\nvar c := FileAccess.open("res://data/" + name + ".txt", FileAccess.READ)\nvar p := "res://data/names.txt"\nvar d := FileAccess.open(p, FileAccess.READ)\nvar w := FileAccess.open("user://names.txt", FileAccess.WRITE)\nprint(c, d, w)');
    expect(findings({ ...files, "main.gd": computed, "export_presets.cfg": DESKTOP }, rule)).toEqual([]);
    // The script that loads the excluded scene is excluded with it.
    const dev = { ...files, "main.gd": "extends Node2D\n", "dev/tools.gd": 'extends Node\n\nconst MENU := preload("res://dev/debug_menu.tscn")\n' };
    expect(findings({ ...dev, "export_presets.cfg": preset(0, "Linux", "Linux", { exclude_filter: '"dev/*"' }) }, rule)).toEqual([]);
    const selected = preset(0, "Linux", "Linux", { export_filter: '"scenes"' });
    expect(findings({ ...files, "export_presets.cfg": selected }, rule)).toEqual([]);
  });

  it("names every preset that drops the file, and only those", () => {
    const presets = preset(0, "Linux", "Linux", { include_filter: '"*.txt, *.csv"', exclude_filter: '"dev/*"' }) + preset(1, "Web", "Web", { include_filter: '"*.csv"' }) + preset(2, "Mac", "macOS", { include_filter: '"*.txt, *.csv"', exclude_filter: '"dev/*"' });
    const out = findings({ ...files, "export_presets.cfg": presets }, rule);
    expect(out).toHaveLength(2);
    expect(out[0]).toContain('export preset "Linux", "Mac" ("dev/*")');
    expect(out[1]).toContain('export preset "Web" only packs');
  });
});
