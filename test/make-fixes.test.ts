import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildGlb } from "../src/build/glb.js";
import { buildSpec } from "../src/build/spec.js";
import { collisionMap, formatBetween } from "../src/collisions/collisions.js";
import { depsOf, unusedFiles, whyUsedDetails } from "../src/deps/deps.js";
import { formatScript } from "../src/format/format.js";
import { tokenize } from "../src/format/tokenizer.js";
import { impactOf } from "../src/impact/impact.js";
import { inspectModel } from "../src/model/inspect.js";
import { newProject, projectGodotText } from "../src/scaffold/project.js";
import { readTranslationCsv, standardizeLocale, translations, type TranslationCheck, type TranslationEdit, type TranslationList } from "../src/scaffold/translations.js";
import { makeProject, tempFolder } from "./helpers.js";

const PROJECT = (main: string) => `config_version=5\n\n[application]\n\nconfig/name="T"\nrun/main_scene="${main}"\n`;
const kinds = (root: string, file: string) => whyUsedDetails(root, file).chain.map((s) => ("by" in s ? `${s.kind} ${s.by}${s.line ? `:${s.line}` : ""}` : `root ${s.reason}`));

describe("deps: code stored in scenes and resources", () => {
  // Godot writes the code of a Shader or GDScript sub_resource as a String with its quotes escaped.
  const MAIN = [
    "[gd_scene load_steps=4 format=3]",
    "",
    '[sub_resource type="Shader" id="Shader_1"]',
    'code = "shader_type spatial;',
    '#include \\"res://shaders/common.gdshaderinc\\"',
    '#include \\"rel.gdshaderinc\\"',
    "void fragment() {}",
    '"',
    "",
    '[sub_resource type="GDScript" id="GDScript_1"]',
    'script/source = "extends Node',
    "",
    'const Enemy = preload(\\"res://scenes/enemy.tscn\\")',
    "",
    "func _ready():",
    '\\tvar x = load(\\"res://x.tres\\")',
    '\\tvar gone = preload(\\"res://scenes/gone.tscn\\")',
    '"',
    "",
    '[node name="Main" type="Node3D"]',
    'script = SubResource("GDScript_1")',
    "",
  ].join("\n");
  const project = () =>
    makeProject({
      "project.godot": PROJECT("res://scenes/main.tscn"),
      "scenes/main.tscn": MAIN,
      "scenes/enemy.tscn": '[gd_scene format=3]\n\n[node name="Enemy" type="Node"]\n',
      "scenes/rel.gdshaderinc": "float g() { return 1.0; }\n",
      "shaders/common.gdshaderinc": "float f() { return 1.0; }\n",
      "x.tres": '[gd_resource type="Resource" format=3]\n\n[resource]\n',
    });

  it("reads includes and preloads of built-in code, with their kinds and lines, so nothing they load is unused", () => {
    const root = project();
    expect(unusedFiles(root).files).toEqual([]);
    const d = depsOf(root, "res://scenes/main.tscn");
    expect(d.files.map((f) => f.file).sort()).toEqual(["res://scenes/enemy.tscn", "res://scenes/rel.gdshaderinc", "res://shaders/common.gdshaderinc"]);
    expect(d.later.files).toBe(1);
    expect(d.missing).toEqual([{ from: "res://scenes/main.tscn", to: "res://scenes/gone.tscn", line: 17 }]);
    expect(kinds(root, "res://scenes/enemy.tscn")[0]).toBe("preload res://scenes/main.tscn:13");
    expect(kinds(root, "res://x.tres")[0]).toBe("load res://scenes/main.tscn:16");
    expect(kinds(root, "res://shaders/common.gdshaderinc")[0]).toBe("include res://scenes/main.tscn:5");
    expect(kinds(root, "res://scenes/rel.gdshaderinc")[0]).toBe("include res://scenes/main.tscn:6");
  });

  it("does not cut a res:// include at its // in a .gdshader, nor read an include inside a comment", () => {
    const root = makeProject({
      "project.godot": PROJECT("res://main.tscn"),
      "main.tscn": '[gd_scene load_steps=2 format=3]\n\n[ext_resource type="Shader" path="res://shaders/a.gdshader" id="1"]\n\n[node name="Main" type="Node"]\nmetadata/s = ExtResource("1")\n',
      "shaders/a.gdshader": 'shader_type spatial;\n#include "res://shaders/common.gdshaderinc" // shared\n/* #include "res://shaders/old.gdshaderinc"\n*/\n',
      "shaders/common.gdshaderinc": "float f() { return 1.0; }\n",
      "shaders/old.gdshaderinc": "float o() { return 1.0; }\n",
    });
    expect(unusedFiles(root).files.map((f) => f.file)).toEqual(["res://shaders/old.gdshaderinc"]);
    expect(kinds(root, "res://shaders/common.gdshaderinc")[0]).toBe("include res://shaders/a.gdshader:2");
  });

  it("counts `extends \"res://...\"` as loading with the script, as the relative form, and reports a missing base", () => {
    const root = makeProject({
      "project.godot": PROJECT("res://main.tscn"),
      "main.tscn": '[gd_scene load_steps=2 format=3]\n\n[ext_resource type="Script" path="res://scripts/main.gd" id="1"]\n\n[node name="Main" type="Node"]\nscript = ExtResource("1")\n',
      "scripts/main.gd": 'extends "res://scripts/base.gd"\n',
      "scripts/base.gd": "extends Node\n",
      "scripts/rel.gd": 'extends "base.gd"\n',
      "scripts/named.gd": 'class_name Named extends "res://scripts/gone.gd"\n',
    });
    expect(depsOf(root, "res://main.tscn").files.map((f) => f.file).sort()).toEqual(["res://scripts/base.gd", "res://scripts/main.gd"]);
    expect(kinds(root, "res://scripts/base.gd")[0]).toBe("preload res://scripts/main.gd:1");
    expect(depsOf(root, "res://scripts/rel.gd").files.map((f) => f.file)).toEqual(["res://scripts/base.gd"]);
    expect(depsOf(root, "res://scripts/named.gd").missing).toEqual([{ from: "res://scripts/named.gd", to: "res://scripts/gone.gd", line: 1 }]);
    const r = impactOf(root, { files: ["res://scripts/base.gd"] });
    expect(r.scenes).toEqual([{ scene: "res://main.tscn", distance: 2, chain: ["res://main.tscn", "res://scripts/main.gd", "res://scripts/base.gd"], main: true }]);
    expect(r.next.some((s) => s.startsWith("godot_play scene res://main.tscn"))).toBe(true);
  });
});

