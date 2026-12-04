import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { PROMPTS, renderPrompt } from "../src/mcp/prompts.js";
import { createServer, type ServerOptions } from "../src/mcp/server.js";
import { ALL_TOOLS, TOOLSET_NAMES } from "../src/mcp/toolsets.js";
import { DEMO } from "./helpers.js";

async function connect(options: ServerOptions = {}) {
  const server = createServer({ root: DEMO, godot: "/no/such/godot", ...options });
  const client = new Client({ name: "test", version: "1.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return { client, close: () => Promise.all([client.close(), server.close()]) };
}

const NAMES = ["fix-failing-check", "review-and-fix", "safe-rename", "new-feature", "port-godot3", "performance-pass", "playtest"];
const toolsIn = (text: string): string[] => [...text.matchAll(/\bgodot_[a-z_]+/g)].map((m) => m[0]);
const words = (text: string): number => text.split(/\s+/).filter(Boolean).length;

async function promptText(client: Client, name: string, args: Record<string, string> = {}): Promise<string> {
  const got = await client.getPrompt({ name, arguments: args });
  expect(got.messages).toHaveLength(1);
  expect(got.messages[0]!.role).toBe("user");
  const content = got.messages[0]!.content as { type: string; text: string };
  expect(content.type).toBe("text");
  return content.text;
}

describe("MCP prompts", () => {
  it("lists the prompts with a title, a description and one or two optional arguments", async () => {
    const { client, close } = await connect();
    const { prompts } = await client.listPrompts();
    await close();
    expect(prompts.map((p) => p.name)).toEqual(NAMES);
    for (const p of prompts) {
      expect(p.title, p.name).toBeTruthy();
      expect(p.description!.length, p.name).toBeGreaterThan(40);
      expect(p.arguments!.length, p.name).toBeGreaterThanOrEqual(1);
      expect(p.arguments!.length, p.name).toBeLessThanOrEqual(2);
      for (const a of p.arguments!) {
        expect(a.required ?? false, `${p.name} ${a.name}`).toBe(false);
        expect(a.description, `${p.name} ${a.name}`).toBeTruthy();
      }
    }
  });

  it("returns each prompt as one user message of 120 to 250 words, with and without arguments", async () => {
    const { client, close } = await connect();
    for (const name of NAMES) {
      const bare = await promptText(client, name);
      const withArgs = await promptText(client, name, { path: "res://levels/one.tscn", goal: "keep the jump height the same" });
      for (const text of [bare, withArgs]) {
        expect(words(text), name).toBeGreaterThanOrEqual(120);
        expect(words(text), name).toBeLessThanOrEqual(250);
        expect(text, name).toMatch(/\n1\. /);
      }
      expect(withArgs, name).toContain("keep the jump height the same");
      expect(bare, name).not.toContain("undefined");
    }
    expect(await promptText(client, "performance-pass", { path: "res://levels/one.tscn" })).toContain("in res://levels/one.tscn");
    expect(await promptText(client, "fix-failing-check")).toContain("in this project");
    await close();
  });

  it("names only tools the server has", async () => {
    const { client, close } = await connect();
    const tools = new Set((await client.listTools()).tools.map((t) => t.name));
    for (const name of NAMES) {
      const named = toolsIn(await promptText(client, name));
      expect(named.length, name).toBeGreaterThan(1);
      expect(named.filter((t) => !tools.has(t)), name).toEqual([]);
    }
    await close();
    // The specs themselves: every tool a step names is a registered tool.
    for (const spec of PROMPTS) for (const step of spec.steps) expect(toolsIn(step.text).filter((t) => !ALL_TOOLS.includes(t)), spec.name).toEqual([]);
  });

  it("follows the flow each prompt promises", () => {
    const all = new Set(ALL_TOOLS);
    const order = (name: string, ...tools: string[]) => {
      const text = renderPrompt(PROMPTS.find((p) => p.name === name)!, all)!;
      const at = tools.map((t) => text.indexOf(t));
      expect(at.every((i) => i >= 0), `${name}: ${tools.join(", ")}`).toBe(true);
      expect([...at].sort((a, b) => a - b), name).toEqual(at);
    };
    order("fix-failing-check", "godot_check", "godot_lessons", "godot_review");
    order("review-and-fix", "godot_review", "godot_fix", "godot_feedback");
    order("safe-rename", "godot_usages", "godot_rename", "godot_review", "godot_check");
    order("new-feature", "godot_scan", "godot_api", "godot_review", "godot_impact", "godot_check", "godot_test");
    order("port-godot3", "godot_migrate", "godot_api", "godot_review", "godot_check");
    order("performance-pass", "godot_perf", "godot_review", "godot_metrics", "godot_leaks");
    order("playtest", "godot_explore", "godot_scan", "godot_api", "godot_review");
  });

  it("drops steps and prompts whose tools are not enabled, for every tool set, read-only and lean", async () => {
    for (const set of [...TOOLSET_NAMES, "all", "godot_review", "core,run"]) {
      for (const readOnly of [false, true]) {
        const { client, close } = await connect({ tools: set, readOnly });
        const tools = new Set((await client.listTools()).tools.map((t) => t.name));
        const { prompts } = await client.listPrompts().catch(() => ({ prompts: [] }));
        for (const p of prompts) {
          const text = await promptText(client, p.name);
          expect(toolsIn(text).filter((t) => !tools.has(t)), `${set} ${readOnly} ${p.name}`).toEqual([]);
        }
        if (set === "core") expect(prompts.map((p) => p.name)).toEqual(["fix-failing-check", "review-and-fix", "new-feature"]);
        if (set === "model") expect(prompts).toEqual([]);
        // Read-only, the prompts whose required steps write (rename, migrate, keep repros) are left out.
        if (set === "all") expect(prompts.map((p) => p.name)).toEqual(readOnly ? NAMES.filter((n) => !["safe-rename", "port-godot3", "playtest"].includes(n)) : NAMES);
        if (readOnly) for (const p of prompts) expect(await promptText(client, p.name), `${set} ${p.name}`).not.toMatch(/write: true|save: true/);
        await close();
      }
    }
    const core = await connect({ tools: "core" });
    const text = await promptText(core.client, "new-feature");
    expect(text).not.toContain("godot_impact");
    expect(text).not.toContain("godot_test");
    expect(text).toMatch(/\n5\. If Godot is installed, call godot_check/);
    await core.close();

    // Lean mode keeps the tools out of the tool list, but they run through `godot` by the same names.
    const lean = await connect({ lean: true });
    expect((await lean.client.listPrompts()).prompts.map((p) => p.name)).toEqual(NAMES);
    await lean.close();
  });
});
