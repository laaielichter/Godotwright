import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { formatGameLog, gameLogData, readGameLog } from "../src/logs/logs.js";
import { createServer } from "../src/mcp/server.js";
import { schemas } from "../src/mcp/structured.js";
import { reviewDelta } from "../src/review/delta.js";
import { reviewProject, reviewScope } from "../src/review/review.js";
import { makeProject, runCli, tempFolder } from "./helpers.js";

const lines = (...l: string[]) => `${l.join("\n")}\n`;
const settings = (version = "4.7") => `config_version=5\n\n[application]\n\nconfig/name="T"\nrun/main_scene="res://main.tscn"\nconfig/features=PackedStringArray("${version}")\n`;
const scene = (script: string) => `[gd_scene load_steps=2 format=3]\n\n[ext_resource type="Script" path="${script}" id="1"]\n\n[node name="Main" type="Node"]\nscript = ExtResource("1")\n`;
const CLEAN = lines("extends Node", "", "func _ready() -> void:", "\tpass");
const BROKEN = lines("extends Node", "", "func broken() -> int:", "\tpass");

type CallResult = { content: { text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };
async function connect(root: string) {
  const server = createServer({ tier: "cheap", root, godot: "/no/such/godot" });
  const client = new Client({ name: "t", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return {
    call: async (name: string, args: Record<string, unknown> = {}) => (await client.callTool({ name, arguments: args })) as CallResult,
    close: () => Promise.all([client.close(), server.close()]),
  };
}

/** A clean project with a clean and a broken addon script. */
const addonProject = () =>
  makeProject({
    "project.godot": settings(),
    ".gitignore": ".godot/\n",
    "main.tscn": scene("res://main.gd"),
    "main.gd": CLEAN,
    "addons/plug/good.gd": CLEAN,
    "addons/plug/bad.gd": BROKEN,
  });

const summary = (out: string) => out.split("\n").filter((l) => /^\s+(api|performance|quality|structure)\s+\d+/.test(l) || l.startsWith("overall:"));

describe("a file named in res://addons/ joins the review alone, not all of res://addons/", () => {
  it("keeps the scores, the counts and the exit code of the project review for a clean named addon file", async () => {
    const root = addonProject();
    const whole = await runCli(["review", root]);
    expect(whole.exitCode).toBe(0);
    const named = await runCli(["review", root, join(root, "addons/plug/good.gd")]);
    expect(named.output).toContain("findings shown only for: res://addons/plug/good.gd");
    expect(summary(named.output)).toEqual(summary(whole.output));
    expect(named.output).not.toContain("res://addons/plug/bad.gd");
    expect(named.exitCode).toBe(0);
    const report = reviewProject(root, { alsoInScope: ["res://addons/plug/good.gd"] });
    expect(report.overall).toBe(reviewProject(root).overall);
    expect(report.findings.filter((f) => f.file.startsWith("res://addons/"))).toEqual([]);
  });

  it("reports a named broken addon file, with its error in the exit code, and nothing of the other addons", async () => {
    const root = addonProject();
    const named = await runCli(["review", root, join(root, "addons/plug/bad.gd")]);
    expect(named.output).toContain("res://addons/plug/bad.gd:3: error [api/missing-return]");
    expect(named.exitCode).toBe(1);
    const files = reviewProject(root, { alsoInScope: ["res://addons/plug/bad.gd"] }).findings.map((f) => f.file);
    expect(files).toContain("res://addons/plug/bad.gd");
    expect(files.filter((f) => f.startsWith("res://addons/") && f !== "res://addons/plug/bad.gd")).toEqual([]);
  });

  it("does not make the next --only-new without the file report its findings as fixed", async () => {
    const root = addonProject();
    await runCli(["review", root, "--only-new"]);
    const loop = await runCli(["review", root, join(root, "addons/plug/bad.gd"), "--only-new"]);
    expect(loop.output).toContain("since the last review: 1 new, 0 fixed");
    const again = await runCli(["review", root, join(root, "addons/plug/bad.gd"), "--only-new"]);
    expect(again.output).toContain("0 new, 0 fixed, 1 still open");
    const plain = await runCli(["review", root, "--only-new"]);
    expect(plain.output).toContain("0 new, 0 fixed");
    // The addon file's memory is kept: back on it, its finding is still open, not new.
    const back = await runCli(["review", root, join(root, "addons/plug/bad.gd"), "--only-new"]);
    expect(back.output).toContain("0 new, 0 fixed, 1 still open");
  });

  it("over MCP: files keep the project's scores and ok, and the memory stays the project's", async () => {
    const root = addonProject();
    const { call, close } = await connect(root);
    try {
      const all = schemas.review.parse((await call("godot_review")).structuredContent);
      const good = schemas.review.parse((await call("godot_review", { files: ["res://addons/plug/good.gd"] })).structuredContent);
      expect(good).toMatchObject({ ok: true, errors: 0, overall: all.overall, categories: all.categories });
      const bad = await call("godot_review", { files: ["res://addons/plug/bad.gd"] });
      expect(bad.content[0]!.text).toContain("res://addons/plug/bad.gd:3: error [api/missing-return]");
      expect(schemas.review.parse(bad.structuredContent).ok).toBe(false);
      const next = await call("godot_review", { only_new: true });
      expect(next.content[0]!.text).toContain("0 fixed");
    } finally {
      await close();
    }
  });

  it("reviewDelta compares and replaces only the memory of the files the review looked at", () => {
    const root = addonProject();
    const withAddon = reviewProject(root, { alsoInScope: ["res://addons/plug/bad.gd"] });
    const plain = reviewProject(root);
    reviewDelta(root, withAddon);
    const scoped = reviewDelta(root, plain, { reviewed: reviewScope({}) });
    expect(scoped.fixed).toBe(0);
    const back = reviewDelta(root, withAddon, { reviewed: reviewScope({ alsoInScope: ["res://addons/plug/bad.gd"] }) });
    expect(back).toMatchObject({ fixed: 0, fresh: [] });
    // Without a scope it is the old whole-memory comparison.
    reviewDelta(root, withAddon);
    expect(reviewDelta(root, plain).fixed).toBe(1);
    expect(reviewScope({ alsoInScope: ["res://addons/a.tscn"] })("res://addons/a.tscn::GDScript_1")).toBe(true);
    expect(reviewScope({})("res://addons/a.gd")).toBe(false);
    expect(reviewScope({ includeAddons: true })("res://addons/a.gd")).toBe(true);
  });
});

describe("review takes res:// paths", () => {
  it("maps them to the project's files", async () => {
    const root = addonProject();
    const named = await runCli(["review", root, "res://addons/plug/bad.gd"]);
    expect(named.output).toContain("findings shown only for: res://addons/plug/bad.gd");
    expect(named.output).toContain("[api/missing-return]");
    expect(named.exitCode).toBe(1);
    const own = await runCli(["review", root, "res://main.gd"]);
    expect(own.output).toContain("findings shown only for: res://main.gd");
    expect(own.exitCode).toBe(0);
  });

  it("reports a mistyped project path by its supplied spelling when naming an existing res:// file", async () => {
    const parent = makeProject({
      "game/project.godot": settings(),
      "game/nested/a.gd": CLEAN,
    });
    const cwd = process.cwd();
    try {
      process.chdir(parent);
      await expect(runCli(["review", "./gmae", "res://nested/a.gd"])).rejects.toHaveProperty(
        "message",
        "./gmae: no such file or directory",
      );
    } finally {
      process.chdir(cwd);
    }
  });

  it("refuses one that is not in the project, by its res:// name", async () => {
    const root = addonProject();
    await expect(runCli(["review", root, "res://nope.gd"])).rejects.toThrow("res://nope.gd: no such file in the project");
    await expect(runCli(["review", root, "res://../outside.gd"])).rejects.toThrow("res://../outside.gd: no such file in the project");
  });
});

describe("null/failed-load resolves a run-time load() path as ResourceLoader does", () => {
  const LOADER = lines(
    "extends Node",
    "",
    'const SAVE_DIR := "user://saves/"',
    "",
    "func load_save() -> void:",
    '\tvar res = load(SAVE_DIR + "save.tres")',
    '\tres.take_over_path("x")',
    "",
    "func load_level(dir: String, file: String) -> void:",
    '\tvar scene = load(dir + "/" + file)',
    "\tadd_child(scene.instantiate())",
    "",
    "func load_pair(a: String, b: String) -> void:",
    '\tvar scene = load("%s/%s" % [a, b])',
    "\tadd_child(scene.instantiate())",
    "",
    "func load_relative(n: int) -> void:",
    '\tvar scene = load("levels/level_%d.tscn" % n)',
    "\tadd_child(scene.instantiate())",
    "",
    "func load_dots(n: int) -> void:",
    '\tvar scene = load("res://scripts/../levels/level_%d.tscn" % n)',
    "\tadd_child(scene.instantiate())",
  );
  const loaderProject = (code: string, extra: Record<string, string> = {}) =>
    makeProject({
      "project.godot": settings(),
      ".gitignore": ".godot/\n",
      "main.tscn": scene("res://scripts/loader.gd"),
      "scripts/loader.gd": code,
      "levels/level_1.tscn": '[gd_scene format=3]\n\n[node name="L" type="Node"]\n',
      ...extra,
    });
  const failedLoads = (root: string, options: Parameters<typeof reviewProject>[1] = {}) =>
    reviewProject(root, options).findings.filter((f) => f.rule === "null/failed-load").map((f) => f.message);

  it("stays quiet for a path that starts with a variable, a relative path (res:// + path, not the script's folder) and a ..", () => {
    expect(failedLoads(loaderProject(LOADER))).toEqual([]);
  });

  it("still warns when no file can match, for a relative path and a res:// one", () => {
    const code = lines(
      "extends Node",
      "",
      "func a(n: int) -> void:",
      '\tvar scene = load("nowhere/level_%d.tscn" % n)',
      "\tadd_child(scene.instantiate())",
      "",
      "func b(n: int) -> void:",
      '\tvar scene = load("res://nowhere/level_%d.tscn" % n)',
      "\tadd_child(scene.instantiate())",
    );
    const messages = failedLoads(loaderProject(code));
    expect(messages).toHaveLength(2);
    for (const m of messages) expect(m).toContain('no file of the project matches "res://nowhere/level_*.tscn"');
  });

  it("counts the shipped game's files (--base-files) as there, as the literal check does", () => {
    const code = lines("extends Node", "", "func open_level(n: int) -> void:", '\tvar scene: PackedScene = load("res://base/level_%d.tscn" % n)', "\tadd_child(scene.instantiate())");
    const root = loaderProject(code, { "shipped.txt": "res://base/level_1.tscn\nres://base/level_2.tscn\n" });
    expect(failedLoads(root)).toHaveLength(1);
    expect(failedLoads(root, { baseFiles: [join(root, "shipped.txt")] })).toEqual([]);
  });
});

describe("a godotwright-ignore comment on one untyped declaration", () => {
  const untyped = (code: string) => {
    const root = makeProject({ "project.godot": settings(), ".gitignore": ".godot/\n", "main.tscn": scene("res://main.gd"), "main.gd": code });
    const report = reviewProject(root);
    return { found: report.findings.filter((f) => f.rule === "quality/untyped"), ignored: report.ignored };
  };

  it("ignores that declaration only; the others are still reported from the next one", () => {
    const { found, ignored } = untyped(lines("extends Node", "", "var a = 1  # godotwright-ignore: quality/untyped -- legacy", "var b = 2", "var c = 3", "var d = 4"));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ line: 4 });
    expect(found[0]!.message).toMatch(/^3 of 4 declarations have no static type, e\.g\. var b \(line 4\), var c \(line 5\), var d \(line 6\)\./);
    expect(ignored).toMatchObject({ count: 1, comments: 1 });
    expect(ignored!.findings[0]).toMatchObject({ rule: "quality/untyped", line: 3, reason: "legacy" });
  });

  it("ignores the whole finding when every untyped declaration has the comment", () => {
    const { found, ignored } = untyped(lines("extends Node", "", "var a = 1  # godotwright-ignore: quality/untyped", "var b: int = 2"));
    expect(found).toEqual([]);
    expect(ignored).toMatchObject({ count: 1, comments: 1 });
  });

  it("covers the parameters and return type of a commented function line, nothing below it", () => {
    const { found } = untyped(lines("extends Node", "", "func f(x, y): # godotwright-ignore: quality/untyped", "\tvar z = x", "\tprint(z, y)"));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ line: 4 });
    expect(found[0]!.message).toMatch(/^1 of 4 declarations/);
  });
});

