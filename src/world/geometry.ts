/**
 * The geometry behind the world audit: triangle meshes with a bounding volume tree, placed in the world by a
 * transform. Pure numbers, no Godot: src/world/probe.ts gets the meshes out of a running scene.
 */

export type Vec3 = [number, number, number];
/** min x, y, z, max x, y, z. */
export type Box = [number, number, number, number, number, number];
/** Godot's Transform3D as twelve numbers: the x, y and z axes, then the origin. */
export type Xform = readonly number[];

export const boxSize = (b: Box): Vec3 => [b[3] - b[0], b[4] - b[1], b[5] - b[2]];
export const boxCenter = (b: Box): Vec3 => [(b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2];
export const grow = (b: Box, by: number): Box => [b[0] - by, b[1] - by, b[2] - by, b[3] + by, b[4] + by, b[5] + by];
export const boxesTouch = (a: Box, b: Box): boolean => a[0] <= b[3] && b[0] <= a[3] && a[1] <= b[4] && b[1] <= a[4] && a[2] <= b[5] && b[2] <= a[5];
export const volume = (b: Box): number => (b[3] - b[0]) * (b[4] - b[1]) * (b[5] - b[2]);

export function apply(m: Xform, x: number, y: number, z: number): Vec3 {
  return [m[0]! * x + m[3]! * y + m[6]! * z + m[9]!, m[1]! * x + m[4]! * y + m[7]! * z + m[10]!, m[2]! * x + m[5]! * y + m[8]! * z + m[11]!];
}

export function determinant(m: Xform): number {
  return m[0]! * (m[4]! * m[8]! - m[7]! * m[5]!) - m[3]! * (m[1]! * m[8]! - m[7]! * m[2]!) + m[6]! * (m[1]! * m[5]! - m[4]! * m[2]!);
}

/** The inverse transform, or undefined for one that flattens the mesh (a scale of zero). */
export function invert(m: Xform): number[] | undefined {
  const det = determinant(m);
  if (!Number.isFinite(det) || Math.abs(det) < 1e-18) return undefined;
  const d = 1 / det;
  const a = [
    (m[4]! * m[8]! - m[7]! * m[5]!) * d, (m[7]! * m[2]! - m[1]! * m[8]!) * d, (m[1]! * m[5]! - m[4]! * m[2]!) * d,
    (m[6]! * m[5]! - m[3]! * m[8]!) * d, (m[0]! * m[8]! - m[6]! * m[2]!) * d, (m[3]! * m[2]! - m[0]! * m[5]!) * d,
    (m[3]! * m[7]! - m[6]! * m[4]!) * d, (m[6]! * m[1]! - m[0]! * m[7]!) * d, (m[0]! * m[4]! - m[3]! * m[1]!) * d,
  ];
  const o = [m[9]!, m[10]!, m[11]!];
  return [...a, ...[0, 1, 2].map((i) => -(a[i]! * o[0]! + a[i + 3]! * o[1]! + a[i + 6]! * o[2]!))];
}

/** The box around a transformed box. */
export function moveBox(m: Xform, b: Box): Box {
  const out: Box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < 8; i++) {
    const p = apply(m, b[i & 1 ? 3 : 0], b[i & 2 ? 4 : 1], b[i & 4 ? 5 : 2]);
    for (let k = 0; k < 3; k++) {
      out[k] = Math.min(out[k]!, p[k]!);
      out[k + 3] = Math.max(out[k + 3]!, p[k]!);
    }
  }
  return out;
}

const LEAF = 8;

/** A triangle mesh in its own space: nine numbers per triangle, and a tree of boxes over them. */
export class TriMesh {
  readonly count: number;
  readonly box: Box;
  /** Edges only one triangle uses: a sheet (terrain, a plane, an open shell) has them, a closed body has none. */
  readonly border: Float32Array;
  /** Closed, and its triangles face outward. */
  readonly solid: boolean;
  private readonly order: Uint32Array;
  private readonly boxes: number[] = [];
  /** Per node: the first triangle and the count for a leaf, else the index of the right child and 0. */
  private readonly nodes: number[] = [];

