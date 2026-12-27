import { auditNavigation, type NavFacts } from "./navigation.js";
import { apply, boxCenter, boxesTouch, boxSize, Columns, cross, determinant, dot, grow, overlapArea, Placed, TriMesh, volume, type Box, type Vec3, type Xform } from "./geometry.js";

/**
 * The rules of the world audit, on the geometry a scene has once it runs: objects that hang in the air or lie under the
 * ground, geometry placed twice, faces that flicker, ground tiles that do not meet, walls you can walk through. Each
 * rule reports only what the numbers settle; what may be meant that way is an info.
 */

export type WorldRule = "world/duplicate" | "world/z-fighting" | "world/floating" | "world/buried" | "world/hidden-inside" | "world/seam" | "world/no-collision" | "world/navigation" | "world/far-from-origin";
export type WorldSeverity = "warning" | "info";

export const WORLD_RULES: Record<WorldRule, { title: string; fix: string }> = {
  "world/duplicate": { title: "The same mesh twice in one place", fix: "Delete one of the two: both are drawn, and their faces flicker." },
  "world/z-fighting": { title: "Two faces in one plane", fix: "Move one of them a few millimetres (2 cm for something seen from far away), or cut the hidden part away." },
  "world/floating": { title: "Hangs in the air", fix: "Lower it by the gap in the message, or attach it to what should carry it." },
  "world/buried": { title: "Under the ground", fix: "Raise it above the ground surface over it, or delete it: nobody can see it." },
  "world/hidden-inside": { title: "Inside another solid object", fix: "Move it out, or delete it: it is drawn and never seen." },
  "world/seam": { title: "Ground tiles that do not meet", fix: "Give both tiles the same height at their shared border (the same height source, or stitch the border vertices)." },
  "world/no-collision": { title: "Nothing to bump into", fix: "Give it a StaticBody3D with a shape (import option Generate Physics, or a -col suffix in the model), or ignore it when it is only scenery." },
  "world/navigation": { title: "Out of reach on the navigation mesh", fix: "Bake the mesh again with what connects the parts in it (stairs and ramps under agent_max_slope and agent_max_climb, doorways wider than twice agent_radius), or join them with a NavigationLink3D; move an agent onto the mesh." },
  "world/far-from-origin": { title: "Far from the world origin", fix: "Shift the world back to the origin when the player gets far (a floating origin), or use a double-precision build of Godot." },
};

/** One mesh of the scene, as the probe reports it. `mesh` is an index into the meshes. */
export interface WorldInstance {
  path: string;
  /** Which copy, for a MultiMesh or GridMap. */
  copy?: number;
  mesh: number;
  xform: Xform;
  /** Under a RigidBody3D, CharacterBody3D, VehicleBody3D or Camera3D: it moves, so where it starts says little. */
  dynamic?: boolean;
  /** Under an Area3D (a pickup, a trigger), or moved by a script of its own: it may hang there on purpose. */
  loose?: boolean;
  /** visibility_range_begin and _end, when set: levels of detail share a place on purpose. */
  range?: [number, number];
  /** The material draws both sides or the back: seen from inside. */
  inside?: boolean;
  /** Transparent, or without depth test. */
  overlay?: boolean;
  /** The share of the sampled surface points with a collider at them; undefined when it was not measured. */
  collision?: number;
}

export interface WorldFacts {
  meshes: { name: string; tris: Float32Array }[];
  instances: WorldInstance[];
  /** The scene has a body that moves by itself (a CharacterBody3D, RigidBody3D or VehicleBody3D). */
  movers: number;
  /** A double-precision build. */
  double?: boolean;
  /** The navigation mesh, when the scene has one. */
  navigation?: NavFacts;
}

export interface WorldFinding {
  rule: WorldRule;
  severity: WorldSeverity;
  /** The node (or the first of them). */
  node: string;
  message: string;
  /** Where in the world, to put a camera there. */
  at: Vec3;
  /** How many objects this finding stands for. */
  count: number;
  /** More of them, by path (at most five). */
  also?: string[];
}

