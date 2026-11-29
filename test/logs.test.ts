import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { appendFileSync, copyFileSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createServer as createNetServer, type Socket } from "node:net";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BRIDGE_FILE, editorCall } from "../src/editor/bridge.js";
import { formatEditorResult } from "../src/editor/format.js";
import { parseProjectSettings } from "../src/godot/project-settings.js";
import { LogCursorError, decodeCursor, encodeCursor, rotatedLogs } from "../src/logs/follow.js";
import { formatGameLog, gameLogData, logProblem, playCursor, readGameLog, waitGameLog } from "../src/logs/logs.js";
import { effectiveSetting, gameFeatures, gameLogLocation, godotDataPath, godotSafeDirName, userDataDir } from "../src/logs/userdir.js";
import { createServer } from "../src/mcp/server.js";
import { makeProject, runCli, tempFolder } from "./helpers.js";

const settings = (text: string) => new Map(Object.entries(parseProjectSettings(`config_version=5\n\n${text}`).values));
const LINUX = { platform: "linux" as const, env: { HOME: "/home/ada" } };
const WINDOWS = { platform: "win32" as const, env: { APPDATA: "C:\\Users\\ada\\AppData\\Roaming" } };
const MACOS = { platform: "darwin" as const, env: { HOME: "/Users/ada" } };