  constructor(readonly tris: Float32Array) {
    this.count = Math.floor(tris.length / 9);
    this.order = new Uint32Array(this.count);
    for (let i = 0; i < this.count; i++) this.order[i] = i;
    const centers = new Float32Array(this.count * 3);
    for (let i = 0; i < this.count; i++) for (let k = 0; k < 3; k++) centers[i * 3 + k] = (tris[i * 9 + k]! + tris[i * 9 + 3 + k]! + tris[i * 9 + 6 + k]!) / 3;
    if (this.count) this.build(0, this.count, centers);
    this.box = this.count ? (this.boxes.slice(0, 6) as Box) : [0, 0, 0, 0, 0, 0];
    this.border = this.openEdges();
    this.solid = this.count > 0 && this.border.length === 0 && this.signedVolume() > 0;
  }

  private build(from: number, to: number, centers: Float32Array): number {
    const index = this.nodes.length / 2;
    this.nodes.push(0, 0);
    const b: Box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let i = from; i < to; i++) {
      const t = this.order[i]! * 9;
      for (let v = 0; v < 9; v++) {
        const k = v % 3;
        const x = this.tris[t + v]!;
        if (x < b[k]!) b[k] = x;
        if (x > b[k + 3]!) b[k + 3] = x;
      }
    }
    this.boxes.push(...b);
    if (to - from <= LEAF) {
      this.nodes[index * 2] = from;
      this.nodes[index * 2 + 1] = to - from;
      return index;
    }
    const size = boxSize(b);
    const axis = size[0] >= size[1] && size[0] >= size[2] ? 0 : size[1] >= size[2] ? 1 : 2;
    this.order.subarray(from, to).sort((p, q) => centers[p * 3 + axis]! - centers[q * 3 + axis]!);
    const mid = (from + to) >> 1;
    this.build(from, mid, centers);
    this.nodes[index * 2] = this.build(mid, to, centers);
    return index;
  }

  /** Calls `visit` with each triangle whose tree box touches `b` (in mesh space), until it returns true. */
  visit(b: Box, visit: (triangle: number) => boolean | void): boolean {
    if (!this.count) return false;
    const stack = [0];
    while (stack.length) {
      const n = stack.pop()!;
      const o = n * 6;
      const x = this.boxes;
      if (x[o]! > b[3] || x[o + 3]! < b[0] || x[o + 1]! > b[4] || x[o + 4]! < b[1] || x[o + 2]! > b[5] || x[o + 5]! < b[2]) continue;
      const leaf = this.nodes[n * 2 + 1]!;
      if (leaf) {
        for (let i = 0; i < leaf; i++) if (visit(this.order[this.nodes[n * 2]! + i]!)) return true;
      } else stack.push(this.nodes[n * 2]!, n + 1);
    }
    return false;
  }

  private openEdges(): Float32Array {
    const size = Math.max(...boxSize(this.box), 1e-6);
    // Points closer than this are one point: a mesh repeats a vertex for every normal and UV.
    const snap = Math.max(size * 1e-5, 1e-5);
    const ids = new Map<string, number>();
    const id = (t: number, v: number): number => {
      const key = `${Math.round(this.tris[t * 9 + v * 3]! / snap)},${Math.round(this.tris[t * 9 + v * 3 + 1]! / snap)},${Math.round(this.tris[t * 9 + v * 3 + 2]! / snap)}`;
      let n = ids.get(key);
      if (n === undefined) ids.set(key, (n = ids.size));
      return n;
    };
    const edges = new Map<number, number>();
    for (let t = 0; t < this.count; t++) {
      const p = [id(t, 0), id(t, 1), id(t, 2)];
      if (p[0] === p[1] || p[1] === p[2] || p[0] === p[2]) continue;
      for (let e = 0; e < 3; e++) {
        const a = p[e]!;
        const b = p[(e + 1) % 3]!;
        const key = Math.min(a, b) * 67_108_864 + Math.max(a, b);
        edges.set(key, edges.has(key) ? -1 : t * 3 + e);
      }
    }
    const out: number[] = [];
    for (const at of edges.values()) {
      if (at < 0) continue;
      const t = Math.floor(at / 3) * 9;
      const e = at % 3;
      const f = (e + 1) % 3;
      out.push(this.tris[t + e * 3]!, this.tris[t + e * 3 + 1]!, this.tris[t + e * 3 + 2]!, this.tris[t + f * 3]!, this.tris[t + f * 3 + 1]!, this.tris[t + f * 3 + 2]!);
    }
    return new Float32Array(out);
  }

  /** Positive when the faces look outward: Godot's front faces are clockwise. */
  private signedVolume(): number {
    let v = 0;
    const t = this.tris;
    for (let i = 0; i < t.length; i += 9) {
      v -= t[i]! * (t[i + 4]! * t[i + 8]! - t[i + 5]! * t[i + 7]!) - t[i + 1]! * (t[i + 3]! * t[i + 8]! - t[i + 5]! * t[i + 6]!) + t[i + 2]! * (t[i + 3]! * t[i + 7]! - t[i + 4]! * t[i + 6]!);
    }
    return v;
  }
}

