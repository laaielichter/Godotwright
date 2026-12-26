import { describe, expect, it } from "vitest";
import { auditWorld, WORLD_RULES, type WorldFacts, type WorldInstance } from "../src/world/audit.js";
import { invert, overlapArea, Placed, rayTriangle, TriMesh, triangleTouchesBox, type Box, type Vec3 } from "../src/world/geometry.js";
import { formatWorld, WorldError, worldReport } from "../src/world/world.js";
import { DEMO, runCli } from "./helpers.js";

/** Triangles from corners, wound clockwise seen from outside as Godot's are. */
function quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3): number[] {
  return [...a, ...b, ...c, ...a, ...c, ...d];
}

function box(w: number, h: number, d: number): Float32Array {
  const [x, y, z] = [w / 2, h / 2, d / 2];
  return new Float32Array([
    ...quad([-x, y, -z], [x, y, -z], [x, y, z], [-x, y, z]),
    ...quad([-x, -y, z], [x, -y, z], [x, -y, -z], [-x, -y, -z]),
    ...quad([-x, y, z], [x, y, z], [x, -y, z], [-x, -y, z]),
    ...quad([x, y, -z], [-x, y, -z], [-x, -y, -z], [x, -y, -z]),
    ...quad([x, y, z], [x, y, -z], [x, -y, -z], [x, -y, z]),
    ...quad([-x, y, -z], [-x, y, z], [-x, -y, z], [-x, -y, -z]),
  ]);
}

/** A square of ground with `n` cells a side; `height` gives y. */
function ground(size: number, n: number, height: (x: number, z: number) => number = () => 0): Float32Array {
  const out: number[] = [];
  const s = size / n;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const p = (a: number, b: number): Vec3 => [a * s - size / 2, height(a * s - size / 2, b * s - size / 2), b * s - size / 2];
      out.push(...quad(p(i, j), p(i + 1, j), p(i + 1, j + 1), p(i, j + 1)));
    }
  }
  return new Float32Array(out);
}

const at = (x: number, y: number, z: number, scale = 1): number[] => [scale, 0, 0, 0, scale, 0, 0, 0, scale, x, y, z];

type Thing = [path: string, mesh: Float32Array, xform: number[], more?: Partial<WorldInstance>];

function world(things: Thing[], movers = 0): WorldFacts {
  const meshes: Float32Array[] = [];
  const instances = things.map(([path, mesh, xform, more]) => {
    if (!meshes.includes(mesh)) meshes.push(mesh);
    return { path, mesh: meshes.indexOf(mesh), xform, collision: 1, ...more };
  });
  return { meshes: meshes.map((tris, i) => ({ name: `mesh${i}`, tris })), instances, movers };
}

const FLOOR = ground(40, 8);
const CRATE = box(1, 1, 1);
const run = (things: Thing[], movers = 0, options = {}) => auditWorld(world(things, movers), options).findings.map((f) => `${f.severity} ${f.rule.slice(6)} ${f.node}${f.count > 1 ? ` x${f.count}` : ""}`);