describe("godot_review rules, categories and severities keep ok and the counts", () => {
  const MAIN = lines(
    "extends RigidBody3D",
    "",
    "func one() -> int:",
    "\tpass",
    "",
    "func two() -> int:",
    "\tpass",
    "",
    "func _ready() -> void:",
    "\tapply_impulse(Vector3.ZERO, Vector3.UP)",
  );
  const project = () =>
    makeProject({
      "project.godot": settings(),
      ".gitignore": ".godot/\n",
      "main.tscn": scene("res://main.gd"),
      "main.gd": MAIN,
      "other.gd": CLEAN,
    });

  it("counts the whole project (or the files named), whatever the list shows, and says so in the text", async () => {
    const root = project();
    const { call, close } = await connect(root);
    try {
      const all = schemas.review.parse((await call("godot_review")).structuredContent);
      expect(all).toMatchObject({ ok: false, errors: 2, warnings: 1 });
      const warnings = await call("godot_review", { severities: ["warning"] });
      const data = schemas.review.parse(warnings.structuredContent);
      expect(data).toMatchObject({ ok: false, errors: 2, warnings: 1 });
      expect(data.findings.map((f) => f.rule)).toEqual(["api/zero-impulse"]);
      expect(warnings.content[0]!.text).toContain("findings shown only for severity warning (scores are for the whole project): 1 (0 errors); the whole project has 2 errors, 1 warning");
      const rule = schemas.review.parse((await call("godot_review", { rules: ["api/zero-impulse"] })).structuredContent);
      expect(rule).toMatchObject({ ok: false, errors: 2 });
      const other = await call("godot_review", { files: ["res://other.gd"], severities: ["warning"] });
      expect(schemas.review.parse(other.structuredContent)).toMatchObject({ ok: true, errors: 0, warnings: 0 });
      expect(other.content[0]!.text).toContain("; res://other.gd has 0 errors, 0 warnings");
      const delta = await call("godot_review", { only_new: true, severities: ["warning"] });
      expect(delta.content[0]!.text).toContain("(scores are for the whole project); the whole project has 2 errors, 1 warning");
      // Files alone keep their meaning: the counts of those files.
      expect(schemas.review.parse((await call("godot_review", { files: ["res://other.gd"] })).structuredContent)).toMatchObject({ ok: true, errors: 0 });
    } finally {
      await close();
    }
  });
});

