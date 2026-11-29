import { cpSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { ProtectedPathError } from "../src/project/protect.js";
import { RenameError, renameInProject } from "../src/rename/rename.js";
import { editScene } from "../src/scene/edit.js";
import { findUsages } from "../src/usages/usages.js";
import { DEMO, makeProject, tempFolder } from "./helpers.js";

const PROJECT = 'config_version=5\n\n[application]\n\nconfig/name="R"\n';
const read = (root: string, file: string) => readFileSync(join(root, file), "utf8");
const lines = (plan: { edits: { file: string; line: number; after: string }[] }) => plan.edits.map((e) => `${e.file}:${e.line} ${e.after}`);
const checks = (plan: { skipped: { file: string; line: number }[] }) => plan.skipped.map((u) => `${u.file}:${u.line}`);
/** Every file of a project with its text, to see that nothing changed. */
function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.name === ".godot") continue;
      if (entry.isDirectory()) walk(full);
      else out[relative(root, full)] = readFileSync(full, "utf8");
    }
  };
  walk(root);
  return out;
}

describe("rename of a function or variable: Godot's members of the same name stay", () => {
  const music = "class_name Music\nextends Node\n\nfunc play() -> void:\n\tpass\n";
  const hero = [
    "extends Node",
    "",
    "@onready var anim: AnimationPlayer = $AnimationPlayer",
    "@onready var music: Music = $Music",
    "@onready var untyped = $Audio",
    "",
    "func _ready() -> void:",
    '\tanim.play("run")',
    "\t$Audio.play()",
    "\tmusic.play()",
    "\t$Music.play()",
    "\tuntyped.play()",
    "\tvar local := $AnimationPlayer as AnimationPlayer",
    "\tlocal.play()",
    "\tvar n: Node = get_node(\"Music\")",
    "\tn.play()",
    "\t(music as Music).play()",
    "",
  ].join("\n");
  const scene = '[gd_scene load_steps=3 format=3]\n\n[ext_resource type="Script" path="res://hero.gd" id="1"]\n[ext_resource type="Script" path="res://music.gd" id="2"]\n\n[node name="Hero" type="Node"]\nscript = ExtResource("1")\n\n[node name="AnimationPlayer" type="AnimationPlayer" parent="."]\n\n[node name="Audio" type="AudioStreamPlayer" parent="."]\n\n[node name="Music" type="Node" parent="."]\nscript = ExtResource("2")\n';

  it("renames music.play() and $Music.play(), keeps anim.play() and $Audio.play() and lists them (anim.play -> anim.start)", () => {
    const root = makeProject({ "project.godot": PROJECT, "music.gd": music, "hero.gd": hero, "main.tscn": scene });
    const plan = renameInProject(root, "play", "start", { write: true });
    const text = read(root, "hero.gd");
    expect(read(root, "music.gd")).toContain("func start() -> void:");
    expect(text).toContain('\tanim.play("run")\n\t$Audio.play()\n\tmusic.start()\n\t$Music.start()\n\tuntyped.play()\n');
    expect(text).toContain("\tlocal.play()\n");
    expect(text).toContain("\t(music as Music).start()\n");
    // A Node could be an AnimationPlayer: renamed, and listed to check.
    expect(text).toContain("\tn.start()\n");
    expect(checks(plan)).toEqual(["res://hero.gd:8", "res://hero.gd:9", "res://hero.gd:12", "res://hero.gd:14", "res://hero.gd:16"]);
  });

  it("keeps a call of Godot's method with no receiver in a script whose own class has it", () => {
    const player = "extends AudioStreamPlayer\n\nfunc _ready() -> void:\n\tplay()\n\tself.play()\n\tconnect(\"finished\", _done)\n\nfunc _done() -> void:\n\tpass\n";
    const root = makeProject({ "project.godot": PROJECT, "music.gd": "class_name Music\nextends Node\n\nsignal finished\n\nfunc play() -> void:\n\tfinished.emit()\n", "player.gd": player });
    const plan = renameInProject(root, "play", "start", { write: true });
    expect(read(root, "player.gd")).toBe(player);
    expect(checks(plan)).toEqual(["res://player.gd:4", "res://player.gd:5"]);
    const signal = renameInProject(root, "finished", "done", { write: true });
    expect(read(root, "music.gd")).toContain("signal done\n");
    expect(read(root, "music.gd")).toContain("\tdone.emit()\n");
    expect(read(root, "player.gd")).toContain('connect("finished", _done)');
    expect(checks(signal)).toEqual(["res://player.gd:6"]);
  });
});

