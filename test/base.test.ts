import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { outlineScript } from "../src/godot/gdscript.js";
import { formatFinding } from "../src/review/format.js";
import { reviewProject } from "../src/review/review.js";
import { formatProjectMap } from "../src/scan/format.js";
import { listedFiles, loadProject, scanProject } from "../src/scan/scan.js";
import { CAN_SYMLINK, makeProject, runCli } from "./helpers.js";

const PROJECT = (name: string, extra = "") => `[application]\nconfig/name="${name}"\nrun/main_scene="res://main.tscn"\nconfig/features=PackedStringArray("4.7")\n${extra}`;

/** A small game, and a mod laid over it that uses the game's scripts, scenes and input map. */
function gameAndMod() {
  const game = makeProject({
    "project.godot": PROJECT("Game", '\n[autoload]\nWorld="*res://world.gd"\n\n[input]\nfly_up={"deadzone": 0.2, "events": []}\n'),
    "main.tscn": '[gd_scene format=3]\n\n[node name="Main" type="Node3D"]\n',
    "world.gd": "extends Node\n\n\nfunc spawn_heli() -> Node3D:\n\treturn Node3D.new()\n",
    "heli.gd": "class_name Heli\nextends Node3D\n\nvar rotor_rpm: float = 0.0\n\n\nfunc start_engine() -> void:\n\tpass\n",
    "broken_in_game.gd": "extends Node\n\n\nfunc _ready() -> void:\n\tvar a: Array = []\n\tprint(a.empty())\n",
  });
  const mod = makeProject({
    "project.godot": PROJECT("Mod").replace('run/main_scene="res://main.tscn"\n', ""),
    "mod/rescue.gd": [
      "extends Node",
      'const Base = preload("res://heli.gd")',
      "",
      "",
      "func _ready() -> void:",
      "\tvar heli: Heli = World.spawn_heli() as Heli",
      "\theli.start_engine()",
      "\theli.rotor_rpm = 300.0",
      '\tif Input.is_action_pressed("fly_up"):',
      "\t\tpass",
      '\tvar scene: PackedScene = load("res://main.tscn")',
      "\tprint(scene, Base)",
      "",
    ].join("\n"),
  });
  return { game, mod };
}

describe("projects laid over a base game", () => {
  it("reports the game's files as missing without the base", () => {
    const { mod } = gameAndMod();
    const lines = reviewProject(mod).findings.filter((f) => f.severity === "error").map(formatFinding);
    expect(lines.some((l) => l.includes("preload() path not found: res://heli.gd"))).toBe(true);
    expect(lines.some((l) => l.includes("[api/unknown-type]"))).toBe(true);
  });

  it("uses the base game's files, classes, autoloads and input map", () => {
    const { game, mod } = gameAndMod();
    const report = reviewProject(mod, { base: [game] });
    expect(report.findings.filter((f) => f.severity !== "info").map(formatFinding)).toEqual([]);
    // Only the mod's own files are reviewed: the game's own bug is not reported.
    expect(report.findings.map((f) => f.file).filter((f) => !f.startsWith("res://mod/") && !["res://project.godot", "res://.gitignore"].includes(f))).toEqual([]);
    expect(report.scripts).toBe(1);
  });

  it("reads the base from godotwright.json", () => {
    const { game, mod } = gameAndMod();
    writeFileSync(join(mod, "godotwright.json"), JSON.stringify({ base: [game] }));
    expect(reviewProject(mod).findings.filter((f) => f.severity !== "info")).toEqual([]);
    const data = loadProject(mod);
    expect(data.external.has("res://heli.gd")).toBe(true);
    expect(data.external.has("res://mod/rescue.gd")).toBe(false);
    expect(data.map.base).toEqual({ roots: [game], files: 4 });
  });

  it("lets the project's own files win over the base", () => {
    const { game, mod } = gameAndMod();
    writeFileSync(join(mod, "heli.gd"), "class_name Heli\nextends Node3D\n\n\nfunc start_engine() -> void:\n\tpass\n");
    const lines = reviewProject(mod, { base: [game] }).findings.map(formatFinding);
    expect(lines.some((l) => l.includes('"rotor_rpm" is not a member of Heli'))).toBe(true);
  });

  it("lists only the project's own files in the scan, and counts the base", () => {
    const { game, mod } = gameAndMod();
    const map = scanProject(mod, { base: [game] });
    expect(map.scripts.filter((s) => !s.external).map((s) => s.path)).toEqual(["res://mod/rescue.gd"]);
    expect(map.project.mainScene).toBe("res://main.tscn");
    expect(map.autoloads.map((a) => a.name)).toEqual(["World"]);
    expect(map.warnings).toEqual([]);
    const text = formatProjectMap(map);
    expect(text).toContain("base: 4 files from");
    expect(text).not.toContain("heli.gd");
  });

  it("fails clearly on a base without project.godot", () => {
    const { mod } = gameAndMod();
    expect(() => reviewProject(mod, { base: [join(mod, "mod")] })).toThrow("base project not found");
    writeFileSync(join(mod, "godotwright.json"), "{ nope");
    expect(() => reviewProject(mod)).toThrow("godotwright.json");
  });

  it("takes --base on the command line", async () => {
    const { game, mod } = gameAndMod();
    const { output, exitCode } = await runCli(["review", mod, "--base", game]);
    expect(exitCode).toBe(0);
    expect(output).toContain("1 script,");
    expect((await runCli(["scan", mod, "--base", game])).output).toContain("base: 4 files");
  });
});

