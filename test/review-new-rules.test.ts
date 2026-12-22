import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { formatFinding } from "../src/review/format.js";
import { reviewProject } from "../src/review/review.js";
import { RULES } from "../src/review/rules.js";
import { makeProject } from "./helpers.js";

/**
 * Four rules from the most-upvoted Godot pain points: null flow in a function (null/*), overrides an inherited scene
 * keeps for a node the base no longer has (structure/orphan-override), exported references no scene sets
 * (structure/unset-export), and typed functions that do not return on every path (api/missing-return, #190). Each
 * rule has the cases that fire and the look-alikes that stay quiet.
 */

const PROJECT = '[application]\nconfig/name="T"\nrun/main_scene="res://main.tscn"\nconfig/features=PackedStringArray("4.7")\n';
const SCENE = '[gd_scene format=3]\n\n[ext_resource type="Script" path="res://main.gd" id="1"]\n\n[node name="Main" type="Node2D"]\nscript = ExtResource("1")\n';

function review(files: Record<string, string>) {
  return reviewProject(makeProject({ "project.godot": PROJECT, ".gitignore": ".godot/\n", ...files }));
}

function lines(files: Record<string, string>, rule: string): string[] {
  return review(files)
    .findings.filter((f) => f.rule === rule || (rule.endsWith("/") && f.rule.startsWith(rule)))
    .map(formatFinding);
}

/** Findings of a rule for main.gd with this body (attached to the root of main.tscn, a Node2D with no children). */
function script(body: string, rule: string, extra: Record<string, string> = {}): string[] {
  return lines({ "main.tscn": SCENE, "main.gd": `extends Node2D\n\n\n${body}`, ...extra }, rule);
}

describe("rules are registered", () => {
  it("has every new rule with its category and severity", () => {
    expect(RULES["api/missing-return"]).toMatchObject({ category: "api", severity: "error" });
    for (const id of ["null/node-lookup", "null/freed-object", "null/dictionary-get", "null/failed-cast", "null/failed-load"]) expect(RULES[id], id).toMatchObject({ category: "api", severity: "warning" });
    expect(RULES["structure/orphan-override"]).toMatchObject({ category: "structure", severity: "warning" });
    expect(RULES["structure/unset-export"]).toMatchObject({ category: "structure", severity: "warning" });
  });
});

