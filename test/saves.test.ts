import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { callDriver, isCall, parseCall, sameValue, watchParts } from "../src/play/calls.js";
import type { PlayOptions, PlayReport } from "../src/play/play.js";
import { damages } from "../src/saves/damage.js";
import { formatSaves, savesReport } from "../src/saves/saves.js";
import { readOnlyRefusal } from "../src/mcp/toolsets.js";
import { tempFolder } from "./helpers.js";

describe("calls into a running game", () => {
  it("reads autoloads, node paths, the scene root and a frame", () => {
    expect(parseCall("SaveManager.save_game()", 9)).toEqual({ frame: 9, node: "SaveManager", method: "save_game", args: "" });
    expect(parseCall('30 Level/Door.open("a b", [1, -2.5], {"k": true})', 9)).toEqual({ frame: 30, node: "Level/Door", method: "open", args: '"a b", [1, -2.5], {"k": true}' });
    expect(parseCall("start()", 9)).toMatchObject({ node: ".", method: "start" });
    expect(isCall("30 press quick_save")).toBe(false);
  });

  it("takes plain values only, so a call cannot carry code", () => {
    for (const args of ['OS.execute("x", [])', "get_tree()", "a", '"x" % y', '"open', '"a"; quit()', "func(): pass"]) expect(() => parseCall(`Game.go(${args})`, 0), args).toThrow(/plain values/);
    expect(parseCall("Game.go(Vector2(1, 2), 1e3, null)", 0).args).toBe("Vector2(1, 2), 1e3, null");
  });

  it("writes names as text in the driver", () => {
    const { vars } = callDriver([parseCall('3 A.b("x")', 0)], ["Player.position.x"], [{ frame: 4, name: "saved" }]);
    expect(vars).toContain('var CALLS: Array = [[3, "A", "b", ["x"]]]');
    expect(vars).toContain('["Player.position.x", "Player", "position:x"]');
  });

  it("compares values as they come back from a text file", () => {
    expect(sameValue("Vector2(1.5, 2)", "Vector2(1.500001, 2)")).toBe(true);
    expect(sameValue("Vector2(1.5, 2)", "Vector2(1.6, 2)")).toBe(false);
    expect(sameValue("7", "7.0")).toBe(true);
    expect(sameValue('"a"', '"b"')).toBe(false);
    expect(sameValue("1", undefined)).toBe(false);
    expect(watchParts("Player")).toBeUndefined();
  });
});

describe("damaged save files", () => {
  const names = (text: string | Buffer) => damages(Buffer.from(text as string)).map((d) => d.name);

  it("breaks JSON as a crash, an older version and an edit do", () => {
    expect(names('{"coins":7,"level":"forest"}')).toEqual([
      "missing",
      "empty",
      "cut in half",
      "garbled",
      "a list instead of an object",
      'without "coins"',
      '"coins" is null',
      '"coins" is a text',
      'without "level"',
      '"level" is null',
      '"level" is a number',
    ]);
    const without = damages(Buffer.from('{"coins":7,"level":"forest"}')).find((d) => d.name === 'without "coins"')!;
    expect(JSON.parse(without.bytes!.toString())).toEqual({ level: "forest" });
  });

  it("takes keys out of a ConfigFile, but not half of a value over several lines", () => {
    const text = '[player]\n\nhealth=100\nitems={\n"a": 1\n}\n\n[world]\n\nseed=4\n';
    expect(names(text).slice(4)).toEqual(["without player/health", "without world/seed"]);
    expect(damages(Buffer.from(text)).find((d) => d.name === "without world/seed")!.bytes!.toString()).not.toContain("seed");
  });

  it("damages other formats as bytes, the same way every time", () => {
    const binary = Buffer.from([0xff, 0, 1, 2, 3, 200]);
    expect(damages(binary).map((d) => d.name)).toEqual(["missing", "empty", "cut in half", "garbled"]);
    expect(damages(binary)[3]!.bytes).toEqual(damages(binary)[3]!.bytes);
    expect(names("")).toEqual(["missing", "garbled"]);
  });
});

