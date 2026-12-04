import { describe, expect, it } from "vitest";
import { ADVISORY_RULES } from "../src/review/advisory.js";
import { reviewProject } from "../src/review/review.js";
import { RULES } from "../src/review/rules.js";
import { makeProject } from "./helpers.js";

/**
 * Static dead code (src/review/checks/deadcode.ts): private functions nobody calls, parameters, local variables and
 * private members nobody reads, and code after return, break or continue. Each rule has the cases that fire and many
 * look-alikes that must stay quiet: a wrong "unused" makes a user delete code that is used.
 */

const PROJECT = '[application]\nconfig/name="T"\nrun/main_scene="res://main.tscn"\nconfig/features=PackedStringArray("4.7")\n';
const SCENE = '[gd_scene format=3]\n\n[ext_resource type="Script" path="res://main.gd" id="1"]\n\n[node name="Main" type="Node2D"]\nscript = ExtResource("1")\n';

function review(files: Record<string, string>) {
  return reviewProject(makeProject({ "project.godot": PROJECT, ".gitignore": ".godot/\n", "main.tscn": SCENE, ...files }));
}

/** `file:line` of each finding of the rule, sorted. */
function at(files: Record<string, string>, rule: string): string[] {
  return review(files)
    .findings.filter((f) => f.rule === rule)
    .map((f) => `${f.file.replace("res://", "")}:${f.line}`)
    .sort();
}

/** Lines of main.gd the rule reports; the body follows `extends Node2D` (line 1) and an empty line. */
function main(body: string[], rule: string, extra: Record<string, string> = {}): number[] {
  return review({ "main.gd": ["extends Node2D", "", ...body].join("\n") + "\n", ...extra })
    .findings.filter((f) => f.rule === rule && f.file === "res://main.gd")
    .map((f) => f.line!)
    .sort((a, b) => a - b);
}

describe("the dead-code rules are registered", () => {
  it("has each rule, as info apart from unreachable code, and the unused-* rules as advisory", () => {
    for (const id of ["quality/unused-private-function", "quality/unused-parameter", "quality/unused-local-variable", "quality/unused-private-variable"]) {
      expect(RULES[id], id).toMatchObject({ category: "quality", severity: "info" });
      expect(ADVISORY_RULES.has(id), id).toBe(true);
    }
    expect(RULES["quality/unreachable-code"]).toMatchObject({ category: "quality", severity: "warning" });
    expect(ADVISORY_RULES.has("quality/unreachable-code")).toBe(false);
  });

  it("advisory findings are listed but take no points", () => {
    const clean = review({ "main.gd": "extends Node2D\n\nfunc _ready() -> void:\n\tprint(1)\n" });
    const dead = review({ "main.gd": "extends Node2D\n\nfunc _ready() -> void:\n\tvar unused := 1\n\tprint(1)\n\nfunc _never() -> void:\n\tpass\n" });
    expect(dead.findings.filter((f) => ADVISORY_RULES.has(f.rule)).map((f) => f.rule).sort()).toEqual(["quality/unused-local-variable", "quality/unused-private-function"]);
    expect(dead.overall).toBe(clean.overall);
    expect(dead.categories).toEqual(clean.categories.map((c) => (c.category === "quality" ? { ...c, infos: c.infos + 2 } : c)));
  });
});