export interface AuditOptions {
  /** Node paths or names to leave out, as globs: "*cloud*". */
  ignore?: string[];
  /** Only these rules. */
  rules?: WorldRule[];
}

/** How far apart things may be and still touch, in metres. */
const TOUCH = 0.05;
/** The smallest gap under something that is worth a line. */
const GAP = 0.08;
/** Two faces closer than this flicker at a few metres. */
const PLANE = 0.002;
const MIN_OVERLAP = 0.05;
/** A direction a little off the axes, so a ray does not run along an edge. */
const ASKEW: Vec3 = [0.9017, 0.3331, 0.2757];
/** Beyond this a 32-bit position is rounded to about a millimetre. */
const FAR = 8192;
/** Things that are up there on purpose. */
const AIRBORNE = /cloud|sky|star(?!t|ter)|moon|sun(?:\b|_|\d)|bird|horizon|aurora|nebula|planet/i;
/** Things nobody expects to bump into. */
const SOFT = /grass|leaf|leaves|foliage|flower|bush|cloud|sky|water|sea|river|lake|decal|marking|fx|smoke|fog|glow|shadow|light|wire|cable|sign_?text|label/i;

const metres = (n: number): string => (Math.abs(n) >= 100 ? `${Math.round(n)} m` : Math.abs(n) >= 1 ? `${n.toFixed(1)} m` : Math.abs(n) >= 0.01 ? `${Math.round(n * 100)} cm` : `${(n * 1000).toFixed(1)} mm`);
export const place = (p: Vec3): string => `(${p.map((n) => (Math.abs(n) >= 100 ? n.toFixed(0) : n.toFixed(1))).join(", ")})`;
const label = (i: WorldInstance): string => (i.copy === undefined ? i.path : `${i.path}[${i.copy}]`);
/** `*` stands for any text and `?` for one character; upper and lower case are the same. */
const glob = (text: string): RegExp => new RegExp(`^${text.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`, "i");
const nameOf = (i: WorldInstance): string => i.path.split("/").pop()!;

interface Item extends WorldInstance {
  placed: Placed;
  box: Box;
  name: string;
}

export interface WorldAudit {
  findings: WorldFinding[];
  instances: number;
  triangles: number;
  box?: Box;
  notes: string[];
}

export function auditWorld(facts: WorldFacts, options: AuditOptions = {}): WorldAudit {
  const notes: string[] = [];
  const meshes = facts.meshes.map((m) => new TriMesh(m.tris));
  const globs = (options.ignore ?? []).map(glob);
  const ignored = (i: WorldInstance) => globs.some((g) => g.test(nameOf(i)) || g.test(i.path));
  const kept = facts.instances.filter((i) => !ignored(i));
  if (kept.length < facts.instances.length) notes.push(`${facts.instances.length - kept.length} left out by ignore`);
  const items: Item[] = [];
  let flat = 0;
  for (const i of kept) {
    const placed = new Placed(meshes[i.mesh]!, i.xform);
    if (!placed.inverse) {
      flat++;
      continue;
    }
    items.push({ ...i, placed, box: placed.box, name: facts.meshes[i.mesh]!.name });
  }
  if (flat) notes.push(`${flat} with a scale of zero or without triangles, not looked at`);
  const wants = (rule: WorldRule) => !options.rules?.length || options.rules.includes(rule);
  const pairs = touchingPairs(items);
  const columns = new Columns(items);
  const twins = new Set<string>();
  const findings: WorldFinding[] = [];
  if (wants("world/duplicate") || wants("world/z-fighting")) {
    const found = duplicates(items, pairs, twins);
    if (wants("world/duplicate")) findings.push(...found);
  }
  if (wants("world/z-fighting")) findings.push(...zFighting(items, pairs, twins));
  // What is lost inside another body has that one problem, not also "hangs in the air".
  const hidden = new Set<Item>();
  const inside = hiddenInside(items, pairs, twins, hidden);
  if (wants("world/hidden-inside")) findings.push(...inside);
  if (wants("world/floating")) findings.push(...floating(items, pairs, hidden, columns));
  if (wants("world/buried")) findings.push(...buried(items, hidden, columns));
  if (wants("world/seam")) findings.push(...seams(items));
  if (wants("world/no-collision")) findings.push(...noCollision(items, facts.movers));
  if (wants("world/far-from-origin") && !facts.double) findings.push(...farFromOrigin(items));
  if (facts.navigation && wants("world/navigation")) {
    findings.push(
      ...auditNavigation(
        facts.navigation,
        (path) => globs.some((g) => g.test(path.split("/").pop()!) || g.test(path)),
        ([x, y, z]) => [...columns.at(x, z)].some((o) => o.placed.mesh.solid && !o.dynamic && o.placed.hits([x, y + 0.3, z], ASKEW, Math.hypot(...boxSize(o.box)) + 1).length % 2 === 1),
      ),
    );
  }
  const order = Object.keys(WORLD_RULES);
  findings.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "warning" ? -1 : 1) || order.indexOf(a.rule) - order.indexOf(b.rule) || b.count - a.count || a.node.localeCompare(b.node));
  const triangles = items.reduce((n, i) => n + i.placed.mesh.count, 0);
  const box = items.length ? items.map((i) => i.box).reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2]), Math.max(a[3], b[3]), Math.max(a[4], b[4]), Math.max(a[5], b[5])] as Box) : undefined;
  return { findings, instances: items.length, triangles, ...(box ? { box } : {}), notes };
}

