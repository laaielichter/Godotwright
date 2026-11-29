import { describe, expect, it } from "vitest";
import { formatFinding } from "../src/review/format.js";
import { GODOT_CHECKED_RULES } from "../src/learn/learn.js";
import { reviewProject } from "../src/review/review.js";
import { makeProject } from "./helpers.js";

const PROJECT = '[application]\nconfig/name="T"\nrun/main_scene="res://main.tscn"\nconfig/features=PackedStringArray("4.7")\n';
const SCENE = '[gd_scene load_steps=2 format=3]\n[ext_resource type="Script" path="res://main.gd" id="1"]\n[node name="Main" type="Node"]\nscript = ExtResource("1")\n';

/** Formatted findings of the given rules for a throwaway project whose main.gd is `gd`. */
function findings(gd: string | string[], rules: string[], files: Record<string, string> = {}): string[] {
  const source = Array.isArray(gd) ? gd.join("\n") : gd;
  const root = makeProject({ "project.godot": PROJECT, ".gitignore": ".godot/\n", "main.tscn": SCENE, "main.gd": source, ...files });
  return reviewProject(root)
    .findings.filter((f) => rules.includes(f.rule))
    .map(formatFinding);
}

const MEMBER_RULES = ["api/unsafe-member", "api/unknown-member", "api/unknown-signal", "api/unknown-function"];

