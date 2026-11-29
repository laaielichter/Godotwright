import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runProcess } from "../../src/check/godot.js";
import { rotatedLogs } from "../../src/logs/follow.js";
import { formatGameLog, playCursor, readGameLog } from "../../src/logs/logs.js";
import { gameLogLocation } from "../../src/logs/userdir.js";
import { makeProject, tempFolder } from "../helpers.js";

/** Needs a real Godot 4.7 binary in $GODOT. CI provides one. */
const GODOT = process.env["GODOT"];

const MAIN_GD = [
  "extends Node2D",
  "",
  "var target: Node2D",
  "",
  "func _ready() -> void:",
  '\tif "second" in OS.get_cmdline_user_args():',
  '\t\tpush_error("second run")',
  "\t\treturn",
  "\t_hit()",
  "",
  "func _hit() -> void:",
  "\tprint(target.position)",
  "",
].join("\n");

describe.skipIf(!GODOT)("godot_logs on the log a real Godot game writes", () => {
  it("finds user:// as Godot does, reads a null access back with its call chain, then only the next run's errors", { timeout: 300_000 }, async () => {
    // The name has a character Godot replaces and a trailing period it drops.
    const root = makeProject({
      "project.godot": 'config_version=5\n\n[application]\n\nconfig/name="Logs: Test."\nrun/main_scene="res://main.tscn"\nconfig/features=PackedStringArray("4.7")\n',
      "main.tscn": '[gd_scene load_steps=2 format=3]\n\n[ext_resource type="Script" path="res://main.gd" id="1_main"]\n\n[node name="Main" type="Node2D"]\nscript = ExtResource("1_main")\n',
      "main.gd": MAIN_GD,
    });
    // The game's user:// goes to a temp folder on every OS: HOME (macOS), XDG_DATA_HOME (Linux), APPDATA (Windows).
    const home = tempFolder("gw-logs-home-");
    const env = { HOME: home, XDG_DATA_HOME: join(home, "data"), APPDATA: join(home, "appdata") };
    const where = gameLogLocation(root, { env });
    expect(where.userDir).toMatch(/app_userdata\/Logs- Test$/);
    expect(where.enabled).toBe(true);
    // The user's own run: Godot as it is started outside Godotwright (runGodot would send its log to a temp file).
    const run = (args: string[] = []) => runProcess(GODOT!, ["--headless", "--path", root, "--quit-after", "10", ...(args.length ? ["--", ...args] : [])], { cwd: root, env, timeoutMs: 120_000 });
    const read = (since?: string) => readGameLog(root, { env, now: Date.now() + 5000, ...(since ? { since } : {}) });

    const first = await run();
    expect(first.timedOut).toBe(false);
    const r1 = read();
    console.log(formatGameLog(r1, { where: true }));
    const nullAccess = r1.diagnostics.find((d) => d.severity === "error" && /on a base object of type/.test(d.message));
    expect(nullAccess, `stdout:\n${first.stdout}\nstderr:\n${first.stderr}`).toMatchObject({ file: "res://main.gd", line: 12 });
    expect(nullAccess?.stack).toEqual([
      { function: "_hit", file: "res://main.gd", line: 12 },
      { function: "_ready", file: "res://main.gd", line: 9 },
    ]);

    // The next run rotates the log: the cursor gives only its errors.
    await run(["second"]);
    expect(rotatedLogs(where.logFile).length).toBeGreaterThanOrEqual(1);
    const r2 = read(r1.next);
    console.log(formatGameLog(r2));
    expect(r2.runs.filter((x) => !x.continued).map((x) => x.file)).toEqual(["godot.log"]);
    expect(r2.diagnostics.filter((d) => d.severity === "error").map((d) => [d.message, d.file, d.line])).toEqual([["second run", "res://main.gd", 7]]);

    // A play cursor taken before a run: nothing until that run writes, then its errors.
    const cursor = playCursor(root, { env })!;
    expect(read(cursor).diagnostics).toEqual([]);
    await run();
    const r3 = read(cursor);
    expect(r3.diagnostics.filter((d) => d.severity === "error").map((d) => [d.file, d.line])).toEqual([["res://main.gd", 12]]);
  });
});
