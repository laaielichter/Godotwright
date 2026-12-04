import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { capture, formatCapture } from "../../src/capture/capture.js";
import { FIXTURES } from "../helpers.js";

/** Needs a real Godot 4.7 binary in $GODOT and a screen (a display, or xvfb-run). CI provides both. */
const GODOT = process.env["GODOT"];
const SCREEN = process.platform !== "linux" || Boolean(process.env["DISPLAY"]) || spawnSync("which", ["xvfb-run"]).status === 0;

describe.skipIf(!GODOT || !SCREEN)("godot_capture with Movie Maker", () => {
  it("records frames and sound, finds the flash as a pop, and makes a sheet", { timeout: 300_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), "godotwright-capture-"));
    cpSync(join(FIXTURES, "capture"), root, { recursive: true });
    const r = await capture(root, { godot: GODOT, fps: 10, seconds: 1, input: "5 press flash; 7 release flash", width: 320, height: 180, video: false });
    console.log(formatCapture(r));
    expect(r.frames).toBeGreaterThanOrEqual(10);
    expect(r.still).toBe(false);
    expect(r.pops.map((p) => p.frame)).toEqual([5, 7]);
    expect(existsSync(r.sheet!)).toBe(true);
    expect(r.wav && existsSync(r.wav)).toBe(true);
    expect(r.audio?.silent).toBe(false);
    expect(r.mp4).toBeUndefined();
    // With ffmpeg there is an mp4 with the sound; without it, the command to make one.
    const video = await capture(root, { godot: GODOT, fps: 10, seconds: 0.5, width: 320, height: 180 });
    if (spawnSync("ffmpeg", ["-version"]).status === 0) expect(video.mp4 && existsSync(video.mp4)).toBe(true);
    else expect(video.command).toMatch(/^ffmpeg .*libx264/);
  });
});