describe("quality/unused-private-function", () => {
  const rule = "quality/unused-private-function";

  it("reports a private function nothing calls, with a confidence note", () => {
    const report = review({ "main.gd": "extends Node2D\n\nfunc _ready() -> void:\n\tprint(1)\n\nfunc _helper(a: int) -> int:\n\treturn a\n" });
    const found = report.findings.filter((f) => f.rule === rule);
    expect(found.map((f) => f.line)).toEqual([6]);
    expect(found[0]!.message).toContain("_helper() is never called");
    expect(found[0]!.message).toContain("Confidence: medium");
    expect(found[0]!.severity).toBe("info");
  });

  it("reports a function that only assigns to a name of its own, and one in an inner class", () => {
    expect(main(["class Inner:", "\tfunc _lost() -> void:", "\t\tpass", "", "func _also_lost() -> void:", "\tpass"], rule)).toEqual([4, 7]);
  });

  it("stays quiet for public functions, engine callbacks of any class and Object's callbacks", () => {
    const body = [
      "func public_api() -> void:",
      "\tpass",
      "func _ready() -> void:",
      "\tpass",
      "func _process(_delta: float) -> void:",
      "\tpass",
      "func _init() -> void:",
      "\tpass",
      "func _to_string() -> String:",
      '\treturn "x"',
      "func _get(_p: StringName) -> Variant:",
      "\treturn null",
      "func _set(_p: StringName, _v: Variant) -> bool:",
      "\treturn false",
      "func _get_property_list() -> Array[Dictionary]:",
      "\treturn []",
      "func _notification(_what: int) -> void:",
      "\tpass",
      "func _validate_property(_p: Dictionary) -> void:",
      "\tpass",
      "func _draw() -> void:",
      "\tpass",
      "func _unhandled_input(_e: InputEvent) -> void:",
      "\tpass",
      // A virtual of a class this script does not extend (EditorPlugin, Control): still an engine name.
      "func _get_drag_data(_at: Vector2) -> Variant:",
      "\treturn null",
      "func _forward_canvas_gui_input(_e: InputEvent) -> bool:",
      "\treturn false",
      "static func _static_init() -> void:",
      "\tpass",
    ];
    expect(main(body, rule)).toEqual([]);
  });

  it("stays quiet when the function is called, passed as a value, or named on self", () => {
    const body = [
      "signal fired",
      "var value: int: set = _set_value, get = _get_value",
      "func _ready() -> void:",
      "\t_called()",
      "\tfired.connect(_on_fired)",
      "\tself._on_self()",
      "\tvar c := Callable(_bound).bind(1)",
      "\tc.call()",
      "\tfired.emit()",
      "func _called() -> void:",
      "\tpass",
      "func _on_fired() -> void:",
      "\tpass",
      "func _on_self() -> void:",
      "\tpass",
      "func _bound(_n: int) -> void:",
      "\tpass",
      "func _set_value(v: int) -> void:",
      "\tvalue = v",
      "func _get_value() -> int:",
      "\treturn value",
    ];
    expect(main(body, rule)).toEqual([]);
  });

  it("stays quiet when a string names it: call, call_deferred, Callable, connect, has_method", () => {
    const body = [
      "func _ready() -> void:",
      '\tcall("_by_call")',
      '\tcall_deferred(&"_by_deferred")',
      '\tvar c := Callable(self, "_by_callable")',
      '\tconnect("ready", Callable(self, "_by_connect"))',
      '\tif has_method("_by_has_method"):',
      "\t\tc.call()",
      "func _by_call() -> void:",
      "\tpass",
      "func _by_deferred() -> void:",
      "\tpass",
      "func _by_callable() -> void:",
      "\tpass",
      "func _by_connect() -> void:",
      "\tpass",
      "func _by_has_method() -> void:",
      "\tpass",
    ];
    expect(main(body, rule)).toEqual([]);
  });

  it("stays quiet for a name built at run time", () => {
    const body = [
      "var state := \"idle\"",
      "func _ready() -> void:",
      '\tcall("_state_" + state)',
      '\tcall("_enter_%s" % state)',
      '\tcall(state + "_exit")',
      "func _state_idle() -> void:",
      "\tpass",
      "func _enter_idle() -> void:",
      "\tpass",
      "func _idle_exit() -> void:",
      "\tpass",
    ];
    expect(main(body, rule)).toEqual([]);
    // A lone "_" joined to a variable can name any private function.
    expect(main(["var state := \"idle\"", "func _ready() -> void:", '\tcall("_" + state)', "func _idle() -> void:", "\tpass"], rule)).toEqual([]);
  });

  it("stays quiet when the class, a parent or a subclass calls a method by a name in a variable", () => {
    expect(main(["func run(method: String) -> void:", "\tcall(method)", "func _maybe() -> void:", "\tpass"], rule)).toEqual([]);
    expect(main(["func run(method: StringName) -> void:", "\tif has_method(method):", "\t\tCallable(self, method).call()", "func _maybe() -> void:", "\tpass"], rule)).toEqual([]);
    const files = {
      "main.gd": "class_name Base\nextends Node2D\n\nfunc run(method: String) -> void:\n\tself.call_deferred(method)\n",
      "child.gd": "extends Base\n\nfunc _maybe() -> void:\n\tpass\n",
    };
    expect(at(files, rule)).toEqual([]);
    // Calling a Callable, or a method of another object, says nothing about this class.
    expect(main(["func run(cb: Callable, other: Node, m: String) -> void:", "\tcb.call(m)", "\tother.call(m)", "func _lost() -> void:", "\tpass"], rule)).toEqual([6]);
  });

  it("stays quiet when a scene connects to it or an animation track calls it", () => {
    const scene = `${SCENE}\n[node name="Button" type="Button" parent="."]\n\n[connection signal="pressed" from="Button" to="." method="_on_button_pressed"]\n`;
    const anim =
      '[gd_resource type="Animation" format=3]\n\n[resource]\ntracks/0/type = "method"\ntracks/0/path = NodePath(".")\ntracks/0/keys = {\n"times": PackedFloat32Array(0),\n"transitions": PackedFloat32Array(1),\n"values": [{\n"args": [],\n"method": &"_on_anim_done"\n}]\n}\n';
    const body = ["func _on_button_pressed() -> void:", "\tpass", "func _on_anim_done() -> void:", "\tpass", "func _on_nothing() -> void:", "\tpass"];
    expect(main(body, rule, { "main.tscn": scene, "done.tres": anim })).toEqual([7]);
  });

  it("stays quiet when a subclass or another object calls it, and for overrides", () => {
    const files = {
      "main.gd": "class_name Base\nextends Node2D\n\nfunc _hook() -> void:\n\tpass\n\nfunc _used_below() -> void:\n\tpass\n\nfunc _used_outside() -> void:\n\tpass\n\nfunc _template() -> void:\n\tpass\n",
      "child.gd": "extends Base\n\nfunc _ready() -> void:\n\t_used_below()\n\nfunc _template() -> void:\n\tpass\n",
      "other.gd": "extends Node\n\nfunc poke(b: Base) -> void:\n\tb._used_outside()\n",
    };
    expect(at(files, rule)).toEqual(["main.gd:4"]);
  });

  it("stays quiet when the base class is unknown, under addons/, when C# names it and with @warning_ignore", () => {
    expect(at({ "main.gd": "extends SomeExtensionClass\n\nfunc _lost() -> void:\n\tpass\n" }, rule)).toEqual([]);
    expect(at({ "addons/x/plugin.gd": "extends Node\n\nfunc _lost() -> void:\n\tpass\n" }, rule)).toEqual([]);
    expect(at({ "main.gd": "extends Node2D\n\nfunc _from_csharp() -> void:\n\tpass\n", "Caller.cs": 'using Godot;\npublic partial class Caller : Node\n{\n\tpublic void Go(Node n) { n.Call("_from_csharp"); }\n}\n' }, rule)).toEqual([]);
    expect(main(['@warning_ignore("unused_private_function")', "func _kept() -> void:", "\tpass"], rule)).toEqual([]);
  });

  it("does not take a comment or a declaration of the same name for a use", () => {
    expect(main(["# _helper() is called from somewhere", "func _helper() -> void:", "\tpass", "func _ready() -> void:", "\tvar _helper2 := 1", "\tprint(_helper2)"], rule)).toEqual([4]);
  });
});

