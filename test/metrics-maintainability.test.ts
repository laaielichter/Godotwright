import { describe, expect, it } from "vitest";
import { outlineScript } from "../src/godot/gdscript.js";
import { biggestContributors, cognitiveOfScript, maintainabilityIndex, scriptMetrics } from "../src/metrics/maintainability.js";
import { reviewProject } from "../src/review/review.js";
import { RULES } from "../src/review/rules.js";
import { makeProject } from "./helpers.js";

/** Cognitive complexity, the maintainability score and quality/high-cognitive-complexity (src/metrics/maintainability.ts). */

const cognitive = (source: string): Record<string, number> => Object.fromEntries(cognitiveOfScript(outlineScript(source)).map((f) => [f.name, f.cognitive]));

const LOGIC = `extends Node

func flat(a: int) -> int:
	return a + 1

func guards(a: int, b: int) -> int:
	if a < 0:
		return 0
	if b < 0:
		return 0
	return a + b

func nested(a: int, b: int) -> int:
	if a > 0:
		for i in a:
			while b > i:
				b -= 1
	return b

func chain(a: int) -> String:
	if a > 0:
		return "plus"
	elif a < 0:
		return "minus"
	else:
		return "zero"

func booleans(a: bool, b: bool, c: bool, d: bool) -> bool:
	if a and b and c:
		return true
	if a and b or c:
		return true
	return a or b or (c and d)

func ternary(a: int) -> int:
	var x := 1 if a > 0 else 2
	if a > 5:
		x = 3 if a > 9 else 4
	return x

func matcher(kind: int, n: int) -> int:
	match kind:
		1:
			return 10
		2, 3:
			if n > 0:
				return 20
		var other when other > 5 and other < 9:
			return 30
		_:
			return 0
	return -1

func strings() -> void:
	# if this and that or for while
	var text := "if elif and or while for"
	$if/for.hide()
	text.match("if")
	print(text) # and if or

func lambdas(items: Array) -> Array:
	var keep := func(x: int) -> bool:
		if x > 2:
			return true
		return false
	return items.filter(keep).map(func(v): return v * 2 if v else 0)

func one_line(a): return 1 if a else 2

class Inner:
	func deep(n: int) -> int:
		if n > 0:
			if n > 1:
				if n > 2:
					return 3
		return 0
`;

describe("cognitive complexity", () => {
  it("counts by hand-checked numbers: nesting weighs, early exits and keywords in strings do not", () => {
    expect(cognitive(LOGIC)).toEqual({
      flat: 0,
      // Two guard clauses: 1 each, the returns cost nothing.
      guards: 2,
      // if 1, for 1 + 1, while 1 + 2.
      nested: 6,
      // if, elif, else: 1 each.
      chain: 3,
      // if + one run, if + two runs, and the return: or, then and in brackets.
      booleans: 7,
      // A ternary at the top (1), an if (1), a ternary one level in (2).
      ternary: 4,
      // match 1, the if in an arm 1 + 1 (the match is the level, an arm is not), the guard's `and` 1.
      matcher: 4,
      strings: 0,
      // The lambda is a level: its if costs 1 + 1. The ternary in the one-line lambda costs 1.
      lambdas: 3,
      one_line: 1,
      // 1 + 2 + 3.
      "Inner.deep": 6,
    });
  });

  it("names what adds most, biggest first", () => {
    const deep = cognitiveOfScript(outlineScript(LOGIC)).find((f) => f.name === "nested")!;
    expect(biggestContributors(deep)).toEqual([
      { line: 16, points: 3, what: "`while` nested 2 deep" },
      { line: 15, points: 2, what: "`for` nested 1 deep" },
      { line: 14, points: 1, what: "`if`" },
    ]);
    expect(biggestContributors(deep, 1)).toHaveLength(1);
  });

  it("is zero for an empty function and a script without functions", () => {
    expect(cognitive("extends Node\n\nfunc a() -> void:\n\tpass\n")).toEqual({ a: 0 });
    expect(cognitive("extends Node\nvar x := 1 if true else 2\n")).toEqual({});
  });
});

