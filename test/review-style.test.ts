import { describe, expect, it } from "vitest";
import { ADVISORY_RULES } from "../src/review/advisory.js";
import { reviewProject } from "../src/review/review.js";
import { RULES } from "../src/review/rules.js";
import { makeProject } from "./helpers.js";

/**
 * The style rules of src/review/checks/style.ts (what gdlint and the GDScript style guide ask for). Each fires only in
 * the form that leaves no doubt; the look-alikes below must stay quiet.
 */

const PROJECT = '[application]\nconfig/name="T"\nrun/main_scene="res://main.tscn"\nconfig/features=PackedStringArray("4.7")\n';
const SCENE = '[gd_scene format=3]\n\n[ext_resource type="Script" path="res://main.gd" id="1"]\n\n[node name="Main" type="Node2D"]\nscript = ExtResource("1")\n';

function review(files: Record<string, string>) {
  return reviewProject(makeProject({ "project.godot": PROJECT, ".gitignore": ".godot/\n", "main.tscn": SCENE, ...files }));
}

function found(body: string[], rule: string, extra: Record<string, string> = {}) {
  return review({ "main.gd": ["extends Node2D", "", ...body].join("\n") + "\n", ...extra }).findings.filter((f) => f.rule === rule && f.file === "res://main.gd");
}

/** Lines of main.gd the rule reports; the body follows `extends Node2D` (line 1) and an empty line. */
const main = (body: string[], rule: string, extra: Record<string, string> = {}): number[] => found(body, rule, extra).map((f) => f.line!).sort((a, b) => a - b);

describe("the style rules are registered", () => {
  it("has each rule with its level, and the two taste rules as advisory", () => {
    for (const id of ["quality/else-after-return", "quality/duplicated-load", "quality/line-too-long", "quality/class-member-order", "quality/comparison-with-boolean"]) {
      expect(RULES[id], id).toMatchObject({ category: "quality", severity: "info" });
    }
    expect(RULES["quality/expression-not-assigned"]).toMatchObject({ category: "quality", severity: "warning" });
    expect(ADVISORY_RULES.has("quality/line-too-long")).toBe(true);
    expect(ADVISORY_RULES.has("quality/class-member-order")).toBe(true);
    expect(ADVISORY_RULES.has("quality/else-after-return")).toBe(false);
    for (const id of ADVISORY_RULES) expect(RULES[id], id).toMatchObject({ severity: "info" });
  });
});

describe("quality/else-after-return", () => {
  const rule = "quality/else-after-return";

  it("reports an else after a branch that returns, breaks or continues", () => {
    const body = [
      "func a(x: int) -> int:",
      "\tif x > 0:",
      "\t\tprint(x)",
      "\t\tprint(x + 1)",
      "\t\treturn 1",
      "\telse:",
      "\t\tprint(0)",
      "\treturn 0",
      "func b(items: Array) -> void:",
      "\tfor i in items:",
      "\t\tif i == null:",
      "\t\t\tcontinue",
      "\t\telse:",
      "\t\t\tprint(i)",
      "\t\t\tprint(i)",
      "\t\t\tprint(i)",
      "\twhile true:",
      "\t\tif items.is_empty():",
      "\t\t\tbreak",
      "\t\telif items.size() > 3:",
      "\t\t\titems.pop_back()",
      "\t\t\titems.pop_back()",
      "\t\t\titems.pop_back()",
    ];
    const f = found(body, rule);
    expect(f.map((x) => x.line)).toEqual([8, 15, 22]);
    expect(f[0]!.message).toContain("`else` after `return`");
    expect(f[0]!.message).toContain("line 4");
    expect(f[2]!.message).toContain("can be a plain `if`");
  });

  it("reports once per chain, at the first branch after the one that leaves", () => {
    const body = ["func a(x: int) -> int:", "\tif x > 0:", "\t\tprint(1)", "\t\tprint(2)", "\t\treturn 1", "\telif x < 0:", "\t\treturn -1", "\telse:", "\t\tprint(3)", "\treturn 0"];
    expect(main(body, rule)).toEqual([8]);
  });

  it("stays quiet for a guard table: every branch one or two lines that leave", () => {
    const body = [
      "func sign_of(x: int) -> int:",
      "\tif x > 0:",
      "\t\treturn 1",
      "\telif x < 0:",
      "\t\treturn -1",
      "\telse:",
      "\t\treturn 0",
      "func name_of(x: int) -> String:",
      "\tif x > 0: return \"plus\"",
      "\telse: return \"minus\"",
    ];
    expect(main(body, rule)).toEqual([]);
  });

  it("stays quiet when the first branch does not always leave", () => {
    const body = [
      "func a(x: int) -> int:",
      "\tif x > 0:",
      "\t\tif x > 5:",
      "\t\t\treturn 5",
      "\telse:",
      "\t\tprint(0)",
      "\tif x < 0:",
      "\t\tprint(1)",
      "\telse:",
      "\t\tprint(2)",
      "\tif x == 3:",
      "\t\treturn 3",
      "\tprint(4)",
      "\treturn 0",
    ];
    expect(main(body, rule)).toEqual([]);
  });

  it("stays quiet when dedenting would declare a variable twice, for a ternary and for match arms", () => {
    const body = [
      "func a(x: int) -> int:",
      "\tif x > 0:",
      "\t\tprint(1)",
      "\t\tprint(2)",
      "\t\treturn 1",
      "\telse:",
      "\t\tvar y := 2",
      "\t\tprint(y)",
      "\tvar y := 3",
      "\treturn y",
      "func b(x: int) -> int:",
      "\treturn 1 if x > 0 else 2",
      "func c(x: int) -> int:",
      "\tmatch x:",
      "\t\t1:",
      "\t\t\treturn 1",
      "\t\t_:",
      "\t\t\treturn 2",
    ];
    expect(main(body, rule)).toEqual([]);
  });
});