describe("quality/unused-parameter", () => {
  const rule = "quality/unused-parameter";

  it("reports a parameter the body never reads, and names the underscore fix", () => {
    const report = review({ "main.gd": "extends Node2D\n\nfunc _ready() -> void:\n\tprint(area(2.0, 3.0, 4.0))\n\nfunc area(w: float, h: float, depth: float) -> float:\n\treturn w * h\n" });
    const found = report.findings.filter((f) => f.rule === rule);
    expect(found.map((f) => f.line)).toEqual([6]);
    expect(found[0]!.message).toContain('Parameter "depth" of area()');
    expect(found[0]!.message).toContain('"_depth"');
    expect(found[0]!.message).toContain("Confidence: high");
    expect(RULES[rule]!.fix).toContain("underscore");
  });

  it("does not count a member of the same name on another object, or a plain assignment, as a read", () => {
    expect(main(["func _ready() -> void:", "\tmove(self, Vector2.ZERO)", "func move(node: Node2D, position: Vector2) -> void:", "\tprint(node.position)"], rule)).toEqual([5]);
    expect(main(["func _ready() -> void:", "\treset(1)", "func reset(count: int) -> void:", "\tcount = 0", "\tprint(0)"], rule)).toEqual([5]);
  });

  it("stays quiet for parameters that are read: in a lambda, a default value, a ternary, an index, a string format", () => {
    const body = [
      "func _ready() -> void:",
      "\tprint(a(1), b(1), c(1, 2), d([1], 0), e(1))",
      "func a(x: int) -> Callable:",
      "\treturn func() -> int: return x",
      "func b(x: int, y := x) -> int:",
      "\treturn y",
      "func c(x: int, y: int) -> int:",
      "\treturn x if y > 0 else 0",
      "func d(items: Array, i: int) -> int:",
      "\treturn items[i]",
      "func e(x: int) -> String:",
      '\treturn "%d" % x',
    ];
    expect(main(body, rule)).toEqual([]);
  });

  it("stays quiet for engine callbacks, names with an underscore and stubs", () => {
    const body = [
      "func _process(delta: float) -> void:",
      "\tprint(1)",
      "func _input(event: InputEvent) -> void:",
      "\tprint(1)",
      "func _ready() -> void:",
      "\tprint(named(1), todo(1), value(1), fail(1))",
      "func named(_x: int) -> int:",
      "\treturn 1",
      "func todo(x: int) -> void:",
      "\tpass",
      "func value(x: int) -> int:",
      "\treturn 0",
      "func fail(x: int) -> void:",
      '\tpush_error("override me")',
    ];
    expect(main(body, rule)).toEqual([]);
  });

  it("stays quiet for signal handlers: connected in a scene, by connect, by Callable with a string, and bound callbacks", () => {
    const scene = `${SCENE}\n[node name="Area" type="Area2D" parent="."]\n\n[connection signal="body_entered" from="Area" to="." method="_on_area_body_entered"]\n`;
    const body = [
      "signal hit(amount: int)",
      "func _ready() -> void:",
      "\thit.connect(on_hit)",
      '\thit.connect(Callable(self, "on_hit_by_name"))',
      "\tvar t := create_tween()",
      "\tt.tween_method(on_step, 0.0, 1.0, 1.0)",
      "\t[3, 1].sort_custom(by_size)",
      "func _on_area_body_entered(body: Node2D) -> void:",
      "\tprint(1)",
      "func on_hit(amount: int) -> void:",
      "\tprint(1)",
      "func on_hit_by_name(amount: int) -> void:",
      "\tprint(1)",
      "func on_step(t: float) -> void:",
      "\tprint(1)",
      "func by_size(a: int, b: int) -> bool:",
      "\treturn true",
    ];
    expect(main(body, rule, { "main.tscn": scene })).toEqual([]);
  });

  it("stays quiet for overrides of a parent script, functions a subclass overrides, and names several classes share", () => {
    const files = {
      "main.gd": "class_name Weapon\nextends Node2D\n\nfunc _ready() -> void:\n\tfire(1)\n\tprint(2)\n\nfunc fire(power: int) -> void:\n\tprint(1)\n",
      "gun.gd": "extends Weapon\n\nfunc fire(power: int) -> void:\n\tprint(2)\n",
      "a.gd": "extends Node\n\nfunc interact(who: Node) -> void:\n\tprint(1)\n",
      "b.gd": "extends Node\n\nfunc interact(who: Node) -> void:\n\tprint(who)\n",
    };
    expect(at(files, rule)).toEqual([]);
  });

  it("stays quiet with annotations, an unknown base, under addons/ and for rest parameters", () => {
    expect(main(['@rpc("any_peer")', "func sync(x: int) -> void:", "\tprint(1)", "func _ready() -> void:", "\tsync.rpc(1)"], rule)).toEqual([]);
    expect(main(['@warning_ignore("unused_parameter")', "func keep(x: int) -> void:", "\tprint(1)", "func _ready() -> void:", "\tkeep(1)"], rule)).toEqual([]);
    expect(at({ "main.gd": "extends SomeExtensionClass\n\nfunc act(x: int) -> void:\n\tprint(1)\n" }, rule)).toEqual([]);
    expect(at({ "addons/x/plugin.gd": "extends Node\n\nfunc act(x: int) -> void:\n\tprint(1)\n" }, rule)).toEqual([]);
    expect(main(["func _ready() -> void:", "\tlog_all(1, 2)", "func log_all(...args: Array) -> void:", "\tprint(1)"], rule)).toEqual([]);
  });
});

