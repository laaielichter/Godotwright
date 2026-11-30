import { describe, expect, it } from "vitest";
import { buildKind } from "../../src/build/generators/index.js";
import { cross, dot, sub, type V3 } from "../../src/build/mesh.js";
import { inspectModel, transformPoint, type PrimitiveInfo } from "../../src/model/inspect.js";
import { writeScene } from "./helpers.js";

const EPSILON = 1e-6;

function vertex(primitive: PrimitiveInfo, index: number): V3 {
  const i = 3 * index;
  const positions = primitive.positions;
  return transformPoint(primitive.world, positions[i]!, positions[i + 1]!, positions[i + 2]!);
}

function triangles(primitive: PrimitiveInfo) {
  const { indices } = primitive;
  return Array.from({ length: indices.length / 3 }, (_, i) => {
    const corners = [indices[3 * i]!, indices[3 * i + 1]!, indices[3 * i + 2]!] as const;
    const [a, b, c] = corners;
    return { primitive, corners, a: vertex(primitive, a), b: vertex(primitive, b), c: vertex(primitive, c) };
  });
}

function firstHit(mesh: ReturnType<typeof triangles>, origin: V3, direction: V3) {
  let hit: { node: string; distance: number } | undefined;
  for (const { primitive, a, b, c } of mesh) {
    // Test both sides. An incorrectly wound face would still obstruct a double-sided entrance.
    const ab = sub(b, a);
    const ac = sub(c, a);
    const p = cross(direction, ac);
    const det = dot(ab, p);
    if (Math.abs(det) < EPSILON) continue;
    const fromA = sub(origin, a);
    const u = dot(fromA, p) / det;
    const q = cross(fromA, ab);
    const v = dot(direction, q) / det;
    if (u < -EPSILON || v < -EPSILON || u + v > 1 + EPSILON) continue;
    const distance = dot(ac, q) / det;
    if (distance >= 0 && (!hit || distance < hit.distance)) hit = { node: primitive.nodeName, distance };
  }
  return hit;
}

describe("tent recipe", () => {
  it.each([
    { size: "minimum", length: 2.0, input: { length: 2.0 } },
    { size: "default", length: 2.4, input: {} },
    { size: "maximum", length: 3.2, input: { length: 3.2 } },
  ])("exports grounded, open and double-sided canvas at the $size length", ({ length, input }) => {
    const info = inspectModel(writeScene(buildKind("tent", input)));
    const w = 0.35 * length;
    const h = 0.52 * length;
    const halfLength = length / 2;
    const pegExtent = 1.12 * w + 0.009 * length;
    const canvasPath = "Tent/Canvas";
    const canvas = info.primitives.filter((primitive) => primitive.nodeName === canvasPath);
    const mesh = info.primitives.flatMap(triangles);

    expect(info.nodes.find((node) => node.depth === 0)?.origin).toEqual([0, 0, 0]);
    const { min, max } = info.bounds!;
    [-pegExtent, 0, -halfLength].forEach((value, axis) => expect(min[axis]).toBeCloseTo(value, 6));
    [pegExtent, h, halfLength].forEach((value, axis) => expect(max[axis]).toBeCloseTo(value, 6));
    const pegs = info.primitives.filter((primitive) => primitive.nodeName.startsWith("Tent/Pegs/"));
    expect(pegs).toHaveLength(4);
    const poles = info.primitives.filter((primitive) => primitive.nodeName.startsWith("Tent/Poles/"));
    expect(poles).toHaveLength(2);
    for (const support of [...pegs, ...poles]) {
      const ys = Array.from({ length: support.vertices }, (_, index) => vertex(support, index)[1]);
      expect(Math.min(...ys)).toBeCloseTo(0, 6);
      expect(Math.max(...ys)).toBeGreaterThan(0);
    }

    for (const pole of poles) {
      for (let i = 0; i < pole.vertices; i++) {
        const [x, y, z] = vertex(pole, i);
        expect(Math.abs(x) / w + y / h).toBeLessThan(1);
        expect(Math.abs(z)).toBeLessThan(halfLength);
      }
    }

    expect(canvas.length).toBeGreaterThan(0);
    for (const primitive of canvas) {
      expect(info.materials.find((material) => material.index === primitive.material)?.doubleSided).toBe(true);
    }
    const fromFront = halfLength + 0.1;
    for (const x of [-0.3 * w, 0, 0.3 * w]) {
      const rearHit = firstHit(mesh, [x, 0.35 * h, fromFront], [0, 0, -1]);
      expect(rearHit?.node).toBe(canvasPath);
      expect(rearHit?.distance).toBeCloseTo(fromFront + halfLength, 6);
    }

    const ventCentroidY = (2 * 0.62 + 0.82) * h / 3;
    expect(firstHit(mesh, [0, ventCentroidY, 0], [0, 0, -1])).toBeUndefined();
    const belowVent = firstHit(mesh, [0, 0.56 * h, 0], [0, 0, -1]);
    expect(belowVent?.node).toBe(canvasPath);
    expect(belowVent?.distance).toBeCloseTo(halfLength, 6);

    const rear = canvas.flatMap(triangles).filter(({ a, b, c }) =>
      [a, b, c].every((point) => Math.abs(point[2] + halfLength) < EPSILON),
    );
    expect(rear).toHaveLength(6);
    let rearArea = 0;
    for (const { primitive, corners, a, b, c } of rear) {
      const normal = cross(sub(b, a), sub(c, a));
      expect(normal[2]).toBeLessThan(-EPSILON);
      rearArea += -normal[2] / 2;
      for (const index of corners) {
        expect(primitive.normals?.[3 * index + 2]).toBeLessThan(-0.99);
      }
    }
    const ventArea = (0.36 * w) * (0.82 - 0.62) * h / 2;
    expect(rearArea).toBeCloseTo(w * h - ventArea, 6);

    for (const x of [-0.35 * w, 0.35 * w]) {
      const roof = firstHit(mesh, [x, 0.25 * h, 0], [0, 1, 0]);
      expect(roof?.node).toBe(canvasPath);
      expect(roof?.distance).toBeCloseTo(0.4 * h, 6);
    }
    const floor = firstHit(mesh, [0.35 * w, 0.25 * h, 0], [0, -1, 0]);
    expect(floor?.node).toBe(canvasPath);
    expect(floor?.distance).toBeCloseTo(0.25 * h, 6);
  });
});