/** Stands in for Godot: writes {"coins": 7} on the first run and reads the file on every other, as `read` says. */
function game(read: (file: string) => { coins?: string; error?: string }) {
  const seen: string[] = [];
  const play = async (_path: string, options: PlayOptions = {}): Promise<PlayReport> => {
    const file = join(options.userData!, "godot", "app_userdata", "Game", "save.json");
    const base = { scene: "res://main.tscn", frames: 120, fps: 60, steps: [], watch: [], samples: [], output: "", warnings: [], finished: true, exit: { code: 0, timedOut: false } };
    if (options.driver!.vars.includes('"saved"')) {
      mkdirSync(dirname(file), { recursive: true });
      mkdirSync(join(dirname(file), "logs"));
      writeFileSync(join(dirname(file), "logs", "godot.log"), "log");
      writeFileSync(file, '{"coins":7}');
      return { ...base, diagnostics: [], data: [{ snap: "saved", values: { "State.coins": "7" } }] } as unknown as PlayReport;
    }
    const text = existsSync(file) ? readFileSync(file, "utf8") : "<gone>";
    seen.push(text);
    const { coins = "0", error } = read(text);
    return { ...base, diagnostics: error ? [{ severity: "error", source: "script", file: "res://save.gd", line: 9, message: error }] : [], data: [{ snap: "loaded", values: { "State.coins": coins } }] } as unknown as PlayReport;
  };
  return { play, seen };
}

function project(): string {
  const root = tempFolder("gw-saves-");
  writeFileSync(join(root, "project.godot"), 'config_version=5\n\n[application]\n\nconfig/name="Game"\n');
  return root;
}

describe("godotwright saves", () => {
  const save = "Saver.save()";

  it("groups the damaged files by the error they cause", async () => {
    const { play, seen } = game((t) => (t === '{"coins":7}' ? { coins: "7" } : { error: "null value" }));
    const report = await savesReport(project(), { save, watch: ["State.coins"], play });
    expect(report.files).toEqual([{ file: "save.json", bytes: 11 }]);
    expect(report.values).toEqual([{ name: "State.coins", saved: "7", loaded: "7", same: true }]);
    expect(report.ok).toBe(false);
    // The good save, and each damaged one.
    expect(seen).toHaveLength(1 + report.cases.length);
    const text = formatSaves(report);
    expect(text.match(/res:\/\/save\.gd:9: null value/g)).toHaveLength(1);
    expect(text).toContain("0 of 8 loaded without a script error");
  });

  it("says so when a value does not come back, and when the test proves nothing", async () => {
    const lost = await savesReport(project(), { save, watch: ["State.coins"], play: game(() => ({ coins: "0" })).play });
    expect(formatSaves(lost)).toContain("error State.coins was 7 when it was saved and is 0 after loading");
    const always = await savesReport(project(), { save, watch: ["State.coins"], play: game(() => ({ coins: "7" })).play });
    expect(always.values[0]).toMatchObject({ same: true, fresh: true });
    expect(formatSaves(always)).toContain("unproven State.coins");
  });

  it("keeps a save per version, loads it again and never replaces it", async () => {
    const root = project();
    const read = (t: string) => (t.includes("coins") ? { coins: "7" } : {});
    const first = await savesReport(root, { save, keep: "1.0", damage: false, play: game(read).play });
    expect(first.kept).toBe(".godotwright/saves/1.0");
    expect(readFileSync(join(root, ".godotwright", "saves", "1.0", "save.json"), "utf8")).toBe('{"coins":7}');
    writeFileSync(join(root, ".godotwright", "saves", "1.0", "save.json"), '{"coins":7,"old":1}');
    const later = await savesReport(root, { save, damage: false, play: game((t) => (t.includes("old") ? { error: "old save" } : read(t))).play });
    expect(later.versions).toMatchObject([{ name: "1.0", problems: ["res://save.gd:9: old save"] }]);
    expect(later.ok).toBe(false);
    await expect(savesReport(root, { save, keep: "1.0", damage: false, play: game(read).play })).rejects.toThrow(/never replaced/);
    await expect(savesReport(root, { save, keep: "../out", play: game(read).play })).rejects.toThrow(/version name/);
  });

  it("refuses what it cannot run, before it starts Godot", async () => {
    const root = project();
    await expect(savesReport(root, { save: "sometimes" })).rejects.toThrow(/not a timeline step/);
    await expect(savesReport(root, { save: "500 press save" })).rejects.toThrow(/more frames/);
    await expect(savesReport(root, { save, watch: ["coins"] })).rejects.toThrow(/watched value/);
    expect(readOnlyRefusal("godot_saves", { keep: "1" })).toMatch(/refused/);
    expect(readOnlyRefusal("godot_saves", {})).toBeUndefined();
  });
});