describe("quality/duplicated-load", () => {
  const rule = "quality/duplicated-load";
  const files = { "bullet.tscn": '[gd_scene format=3]\n\n[node name="Bullet" type="Node2D"]\n', "icon.png": "" };

  it("reports a path that is loaded twice, once, with the lines", () => {
    const body = ["func a() -> void:", '\tadd_child(load("res://bullet.tscn").instantiate())', "func b() -> void:", '\tadd_child(preload("res://bullet.tscn").instantiate())', "func c() -> void:", '\tadd_child(load("res://bullet.tscn").instantiate())'];
    const f = found(body, rule, files);
    expect(f.map((x) => x.line)).toEqual([6]);
    expect(f[0]!.message).toContain('"res://bullet.tscn" is loaded 3 times');
    expect(f[0]!.message).toContain("lines 4, 6, 8");
    expect(f[0]!.message).toContain("const NAME := preload");
  });

  it("stays quiet for one load, different paths, a path in a comment or a string, and a computed path", () => {
    const body = [
      'const Bullet := preload("res://bullet.tscn")',
      "# load(\"res://bullet.tscn\") is slow",
      "func a(n: String) -> void:",
      "\tadd_child(Bullet.instantiate())",
      '\tprint("load(\\"res://bullet.tscn\\")")',
      '\tprint(load("res://icon.png"))',
      '\tprint(load("res://" + n))',
      '\tprint(load("res://%s.tscn" % n), load("res://%s.tscn" % n))',
    ];
    expect(main(body, rule, files)).toEqual([]);
  });

  it("stays quiet for a load that asks for a fresh copy and for user:// files", () => {
    const body = [
      "func a() -> void:",
      '\tprint(load("res://bullet.tscn"))',
      '\tprint(ResourceLoader.load("res://bullet.tscn", "", ResourceLoader.CACHE_MODE_IGNORE))',
      '\tprint(load("user://save.tres"))',
      '\tprint(load("user://save.tres"))',
    ];
    expect(main(body, rule, files)).toEqual([]);
  });
});

describe("quality/line-too-long", () => {
  const rule = "quality/line-too-long";
  const long = (n: number): string => `\tprint(${Array.from({ length: n }, (_, i) => `value_${i}`).join(", ")})`;

  it("reports the long lines of a script in one finding, counting a tab as 4", () => {
    const f = found(["var value_0 := 0", "func a() -> void:", long(16), "\tprint(1)", long(20)], rule);
    expect(f.map((x) => x.line)).toEqual([5]);
    expect(f[0]!.message).toContain("2 lines are longer than 120 columns");
    expect(f[0]!.message).toContain("lines 5, 7");
    // 117 characters after one tab: 121 columns.
    const exact = (chars: number) => `\tprint(${"1".repeat(chars - 7)})`;
    expect(main(["func a() -> void:", exact(117)], rule)).toEqual([4]);
    expect(main(["func a() -> void:", exact(116)], rule)).toEqual([]);
  });

  it("stays quiet for a line that is long because of one string, a URL, or a load path", () => {
    const text = "x".repeat(130);
    const body = [
      "func a() -> void:",
      `\tprint("${text}")`,
      `\tvar message := "${text}"`,
      `\tprint(message) # see https://example.com/${text}`,
      `\tprint(preload("res://${text}.tscn"))`,
      `\tprint(load("res://${text}.tscn"))`,
      `\t# godotwright-ignore: quality/naming -- ${text}`,
    ];
    expect(main(body, rule)).toEqual([]);
  });

  it("stays quiet for the text of a string over several lines, and reports a long comment", () => {
    const text = "word ".repeat(30);
    expect(main(["func a() -> String:", '\treturn """', `\t${text}`, '\t"""'], rule)).toEqual([]);
    expect(main([`# ${text}`], rule)).toEqual([3]);
  });

  it("keeps the lines a godotwright-ignore comment covers out of the finding", () => {
    const report = review({ "main.gd": ["extends Node2D", "", "func a() -> void:", "\t# godotwright-ignore: quality/line-too-long -- a table", long(20), long(20)].join("\n") + "\n" });
    expect(report.findings.filter((f) => f.rule === rule).map((f) => f.line)).toEqual([6]);
    expect(report.ignored?.findings.filter((f) => f.rule === rule).map((f) => f.line)).toEqual([5]);
  });
});