describe("api/missing-return (#190)", () => {
  const rule = "api/missing-return";
  const player = [
    "extends Node",
    "",
    "var hp := 10",
    "",
    "func get_hp() -> int:",
    "\tpass",
    "",
    "func sign_of(x: int) -> int:",
    "\tif x > 0:",
    "\t\treturn 1",
    "\telif x < 0:",
    "\t\treturn -1",
    "",
    "func total() -> int:",
    "\tvar sum := 0",
    "\tfor i in 3:",
    "\t\tsum += i",
    "",
    "func fine(x: int) -> int:",
    "\tif x > 0:",
    "\t\treturn 1",
    "\telse:",
    "\t\treturn 0",
    "",
  ].join("\n");

  it("reports the three broken functions of the issue on their func line, and not fine()", () => {
    expect(lines({ "player.gd": player }, rule)).toEqual([
      'res://player.gd:5: error [api/missing-return] get_hp() is declared "-> int", but it never returns a value, so Godot does not load the script ("Not all code paths return a value"). Return a value of that type, or declare it -> void.',
      'res://player.gd:8: error [api/missing-return] sign_of() is declared "-> int", but not every code path returns a value ("Not all code paths return a value"). Add a return at the end, or an else branch that returns.',
      'res://player.gd:14: error [api/missing-return] total() is declared "-> int", but it never returns a value, so Godot does not load the script ("Not all code paths return a value"). Return a value of that type, or declare it -> void.',
    ]);
  });

  it("reports nested if chains without an else at the end, and a return that is only inside a lambda", () => {
    expect(script("func f(a: bool, b: bool) -> int:\n\tif a:\n\t\tif b:\n\t\t\treturn 1\n\t\telse:\n\t\t\treturn 2\n", rule)).toHaveLength(1);
    expect(script("func f() -> int:\n\tvar g := func() -> int: return 1\n\tg.call()\n", rule)).toHaveLength(1);
    expect(script("func f() -> int:\n\tvar g := func() -> int:\n\t\treturn 1\n\tprint(g.call())\n", rule)).toHaveLength(1);
    expect(script("func f(items: Array) -> int:\n\tfor i in items:\n\t\tif i:\n\t\t\treturn i\n", rule)).toEqual([
      'res://main.gd:4: error [api/missing-return] f() is declared "-> int", but it ends in a for loop, and Godot does not count a return inside a loop ("Not all code paths return a value"). Add a return after the loop.',
    ]);
    expect(script("static func f(x: int) -> String:\n\tif x: return \"a\"\n\telif x > 2: return \"b\"\n", rule)).toHaveLength(1);
  });

  it("stays quiet when every path returns, and for the cases #190 lists as unsure", () => {
    for (const body of [
      "func f(x: int) -> int:\n\treturn x\n",
      "func f() -> int: return 1\n",
      "func f(x: int) -> int:\n\tif x: return 1\n\telse: return 0\n",
      "func f(a: bool, b: bool) -> int:\n\tif a:\n\t\tif b:\n\t\t\treturn 1\n\t\telse:\n\t\t\treturn 2\n\telif b:\n\t\treturn 3\n\telse:\n\t\treturn 4\n",
      "func f(x: int) -> int:\n\tfor i in 3:\n\t\tx += i\n\treturn x\n",
      "func f(x: int) -> int:\n\tif x:\n\t\tprint(x)\n\treturn x\n",
      // Unsure (#190 point 2): while, match with and without `_`, assert(false), await, breakpoint.
      "func f() -> int:\n\twhile true:\n\t\treturn 1\n",
      "func f(x: int) -> int:\n\tmatch x:\n\t\t1:\n\t\t\treturn 1\n\t\t_:\n\t\t\treturn 0\n",
      "func f(x: int) -> int:\n\tmatch x:\n\t\t1:\n\t\t\treturn 1\n",
      "func f() -> int:\n\tassert(false)\n",
      "func f() -> int:\n\tawait get_tree().process_frame\n",
      "func f() -> int:\n\tbreakpoint\n",
      // Abstract-looking stubs and functions Godot does not judge.
      'func f() -> int:\n\tpush_error("override f()")\n',
      "func f():\n\tpass\n",
      "func f() -> void:\n\tpass\n",
      "func f() -> Variant:\n\tpass\n",
      "func _init() -> void:\n\tpass\n",
      // Several statements on a line: not followed.
      "func f() -> int:\n\tprint(1); return 2\n",
      // An if/else that returns on every path before a last if without else; code after a return.
      "func f(a: bool, b: bool) -> int:\n\tif a:\n\t\treturn 1\n\telse:\n\t\treturn 2\n\tif b:\n\t\tprint(b)\n",
      "func f(a: bool) -> int:\n\treturn 1\n\tfor i in 3:\n\t\tprint(i)\n",
      // A typed loop variable and an inline loop body, then a return.
      "func f(items: Array[int]) -> int:\n\tvar s := 0\n\tfor i: int in items: s += i\n\treturn s\n",
      // Inner class functions and an inline else.
      "class Inner:\n\tfunc g(x: int) -> int:\n\t\tif x: return 1\n\t\telse: return 2\n",
    ])
      expect(script(body, rule), body).toEqual([]);
    expect(lines({ "base.gd": "@abstract\nclass_name Shape2DBase\nextends Node\n\n@abstract func area() -> float\n" }, rule)).toEqual([]);
  });

  it("does not report a function twice with api/override-missing-return", () => {
    const base = "class_name Unit\nextends Node2D\n\nfunc value() -> int:\n\treturn 1\n";
    const untyped = review({ "unit.gd": base, "main.tscn": SCENE, "main.gd": "extends Unit\n\nfunc value():\n\tpass\n" }).findings.filter((f) => f.file === "res://main.gd" && /return/.test(f.rule));
    expect(untyped.map((f) => f.rule)).toEqual(["api/override-missing-return"]);
    const typed = review({ "unit.gd": base, "main.tscn": SCENE, "main.gd": "extends Unit\n\nfunc value() -> int:\n\tpass\n" }).findings.filter((f) => f.file === "res://main.gd" && /return/.test(f.rule));
    expect(typed.map((f) => f.rule)).toEqual(["api/missing-return"]);
  });
});

