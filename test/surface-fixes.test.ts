import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CommanderError, type Command } from "commander";
import { describe, expect, it, vi } from "vitest";
import { createProgram } from "../src/program.js";
import { lessonsForError, lessonsForRule } from "../src/lessons/search.js";
import { createServer, type Tier } from "../src/mcp/server.js";
import { readOnlyRefusal } from "../src/mcp/toolsets.js";
import { listProjectFiles } from "../src/project/files.js";
import { renameInProject } from "../src/rename/rename.js";
import { reviewProject } from "../src/review/review.js";
import { makeProject, runCli, tempFolder } from "./helpers.js";

// The scenario runner with Godot replaced: each capture is a small grey picture, so a run makes (or compares) a
// screenshot baseline the way a real one does.
vi.mock("../src/ci/scenario.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/ci/scenario.js")>();
  const { encodePng } = await import("../src/screenshot/png.js");
  const { mkdirSync, writeFileSync: write } = await import("node:fs");
  const { dirname } = await import("node:path");
  const play: NonNullable<Parameters<typeof actual.runScenario>[3]>["play"] = async (_root, o = {}) => {
    const { width, height } = o.size ?? { width: 16, height: 16 };
    for (const c of o.captures ?? []) {
      mkdirSync(dirname(c.out), { recursive: true });
      write(c.out, encodePng(width, height, new Uint8Array(width * height * 3).fill(128)));
    }
    return {
      scene: "res://main.tscn",
      frames: o.frames ?? 10,
      fps: 60,
      steps: [],
      watch: [],
      samples: [],
      diagnostics: [],
      output: "",
      warnings: [],
      finished: true,
      captures: (o.captures ?? []).map((c) => ({ frame: c.frame, file: c.out })),
    };
  };
  return { ...actual, runScenario: vi.fn((root: string, file: string, scenario: Parameters<typeof actual.runScenario>[2], options = {}) => actual.runScenario(root, file, scenario, { ...options, play })) };
});

const REPO = fileURLToPath(new URL("..", import.meta.url));

type Result = { content: { type: string; text: string }[]; isError?: boolean; structuredContent?: Record<string, unknown> };
const textOf = (r: unknown) => (r as Result).content.map((c) => c.text).join("\n");