/** Every pair whose boxes come within TOUCH of each other (a sweep along x). */
function touchingPairs(items: Item[]): [number, number][] {
  const order = items.map((_, i) => i).sort((a, b) => items[a]!.box[0] - items[b]!.box[0]);
  const out: [number, number][] = [];
  let active: number[] = [];
  for (const i of order) {
    const box = grow(items[i]!.box, TOUCH);
    active = active.filter((j) => items[j]!.box[3] >= box[0]);
    for (const j of active) if (boxesTouch(box, items[j]!.box)) out.push(j < i ? [j, i] : [i, j]);
    active.push(i);
  }
  return out;
}

/**
 * False for two levels of detail: both have a visibility range, and not the same one. Their ranges may overlap a little
 * to fade into each other.
 */
function seenTogether(a: Item, b: Item): boolean {
  return !a.range || !b.range || (a.range[0] === b.range[0] && a.range[1] === b.range[1]);
}

const key = (a: number, b: number): string => `${a},${b}`;

/** Findings of one kind that share a parent and a mesh become one, with a count. */
function group(found: (WorldFinding & { group: string })[]): WorldFinding[] {
  const groups = new Map<string, WorldFinding & { group: string }>();
  for (const f of found) {
    const known = groups.get(`${f.rule}|${f.severity}|${f.group}`);
    if (!known) {
      groups.set(`${f.rule}|${f.severity}|${f.group}`, { ...f });
      continue;
    }
    known.count += f.count;
    if ((known.also ??= []).length < 5) known.also.push(f.node);
  }
  return [...groups.values()].map(({ group: _, ...f }) => f);
}

/** Where an item belongs: its parents with the numbers left out, so Coin1/Mesh and Coin12/Mesh are one group. */
const parentOf = (path: string): string => path.replace(/\d+/g, "#").replace(/@[^/]*/g, "@");

function duplicates(items: Item[], pairs: [number, number][], twins: Set<string>): WorldFinding[] {
  const out: (WorldFinding & { group: string })[] = [];
  for (const [a, b] of pairs) {
    const [p, q] = [items[a]!, items[b]!];
    if (p.mesh !== q.mesh || !seenTogether(p, q)) continue;
    const size = Math.max(...boxSize(p.placed.mesh.box), 1e-3);
    // The axes matter as far as they move the mesh's corners: within a millimetre is the same place.
    if (!p.xform.every((v, k) => Math.abs(v - q.xform[k]!) * (k < 9 ? size : 1) < 0.001)) continue;
    twins.add(key(a, b));
    out.push({ rule: "world/duplicate", severity: "warning", node: label(q), message: `${label(q)} is the same mesh (${q.name}) in exactly the same place as ${label(p)}`, at: boxCenter(p.box), count: 1, group: `${parentOf(q.path)}|${q.name}` });
  }
  return group(out);
}