describe("user:// as Godot finds it (OS::get_user_data_dir)", () => {
  it("cleans a project name as OS::get_safe_dir_name does", () => {
    expect(godotSafeDirName("My Game: Part 2?")).toBe("My Game- Part 2-");
    expect(godotSafeDirName('a*b"c<d>e|f')).toBe("a-b-c-d-e-f");
    expect(godotSafeDirName("Space/Race\\II")).toBe("Space-Race-II");
    expect(godotSafeDirName(" \t Spaced Out \n")).toBe("Spaced Out");
    // Only characters up to code 32 are stripped; a no-break space stays.
    expect(godotSafeDirName("\u00a0Odd")).toBe("\u00a0Odd");
    expect(godotSafeDirName(".")).toBe("dot");
    expect(godotSafeDirName("..")).toBe("twodots");
    // Trailing periods go on every OS (godot-mcp-pro #21/#39 missed this); "..." becomes empty.
    expect(godotSafeDirName("Game v1.0.")).toBe("Game v1.0");
    expect(godotSafeDirName("Wait...")).toBe("Wait");
    expect(godotSafeDirName("...")).toBe("");
    expect(godotSafeDirName("..hidden")).toBe("..hidden");
  });

  it("keeps folders in a custom user dir name but never ..", () => {
    expect(godotSafeDirName("Studio\\Game//Saves", true)).toBe("Studio/Game/Saves");
    expect(godotSafeDirName("../escape", true)).toBe("-/escape");
    expect(godotSafeDirName("a..b: c.", true)).toBe("a-b- c");
  });

  it("uses the OS folder of each platform", () => {
    const values = settings('[application]\n\nconfig/name="Demo Game"\n');
    expect(userDataDir(values, LINUX).dir).toBe("/home/ada/.local/share/godot/app_userdata/Demo Game");
    expect(userDataDir(values, WINDOWS).dir).toBe("C:/Users/ada/AppData/Roaming/Godot/app_userdata/Demo Game");
    expect(userDataDir(values, MACOS).dir).toBe("/Users/ada/Library/Application Support/Godot/app_userdata/Demo Game");
    expect(userDataDir(values, { platform: "freebsd", env: { HOME: "/home/ada" } }).dir).toBe("/home/ada/.local/share/godot/app_userdata/Demo Game");
  });

  it("follows XDG_DATA_HOME on Linux, as the XDG spec and os_linuxbsd.cpp say", () => {
    expect(godotDataPath("linux", { HOME: "/home/ada", XDG_DATA_HOME: "/data" })).toBe("/data");
    // A relative XDG_DATA_HOME is ignored.
    expect(godotDataPath("linux", { HOME: "/home/ada", XDG_DATA_HOME: "data" })).toBe("/home/ada/.local/share");
    expect(godotDataPath("linux", { XDG_CONFIG_HOME: "/cfg" })).toBe("/cfg");
    expect(godotDataPath("linux", {})).toBe(".");
    expect(godotDataPath("win32", {})).toBe(".");
    expect(godotDataPath("darwin", { HOME: "/Users/ada", XDG_DATA_HOME: "/data" })).toBe("/Users/ada/Library/Application Support");
  });

  it("uses the custom user dir, the name when it is empty, and [unnamed project] without a name", () => {
    const custom = settings('[application]\n\nconfig/name="Demo Game"\nconfig/use_custom_user_dir=true\nconfig/custom_user_dir_name="Studio/Demo: Saves."\n');
    expect(userDataDir(custom, LINUX).dir).toBe("/home/ada/.local/share/Studio/Demo- Saves");
    expect(userDataDir(custom, WINDOWS).dir).toBe("C:/Users/ada/AppData/Roaming/Studio/Demo- Saves");
    const noName = settings('[application]\n\nconfig/name="Demo Game"\nconfig/use_custom_user_dir=true\n');
    expect(userDataDir(noName, MACOS).dir).toBe("/Users/ada/Library/Application Support/Demo Game");
    expect(userDataDir(settings("[application]\n\nconfig/features=PackedStringArray(\"4.7\")\n"), LINUX).dir).toBe("/home/ada/.local/share/godot/app_userdata/[unnamed project]");
    // The custom dir is only used with a name: Godot checks the name first.
    expect(userDataDir(settings('[application]\n\nconfig/name="..."\nconfig/use_custom_user_dir=true\nconfig/custom_user_dir_name="X"\n'), LINUX).dir).toBe("/home/ada/.local/share/godot/app_userdata/[unnamed project]");
  });

  it("applies feature overrides in the order they are set, the .pc default after the project's own", () => {
    const values = settings('[application]\n\nconfig/name="Demo"\nconfig/name.windows="Demo Win"\n');
    expect(userDataDir(values, WINDOWS).dir).toBe("C:/Users/ada/AppData/Roaming/Godot/app_userdata/Demo Win");
    expect(userDataDir(values, LINUX).dir).toBe("/home/ada/.local/share/godot/app_userdata/Demo");
    const linux = gameFeatures("linux", "x64");
    expect([...linux]).toEqual(expect.arrayContaining(["pc", "linux", "linuxbsd", "debug", "editor", "x86_64", "64"]));
    expect(effectiveSetting(settings(""), "debug/file_logging/enable_file_logging", linux)).toEqual({ value: true, key: "debug/file_logging/enable_file_logging.pc", set: false });
    // The base value alone does not switch off the desktop default.
    expect(effectiveSetting(settings("[debug]\n\nfile_logging/enable_file_logging=false\n"), "debug/file_logging/enable_file_logging", linux).value).toBe(true);
    expect(effectiveSetting(settings("[debug]\n\nfile_logging/enable_file_logging.pc=false\n"), "debug/file_logging/enable_file_logging", linux)).toEqual({ value: false, key: "debug/file_logging/enable_file_logging.pc", set: true });
    expect(effectiveSetting(settings("[debug]\n\nfile_logging/enable_file_logging.linux=false\n"), "debug/file_logging/enable_file_logging", linux).value).toBe(false);
    expect(effectiveSetting(settings("[debug]\n\nfile_logging/enable_file_logging.linux=false\n"), "debug/file_logging/enable_file_logging", gameFeatures("win32", "x64")).value).toBe(true);
  });
});