describe("null/* (null flow in a function)", () => {
  it("reports get_node_or_null() ... as T used in the same block (the pain's example)", () => {
    expect(script('func _ready() -> void:\n\tvar n := get_node_or_null("Muzzle") as Marker2D\n\tprint("aim")\n\tprint(n.position)\n', "null/")).toEqual([
      'res://main.gd:7: warning [null/node-lookup] "n" can be null (get_node_or_null() on line 5 returns null when the node is not there) and is used without a check: n.position. Check it first (`if node:` or an early return), or use get_node() if the node must be there.',
    ]);
  });

  it("accepts is_instance_id_valid() on the same id as the check for instance_from_id()", () => {
    const code = (id: string) => `func f(ids: Array[int]) -> void:\n\tfor id in ids:\n\t\tif not is_instance_id_valid(${id}):\n\t\t\tcontinue\n\t\tvar o := instance_from_id(id) as Node3D\n\t\to.show()\n`;
    expect(script(code("id"), "null/freed-object")).toEqual([]);
    expect(script(code("ids[0]"), "null/freed-object")).toHaveLength(1);
  });

  it("reports the other sources: find_child, groups, instance_from_id, get_ref, Dictionary.get, a cast of a parameter, load()", () => {
    expect(script('func f() -> void:\n\tvar c := find_child("Camera2D")\n\tc.make_current()\n', "null/node-lookup")).toHaveLength(1);
    expect(script('func f() -> void:\n\tvar p := get_tree().get_first_node_in_group("player")\n\tp.queue_free()\n', "null/node-lookup")).toHaveLength(1);
    expect(script("func f(id: int) -> void:\n\tvar o := instance_from_id(id)\n\to.free()\n", "null/freed-object")).toHaveLength(1);
    expect(script("func f(target: Node) -> void:\n\tvar ref := weakref(target)\n\tvar t = ref.get_ref()\n\tt.queue_free()\n", "null/freed-object")).toHaveLength(1);
    expect(script('func f(items: Dictionary) -> void:\n\tvar sword = items.get("sword")\n\tprint(sword.damage)\n', "null/dictionary-get")).toHaveLength(1);
    expect(script("func _on_body_entered(body: Node2D) -> void:\n\tvar hurt := body as CharacterBody2D\n\thurt.velocity = Vector2.ZERO\n", "null/failed-cast")).toHaveLength(1);
    expect(script('func f(n: int) -> void:\n\tvar s := load("res://levels/level_%d.tscn" % n) as PackedScene\n\tadd_child(s.instantiate())\n', "null/failed-load")).toHaveLength(1);
    expect(script('func f(n: int) -> void:\n\tvar s: PackedScene = load("res://levels/level_%d.tscn" % n)\n\ts.instantiate()\n', "null/failed-load")).toEqual([
      'res://main.gd:6: warning [null/failed-load] "s" can be null (load() on line 5 returns null: no file of the project matches "res://levels/level_*.tscn") and is used without a check: s.instantiate(). Fix the path, or check the result (`if res:`) or ResourceLoader.exists(path) first.',
    ]);
  });

  it("reports a result used at once, unless an earlier line checks for it", () => {
    expect(script('func f() -> void:\n\tget_node_or_null("HUD").show()\n', "null/node-lookup")).toEqual([
      'res://main.gd:5: warning [null/node-lookup] get_node_or_null() can return null when the node is not there, and its result is used directly: get_node_or_null("HUD").show(). Check it first (`if node:` or an early return), or use get_node() if the node must be there.',
    ]);
    expect(script('func f() -> void:\n\tget_tree().get_first_node_in_group("hud").visible = false\n', "null/node-lookup")).toHaveLength(1);
    expect(script('func f() -> void:\n\tif has_node("HUD"):\n\t\tget_node_or_null("HUD").show()\n', "null/node-lookup")).toEqual([]);
    expect(script('func f() -> void:\n\tvar hud = get_node_or_null("HUD").visible if has_node("HUD") else false\n\tprint(hud)\n', "null/node-lookup")).toEqual([]);
  });

  it("stays quiet for values that are not followed: a variable path, a ternary, a lambda, Object.get", () => {
    for (const body of [
      'func f() -> void:\n\tvar tex = load(get_meta("path")) as Texture2D\n\tprint(tex.get_size())\n',
      'func f() -> void:\n\tvar n = get_node_or_null("A") if randf() > 0.5 else self\n\tn.show()\n',
      'func f() -> void:\n\tvar n := get_node_or_null("A")\n\tvar cb := func(): n.show()\n\tcb.call()\n',
      'func f() -> void:\n\tvar v = get("speed")\n\tprint(v.x)\n',
      'func f() -> void:\n\tvar player := get_tree().get_first_node_in_group("player")\n\tif player == null:\n\t\treturn\n\tplayer.queue_free()\n',
      'func f(data: Dictionary) -> void:\n\tvar hp = data.get("hp")\n\thp += 1\n',
    ])
      expect(script(body, "null/"), body).toEqual([]);
  });

  it("stays quiet when the value is checked, replaced or handed on first", () => {
    const get = 'func f() -> void:\n\tvar n := get_node_or_null("Muzzle")\n';
    for (const rest of [
      "\tif n:\n\t\tn.show()\n",
      "\tif n == null:\n\t\treturn\n\tn.show()\n",
      "\tif not is_instance_valid(n):\n\t\treturn\n\tn.show()\n",
      "\tassert(n)\n\tn.show()\n",
      "\tvar v = n and n.visible\n\tprint(v)\n",
      "\tvar v = n.visible if n else false\n\tprint(v)\n",
      "\tn = Node2D.new()\n\tn.show()\n",
      "\tadd_child(n)\n\tn.show()\n",
      // A use in a nested block may sit behind a check there: not straight-line code.
      "\tif randf() > 0.5:\n\t\tn.show()\n",
      "\treturn\n",
    ])
      expect(script(get + rest, "null/"), rest).toEqual([]);
    // Not the variable itself.
    expect(script(get + "\tvar other := Node2D.new()\n\tother.show()\n\tself.n.show()\n", "null/")).toEqual([]);
  });

  it("stays quiet when the scene has the node, for a default value and for casts the code has checked", () => {
    const scene = SCENE + '\n[node name="Muzzle" type="Marker2D" parent="."]\n';
    expect(lines({ "main.tscn": scene, "main.gd": 'extends Node2D\n\nfunc f() -> void:\n\tvar n := get_node_or_null("Muzzle")\n\tn.show()\n\tfind_child("Muz*").hide()\n' }, "null/")).toEqual([]);
    expect(script('func f(items: Dictionary) -> void:\n\tvar sword = items.get("sword", {})\n\tprint(sword.size())\n', "null/")).toEqual([]);
    expect(script('func f(items: Dictionary) -> void:\n\tif "sword" in items:\n\t\tprint(items.get("sword").damage)\n', "null/")).toEqual([]);
    expect(script("func _input(event: InputEvent) -> void:\n\tif event is InputEventKey:\n\t\tvar key := event as InputEventKey\n\t\tprint(key.keycode)\n", "null/")).toEqual([]);
    expect(script("func f(body: CharacterBody2D) -> void:\n\tvar b := body as PhysicsBody2D\n\tb.set_collision_layer_value(1, true)\n", "null/")).toEqual([]);
    // A cast of a call result is the scene's business (the platformer demos instantiate a bullet scene `as Bullet`).
    expect(script('const SHOT = preload("res://main.tscn")\n\nfunc f() -> void:\n\tvar s := SHOT.instantiate() as Node2D\n\ts.position = Vector2.ZERO\n', "null/")).toEqual([]);
    // A path made at run time that a file can match, and a path that is only a variable.
    const level = { "levels/level_1.tscn": '[gd_scene format=3]\n\n[node name="L" type="Node2D"]\n' };
    expect(script('func f(n: int) -> void:\n\tvar s: PackedScene = load("res://levels/level_%d.tscn" % n)\n\ts.instantiate()\n', "null/", level)).toEqual([]);
    expect(script('func f(n: int) -> void:\n\tvar s: PackedScene = load("res://levels/" + str(n) + ".tscn")\n\ts.instantiate()\n', "null/", level)).toEqual([]);
    expect(script("func f(path: String) -> void:\n\tvar s: PackedScene = load(path)\n\ts.instantiate()\n", "null/")).toEqual([]);
  });
});

