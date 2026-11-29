import { describe, expect, it } from "vitest";
import { formatSignature, logicalLines, outlineScript } from "../src/godot/gdscript.js";
import { formatFinding } from "../src/review/format.js";
import { reviewProject } from "../src/review/review.js";
import { makeProject } from "./helpers.js";

const PROJECT = '[application]\nconfig/name="T"\nrun/main_scene="res://main.tscn"\nconfig/features=PackedStringArray("4.7")\n';

/** A scene whose root is a `type` node with `script` attached, plus extra node sections. */
const scene = (script: string, type = "Node", extra = "") =>
  `[gd_scene load_steps=2 format=3]\n\n[ext_resource type="Script" path="${script}" id="1_s"]\n\n[node name="Main" type="${type}"]\nscript = ExtResource("1_s")\n${extra}`;

/** Findings of some rules, formatted, for a throwaway project. */
function ruleLines(files: Record<string, string>, ...rules: string[]): string[] {
  const root = makeProject({ "project.godot": PROJECT, ".gitignore": ".godot/\n", ...files });
  return reviewProject(root).findings.filter((f) => rules.includes(f.rule)).map(formatFinding);
}

const lines = (...l: string[]) => `${l.join("\n")}\n`;

describe("rest parameters (Godot 4.5 `...args`)", () => {
  const variadic = lines(
    "extends Node",
    "func sum(first: int, ...rest: Array) -> int:",
    "\tvar total := first",
    "\tfor v: int in rest:",
    "\t\ttotal += v",
    "\treturn total",
    "func log_all(...parts: Array) -> void:",
    "\tprint(parts)",
    "func _ready() -> void:",
    "\tprint(sum(1))",
    "\tprint(sum(1, 2, 3, 4))",
    "\tlog_all()",
    '\tlog_all("a", "b")',
    "\tprint(sum())",
  );

  it("reads the rest parameter apart from the positional ones, as Godot does", () => {
    const fn = outlineScript(variadic).functions[0]!;
    expect(fn.params).toEqual([{ name: "first", type: "int", inferred: false, hasDefault: false }]);
    expect(fn.rest).toEqual({ name: "rest", type: "Array", inferred: false, hasDefault: false, rest: true });
    expect(formatSignature(fn)).toBe("sum(first: int, ...rest: Array) -> int");
    expect(outlineScript("func f(...args):\n\tpass\n").functions[0]).toMatchObject({ params: [], rest: { name: "args" } });
  });

  it("accepts any number of extra arguments and still needs the positional ones", () => {
    const root = makeProject({ "project.godot": PROJECT, ".gitignore": ".godot/\n", "variadic.gd": variadic });
    const report = reviewProject(root);
    expect(report.findings.filter((f) => f.rule === "api/wrong-arguments" || f.rule === "quality/untyped").map(formatFinding)).toEqual([
      "res://variadic.gd:14: error [api/wrong-arguments] sum() takes at least 1 argument, but 0 are given.",
    ]);
    expect(report.typing.percent).toBe(100);
  });

  it("lets an override add a rest parameter, and a scene connect a signal to one", () => {
    const base = "class_name BaseLogger\nextends Node\nfunc log_msg(msg: String) -> void:\n\tprint(msg)\n";
    const main = lines(
      "extends BaseLogger",
      "func log_msg(msg: String, ...extra: Array) -> void:",
      "\tprint(msg, extra)",
      "func _on_button_pressed(...args: Array) -> void:",
      "\tprint(args)",
    );
    const tscn = scene("res://main.gd", "Node", '\n[node name="Button" type="Button" parent="."]\n\n[connection signal="pressed" from="Button" to="." method="_on_button_pressed"]\n');
    expect(ruleLines({ "base_logger.gd": base, "main.gd": main, "main.tscn": tscn }, "api/override-signature", "structure/connection-arguments")).toEqual([]);
  });

  it("still reports an override that drops a required parameter or the parent's rest parameter", () => {
    const base = "class_name BaseLogger\nextends Node\nfunc log_msg(msg: String, ...extra: Array) -> void:\n\tprint(msg, extra)\n";
    expect(ruleLines({ "base_logger.gd": base, "main.gd": "extends BaseLogger\nfunc log_msg(...extra: Array) -> void:\n\tprint(extra)\n" }, "api/override-signature")).toEqual([]);
    expect(ruleLines({ "base_logger.gd": base, "main.gd": "extends BaseLogger\nfunc log_msg(msg: String) -> void:\n\tprint(msg)\n" }, "api/override-signature")).toEqual([
      'res://main.gd:2: error [api/override-signature] log_msg() has no rest parameter, but the version in BaseLogger takes any number of extra arguments. Godot stops with "The function signature doesn\'t match the parent". Keep the parent\'s parameters; extra ones need a default value.',
    ]);
    expect(ruleLines({ "base_logger.gd": base, "main.gd": "extends BaseLogger\nfunc log_msg(msg: String, level: int, ...extra: Array) -> void:\n\tprint(msg, level, extra)\n" }, "api/override-signature")).toHaveLength(1);
  });
});