describe("quality/class-member-order", () => {
  const rule = "quality/class-member-order";
  const ordered = [
    "signal hit",
    "enum State { IDLE, RUN }",
    "const SPEED := 10",
    "static var count := 0",
    "@export var health := 3",
    "var state := State.IDLE",
    "var _timer := 0.0",
    "@onready var _label := $Label",
    "static func make() -> Node2D:",
    "\treturn Node2D.new()",
    "func _init() -> void:",
    "\tpass",
    "func _ready() -> void:",
    "\tprint(_timer, _label)",
    "func _process(_delta: float) -> void:",
    "\tpass",
    "func attack() -> void:",
    "\t_swing()",
    "func _swing() -> void:",
    "\thit.emit()",
    "class Inner:",
    "\tfunc _late() -> void:",
    "\t\tpass",
    "\tvar early := 1",
  ];

  it("stays quiet for a script in the style guide's order (static members and inner classes are not ordered)", () => {
    expect(main(ordered, rule)).toEqual([]);
  });

  it("reports the first member out of order, once per script", () => {
    const f = found(["var speed := 1", "signal hit", "const MAX := 2", "func _ready() -> void:", "\thit.emit()"], rule);
    expect(f.map((x) => x.line)).toEqual([4]);
    expect(f[0]!.message).toContain("signal hit (a signal) comes after var speed (a public variable, line 3)");
    expect(f[0]!.message).toContain("Only the first member out of order is named");
  });

  it("reports each clear case", () => {
    expect(main(["const A := 1", "enum E { X }"], rule)).toEqual([4]);
    expect(main(["var a := 1", "@export var b := 2"], rule)).toEqual([4]);
    expect(main(["var _a := 1", "var b := 2"], rule)).toEqual([4]);
    expect(main(["@onready var a := $A", "var _b := 2"], rule)).toEqual([4]);
    expect(main(["func run() -> void:", "\tpass", "func _ready() -> void:", "\tpass"], rule)).toEqual([5]);
    expect(main(["func _helper() -> void:", "\tpass", "func run() -> void:", "\t_helper()"], rule)).toEqual([5]);
    expect(main(["func run() -> void:", "\tpass", "var late := 1"], rule)).toEqual([5]);
  });

  it("stays quiet for overrides of a base script, static functions, and scripts under addons/", () => {
    const files = { "base.gd": "class_name Base\nextends Node2D\n\nfunc run() -> void:\n\t_setup()\n\nfunc _setup() -> void:\n\tpass\n" };
    expect(found(["func _helper() -> void:", "\tpass", "static func build() -> void:", "\tpass"], rule)).toEqual([]);
    const report = review({ ...files, "main.gd": "extends Base\n\nfunc _late() -> void:\n\tpass\n\nfunc _setup() -> void:\n\t_late()\n", "addons/x/p.gd": "extends Node\n\nvar a := 1\nsignal b\n" });
    expect(report.findings.filter((f) => f.rule === rule)).toEqual([]);
  });
});

