import { describe, expect, it } from "vitest";
import { formatFinding } from "../src/review/format.js";
import { reviewProject } from "../src/review/review.js";
import { RULES } from "../src/review/rules.js";
import { makeProject } from "./helpers.js";

/**
 * Animation track integrity (src/review/checks/animtracks.ts): track paths of the animations an AnimationPlayer holds
 * in its scene, against the nodes of that scene and the properties those nodes have.
 */

const PROJECT = 'config_version=5\n\n[application]\n\nconfig/name="T"\nrun/main_scene="res://main.tscn"\nconfig/features=PackedStringArray("4.7")\n';

interface Track {
  path: string;
  type?: string;
  enabled?: boolean;
}

/** A scene: its ext_resources, one animation library with one animation "walk" of these tracks, and its nodes. */
function scene(tracks: Track[], nodes: string, options: { ext?: string; player?: string } = {}): string {
  const body = tracks
    .map((t, i) => {
      const type = t.type ?? "value";
      const keys = type === "value" ? '{\n"times": PackedFloat32Array(0, 1),\n"transitions": PackedFloat32Array(1, 1),\n"update": 0,\n"values": [0.0, 1.0]\n}' : '{\n"times": PackedFloat32Array(0)\n}';
      return `tracks/${i}/type = "${type}"\ntracks/${i}/imported = false\ntracks/${i}/enabled = ${t.enabled === false ? "false" : "true"}\ntracks/${i}/path = NodePath("${t.path}")\ntracks/${i}/interp = 1\ntracks/${i}/loop_wrap = true\ntracks/${i}/keys = ${keys}\n`;
    })
    .join("");
  const player = options.player ?? '[node name="Anim" type="AnimationPlayer" parent="."]\nlibraries = {\n&"": SubResource("lib")\n}\n';
  return `[gd_scene format=3]\n\n${options.ext ?? ""}[sub_resource type="Animation" id="walk"]\nresource_name = "walk"\nlength = 1.0\n${body}\n[sub_resource type="AnimationLibrary" id="lib"]\n_data = {\n&"walk": SubResource("walk")\n}\n\n${nodes}\n${player}`;
}

const NODES = '[node name="Main" type="Node2D"]\n\n[node name="Body" type="Node2D" parent="."]\n\n[node name="Sprite" type="Sprite2D" parent="Body"]\nunique_name_in_owner = true\n\n[node name="Label" type="Label" parent="."]\n';

function lines(files: Record<string, string>, rule: string): string[] {
  return reviewProject(makeProject({ "project.godot": PROJECT, ".gitignore": ".godot/\n", ...files }))
    .findings.filter((f) => f.rule === rule)
    .map(formatFinding);
}

describe("rules are registered", () => {
  it("has both animation rules", () => {
    for (const id of ["structure/animation-missing-node", "structure/animation-unknown-property"]) expect(RULES[id], id).toMatchObject({ category: "structure", severity: "warning" });
  });
});