describe("quality/unused-local-variable", () => {
  const rule = "quality/unused-local-variable";

  it("reports a variable that is only declared, or only assigned", () => {
    const body = ["func _ready() -> void:", "\tvar unused := 1", "\tvar only_set: int", "\tonly_set = 2", "\tvar used := 3", "\tprint(used)"];
    expect(main(body, rule)).toEqual([4, 5]);
    const found = review({ "main.gd": "extends Node2D\n\nfunc _ready() -> void:\n\tvar t := create_tween()\n\tprint(1)\n" }).findings.filter((f) => f.rule === rule);
    expect(found[0]!.message).toContain('Local variable "t" is never read');
    expect(found[0]!.message).toContain("keep the call on its own line");
    expect(found[0]!.message).toContain("Confidence: high");
  });

  it("ends the search at the end of the block: the same name later is another variable", () => {
    const body = ["var total := 0", "func _ready() -> void:", "\tif true:", "\t\tvar total := 5", "\tprint(total)"];
    expect(main(body, rule)).toEqual([6]);
  });

  it("stays quiet when a lambda captures it, also a lambda over several lines", () => {
    const body = [
      "func _ready() -> void:",
      "\tvar a := 1",
      "\tvar f := func() -> int: return a",
      "\tvar b := 2",
      "\tvar g := func() -> int:",
      "\t\tvar inner := b",
      "\t\treturn inner",
      "\tvar c := 3",
      "\t[1].map(func(x: int) -> int:",
      "\t\treturn x + c)",
      "\tprint(f.call(), g.call())",
    ];
    expect(main(body, rule)).toEqual([]);
  });

  it("stays quiet for match bindings, loop variables, underscore names and compound assignments", () => {
    const body = [
      "func _ready() -> void:",
      "\tmatch [1, 2]:",
      "\t\tvar whole:",
      "\t\t\tprint(1)",
      "\tmatch 5:",
      "\t\tvar n when n > 3:",
      "\t\t\tprint(2)",
      "\t\t[var first, var second]:",
      "\t\t\tprint(3)",
      "\tfor i in 3:",
      "\t\tprint(0)",
      "\tvar _ignored := 1",
      "\tvar counter := 0",
      "\tcounter += 1",
    ];
    expect(main(body, rule)).toEqual([]);
  });

  it("stays quiet when it is read on the same line, in a nested block, through an index or as an object", () => {
    const body = [
      "func _ready() -> void:",
      "\tvar a := 1; print(a)",
      "\tvar b := 2",
      "\tif true:",
      "\t\tfor i in 2:",
      "\t\t\tprint(b + i)",
      "\tvar d := {}",
      '\td["k"] = 1',
      "\tvar n := Node.new()",
      '\tn.name = "x"',
      "\tvar s := 1",
      "\tprint({s = s})",
    ];
    expect(main(body, rule)).toEqual([]);
  });

  it("does not take a member of another object, a string or a comment for a read", () => {
    const body = ["func _ready() -> void:", "\tvar position := Vector2.ZERO", "\tprint(get_parent().position, \"position\") # position"];
    expect(main(body, rule)).toEqual([4]);
  });

  it("stays quiet under @warning_ignore and under addons/", () => {
    expect(main(["func _ready() -> void:", '\t@warning_ignore("unused_variable")', "\tvar kept := 1", "\tprint(1)"], rule)).toEqual([]);
    expect(at({ "addons/x/plugin.gd": "extends Node\n\nfunc _ready() -> void:\n\tvar unused := 1\n" }, rule)).toEqual([]);
  });
});

