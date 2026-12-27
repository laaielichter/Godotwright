import { describe, expect, it } from "vitest";
import { formatFinding } from "../src/review/format.js";
import { reviewProject } from "../src/review/review.js";
import { makeProject } from "./helpers.js";

const PROJECT = '[application]\nconfig/name="T"\nrun/main_scene="res://main.tscn"\nconfig/features=PackedStringArray("4.7")\n';
const SCENE = '[gd_scene load_steps=2 format=3]\n[ext_resource type="Script" path="res://main.gd" id="1"]\n[node name="Main" type="Node"]\nscript = ExtResource("1")\n';

/** Formatted findings above info for a throwaway project whose main.gd is `gd`. */
function findings(gd: string, files: Record<string, string> = {}): string[] {
  const root = makeProject({ "project.godot": PROJECT, ".gitignore": ".godot/\n", "main.tscn": SCENE, "main.gd": gd, ...files });
  return reviewProject(root).findings.filter((f) => f.severity !== "info").map(formatFinding);
}

describe("unique-name nodes after keywords", () => {
  const PLAYER_SCENE = `${SCENE}[node name="Player" type="Node" parent="."]\nunique_name_in_owner = true\n`;
  const script = [
    "extends Node",
    "",
    "var state := 0",
    "",
    "func _ready() -> void:",
    "\tawait %Player.ready",
    "\tvar s := 1 if state else %Player.get_index()",
    "\tmatch %Player.name:",
    "\t\t_:",
    "\t\t\tpass",
    "\tvar n := 10 % 3",
    "\tprint(n, state % 2, s)",
  ].join("\n");

  it("reads %Name after await, else and match as a unique-name node, and keeps % as modulo", () => {
    expect(findings(script, { "main.tscn": PLAYER_SCENE })).toEqual([]);
  });

  it("checks %Name after await, else and match against the scene", () => {
    expect(findings(script).filter((l) => l.includes("[structure/"))).toEqual([
      "res://main.gd:6: warning [structure/missing-node] %Player is not a unique-name node in res://main.tscn.",
      "res://main.gd:7: warning [structure/missing-node] %Player is not a unique-name node in res://main.tscn.",
      "res://main.gd:8: warning [structure/missing-node] %Player is not a unique-name node in res://main.tscn.",
    ]);
  });
});