describe("impact: what a model brings with it", () => {
  it("walks from a texture next to a model and a material its import settings name to the scenes that instance it", () => {
    const root = makeProject({
      "project.godot": PROJECT("res://scenes/level.tscn"),
      "models/crate.glb": "glb",
      "models/crate_albedo.png": "png",
      "models/crate.glb.import": '[remap]\n\nimporter="scene"\n\n[params]\n\n_subresources={\n"materials": {\n"Crate": {\n"use_external/enabled": true,\n"use_external/path": "res://models/crate_mat.tres"\n}\n}\n}\n',
      "models/crate_mat.tres": '[gd_resource type="StandardMaterial3D" format=3]\n\n[resource]\n',
      "scenes/level.tscn": '[gd_scene load_steps=2 format=3]\n\n[ext_resource type="PackedScene" path="res://models/crate.glb" id="1"]\n\n[node name="Level" type="Node3D"]\n\n[node name="Crate" parent="." instance=ExtResource("1")]\n',
    });
    for (const file of ["res://models/crate_albedo.png", "res://models/crate_mat.tres"]) {
      const r = impactOf(root, { files: [file] });
      expect(r.changed[0]!.users).toEqual(["res://models/crate.glb"]);
      expect(r.scenes).toEqual([{ scene: "res://scenes/level.tscn", distance: 2, chain: ["res://scenes/level.tscn", "res://models/crate.glb", file], main: true }]);
    }
  });
});

