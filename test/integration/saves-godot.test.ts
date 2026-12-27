import { cpSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { savesReport } from "../../src/saves/saves.js";
import { FIXTURES, tempFolder } from "../helpers.js";

/** test/fixtures/saves: one autoload that trusts its save file and one that checks it. */
const GODOT = process.env["GODOT"];

describe.skipIf(!GODOT)("godot_saves in a real Godot", () => {
  const project = () => {
    const root = join(tempFolder("gw-saves-"), "saves");
    cpSync(join(FIXTURES, "saves"), root, { recursive: true });
    return root;
  };

  it("finds what the fragile save does not survive", { timeout: 300_000 }, async () => {
    const root = project();
    const r = await savesReport(root, { godot: GODOT!, save: "Fragile.save_game()", load: "Fragile.load_game()", watch: ["GameState.coins", "Player.position"] });
    expect(r.values.map((v) => [v.name, v.same])).toEqual([
      ["GameState.coins", true],
      ["Player.position", false],
    ]);
    const bad = r.cases.filter((c) => c.problems.length).map((c) => c.name);
    expect(bad).toEqual(expect.arrayContaining(["missing", "empty", "cut in half", "garbled", 'without "coins"', 'without "level"', '"level" is a number']));
    expect(r.cases.find((c) => c.name === "missing")!.problems[0]).toMatch(/^res:\/\/fragile\.gd:16: .*null value/);
    // Nothing of the runs is left in the project.
    expect(existsSync(join(root, ".godotwright"))).toBe(false);
    expect(readdirSync(join(root, ".godot", "godotwright"))).toEqual([]);
  });

  it("finds nothing wrong with the sturdy one, saved with a key, and keeps it for later versions", { timeout: 300_000 }, async () => {
    const root = project();
    const options = { godot: GODOT!, save: "30 press quick_save", load: "Sturdy.load_game()", watch: ["GameState.coins", "Player.position"] };
    const r = await savesReport(root, { ...options, keep: "1.0" });
    expect(r).toMatchObject({ ok: true, problems: [], files: [{ file: "saves/sturdy.json" }], kept: ".godotwright/saves/1.0" });
    expect(r.cases.length).toBeGreaterThan(10);
    const later = await savesReport(root, { ...options, damage: false });
    expect(later.versions).toMatchObject([{ name: "1.0", problems: [] }]);
  });
});
