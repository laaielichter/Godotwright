import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { fixProject } from "../src/fix/fix.js";
import { createServer } from "../src/mcp/server.js";
import { schemas } from "../src/mcp/structured.js";
import { ignoreComments, parseReviewConfig } from "../src/review/control.js";
import { formatReview } from "../src/review/format.js";
import { reviewProject } from "../src/review/review.js";
import { toSarif } from "../src/review/sarif.js";
import { CommanderError, type Command } from "commander";
import { createProgram } from "../src/program.js";
import { makeProject, runCli } from "./helpers.js";

/** Runs the CLI with exitOverride on every command, so a usage error in a subcommand comes back as an exit code. */
async function runUsage(args: string[]): Promise<{ output: string; exitCode: number }> {
  let output = "";
  const program = createProgram();
  const capture = (command: Command): void => {
    command.exitOverride().configureOutput({ writeOut: (text) => (output += text), writeErr: (text) => (output += text) });
    command.commands.forEach(capture);
  };
  capture(program);
  process.exitCode = undefined;
  try {
    await program.parseAsync(args, { from: "user" });
    return { output, exitCode: Number(process.exitCode ?? 0) };
  } catch (error) {
    if (error instanceof CommanderError) return { output, exitCode: error.exitCode };
    throw error;
  } finally {
    process.exitCode = undefined;
  }
}

const PROJECT = '[application]\nconfig/name="T"\nrun/main_scene="res://main.tscn"\nconfig/features=PackedStringArray("4.7")\n';
const SCENE = '[gd_scene load_steps=2 format=3]\n\n[ext_resource type="Script" path="res://main.gd" id="1"]\n\n[node name="Main" type="Node"]\nscript = ExtResource("1")\n';
const project = (code: string, extra: Record<string, string> = {}) =>
  makeProject({ "project.godot": PROJECT, ".gitignore": ".godot/\n", "main.tscn": SCENE, "main.gd": code, ...extra });
const lines = (...l: string[]) => `${l.join("\n")}\n`;
const config = (rules: Record<string, unknown>) => ({ "godotwright.json": JSON.stringify({ review: { rules } }) });
const hits = (root: string, rule: string) => reviewProject(root).findings.filter((f) => f.rule === rule).map((f) => f.line);

// Line 6 loads and prints every frame, line 7 loads again.
const PROCESS = (line6: string, line5 = "") =>
  lines(
    "extends Node",
    "",
    'var icon_path := "res://icon.svg"',
    "",
    `func _process(_delta: float) -> void:${line5}`,
    line6,
    "\tvar again := load(icon_path)",
    "\tprint(again)",
  );