describe("translations: locales as Godot names the .translation files", () => {
  it("standardizes a locale the way TranslationServer.standardize_locale does", () => {
    const cases: [string, string][] = [
      ["en", "en"],
      ["pt-BR", "pt_BR"],
      ["zh-CN", "zh_CN"],
      ["en_us", "en"],
      ["zh_Hans_CN", "zh_Hans_CN"],
      ["zh-Hant-TW", "zh_Hant_TW"],
      ["sr_Abcd_RS", "sr_RS"],
      ["sr@latin", "sr_Latn"],
      ["ca_ES_valencia", "ca_ES_valencia"],
      ["ca@valencia", "ca_valencia"],
      ["es_ES_valencia", "es_ES"],
      ["no", "nb"],
      ["iw_IL", "he_IL"],
      ["en_UK", "en_GB"],
      ["EN", "EN"],
      ["", ""],
    ];
    for (const [given, want] of cases) expect([given, standardizeLocale(given)]).toEqual([given, want]);
  });

  it("reads the header as the importer does: _ columns and ?context/?plural left out, locales standardized", () => {
    const table = readTranslationCsv("keys,en,pt-BR,_notes,?Context,?plural,zh-CN,en_us,\nA,a,b,n,c,p,d,e,\n?pluralrule,,,,,,,,\n");
    expect(table.locales).toEqual(["en", "pt_BR", "zh_CN"]);
    // en and en_us both make text.en.translation; the later column is saved last.
    expect(table.rows).toEqual([{ key: "A", line: 2, cells: { en: "e", pt_BR: "b", zh_CN: "d" } }]);
  });

  it("adds, lists and checks the .translation files Godot makes, not ones named after the raw header", () => {
    const files = {
      "project.godot": 'config_version=5\n\n[application]\n\nconfig/name="T"\n',
      "locale/text.csv": "keys,en,pt-BR,zh-CN,en_us\nHELLO,Hello,Ola,Ni hao,Hi\n",
      "main.gd": 'extends Node\n\n\nfunc _ready() -> void:\n\tprint(tr("HELLO"))\n',
    };
    const root = makeProject(files);
    const add = translations(root, "add", { file: "res://locale/text.csv" }, { write: true }) as TranslationEdit;
    expect(add.entries).toEqual(["res://locale/text.en.translation", "res://locale/text.pt_BR.translation", "res://locale/text.zh_CN.translation"]);
    expect((translations(root, "list") as TranslationList).unregistered).toEqual([]);
    const check = translations(root, "check", { file: "res://locale/text.csv" }) as TranslationCheck;
    expect(check.locales).toEqual(["en", "pt_BR", "zh_CN"]);
    expect(check.notes.join("\n")).not.toMatch(/not registered/);
    expect(() => translations(root, "add", { file: "res://locale/text.csv" })).toThrow(/already registered/);

    // A project that registers Godot's names already has nothing left to add.
    const godot = makeProject({ ...files, "project.godot": `${files["project.godot"]}\n[internationalization]\n\nlocale/translations=PackedStringArray("res://locale/text.en.translation", "res://locale/text.pt_BR.translation", "res://locale/text.zh_CN.translation")\n` });
    expect((translations(godot, "list") as TranslationList).unregistered).toEqual([]);
    expect((translations(godot, "check", { file: "res://locale/text.csv" }) as TranslationCheck).notes.join("\n")).not.toMatch(/not registered/);
    expect(unusedFiles(godot).files.map((f) => f.file)).not.toContain("res://locale/text.csv");
  });
});

describe("collisions: CSG shapes", () => {
  const SCENE = [
    "[gd_scene load_steps=2 format=3]",
    "",
    '[sub_resource type="CapsuleShape3D" id="c"]',
    "",
    '[node name="Level" type="Node3D"]',
    "",
    '[node name="Wall" type="CSGBox3D" parent="."]',
    "",
    '[node name="Floor" type="CSGCombiner3D" parent="."]',
    "use_collision = true",
    "",
    '[node name="Slab" type="CSGBox3D" parent="Floor"]',
    "use_collision = true",
    "",
    '[node name="Ghost" type="CSGSphere3D" parent="."]',
    "collision_layer = 2",
    "",
    '[node name="Player" type="CharacterBody3D" parent="."]',
    "collision_mask = 3",
    "",
    '[node name="Shape" type="CollisionShape3D" parent="Player"]',
    'shape = SubResource("c")',
    "",
  ].join("\n");

  it("counts a CSG shape only with use_collision on and as the root of its CSG tree, as Godot makes the body", () => {
    const root = makeProject({ "project.godot": "config_version=5\n", "level.tscn": SCENE });
    const r = collisionMap(root);
    expect(r.nodes.map((n) => `${n.node} ${n.role} ${n.layer}`)).toEqual(["Floor body 1", "Player body 1"]);
    expect(r.layers).toEqual([
      { dim: "3D", layer: 1, on: 2, scannedBy: 2 },
      { dim: "3D", layer: 2, on: 0, scannedBy: 1 },
    ]);
    // Only Ghost, which collides with nothing, is on layer 2.
    expect(r.problems.map((p) => `${p.node} ${p.rule}`)).toEqual(["Player mask-empty-layer"]);
    expect(r.csgOff.map((c) => c.node)).toEqual(["Wall", "Floor/Slab", "Ghost"]);
    const wall = formatBetween(r, "Player", "Wall");
    expect(wall.ok).toBe(false);
    expect(wall.text).toBe("res://level.tscn Wall (CSGBox3D) collides with nothing: use_collision is off (the default), so it has no collision at all: set use_collision = true to make it a static body\n");
    expect(formatBetween(r, "Player", "Slab").text).toMatch(/Floor\/Slab \(CSGBox3D\) collides with nothing: it is a child of the CSG shape Floor/);
    expect(formatBetween(r, "Player", "Floor").text).toContain("two bodies: they collide");
  });

  it("stays quiet when code turns use_collision on", () => {
    const root = makeProject({ "project.godot": "config_version=5\n", "level.tscn": SCENE, "level.gd": "extends Node3D\n\n\nfunc _ready() -> void:\n\t$Ghost.use_collision = true\n" });
    const r = collisionMap(root);
    expect(r.nodes.map((n) => n.node)).toEqual(["Wall", "Floor", "Ghost", "Player"]);
    expect(r.problems).toEqual([]);
  });
});

