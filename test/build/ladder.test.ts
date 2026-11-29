import { describe, expect, it } from "vitest";
import { buildKind } from "../../src/build/generators/index.js";
import { inspectModel, transformPoint, type ModelInfo } from "../../src/model/inspect.js";
import { writeScene } from "./helpers.js";

function meshBounds(info: ModelInfo, name: string) {
  const nodes = info.nodes.filter((node) => node.name === name && node.mesh !== undefined);
  expect(nodes).toHaveLength(1);
  const vertices = info.primitives.filter((primitive) => primitive.node === nodes[0]!.index).flatMap((primitive) =>
    Array.from({ length: primitive.vertices }, (_, i) => {
      const offset = i * 3;
      return transformPoint(primitive.world, primitive.positions[offset]!, primitive.positions[offset + 1]!, primitive.positions[offset + 2]!);
    }),
  );
  expect(vertices.length).toBeGreaterThan(0);
  return {
    min: [0, 1, 2].map((axis) => Math.min(...vertices.map((vertex) => vertex[axis]!))) as [number, number, number],
    max: [0, 1, 2].map((axis) => Math.max(...vertices.map((vertex) => vertex[axis]!))) as [number, number, number],
  };
}

describe("ladder recipe", () => {
  it.each([
    { name: "minimum", length: 1.5, count: 5, firstCenter: 0.19 },
    { name: "just below a rung threshold", length: 1.759, count: 5, firstCenter: 0.3195 },
    { name: "at the rung threshold", length: 1.76, count: 6, firstCenter: 0.18 },
    { name: "default", length: undefined, count: 10, firstCenter: 0.24 },
    { name: "maximum", length: 6, count: 21, firstCenter: 0.20 },
  ])("exports grounded rails and flush, evenly spaced rungs ($name)", ({ length, count, firstCenter }) => {
    const info = inspectModel(writeScene(buildKind("ladder", length === undefined ? {} : { length })));
    const top = length ?? 3;
    const tolerance = 1e-5;
    expect(info.nodes.find((node) => node.name === "Ladder")?.origin).toEqual([0, 0, 0]);
    expect(info.bounds!.min[1]).toBeCloseTo(0, 5);
    expect(info.bounds!.max[1]).toBeCloseTo(top, 5);
    expect(info.bounds!.size[0]).toBeCloseTo(0.45, 5);
    expect(info.bounds!.size[2]).toBeCloseTo(0.07, 5);

    const left = meshBounds(info, "RailLeft");
    const right = meshBounds(info, "RailRight");
    expect(left.min[0]).toBeCloseTo(0.185, 5);
    expect(left.max[0]).toBeCloseTo(0.225, 5);
    expect(right.min[0]).toBeCloseTo(-0.225, 5);
    expect(right.max[0]).toBeCloseTo(-0.185, 5);
    for (const rail of [left, right]) {
      expect(rail.min[1]).toBeCloseTo(0, 5);
      expect(rail.max[1]).toBeCloseTo(top, 5);
      expect(rail.min[2]).toBeCloseTo(-0.035, 5);
      expect(rail.max[2]).toBeCloseTo(0.035, 5);
    }

    const meshNodes = info.nodes.filter((node) => node.mesh !== undefined);
    const rungs = meshNodes.filter((node) => node.name.startsWith("Rung_"));
    expect(meshNodes).toHaveLength(count + 2);
    expect(rungs).toHaveLength(count);
    const centers = rungs.map((rung) => {
      const { min, max } = meshBounds(info, rung.name);
      expect(Math.abs(min[0] - right.max[0]), rung.name).toBeLessThan(tolerance);
      expect(Math.abs(max[0] - left.min[0]), rung.name).toBeLessThan(tolerance);
      expect((min[2] + max[2]) / 2, rung.name).toBeCloseTo(0, 5);
      return (min[1] + max[1]) / 2;
    }).sort((a, b) => a - b);

    expect(centers[0]).toBeCloseTo(firstCenter, 5);
    expect(top - centers.at(-1)!).toBeCloseTo(firstCenter, 5);
    for (let i = 1; i < centers.length; i++) {
      expect(centers[i]! - centers[i - 1]!).toBeCloseTo(0.28, 5);
    }
  });
});
