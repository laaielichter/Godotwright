import { spawn } from "node:child_process";
import { cpSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { describe, expect, it } from "vitest";
import { versionOf } from "../../src/check/runner-file.js";
import { debugScene, formatDebug } from "../../src/debug/debug.js";
import { debugSession, startDebugSession, stopDebugSessions } from "../../src/debug/session.js";
import { formatPerf, perfScene } from "../../src/perf/perf.js";
import { FIXTURES, tempFolder } from "../helpers.js";

/** test/fixtures/debug: a hero that is hit every ten frames, and one call on a null weapon at frame 45. */
const GODOT = process.env["GODOT"];
/** Conditions and expressions need Godot 4.4. */
const evaluates = GODOT ? !(await versionOf(GODOT))?.startsWith("4.3") : false;
const CLI = join(import.meta.dirname, "..", "..", "dist", "cli.js");

const project = (name: string) => {
  const root = join(tempFolder(`gw-${name}-`), name);
  cpSync(join(FIXTURES, name), root, { recursive: true });
  return root;
};

describe.skipIf(!GODOT)("godotwright debug in a real Godot", () => {
  it("stops at a breakpoint and at every script error, with the values and the callers", { timeout: 120_000 }, async () => {
    const root = project("debug");
    const r = await debugScene(root, { godot: GODOT!, frames: 60, breaks: ["Hero.take_damage", "hero.gd:14 log amount, left"] });
    expect(r.run.finished).toBe(true);
    const [first] = r.stops;
    expect(first).toMatchObject({ kind: "breakpoint", hit: 1, func: "take_damage" });
    expect(first!.locals).toEqual(expect.arrayContaining([{ name: "amount", value: "1" }]));
    // A local that has no value yet is not shown with what happens to be in its place.
    expect(first!.locals.map((v) => v.name)).not.toContain("left");
    expect(first!.members).toEqual(expect.arrayContaining([{ name: "hp", value: "10" }]));
    expect(first!.members.map((v) => v.name)).not.toContain("unused_here");
    expect(first!.callers[0]).toMatchObject({ file: "res://main.gd", func: "_physics_process" });
    expect(r.breakpoints[1]).toMatchObject({ hits: 6 });
    expect(r.breakpoints[1]!.rows!.map((x) => x.values[0]!.value)).toEqual(["1", "2", "3", "4", "5", "6"]);

    // Since 4.4 a freed object in a typed member is an error of its own.
    const freed = r.stops.find((s) => s.func === "_physics_process");
    expect(freed?.suspects).toEqual(evaluates ? [{ name: "spark", value: "<freed object>" }] : undefined);
    const error = r.stops.find((s) => s.func === "aim")!;
    expect(error).toMatchObject({ kind: "error", file: "res://hero.gd", func: "aim", suspects: [{ name: "weapon", value: "null" }] });
    expect(error.callers[0]!.locals).toEqual([{ name: "weapon", value: "null" }]);
    expect(formatDebug(r)).toContain("here: weapon is null");
    expect(readdirSync(join(root, ".godot", "godotwright"))).toEqual([]);
    expect(existsSync(join(root, ".godotwright"))).toBe(false);
  });

  it("shows what each line changed", { timeout: 120_000 }, async () => {
    const r = await debugScene(project("debug"), { godot: GODOT!, frames: 12, breaks: ["Hero.take_damage"], follow: 10 });
    const lines = Object.fromEntries(r.trace!.lines.map((l) => [l.code, l.changed]));
    expect(lines['var blocked: int = armor["body"]']).toEqual([{ name: "blocked", value: "2" }]);
    expect(lines["var left := amount - blocked"]).toEqual([{ name: "left", value: "-1" }]);
    // An engine property, which Godot does not send by itself.
    if (evaluates) expect(lines["position.x += 1.5"]).toEqual([{ name: "position", value: "Vector2(1.5, 0.0)" }]);
    expect(r.trace!.end).toMatch(/take_damage\(\) returned/);
  });

  it.skipIf(!evaluates)("works out conditions and expressions", { timeout: 120_000 }, async () => {
    const r = await debugScene(project("debug"), { godot: GODOT!, frames: 40, breaks: ["Hero.take_damage if amount > 2"], eval: ["amount * 2", "nope + 1"] });
    const first = r.stops.find((s) => s.spec);
    expect(first!.locals).toEqual(expect.arrayContaining([{ name: "amount", value: "3" }]));
    expect(first!.asked).toMatchObject([{ value: "6" }, { error: expect.stringMatching(/no value/) }]);
    expect(r.breakpoints[0]).toMatchObject({ skipped: 2, hits: 2 });
    // Our own questions leave no errors in the report of the game: only the freed object is the game's.
    expect(r.run.diagnostics.filter((d) => d.severity === "error").filter((d) => d.file !== "res://main.gd" || d.line !== 16)).toEqual([]);
  });

  it.skipIf(evaluates)("says that conditions need a newer Godot", { timeout: 120_000 }, async () => {
    await expect(debugScene(project("debug"), { godot: GODOT!, breaks: ["Hero.take_damage if amount > 2"] })).rejects.toThrow(/needs Godot 4\.4/);
  });

  it("keeps a game standing still between calls", { timeout: 120_000 }, async () => {
    const root = project("debug");
    const start = await startDebugSession(root, { godot: GODOT!, breaks: ["Hero.take_damage"], frames: 10_000_000 });
    expect(start.stop).toMatchObject({ func: "take_damage" });
    const next = await debugSession(root, "next", { count: 2 });
    expect(next.text).toContain("=> blocked = 2");
    expect((await debugSession(root, "look", { level: 1 })).stop).toMatchObject({ file: "res://main.gd" });
    expect((await debugSession(root, "out")).stop).toMatchObject({ func: "_physics_process" });
    await debugSession(root, "clear", { breaks: ["Hero.take_damage"] });
    // The errors at frame 25 (since 4.4) and 45 come first, then nothing stops the game.
    if (evaluates) expect((await debugSession(root, "continue")).stop).toMatchObject({ kind: "error", func: "_physics_process" });
    expect((await debugSession(root, "continue")).stop).toMatchObject({ kind: "error", func: "aim" });
    expect(await debugSession(root, "continue", { waitSeconds: 0.5 })).toMatchObject({ state: "running" });
    // While it runs: a new breakpoint, and a pause.
    await debugSession(root, "break", { breaks: ["Hero.take_damage"] });
    expect((await debugSession(root, "continue")).stop).toMatchObject({ func: "take_damage" });
    await debugSession(root, "clear", { breaks: ["Hero.take_damage"] });
    await debugSession(root, "continue", { waitSeconds: 0.2 });
    expect(await debugSession(root, "pause")).toMatchObject({ state: "stopped" });
    expect(await debugSession(root, "stop")).toMatchObject({ state: "ended" });
    await expect(debugSession(root, "look")).rejects.toThrow(/no debugged game/);
    await stopDebugSessions();
  });

  it("over MCP, and the server ends with its client while a game stands still", { timeout: 120_000 }, async () => {
    const root = project("debug");
    const client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [CLI, "mcp", "--project", root, "--godot", GODOT!], stderr: "ignore" }));
    const r = (await client.callTool({ name: "godot_debug", arguments: { op: "start", break: ["Hero.take_damage"] } })) as { content: { text: string }[] };
    expect(r.content[0]!.text).toMatch(/^breakpoint res:\/\/hero\.gd:\d+ in take_damage\(\)/);
    await client.close();

    // A client that only closes the pipe, without a signal.
    const server = spawn(process.execPath, [CLI, "mcp", "--project", root, "--godot", GODOT!], { stdio: ["pipe", "pipe", "ignore"] });
    const say = (m: object) => server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
    let out = "";
    const answered = new Promise<void>((resolve) => server.stdout.on("data", (d: Buffer) => (out += d.toString()).includes('"id":2') && resolve()));
    say({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
    say({ method: "notifications/initialized" });
    say({ id: 2, method: "tools/call", params: { name: "godot_debug", arguments: { op: "start", break: ["Hero.take_damage"] } } });
    await answered;
    const ended = new Promise<number | null>((resolve) => server.once("exit", resolve));
    server.stdin.end();
    expect(await ended).toBe(0);
  });
});

describe.skipIf(!GODOT)("godotwright perf --functions in a real Godot", () => {
  it("names the function that takes the time and the one behind the slow frames", { timeout: 180_000 }, async () => {
    const r = await perfScene(project("profile"), { godot: GODOT!, frames: 120, warmup: 10, functions: true, baseline: false });
    expect(r.functions!.functions.slice(0, 2).map((f) => f.name.replace(/^.*\./, "")).sort()).toEqual(["find_nearest", "rebuild"]);
    const find = r.functions!.functions.find((f) => f.name.endsWith("find_nearest"))!;
    expect(find).toMatchObject({ file: "res://swarm.gd", calls: 5 });
    expect(formatPerf(r)).toMatch(/script functions, ms per frame/);
    const off = await perfScene(project("profile"), { godot: GODOT!, frames: 30, warmup: 5, functions: false, baseline: false });
    expect(off.functions).toBeUndefined();
  });
});