describe("Godot 3 syntax", () => {
  it("ignores Godot 3 words inside string literals", () => {
    expect(
      findings(
        [
          "extends Node",
          "",
          "func _ready() -> void:",
          '\tprint("setget is gone, yield( and funcref( and .instance() are Godot 3")',
          '\tpush_warning("export var, onready var and tool are Godot 3 too")',
          "\tprint('connect(\"hit\", self, \"_on_hit\")')",
        ].join("\n"),
      ).filter((l) => l.includes("[api/godot3-syntax]")),
    ).toEqual([]);
  });

  it("does not flag a project's own instance() method as Godot 3 syntax", () => {
    expect(
      findings(
        [
          "extends Node",
          "",
          "var _pool: Node",
          "",
          "func instance() -> Node:",
          "\treturn _pool",
          "",
          "func _ready() -> void:",
          "\tprint(self.instance())",
        ].join("\n"),
      ).filter((l) => l.includes("[api/godot3-syntax]")),
    ).toEqual([]);
  });

  it("still reports PackedScene.instance() when the project has no instance() method", () => {
    expect(
      findings(
        [
          "extends Node",
          "",
          "func _ready() -> void:",
          '\tadd_child(preload("res://player.tscn").instance())',
        ].join("\n"),
        { "player.tscn": '[gd_scene format=3]\n[node name="Player" type="Node"]\n' },
      ).filter((l) => l.includes("[api/godot3-syntax]")),
    ).toEqual([
      "res://main.gd:4: error [api/godot3-syntax] Godot 3 syntax: `PackedScene.instance()` is `instantiate()` in Godot 4.",
    ]);
  });

  it("suggests the Packed type when a Godot 3 Pool array is called as a constructor", () => {
    const [finding] = findings(
      ["extends Node", "", "func _ready() -> void:", "\tvar names = PoolStringArray()"].join("\n"),
    ).filter((l) => l.includes("[api/unknown-function]"));
    expect(finding).toContain("`PackedStringArray`");
    expect(finding).not.toContain("Did you mean");
  });

  it("gives the Godot 4 form of Godot 3 functions that have no one-to-one rename", () => {
    const unknown = (line: string, base = "Node") =>
      findings([`extends ${base}`, "", "func _ready() -> void:", `\t${line}`].join("\n")).filter((l) =>
        l.includes("[api/unknown-function]"),
      );
    expect(unknown("var s = to_json({})")[0]).toContain("In Godot 4 use `JSON.stringify(v)`.");
    expect(unknown('var d = parse_json("{}")')[0]).toContain("In Godot 4 use `JSON.parse_string(s)`.");
    expect(unknown("var p = polar2cartesian(1.0, 0.5)")[0]).toContain("`Vector2.from_angle(a) * r`");
    expect(unknown('var c = ColorN("red")')[0]).toContain("`Color(\"red\") or Color.RED`");
    expect(unknown("update()", "Node2D")[0]).toContain("In Godot 4 use `queue_redraw()`.");
    expect(unknown("update()", "Node")[0]).not.toContain("queue_redraw");
    expect(unknown("var s = to_json({})")[0]).not.toContain("Did you mean");
  });

  it("does not report funcref() as an unknown function as well", () => {
    expect(
      findings(
        ["extends Node", "", "func _ready() -> void:", '\tvar f = funcref(self, "go")'].join("\n"),
      ).filter((l) => l.includes("[api/")),
    ).toEqual([
      'res://main.gd:4: error [api/godot3-syntax] Godot 3 syntax: `funcref()` is a Callable in Godot 4: `object.method` or `Callable(object, "method")`.',
    ]);
  });

  it("still reports Godot 3 syntax in code", () => {
    expect(
      findings(
        [
          "extends Node",
          "",
          "var hp = 3 setget set_hp",
          "",
          "func _ready() -> void:",
          "\tyield(get_tree(), \"idle_frame\")",
        ].join("\n"),
      ).filter((l) => l.includes("[api/godot3-syntax]")),
    ).toEqual([
      "res://main.gd:3: error [api/godot3-syntax] Godot 3 syntax: `setget` is gone in Godot 4; use `var x: T: set = _set_x, get = _get_x` or set()/get blocks.",
      "res://main.gd:6: error [api/godot3-syntax] Godot 3 syntax: `yield()` is `await` in Godot 4, e.g. `await get_tree().create_timer(1.0).timeout`.",
    ]);
  });
});

describe("signals added at runtime", () => {
  const RUNTIME_SIGNAL = [
    "extends Node",
    "",
    "func _ready() -> void:",
    '\tadd_user_signal("hit", [{"name": "amount", "type": TYPE_INT}])',
    '\tconnect("hit", _on_hit)',
    "\tself.hit.connect(_on_hit)",
    '\temit_signal("hit", 3)',
    "",
    "func _on_hit(amount: int) -> void:",
    "\tprint(amount)",
  ].join("\n");

  it("accepts signals created with add_user_signal() in connect, emit and member access", () => {
    expect(findings(RUNTIME_SIGNAL).filter((l) => l.includes("[api/"))).toEqual([]);
  });

  it("accepts a signal that a base script adds with add_user_signal()", () => {
    expect(
      findings(
        ['extends "res://base.gd"', "", "func _ready() -> void:", '\tconnect("died", _on_died)', "", "func _on_died() -> void:", "\tpass"].join("\n"),
        { "base.gd": 'extends Node\n\nfunc _init() -> void:\n\tadd_user_signal("died")\n' },
      ).filter((l) => l.includes("[api/")),
    ).toEqual([]);
  });

  it("still reports a signal that no script adds or declares", () => {
    const lines = findings(`${RUNTIME_SIGNAL}\n\nfunc _later() -> void:\n\temit_signal("missing")\n`);
    expect(lines.filter((l) => l.includes("[api/"))).toEqual([
      'res://main.gd:13: error [api/unknown-signal] Signal "missing" is not declared on this class or its parents.',
    ]);
  });
});