describe("godotwright-ignore comments", () => {
  it("ignore that rule on that line only: another rule there and the same rule elsewhere are still reported", () => {
    const plain = project(PROCESS("\tprint(load(icon_path))"));
    expect(hits(plain, "performance/load-per-frame")).toEqual([6, 7]);
    const root = project(PROCESS("\tprint(load(icon_path)) # godotwright-ignore: performance/load-per-frame"));
    expect(hits(root, "performance/load-per-frame")).toEqual([7]);
    expect(hits(root, "performance/print-per-frame")).toContain(6);
    const report = reviewProject(root);
    expect(report.ignored).toMatchObject({ count: 1, comments: 1, config: 0, off: [] });
    expect(report.ignored?.findings.map((f) => [f.rule, f.line, f.by])).toEqual([["performance/load-per-frame", 6, "comment"]]);
  });

  it("on a line of its own cover the next line of code, and take several rule ids and a reason", () => {
    const own = project(PROCESS("\t# godotwright-ignore: performance/load-per-frame\n\n\tprint(load(icon_path))"));
    // The comment is on line 6, the load moved to line 8 (a blank line between), the other load to 9.
    expect(hits(own, "performance/load-per-frame")).toEqual([9]);
    const both = project(PROCESS("\tprint(load(icon_path)) # godotwright-ignore: performance/load-per-frame, performance/print-per-frame -- kept for the demo"));
    expect(hits(both, "performance/load-per-frame")).toEqual([7]);
    expect(hits(both, "performance/print-per-frame")).toEqual([8]);
    const report = reviewProject(both);
    expect(report.ignored?.count).toBe(2);
    expect(report.ignored?.findings.every((f) => f.reason === "kept for the demo")).toBe(true);
  });

  it("cover a statement over several lines from its first line, and not the lines after it", () => {
    const code = lines(
      "extends Node",
      "",
      "func _process(_delta: float) -> void:",
      "\tvar textures := [load(\"res://a.png\"), # godotwright-ignore: performance/load-per-frame",
      "\t\tload(\"res://b.png\")]",
      "\tprint(textures)",
      "\tvar c := load(\"res://c.png\")",
      "\tprint(c)",
    );
    const root = project(code);
    expect(hits(root, "performance/load-per-frame")).toEqual([7]);
  });

  it("in a string, or in a script that only mentions them, ignore nothing", () => {
    const root = project(PROCESS('\tprint("# godotwright-ignore: performance/print-per-frame", load(icon_path))'));
    expect(hits(root, "performance/print-per-frame")).toContain(6);
    expect(hits(root, "performance/load-per-frame")).toEqual([6, 7]);
    expect(reviewProject(root).ignored).toBeUndefined();
    expect(ignoreComments('var s := """\n# godotwright-ignore: quality/naming\n"""\n')).toEqual([]);
    expect(ignoreComments("var s := r\"a\\\"b # godotwright-ignore: quality/naming\"\n")).toEqual([]);
  });

  it("report an unknown rule id, a missing id and a missing colon at the comment's line, and ignore nothing for them", () => {
    const root = project(
      lines(
        "extends Node",
        "",
        "func _process(_delta: float) -> void:",
        "\tvar t := load(\"res://a.png\") # godotwright-ignore: performance/load-per-fram",
        "\tprint(t) # godotwright-ignore:",
        "\t# godotwright-ignore performance/print-per-frame",
        "\tprint(t, 2) # godotwright-ignore: performance/print-per-frame because it is a demo",
      ),
    );
    const report = reviewProject(root);
    const bad = report.findings.filter((f) => f.rule === "quality/ignore-comment");
    expect(bad.map((f) => [f.line, f.severity])).toEqual([
      [4, "warning"],
      [5, "warning"],
      [6, "warning"],
      [7, "warning"],
    ]);
    expect(bad[0]!.message).toBe('godotwright-ignore: unknown rule "performance/load-per-fram"; did you mean performance/load-per-frame?');
    expect(bad[1]!.message).toContain("needs a rule id");
    expect(bad[2]!.message).toContain("write it as `# godotwright-ignore: rule-id`");
    expect(bad[3]!.message).toBe('godotwright-ignore: "because it is a demo" is not a rule id (rule ids look like quality/naming; put a reason after --)');
    const word = ignoreComments("x() # godotwright-ignore: naming\n")[0]!.problems;
    expect(word).toHaveLength(1);
    expect(word[0]).toMatch(/^godotwright-ignore: "naming" is not a rule id; did you mean quality\/naming\b/);
    expect(hits(root, "performance/load-per-frame")).toEqual([4]);
    // The known id on line 7 still works.
    expect(hits(root, "performance/print-per-frame")).toEqual([5]);
  });

  it("work in built-in scripts of a scene", () => {
    const scene = [
      "[gd_scene load_steps=2 format=3]",
      "",
      '[sub_resource type="GDScript" id="GDScript_a"]',
      'script/source = "extends Node',
      "",
      "func _process(_delta: float) -> void:",
      '\\tvar t := load(\\"res://a.png\\") # godotwright-ignore: performance/load-per-frame',
      '\\tprint(t)"',
      "",
      '[node name="Main" type="Node"]',
      'script = SubResource("GDScript_a")',
      "",
    ].join("\n");
    const root = makeProject({ "project.godot": PROJECT, ".gitignore": ".godot/\n", "main.tscn": scene });
    const report = reviewProject(root);
    expect(report.findings.filter((f) => f.rule === "performance/load-per-frame")).toEqual([]);
    expect(report.ignored?.findings.map((f) => [f.file, f.line])).toEqual([["res://main.tscn::GDScript_a", 4]]);
  });

  it("are applied for every caller: godot_fix leaves an ignored finding alone", () => {
    const code = lines("extends Node", "", "func _ready() -> void:", "\tvar x := abs(-1) # godotwright-ignore: api/infer-variant", "\tprint(x)", "\tvar y := abs(-2)", "\tprint(y)");
    const root = project(code);
    const fix = fixProject(root, { rules: ["api/infer-variant"] });
    expect(fix.changes.map((c) => c.line)).toEqual([6]);
  });
});