describe("rename: strings change only where Godot looks the name up", () => {
  it("does not rename the key of Dictionary.get(key, default) or of another object's get(), only Object.get/set on itself", () => {
    const mover = 'extends Node\n\nvar speed := 3.0\nvar config := {"speed": 2.0}\n\nfunc _ready() -> void:\n\tspeed = config.get("speed", 1.0)\n\tprint(config["speed"])\n\tset("speed", 4.0)\n\tprint(get("speed"))\n\tprint(self.get("speed"))\n\tconfig.set("speed", 5.0)\n';
    const root = makeProject({ "project.godot": PROJECT, "mover.gd": mover });
    const plan = renameInProject(root, "speed", "velocity");
    expect(lines(plan)).toEqual([
      "res://mover.gd:3 var velocity := 3.0",
      'res://mover.gd:7 velocity = config.get("speed", 1.0)',
      'res://mover.gd:9 set("velocity", 4.0)',
      'res://mover.gd:10 print(get("velocity"))',
      'res://mover.gd:11 print(self.get("velocity"))',
    ]);
    expect(checks(plan)).toEqual(["res://mover.gd:4", "res://mover.gd:7", "res://mover.gd:8", "res://mover.gd:12"]);
  });

  it("renames an input action only in Input and InputMap calls, a group only in group calls", () => {
    const hero = 'extends CharacterBody2D\n\n@onready var anim: AnimationPlayer = $AnimationPlayer\nvar labels := {"enemies": "Foes"}\n\nfunc _physics_process(_d: float) -> void:\n\tif Input.is_action_just_pressed("jump") or Input.get_axis("left", "jump") > 0.0:\n\t\tanim.play("jump")\n\t\tprint("jump")\n\tfor e in get_tree().get_nodes_in_group("enemies"):\n\t\tprint(labels["enemies"])\n\tget_tree().call_group_flags(0, "enemies", "hide")\n\t$Anim.play("enemies")\n\tvar ev := InputEventAction.new()\n\tev.action = &"jump"\n';
    const root = makeProject({
      "project.godot": `${PROJECT}\n[input]\n\njump={\n"deadzone": 0.5,\n"events": []\n}\n`,
      "hero.gd": hero,
      "main.tscn": '[gd_scene load_steps=2 format=3]\n\n[ext_resource type="Script" path="res://hero.gd" id="1"]\n\n[node name="Hero" type="CharacterBody2D"]\nscript = ExtResource("1")\n\n[node name="AnimationPlayer" type="AnimationPlayer" parent="."]\n\n[node name="E" type="Node" parent="." groups=["enemies"]]\n',
    });
    const jump = renameInProject(root, "jump", "leap");
    expect(lines(jump).filter((l) => l.startsWith("res://hero.gd"))).toEqual(['res://hero.gd:7 if Input.is_action_just_pressed("leap") or Input.get_axis("left", "leap") > 0.0:', 'res://hero.gd:15 ev.action = &"leap"']);
    expect(checks(jump)).toEqual(["res://hero.gd:8", "res://hero.gd:9"]);
    const group = renameInProject(root, "enemies", "foes");
    expect(lines(group)).toEqual([
      'res://hero.gd:10 for e in get_tree().get_nodes_in_group("foes"):',
      'res://hero.gd:12 get_tree().call_group_flags(0, "foes", "hide")',
      'res://main.tscn:10 [node name="E" type="Node" parent="." groups=["foes"]]',
    ]);
    expect(checks(group)).toEqual(["res://hero.gd:4", "res://hero.gd:11", "res://hero.gd:13"]);
  });

  it("renames a node named after its class only in node lookups, not in is_class() or ClassDB.instantiate()", () => {
    const main = '\nextends Node\n\n@onready var body: CharacterBody2D = $CharacterBody2D\n\nfunc check(other: Node) -> void:\n\tif other.is_class("CharacterBody2D"):\n\t\tprint("yes")\n\tvar made = ClassDB.instantiate("CharacterBody2D")\n\tprint(made, get_node("CharacterBody2D"), get_node("Main/CharacterBody2D"), ^"CharacterBody2D")\n'.slice(1);
    const root = makeProject({
      "project.godot": PROJECT,
      "main.gd": main,
      "main.tscn": '[gd_scene load_steps=2 format=3]\n\n[ext_resource type="Script" path="res://main.gd" id="1"]\n\n[node name="Main" type="Node"]\nscript = ExtResource("1")\n\n[node name="CharacterBody2D" type="CharacterBody2D" parent="."]\n',
    });
    const plan = renameInProject(root, "CharacterBody2D", "Player");
    expect(lines(plan).filter((l) => l.startsWith("res://main.gd"))).toEqual(["res://main.gd:3 @onready var body: CharacterBody2D = $Player", 'res://main.gd:9 print(made, get_node("Player"), get_node("Main/Player"), ^"Player")']);
    expect(checks(plan)).toEqual(["res://main.gd:6", "res://main.gd:8"]);
  });
});

