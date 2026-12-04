import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { formatLook, look } from "../../src/look/look.js";
import { decodePng } from "../../src/screenshot/png.js";
import { startSession, stopSession } from "../../src/session/session.js";
import { FIXTURES } from "../helpers.js";

/** Needs a real Godot 4.7 binary in $GODOT and a screen (a display, or xvfb-run). CI provides both. */
const GODOT = process.env["GODOT"];
const SCREEN = process.platform !== "linux" || Boolean(process.env["DISPLAY"]) || spawnSync("which", ["xvfb-run"]).status === 0;

describe.skipIf(!GODOT || !SCREEN)("godot_look in Godot (Compatibility)", () => {
  const root = mkdtempSync(join(tmpdir(), "godotwright-look-"));
  cpSync(join(FIXTURES, "look"), root, { recursive: true });
  afterAll(() => stopSession(root));

  it("sees the floating crate, the tiny tree and the gem behind the wall", { timeout: 300_000 }, async () => {
    const r = await look(root, { godot: GODOT, expect: ["Crate not floating", "Box grounded", "Gem hidden <= 50%", "frame not dark", "score >= 10"] });
    console.log(formatLook(r));
    const node = (name: string) => r.nodes.find((n) => n.name === name)!;
    expect(r.renderer).toBe("gl_compatibility");
    expect(node("Crate").below).toMatchObject({ node: "Floor" });
    expect(node("Crate").below!.gap).toBeCloseTo(0.7, 2);
    expect(r.verdicts.some((v) => v.rule === "look/floating" && v.node === "Crate")).toBe(true);
    expect(r.verdicts.some((v) => v.rule === "look/scale" && v.node === "Tree" && v.severity === "error")).toBe(true);
    expect(node("Gem").hidden).toBeGreaterThan(0.9);
    expect(node("Gem").hiddenBy).toBe("Wall");
    expect(r.verdicts.some((v) => v.rule === "look/hidden" && v.node === "Gem")).toBe(true);
    expect(node("Box").below!.gap).toBeLessThan(0.05);
    expect(node("Box").shadowDelta).toBeGreaterThan(0.02);
    expect(r.verdicts.some((v) => v.node === "Box")).toBe(false);
    expect(r.claims.map((c) => c.ok)).toEqual([false, true, false, true, true]);
    // Coverage: the ID pass agrees with the beauty frame. The floor fills the lower part of the frame.
    expect(node("Floor").visible).toBeGreaterThan(30);
    const annotated = decodePng(readFileSync(r.files.annotated!));
    expect([annotated.width, annotated.height]).toEqual([640, 360]);
  });

  it("calls a dark environment dark, and works in a session that draws", { timeout: 300_000 }, async () => {
    const scene = join(root, "main.tscn");
    writeFileSync(scene, readFileSync(scene, "utf8").replace("background_color = Color(0.45, 0.55, 0.75, 1)", "background_color = Color(0.02, 0.02, 0.03, 1)").replace("ambient_light_energy = 0.6", "ambient_light_energy = 0.02").replace("light_energy = 0.8", "light_energy = 0.03"));
    await startSession(root, { godot: GODOT, render: true });
    const r = await look(root, { target: "session", expect: ["frame not dark"] });
    console.log(formatLook(r));
    expect(r.verdicts.some((v) => v.rule === "look/exposure" && /dark/.test(v.message))).toBe(true);
    expect(r.claims[0]!.ok).toBe(false);
    expect(existsSync(r.files.beauty)).toBe(true);
  });
});