describe("Variant enums", () => {
  it("reads Variant.Type and Variant.Operator members without calling Variant unknown", () => {
    expect(
      findings(
        [
          "extends Node",
          "",
          "func _ready() -> void:",
          "\tvar t := Variant.Type.TYPE_INT",
          "\tvar op: Variant.Operator = Variant.Operator.OP_ADD",
          "\tprint(t, op, Variant.Operator.OP_MULTIPLY)",
        ].join("\n"),
      ).filter((l) => l.includes("[api/")),
    ).toEqual([]);
  });

  it("still reports a misspelled class in front of an enum", () => {
    const lines = findings("extends Node\n\nfunc _ready() -> void:\n\tprint(Varient.Type.TYPE_INT)\n");
    expect(lines.filter((l) => l.includes("[api/"))).toHaveLength(1);
    expect(lines[0]).toContain('"Varient" is not a class, singleton, autoload or variable in Godot 4.7');
  });
});

describe("moved Godot 3 time functions", () => {
  it("suggests a millisecond timestamp for OS.get_system_time_msecs()", () => {
    expect(findings("extends Node\n\nfunc _ready() -> void:\n\tvar ms := OS.get_system_time_msecs()\n\tprint(ms)\n")).toEqual([
      'res://main.gd:4: error [api/unknown-member] Method "get_system_time_msecs()" does not exist on OS in Godot 4.7. In Godot 4 use int(Time.get_unix_time_from_system() * 1000).',
    ]);
  });
});

