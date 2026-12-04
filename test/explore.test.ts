import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parseExpectation } from "../src/ci/scenario.js";
import { EXPLORE_DIR, explore, failuresOf, gesturesOf, loadRepros, replayRepros, reproName, shrinkList } from "../src/explore/explore.js";
import { formatExplore, formatReplay, formatRepros } from "../src/explore/format.js";
import { ExploreError, formatPlan, inputReads, planExplore } from "../src/explore/plan.js";
import { undoJournal } from "../src/journal/journal.js";
import { createServer } from "../src/mcp/server.js";
import { exploreListData, explorePlanData, schemas } from "../src/mcp/structured.js";
import { readOnlyRefusal } from "../src/mcp/toolsets.js";
import { PlayError, formatPlay, parseTimeline, playScene, playScript, timelineTarget, userDataEnv, type PlayOptions, type PlayReport } from "../src/play/play.js";
import { stepPayload } from "../src/session/session.js";
import { exploreCommand } from "../src/commands/explore.js";
import { FIXTURES, makeProject, runCli } from "./helpers.js";

const FIXTURE = join(FIXTURES, "explore");

const action = (name: string): string => `${name}={\n"deadzone": 0.2,\n"events": []\n}\n`;
const settings = (actions: string[], main = "res://main.tscn"): string => `config_version=5\n\n[application]\n\nrun/main_scene="${main}"\n\n[input]\n\n${actions.map(action).join("")}`;
const SCENE = '[gd_scene format=3]\n\n[node name="Main" type="Node2D"]\n';

const report = (extra: Partial<PlayReport> = {}): PlayReport => ({
  scene: "res://main.tscn",
  frames: 100,
  fps: 60,
  steps: [],
  watch: [],
  samples: [],
  diagnostics: [],
  output: "",
  warnings: [],
  finished: true,
  errorFrames: [],
  scenes: [{ frame: 0, scene: "res://main.tscn" }],
  lastFrame: 99,
  exit: { code: 0, timedOut: false },
  ...extra,
});

describe("explore plan (no Godot)", () => {
  it("presses what the scripts read, clicks the buttons, and leaves an action nothing names alone", () => {
    const plan = planExplore(FIXTURE);
    expect(plan.scene).toBe("res://menu.tscn");
    expect(plan.inputs).toEqual([
      { input: "left", why: "read at res://hero.gd:18" },
      { input: "right", why: "read at res://hero.gd:18" },
      { input: "jump", why: "read at res://hero.gd:16" },
      { input: "dash", why: "read at res://hero.gd:19" },
    ]);
    expect(plan.skipped).toEqual([{ action: "screenshot", why: "no script, scene or resource names it" }]);
    expect(plan.buttons).toEqual([
      { scene: "res://menu.tscn", path: "Start", type: "Button", text: "Start" },
      { scene: "res://menu.tscn", path: "Quit", type: "Button", text: "Quit" },
    ]);
    expect(plan.buttonsInProject).toBe(2);
    expect(plan.problems).toEqual([]);
    const text = formatPlan(plan);
    expect(text).toContain("presses 4 inputs:");
    expect(text).toContain("not pressed: screenshot (no script, scene or resource names it)");
  });

  it("checks an always claim against the scenes: a member that is not there is a problem, a node no scene has a note", () => {
    const plan = planExplore(FIXTURE, { always: ["Hero.position.y < 1000", "Hero.dashs >= 0", "Hero.is_on_floor() == true", "Enemy.health > 0", "Hero.dashes > 0 @ 5", "nonsense"] });
    expect(plan.always.map((c) => c.text)).toEqual(["Hero.position.y < 1000", "Hero.dashs >= 0", "Hero.is_on_floor() == true", "Enemy.health > 0"]);
    expect(plan.problems).toHaveLength(3);
    expect(plan.problems[0]).toBe('"Hero.dashs >= 0": Hero in res://level.tscn (CharacterBody2D, res://hero.gd) has no property or method dashs; did you mean DASH, dashes?');
    expect(plan.problems[1]).toContain('takes no "@ frame"');
    expect(plan.problems[2]).toContain('cannot read the expectation "nonsense"');
    expect(plan.notes.join("\n")).toContain('"Enemy.health > 0": no scene of the project has a node Enemy');
    // A claim that cannot hold stops the run before Godot starts.
    return expect(explore(FIXTURE, { always: ["Hero.dashs >= 0"], play: () => Promise.reject(new Error("must not run")) })).rejects.toThrow(/no property or method dashs/);
  });

  it("finds actions in get_axis, C#, scenes and names built in code; ignores comments; names what the Input Map lacks", () => {
    const root = makeProject({
      "project.godot": settings(["move_left", "move_right", "fire", "fire_p2", "menu", "unused", "talk"]),
      "main.tscn": SCENE,
      "hud.tscn": '[gd_scene format=3]\n\n[node name="Hud" type="Control"]\n\n[node name="B" type="Button" parent="."]\nshortcut_action = &"menu"\n',
      "player.gd": [
        "extends Node2D",
        "var suffix := \"_p2\"",
        "func _process(_d: float) -> void:",
        '\tvar x := Input.get_axis(&"move_left", "move_right")',
        '\tif Input.is_action_just_pressed("fire" + suffix):',
        "\t\tpass",
        '\t# if Input.is_action_pressed("unused"): old code',
        '\tif Input.is_action_pressed("ghost"):',
        "\t\tpass",
        "\tif Input.is_key_pressed(KEY_F1) or Input.is_physical_key_pressed(KEY_SPACE):",
        "\t\tpass",
        '\tif Input.is_action_pressed("ui_accept"):',
        "\t\tpass",
        "",
      ].join("\n"),
      "Npc.cs": 'public partial class Npc : Node {\n  public override void _Process(double d) {\n    if (Input.IsActionJustPressed("talk")) {} // Input.IsActionPressed("unused")\n  }\n}\n',
      "addons/x/plugin.gd": 'extends Node\nfunc f() -> void:\n\tInput.is_action_pressed("unused")\n',
    });
    const reads = inputReads(root);
    expect([...reads.actions.keys()].sort()).toEqual(["ghost", "move_left", "move_right", "talk", "ui_accept"]);
    const plan = planExplore(root);
    expect(plan.inputs.map((i) => i.input)).toEqual(["move_left", "move_right", "fire", "fire_p2", "menu", "talk", "ui_accept", "Key:F1", "Key:Space"]);
    expect(plan.inputs.find((i) => i.input === "fire_p2")?.why).toBe('built in code from "fire" at res://player.gd:5');
    expect(plan.inputs.find((i) => i.input === "menu")?.why).toBe("named at res://hud.tscn:6");
    expect(plan.inputs.find((i) => i.input === "talk")?.why).toBe("read at res://Npc.cs:3");
    expect(plan.skipped).toEqual([{ action: "unused", why: "no script, scene or resource names it" }]);
    expect(plan.unmapped).toEqual([{ action: "ghost", file: "res://player.gd", line: 8 }]);
    expect(formatPlan(plan)).toContain('problem: res://player.gd:8 reads the action "ghost", which is not in the Input Map');
    expect(plan.buttonsInProject).toBe(1);
    expect(plan.buttons).toEqual([]);

    const chosen = planExplore(root, { actions: ["fire", "Key:Enter", "nope", "Key:Nokey", "menu"], exclude: ["menu"], clicks: false });
    expect(chosen.inputs).toEqual([{ input: "fire", why: "named in actions" }, { input: "Key:Enter", why: "named in actions" }]);
    expect(chosen.problems).toHaveLength(2);
    expect(chosen.problems[0]).toContain('"nope" is not an input action in project.godot');
    expect(chosen.problems[1]).toContain('"Nokey" is not a Godot key');
    expect(chosen.buttonsInProject).toBe(0);
    expect(planExplore(root, { exclude: ["fire", "Key:F1"] }).skipped.map((s) => s.action)).toEqual(["fire", "unused", "Key:F1"]);
  });

  it("tries every action when no file names one, and says when there is nothing to press", () => {
    const data = makeProject({ "project.godot": settings(["a", "b"]), "main.tscn": SCENE });
    expect(planExplore(data).inputs).toEqual([
      { input: "a", why: "in the Input Map (no file names an action)" },
      { input: "b", why: "in the Input Map (no file names an action)" },
    ]);
    const empty = makeProject({ "project.godot": settings([]), "main.tscn": SCENE });
    expect(planExplore(empty).notes[0]).toContain("nothing to press");
    expect(() => planExplore(makeProject({ "project.godot": "config_version=5\n" }))).toThrow(ExploreError);
    expect(() => planExplore(empty, { scene: "res://nope.tscn" })).toThrow(/does not exist/);
  });
});

