import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { RenameError, renameInProject } from "../src/rename/rename.js";
import { formatUidSync, syncUids } from "../src/uid/sync.js";
import { commitAll } from "./git-helpers.js";
import { makeProject } from "./helpers.js";

const PROJECT = '; Engine configuration file.\nconfig_version=5\n\n[application]\n\nconfig/name="R"\nconfig/features=PackedStringArray("4.7", "Forward Plus")\n';
const read = (root: string, file: string) => readFileSync(join(root, file), "utf8");
const has = (root: string, file: string) => existsSync(join(root, file));
const git = (root: string, ...args: string[]) => execFileSync("git", ["-C", root, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], { stdio: "ignore" });
const checks = (plan: { skipped: { file: string; line: number }[] }) => plan.skipped.map((u) => `${u.file}:${u.line}`);

describe("uid sync: a staged git mv counts after the moved file is edited", () => {
  const PLAYER = "extends CharacterBody2D\n\n@export var speed := 200.0\n\nfunc _physics_process(_d: float) -> void:\n\tmove_and_slide()\n";
  const MAIN = (path: string) => `[gd_scene load_steps=2 format=3 uid="uid://bmain0scene1"]\n\n[ext_resource type="Script" uid="uid://cplayer0abc1" path="${path}" id="1_p"]\n\n[node name="Main" type="Node2D"]\n\n[node name="Player" type="CharacterBody2D" parent="."]\nscript = ExtResource("1_p")\n`;

  it("pairs the .uid by the rename in the index, and rewrites the path", () => {
    const root = makeProject({ "project.godot": PROJECT, "scripts/player.gd": PLAYER, "scripts/player.gd.uid": "uid://cplayer0abc1\n", "scenes/main.tscn": MAIN("res://scripts/player.gd") });
    commitAll(root);
    mkdirSync(join(root, "actors"));
    git(root, "mv", "scripts/player.gd", "actors/player.gd");
    // Rewritten well below git's 50% similarity: against the working tree this is a delete and an add.
    writeFileSync(join(root, "actors/player.gd"), 'extends CharacterBody2D\n\n@export var jump := -420.0\nvar coyote := 0.0\n\nfunc _process(delta: float) -> void:\n\tcoyote -= delta\n\tvar dir := Input.get_axis("left", "right")\n\tvelocity.x = dir * 300.0\n\tif Input.is_action_just_pressed("jump") and coyote > 0:\n\t\tvelocity.y = jump\n');
    const plan = syncUids(root, { write: true });
    expect(plan.byHand).toEqual([]);
    expect(plan.unowned).toEqual([]);
    expect(plan.moves.map((m) => [m.from, m.to, m.how])).toEqual([["res://scripts/player.gd.uid", "res://actors/player.gd.uid", "git rename"]]);
    expect(plan.paths.map((p) => `${p.file}:${p.line} ${p.to}`)).toEqual(["res://scenes/main.tscn:3 res://actors/player.gd"]);
    expect(read(root, "actors/player.gd.uid")).toBe("uid://cplayer0abc1\n");
    expect(read(root, "scenes/main.tscn")).toContain('uid="uid://cplayer0abc1" path="res://actors/player.gd"');
  });

  it("lets a rename in the working tree win over the one in the index", () => {
    const root = makeProject({ "project.godot": PROJECT, "scripts/player.gd": PLAYER, "scripts/player.gd.uid": "uid://cplayer0abc1\n", "scenes/main.tscn": MAIN("res://scripts/player.gd") });
    commitAll(root);
    mkdirSync(join(root, "actors"));
    git(root, "mv", "scripts/player.gd", "actors/player.gd");
    mkdirSync(join(root, "heroes"));
    renameSync(join(root, "actors/player.gd"), join(root, "heroes/player.gd"));
    git(root, "add", "-A", "heroes");
    const plan = syncUids(root);
    expect(plan.moves.map((m) => [m.to, m.how])).toEqual([["res://heroes/player.gd.uid", "git rename"]]);
  });
});

