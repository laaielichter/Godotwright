import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseProjectSettings } from "../src/godot/project-settings.js";
import { parseResourceText } from "../src/godot/scene.js";
import { readJournal, undoJournal } from "../src/journal/journal.js";
import { createServer } from "../src/mcp/server.js";
import { mergeText } from "../src/merge/merge.js";
import { formatMergeReport, installMergeDriver, mergeProject } from "../src/merge/project.js";
import { ProtectedPathError } from "../src/project/protect.js";
import { renameInProject } from "../src/rename/rename.js";
import { reviewProject } from "../src/review/review.js";
import { editScene } from "../src/scene/edit.js";
import { findUsages } from "../src/usages/usages.js";
import { commitAll } from "./git-helpers.js";
import { DEMO, makeProject, tempFolder } from "./helpers.js";

/** A copy of the demo project, with extra files. */
function demo(extra: Record<string, string> = {}): string {
  const root = tempFolder("gw-edit-fixes-");
  cpSync(DEMO, root, { recursive: true });
  for (const [file, text] of Object.entries(extra)) writeFileSync(join(root, file), text);
  return root;
}
const read = (root: string, file: string) => readFileSync(join(root, file), "utf8");
const errors = (root: string) => reviewProject(root).categories.reduce((n, c) => n + c.errors, 0);

const git = (root: string, ...args: string[]) =>
  execFileSync("git", ["-C", root, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], { stdio: ["ignore", "pipe", "pipe"] }).toString("utf8");