describe("godotwright.json review rules", () => {
  const CODE = PROCESS("\tprint(load(icon_path))");

  it("turn a rule off for the whole project and set another rule's level", () => {
    const root = project(CODE, config({ "performance/load-per-frame": "off", "performance/print-per-frame": "warning" }));
    const report = reviewProject(root);
    expect(report.findings.filter((f) => f.rule === "performance/load-per-frame")).toEqual([]);
    expect(report.findings.filter((f) => f.rule === "performance/print-per-frame").map((f) => f.severity)).toEqual(["warning", "warning"]);
    expect(report.ignored).toMatchObject({ count: 2, comments: 0, config: 2, off: ["performance/load-per-frame"] });
    expect(report.ruleLevels).toEqual({ "performance/print-per-frame": "warning" });
  });

  it("take an error out of the scores and the exit code", async () => {
    const code = lines("extends Node", "", "func _ready() -> void:", "\tvar x := abs(-1)", "\tprint(x)");
    const plain = project(code);
    const before = reviewProject(plain);
    expect(before.categories.find((c) => c.category === "api")!.errors).toBe(1);
    expect((await runCli(["review", plain])).exitCode).toBe(1);
    const off = project(code, config({ "api/infer-variant": "off" }));
    const after = reviewProject(off);
    expect(after.categories.find((c) => c.category === "api")).toMatchObject({ errors: 0, score: 100 });
    expect(after.overall).toBeGreaterThan(before.overall);
    const cli = await runCli(["review", off]);
    expect(cli.exitCode).toBe(0);
    expect(cli.output).toContain("ignored on purpose (not in the findings or the scores): 1 finding of 1 rule turned off in godotwright.json (api/infer-variant)");
    // Lowered to info, an error no longer fails the run either.
    expect((await runCli(["review", project(code, config({ "api/infer-variant": "info" }))])).exitCode).toBe(0);
    process.exitCode = undefined;
  });

  it("stop the review on an unknown rule, an unknown level or a wrong shape, naming it", () => {
    expect(() => reviewProject(project(CODE, config({ "quality/namig": "off" })))).toThrow(
      'godotwright.json: review.rules: unknown rule "quality/namig"; did you mean quality/naming?',
    );
    expect(() => reviewProject(project(CODE, config({ "quality/naming": "of" })))).toThrow('godotwright.json: review.rules: "quality/naming" has an unknown level "of"');
    expect(() => parseReviewConfig({ review: { rule: {} } })).toThrow('unknown entry "review.rule"');
    expect(() => parseReviewConfig({ review: ["quality/naming"] })).toThrow('"review" must be an object');
    expect(() => parseReviewConfig({ review: { rules: [] } })).toThrow('"review.rules" must be an object');
    expect(parseReviewConfig({ base: ["../game"] })).toEqual({ rules: {} });
  });
});