describe("rename of a node", () => {
  it("renames $Name.member, %Name.member and get_node(\"%Name\"), and usages finds the string forms", () => {
    const root = makeProject({
      "project.godot": PROJECT,
      "t.gd": 'extends Node2D\n\nfunc _ready() -> void:\n\t$Sprite.play()\n\t%Sprite.show()\n\t$Player/Sprite.hide()\n\tvar s = $Sprite\n\tprint(s, 10 %Sprite, "$Sprite")\n\t$"Player/Sprite".hide()\n',
      "u.gd": 'extends Node2D\n\nfunc _ready() -> void:\n\tget_node("%Sprite").show()\n\tget_node("Player/%Sprite").show()\n\tget_node("A/Sprite/B").show()\n',
      "main.tscn": '[gd_scene load_steps=3 format=3]\n\n[ext_resource type="Script" path="res://t.gd" id="1"]\n[ext_resource type="Script" path="res://u.gd" id="2"]\n\n[node name="Main" type="Node2D"]\nscript = ExtResource("1")\n\n[node name="Sprite" type="AnimatedSprite2D" parent="."]\nunique_name_in_owner = true\n\n[node name="Player" type="Node2D" parent="."]\nscript = ExtResource("2")\n\n[node name="Sprite" type="Sprite2D" parent="Player"]\n',
    });
    expect(findUsages(root, "Sprite").usages.filter((u) => u.file === "res://u.gd").map((u) => `${u.line} ${u.kind}`)).toEqual(["4 string", "5 string", "6 string"]);
    const plan = renameInProject(root, "Sprite", "Body", { write: true });
    expect(read(root, "t.gd")).toBe('extends Node2D\n\nfunc _ready() -> void:\n\t$Body.play()\n\t%Body.show()\n\t$Player/Body.hide()\n\tvar s = $Body\n\tprint(s, 10 %Sprite, "$Sprite")\n\t$"Player/Body".hide()\n');
    expect(read(root, "u.gd")).toBe('extends Node2D\n\nfunc _ready() -> void:\n\tget_node("%Body").show()\n\tget_node("Player/%Body").show()\n\tget_node("A/Body/B").show()\n');
    // `10 %Sprite` is the modulo of a variable called Sprite, not a node: left, and listed.
    expect(checks(plan)).toEqual(["res://t.gd:8"]);
  });

  it("is refused when a sibling already has the new name, also one the parent gets from an instanced or inheriting scene", () => {
    const root = makeProject({ "project.godot": PROJECT, "main.tscn": '[gd_scene format=3]\n\n[node name="Main" type="Node2D"]\n\n[node name="Sprite" type="Sprite2D" parent="."]\n\n[node name="Body" type="Node2D" parent="."]\n' });
    expect(() => renameInProject(root, "Sprite", "Body", { write: true })).toThrow(new RenameError("res://main.tscn: . already has a child called Body, so Sprite cannot take that name; pick another name"));
    expect(read(root, "main.tscn")).toContain('[node name="Sprite"');
    const enemy = '[gd_scene format=3]\n\n[node name="Enemy" type="Node2D"]\n\n[node name="Sprite" type="Sprite2D" parent="."]\n\n[node name="Arm" type="Node2D" parent="Sprite"]\n';
    const inherited = makeProject({
      "project.godot": PROJECT,
      "enemy.tscn": enemy,
      "inh.tscn": '[gd_scene load_steps=2 format=3]\n\n[ext_resource type="PackedScene" path="res://enemy.tscn" id="1"]\n\n[node name="Enemy" instance=ExtResource("1")]\n\n[node name="Hat" type="Node2D" parent="Sprite"]\n',
      "level.tscn": '[gd_scene load_steps=2 format=3]\n\n[ext_resource type="PackedScene" path="res://enemy.tscn" id="1"]\n\n[node name="Level" type="Node"]\n\n[node name="Foe" parent="." instance=ExtResource("1")]\n\n[node name="Leg" type="Node2D" parent="Foe/Sprite"]\n',
    });
    expect(() => renameInProject(inherited, "Arm", "Hat")).toThrow("res://inh.tscn: Sprite already has a child called Hat, so Sprite/Arm cannot take that name");
    expect(() => renameInProject(inherited, "Arm", "Leg")).toThrow("res://level.tscn: Foe/Sprite already has a child called Leg, so Foe/Sprite/Arm cannot take that name");
    expect(() => renameInProject(inherited, "Hat", "Arm")).toThrow("res://inh.tscn: Sprite already has a child called Arm (from the scene it instances)");
    expect(renameInProject(inherited, "Arm", "Hand").edits.map((e) => e.after)).toEqual(['[node name="Hand" type="Node2D" parent="Sprite"]']);
  });
});

