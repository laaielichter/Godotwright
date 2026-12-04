import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { explore, loadRepros, replayRepros } from "../../src/explore/explore.js";
import { formatExplore, formatReplay } from "../../src/explore/format.js";
import { formatPlay, playScene } from "../../src/play/play.js";
import { FIXTURES, removeTempFolders, tempFolder } from "../helpers.js";

/** Needs a real Godot 4.7 binary in $GODOT. CI provides one. */
const GODOT = process.env["GODOT"];

function copy(): string {
  const root = tempFolder("godotwright-explore-");
  cpSync(join(FIXTURES, "explore"), root, { recursive: true });
  return root;
}

const PROJECT = `config_version=5

[application]

config/name="Explore cases"
run/main_scene="res://main.tscn"
config/features=PackedStringArray("4.7")

[input]

boom={
"deadzone": 0.2,
"events": []
}
`;

/** A one-scene project whose root script is `script`, with an optional button named Quit. */
function project(script: string, button = false): string {
  const root = tempFolder("godotwright-explore-");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "project.godot"), PROJECT);
  writeFileSync(join(root, ".gitignore"), ".godot/\n");
  writeFileSync(join(root, "main.gd"), script);
  writeFileSync(
    join(root, "main.tscn"),
    `[gd_scene load_steps=2 format=3]\n\n[ext_resource type="Script" path="res://main.gd" id="1"]\n\n[node name="Main" type="Control"]\nlayout_mode = 3\nanchors_preset = 15\nanchor_right = 1.0\nanchor_bottom = 1.0\nscript = ExtResource("1")\n${
      button ? `\n[node name="Quit" type="Button" parent="."]\nlayout_mode = 0\noffset_left = 40.0\noffset_top = 40.0\noffset_right = 240.0\noffset_bottom = 80.0\ntext = "Quit"\n\n[connection signal="pressed" from="Quit" to="." method="_on_quit_pressed"]\n` : ""
    }`,
  );
  return root;
}