describe("where the game's log is", () => {
  it("is user://logs/godot.log with 5 files, on by default on desktops", () => {
    const root = makeProject({ "project.godot": 'config_version=5\n\n[application]\n\nconfig/name="Demo Game"\n' });
    const l = gameLogLocation(root, LINUX);
    expect(l).toMatchObject({ logFile: "/home/ada/.local/share/godot/app_userdata/Demo Game/logs/godot.log", logPath: "user://logs/godot.log", enabled: true, maxFiles: 5, settingsFiles: ["project.godot"] });
    expect(l.enabledBy).toBe("debug/file_logging/enable_file_logging.pc=true (default)");
  });

  it("reads log_path, max_log_files, override.cfg and --log-file in the editor's run arguments", () => {
    const root = makeProject({
      "project.godot": 'config_version=5\n\n[application]\n\nconfig/name="Demo Game"\n\n[debug]\n\nfile_logging/log_path="user://game/run.log"\nfile_logging/max_log_files=1\nfile_logging/enable_file_logging.pc=false\n',
      "override.cfg": '[application]\n\nconfig/name="Overridden"\n',
    });
    const l = gameLogLocation(root, LINUX);
    expect(l).toMatchObject({ logFile: "/home/ada/.local/share/godot/app_userdata/Overridden/game/run.log", enabled: false, maxFiles: 1, settingsFiles: ["project.godot", "override.cfg"] });
    expect(l.enabledBy).toBe("debug/file_logging/enable_file_logging.pc=false");
    writeFileSync(join(root, "override.cfg"), '[editor]\n\nrun/main_run_args="--verbose --log-file \\"/tmp/my game.log\\""\n');
    expect(gameLogLocation(root, LINUX)).toMatchObject({ logFile: "/tmp/my game.log", enabled: true, maxFiles: 1, logFileArg: "/tmp/my game.log" });
    writeFileSync(join(root, "override.cfg"), '[debug]\n\nfile_logging/log_path="res://logs/godot.log"\n');
    expect(gameLogLocation(root, LINUX).logFile).toBe(join(root, "logs/godot.log"));
  });

  it("skips override.cfg when the project disables overrides", () => {
    const root = makeProject({
      "project.godot": 'config_version=5\n\n[application]\n\nconfig/name="Demo Game"\nconfig/disable_project_settings_override=true\n',
      "override.cfg": '[application]\n\nconfig/name="Overridden"\n',
    });
    expect(gameLogLocation(root, LINUX).userDir).toBe("/home/ada/.local/share/godot/app_userdata/Demo Game");
  });
});

/** Real Godot 4.7.2 lines: a null access in _hit called from _ready, then push_warning. */
const HEADER = "Godot Engine v4.7.2.stable.official.71f334935 - https://godotengine.org\nVulkan 1.3.280 - Forward+ - Using Device #0: Test GPU\n\n";
const NULL_ACCESS = [
  "SCRIPT ERROR: Invalid access to property or key 'position' on a base object of type 'Nil'.",
  "          at: _hit (res://main.gd:10)",
  "          GDScript backtrace (most recent call first):",
  "              [0] _hit (res://main.gd:10)",
  "              [1] _ready (res://main.gd:6)",
  "",
].join("\n");
const WARNING = ["USER WARNING: low health", "   at: push_warning (core/variant/variant_utility.cpp:1130)", "   GDScript backtrace (most recent call first):", "       [0] _ready (res://main.gd:7)", ""].join("\n");
const PUSH_ERROR = ["USER ERROR: second run broke", "   at: push_error (core/variant/variant_utility.cpp:1111)", "   GDScript backtrace (most recent call first):", "       [0] _ready (res://other.gd:3)", ""].join("\n");

const PAST = Date.now() / 1000 - 120;
const LATER = () => Date.now() + 60_000;

function game(projectExtra = "") {
  const root = makeProject({ "project.godot": `config_version=5\n\n[application]\n\nconfig/name="Logs Test"\n${projectExtra}` });
  const user = tempFolder("gw-user-");
  mkdirSync(join(user, "logs"));
  const log = join(user, "logs", "godot.log");
  /** Writes the log as a finished run would leave it (not written to in the last second). */
  const write = (text: string, mtime = PAST) => {
    writeFileSync(log, text);
    utimesSync(log, mtime, mtime);
  };
  /** What RotatedFileLogger does at a game's start: copy the log aside, then empty it for the new run. */
  const rotate = (stamp: string, next: string, mtime = PAST + 10) => {
    copyFileSync(log, join(user, "logs", `godot${stamp}.log`));
    write(next, mtime);
  };
  const read = (since?: string, now = LATER()) => readGameLog(root, { userDir: user, now, ...(since ? { since } : {}) });
  return { root, user, log, write, rotate, read };
}

