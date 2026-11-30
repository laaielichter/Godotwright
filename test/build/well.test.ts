import { describe, expect, it } from "vitest";
import { buildKind } from "../../src/build/generators/index.js";
import { cross, dot, length, sub, type V3 } from "../../src/build/mesh.js";
import { inspectModel, transformPoint, type ModelInfo, type PrimitiveInfo } from "../../src/model/inspect.js";
import { writeScene } from "./helpers.js";

const EPSILON = 1e-5;
const WALL_HEIGHT = 0.85;
const SIDES = 32;
const SIDE_ANGLE = 2 * Math.PI / SIDES;
const SIDE_NORMALS = Array.from({ length: SIDES }, (_, side): V3 => {
  const angle = (side + 0.5) * SIDE_ANGLE;
  return [Math.cos(angle), 0, Math.sin(angle)];
});

function near(actual: number, expected: number): boolean {
  return Math.abs(actual - expected) <= EPSILON;
}

function expectPoint(actual: V3, expected: V3): void {
  for (const axis of [0, 1, 2] as const) expect(actual[axis]).toBeCloseTo(expected[axis], 5);
}

function worldVertex(primitive: PrimitiveInfo, index: number): V3 {
  const i = index * 3;
  return transformPoint(primitive.world, primitive.positions[i]!, primitive.positions[i + 1]!, primitive.positions[i + 2]!);
}

function partPrimitives(info: ModelInfo, path: string): PrimitiveInfo[] {
  const primitives = info.primitives.filter((p) => p.nodeName === path);
  expect(primitives.length, path).toBeGreaterThan(0);
  return primitives;
}

function partPoints(info: ModelInfo, path: string): V3[] {
  return partPrimitives(info, path).flatMap((p) => Array.from(new Set(p.indices), (i) => worldVertex(p, i)));
}

function bounds(points: V3[]): { min: V3; max: V3 } {
  const min: V3 = [Infinity, Infinity, Infinity];
  const max: V3 = [-Infinity, -Infinity, -Infinity];
  for (const point of points) {
    for (const axis of [0, 1, 2] as const) {
      min[axis] = Math.min(min[axis], point[axis]);
      max[axis] = Math.max(max[axis], point[axis]);
    }
  }
  return { min, max };
}

function checkWall(info: ModelInfo, radius: number, inner: number): void {
  const apothem = inner * Math.cos(SIDE_ANGLE / 2);
  const areas = { outer: 0, rim: 0, inner: 0, underside: 0 };
  for (const p of partPrimitives(info, "Well/Wall")) {
    for (let i = 0; i < p.indices.length; i += 3) {
      const a = worldVertex(p, p.indices[i]!);
      const b = worldVertex(p, p.indices[i + 1]!);
      const c = worldVertex(p, p.indices[i + 2]!);
      const points = [a, b, c];

      // A common separating half-plane keeps the entire projected triangle out of the bore.
      // Checking each vertex independently lets a triangle bridge across the opening.
      const side = SIDE_NORMALS.find((n) => points.every((point) => dot(n, point) >= apothem - EPSILON));
      expect(side, "Wall triangle crosses the bore").toBeDefined();

      const normal = cross(sub(b, a), sub(c, a));
      const area = length(normal) / 2;
      expect(area).toBeGreaterThan(0);
      const radii = points.map(([x, , z]) => Math.hypot(x, z));
      const onOuter = radii.every((r) => near(r, radius));
      const onInner = radii.every((r) => near(r, inner));
      const onRim = points.every(([, y]) => near(y, WALL_HEIGHT));
      const onGround = points.every(([, y]) => near(y, 0));
      if (onRim || onGround) {
        expect(radii.every((r) => near(r, radius) || near(r, inner))).toBe(true);
        expect(normal[1] * (onRim ? 1 : -1), "horizontal Wall winding").toBeGreaterThan(0);
        areas[onRim ? "rim" : "underside"] += area;
      } else {
        expect(onOuter || onInner, "vertical Wall surface follows a ring").toBe(true);
        expect(normal[1]).toBeCloseTo(0, 5);
        expect(dot(normal, side!) * (onOuter ? 1 : -1), "vertical Wall winding").toBeGreaterThan(0);
        areas[onOuter ? "outer" : "inner"] += area;
      }
    }
  }
  const ringArea = SIDES * Math.sin(SIDE_ANGLE) * (radius ** 2 - inner ** 2) / 2;
  const wallArea = (r: number) => 2 * SIDES * Math.sin(SIDE_ANGLE / 2) * r * WALL_HEIGHT;
  expect(areas.outer).toBeCloseTo(wallArea(radius), 5);
  expect(areas.inner).toBeCloseTo(wallArea(inner), 5);
  expect(areas.rim).toBeCloseTo(ringArea, 5);
  expect(areas.underside).toBeCloseTo(ringArea, 5);
}

function checkXCylinder(points: V3[], xMin: number, xMax: number, y: number, radius: number) {
  const box = bounds(points);
  expectPoint(box.min, [xMin, y - radius, -radius]);
  expectPoint(box.max, [xMax, y + radius, radius]);
  for (const [x, py, z] of points) {
    expect(near(x, xMin) || near(x, xMax)).toBe(true);
    const distanceToAxis = Math.hypot(py - y, z);
    expect(near(distanceToAxis, radius) || near(distanceToAxis, 0)).toBe(true);
  }
  return box;
}