/** The faces of an item that are large enough to see flicker, in the world. */
function facets(item: Item, within: Box): { corners: [Vec3, Vec3, Vec3]; normal: Vec3; d: number }[] {
  const out: { corners: [Vec3, Vec3, Vec3]; normal: Vec3; d: number }[] = [];
  const flip = determinant(item.xform) < 0 ? 1 : -1;
  item.placed.mesh.visit(moveInto(item, within), (t) => {
    const corners = item.placed.corners(t);
    const n = cross([corners[1][0] - corners[0][0], corners[1][1] - corners[0][1], corners[1][2] - corners[0][2]], [corners[2][0] - corners[0][0], corners[2][1] - corners[0][1], corners[2][2] - corners[0][2]]);
    const length = Math.hypot(...n);
    if (length / 2 < 0.001) return;
    const normal = n.map((x) => (x / length) * flip) as Vec3;
    out.push({ corners, normal, d: dot(normal, corners[0]) });
  });
  return out;
}

function moveInto(item: Item, b: Box): Box {
  const inv = item.placed.inverse!;
  const out: Box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < 8; i++) {
    const p = apply(inv, b[i & 1 ? 3 : 0], b[i & 2 ? 4 : 1], b[i & 4 ? 5 : 2]);
    for (let k = 0; k < 3; k++) {
      out[k] = Math.min(out[k]!, p[k]!);
      out[k + 3] = Math.max(out[k + 3]!, p[k]!);
    }
  }
  return out;
}

const MAX_FACETS = 4000;

function zFighting(items: Item[], pairs: [number, number][], twins: Set<string>): WorldFinding[] {
  const out: (WorldFinding & { group: string })[] = [];
  for (const [a, b] of pairs) {
    if (twins.has(key(a, b))) continue;
    const [p, q] = [items[a]!, items[b]!];
    if (p.dynamic || q.dynamic || p.overlay || q.overlay || !seenTogether(p, q)) continue;
    const shared: Box = [Math.max(p.box[0], q.box[0]), Math.max(p.box[1], q.box[1]), Math.max(p.box[2], q.box[2]), Math.min(p.box[3], q.box[3]), Math.min(p.box[4], q.box[4]), Math.min(p.box[5], q.box[5])];
    const area = grow(shared, PLANE);
    if (area[0] > area[3] || area[1] > area[4] || area[2] > area[5]) continue;
    const mine = facets(p, area);
    const theirs = mine.length ? facets(q, area) : [];
    if (!theirs.length || mine.length > MAX_FACETS || theirs.length > MAX_FACETS) continue;
    theirs.sort((x, y) => x.d - y.d);
    let total = 0;
    let gap = 0;
    let at: Vec3 | undefined;
    let best = 0;
    for (const f of mine) {
      // Faces that look the same way and lie in one plane; a face that looks the other way is never seen with it.
      let lo = 0;
      let hi = theirs.length;
      const slack = PLANE + 0.02;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (theirs[mid]!.d < f.d - slack) lo = mid + 1;
        else hi = mid;
      }
      for (let i = lo; i < theirs.length && theirs[i]!.d <= f.d + slack; i++) {
        const g = theirs[i]!;
        if (dot(f.normal, g.normal) < 0.99999) continue;
        const apart = Math.max(...g.corners.map((c) => Math.abs(dot(f.normal, c) - f.d)));
        if (apart > PLANE) continue;
        const over = overlapArea(f.corners, g.corners, f.normal);
        if (over < 1e-4) continue;
        total += over;
        gap = Math.max(gap, apart);
        if (over > best) {
          best = over;
          at = [0, 1, 2].map((k) => Math.min(Math.max((g.corners[0][k]! + g.corners[1][k]! + g.corners[2][k]!) / 3, shared[k]!), shared[k + 3]!)) as Vec3;
        }
      }
    }
    if (total < MIN_OVERLAP || !at) continue;
    out.push({
      rule: "world/z-fighting",
      severity: gap < 0.0003 ? "warning" : "info",
      node: label(q),
      message: `${label(q)} and ${label(p)} have ${total >= 10 ? Math.round(total) : total.toFixed(2)} m2 of faces ${gap < 0.0003 ? "in the same plane: they flicker" : `${metres(gap)} apart: they flicker from a distance`}`,
      at,
      count: 1,
      group: [`${parentOf(q.path)}|${q.name}`, `${parentOf(p.path)}|${p.name}`].sort().join("|"),
    });
  }
  return group(out);
}