describe("moved Godot 3 members (#186)", () => {
  const unknown = (kind: string, name: string, cls: string, use: string) =>
    `${kind} "${name}${kind === "Method" ? "()" : ""}" does not exist on ${cls} in Godot 4.7. In Godot 4 use ${use}.`;

  it("names the Godot 4 form of ten more members of OS, Input and Array", () => {
    const script = [
      "extends Node",
      "",
      "var items := [3, 1, 2]",
      "",
      "func _ready() -> void:",
      "\tvar secs := OS.get_system_time_secs()",
      "\tOS.set_window_fullscreen(true)",
      "\tvar dpi := OS.get_screen_dpi()",
      "\tOS.set_use_vsync(true)",
      "\tOS.window_maximized = true",
      "\tvar text := OS.get_clipboard()",
      "\tOS.set_clipboard(text)",
      "\tOS.set_window_resizable(false)",
      "\tOS.set_window_size(Vector2i(640, 480))",
      "\tvar size := OS.get_window_size()",
      "\tvar speed := Input.get_mouse_speed()",
      "\titems.invert()",
      "\tprint(secs, dpi, size, speed)",
      "",
    ].join("\n");
    const lines = findings(script).filter((l) => l.includes("[api/"));
    const expected = [
      [6, "Method", "get_system_time_secs", "OS", "int(Time.get_unix_time_from_system())"],
      [7, "Method", "set_window_fullscreen", "OS", "get_window().mode = Window.MODE_FULLSCREEN (Window.MODE_WINDOWED to leave it)"],
      [8, "Method", "get_screen_dpi", "OS", "DisplayServer.screen_get_dpi()"],
      [9, "Method", "set_use_vsync", "OS", "DisplayServer.window_set_vsync_mode()"],
      [10, "Property", "window_maximized", "OS", "get_window().mode = Window.MODE_MAXIMIZED"],
      [11, "Method", "get_clipboard", "OS", "DisplayServer.clipboard_get()"],
      [12, "Method", "set_clipboard", "OS", "DisplayServer.clipboard_set()"],
      [13, "Method", "set_window_resizable", "OS", "get_window().unresizable = not b"],
      [14, "Method", "set_window_size", "OS", "DisplayServer.window_get_size() / window_set_size()"],
      [15, "Method", "get_window_size", "OS", "DisplayServer.window_get_size() / window_set_size()"],
      [16, "Method", "get_mouse_speed", "Input", "Input.get_last_mouse_velocity()"],
      [17, "Method", "invert", "Array", "reverse() on the same array"],
    ] as const;
    expect(lines).toEqual(
      expected.map(([line, kind, name, cls, use]) => `res://main.gd:${line}: error [api/unknown-member] ${kind === "Property" ? `"${name}" does not exist on ${cls} in Godot 4.7. In Godot 4 use ${use}.` : unknown(kind, name, cls, use)}`),
    );
    expect(lines.join("\n")).not.toMatch(/Did you mean/);
  });

  it("stays quiet on the Godot 4 forms and on members of the project's own classes", () => {
    const own = "class_name Pasteboard\nextends RefCounted\n\nfunc get_clipboard() -> String:\n\treturn \"\"\n\nfunc get_mouse_speed() -> float:\n\treturn 0.0\n\nfunc invert() -> void:\n\tpass\n";
    const script = [
      "extends Node",
      "",
      "var items := [3, 1, 2]",
      "var board := Pasteboard.new()",
      "",
      "func _ready() -> void:",
      "\tvar secs := int(Time.get_unix_time_from_system())",
      "\tget_window().mode = Window.MODE_FULLSCREEN",
      "\tget_window().unresizable = true",
      "\tvar dpi := DisplayServer.screen_get_dpi()",
      "\tDisplayServer.window_set_vsync_mode(DisplayServer.VSYNC_ENABLED)",
      "\tDisplayServer.clipboard_set(DisplayServer.clipboard_get())",
      "\tvar speed := Input.get_last_mouse_velocity()",
      "\titems.reverse()",
      "\tprint(secs, dpi, speed, board.get_clipboard(), board.get_mouse_speed())",
      "\tboard.invert()",
      "",
    ].join("\n");
    expect(findings(script, { "pasteboard.gd": own }).filter((l) => l.includes("[api/"))).toEqual([]);
  });
});

describe("argument counts", () => {
  const twoParams = "extends Node\n\nfunc f(a, b) -> int:\n\treturn 0\n\n";

  it("counts the arguments of a call that has a prototype name as an argument", () => {
    // `constructor` is an Object.prototype name; it must not open a bracket that hides the second call's commas.
    const lines = findings(`${twoParams}func _ready() -> void:\n\tvar v := f(constructor, 2) + f(1, 2)\n\tprint(v)\n`);
    expect(lines.filter((l) => l.includes("[api/"))).toEqual([]);
  });

  it("still counts a wrong argument list next to a prototype name", () => {
    const lines = findings(`${twoParams}func _ready() -> void:\n\tvar v := f(constructor, 2, 3) + f(1, 2)\n\tprint(v)\n`);
    expect(lines.filter((l) => l.includes("[api/wrong-arguments]"))).toEqual([
      "res://main.gd:7: error [api/wrong-arguments] f() takes 2 arguments, but 3 are given.",
    ]);
  });
});

