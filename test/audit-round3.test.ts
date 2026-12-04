import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { bbcodeToMarkdown } from "../src/docs/docs.js";
import { JournalWriter, formatUndo, undoJournal } from "../src/journal/journal.js";
import { capAnswer } from "../src/mcp/cap.js";
import { PROMPTS, promptSteps } from "../src/mcp/prompts.js";
import { createServer } from "../src/mcp/server.js";
import { scriptParseProblem } from "../src/review/checks/unparsed.js";
import { reviewProject } from "../src/review/review.js";
import { closeIndex, tokenize } from "../src/review/tokens.js";
import { CAN_SYMLINK, makeProject, tempFolder } from "./helpers.js";

/**
 * The third round of audit fixes: undo that stays in the project, merge markers and cut-off scripts as parse errors,
 * review rules that stay linear on long lines and long functions, a lean tool list within 1,024 characters per
 * description, and the smaller ones (read-only prompts, structured answers within the limit, data tables that name
 * input actions, LinkButton focus, doc comments with unclosed tags, a failed read of a file's old state).
 */

const PROJECT = '[application]\nconfig/name="T"\nconfig/features=PackedStringArray("4.7")\n';
const sha1 = (data: string | Buffer) => createHash("sha1").update(data).digest("hex");

async function connect(root: string, options: { readOnly?: boolean; lean?: boolean } = {}) {
  const server = createServer({ tier: "premium", root, godot: "/no/such/godot", ...options });
  const client = new Client({ name: "audit-test", version: "1.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return { client, close: () => Promise.all([client.close(), server.close()]) };
}

describe("undo stays in the project", () => {
  /** A journal entry as a cloned repository could bring one. */
  function entry(root: string, files: unknown[], copies: Record<string, string> = {}) {
    const dir = join(root, ".godot", "godotwright", "journal", "1");
    mkdirSync(dir, { recursive: true });
    for (const [name, data] of Object.entries(copies)) writeFileSync(join(dir, name), data);
    writeFileSync(join(dir, "entry.json"), JSON.stringify({ id: 1, tool: "godot_new", summary: "add a script", date: "2026-12-01T00:00:00Z", files }));
  }

  it("refuses an entry that names a file outside the project through res://../", () => {
    const base = tempFolder("godotwright-undo-");
    const root = join(base, "game");
    mkdirSync(root);
    writeFileSync(join(root, "project.godot"), PROJECT);
    writeFileSync(join(base, "victim.txt"), "VICTIM");
    entry(root, [{ file: "res://../victim.txt", existed: true, copy: "0.before", after: sha1("VICTIM") }], { "0.before": "OWNED" });
    const result = undoJournal(root);
    expect(result.undone).toEqual([]);
    expect(result.blocked?.outside).toEqual(["res://../victim.txt"]);
    expect(readFileSync(join(base, "victim.txt"), "utf8")).toBe("VICTIM");
    expect(formatUndo(result)).toContain("outside the project");
    // The entry is kept, so the user can look at it.
    expect(existsSync(join(root, ".godot", "godotwright", "journal", "1", "entry.json"))).toBe(true);
  });

  it.skipIf(!CAN_SYMLINK)("refuses an entry whose file lies behind a link that leaves the project", () => {
    const base = tempFolder("godotwright-undo-");
    const root = join(base, "game");
    mkdirSync(join(base, "outside"), { recursive: true });
    mkdirSync(root);
    writeFileSync(join(root, "project.godot"), PROJECT);
    writeFileSync(join(base, "outside", "victim.txt"), "VICTIM");
    symlinkSync(join(base, "outside"), join(root, "link"), "dir");
    entry(root, [{ file: "res://link/victim.txt", existed: false, after: sha1("VICTIM") }]);
    const result = undoJournal(root);
    expect(result.blocked?.outside).toEqual(["res://link/victim.txt"]);
    expect(readFileSync(join(base, "outside", "victim.txt"), "utf8")).toBe("VICTIM");
  });

  it("refuses a copy name that is a path, and still undoes a normal entry", () => {
    const base = tempFolder("godotwright-undo-");
    const root = join(base, "game");
    mkdirSync(root);
    writeFileSync(join(root, "project.godot"), PROJECT);
    writeFileSync(join(base, "secret.txt"), "SECRET");
    writeFileSync(join(root, "a.gd"), "extends Node\n");
    entry(root, [{ file: "res://a.gd", existed: true, copy: "../../../../../secret.txt", after: sha1("extends Node\n") }]);
    const result = undoJournal(root);
    expect(result.blocked?.outside?.[0]).toContain("res://a.gd");
    expect(readFileSync(join(root, "a.gd"), "utf8")).toBe("extends Node\n");

    // A real write in the project is undone as before.
    const ok = makeProject({ "project.godot": PROJECT, "b.gd": "extends Node\n" });
    const journal = new JournalWriter(ok, "godot_format", "format");
    journal.write(join(ok, "b.gd"), "extends Node2D\n");
    journal.commit();
    const undone = undoJournal(ok);
    expect(undone.blocked).toBeUndefined();
    expect(readFileSync(join(ok, "b.gd"), "utf8")).toBe("extends Node\n");
  });
});

describe("structure/parse-error catches merge markers and cut-off scripts", () => {
  it("reports git merge markers", () => {
    const source = 'extends Node\n\n\nfunc _ready() -> void:\n<<<<<<< HEAD\n\tprint("a")\n=======\n\tprint("b")\n>>>>>>> feature\n';
    expect(scriptParseProblem(source)).toMatchObject({ line: 5 });
    expect(scriptParseProblem(source)!.message).toContain("merge marker");
    expect(scriptParseProblem("extends Node\nfunc f():\n\tpass\n||||||| base\n")).toMatchObject({ line: 4 });
  });

  it("reports a block header with no body, at the end of the file or before a dedent", () => {
    expect(scriptParseProblem("extends Node\n\n\nfunc _ready() -> void:\n\tvar speed: int = 10\n\tif speed > 5:\n")).toMatchObject({ line: 6 });
    expect(scriptParseProblem("extends Node\nfunc f():\n\tif true:\n\t# only a comment\n")).toMatchObject({ line: 3 });
    expect(scriptParseProblem("extends Node\nfunc f():\nfunc g():\n\tpass\n")).toMatchObject({ line: 2 });
    expect(scriptParseProblem("extends Node\nfunc f() -> void:")).toMatchObject({ line: 2 });
  });

  it("stays quiet on valid blocks", () => {
    const valid = [
      "extends Node\nfunc f():\n\tif true: pass\n\telse:\n\t\tpass\n",
      "extends Node\nfunc f():\n\t# a comment first\n\tpass\n",
      "extends Node\nvar d := {\n\ta = 1,\n\t\"b\":\n\t\t2,\n}\n",
      "extends Node\nfunc f():\n\tvar g := func():\n\t\treturn 1\n\tconnect(\"x\", func():\n\t\tprint(1)\n\t)\n",
      "extends Node\nfunc f(x):\n\tmatch x:\n\t\t1:\n\t\t\tpass\n\t\t_:\n\t\t\tpass\n",
      'extends Node\nvar s := """\n<<<<<<< not a marker in a string\n=======\nfunc f():\n"""\n',
      "extends Node\nfunc f(a, b):\n\tif a and \\\n\t\t\tb:\n\t\tpass\n",
      "extends Node\r\nfunc f():\r\n\tpass\r\n",
      "class A:\n\tvar x := 1\n",
      "extends Node\n=========== is not a marker\n".replace("=========== is not a marker", "var long_line := 1"),
    ];
    for (const source of valid) expect(scriptParseProblem(source), JSON.stringify(source)).toBeUndefined();
  });

  it("fails the review of a project with a conflicted script", () => {
    const root = makeProject({ "project.godot": PROJECT, "player.gd": 'extends Node\nfunc _ready() -> void:\n<<<<<<< HEAD\n\tprint("a")\n=======\n\tprint("b")\n>>>>>>> feature\n' });
    const errors = reviewProject(root).findings.filter((f) => f.rule === "structure/parse-error");
    expect(errors.map((f) => `${f.file}:${f.line} ${f.severity}`)).toEqual(["res://player.gd:3 error"]);
  });
});

describe("the review stays linear", () => {
  // The first review loads the class reference; it is not part of what is measured.
  reviewProject(makeProject({ "project.godot": PROJECT, "a.gd": "extends Node\n" }));
  const timed = (files: Record<string, string>): number => {
    const root = makeProject({ "project.godot": PROJECT, ...files });
    const start = performance.now();
    reviewProject(root);
    return performance.now() - start;
  };

  it("pairs the brackets of a token list once", () => {
    const tokens = tokenize("f(a, [b, {c: (d)}], e) + (g");
    const open = (i: number) => closeIndex(tokens, i);
    expect(tokens[open(1)]!.t).toBe(")");
    expect(open(1)).toBe(tokens.findIndex((t, i) => i > 15 && t.t === ")"));
    expect(tokens[open(4)]!.t).toBe("]");
    expect(open(tokens.length - 2)).toBe(tokens.length - 1);
  });

  const lines: Record<string, string> = {
    "nested calls": "f(".repeat(100_000),
    "balanced nested calls": `${"f(".repeat(50_000)}${")".repeat(50_000)}`,
    "a == chain": `${"a==".repeat(66_000)}a`,
    "bool comparisons": `${"b == true and ".repeat(15_000)}b`,
    "inline lambdas": "func(): pass; ".repeat(14_000),
  };
  for (const [name, line] of Object.entries(lines)) {
    it(`reviews 200 KB of ${name} on one line in well under 3 s`, { timeout: 60_000 }, () => {
      expect(timed({ "a.gd": `extends Node\nvar b: bool\nfunc f(a):\n\tvar ok = ${line}\n\tprint(ok)\n` })).toBeLessThan(3000);
    });
  }

  it("reviews a function with 10,000 comparisons and 10,000 if/return/else blocks in well under 3 s", { timeout: 60_000 }, () => {
    expect(timed({ "a.gd": `extends Node\nvar b: bool\nfunc f():\n${"\tif b == true:\n\t\tpass\n".repeat(10_000)}` })).toBeLessThan(3000);
    expect(timed({ "a.gd": `extends Node\nfunc f(a):\n${"\tif a:\n\t\treturn 1\n\telse:\n\t\tpass\n".repeat(10_000)}` })).toBeLessThan(3000);
  });

  it("still finds what the faster rules found", () => {
    const root = makeProject({
      "project.godot": PROJECT,
      "a.gd":
        "extends Node\nvar b: bool\nfunc f(a):\n\tvar unused = g(1)\n\tif b == true:\n\t\tpass\n\tif a == true:\n\t\tpass\n" +
        "func g(a):\n\tvar x := 1\n\tif a:\n\t\treturn x\n\telse:\n\t\tvar y := 2\n\t\tprint(y)\n\t\treturn y\n",
    });
    const findings = reviewProject(root).findings;
    const of = (rule: string) => findings.filter((f) => f.rule === rule);
    expect(of("quality/unused-local-variable")[0]!.message).toContain("keep the call on its own line");
    // The member is a bool; the untyped parameter is not.
    expect(of("quality/comparison-with-boolean").map((f) => f.line)).toEqual([5]);
    expect(of("quality/else-after-return").map((f) => f.line)).toEqual([13]);
  });

  it("keeps an else whose branch declares a name the function declares too", () => {
    const root = makeProject({
      "project.godot": PROJECT,
      "a.gd": "extends Node\nfunc g(a):\n\tif a:\n\t\treturn 1\n\telse:\n\t\tvar y := 2\n\t\tprint(y)\n\t\treturn y\n\tvar y := 3\n\treturn y\n",
    });
    expect(reviewProject(root).findings.filter((f) => f.rule === "quality/else-after-return")).toEqual([]);
  });
});

describe("lean mode keeps every tool description within 1,024 characters", () => {
  it("lists the tool names, not their titles, in the godot tool", async () => {
    const root = makeProject({ "project.godot": PROJECT });
    const { client, close } = await connect(root, { lean: true });
    const { tools } = await client.listTools();
    for (const tool of tools) expect(tool.description!.length, tool.name).toBeLessThanOrEqual(1024);
    expect(tools[0]!.description).toContain("review");
    expect(tools[0]!.description).toContain("godot_help");
    await close();
  });
});

describe("the smaller fixes", () => {
  it("leaves out prompts whose required steps write on a read-only server", async () => {
    const all = new Set(PROMPTS.flatMap((p) => p.steps.flatMap((s) => [...s.text.matchAll(/\bgodot_[a-z_]+/g)].map((m) => m[0]))));
    const rename = PROMPTS.find((p) => p.name === "safe-rename")!;
    expect(promptSteps(rename, all)).toBeDefined();
    expect(promptSteps(rename, all, true)).toBeUndefined();
    const root = makeProject({ "project.godot": PROJECT });
    const { client, close } = await connect(root, { readOnly: true });
    const names = (await client.listPrompts()).prompts.map((p) => p.name);
    expect(names).not.toContain("safe-rename");
    expect(names).not.toContain("port-godot3");
    for (const name of names) {
      const text = JSON.stringify((await client.getPrompt({ name, arguments: {} })).messages);
      expect(text, name).not.toMatch(/write: true|save: true|godot_undo/);
    }
    await close();
  });

  it("holds the structured part of an answer to the limit", () => {
    const findings = Array.from({ length: 300 }, (_, i) => ({ file: "res://a.gd", line: i, severity: "info", rule: "x/y", message: "a".repeat(10_000) }));
    const answer = { content: [{ type: "text", text: "short" }], structuredContent: { ok: true, findings } };
    const capped = capAnswer("godot_review", answer, { limit: 60_000 });
    expect(JSON.stringify(capped.structuredContent).length).toBeLessThanOrEqual(60_000);
    expect((capped.structuredContent as { findings: unknown[] }).findings.length).toBeGreaterThan(0);
    expect((capped as { _meta?: Record<string, unknown> })._meta?.["godotwright/structured-truncated"]).toBeDefined();
    // An answer that fits is left alone.
    const small = { content: [{ type: "text", text: "x" }], structuredContent: { ok: true, findings: [] } };
    expect(capAnswer("godot_review", small, { limit: 60_000 })).toBe(small);
  });

  it("reads the strings of a data table the review emptied, so an action it names is used", () => {
    const rows = Array.from({ length: 300 }, (_, i) => `\t"tip_${i}": {"label": "${"x".repeat(100)}"},\n`).join("");
    const root = makeProject({
      "project.godot": `${PROJECT}[input]\ndash={\n"deadzone": 0.5,\n"events": []\n}\n`,
      "main.gd": `extends Node\nconst MOVES := {\n\t"dash": {"label": "Dash"},\n${rows}}\nfunc _process(_delta: float) -> void:\n\tfor move: String in MOVES:\n\t\tif Input.is_action_just_pressed(move):\n\t\t\tprint(move)\n`,
    });
    expect(reviewProject(root).findings.filter((f) => f.rule === "structure/unused-input-action")).toEqual([]);
  });

  it("knows that LinkButton and MenuButton take no keyboard focus by default", () => {
    const scene = (type: string) =>
      `[gd_scene format=3]\n\n[node name="Menu" type="Control"]\nanchors_preset = 15\nanchor_right = 1.0\nanchor_bottom = 1.0\n\n[node name="A" type="${type}" parent="."]\n\n[node name="B" type="${type}" parent="."]\n\n[node name="C" type="${type}" parent="."]\n`;
    const input = `[input]\njump={\n"deadzone": 0.5,\n"events": [Object(InputEventJoypadButton,"resource_local_to_scene":false,"resource_name":"","device":-1,"button_index":0,"pressure":0.0,"pressed":false,"script":null)]\n}\n`;
    const rule = (type: string) =>
      reviewProject(makeProject({ "project.godot": `${PROJECT}${input}`, "menu.tscn": scene(type), "a.gd": 'extends Node\nfunc f():\n\tInput.is_action_pressed("jump")\n' })).findings.filter((f) => f.rule === "structure/ui-no-initial-focus");
    expect(rule("LinkButton")).toEqual([]);
    expect(rule("MenuButton")).toEqual([]);
    expect(rule("Button")).toHaveLength(1);
  });

  it("converts doc comments with thousands of unclosed tags in linear time", () => {
    const start = performance.now();
    const out = bbcodeToMarkdown(`${"[codeblock]".repeat(60_000)}${"[code]".repeat(60_000)}`);
    expect(performance.now() - start).toBeLessThan(2000);
    expect(out.length).toBeGreaterThan(0);
    expect(bbcodeToMarkdown("Use [code]x[/code] and [kbd]Ctrl[/kbd], [url=https://a.b]here[/url].\n[codeblock]\nvar a = 1\n[/codeblock]")).toBe(
      "Use `x` and `Ctrl`, [here](https://a.b).\n\n```gdscript\nvar a = 1\n```",
    );
  });

  it("rolls back when the old state of a file cannot be read", () => {
    const root = makeProject({ "project.godot": PROJECT, "a.gd": "extends Node\n" });
    mkdirSync(join(root, "b.gd"));
    const journal = new JournalWriter(root, "godot_format", "format");
    journal.write(join(root, "a.gd"), "extends Node2D\n");
    expect(() => journal.write(join(root, "b.gd"), "x")).toThrow(/Nothing was changed/);
    expect(readFileSync(join(root, "a.gd"), "utf8")).toBe("extends Node\n");
  });
});