describe("named lambdas", () => {
  const main = lines(
    "extends CharacterBody2D",
    "func make_waiter() -> Callable:",
    "\tvar w := func waiter() -> void: await get_tree().process_frame",
    "\treturn w",
    "func _ready() -> void:",
    "\tvar double := func doubler(x: int) -> int: return x * 2",
    "\tprint(double.call(4))",
    '\tcreate_tween().tween_callback(func on_tween_done() -> void: print("done"))',
    "\tvar cb := make_waiter()",
    "\tcb.call()",
  );

  it("are not calls of unknown functions, and their await stays theirs", () => {
    expect(ruleLines({ "main.gd": main, "main.tscn": scene("res://main.gd", "CharacterBody2D") }, "api/unknown-function", "api/coroutine-without-await")).toEqual([]);
  });

  it("still makes the function a coroutine when it awaits itself", () => {
    const awaits = main.replace("\treturn w\n", "\tawait get_tree().process_frame\n\treturn w\n");
    expect(ruleLines({ "main.gd": awaits, "main.tscn": scene("res://main.gd", "CharacterBody2D") }, "api/coroutine-without-await")).toHaveLength(1);
  });
});

describe("inline property accessors", () => {
  it("are not a type, and a type before them is kept", () => {
    const outline = outlineScript("var a: get = _g, set = _s\nvar b: set = _s\nvar hp: int: set = _set_hp, get = _get_hp\nvar mp: int = 3: set = _s\nvar plain: int:\n\tset(v):\n\t\tpass\n");
    expect(outline.variables.map((v) => [v.name, v.type, v.hasDefault])).toEqual([
      ["a", undefined, false],
      ["b", undefined, false],
      ["hp", "int", false],
      ["mp", "int", true],
      ["plain", "int", false],
    ]);
  });

  it("give no unknown-type, and a typed property with an accessor counts as typed", () => {
    const main = lines(
      "extends Node",
      "var _hp: int = 10",
      "var hp: get = _get_hp, set = _set_hp",
      "var armor: set = _set_armor",
      "var mana: int: set = _set_mana, get = _get_mana",
      "func _get_hp() -> int:",
      "\treturn _hp",
      "func _set_hp(v: int) -> void:",
      "\t_hp = v",
      "func _set_armor(v: int) -> void:",
      "\tprint(v)",
      "func _set_mana(v: int) -> void:",
      "\tprint(v)",
      "func _get_mana() -> int:",
      "\treturn 1",
      "func _ready() -> void:",
      "\tprint(mana.foo)",
    );
    expect(ruleLines({ "main.gd": main }, "api/unknown-type", "api/unknown-member")).toEqual([
      'res://main.gd:17: error [api/unknown-member] "foo" does not exist on int in Godot 4.7.',
    ]);
    expect(ruleLines({ "main.gd": main }, "quality/untyped")).toEqual([
      "res://main.gd:3: info [quality/untyped] 2 of 13 declarations have no static type, e.g. var hp (line 3), var armor (line 4).",
    ]);
  });
});

