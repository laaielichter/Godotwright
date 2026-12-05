import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkProject } from "../../src/check/check.js";
import { feel } from "../../src/feel/feel.js";
import { formatFeel } from "../../src/feel/format.js";
import { formatPlaytest } from "../../src/playtest/format.js";
import { playtest } from "../../src/playtest/playtest.js";
import { formatSound, generateSound, measureSounds, sound } from "../../src/sound/sound.js";
import { FIXTURES } from "../helpers.js";

/** Needs a real Godot 4.7 binary in $GODOT; the Ogg render also needs a screen (a display, or xvfb-run) and ffmpeg. */
const GODOT = process.env["GODOT"];
const SCREEN = process.platform !== "linux" || Boolean(process.env["DISPLAY"]) || spawnSync("which", ["xvfb-run"]).status === 0;
const FFMPEG = spawnSync("ffmpeg", ["-version"]).status === 0;

const copy = (name: string) => {
  const root = mkdtempSync(join(tmpdir(), `godotwright-${name}-`));
  cpSync(join(FIXTURES, name), root, { recursive: true });
  return root;
};

describe.skipIf(!GODOT)("godot_feel in Godot", () => {
  it("measures the fixture's controller exactly: coyote 6, buffer 4, apex time 0.3 s, gravity ratio 1.8", { timeout: 600_000 }, async () => {
    const root = copy("feel-platformer");
    const r = await feel(root, { godot: GODOT, tile: 16 });
    console.log(formatFeel(r));
    const v = Object.fromEntries(r.metrics.map((m) => [m.name, m.value]));
    expect(r.diagnostics).toEqual([]);
    expect(v["coyote_frames"]).toBe(6);
    expect(v["buffer_frames"]).toBe(4);
    expect(v["time_to_apex"]).toBe(0.3);
    expect(v["gravity_ratio"]).toBe(1.8);
    expect(v["top_speed"]).toBe(150);
    expect(v["latency_frames"]).toBe(0);
    expect(v["apex"]).toBeCloseTo(57.07, 1);
    expect(v["jump_cut_ratio"]).toBeLessThan(0.5);
    expect(r.unmeasured.filter((u) => u.probe !== "hitstop")).toEqual([]);
    expect(r.curves && existsSync(r.curves)).toBe(true);
    // The arena is gone again.
    expect(existsSync(join(root, ".godot/godotwright/feel/arena.tscn"))).toBe(false);
  });

  it("saves the jump as a scenario that passes", { timeout: 600_000 }, async () => {
    const root = copy("feel-platformer");
    const r = await feel(root, { godot: GODOT, probes: ["jump"], save: "jump" });
    expect(r.saved).toMatchObject({ ok: true });
    expect(existsSync(join(root, ".godotwright/scenarios/jump.json"))).toBe(true);
  });
});

describe.skipIf(!GODOT)("godot_playtest in Godot", () => {
  it("finishes the maze and finds the sealed secret unreachable", { timeout: 600_000 }, async () => {
    const root = copy("playtest-maze");
    const r = await playtest(root, { godot: GODOT, scene: "res://maze.tscn" });
    console.log(formatPlaytest(r));
    expect(r.verdict).toBe("completable");
    expect(r.framesToGoal).toBeGreaterThan(60);
    expect(r.stuck).toEqual([]);
    const secret = await playtest(root, { godot: GODOT, scene: "res://maze.tscn", goals: ["reach:Secret"] });
    console.log(formatPlaytest(secret));
    expect(secret.completable).toBe(false);
    expect(secret.unreachable[0]?.what).toMatch(/Secret/);
    expect(secret.map).toContain("G");
  });

  it("says a goal on top of a wall too high to jump is not completable", { timeout: 600_000 }, async () => {
    const r = await playtest(copy("playtest-maze"), { godot: GODOT, scene: "res://wall.tscn" });
    console.log(formatPlaytest(r));
    expect(r.verdict).toBe("not completable");
    expect(r.unreachable[0]?.nearestReachable).toBeDefined();
  });

  it("finishes a level with a pit and reports the pit as a soft lock", { timeout: 600_000 }, async () => {
    const r = await playtest(copy("playtest-maze"), { godot: GODOT, scene: "res://pit.tscn" });
    console.log(formatPlaytest(r));
    expect(r.verdict).toBe("completable");
    expect(r.softlocks).toHaveLength(1);
    expect(r.softlocks[0]!.cells).toBe(3);
  });

  it("replays the recorded run to the goal and saves it as a scenario", { timeout: 600_000 }, async () => {
    const root = copy("playtest-maze");
    const run = await playtest(root, { godot: GODOT, scene: "res://maze.tscn" });
    const again = await playtest(root, { godot: GODOT, scene: "res://maze.tscn", op: "replay", input: run.recorded! });
    console.log(formatPlaytest(again));
    expect(again.goals.every((g) => g.reached)).toBe(true);
    const saved = await playtest(root, { godot: GODOT, scene: "res://maze.tscn", save: "maze" });
    expect(saved.saved).toMatchObject({ ok: true });
  });
});

describe.skipIf(!GODOT)("godot_sound in Godot", () => {
  it("generates and wires a jump sound that Godot imports and loads without errors", { timeout: 600_000 }, async () => {
    const root = copy("feel-platformer");
    generateSound(root, { preset: "jump", seed: 1, write: true });
    await sound(root, { op: "wire", write: true, wire: { scene: "res://player.tscn", name: "JumpSound", stream: "res://audio/sfx/jump_1.wav", function: "_physics_process", after: 'is_action_just_pressed("jump")' } });
    expect(readFileSync(join(root, "player.gd"), "utf8")).toContain("$JumpSound.play()");
    const check = await checkProject(root, { godot: GODOT, instantiate: true });
    expect(check.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    // The controller feels the same with the sound on it.
    const r = await feel(root, { godot: GODOT, probes: ["jump"] });
    expect(r.metrics.find((m) => m.name === "time_to_apex")?.value).toBe(0.3);
  });

  it.skipIf(!SCREEN || !FFMPEG)("renders an Ogg file with Godot to measure its loudness", { timeout: 600_000 }, async () => {
    const root = copy("sfx-silent");
    const made = spawnSync("ffmpeg", ["-y", "-loglevel", "error", "-i", join(root, "shoot.wav"), "-c:a", "libvorbis", join(root, "shoot.ogg")]);
    expect(made.status).toBe(0);
    const m = await measureSounds(root, { files: ["res://shoot.ogg"], render: true, godot: GODOT });
    console.log(formatSound({ op: "measure", measure: m }));
    expect(m.sounds[0]).toMatchObject({ format: "ogg", rendered: true });
    expect(m.sounds[0]!.loudness!.integrated).toBeGreaterThan(-40);
  });
});