describe("timelines with clicks", () => {
  it("reads a click step (a node name may hold spaces) as a press and a release on the next frame", () => {
    expect(parseTimeline("5 click HUD/Start Game; 9 tap jump")).toEqual([
      { frame: 5, down: true, input: "Click:HUD/Start Game" },
      { frame: 6, down: false, input: "Click:HUD/Start Game" },
      { frame: 9, down: true, input: "jump" },
      { frame: 10, down: false, input: "jump" },
    ]);
    expect(() => parseTimeline("5 clack X")).toThrow(/"<frame> click <NodePath>"/);
    expect(() => stepPayload({ frames: 10, input: "5 click Start" })).toThrow(PlayError);
    const text = formatPlay({ ...report(), steps: parseTimeline("5 click Start; 9 press jump") });
    expect(text).toContain("input: 5 click Start, 9 press jump");
  });

  it("writes the click, the monkey, the seed and the frame marks into the play script only when asked", () => {
    const plain = playScript("res://main.tscn", parseTimeline("3 tap jump"), [], 10, 5);
    expect(plain).toContain('Input.action_press("jump")');
    for (const part of ["_monkey(", "seed(", "GODOTWRIGHT_PLAY_F \"", "content_scale_size", "_finalize"]) expect(plain).not.toContain(part);

    const full = playScript("res://main.tscn", parseTimeline("3 tap jump; 4 click /root/Main/Go"), [], 10, 5, {
      monkey: { seed: 7, actions: ["jump", "Key:Space"], avoid: ["/root/Main/Quit"] },
      rngSeed: 7,
      trace: true,
      screen: { width: 800, height: 600 },
      actionEvents: true,
    });
    expect(full).toContain('_action("jump", true)');
    expect(full).toContain('_click("/root/Main/Go", true)');
    expect(full).toContain('_click("/root/Main/Go", false)');
    expect(full).toContain("const MONKEY_SEED := 7");
    expect(full).toContain('var MONKEY: Array = [["jump", Callable()], ["Key:Space", func(down: bool) -> void: _key(32, false, false, false, down)]]');
    expect(full).toContain('const MONKEY_AVOID: Array = ["/root/Main/Quit"]');
    expect(full).toContain("\tseed(7)\n");
    expect(full).toContain("root.content_scale_size = Vector2i(800, 600)");
    expect(full).toContain('printerr("GODOTWRIGHT_PLAY_F ", frame)');
    expect(full).toContain("func _finalize() -> void:");
  });

  it("groups a timeline into gestures with a short form", () => {
    const g = gesturesOf("0 press left; 1 release left; 5 click /root/M/Start; 9 press dash; 30 release dash; 40 press jump; 41 press jump");
    expect(g.map((x) => x.short)).toEqual(["0 tap left", "5 click /root/M/Start", "9 hold dash 21", "40 press jump"]);
    expect(g.map((x) => x.text).join("; ")).toBe("0 press left; 1 release left; 5 click /root/M/Start; 9 press dash; 30 release dash; 40 press jump");
    // The short form reads back to the same gestures.
    expect(gesturesOf(g.map((x) => x.short).join("; ")).map((x) => x.text)).toEqual(g.map((x) => x.text));
  });
});