describe("quality/comparison-with-boolean", () => {
  const rule = "quality/comparison-with-boolean";

  it("reports a bool member, local, parameter or method result compared with true or false", () => {
    const body = [
      "var alive := true",
      "var ready_now: bool = false",
      "func is_ok() -> bool:",
      "\treturn true",
      "func a(flag: bool, on := false) -> void:",
      "\tvar local := true",
      "\tif alive == true:",
      "\t\tpass",
      "\tif ready_now != true and flag == false:",
      "\t\tpass",
      "\twhile local != false:",
      "\t\tlocal = on == true",
      "\tif is_ok() == false:",
      "\t\tpass",
      "\tif is_on_ceiling_only() == true:",
      "\t\tpass",
    ];
    const f = found(body, rule);
    expect(f.map((x) => x.line)).toEqual([9, 11, 11, 13, 14, 15]);
    expect(f[0]!.message).toContain("`alive == true` compares a bool with true: write `alive`");
    expect(f[1]!.message).toContain("write `not ready_now`");
    expect(f[2]!.message).toContain("write `not flag`");
    expect(f[5]!.message).toContain("write `not is_ok(...)`");
  });

  it("stays quiet when the value is not a bool by its declared type", () => {
    const body = [
      "var anything",
      "var number := 1",
      "var dict := {}",
      "func get_it():",
      "\treturn null",
      "func a(untyped, v: Variant) -> void:",
      "\tvar local = get_it()",
      "\tif anything == true or number == true or untyped == false or v == true or local == true:",
      "\t\tpass",
      "\tif get_it() == true or dict.get(\"k\") == true or dict[\"k\"] == false:",
      "\t\tpass",
      "\tif get_node(\"x\").visible == true:",
      "\t\tpass",
    ];
    expect(main(body, rule)).toEqual([]);
  });

  it("stays quiet when a local, a loop variable or a lambda parameter hides a bool member", () => {
    const body = [
      "var alive := true",
      "func a() -> void:",
      "\tvar alive = get_meta(\"alive\")",
      "\tif alive == true:",
      "\t\tpass",
      "func b(items: Array) -> void:",
      "\tfor alive in items:",
      "\t\tif alive == true:",
      "\t\t\tpass",
      "func c(items: Array) -> Array:",
      "\treturn items.filter(func(alive): return alive == true)",
      "func d(alive) -> bool:",
      "\treturn alive == true",
    ];
    expect(main(body, rule)).toEqual([]);
  });

  it("stays quiet when the comparison is part of a larger expression, and in strings and comments", () => {
    const body = ["var alive := true", "var count := 1", "func a() -> void:", "\tif count + 1 == true or not alive:", "\t\tpass", '\tprint("alive == true") # alive == true', "\tif alive == true == false:", "\t\tpass"];
    expect(main(body, rule)).toEqual([]);
  });
});

describe("quality/expression-not-assigned", () => {
  const rule = "quality/expression-not-assigned";

  it("reports a comparison or arithmetic on its own line, as a warning", () => {
    const body = ["var a := 1", "var b := 2", "func f() -> void:", "\ta == b", "\ta + 1", "\tb * (a - 2)", "\tself.a < b", "\tif a > 0:", "\t\tb != a"];
    const f = found(body, rule);
    expect(f.map((x) => x.line)).toEqual([6, 7, 8, 9, 11]);
    expect(f[0]!.severity).toBe("warning");
    expect(f[0]!.message).toContain("`a == b` computes a value and throws it away");
    expect(f[0]!.message).toContain("If an assignment was meant, write `=`");
    expect(f[1]!.message).not.toContain("assignment was meant");
  });

  it("stays quiet for calls, awaits, assignments, docstrings, pass and plain names", () => {
    const body = [
      "signal done",
      "var a := 1",
      "var items := []",
      "func f() -> void:",
      '\t"""A docstring."""',
      '\t"another " + "string" if false else ""',
      "\tpass",
      "\tprint(a == 1)",
      "\tawait done",
      "\tawait get_tree().process_frame",
      "\ta = 2",
      "\ta += 1",
      "\ta -= 1",
      "\ta *= 2",
      "\ta /= 2",
      "\titems[0] = a + 1",
      "\tself.a = a - 1",
      "\tget_child(a + 1)",
      "\titems.size() == 0 or print(1)",
      "\ta",
      "\t-1",
      "\tdone.emit()",
      "\tvar c := a == 1",
      "\treturn",
    ];
    expect(main(body, rule)).toEqual([]);
  });

  it("stays quiet for match patterns, a statement after a colon, a lambda and conditions", () => {
    const body = [
      "var a := 1",
      "func f(x: int) -> bool:",
      "\tmatch x:",
      "\t\t1, 2:",
      "\t\t\tpass",
      "\t\t-1:",
      "\t\t\tpass",
      "\t\tVector2.ZERO:",
      "\t\t\tpass",
      "\tif a == x: return true",
      "\tvar g := func(p: int) -> bool: return p == a",
      "\tassert(a == 1)",
      "\tfor i in a + 1:",
      "\t\tpass",
      "\twhile a < 3:",
      "\t\ta += 1",
      "\treturn a == x",
    ];
    expect(main(body, rule)).toEqual([]);
  });

  it("stays quiet under @warning_ignore, under addons/ and for node paths", () => {
    expect(main(["var a := 1", "func f() -> void:", '\t@warning_ignore("standalone_expression")', "\ta == 1"], rule)).toEqual([]);
    expect(main(["func f() -> void:", "\t$Sprite.position + Vector2.ONE", "\t%Label.text == \"x\""], rule)).toEqual([]);
    expect(review({ "addons/x/p.gd": "extends Node\n\nvar a := 1\n\nfunc f() -> void:\n\ta == 1\n" }).findings.filter((f) => f.rule === rule)).toEqual([]);
  });
});