/** A mesh somewhere in the world. */
export class Placed {
  readonly box: Box;
  readonly inverse: number[] | undefined;
  constructor(
    readonly mesh: TriMesh,
    readonly xform: Xform,
  ) {
    this.inverse = mesh.count ? invert(xform) : undefined;
    this.box = moveBox(xform, mesh.box);
  }

  /** The three corners of a triangle in the world. */
  corners(triangle: number): [Vec3, Vec3, Vec3] {
    const t = this.mesh.tris;
    const o = triangle * 9;
    return [apply(this.xform, t[o]!, t[o + 1]!, t[o + 2]!), apply(this.xform, t[o + 3]!, t[o + 4]!, t[o + 5]!), apply(this.xform, t[o + 6]!, t[o + 7]!, t[o + 8]!)];
  }

  /** True when a triangle of this mesh touches the box. */
  touches(b: Box): boolean {
    if (!this.inverse || !boxesTouch(this.box, b)) return false;
    return this.mesh.visit(moveBox(this.inverse, b), (t) => triangleTouchesBox(this.corners(t), b));
  }

  /** The distances from `from` along `dir` to every triangle hit, up to `max`, nearest first. */
  hits(from: Vec3, dir: Vec3, max: number): number[] {
    if (!this.inverse) return [];
    const to: Vec3 = [from[0] + dir[0] * max, from[1] + dir[1] * max, from[2] + dir[2] * max];
    const ray: Box = [Math.min(from[0], to[0]), Math.min(from[1], to[1]), Math.min(from[2], to[2]), Math.max(from[0], to[0]), Math.max(from[1], to[1]), Math.max(from[2], to[2])];
    if (!boxesTouch(this.box, ray)) return [];
    const out: number[] = [];
    this.mesh.visit(grow(moveBox(this.inverse, ray), 1e-6), (t) => {
      const d = rayTriangle(from, dir, this.corners(t));
      if (d !== undefined && d <= max) out.push(d);
    });
    return out.sort((a, b) => a - b);
  }
}

/** Finds what stands over or under a point: boxes by the squares of the ground plan they cover. */
export class Columns<T extends { box: Box }> {
  private readonly cells = new Map<string, T[]>();
  /** Too wide for the grid: always looked at. */
  private readonly wide: T[] = [];
  constructor(
    items: readonly T[],
    private readonly cell = 16,
  ) {
    for (const i of items) {
      const [x0, z0, x1, z1] = [i.box[0], i.box[2], i.box[3], i.box[5]].map((n) => Math.floor(n / cell)) as [number, number, number, number];
      if ((x1 - x0 + 1) * (z1 - z0 + 1) > 256) {
        this.wide.push(i);
        continue;
      }
      for (let x = x0; x <= x1; x++) {
        for (let z = z0; z <= z1; z++) {
          const list = this.cells.get(`${x},${z}`);
          if (list) list.push(i);
          else this.cells.set(`${x},${z}`, [i]);
        }
      }
    }
  }