describe("a member named in a string (#219)", () => {
  const script = [
    "extends Node",
    "",
    "signal died",
    "",
    "func _ready() -> void:",
    "\tvar timer: Timer = Timer.new()",
    "\tadd_child(timer)",
    "\ttimer.strat()",
    '\ttimer.call("strat")',
    '\ttimer.call_deferred("strat")',
    '\ttimer.set("wait_tmie", 2.0)',
    '\ttimer.set_deferred("wait_tmie", 2.0)',
    '\tprint(timer.get("wait_tmie"))',
    '\ttimer.connect("timeoutt", _on_timeout)',
    '\tcall_deferred("_on_timeuot")',
    '\tconnect("dyed", _on_timeout)',
    "\tdied.emit()",
    "",
    "func _on_timeout() -> void:",
    "\tpass",
  ];

  it("never makes a name in a string an error of a rule that Godot's load check confirms", () => {
    // Godot loads these scripts and fails only when the line runs: an error would count as Godot contradicting the rule.
    const lines = findings(script, MEMBER_RULES).filter((l) => l.includes("(named in"));
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) expect(l.includes(": error [") && [...GODOT_CHECKED_RULES].some((r) => l.includes(`[${r}]`))).toBe(false);
  });

  it("checks the name like a member written as code, with the same suggestion", () => {
    expect(findings(script, MEMBER_RULES)).toEqual([
      'res://main.gd:16: error [api/unknown-signal] Signal "dyed" is not declared on this class or its parents. Did you mean: died?',
      'res://main.gd:8: warning [api/unsafe-member] Method "strat()" is not a member of Timer or of any class below it in Godot 4.7 or this project. Did you mean: start?',
      'res://main.gd:9: warning [api/unsafe-member] Method "strat" (named in call()) is not a member of Timer or of any class below it in Godot 4.7 or this project. Did you mean: start?',
      'res://main.gd:10: warning [api/unsafe-member] Method "strat" (named in call_deferred()) is not a member of Timer or of any class below it in Godot 4.7 or this project. Did you mean: start?',
      'res://main.gd:11: warning [api/unsafe-member] Property "wait_tmie" (named in set()) is not a member of Timer or of any class below it in Godot 4.7 or this project. Did you mean: wait_time?',
      'res://main.gd:12: warning [api/unsafe-member] Property "wait_tmie" (named in set_deferred()) is not a member of Timer or of any class below it in Godot 4.7 or this project. Did you mean: wait_time?',
      'res://main.gd:13: warning [api/unsafe-member] Property "wait_tmie" (named in get()) is not a member of Timer or of any class below it in Godot 4.7 or this project. Did you mean: wait_time?',
      'res://main.gd:14: warning [api/unknown-signal] Signal "timeoutt" (named in connect()) is not declared on Timer, its parents or any class below it in this project. Did you mean: timeout?',
      'res://main.gd:15: warning [api/unknown-function] Function "_on_timeuot()" (named in call_deferred()) does not exist in this script (Node), its parents or a script that extends it. Did you mean: _on_timeout?',
    ]);
  });

  it("says `does not exist` on a singleton, and names a member that is not a signal", () => {
    expect(
      findings(
        [
          "extends Node",
          "",
          "func _ready() -> void:",
          "\tvar timer := Timer.new()",
          '\tInput.call("is_action_presed", "jump")',
          '\ttimer.connect("start", _ready)',
          '\tself.connect("dyed", _ready)',
          '\tself.call("_redy")',
          '\tcall("_ready")',
          '\temit_signal("tree_entered")',
        ],
        MEMBER_RULES,
      ),
    ).toEqual([
      'res://main.gd:6: error [api/unknown-signal] "start" (named in connect()) is a method of Timer, not a signal.',
      'res://main.gd:7: error [api/unknown-signal] Signal "dyed" is not declared on this class or its parents.',
      'res://main.gd:5: warning [api/unknown-member] Method "is_action_presed" (named in call()) does not exist on Input in Godot 4.7. Did you mean: is_action_pressed, action_press?',
      'res://main.gd:8: warning [api/unknown-function] Function "_redy()" (named in call()) does not exist in this script (Node), its parents or a script that extends it. Did you mean: _ready?',
    ]);
  });

  it("stays quiet where the receiver's type or the name is not known", () => {
    expect(
      findings(
        [
          "extends Node",
          "",
          "@export var method_name := \"start\"",
          "",
          "func _ready() -> void:",
          '\tvar t = get_node("X")',
          '\tt.call("strat")',
          "\tvar timer := Timer.new()",
          "\ttimer.call(method_name)",
          '\ttimer.set("wait_" + method_name, 1.0)',
          "\tvar v: Variant = timer",
          '\tv.call("strat")',
          "\tvar o: Object = timer",
          '\to.call("take_damage")',
          "\tvar d := {}",
          '\tprint(d.get("strat"))',
          "\tvar c := func() -> void: pass",
          '\tc.call("strat")',
        ],
        MEMBER_RULES,
        { "enemy.gd": "extends Node2D\n\nfunc take_damage() -> void:\n\tpass\n" },
      ),
    ).toEqual([]);
  });

  it("treats Object and Node receivers as the code check does: a name no class or script has is reported", () => {
    expect(
      findings(["extends Node", "", "func _ready() -> void:", "\tvar o: Object = self", "\to.strat()", '\to.call("strat")'], MEMBER_RULES),
    ).toEqual([
      'res://main.gd:5: warning [api/unsafe-member] Method "strat()" is not a member of Object or of any class below it in Godot 4.7 or this project.',
      'res://main.gd:6: warning [api/unsafe-member] Method "strat" (named in call()) is not a member of Object or of any class below it in Godot 4.7 or this project.',
    ]);
  });

  it("does not check questions: has_method(), has_signal() and `in`", () => {
    expect(
      findings(
        [
          "extends Node",
          "",
          "func _ready() -> void:",
          "\tvar timer := Timer.new()",
          '\tif timer.has_method("strat"):',
          '\t\ttimer.call("strat")',
          '\tif timer.has_signal("timeoutt"):',
          '\t\ttimer.connect("timeoutt", _ready)',
          '\tprint("wait_tmie" in timer)',
        ],
        MEMBER_RULES,
      ),
    ).toEqual([]);
  });

  it("leaves paths, `script` and the names a script adds with _get(), _set() or _get_property_list() alone", () => {
    const base = ["class_name Base", "extends Node2D", "", "func f() -> void:", "\tpass"].join("\n");
    const sub = ["extends Base", "", "func _get(property: StringName) -> Variant:", "\treturn 1"].join("\n");
    const listed = ["class_name Listed", "extends Resource", "", "func _get_property_list() -> Array[Dictionary]:", "\treturn []"].join("\n");
    expect(
      findings(
        [
          "extends Node",
          "",
          "func _ready() -> void:",
          "\tvar s := Sprite2D.new()",
          '\ts.set("position:x", 4.0)',
          '\ts.set("material:shader_parameter/tint", Color.RED)',
          '\ts.set("metadata/id", 3)',
          '\tprint(s.get("script"))',
          "\tvar b: Base = Base.new()",
          '\tprint(b.get("anything"))',
          "\tvar l := Listed.new()",
          '\tl.set("anything", 1)',
        ],
        MEMBER_RULES,
        { "base.gd": base, "sub.gd": sub, "listed.gd": listed },
      ),
    ).toEqual([]);
  });

  it("accepts a name that a class below the static type has, a signal added at run time and a name older Godot 4 had", () => {
    const enemy = ["extends CharacterBody2D", "", "signal hurt", "", "var hp := 3", "", "func take_damage() -> void:", "\thp -= 1"].join("\n");
    expect(
      findings(
        [
          "extends Node",
          "",
          "func _ready() -> void:",
          "\tvar node: Node2D = Node2D.new()",
          '\tnode.call("take_damage")',
          '\tnode.set_deferred("hp", 0)',
          '\tnode.connect("hurt", _ready)',
          '\tnode.add_user_signal("spawned")',
          '\tnode.connect("spawned", _ready)',
          "\tvar graph := GraphEdit.new()",
          '\tgraph.call("get_zoom_hbox")',
        ],
        MEMBER_RULES,
        { "enemy.gd": enemy },
      ),
    ).toEqual([]);
  });

  it("stays quiet on a receiver of unsure type when the project has C# scripts", () => {
    expect(
      findings(["extends Node", "", "func _ready() -> void:", "\tvar node: Node2D = Node2D.new()", '\tnode.call("TakeDamage")'], MEMBER_RULES, {
        "Enemy.cs": "using Godot;\npublic partial class Enemy : Node2D { public void TakeDamage() {} }\n",
      }),
    ).toEqual([]);
  });

  it("names the Godot 4 signal for a Godot 3 one", () => {
    expect(
      findings(
        [
          "extends Node",
          "",
          "func _ready() -> void:",
          '\tget_tree().connect("network_peer_connected", _on_peer)',
          '\tget_tree().connect("connected_to_server", _ready)',
          "\tvar line := LineEdit.new()",
          '\tline.connect("text_entered", _on_text)',
          "\tvar tabs := TabBar.new()",
          '\ttabs.connect("tab_close", _on_peer)',
          "",
          "func _on_peer(_id: int) -> void:",
          "\tpass",
          "",
          "func _on_text(_text: String) -> void:",
          "\tpass",
        ],
        MEMBER_RULES,
      ),
    ).toEqual([
      'res://main.gd:4: error [api/unknown-signal] Signal "network_peer_connected" (named in connect()) is not declared on SceneTree, its parents or any class below it in this project. In Godot 4 it is a signal of MultiplayerAPI: multiplayer.peer_connected.',
      'res://main.gd:5: error [api/unknown-signal] Signal "connected_to_server" (named in connect()) is not declared on SceneTree, its parents or any class below it in this project. In Godot 4 it is a signal of MultiplayerAPI: multiplayer.connected_to_server.',
      'res://main.gd:7: error [api/unknown-signal] Signal "text_entered" (named in connect()) is not declared on LineEdit, its parents or any class below it in this project. In Godot 4 it is `text_submitted` (Godot 3 name).',
      // Godot's table says tab_closed, which no Godot 4 class has; src/api/renames.ts names TabBar's tab_close_pressed.
      'res://main.gd:9: error [api/unknown-signal] Signal "tab_close" (named in connect()) is not declared on TabBar, its parents or any class below it in this project. In Godot 4 it is `tab_close_pressed` (Godot 3 name).',
    ]);
  });

  it("reports a name once per line", () => {
    expect(findings(["extends Node", "", "func _ready() -> void:", '\tconnect("dyed", _ready); connect("dyed", _ready)'], MEMBER_RULES)).toEqual([
      'res://main.gd:4: error [api/unknown-signal] Signal "dyed" is not declared on this class or its parents.',
    ]);
  });
});