describe("quality/unused-private-variable", () => {
  const rule = "quality/unused-private-variable";

  it("reports a private variable and a private constant nobody reads", () => {
    const body = ["var _lost := 1", "const _LOST := 2", "var _written := 0", "var _used := 3", "func _ready() -> void:", "\t_written = 5", "\tself._written = 6", "\tprint(_used)"];
    expect(main(body, rule)).toEqual([3, 4, 5]);
    const found = review({ "main.gd": "extends Node2D\n\nvar _lost := 1\n" }).findings.filter((f) => f.rule === rule);
    expect(found[0]!.message).toContain('Variable "_lost" is never read');
    expect(found[0]!.message).toContain("Confidence: medium");
  });

  it("stays quiet for public, exported and @onready members, properties with a setter, and preloads", () => {
    const body = [
      "var public_one := 1",
      "const PUBLIC := 2",
      "@export var _exported := 1",
      "@export_range(0, 1) var _ranged := 0.5",
      "@onready var _label := $Label",
      "var _watched: int = 0:",
      "\tset(v):",
      "\t\t_watched = v",
      "\t\tqueue_redraw()",
      "var _by_setter: int: set = _set_it",
      'const _Keep := preload("res://main.tscn")',
      "func _set_it(v: int) -> void:",
      "\tprint(v)",
    ];
    expect(main(body, rule)).toEqual([]);
  });

  it("stays quiet when it is read: in the script, in an inner class, in a subclass, on another object, by name", () => {
    const files = {
      "main.gd":
        'class_name Base\nextends Node2D\n\nvar _a := 1\nvar _in_child := 2\nvar _outside := 3\nvar _by_name := 4\nvar _tweened := 5.0\nvar _compound := 0\nconst _TABLE := [1]\n\nfunc _ready() -> void:\n\tprint(_a, get("_by_name"), _TABLE[0])\n\tcreate_tween().tween_property(self, "_tweened", 1.0, 1.0)\n\t_compound += 1\n',
      "child.gd": "extends Base\n\nfunc _ready() -> void:\n\tprint(_in_child)\n",
      "other.gd": "extends Node\n\nfunc peek(b: Base) -> int:\n\treturn b._outside\n",
    };
    expect(at(files, rule)).toEqual([]);
  });

  it("stays quiet when an animation track or a scene names it, and in a class with _get or _set", () => {
    const anim = '[gd_resource type="Animation" format=3]\n\n[resource]\ntracks/0/type = "value"\ntracks/0/path = NodePath(".:_animated")\n';
    expect(main(["var _animated := 0.0", "var _plain := 0.0"], rule, { "a.tres": anim })).toEqual([4]);
    expect(main(["var _dynamic := 1", "func _get(p: StringName) -> Variant:", "\treturn null if p == &\"x\" else 1"], rule)).toEqual([]);
  });

  it("stays quiet when the class reads a property by a name in a variable", () => {
    expect(main(["var _maybe := 1", "func read(key: String) -> Variant:", "\treturn get(key)"], rule)).toEqual([]);
    expect(main(["var _lost := 1", "func read(d: Dictionary, key: String) -> Variant:", "\treturn d.get(key)"], rule)).toEqual([3]);
  });

  it("stays quiet with an unknown base and under addons/", () => {
    expect(at({ "main.gd": "extends SomeExtensionClass\n\nvar _lost := 1\n" }, rule)).toEqual([]);
    expect(at({ "addons/x/plugin.gd": "extends Node\n\nvar _lost := 1\n" }, rule)).toEqual([]);
  });
});