describe("structure/unset-export", () => {
  const rule = "structure/unset-export";
  const turret = "extends Node2D\n\n@export var target: Node2D\n\n\nfunc _process(_delta: float) -> void:\n\tlook_at(target.global_position)\n";
  const turretScene = '[gd_scene format=3]\n\n[ext_resource type="Script" path="res://turret.gd" id="1"]\n\n[node name="Turret" type="Node2D"]\nscript = ExtResource("1")\n';

  it("reports an export no scene sets and the script uses without a check, on the scene node (the pain's example)", () => {
    expect(lines({ "main.tscn": SCENE, "main.gd": "extends Node2D\n", "turret.gd": turret, "turret.tscn": turretScene }, rule)).toEqual([
      'res://turret.tscn:5: warning [structure/unset-export] Node "Turret": @export var target: Node2D is never set (no scene sets it and no code assigns it), but res://turret.gd:7 uses it without a check (target.global_position); it is null when the node runs, so that line stops with a null error. Assign it in the scene, or check it first.',
    ]);
  });

  it("reports a NodePath export read with get_node(), a Resource without a default and a C# [Export]", () => {
    const gd = "extends Node2D\n\n@export var path: NodePath\n@onready var aim := get_node(path)\n";
    expect(lines({ "main.tscn": SCENE, "main.gd": gd }, rule)).toHaveLength(1);
    const res = "extends Node2D\n\n@export var stats: Resource = null\n\n\nfunc _ready() -> void:\n\tprint(stats.resource_path)\n";
    expect(lines({ "main.tscn": SCENE, "main.gd": res }, rule)).toHaveLength(1);
    const cs = "using Godot;\n\npublic partial class Turret : Node2D\n{\n\t[Export] public Node2D Target { get; set; }\n\n\tpublic override void _Process(double delta)\n\t{\n\t\tLookAt(Target.GlobalPosition);\n\t}\n}\n";
    const csScene = '[gd_scene format=3]\n\n[ext_resource type="Script" path="res://Turret.cs" id="1"]\n\n[node name="Turret" type="Node2D"]\nscript = ExtResource("1")\n';
    expect(lines({ "main.tscn": SCENE, "main.gd": "extends Node2D\n", "Turret.cs": cs, "turret.tscn": csScene }, rule)).toEqual([
      'res://turret.tscn:5: warning [structure/unset-export] Node "Turret": [Export] Node2D Target is never set (no scene sets it and no code assigns it), but res://Turret.cs:9 uses it without a check (Target.GlobalPosition); it is null when the node runs, so that line stops with a null error. Assign it in the scene, or check it first.',
    ]);
    expect(lines({ "main.tscn": SCENE, "main.gd": "extends Node2D\n", "Turret.cs": cs.replace("Target.GlobalPosition", "Target?.GlobalPosition ?? Vector2.Zero"), "turret.tscn": csScene }, rule)).toEqual([]);
  });

  it("stays quiet when any scene on the way sets it, code assigns it, it has a default or the script checks it", () => {
    const base = { "main.tscn": SCENE, "main.gd": "extends Node2D\n", "turret.gd": turret };
    const set = turretScene.replace('[node name="Turret" type="Node2D"]', '[node name="Turret" type="Node2D" node_paths=PackedStringArray("target")]') + 'target = NodePath(".")\n';
    expect(lines({ ...base, "turret.tscn": set }, rule)).toEqual([]);
    // A level that instances the turret and sets it there; an inherited scene that sets it.
    const level = '[gd_scene format=3]\n\n[ext_resource type="PackedScene" path="res://turret.tscn" id="1"]\n\n[node name="Level" type="Node2D"]\n\n[node name="Turret" parent="." node_paths=PackedStringArray("target") instance=ExtResource("1")]\ntarget = NodePath("..")\n';
    expect(lines({ ...base, "turret.tscn": turretScene, "level.tscn": level }, rule)).toEqual([]);
    const inherited = '[gd_scene format=3]\n\n[ext_resource type="PackedScene" path="res://turret.tscn" id="1"]\n\n[node name="Big" node_paths=PackedStringArray("target") instance=ExtResource("1")]\ntarget = NodePath(".")\n';
    expect(lines({ ...base, "turret.tscn": turretScene, "big.tscn": inherited }, rule)).toEqual([]);
    // A loader that sets properties by a name made at run time may set any of them; a property setter is no such call.
    expect(lines({ ...base, "turret.tscn": turretScene, "load.gd": 'extends Node\n\nfunc apply(n: Node, data: Dictionary) -> void:\n\tfor key in data:\n\t\tn.set(key, data[key])\n' }, rule)).toEqual([]);
    expect(lines({ ...base, "turret.tscn": turretScene, "hp.gd": "extends Node\n\nvar hp: int:\n\tset(value):\n\t\thp = value\n" }, rule)).toHaveLength(1);
    // A spawner that sets it in code.
    expect(lines({ ...base, "turret.tscn": turretScene, "spawn.gd": 'extends Node\n\nfunc f(t: Node) -> void:\n\tt.target = get_parent()\n' }, rule)).toEqual([]);
    for (const script of [
      turret.replace("\tlook_at(target.global_position)", "\tif target:\n\t\tlook_at(target.global_position)"),
      turret.replace("\tlook_at(target.global_position)", "\tif not is_instance_valid(target):\n\t\treturn\n\tlook_at(target.global_position)"),
      turret.replace("func _process", "func _ready() -> void:\n\tif target == null:\n\t\tset_process(false)\n\n\nfunc _process"),
      turret.replace("@export var target: Node2D", '@export var target: Texture2D = preload("res://icon.svg")').replace("target.global_position", "target.get_size()"),
      turret.replace("@export var target: Node2D", "@export var target: Vector2").replace("target.global_position", "target.x"),
      turret.replace("\tlook_at(target.global_position)", "\tpass"),
      // A local of the same name hides the member.
      turret.replace("\tlook_at(target.global_position)", "\tvar target := get_parent() as Node2D\n\tlook_at(target.global_position)"),
    ])
      expect(lines({ ...base, "turret.tscn": turretScene, "turret.gd": script, "icon.svg": "<svg/>" }, rule), script).toEqual([]);
  });
});

