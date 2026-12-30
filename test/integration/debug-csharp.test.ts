import { cpSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { buildCSharp, findDotnet } from "../../src/check/csharp-build.js";
import { findGodot, onPath } from "../../src/check/godot.js";
import { versionOf } from "../../src/check/runner-file.js";
import { debugScene, formatDebug } from "../../src/debug/debug.js";
import { debugSession, startDebugSession, stopDebugSessions } from "../../src/debug/session.js";
import { csprojText } from "../../src/scaffold/project.js";
import { FIXTURES, tempFolder } from "../helpers.js";

const GODOT = process.env["GODOT"] && findGodot(process.env["GODOT"]);
const version = GODOT && (await versionOf(GODOT));
const fixture = join(FIXTURES, "debug-csharp");

describe.skipIf(!GODOT)("debug with no netcoredbg on PATH", () => {
  it("names the install for C# and still stops in a GDScript game", { timeout: 120_000 }, async () => {
    const root = tempFolder("gw-debug-gd-");
    cpSync(join(FIXTURES, "debug"), root, { recursive: true });
    vi.stubEnv("PATH", "");
    try {
      await expect(debugScene(fixture, { godot: GODOT })).rejects.toThrow(/install netcoredbg.*releases.*PATH/);
      const r = await debugScene(root, { godot: GODOT, frames: 50 });
      expect(r.stops).toContainEqual(expect.objectContaining({ file: "res://hero.gd", func: "aim" }));
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe.skipIf(!version?.includes(".mono") || !findDotnet() || !onPath("netcoredbg"))("C# exceptions in Godot .NET", () => {
  it("stops only when the exception escapes the game, with locals and the caller", { timeout: 180_000 }, async () => {
    const root = tempFolder("gw-debug-cs-");
    cpSync(fixture, root, { recursive: true });
    if (version?.startsWith("4.7.")) writeFileSync(join(root, "DebugSharp.csproj"), csprojText("DebugSharp", "4.7"));
    const build = await buildCSharp(root);
    expect(build.status, build.log).toBe("ok");

    const r = await debugScene(root, { godot: GODOT, frames: 3 });
    expect(r.run.finished).toBe(true);
    expect(r.stops).toHaveLength(1);
    const [stop] = r.stops;
    expect(stop).toMatchObject({
      kind: "error", file: "res://Hero.cs", line: 20, func: "Hero.Aim",
      error: expect.stringContaining("NullReferenceException"),
      code: "GD.Print(weapon.Length + damage);",
      suspects: [{ name: "weapon", value: "null" }],
      locals: [{ name: "weapon", value: "null" }, { name: "power", value: "7" }, { name: "damage", value: "14" }],
      callers: [{ file: "res://Hero.cs", line: 14, func: "Hero._Ready", locals: [{ name: "weapon", value: "null" }] }],
    });
    // Aim(null, 1) on line 9 is caught by the game and must not count as a repeat.
    expect(stop!.count).toBeUndefined();
    expect(formatDebug(r)).toContain("called from res://Hero.cs:14 in Hero._Ready(): weapon = null");

    try {
      const start = await startDebugSession(root, { godot: GODOT, frames: 3 });
      expect(start.stop).toMatchObject({ file: "res://Hero.cs", line: 20 });
      expect((await debugSession(root, "look", { level: 1 })).stop?.locals).toEqual([{ name: "weapon", value: "null" }]);
      expect((await debugSession(root, "eval", { exprs: ["damage"] })).text).toBe("damage -> 14\n");
      await expect(debugSession(root, "step")).rejects.toThrow(/Stepping needs GDScript/);
      expect((await debugSession(root, "continue")).state).toBe("ended");
    } finally {
      await stopDebugSessions();
    }
  });
});
