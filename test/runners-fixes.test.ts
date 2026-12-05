import { spawn } from "node:child_process";
import { chmodSync, cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { compare, judgeClaims, parseExpectation, variantText } from "../src/ci/scenario.js";
import { checkProject, cleanup, EXIT_LEAK, missingFile } from "../src/check/check.js";
import { checkerSource } from "../src/check/checker-script.js";
import { findDotnet } from "../src/check/csharp-build.js";
import { findGodot, GodotNotFoundError, runProcess } from "../src/check/godot.js";
import { mentionedPaths, parseGodotLog, type Diagnostic } from "../src/check/log.js";
import { GDSCRIPT_WARNINGS, IGNORE_WARNINGS, RUNNER_WARNINGS } from "../src/check/script-warnings.js";
import { SHADER_COMPILE_SCRIPT } from "../src/check/shader-compile.js";
import { playScene, playScript, type PlayReport } from "../src/play/play.js";
import { resolveScenePath } from "../src/project/scene-path.js";
import { screenshotScript, takeScreenshot } from "../src/screenshot/screenshot.js";
import { commonScript } from "../src/common/scripts.js";
import { sessionScript } from "../src/session/script.js";
import { pilotDriver, surveyDriver } from "../src/playtest/pilot.js";
import { startSession } from "../src/session/session.js";
import { DEMO, makeProject, tempFolder } from "./helpers.js";

const report = (values: Record<string, string>, frame = 40): PlayReport => ({
  scene: "res://main.tscn",
  frames: 60,
  fps: 60,
  steps: [],
  watch: Object.keys(values),
  samples: [{ frame, values }],
  diagnostics: [],
  output: "",
  warnings: [],
  finished: true,
  signals: [],
});

/** A copy of test/fixtures/demo, whose main scene is uid://c8main0scene (res://scenes/main.tscn). */
function demo(): string {
  const root = tempFolder("gw-runners-demo-");
  cpSync(DEMO, root, { recursive: true });
  return root;
}

/**
 * A stand-in for Godot: answers --version and --import, copies the script it is asked to run (-s/--script) to
 * <dir>/script.gd, records its arguments and prints the given output of the run.
 */
function fakeGodot(output: { stdout?: string; stderr?: string } = {}): { bin: string; dir: string } {
  const dir = tempFolder("gw-runners-godot-");
  const bin = join(dir, "godot");
  writeFileSync(
    bin,
    `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(join(dir, "calls.log"))}, JSON.stringify(args) + "\\n");
if (args.includes("--version")) { console.log("4.7.2.stable.official.fake"); process.exit(0); }
if (args.includes("--import")) process.exit(0);
const at = Math.max(args.indexOf("-s"), args.indexOf("--script"));
if (at >= 0) {
  const root = args[args.indexOf("--path") + 1];
  fs.copyFileSync(path.join(root, args[at + 1].replace("res://", "")), ${JSON.stringify(join(dir, "script.gd"))});
  const scene = args.find((a) => a.startsWith("--gw-scene="));
  if (scene) { console.log("GODOTWRIGHT_SESSION_FAILED could not load " + scene.slice(11)); process.exit(1); }
  // The checker of godot_check reports that it went through the project.
  if (args[at] === "--script") process.stderr.write("GODOTWRIGHT_DONE 3 1 0\\n");
}
process.stdout.write(${JSON.stringify(output.stdout ?? "")});
process.stderr.write(${JSON.stringify(output.stderr ?? "")});
process.exit(0);
`,
  );
  chmodSync(bin, 0o755);
  return { bin, dir };
}

const calls = (dir: string): string[][] =>
  readFileSync(join(dir, "calls.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as string[]);

describe("claims and until conditions on String and StringName values", () => {
  it("compares a sampled String (var_to_str puts it in quotes) with the text the claim names", () => {
    const sample = { "HUD/Label.text": '"HP 2"', "Hero.name": '&"Hero"' };
    const claims = ['HUD/Label.text == "HP 2" @ 40', "HUD/Label.text == HP 2 @ 40", 'Hero.name == "Hero" @ 40', "Hero.name == Hero @ 40", 'Hero.name == &"Hero" @ 40'];
    expect(judgeClaims(claims.map(parseExpectation), report(sample)).map((r) => r.ok)).toEqual([true, true, true, true, true]);
    const wrong = judgeClaims([parseExpectation('HUD/Label.text == "HP 3" @ 40'), parseExpectation('HUD/Label.text != "HP 2" @ 40')], report(sample));
    expect(wrong.map((r) => r.ok)).toEqual([false, false]);
    expect(wrong[0]?.message).toBe('HUD/Label.text was "HP 2" at frame 40');
  });

  it("undoes Godot's escapes and compares a number held in a String as a number", () => {
    expect(variantText('"a\\"b\\\\c"')).toBe('a"b\\c');
    expect(variantText('&"line\\nnext"')).toBe("line\nnext");
    expect(variantText("Vector2(1, 2)")).toBe("Vector2(1, 2)");
    expect(variantText('"a" + "b"')).toBe('"a" + "b"');
    expect(compare('"a\\"b"', "==", 'a"b')).toBe(true);
    expect(compare('"10"', ">", "9")).toBe(true);
    expect(compare('""', "==", "")).toBe(true);
    expect(compare("(1, 2)", "!=", "(1, 3)")).toBe(true);
  });

  it("makes the until of play and session hold on the text of a String or StringName", () => {
    for (const script of [playScript("res://main.tscn", [], [], 60, 10, { until: 'HUD/Label.text == "Game Over"' }), commonScript("game_ops.gd")]) {
      expect(script).toContain("var actual: String = str(raw) if raw is String or raw is StringName else printed");
      expect(script).toContain('"==": return actual == expected or printed == expected');
      expect(script).toContain('"!=": return actual != expected and printed != expected');
    }
    expect(playScript("res://main.tscn", [], [], 60, 10, { until: 'HUD/Label.text == "Game Over"' })).toContain('var UNTIL: Array = ["HUD/Label", "text", "==", "Game Over"]');
  });
});

describe("the scripts Godotwright runs in a project", () => {
  const scripts: Record<string, string> = {
    play: playScript("res://main.tscn", [], ["Hero.position"], 60, 10, { until: "Hero.position.y > 3", signals: ["Hero.landed"], perfFrom: 0 }),
    leaks: playScript("res://main.tscn", [], [], 60, 61, { cycles: { count: 3, frames: 20 } }),
    feel: playScript("res://arena.tscn", [], [], 240, 241, { cycles: { count: 2, frames: 240, timelines: ["40 press jump", "40 hold move_left 60"] }, probe: { node: "Actor" } }),
    survey: playScript("res://level.tscn", [], [], 3, 4, { driver: surveyDriver({ goals: [{ kind: "reach", target: "Goal" }] }) }),
    pilot: playScript("res://level.tscn", [], [], 600, 601, {
      driver: pilotDriver({ actor: "Player", left: "move_left", right: "move_right", jump: "jump", cell: [16, 16], waypoints: [{ kind: "walk", cell: [3, 4], goal: 0 }], goalPoints: [{ goal: 0, x: 56, y: 72 }], stuckFrames: 90, jumpHold: 18, drive: true }),
    }),
    session: sessionScript(),
    screenshot: screenshotScript({ scene: "res://main.tscn", views: ["iso"], frames: 5, out: "/o/s.png", width: 320, height: 240 }),
    check: checkerSource({ instantiate: true, exclude: ["addons"] }),
    shaders: SHADER_COMPILE_SCRIPT,
  };

  it.each(Object.keys(scripts))("%s compiles whatever warnings the project turns into errors", (name) => {
    const lines = scripts[name]!.split("\n");
    expect(lines[0]).toBe("extends SceneTree");
    const ignore = lines.slice(1, 4).find((l) => l.startsWith("@warning_ignore_start("));
    expect(ignore).toBe(IGNORE_WARNINGS);
    for (const w of ["unsafe_method_access", "unsafe_call_argument", "return_value_discarded", "inferred_declaration", "untyped_declaration", "unsafe_property_access"])
      expect(ignore).toContain(`"${w}"`);
  });

  it("names only warnings every Godot from 4.4 on knows: an unknown name is a parse error", () => {
    // gdscript_warning.cpp of 4.5-stable has every 4.7 warning but these two.
    expect(RUNNER_WARNINGS).not.toContain("missing_await");
    expect(RUNNER_WARNINGS).not.toContain("confusable_temporary_modification");
    expect(RUNNER_WARNINGS.length).toBe(GDSCRIPT_WARNINGS.length - 2);
    for (const w of RUNNER_WARNINGS) expect(GDSCRIPT_WARNINGS).toContain(w);
    // What those two warn about: an await-less call of a coroutine, a typed container in an engine property changed in place.
    // The session waits for frames on look and shot: it starts _handle with a dynamic call, never as a bare call.
    for (const script of Object.values(scripts)) expect(script).not.toMatch(/^\t+_handle\(/m);
  });
});

describe("paths with spaces in Godot's messages", () => {
  it("keeps the whole path and the line of a resource parse error and a failed load", () => {
    const log = [
      "ERROR: Failed loading resource: res://my art/hero.png. Make sure resources have been imported by opening the project in the editor at least once.",
      "   at: _load (core/io/resource_loader.cpp:317)",
      "ERROR: res://my levels/level 1.tscn:12 - Parse Error: Expected '='",
      "   at: _printerr (scene/resources/resource_format_text.cpp:41)",
      "ERROR: Resource file not found: res://my art/gone.png (expected type: Texture2D)",
      "ERROR: Parse Error: Unexpected end of file. [Resource file res://my levels/level 2.tscn:30]",
      "ERROR: res://my levels/level 3.tscn:4 - Parse Error: [ext_resource] referenced non-existent resource at: res://my art/x y.png.",
    ].join("\n");
    const found = parseGodotLog(log, "run");
    expect(found.map((d) => [d.file, d.line, d.message])).toEqual([
      ["res://my art/hero.png", undefined, "Failed loading resource: res://my art/hero.png. Make sure resources have been imported by opening the project in the editor at least once."],
      ["res://my levels/level 1.tscn", 12, "Parse Error: Expected '='"],
      ["res://my art/gone.png", undefined, "Resource file not found: res://my art/gone.png (expected type: Texture2D)"],
      ["res://my levels/level 2.tscn", 30, "Parse Error: Unexpected end of file."],
      ["res://my levels/level 3.tscn", 4, "Parse Error: [ext_resource] referenced non-existent resource at: res://my art/x y.png."],
    ]);
    // Without spaces nothing changes.
    expect(parseGodotLog("ERROR: Failed loading resource: res://missing.png.\n", "import")[0]).toMatchObject({ file: "res://missing.png" });
    expect(parseGodotLog("ERROR: res://main.tscn:10 - Parse Error: Expected '='\n", "run")[0]).toMatchObject({ file: "res://main.tscn", line: 10, message: "Parse Error: Expected '='" });
  });

  it("lists the paths a message names in order, quoted and unquoted", () => {
    expect(mentionedPaths('Preload file "res://my art/a b.png" does not exist, used by res://x.gd.')).toEqual(["res://my art/a b.png", "res://x.gd"]);
    expect(mentionedPaths("Failed loading resource: res://my art/hero.png.")).toEqual(["res://my art/hero.png"]);
    expect(mentionedPaths("Parse Error: [ext_resource] referenced non-existent resource at: res://my art/x y.png.")).toEqual(["res://my art/x y.png"]);
    expect(mentionedPaths("no path here")).toEqual([]);
    expect(missingFile("Failed loading resource: res://my art/hero.png.")).toBe("res://my art/hero.png");
    expect(missingFile('Preload file "res://a b.png" does not exist.')).toBe("res://a b.png");
    expect(missingFile("Parse Error: [ext_resource] referenced non-existent resource at: res://my art/x y.png.")).toBe("res://my art/x y.png");
    expect(missingFile("Node not found: Hero")).toBeUndefined();
  });

  it("does not take a failed load of one spaced file for a repeat of an error about another", () => {
    const diags: Diagnostic[] = [
      { severity: "error", file: "res://main.tscn", line: 4, message: "Parse Error: [ext_resource] referenced non-existent resource at: res://my art/a.png.", source: "run" },
      { severity: "error", file: "res://my art/b.png", message: "Failed loading resource: res://my art/b.png.", source: "run" },
      { severity: "error", file: "res://my art/a.png", message: "Failed loading resource: res://my art/a.png.", source: "run" },
    ];
    expect(cleanup(diags).map((d) => d.message)).toEqual([diags[0]!.message, diags[1]!.message]);
  });
});

describe("leaks Godot reports at exit", () => {
  const RID = "ERROR: 5 RID allocations of type 'N17RendererSceneCull8InstanceE' were leaked at exit.";

  it("knows Godot 4.7's RID allocations line", () => {
    expect(EXIT_LEAK.test(RID.slice("ERROR: ".length))).toBe(true);
    expect(EXIT_LEAK.test("1 RID allocation of type 'X' was leaked at exit.")).toBe(true);
  });

  it("reports it as a warning of the check's run, not an error", async () => {
    const root = demo();
    const { bin } = fakeGodot({ stderr: `${RID}\n` });
    const result = await checkProject(root, { godot: bin, runFrames: 10, import: false });
    const leak = result.diagnostics.find((d) => d.message.includes("RID allocations"));
    expect(leak).toMatchObject({ severity: "warning", message: `at exit: ${RID.slice("ERROR: ".length)}` });
    expect(result.errors).toBe(0);
  });

  it("reports it as a warning of a play run, so a scenario does not fail on it", async () => {
    const root = makeProject({ "project.godot": '[application]\nrun/main_scene="res://main.tscn"\n', "main.tscn": '[gd_scene format=3]\n\n[node name="Main" type="Node2D"]\n' });
    const { bin } = fakeGodot({ stdout: "GODOTWRIGHT_PLAY_DONE\n", stderr: `${RID}\n` });
    const played = await playScene(root, { godot: bin, import: false });
    expect(played.diagnostics).toEqual([expect.objectContaining({ severity: "warning", message: `at exit: ${RID.slice("ERROR: ".length)}` })]);
  });
});

describe("a main scene saved as a uid:// path", () => {
  it("resolves it through the project's uid table, and leaves res:// and bare paths as they were", () => {
    const root = demo();
    expect(resolveScenePath(root, "uid://c8main0scene")).toBe("res://scenes/main.tscn");
    expect(resolveScenePath(root, "res://scenes/player.tscn")).toBe("res://scenes/player.tscn");
    expect(resolveScenePath(root, "scenes/player.tscn")).toBe("res://scenes/player.tscn");
    expect(resolveScenePath(root, "/scenes/player.tscn")).toBe("res://scenes/player.tscn");
    expect(resolveScenePath(root, "uid://nothing0here")).toBeUndefined();
  });

  it("plays the main scene, and a scene named by its uid", async () => {
    const root = demo();
    const { bin, dir } = fakeGodot({ stdout: "GODOTWRIGHT_PLAY_DONE\n" });
    const played = await playScene(root, { godot: bin, import: false });
    expect(played.scene).toBe("res://scenes/main.tscn");
    expect(readFileSync(join(dir, "script.gd"), "utf8")).toContain('var packed := load("res://scenes/main.tscn") as PackedScene');
    expect((await playScene(root, { godot: bin, import: false, scene: "uid://b4player0scn" })).scene).toBe("res://scenes/player.tscn");
    await expect(playScene(root, { godot: bin, import: false, scene: "uid://nothing0here" })).rejects.toThrow("uid://nothing0here: no file in the project has this uid");
  });

  it("starts a session on it", async () => {
    const root = demo();
    const { bin } = fakeGodot();
    // The stand-in answers that it could not load the scene it was given: the resolved path.
    await expect(startSession(root, { godot: bin, import: false })).rejects.toThrow("the game did not start: could not load res://scenes/main.tscn");
  });

  it("takes a screenshot of it", async () => {
    const root = demo();
    // Past the scene, the run stops at the missing Godot (or, without a display and xvfb-run, at the screen).
    await expect(takeScreenshot(root, { godot: join(root, "no-godot") })).rejects.toThrow(/Godot binary not found|no screen to render on/);
  });

  it("runs a scene named by its uid in the check", async () => {
    const root = demo();
    const { bin, dir } = fakeGodot();
    await checkProject(root, { godot: bin, import: false, scene: "uid://b4player0scn" });
    const run = calls(dir).find((c) => c.includes("--quit-after"))!;
    // The scene is the last argument of the check's; Godot's --log-file <temp file> comes after it.
    expect(run.slice(run.indexOf("--quit-after") + 2, run.indexOf("--log-file"))).toEqual(["res://scenes/player.tscn"]);
  });
});

describe("Godot launchers on Windows", () => {
  it("never picks a .cmd or .bat file, which Node cannot start without a shell", () => {
    const dir = tempFolder("gw-wincmd-");
    for (const name of ["godot.cmd", "dotnet.cmd"]) {
      writeFileSync(join(dir, name), "@echo off\r\n");
      chmodSync(join(dir, name), 0o755);
    }
    expect(() => findGodot(undefined, { PATH: dir }, "win32")).toThrow(GodotNotFoundError);
    expect(() => findGodot(join(dir, "godot.cmd"), { PATH: "" }, "win32")).toThrow(/is a batch file.*\.exe/);
    expect(findDotnet({ PATH: dir }, "win32")).toBeUndefined();
    writeFileSync(join(dir, "godot.exe"), "MZ");
    chmodSync(join(dir, "godot.exe"), 0o755);
    expect(findGodot(undefined, { PATH: dir }, "win32")).toBe(join(dir, "godot.exe"));
  });
});

/** True while the process exists and is not a zombie. */
function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3) !== "Z";
  } catch {
    return true;
  }
}

async function until(test: () => boolean, ms = 5000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (test()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return test();
}

/** A "Godot" that starts a child of its own (in its process group) and runs until it is killed; both pids go to `file`. */
const LONG_RUN = (file: string) =>
  `const c = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" }); require("node:fs").writeFileSync(${JSON.stringify(file)}, process.pid + " " + c.pid); setInterval(() => {}, 1000);`;

describe.skipIf(process.platform === "win32")("Godot started in its own process group (MCP calls)", () => {
  it("is stopped with what it started when this process gets SIGTERM, and the signal still ends the process", { timeout: 20_000 }, async () => {
    const before = new Set(process.listeners("SIGTERM"));
    const file = join(tempFolder("gw-group-"), "pids");
    const run = runProcess(process.execPath, ["-e", LONG_RUN(file)], { signal: new AbortController().signal, timeoutMs: 60_000 });
    expect(await until(() => existsSync(file) && readFileSync(file, "utf8").includes(" "))).toBe(true);
    const pids = readFileSync(file, "utf8").split(" ").map(Number);
    const hook = process.listeners("SIGTERM").find((l) => !before.has(l));
    expect(hook).toBeDefined();
    // Another handler that keeps the process alive: the hook then cleans up and leaves the decision to it.
    const keep = () => {};
    process.on("SIGTERM", keep);
    try {
      (hook as (signal: NodeJS.Signals) => void)("SIGTERM");
      expect(await until(() => pids.every((p) => !running(p)))).toBe(true);
      expect((await run).signal).toBe("SIGKILL");
      expect(process.listeners("SIGTERM")).not.toContain(hook);
    } finally {
      process.removeListener("SIGTERM", keep);
    }
    // The next run arms it again.
    const again = new AbortController();
    const next = runProcess(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { signal: again.signal, timeoutMs: 60_000 });
    expect(process.listeners("SIGTERM").filter((l) => !before.has(l))).toHaveLength(1);
    again.abort();
    await expect(next).rejects.toThrow();
  });

  // The whole path in a real process: Node's default SIGTERM ends it without an 'exit' event. Needs `npm run build`.
  const built = join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "check", "process-end.js");
  it.skipIf(!existsSync(built))("leaves no Godot behind when the Godotwright process is terminated", { timeout: 20_000 }, async () => {
    const dir = tempFolder("gw-orphan-");
    const file = join(dir, "pids");
    const main = join(dir, "main.mjs");
    const godot = pathToFileURL(join(dirname(built), "godot.js")).href;
    writeFileSync(
      main,
      `import { runProcess } from ${JSON.stringify(godot)};\nrunProcess(process.execPath, ["-e", ${JSON.stringify(LONG_RUN(file))}], { signal: new AbortController().signal, timeoutMs: 600000 }).catch(() => {});\n`,
    );
    const child = spawn(process.execPath, [main], { stdio: "ignore" });
    const ended = new Promise<NodeJS.Signals | null>((resolve) => child.on("exit", (_code, signal) => resolve(signal)));
    expect(await until(() => existsSync(file) && readFileSync(file, "utf8").includes(" "))).toBe(true);
    const pids = readFileSync(file, "utf8").split(" ").map(Number);
    child.kill("SIGTERM");
    expect(await ended).toBe("SIGTERM");
    const gone = await until(() => pids.every((p) => !running(p)), 10_000);
    for (const pid of pids) {
      if (!running(pid)) continue;
      try {
        process.kill(pid, "SIGKILL");
      } catch (error) {
        // The process can exit between the liveness check and the signal.
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
    }
    expect(gone).toBe(true);
  });
});