describe("uid sync: content alone does not give a deleted script's uid to a new script with its own .uid", () => {
  // Godot's default Node2D script template: every new script made from it is byte-identical.
  const TEMPLATE = "extends Node2D\n\n\n# Called when the node enters the scene tree for the first time.\nfunc _ready() -> void:\n\tpass # Replace with function body.\n\n\n# Called every frame. 'delta' is the elapsed time since the previous frame.\nfunc _process(delta: float) -> void:\n\tpass\n";
  const LEVEL = '[gd_scene load_steps=2 format=3 uid="uid://blevel0aaa1"]\n\n[ext_resource type="Script" uid="uid://cenemy0abc12" path="res://scripts/enemy.gd" id="1_a"]\n\n[node name="Level" type="Node2D"]\nscript = ExtResource("1_a")\n';
  function project(): string {
    const root = makeProject({ "project.godot": PROJECT, "scripts/enemy.gd": TEMPLATE, "scripts/enemy.gd.uid": "uid://cenemy0abc12\n", "scenes/level.tscn": LEVEL });
    commitAll(root);
    return root;
  }
  const add = (root: string, file: string, text: string) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  };

  it("asks a person, and moves and rewrites nothing", () => {
    const root = project();
    rmSync(join(root, "scripts/enemy.gd"));
    add(root, "pickups/coin.gd", TEMPLATE);
    add(root, "pickups/coin.gd.uid", "uid://ccoin0xyz987\n");
    const plan = syncUids(root, { write: true });
    expect(plan.moves).toEqual([]);
    expect(plan.paths).toEqual([]);
    expect(plan.byHand).toEqual([expect.objectContaining({ file: "res://scripts/enemy.gd.uid", candidates: ["res://pickups/coin.gd"] })]);
    expect(plan.byHand[0]?.why).toContain("has the content res://scripts/enemy.gd had at the last commit, but has a .uid of its own and another name");
    expect(formatUidSync(plan)).not.toContain("move res://scripts/enemy.gd.uid");
    expect(read(root, "pickups/coin.gd.uid")).toBe("uid://ccoin0xyz987\n");
    expect(read(root, "scenes/level.tscn")).toBe(LEVEL);
    expect(has(root, "scripts/enemy.gd.uid")).toBe(true);
  });

  it("still pairs by content a moved file the editor gave a new .uid when the name is the same, and one with no .uid of its own", () => {
    const same = project();
    rmSync(join(same, "scripts/enemy.gd"));
    add(same, "actors/enemy.gd", TEMPLATE);
    add(same, "actors/enemy.gd.uid", "uid://cnewneweditr1\n");
    expect(syncUids(same).moves.map((m) => [m.to, m.how, m.replaces])).toEqual([["res://actors/enemy.gd.uid", "same content", "uid://cnewneweditr1"]]);

    const bare = project();
    rmSync(join(bare, "scripts/enemy.gd"));
    add(bare, "actors/foe.gd", TEMPLATE);
    expect(syncUids(bare).moves.map((m) => [m.to, m.how])).toEqual([["res://actors/foe.gd.uid", "same content"]]);
  });
});

describe("rename: a method called on a node path whose node is not known", () => {
  const SAVE = 'extends Node\n\nfunc save() -> void:\n\tvar cfg := ConfigFile.new()\n\tcfg.save("user://save.cfg")\n';
  const MENU = 'extends Control\n\nfunc _on_save_pressed() -> void:\n\t$"/root/Game/SaveSystem".save()\n\tget_node("../SaveSystem").save()\n\towner.get_node("SaveSystem").save()\n';

  it("renames it when no Node class has the member, though a non-Node Godot class does", () => {
    const root = makeProject({ "project.godot": PROJECT, "scripts/save_system.gd": SAVE, "scripts/pause_menu.gd": MENU });
    const plan = renameInProject(root, "save", "save_game", { write: true });
    expect(read(root, "scripts/pause_menu.gd")).toBe('extends Control\n\nfunc _on_save_pressed() -> void:\n\t$"/root/Game/SaveSystem".save_game()\n\tget_node("../SaveSystem").save_game()\n\towner.get_node("SaveSystem").save_game()\n');
    // ConfigFile.save is Godot's: it stays, and is listed.
    expect(read(root, "scripts/save_system.gd")).toContain('func save_game() -> void:\n\tvar cfg := ConfigFile.new()\n\tcfg.save("user://save.cfg")\n');
    expect(checks(plan)).not.toContain("res://scripts/pause_menu.gd:4");
    expect(checks(plan)).not.toContain("res://scripts/pause_menu.gd:5");
  });

  it("renames and lists it when a Node class could answer, also when the node is missing in one of the scenes", () => {
    const door = "class_name Door\nextends Node3D\n\nfunc open() -> void:\n\tpass\n";
    const level = "extends Node3D\n\nfunc _ready() -> void:\n\t$Exit/Door.open()\n\t$Exit/Door.play()\n";
    const scene = (exit: boolean) =>
      `[gd_scene load_steps=3 format=3]\n\n[ext_resource type="Script" path="res://level.gd" id="1"]\n[ext_resource type="Script" path="res://door.gd" id="2"]\n\n[node name="Level" type="Node3D"]\nscript = ExtResource("1")\n${exit ? '\n[node name="Exit" type="Node3D" parent="."]\n\n[node name="Door" type="Node3D" parent="Exit"]\nscript = ExtResource("2")\n' : ""}`;
    const root = makeProject({ "project.godot": PROJECT, "door.gd": door, "level.gd": level, "level.tscn": scene(true), "level2.tscn": scene(false) });
    renameInProject(root, "open", "unlock", { write: true });
    expect(read(root, "level.gd")).toContain("\t$Exit/Door.unlock()\n");
    const play = makeProject({ "project.godot": PROJECT, "door.gd": door.replace("open", "play"), "level.gd": level, "level.tscn": scene(true).replace('[node name="Door" type="Node3D" parent="Exit"]\nscript = ExtResource("2")', '[node name="Door" type="Node3D" parent="Exit"]'), "level2.tscn": scene(false) });
    const plan = renameInProject(play, "play", "start", { write: true });
    // An unknown node could be an AnimationPlayer: renamed, and listed to check.
    expect(read(play, "level.gd")).toContain("\t$Exit/Door.start()\n");
    expect(checks(plan)).toContain("res://level.gd:5");
  });
});