describe("local constants used as types", () => {
  it("resolve a preloaded script and an inner class, and an unknown name is still reported", () => {
    const main = lines(
      "extends Node",
      "class Sub:",
      "\tvar n := 1",
      "func _ready() -> void:",
      '\tconst LocalBullet = preload("res://bullet.gd")',
      "\tvar b: LocalBullet = LocalBullet.new()",
      "\tb.speed = 3.0",
      "\tadd_child(b)",
      "\tconst Inner = Sub",
      "\tvar s: Inner = Inner.new()",
      "\tprint(s.n)",
      "\tvar u: NoSuchThing",
      "\tprint(u)",
    );
    expect(ruleLines({ "main.gd": main, "bullet.gd": "extends Area2D\nvar speed := 100.0\n" }, "api/unknown-type")).toEqual([
      'res://main.gd:12: error [api/unknown-type] Type "NoSuchThing" does not exist in Godot 4.7 or this project.',
    ]);
  });
});

describe("api/coroutine-without-await", () => {
  const loader = lines(
    "extends Node",
    "var _ready_done := false",
    "func load_level(name: String) -> bool:",
    "\tif not _ready_done:",
    "\t\tawait get_tree().process_frame",
    "\tprint(name)",
    "\treturn true",
    "func wait_frames(n: int) -> int:",
    "\tfor i in n:",
    "\t\tawait get_tree().process_frame",
    "\treturn n",
    "func later() -> int:",
    "\tvar cb := func() -> void:",
    "\t\tif true:",
    "\t\t\tawait get_tree().process_frame",
    "\tcb.call()",
    "\treturn 1",
    "func _ready() -> void:",
    '\tvar ok := load_level("a")',
    "\tvar frames: int = wait_frames(3)",
    "\tvar n: int = later()",
    "\tprint(ok, frames, n)",
  );

  it("sees an await inside an if or a loop, and not one inside a lambda", () => {
    expect(ruleLines({ "loader.gd": loader }, "api/coroutine-without-await").map((l) => l.split(" ")[0])).toEqual(["res://loader.gd:19:", "res://loader.gd:20:"]);
  });

  it("checks the calls in an inner class against that class's own functions", () => {
    const main = lines(
      "extends Node",
      "class Cache:",
      "\tvar _data: Dictionary = {}",
      "\tfunc fetch(key: String) -> int:",
      "\t\treturn _data.get(key, 0)",
      "\tfunc total() -> int:",
      '\t\tvar a := fetch("a")',
      '\t\tvar b := fetch("b")',
      "\t\treturn a + b",
      "var cache := Cache.new()",
      "func fetch(key: String) -> int:",
      "\tawait get_tree().process_frame",
      "\treturn cache.fetch(key)",
      "func _ready() -> void:",
      '\tvar v := await fetch("x")',
      "\tprint(v, cache.total())",
    );
    expect(ruleLines({ "main.gd": main }, "api/coroutine-without-await")).toEqual([]);
    const innerAwaits = main.replace("\t\treturn _data.get(key, 0)", "\t\tawait Engine.get_main_loop().process_frame\n\t\treturn _data.get(key, 0)");
    expect(ruleLines({ "main.gd": innerAwaits }, "api/coroutine-without-await").map((l) => l.split(" ")[0])).toEqual(["res://main.gd:8:", "res://main.gd:9:"]);
  });
});