describe("quality/unreachable-code", () => {
  const rule = "quality/unreachable-code";

  it("reports the first statement after return, break and continue in the same block, once per run", () => {
    const body = [
      "func a() -> int:",
      "\treturn 1",
      "\tprint(2)",
      "\tprint(3)",
      "func b() -> void:",
      "\tfor i in 3:",
      "\t\tif i == 1:",
      "\t\t\tcontinue",
      "\t\t\tprint(i)",
      "\t\tbreak",
      "\t\tprint(i)",
    ];
    expect(main(body, rule)).toEqual([5, 11, 13]);
    const found = review({ "main.gd": "extends Node2D\n\nfunc a() -> int:\n\treturn 1\n\tprint(2)\n" }).findings.filter((f) => f.rule === rule);
    expect(found[0]).toMatchObject({ severity: "warning", line: 5 });
    expect(found[0]!.message).toContain("`return` on line 4");
    expect(found[0]!.message).toContain("Confidence: high");
  });

  it("stays quiet after pass, at a dedent, after a conditional return and in match arms", () => {
    const body = [
      "func a(x: int) -> int:",
      "\tpass",
      "\tif x > 0:",
      "\t\treturn 1",
      "\telif x < 0:",
      "\t\treturn -1",
      "\telse:",
      "\t\treturn 0",
      "func b(x: int) -> int:",
      "\tif x > 0: return 1",
      "\tmatch x:",
      "\t\t0:",
      "\t\t\treturn 5",
      "\t\t1: return 6",
      "\t\t_: return 7",
      "func c(x: int) -> int:",
      "\twhile true:",
      "\t\tx += 1",
      "\t\tif x > 3:",
      "\t\t\tbreak",
      "\treturn x",
    ];
    expect(main(body, rule)).toEqual([]);
  });

  it("stays quiet for a returned lambda over several lines, a return in brackets, and comments after a return", () => {
    const body = [
      "func a() -> Callable:",
      "\treturn func() -> int:",
      "\t\treturn 1",
      "func b() -> Array:",
      "\treturn [",
      "\t\t1,",
      "\t\t2,",
      "\t]",
      "func c() -> int:",
      "\treturn 1",
      "\t# print(2)",
      "func d() -> int:",
      "\treturn 2",
    ];
    expect(main(body, rule)).toEqual([]);
    expect(at({ "addons/x/plugin.gd": "extends Node\n\nfunc a() -> int:\n\treturn 1\n\tprint(2)\n" }, rule)).toEqual([]);
  });
});