describe("file lists of a shipped game", () => {
  it("reads .pck manifests and plain lists, mapping exported names back", () => {
    const dir = makeProject({
      "manifest.json": JSON.stringify({
        archives: [{ file: "assets-01.zip" }],
        resources: [
          { resource: ".godot/imported/heli.glb-123.scn" },
          { resource: "models/heli.glb.import" },
          { resource: "scripts/ec135.gd.remap" },
          { resource: "scripts/ec135.gdc" },
          { resource: "res://audio/rotor.ogg" },
        ],
      }),
      "list.txt": "res://textures/sky.png\nmaps\\north.tres\n\n",
    });
    const files = listedFiles(dir, [join(dir, "manifest.json"), join(dir, "list.txt")]);
    expect([...files].sort()).toEqual([
      "res://assets-01.zip",
      "res://audio/rotor.ogg",
      "res://maps/north.tres",
      "res://models/heli.glb",
      "res://scripts/ec135.gd",
      "res://textures/sky.png",
    ]);
  });

  it("counts listed files as present", () => {
    const root = makeProject({
      "project.godot": PROJECT("Mod").replace('run/main_scene="res://main.tscn"\n', ""),
      "kit.gd": 'extends Node\nconst Truck = preload("res://models/truck.glb")\n\n\nfunc _ready() -> void:\n\tprint(Truck)\n',
      "files.txt": "models/truck.glb.import\n",
    });
    const broken = (o = {}) => reviewProject(root, o).findings.filter((f) => f.rule === "structure/broken-reference" && f.file === "res://kit.gd").map((f) => f.message);
    expect(broken()).toEqual(["preload() path not found: res://models/truck.glb"]);
    expect(broken({ baseFiles: [join(root, "files.txt")] })).toEqual([]);
    writeFileSync(join(root, "godotwright.json"), JSON.stringify({ baseFiles: "files.txt" }));
    expect(broken()).toEqual([]);
    expect(scanProject(root).base?.listed).toBe(1);
  });
});