describe("ignored findings in every output", () => {
  const code = lines(
    "extends Node",
    "",
    "func _process(_delta: float) -> void:",
    "\tvar t := load(\"res://main.tscn\") # godotwright-ignore: performance/load-per-frame",
    "\tprint(t)",
    "",
    "func DoIt() -> void:",
    "\tpass",
  );
  const root = project(code, config({ "quality/naming": "off" }));
  const report = reviewProject(root);

  it("text: one line with both counts", () => {
    expect(formatReview(report)).toContain(
      "  ignored on purpose (not in the findings or the scores): 1 finding by godotwright-ignore comments, 1 finding of 1 rule turned off in godotwright.json (quality/naming)",
    );
  });

  it("JSON: an ignored entry with the counts and the findings", async () => {
    const out = await runCli(["review", root, "--json"]);
    const json = JSON.parse(out.output) as { ignored: { count: number; comments: number; config: number; findings: { rule: string; by: string }[] } };
    expect(json.ignored).toMatchObject({ count: 2, comments: 1, config: 1 });
    expect(json.ignored.findings.map((f) => [f.rule, f.by]).sort()).toEqual([
      ["performance/load-per-frame", "comment"],
      ["quality/naming", "config"],
    ]);
  });

  it("SARIF: suppressed results, inSource for a comment and external for godotwright.json", () => {
    const sarif = toSarif(report) as { runs: { results: { ruleId: string; suppressions?: { kind: string }[] }[]; tool: { driver: { rules: { id: string }[] } } }[] };
    const run = sarif.runs[0]!;
    const suppressed = run.results.filter((r) => r.suppressions);
    expect(suppressed.map((r) => [r.ruleId, r.suppressions![0]!.kind]).sort()).toEqual([
      ["performance/load-per-frame", "inSource"],
      ["quality/naming", "external"],
    ]);
    expect(run.results.length).toBe(report.findings.length + 2);
    for (const r of suppressed) expect(run.tool.driver.rules.map((x) => x.id)).toContain(r.ruleId);
  });

  it("MCP: the count in the text and in structuredContent", async () => {
    const server = createServer({ tier: "cheap", root, godot: "/no/such/godot" });
    const client = new Client({ name: "t", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const r = (await client.callTool({ name: "godot_review", arguments: {} })) as { content: { text: string }[]; structuredContent: unknown };
    expect(r.content[0]!.text).toContain("ignored on purpose");
    expect(schemas.review.parse(r.structuredContent).ignored).toBe(2);
    const delta = (await client.callTool({ name: "godot_review", arguments: { only_new: true } })) as { content: { text: string }[] };
    expect(delta.content[0]!.text).toContain("ignored on purpose");
    await Promise.all([client.close(), server.close()]);
  });
});

// Findings of two rules in two categories at two severities: api/infer-variant (api error, line 4),
// performance/load-per-frame (performance warning, line 7), performance/print-per-frame (performance info, line 8),
// quality/naming (quality info) in main.gd, and api/infer-variant again in other.gd.
const MIXED = lines(
  "extends Node",
  "",
  "func _ready() -> void:",
  "\tvar x := abs(-1)",
  "\tprint(x)",
  "",
  "func _process(_delta: float) -> void:",
  "\tprint(load(\"res://main.tscn\"))",
  "",
  "func DoIt() -> void:",
  "\tpass",
);
const OTHER = lines("extends Node", "", "func _ready() -> void:", "\tvar y := abs(-2)", "\tprint(y)");
const mixed = () => project(MIXED, { "other.gd": OTHER });
const rulesOf = (out: string) => [...out.matchAll(/\[([a-z]+\/[a-z0-9-]+)\]/g)].map((m) => m[1]!);

describe("review --rule, --category and --severity", () => {
  it("narrow the findings shown, alone and together, and say so in one line", async () => {
    const root = mixed();
    const rule = await runCli(["review", root, "--rule", "api/infer-variant"]);
    expect(rule.output).toContain("findings shown only for: rule api/infer-variant (scores are for the whole project)");
    expect(new Set(rulesOf(rule.output))).toEqual(new Set(["api/infer-variant"]));
    expect(rulesOf(rule.output)).toHaveLength(2);

    const two = await runCli(["review", root, "--rule", "api/infer-variant", "--rule", "quality/naming"]);
    expect(new Set(rulesOf(two.output))).toEqual(new Set(["api/infer-variant", "quality/naming"]));
    expect(two.output).toContain("rules api/infer-variant, quality/naming");

    const category = await runCli(["review", root, "--category", "performance", "--detail", "full"]);
    expect(new Set(rulesOf(category.output))).toEqual(new Set(["performance/load-per-frame", "performance/print-per-frame"]));

    const severity = await runCli(["review", root, "--severity", "error"]);
    expect(new Set(rulesOf(severity.output))).toEqual(new Set(["api/infer-variant"]));

    const together = await runCli(["review", root, "--category", "performance", "--severity", "info"]);
    expect(rulesOf(together.output)).toEqual(["performance/print-per-frame"]);
    expect(together.output).toContain("findings shown only for: category performance; severity info");

    const withFile = await runCli(["review", root, join(root, "other.gd"), "--rule", "api/infer-variant"]);
    expect(withFile.output).toContain("findings shown only for: res://other.gd; rule api/infer-variant (scores are for the whole project)");
    expect(withFile.output).toContain("res://other.gd:4: error [api/infer-variant]");
    expect(withFile.output).not.toContain("res://main.gd");
    process.exitCode = undefined;
  });

  it("show a named rule's infos in brief output", async () => {
    const out = await runCli(["review", mixed(), "--rule", "quality/naming"]);
    expect(out.output).toContain('[quality/naming] Function "DoIt" should be snake_case.');
    expect(out.output).not.toContain("more (infos");
  });

  it("keep the scores, the counts and the exit code of the whole project", async () => {
    const root = mixed();
    const all = await runCli(["review", root, "--json"]);
    const only = await runCli(["review", root, "--json", "--severity", "info"]);
    const a = JSON.parse(all.output) as { overall: number; categories: unknown[]; findings: { severity: string }[] };
    const o = JSON.parse(only.output) as { overall: number; categories: unknown[]; findings: { severity: string }[]; shown: unknown };
    expect(o.overall).toBe(a.overall);
    expect(o.categories).toEqual(a.categories);
    expect(o.findings.length).toBeGreaterThan(0);
    expect(o.findings.every((f) => f.severity === "info")).toBe(true);
    expect(o.findings.length).toBeLessThan(a.findings.length);
    expect(o.shown).toEqual({ severities: ["info"] });
    // Errors outside what is shown still fail the run.
    expect(only.exitCode).toBe(1);
    process.exitCode = undefined;
  });

  it("apply to SARIF and GitHub annotations", async () => {
    const root = mixed();
    const sarif = JSON.parse((await runCli(["review", root, "--sarif", "--rule", "performance/load-per-frame"])).output) as { runs: { results: { ruleId: string }[]; properties: { overall: number } }[] };
    expect(sarif.runs[0]!.results.map((r) => r.ruleId)).toEqual(["performance/load-per-frame"]);
    expect(sarif.runs[0]!.properties.overall).toBe(reviewProject(root).overall);
    const github = (await runCli(["review", root, "--github", "--category", "api"])).output.trim().split("\n");
    expect(github).toHaveLength(2);
    expect(github.every((l) => l.startsWith("::error ") && l.includes("title=api/infer-variant"))).toBe(true);
    process.exitCode = undefined;
  });

  it("combine with --only-new, and the memory stays the whole project", async () => {
    const root = mixed();
    const first = await runCli(["review", root, "--only-new", "--rule", "api/infer-variant"]);
    expect(first.output).toContain("first review of this project");
    expect(rulesOf(first.output.split("first review")[1]!)).toEqual(["api/infer-variant", "api/infer-variant"]);
    // Nothing changed: a review without the filter finds nothing new, so the memory held every finding.
    const second = await runCli(["review", root, "--only-new", "--detail", "full"]);
    expect(second.output).toMatch(/since the last review: 0 new, 0 fixed, \d+ still open/);
    writeFileSync(join(root, "other.gd"), lines("extends Node", "", "func _ready() -> void:", "\tvar y := absi(-2)", "\tprint(y)"));
    const third = await runCli(["review", root, "--only-new", "--json", "--rule", "api/infer-variant"]);
    const delta = (JSON.parse(third.output) as { delta: { new: unknown[]; stillOpen: { rule: string }[]; fixed: number } }).delta;
    expect(delta.new).toEqual([]);
    expect(delta.stillOpen.map((f) => f.rule)).toEqual(["api/infer-variant"]);
    expect(delta.fixed).toBe(1);
    process.exitCode = undefined;
  });

  it("refuse an unknown rule with a did-you-mean, and an unknown category or severity with commander's choices", async () => {
    const root = mixed();
    await expect(runCli(["review", root, "--rule", "api/infer-varaint"])).rejects.toThrow('unknown rule "api/infer-varaint"; did you mean api/infer-variant?');
    const category = await runUsage(["review", root, "--category", "speed"]);
    expect(category.exitCode).toBe(1);
    expect(category.output).toContain("error: option '--category <name>' argument 'speed' is invalid. Allowed choices are api, performance, quality, structure.");
    const severity = await runUsage(["review", root, "--severity", "fatal"]);
    expect(severity.exitCode).toBe(1);
    expect(severity.output).toContain("Allowed choices are error, warning, info.");
    process.exitCode = undefined;
  });

  it.each([
    ["toString", []],
    ["constructor", []],
    ["__proto__", []],
    ["__proto__", ["--rule", "api/infer-variant"]],
  ])("reject the inherited name %s with preceding options %j", async (id, precedingOptions) => {
    const root = project(lines("extends Node"));
    await expect(runCli(["review", root, ...precedingOptions, "--rule", id])).rejects.toThrow(`unknown rule "${id}"`);
  });

  it("accept a registered rule with no matching findings", async () => {
    const root = project(lines("extends Node"));
    const result = await runCli(["review", root, "--rule", "api/infer-variant", "--github"]);
    expect(result).toEqual({ output: "", exitCode: 0 });
  });
});

describe("godot_review rules, categories and severities", () => {
  it("narrow the text and the structured findings, keep the scores, and refuse an unknown rule", async () => {
    const root = mixed();
    const server = createServer({ tier: "cheap", root, godot: "/no/such/godot" });
    const client = new Client({ name: "t", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    type R = { content: { text: string }[]; structuredContent: unknown; isError?: boolean };
    const call = async (args: Record<string, unknown>) => (await client.callTool({ name: "godot_review", arguments: args })) as R;
    const all = schemas.review.parse((await call({})).structuredContent);
    const rule = await call({ rules: ["api/infer-variant"] });
    expect(rule.content[0]!.text).toContain("findings shown only for rule api/infer-variant (scores are for the whole project): 2 (2 errors)");
    const data = schemas.review.parse(rule.structuredContent);
    expect(data.findings.map((f) => f.rule)).toEqual(["api/infer-variant", "api/infer-variant"]);
    expect(data.overall).toBe(all.overall);
    const infos = schemas.review.parse((await call({ categories: ["quality"], severities: ["info"] })).structuredContent);
    expect(infos.findings.map((f) => f.rule)).toEqual(["quality/naming"]);
    const withFile = schemas.review.parse((await call({ files: ["res://other.gd"], severities: ["error"] })).structuredContent);
    expect(withFile.findings.map((f) => f.file)).toEqual(["res://other.gd"]);
    const delta = await call({ only_new: true, rules: ["quality/naming"] });
    expect(rulesOf(delta.content[0]!.text)).toEqual(["quality/naming"]);
    const wrong = await call({ rules: ["api/infer-varaint"] });
    expect(wrong.isError).toBe(true);
    expect(wrong.content[0]!.text).toContain('unknown rule "api/infer-varaint"; did you mean api/infer-variant?');
    const badCategory = await call({ categories: ["speed"] });
    expect(badCategory.isError).toBe(true);
    await Promise.all([client.close(), server.close()]);
  });
});