describe("rename of a node: a %unique name another node of the scene has", () => {
  const HUD = '[gd_scene load_steps=2 format=3 uid="uid://bhud7"]\n\n[ext_resource type="Script" path="res://hud.gd" id="1_h"]\n\n[node name="Hud" type="Control"]\nscript = ExtResource("1_h")\n\n[node name="Top" type="HBoxContainer" parent="."]\n\n[node name="Score" type="Label" parent="Top"]\nunique_name_in_owner = true\n\n[node name="Bottom" type="HBoxContainer" parent="."]\n\n[node name="Lives" type="Label" parent="Bottom"]\nunique_name_in_owner = true\n';
  const SCRIPT = "extends Control\n\nfunc set_lives(n: int) -> void:\n\t%Lives.text = str(n)\n";

  it("is refused, naming both nodes, and nothing is written", () => {
    const root = makeProject({ "project.godot": PROJECT, "hud.tscn": HUD, "hud.gd": SCRIPT });
    expect(() => renameInProject(root, "Lives", "Score", { write: true })).toThrow(RenameError);
    expect(() => renameInProject(root, "Lives", "Score")).toThrow("res://hud.tscn: Top/Score already has the %unique name Score, so Bottom/Lives cannot take it");
    expect(read(root, "hud.tscn")).toBe(HUD);
    expect(read(root, "hud.gd")).toBe(SCRIPT);
  });

  it("is refused for a unique node of the scene an inherited scene starts from", () => {
    const root = makeProject({
      "project.godot": PROJECT,
      "hud.tscn": HUD,
      "hud.gd": SCRIPT,
      "hud_big.tscn": '[gd_scene load_steps=2 format=3]\n\n[ext_resource type="PackedScene" uid="uid://bhud7" path="res://hud.tscn" id="1"]\n\n[node name="HudBig" instance=ExtResource("1")]\n\n[node name="Coins" type="Label" parent="Top"]\nunique_name_in_owner = true\n',
    });
    expect(() => renameInProject(root, "Coins", "Lives")).toThrow("res://hud_big.tscn: Bottom/Lives already has the %unique name Lives, so Top/Coins cannot take it");
  });

  it("is allowed when the other node is not unique, or is unique inside an instanced scene", () => {
    const plain = makeProject({ "project.godot": PROJECT, "hud.tscn": HUD.replace('parent="Top"]\nunique_name_in_owner = true\n', 'parent="Top"]\n'), "hud.gd": SCRIPT });
    renameInProject(plain, "Lives", "Score", { write: true });
    expect(read(plain, "hud.gd")).toContain("%Score.text");
    const nested = makeProject({
      "project.godot": PROJECT,
      "label.tscn": '[gd_scene format=3 uid="uid://blabel1"]\n\n[node name="Box" type="HBoxContainer"]\n\n[node name="Score" type="Label" parent="."]\nunique_name_in_owner = true\n',
      "hud.tscn": '[gd_scene load_steps=3 format=3]\n\n[ext_resource type="Script" path="res://hud.gd" id="1_h"]\n[ext_resource type="PackedScene" uid="uid://blabel1" path="res://label.tscn" id="2"]\n\n[node name="Hud" type="Control"]\nscript = ExtResource("1_h")\n\n[node name="Top" parent="." instance=ExtResource("2")]\n\n[node name="Lives" type="Label" parent="."]\nunique_name_in_owner = true\n',
      "hud.gd": SCRIPT,
    });
    renameInProject(nested, "Lives", "Score", { write: true });
    expect(read(nested, "hud.gd")).toContain("%Score.text");
  });
});