describe("well recipe", () => {
  it.each([
    { size: "minimum", input: { radius: 0.55 }, radius: 0.55 },
    { size: "default", input: {}, radius: 0.65 },
    { size: "maximum", input: { radius: 0.75 }, radius: 0.75 },
  ])("exports an open wall and an axle-mounted crank at $size radius", ({ input, radius }) => {
    const info = inspectModel(writeScene(buildKind("well", input)));
    const inner = radius - 0.17;
    checkWall(info, radius, inner);
    expectPoint(info.bounds!.min, [-radius - 0.05, 0, -radius]);
    expectPoint(info.bounds!.max, [radius + 0.2, 1.65, radius]);

    const shaft = bounds(partPoints(info, "Well/Shaft"));
    const shaftRadius = inner + 0.005;
    expectPoint(shaft.min, [-shaftRadius, 0.5, -shaftRadius]);
    expectPoint(shaft.max, [shaftRadius, 0.52, shaftRadius]);
    expect(WALL_HEIGHT - shaft.max[1]).toBeGreaterThan(0.3);
    const [shaftMesh] = partPrimitives(info, "Well/Shaft");
    const [wallMesh] = partPrimitives(info, "Well/Wall");
    expect(info.materials[shaftMesh!.material!]!.luminance).toBeLessThan(info.materials[wallMesh!.material!]!.luminance);

    const winchPath = "Well/Winch";
    const pivot = info.nodes.find((n) => n.path === winchPath)!.origin;
    expectPoint(pivot, [0, 1.4, 0]);
    const [axleMesh] = partPrimitives(info, winchPath);
    expectPoint(transformPoint(axleMesh!.world, 1, 0, 0), [1, pivot[1], 0]);

    const axle = partPoints(info, winchPath);
    const drum = partPoints(info, `${winchPath}/Drum`);
    const arm = partPoints(info, `${winchPath}/Arm`);
    const grip = partPoints(info, `${winchPath}/Grip`);
    const axleBox = checkXCylinder(axle, -radius - 0.05, radius + 0.05, pivot[1], 0.035);
    const drumBox = checkXCylinder(drum, -radius + 0.18, radius - 0.18, pivot[1], 0.095);
    const gripBox = checkXCylinder(grip, radius + 0.06, radius + 0.2, pivot[1] + 0.18, 0.025);
    const armBox = bounds(arm);
    expectPoint(armBox.min, [radius + 0.03, pivot[1] - 0.02, -0.02]);
    expectPoint(armBox.max, [radius + 0.07, pivot[1] + 0.2, 0.02]);

    const leftPost = bounds(partPoints(info, "Well/PostLeft"));
    const rightPost = bounds(partPoints(info, "Well/PostRight"));
    for (const [post, sign] of [[leftPost, -1], [rightPost, 1]] as const) {
      const x = sign * (radius - 0.085);
      expectPoint(post.min, [x - 0.065, 0.82, -0.065]);
      expectPoint(post.max, [x + 0.065, 1.65, 0.065]);
      expect(post.min[1]).toBeLessThan(WALL_HEIGHT);
      expect(Math.min(Math.abs(post.min[0]), Math.abs(post.max[0]))).toBeGreaterThan(inner);
      // A post corner inside every outer half-plane puts its footprint fully on the rim.
      expect(SIDE_NORMALS.every(([nx, , nz]) => nx * x + 0.065 * (Math.abs(nx) + Math.abs(nz)) < radius * Math.cos(SIDE_ANGLE / 2))).toBe(true);
      expect(axleBox.max[1]).toBeLessThan(post.max[1]);
      expect(axleBox.min[1]).toBeGreaterThan(post.min[1]);
      expect(axleBox.max[2]).toBeLessThan(post.max[2]);
      expect(axleBox.min[2]).toBeGreaterThan(post.min[2]);
    }

    expect(axleBox.min[0]).toBeLessThan(leftPost.min[0]);
    expect(axleBox.max[0]).toBeGreaterThan(rightPost.max[0]);
    expect(drumBox.min[0]).toBeGreaterThan(leftPost.max[0]);
    expect(drumBox.max[0]).toBeLessThan(rightPost.min[0]);

    // The axle and grip axes pass through the arm over positive X intervals.
    expect(axleBox.max[0]).toBeGreaterThan(armBox.min[0]);
    expect(gripBox.min[0]).toBeLessThan(armBox.max[0]);
    expect(armBox.min[1]).toBeLessThan(pivot[1]);
    expect(armBox.max[1]).toBeGreaterThan(pivot[1] + 0.18);
    expect(armBox.min[2]).toBeLessThan(0);
    expect(armBox.max[2]).toBeGreaterThan(0);

    // X is unchanged by rotation, and the largest vertex radius bounds every swept face.
    expect(armBox.min[0]).toBeGreaterThan(Math.max(rightPost.max[0], radius, shaft.max[0]));
    expect(gripBox.min[0]).toBeGreaterThan(Math.max(rightPost.max[0], radius, shaft.max[0]));
    const sweepRadius = Math.max(...[...axle, ...drum, ...arm, ...grip].map(([, y, z]) => Math.hypot(y - pivot[1], z - pivot[2])));
    expect(pivot[1] - sweepRadius).toBeGreaterThan(Math.max(WALL_HEIGHT, shaft.max[1]));
  });
});