describe("api/wrong-argument-type (#196)", () => {
  const RULES = ["api/wrong-argument-type"];

  it("reports a literal of a kind the parameter can never take, with the parameter from the class reference", () => {
    expect(
      findings(
        [
          "extends Node",
          "",
          "var thread := Thread.new()",
          "",
          "func _ready() -> void:",
          "\tvar data := Resource.new()",
          '\tResourceSaver.save("user://data.tres", data)',
          "\tvar output := []",
          '\tOS.execute("ls", [], true, output)',
          '\tthread.start(self, "_work")',
          "",
          "func _work() -> void:",
          "\tpass",
        ],
        RULES,
      ),
    ).toEqual([
      'res://main.gd:7: error [api/wrong-argument-type] ResourceSaver.save() argument 1 is "resource: Resource" in Godot 4.7, but a String is passed. Godot 3 had save(path, resource); Godot 4 takes save(resource, path).',
      'res://main.gd:9: error [api/wrong-argument-type] OS.execute() argument 3 is "output: Array" in Godot 4.7, but a bool is passed. Godot 3 had the bool `blocking` here; remove it: execute(path, arguments, output).',
      'res://main.gd:10: error [api/wrong-argument-type] Thread.start() argument 1 is "callable: Callable" in Godot 4.7, but `self` is passed. Godot 3 had start(object, "method"); pass a Callable: start(_work) or start(_work.bind(arg)).',
    ]);
  });

  it("knows numbers for a String, a String for a number, `self` for an unrelated class and static calls", () => {
    expect(
      findings(
        [
          "extends Node",
          "",
          "func _ready() -> void:",
          '\tvar f := FileAccess.open("user://log.txt", FileAccess.WRITE)',
          "\tf.store_line(5)",
          '\tget_tree().change_scene_to_packed("res://next.tscn")',
          "\tResourceSaver.save(self)",
          "\tprint(JSON.parse_string(-1))",
          '\tif get_tree().is_connected("node_added", self, "_ready"):',
          "\t\tpass",
          '\tvar t := Timer.new()',
          '\tt.start("2")',
        ],
        RULES,
      ),
    ).toEqual([
      'res://main.gd:5: error [api/wrong-argument-type] FileAccess.store_line() argument 1 is "line: String" in Godot 4.7, but an int is passed.',
      'res://main.gd:6: error [api/wrong-argument-type] SceneTree.change_scene_to_packed() argument 1 is "packed_scene: PackedScene" in Godot 4.7, but a String is passed.',
      'res://main.gd:7: error [api/wrong-argument-type] ResourceSaver.save() argument 1 is "resource: Resource" in Godot 4.7, but `self` is passed. Godot 3 had save(path, resource); Godot 4 takes save(resource, path).',
      'res://main.gd:8: error [api/wrong-argument-type] JSON.parse_string() argument 1 is "json_string: String" in Godot 4.7, but an int is passed.',
      'res://main.gd:9: error [api/wrong-argument-type] Object.is_connected() argument 2 is "callable: Callable" in Godot 4.7, but `self` is passed. Godot 3 had is_connected("signal", target, "method"); pass a Callable: is_connected("signal", target.method).',
      'res://main.gd:12: error [api/wrong-argument-type] Timer.start() argument 1 is "time_sec: float" in Godot 4.7, but a String is passed.',
    ]);
  });

  it("stays quiet for the Godot 4 forms and every conversion GDScript makes", () => {
    const saver = ["class_name Saver", "extends RefCounted", "", "func save(path: String, what: Resource) -> void:", "\tprint(path, what)"].join("\n");
    expect(
      findings(
        [
          "extends Node",
          "",
          "var thread := Thread.new()",
          "",
          "func _ready() -> void:",
          "\tvar data := Resource.new()",
          '\tResourceSaver.save(data, "user://data.tres")',
          "\tvar output := []",
          '\tOS.execute("ls", [], output)',
          "\tthread.start(_work)",
          "\tthread.start(_work.bind(1))",
          "\tvar t := Timer.new()",
          "\tt.start(1)",
          '\tprint(get_node("X"), has_node(^"Y"))',
          '\tprint(Input.is_action_pressed("ui_accept"), Input.is_action_pressed(&"ui_accept", 1))',
          '\tvar path := "user://x.tres"',
          "\tResourceSaver.save(data, path)",
          "\tvar s := Saver.new()",
          '\ts.save("user://x.tres", data)',
          "\tadd_child(self)",
          "\tvar tw := create_tween()",
          '\ttw.tween_property(self, "name", "x", 1)',
          '\tprint(PackedStringArray(["a"]), null)',
          "\tset_process(1)",
          "",
          "func _work(_x := 0) -> void:",
          "\tpass",
        ],
        RULES,
        { "saver.gd": saver },
      ),
    ).toEqual([]);
  });

  it("does not judge a local declared without a type, or a line that is reported as Godot 3 syntax", () => {
    expect(
      findings(
        [
          "extends Node",
          "",
          "func _ready() -> void:",
          "\tvar t = Thread.new()",
          "\tt.start(self)",
          "\tvar button := Button.new()",
          '\tbutton.connect("pressed", self, "_ready")',
        ],
        RULES,
      ),
    ).toEqual([]);
  });
});