describe("shrinkList (ddmin)", () => {
  it("finds the two items out of forty that are needed, and nothing when it fails by itself", async () => {
    const items = Array.from({ length: 40 }, (_, i) => i);
    let calls = 0;
    const out = await shrinkList(items, async (s) => (calls++, s.includes(7) && s.includes(31)));
    expect(out).toEqual({ items: [7, 31], minimal: true });
    expect(calls).toBeLessThan(80);
    expect(await shrinkList(items, async () => true)).toEqual({ items: [], minimal: true });
    expect(await shrinkList([1, 2, 3], async (s) => s.length === 3)).toEqual({ items: [1, 2, 3], minimal: true });
    expect(await shrinkList([], async () => false)).toEqual({ items: [], minimal: true });
  });

  it("stops when the budget ends and says the answer is not the smallest", async () => {
    const items = Array.from({ length: 40 }, (_, i) => i);
    let left = 10;
    const out = await shrinkList(items, async (s) => (left--, s.includes(7) && s.includes(31)), () => left > 0);
    expect(out.minimal).toBe(false);
    expect(out.items).toEqual(expect.arrayContaining([7, 31]));
    expect(out.items.length).toBeLessThan(40);
  });
});

describe("failuresOf", () => {
  const error = { severity: "error" as const, file: "res://a.gd", line: 4, message: "Invalid call on <Node#123456>", source: "script", stack: [{ function: "f", file: "res://a.gd", line: 4 }] };

  it("lists errors by first frame, skips allowed ones and warnings, and checks a claim only where the node exists", () => {
    const r = report({
      diagnostics: [error, { severity: "warning", message: "slow", source: "play" }, { severity: "error", message: "known: audio driver", source: "play" }],
      errorFrames: [{ frame: 42, file: "res://a.gd", line: 4, message: error.message }],
      samples: [
        { frame: 0, values: { "Hero.hp": "<no node>" } },
        { frame: 10, values: { "Hero.hp": "3" } },
        { frame: 20, values: { "Hero.hp": "-1" } },
        { frame: 30, values: { "Hero.hp": "-2" } },
      ],
    });
    const f = failuresOf(r, [parseExpectation("Hero.hp >= 0"), parseExpectation("Hero.hp < 100")], ["known:"]);
    expect(f.map((x) => [x.kind, x.frame, x.key])).toEqual([
      ["claim", 20, "claim|Hero.hp >= 0"],
      ["error", 42, "error|res://a.gd:4|Invalid call on <Node#>"],
    ]);
    expect(f[0]!.message).toBe("Hero.hp >= 0 broke: Hero.hp was -1");
    expect(f[1]!.stack).toHaveLength(1);
    expect(reproName(f[0]!)).toBe("claim-hero-hp-0-4733e3c1");
    expect(reproName(f[1]!)).toMatch(/^error-a-gd-4-[0-9a-f]{8}$/);
  });

  it("tells a crash, a hang and a game that quit by itself apart", () => {
    expect(failuresOf(report())).toEqual([]);
    expect(failuresOf(report({ finished: false, quitFrame: 30, lastFrame: 30 }))).toEqual([]);
    const crash = failuresOf(report({ finished: false, lastFrame: 12, exit: { code: null, signal: "SIGABRT", timedOut: false } }));
    expect(crash).toEqual([{ kind: "crash", key: "crash", frame: 12, message: "Godot stopped during frame 12 (signal SIGABRT) without the game calling quit()" }]);
    const hang = failuresOf(report({ finished: false, lastFrame: 55, exit: { code: null, signal: "SIGKILL", timedOut: true } }));
    expect(hang.map((h) => [h.kind, h.frame])).toEqual([["hang", 55]]);
    expect(reproName(hang[0]!)).toBe("hang");
  });
});

/**
 * A game for the tests, in place of Godot. Start must be clicked, then dash pressed twice: the second press is an error
 * at res://hero.gd:28. With the monkey, each seed "records" a long timeline that holds those steps among others.
 */
function fakeGame(log: PlayOptions[], extra: { quitOn?: string; neverAgain?: boolean } = {}) {
  const noise = (seed: number): string =>
    [`${seed} press left; ${seed + 1} release left`, "4 press jump; 30 release jump", "10 click /root/Menu/Start", "12 press right; 13 release right", "20 press dash; 33 release dash", "35 press jump; 36 release jump", "40 press left; 41 release left", "50 press dash; 70 release dash", "80 press right"].join("; ");
  return async (_root: string, options: PlayOptions = {}): Promise<PlayReport> => {
    log.push(options);
    const frames = options.frames ?? 120;
    if (options.monkey && extra.quitOn && !(options.monkey.avoid ?? []).includes(extra.quitOn))
      return report({ frames, finished: false, quitFrame: 9, lastFrame: 9, recorded: `3 press left; 4 release left; 8 click ${extra.quitOn}` });
    const timeline = options.monkey ? noise(options.monkey.seed) : (options.input ?? "");
    if (!options.monkey && extra.neverAgain) return report({ frames, lastFrame: frames - 1 });
    const steps = parseTimeline(timeline).filter((s) => s.frame < frames);
    const start = steps.find((s) => s.down && s.input === "Click:/root/Menu/Start");
    const dashes = steps.filter((s) => s.down && s.input === "dash" && start && s.frame > start.frame);
    const scenes = [{ frame: 0, scene: "res://menu.tscn" }, ...(start ? [{ frame: start.frame + 2, scene: "res://level.tscn" }] : [])];
    if (dashes.length < 2) return report({ frames, scenes, lastFrame: frames - 1, ...(options.monkey ? { recorded: timeline } : {}) });
    const frame = dashes[1]!.frame;
    return report({
      frames,
      scenes,
      lastFrame: frames - 1,
      diagnostics: [{ severity: "error", file: "res://hero.gd", line: 28, message: "Cannot call method 'queue_free' on a null value.", source: "script", stack: [{ function: "_dash", file: "res://hero.gd", line: 28 }, { function: "_physics_process", file: "res://hero.gd", line: 20 }] }],
      errorFrames: [{ frame, file: "res://hero.gd", line: 28, message: "Cannot call method 'queue_free' on a null value." }],
      ...(options.monkey ? { recorded: timeline } : {}),
    });
  };
}

const copyFixture = (): string =>
  makeProject(Object.fromEntries(["project.godot", "menu.tscn", "menu.gd", "level.tscn", "hero.gd"].map((f) => [f, readFileSync(join(FIXTURE, f), "utf8")])));