describe("world geometry", () => {
  it("knows a closed body from a sheet, and which way it faces", () => {
    expect(new TriMesh(CRATE)).toMatchObject({ count: 12, solid: true });
    expect(new TriMesh(CRATE).border).toHaveLength(0);
    const inward = new Float32Array(CRATE.length);
    for (let i = 0; i < CRATE.length; i += 9) inward.set([...CRATE.slice(i, i + 3), ...CRATE.slice(i + 6, i + 9), ...CRATE.slice(i + 3, i + 6)], i);
    expect(new TriMesh(inward).solid).toBe(false);
    const sheet = new TriMesh(FLOOR);
    expect(sheet.solid).toBe(false);
    // Eight cells on each of four sides, two points per edge.
    expect(sheet.border).toHaveLength(8 * 4 * 6);
    expect(new TriMesh(new Float32Array(0)).count).toBe(0);
  });

  it("finds hits and touches through the tree as it does triangle by triangle", () => {
    const hilly = new Placed(new TriMesh(ground(64, 32, (x, z) => Math.sin(x / 5) * 3 + Math.cos(z / 7) * 2)), [0.8, 0, 0.6, 0, 1.5, 0, -0.6, 0, 0.8, 10, 2, -5]);
    for (let i = 0; i < 40; i++) {
      const from: Vec3 = [10 + ((i * 37) % 40) - 20, 30, -5 + ((i * 53) % 40) - 20];
      const slow: number[] = [];
      for (let t = 0; t < hilly.mesh.count; t++) {
        const d = rayTriangle(from, [0, -1, 0], hilly.corners(t));
        if (d !== undefined) slow.push(d);
      }
      expect(hilly.hits(from, [0, -1, 0], 100)[0]).toBeCloseTo(Math.min(...slow), 6);
      const b: Box = [from[0], (i % 9) - 3, from[2], from[0] + 1, (i % 9) - 2, from[2] + 1];
      let touches = false;
      for (let t = 0; t < hilly.mesh.count && !touches; t++) touches = triangleTouchesBox(hilly.corners(t), b);
      expect(hilly.touches(b)).toBe(touches);
    }
  });

  it("inverts transforms, and gives up on a flat one", () => {
    const m = [0, 2, 0, -3, 0, 0, 0, 0, 1, 5, 6, 7];
    const inv = invert(m)!;
    expect(new Placed(new TriMesh(CRATE), m).inverse).toEqual(inv);
    expect(invert([1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0])).toBeUndefined();
  });

  it("measures the area two triangles share, also on a slope", () => {
    const a: [Vec3, Vec3, Vec3] = [[0, 0, 0], [2, 0, 0], [0, 0, 2]];
    expect(overlapArea(a, a, [0, 1, 0])).toBeCloseTo(2);
    expect(overlapArea(a, [[1, 0, 0], [3, 0, 0], [1, 0, 2]], [0, 1, 0])).toBeCloseTo(0.5);
    expect(overlapArea(a, [[5, 0, 0], [6, 0, 0], [5, 0, 1]], [0, 1, 0])).toBe(0);
    const slope: [Vec3, Vec3, Vec3] = [[0, 0, 0], [2, 2, 0], [0, 0, 2]];
    expect(overlapArea(slope, slope, [-1, 1, 0])).toBeCloseTo(2 * Math.SQRT2);
  });
});