describe("structure/orphan-override", () => {
  const rule = "structure/orphan-override";
  const base = '[gd_scene format=3 uid="uid://cbase"]\n\n[node name="Base" type="Node2D"]\n\n[node name="Renamed" type="Sprite2D" parent="."]\n\n[node name="RightHand" type="Node2D" parent="."]\n';
  const inherited = (body: string) => `[gd_scene format=3]\n\n[ext_resource type="PackedScene" path="res://base.tscn" id="1"]\n\n[node name="Child" instance=ExtResource("1")]\n${body}`;
  const files = (extra: Record<string, string>) => ({ "main.tscn": SCENE, "main.gd": "extends Node2D\n", "base.tscn": base, ...extra });

  it("reports an override of a node the base renamed, naming the node it most likely became (the pain's example)", () => {
    expect(lines(files({ "inherited.tscn": inherited('\n[node name="Sprite" parent="."]\nmodulate = Color(1, 0, 0, 1)\n') }), rule)).toEqual([
      'res://inherited.tscn:7: warning [structure/orphan-override] [node name="Sprite" parent="."] overrides "Sprite", which res://base.tscn no longer has: Godot drops its value (modulate) when it loads the scene, with only a warning ("was modified from inside an instance, but it has vanished"). It most likely became "Renamed" (a Sprite2D, as the name suggests, with those properties); point the section there, or remove it.',
    ]);
  });

  it("reports a node added under a parent the base no longer has, and edits inside an editable instance", () => {
    expect(lines(files({ "inherited.tscn": inherited('\n[node name="Gun" type="Node2D" parent="Hand"]\n') }), rule)).toEqual([
      'res://inherited.tscn:7: warning [structure/orphan-override] [node name="Gun" parent="Hand"] adds "Gun" under "Hand", which res://base.tscn no longer has: Godot puts it under the root as "Hand#Gun" (with a warning, in the editor and debug builds) or leaves it out (release builds). "Hand" most likely became "RightHand" (a Node2D, and the closest name); set parent="RightHand".',
    ]);
    const level = '[gd_scene format=3]\n\n[ext_resource type="PackedScene" path="res://base.tscn" id="1"]\n\n[node name="Level" type="Node2D"]\n\n[node name="Enemy" parent="." instance=ExtResource("1")]\n\n[node name="Sprite" parent="Enemy"]\nvisible = false\n\n[node name="Renamed" parent="Enemy"]\nvisible = false\n\n[editable path="Enemy"]\n';
    const found = lines(files({ "level.tscn": level }), rule);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^res:\/\/level\.tscn:9: warning \[structure\/orphan-override\] \[node name="Sprite" parent="Enemy"\] overrides "Enemy\/Sprite", which res:\/\/base\.tscn no longer has/);
  });

  it("follows chains of inherited scenes", () => {
    const middle = inherited('\n[node name="Extra" type="Node2D" parent="."]\n');
    const top = '[gd_scene format=3]\n\n[ext_resource type="PackedScene" path="res://middle.tscn" id="1"]\n\n[node name="Top" instance=ExtResource("1")]\n\n[node name="Extra" parent="."]\nvisible = false\n\n[node name="Renamed" parent="."]\nvisible = false\n\n[node name="Gone" parent="Extra"]\nvisible = false\n\n[node name="Sprite" parent="."]\nvisible = false\n';
    const found = lines(files({ "middle.tscn": middle, "top.tscn": top }), rule);
    expect(found).toHaveLength(2);
    expect(found[0]).toMatch(/^res:\/\/top\.tscn:13: warning \[structure\/orphan-override\] \[node name="Gone" parent="Extra"\] overrides "Extra\/Gone", which res:\/\/middle\.tscn no longer has/);
    // The scene it inherits from, not the one at the end of the chain.
    expect(found[1]).toMatch(/^res:\/\/top\.tscn:16: warning \[structure\/orphan-override\] \[node name="Sprite" parent="\."\] overrides "Sprite", which res:\/\/middle\.tscn no longer has: .* It most likely became "Renamed"/);
  });

  it("gives an info when the section's unique_id still finds the node (Godot 4.6+ recovers it)", () => {
    const withIds = base.replace('[node name="Renamed" type="Sprite2D" parent="."]', '[node name="Renamed" type="Sprite2D" parent="." unique_id=1234]');
    const found = review({ "main.tscn": SCENE, "main.gd": "extends Node2D\n", "base.tscn": withIds, "inherited.tscn": inherited('\n[node name="Sprite" parent="." unique_id=1234]\nmodulate = Color(1, 0, 0, 1)\n') }).findings.filter((f) => f.rule === rule);
    expect(found.map((f) => [f.severity, f.line])).toEqual([["info", 7]]);
    expect(found[0]!.message).toContain('now "Renamed"');
  });

  it("checks node names inside .gltf and .glb models", () => {
    const gltf = JSON.stringify({ asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0, 1] }], nodes: [{ name: "Cube.001" }, { name: "Wheel-col" }] });
    const glb = (json: string) => {
      const text = Buffer.from(json.padEnd(Math.ceil(json.length / 4) * 4, " "));
      const head = Buffer.alloc(20);
      head.writeUInt32LE(0x46546c67, 0);
      head.writeUInt32LE(2, 4);
      head.writeUInt32LE(20 + text.length, 8);
      head.writeUInt32LE(text.length, 12);
      head.writeUInt32LE(0x4e4f534a, 16);
      return Buffer.concat([head, text]);
    };
    const model = (file: string, body: string) => `[gd_scene format=3]\n\n[ext_resource type="PackedScene" path="res://${file}" id="1"]\n\n[node name="Car" instance=ExtResource("1")]\n${body}`;
    const quiet = '\n[node name="Cube_001" parent="."]\nvisible = false\n\n[node name="Wheel" parent="."]\nvisible = false\n\n[node name="AnimationPlayer" parent="."]\nspeed_scale = 2.0\n';
    const gone = '\n[node name="Sphere" parent="."]\nvisible = false\n';
    expect(lines(files({ "car.gltf": gltf, "car.tscn": model("car.gltf", quiet) }), rule)).toEqual([]);
    expect(lines(files({ "car.gltf": gltf, "car.tscn": model("car.gltf", gone) }), rule)).toEqual([
      'res://car.tscn:7: warning [structure/orphan-override] [node name="Sphere" parent="."] overrides "Sphere", which res://car.gltf no longer has: Godot drops its value (visible) when it loads the scene, with only a warning ("was modified from inside an instance, but it has vanished"). Point the section at the node it became, or remove it.',
    ]);
    const root = makeProject({ "project.godot": PROJECT, ".gitignore": ".godot/\n", ...files({ "car.tscn": model("car.glb", gone) }) });
    writeFileSync(join(root, "car.glb"), glb(gltf));
    expect(reviewProject(root).findings.filter((f) => f.rule === rule)).toHaveLength(1);
    // An import script may rename nodes: not checked.
    expect(lines(files({ "car.gltf": gltf, "car.gltf.import": '[params]\n\nimport_script/path="res://post.gd"\n', "car.tscn": model("car.gltf", gone) }), rule)).toEqual([]);
  });

  it("stays quiet for overrides of nodes the base has, placeholders, and bases it cannot read", () => {
    expect(lines(files({ "inherited.tscn": inherited('\n[node name="Renamed" parent="."]\nmodulate = Color(1, 0, 0, 1)\n\n[node name="Gun" type="Node2D" parent="RightHand"]\n\n[node name="Barrel" type="Node2D" parent="RightHand/Gun"]\n') }), rule)).toEqual([]);
    expect(lines(files({ "inherited.tscn": inherited('\n[node name="Later" parent="." instance_placeholder="res://base.tscn"]\n') }), rule)).toEqual([]);
    const blend = '[gd_scene format=3]\n\n[ext_resource type="PackedScene" path="res://car.blend" id="1"]\n\n[node name="Car" instance=ExtResource("1")]\n\n[node name="Anything" parent="."]\nvisible = false\n';
    expect(lines(files({ "car.blend": "", "car.tscn": blend }), rule)).toEqual([]);
    // A parent_id_path that still finds the parent: Godot puts the node in its place.
    const withIds = base.replace('[node name="RightHand" type="Node2D" parent="."]', '[node name="RightHand" type="Node2D" parent="." unique_id=77]');
    expect(lines(files({ "base.tscn": withIds, "inherited.tscn": inherited('\n[node name="Gun" type="Node2D" parent="Hand" parent_id_path=PackedInt32Array(77)]\n') }), rule)).toEqual([]);
  });
});