describe("merge: what Godot makes itself on save is not a conflict", () => {
  const BASE = `[gd_scene load_steps=2 format=3 uid="uid://m"]

[ext_resource type="Script" path="res://main.gd" id="1_a"]

[node name="Main" type="Node2D"]
script = ExtResource("1_a")
`;

  it("recounts load_steps when both sides added resources, without a conflict", () => {
    const ours = BASE.replace("load_steps=2", "load_steps=3").replace('[node name="Main"', '[sub_resource type="CircleShape2D" id="CircleShape2D_a"]\nradius = 4.0\n\n[node name="Main"') + '\n[node name="Area" type="Area2D" parent="."]\n\n[node name="Shape" type="CollisionShape2D" parent="Area"]\nshape = SubResource("CircleShape2D_a")\n';
    const theirs = BASE.replace("load_steps=2", "load_steps=4").replace('[node name="Main"', '[sub_resource type="RectangleShape2D" id="RectangleShape2D_a"]\n\n[sub_resource type="RectangleShape2D" id="RectangleShape2D_b"]\n\n[node name="Main"') + '\n[node name="Wall" type="CollisionShape2D" parent="."]\nshape = SubResource("RectangleShape2D_a")\n\n[node name="Wall2" type="CollisionShape2D" parent="."]\nshape = SubResource("RectangleShape2D_b")\n';
    const merged = mergeText(BASE, ours, theirs, "scene");
    expect(merged.conflicts).toEqual([]);
    expect(merged.text.split("\n")[0]).toBe('[gd_scene load_steps=5 format=3 uid="uid://m"]');
    expect(parseResourceText(merged.text).nodes.map((n) => n.path).sort()).toEqual([".", "Area", "Area/Shape", "Wall", "Wall2"]);
    // A real difference in the header is still one.
    const a = BASE.replace('uid="uid://m"', 'uid="uid://a"');
    const b = BASE.replace('uid="uid://m"', 'uid="uid://b"');
    expect(mergeText(BASE, a, b, "scene").conflicts.map((c) => c.what)).toEqual(["uid (in the header)"]);
  });

  it("takes our Godot 4.6 unique_id values when both sides saved the scene and each got new ones", () => {
    const base = '[gd_scene format=3 uid="uid://t"]\n\n[node name="Main" type="Node2D"]\n\n[node name="Timer" type="Timer" parent="."]\n';
    const ours = '[gd_scene format=3 uid="uid://t"]\n\n[node name="Main" type="Node2D" unique_id=1804289383]\n\n[node name="Timer" type="Timer" parent="." unique_id=846930886]\nwait_time = 3.0\n';
    const theirs =
      '[gd_scene format=3 uid="uid://t"]\n\n[node name="Main" type="Node2D" unique_id=1681692777]\n\n[node name="Timer" type="Timer" parent="." unique_id=1714636915]\nautostart = true\n\n' +
      '[node name="Label" type="Label" parent="Timer" parent_id_path=PackedInt32Array(1714636915) unique_id=846930886]\n\n' +
      '[connection signal="timeout" from="Timer" to="." method="_on_timeout" from_uid_path=PackedInt32Array(1714636915)]\n';
    const merged = mergeText(base, ours, theirs, "scene");
    expect(merged.conflicts).toEqual([]);
    expect(merged.text).toContain('[node name="Main" type="Node2D" unique_id=1804289383]');
    expect(merged.text).toContain('[node name="Timer" type="Timer" parent="." unique_id=846930886]\nwait_time = 3.0\nautostart = true');
    // Their new node keeps pointing at its parent by id, and does not take the id of one of ours.
    expect(merged.text).toMatch(/\[node name="Label" type="Label" parent="Timer" parent_id_path=PackedInt32Array\(846930886\) unique_id=(\d+)\]/);
    expect(merged.text).toContain("from_uid_path=PackedInt32Array(846930886)");
    const ids = [...merged.text.matchAll(/unique_id=(\d+)/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(3);
    expect(merged.repaired.join("\n")).toMatch(/node Timer\/Label: unique_id 846930886 is another node's on our side/);
  });
});

describe("merge: writes go through the journal and respect protected paths", () => {
  const SCENE = '[gd_scene format=3]\n\n[node name="Main" type="Node2D"]\n\n[node name="SpawnTimer" type="Timer" parent="."]\nwait_time = 2.0\n';
  function conflicted(): string {
    const root = makeProject({ "project.godot": 'config_version=5\n\n[application]\n\nconfig/name="T"\n', "main.tscn": SCENE });
    commitAll(root);
    git(root, "checkout", "-q", "-b", "other");
    writeFileSync(join(root, "main.tscn"), SCENE.replace("wait_time = 2.0", "wait_time = 3.0\nautostart = true"));
    git(root, "commit", "-q", "-am", "theirs");
    git(root, "checkout", "-q", "main");
    writeFileSync(join(root, "main.tscn"), `${SCENE}\n[node name="Label" type="Label" parent="."]\n`);
    git(root, "commit", "-q", "-am", "ours");
    expect(() => git(root, "merge", "other")).toThrow();
    return root;
  }

  it("refuses to write a protected file and leaves it as git left it", () => {
    const root = conflicted();
    writeFileSync(join(root, "godotwright.json"), JSON.stringify({ protect: ["main.tscn"] }));
    const before = readFileSync(join(root, "main.tscn"), "utf8");
    expect(before).toContain("<<<<<<<");
    expect(() => mergeProject(root, { write: true })).toThrow(ProtectedPathError);
    expect(readFileSync(join(root, "main.tscn"), "utf8")).toBe(before);
    expect(readJournal(root).entries).toEqual([]);
  });

  it("keeps the conflicted file in the journal, so godot_undo puts it back", () => {
    const root = conflicted();
    const before = readFileSync(join(root, "main.tscn"), "utf8");
    const report = mergeProject(root, { write: true });
    expect(report).toMatchObject({ ok: true, journal: 1 });
    expect(formatMergeReport(report)).toContain("Written: main.tscn (journal #1: godot_undo puts back what git left).");
    const merged = readFileSync(join(root, "main.tscn"), "utf8");
    expect(merged).toContain("autostart = true");
    expect(merged).toContain('[node name="Label"');
    expect(undoJournal(root).undone.map((u) => u.entry.tool)).toEqual(["merge"]);
    expect(readFileSync(join(root, "main.tscn"), "utf8")).toBe(before);
  });

  it("does not add the merge driver to a protected .gitattributes, nor to git's config", () => {
    const root = makeProject({ "project.godot": 'config_version=5\n\n[application]\n\nconfig/name="T"\n' });
    commitAll(root);
    writeFileSync(join(root, "godotwright.json"), JSON.stringify({ protect: [".gitattributes"] }));
    expect(() => installMergeDriver(root)).toThrow(ProtectedPathError);
    expect(() => git(root, "config", "merge.godotwright.driver")).toThrow();
  });
});

describe("scene edits", () => {
  it("warns about a script that names the node on a line that also names its class (var s: Sprite2D = $Sprite2D)", () => {
    const root = demo();
    const at = /res:\/\/scripts\/player\.gd:21/;
    expect(editScene(join(root, "scenes/player.tscn"), { op: "rename_node", node: "Sprite2D", name: "Body" }).warnings.join("\n")).toMatch(at);
    expect(editScene(join(root, "scenes/player.tscn"), { op: "move_node", node: "Sprite2D", parent: "CollisionShape2D" }).warnings.join("\n")).toMatch(at);
    expect(editScene(join(root, "scenes/player.tscn"), { op: "remove_node", node: "Sprite2D" }).warnings.join("\n")).toMatch(at);
  });

  it("refuses a new node whose name a child of the instanced scene already has", () => {
    const root = demo();
    expect(() => editScene(join(root, "scenes/main.tscn"), { op: "add_node", parent: "Player", name: "CollisionShape2D", type: "CollisionShape2D" })).toThrow(/Player already has a child called CollisionShape2D \(from the scene it instances\)/);
    expect(() => editScene(join(root, "scenes/main.tscn"), { op: "add_nodes", nodes: [{ parent: "Player", name: "Sprite2D", type: "Sprite2D" }] })).toThrow(/from the scene it instances/);
    editScene(join(root, "scenes/boss.tscn"), { op: "create_scene", instance: "res://scenes/enemy.tscn", name: "Boss" }, { write: true });
    expect(() => editScene(join(root, "scenes/boss.tscn"), { op: "add_node", parent: ".", name: "Sprite2D", type: "Sprite2D" })).toThrow(/\. already has a child called Sprite2D \(from the scene it instances\)/);
    expect(editScene(join(root, "scenes/main.tscn"), { op: "add_node", parent: "Player", name: "Hat", type: "Sprite2D" }).summary).toBe("add Hat (Sprite2D) under Player");
  });

  const UI = `[gd_scene format=3]

[node name="UI" type="Control"]

[node name="Left" type="VBoxContainer" parent="."]

[node name="ScoreLabel" type="Label" parent="Left"]
unique_name_in_owner = true

[node name="Right" type="VBoxContainer" parent="."]

[node name="LivesLabel" type="Label" parent="Right"]
unique_name_in_owner = true
`;

  it("never leaves two nodes with one %unique name", () => {
    const root = makeProject({ "project.godot": "config_version=5\n", "ui.tscn": UI });
    const copy = editScene(join(root, "ui.tscn"), { op: "duplicate_node", node: "Left/ScoreLabel", name: "ScoreLabel", parent: "Right" }, { write: true });
    expect(copy.warnings.join("\n")).toMatch(/%ScoreLabel stays the unique name of the original/);
    expect(read(root, "ui.tscn").match(/unique_name_in_owner = true/g)).toHaveLength(2);
    expect(read(root, "ui.tscn")).toMatch(/\[node name="ScoreLabel" type="Label" parent="Right"\]\n(?!unique_name_in_owner)/);
    // Another name keeps the flag: it is a unique name of its own.
    editScene(join(root, "ui.tscn"), { op: "duplicate_node", node: "Left/ScoreLabel", name: "BestLabel" }, { write: true });
    expect(read(root, "ui.tscn")).toMatch(/\[node name="BestLabel" type="Label" parent="Left"\]\nunique_name_in_owner = true/);
    expect(() => editScene(join(root, "ui.tscn"), { op: "rename_node", node: "Right/LivesLabel", name: "BestLabel" })).toThrow(/%BestLabel is already the unique name of Left\/BestLabel/);
    expect(() => editScene(join(root, "ui.tscn"), { op: "set", node: "Right/ScoreLabel", property: "unique_name_in_owner", value: "true" })).toThrow(/%ScoreLabel is already the unique name of Left\/ScoreLabel/);
    // A node without the flag may take the name.
    expect(editScene(join(root, "ui.tscn"), { op: "rename_node", node: "Right", name: "ScoreLabel" }).summary).toBe("rename Right to ScoreLabel");
  });

  const VIEWPORT = `[gd_scene load_steps=2 format=3]

[sub_resource type="ViewportTexture" id="ViewportTexture_m1"]
viewport_path = NodePath("Minimap")

[node name="Main" type="Node2D"]

[node name="Minimap" type="SubViewport" parent="."]

[node name="Screen" type="TextureRect" parent="."]
texture = SubResource("ViewportTexture_m1")
`;

  it("rewrites a ViewportTexture's viewport_path, which is relative to the scene root, when its SubViewport moves", () => {
    const root = makeProject({ "project.godot": "config_version=5\n", "vp.tscn": VIEWPORT });
    const renamed = editScene(join(root, "vp.tscn"), { op: "rename_node", node: "Minimap", name: "Radar" });
    expect(renamed.hunks.flatMap((h) => h.added)).toContain('viewport_path = NodePath("Radar")');
    editScene(join(root, "vp.tscn"), { op: "move_node", node: "Minimap", parent: "Screen" }, { write: true });
    expect(read(root, "vp.tscn")).toContain('viewport_path = NodePath("Screen/Minimap")');
  });

  it("warns about other resources whose NodePath names the node", () => {
    const scene = VIEWPORT.replace('[sub_resource type="ViewportTexture" id="ViewportTexture_m1"]\nviewport_path = NodePath("Minimap")', '[sub_resource type="SceneReplicationConfig" id="SceneReplicationConfig_a"]\nproperties/0/path = NodePath("Minimap:size")');
    const root = makeProject({ "project.godot": "config_version=5\n", "vp.tscn": scene });
    const plan = editScene(join(root, "vp.tscn"), { op: "rename_node", node: "Minimap", name: "Radar" });
    expect(plan.warnings.join("\n")).toMatch(/the SceneReplicationConfig at line 3 has a NodePath that names "Minimap"/);
    expect(plan.hunks.flatMap((h) => h.added)).not.toContain('properties/0/path = NodePath("Radar:size")');
  });

  it("writes an exported node as a NodePath that node_paths= names in the header, so Godot assigns it", () => {
    const root = demo({ "scripts/follow.gd": "extends Node2D\n\n@export var target: Node2D\n@export var marks: Array[Node2D] = []\n@export var hero: Player\n" });
    editScene(join(root, "scenes/main.tscn"), { op: "add_nodes", nodes: [{ parent: ".", name: "Follower", type: "Node2D", script: "res://scripts/follow.gd", props: { target: "../Floor" } }] }, { write: true });
    let scene = read(root, "scenes/main.tscn");
    expect(scene).toContain('[node name="Follower" type="Node2D" parent="." node_paths=PackedStringArray("target")]');
    expect(scene).toContain('script = ExtResource("4_follow")\ntarget = NodePath("../Floor")');
    editScene(join(root, "scenes/main.tscn"), { op: "set", node: "Follower", property: "marks", value: '[NodePath("../Floor"), "../SpawnTimer"]' }, { write: true });
    editScene(join(root, "scenes/main.tscn"), { op: "set", node: "Follower", property: "hero", value: 'NodePath("../Player")' }, { write: true });
    scene = read(root, "scenes/main.tscn");
    expect(scene).toContain('node_paths=PackedStringArray("target", "marks", "hero")]');
    expect(scene).toContain('marks = [NodePath("../Floor"), NodePath("../SpawnTimer")]');
    expect(scene).toContain('hero = NodePath("../Player")');
    // A node of the wrong class, or a path that finds nothing, is said; null takes the name out of node_paths.
    expect(editScene(join(root, "scenes/main.tscn"), { op: "set", node: "Follower", property: "target", value: "../Nowhere" }).warnings.join("\n")).toMatch(/\.\.\/Nowhere from Follower is no node of res:\/\/scenes\/main\.tscn/);
    expect(editScene(join(root, "scenes/main.tscn"), { op: "set", node: "Follower", property: "marks", value: "../SpawnTimer" }).warnings.join("\n")).toMatch(/SpawnTimer is a Timer, not a Node2D/);
    editScene(join(root, "scenes/main.tscn"), { op: "set", node: "Follower", property: "target", value: "null" }, { write: true });
    expect(read(root, "scenes/main.tscn")).toContain('node_paths=PackedStringArray("marks", "hero")]');
    expect(existsSync(join(root, "scenes/main.tscn"))).toBe(true);
  });
});

describe("rename by name: what scenes and resources store", () => {
  const LEVEL = `[gd_scene load_steps=4 format=3]

[ext_resource type="PackedScene" path="res://scenes/player.tscn" id="1_p"]

[sub_resource type="Animation" id="Animation_a"]
tracks/0/type = "value"
tracks/0/path = NodePath("Guard:position")

[sub_resource type="AnimationLibrary" id="AnimationLibrary_a"]
_data = {&"walk": SubResource("Animation_a")}

[node name="Level" type="Node2D"]

[node name="Guard" parent="." instance=ExtResource("1_p")]

[node name="Remote" type="Node2D" parent="Guard"]

[node name="Follow" type="RemoteTransform2D" parent="."]
remote_path = NodePath("../Guard")

[node name="Anim" type="AnimationPlayer" parent="."]
libraries = {&"": SubResource("AnimationLibrary_a")}

[editable path="Guard"]
`;

  it("renames a node in every NodePath, [editable] path and connection that runs through it, and lists animation tracks", () => {
    const root = demo({ "scenes/level.tscn": LEVEL });
    const plan = renameInProject(root, "Guard", "Sentry", { write: true });
    const level = read(root, "scenes/level.tscn");
    expect(level).toContain('[node name="Sentry" parent="." instance=ExtResource("1_p")]');
    expect(level).toContain('[node name="Remote" type="Node2D" parent="Sentry"]');
    expect(level).toContain('remote_path = NodePath("../Sentry")');
    expect(level).toContain('[editable path="Sentry"]');
    expect(level).toContain('tracks/0/path = NodePath("Guard:position")');
    expect(plan.skipped.map((u) => `${u.file}:${u.line} ${u.kind}`)).toEqual(["res://scenes/level.tscn:7 node path"]);
  });

  it("follows a node inside an instanced scene into the connections of the scene that instances it, but not an addon's node", () => {
    const player = read(demo(), "scenes/player.tscn");
    const root = demo({ "scenes/player.tscn": `${player}\n[node name="Gun" type="Node2D" parent="."]\n` });
    const turret = '[gd_scene format=3]\n\n[node name="Turret" type="Node2D"]\n\n[node name="Gun" type="Node2D" parent="."]\n';
    mkdirSync(join(root, "addons/kit"), { recursive: true });
    writeFileSync(join(root, "addons/kit/turret.tscn"), turret);
    const main = read(root, "scenes/main.tscn")
      .replace('[ext_resource type="PackedScene" uid="uid://dhud00scene1"', '[ext_resource type="PackedScene" path="res://addons/kit/turret.tscn" id="4_t"]\n[ext_resource type="PackedScene" uid="uid://dhud00scene1"')
      .replace('[node name="HUD"', '[node name="Turret" parent="." instance=ExtResource("4_t")]\n\n[node name="HUD"');
    writeFileSync(join(root, "scenes/main.tscn"), `${main}[connection signal="visibility_changed" from="Player/Gun" to="." method="_on_player_died"]\n[connection signal="visibility_changed" from="Turret/Gun" to="." method="_on_player_died"]\n`);
    renameInProject(root, "Gun", "Weapon", { write: true });
    expect(read(root, "scenes/player.tscn")).toContain('[node name="Weapon" type="Node2D" parent="."]');
    expect(read(root, "scenes/main.tscn")).toContain('from="Player/Weapon"');
    expect(read(root, "scenes/main.tscn")).toContain('from="Turret/Gun"');
    expect(read(root, "addons/kit/turret.tscn")).toBe(turret);
  });

  it("renames the values scenes and resources saved for a renamed @export var, also of a script that extends it", () => {
    const root = demo({
      "scripts/boss_stats.gd": "class_name BossStats\nextends EnemyStats\n\n@export var rage: int = 1\n",
      "resources/boss.tres": '[gd_resource type="Resource" script_class="BossStats" load_steps=2 format=3]\n\n[ext_resource type="Script" path="res://scripts/boss_stats.gd" id="1_b"]\n\n[resource]\nscript = ExtResource("1_b")\ndamage = 5\nrage = 2\n',
      "scripts/follow.gd": "extends Node2D\n\n@export var target: Node2D\n",
      "scenes/follow.tscn": '[gd_scene load_steps=2 format=3]\n\n[ext_resource type="Script" path="res://scripts/follow.gd" id="1_f"]\n\n[node name="Follow" type="Node2D" node_paths=PackedStringArray("target")]\nscript = ExtResource("1_f")\ntarget = NodePath(".")\n\n[node name="Other" type="Node2D" parent="."]\ntarget = 3\n',
    });
    renameInProject(root, "stats", "config", { write: true });
    expect(read(root, "scenes/enemy.tscn")).toContain('config = ExtResource("2_stats")');
    renameInProject(root, "damage", "power", { write: true });
    expect(read(root, "resources/goblin.tres")).toContain("power = 1");
    expect(read(root, "resources/boss.tres")).toContain("power = 5\nrage = 2");
    renameInProject(root, "target", "goal", { write: true });
    expect(read(root, "scenes/follow.tscn")).toContain('[node name="Follow" type="Node2D" node_paths=PackedStringArray("goal")]\nscript = ExtResource("1_f")\ngoal = NodePath(".")');
    // A node without that script keeps its own property of that name.
    expect(read(root, "scenes/follow.tscn")).toContain("target = 3");
    expect(errors(root)).toBe(0);
  });

  it("renames a string only where Godot looks the name up: call(\"attack\"), not anim.play(\"attack\")", () => {
    const root = makeProject({
      "project.godot": 'config_version=5\n\n[application]\n\nconfig/name="S"\n',
      "hero.gd": 'extends Node\n\n@onready var anim: AnimationPlayer = $Anim\n\n\nfunc attack() -> void:\n\tanim.play("attack")\n\tprint("attack")\n\n\nfunc _ready() -> void:\n\tcall("attack")\n\tvar hits := {"attack": 3}\n\tif has_method(&"attack"):\n\t\tattack(); anim.play("attack")\n\tprint(hits)\n',
    });
    const plan = renameInProject(root, "attack", "strike", { write: true });
    const hero = read(root, "hero.gd");
    expect(hero).toContain("func strike() -> void:");
    expect(hero).toContain('\tanim.play("attack")\n\tprint("attack")');
    expect(hero).toContain('\tcall("strike")\n\tvar hits := {"attack": 3}\n\tif has_method(&"strike"):\n\t\tstrike(); anim.play("attack")');
    expect(plan.skipped.map((u) => `${u.line} ${u.kind}`)).toEqual(["7 string", "8 string", "13 string", "15 string"]);
  });

  it("renames a node named after its class without touching the class in code (Sprite2D)", () => {
    const root = demo();
    const plan = renameInProject(root, "Sprite2D", "Body", { write: true });
    expect(read(root, "scripts/player.gd")).toContain("@onready var sprite: Sprite2D = $Body");
    expect(read(root, "scenes/player.tscn")).toContain('[node name="Body" type="Sprite2D" parent="."]');
    expect(plan.skipped).toEqual([]);
    expect(plan.review).toEqual({ before: 0, after: 0 });
  });

  it("renames an input action in InputEventAction resources, a global group in project.godot and script_class headers", () => {
    const menu = '[gd_scene load_steps=3 format=3]\n\n[sub_resource type="InputEventAction" id="InputEventAction_j"]\naction = &"jump"\n\n[sub_resource type="Shortcut" id="Shortcut_j"]\nevents = [SubResource("InputEventAction_j")]\n\n[node name="Menu" type="Button"]\nshortcut = SubResource("Shortcut_j")\n';
    const root = demo({ "scenes/menu.tscn": menu });
    writeFileSync(join(root, "project.godot"), `${read(root, "project.godot")}\n[global_group]\n\nenemies="Things that hurt the player"\nbosses=""\n`);
    renameInProject(root, "jump", "leap", { write: true });
    expect(read(root, "scenes/menu.tscn")).toContain('action = &"leap"');
    renameInProject(root, "enemies", "foes", { write: true });
    expect(read(root, "project.godot")).toContain('\nfoes="Things that hurt the player"\n');
    expect(read(root, "scenes/enemy.tscn")).toContain('groups=["foes"]');
    // A global group no scene uses yet is still a group to rename; a name already taken is refused.
    expect(renameInProject(root, "bosses", "chiefs").edits.map((e) => e.after)).toEqual(['chiefs=""']);
    expect(() => renameInProject(root, "bosses", "foes")).toThrow(/"foes" is already a global group/);
    renameInProject(root, "EnemyStats", "MobStats", { write: true });
    expect(read(root, "resources/goblin.tres").split("\n")[0]).toBe('[gd_resource type="Resource" script_class="MobStats" load_steps=2 format=3 uid="uid://bgoblin0stats"]');
    expect(errors(root)).toBe(0);
  });
});

describe("rename of a file", () => {
  const project = "config_version=5\n";

  it("keeps semicolons in config section names when renaming the main scene", () => {
    const settings = project + '[custom;section]\nflag=true\n[ext_resource;settings]\nchoice=7\n[application]\nrun/main_scene="res://old/main.tscn"\n';
    const scene = '[gd_scene format=3]\n[node name="Main" type="Node"]\n';
    const root = makeProject({ "project.godot": settings, "old/main.tscn": scene });
    expect(parseProjectSettings(settings).values).toMatchObject({
      "custom;section/flag": true,
      "ext_resource;settings/choice": 7,
    });
    const from = "res://old/main.tscn";
    const to = "res://new/main.tscn";
    const dry = renameInProject(root, from, to);
    expect(dry.edits).toEqual([{
      file: "res://project.godot",
      line: 7,
      before: 'run/main_scene="res://old/main.tscn"',
      after: 'run/main_scene="res://new/main.tscn"',
    }]);
    expect(dry.skipped).toEqual([]);
    expect(read(root, "project.godot")).toBe(settings);
    expect(readJournal(root).entries).toEqual([]);
    const wet = renameInProject(root, from, to, { write: true });
    expect(wet.edits).toEqual(dry.edits);
    expect(wet.review).toEqual({ before: 0, after: 0 });
    expect(read(root, "project.godot")).toBe(settings.replace(from, to));
    expect(read(root, "new/main.tscn")).toBe(scene);
    undoJournal(root);
    expect(read(root, "project.godot")).toBe(settings);
    expect(read(root, "old/main.tscn")).toBe(scene);
    expect(existsSync(join(root, "new/main.tscn"))).toBe(false);
  });

  it("matches escaped separators in relative and res:// headers when the referenced curve moves", () => {
    const relative = 'assets\\\\curve.tres';
    const absolute = 'res://old\\u005cassets\\\\curve.tres';
    const from = "res://old/assets/curve.tres";
    const to = "res://fresh/curve.tres";
    const comment = ' ; path="' + from + '"';
    const scene = "\uFEFF" + [
      '[gd_scene format=3]',
      '[ext_resource id="r" ; path="' + from + '" ]',
      ' type="Curve"',
      ' path = "' + relative + '"]' + comment,
      '[ext_resource type="Curve" path="' + absolute + '" id="a"]' + comment,
      '[node name="Main" type="Node"]',
      'metadata/relative = ExtResource("r")',
      'metadata/absolute = ExtResource("a")',
      'metadata/saved = "' + from + '::meta"',
      '',
    ].join("\r\n");
    const curve = '[gd_resource type="Curve" format=3 uid="uid://bkwqb2hpwt73c"]\n[resource]\nresource_name = "original"\n';
    const root = makeProject({
      "project.godot": project + '[application]\nrun/main_scene="res://old/owner.tscn"\n',
      "old/owner.tscn": scene,
      "old/assets/curve.tres": curve,
    });
    expect(renameInProject(root, "res://old/owner.tscn", "res://old/renamed.tscn").edits.map((e) => e.file)).toEqual(["res://project.godot"]);
    expect(findUsages(root, from).usages.map((u) => u.line)).toEqual([2, 5]);
    const dry = renameInProject(root, from, to);
    expect(dry.edits.map((e) => e.line)).toEqual([4, 5, 9]);
    expect(dry.skipped).toEqual([]);
    const wet = renameInProject(root, from, to, { write: true });
    expect(wet.edits).toEqual(dry.edits);
    expect(wet.review).toEqual({ before: 0, after: 0 });
    expect(read(root, "old/owner.tscn")).toBe(scene.replace(relative, "../fresh/curve.tres").replace(absolute, to).replace(from + "::meta", to + "::meta"));
    expect(read(root, "fresh/curve.tres")).toBe(curve);
    undoJournal(root);
    expect(read(root, "old/owner.tscn")).toBe(scene);
    expect(read(root, "old/assets/curve.tres")).toBe(curve);
    expect(existsSync(join(root, "fresh/curve.tres"))).toBe(false);
  });

  it("refuses a new path outside the project", () => {
    const root = tempFolder("gw-outside-");
    cpSync(DEMO, join(root, "proj"), { recursive: true });
    const proj = join(root, "proj");
    expect(() => renameInProject(proj, "res://scripts/enemy_stats.gd", "res://../outside.gd", { write: true })).toThrow(/outside the project/);
    expect(() => renameInProject(proj, "res://scripts/enemy_stats.gd", "res://scripts/../../outside.gd")).toThrow(/outside the project/);
    expect(existsSync(join(root, "outside.gd"))).toBe(false);
    expect(existsSync(join(proj, "scripts/enemy_stats.gd"))).toBe(true);
  });

  it("points res:// paths saved as strings in scenes at the new place (@export_file)", () => {
    const root = demo({ "scripts/door.gd": 'extends Area2D\n\n@export_file("*.tscn") var next_level: String\n', "scenes/door.tscn": '[gd_scene load_steps=2 format=3]\n\n[ext_resource type="Script" path="res://scripts/door.gd" id="1_d"]\n\n[node name="Door" type="Area2D"]\nscript = ExtResource("1_d")\nnext_level = "res://scenes/enemy.tscn"\n' });
    const plan = renameInProject(root, "res://scenes/enemy.tscn", "res://scenes/foe.tscn", { write: true });
    expect(read(root, "scenes/door.tscn")).toContain('next_level = "res://scenes/foe.tscn"');
    expect(plan.edits.map((e) => `${e.file}:${e.line}`)).toContain("res://scenes/door.tscn:7");
    expect(errors(root)).toBe(0);
    // project.godot names the main scene by its uid, which moves with it: nothing to check by hand there.
    expect(renameInProject(root, "res://scenes/main.tscn", "res://scenes/world.tscn").skipped).toEqual([]);
  });

  it("keeps a relative ext_resource path relative when the file moves, and when the scene moves (#248)", () => {
    const root = demo();
    mkdirSync(join(root, "heli"));
    cpSync(join(root, "scripts/enemy.gd"), join(root, "heli/flight.gd"));
    writeFileSync(join(root, "heli/heli.tscn"), '[gd_scene load_steps=3 format=3]\n\n[ext_resource type="Script" path="flight.gd" id="1_f"]\n[ext_resource type="Texture2D" path="res://icon.svg" id="2_i"]\n\n[node name="Heli" type="Area2D"]\nscript = ExtResource("1_f")\n\n[node name="Sprite2D" type="Sprite2D" parent="."]\ntexture = ExtResource("2_i")\n');
    const moved = renameInProject(root, "res://heli/flight.gd", "res://scripts/flight.gd", { write: true });
    expect(moved.skipped).toEqual([]);
    expect(read(root, "heli/heli.tscn")).toContain('[ext_resource type="Script" path="../scripts/flight.gd" id="1_f"]');
    renameInProject(root, "res://heli/heli.tscn", "res://scenes/vehicles/heli.tscn", { write: true });
    const scene = read(root, "scenes/vehicles/heli.tscn");
    expect(scene).toContain('[ext_resource type="Script" path="../../scripts/flight.gd" id="1_f"]');
    expect(scene).toContain('[ext_resource type="Texture2D" path="res://icon.svg" id="2_i"]');
    renameInProject(root, "res://scripts/flight.gd", "res://scenes/vehicles/flight.gd", { write: true });
    expect(read(root, "scenes/vehicles/heli.tscn")).toContain('path="flight.gd"');
    expect(errors(root)).toBe(0);
  });

  it("edits the physical path line of a commented multiline header and leaves an embedded usage for review", () => {
    const scene = "\uFEFF" + [
      '[gd_scene load_steps=2 format=3]',
      '',
      '[ext_resource id="1_f" ; path="res://heli/flight.gd" ]',
      ' type="Script"',
      ' path = "fl\\u0069ght.gd"] ; path="res://heli/flight.gd"',
      '',
      '[node name="Heli" type="Node"]',
      'script = ExtResource("1_f")',
      '',
    ].join("\r\n");
    const embedded = '[gd_scene format=3]\n[sub_resource type="GDScript" id="probe"]\nscript/source = '
      + JSON.stringify('extends Node\nconst FLIGHT_PATH = "res://heli/flight.gd"\n')
      + '\n[node name="Embedded" type="Node"]\nscript = SubResource("probe")\n';
    const script = "extends Node\n";
    const root = makeProject({ "project.godot": project, "heli/heli.tscn": scene, "heli/flight.gd": script, "embedded.tscn": embedded });
    const from = "res://heli/flight.gd";
    const to = "res://scripts/flight.gd";
    expect(findUsages(root, from).usages).toContainEqual(expect.objectContaining({ file: "res://heli/heli.tscn", line: 3 }));
    const dry = renameInProject(root, from, to);
    expect(dry.written).toBe(false);
    expect(dry.edits).toEqual([{
      file: "res://heli/heli.tscn",
      line: 5,
      before: 'path = "fl\\u0069ght.gd"] ; path="res://heli/flight.gd"',
      after: 'path = "../scripts/flight.gd"] ; path="res://heli/flight.gd"',
    }]);
    expect(dry.skipped.map((u) => u.file)).toEqual(["res://embedded.tscn::probe"]);
    expect(read(root, "heli/heli.tscn")).toBe(scene);
    expect(readJournal(root).entries).toEqual([]);

    const wet = renameInProject(root, from, to, { write: true });
    expect(wet.edits).toEqual(dry.edits);
    expect(wet.skipped).toEqual(dry.skipped);
    expect(read(root, "heli/heli.tscn")).toBe(scene.replace("fl\\u0069ght.gd", "../scripts/flight.gd"));
    expect(read(root, "embedded.tscn")).toBe(embedded);
    expect(read(root, "scripts/flight.gd")).toBe(script);
    expect(readJournal(root).entries).toHaveLength(1);
    undoJournal(root);
    expect(read(root, "heli/heli.tscn")).toBe(scene);
    expect(read(root, "heli/flight.gd")).toBe(script);
    expect(existsSync(join(root, "scripts/flight.gd"))).toBe(false);
  });

  it("rewrites incoming and outgoing headers for a moved resource in the same plan", () => {
    const entry = '[gd_scene format=3]\n[ext_resource id="b" path = "../old/B.tres"\n type="CurveTexture"]\n[node name="A" type="Node"]\nmetadata/chain = ExtResource("b")\n';
    const middle = '[gd_resource type="CurveTexture" format=3]\n[ext_resource type="Curve"\n path = "curve.tres" id="c"]\n[resource]\ncurve = ExtResource("c")\n';
    const curve = '[gd_resource type="Curve" format=3]\n[resource]\n';
    const root = makeProject({ "project.godot": project, "scene/A.tscn": entry, "old/B.tres": middle, "old/curve.tres": curve, "new/curve.tres": curve });
    const plan = renameInProject(root, "res://old/B.tres", "res://new/B.tres", { write: true });
    expect(plan.skipped).toEqual([]);
    expect(read(root, "scene/A.tscn")).toBe(entry.replace("../old/B.tres", "../new/B.tres"));
    expect(read(root, "new/B.tres")).toBe(middle.replace('"curve.tres"', '"../old/curve.tres"'));
    undoJournal(root);
    expect(read(root, "scene/A.tscn")).toBe(entry);
    expect(read(root, "old/B.tres")).toBe(middle);
    expect(existsSync(join(root, "new/B.tres"))).toBe(false);
  });

  it("matches the written fallback independently of the UID and still rewrites saved properties", () => {
    const uid = "uid://bkwqb2hpwt73c";
    const otherUid = "uid://cvewfdg1x";
    const comment = ' ; path="res://heli/flight.gd"';
    const keep = '[ext_resource type="Script" uid="' + uid + '" path="fallback.gd" id="fallback"]' + comment;
    const update = '[ext_resource type="Script" uid="' + otherUid + '" path="res://heli/flight.gd" id="flight"]' + comment;
    const scene = [
      '[gd_scene format=3]',
      keep,
      update,
      '[node name="Heli" type="Node"]',
      'metadata/path = "res://heli/flight.gd::sub_resource"',
      '',
    ].join("\n");
    const root = makeProject({
      "project.godot": project,
      "heli/heli.tscn": scene,
      "heli/flight.gd": "extends Node\n",
      "heli/flight.gd.uid": uid + "\n",
      "heli/fallback.gd": "extends Node\n",
      "heli/fallback.gd.uid": otherUid + "\n",
    });
    const plan = renameInProject(root, "res://heli/flight.gd", "res://scripts/flight.gd", { write: true });
    expect(plan.skipped).toEqual([]);
    expect(read(root, "heli/heli.tscn")).toBe(scene
      .replace(update, update.replace('path="res://heli/flight.gd"', 'path="res://scripts/flight.gd"'))
      .replace('"res://heli/flight.gd::sub_resource"', '"res://scripts/flight.gd::sub_resource"'));
    expect(read(root, "scripts/flight.gd.uid")).toBe(uid + "\n");
  });

  it("preserves a still-valid spelling, rebases a deep path and ignores a fallback above the project", () => {
    const scene = (path: string) => '[gd_scene format=3]\n[ext_resource type="Script" path="' + path + '" id="1"]\n[node name="Heli" type="Node"]\nscript = ExtResource("1")\n';
    const root = makeProject({
      "project.godot": project,
      "heli/heli.tscn": scene("./flight.gd"),
      "heli/flight.gd": "extends Node\n",
      "deep/nested/heli.tscn": scene("../../root.gd"),
      "deep/nested/above.tscn": scene("../../../root.gd"),
      "deep/nested/above-backslash.tscn": scene("..\\\\..\\\\..\\\\root.gd"),
      "deep/nested/rooted-backslash.tscn": scene("\\\\root.gd"),
      "deep/nested/drive-backslash.tscn": scene("C:\\\\root.gd"),
      "root.gd": "extends Node\n",
    });
    renameInProject(root, "res://heli/heli.tscn", "res://heli/renamed.tscn", { write: true });
    expect(read(root, "heli/renamed.tscn")).toBe(scene("./flight.gd"));
    renameInProject(root, "res://deep/nested/heli.tscn", "res://heli.tscn", { write: true });
    expect(read(root, "heli.tscn")).toBe(scene("root.gd"));
    const incoming = renameInProject(root, "res://root.gd", "res://moved/root.gd");
    expect(incoming.edits.map((e) => e.file)).toEqual(["res://heli.tscn"]);
    expect(incoming.skipped).toEqual([]);
  });
});

describe("godot_tilemap and godot_animation", () => {
  it("find a scene given relative to the project when the server runs in a folder inside it", async () => {
    const root = demo();
    const server = createServer({ root: join(root, "scripts"), godot: "/no/such/godot" });
    const client = new Client({ name: "test", version: "1.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const textOf = (r: unknown) => (r as { content: { text: string }[] }).content.map((c) => c.text).join("\n");
    for (const name of ["godot_animation", "godot_tilemap"]) {
      const out = textOf(await client.callTool({ name, arguments: { scene: "scenes/main.tscn", op: "read" } }));
      expect(out).not.toMatch(/does not exist/);
      expect(out).toMatch(/has no (AnimationPlayer|TileMapLayer)/);
    }
    // A file in the server's folder still wins, and a path that is nowhere is still refused.
    expect(textOf(await client.callTool({ name: "godot_animation", arguments: { scene: "nowhere.tscn", op: "read" } }))).toMatch(/does not exist/);
    await client.close();
  });
});