describe("%UniqueName in an inherited scene", () => {
  it("finds a unique node of the base scene, and still reports one that is nowhere", () => {
    const files = {
      "enemy.gd": "class_name EnemyBase\nextends CharacterBody2D\n@onready var sprite: Sprite2D = %Sprite\n",
      "enemy.tscn": '[gd_scene load_steps=2 format=3 uid="uid://benemy0001"]\n\n[ext_resource type="Script" path="res://enemy.gd" id="1_a"]\n\n[node name="Enemy" type="CharacterBody2D"]\nscript = ExtResource("1_a")\n\n[node name="Sprite" type="Sprite2D" parent="."]\nunique_name_in_owner = true\n\n[node name="Hurtbox" type="Area2D" parent="."]\n',
      "boss.tscn": '[gd_scene load_steps=3 format=3 uid="uid://bboss00001"]\n\n[ext_resource type="PackedScene" uid="uid://benemy0001" path="res://enemy.tscn" id="1_e"]\n[ext_resource type="Script" path="res://boss.gd" id="2_b"]\n\n[node name="Boss" instance=ExtResource("1_e")]\nscript = ExtResource("2_b")\n\n[node name="Crown" type="Sprite2D" parent="."]\nunique_name_in_owner = true\n',
      "boss.gd": lines("extends EnemyBase", "@onready var crown: Sprite2D = %Crown", "func _ready() -> void:", "\t%Sprite.scale = Vector2(2, 2)", "\t$Hurtbox.monitoring = true", "\t%Nope.show()"),
    };
    expect(ruleLines(files, "structure/missing-node")).toEqual(["res://boss.gd:6: warning [structure/missing-node] %Nope is not a unique-name node in res://boss.tscn."]);
  });
});

describe("api/physics-change-in-callback", () => {
  it("leaves a Button's disabled alone and still reports a collision shape's", () => {
    const main = lines(
      "extends Node2D",
      "@onready var buy_button: Button = $UI/BuyButton",
      "@onready var shape: CollisionShape2D = $ShopArea/CollisionShape2D",
      "func _on_shop_area_body_entered(_body: Node2D) -> void:",
      "\tbuy_button.disabled = false",
      "\t$UI/BuyButton.disabled = false",
      "\tself.visible = true",
      "func _on_shop_area_body_exited(_body: Node2D) -> void:",
      "\tbuy_button.disabled = true",
      "\t$ShopArea/CollisionShape2D.disabled = true",
      "\tshape.disabled = true",
      "\t$ShopArea.monitoring = false",
      "\tget_unknown().disabled = true",
    );
    const tscn = scene(
      "res://main.gd",
      "Node2D",
      '\n[node name="ShopArea" type="Area2D" parent="."]\n\n[node name="CollisionShape2D" type="CollisionShape2D" parent="ShopArea"]\n\n[node name="UI" type="CanvasLayer" parent="."]\n\n[node name="BuyButton" type="Button" parent="UI"]\n\n[connection signal="body_entered" from="ShopArea" to="." method="_on_shop_area_body_entered"]\n[connection signal="body_exited" from="ShopArea" to="." method="_on_shop_area_body_exited"]\n',
    );
    expect(ruleLines({ "main.gd": main, "main.tscn": tscn }, "api/physics-change-in-callback").map((l) => l.split(" ")[0])).toEqual([
      "res://main.gd:10:",
      "res://main.gd:11:",
      "res://main.gd:12:",
      "res://main.gd:13:",
    ]);
  });
});

describe("quality/time-scale-not-restored", () => {
  it("counts a tween back to 1.0 and a saved value put back as restores", () => {
    const tween = 'extends Node\nfunc hit_stop() -> void:\n\tEngine.time_scale = 0.05\n\tvar tween := create_tween().set_ignore_time_scale()\n\ttween.tween_property(Engine, "time_scale", 1.0, 0.3)\n';
    const saved = lines(
      "extends Node",
      "var _saved_scale := 1.0",
      "func slow_motion(duration: float) -> void:",
      "\t_saved_scale = Engine.time_scale",
      "\tEngine.time_scale = 0.25",
      "\tawait get_tree().create_timer(duration, true, false, true).timeout",
      "\tEngine.time_scale = _saved_scale",
      "func _exit_tree() -> void:",
      "\tEngine.time_scale = _saved_scale",
    );
    expect(ruleLines({ "main.gd": tween, "slowmo.gd": saved }, "quality/time-scale-not-restored")).toEqual([]);
    expect(ruleLines({ "main.gd": "extends Node\nfunc slow() -> void:\n\tEngine.time_scale = 0.25\n" }, "quality/time-scale-not-restored")).toHaveLength(1);
    // Saving the value without ever putting it back is no restore.
    expect(ruleLines({ "main.gd": "extends Node\nvar _s := 1.0\nfunc slow() -> void:\n\t_s = Engine.time_scale\n\tEngine.time_scale = 0.25\n" }, "quality/time-scale-not-restored")).toHaveLength(1);
  });
});

