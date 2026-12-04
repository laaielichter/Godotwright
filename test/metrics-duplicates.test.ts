import { describe, expect, it } from "vitest";
import { outlineScript } from "../src/godot/gdscript.js";
import { findDuplicates, formatDuplicates, formatOccurrence, type DuplicateOptions } from "../src/metrics/duplicates.js";
import { ADVISORY_RULES } from "../src/review/advisory.js";
import { MAX_DUPLICATE_FINDINGS } from "../src/review/checks/metrics.js";
import { reviewProject } from "../src/review/review.js";
import { RULES } from "../src/review/rules.js";
import { loadProject } from "../src/scan/scan.js";
import { makeProject } from "./helpers.js";

/** Duplicate code (src/metrics/duplicates.ts) and the review rule quality/duplicate-code on top of it. */

/** A block of `n` statements that all differ, 7 tokens each; `seed` makes blocks differ from each other. */
const block = (n: number, seed = "v", indent = "\t"): string => Array.from({ length: n }, (_, i) => `${indent}${seed}_${i}.move(${i}, "${seed}${i}")\n`).join("");
const fn = (name: string, body: string): string => `func ${name}() -> void:\n${body}`;

function find(files: Record<string, string>, options: DuplicateOptions = {}) {
  const scripts = new Map(Object.entries(files).map(([path, source]) => [`res://${path}`, outlineScript(source)]));
  return findDuplicates({ scripts }, options);
}

const places = (r: ReturnType<typeof find>): string[][] => r.groups.map((g) => g.occurrences.map(formatOccurrence));