describe("new project: the settings Godot's project manager writes", () => {
  it("writes stretch, Jolt Physics and Direct3D 12 on Windows, in Godot's section and key order", () => {
    const text = projectGodotText("G", "forward_plus", "uid://abc");
    expect(text.slice(text.indexOf("[application]"))).toBe(
      '[application]\n\nconfig/name="G"\nrun/main_scene="uid://abc"\nconfig/features=PackedStringArray("4.7", "Forward Plus")\nconfig/icon="res://icon.svg"\n\n[display]\n\nwindow/stretch/mode="canvas_items"\nwindow/stretch/aspect="expand"\n\n[physics]\n\n3d/physics_engine="Jolt Physics"\n\n[rendering]\n\nrendering_device/driver.windows="d3d12"\n',
    );
    // Sections by name: [display] before [dotnet]; the renderer lines after the driver, as Godot registers them.
    const cs = projectGodotText("G", "gl_compatibility", "uid://abc", "G");
    expect(cs).toContain('[display]\n\nwindow/stretch/mode="canvas_items"\nwindow/stretch/aspect="expand"\n\n[dotnet]\n\nproject/assembly_name="G"\n\n[physics]\n');
    expect(cs).toMatch(/\[rendering\]\n\nrendering_device\/driver\.windows="d3d12"\nrenderer\/rendering_method="gl_compatibility"\nrenderer\/rendering_method\.mobile="gl_compatibility"\n$/);
  });

  it("adds what Godot 4.8 adds, and names its .NET in the C# project", () => {
    const text = projectGodotText("G", "forward_plus", "uid://abc", undefined, "4.8");
    expect(text).toContain('PackedStringArray("4.8", "Forward Plus")');
    expect(text).toContain('[gui]\n\ncommon/auto_focus_strategy=1\n\n[input_devices]\n\njoypads/ignore_joypad_on_unfocused_application=true\n\n[physics]\n');
    expect(text).toMatch(/lights_and_shadows\/multi_bounce_occlusion\/enabled=true\n$/);
    const base = tempFolder("gw-make-");
    const r = newProject(join(base, "n"), { name: "Net", dotnet: true, godot: "4.8.stable.official.abc" });
    expect(r.godot).toBe("4.8");
    const csproj = readFileSync(join(r.project, "Net.csproj"), "utf8");
    expect(csproj).toContain('<Project Sdk="Godot.NET.Sdk/4.8.0">');
    expect(csproj.match(/net10\.0/g)).toHaveLength(2);
    expect(r.notes.join("\n")).toContain(".NET SDK 10 or later");
    expect(newProject(join(base, "d")).godot).toBe("4.7");
    expect(() => newProject(join(base, "o"), { godot: "4.5" })).toThrow(/Godot 4\.7 or 4\.8, not "4\.5"/);
  });

  it("writes the .editorconfig Godot writes, with the tab rule only for C#", () => {
    const base = tempFolder("gw-make-");
    const plain = newProject(join(base, "p"));
    expect(plain.created).toContain(".editorconfig");
    expect(readFileSync(join(plain.project, ".editorconfig"), "utf8")).toBe("root = true\n\n[*]\ncharset = utf-8\n");
    const cs = newProject(join(base, "c"), { dotnet: true });
    expect(readFileSync(join(cs.project, ".editorconfig"), "utf8")).toBe("root = true\n\n[*]\ncharset = utf-8\n\n[*.cs]\nindent_style = tab\n");
  });
});