describe("performance/load-per-frame and node-lookup-per-frame behind a gate", () => {
  const hits = (body: string) => script(`var done := false\nvar wait := 0.0\nvar node: Node\n\n\nfunc _process(delta: float) -> void:\n${body}`, "performance/").filter((f) => /load-per-frame|node-lookup/.test(f)).length;

  it("stays quiet when the statement runs once, now and then, or on a key press", () => {
    expect(hits('\tif not done:\n\t\tdone = true\n\t\tif ResourceLoader.exists("res://main.gd"): load("res://main.gd").call("attach", self)\n')).toBe(0);
    expect(hits('\tif done: return\n\tif delta < 0.0:\n\t\treturn\n\tdone = true\n\tvar s: Script = load("res://main.gd")\n\tprint(s)\n')).toBe(0);
    expect(hits('\twait -= delta\n\tif wait > 0.0:\n\t\treturn\n\twait = 0.5\n\tvar n := get_node_or_null("A")\n\tprint(n)\n')).toBe(0);
    expect(hits('\twait -= delta\n\tif wait <= 0.0:\n\t\twait = 2.0\n\t\tvar n := get_node_or_null("A")\n\t\tprint(n)\n')).toBe(0);
    expect(hits('\tif Input.is_action_just_pressed("ui_accept"):\n\t\tvar s: Script = load("res://main.gd")\n\t\tprint(s)\n')).toBe(0);
  });

  it("still reports what runs every frame", () => {
    // The gate is never closed, only when something was found, or by another statement than one that always runs.
    expect(hits('\tif not done:\n\t\tvar n := get_node_or_null("A")\n\t\tprint(n)\n')).toBe(1);
    expect(hits('\tif not done:\n\t\tvar n := get_node_or_null("A")\n\t\tif n:\n\t\t\tdone = true\n')).toBe(1);
    expect(hits('\tif done: return\n\tvar n := get_node_or_null("A")\n\tif n == null: return\n\tdone = true\n')).toBe(1);
    expect(hits('\twait -= delta\n\tif wait > 0.0:\n\t\tvar n := get_node_or_null("A")\n\t\tprint(n)\n')).toBe(1);
    expect(hits('\tif wait > 5.0 and done: return\n\tvar n := get_node_or_null("A")\n\twait = 0.0\n\tprint(n)\n')).toBe(1);
    expect(hits('\tvar s: Script = load("res://main.gd")\n\tprint(s)\n')).toBe(1);
  });
});