describe("findDuplicates", () => {
  it("finds a block repeated in two files, with its lines and size", () => {
    const shared = block(12);
    const r = find({ "a.gd": `extends Node\n\n${fn("one", `\tprint(1)\n${shared}`)}`, "b.gd": `extends Node2D\n\nvar x := 1\n\n${fn("two", `\tprint(2)\n\tprint(3)\n${shared}`)}` });
    expect(places(r)).toEqual([["res://a.gd:5-16", "res://b.gd:8-19"]]);
    expect(r.groups[0]).toMatchObject({ tokens: 96, lines: 12 });
    expect(r.groups[0]!.suggestion).toContain("shared script");
    expect(r).toMatchObject({ mode: "exact", minTokens: 60, minLines: 6, files: 2, total: 1, duplicatedLines: 12 });
  });

  it("suggests a function for copies in one file, and merges every overlapping window into one clone", () => {
    const shared = block(40);
    const r = find({ "a.gd": `extends Node\n\n${fn("one", shared)}\n${fn("two", `\tprint(0)\n${shared}`)}` });
    expect(places(r)).toEqual([["res://a.gd:4-43", "res://a.gd:47-86"]]);
    expect(r.groups[0]!.tokens).toBe(320);
    expect(r.groups[0]!.suggestion).toContain("one function of this script");
  });

  it("puts three copies in one group and lists the largest group first", () => {
    const big = block(30, "big");
    const small = block(10, "small");
    const r = find({ "a.gd": fn("a", big) + fn("a2", small), "b.gd": fn("b", small) + fn("b2", big), "c.gd": fn("c", `\tprint(1)\n${small}`) });
    expect(r.total).toBe(2);
    expect(r.groups.map((g) => g.occurrences.length)).toEqual([2, 3]);
    expect(r.groups[0]!.tokens).toBeGreaterThan(r.groups[1]!.tokens);
    expect(r.groups[1]!.occurrences.map((o) => o.file)).toEqual(["res://a.gd", "res://b.gd", "res://c.gd"]);
    expect(find({ "a.gd": fn("a", big) + fn("a2", small), "b.gd": fn("b", small) + fn("b2", big) }, { maxGroups: 1 })).toMatchObject({ total: 2, groups: [{ tokens: r.groups[0]!.tokens }] });
  });

  it("stays quiet below the token and the line limits, and honours other limits", () => {
    // 8 statements of 8 tokens: 64 tokens, 8 lines.
    const eight = block(8);
    const files = { "a.gd": fn("a", `\tprint(1)\n${eight}`), "b.gd": fn("b", `\tprint(2)\n\tprint(3)\n${eight}`) };
    expect(find(files).total).toBe(1);
    expect(find(files, { minTokens: 70 }).total).toBe(0);
    expect(find(files, { minLines: 9 }).total).toBe(0);
    expect(find({ "a.gd": fn("a", `\tprint(1)\n${block(7)}`), "b.gd": fn("b", `\tprint(2)\n\tprint(3)\n${block(7)}`) }).total).toBe(0);
    expect(find({ "a.gd": fn("a", `\tprint(1)\n${block(4)}`), "b.gd": fn("b", `\tprint(2)\n\tprint(3)\n${block(4)}`) }, { minTokens: 20, minLines: 3 }).total).toBe(1);
    // Many tokens on few lines: a long call repeated is not six lines of code.
    const wide = `\tcall_it(${Array.from({ length: 80 }, (_, i) => `a${i}`).join(", ")})\n`;
    expect(find({ "a.gd": fn("a", wide), "b.gd": fn("b", `\tprint(1)\n${wide}`) }).total).toBe(0);
  });

  it("keeps names and literals as written in exact mode, and replaces literals in structural mode", () => {
    const a = fn("a", `\tprint(0)\n${block(12, "v")}`);
    const otherNumbers = fn("b", `\tprint(1)\n\tprint(1)\n${Array.from({ length: 12 }, (_, i) => `\tv_${i}.move(${i + 100}, "other${i}")\n`).join("")}`);
    const otherNames = fn("b", `\tprint(1)\n\tprint(1)\n${block(12, "w")}`);
    expect(find({ "a.gd": a, "b.gd": otherNumbers }).total).toBe(0);
    expect(places(find({ "a.gd": a, "b.gd": otherNumbers }, { mode: "structural" }))).toEqual([["res://a.gd:2-14", "res://b.gd:3-15"]]);
    // Other names are other code in both modes.
    expect(find({ "a.gd": a, "b.gd": otherNames }, { mode: "structural" }).total).toBe(0);
  });

  it("does not match code that nests differently, or text in comments", () => {
    const flat = block(12);
    const stepped = Array.from({ length: 12 }, (_, i) => `${i % 2 ? "\t\t" : "\t"}v_${i}.move(${i}, "v${i}")\n`).join("");
    expect(find({ "a.gd": fn("a", `\tprint(0)\n${flat}`), "b.gd": fn("b", `\tprint(1)\n\tprint(1)\n${stepped.replace(/^\t\t/gm, "\t\tif true: ")}`) }).total).toBe(0);
    const commented = block(12)
      .split("\n")
      .map((l) => (l ? `\t# ${l.trim()}` : l))
      .join("\n");
    expect(find({ "a.gd": fn("a", `\tprint(0)\n${flat}`), "b.gd": fn("b", `\tprint(1)\n\tprint(1)\n${commented}\tpass\n`) }).total).toBe(0);
  });

  it("matches a copy that is indented deeper as a whole (an inner class)", () => {
    const r = find({ "a.gd": fn("a", `\tprint(0)\n${block(12)}`), "b.gd": `class Inner:\n\tfunc b() -> void:\n\t\tprint(1)\n\t\tprint(1)\n${block(12, "v", "\t\t")}` });
    expect(places(r)).toEqual([["res://a.gd:3-14", "res://b.gd:5-16"]]);
  });

  it("leaves out addons, tests and base-project files unless asked", () => {
    const body = fn("a", `\tprint(0)\n${block(12)}`);
    const scripts = new Map(["res://a.gd", "res://addons/x/a.gd", "res://tests/a.gd", "res://test_a.gd", "res://game/a_test.gd", "res://base/a.gd"].map((p, i) => [p, outlineScript(`${"\n".repeat(i)}${body}`)]));
    const external = new Set(["res://base/a.gd"]);
    expect(findDuplicates({ scripts, external })).toMatchObject({ files: 1, total: 0 });
    expect(findDuplicates({ scripts, external }, { includeAddons: true }).groups[0]!.occurrences.map((o) => o.file)).toEqual(["res://a.gd", "res://addons/x/a.gd"]);
    expect(findDuplicates({ scripts, external }, { includeTests: true }).groups[0]!.occurrences.map((o) => o.file)).toEqual(["res://a.gd", "res://game/a_test.gd", "res://test_a.gd", "res://tests/a.gd"]);
  });

  it("does not report a table of the same row many times, or a script against itself", () => {
    const table = `const T := [\n${"\t0, 0, 0, 0, 0, 0, 0, 0,\n".repeat(60)}]\n`;
    expect(find({ "a.gd": table, "b.gd": `var x := 1\n${table}` }).total).toBe(0);
    expect(find({ "a.gd": fn("a", block(30)) }).total).toBe(0);
    expect(find({}).total).toBe(0);
    expect(find({ "a.gd": "" }).total).toBe(0);
  });

  it("formats the report", () => {
    const shared = block(12);
    const text = formatDuplicates(find({ "a.gd": fn("one", `\tprint(1)\n${shared}`), "b.gd": fn("two", `\tprint(2)\n\tprint(3)\n${shared}`) }));
    expect(text).toContain("duplicates: 1 group, 12 duplicated lines in 2 scripts (exact, 60+ tokens, 6+ lines)");
    expect(text).toContain("    res://a.gd:3-14\n    res://b.gd:4-15\n");
    expect(formatDuplicates(find({ "a.gd": "extends Node\n" }))).toBe("duplicates: none of 60+ tokens over 6+ lines in 1 script (exact)\n");
  });

  it("stays linear: 1,500 scripts in under 2 seconds", () => {
    // Every script has code of its own and one of 30 shared blocks, so there is something to find everywhere.
    const scripts = new Map<string, ReturnType<typeof outlineScript>>();
    for (let i = 0; i < 1500; i++) {
      const own = Array.from({ length: 10 }, (_, f) => fn(`f${f}`, block(14, `s${i}x${f}`))).join("\n");
      scripts.set(`res://s/script_${i}.gd`, outlineScript(`extends Node\n\n${own}\n${fn("shared", block(20, `shared${i % 30}`))}`));
    }
    // CPU time of this process, the best of three runs: the wall clock also counts the other test files running now.
    let r = findDuplicates({ scripts: new Map() });
    let ms = Infinity;
    for (let run = 0; run < 3; run++) {
      const started = process.cpuUsage();
      r = findDuplicates({ scripts });
      const used = process.cpuUsage(started);
      ms = Math.min(ms, (used.user + used.system) / 1000);
    }
    expect(r.files).toBe(1500);
    expect(r.tokens).toBeGreaterThan(1_500_000);
    expect(r.total).toBe(30);
    expect(r.groups[0]!.occurrences).toHaveLength(50);
    expect(ms, `${Math.round(ms)} ms of CPU`).toBeLessThan(2000);
  }, 60_000);
});