describe("type tests that can never be true", () => {
  // Every case below was checked against Godot 4.7.2: the reported ones stop with a parse error, the others load.
  const fn = (params: string, body: string) => findings(`extends Node\n\n\nfunc f(${params}) -> void:\n\t${body}\n`).filter((f) => f.includes("impossible-type-test"));

  it("reports is/as between classes where neither inherits from the other", () => {
    expect(fn("visual: VisualInstance3D", "print(visual is Camera3D)")).toEqual([
      'res://main.gd:5: error [api/impossible-type-test] "visual" has type VisualInstance3D, so "visual is Camera3D" can never be true (neither class inherits from the other). Godot stops with a parse error.',
    ]);
    expect(fn("a: Area2D", "print(a as CharacterBody2D)")[0]).toContain('Invalid cast: "a" has type Area2D, which can never be converted to CharacterBody2D');
    expect(fn("r: Resource", "print(r is Node)")).toHaveLength(1);
    expect(fn("n: Node", "print(n as Resource)")).toHaveLength(1);
  });

  it("reports a class against a built-in type, and is between two different built-in types", () => {
    expect(fn("i: int", "print(i is Node)")).toHaveLength(1);
    expect(fn("i: int", "print(i as Node)")).toHaveLength(1);
    expect(fn("x: float", "print(x is int)")).toHaveLength(1);
    expect(fn("s: String", "print(s is StringName)")).toHaveLength(1);
  });

  it("stays quiet where Godot accepts the test", () => {
    for (const [params, body] of [
      ["n: Node", "print(n is Node2D)"],
      ["n: Node2D", "print(n is Node)"],
      ["v: Variant", "print(v is Camera3D)"],
      ["o: Object", "print(o is Node)"],
      ["r: RefCounted", "print(r is Resource)"],
      ["t: Texture2D", "print(t is ImageTexture)"],
      ["a: Array[int]", "print(a is Array)"],
      ["x: float", "print(x as int)"],
      ["s: String", "print(s as StringName)"],
      ["v: Vector2", "print(v as Vector2i)"],
      ["n: Node", "print(not n is Node2D)"],
    ]) {
      expect(fn(params!, body!), `${params}: ${body}`).toEqual([]);
    }
  });

  it("leaves script classes alone: a node can carry a script that extends one of its base classes", () => {
    const files = { "enemy.gd": "class_name Enemy\nextends Node2D\n" };
    const out = findings("extends Node\n\n\nfunc f(b: CharacterBody2D) -> void:\n\tprint(b is Enemy)\n", files).filter((f) => f.includes("impossible"));
    expect(out).toEqual([]);
  });
});

describe("api/export-without-type", () => {
  it("flags @export var without type or default value", () => {
    const script = [
      "extends Node",
      "",
      "@export var speed",
      "@export",
      "var count",
    ].join("\n");
    expect(findings(script).filter((f) => f.includes("[api/export-without-type]"))).toEqual([
      'res://main.gd:3: error [api/export-without-type] "@export var speed" needs a type or a default value: Godot 4 cannot infer an export\'s type without an initializer.',
      'res://main.gd:5: error [api/export-without-type] "@export var count" needs a type or a default value: Godot 4 cannot infer an export\'s type without an initializer.',
    ]);
  });

  it("stays quiet for typed, initialized or non-export variables", () => {
    const script = [
      "extends Node",
      "",
      "@export var speed: float",
      "@export var count = 200",
      "@export var ratio := 1.5",
      "@export_range(0, 10) var power",
      "var unexported",
    ].join("\n");
    expect(findings(script).filter((f) => f.includes("[api/export-without-type]"))).toEqual([]);
  });
});