describe("quality/unused-signal", () => {
  it("counts deferred emission, and backs off for emit_signal() with a name from a variable", () => {
    const deferred = lines(
      "extends Node",
      "signal died",
      "signal respawned",
      "signal never",
      "signal bound",
      "func kill() -> void:",
      '\temit_signal.call_deferred("died")',
      "func respawn() -> void:",
      '\tcall_deferred("emit_signal", &"respawned")',
      "func later() -> void:",
      '\tget_tree().create_timer(1.0).timeout.connect(emit_signal.bind("bound"))',
    );
    expect(ruleLines({ "main.gd": deferred }, "quality/unused-signal")).toEqual(['res://main.gd:4: warning [quality/unused-signal] Signal "never" is declared but never emitted.']);
    const relay = lines("extends Node", "signal hit(amount: int)", "func _relay(signal_name: StringName, amount: int) -> void:", "\temit_signal(signal_name, amount)", "func _ready() -> void:", '\t_relay(&"hit", 3)');
    expect(ruleLines({ "main.gd": relay }, "quality/unused-signal")).toEqual([]);
    // A relay in another class does not emit this class's signals.
    expect(ruleLines({ "main.gd": "extends Node\nsignal hit\n", "other.gd": relay.replace("signal hit(amount: int)\n", "") }, "quality/unused-signal")).toHaveLength(1);
  });
});

describe("api/godot3-syntax", () => {
  it("leaves a call of a method named export alone and still reports export var", () => {
    const main = 'extends CharacterBody2D\nfunc export(path: String) -> void:\n\tprint(path)\nfunc _ready() -> void:\n\texport("user://level.json")\n';
    expect(ruleLines({ "main.gd": main }, "api/godot3-syntax")).toEqual([]);
    expect(ruleLines({ "main.gd": "extends Node\nexport var x = 1\nexport(int, 0, 10) var y = 1\nexport onready var z = 2\n" }, "api/godot3-syntax").map((l) => l.split(" ")[0])).toEqual([
      "res://main.gd:2:",
      "res://main.gd:3:",
      "res://main.gd:4:",
    ]);
  });
});

describe("structure/unused-script", () => {
  it("counts a preload by uid:// as a reference", () => {
    const files = {
      "main.tscn": scene("res://main.gd"),
      "main.gd": 'extends Node\nconst Helper = preload("uid://bspawnhelp1")\nfunc _ready() -> void:\n\tvar h: Helper = Helper.new()\n\tadd_child(h.make())\n',
      "spawner_helper.gd": "extends RefCounted\nfunc make() -> Node:\n\treturn Node.new()\n",
      "spawner_helper.gd.uid": "uid://bspawnhelp1\n",
      "lonely.gd": "extends RefCounted\n",
      "lonely.gd.uid": "uid://blonely0001\n",
    };
    expect(ruleLines(files, "structure/unused-script")).toEqual(["res://lonely.gd: info [structure/unused-script] No scene, resource, autoload or script refers to this script."]);
  });
});

describe("performance/node-lookup-per-frame", () => {
  it("treats `if not is_instance_valid(x):` as a lazy cache", () => {
    const main = lines(
      "extends Node2D",
      "var target: Node2D",
      "func _process(_delta: float) -> void:",
      "\tif not is_instance_valid(target):",
      '\t\ttarget = get_tree().get_first_node_in_group("player")',
      "\tif target == null:",
      '\t\ttarget = get_tree().get_first_node_in_group("player")',
      "\tif target:",
      '\t\ttarget = get_tree().get_first_node_in_group("player")',
    );
    expect(ruleLines({ "main.gd": main }, "performance/node-lookup-per-frame").map((l) => l.split(" ")[0])).toEqual(["res://main.gd:9:"]);
  });
});

