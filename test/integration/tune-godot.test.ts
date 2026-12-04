import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { undoJournal } from "../../src/journal/journal.js";
import { startSession, stopSession } from "../../src/session/session.js";
import { formatTune, tune } from "../../src/tune/tune.js";
import { FIXTURES } from "../helpers.js";

/** Needs a real Godot 4.7 binary in $GODOT and a screen (a display, or xvfb-run). CI provides both. */
const GODOT = process.env["GODOT"];
const SCREEN = process.platform !== "linux" || Boolean(process.env["DISPLAY"]) || spawnSync("which", ["xvfb-run"]).status === 0;

describe.skipIf(!GODOT || !SCREEN)("godot_tune in a session that draws", () => {
  const root = mkdtempSync(join(tmpdir(), "godotwright-tune-"));
  cpSync(join(FIXTURES, "look"), root, { recursive: true });
  afterAll(() => stopSession(root));

  it("sets values live, saves them where they come from, and undo puts the bytes back", { timeout: 300_000 }, async () => {
    const scene = join(root, "main.tscn");
    const original = readFileSync(scene);
    await startSession(root, { godot: GODOT, render: true });
    const sun = await tune(root, { op: "set", node: "sun", prop: "light_energy", value: 0.1 });
    console.log(formatTune(sun));
    expect(sun.set).toMatchObject({ before: "0.8", after: "0.1", source: { kind: "node", scene: "res://main.tscn", node: "Sun" } });
    expect(sun.delta!.luma[1]).toBeLessThan(sun.delta!.luma[0]);
    expect(sun.delta!.changed).toBeGreaterThan(5);

    const ambient = await tune(root, { op: "set", node: "environment", prop: "environment:ambient_light_energy", value: 0.9 });
    expect(ambient.set!.source).toMatchObject({ kind: "resource", resource: "res://main.tscn::Environment_sky", key: "ambient_light_energy" });
    const bad = tune(root, { op: "set", node: "sun", prop: "light_energy", value: "#ff0000" });
    await expect(bad).rejects.toThrow(/light_energy is a float/);

    const list = await tune(root, { op: "list" });
    expect(list.tweaks!.map((t) => t.prop).sort()).toEqual(["environment:ambient_light_energy", "light_energy"]);

    const dry = await tune(root, { op: "save" });
    console.log(formatTune(dry));
    expect(dry.written).toBe(false);
    expect(readFileSync(scene)).toEqual(original);

    const saved = await tune(root, { op: "save", write: true });
    console.log(formatTune(saved));
    expect(saved.written).toBe(true);
    const text = readFileSync(scene, "utf8");
    expect(text).toMatch(/\[node name="Sun"[^[]*light_energy = 0\.1/);
    expect(text).toContain("ambient_light_energy = 0.9");

    // Reset puts the game back; undo puts the file back, byte for byte.
    expect((await tune(root, { op: "reset" })).reset).toHaveLength(2);
    undoJournal(root, { steps: 2 });
    expect(readFileSync(scene)).toEqual(original);
  });
});