describe("api/node-only-member", () => {
  it("flags @onready in Resource, plain RefCounted and inner classes", () => {
    const scriptResource = ["extends Resource", "", "@onready var x = 1"].join("\n");
    expect(findings(scriptResource).filter((f) => f.includes("[api/node-only-member]"))).toEqual([
      'res://main.gd:3: error [api/node-only-member] "@onready" can only be used in classes that inherit "Node".',
    ]);

    const scriptNoExtends = ["@onready var x = 1"].join("\n");
    expect(findings(scriptNoExtends).filter((f) => f.includes("[api/node-only-member]"))).toEqual([
      'res://main.gd:1: error [api/node-only-member] "@onready" can only be used in classes that inherit "Node".',
    ]);

    const scriptInner = [
      "extends Node",
      "",
      "class Helper:",
      "\t@onready var x = 1",
    ].join("\n");
    expect(findings(scriptInner).filter((f) => f.includes("[api/node-only-member]"))).toEqual([
      'res://main.gd:4: error [api/node-only-member] "@onready" can only be used in classes that inherit "Node".',
    ]);
  });

  it("flags node export in a script that extends Resource", () => {
    const script = ["extends Resource", "", "@export var target: Node3D"].join("\n");
    expect(findings(script).filter((f) => f.includes("[api/node-only-member]"))).toEqual([
      'res://main.gd:3: error [api/node-only-member] Node export is only supported in Node-derived classes, but the current class inherits "Resource".',
    ]);
  });

  it("stays quiet for Node scripts, non-Node exports in Resource, and unresolved bases", () => {
    const nodeScripts = [
      ["extends Node2D", "", "@onready var a = 1", "@export var target: Node3D"].join("\n"),
      ["extends CharacterBody3D", "", "@onready var b = 2"].join("\n"),
      ["extends Resource", "", "@export var tex: Texture2D"].join("\n"),
      ["extends MissingBase", "", "@onready var c = 3", "@export var target: Node3D"].join("\n"),
    ];
    for (const s of nodeScripts) {
      expect(findings(s).filter((f) => f.includes("[api/node-only-member]"))).toEqual([]);
    }
  });
});

describe("api/redefines-native-member", () => {
  it("flags variables, constants and signals that redefine inherited native members", () => {
    const script = [
      "extends CharacterBody2D",
      "",
      "var velocity = Vector2.ZERO",
      "const MOTION_MODE_GROUNDED = 0",
    ].join("\n");
    expect(findings(script).filter((f) => f.includes("[api/redefines-native-member]"))).toEqual([
      "res://main.gd:3: error [api/redefines-native-member] Member \"velocity\" redefined (original in native class 'CharacterBody2D'): remove it to use the inherited property, or rename it.",
      "res://main.gd:4: error [api/redefines-native-member] Member \"MOTION_MODE_GROUNDED\" redefined (original in native class 'CharacterBody2D'): remove it to use the inherited constant, or rename it.",
    ]);

    const scriptSprite = ["extends Sprite2D", "", "var position = Vector2.ZERO"].join("\n");
    expect(findings(scriptSprite).filter((f) => f.includes("[api/redefines-native-member]"))).toEqual([
      "res://main.gd:3: error [api/redefines-native-member] Member \"position\" redefined (original in native class 'Node2D'): remove it to use the inherited property, or rename it.",
    ]);

    const scriptSignal = ["extends Node", "", "signal ready"].join("\n");
    expect(findings(scriptSignal).filter((f) => f.includes("[api/redefines-native-member]"))).toEqual([
      "res://main.gd:3: error [api/redefines-native-member] Member \"ready\" redefined (original in native class 'Node'): remove it to use the inherited signal, or rename it.",
    ]);
  });

  it("stays quiet for inner classes, functions with same name, and unresolved bases", () => {
    const scriptInner = [
      "extends CharacterBody2D",
      "",
      "class Data:",
      "\tvar velocity = Vector2.ZERO",
    ].join("\n");
    expect(findings(scriptInner).filter((f) => f.includes("[api/redefines-native-member]"))).toEqual([]);

    const scriptFunc = [
      "extends CharacterBody2D",
      "",
      "func velocity() -> void:",
      "\tpass",
    ].join("\n");
    expect(findings(scriptFunc).filter((f) => f.includes("[api/redefines-native-member]"))).toEqual([]);

    const scriptUnresolved = [
      "extends UnresolvedCustomClass",
      "",
      "var velocity = Vector2.ZERO",
    ].join("\n");
    expect(findings(scriptUnresolved).filter((f) => f.includes("[api/redefines-native-member]"))).toEqual([]);
  });
});

