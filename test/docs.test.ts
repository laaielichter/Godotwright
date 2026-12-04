import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bbcodeToMarkdown, commentStart, parseDoc, projectDocs } from "../src/docs/docs.js";
import { formatClassMarkdown, formatCombinedMarkdown, formatIndexMarkdown, formatUndocumented } from "../src/docs/format.js";
import { readJournal } from "../src/journal/journal.js";
import { createServer } from "../src/mcp/server.js";
import { reviewProject } from "../src/review/review.js";
import { RULES } from "../src/review/rules.js";
import { DEMO, makeProject, runCli, tempFolder } from "./helpers.js";

const PROJECT = '[application]\nconfig/name="Docs"\nconfig/features=PackedStringArray("4.7")\n';

const PLAYER = `## A player that can be hurt.
##
## Uses [member health] and [method take_damage]. See [Node2D].
## @tutorial(Guide): https://example.com/guide
## @experimental
class_name Player
extends CharacterBody2D

## Emitted when [param amount] of damage lands.
signal hurt(amount: int)
signal died

## Movement states.
enum State {
	IDLE, ## Standing still.
	## Moving.
	RUN = 5,
}

const MAX_HEALTH := 100 ## The cap.
const _SECRET = 1

## Current health.
@export_range(0, 100)
var health: int = 100
@export var speed := 200.0
var label: String = "a#b" ## Shown [b]above[/b] the head.
var _private = 3
# An ordinary comment is not a doc comment.
var plain = [1, 2]

## Hurts the player.
## [codeblock]
## take_damage(3)
## [/codeblock]
## @deprecated: Use [method hit].
func take_damage(amount: int, source: Node = null) -> void:
	pass


## Not attached: an empty line follows.

static func make(kind := "x", ...rest: Array) -> Player:
	return null

func _ready() -> void:
	pass

class Inner:
	## Inner value.
	var v = 1
	func go(): pass
`;

function project(extra: Record<string, string> = {}): string {
  return makeProject({ "project.godot": PROJECT, "player.gd": PLAYER, "util/helper.gd": "extends Node\n\nfunc help() -> int:\n\treturn 1\n", "addons/x/plugin.gd": "extends Node\nfunc addon_api(): pass\n", ...extra });
}

describe("doc comments", () => {
  it("converts BBCode to Markdown and keeps code as written", () => {
    expect(bbcodeToMarkdown("Use [param x] with [member y], [method z], [signal s] and [Node2D]; [b]bold[/b] [i]it[/i] [code][b]raw[/b][/code].")).toBe("Use `x` with `y`, `z()`, `s` and `Node2D`; **bold** *it* `[b]raw[/b]`.");
    expect(bbcodeToMarkdown("[url=https://godotengine.org]Godot[/url] and [url]https://x.y[/url], a[lb]0[rb][br]next")).toBe("[Godot](https://godotengine.org) and <https://x.y>, a[0]\nnext");
    expect(bbcodeToMarkdown("[codeblock]\nvar a = [1]\n[/codeblock]")).toBe("```gdscript\nvar a = [1]\n```");
    // An array index or a lowercase word in brackets is not a class reference.
    expect(bbcodeToMarkdown("items[0] and [not a tag]")).toBe("items[0] and [not a tag]");
  });

  it("reads tags and paragraphs", () => {
    const doc = parseDoc(["First line", "goes on.", "", "Second.", "@deprecated", "@experimental: Not final.", "@tutorial: https://a.b", "@tutorial(T): https://c.d"]);
    expect(doc).toEqual({ text: "First line goes on.\n\nSecond.", deprecated: true, experimental: "Not final.", tutorials: [{ url: "https://a.b" }, { title: "T", url: "https://c.d" }] });
  });

  it("finds a comment only outside strings", () => {
    expect(commentStart('var a = "x # y" # c')).toBe(16);
    expect(commentStart("var a = '#'")).toBe(-1);
  });
});