describe("rename of a file: relative paths in GDScript", () => {
  const files = () => ({
    "project.godot": PROJECT,
    "player.gd": "extends Node\n",
    "base.gd": "extends Node\n\n@export var damage := 1\n",
    "levels/x.gd": 'extends "../base.gd"\n\nconst P = preload("../player.gd")\nconst L2 = preload("l2.tscn")\nvar later = load("levels/l2.tscn")\n# preload("l2.tscn") in a comment\n',
    "levels/l2.tscn": '[gd_scene format=3]\n\n[node name="L2" type="Node"]\n',
    "levels/l.tscn": '[gd_scene load_steps=2 format=3]\n\n[ext_resource type="Script" path="res://levels/x.gd" id="1"]\n\n[node name="L" type="Node"]\nscript = ExtResource("1")\n',
  });

  it("rewrites the preload() and extends paths of a script that moves, and load() paths start from res://", () => {
    const root = makeProject(files());
    renameInProject(root, "res://levels/x.gd", "res://x.gd", { write: true });
    expect(read(root, "x.gd")).toBe('extends "base.gd"\n\nconst P = preload("player.gd")\nconst L2 = preload("levels/l2.tscn")\nvar later = load("levels/l2.tscn")\n# preload("l2.tscn") in a comment\n');
    expect(read(root, "levels/l.tscn")).toContain('path="res://x.gd"');
  });

  it("rewrites relative preload(), load() and extends paths that name a file that moves, and usages lists them", () => {
    const root = makeProject(files());
    expect(findUsages(root, "res://levels/l2.tscn").usages.map((u) => `${u.file}:${u.line}`)).toEqual(["res://levels/x.gd:4", "res://levels/x.gd:5"]);
    expect(findUsages(root, "res://base.gd").usages.map((u) => `${u.file}:${u.line}`)).toEqual(["res://levels/x.gd:1"]);
    const plan = renameInProject(root, "res://levels/l2.tscn", "res://l2.tscn", { write: true });
    expect(plan.skipped).toEqual([]);
    expect(read(root, "levels/x.gd")).toContain('const L2 = preload("../l2.tscn")\nvar later = load("l2.tscn")\n# preload("l2.tscn") in a comment');
    renameInProject(root, "res://base.gd", "res://lib/base.gd", { write: true });
    renameInProject(root, "res://player.gd", "res://actors/player.gd", { write: true });
    expect(read(root, "levels/x.gd").split("\n").slice(0, 3)).toEqual(['extends "../lib/base.gd"', "", 'const P = preload("../actors/player.gd")']);
  });
});