describe("reading the game's log", () => {
  it("parses the newest run into file:line, message, function and call chain", () => {
    const g = game();
    g.write(HEADER + "start\n" + NULL_ACCESS + WARNING);
    const r = g.read();
    expect(r.diagnostics).toMatchObject([
      { severity: "error", file: "res://main.gd", line: 10, message: "Invalid access to property or key 'position' on a base object of type 'Nil'.", stack: [{ function: "_hit", line: 10 }, { function: "_ready", file: "res://main.gd", line: 6 }] },
      { severity: "warning", file: "res://main.gd", line: 7, message: "low health" },
    ]);
    const text = formatGameLog(r);
    expect(text).toContain(`log: ${g.log}`);
    expect(text).toContain("newest run: godot.log");
    expect(text).toContain("1 error, 1 warning:");
    expect(text).toContain("res://main.gd:10: error: Invalid access to property or key 'position' on a base object of type 'Nil'.\n    called from res://main.gd:6 _ready()");
    expect(text).toContain("a GDScript runtime error (SCRIPT ERROR) stops a game started from the editor in the editor's debugger at that line");
    expect(text).toMatch(/next: since \d+\.[0-9a-f]{8}\./);
    const data = gameLogData(r);
    expect(data["errors"]).toMatchObject([{ severity: "error", file: "res://main.gd", line: 10, function: "_hit" }, { severity: "warning" }]);
  });

  it("returns only what is new since the cursor, and nothing twice", () => {
    const g = game();
    g.write(HEADER + NULL_ACCESS);
    const first = g.read();
    expect(first.diagnostics).toHaveLength(1);
    expect(g.read(first.next).diagnostics).toEqual([]);
    expect(formatGameLog(g.read(first.next))).toContain("no new errors or warnings in the game's log");
    appendFileSync(g.log, WARNING);
    const second = g.read(first.next);
    expect(second.diagnostics.map((d) => d.message)).toEqual(["low health"]);
    expect(second.runs).toMatchObject([{ file: "godot.log", continued: true }]);
    expect(formatGameLog(second)).toMatch(/the cursor's run went on \(godot\.log, from byte \d+\)\n/);
  });

  it("follows Godot's rotation: the rest of the old run from its copy, then the new runs", () => {
    const g = game();
    g.write(HEADER + NULL_ACCESS);
    const cursor = g.read().next;
    // The old run logs one more thing, then two more runs start before the next call.
    appendFileSync(g.log, WARNING);
    g.rotate("2026-11-28T12.00.00", HEADER + "run 2\n");
    g.rotate("2026-11-28T12.05.00", HEADER + "run 3\n" + PUSH_ERROR);
    expect(rotatedLogs(g.log).map((r) => r.stamp)).toEqual(["2026-11-28T12.00.00", "2026-11-28T12.05.00"]);
    const r = g.read(cursor);
    expect(r.runs.map((x) => [x.file, x.continued])).toEqual([
      ["godot2026-11-28T12.00.00.log", true],
      ["godot2026-11-28T12.05.00.log", false],
      ["godot.log", false],
    ]);
    expect(r.diagnostics.map((d) => d.message)).toEqual(["low health", "second run broke"]);
    const text = formatGameLog(r);
    expect(text).toMatch(/the cursor's run went on \(godot2026-11-28T12\.00\.00\.log, from byte \d+\); 2 new runs since the cursor: godot2026-11-28T12\.05\.00\.log, godot\.log/);
    expect(text).toContain("run godot.log: 1 error, 0 warnings");
    // push_error does not stop the game in the debugger; only a GDScript runtime error does.
    expect(text).not.toContain("editor's debugger");
    expect(text).toContain("res://other.gd:3: error: second run broke");
    // The next cursor is at the end of the live log.
    expect(g.read(r.next).diagnostics).toEqual([]);
    appendFileSync(g.log, NULL_ACCESS);
    expect(g.read(r.next).diagnostics.map((d) => d.line)).toEqual([10]);
  });

  it("does not read the old run twice in the moment between Godot's copy and the emptying of the log", () => {
    const g = game();
    g.write(HEADER + NULL_ACCESS);
    const cursor = g.read().next;
    // The copy is made, the log is not emptied yet: it still holds the copied run and is older than the copy.
    copyFileSync(g.log, join(g.user, "logs", "godot2026-11-28T12.00.00.log"));
    utimesSync(g.log, PAST - 5, PAST - 5);
    const between = g.read(cursor);
    expect(between.runs.map((x) => x.file)).toEqual(["godot2026-11-28T12.00.00.log"]);
    expect(between.diagnostics).toEqual([]);
    g.write(HEADER + PUSH_ERROR, PAST + 20);
    const after = g.read(between.next);
    expect(after.runs.filter((x) => !x.continued).map((x) => x.file)).toEqual(["godot.log"]);
    expect(after.diagnostics.map((d) => d.message)).toEqual(["second run broke"]);
  });

  it("lists up to the limit and counts the rest", () => {
    const g = game();
    g.write(HEADER + NULL_ACCESS + WARNING + PUSH_ERROR);
    const text = formatGameLog(g.read(), { limit: 1 });
    expect(text).toContain("2 errors, 1 warning:");
    expect(text).toContain("+2 more (raise limit)");
  });

  it("says so when the run of the cursor was rotated away, and shows the runs that are left", () => {
    const g = game();
    g.write(HEADER + "run 1\n");
    const cursor = g.read().next;
    g.rotate("2026-11-28T12.00.00", "Godot Engine v4.7.2 (run 2)\n");
    g.rotate("2026-11-28T12.01.00", HEADER + NULL_ACCESS);
    rmSync(join(g.user, "logs", "godot2026-11-28T12.00.00.log"));
    const r = g.read(cursor);
    expect(r.notes.join("\n")).toMatch(/the run the cursor was in is gone \(each run keeps at most 5 log files/);
    expect(r.runs.map((x) => x.file)).toEqual(["godot2026-11-28T12.01.00.log", "godot.log"]);
    expect(r.diagnostics.map((d) => d.line)).toEqual([10]);
  });

  it("sees a new run without rotation (max_log_files=1) when the log got shorter", () => {
    const g = game("\n[debug]\n\nfile_logging/max_log_files=1\n");
    g.write(HEADER + "a long first run\n".repeat(20) + WARNING);
    const cursor = g.read().next;
    g.write(HEADER + NULL_ACCESS);
    const r = g.read(cursor);
    expect(r.runs).toMatchObject([{ file: "godot.log", continued: false, from: 0 }]);
    expect(r.diagnostics.map((d) => d.line)).toEqual([10]);
  });

  it("reads the log of a run of Godotwright's own tools as theirs, and shows the user's run before it", () => {
    const g = game();
    g.write(HEADER + NULL_ACCESS);
    g.rotate("2026-11-28T12.00.00", HEADER + "GODOTWRIGHT_BEGIN res://main.tscn\n" + PUSH_ERROR + "GODOTWRIGHT_END res://main.tscn\n");
    const r = g.read();
    expect(r.runs.map((x) => [x.file, x.tool])).toEqual([
      ["godot2026-11-28T12.00.00.log", false],
      ["godot.log", true],
    ]);
    expect(r.diagnostics.map((d) => d.message)).toEqual([expect.stringContaining("Invalid access")]);
    expect(formatGameLog(r)).toContain("skipped 1 run of Godotwright's own headless tools");
  });

  it("holds back an error the game may still be writing, and returns it once it is complete", () => {
    const g = game();
    const now = Date.now();
    g.write(HEADER + WARNING + "SCRIPT ERROR: Invalid access to property or key 'position' on a base object of type 'Nil'.\n", now / 1000);
    const first = g.read(undefined, now + 200);
    expect(first.diagnostics.map((d) => d.message)).toEqual(["low health"]);
    appendFileSync(g.log, "          at: _hit (res://main.gd:10)\n          GDScript backtrace (most recent call first):\n              [0] _hit (res://main.gd:10)\n");
    const second = g.read(first.next);
    expect(second.diagnostics).toMatchObject([{ file: "res://main.gd", line: 10, stack: [{ function: "_hit" }] }]);
  });

  it("does not take a line the game has not finished", () => {
    const g = game();
    const now = Date.now();
    g.write(HEADER + "USER ERROR: half a li", now / 1000);
    expect(g.read(undefined, now + 100).diagnostics).toEqual([]);
    // Once nothing writes to it any more, the last line counts even without a newline.
    expect(g.read(undefined, now + 5000).diagnostics.map((d) => d.message)).toEqual(["half a li"]);
  });

  it("names the setting when file logging is off, and says when there is no log yet", () => {
    const off = game("\n[debug]\n\nfile_logging/enable_file_logging.pc=false\n");
    const r = off.read();
    const problem = logProblem(r) ?? "";
    expect(problem).toContain("the game writes no log file: debug/file_logging/enable_file_logging.pc=false");
    expect(problem).toContain("set debug/file_logging/enable_file_logging.pc to true");
    expect(formatGameLog(r)).toContain("Turn it on");
    const none = game();
    const empty = none.read();
    expect(logProblem(empty)).toMatch(/^no log yet at .*godot\.log: the game has not run since file logging is on/);
  });

  it("refuses a cursor it did not make", () => {
    const g = game();
    g.write(HEADER);
    expect(() => g.read("12")).toThrow(LogCursorError);
    expect(() => g.read("abc.def.1.2.p.x")).toThrow(/not a cursor of godot_logs/);
    const c = { offset: 12, fp: "0123abcd", t: 1764331200000, ino: "1x2", play: true, last: "2026-11-28T12.00.00" };
    expect(decodeCursor(encodeCursor(c))).toEqual(c);
    expect(decodeCursor(encodeCursor({ ...c, last: "", play: false, fp: "0", offset: 0 }))).toEqual({ ...c, last: "", play: false, fp: "0", offset: 0 });
  });
});

describe("the run the editor starts (play cursor)", () => {
  it("ignores the log while it is older than the play start, then reads the new run", () => {
    const g = game();
    g.write(HEADER + NULL_ACCESS);
    const start = Date.now();
    const cursor = playCursor(g.root, { userDir: g.user, now: start })!;
    expect(decodeCursor(cursor)).toMatchObject({ play: true, t: start });
    const before = g.read(cursor, start + 2000);
    expect(before.diagnostics).toEqual([]);
    expect(before.waitingSince).toBe(start);
    expect(formatGameLog(before)).toMatch(/the game started at \d\d:\d\d:\d\d has not written to its log yet/);
    // The cursor stays a play cursor until the game writes.
    expect(before.next).toBe(cursor);
    g.rotate("2026-11-28T12.00.00", HEADER + PUSH_ERROR, start / 1000 + 1);
    const after = g.read(cursor, start + 5000);
    expect(after.waitingSince).toBeUndefined();
    expect(after.diagnostics.map((d) => d.message)).toEqual(["second run broke"]);
  });

  it("without rotation, takes what was written after the play start as the new run, even when it starts the same", () => {
    const g = game("\n[debug]\n\nfile_logging/max_log_files=1\n");
    g.write(HEADER + NULL_ACCESS);
    const start = Date.now();
    const cursor = playCursor(g.root, { userDir: g.user, now: start })!;
    g.write(HEADER + NULL_ACCESS, start / 1000 + 1);
    const r = g.read(cursor, start + 5000);
    expect(r.runs).toMatchObject([{ continued: false, from: 0 }]);
    expect(r.diagnostics.map((d) => d.line)).toEqual([10]);
  });

  it("is not made when the game writes no log", () => {
    const g = game("\n[debug]\n\nfile_logging/enable_file_logging.pc=false\n");
    expect(playCursor(g.root, { userDir: g.user })).toBeUndefined();
  });

  it("waits for the first error when asked", async () => {
    const g = game();
    g.write(HEADER);
    const cursor = g.read().next;
    setTimeout(() => appendFileSync(g.log, WARNING + "\n"), 150);
    const r = await waitGameLog(g.root, { userDir: g.user, since: cursor, waitMs: 5000, pollMs: 50 });
    expect(r.diagnostics.map((d) => d.message)).toEqual(["low health"]);
  });
});

describe("godotwright logs and godot_logs", () => {
  it("prints the errors with exit code 1, JSON with --json, and nothing new with --since", async () => {
    const g = game();
    g.write(HEADER + NULL_ACCESS);
    const run = await runCli(["logs", g.root, "--user-dir", g.user, "--where"]);
    expect(run.exitCode).toBe(1);
    expect(run.output).toContain(`user://: ${g.user}`);
    expect(run.output).toContain("file logging: on (debug/file_logging/enable_file_logging.pc=true (default))");
    expect(run.output).toContain("res://main.gd:10: error: Invalid access");
    const since = /next: --since (\S+)/.exec(run.output)![1]!;
    const again = await runCli(["logs", g.root, "--user-dir", g.user, "--since", since]);
    expect(again.exitCode).toBe(0);
    expect(again.output).toContain("no new errors or warnings");
    const json = JSON.parse((await runCli(["logs", g.root, "--user-dir", g.user, "--json"])).output) as { ok: boolean; errors: { file: string; line: number; function: string }[] };
    expect(json.ok).toBe(true);
    expect(json.errors[0]).toMatchObject({ file: "res://main.gd", line: 10, function: "_hit" });
  });

  it("answers over MCP, and as an error result when the game writes no log", async () => {
    const g = game();
    g.write(HEADER + NULL_ACCESS);
    const server = createServer({ root: g.root, godot: "/no/such/godot" });
    const client = new Client({ name: "test", version: "1.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    try {
      const r = (await client.callTool({ name: "godot_logs", arguments: { user_dir: g.user } })) as { content: { text: string }[]; isError?: boolean };
      expect(r.isError).toBeFalsy();
      expect(r.content[0]!.text).toContain("res://main.gd:10: error: Invalid access");
      const bad = (await client.callTool({ name: "godot_logs", arguments: { user_dir: g.user, since: "nonsense" } })) as { content: { text: string }[]; isError?: boolean };
      expect(bad.isError).toBe(true);
      writeFileSync(join(g.root, "override.cfg"), "[debug]\n\nfile_logging/enable_file_logging.pc=false\n");
      const off = (await client.callTool({ name: "godot_logs", arguments: { user_dir: g.user } })) as { content: { text: string }[]; isError?: boolean };
      expect(off.isError).toBe(true);
      expect(off.content[0]!.text).toContain("debug/file_logging/enable_file_logging.pc=false");
    } finally {
      await Promise.all([client.close(), server.close()]);
    }
  });

  it("gets a play cursor from godot_editor play, and points from the editor's errors to godot_logs", async () => {
    const root = makeProject({ "project.godot": 'config_version=5\n\n[application]\n\nconfig/name="Godotwright Logs Bridge Test"\n', ".gitignore": ".godot/\n" });
    const token = "0123456789abcdef0123456789abcdef";
    const sockets: Socket[] = [];
    const server = createNetServer((socket) => {
      sockets.push(socket);
      socket.on("data", (chunk) => {
        const request = JSON.parse(chunk.toString("utf8").trim()) as { id: string; op: string };
        socket.write(`${JSON.stringify({ id: request.id, ok: true, result: { mode: "main", scene: "res://main.tscn", playing: true } })}\n`);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    mkdirSync(join(root, ".godot"), { recursive: true });
    writeFileSync(join(root, ...BRIDGE_FILE.split("/")), JSON.stringify({ port, token }));
    try {
      const result = (await editorCall(root, "play")) as Record<string, unknown>;
      expect(result).toMatchObject({ playing: true, log_cursor: expect.stringMatching(/^\d+\.(?:0|[0-9a-f]{8})\.[0-9a-z]+\.[0-9a-z]+\.p\./) });
      const text = formatEditorResult("play", result);
      expect(text).toContain("playing res://main.tscn (main)");
      expect(text).toContain(`godot_logs since ${String(result["log_cursor"])} reads them from its log file`);
    } finally {
      for (const s of sockets) s.destroy();
      await new Promise((resolve) => server.close(resolve));
    }
    const errors = formatEditorResult("errors", { supported: true, errors: [], next: 3, more: 0, dropped: 0, game_errors: "Errors of a game started from the editor ... Use godot_session" });
    expect(errors).toContain("godot_logs reads them from the game's log file");
    expect(errors).not.toContain("godot_session");
  });
});