describe("explore, with a game in place of Godot", () => {
  it("runs each seed, groups the same failure, shrinks it to the three steps that matter, and keeps the repro", async () => {
    const root = copyFixture();
    const log: PlayOptions[] = [];
    const r = await explore(root, { seeds: 3, frames: 200, save: true, play: fakeGame(log) });
    expect(r.ok).toBe(false);
    expect(r.seeds).toEqual([1, 2, 3]);
    expect(r.findings).toHaveLength(1);
    const f = r.findings[0]!;
    expect(f).toMatchObject({ kind: "error", file: "res://hero.gd", line: 28, frame: 50, seeds: [1, 2, 3], scene: "res://level.tscn" });
    expect(f.repro).toEqual({ scene: "res://menu.tscn", input: "10 click /root/Menu/Start; 20 tap dash; 50 tap dash", frames: 52, seed: 1, steps: 3, stepsBefore: 8, played: true, reproduced: true, minimal: true });
    expect(r.coverage).toEqual({ scenes: ["res://menu.tscn", "res://level.tscn"], buttons: ["/root/Menu/Start"], presses: { left: 6, right: 6, jump: 6, dash: 6 } });
    expect(r.godotRuns).toBe(log.length);
    expect(r.godotRuns).toBeLessThan(40);

    // The exploring runs: a monkey with the seed, the game's random numbers seeded the same, every frame marked.
    expect(log.slice(0, 3).map((o) => [o.monkey?.seed, o.rngSeed, o.trace, o.frames, o.import])).toEqual([[1, 1, true, 200, true], [2, 2, true, 200, false], [3, 3, true, 200, false]]);
    expect(log[0]!.monkey).toMatchObject({ actions: ["left", "right", "jump", "dash"], clicks: true });
    // The replays: no monkey, the same seed, actions as events, and only as many frames as the failure needs.
    expect(log[3]).toMatchObject({ rngSeed: 1, trace: true, actionEvents: true, frames: 52, import: false });
    expect(log[3]!.monkey).toBeUndefined();
    expect(log.slice(3).every((o) => (o.frames ?? 0) <= 52)).toBe(true);

    const text = formatExplore(r);
    expect(text).toMatch(/^explore res:\/\/menu\.tscn: 3 seeds \(1-3\) x 200 frames, \d+ Godot runs, [\d.]+ s: 1 problem\n/);
    expect(text).toContain("1. error res://hero.gd:28: Cannot call method 'queue_free' on a null value.");
    expect(text).toContain("   called from res://hero.gd:20 _physics_process()");
    expect(text).toContain("   seeds 1, 2, 3; first on frame 50 of seed 1 in res://level.tscn");
    expect(text).toContain("   smallest input that does it (3 steps, the monkey took 8): 10 click /root/Menu/Start; 20 tap dash; 50 tap dash");
    expect(text).toContain('   replay: godot_explore op replay, input "10 click /root/Menu/Start; 20 tap dash; 50 tap dash", frames 52, seed 1');
    expect(text).toContain(`   kept as ${EXPLORE_DIR}/error-hero-gd-28-b5ce1206.json`);

    // The kept repro: read back, played again (still failing), and gone after an undo.
    expect(f.saved).toBe(`${EXPLORE_DIR}/error-hero-gd-28-b5ce1206.json`);
    const { repros } = loadRepros(root);
    expect(repros).toEqual([{ name: "error-hero-gd-28-b5ce1206", scene: "res://menu.tscn", input: f.repro.input, frames: 52, seed: 1, always: [], allow: [], found: { kind: "error", message: f.message, file: "res://hero.gd", line: 28, frame: 50 } }]);
    expect(formatRepros(repros)).toContain("error-hero-gd-28-b5ce1206: error res://hero.gd:28:");
    const still = await replayRepros(root, { play: fakeGame([]) });
    expect(still.map((x) => [x.name, x.ok, x.failures[0]?.frame])).toEqual([["error-hero-gd-28-b5ce1206", false, 50]]);
    expect(formatReplay(still)).toMatch(/^explore replay: 0 of 1 clean, 1 STILL FAIL\nFAILS error-hero-gd-28-b5ce1206: /);
    const fixed = await replayRepros(root, { name: "hero", play: async () => report() });
    expect(formatReplay(fixed)).toContain("clean error-hero-gd-28-b5ce1206:");
    expect(formatReplay(fixed)).toContain("  was: error res://hero.gd:28: Cannot call method");
    await expect(replayRepros(root, { name: "nope", play: fakeGame([]) })).rejects.toThrow(/no repro matching "nope"/);
    undoJournal(root);
    expect(existsSync(join(root, EXPLORE_DIR, "error-hero-gd-28-b5ce1206.json"))).toBe(false);
  });

  it("plays one timeline again without a kept file, and names a bad kept file", async () => {
    const root = copyFixture();
    const log: PlayOptions[] = [];
    const bad = await replayRepros(root, { input: "5 click /root/Menu/Start; 8 tap dash; 10 hold dash 4", seed: 9, always: ["Hero.dashes < 5"], play: fakeGame(log) });
    expect(bad[0]).toMatchObject({ name: "input", ok: false, seed: 9, frames: 60 });
    expect(bad[0]!.found).toBeUndefined();
    expect(log[0]).toMatchObject({ input: "5 click /root/Menu/Start; 8 press dash; 9 release dash; 10 press dash; 14 release dash", rngSeed: 9, watch: ["Hero.dashes"], every: 1 });
    await expect(replayRepros(root, { input: "5 clack", play: fakeGame([]) })).rejects.toThrow(/not a timeline step/);
    await expect(replayRepros(root, { play: fakeGame([]) })).rejects.toThrow(/no repros in \.godotwright\/explore/);
    writeFileSync(join(makeDir(root), "broken.json"), '{"scene": 5}');
    expect(() => loadRepros(root)).toThrow(/\.godotwright\/explore\/broken\.json: "scene" must be text/);
  });

  it("leaves alone what quit the game and plays the seed again", async () => {
    const root = copyFixture();
    const log: PlayOptions[] = [];
    const r = await explore(root, { seeds: 2, frames: 200, shrink: false, play: fakeGame(log, { quitOn: "/root/Menu/Quit" }) });
    expect(r.avoided).toEqual(["/root/Menu/Quit"]);
    expect(log.slice(0, 3).map((o) => [o.monkey?.seed, o.monkey?.avoid])).toEqual([[1, undefined], [1, ["/root/Menu/Quit"]], [2, ["/root/Menu/Quit"]]]);
    expect(r.runs.every((x) => x.quitFrame === undefined)).toBe(true);
    // Without shrinking the monkey's own steps up to the failure are the repro.
    expect(r.findings[0]!.repro).toMatchObject({ played: false, reproduced: false, steps: 8, stepsBefore: 8 });
    expect(formatExplore(r)).toContain("not played again (shrink is off, or the run budget was used up); the monkey's 8 steps up to there:");
    expect(formatExplore(r)).toContain("left alone after it quit the game: /root/Menu/Quit");
  });

  it("says when playing the steps again does not fail, when the budget ends, and when nothing was found", async () => {
    const root = copyFixture();
    const flaky = await explore(root, { seeds: 1, frames: 200, play: fakeGame([], { neverAgain: true }) });
    expect(flaky.findings[0]!.repro).toMatchObject({ played: true, reproduced: false });
    expect(formatExplore(flaky)).toContain("did not fail the same way, so the game does not repeat");

    const tight = await explore(root, { seeds: 2, frames: 200, maxRuns: 5, play: fakeGame([]) });
    expect(tight.godotRuns).toBe(5);
    expect(tight.findings[0]!.repro).toMatchObject({ reproduced: true, minimal: false });
    expect(formatExplore(tight)).toContain("input that does it (the run budget ended before it was smallest)");

    const clean = await explore(root, { seeds: 2, frames: 200, play: async (_r, o) => report({ recorded: "3 press left; 4 release left", frames: o?.frames ?? 0 }) });
    expect(clean.ok).toBe(true);
    expect(formatExplore(clean)).toContain("no problem found");
    expect(formatExplore(clean)).toContain("That is no proof there is none");
    expect(formatExplore(clean)).toContain("never drawn: right, jump, dash");

    await expect(explore(root, { seeds: 0, play: fakeGame([]) })).rejects.toThrow(/seeds must be/);
    await expect(explore(root, { frames: 5, play: fakeGame([]) })).rejects.toThrow(/frames must be/);
    await expect(explore(root, { seeds: 4, maxRuns: 2, play: fakeGame([]) })).rejects.toThrow(/max_runs/);
  });
});