describe("one cause, one finding", () => {
  const PROJ = PROJECT("Overlay").replace('run/main_scene="res://main.tscn"\n', "");

  it("does not call a script that only the shipped game holds missing", () => {
    const root = makeProject({
      "project.godot": PROJ,
      "heli.gd": 'extends "res://shared/pinned_core.gd"\n\n\nfunc _ready() -> void:\n\tspin_up(2.0)\n',
      "files.json": JSON.stringify({ archives: [{ resources: [{ resource: "shared/pinned_core.gd.remap" }] }] }),
    });
    const errors = (o = {}) => reviewProject(root, o).findings.filter((f) => f.severity === "error" && f.file === "res://heli.gd").map((f) => f.rule);
    expect(errors()).toEqual(["api/unknown-type"]);
    expect(errors({ baseFiles: [join(root, "files.json")] })).toEqual([]);
  });

  it("reports a broken preload once, not again at every use of its constant", () => {
    const root = makeProject({
      "project.godot": PROJ,
      "t.gd": 'extends Node\nconst Flight = preload("res://jet/flight.gd")\nvar craft: Flight = null\n\n\nfunc spawn() -> Flight:\n\tvar f: Flight = Flight.new()\n\treturn f\n',
    });
    const errors = reviewProject(root).findings.filter((f) => f.severity === "error" && f.file === "res://t.gd").map((f) => f.message);
    expect(errors).toEqual(["preload() path not found: res://jet/flight.gd"]);
  });

  it("leaves names alone that may come from a base that does not resolve, but still catches Godot 3 names", () => {
    const root = makeProject({
      "project.godot": PROJ,
      "world.gd": 'extends "res://game/world.gd"\n\n\nfunc build() -> void:\n\tDistrict.build(self)\n\tvar b: Spatial = null\n\tprint(b)\n',
    });
    const messages = reviewProject(root).findings.filter((f) => f.severity === "error" && f.file === "res://world.gd").map((f) => f.message);
    expect(messages.some((m) => m.startsWith('Cannot extend "res://game/world.gd"'))).toBe(true);
    expect(messages.some((m) => m.includes("District"))).toBe(false);
    expect(messages.some((m) => m.includes("Spatial") && m.includes("Node3D"))).toBe(true);
  });
});

describe("GDScript that real projects use", () => {
  const review = (code: string, files: Record<string, string> = {}) => {
    const root = makeProject({ "project.godot": PROJECT("T").replace('run/main_scene="res://main.tscn"\n', ""), "a.gd": code, ...files });
    return reviewProject(root).findings.filter((f) => f.severity !== "info" && f.file === "res://a.gd").map(formatFinding);
  };

  it("lets a plain string run over lines, like Godot 4", () => {
    const outline = outlineScript('extends Node\n\n\nfunc a() -> void:\n\tprint("one\ntwo")\n\n\nfunc b() -> void:\n\tpass\n');
    expect(outline.functions.map((f) => f.name)).toEqual(["a", "b"]);
    // An unclosed quote still ends at its line.
    expect(outlineScript('extends Node\nvar s = "open\n\n\nfunc b() -> void:\n\tpass\n').functions.map((f) => f.name)).toEqual(["b"]);
  });

  it("reads inner classes that extend a script path", () => {
    const outline = outlineScript('extends Node\nclass Fixed extends "res://base.gd":\n\tfunc f() -> void: pass\n');
    expect(outline.innerClasses.map((c) => [c.name, c.extends])).toEqual([["Fixed", "res://base.gd"]]);
  });

  it("only checks load() paths that are a whole literal", () => {
    expect(review('extends Node\n\n\nfunc _ready() -> void:\n\tvar name := "sky"\n\tprint(load("res://textures/" + name + ".png"))\n')).toEqual([]);
    expect(review('extends Node\n\n\nfunc _ready() -> void:\n\tprint(load("res://nope.png"))\n')).toEqual(["res://a.gd:5: error [structure/broken-reference] load() path not found: res://nope.png"]);
  });

  it("reads dict.key as a key, even when a method has the name", () => {
    expect(review("extends Node\n\n\nfunc _ready() -> void:\n\tvar d: Dictionary = {}\n\tprint(d.size.y, d.anything)\n")).toEqual([]);
  });

  it("types X.new().f() by f's return type", () => {
    const v = { "v.gd": "class_name V\nextends RefCounted\n\n\nfunc validate() -> Dictionary:\n\treturn {}\n" };
    expect(review('extends Node\n\n\nfunc _ready() -> void:\n\tvar r := V.new().validate()\n\tprint(r.get("ok", false))\n', v)).toEqual([]);
  });

  it("accepts input actions added from a list of names", () => {
    const code = 'extends Node\nconst KEYS := {"walk_left": KEY_A}\n\n\nfunc _ready() -> void:\n\tfor action: String in KEYS:\n\t\tInputMap.add_action(action)\n\tprint(Input.is_action_pressed("walk_left"))\n';
    expect(review(code)).toEqual([]);
    expect(review('extends Node\n\n\nfunc _ready() -> void:\n\tprint(Input.is_action_pressed("walk_left"))\n')[0]).toContain("[api/unknown-input-action]");
  });

  it("does not guess members of a class whose base is missing", () => {
    const lines = review('extends "res://missing.gd"\n\n\nfunc _ready() -> void:\n\tsuper._ready()\n\tself.anything()\n\tfoo()\n');
    expect(lines).toEqual(['res://a.gd:1: error [api/unknown-type] Cannot extend "res://missing.gd": it does not exist in Godot 4.7 or this project.']);
  });
});