describe("rename: Callable(obj, \"m\"), Signal(obj, \"s\") and tween_property(obj, \"p\") name a member of obj", () => {
  const JUKEBOX = 'extends Node\n\n@onready var anim: AnimationPlayer = $AnimationPlayer\n@onready var timer: Timer = $Timer\n@onready var other = $Other\n\nfunc play() -> void:\n\tpass\n\nfunc _ready() -> void:\n\tvar c := Callable(anim, "play")\n\ttimer.timeout.connect(Callable(anim, "play").bind("idle"))\n\tvar mine := Callable(self, "play")\n\tvar theirs := Callable(other, "play")\n\tcall_deferred("play")\n';
  const SCENE = '[gd_scene load_steps=2 format=3]\n\n[ext_resource type="Script" path="res://jukebox.gd" id="1_j"]\n\n[node name="Jukebox" type="Node"]\nscript = ExtResource("1_j")\n\n[node name="AnimationPlayer" type="AnimationPlayer" parent="."]\n\n[node name="Timer" type="Timer" parent="."]\n';

  it("keeps and lists a Godot class's own member, renames self's silently, and renames and lists an unknown object's", () => {
    const root = makeProject({ "project.godot": PROJECT, "jukebox.gd": JUKEBOX, "jukebox.tscn": SCENE });
    const plan = renameInProject(root, "play", "perform", { write: true });
    const text = read(root, "jukebox.gd");
    expect(text).toContain('\tvar c := Callable(anim, "play")\n\ttimer.timeout.connect(Callable(anim, "play").bind("idle"))\n');
    expect(text).toContain('\tvar mine := Callable(self, "perform")\n\tvar theirs := Callable(other, "perform")\n\tcall_deferred("perform")\n');
    expect(checks(plan)).toEqual(["res://jukebox.gd:11", "res://jukebox.gd:12", "res://jukebox.gd:14"]);
  });

  it("judges Signal(obj, ...) and tween_property(obj, ...) by obj too", () => {
    const level = 'extends Node2D\n\nsignal finished\nvar progress := 0.0\n\nfunc _ready() -> void:\n\tvar follow: PathFollow2D = $Path2D/PathFollow2D\n\tvar player: AudioStreamPlayer = $Audio\n\tvar tween := create_tween()\n\ttween.tween_property(follow, "progress", 500.0, 3.0)\n\ttween.tween_property(self, "progress", 1.0, 3.0)\n\tvar a := Signal(player, "finished")\n\tvar b := Signal(self, "finished")\n';
    const scene = '[gd_scene load_steps=2 format=3]\n\n[ext_resource type="Script" path="res://level.gd" id="1_l"]\n\n[node name="Level" type="Node2D"]\nscript = ExtResource("1_l")\n\n[node name="Path2D" type="Path2D" parent="."]\n\n[node name="PathFollow2D" type="PathFollow2D" parent="Path2D"]\n\n[node name="Audio" type="AudioStreamPlayer" parent="."]\n';
    const root = makeProject({ "project.godot": PROJECT, "level.gd": level, "level.tscn": scene });
    const progress = renameInProject(root, "progress", "prog", { write: true });
    expect(read(root, "level.gd")).toContain('\ttween.tween_property(follow, "progress", 500.0, 3.0)\n\ttween.tween_property(self, "prog", 1.0, 3.0)\n');
    expect(checks(progress)).toContain("res://level.gd:10");
    expect(checks(progress)).not.toContain("res://level.gd:11");
    const finished = renameInProject(root, "finished", "done", { write: true });
    expect(read(root, "level.gd")).toContain('\tvar a := Signal(player, "finished")\n\tvar b := Signal(self, "done")\n');
    expect(checks(finished)).toContain("res://level.gd:12");
    expect(checks(finished)).not.toContain("res://level.gd:13");
  });
});