describe("structure/animation-missing-node", () => {
  const rule = "structure/animation-missing-node";

  it("reports a track whose node is not in the scene, at the track's path line, with the nearest node", () => {
    const found = lines({ "main.tscn": scene([{ path: "Body/Sprite:position" }, { path: "Body/Sprit:position" }], NODES) }, rule);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^res:\/\/main\.tscn:21: warning \[structure\/animation-missing-node\] Animation "walk" of Anim: track 1 \(value\) has the path "Body\/Sprit:position", but there is no node "Sprit" from the scene root/);
    expect(found[0]).toContain('Did you mean "Sprite"?');
  });

  it("names the first part of the path that is missing", () => {
    const found = lines({ "main.tscn": scene([{ path: "Torso/Sprite:position" }], NODES) }, rule);
    expect(found[0]).toContain('no node "Torso"');
  });

  it("is quiet for nodes that exist: the root, nested nodes, %Unique names, method and audio tracks", () => {
    const tracks: Track[] = [{ path: ".:position" }, { path: "Body:rotation" }, { path: "Body/Sprite:frame" }, { path: "%Sprite:frame" }, { path: "Label:text" }, { path: "Body", type: "method" }, { path: ".", type: "method" }];
    expect(lines({ "main.tscn": scene(tracks, NODES) }, rule)).toEqual([]);
  });

  it("reports a %Unique name the scene does not have, and a method track on a missing node", () => {
    const found = lines({ "main.tscn": scene([{ path: "%Sprites:frame" }, { path: "Gun", type: "method" }], NODES) }, rule);
    expect(found).toHaveLength(2);
    expect(found[0]).toContain('no node "%Sprites"');
    expect(found[1]).toContain("track 1 (method)");
  });

  it("starts from the player's root_node", () => {
    const player = '[node name="Anim" type="AnimationPlayer" parent="Body"]\nroot_node = NodePath(".")\nlibraries = {\n&"": SubResource("lib")\n}\n';
    // From the player itself nothing is called Body; from the default (its parent, Body) Sprite is there.
    expect(lines({ "main.tscn": scene([{ path: "Sprite:frame" }], NODES, { player }) }, rule)).toHaveLength(1);
    const underBody = player.replace('root_node = NodePath(".")\n', "");
    expect(lines({ "main.tscn": scene([{ path: "Sprite:frame" }, { path: "../Label:text" }], NODES, { player: underBody }) }, rule)).toEqual([]);
    const fromRoot = player.replace('NodePath(".")', 'NodePath("../..")');
    expect(lines({ "main.tscn": scene([{ path: "Body/Sprite:frame" }, { path: "Sprite:frame" }], NODES, { player: fromRoot }) }, rule)).toHaveLength(1);
  });

  it("is quiet for a disabled track, a path that leaves the scene, and a root outside the scene", () => {
    expect(lines({ "main.tscn": scene([{ path: "Gone:position", enabled: false }, { path: "../Other:position" }], NODES) }, rule)).toEqual([]);
    const rootPlayer = '[gd_scene format=3]\n\n[sub_resource type="Animation" id="walk"]\ntracks/0/type = "value"\ntracks/0/path = NodePath("Gone:position")\n\n[sub_resource type="AnimationLibrary" id="lib"]\n_data = {\n&"walk": SubResource("walk")\n}\n\n[node name="Anim" type="AnimationPlayer"]\nlibraries = {\n&"": SubResource("lib")\n}\n';
    expect(lines({ "main.tscn": rootPlayer }, rule)).toEqual([]);
  });

  it("follows a path into an instanced scene it can read, and stays quiet for one it cannot", () => {
    const enemy = '[gd_scene format=3]\n\n[node name="Enemy" type="Node2D"]\n\n[node name="Arm" type="Sprite2D" parent="."]\n';
    const ext = '[ext_resource type="PackedScene" path="res://enemy.tscn" id="1"]\n[ext_resource type="PackedScene" path="res://models/robot.glb" id="2"]\n\n';
    const nodes = `${NODES}\n[node name="Enemy" parent="." instance=ExtResource("1")]\n\n[node name="Robot" parent="." instance=ExtResource("2")]\n`;
    const tracks: Track[] = [{ path: "Enemy/Arm:position" }, { path: "Enemy/Leg:position" }, { path: "Robot/Skeleton3D:Hips", type: "rotation_3d" }, { path: "Robot/Armature/Mesh:visible" }];
    const found = lines({ "main.tscn": scene(tracks, nodes, { ext }), "enemy.tscn": enemy, "models/robot.glb": "glTF" }, rule);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain('"Enemy/Leg:position"');
  });

  it("is quiet in a scene that inherits from a model, and resolves through a readable base scene", () => {
    const ext = '[ext_resource type="PackedScene" path="res://models/robot.glb" id="1"]\n\n';
    const nodes = '[node name="Robot" instance=ExtResource("1")]\n';
    expect(lines({ "main.tscn": scene([{ path: "Armature/Skeleton3D:Hips", type: "position_3d" }, { path: "Nope:visible" }], nodes, { ext }), "models/robot.glb": "glTF" }, rule)).toEqual([]);
    const base = '[gd_scene format=3]\n\n[node name="Base" type="Node2D"]\n\n[node name="Hat" type="Sprite2D" parent="."]\n';
    const inherited = scene([{ path: "Hat:position" }, { path: "Cape:position" }], '[node name="Main" instance=ExtResource("1")]\n', { ext: '[ext_resource type="PackedScene" path="res://base.tscn" id="1"]\n\n' });
    const found = lines({ "main.tscn": inherited, "base.tscn": base }, rule);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain('no node "Cape"');
  });

  it("is quiet for a node the code names: it may be added before the animation plays", () => {
    const ext = '[ext_resource type="Script" path="res://main.gd" id="1"]\n\n';
    const nodes = NODES.replace('[node name="Main" type="Node2D"]\n', '[node name="Main" type="Node2D"]\nscript = ExtResource("1")\n');
    const gd = 'extends Node2D\n\n\nfunc _ready() -> void:\n\tvar flash := Sprite2D.new()\n\tflash.name = "Flash"\n\tadd_child(flash)\n';
    expect(lines({ "main.tscn": scene([{ path: "Flash:modulate" }], nodes, { ext }), "main.gd": gd }, rule)).toEqual([]);
  });

  it("does not look at animations of a library in another file", () => {
    const player = '[node name="Anim" type="AnimationPlayer" parent="."]\nlibraries = {\n&"": ExtResource("9")\n}\n';
    const lib = '[gd_resource type="AnimationLibrary" format=3]\n\n[sub_resource type="Animation" id="a"]\ntracks/0/type = "value"\ntracks/0/path = NodePath("Gone:position")\n\n[resource]\n_data = {\n&"a": SubResource("a")\n}\n';
    expect(lines({ "main.tscn": scene([], NODES, { ext: '[ext_resource type="AnimationLibrary" path="res://lib.tres" id="9"]\n\n', player }), "lib.tres": lib }, rule)).toEqual([]);
  });
});