describe("type inference from Variant", () => {
  const review = (body: string) => {
    const root = makeProject({ "project.godot": '[application]\nconfig/name="T"\n', "a.gd": `extends Node\n\n\nfunc _ready() -> void:\n${body}` });
    return reviewProject(root).findings.filter((f) => f.file === "res://a.gd" && f.severity !== "info").map(formatFinding);
  };

  it("reports := from a function that returns Variant, as Godot does", () => {
    expect(review("\tvar w := weakref(self)\n\tvar m := max(1, 2)\n\tprint(w, m)\n")).toEqual([
      'res://a.gd:5: error [api/infer-variant] Cannot infer the type of "w": weakref() returns Variant. Give it a type.',
      'res://a.gd:6: error [api/infer-variant] Cannot infer the type of "m": max() returns Variant. Give it a type or use maxf() or maxi().',
    ]);
  });

  it("accepts typed variables, typed functions and the script's own functions", () => {
    expect(review("\tvar w: WeakRef = weakref(self)\n\tvar m := maxi(1, 2)\n\tvar a := abs(1.0) as float\n\tvar c := clamp_it()\n\tprint(w, m, a, c)\n\n\nfunc clamp_it() -> int:\n\treturn 1\n")).toEqual([]);
    expect(review("\tvar c := clamp(1, 0, 2) + 1\n\tprint(c)\n")).toEqual([]);
  });
});

describe("super(...)", () => {
  it("has the value the parent's function returns", () => {
    const root = makeProject({
      "project.godot": '[application]\nconfig/name="T"\n',
      "base.gd": "class_name Base\nextends Node\n\n\nfunc act(id: int) -> Dictionary:\n\treturn {}\n",
      "a.gd": 'extends Base\n\n\nfunc act(id: int) -> Dictionary:\n\tvar result := super(id)\n\tprint(result.get("ok", false))\n\treturn result\n',
    });
    expect(reviewProject(root).findings.filter((f) => f.file === "res://a.gd" && f.severity !== "info").map(formatFinding)).toEqual([]);
  });
});

describe("project files", () => {
  it.skipIf(!CAN_SYMLINK)("follows symlinked folders, once per real folder", async () => {
    const { symlinkSync, mkdirSync } = await import("node:fs");
    const shared = makeProject({ "lib/tool.gd": "extends Node\n" });
    const root = makeProject({ "project.godot": '[application]\nconfig/name="T"\n' });
    mkdirSync(join(root, "addons_src"));
    symlinkSync(join(shared, "lib"), join(root, "lib"), "dir");
    symlinkSync(root, join(root, "addons_src", "loop"), "dir");   // a loop must not hang
    symlinkSync(join(root, "nope"), join(root, "broken"), "dir");
    const files = loadProject(root).files;
    expect(files).toContain("res://lib/tool.gd");
    expect(files.filter((f) => f.endsWith("tool.gd"))).toHaveLength(1);
  });

  it("judges only the project's own files for layout rules", () => {
    const { game, mod } = gameAndMod();
    for (let i = 0; i < 30; i++) writeFileSync(join(game, `Clutter${i}.txt`), "x");
    const rules = reviewProject(mod, { base: [game] }).findings.map((f) => f.rule);
    expect(rules).not.toContain("structure/root-clutter");
    expect(rules).not.toContain("structure/file-naming");
  });
});