describe("scriptMetrics", () => {
  it("measures lines, functions, nesting and both complexities", () => {
    const m = scriptMetrics(LOGIC);
    expect(m.lines).toMatchObject({ code: 64, comment: 1, blank: 11 });
    expect(m.lines.total).toBe(LOGIC.split("\n").length - 1);
    expect(m.functions).toBe(11);
    expect(m.longestFunction).toEqual({ name: "matcher", line: 41, lines: 12 });
    expect(m.maxNesting).toBe(3);
    expect(m.cognitive.max).toBe(7);
    expect(m.cognitive.total).toBe(36);
    expect(m.cognitive.functions[0]!.name).toBe("booleans");
    expect(m.cyclomatic.max).toBeGreaterThanOrEqual(6);
    expect(m.cyclomatic.total).toBeGreaterThan(m.functions);
    expect(m.halsteadVolume).toBeGreaterThan(1000);
  });

  it("takes an outline that is already parsed", () => {
    expect(scriptMetrics(LOGIC, outlineScript(LOGIC))).toEqual(scriptMetrics(LOGIC));
  });

  it("scores maintainability from 0 to 100 by the documented formula", () => {
    // MI = 100 / 171 * (171 - 5.2 ln V - 0.23 G - 16.2 ln L + 50 sin(sqrt(2.4 C))), C the comment share in radians.
    const expected = (v: number, g: number, code: number, comment: number, total: number) =>
      Math.round(((171 - 5.2 * Math.log(v) - 0.23 * g - 16.2 * Math.log(code) + 50 * Math.sin(Math.sqrt(2.4 * (((comment / total) * 100 * Math.PI) / 180)))) * 100 * 10) / 171) / 10;
    expect(maintainabilityIndex(1000, 10, { code: 100, comment: 0, total: 100 })).toBe(expected(1000, 10, 100, 0, 100));
    expect(maintainabilityIndex(1000, 10, { code: 80, comment: 20, total: 100 })).toBe(expected(1000, 10, 80, 20, 100));
    expect(maintainabilityIndex(1000, 10, { code: 100, comment: 0, total: 100 })).toBe(34);
    // No code scores 100; a huge tangle stops at 0.
    expect(maintainabilityIndex(0, 1, { code: 0, comment: 0, total: 0 })).toBe(100);
    expect(maintainabilityIndex(1e9, 900, { code: 90000, comment: 0, total: 90000 })).toBe(0);
    expect(scriptMetrics("").maintainability).toBe(100);
    expect(scriptMetrics("# only a comment\n").maintainability).toBe(100);
  });

  it("scores a small clear script above a long tangled one, and comments help", () => {
    const small = "extends Node\n\nfunc add(a: int, b: int) -> int:\n\treturn a + b\n";
    const tangle = `extends Node\n\nfunc f(a: int, b: int, c: int) -> int:\n${Array.from({ length: 60 }, (_, i) => `\tif a > ${i} and b < ${i} or c == ${i}:\n\t\ta += b * ${i} - c\n`).join("")}\treturn a\n`;
    const s = scriptMetrics(small).maintainability;
    const t = scriptMetrics(tangle).maintainability;
    expect(s).toBeGreaterThan(70);
    expect(t).toBeLessThan(40);
    expect(scriptMetrics(tangle.replace(/\tif /g, "\t# why\n\tif ")).maintainability).toBeGreaterThan(t);
    for (const value of [s, t]) expect(value >= 0 && value <= 100).toBe(true);
  });
});

describe("quality/high-cognitive-complexity", () => {
  const rule = "quality/high-cognitive-complexity";
  const PROJECT = '[application]\nconfig/name="T"\nconfig/features=PackedStringArray("4.7")\n';
  /** A function of `n` ifs nested two deep: 3 points each, and one `for` (1) and `if` (2) around them. */
  const nestedIfs = (name: string, n: number): string => `func ${name}(v: int) -> int:\n\tfor i in v:\n\t\tif i > 0:\n${Array.from({ length: n }, (_, i) => `\t\t\tif v == ${i}:\n\t\t\t\tv += ${i}\n`).join("")}\treturn v\n`;
  const review = (source: string, path = "main.gd") => reviewProject(makeProject({ "project.godot": PROJECT, ".gitignore": ".godot/\n", [path]: source })).findings.filter((f) => f.rule === rule);

  it("is registered as info", () => {
    expect(RULES[rule]).toMatchObject({ category: "quality", severity: "info" });
  });

  it("is info from 15 and warning from 30, and names the three biggest contributors with their lines", () => {
    // 3 + 4 * 3 = 15, 3 + 9 * 3 = 30, 3 + 3 * 3 = 12.
    const found = review(`extends Node\n\n${nestedIfs("fifteen", 4)}\n${nestedIfs("thirty", 9)}\n${nestedIfs("twelve", 3)}`);
    expect(found.map((f) => [f.severity, f.line])).toEqual([
      ["warning", 16],
      ["info", 3],
    ]);
    expect(found[1]!.message).toContain("fifteen() has a cognitive complexity of 15");
    expect(found[1]!.message).toContain("line 6 (+3, `if` nested 2 deep), line 8 (+3, `if` nested 2 deep), line 10 (+3, `if` nested 2 deep)");
    expect(found[0]!.message).toContain("thirty() has a cognitive complexity of 30");
  });

  it("stays quiet for a long flat function, a long match and a row of guard clauses", () => {
    const flat = `extends Node\n\nfunc flat(v: int) -> int:\n${Array.from({ length: 80 }, (_, i) => `\tv += ${i}\n`).join("")}\treturn v\n`;
    const table = `extends Node\n\nfunc table(v: int) -> String:\n\tmatch v:\n${Array.from({ length: 40 }, (_, i) => `\t\t${i}:\n\t\t\treturn "n${i}"\n`).join("")}\treturn ""\n`;
    const guards = `extends Node\n\nfunc guards(v: int) -> int:\n${Array.from({ length: 14 }, (_, i) => `\tif v == ${i}:\n\t\treturn ${i}\n`).join("")}\treturn -1\n`;
    expect(review(flat)).toEqual([]);
    expect(review(table)).toEqual([]);
    expect(review(guards)).toEqual([]);
  });

  it("stays quiet under addons/", () => {
    expect(review(`extends Node\n\n${nestedIfs("thirty", 9)}`, "addons/x/plugin.gd")).toEqual([]);
  });
});