function makeDir(root: string): string {
  const dir = join(root, ...EXPLORE_DIR.split("/"));
  mkdirSync(dir, { recursive: true });
  return dir;
}

describe("godotwright explore (CLI) and godot_explore (MCP)", () => {
  it("prints the plan and the kept repros without Godot, as text and JSON", async () => {
    const plan = await runCli(["explore", FIXTURE, "--plan", "--always", "Hero.position.y < 1000"]);
    expect(plan.exitCode).toBe(0);
    expect(plan.output).toContain("explore plan for res://menu.tscn");
    expect(plan.output).toContain("must hold on every frame: Hero.position.y < 1000");
    const bad = await runCli(["explore", FIXTURE, "--plan", "--always", "Hero.dashs > 0", "--json"]);
    expect(bad.exitCode).toBe(1);
    expect((JSON.parse(bad.output) as { problems: string[] }).problems[0]).toContain("did you mean DASH, dashes?");
    const list = await runCli(["explore", FIXTURE, "--list"]);
    expect(list.output).toContain("no repros kept in .godotwright/explore");
    const none = await runCli(["explore", FIXTURE, "--scene", "res://nope.tscn", "--plan"]);
    expect(none.exitCode).toBe(1);
  });

  it("plans over MCP with structured output, fails plainly without Godot, and refuses save when read-only", async () => {
    const server = createServer({ root: FIXTURE, godot: "/no/such/godot" });
    const client = new Client({ name: "test", version: "1.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    type Result = { content: { text: string }[]; isError?: boolean; structuredContent?: unknown };
    try {
      const tool = (await client.listTools()).tools.find((t) => t.name === "godot_explore")!;
      expect(tool.description!.length).toBeLessThanOrEqual(900);
      expect(tool.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, openWorldHint: false });
      expect(Object.keys(tool.inputSchema.properties ?? {}).sort()).toEqual(
        ["actions", "allow", "always", "clicks", "exclude", "frames", "input", "max_findings", "max_runs", "name", "op", "path", "save", "scene", "seed", "seeds", "shrink", "timeout_seconds"],
      );
      const plan = (await client.callTool({ name: "godot_explore", arguments: { op: "plan", always: ["Hero.dashs > 0"] } })) as Result;
      expect(plan.isError).toBe(true);
      const data = schemas.explore.parse(plan.structuredContent);
      expect(data).toMatchObject({ ok: false, op: "plan", scene: "res://menu.tscn", inputs: ["left", "right", "jump", "dash"], errors: 1 });
      expect(data.problems?.[0]).toContain("did you mean DASH, dashes?");
      const good = (await client.callTool({ name: "godot_explore", arguments: { op: "plan" } })) as Result;
      expect(good.isError).toBeFalsy();
      expect(good.content[0]!.text).toContain("presses 4 inputs:");
      const list = (await client.callTool({ name: "godot_explore", arguments: { op: "list" } })) as Result;
      expect(schemas.explore.parse(list.structuredContent)).toMatchObject({ ok: true, op: "list", repros: [] });
      const run = (await client.callTool({ name: "godot_explore", arguments: { seeds: 1 } })) as Result;
      expect(run.isError).toBe(true);
      expect(run.content[0]!.text).toContain("Godot binary not found");
      const unknown = (await client.callTool({ name: "godot_explore", arguments: { sead: 1 } })) as Result;
      expect(unknown.isError).toBe(true);
    } finally {
      await Promise.all([client.close(), server.close()]);
    }
    expect(readOnlyRefusal("godot_explore", { save: true })).toContain("with save: true");
    expect(readOnlyRefusal("godot_explore", { op: "replay" })).toBeUndefined();
  });
});

describe("review fixes: timelines, attempts, names, kept files, user data, CLI and MCP", () => {
  const SPACED = `config_version=5\n\n[application]\n\nrun/main_scene="res://main.tscn"\n\n[input]\n\n"move left"={\n"deadzone": 0.2,\n"events": []\n}\n`;
  const MAIN = '[gd_scene format=3]\n\n[node name="Main" type="Control"]\n\n[node name="Save;Quit" type="Button" parent="."]\n';

  it("quotes a target with a space or ';' and reads it back; unquoted timelines read as before", () => {
    expect(timelineTarget("jump")).toBe("jump");
    expect(timelineTarget("/root/HUD/Start Game")).toBe('"/root/HUD/Start Game"');
    expect(timelineTarget("Save;Quit")).toBe('"Save;Quit"');
    expect(timelineTarget('a"b')).toBe('"a\\"b"');
    expect(parseTimeline('5 press "move left"; 6 release "move left"; 12 click "/root/Menu/Save;Quit"; 20 hold "move left" 3')).toEqual([
      { frame: 5, down: true, input: "move left" },
      { frame: 6, down: false, input: "move left" },
      { frame: 12, down: true, input: "Click:/root/Menu/Save;Quit" },
      { frame: 13, down: false, input: "Click:/root/Menu/Save;Quit" },
      { frame: 20, down: true, input: "move left" },
      { frame: 23, down: false, input: "move left" },
    ]);
    expect(parseTimeline("5 click HUD/Start Game; 9: tap jump\n10 :press Key:Space")).toEqual(parseTimeline('5 click "HUD/Start Game"; 9 tap jump; 10 press Key:Space'));
    expect(() => parseTimeline('5 press "move left')).toThrow(/not closed/);
    expect(() => parseTimeline('5 press "a" "b"')).toThrow(/not a timeline step/);
    expect(() => parseTimeline('5 tap "a" 3')).toThrow(/only hold/);
    // Each recorded gesture, short or long, reads back to itself.
    const g = gesturesOf('5 press "move left"; 9 release "move left"; 12 click "/root/Menu/Save;Quit"; 20 press "move left"; 21 release "move left"');
    expect(g.map((x) => x.short)).toEqual(['5 hold "move left" 4', '12 click "/root/Menu/Save;Quit"', '20 tap "move left"']);
    expect(g.map((x) => x.target)).toEqual(["move left", "/root/Menu/Save;Quit", "move left"]);
    expect(gesturesOf(g.map((x) => x.short).join("; ")).map((x) => x.text)).toEqual(g.map((x) => x.text));
  });

  it("reads a long line of spaces in linear time (a kept repro comes from the project)", () => {
    const started = Date.now();
    expect(() => parseTimeline(`1${" ".repeat(200_000)}x`)).toThrow(PlayError);
    expect(() => parseTimeline(`1${" ".repeat(200_000)}:${" ".repeat(200_000)}x`)).toThrow(PlayError);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("records, shrinks, keeps and replays an action with a space and a button with ';' in its path", async () => {
    const root = makeProject({ "project.godot": SPACED, "main.tscn": MAIN });
    expect(planExplore(root).inputs.map((i) => i.input)).toEqual(["move left"]);
    const game = async (_r: string, o: PlayOptions = {}): Promise<PlayReport> => {
      const timeline = o.monkey ? '3 press "move left"; 4 release "move left"; 6 click "/root/Main/Save;Quit"; 9 press "move left"; 30 release "move left"' : (o.input ?? "");
      const steps = parseTimeline(timeline);
      const clicked = steps.find((s) => s.down && s.input === "Click:/root/Main/Save;Quit");
      const press = steps.find((s) => s.down && s.input === "move left" && clicked && s.frame > clicked.frame);
      const failed = press ? { diagnostics: [{ severity: "error" as const, file: "res://main.gd", line: 3, message: "boom", source: "script" }], errorFrames: [{ frame: press.frame, file: "res://main.gd", line: 3, message: "boom" }] } : {};
      return report({ frames: o.frames ?? 0, ...failed, ...(o.monkey ? { recorded: timeline } : {}) });
    };
    const r = await explore(root, { seeds: 1, frames: 60, save: true, play: game });
    expect(r.coverage.presses).toEqual({ "move left": 2 });
    expect(r.coverage.buttons).toEqual(["/root/Main/Save;Quit"]);
    expect(r.findings[0]!.repro).toMatchObject({ input: '6 click "/root/Main/Save;Quit"; 9 tap "move left"', minimal: true, reproduced: true });
    expect(formatExplore(r)).toContain('input "6 click \\"/root/Main/Save;Quit\\"; 9 tap \\"move left\\"", frames 11');
    const { repros } = loadRepros(root);
    expect(repros[0]!.input).toBe(r.findings[0]!.repro.input);
    const again = await replayRepros(root, { play: game });
    expect(again.map((x) => [x.ok, x.failures[0]?.frame])).toEqual([[false, 9]]);
  });

  it("keeps a failure from an attempt that ended by quitting, when the seed played again runs clean", async () => {
    const root = copyFixture();
    const log: PlayOptions[] = [];
    const r = await explore(root, {
      seeds: 1,
      frames: 400,
      shrink: false,
      play: async (_r, o = {}) => {
        log.push(o);
        if (o.monkey?.avoid?.includes("dash")) return report({ frames: 400, recorded: "5 press left; 6 release left" });
        return report({
          frames: 400,
          finished: false,
          quitFrame: 300,
          lastFrame: 300,
          recorded: "5 click /root/Menu/Start; 299 press dash",
          diagnostics: [{ severity: "error", file: "res://hero.gd", line: 3, message: "boom", source: "script" }],
          errorFrames: [{ frame: 10, file: "res://hero.gd", line: 3, message: "boom" }],
        });
      },
    });
    expect(log).toHaveLength(2);
    expect(r.avoided).toEqual(["dash"]);
    expect(r.findings.map((f) => [f.message, f.frame, f.seeds])).toEqual([["boom", 10, [1]]]);
    expect(r.findings[0]!.repro.input).toBe("5 click /root/Menu/Start");
    expect(r.runs[0]!.failures).toEqual(["error|res://hero.gd:3|boom"]);
  });

  it("does not blame an input when the game quits on the same frame without it", async () => {
    const root = copyFixture();
    const log: PlayOptions[] = [];
    const r = await explore(root, {
      seeds: 3,
      frames: 200,
      play: async (_r, o = {}) => {
        log.push(o);
        return report({ frames: 200, finished: false, quitFrame: 60, lastFrame: 60, recorded: `59 press ${o.monkey?.actions[0] ?? "left"}` });
      },
    });
    expect(r.avoided).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.godotRuns).toBe(6);
    // The second try of each seed leaves the first input out; the next seed has it back.
    expect(log.map((o) => o.monkey?.actions[0])).toEqual(["left", "right", "left", "right", "left", "right"]);
  });

  it("counts an error with other numbers in it as the same failure, and keeps other lines apart", () => {
    const at = (line: number, index: number): PlayReport =>
      report({ diagnostics: [{ severity: "error", file: "res://main.gd", line, message: `Out of bounds get index '${index}' (on base: 'Array[int]')`, source: "script" }] });
    const [a] = failuresOf(at(3, 5));
    const [b] = failuresOf(at(3, -7));
    const [c] = failuresOf(at(4, 5));
    expect(a!.key).toBe("error|res://main.gd:3|Out of bounds get index '#' (on base: 'Array[int]')");
    expect(b!.key).toBe(a!.key);
    expect(c!.key).not.toBe(a!.key);
    expect(reproName(b!)).toBe(reproName(a!));
    // A node of that path in another scene that lacks the member says nothing about the claim.
    const lost = report({ samples: [{ frame: 10, values: { lives: "3" } }, { frame: 20, values: { lives: "<no member>" } }] });
    expect(failuresOf(lost, [parseExpectation("lives >= 0")])).toEqual([]);
    expect(playScript("res://main.tscn", [], ["lives"], 10, 1, { trace: true })).toContain('"<no member>" if not _has_member(node, w[1]) else');
    expect(playScript("res://main.tscn", [], ["lives"], 10, 1)).not.toContain("_has_member");
  });

  it("gives different failures different repro names, so a save never takes another one's file", async () => {
    const claim = (text: string) => failuresOf(report({ samples: [{ frame: 1, values: { x: "50" } }] }), [parseExpectation(text)])[0]!;
    const names = [reproName(claim("x > 100")), reproName(claim("x < 10")), reproName(claim("x < -10"))];
    expect(new Set(names).size).toBe(3);
    for (const n of names) expect(n).toMatch(/^claim-x-\d+-[0-9a-f]{8}$/);
    const root = copyFixture();
    const two = async (_r: string, o: PlayOptions = {}): Promise<PlayReport> =>
      report({
        frames: o.frames ?? 0,
        diagnostics: ["Cannot call method 'a' on a null value.", "Cannot call method 'b' on a null value."].map((message) => ({ severity: "error" as const, file: "res://hero.gd", line: 28, message, source: "script" })),
        ...(o.monkey ? { recorded: "3 press left; 4 release left" } : {}),
      });
    const r = await explore(root, { seeds: 1, frames: 60, shrink: false, save: true, play: two });
    const saved = r.findings.map((f) => f.saved!);
    expect(saved).toHaveLength(2);
    expect(saved[0]).not.toBe(saved[1]);
    expect(loadRepros(root).repros.map((x) => x.found.message).sort()).toEqual(["Cannot call method 'a' on a null value.", "Cannot call method 'b' on a null value."]);
    // The same failures found again keep their own files.
    const again = await explore(root, { seeds: 1, frames: 60, shrink: false, save: true, play: two });
    expect(again.findings.map((f) => f.saved)).toEqual(saved);
    expect(loadRepros(root).repros).toHaveLength(2);
  });

  it.skipIf(process.platform === "win32")("lists only regular kept files of a sane size, and nothing outside the project", () => {
    const root = copyFixture();
    const dir = makeDir(root);
    writeFileSync(join(dir, "good.json"), JSON.stringify({ scene: "res://menu.tscn", input: "5 tap jump", frames: 30 }));
    writeFileSync(join(dir, "big.json"), JSON.stringify({ scene: "res://menu.tscn", input: "", frames: 30, pad: "x".repeat(1_100_000) }));
    writeFileSync(join(root, "elsewhere.json"), JSON.stringify({ scene: "res://menu.tscn", frames: 30 }));
    symlinkSync(join(root, "elsewhere.json"), join(dir, "link.json"));
    symlinkSync("/dev/zero", join(dir, "zero.json"));
    mkdirSync(join(dir, "folder.json"));
    const { repros, skipped } = loadRepros(root);
    expect(repros.map((r) => r.name)).toEqual(["good"]);
    expect(skipped).toEqual(["big.json: larger than 1000000 bytes", "folder.json: not a regular file", "link.json: not a regular file", "zero.json: not a regular file"]);
    expect(formatRepros(repros, skipped)).toContain("skipped zero.json: not a regular file");
    writeFileSync(join(dir, "long.json"), JSON.stringify({ scene: "res://menu.tscn", input: "5 tap jump; ".repeat(7000), frames: 30 }));
    expect(() => loadRepros(root)).toThrow(/long\.json: "input" is longer than 64000 characters/);

    const other = copyFixture();
    const outside = makeProject({ "x.json": "{}" });
    mkdirSync(join(other, ".godotwright"), { recursive: true });
    symlinkSync(outside, join(other, ...EXPLORE_DIR.split("/")));
    expect(() => loadRepros(other)).toThrow(/leads out of the project/);
  });

  it("runs every exploring and replaying Godot with a throwaway user:// of its own", async () => {
    expect(userDataEnv("D:\\t\\u", "win32")).toEqual({ APPDATA: "D:\\t\\u" });
    expect(userDataEnv("/t/u", "darwin")).toEqual({ HOME: "/t/u" });
    expect(userDataEnv("/t/u", "linux")).toEqual({ XDG_DATA_HOME: "/t/u" });
    const log: PlayOptions[] = [];
    await explore(copyFixture(), { seeds: 2, frames: 200, play: fakeGame(log) });
    expect(log.length).toBeGreaterThan(2);
    expect(log.every((o) => o.isolateUserData === true)).toBe(true);
    const replays: PlayOptions[] = [];
    await replayRepros(copyFixture(), { input: "3 tap jump", play: fakeGame(replays) });
    expect(replays[0]!.isolateUserData).toBe(true);
  });

  it.skipIf(process.platform === "win32")("passes the throwaway data folder to the game's Godot only, records quoted steps, and puts load errors on frame 0", async () => {
    const root = makeProject({ "project.godot": SPACED, "main.tscn": MAIN });
    const bin = join(root, "fake-godot.sh");
    writeFileSync(
      bin,
      `#!/bin/sh
case "$*" in *--import*) echo "\${XDG_DATA_HOME:-unset}" > "${root}/import.env"; exit 0;; esac
echo "\${XDG_DATA_HOME:-unset}" > "${root}/run.env"
[ -d "\${XDG_DATA_HOME:-/nonexistent}" ] && echo there >> "${root}/run.env"
echo 'ERROR: broken at load' >&2
echo '   at: _ready (res://main.gd:5)' >&2
echo 'GODOTWRIGHT_PLAY_F 0' >&2
echo 'GODOTWRIGHT_PLAY_F 1' >&2
echo 'ERROR: broken at load' >&2
echo '   at: _ready (res://main.gd:5)' >&2
echo 'GODOTWRIGHT_PLAY_F 2' >&2
echo 'GODOTWRIGHT_PLAY_STEP [0,"press","move left"]'
echo 'GODOTWRIGHT_PLAY_STEP [1,"release","move left"]'
echo 'GODOTWRIGHT_PLAY_STEP [1,"click","/root/Main/Save;Quit"]'
echo GODOTWRIGHT_PLAY_DONE
exit 0
`,
    );
    chmodSync(bin, 0o755);
    const r = await playScene(root, { godot: bin, frames: 3, monkey: { seed: 1, actions: ["move left"] }, trace: true, isolateUserData: true });
    const [data, there] = readFileSync(join(root, "run.env"), "utf8").trim().split("\n");
    expect(there).toBe("there");
    expect(relative(tmpdir(), data!).startsWith("..")).toBe(false);
    expect(data).not.toBe(process.env["XDG_DATA_HOME"]);
    expect(existsSync(data!)).toBe(false);
    expect(readFileSync(join(root, "import.env"), "utf8").trim()).toBe(process.env["XDG_DATA_HOME"] ?? "unset");
    expect(r.recorded).toBe('0 press "move left"; 1 release "move left"; 1 click "/root/Main/Save;Quit"');
    expect(gesturesOf(r.recorded!).map((g) => g.target)).toEqual(["move left", "/root/Main/Save;Quit"]);
    expect(r.errorFrames).toEqual([{ frame: 0, file: "res://main.gd", line: 5, message: "broken at load" }]);
    expect(r.lastFrame).toBe(2);
    // Without the option the game sees the environment as it is.
    await playScene(root, { godot: bin, frames: 3, import: false });
    expect(readFileSync(join(root, "run.env"), "utf8").split("\n")[0]).toBe(process.env["XDG_DATA_HOME"] ?? "unset");
  });

  it("refuses 0 where 0 means nothing at all, and reads `explore --replay <folder>` as the project", async () => {
    for (const option of ["--seeds", "--frames", "--max-runs", "--timeout"]) {
      let output = "";
      const command = exploreCommand().exitOverride().configureOutput({ writeOut: (t) => (output += t), writeErr: (t) => (output += t) });
      await expect(command.parseAsync([FIXTURE, option, "0", "--godot", "/no/such/godot"], { from: "user" }), option).rejects.toThrow(/1 or more/);
      expect(output).toContain(`option '${option} <`);
    }
    await expect(explore(FIXTURE, { seeds: 81, play: async () => report() })).resolves.toMatchObject({ godotRuns: 81 });
    const errors: string[] = [];
    const spy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => (errors.push(String(chunk)), true));
    try {
      const replay = await runCli(["explore", "--replay", FIXTURE, "--godot", "/no/such/godot"]);
      expect(replay.exitCode).toBe(1);
    } finally {
      spy.mockRestore();
    }
    expect(errors.join("")).toContain("no repros in .godotwright/explore");
  });

  it("over MCP: input or name alone means replay, with another op they are refused, and the lists are capped", async () => {
    const server = createServer({ root: FIXTURE, godot: "/no/such/godot" });
    const client = new Client({ name: "test", version: "1.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    type Result = { content: { text: string }[]; isError?: boolean };
    try {
      const call = async (args: Record<string, unknown>) => (await client.callTool({ name: "godot_explore", arguments: args })) as Result;
      expect((await call({ input: "5 clack" })).content[0]!.text).toContain("not a timeline step");
      expect((await call({ name: "nope" })).content[0]!.text).toContain('no repro matching "nope"');
      for (const op of ["run", "plan", "list"]) {
        const refused = await call({ op, input: "5 tap jump" });
        expect(refused.isError).toBe(true);
        expect(refused.content[0]!.text).toContain(`input and name are for op replay, not op ${op}`);
      }
    } finally {
      await Promise.all([client.close(), server.close()]);
    }
    const plan = planExplore(FIXTURE);
    const many = { ...plan, unmapped: Array.from({ length: 300 }, (_, i) => ({ action: `a${i}`, file: "res://x.gd", line: i + 1 })) };
    const data = explorePlanData(many, 15);
    expect(data).toMatchObject({ ok: false, errors: 300, truncated: 285 });
    expect(data.problems).toHaveLength(15);
    const repros = Array.from({ length: 30 }, (_, i) => ({ name: `r${i}`, scene: "res://menu.tscn", input: "5 tap jump; ".repeat(100), frames: 10, seed: 1, always: [], allow: [], found: { kind: "error" as const, message: "" } }));
    expect(exploreListData(repros, 15)).toMatchObject({ truncated: 15 });
    const wide = exploreListData(repros.map((r) => ({ ...r, input: "5 tap jump; ".repeat(4000) })), 15);
    expect(wide.repros!.length).toBeLessThan(15);
    expect(wide.truncated).toBe(30 - wide.repros!.length);
  });
});