/** Large and wide: something the rest of the world stands on. */
function isGround(i: Item): boolean {
  const [x, , z] = boxSize(i.box);
  return Math.min(x, z) >= 20 && !i.dynamic && !AIRBORNE.test(i.path);
}

function floating(items: Item[], pairs: [number, number][], hidden: Set<Item>, columns: Columns<Item>): WorldFinding[] {
  const parent = items.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
    return i;
  };
  for (const [a, b] of pairs) {
    if (find(a) === find(b)) continue;
    const [p, q] = [items[a]!, items[b]!];
    // The smaller one as a box against the triangles of the larger one.
    const [small, large] = volume(p.box) <= volume(q.box) ? [p, q] : [q, p];
    if (large.placed.touches(grow(small.box, TOUCH))) parent[find(a)] = find(b);
  }
  const footprint = (i: Item) => boxSize(i.box)[0] * boxSize(i.box)[2];
  const widest = items.reduce<number>((best, i, n) => (AIRBORNE.test(i.path) || i.dynamic ? best : best < 0 || footprint(i) > footprint(items[best]!) ? n : best), -1);
  if (widest < 0 || footprint(items[widest]!) < 4) return [];
  const carried = new Set<number>([find(widest)]);
  items.forEach((i, n) => {
    if (isGround(i)) carried.add(find(n));
  });
  const loose = new Map<number, Item[]>();
  items.forEach((i, n) => {
    const root = find(n);
    if (!carried.has(root)) loose.set(root, [...(loose.get(root) ?? []), i]);
  });
  const out: (WorldFinding & { group: string })[] = [];
  for (const parts of loose.values()) {
    if (parts.some((p) => p.dynamic || hidden.has(p) || AIRBORNE.test(p.path))) continue;
    const main = parts.reduce((a, b) => (volume(b.box) > volume(a.box) ? b : a));
    const lowest = parts.reduce((a, b) => (b.box[1] < a.box[1] ? b : a));
    const mine = new Set(parts);
    let gap = Infinity;
    for (const [fx, fz] of [[0.5, 0.5], [0.2, 0.2], [0.8, 0.2], [0.2, 0.8], [0.8, 0.8]]) {
      const b = lowest.box;
      const from: Vec3 = [b[0] + (b[3] - b[0]) * fx!, b[1], b[2] + (b[5] - b[2]) * fz!];
      for (const other of columns.at(from[0], from[2])) {
        if (mine.has(other)) continue;
        const hit = other.placed.hits(from, [0, -1, 0], 500)[0];
        if (hit !== undefined && hit < gap) gap = hit;
      }
    }
    // Nothing below it at all (a space scene, the edge of the world): there is no height it should have.
    if (gap === Infinity || gap <= GAP) continue;
    const near = gap <= 3 && !parts.some((p) => p.loose);
    out.push({
      rule: "world/floating",
      // A few metres up is a mistake; higher than that, or a pickup, someone may have put it there.
      severity: near ? "warning" : "info",
      node: label(main),
      message: `${label(main)}${parts.length > 1 ? ` (${parts.length} parts)` : ""} touches nothing and hangs ${metres(gap)} above what is below it`,
      at: boxCenter(main.box),
      count: 1,
      group: `${parentOf(main.path)}|${main.name}`,
    });
  }
  return group(out);
}

