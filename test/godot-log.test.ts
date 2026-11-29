import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { checkProject } from "../src/check/check.js";
import { runGodot, runProcess, withLogFile } from "../src/check/godot.js";
import { CancelledError, withRun } from "../src/check/progress.js";
import { playScene } from "../src/play/play.js";
import { startSession, stopSession } from "../src/session/session.js";
import { runTests } from "../src/test/run.js";
import { DEMO, tempFolder } from "./helpers.js";

/**
 * A stand-in for Godot that logs the way Godot does (main/main.cpp, 4.3 to 4.7): with `--log-file <file>` among its own
 * arguments it writes its output there; without it, a run that is not the editor (--import) or --version writes the
 * project's user://logs/godot.log (here <dir>/user/logs/godot.log) and rotates the one before. Each call is recorded
 * with the log file it wrote and whether that file was there when it ended.
 */
function loggingGodot(behavior: { hang?: boolean } = {}): { bin: string; dir: string; userLog: string } {
  const dir = tempFolder("gw-logging-godot-");
  const bin = join(dir, "godot");
  const userLog = join(dir, "user", "logs", "godot.log");
  writeFileSync(
    bin,
    `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const cut = args.findIndex((a) => a === "--" || a === "++");
const own = cut < 0 ? args : args.slice(0, cut);
const at = own.indexOf("--log-file");
const editor = own.includes("--import") || own.includes("--editor");
let log = null;
if (own.includes("--version")) log = null;
else if (at >= 0) log = own[at + 1];
else if (!editor) {
  log = ${JSON.stringify(userLog)};
  fs.mkdirSync(path.dirname(log), { recursive: true });
  if (fs.existsSync(log)) fs.renameSync(log, log.replace(/\\.log$/, Date.now() + ".log"));
}
const record = () => fs.appendFileSync(${JSON.stringify(join(dir, "calls.log"))}, JSON.stringify({ args, log, written: log !== null && fs.existsSync(log) }) + "\\n");
const out = (stream, text) => {
  process[stream].write(text);
  if (log) fs.appendFileSync(log, text);
};
out("stdout", "Godot Engine v4.7.2.stable.official.fake - https://godotengine.org\\n");
if (own.includes("--version")) { console.log("4.7.2.stable.official.fake"); record(); process.exit(0); }
if (own.includes("--import")) { record(); process.exit(0); }
if (${JSON.stringify(Boolean(behavior.hang))}) { record(); setInterval(() => {}, 1000); return; }
const s = Math.max(own.indexOf("-s"), own.indexOf("--script"));
const scene = args.find((a) => a.startsWith("--gw-scene="));
const xml = own.find((a) => a.startsWith("-gjunit_xml_file="));
if (scene) out("stdout", "GODOTWRIGHT_SESSION_FAILED could not load " + scene.slice(11) + "\\n");
else if (xml) fs.writeFileSync(xml.slice(17), '<testsuites><testsuite name="test/test_a.gd" tests="1"><testcase name="test_one" classname="test/test_a.gd"></testcase></testsuite></testsuites>');
else if (s >= 0 && own[s] === "--script") out("stderr", "GODOTWRIGHT_DONE 3 1 0\\n");
else if (s >= 0) out("stdout", "GODOTWRIGHT_PLAY_DONE\\n");
else out("stdout", "the game ran\\n");
record();
process.exit(scene ? 1 : 0);
`,
  );
  chmodSync(bin, 0o755);
  return { bin, dir, userLog };
}

interface Call {
  args: string[];
  log: string | null;
  written: boolean;
}

