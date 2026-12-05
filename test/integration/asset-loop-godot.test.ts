import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { copyFileSync, cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chooseArchetype } from "../../src/archetype/check.js";
import { LIVE_ADDON, installAddon } from "../../src/editor/install.js";
import { runHookAsync, type HookInput } from "../../src/hooks/agent-hooks.js";
import { undoJournal } from "../../src/journal/journal.js";
import { findLiveGames } from "../../src/live/discovery.js";
import { checkAsset, fixAsset, formatAssetFix } from "../../src/model/asset.js";
import { screen } from "../../src/screenshot/screenshot.js";
import { FIXTURES, makeProject } from "../helpers.js";
import { box, writeGlb } from "../model-helpers.js";

/** Needs a real Godot 4.7 binary in $GODOT; the loop also needs a screen (a display, or xvfb-run). CI provides both. */
const GODOT = process.env["GODOT"];
const SCREEN = (() => {
  const s = screen();
  return "error" in s ? undefined : s;
})();

const PROJECT = 'config_version=5\n[application]\nconfig/name="Asset"\nconfig/features=PackedStringArray("4.7")\n';

function imported(glb: string): { root: string; full: string } {
  const root = makeProject({ "project.godot": PROJECT });
  const full = join(root, "model.glb");
  copyFileSync(glb, full);
  execFileSync(GODOT!, ["--headless", "--path", root, "--import"], { stdio: "ignore", timeout: 120_000 });
  return { root, full };
}

describe.skipIf(!GODOT)("godot_asset with Godot 4.7", () => {
  it("fixes a centimetre export in the .import, Godot keeps it, and undo takes it back", { timeout: 240_000 }, async () => {
    const { root, full } = imported(writeGlb({ meshes: [box(180, 150, 420)], nodes: [{ name: "Body", mesh: 0 }] }));
    const car = chooseArchetype("car").archetype;
    const before = readFileSync(`${full}.import`, "utf8");
    expect(checkAsset(root, full, { archetype: car }).findings.map((f) => f.rule)).toContain("asset/scale");
    const r = await fixAsset(root, full, { archetype: car, write: true, godot: GODOT! });
    console.log(formatAssetFix(r));
    expect(r.reimport?.status).toBe("changed");
    expect(readFileSync(`${full}.import`, "utf8")).toMatch(/nodes\/root_scale=0\.01/);
    expect(checkAsset(root, full, { archetype: car }).findings.map((f) => f.rule)).not.toContain("asset/scale");
    undoJournal(root);
    expect(readFileSync(`${full}.import`, "utf8")).toBe(before);
  });

  it("moves the origin in the glTF, and Godot imports the rewritten file without errors", { timeout: 240_000 }, async () => {
    const { root, full } = imported(writeGlb({ meshes: [box(2, 1, 2)], nodes: [{ name: "Crate", mesh: 0, translation: [4, 1.5, -3] }] }));
    const r = await fixAsset(root, full, { rules: ["asset/pivot"], write: true, godot: GODOT! });
    console.log(formatAssetFix(r));
    expect(r.pivot?.offset).toEqual([-4, -1.5, 3]);
    expect(r.reimport?.status).toBe("changed");
    expect(r.reimport?.errors).toEqual([]);
    expect(checkAsset(root, full).findings.map((f) => f.rule)).not.toContain("asset/pivot");
  });

  it("turns LOD generation and collision on, and Godot keeps both", { timeout: 240_000 }, async () => {
    const b = box(1, 1, 1);
    const indices: number[] = [];
    for (let i = 0; i < 200; i++) indices.push(...b.indices);
    const { root, full } = imported(writeGlb({ meshes: [{ ...b, indices }], nodes: [{ name: "Rock", mesh: 0 }] }));
    writeFileSync(`${full}.import`, readFileSync(`${full}.import`, "utf8").replace("meshes/generate_lods=true", "meshes/generate_lods=false"));
    const r = await fixAsset(root, full, { lodTriangles: 1000, rules: ["asset/no-lod", "asset/no-collision"], write: true, godot: GODOT! });
    console.log(formatAssetFix(r));
    expect(r.fixed.map((f) => f.rule).sort()).toEqual(["asset/no-collision", "asset/no-lod"]);
    expect(["changed", "same"]).toContain(r.reimport?.status);
    const text = readFileSync(`${full}.import`, "utf8");
    expect(text).toMatch(/meshes\/generate_lods=true/);
    expect(text).toMatch(/"generate\/physics": true/);
  });
});