describe("projectDocs", () => {
  it("collects the public API of a script with its doc comments", () => {
    const report = projectDocs(project());
    expect(report.classes.map((c) => c.path)).toEqual(["res://player.gd", "res://util/helper.gd"]);
    const p = report.classes[0]!;
    expect(p).toMatchObject({ name: "Player", className: "Player", extends: "CharacterBody2D" });
    expect(p.doc.text).toBe("A player that can be hurt.\n\nUses `health` and `take_damage()`. See `Node2D`.");
    expect(p.doc.experimental).toBe(true);
    expect(p.doc.tutorials).toEqual([{ title: "Guide", url: "https://example.com/guide" }]);
    expect(p.signals.map((s) => [s.signature, s.doc.text])).toEqual([
      ["signal hurt(amount: int)", "Emitted when `amount` of damage lands."],
      ["signal died()", ""],
    ]);
    expect(p.enums[0]).toMatchObject({ name: "State", doc: { text: "Movement states." }, values: [{ name: "IDLE", doc: "Standing still." }, { name: "RUN", value: "5", doc: "Moving." }] });
    expect(p.constants.map((c) => c.signature)).toEqual(["const MAX_HEALTH := 100"]);
    expect(p.constants[0]!.doc.text).toBe("The cap.");
    expect(p.variables.map((v) => [v.signature, v.doc.text])).toEqual([
      ["@export_range(0, 100) var health: int = 100", "Current health."],
      ["@export var speed := 200.0", ""],
      ['var label: String = "a#b"', "Shown **above** the head."],
      ["var plain = [1, 2]", ""],
    ]);
    expect(p.functions.map((f) => f.signature)).toEqual(["func take_damage(amount: int, source: Node = null) -> void", 'static func make(kind := "x", ...rest: Array) -> Player']);
    expect(p.functions[0]!.doc).toEqual({ text: "Hurts the player.\n\n```gdscript\ntake_damage(3)\n```", deprecated: "Use `hit()`." });
    // A doc block with an empty line before the function is not its doc.
    expect(p.functions[1]!.documented).toBe(false);
    expect(p.functions[1]).toMatchObject({ static: true, type: "Player" });
    expect(p.inner[0]).toMatchObject({ name: "Player.Inner", variables: [{ name: "v", documented: true }], functions: [{ name: "go", documented: false }] });
    expect(p.coverage).toEqual({ documented: 7, total: 12, undocumented: ["signal died", "variable speed", "variable plain", "function make", "function Inner.go"] });
    expect(report.coverage).toMatchObject({ documented: 7, total: 13, percent: 54, describedClasses: 1 });
  });

  it("leaves addons out unless asked, takes a file or folder, and finds a class by name, path or file", () => {
    const root = project();
    expect(projectDocs(root, { includeAddons: true }).classes.map((c) => c.path)).toContain("res://addons/x/plugin.gd");
    expect(projectDocs(join(root, "util")).classes.map((c) => c.path)).toEqual(["res://util/helper.gd"]);
    expect(projectDocs(join(root, "player.gd")).classes.map((c) => c.name)).toEqual(["Player"]);
    expect(projectDocs(join(root, "addons")).classes.map((c) => c.name)).toEqual(["plugin"]);
    for (const name of ["Player", "player", "res://player.gd", "player.gd", "Player.Inner"]) expect(projectDocs(root, { class: name }).classes).toHaveLength(1);
    expect(() => projectDocs(root, { class: "Playr" })).toThrow(/no class "Playr".*did you mean Player/);
  });

  it("treats a first doc block right above the first member as that member's, not the script's", () => {
    const root = makeProject({ "project.godot": PROJECT, "a.gd": "extends Node\n## About speed.\nvar speed = 1\n", "b.gd": "extends Node\n## About the script.\n\nvar speed = 1\n" });
    const [a, b] = projectDocs(root).classes;
    expect([a!.doc.text, a!.variables[0]!.doc.text]).toEqual(["", "About speed."]);
    expect([b!.doc.text, b!.variables[0]!.doc.text]).toEqual(["About the script.", ""]);
  });

  it("reads the demo fixture without a doc comment being required", () => {
    const report = projectDocs(DEMO);
    expect(report.classes.length).toBeGreaterThan(0);
    expect(report.coverage.total).toBeGreaterThan(0);
  });
});