const callsOf = (dir: string): Call[] =>
  existsSync(join(dir, "calls.log"))
    ? readFileSync(join(dir, "calls.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Call)
    : [];

/** Every run but --version wrote its log to a temp file of its own, which is gone now. */
function expectTempLogs(calls: Call[]): void {
  const runs = calls.filter((c) => !c.args.includes("--version"));
  expect(runs.length).toBeGreaterThan(0);
  for (const c of runs) {
    expect(c.log).toMatch(new RegExp(`^${tmpdir().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\${sep}godotwright-log-[^\\${sep}]+\\${sep}godot\\.log$`));
    expect(c.written).toBe(true);
    expect(existsSync(c.log!)).toBe(false);
  }
  expect(new Set(runs.map((c) => c.log)).size).toBe(runs.length);
}

function demo(): string {
  const root = tempFolder("gw-log-demo-");
  cpSync(DEMO, root, { recursive: true });
  return root;
}

describe("--log-file among Godot's own arguments", () => {
  it("goes before the game's arguments (-- or ++), else at the end, also after a wrapper and Godot's path", () => {
    expect(withLogFile(["--headless", "--path", "/p", "-s", "res://a.gd", "--", "--gw-port=1"], "/t/godot.log")).toEqual([
      "--headless",
      "--path",
      "/p",
      "-s",
      "res://a.gd",
      "--log-file",
      "/t/godot.log",
      "--",
      "--gw-port=1",
    ]);
    expect(withLogFile(["--path", "/p", "++", "--", "x"], "/t/l")).toEqual(["--path", "/p", "--log-file", "/t/l", "++", "--", "x"]);
    expect(withLogFile(["-a", "-s", "-screen 0 1920x1080x24", "/bin/godot", "--path", "/p"], "/t/l")).toEqual(["-a", "-s", "-screen 0 1920x1080x24", "/bin/godot", "--path", "/p", "--log-file", "/t/l"]);
  });
});

describe("Godot's own log of a Godotwright run", () => {
  it("goes to a temp file that is removed after the run, never to the project's user://logs/godot.log", async () => {
    const { bin, dir, userLog } = loggingGodot();
    const result = await runGodot(bin, ["--headless", "--path", demo(), "--quit-after", "10", "--", "--level=2"]);
    expect(result.stdout).toContain("the game ran");
    const [call] = callsOf(dir);
    // Among Godot's own arguments: the game's (after --) stay as they were.
    expect(call!.args.slice(-4)).toEqual(["--log-file", call!.log, "--", "--level=2"]);
    expectTempLogs(callsOf(dir));
    expect(existsSync(userLog)).toBe(false);
    // Godot started as the user starts it does write the project's log: the stand-in is faithful.
    await runProcess(bin, ["--headless", "--path", demo()]);
    expect(readFileSync(userLog, "utf8")).toContain("the game ran");
  });

  it("leaves --version and a log file the caller names alone; dotnet goes through runProcess with its arguments as given", async () => {
    const { bin, dir } = loggingGodot();
    const own = join(tempFolder("gw-own-log-"), "mine.log");
    await runGodot(bin, ["--headless", "--version"]);
    await runGodot(bin, ["--headless", "--path", demo(), "--log-file", own]);
    expect(callsOf(dir).map((c) => c.args.filter((a) => a === "--log-file").length)).toEqual([0, 1]);
    expect(callsOf(dir)[1]!.log).toBe(own);
    expect(readFileSync(own, "utf8")).toContain("the game ran");
    await runProcess(bin, ["build", "x.csproj"]);
    expect(callsOf(dir)[2]!.args).toEqual(["build", "x.csproj"]);
  });

  it("is removed after a timeout, after a cancel, and when Godot does not start", async () => {
    const hang = loggingGodot({ hang: true });
    const root = demo();
    // A temp folder of this test's own, so no other run's log folder is counted.
    const temp = tempFolder("gw-log-tmp-");
    const before = process.env["TMPDIR"];
    process.env["TMPDIR"] = temp;
    try {
      const timedOut = await runGodot(hang.bin, ["--headless", "--path", root], { timeoutMs: 1000 });
      expect(timedOut.timedOut).toBe(true);
      const controller = new AbortController();
      const cancelled = withRun({ signal: controller.signal }, () => runGodot(hang.bin, ["--headless", "--path", root], { timeoutMs: 60_000 }));
      for (let i = 0; i < 200 && callsOf(hang.dir).length < 2; i++) await new Promise((r) => setTimeout(r, 25));
      controller.abort();
      await expect(cancelled).rejects.toBeInstanceOf(CancelledError);
      await expect(runGodot(join(hang.dir, "missing-godot"), ["--headless"])).rejects.toThrow(/ENOENT/);
      expectTempLogs(callsOf(hang.dir));
      expect(readdirSync(temp)).toEqual([]);
    } finally {
      if (before === undefined) delete process.env["TMPDIR"];
      else process.env["TMPDIR"] = before;
    }
  });

  it("godot_check (import, checker, run), godot_play and godot_test runs leave the project's log alone", async () => {
    const { bin, dir, userLog } = loggingGodot();
    const root = demo();
    const checked = await checkProject(root, { godot: bin, runFrames: 10 });
    expect(checked.steps.map((s) => s.name)).toEqual(["import", "check", "run"]);
    const played = await playScene(root, { godot: bin, import: false });
    expect(played.scene).toBe("res://scenes/main.tscn");
    mkdirSync(join(root, "addons", "gut"), { recursive: true });
    writeFileSync(join(root, "addons", "gut", "gut_cmdln.gd"), "extends SceneTree\n");
    mkdirSync(join(root, "test"), { recursive: true });
    const tested = await runTests(root, { godot: bin, import: false });
    expect(tested).toMatchObject({ framework: "gut", tests: 1, passed: 1 });
    expect(callsOf(dir).length).toBeGreaterThanOrEqual(5);
    expectTempLogs(callsOf(dir));
    expect(existsSync(userLog)).toBe(false);
  });

  it("of a godot_session game is a file of the session, removed when the start fails or the session stops", async () => {
    const { bin, dir, userLog } = loggingGodot();
    const root = demo();
    await expect(startSession(root, { godot: bin, import: false })).rejects.toThrow("the game did not start: could not load res://scenes/main.tscn");
    const game = callsOf(dir).find((c) => c.args.some((a) => a.startsWith("--gw-scene=")))!;
    const file = join(root, ".godot", "godotwright", "session-godot.log");
    expect(game.log).toBe(file);
    expect(game.written).toBe(true);
    // Before the game's own arguments, so Godot reads it.
    expect(game.args.indexOf("--log-file")).toBe(game.args.indexOf("--") - 2);
    expect(existsSync(userLog)).toBe(false);
    // "wx" fails if the log is there: the session left none behind, and the write cannot race a check.
    writeFileSync(file, "left from a session that stopped itself\n", { flag: "wx" });
    await stopSession(root);
    expect(existsSync(file)).toBe(false);
  });
});