function buried(items: Item[], hidden: Set<Item>, columns: Columns<Item>): WorldFinding[] {
  const ground = items.filter((i) => isGround(i) && i.placed.mesh.border.length > 0);
  if (!ground.length) return [];
  const out: (WorldFinding & { group: string })[] = [];
  for (const i of items) {
    if (i.dynamic || hidden.has(i) || isGround(i) || Math.max(...boxSize(i.box)) > 30) continue;
    const b = i.box;
    let deepest = Infinity;
    let covered = true;
    for (const [fx, fz] of [[0.5, 0.5], [0, 0], [1, 0], [0, 1], [1, 1]]) {
      const x = b[0] + (b[3] - b[0]) * fx!;
      const z = b[2] + (b[5] - b[2]) * fz!;
      const up = ground.map((g) => g.placed.hits([x, b[4], z], [0, 1, 0], 200)[0]).filter((h) => h !== undefined);
      const over = up.length ? Math.min(...up) : undefined;
      // A floor below it means a tunnel or a cellar.
      if (over === undefined || over < TOUCH || [...columns.at(x, z)].some((o) => o !== i && o.placed.hits([x, b[1] - 0.001, z], [0, -1, 0], 30).length > 0)) {
        covered = false;
        break;
      }
      deepest = Math.min(deepest, over);
    }
    if (!covered) continue;
    out.push({ rule: "world/buried", severity: "warning", node: label(i), message: `${label(i)} lies wholly under the ground, its top ${metres(deepest)} below the surface`, at: boxCenter(b), count: 1, group: `${parentOf(i.path)}|${i.name}` });
  }
  return group(out);
}

function hiddenInside(items: Item[], pairs: [number, number][], twins: Set<string>, hidden: Set<Item>): WorldFinding[] {
  const out: (WorldFinding & { group: string })[] = [];
  for (const [a, b] of pairs) {
    if (twins.has(key(a, b))) continue;
    for (const [inner, outer] of [[items[a]!, items[b]!], [items[b]!, items[a]!]] as const) {
      if (!outer.placed.mesh.solid || outer.inside || outer.overlay || outer.dynamic || inner.dynamic || determinant(outer.xform) < 0) continue;
      const i = inner.box;
      const o = outer.box;
      if (i[0] < o[0] || i[1] < o[1] || i[2] < o[2] || i[3] > o[3] || i[4] > o[4] || i[5] > o[5]) continue;
      const points: Vec3[] = [boxCenter(i)];
      for (let n = 0; n < 8; n++) points.push([i[n & 1 ? 3 : 0], i[n & 2 ? 4 : 1], i[n & 4 ? 5 : 2]]);
      const length = Math.hypot(...boxSize(o)) + 1;
      if (outer.placed.touches(i) || !points.every((p) => outer.placed.hits(p, ASKEW, length).length % 2 === 1)) continue;
      hidden.add(inner);
      out.push({ rule: "world/hidden-inside", severity: "warning", node: label(inner), message: `${label(inner)} is wholly inside ${label(outer)}, a closed body: nobody can see it`, at: boxCenter(i), count: 1, group: `${parentOf(inner.path)}|${inner.name}|${parentOf(outer.path)}` });
      break;
    }
  }
  return group(out);
}