describe("statements joined with a semicolon", () => {
  it("know a local declared after the semicolon", () => {
    const root = makeProject({
      "project.godot": PROJECT("Semi").replace('run/main_scene="res://main.tscn"\n', ""),
      "a.gd": 'extends Node\n\n\nfunc f(frames: Array) -> float:\n\tvar a: Dictionary = frames[0]; var b: Dictionary = frames[1]\n\tvar s := ";"; var n := 2\n\treturn float(a.size() + b.size() + s.length() + n)\n',
    });
    const errors = reviewProject(root).findings.filter((f) => f.severity === "error" && f.file === "res://a.gd");
    expect(errors).toEqual([]);
  });
});

describe("members joined with a semicolon", () => {
  it("each have their own type and value", () => {
    const script = outlineScript('extends Node\nvar a: Thread; var why := "x"; const N := 3\nvar on := false; var cells := {}\nfunc f() -> void: pass; pass\nvar p: int: set(v): p = v; print(p)\n');
    expect(script.variables.map((v) => [v.name, v.type])).toEqual([["a", "Thread"], ["why", undefined], ["on", undefined], ["cells", undefined], ["p", "int"]]);
    expect(script.constants.map((c) => c.name)).toEqual(["N"]);
    expect(script.functions.map((f) => f.name)).toEqual(["f"]);
  });

  it("are checked against their own type", () => {
    const root = makeProject({
      "project.godot": PROJECT("Semi").replace('run/main_scene="res://main.tscn"\n', ""),
      "a.gd": "extends Node\nvar on := false; var cells := {}\nvar worker: Thread; var why := true\n\n\nfunc f() -> int:\n\tworker = Thread.new()\n\twhy = on\n\tcells.clear()\n\ton.clear()\n\treturn cells.size()\n",
    });
    const errors = reviewProject(root).findings.filter((f) => f.severity === "error" && f.file === "res://a.gd");
    expect(errors.map((f) => [f.rule, f.line])).toEqual([["api/unknown-member", 10]]);
  });
});

describe("members with the same name on the same line of two scripts", () => {
  it("do not take each other's type", () => {
    const root = makeProject({
      "project.godot": PROJECT("Same").replace('run/main_scene="res://main.tscn"\n', ""),
      "a.gd": "extends Node\nvar _built := false\n\n\nfunc f() -> bool:\n\treturn _built and not _built\n\n\nfunc g() -> void:\n\tprint(_built.size())\n",
      "b.gd": "extends Node\nvar _built := {}\n\n\nfunc f() -> int:\n\t_built.clear()\n\treturn _built.size()\n",
    });
    const errors = reviewProject(root).findings.filter((f) => f.rule === "api/unknown-member");
    expect(errors.map((f) => [f.file, f.line])).toEqual([["res://a.gd", 10]]);
  });
});

describe("constants that alias an inner class of another script", () => {
  it("work as types", () => {
    const root = makeProject({
      "project.godot": PROJECT("Alias").replace('run/main_scene="res://main.tscn"\n', ""),
      "kit.gd": "extends RefCounted\n\n\nclass Box:\n\tvar size: float = 1.0\n\n\tfunc _init(s: float) -> void:\n\t\tsize = s\n",
      "a.gd": 'extends Node\nconst Kit = preload("res://kit.gd")\nconst B = Kit.Box\n\n\nfunc make(s: float) -> B:\n\tvar b: B = B.new(s)\n\tprint(b.size)\n\treturn b\n',
    });
    const errors = reviewProject(root).findings.filter((f) => f.severity === "error" && f.file === "res://a.gd").map((f) => f.message);
    expect(errors).toEqual([]);
  });
});
