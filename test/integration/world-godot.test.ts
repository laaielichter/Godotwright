import { cpSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { screen } from "../../src/screenshot/screenshot.js";
import { worldReport } from "../../src/world/world.js";
import { FIXTURES, tempFolder } from "../helpers.js";

/** test/fixtures/world: a world built by code with one of each problem, and look-alikes that are right. */
const GODOT = process.env["GODOT"];
const DEMOS = process.env["GODOT_DEMOS"];

describe.skipIf(!GODOT)("godot_world in a real Godot", () => {
  it("finds each planted problem once and nothing else", { timeout: 300_000 }, async () => {
    const root = join(tempFolder("gw-world-"), "world");
    cpSync(join(FIXTURES, "world"), root, { recursive: true });
    const report = await worldReport(root, { godot: GODOT! });
    const window = !("error" in screen());
    expect(report.findings.map((f) => `${f.severity} ${f.rule} ${f.node} ${f.count}`).sort()).toEqual(
      [
        "warning world/buried Wrong/BuriedBarrel 1",
        "warning world/duplicate Wrong/TwinCopy 1",
        "warning world/floating Wrong/FloatingCrate 1",
        ...(window ? ["warning world/floating Wrong/Posts[8] 2"] : []),
        "warning world/hidden-inside Wrong/LostKey 1",
        "warning world/no-collision Wrong/GhostWall 1",
        "warning world/seam Terrain/TileC 1",
        "warning world/z-fighting Wrong/Paving 1",
      ].sort(),
    );
    expect(report.errors).toEqual([]);
    expect(report.notes.some((n) => /MultiMesh/.test(n))).toBe(!window);
    // Nothing of the run is left in the project.
    expect(existsSync(join(root, ".godot", "godotwright", "world", "world.gd"))).toBe(false);
    expect(readdirSync(root).filter((f) => !f.endsWith(".uid")).sort()).toEqual([".godot", "project.godot", "world.gd", "world.tscn"]);
  });

  it("finds who cannot get where on a baked navigation mesh", { timeout: 300_000 }, async () => {
    const root = join(tempFolder("gw-world-"), "world");
    cpSync(join(FIXTURES, "world-navigation"), root, { recursive: true });
    const report = await worldReport(root, { godot: GODOT! });
    // The guard in the yard, the lookout on the tower with a ladder and the coin in the yard are fine.
    expect(report.findings.map((f) => `${f.severity} ${f.rule} ${f.node}`)).toEqual(["warning world/navigation LockedIn", "warning world/navigation Outside", "warning world/navigation Stranded", "info world/navigation RoofCoin"]);
    expect(report.errors).toEqual([]);
  });

  it.skipIf(!DEMOS)("has no warning on the official 3D platformer and squash the creeps", { timeout: 300_000 }, async () => {
    for (const demo of ["3d/platformer", "3d/squash_the_creeps"]) {
      const root = join(tempFolder("gw-world-"), "demo");
      cpSync(join(DEMOS!, demo), root, { recursive: true });
      const report = await worldReport(root, { godot: GODOT! });
      expect(report.instances).toBeGreaterThan(5);
      expect(report.findings.filter((f) => f.severity === "warning"), demo).toEqual([]);
    }
  });
});