describe("formats", () => {
  it("prints a class, the table, the combined document and the gaps", () => {
    const report = projectDocs(project());
    const md = formatClassMarkdown(report.classes[0]!);
    expect(md).toContain("# Player\n\n`res://player.gd`, extends `CharacterBody2D`\n\nA player that can be hurt.");
    expect(md).toContain("## Signals\n\n- `signal hurt(amount: int)`: Emitted when `amount` of damage lands.\n- `signal died()`");
    expect(md).toContain("### State\n\n`enum State { IDLE, RUN }`\n\nMovement states.\n\n- `IDLE`: Standing still.\n- `RUN = 5`: Moving.");
    expect(md).toContain("### take_damage\n\n`func take_damage(amount: int, source: Node = null) -> void`\n\nHurts the player.");
    expect(md).toContain("**Deprecated**: Use `hit()`.");
    expect(md).toContain("## Player.Inner\n\n### Properties\n\n- `var v = 1`: Inner value.");
    expect(md).not.toContain("_private");
    expect(md).not.toMatch(/\n\n\n/);
    const index = formatIndexMarkdown(report);
    expect(index).toContain("2 scripts, 7 of 13 public members documented (54%), 1 with a description.");
    expect(index).toContain("| Player | `res://player.gd` | CharacterBody2D | 2 | 4 | 2 | 3 | 7/12 (58%) |");
    expect(formatIndexMarkdown(report, { limit: 1 })).toContain("+1 more (offset 1)");
    expect(formatCombinedMarkdown(report)).toContain("## Player\n");
    expect(formatUndocumented(report)).toBe(
      "undocumented public API: 6 of 13 members in 2 of 2 scripts (54% documented)\nres://player.gd (Player): signal died, variable speed, variable plain, function make, function Inner.go\nres://util/helper.gd: no description, function help\n",
    );
  });
});