/** Ground tiles whose borders run along each other at another height: a crack you see through and trip over. */
function seams(items: Item[]): WorldFinding[] {
  const tiles = items.filter((i) => isGround(i) && i.placed.mesh.border.length > 0 && boxSize(i.box)[1] <= Math.max(boxSize(i.box)[0], boxSize(i.box)[2]));
  const out: WorldFinding[] = [];
  const cell = 0.02;
  const borders = tiles.map((t) => {
    const map = new Map<string, Vec3[]>();
    const e = t.placed.mesh.border;
    for (let i = 0; i < e.length; i += 3) {
      const p = apply(t.xform, e[i]!, e[i + 1]!, e[i + 2]!);
      const at = `${Math.round(p[0] / cell)},${Math.round(p[2] / cell)}`;
      const there = map.get(at);
      if (!there) map.set(at, [p]);
      else if (!there.some((q) => Math.abs(q[1] - p[1]) < 0.001)) there.push(p);
    }
    return map;
  });
  for (let a = 0; a < tiles.length; a++) {
    for (let b = a + 1; b < tiles.length; b++) {
      const [p, q] = [tiles[a]!, tiles[b]!];
      if (!seenTogether(p, q) || p.box[0] > q.box[3] + cell || q.box[0] > p.box[3] + cell || p.box[2] > q.box[5] + cell || q.box[2] > p.box[5] + cell) continue;
      let shared = 0;
      let open = 0;
      let worst = 0;
      let at: Vec3 | undefined;
      for (const v of [...borders[a]!.values()].flat()) {
        const [x, z] = [Math.round(v[0] / cell), Math.round(v[2] / cell)];
        // A border can pass over itself (a bridge over a road): the point at the nearest height counts.
        let near: Vec3 | undefined;
        for (let dx = -1; dx <= 1; dx++) {
          for (let dz = -1; dz <= 1; dz++) for (const q of borders[b]!.get(`${x + dx},${z + dz}`) ?? []) if (!near || Math.abs(q[1] - v[1]) < Math.abs(near[1] - v[1])) near = q;
        }
        if (!near) continue;
        shared++;
        const step = Math.abs(near[1] - v[1]);
        if (step <= 0.02) continue;
        open++;
        if (step > worst) {
          worst = step;
          at = [v[0], (v[1] + near[1]) / 2, v[2]];
        }
      }
      // A corner that touches is no border, a few odd points on a long one are its shape, and a step this high is a cliff.
      if (shared < 3 || open < Math.max(2, shared * 0.1) || !at || worst > 5) continue;
      out.push({ rule: "world/seam", severity: "warning", node: label(q), message: `${label(p)} and ${label(q)} do not meet: ${open} of ${shared} shared border points differ in height, by up to ${metres(worst)}`, at, count: 1 });
    }
  }
  return out;
}

function noCollision(items: Item[], movers: number): WorldFinding[] {
  // Without anything that moves by physics there is nothing to stop.
  if (!movers) return [];
  const out: (WorldFinding & { group: string })[] = [];
  for (const i of items) {
    if (i.collision !== 0 || i.dynamic || i.overlay || SOFT.test(i.path) || SOFT.test(i.name) || AIRBORNE.test(i.path)) continue;
    const size = boxSize(i.box);
    const big = [...size].sort((a, b) => b - a);
    // As large as a person in two directions: something to walk into or stand on.
    if (big[0]! < 1 || big[1]! < 0.5) continue;
    const ground = isGround(i);
    out.push({
      rule: "world/no-collision",
      severity: ground || big[0]! >= 2 ? "warning" : "info",
      node: label(i),
      message: `${label(i)} (${i.name}, ${size.map((s) => s.toFixed(1)).join(" x ")} m) has no collider anywhere on its surface: bodies ${ground ? "fall through it" : "go through it"}`,
      at: boxCenter(i.box),
      count: 1,
      group: `${parentOf(i.path)}|${i.name}`,
    });
  }
  return group(out);
}

function farFromOrigin(items: Item[]): WorldFinding[] {
  const distance = (i: Item) => Math.max(...boxCenter(i.box).map(Math.abs));
  // What is itself that large (a sky, a sea) has its centre near; count the things that stand far out.
  const far = items.filter((i) => distance(i) > FAR && !AIRBORNE.test(i.path));
  if (!far.length) return [];
  const worst = far.reduce((a, b) => (distance(b) > distance(a) ? b : a));
  const d = distance(worst);
  const step = 2 ** (Math.floor(Math.log2(d)) - 23);
  return [
    {
      rule: "world/far-from-origin",
      severity: d >= FAR * 2 ? "warning" : "info",
      node: label(worst),
      message: `${far.length} object${far.length === 1 ? "" : "s"} more than ${FAR} m from the origin, ${label(worst)} at ${(d / 1000).toFixed(1)} km: positions there are rounded to ${metres(step)}, so what moves there jitters`,
      at: boxCenter(worst.box),
      count: far.length,
    },
  ];
}
