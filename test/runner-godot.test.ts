import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { captureScript } from "../src/capture/capture.js";
import { checkerSource } from "../src/check/checker-script.js";
import { fitRunners, isAtLeast } from "../src/check/runner-file.js";
import { IGNORE_WARNINGS } from "../src/check/script-warnings.js";
import { SHADER_COMPILE_SCRIPT } from "../src/check/shader-compile.js";
import { commonScript } from "../src/common/scripts.js";
import { lookScript } from "../src/look/look.js";
import { actionSteps, netDriver } from "../src/netplay/driver.js";
import { callDriver, parseCall } from "../src/play/calls.js";
import { parseTimeline, playScript } from "../src/play/play.js";
import { surveyDriver } from "../src/playtest/pilot.js";
import { reviewProject } from "../src/review/review.js";
import { screenshotScript } from "../src/screenshot/screenshot.js";
import { sessionScript } from "../src/session/script.js";
import { shaderRunnerSource } from "../src/shaders/runner.js";
import { probeScript } from "../src/world/probe.js";
import { makeProject } from "./helpers.js";

/** The oldest Godot the scripts are written for; test/integration runs them in it. */
const OLDEST = "4.3";
const MAIN = "res://main.tscn";
const steps = parseTimeline("1 hold right 5; 3 click Menu/Start; 4 press Key:Space");

const live = (name: string) => readFileSync(new URL(`../data/live/addons/godotwright_live/${name}`, import.meta.url), "utf8");

const RUNNERS: Record<string, string> = {
  "play.gd": playScript(MAIN, steps, ["Hero.position"], 60, 10, { until: "Hero.position.x > 5", signals: ["Hero.jumped"], perfFrom: 3, captures: [{ frame: 3, out: "/tmp/a.png" }], trace: true, screen: { width: 640, height: 360 }, actionEvents: true }),
  "cycles.gd": playScript(MAIN, [], [], 60, 10, { cycles: { count: 3, frames: 20 }, rngSeed: 1 }),
  "monkey.gd": playScript(MAIN, [], [], 60, 10, { monkey: { seed: 1, actions: ["jump"] }, probe: { node: "Hero" }, gpu: true }),
  "saves.gd": playScript(MAIN, [], [], 60, 10, { driver: callDriver([parseCall("Saver.save()", 3)], ["State.coins"], [{ frame: 4, name: "saved" }]) }),
  "netplay.gd": playScript(MAIN, [], [], 60, 10, { driver: netDriver({ name: "client1", steps: actionSteps("Net.join({port})", 40, 1234) }, 1235, 300, ["State.coins"]) }),
  "session.gd": sessionScript(),
  "world.gd": probeScript({ scene: MAIN, frames: 10, json: "/tmp/a.json", data: "/tmp/a.bin", maxInstances: 10, maxTriangles: 10 }),
  "screenshot.gd": screenshotScript({ scene: MAIN, views: [], frames: 3, out: "/tmp/a", width: 64, height: 64 }),
  "look-run.gd": lookScript({ scene: MAIN, frames: 3, options: {} }),
  "capture.gd": captureScript({ scene: MAIN, frames: 3, events: {} }),
  "shaders.gd": shaderRunnerSource({ files: [], exclude: [], render: true, fog: false, frames: 2 }),
  "compile.gd": SHADER_COMPILE_SCRIPT,
  "check.gd": checkerSource({ instantiate: true, exclude: [] }),
  "game_ops.gd": commonScript("game_ops.gd"),
  "look.gd": commonScript("look.gd"),
  "survey.gd": playScript(MAIN, [], [], 60, 10, { driver: surveyDriver({ goals: [] }) }),
  "live.gd": live("live.gd"),
  "boot.gd": live("boot.gd"),
  "plugin.gd": live("plugin.gd"),
};

/** A program that answers --version as that Godot does. */
function godotOf(version: string): string {
  const bin = join(mkdtempSync(join(tmpdir(), "gw-godot-")), "godot");
  writeFileSync(bin, `#!/bin/sh\necho ${version}.stable.official.abc\n`, { mode: 0o755 });
  return bin;
}

describe.skipIf(process.platform === "win32")("runner scripts in an older Godot", () => {
  // Only godot_leaks needs it, and playScene refuses that before Godot 4.5.
  const LEAKS = /^res:\/\/cycles\.gd:\d+ Method "get_orphan_node_ids\(\)"/;

  it("use nothing newer than Godot 4.3, by Godotwright's own review", async () => {
    const root = makeProject({ "project.godot": `config_version=5\n\n[application]\n\nconfig/features=PackedStringArray("${OLDEST}")\n`, ...RUNNERS });
    await fitRunners(godotOf(OLDEST), ...readdirSync(root).filter((f) => f.endsWith(".gd")).map((f) => join(root, f)));
    const found = reviewProject(root).findings.filter((f) => /^api\/(needs-newer|unknown)/.test(f.rule) || f.rule === "api/argument-count");
    expect(found.map((f) => `${f.file}:${f.line} ${f.message}`).filter((l) => !LEAKS.test(l))).toEqual([]);
  });

  it("lose the warning switch before 4.4 only, on the same line", async () => {
    const root = makeProject({ "a.gd": RUNNERS["check.gd"]! });
    const file = join(root, "a.gd");
    await fitRunners(godotOf("4.8"), file);
    await fitRunners(join(root, "no-godot"), file);
    expect(readFileSync(file, "utf8")).toBe(RUNNERS["check.gd"]);
    await fitRunners(godotOf("4.3"), file);
    const text = readFileSync(file, "utf8");
    expect(text).not.toContain("@warning_ignore_start");
    expect(text.split("\n")).toHaveLength(RUNNERS["check.gd"]!.split("\n").length);
    expect(["4.0", "4.3.stable", "4.4.1.stable", "4.10", "5.0"].map((v) => isAtLeast(v, 4))).toEqual([false, false, true, true, true]);
    // The live link lives in res://addons, where Godot leaves the warnings out itself.
    for (const [name, script] of Object.entries(RUNNERS)) if (!/^(live|boot|plugin)\.gd$/.test(name)) expect(script.includes(IGNORE_WARNINGS), name).toBe(true);
  });
});
