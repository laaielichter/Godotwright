import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GodotApi } from "../src/api/api.js";
import { formatMigration, migrateProject, migrateScript } from "../src/migrate/migrate.js";
import { reviewProject } from "../src/review/review.js";
import { FIXTURES, makeProject, runCli } from "./helpers.js";

const api = GodotApi.load();
const code = (s: string) => migrateScript(s, api).code;
const PROJECT = '[application]\nconfig/name="T"\nconfig/features=PackedStringArray("4.7")\n';

describe("migrate a script", () => {
  it("rewrites the messy fixture so the review finds no Godot 3 code except what needs a hand", () => {
    const source = readFileSync(`${FIXTURES}/messy/scripts/old_player.gd`, "utf8");
    const m = migrateScript(source, api);
    expect(m.code).toContain("extends CharacterBody2D");
    expect(m.code).toContain("@export var speed");
    expect(m.code).toContain("@onready var sprite = $Sprite");
    expect(m.code).not.toContain("$Sprite2D");
    expect(m.code).toContain("body_entered.connect(self._on_body_entered)");
    expect(m.code).toContain("await get_tree().create_timer(1.0).timeout");
    expect(m.code).toContain("deg_to_rad(90)");
    expect(m.code).toContain("Time.get_ticks_msec()");
    expect(m.code).toContain("change_scene_to_file(");
    expect(m.code).toContain("items.is_empty()");
    expect(m.changes.length).toBeGreaterThanOrEqual(9);
    expect(m.left.map((l) => l.message).join(" ")).toContain("move_and_slide() takes no arguments");
    const root = makeProject({ "project.godot": PROJECT, "old_player.gd": m.code });
    const godot3 = reviewProject(root).findings.filter((f) => f.rule === "api/godot3-syntax" || f.message.includes("Godot 3 name") || f.message.includes("In Godot 4 use"));
    expect(godot3).toEqual([]);
  });

  it("is idempotent: a migrated script needs no further change", () => {
    const source = readFileSync(`${FIXTURES}/messy/scripts/old_player.gd`, "utf8");
    const once = migrateScript(source, api);
    const twice = migrateScript(once.code, api);
    expect(twice.changes).toEqual([]);
    expect(twice.code).toBe(once.code);
  });

  it("leaves strings, comments and node paths alone", () => {
    const src = 'var s = "export var x; yield(a, b); KinematicBody2D"  # onready var deg2rad(1)\nvar n = $Sprite/KinematicBody2D\nvar u = %Sprite\n';
    const m = migrateScript(src, api);
    expect(m.code).toBe(src);
    expect(m.changes).toEqual([]);
  });

  it("converts export hints it understands and reports the ones it drops", () => {
    expect(code("export(int) var hp = 3")).toBe("@export var hp: int = 3");
    expect(code("export(int, 0, 10) var speed = 5")).toBe("@export_range(0, 10) var speed: int = 5");
    expect(code("export(String, FILE, \"*.png\") var icon")).toBe('@export_file("*.png") var icon: String');
    expect(code("export(String, MULTILINE) var text")).toBe("@export_multiline var text: String");
    expect(code("export(Array, PackedScene) var scenes")).toBe("@export var scenes: Array[PackedScene]");
    expect(code("export(PoolStringArray) var names")).toBe("@export var names: PackedStringArray");
    expect(code("export(int, \"A\", \"B\") var mode = 0")).toBe('@export_enum("A", "B") var mode: int = 0');
    expect(code("export(int, FLAGS, \"Fire\", \"Water\") var elements = 0")).toBe('@export_flags("Fire", "Water") var elements: int = 0');
    expect(code("export(Color, RGB) var tint")).toBe("@export_color_no_alpha var tint: Color");
    expect(code("export(Color, RGBA) var tint")).toBe("@export var tint: Color");
    expect(code("export(int, LAYERS_2D_PHYSICS) var mask = 1")).toBe("@export_flags_2d_physics var mask: int = 1");
    expect(code("export(int, LAYERS_3D_NAVIGATION) var nav")).toBe("@export_flags_3d_navigation var nav: int");
    expect(code("export(float, EXP, 100, 1000, 20) var e")).toBe('@export_range(100, 1000, 20, "exp") var e: float');
    expect(code("export(float, EASE) var ease")).toBe("@export_exp_easing var ease: float");
    for (const hint of ["Color, RGB", "Color, RGBA", "int, LAYERS_2D_RENDER", "float, EXP, 1, 10", "float, EASE"]) {
      expect(migrateScript(`export(${hint}) var x`, api).left).toEqual([]);
    }
    const m = migrateScript("export(NodePath, HELLO) var target", api);
    expect(m.code).toBe("@export var target: NodePath");
    expect(m.left[0]?.message).toContain("export hint");
  });

  it("converts GLOBAL file and dir hints, String enums and one-number ranges", () => {
    expect(code('export(String, FILE, GLOBAL, "*.png") var p')).toBe('@export_global_file("*.png") var p: String');
    expect(code("export(String, FILE, GLOBAL) var p")).toBe("@export_global_file var p: String");
    expect(code("export(String, DIR, GLOBAL) var d")).toBe("@export_global_dir var d: String");
    expect(code('export(String, "Rebecca", "Mary", "Leah") var n')).toBe('@export_enum("Rebecca", "Mary", "Leah") var n: String');
    expect(code("export(int, 20) var i")).toBe("@export_range(0, 20) var i: int");
    expect(code("export(float, 1.5) var f")).toBe("@export_range(0, 1.5) var f: float");
    // The project-scoped and already-working forms stay as they are.
    expect(code('export(String, FILE, "*.png") var icon')).toBe('@export_file("*.png") var icon: String');
    expect(code("export(String, DIR) var d")).toBe("@export_dir var d: String");
    expect(code('export(int, "A", "B") var mode = 0')).toBe('@export_enum("A", "B") var mode: int = 0');
    expect(code("export(int, 0, 10) var speed = 5")).toBe("@export_range(0, 10) var speed: int = 5");
  });

  it("rewrites signals and callables with their arguments", () => {
    expect(code('timer.connect("timeout", self, "_on_timeout")')).toBe("timer.timeout.connect(self._on_timeout)");
    expect(code('connect("hit", self, "_on_hit", [1, "a"])')).toBe('hit.connect(self._on_hit.bind(1, "a"))');
    expect(code('$Button.connect("pressed", self, "_go", [], CONNECT_ONESHOT)')).toBe("$Button.pressed.connect(self._go, CONNECT_ONE_SHOT)");
    expect(code('if is_connected("done", self, "_x"):')).toBe("if done.is_connected(self._x):");
    expect(code('emit_signal("scored", points, who)')).toBe("scored.emit(points, who)");
    expect(code('var f = funcref(self, "run")')).toBe("var f = self.run");
    expect(code('yield(get_tree(), "idle_frame")')).toBe("await get_tree().process_frame");
    expect(code('yield($Anim, "animation_finished")')).toBe("await $Anim.animation_finished");
    expect(code('get_node("Area").connect("body_entered", self, "_on")')).toBe('get_node("Area").body_entered.connect(self._on)');
    const dynamic = migrateScript("connect(sig_name, self, method_name)", api);
    expect(dynamic.code).toBe("connect(sig_name, self, method_name)");
    expect(dynamic.left[0]?.message).toContain("dynamic");
  });

  it("replaces a multi-line Tween track and its start with one running Tween (#351)", () => {
    const source = '$Tween.interpolate_property(self, "position",\n\t\tposition, Vector2(1, 1), 0.5, Tween.TRANS_SINE, Tween.EASE_IN)\n$Tween.start()\n';
    const m = migrateScript(source, api);
    expect(m.code).toBe('var tween = create_tween()\ntween.tween_property(self, "position", Vector2(1, 1), 0.5) \\\n\t\t.from(position).set_trans(Tween.TRANS_SINE).set_ease(Tween.EASE_IN)\n');
    expect(m.left).toEqual([]);
    expect(m.changes).toHaveLength(1);
    expect(migrateScript(m.code, api)).toEqual({ code: m.code, changes: [], left: [] });
  });

  it("runs tracks together, keeping nested arguments, current values, delays and fresh local names", () => {
    const head = "extends Node2D\nfunc move(tween):\n";
    const source = head + [
      '\t$Tween.interpolate_property(self, "position:x", 0, pick([1, 2], "a,b"), 1, \\',
      '\t\t\tTween.TRANS_SINE, Tween.EASE_OUT, wait_time(1, 2))',
      '\t$Tween.interpolate_property($Sprite, "modulate", null, Color.red, 2)',
      "\t$Tween.start()",
      '\t$Tween.interpolate_property(self, "rotation", 0, deg2rad(90), 1)',
      "\t$Tween.start()",
      "\tmove_and_slide(v)",
    ].join("\n");
    const m = migrateScript(source, api);
    expect(m.code).toBe(head + [
      "\tvar tween2 = create_tween().set_parallel()",
      '\ttween2.tween_property(self, "position:x", pick([1, 2], "a,b"), 1) \\',
      "\t\t\t.from(0).set_trans(Tween.TRANS_SINE).set_ease(Tween.EASE_OUT).set_delay(wait_time(1, 2))",
      '\ttween2.tween_property($Sprite, "modulate", Color.RED, 2)',
      "\tvar tween3 = create_tween()",
      '\ttween3.tween_property(self, "rotation", deg_to_rad(90), 1).from(0)',
      "\tmove_and_slide(v)",
    ].join("\n"));
    expect(m.left.map((l) => l.line)).toEqual([9]);
    expect(migrateScript(m.code, api)).toEqual({ code: m.code, changes: [], left: m.left });
  });

  it("keeps CRLF, space indentation and migrated line numbers when a long Tween call shrinks", () => {
    const head = "extends RigidBody2D\r\nfunc go():\r\n";
    const source = head + '    $Tween.interpolate_property(\r\n        self, "rotation",\r\n        0, 1, 2,\r\n    )\r\n    $Tween.start()\r\n    mode = MODE_RIGID\r\n    $Tween.stop_all()';
    const m = migrateScript(source, api);
    expect(m.code).toBe(head + '    var tween = create_tween()\r\n    tween.tween_property(self, "rotation", 1, 2) \\\r\n            .from(0)\r\n    freeze = false\r\n    $Tween.stop_all()');
    expect(m.left.map((l) => l.line)).toEqual([7]);
    expect(migrateScript(m.code, api).changes).toEqual([]);
  });

  it("keeps incomplete or mixed Tween groups intact, including the last track before start", () => {
    const track = '$Tween.interpolate_property(self, "position:x", 0, 1, 1)';
    for (const source of [
      track,
      track + "\n$Other.start()",
      track + "\n\t$Tween.start()",
      track + "\nprint(1)\n" + track + "\n$Tween.start()",
      "var ok = " + track + "\n$Tween.start()",
      "func create_tween(): pass\nfunc go():\n\t" + track + "\n\t$Tween.start()",
      '$Tween.interpolate_property(self, "x", 0, 1)\n' + track + "\n$Tween.start()",
      '$Tween.interpolate_method(self, "go", 0, 1, 1)\n' + track + "\n$Tween.start()",
      '$Tween.interpolate_property(self, "x", # keep this\n\t0, 1, 1)\n$Tween.start()',
    ]) {
      const m = migrateScript(source, api);
      expect(m.code).toBe(source);
      expect(m.changes).toEqual([]);
      expect(m.left.map((l) => l.message).join(" ")).toContain("tween_property(");
      expect(migrateScript(m.code, api)).toEqual(m);
    }
  });

  it("shows the new Tween methods and signal without rewriting a wait or connection to the removed node", () => {
    const source = [
      '$Tween.interpolate_method(self, "go", 0, 1, 1)',
      '$Tween.connect("tween_all_completed", self, "done")',
      'yield($Tween, "tween_all_completed")',
      "$Tween.stop_all()",
    ].join("\n");
    const m = migrateScript(source, api);
    expect(m.code).toBe(source);
    expect(m.changes).toEqual([]);
    expect(m.left.map((l) => l.line)).toEqual([1, 2, 3, 4]);
    expect(m.left[0]?.message).toContain("tween_method(");
    expect(m.left[1]?.message).toContain("tween.finished.connect(");
    expect(m.left[2]?.message).toContain("await tween.finished");
    expect(m.left[3]?.message).toContain("tween.kill()");
  });

  it("ignores a project's own Tween class, functions and look-alikes in strings and comments", () => {
    const source = [
      "class Tween:",
      "\tfunc interpolate_property(a, b, c, d, e): pass",
      "\tfunc start(): pass",
      "func interpolate_method(): pass",
      "func stop_all(): pass",
      "func go():",
      "\tvar tween = Tween.new()",
      '\ttween.interpolate_property(self, "x", 0, 1, 1)',
      "\ttween.start()",
      "\tinterpolate_method()",
      "\tself.stop_all()",
      "\t# $Tween.stop_all()",
      '\tvar s = """\n$Tween.interpolate_property(self, "x", 0, 1, 1)\n$Tween.start()\n"""',
    ].join("\n");
    expect(migrateScript(source, api)).toEqual({ code: source, changes: [], left: [] });
    expect(code('$Tween.connect("ready", self, "go")')).toBe("$Tween.ready.connect(self.go)");
  });

  it("rewrites call_func(), call_funcv() and sort_custom() with the method they name", () => {
    expect(code("handler.call_func(1, 2)")).toBe("handler.call(1, 2)");
    expect(code("values.call_funcv([1, 2])")).toBe("values.callv([1, 2])");
    expect(code('scores.sort_custom(self, "_by_value")')).toBe("scores.sort_custom(self._by_value)");
    expect(code('scores.sort_custom(helper, "compare")')).toBe("scores.sort_custom(helper.compare)");
    expect(code("scores.sort_custom(self._by_value)")).toBe("scores.sort_custom(self._by_value)");
    // A function the script defines itself and a comment stay.
    expect(code("func call_func():\n\tpass\n\nfunc go():\n\tcall_func()")).toContain("\tcall_func()");
    expect(code('# sort_custom(self, "x")')).toBe('# sort_custom(self, "x")');
    // A dynamic method name cannot be rewritten: the report names the Godot 4 form.
    const dynamic = migrateScript("scores.sort_custom(self, method_name)", api);
    expect(dynamic.code).toBe("scores.sort_custom(self, method_name)");
    expect(dynamic.left.map((l) => l.message).join(" ")).toContain("sort_custom() takes a Callable");

    // The issue's reproduction: migrate --write leaves no wrong-arguments or unknown-member finding behind.
    const source = [
      "extends Node",
      "",
      "var scores := [3, 1, 2]",
      "",
      "func _ready():",
      '	scores.sort_custom(self, "_by_value")',
      '	var handler = funcref(self, "_by_value")',
      "	print(handler.call_func(1, 2))",
      "",
      "func _by_value(a, b):",
      "	return a < b",
      "",
    ].join("\n");
    const migrated = migrateScript(source, api);
    const root = makeProject({ "project.godot": PROJECT, "sorter.gd": migrated.code });
    const findings = reviewProject(root).findings.filter((f) => f.rule === "api/wrong-arguments" || f.rule === "api/unknown-member");
    expect(findings).toEqual([]);
    expect(migrateScript(migrated.code, api).changes).toEqual([]);
  });

  it("rewrites to_json, parse_json, ColorN and polar2cartesian (#144)", () => {
    expect(code("var text = to_json(data)")).toBe('var text = JSON.stringify(data, "", false)');
    expect(code("var val = parse_json(text)")).toBe("var val = JSON.parse_string(text)");
    expect(code('var c1 = ColorN("red")')).toBe('var c1 = Color("red")');
    expect(code('var c2 = ColorN("red", 0.5)')).toBe('var c2 = Color("red", 0.5)');
    expect(code("var v = polar2cartesian(10, PI)")).toBe("var v = (Vector2.from_angle(PI) * 10)");

    // Look-alikes left alone:
    expect(code("var t = data.to_json()")).toBe("var t = data.to_json()");
    expect(code("func to_json():\n\treturn {}\nfunc go():\n\tvar x = to_json()")).toBe("func to_json():\n\treturn {}\nfunc go():\n\tvar x = to_json()");

    // cartesian2polar gets a TO DO:
    const polar = migrateScript("var p = cartesian2polar(1, 2)", api);
    expect(polar.code).toBe("var p = cartesian2polar(1, 2)");
    expect(polar.left[0]?.message).toContain("cartesian2polar(x, y) is gone in Godot 4");

    // Reviewing migrated code gives no api/unknown-function for rewritten functions
    const script = `extends Node\nfunc test():\n\tvar text = to_json({"a": 1})\n\tvar val = parse_json(text)\n\tvar c = ColorN("red", 0.5)\n\tvar v = polar2cartesian(10.0, 1.0)\n`;
    const migrated = migrateScript(script, api);
    const root = makeProject({ "project.godot": PROJECT, "test.gd": migrated.code });
    const findings = reviewProject(root).findings.filter((f) => f.rule === "api/unknown-function");
    expect(findings).toEqual([]);
  });

  it("rewrites JSON.print and JSON.parse(s).result (#161)", () => {
    expect(code("var text = JSON.print(data)")).toBe('var text = JSON.stringify(data, "", false)');
    expect(code('var text2 = JSON.print(data, "\\t")')).toBe('var text2 = JSON.stringify(data, "\\t", false)');
    expect(code('var text3 = JSON.print(data, "\\t", true)')).toBe('var text3 = JSON.stringify(data, "\\t", true)');
    expect(code("var text4 = JSON.print(data, indent, sort)")).toBe("var text4 = JSON.stringify(data, indent, sort)");

    expect(code("var value = JSON.parse(text).result")).toBe("var value = JSON.parse_string(text)");

    // Look-alikes left alone:
    expect(code('print("hello")')).toBe('print("hello")');
    expect(code('logger.print("hello")')).toBe('logger.print("hello")');

    // JSON.parse(x) without .result gets a TO DO:
    const parseOnly = migrateScript("var res = JSON.parse(text)", api);
    expect(parseOnly.code).toBe("var res = JSON.parse(text)");
    expect(parseOnly.left[0]?.message).toContain("JSON.parse() returns an Error in Godot 4");

    // Idempotent:
    const once = migrateScript('var s = JSON.print(d)\nvar v = JSON.parse(t).result', api);
    const twice = migrateScript(once.code, api);
    expect(twice.changes).toEqual([]);
    expect(twice.code).toBe(once.code);

    // Review hint for JSON.print:
    const unmigrated = makeProject({ "project.godot": PROJECT, "test.gd": "extends Node\nfunc f():\n\tJSON.print({})\n" });
    const review = reviewProject(unmigrated).findings.filter((f) => f.message.includes("JSON.stringify"));
    expect(review.length).toBeGreaterThanOrEqual(1);
  });

  it("renames only Godot 3 names that do not exist in Godot 4 or in the script", () => {
    expect(code("var r = rand_range(1, 2)\nvar s = stepify(x, 0.5)\nvar b = BUTTON_LEFT")).toBe("var r = randf_range(1, 2)\nvar s = snapped(x, 0.5)\nvar b = MOUSE_BUTTON_LEFT");
    // `empty` is this script's own function: it stays.
    expect(code("func empty():\n\tpass\n\nfunc go():\n\tif empty():\n\t\tpass")).toContain("if empty():");
    // Super calls and the tool annotation.
    expect(code("tool\nextends Node\nfunc _ready():\n\t._ready()")).toBe("@tool\nextends Node\nfunc _ready():\n\tsuper._ready()");
    // A Godot 4 node path or a user class named like a Godot 3 class stays.
    expect(code("class_name Spatial\nvar a = Spatial.new()")).toBe("class_name Spatial\nvar a = Spatial.new()");
  });

  it("renames the named colours of Godot 3 to the Godot 4 constants (#193)", () => {
    const old = "var a := Color.red\nvar b := Color.darkred\nmodulate = Color.white\nvar c := Color.aliceblue\nvar d := Color.transparent\n";
    const migrated = migrateScript(`extends Node2D\n\nfunc _ready():\n${old.replace(/^/gm, "\t")}`, api);
    expect(migrated.code).toContain("var a := Color.RED\n");
    expect(migrated.code).toContain("var b := Color.DARK_RED\n");
    expect(migrated.code).toContain("modulate = Color.WHITE\n");
    expect(migrated.code).toContain("var c := Color.ALICE_BLUE\n");
    expect(migrated.code).toContain("var d := Color.TRANSPARENT\n");
    expect(migrated.changes.length).toBe(5);

    // Migrating the result again changes nothing, and the review has nothing to say about the colours.
    const again = migrateScript(migrated.code, api);
    expect(again.changes).toEqual([]);
    expect(again.code).toBe(migrated.code);
    const root = makeProject({ "project.godot": PROJECT, "c.gd": migrated.code });
    expect(reviewProject(root).findings.filter((f) => f.rule === "api/unknown-member")).toEqual([]);

    // GDScript skips the whitespace around the dot.
    expect(code("var a = Color . red\nvar b = Color. darkred")).toBe("var a = Color.RED\nvar b = Color.DARK_RED");
    expect(code("var a = other . Color.red")).toBe("var a = other . Color.red");

    // What a colour name is followed by does not matter; a call, a string, a comment and the Godot 4 names stay.
    expect(code("var a = Color.red.darkened(0.2)\ndraw_rect(r, Color.red)")).toBe("var a = Color.RED.darkened(0.2)\ndraw_rect(r, Color.RED)");
    for (const same of [
      "var a = Color.from_hsv(0.5, 1.0, 1.0)",
      'var b = Color.html("#ff0000")',
      "var c = Color.RED",
      'var d = "Color.red"',
      "var e = 1 # Color.red",
      "var f = Color.nothing_like_a_colour",
      "var g = other.Color.red",
    ]) {
      expect(code(same)).toBe(same);
    }
    // A project class named Color is not the engine's.
    expect(code("class_name Color\nvar a = Color.red")).toBe("class_name Color\nvar a = Color.red");
    // After a binary operator it is the class; after a node-path prefix it is a node name.
    expect(code('var s = "%s"%Color.red')).toBe('var s = "%s"%Color.RED');
    expect(code("var tint = Color(0.5, 0.5, 0.5)/Color.white")).toBe("var tint = Color(0.5, 0.5, 0.5)/Color.WHITE");
    expect(code("var a = x/Color.red\nvar b = x % Color.red")).toBe("var a = x/Color.RED\nvar b = x % Color.RED");
    for (const same of ["var a = $Panel/Color.red", "var b = $A/B/Color.red", "var c = %Color.red", "var d = ($Hud/Color.red)", "var e = (%Color.red)"]) {
      expect(code(same)).toBe(same);
    }
    // `match %Color.red:` starts an expression with a unique node name, like `return %Color.red`.
    for (const same of ["match %Color.red:", "\tmatch %Color.red:"]) {
      expect(code(same)).toBe(same);
    }
    // A node path can hold any Unicode letter; after a Unicode operand the `%` is still the modulo operator.
    expect(code("var a = $Café/Color.red\nvar b = $Ünï/B/Color.red")).toBe("var a = $Café/Color.red\nvar b = $Ünï/B/Color.red");
    expect(code("var a = café % Color.red")).toBe("var a = café % Color.RED");
    // A line that goes on from the one before keeps what that line ended with: a member access or a node path.
    expect(code("var a = foo(other.\n\tColor.red)")).toBe("var a = foo(other.\n\tColor.red)");
    expect(code("var a = foo(other .\n\tColor.red)")).toBe("var a = foo(other .\n\tColor.red)");
    expect(code("var a = foo($Hud/\n\tColor.red)")).toBe("var a = foo($Hud/\n\tColor.red)");
    expect(code("var a = foo(1,\n\tColor.red)")).toBe("var a = foo(1,\n\tColor.RED)");
  });

  it("passes a single ray query with the mask before the excluded RIDs (#350)", () => {
    const source = "extends KinematicBody2D\nfunc cast(space, from, to):\n\tvar hit = space.intersect_ray(from, to, [self], 1) # keep\n\treturn hit\n";
    const m = migrateScript(source, api);
    expect(m.code).toBe("extends CharacterBody2D\nfunc cast(space, from, to):\n\tvar hit = space.intersect_ray(PhysicsRayQueryParameters2D.create(from, to, 1, [get_rid()])) # keep\n\treturn hit\n");
    expect(m.left).toEqual([]);
    expect(migrateScript(m.code, api)).toEqual({ code: m.code, changes: [], left: [] });
  });

  it("uses the receiver's world or type, even for the same local name in another function", () => {
    const source = [
      "extends Node",
      "func flat():",
      "\tvar s := get_world_2d().direct_space_state",
      "\treturn s.intersect_ray(a, b)",
      "func deep():",
      "\tvar s = get_world().direct_space_state",
      "\treturn s.intersect_ray(a, b, [other.get_rid()])",
      "func typed(state: Physics2DDirectSpaceState):",
      "\treturn state.intersect_ray(a, b, [], layers(1, 2))",
    ].join("\n");
    const m = migrateScript(source, api);
    expect(m.code).toContain("s.intersect_ray(PhysicsRayQueryParameters2D.create(a, b, 2147483647))");
    expect(m.code).toContain("s.intersect_ray(PhysicsRayQueryParameters3D.create(a, b, 2147483647, [other.get_rid()]))");
    expect(m.code).toContain("state.intersect_ray(PhysicsRayQueryParameters2D.create(a, b, layers(1, 2), []))");
    expect(m.left).toEqual([]);
    expect(migrateScript(m.code, api).changes).toEqual([]);
    expect(code("extends Spatial\nvar hit = space.intersect_ray(a, b)")).toContain("PhysicsRayQueryParameters3D.create(a, b, 2147483647)");
  });

  it("keeps nested ray arguments, strings and calls inside other rewrites", () => {
    const src = 'extends Node3D\nfunc cast():\n\temit_signal("hit", get_world_2d().direct_space_state.intersect_ray(point("a,b", 0), polar2cartesian(4, t), [self, other.get_rid()], mask))';
    const m = migrateScript(src, api);
    expect(m.code).toContain('hit.emit(get_world_2d().direct_space_state.intersect_ray(PhysicsRayQueryParameters2D.create(point("a,b", 0), (Vector2.from_angle(t) * 4), mask, [get_rid(), other.get_rid()])))');
    expect(migrateScript(m.code, api).changes).toEqual([]);
  });

  it("reports ambiguous, multi-line and non-mechanical rays without changing them", () => {
    const src = "var hit = space.intersect_ray(from, to, [self], 1)";
    const unknown = migrateScript(src, api);
    expect(unknown.code).toBe(src);
    expect(unknown.left[0]?.message).toContain("PhysicsRayQueryParameters2D or PhysicsRayQueryParameters3D");
    expect(migrateScript('space.intersect_ray(points["Vector2"], end)', api).left).toHaveLength(1);
    expect(code("space.intersect_ray(Vector3(0, 1, 2), end)")).toBe("space.intersect_ray(PhysicsRayQueryParameters3D.create(Vector3(0, 1, 2), end, 2147483647))");
    const manual = "extends Node3D\nfunc cast(space):\n\tspace.intersect_ray(a, b, excluded)\n\tspace.intersect_ray(a, b, [body], 2)\n\tspace.intersect_ray(a, b, [], 3, false, true)\n\tspace.intersect_ray(\n\t\ta, b, [])";
    const m = migrateScript(manual, api);
    expect(m.code).toBe(manual);
    expect(m.left.map((l) => l.line)).toEqual([3, 4, 5, 6]);
    expect(m.left[0]?.message).toContain("RIDs");
    expect(m.left[2]?.message).toContain("collide_with_areas");
    expect(m.left[3]?.message).toContain("PhysicsRayQueryParameters3D.create");
    expect(migrateScript(m.code, api)).toEqual(m);
  });

  it("leaves a project's own intersect_ray, Godot 4 queries and look-alikes alone", () => {
    const own = [
      "extends Node2D",
      "class Finder:",
      "\tstatic func intersect_ray(a, b): return a",
      "func intersect_ray(a, b): return b",
      "func cast(space):",
      "\tintersect_ray(a, b)",
      "\tself.intersect_ray(a, b)",
      "\tFinder.intersect_ray(a, b)",
      "\tspace.intersect_ray(a, b)",
    ].join("\n");
    const same = 'extends Node3D\nvar x = "space.intersect_ray(a, b)" # space.intersect_ray(a, b)\nfunc cast(space):\n\tspace.intersect_ray(query)\n\tspace.intersect_ray(\n\t\tPhysicsRayQueryParameters3D.create(a, b),\n\t)';
    for (const s of [own, same]) expect(migrateScript(s, api)).toEqual({ code: s, changes: [], left: [] });
  });

  it("distinguishes a project's intersect_ray from a known space state in the same file", () => {
    const root = makeProject({
      "project.godot": PROJECT,
      "finder.gd": "class_name Finder\nfunc intersect_ray(a, b): return a\n",
      "cast.gd": "extends Node2D\nfunc cast(space):\n\tspace.intersect_ray(a, b)\n\treturn get_world_2d().direct_space_state.intersect_ray(a, b)\n",
    });
    const m = migrateProject(root, { write: true });
    expect(m.changes).toBe(1);
    expect(m.left).toBe(0);
    expect(m.files[0]?.code).toContain("\tspace.intersect_ray(a, b)\n\treturn get_world_2d().direct_space_state.intersect_ray(PhysicsRayQueryParameters2D.create(a, b, 2147483647))");
    expect(migrateProject(root).files).toEqual([]);
  });

  it("rewrites Godot 3 network keywords to @rpc annotations (#115)", () => {
    expect(code("remote func hit(damage):\n\tpass")).toBe('@rpc("any_peer") func hit(damage):\n\tpass');
    expect(code("remotesync func chat(text):\n\tpass")).toBe('@rpc("any_peer", "call_local") func chat(text):\n\tpass');
    expect(code("puppet func set_position(p):\n\tpass")).toBe("@rpc func set_position(p):\n\tpass");
    expect(code("puppetsync func update(val):\n\tpass")).toBe('@rpc("call_local") func update(val):\n\tpass');
    expect(code("sync func chime():\n\tpass")).toBe('@rpc("any_peer", "call_local") func chime():\n\tpass');
    expect(code("slave func dance():\n\tpass")).toBe("@rpc func dance():\n\tpass");

    const m = migrateScript("remote func hit():\n\tpass\npuppet func p():\n\tpass\nremotesync func c():\n\tpass\npuppetsync func u():\n\tpass", api);
    expect(m.left).toEqual([]);
  });

  it("moves members with their call arguments, and leaves property forms that need one", () => {
    // A call keeps its arguments inside the Godot 4 call.
    expect(code("var d = OS.get_datetime(true)")).toBe("var d = Time.get_datetime_dict_from_system(true)");
    expect(code("var s = OS.get_screen_size(1)")).toBe("var s = DisplayServer.screen_get_size(1)");
    // A property whose Godot 4 form is a method with a required parameter stays, and the window
    // TO DO fires instead of writing code that does not parse or calls the wrong thing.
    const fullscreen = migrateScript("OS.window_fullscreen = true", api);
    expect(fullscreen.code).toBe("OS.window_fullscreen = true");
    expect(fullscreen.left.map((l) => l.message).join(" ")).toContain("window_set_mode");
    const vsync = migrateScript("if OS.vsync_enabled:", api);
    expect(vsync.code).toBe("if OS.vsync_enabled:");
    expect(vsync.left.map((l) => l.message).join(" ")).toContain("window_set_vsync_mode");
    // Rewrites that already worked stay as they are.
    expect(code("var t = OS.get_ticks_msec()")).toBe("var t = Time.get_ticks_msec()");
    expect(code("if Engine.editor_hint:")).toBe("if Engine.is_editor_hint():");
    expect(code("OS.window_position = Vector2(10, 10)")).toBe("get_window().position = Vector2(10, 10)");
  });

  it("rewrites the moved members whose Godot 4 form is a plain call, and leaves the others alone (#186)", () => {
    expect(code("var s = OS.get_system_time_secs()")).toBe("var s = int(Time.get_unix_time_from_system())");
    expect(code("var d = OS.get_screen_dpi()")).toBe("var d = DisplayServer.screen_get_dpi()");
    expect(code("var d = OS.get_screen_dpi(1)")).toBe("var d = DisplayServer.screen_get_dpi(1)");
    expect(code("var t = OS.get_clipboard()")).toBe("var t = DisplayServer.clipboard_get()");
    expect(code("var v = Input.get_mouse_speed()")).toBe("var v = Input.get_last_mouse_velocity()");
    // Array.invert() was already renamed by the function table; the review hint only matters for code migrate has not seen.
    expect(code("items.invert()")).toBe("items.reverse()");
    // These need a different shape of code, not a rename: migrate does not guess, and the review says what to write.
    for (const old of ["OS.set_use_vsync(true)", "OS.set_window_fullscreen(true)", "OS.set_window_resizable(false)", "OS.set_clipboard(text)", "OS.window_maximized = true"]) {
      expect(code(old)).toBe(old);
    }
    // What migrate writes reviews clean, and a second run changes nothing.
    const once = migrateScript("extends Node\n\nfunc _ready():\n\tvar s = OS.get_system_time_secs()\n\tvar d = OS.get_screen_dpi()\n\tvar v = Input.get_mouse_speed()\n\tvar t = OS.get_clipboard()\n\tprint(s, d, v, t)\n", api);
    const root = makeProject({ "project.godot": PROJECT, "main.gd": once.code });
    expect(reviewProject(root).findings.filter((f) => f.rule === "api/unknown-member")).toEqual([]);
    expect(migrateScript(once.code, api).changes).toEqual([]);
  });

  it("rewrites OS.get_system_time_msecs() and OS.set_window_title() around their arguments (#185)", () => {
    const source = 'extends Node\n\nfunc _ready():\n\tvar ms = OS.get_system_time_msecs()\n\tOS.set_window_title("Game (%s)" % str(ms))\n';
    const m = migrateScript(source, api);
    expect(m.code).toContain("\tvar ms = int(Time.get_unix_time_from_system() * 1000)\n");
    expect(m.code).toContain('\tDisplayServer.window_set_title("Game (%s)" % str(ms))\n');
    expect(m.left).toEqual([]);
    const root = makeProject({ "project.godot": PROJECT, "main.gd": m.code });
    expect(reviewProject(root).findings.filter((f) => f.rule === "api/unknown-member")).toEqual([]);
    // A call that goes on over more lines is not guessed at: it gets a TO DO.
    const open = migrateScript("OS.set_window_title(\n\ttitle)", api);
    expect(open.code).toBe("OS.set_window_title(\n\ttitle)");
    expect(open.left[0]?.message).toContain("DisplayServer.window_set_title(...)");
    // Strings stay, the moves around them still work, and a second run changes nothing.
    expect(code('print("OS.set_window_title(x)")')).toBe('print("OS.set_window_title(x)")');
    expect(code("OS.get_datetime(true)")).toBe("Time.get_datetime_dict_from_system(true)");
    expect(migrateScript("OS.window_fullscreen = true", api).left).toHaveLength(1);
    expect(migrateScript(m.code, api).changes).toEqual([]);
  });

  it("turns RigidBody mode into freeze and freeze_mode, or a TO DO, never mode = FREEZE_MODE_... (#195)", () => {
    const source = "extends RigidBody\n\nfunc _ready():\n\tmode = MODE_RIGID\n\tmode = MODE_STATIC # stop\n\tself.mode = RigidBody.MODE_KINEMATIC\n\tmode = MODE_CHARACTER\n\tset_mode(MODE_STATIC)\n\tif mode == MODE_STATIC:\n\t\tpass\n";
    const m = migrateScript(source, api);
    expect(m.code).toBe("extends RigidBody3D\n\nfunc _ready():\n\tfreeze = false\n\tfreeze_mode = FREEZE_MODE_STATIC # stop\n\tfreeze = true\n\tself.freeze_mode = RigidBody3D.FREEZE_MODE_KINEMATIC\n\tself.freeze = true\n\tmode = MODE_CHARACTER\n\tset_mode(MODE_STATIC)\n\tif mode == MODE_STATIC:\n\t\tpass\n");
    // Lines of the migrated code: the two `freeze = true` lines push the TO DOs down.
    expect(m.left.map((l) => l.line)).toEqual([9, 10, 11]);
    expect(m.left[0]?.message).toContain("RigidBody.mode is gone in Godot 4: use freeze = true with freeze_mode = FREEZE_MODE_STATIC");
    expect(m.code).not.toMatch(/(?<!freeze_)mode\b.*FREEZE_MODE_|set_mode\(FREEZE/);
    const twice = migrateScript(m.code, api);
    expect(twice.changes).toEqual([]);
    expect(twice.code).toBe(m.code);
    // The 2D body, and another script that names the RigidBody constant.
    expect(code("extends RigidBody2D\nfunc f():\n\tmode = MODE_KINEMATIC")).toBe("extends RigidBody2D\nfunc f():\n\tfreeze_mode = FREEZE_MODE_KINEMATIC\n\tfreeze = true");
    expect(code("extends Node\nfunc f(body):\n\tbody.mode = RigidBody.MODE_STATIC")).toBe("extends Node\nfunc f(body):\n\tbody.freeze_mode = RigidBody3D.FREEZE_MODE_STATIC\n\tbody.freeze = true");
    // A script with another base, and a RigidBody script with its own `mode`, are not about RigidBody.mode.
    const other = migrateScript("extends Node\nvar mode = 1\nfunc f():\n\tmode = 2\n\tif mode == 1:\n\t\tpass", api);
    expect(other.changes).toEqual([]);
    expect(other.left).toEqual([]);
    const own = migrateScript("extends RigidBody3D\nvar mode := 0\nfunc f():\n\tmode = 2", api);
    expect(own.changes).toEqual([]);
    expect(own.left).toEqual([]);
  });

  it("limits a local mode to its block when migrating a RigidBody (#195)", () => {
    const local = "extends RigidBody3D\nfunc f(active):\n\tif active:\n\t\tvar mode := 1\n\t\tprint(mode)\n";
    const m = migrateScript(local + "\tmode = MODE_STATIC\nfunc g():\n\tset_mode(MODE_KINEMATIC)\n", api);
    expect(m.code).toBe(local + "\tfreeze_mode = FREEZE_MODE_STATIC\n\tfreeze = true\nfunc g():\n\tset_mode(MODE_KINEMATIC)\n");
    expect(m.left.map((l) => l.line)).toEqual([9]);
    expect(migrateScript(m.code, api).changes).toEqual([]);
  });

  it("distinguishes a mode parameter from self.mode on the same body (#195)", () => {
    const source = "extends RigidBody2D\nfunc f(mode: int):\n\tmode = RigidBody2D.MODE_STATIC\n\tself.mode = MODE_KINEMATIC\n\treturn mode\n";
    const m = migrateScript(source, api);
    expect(m.code).toBe("extends RigidBody2D\nfunc f(mode: int):\n\tmode = RigidBody2D.FREEZE_MODE_STATIC\n\tself.freeze_mode = FREEZE_MODE_KINEMATIC\n\tself.freeze = true\n\treturn mode\n");
    expect(m.left).toEqual([]);
    expect(migrateScript(m.code, api).changes).toEqual([]);
  });

  it("leaves a mode loop variable alone and reports a continued set_mode call once (#195)", () => {
    const source = "extends RigidBody3D\nfunc f():\n\tfor mode in [1, 2]:\n\t\tprint(mode)\n\tset_mode(\n\t\tMODE_STATIC\n\t)\n";
    const m = migrateScript(source, api);
    expect(m.code).toBe(source);
    expect(m.left.map((l) => l.line)).toEqual([5]);
  });

  it("recognizes a Godot 3 RPC parameter and a continued self.mode assignment (#195)", () => {
    const body = "\tmode = RigidBody2D.MODE_STATIC\n\tself \\\n\t\t.mode = MODE_KINEMATIC\n\treturn mode\n";
    const m = migrateScript("extends RigidBody2D\nremote func f(mode):\n" + body, api);
    expect(m.code).toBe('extends RigidBody2D\n@rpc("any_peer") func f(mode):\n' + body.replace("RigidBody2D.MODE_STATIC", "RigidBody2D.FREEZE_MODE_STATIC"));
    expect(m.left.map((l) => l.line)).toEqual([4]);
    expect(migrateScript(m.code, api).changes).toEqual([]);
  });

  it("limits a match binding named mode to its branch (#195)", () => {
    const head = "extends RigidBody2D\nfunc f(value):\n\tmatch value:\n\t\t[1, var mode]:\n\t\t\tprint(mode)\n\t\t_:\n";
    const m = migrateScript(head + "\t\t\tmode = MODE_RIGID\n", api);
    expect(m.code).toBe(head + "\t\t\tfreeze = false\n");
    expect(m.left).toEqual([]);
  });

  it("checks the base of an inner class before changing mode (#195)", () => {
    const head = "extends RigidBody3D\nclass Settings extends Node:\n\tvar mode := 0\n\tfunc f():\n\t\tmode = 1\nclass Wheel extends RigidBody2D:\n\tfunc f():\n";
    const m = migrateScript(head + "\t\tmode = MODE_STATIC\n", api);
    expect(m.code).toBe(head + "\t\tfreeze_mode = FREEZE_MODE_STATIC\n\t\tfreeze = true\n");
    expect(m.left).toEqual([]);
  });

  it("leaves File.new() and Directory.new() alone and adds TO DOs naming FileAccess and DirAccess (#158)", () => {
    const src = "var f = File.new()\nvar d = Directory.new()\n";
    const m = migrateScript(src, api);
    expect(m.code).toBe(src);
    expect(m.changes).toEqual([]);
    expect(m.left).toHaveLength(2);
    expect(m.left[0]?.line).toBe(1);
    expect(m.left[0]?.message).toContain("FileAccess.open(path, mode)");
    expect(m.left[1]?.line).toBe(2);
    expect(m.left[1]?.message).toContain("DirAccess.open(path)");
    expect(m.code).not.toContain("DirAccess.new()");
    expect(m.code).not.toContain("FileAccess.new()");

    // Directory without .new is still renamed to DirAccess
    expect(code("var d: Directory")).toBe("var d: DirAccess");
  });

  it("lists what it cannot do by hand, once per line", () => {
    const m = migrateScript("var hp = 1 setget\nmaster func ping():\n\tpass\nfunc f():\n\tmove_and_slide(v, Vector3.UP)\n\tyield()", api);
    const msgs = m.left.map((l) => `${l.line}:${l.message.split(":")[0]}`);
    expect(msgs).toEqual(["1:setget is gone in Godot 4", "2:master and mastersync ran on the master when called by others in Godot 3", "5:move_and_slide() takes no arguments in Godot 4", "6:yield() with no arguments (a resumable function) has no direct Godot 4 form"]);
  });
  it("rewrites simple setget declarations to Godot 4 property syntax", () => {
    expect(code("var hp = 10 setget set_hp, get_hp")).toBe("var hp = 10: set = set_hp, get = get_hp");
    expect(code("var hp = 10 setget set_hp")).toBe("var hp = 10: set = set_hp");
    expect(code("var hp = 10 setget , get_hp")).toBe("var hp = 10: get = get_hp");
    expect(code("var hp: int = 10 setget set_hp")).toBe("var hp: int = 10: set = set_hp");
    expect(code("var hp: int setget set_hp")).toBe("var hp: int: set = set_hp");
    expect(code("var hp setget set_hp, get_hp")).toBe("var hp: set = set_hp, get = get_hp");
    expect(code("var hp setget , get_hp")).toBe("var hp: get = get_hp");
    expect(code("var hp = 10 setget set_hp # keep")).toBe("var hp = 10: set = set_hp # keep");
    expect(code("@export var hp: int = 10 setget set_hp")).toBe("@export var hp: int = 10: set = set_hp");

    const m = migrateScript("var hp = 10 setget set_hp\nvar mp = 5 setget set_mp", api);
    expect(m.notes).toEqual(["setters in Godot 4 run on assignment inside the script (in Godot 3 they required self.)"]);

    const root = makeProject({ "project.godot": PROJECT, "prop.gd": "var hp = 10 setget set_hp\n" });
    const formatted = formatMigration(migrateProject(root));
    expect(formatted).toContain("note: setters in Godot 4 run on assignment inside the script");
  });

  it("leaves no TO DO when setter assigns its property directly (Godot 4 accesses the underlying member)", () => {
    const script = migrateScript("var hp = 10 setget set_hp\nfunc set_hp(val):\n\thp = val", api);
    expect(script.left).toEqual([]);
  });

  it("rewrites update() to queue_redraw() in scripts that extend a CanvasItem (#162)", () => {
    // Control, Node2D, Sprite (renamed to Sprite2D) are CanvasItem
    expect(code("extends Control\nfunc _on_val():\n\tupdate()")).toBe("extends Control\nfunc _on_val():\n\tqueue_redraw()");
    expect(code("extends Node2D\nfunc f():\n\tupdate()")).toBe("extends Node2D\nfunc f():\n\tqueue_redraw()");
    expect(code("extends Sprite\nfunc f():\n\tupdate()")).toBe("extends Sprite2D\nfunc f():\n\tqueue_redraw()");

    // Node, Node3D, Spatial (renamed to Node3D) are not CanvasItem
    expect(code("extends Node\nfunc f():\n\tupdate()")).toBe("extends Node\nfunc f():\n\tupdate()");
    expect(code("extends Node3D\nfunc f():\n\tupdate()")).toBe("extends Node3D\nfunc f():\n\tupdate()");
    expect(code("extends Spatial\nfunc f():\n\tupdate()")).toBe("extends Node3D\nfunc f():\n\tupdate()");

    // Own func update() or receiver calls are left alone
    expect(code("extends Control\nfunc update():\n\tpass\nfunc f():\n\tupdate()")).toBe("extends Control\nfunc update():\n\tpass\nfunc f():\n\tupdate()");
    expect(code("extends Control\nfunc f():\n\tother.update()")).toBe("extends Control\nfunc f():\n\tother.update()");

    // Path base gets a TO DO instead of rewrite
    const pathBase = migrateScript('extends "res://base.gd"\nfunc f():\n\tupdate()', api);
    expect(pathBase.code).toBe('extends "res://base.gd"\nfunc f():\n\tupdate()');
    expect(pathBase.left[0]?.message).toContain("update() is queue_redraw() in CanvasItem scripts");

    // Idempotent: migrating again makes no changes
    const migrated = migrateScript("extends Control\nfunc f():\n\tupdate()", api);
    const again = migrateScript(migrated.code, api);
    expect(again.code).toBe("extends Control\nfunc f():\n\tqueue_redraw()");
    expect(again.changes).toEqual([]);
    expect(again.left).toEqual([]);
  });
});

describe("migrate a project", () => {
  it("reports without writing, then writes on request, and skips addons", () => {
    const root = makeProject({
      "project.godot": PROJECT,
      "player.gd": "export var a = 1\n",
      "clean.gd": "@export var a = 1\n",
      "addons/x/plugin.gd": "export var b = 2\n",
    });
    const dry = migrateProject(root);
    expect(dry.files.map((f) => f.file)).toEqual(["res://player.gd"]);
    expect(dry.changes).toBe(1);
    expect(dry.written).toBe(false);
    expect(readFileSync(`${root}/player.gd`, "utf8")).toBe("export var a = 1\n");
    const text = formatMigration(dry);
    expect(text).toContain("1 script with 1 change");
    expect(text).toContain("dry run");
    const wet = migrateProject(root, { write: true });
    expect(wet.files[0]?.written).toBe(true);
    expect(readFileSync(`${root}/player.gd`, "utf8")).toBe("@export var a = 1\n");
    expect(migrateProject(root).files).toEqual([]);
    expect(formatMigration(migrateProject(root))).toContain("Nothing to migrate");
    expect(migrateProject(root, { includeAddons: true }).files.map((f) => f.file)).toEqual(["res://addons/x/plugin.gd"]);
  });

  it("refuses a --file that is not in the project, and still migrates the one that is", async () => {
    const root = makeProject({ "project.godot": PROJECT, "player.gd": "export var a = 1\n" });
    expect(() => migrateProject(root, { files: ["res://mian.gd"] })).toThrow("res://mian.gd does not exist in the project");
    expect(migrateProject(root, { files: ["res://player.gd"] }).files.map((f) => f.file)).toEqual(["res://player.gd"]);
    const cli = await runCli(["migrate", root, "--file", "res://mian.gd"]);
    expect(cli.exitCode).toBe(1);
    expect(readFileSync(`${root}/player.gd`, "utf8")).toBe("export var a = 1\n");
  });

  it("migrates one file and runs from the CLI with --json", async () => {
    const root = makeProject({ "project.godot": PROJECT, "a.gd": "onready var x = 1\n" });
    const one = migrateProject(`${root}/a.gd`);
    expect(one.files[0]?.changes[0]?.to).toBe("@onready var");
    const run = await runCli(["migrate", root]);
    expect(run.exitCode).toBe(0);
    expect(run.output).toContain("onready var  ->  @onready var");
    const json = JSON.parse((await runCli(["migrate", root, "--json"])).output) as { changes: number };
    expect(json.changes).toBe(1);
    const missing = await runCli(["migrate", `${root}/nope`]);
    expect(missing.exitCode).toBe(1);
    process.exitCode = undefined;
  });
});