async function connect(root: string, options: { tier?: Tier; readOnly?: boolean } = {}) {
  const server = createServer({ tier: options.tier ?? "cheap", root, godot: "/no/such/godot", ...(options.readOnly ? { readOnly: true } : {}) });
  const client = new Client({ name: "test", version: "1.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => (await client.callTool({ name, arguments: args })) as Result;
  return { client, call, close: () => Promise.all([client.close(), server.close()]) };
}

/** Runs the CLI in-process with exitOverride on every command, so a usage error comes back as an exit code. */
async function runAll(args: string[]): Promise<{ output: string; exitCode: number }> {
  let output = "";
  const program = createProgram();
  const capture = (command: Command): void => {
    command.exitOverride().configureOutput({ writeOut: (t) => (output += t), writeErr: (t) => (output += t) });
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

const JUMP = '[input]\n\njump={\n"deadzone": 0.5,\n"events": []\n}\n';

describe("a folder with its own project.godot is a project of its own", () => {
  const outer = () =>
    makeProject({
      "project.godot": `config_version=5\n\n[application]\n\nconfig/name="Outer"\n\n${JUMP}`,
      "main.gd": 'extends Node\n\n\nfunc _process(_delta: float) -> void:\n\tif Input.is_action_pressed("jump"):\n\t\tprint("up")\n',
      "examples/sample/project.godot": `config_version=5\n\n[application]\n\nconfig/name="Sample"\n\n${JUMP}`,
      "examples/sample/gun.gd": 'extends Node\n\n\nfunc _ready() -> void:\n\tvar bullet: PackedScene = load("res://bullet.tscn")\n\tprint(bullet, Input.is_action_pressed("jump"))\n',
      "examples/sample/bullet.tscn": '[gd_scene format=3]\n\n[node name="Bullet" type="Node2D"]\n',
      "levels/old/.gdignore": "",
      "levels/old/a.gd": "extends Node\n",
    });

  it("is left out of the outer project's files, as Godot's editor leaves it out (and a .gdignore folder still is)", () => {
    const root = outer();
    expect(listProjectFiles(root)).toEqual(["res://main.gd", "res://project.godot"]);
    // From inside, it is the project.
    expect(listProjectFiles(join(root, "examples/sample"))).toEqual(["res://bullet.tscn", "res://gun.gd", "res://project.godot"]);
  });

  it("is not reviewed as part of the outer project, so its own res:// paths are no broken references", () => {
    const root = outer();
    const outerFindings = reviewProject(root).findings;
    expect(outerFindings.filter((f) => f.file.startsWith("res://examples/"))).toEqual([]);
    expect(outerFindings.filter((f) => f.message.includes("res://bullet.tscn"))).toEqual([]);
    // Reviewed as itself, its res://bullet.tscn is there.
    const inner = reviewProject(join(root, "examples/sample")).findings;
    expect(inner.map((f) => f.file)).toContain("res://gun.gd");
    expect(inner.filter((f) => f.message.includes("res://bullet.tscn"))).toEqual([]);
  });

  it("is not changed by a rename in the outer project", () => {
    const root = outer();
    const plan = renameInProject(root, "jump", "leap");
    const files = [...new Set(plan.edits.map((e) => e.file))];
    expect(files).toContain("res://main.gd");
    expect(files.filter((f) => f.startsWith("res://examples/"))).toEqual([]);
  });
});

describe("a file named in res://addons/ is reviewed", () => {
  const GODOT3 = 'extends Node\n\n\nfunc _ready() -> void:\n\tvar b: KinematicBody2D = KinematicBody2D.new()\n\tyield(get_tree(), "idle_frame")\n\tprint(b)\n';
  const addonProject = () =>
    makeProject({
      "project.godot": 'config_version=5\n\n[application]\n\nconfig/name="A"\n',
      "main.gd": "extends Node\n",
      "addons/my_tool/plugin.gd": GODOT3,
      "addons/my_tool/glow.gdshader": "shader_type canvas_item;\nuniform sampler2D tex : hint_albedo;\n\nvoid fragment() {\n\tCOLOR = texture(tex, UV);\n}\n",
    });

  it("by godot_review files and code, while a project review still leaves addons out", async () => {
    const root = addonProject();
    const { call, close } = await connect(root);
    try {
      const named = await call("godot_review", { files: ["res://addons/my_tool/plugin.gd"] });
      expect(textOf(named)).toContain("[api/godot3-syntax]");
      expect(textOf(named)).not.toContain("No errors in these files.");
      expect(named.structuredContent?.["ok"]).toBe(false);
      const unsaved = await call("godot_review", { code: GODOT3, file: "res://addons/my_tool/new.gd" });
      expect(textOf(unsaved)).toContain("res://addons/my_tool/new.gd:");
      expect(textOf(unsaved)).not.toContain("No errors in these files.");
      expect(textOf(await call("godot_review"))).not.toContain("res://addons/");
      expect(textOf(await call("godot_review", { include_addons: true }))).toContain("res://addons/my_tool/plugin.gd");
    } finally {
      await close();
    }
  });

  it("by godot_shader and godot_doctor files", async () => {
    const root = addonProject();
    const { call, close } = await connect(root);
    try {
      const shader = await call("godot_shader", { files: ["res://addons/my_tool/glow.gdshader"], compile: false });
      expect(textOf(shader)).toContain("[api/shader-renamed]");
      expect(textOf(shader)).not.toContain("no shader, shader include or scene");
      const doctor = await call("godot_doctor", { files: ["res://addons/my_tool/plugin.gd"], godot: false });
      expect(textOf(doctor)).toContain("res://addons/my_tool/plugin.gd");
    } finally {
      await close();
    }
  });

  it("by the review and shader commands", async () => {
    const root = addonProject();
    const review = await runCli(["review", root, join(root, "addons/my_tool/plugin.gd")]);
    expect(review.output).toContain("findings shown only for: res://addons/my_tool/plugin.gd");
    expect(review.output).toContain("[api/godot3-syntax]");
    expect(review.exitCode).toBe(1);
    expect((await runCli(["review", root])).output).not.toContain("res://addons/");
    const shader = await runCli(["shader", root, "--file", "res://addons/my_tool/glow.gdshader", "--no-compile"]);
    expect(shader.output).toContain("[api/shader-renamed]");
    expect(shader.exitCode).toBe(1);
  });
});

describe("godot_review only_new with a file that is not in the project", () => {
  it("names the file, as the full review does", async () => {
    const root = makeProject({ "project.godot": 'config_version=5\n\n[application]\n\nconfig/name="N"\n', "main.gd": "extends Node\n" });
    const { call, close } = await connect(root);
    try {
      await call("godot_review");
      const r = await call("godot_review", { files: ["res://nope.gd"], only_new: true });
      expect(r.isError).toBe(true);
      expect(textOf(r)).toContain("no such file in the project: res://nope.gd");
    } finally {
      await close();
    }
  });
});

describe("read-only sessions", () => {
  it("refuse godot_screenshot update_baseline, which writes the auto baseline into the project", async () => {
    expect(readOnlyRefusal("godot_screenshot", { update_baseline: true })).toMatch(/^read-only session: godot_screenshot with model, baseline or update_baseline .* is refused/);
    expect(readOnlyRefusal("godot_screenshot", { update_baseline: false })).toBeUndefined();
    expect(readOnlyRefusal("godot_screenshot", { scene: "res://main.tscn" })).toBeUndefined();
    const root = makeProject({ "project.godot": "config_version=5\n" });
    const { call, close } = await connect(root, { readOnly: true });
    try {
      const r = await call("godot_screenshot", { update_baseline: true });
      expect(r.isError).toBe(true);
      expect(textOf(r)).toContain("read-only session");
    } finally {
      await close();
    }
    expect(existsSync(join(root, ".godotwright"))).toBe(false);
  });

  it("run scenarios without saving a missing screenshot baseline, which a writable session saves", async () => {
    const scenario = { "project.godot": '[application]\nrun/main_scene="res://main.tscn"\n', ".godotwright/scenarios/hud.json": '{"frames": 10, "screenshots": ["hud @ 5"]}\n' };
    const baseline = (root: string) => join(root, ".godotwright", "baselines", "hud.png");

    const readOnly = makeProject(scenario);
    const ro = await connect(readOnly, { readOnly: true });
    try {
      const r = await ro.call("godot_scenario", { op: "run" });
      expect(r.isError).toBe(true);
      expect(textOf(r)).toMatch(/hud/);
    } finally {
      await ro.close();
    }
    expect(existsSync(baseline(readOnly))).toBe(false);
    expect(existsSync(join(readOnly, ".godotwright", "baselines", "hud.json"))).toBe(false);

    const writable = makeProject(scenario);
    const rw = await connect(writable);
    try {
      expect((await rw.call("godot_scenario", { op: "run" })).isError).toBeFalsy();
    } finally {
      await rw.close();
    }
    expect(existsSync(baseline(writable))).toBe(true);
  });
});

describe("the plugin's post-edit hook", () => {
  it("starts the review for every Godot file the review hook knows, .gdshaderinc included", () => {
    const fake = join(tempFolder("gw-fake-cli-"), "cli.mjs");
    writeFileSync(fake, 'process.stdout.write(JSON.stringify({ decision: "block", reason: "reviewed" }));\n');
    const env: NodeJS.ProcessEnv = { ...process.env, GODOTWRIGHT_CLI: fake };
    delete env["GODOTWRIGHT_HOOKS"];
    const hook = (file: string) =>
      spawnSync(process.execPath, [join(REPO, "plugins/godotwright/hooks/run.mjs"), "post-edit"], {
        input: JSON.stringify({ tool_input: { file_path: file } }),
        encoding: "utf8",
        env,
      }).stdout;
    for (const file of ["/g/player.gd", "/g/main.tscn", "/g/theme.tres", "/g/water.gdshader", "/g/shaders/common.gdshaderinc", "/g/project.godot"]) {
      expect(hook(file), file).toContain('"reviewed"');
    }
    for (const file of ["/g/notes.txt", "/g/myproject.godot", "/g/player.gd.bak"]) expect(hook(file), file).toBe("");
  });
});

describe("lessons narrowed by topic", () => {
  const rule = "performance/node-lookup-per-frame";

  it("narrow lessons found by rule and by Godot message too", () => {
    expect(lessonsForRule(rule, { limit: 10 }).some((h) => h.lesson.topic !== "performance")).toBe(true);
    const performance = lessonsForRule(rule, { topic: "performance", limit: 10 });
    expect(performance.length).toBeGreaterThan(0);
    expect(performance.every((h) => h.lesson.topic === "performance")).toBe(true);
    expect(lessonsForRule(rule, { topic: "audio" })).toEqual([]);
    expect(lessonsForError("Cannot infer the type of \"x\" variable", { limit: 10 }).length).toBeGreaterThan(0);
    expect(lessonsForError("Cannot infer the type of \"x\" variable", { topic: "audio", limit: 10 })).toEqual([]);
  });

  it("in godot_lessons and the lessons command", async () => {
    const root = makeProject({ "project.godot": "config_version=5\n" });
    const { call, close } = await connect(root);
    try {
      const perf = textOf(await call("godot_lessons", { rule, topic: "performance" }));
      expect(perf).toContain("performance/");
      expect(perf).not.toContain("gdscript/");
      const audio = await call("godot_lessons", { rule, topic: "audio" });
      expect(audio.isError).toBe(true);
      expect(textOf(audio)).not.toContain("gdscript/");
    } finally {
      await close();
    }
    const cli = await runCli(["lessons", "--rule", rule, "--topic", "performance", "--json"]);
    const topics = (JSON.parse(cli.output) as { topic: string }[]).map((l) => l.topic);
    expect(topics.length).toBeGreaterThan(0);
    expect(new Set(topics)).toEqual(new Set(["performance"]));
  });
});

describe("godot_doctor limit", () => {
  it("states the default of the tier it runs on", async () => {
    const root = makeProject({ "project.godot": "config_version=5\n" });
    for (const [tier, n] of [["cheap", 8], ["premium", 12]] as const) {
      const { client, close } = await connect(root, { tier });
      try {
        const doctor = (await client.listTools()).tools.find((t) => t.name === "godot_doctor")!;
        const limit = (doctor.inputSchema.properties as Record<string, { description?: string }>)["limit"];
        expect(limit?.description, tier).toBe(`problems shown in full (default ${n})`);
      } finally {
        await close();
      }
    }
  });

  it("is a whole number in the doctor command", async () => {
    const root = makeProject({ "project.godot": "config_version=5\n" });
    for (const value of ["abc", "0", "2.5"]) {
      const r = await runAll(["doctor", root, "--no-godot", "--limit", value]);
      expect(r.exitCode, value).toBe(1);
      expect(r.output, value).toContain("expected a whole number");
    }
    expect((await runAll(["doctor", root, "--no-godot", "--limit", "3"])).output).not.toContain("expected a whole number");
  });
});

/**
 * The frontmatter of a skill or agent, read as strictly as PyYAML and the Gemini CLI read it: one `key: value` per line,
 * and a value that is either quoted from end to end or a plain scalar that YAML cannot read as anything else.
 */
function strictFrontmatter(text: string): Record<string, string> {
  const block = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1];
  if (block === undefined) throw new Error("no frontmatter between --- lines");
  const out: Record<string, string> = {};
  for (const line of block.split("\n")) {
    const kv = /^([A-Za-z][\w-]*): (.+)$/.exec(line);
    if (!kv) throw new Error(`not a key: value line: ${line}`);
    out[kv[1]!] = yamlScalar(kv[2]!);
  }
  return out;
}

function yamlScalar(raw: string): string {
  if (raw.startsWith('"')) {
    const m = /^"((?:[^"\\]|\\.)*)"$/.exec(raw);
    if (!m) throw new Error(`a double-quoted value must end at its closing quote: ${raw}`);
    return m[1]!.replace(/\\(.)/g, "$1");
  }
  if (raw.startsWith("'")) {
    const m = /^'((?:[^']|'')*)'$/.exec(raw);
    if (!m) throw new Error(`a single-quoted value must end at its closing quote: ${raw}`);
    return m[1]!.replaceAll("''", "'");
  }
  if (/^[[\]{}>|*&!%@`#,?]|^-( |$)/.test(raw)) throw new Error(`a plain value cannot start with a YAML indicator: ${raw}`);
  if (raw.includes(": ") || raw.endsWith(":")) throw new Error(`a plain value cannot hold ": " (YAML reads a mapping there): ${raw}`);
  if (raw.includes(" #")) throw new Error(`a plain value cannot hold " #" (YAML reads a comment there): ${raw}`);
  return raw;
}

describe("plugin skills and agents", () => {
  const skills = readdirSync(join(REPO, "plugins/godotwright/skills")).map((s) => ({ name: s, file: `plugins/godotwright/skills/${s}/SKILL.md` }));
  const agents = readdirSync(join(REPO, "plugins/godotwright/agents")).map((a) => ({ name: a.replace(/\.md$/, ""), file: `plugins/godotwright/agents/${a}` }));
  const read = (file: string) => readFileSync(join(REPO, file), "utf8");

  it("have frontmatter a strict YAML parser reads", () => {
    // What it guards against: an unquoted description with `Dutch: "..."` in it.
    expect(() => yamlScalar('Use when it breaks. Also in Dutch: "het hapert".')).toThrow(/": "/);
    expect(() => yamlScalar('"Invalid access" is printed')).toThrow(/closing quote/);
    expect(yamlScalar("\"Also in Dutch: 'het hapert', Godotwright's lessons.\"")).toBe("Also in Dutch: 'het hapert', Godotwright's lessons.");
    for (const { name, file } of [...skills, ...agents]) {
      const meta = strictFrontmatter(read(file));
      expect(meta["name"], file).toBe(name);
      expect(meta["description"]?.length ?? 0, file).toBeGreaterThan(40);
    }
  });

  it("hand rendering cost over to the Game Optimizer by its real tool names and install line", () => {
    const OPTIMIZER_TOOLS = new Set(["optimizer_audit", "optimizer_bench", "optimizer_compare"]);
    const install = "claude mcp add gameoptimizer -- npx -y github:laaielichter/godotwright-gameoptimizer mcp";
    for (const { file } of [...skills, ...agents]) {
      for (const [name] of read(file).matchAll(/\boptimizer_[a-z_]+\b/g)) expect(OPTIMIZER_TOOLS.has(name), `${file}: ${name}`).toBe(true);
    }
    for (const file of ["plugins/godotwright/skills/perf/SKILL.md", "plugins/godotwright/agents/godot-performance.md"]) {
      const text = read(file);
      expect(text, file).toContain(install);
      for (const tool of OPTIMIZER_TOOLS) expect(text, `${file}: ${tool}`).toContain(`\`${tool}\``);
    }
  });

  it("are installed with the marketplace and plugin names the marketplace file gives", () => {
    const marketplace = JSON.parse(read(".claude-plugin/marketplace.json")) as { name: string; plugins: { name: string }[] };
    const plugin = marketplace.plugins[0]!.name;
    for (const file of ["README.md", "plugins/godotwright/README.md", "docs/install.html"]) {
      const text = read(file);
      expect(text, file).toContain(`/plugin install ${plugin} --marketplace laaielichter/Godotwright`);
      expect(text, file).toContain("/plugin marketplace add laaielichter/Godotwright");
      expect(text, file).toContain(`/plugin install ${plugin}@${marketplace.name}`);
    }
  });
});