describe("Godot 3 property and constant names written bare (#189)", () => {
  const RULES = ["api/unknown-member"];
  const CONTROL_SCENE = '[gd_scene load_steps=2 format=3]\n[ext_resource type="Script" path="res://main.gd" id="1"]\n[node name="Main" type="Control"]\nscript = ExtResource("1")\n';

  it("reports them like self.rect_size, with the Godot 4 name", () => {
    expect(
      findings(
        [
          "extends Control",
          "",
          "func _ready() -> void:",
          "\trect_position = Vector2(10, 10)",
          "\tvar min_size := rect_min_size",
          "\tself.rect_size = Vector2(100, 50)",
          '\thint_tooltip = "Hi"',
          "\tprint(min_size, rect_scale.x)",
          "",
          "func _gui_input(event: InputEvent) -> void:",
          "\tif event is InputEventMouseButton and event.button_index == BUTTON_LEFT:",
          "\t\taccept_event()",
        ],
        RULES,
        { "main.tscn": CONTROL_SCENE },
      ),
    ).toEqual([
      'res://main.gd:4: error [api/unknown-member] "rect_position" does not exist on res://main.gd in Godot 4.7. In Godot 4 it is `position` (Godot 3 name).',
      'res://main.gd:5: error [api/unknown-member] "rect_min_size" does not exist on res://main.gd in Godot 4.7. In Godot 4 it is `custom_minimum_size` (Godot 3 name).',
      'res://main.gd:6: error [api/unknown-member] "rect_size" does not exist on res://main.gd in Godot 4.7. In Godot 4 it is `size` (Godot 3 name).',
      'res://main.gd:7: error [api/unknown-member] "hint_tooltip" does not exist on res://main.gd in Godot 4.7. In Godot 4 it is `tooltip_text` (Godot 3 name).',
      'res://main.gd:8: error [api/unknown-member] "rect_scale" does not exist on res://main.gd in Godot 4.7. In Godot 4 it is `scale` (Godot 3 name).',
      'res://main.gd:11: error [api/unknown-member] "BUTTON_LEFT" does not exist on res://main.gd in Godot 4.7. In Godot 4 it is `MOUSE_BUTTON_LEFT` (Godot 3 name).',
    ]);
  });

  it("stays quiet for a member, local, parameter, loop, match or lambda variable of that name, and in strings and comments", () => {
    expect(
      findings(
        [
          "extends Control",
          "",
          "var rect_position := Vector2.ZERO",
          "",
          "func _ready() -> void:",
          "\tvar rect_size := Vector2.ONE",
          "\tprint(rect_position, rect_size)",
          "\tfor rect_scale in [1, 2]:",
          "\t\tprint(rect_scale)",
          "\tmatch [1, 2]:",
          "\t\t[var rect_rotation, var hint_tooltip]:",
          "\t\t\tprint(rect_rotation, hint_tooltip)",
          "\tvar f := func(rect_pivot_offset): return rect_pivot_offset",
          '\tprint(f, "rect_min_size") # rect_min_size',
          "\tif f:",
          "\t\tvar rect_clip_content := true",
          "\t\tprint(rect_clip_content)",
          "\telse:",
          "\t\tprint(margin_left)",
          "\tvar margin_left := 0",
          "",
          "func f(rect_global_position: Vector2) -> void:",
          "\tprint(rect_global_position)",
        ],
        RULES,
        { "main.tscn": CONTROL_SCENE },
      ),
    ).toEqual([]);
  });

  it("stays quiet when the class has no Godot 4 member of that name, its base is unknown, or it defines _get()", () => {
    expect(findings(["extends Node", "", "func _ready() -> void:", "\trect_position = Vector2.ZERO"], RULES)).toEqual([]);
    // Godot 3's `export var` declares the name too (and is reported as Godot 3 syntax on its own).
    expect(findings(["extends Node2D", "", "export var translation := Vector2.ZERO", "", "func _ready() -> void:", "\tprint(translation)"], RULES)).toEqual([]);
    expect(findings(['extends "res://missing.gd"', "", "func _ready() -> void:", "\trect_position = Vector2.ZERO"], RULES)).toEqual([]);
    expect(
      findings(
        ["extends Control", "", "func _get(_p: StringName) -> Variant:", "\treturn null", "", "func _ready() -> void:", "\tprint(rect_position)"],
        RULES,
        { "main.tscn": CONTROL_SCENE },
      ),
    ).toEqual([]);
  });
});