  /** What covers the point (x, z), at any height. */
  *at(x: number, z: number): Generator<T> {
    for (const list of [this.cells.get(`${Math.floor(x / this.cell)},${Math.floor(z / this.cell)}`) ?? [], this.wide]) {
      for (const i of list) if (i.box[0] <= x && x <= i.box[3] && i.box[2] <= z && z <= i.box[5]) yield i;
    }
  }
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Möller-Trumbore, both sides. */
export function rayTriangle(from: Vec3, dir: Vec3, [a, b, c]: [Vec3, Vec3, Vec3]): number | undefined {
  const e1 = sub(b, a);
  const e2 = sub(c, a);
  const p = cross(dir, e2);
  const det = dot(e1, p);
  if (Math.abs(det) < 1e-12) return undefined;
  const s = sub(from, a);
  const u = dot(s, p) / det;
  if (u < -1e-6 || u > 1 + 1e-6) return undefined;
  const q = cross(s, e1);
  const v = dot(dir, q) / det;
  if (v < -1e-6 || u + v > 1 + 1e-6) return undefined;
  const t = dot(e2, q) / det;
  return t >= 0 ? t : undefined;
}

/** Separating axes: the three box axes, the triangle's normal and the nine edge pairs. */
export function triangleTouchesBox(tri: [Vec3, Vec3, Vec3], b: Box): boolean {
  const c = boxCenter(b);
  const h: Vec3 = [(b[3] - b[0]) / 2, (b[4] - b[1]) / 2, (b[5] - b[2]) / 2];
  const v = tri.map((p) => sub(p, c)) as [Vec3, Vec3, Vec3];
  for (let k = 0; k < 3; k++) if (Math.min(v[0][k]!, v[1][k]!, v[2][k]!) > h[k]! || Math.max(v[0][k]!, v[1][k]!, v[2][k]!) < -h[k]!) return false;
  const edges = [sub(v[1], v[0]), sub(v[2], v[1]), sub(v[0], v[2])];
  const apart = (axis: Vec3): boolean => {
    const r = h[0] * Math.abs(axis[0]) + h[1] * Math.abs(axis[1]) + h[2] * Math.abs(axis[2]);
    const p = [dot(v[0], axis), dot(v[1], axis), dot(v[2], axis)];
    return Math.min(...p) > r || Math.max(...p) < -r;
  };
  if (apart(cross(edges[0]!, edges[1]!))) return false;
  for (const e of edges) for (const axis of [[0, -e[2], e[1]], [e[2], 0, -e[0]], [-e[1], e[0], 0]] as Vec3[]) if (apart(axis)) return false;
  return true;
}

/** The area two triangles in one plane share: `axis` is the direction to look along (the largest of the normal). */
export function overlapArea(p: [Vec3, Vec3, Vec3], q: [Vec3, Vec3, Vec3], normal: Vec3): number {
  const n = normal.map(Math.abs);
  const drop = n[0]! >= n[1]! && n[0]! >= n[2]! ? 0 : n[1]! >= n[2]! ? 1 : 2;
  const [i, j] = drop === 0 ? [1, 2] : drop === 1 ? [0, 2] : [0, 1];
  const flat = (t: [Vec3, Vec3, Vec3]): [number, number][] => {
    const out = t.map((v) => [v[i!]!, v[j!]!] as [number, number]);
    const area = (out[1]![0] - out[0]![0]) * (out[2]![1] - out[0]![1]) - (out[2]![0] - out[0]![0]) * (out[1]![1] - out[0]![1]);
    return area < 0 ? out.reverse() : out;
  };
  let poly = flat(p);
  const clip = flat(q);
  // Sutherland-Hodgman: cut the first triangle with each side of the second.
  for (let e = 0; e < 3 && poly.length; e++) {
    const a = clip[e]!;
    const b = clip[(e + 1) % 3]!;
    const side = (v: [number, number]) => (b[0] - a[0]) * (v[1] - a[1]) - (b[1] - a[1]) * (v[0] - a[0]);
    const next: [number, number][] = [];
    poly.forEach((v, k) => {
      const w = poly[(k + 1) % poly.length]!;
      const sv = side(v);
      const sw = side(w);
      if (sv >= 0) next.push(v);
      if ((sv > 0 && sw < 0) || (sv < 0 && sw > 0)) next.push([v[0] + ((w[0] - v[0]) * sv) / (sv - sw), v[1] + ((w[1] - v[1]) * sv) / (sv - sw)]);
    });
    poly = next;
  }
  let area = 0;
  poly.forEach((v, k) => {
    const w = poly[(k + 1) % poly.length]!;
    area += v[0] * w[1] - w[0] * v[1];
  });
  // Back from the shadow on the axis plane to the area in the triangle's own plane.
  return Math.abs(area) / 2 / Math.max(n[drop]! / Math.hypot(...normal), 1e-6);
}