describe("quality/naming", () => {
  it("accepts snake_case and PascalCase in any script", () => {
    const main = "class_name Ünïcode\nextends Node\nconst GRÖSSE_MAX := 3\nvar größe := 1\nvar vitesse_élevée := 2.0\nvar MyVar := 1\nfunc grüß() -> void:\n\tprint(größe)\nfunc DoThing() -> void:\n\tpass\n";
    expect(ruleLines({ "unicode.gd": main }, "quality/naming").map((l) => l.split(" ").slice(0, 1).concat(l.split(" ").slice(3, 5)).join(" "))).toEqual([
      'res://unicode.gd:6: Variable "MyVar"',
      'res://unicode.gd:9: Function "DoThing"',
    ]);
  });
});

describe("structure/missing-node", () => {
  it("leaves a node path alone that the script tests with has_node() first", () => {
    const main = lines(
      "extends Node",
      "func _ready() -> void:",
      '\tif has_node("Optional"):',
      "\t\t$Optional.queue_free()",
      '\tif has_node(^"UI/Hint"):',
      '\t\tget_node("UI/Hint").hide()',
      "\t$Missing.hide()",
    );
    const tscn = scene("res://main.gd", "Node", '\n[node name="UI" type="CanvasLayer" parent="."]\n');
    expect(ruleLines({ "main.gd": main, "main.tscn": tscn }, "structure/missing-node")).toEqual([
      'res://main.gd:7: warning [structure/missing-node] Node "Missing" does not exist under the root node in res://main.tscn.',
    ]);
  });
});

describe("quality/untyped", () => {
  it("does not count match-pattern bindings, which cannot have a type", () => {
    const inventory = lines(
      "class_name Inventory",
      "extends RefCounted",
      "func describe(value: Variant) -> String:",
      "\tmatch value:",
      "\t\tnull:",
      '\t\t\treturn "nothing"',
      "\t\tvar other when other is Inventory:",
      '\t\t\treturn "inv"',
      "\t\t[var first, ..]:",
      "\t\t\treturn str(first)",
      "\t\tvar bound:",
      "\t\t\tvar x = 1",
      "\t\t\treturn str(bound, x)",
    );
    expect(ruleLines({ "inventory.gd": inventory }, "quality/untyped")).toEqual([
      "res://inventory.gd:12: info [quality/untyped] 1 of 3 declarations have no static type, e.g. var x (line 12).",
    ]);
  });
});

describe("raw strings", () => {
  it("keep an escaped quote inside, as Godot's tokenizer does", () => {
    const main = 'extends Node\n\nconst QUOTE := r"\\""\n\n\nfunc strip_quotes(text: String) -> String:\n\treturn text.replace(QUOTE, "")\n\n\nfunc _ready() -> void:\n\tprint(strip_quotes("a"))\n';
    expect(outlineScript(main).functions.map((f) => [f.name, f.line])).toEqual([
      ["strip_quotes", 6],
      ["_ready", 10],
    ]);
    expect(outlineScript("const P := r\"[\\\"']\"\nfunc a() -> void:\n\tpass\n").functions.map((f) => f.name)).toEqual(["a"]);
    expect(outlineScript("const P := r'\\''\nfunc a() -> void:\n\tpass\n").functions.map((f) => f.name)).toEqual(["a"]);
    // A backslash before anything else is kept as it is, and the next quote ends the string.
    expect(logicalLines('var r := r"\\d+"\nvar s := r"a\\\\"\nfunc a() -> void:\n\tpass\n').map((l) => l.text)).toEqual(['var r := r"\\d+"', 'var s := r"a\\\\"', "func a() -> void:", "pass"]);
  });
});