describe("api/zero-impulse (#198)", () => {
  const RULES = ["api/zero-impulse"];

  it("warns when the impulse is a zero vector and a position is given", () => {
    expect(
      findings(
        [
          "extends RigidBody3D",
          "",
          "@export var body: RigidBody2D",
          "",
          "func _ready() -> void:",
          "\tapply_impulse(Vector3.ZERO, Vector3(0, 10, 0))",
          "\tbody.apply_impulse(Vector2(), Vector2(0, -50))",
          "",
          "func _integrate_forces(state: PhysicsDirectBodyState3D) -> void:",
          "\tstate.apply_impulse(Vector3(0, 0, 0.0), Vector3.UP)",
        ],
        RULES,
      ),
    ).toEqual([
      "res://main.gd:6: warning [api/zero-impulse] apply_impulse(Vector3.ZERO, Vector3(0, 10, 0)) applies no impulse: in Godot 4.7 the first argument is the impulse, apply_impulse(impulse, position). Godot 3 had apply_impulse(position, impulse); with the position at zero this is apply_impulse(Vector3(0, 10, 0)).",
      "res://main.gd:7: warning [api/zero-impulse] apply_impulse(Vector2(), Vector2(0, -50)) applies no impulse: in Godot 4.7 the first argument is the impulse, apply_impulse(impulse, position). Godot 3 had apply_impulse(position, impulse); with the position at zero this is apply_impulse(Vector2(0, -50)).",
      "res://main.gd:10: warning [api/zero-impulse] apply_impulse(Vector3(0, 0, 0.0), Vector3.UP) applies no impulse: in Godot 4.7 the first argument is the impulse, apply_impulse(impulse, position). Godot 3 had apply_impulse(position, impulse); with the position at zero this is apply_impulse(Vector3.UP).",
    ]);
  });

  it("stays quiet for a non-zero impulse, a zero position, one argument, central impulses and a script's own apply_impulse()", () => {
    expect(
      findings(
        [
          "extends RigidBody3D",
          "",
          "func _ready() -> void:",
          "\tapply_impulse(Vector3(0, 0.5, 0), Vector3.UP * 4.0)",
          "\tapply_impulse(Vector3.UP * 4.0, Vector3.ZERO)",
          "\tapply_impulse(Vector3.ZERO)",
          "\tapply_impulse(Vector3.ZERO, Vector3())",
          "\tapply_central_impulse(Vector3.UP)",
          "\tvar soft := SoftBody3D.new()",
          "\tsoft.apply_impulse(0, Vector3.UP)",
        ],
        RULES,
      ),
    ).toEqual([]);
    expect(
      findings(["extends Node", "", "func apply_impulse(a: Vector3, b: Vector3) -> void:", "\tprint(a, b)", "", "func _ready() -> void:", "\tapply_impulse(Vector3.ZERO, Vector3.UP)"], RULES),
    ).toEqual([]);
  });
});