describe.skipIf(!GODOT || !SCREEN)("the auto-loop with a game running the live link (Compatibility)", () => {
  const root = mkdtempSync(join(tmpdir(), "godotwright-loop-"));
  const stateDir = mkdtempSync(join(tmpdir(), "godotwright-loop-state-"));
  let game: ChildProcess | undefined;

  beforeAll(async () => {
    cpSync(join(FIXTURES, "live-loop"), root, { recursive: true });
    installAddon(root, { enable: true }, LIVE_ADDON);
    execFileSync(GODOT!, ["--headless", "--path", root, "--import"], { stdio: "ignore", timeout: 120_000 });
    const args = ["--path", root, "--rendering-method", "gl_compatibility", "--rendering-driver", "opengl3", "--audio-driver", "Dummy", "--", "--godotwright-live"];
    const s = SCREEN!;
    game = s.command ? spawn(s.command, [...s.prefix, GODOT!, ...args], { stdio: "ignore", detached: true }) : spawn(GODOT!, args, { stdio: "ignore", detached: true });
    const until = Date.now() + 60_000;
    while (Date.now() < until && !findLiveGames(root).games.length) await new Promise((r) => setTimeout(r, 250));
    // A few frames, so the ring buffer holds a second of them.
    await new Promise((r) => setTimeout(r, 1500));
  }, 180_000);

  afterAll(() => {
    if (game?.pid) {
      try {
        process.kill(-game.pid, "SIGKILL");
      } catch {
        game.kill("SIGKILL");
      }
    }
  });

  const input: HookInput = { session_id: "loop", cwd: root, tool_name: "Edit", tool_input: { file_path: join(root, "box.gd") } };
  // A machine in CI is slow with a software GPU: a wider budget than the 3 s of the real hook.
  const context = { stateDir, env: {}, loop: { budgetMs: 15_000 } };

  it("edits a script's colour: the post-edit hook names the pixels that changed, in the box", { timeout: 120_000 }, async () => {
    expect(findLiveGames(root).games).toHaveLength(1);
    expect(await runHookAsync("pre-edit", input, context)).toBeUndefined();
    writeFileSync(join(root, "box.gd"), readFileSync(join(root, "box.gd"), "utf8").replace("Color(1, 0, 0)", "Color(0, 0, 1)"));
    const out = await runHookAsync("post-edit", input, context);
    const text = out?.hookSpecificOutput?.additionalContext ?? out?.reason ?? "";
    console.log(text);
    expect(out?.decision).toBeUndefined();
    const m = /of pixels changed in \((\d+),(\d+)\)-\((\d+),(\d+)\)/.exec(text);
    expect(m).not.toBeNull();
    const [x0, y0, x1, y1] = m!.slice(1).map(Number);
    expect(Math.abs(x0! - 40)).toBeLessThanOrEqual(4);
    expect(Math.abs(y0! - 30)).toBeLessThanOrEqual(4);
    expect(Math.abs(x1! - 140)).toBeLessThanOrEqual(4);
    expect(Math.abs(y1! - 90)).toBeLessThanOrEqual(4);
  });

  it("blocks when the edit makes the running game print errors", { timeout: 120_000 }, async () => {
    await runHookAsync("pre-edit", input, context);
    writeFileSync(join(root, "box.gd"), 'extends ColorRect\n## Reads a key that is not there, every frame.\n\n\nfunc _process(_delta: float) -> void:\n\tvar table := {"a": 1}\n\tvar key := "mis" + "sing"\n\tcolor.r = float(table[key])\n');
    const out = await runHookAsync("post-edit", input, context);
    console.log(out?.reason ?? out?.hookSpecificOutput?.additionalContext);
    expect(out?.decision).toBe("block");
    expect(out?.reason).toMatch(/new errors? in the running game/);
  });

  it("is silent with the loop turned off", { timeout: 60_000 }, async () => {
    const off = { ...context, env: { GODOTWRIGHT_LIVE: "0" } };
    await runHookAsync("pre-edit", input, off);
    writeFileSync(join(root, "box.gd"), 'extends ColorRect\n\n\nfunc _process(_delta: float) -> void:\n\tcolor = Color(0, 1, 0)\n');
    expect(await runHookAsync("post-edit", input, off)).toBeUndefined();
  });
});