describe("the rules of the world audit", () => {
  it("floating: by the gap, and only what touches nothing that is carried", () => {
    const audit = auditWorld(world([["Floor", FLOOR, at(0, 0, 0)], ["Crate", CRATE, at(3, 1.9, 3)]]));
    expect(audit.findings[0]).toMatchObject({ rule: "world/floating", severity: "warning", node: "Crate", at: [3, 1.9, 3] });
    expect(audit.findings[0]!.message).toContain("1.4 m above");
    expect(run([["Floor", FLOOR, at(0, 0, 0)], ["Low", CRATE, at(3, 0.5, 3)], ["OnTop", CRATE, at(3.2, 1.5, 3)], ["Beside", CRATE, at(4.2, 1.6, 3)]])).toEqual([]);
    // Two that hold each other and nothing else are one thing in the air.
    const pair = auditWorld(world([["Floor", FLOOR, at(0, 0, 0)], ["A", CRATE, at(3, 2, 3)], ["B", CRATE, at(4, 2, 3)]]));
    expect(pair.findings).toHaveLength(1);
    expect(pair.findings[0]!.message).toContain("(2 parts)");
  });

  it("floating: high up, pickups and scripted parts are an info; clouds, bodies and what has nothing below are left out", () => {
    expect(run([["Floor", FLOOR, at(0, 0, 0)], ["Sign", CRATE, at(3, 9, 3)]])).toEqual(["info floating Sign"]);
    expect(run([["Floor", FLOOR, at(0, 0, 0)], ["Coin", CRATE, at(3, 1.5, 3), { loose: true }]])).toEqual(["info floating Coin"]);
    expect(run([["Floor", FLOOR, at(0, 0, 0)], ["Clouds/C1", CRATE, at(3, 2, 3)], ["Ball", CRATE, at(6, 2, 3), { dynamic: true }], ["Outside", CRATE, at(90, 2, 3)]])).toEqual([]);
    // A start, not a star.
    expect(run([["Floor", FLOOR, at(0, 0, 0)], ["StartGate", CRATE, at(3, 2, 3)]])).toEqual(["warning floating StartGate"]);
  });

  it("puts what repeats in one line", () => {
    const coins: Thing[] = Array.from({ length: 12 }, (_, i) => [`Lamps/Lamp${i + 1}/Bulb`, CRATE, at(i * 1.5 - 9, 2, 3)]);
    const audit = auditWorld(world([["Floor", FLOOR, at(0, 0, 0)], ...coins]));
    expect(audit.findings).toHaveLength(1);
    expect(audit.findings[0]).toMatchObject({ count: 12, node: "Lamps/Lamp1/Bulb" });
    expect(audit.findings[0]!.also).toHaveLength(5);
  });

  it("buried: under the ground, but not in a tunnel or a cellar", () => {
    expect(run([["Floor", FLOOR, at(0, 0, 0)], ["Barrel", CRATE, at(3, -3, 3)]])).toEqual(["warning buried Barrel"]);
    expect(run([["Floor", FLOOR, at(0, 0, 0)], ["TunnelFloor", box(6, 0.2, 6), at(3, -4, 3)], ["Barrel", CRATE, at(3, -3.4, 3)]]).filter((l) => l.includes("buried Barrel"))).toEqual([]);
  });

  it("hidden-inside: only in a closed body seen from outside, and then nothing else about it", () => {
    const house = box(6, 4, 6);
    expect(run([["Floor", FLOOR, at(0, 0, 0)], ["House", house, at(3, 2, 3)], ["Key", box(0.2, 0.2, 0.2), at(3, 2, 3)]])).toEqual(["warning hidden-inside Key"]);
    // The material shows the inside: a room.
    expect(run([["Floor", FLOOR, at(0, 0, 0)], ["Room", house, at(3, 2, 3), { inside: true }], ["Key", box(0.2, 0.2, 0.2), at(3, 0.1, 3)]])).toEqual([]);
  });

  it("duplicate: the same mesh in the same place, not a mirrored, turned or other level of detail", () => {
    expect(run([["Floor", FLOOR, at(0, 0, 0)], ["A", CRATE, at(3, 0.5, 3)], ["B", CRATE, at(3, 0.5, 3)]])).toEqual(["warning duplicate B"]);
    const lod = (range: [number, number]) => ({ range });
    expect(run([["Floor", FLOOR, at(0, 0, 0)], ["Near", CRATE, at(3, 0.5, 3), lod([0, 30])], ["Far", CRATE, at(3, 0.5, 3), lod([28, 0])]])).toEqual([]);
  });

  it("z-fighting: faces that look the same way in one plane", () => {
    const slab = box(6, 0.2, 2);
    const other = box(4, 0.2, 3);
    const found = auditWorld(world([["Floor", FLOOR, at(0, 0, 0)], ["Curb", slab, at(0, 0.1, 0)], ["Paving", other, at(3, 0.1, 0)]])).findings;
    expect(found.map((f) => `${f.severity} ${f.rule}`)).toEqual(["warning world/z-fighting"]);
    // The top faces share 2 x 2 m; the bottoms do too, and look at the ground.
    expect(found[0]!.message).toMatch(/have 8\.00 m2 of faces in the same plane: they flicker/);
    expect(run([["Floor", FLOOR, at(0, 0, 0)], ["Curb", slab, at(0, 0.1, 0)], ["Paving", other, at(3, 0.101, 0)]])).toEqual(["info z-fighting Paving"]);
    expect(run([["Floor", FLOOR, at(0, 0, 0)], ["Curb", slab, at(0, 0.1, 0)], ["Paving", other, at(3, 0.15, 0)]])).toEqual([]);
    // Stacked: the faces meet, but look at each other.
    expect(run([["Floor", FLOOR, at(0, 0, 0)], ["Low", CRATE, at(3, 0.5, 3)], ["High", CRATE, at(3, 1.5, 3)]])).toEqual([]);
    expect(run([["Floor", FLOOR, at(0, 0, 0)], ["Curb", slab, at(0, 0.1, 0)], ["Glass", other, at(3, 0.1, 0), { overlay: true }]])).toEqual([]);
  });

  it("seam: borders at another height, not tiles that meet, a cliff or a corner", () => {
    const tiles = (dy: number, dz = 40): Thing[] => [["A", FLOOR, at(0, 0, 0)], ["B", FLOOR, at(0, dy, dz)]];
    const found = auditWorld(world(tiles(0.3))).findings;
    expect(found).toHaveLength(1);
    expect(found[0]!.message).toBe("A and B do not meet: 9 of 9 shared border points differ in height, by up to 30 cm");
    expect(run(tiles(0))).toEqual([]);
    expect(run(tiles(0.01))).toEqual([]);
    expect(run(tiles(12))).toEqual([]);
    expect(run([["A", FLOOR, at(0, 0, 0)], ["B", FLOOR, at(40, 0.3, 40)]])).toEqual([]);
  });

  it("no-collision: large things without a collider, where something moves", () => {
    const wall = box(8, 3, 0.4);
    const things = (more: Partial<WorldInstance>, path = "Wall"): Thing[] => [["Floor", FLOOR, at(0, 0, 0)], [path, wall, at(3, 1.5, 3), more]];
    expect(run(things({ collision: 0 }), 1)).toEqual(["warning no-collision Wall"]);
    expect(run(things({ collision: 0 }), 0)).toEqual([]);
    expect(run(things({ collision: 0.1 }), 1)).toEqual([]);
    expect(run(things({ collision: 0 }, "Hedge/Leaves"), 1)).toEqual([]);
    expect(run([["Floor", FLOOR, at(0, 0, 0), { collision: 0 }]], 1)).toEqual(["warning no-collision Floor"]);
  });

  it("far-from-origin: how coarse positions get, not in a double-precision build", () => {
    const things: Thing[] = [["Floor", FLOOR, at(20_000, 0, 0)], ["Crate", CRATE, at(20_000, 0.5, 0)]];
    const found = auditWorld(world(things)).findings;
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ rule: "world/far-from-origin", severity: "warning", count: 2 });
    expect(found[0]!.message).toContain("rounded to 2.0 mm");
    expect(auditWorld({ ...world(things), double: true }).findings).toEqual([]);
  });

  it("leaves out what ignore names, and runs only the rules asked for", () => {
    const things: Thing[] = [["Floor", FLOOR, at(0, 0, 0)], ["Props/Crate1", CRATE, at(3, 2, 3)], ["Props/Barrel", CRATE, at(6, -3, 3)]];
    expect(run(things, 0, { ignore: ["crate?"] })).toEqual(["warning buried Props/Barrel"]);
    expect(run(things, 0, { ignore: ["props/*"] })).toEqual([]);
    expect(auditWorld(world(things), { ignore: ["*"] })).toMatchObject({ instances: 0, notes: ["3 left out by ignore"] });
    expect(run(things, 0, { rules: ["world/floating"] })).toEqual(["warning floating Props/Crate1"]);
  });

  it("does not look at a mesh that is scaled flat, and says so", () => {
    const audit = auditWorld(world([["Floor", FLOOR, at(0, 0, 0)], ["Gone", CRATE, at(3, 2, 3, 0)]]));
    expect(audit).toMatchObject({ instances: 1, findings: [] });
    expect(audit.notes[0]).toMatch(/^1 with a scale of zero/);
  });
});