describe("godot_logs on Godot before 4.5", () => {
  const PAST = Date.now() / 1000 - 120;
  const game = (version: string, log: string) => {
    const root = makeProject({ "project.godot": settings(version) });
    const user = tempFolder("gw-user-");
    mkdirSync(join(user, "logs"));
    const file = join(user, "logs", "godot.log");
    writeFileSync(file, log);
    utimesSync(file, PAST, PAST);
    return readGameLog(root, { userDir: user, now: Date.now() + 60_000 });
  };
  const header = (v: string) => `Godot Engine v${v}.stable.official.49a5bc7b6 - https://godotengine.org\nVulkan 1.3.280 - Forward+ - Using Device #0: Test GPU\n\n`;
  const SCRIPT_ERROR = "SCRIPT ERROR: Invalid call. Nonexistent function 'x' in base 'Nil'.\n          at: _ready (res://main.gd:4)\n";
  const PUSH_ERROR = "USER ERROR: broke\n   at: push_error (core/variant/variant_utility.cpp:1111)\n";

  it("says that the log has no GDScript runtime errors of editor runs, by the run's own version", () => {
    const r = game("4.4", header("4.4.1"));
    expect(r).toMatchObject({ godot: "4.4.1", debuggerOnly: true });
    const text = formatGameLog(r);
    expect(text).toContain("no errors or warnings in the game's log\nGodot 4.4.1 sends a GDScript runtime error (SCRIPT ERROR) of a game started from the editor to the editor's debugger only (Debugger > Stack Trace), never to this log");
    expect(text).toContain("godot_play or godot_session (CLI: play, session)");
    const data = gameLogData(r);
    expect(data).toMatchObject({ godot: "4.4.1", script_errors_in_debugger_only: true });
    expect((data["notes"] as string[]).some((n) => n.startsWith("Godot 4.4.1 sends a GDScript runtime error"))).toBe(true);
    // Other errors do reach the log; the note still says what may be missing.
    expect(formatGameLog(game("4.3", header("4.3") + PUSH_ERROR))).toContain("Godot 4.3 sends a GDScript runtime error");
  });

  it("falls back to the project's version, and says nothing on 4.5 and later or when the log has a script error", () => {
    expect(game("4.4", "no header\n")).toMatchObject({ godot: "4.4", debuggerOnly: true });
    // The run's own first line wins over project.godot.
    expect(game("4.4", header("4.5.1")).debuggerOnly).toBeUndefined();
    expect(formatGameLog(game("4.7", header("4.7.2")))).not.toContain("debugger only");
    const scriptError = game("4.4", header("4.4.1") + SCRIPT_ERROR);
    expect(scriptError.debuggerOnly).toBeUndefined();
    expect(formatGameLog(scriptError)).not.toContain("debugger only");
  });
});
