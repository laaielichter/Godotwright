import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { undoJournal } from "../src/journal/journal.js";
import { CLIENTS } from "../src/setup/clients.js";
import { formatSetup, setupAgents, type SetupOptions } from "../src/setup/setup.js";
import { makeProject, runCli, tempFolder } from "./helpers.js";

const PROJECT = { "project.godot": "config_version=5\n" };
/** No agent of this machine takes part. */
const alone = () => ({ home: tempFolder("gw-home-"), env: { PATH: "" } });
const run = (root: string, o: SetupOptions = {}) => setupAgents(root, { ...alone(), ...o });
const actions = (root: string, o: SetupOptions = {}) => Object.fromEntries(run(root, o).steps.map((s) => [s.id, s.action]));
const read = (root: string, file: string) => readFileSync(join(root, file), "utf8");

describe("godotwright setup", () => {
  it("finds the agents by their files in the project, their home folder and PATH", () => {
    const home = tempFolder("gw-home-");
    const bin = tempFolder("gw-bin-");
    mkdirSync(join(home, ".codex"));
    writeFileSync(join(bin, process.platform === "win32" ? "opencode.exe" : "opencode"), "", { mode: 0o755 });
    const r = setupAgents(makeProject({ ...PROJECT, ".cursor/rules": "" }), { home, env: { PATH: bin } });
    expect(r.steps.map((s) => [s.id, s.found])).toEqual([
      ["cursor", ".cursor in the project"],
      ["codex", "~/.codex"],
      ["opencode", "opencode on PATH"],
    ]);
  });

  it("writes nothing without --write", () => {
    const root = makeProject(PROJECT);
    expect(actions(root, { agents: ["claude"] })).toEqual({ claude: "add" });
    expect(existsSync(join(root, ".mcp.json"))).toBe(false);
  });

  it("gives every agent with a project file its server, and changes nothing the second time", () => {
    const root = makeProject(PROJECT);
    const first = run(root, { all: true, write: true });
    for (const c of CLIENTS) {
      const step = first.steps.find((s) => s.id === c.id)!;
      expect(step.action, c.id).toBe(c.user ? "by hand" : "add");
      if (c.user) expect(step.paste, c.id).toContain("--project");
      else expect(read(root, c.file), c.id).toContain("godotwright");
      if (c.format === "json" && !c.user) expect(Object.keys((JSON.parse(read(root, c.file)) as Record<string, object>)[c.key!]!), c.id).toEqual(["godotwright"]);
    }
    expect(new Set(run(root, { all: true, write: true }).steps.map((s) => s.action))).toEqual(new Set(["same", "by hand"]));
  });

  it("keeps the other servers, the user's own keys, the indent and the line ends", () => {
    const root = makeProject({ ...PROJECT, ".mcp.json": '{\r\n\t"mcpServers": {\r\n\t\t"other": {"command": "x"},\r\n\t\t"godotwright": {"command": "old", "env": {"GODOT": "g"}}\r\n\t}\r\n}\r\n' });
    expect(actions(root, { agents: ["claude"], write: true, tier: "cheap", lean: true })).toEqual({ claude: "update" });
    const text = read(root, ".mcp.json");
    expect(JSON.parse(text)).toEqual({ mcpServers: { other: { command: "x" }, godotwright: { command: "npx", env: { GODOT: "g" }, args: ["-y", "godotwright", "mcp", "--tier", "cheap", "--lean"] } } });
    expect(text).toMatch(/^\{\r\n\t"mcpServers"/);
    expect(text).not.toMatch(/[^\r]\n/);
  });

  it("leaves a file with comments alone and gives the lines", () => {
    const before = '{\n  // mine\n  "servers": {}\n}\n';
    const root = makeProject({ ...PROJECT, ".vscode/mcp.json": before });
    const step = run(root, { agents: ["vscode"], write: true }).steps[0]!;
    expect(step.action).toBe("by hand");
    expect(JSON.parse(step.paste!)).toMatchObject({ servers: { godotwright: { type: "stdio" } } });
    expect(read(root, ".vscode/mcp.json")).toBe(before);
  });

  it("changes only its own table in Codex's TOML", () => {
    const before = '# mine\nmodel = "x"\n\n[mcp_servers.other]\ncommand = "y"\n';
    const root = makeProject({ ...PROJECT, ".codex/config.toml": before });
    run(root, { agents: ["codex"], write: true });
    writeFileSync(join(root, ".codex/config.toml"), `${read(root, ".codex/config.toml")}\n[mcp_servers.godotwright.env]\nGODOT = "g"\n`);
    expect(actions(root, { agents: ["codex"], write: true, tier: "cheap" })).toEqual({ codex: "update" });
    const text = read(root, ".codex/config.toml");
    expect(text.startsWith(before)).toBe(true);
    expect(text.match(/\[mcp_servers\.godotwright\]/g)).toHaveLength(1);
    expect(text).toContain('"cheap"');
    expect(text).toContain('[mcp_servers.godotwright.env]\nGODOT = "g"');
  });

  it("takes everything out again, and undo takes a write back", () => {
    const files: Record<string, string> = { "AGENTS.md": "# Mine\n\nText.\n", ".mcp.json": '{\n  "mcpServers": {\n    "other": {\n      "command": "x"\n    }\n  }\n}\n', ".codex/config.toml": 'model = "x"\n' };
    const root = makeProject({ ...PROJECT, ...files });
    const agents = ["claude", "codex", "agents-md"];
    run(root, { agents, write: true });
    expect(read(root, "AGENTS.md")).toMatch(/^# Mine\n\nText\.\n\n<!-- godotwright:start -->/);
    expect(actions(root, { remove: true, write: true })).toEqual({ claude: "remove", codex: "remove", "agents-md": "remove" });
    for (const [file, text] of Object.entries(files)) expect(read(root, file).trimEnd(), file).toBe(text.trimEnd());
    run(root, { agents: ["gemini"], write: true });
    expect(dirname(join(root, ".gemini/settings.json"))).toSatisfy(existsSync);
    undoJournal(root);
    expect(existsSync(join(root, ".gemini/settings.json"))).toBe(false);
  });

  it("helps with a wrong name and with no agent at all", async () => {
    const root = makeProject(PROJECT);
    expect(() => run(root, { agents: ["cursr"] })).toThrow(/did you mean cursor\?/);
    expect(formatSetup(run(root))).toMatch(/no coding agent found here/);
    const cli = await runCli(["setup", root, "--agent", "qwen"]);
    expect(cli.output).toMatch(/dry run: 1 file would change/);
    expect(existsSync(join(root, ".qwen"))).toBe(false);
  });
});