describe("structure/animation-unknown-property", () => {
  const rule = "structure/animation-unknown-property";

  it("reports a value track on a property the node type does not have, with the nearest property", () => {
    const found = lines({ "main.tscn": scene([{ path: "Body/Sprite:positon" }, { path: "Label:txt", type: "bezier" }], NODES) }, rule);
    expect(found).toHaveLength(2);
    expect(found[0]).toMatch(/^res:\/\/main\.tscn:9: warning \[structure\/animation-unknown-property\] Animation "walk" of Anim: track 0 \(value\) animates "positon" on "Body\/Sprite", but Sprite2D has no property "positon"\. Godot skips the track\. Did you mean "position"\?/);
    expect(found[1]).toContain("Label has no property");
  });

  it("is quiet for an unknown name that is not a typo: a class may still take it (Decal.extents) or make it at run time", () => {
    const nodes = `${NODES}\n[node name="Decal" type="Decal" parent="."]\n\n[node name="Anim2" type="AnimatedSprite2D" parent="."]\n`;
    expect(lines({ "main.tscn": scene([{ path: "Decal:extents" }, { path: "Anim2:frames" }, { path: "Label:wobble_strength" }], nodes) }, rule)).toEqual([]);
  });

  it("reads the Godot 4.6 form with one libraries/<name> property per library", () => {
    const player = '[node name="Anim" type="AnimationPlayer" parent="."]\nlibraries/ = SubResource("lib")\n';
    const found = lines({ "main.tscn": scene([{ path: "Body/Sprite:fram" }, { path: "Body/Sprite:frame" }, { path: "Gone:frame" }], NODES, { player }) }, rule);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain('Did you mean "frame"?');
    expect(lines({ "main.tscn": scene([{ path: "Gone:frame" }], NODES, { player: player.replace("libraries/ =", "libraries/fx =") }) }, "structure/animation-missing-node")[0]).toContain('Animation "fx/walk"');
  });

  it("is quiet for own and inherited properties, sub-paths, and names made at run time", () => {
    const tracks: Track[] = [
      { path: "Body/Sprite:frame" },
      { path: "Body/Sprite:position" },
      { path: "Body/Sprite:position:x" },
      { path: "Body/Sprite:modulate:a" },
      { path: "Body/Sprite:visible" },
      { path: "Body/Sprite:material:shader_parameter/glow" },
      { path: "Body/Sprite:shader_parameter/glow" },
      { path: "Body/Sprite:metadata/hp" },
      { path: "Label:theme_override_colors/font_color" },
      { path: "Label:theme_override_font_sizes/font_size" },
      { path: "Label:visible_ratio" },
      { path: "Label:size", type: "bezier" },
      { path: ".:script" },
      { path: ".:rotation_degrees" },
    ];
    expect(lines({ "main.tscn": scene(tracks, NODES) }, rule)).toEqual([]);
  });

  it("knows the variables of the node's script and its parents, and stays quiet for a script with _get/_set", () => {
    const ext = '[ext_resource type="Script" path="res://hero.gd" id="1"]\n[ext_resource type="Script" path="res://bag.gd" id="2"]\n\n';
    const nodes = '[node name="Main" type="Node2D"]\nscript = ExtResource("1")\n\n[node name="Bag" type="Node" parent="."]\nscript = ExtResource("2")\n';
    const base = 'class_name Actor\nextends Node2D\n\n@export var health := 10.0\n';
    const hero = 'extends Actor\n\nvar glow := 0.0\n\n\nfunc shake() -> void:\n\tpass\n';
    const bag = 'extends Node\n\n\nfunc _get(property: StringName) -> Variant:\n\treturn 1.0 if property == &"weight" else null\n';
    const tracks: Track[] = [{ path: ".:glow" }, { path: ".:health" }, { path: ".:position" }, { path: ".:glwo" }, { path: "Bag:weight" }];
    const found = lines({ "main.tscn": scene(tracks, nodes, { ext }), "actor.gd": base, "hero.gd": hero, "bag.gd": bag }, rule);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain('"glwo"');
    expect(found[0]).toContain('Did you mean "glow"?');
  });

  it("is quiet for node types the bundled API does not know and for C# scripts", () => {
    const ext = '[ext_resource type="Script" path="res://Hero.cs" id="1"]\n\n';
    const nodes = '[node name="Main" type="Node2D"]\n\n[node name="Fluid" type="FluidSolver2D" parent="."]\n\n[node name="Hero" type="Node2D" parent="."]\nscript = ExtResource("1")\n';
    const cs = "using Godot;\n\npublic partial class Hero : Node2D\n{\n\t[Export] public float Glow { get; set; }\n}\n";
    expect(lines({ "main.tscn": scene([{ path: "Fluid:viscosity" }, { path: "Hero:Glow" }], nodes, { ext }), "Hero.cs": cs, "fluid.gdextension": "[configuration]\n" }, rule)).toEqual([]);
  });

  it("checks the root type of an instanced scene, and only value and bezier tracks", () => {
    const enemy = '[gd_scene format=3]\n\n[node name="Enemy" type="Sprite2D"]\n';
    const ext = '[ext_resource type="PackedScene" path="res://enemy.tscn" id="1"]\n\n';
    const nodes = `${NODES}\n[node name="Enemy" parent="." instance=ExtResource("1")]\n\n[node name="Skel" type="Skeleton3D" parent="."]\n`;
    const tracks: Track[] = [{ path: "Enemy:frame" }, { path: "Enemy:fram" }, { path: "Skel:Hips", type: "position_3d" }, { path: "Skel:Hips", type: "rotation_3d" }, { path: "Body/Sprite:smile", type: "blend_shape" }];
    const found = lines({ "main.tscn": scene(tracks, nodes, { ext }), "enemy.tscn": enemy }, rule);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain('"fram"');
  });
});