describe("format: comments at column 0 and lambdas in brackets", () => {
  it("keeps a column-0 comment inside a body where it is, without blank lines", () => {
    for (const source of ['func _ready():\n#\tprint("debug")\n\tpass\n', "func f():\n\tvar x = 1\n#\tprint(x)\n\tvar y = 2\n", 'func f():\n\tpass\n#\tprint("x")\n\n\nfunc g():\n\tpass\n']) {
      expect(formatScript(source)).toEqual({ text: source, changed: false });
    }
    expect(formatScript('func f():\n\tpass\n#\tprint("x")\n\nfunc g():\n\tpass\n').text).toBe('func f():\n\tpass\n#\tprint("x")\n\n\nfunc g():\n\tpass\n');
  });

  it("still puts two blank lines before a comment that starts what follows a function", () => {
    expect(formatScript("func f():\n\tpass\n# about g\nfunc g():\n\tpass\n").text).toBe("func f():\n\tpass\n\n\n# about g\nfunc g():\n\tpass\n");
    expect(formatScript("func f():\n\tpass\n\n# Section\n\nvar x = 1\n").text).toBe("func f():\n\tpass\n\n\n# Section\n\nvar x = 1\n");
    expect(formatScript("#region A\nfunc f():\n\tpass\n#endregion\nvar y = 1\n").changed).toBe(false);
  });

  it("reads %Unique at the start of a statement in a lambda inside brackets as a node path", () => {
    const source = "func _ready():\n\t$Button.pressed.connect(func():\n\t\thide()\n\t\t%Panel.show()\n\t\tif visible:\n\t\t\t%Label.show()\n\t\t-x\n\t)\n\t%Panel.show()\n";
    expect(formatScript(source)).toEqual({ text: source, changed: false });
    expect(tokenize(source).filter((t) => t.kind === "nodepath").map((t) => t.text)).toEqual(["$Button", "%Panel", "%Label", "%Panel"]);
    // Modulo stays modulo: on one line, across lines in brackets, and after a lambda body has ended.
    expect(formatScript("func f():\n\tx = a %b\n").text).toBe("func f():\n\tx = a % b\n");
    expect(formatScript("func f():\n\tf(a,\n\t\tb %c)\n").text).toBe("func f():\n\tf(a,\n\t\tb % c)\n");
    expect(formatScript("func f():\n\tconnect(func():\n\t\tpass\n\t, a\n\t%b)\n").text).toBe("func f():\n\tconnect(func():\n\t\tpass\n\t, a\n\t% b)\n");
  });
});

describe("model build: GLB output", () => {
  const json = (glb: Buffer) => JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString("utf8")) as Record<string, unknown>;

  it("writes a valid glTF for a spec without a mesh: no empty arrays, no buffer, one chunk", () => {
    const glb = buildGlb(buildSpec({ version: 1, name: "empty", nodes: [{ name: "Root", children: [{ name: "Socket", at: [0, 1, 0] }] }] }));
    const j = json(glb);
    for (const key of ["meshes", "materials", "accessors", "bufferViews", "buffers"]) expect(j[key]).toBeUndefined();
    expect(j["nodes"]).toEqual([{ name: "Root", children: [1] }, { name: "Socket", translation: [0, 1, 0] }]);
    expect(glb.readUInt32LE(8)).toBe(glb.length);
    expect(glb.length).toBe(20 + glb.readUInt32LE(12));
    const file = join(tempFolder("gw-make-"), "empty.glb");
    writeFileSync(file, glb);
    const info = inspectModel(file);
    expect([info.nodes.length, info.triangles]).toEqual([2, 0]);
  });

  it("stores a normal map once for materials of one pattern in different colours", () => {
    const glb = buildGlb(buildSpec({
      version: 1,
      name: "two",
      materials: { oak: { color: [0.4, 0.25, 0.1], texture: "wood" }, walnut: { color: [0.2, 0.1, 0.05], texture: "wood" } },
      nodes: [{ name: "A", shape: "box", size: [1, 1, 1], material: "oak" }, { name: "B", shape: "box", size: [1, 1, 1], at: [2, 0, 0], material: "walnut" }],
    }));
    const j = json(glb) as { images: { name: string }[]; materials: { normalTexture: { index: number }; pbrMetallicRoughness: { baseColorTexture: { index: number } } }[] };
    expect(j.images.map((i) => i.name)).toEqual(["wood_oak_color", "wood_oak_normal", "wood_walnut_color"]);
    expect(j.materials.map((m) => m.normalTexture.index)).toEqual([1, 1]);
    expect(j.materials.map((m) => m.pbrMetallicRoughness.baseColorTexture.index)).toEqual([0, 2]);
  });
});