describe("rename of an exported variable", () => {
  it("renames the values saved for a script that extends by a relative path (extends \"base.gd\")", () => {
    const root = makeProject({
      "project.godot": PROJECT,
      "base.gd": "extends Node\n\n@export var damage := 1\n",
      "sub.gd": 'extends "res://base.gd"\n',
      "sub2.gd": 'extends "base.gd"\n',
      "main.tscn": '[gd_scene load_steps=3 format=3]\n\n[ext_resource type="Script" path="res://sub.gd" id="1"]\n[ext_resource type="Script" path="res://sub2.gd" id="2"]\n\n[node name="Main" type="Node"]\n\n[node name="A" type="Node" parent="."]\nscript = ExtResource("1")\ndamage = 5\n\n[node name="B" type="Node" parent="."]\nscript = ExtResource("2")\ndamage = 7\n',
    });
    renameInProject(root, "damage", "power", { write: true });
    expect(read(root, "main.tscn")).toContain("power = 5\n");
    expect(read(root, "main.tscn")).toContain("power = 7\n");
  });

  it("scene set finds a node export through a relative extends", () => {
    const root = makeProject({
      "project.godot": PROJECT,
      "aim.gd": "extends Node2D\n\n@export var target: Node2D\n",
      "turret.gd": 'extends "aim.gd"\n',
      "main.tscn": '[gd_scene load_steps=2 format=3]\n\n[ext_resource type="Script" path="res://turret.gd" id="1"]\n\n[node name="Main" type="Node2D"]\n\n[node name="Turret" type="Node2D" parent="."]\nscript = ExtResource("1")\n\n[node name="A" type="Node2D" parent="."]\n',
      "follow.gd": 'extends Node2D\n\n@export var turret: Turret\n',
      "named.gd": 'class_name Turret\nextends "aim.gd"\n',
      "f.tscn": '[gd_scene load_steps=2 format=3]\n\n[ext_resource type="Script" path="res://follow.gd" id="1"]\n\n[node name="F" type="Node2D"]\nscript = ExtResource("1")\n\n[node name="T" type="Node2D" parent="."]\n',
    });
    const plan = editScene(join(root, "f.tscn"), { op: "set", node: ".", property: "turret", value: "T" });
    expect(plan.hunks.flatMap((h) => h.added)).toContain('turret = NodePath("T")');
  });
});

describe("rename --write with a protected file", () => {
  it("changes nothing when one of the files is protected, all or nothing", () => {
    const root = makeProject({
      "project.godot": PROJECT,
      "godotwright.json": '{ "protect": ["main.tscn"] }',
      "enemy.tscn": '[gd_scene format=3]\n\n[node name="Enemy" type="Node2D"]\n\n[node name="Sprite" type="Sprite2D" parent="."]\n',
      "main.tscn": '[gd_scene load_steps=2 format=3]\n\n[ext_resource type="PackedScene" path="res://enemy.tscn" id="1"]\n\n[node name="Main" type="Node2D"]\n\n[node name="Enemy" parent="." instance=ExtResource("1")]\n\n[connection signal="visibility_changed" from="Enemy/Sprite" to="." method="queue_free"]\n',
    });
    const before = snapshot(root);
    expect(() => renameInProject(root, "Sprite", "Body", { write: true })).toThrow(ProtectedPathError);
    expect(snapshot(root)).toEqual(before);
    expect(() => renameInProject(root, "res://enemy.tscn", "res://foe.tscn", { write: true })).toThrow(ProtectedPathError);
    expect(snapshot(root)).toEqual(before);
    expect(existsSync(join(root, "foe.tscn"))).toBe(false);
  });
});

describe("scene set of an Array of nodes", () => {
  it("empties the array for null and [], and keeps its node_paths entry so Godot keeps the typed Array", () => {
    const root = makeProject({
      "project.godot": PROJECT,
      "turret.gd": "extends Node2D\n\n@export var targets: Array[Node2D] = []\n@export var target: Node2D\n",
      "main.tscn": '[gd_scene load_steps=2 format=3]\n\n[ext_resource type="Script" path="res://turret.gd" id="1"]\n\n[node name="Main" type="Node2D"]\n\n[node name="Turret" type="Node2D" parent="."]\nscript = ExtResource("1")\n\n[node name="A" type="Node2D" parent="."]\n',
    });
    const scene = join(root, "main.tscn");
    for (const value of ["null", "[]", " [ ] "]) {
      const plan = editScene(scene, { op: "set", node: "Turret", property: "targets", value });
      expect(plan.hunks.flatMap((h) => h.added)).toContain("targets = []");
      expect(plan.warnings).toEqual([]);
    }
    editScene(scene, { op: "set", node: "Turret", property: "targets", value: "../A" }, { write: true });
    editScene(scene, { op: "set", node: "Turret", property: "targets", value: "null" }, { write: true });
    expect(read(root, "main.tscn")).toContain('[node name="Turret" type="Node2D" parent="." node_paths=PackedStringArray("targets")]\nscript = ExtResource("1")\ntargets = []\n');
  });
});

describe("the demo project", () => {
  it("still renames take_damage on (body as Player) and keeps everything else", () => {
    const root = tempFolder("gw-rfix-edit-");
    cpSync(DEMO, root, { recursive: true });
    const plan = renameInProject(root, "take_damage", "apply_damage");
    expect(lines(plan)).toEqual(["res://scripts/player.gd:43 func apply_damage(", "res://scripts/enemy.gd:18 (body as Player).apply_damage(damage)"]);
    expect(plan.skipped).toEqual([]);
  });
});