describe("the world report", () => {
  it("is one line per finding with its place, then the fix of each rule once", () => {
    const audit = auditWorld(world([["Floor", FLOOR, at(0, 0, 0)], ["Crate", CRATE, at(3, 1.9, 3)], ["Barrel", CRATE, at(9, -3, 3)]]));
    const lines = formatWorld({ scene: "res://a.tscn", ok: false, ...audit, errors: [] }, 1).split("\n");
    expect(lines[0]).toBe("world res://a.tscn: 3 meshes, 152 triangles, 40 x 5.9 x 40 m: 2 warnings, 0 infos");
    expect(lines[1]).toBe("warning [world/floating] Crate touches nothing and hangs 1.4 m above what is below it, at (3.0, 1.9, 3.0)");
    expect(lines[2]).toBe("+1 more");
    expect(lines[3]).toBe(`fix world/floating: ${WORLD_RULES["world/floating"].fix}`);
  });

  it("names what is wrong with a request before Godot starts", async () => {
    const none = await runCli(["world", "test/fixtures/demo", "--scene", "res://nope.tscn"]);
    expect(none.exitCode).toBe(1);
    await expect(worldReport(DEMO, { rules: ["world/nope" as never] })).rejects.toThrow(/is not a rule of the world audit; use world\/duplicate/);
    await expect(worldReport(DEMO, { frames: -1 })).rejects.toThrow(WorldError);
  });
});