describe("godotwright docs", () => {
  it("prints the table, one class, JSON and the gaps, and writes nothing without --out", async () => {
    const root = project();
    expect((await runCli(["docs", root])).output).toContain("| Player | `res://player.gd` |");
    expect((await runCli(["docs", root, "--class", "Player"])).output).toMatch(/^# Player\n/);
    const json = JSON.parse((await runCli(["docs", root, "--format", "json"])).output) as { classes: { name: string }[] };
    expect(json.classes.map((c) => c.name)).toEqual(["Player", "helper"]);
    expect((await runCli(["docs", root, "--undocumented"])).output).toContain("function make");
    const only = (await runCli(["docs", root, "--class", "Player", "--undocumented"])).output;
    expect(only).toContain("make");
    expect(only).not.toContain("### take_damage");
    expect(existsSync(join(root, "docs"))).toBe(false);
    expect(existsSync(join(root, "index.md"))).toBe(false);
  });

  it("writes one file per class through the journal, a combined file, and JSON", async () => {
    const root = project({ "other/player.gd": "extends Node\n" });
    const out = join(root, "docs", "api");
    const run = await runCli(["docs", root, "--out", out]);
    expect(run.output).toMatch(/^wrote 4 files: /);
    expect(run.output).toContain("godotwright undo puts the files in the project back");
    expect(readFileSync(join(out, "index.md"), "utf8")).toContain("| [Player](player.md) | `res://player.gd` |");
    expect(readFileSync(join(out, "player.md"), "utf8")).toMatch(/^# Player\n/);
    // Two scripts with the same name (case aside) get their paths as file names.
    expect(existsSync(join(out, "other.player.md"))).toBe(true);
    expect(readJournal(root).entries.at(-1)).toMatchObject({ tool: "docs" });
    await runCli(["undo", root]);
    expect(existsSync(join(out, "index.md"))).toBe(false);

    const outside = tempFolder("gw-docs-");
    await runCli(["docs", root, "--out", join(outside, "all.md")]);
    expect(readFileSync(join(outside, "all.md"), "utf8")).toContain("## Player\n");
    await runCli(["docs", root, "--format", "json", "--out", outside]);
    expect(JSON.parse(readFileSync(join(outside, "docs.json"), "utf8"))).toMatchObject({ project: "Docs" });
  });

  it("refuses a protected path and names an unknown class", async () => {
    const root = project({ "godotwright.json": '{"protect": ["docs"]}' });
    const run = await runCli(["docs", root, "--out", join(root, "docs")]);
    expect(run.exitCode).toBe(1);
    expect(existsSync(join(root, "docs", "index.md"))).toBe(false);
    expect((await runCli(["docs", root, "--class", "Nope"])).exitCode).toBe(1);
  });
});

describe("godot_docs", () => {
  it("answers with the table, one class, the gaps and JSON, read-only", async () => {
    const root = project();
    const server = createServer({ root, godot: "/no/such/godot" });
    const client = new Client({ name: "test", version: "1.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (args: Record<string, unknown>) => {
      const r = (await client.callTool({ name: "godot_docs", arguments: args })) as { content: { text: string }[]; isError?: boolean };
      return { text: r.content.map((c) => c.text).join("\n"), isError: r.isError };
    };
    try {
      const tool = (await client.listTools()).tools.find((t) => t.name === "godot_docs")!;
      expect(tool.annotations?.readOnlyHint).toBe(true);
      expect(tool.description!.length).toBeLessThanOrEqual(900);
      expect(Object.keys(tool.inputSchema.properties ?? {}).sort()).toEqual(["class", "format", "limit", "offset", "path", "undocumented"]);
      expect((await call({})).text).toContain("| Player | `res://player.gd` |");
      expect((await call({ limit: 1, offset: 1 })).text).not.toContain("| Player |");
      expect((await call({ class: "Player" })).text).toContain("### take_damage");
      expect((await call({ undocumented: true })).text).toContain("res://util/helper.gd: no description, function help");
      const json = JSON.parse((await call({ format: "json" })).text) as { classes: { name: string; functions: number }[] };
      expect(json.classes[0]).toMatchObject({ name: "Player", functions: 2 });
      const missing = await call({ class: "Nope" });
      expect(missing.isError).toBe(true);
      expect(missing.text).toContain('no class "Nope"');
    } finally {
      await Promise.all([client.close(), server.close()]);
    }
  });
});

describe("quality/undocumented-public-api", () => {
  const rule = "quality/undocumented-public-api";
  const on = '{"review": {"rules": {"quality/undocumented-public-api": "info"}}}';
  const files = {
    "project.godot": PROJECT,
    ".gitignore": ".godot/\n",
    "player.gd": PLAYER,
    "base.gd": "class_name Base\nextends Node\n\n## Runs.\nfunc run() -> void:\n\tpass\n",
    "child.gd": "class_name Child\nextends Base\n\nfunc run() -> void:\n\tpass\n\nfunc _helper() -> void:\n\tpass\n",
    "many.gd": `class_name Many\nextends Node\n\n${["a", "b", "c", "d", "e", "f", "g"].map((n) => `func ${n}() -> void:\n\tpass\n`).join("\n")}`,
    "plain.gd": "extends Node\n\nfunc no_class_name() -> void:\n\tpass\n",
    "addons/x/thing.gd": "class_name Thing\nextends Node\n\nfunc api() -> void:\n\tpass\n",
  };

  it("is registered as an info and stays off until godotwright.json gives it a level", () => {
    expect(RULES[rule]).toMatchObject({ category: "quality", severity: "info" });
    expect(reviewProject(makeProject(files)).findings.filter((f) => f.rule === rule)).toEqual([]);
  });

  it("reports one finding per class_name script, with up to five names", () => {
    const found = reviewProject(makeProject({ ...files, "godotwright.json": on })).findings.filter((f) => f.rule === rule);
    expect(found.map((f) => [f.file, f.line, f.severity])).toEqual([
      ["res://many.gd", 4, "info"],
      ["res://player.gd", 43, "info"],
    ]);
    expect(found[0]!.message).toContain("class Many: 7 public functions have no doc comment: a(), b(), c(), d(), e(), +2 more.");
    expect(found[1]!.message).toContain("class Player: 1 public function has no doc comment: make().");
  });

  it("takes the level from godotwright.json and can be ignored in code", () => {
    const root = makeProject({ ...files, "godotwright.json": on.replace('"info"', '"warning"'), "many.gd": files["many.gd"].replace("func a()", "# godotwright-ignore: quality/undocumented-public-api\nfunc a()") });
    const found = reviewProject(root).findings.filter((f) => f.rule === rule);
    expect(found.map((f) => [f.file, f.severity])).toEqual([["res://player.gd", "warning"]]);
  });
});