describe("quality/duplicate-code", () => {
  const rule = "quality/duplicate-code";
  const PROJECT = '[application]\nconfig/name="T"\nconfig/features=PackedStringArray("4.7")\n';
  const project = (files: Record<string, string>) => makeProject({ "project.godot": PROJECT, ".gitignore": ".godot/\n", ...files });
  const script = (name: string, body: string): string => `extends Node\n\n${fn(name, body)}`;

  it("is registered as an advisory info rule", () => {
    expect(RULES[rule]).toMatchObject({ category: "quality", severity: "info" });
    expect(ADVISORY_RULES.has(rule)).toBe(true);
  });

  it("reports one finding per group at its first copy, naming the others", () => {
    const shared = block(12);
    const root = project({ "a.gd": script("a", `\tprint(0)\n${shared}`), "b.gd": script("b", `\tprint(1)\n\tprint(1)\n${shared}`), "c.gd": script("c", shared) });
    const found = reviewProject(root).findings.filter((f) => f.rule === rule);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ file: "res://a.gd", line: 5, severity: "info" });
    expect(found[0]!.message).toContain("Lines 5-16 (96 tokens) are repeated at res://b.gd:6-17, res://c.gd:4-15");
    expect(found[0]!.message).toContain("shared script");
    expect(found[0]!.message).toContain("Confidence: high");
    // The same data works for the pure function.
    expect(findDuplicates(loadProject(root)).total).toBe(1);
  });

  it("reports at the copy under review when only one file is reviewed", () => {
    const shared = block(12);
    const root = project({ "a.gd": script("a", `\tprint(0)\n${shared}`), "b.gd": script("b", `\tprint(1)\n\tprint(1)\n${shared}`) });
    const found = reviewProject(root, { focus: ["res://b.gd"] }).findings.filter((f) => f.rule === rule);
    expect(found.map((f) => `${f.file}:${f.line}`)).toEqual(["res://b.gd:6"]);
    expect(found[0]!.message).toContain("repeated at res://a.gd:5-16");
  });

  it("stays quiet without copies, for copies under addons/ and in tests, and caps the list", () => {
    const shared = block(12);
    expect(reviewProject(project({ "a.gd": script("a", block(12, "a")), "b.gd": script("b", block(12, "b")) })).findings.filter((f) => f.rule === rule)).toEqual([]);
    const outside = project({ "a.gd": script("a", `\tprint(0)\n${shared}`), "addons/x/b.gd": script("b", `\tprint(1)\n\tprint(1)\n${shared}`), "tests/test_c.gd": script("c", shared) });
    expect(reviewProject(outside).findings.filter((f) => f.rule === rule)).toEqual([]);
    const many: Record<string, string> = {};
    for (let i = 0; i < MAX_DUPLICATE_FINDINGS + 5; i++) {
      many[`a${i}.gd`] = script("a", `\tprint(0)\n${block(12 + i, `g${i}`)}`);
      many[`b${i}.gd`] = script("b", `\tprint(1)\n\tprint(1)\n${block(12 + i, `g${i}`)}`);
    }
    const capped = reviewProject(project(many)).findings.filter((f) => f.rule === rule);
    expect(capped).toHaveLength(MAX_DUPLICATE_FINDINGS);
    // Largest first: the smallest five groups are the ones left out.
    expect(capped.every((f) => Number(/\((\d+) tokens\)/.exec(f.message)![1]) >= 8 * (12 + 5))).toBe(true);
  });
});