describe.skipIf(!GODOT)("godotwright explore in Godot", () => {
  afterAll(removeTempFolders);

  it("a click step presses the button under it, through a scene change, and says when there is nothing to click", { timeout: 300_000 }, async () => {
    const root = copy();
    const report = await playScene(root, { godot: GODOT, input: "5 click Start; 20 tap dash; 40 click Nope", watch: ["Hero.dashes"], frames: 50, every: 10, trace: true });
    console.log(formatPlay(report));
    expect(report.finished).toBe(true);
    expect(formatPlay(report)).toContain("input: 5 click Start, 20 press dash");
    expect(report.scenes).toEqual([{ frame: 0, scene: "res://menu.tscn" }, { frame: 7, scene: "res://level.tscn" }]);
    expect(report.samples.find((s) => s.frame === 0)?.values["Hero.dashes"]).toBe("<no node>");
    expect(report.samples.at(-1)?.values["Hero.dashes"]).toBe("1");
    expect(report.warnings.join("\n")).toContain("frame 40: nothing to click at Nope");
    expect(report.errorFrames).toEqual([]);
  });

  it("finds the second-dash error and the fall off the floor, shrinks each to the smallest input, and repeats", { timeout: 600_000 }, async () => {
    const root = copy();
    const options = { godot: GODOT, seeds: 2, frames: 400, always: ["Hero.position.y < 1000"], maxRuns: 150 };
    const report = await explore(root, { ...options, save: true });
    console.log(formatExplore(report));
    expect(report.ok).toBe(false);
    expect(report.inputs).toEqual(["left", "right", "jump", "dash"]);
    expect(report.coverage.scenes).toEqual(["res://menu.tscn", "res://level.tscn"]);
    expect(report.coverage.buttons).toContain("/root/Menu/Start");

    const error = report.findings.find((f) => f.kind === "error")!;
    expect(error).toMatchObject({ file: "res://hero.gd", line: 28, scene: "res://level.tscn" });
    expect(error.message).toContain("queue_free");
    expect(error.stack?.[0]).toMatchObject({ file: "res://hero.gd", line: 28 });
    expect(error.repro).toMatchObject({ played: true, reproduced: true, minimal: true, steps: 3 });
    // Start, then two taps of dash: nothing else is needed.
    expect(error.repro.input).toMatch(/^\d+ click \/root\/Menu\/Start; \d+ tap dash; \d+ tap dash$/);
    expect(error.repro.stepsBefore).toBeGreaterThan(3);
    expect(error.saved).toBe(".godotwright/explore/error-hero-gd-28.json");

    const claim = report.findings.find((f) => f.kind === "claim")!;
    expect(claim.message).toContain("Hero.position.y < 1000 broke");
    expect(claim.repro.reproduced).toBe(true);
    expect(claim.repro.input).toContain("click /root/Menu/Start");
    expect(claim.repro.steps).toBeLessThan(claim.repro.stepsBefore);

    // The same seeds: the same runs and the same failures on the same frames.
    const again = await explore(root, { ...options, import: false, shrink: false });
    expect(again.runs).toEqual(report.runs);
    expect(again.findings.map((f) => [f.key, f.frame, f.seeds])).toEqual(report.findings.map((f) => [f.key, f.frame, f.seeds]));

    // The kept repros fail until the game is fixed, and run clean after.
    expect(loadRepros(root).repros.map((r) => r.name)).toEqual(["claim-hero-position-y-1000", "error-hero-gd-28"]);
    const before = await replayRepros(root, { godot: GODOT, import: false });
    console.log(formatReplay(before));
    expect(before.map((r) => r.ok)).toEqual([false, false]);
    const hero = join(root, "hero.gd");
    writeFileSync(
      hero,
      readFileSync(hero, "utf8")
        .replace("\ttrail.queue_free()", "\tif trail != null:\n\t\ttrail.queue_free()")
        .replace("\tmove_and_slide()", "\tmove_and_slide()\n\tposition.x = clampf(position.x, 870.0, 1130.0)"),
    );
    const after = await replayRepros(root, { godot: GODOT, import: false });
    console.log(formatReplay(after));
    expect(after.map((r) => r.ok)).toEqual([true, true]);
    expect((await explore(root, { ...options, import: false })).ok).toBe(true);

    // One timeline, without a kept file.
    const one = await replayRepros(root, { godot: GODOT, import: false, input: "5 click /root/Menu/Start; 20 tap dash; 30 tap dash", frames: 40 });
    expect(one[0]).toMatchObject({ name: "input", ok: true, frames: 40 });
  });

  it("leaves a button alone once it quit the game, and calls that no failure", { timeout: 300_000 }, async () => {
    const root = project("extends Control\n\n\nfunc _on_quit_pressed() -> void:\n\tget_tree().quit()\n", true);
    const report = await explore(root, { godot: GODOT, seeds: 2, frames: 120 });
    console.log(formatExplore(report));
    expect(report.avoided).toEqual(["/root/Main/Quit"]);
    expect(report.ok).toBe(true);
    expect(report.runs.every((r) => r.quitFrame === undefined)).toBe(true);
    expect(formatExplore(report)).toContain("left alone after it quit the game: /root/Main/Quit");
  });

  it("reports a crash and a hang with the frame, and an action sent as an event reaches _unhandled_input", { timeout: 600_000 }, async () => {
    const crash = project('extends Control\n\n\nfunc _unhandled_input(event: InputEvent) -> void:\n\tif event.is_action_pressed("boom"):\n\t\tOS.crash("boom")\n');
    const crashed = await explore(crash, { godot: GODOT, seeds: 1, frames: 200, maxRuns: 12 });
    console.log(formatExplore(crashed));
    // OS.crash() prints its message as an error first; the crash itself is the second finding.
    const found = crashed.findings.find((f) => f.kind === "crash")!;
    expect(found.key).toBe("crash");
    expect(found.message).toMatch(/Godot stopped during frame \d+ \(.+\) without the game calling quit\(\)/);
    expect(found.repro).toMatchObject({ reproduced: true, steps: 1 });
    expect(found.repro.input).toMatch(/^\d+ (tap|press|hold) boom/);

    const hang = project('extends Control\n\n\nfunc _process(_delta: float) -> void:\n\tif Input.is_action_pressed("boom"):\n\t\twhile true:\n\t\t\tpass\n');
    const hung = await explore(hang, { godot: GODOT, seeds: 1, frames: 200, timeoutMs: 8000 });
    console.log(formatExplore(hung));
    expect(hung.findings[0]).toMatchObject({ kind: "hang", key: "hang" });
    expect(hung.findings[0]!.repro).toMatchObject({ played: true, reproduced: true, minimal: false });
    expect(existsSync(join(hang, ".godotwright"))).toBe(false);
  });
});