describe("api/assign-to-constant", () => {
  it("flags plain and compound assignments to the class's own constants", () => {
    const script = [
      "extends Node",
      "",
      "const MAX_HEALTH := 100",
      "const SPEEDS = [1, 2, 3]",
      "",
      "func _ready() -> void:",
      "\tMAX_HEALTH = 150",
      "\tSPEEDS = [4, 5]",
      "\tMAX_HEALTH += 10",
    ].join("\n");
    expect(findings(script).filter((f) => f.includes("[api/assign-to-constant]"))).toEqual([
      'res://main.gd:7: error [api/assign-to-constant] "MAX_HEALTH" is a constant, and Godot cannot assign a new value to a constant. Make it a `var`, or stop assigning to it.',
      'res://main.gd:8: error [api/assign-to-constant] "SPEEDS" is a constant, and Godot cannot assign a new value to a constant. Make it a `var`, or stop assigning to it.',
      'res://main.gd:9: error [api/assign-to-constant] "MAX_HEALTH" is a constant, and Godot cannot assign a new value to a constant. Make it a `var`, or stop assigning to it.',
    ]);
  });

  it("flags self.X assignments, even when a parameter shadows the constant's name", () => {
    const script = [
      "extends Node",
      "",
      "const MAX_HEALTH := 100",
      "",
      "class Inner:",
      "\tconst LIMIT := 5",
      "",
      "\tfunc bump() -> void:",
      "\t\tself.LIMIT = 6",
      "",
      "func _ready() -> void:",
      "\tself.MAX_HEALTH = 150",
      "\tself.MAX_HEALTH += 10",
      "",
      "func check(MAX_HEALTH: int) -> void:",
      "\tself.MAX_HEALTH = MAX_HEALTH",
    ].join("\n");
    expect(findings(script).filter((f) => f.includes("[api/assign-to-constant]"))).toEqual([
      'res://main.gd:9: error [api/assign-to-constant] "LIMIT" is a constant, and Godot cannot assign a new value to a constant. Make it a `var`, or stop assigning to it.',
      'res://main.gd:12: error [api/assign-to-constant] "MAX_HEALTH" is a constant, and Godot cannot assign a new value to a constant. Make it a `var`, or stop assigning to it.',
      'res://main.gd:13: error [api/assign-to-constant] "MAX_HEALTH" is a constant, and Godot cannot assign a new value to a constant. Make it a `var`, or stop assigning to it.',
      'res://main.gd:16: error [api/assign-to-constant] "MAX_HEALTH" is a constant, and Godot cannot assign a new value to a constant. Make it a `var`, or stop assigning to it.',
    ]);
  });

  it("flags Other.X when Other resolves to a script with that constant", () => {
    const other = ["class_name Other", "extends Node", "", "const MAX_HEALTH := 100", "const SPEEDS = [1, 2, 3]", "", "var health := 100"].join("\n");
    const script = [
      "extends Node",
      "",
      "const Alias = preload(\"res://other.gd\")",
      "",
      "class Inner:",
      "\tconst LIMIT := 5",
      "",
      "var player: Other",
      "",
      "func _ready() -> void:",
      "\tOther.MAX_HEALTH = 150",
      "\tAlias.MAX_HEALTH += 10",
      "\tInner.LIMIT = 6",
      "\tplayer.MAX_HEALTH = 150",
      "\tvar typed: Other = player",
      "\ttyped.SPEEDS = [4, 5]",
      "\tvar inferred := Other.new()",
      "\tinferred.MAX_HEALTH = 150",
      "\tconst Local = preload(\"res://other.gd\")",
      "\tLocal.MAX_HEALTH = 150",
    ].join("\n");
    expect(findings(script, { "other.gd": other }).filter((f) => f.includes("[api/assign-to-constant]"))).toEqual([
      'res://main.gd:11: error [api/assign-to-constant] "MAX_HEALTH" is a constant, and Godot cannot assign a new value to a constant. Make it a `var`, or stop assigning to it.',
      'res://main.gd:12: error [api/assign-to-constant] "MAX_HEALTH" is a constant, and Godot cannot assign a new value to a constant. Make it a `var`, or stop assigning to it.',
      'res://main.gd:13: error [api/assign-to-constant] "LIMIT" is a constant, and Godot cannot assign a new value to a constant. Make it a `var`, or stop assigning to it.',
      'res://main.gd:14: error [api/assign-to-constant] "MAX_HEALTH" is a constant, and Godot cannot assign a new value to a constant. Make it a `var`, or stop assigning to it.',
      'res://main.gd:16: error [api/assign-to-constant] "SPEEDS" is a constant, and Godot cannot assign a new value to a constant. Make it a `var`, or stop assigning to it.',
      'res://main.gd:18: error [api/assign-to-constant] "MAX_HEALTH" is a constant, and Godot cannot assign a new value to a constant. Make it a `var`, or stop assigning to it.',
      'res://main.gd:20: error [api/assign-to-constant] "MAX_HEALTH" is a constant, and Godot cannot assign a new value to a constant. Make it a `var`, or stop assigning to it.',
    ]);
  });

  it("flags self.X for a constant inherited from a script base class", () => {
    const base = ["class_name Base", "extends Node", "", "const MAX_HEALTH := 100"].join("\n");
    const script = ["extends Base", "", "func _ready() -> void:", "\tself.MAX_HEALTH = 150"].join("\n");
    expect(findings(script, { "base.gd": base }).filter((f) => f.includes("[api/assign-to-constant]"))).toEqual([
      'res://main.gd:4: error [api/assign-to-constant] "MAX_HEALTH" is a constant, and Godot cannot assign a new value to a constant. Make it a `var`, or stop assigning to it.',
    ]);
  });

  it("stays quiet for dotted assignments it cannot resolve confidently", () => {
    const other = ["class_name Other", "extends Node", "", "const MAX_HEALTH := 100", "const SPEEDS = [1, 2, 3]", "", "var health := 100"].join("\n");
    const script = [
      "extends Node",
      "",
      "const MAX_HEALTH := 100",
      "",
      "func _ready() -> void:",
      "\tif self.MAX_HEALTH == 100:",
      "\t\tpass",
      "\tif Other.MAX_HEALTH == 100:",
      "\t\tpass",
      '\tprint("self.MAX_HEALTH = 1") # Other.MAX_HEALTH = 1',
      "\tOther.health = 150",
      "\tOther.SPEEDS[0] = 9",
      "\tUnknown.MAX_HEALTH = 150",
      "\tvar untyped = Other.new()",
      "\tuntyped.MAX_HEALTH = 150",
      "\tvar anything: Variant = Other.new()",
      "\tanything.MAX_HEALTH = 150",
    ].join("\n");
    expect(findings(script, { "other.gd": other }).filter((f) => f.includes("[api/assign-to-constant]"))).toEqual([]);
  });

  it("stays quiet for comparisons, strings, comments, shadowing locals and inner-class constants", () => {
    const script = [
      "extends Node",
      "",
      "const MAX_HEALTH := 100",
      "",
      "class Inner:",
      "\tconst LIMIT := 5",
      "",
      "func check(MAX_HEALTH: int) -> void:",
      "\tMAX_HEALTH = 3",
      "\tif MAX_HEALTH == 100:",
      "\t\tpass",
      '\tprint("MAX_HEALTH = 1") # MAX_HEALTH = 1',
      "\tLIMIT = 6",
      "",
      "func shadow() -> void:",
      "\tvar MAX_HEALTH := 1",
      "\tMAX_HEALTH = 2",
    ].join("\n");
    expect(findings(script).filter((f) => f.includes("[api/assign-to-constant]"))).toEqual([]);
  });
});
