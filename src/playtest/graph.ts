/**
 * Reachability on a 2D platformer level, from a grid of cells (a TileMapLayer dumped as text) and the jump the
 * actor really has (measured from its arc). Says which goals, checkpoints and secrets can be reached from the spawn,
 * which places trap the player (reachable, but the goal is not reachable from there: a soft lock), and the path a bot
 * can follow. Pure TypeScript; one character per cell, rows top to bottom:
 *
 *   #  solid           =  one-way platform (stand on it, pass from below)   M  moving platform travel (stand on it)
 *   B  spring (solid; standing on it gives `springUp` rows)                 ^  hazard (deadly)
 *   P  spawn   G  goal   C  checkpoint   S  secret   anything else: empty
 *
 * The actor is one cell wide and one cell tall.
 */

export interface LevelGrid {
  width: number;
  height: number;
  rows: string[];
}

export interface JumpReach {
  /** Rows the actor can rise in one jump. */
  up: number;
  /** Columns it can cross in one jump at the same height. */
  across: number;
  /** Rows a spring gives (default 3 * up). */
  springUp?: number;
}

export type Cell = [number, number];

export interface Edge {
  kind: "walk" | "fall" | "jump" | "spring";
  from: Cell;
  to: Cell;
}

export interface Reachability {
  spawn?: Cell;
  /** Standable cells reachable from the spawn. */
  reachable: Set<string>;
  markers: { kind: "goal" | "checkpoint" | "secret"; at: Cell; reachable: boolean }[];
  goalReachable: boolean;
  /** Reachable cells from which the goal cannot be reached (empty when the goal itself cannot be reached). */
  traps: Cell[];
  /** Shortest path from the spawn to the goal, as moves. */
  path: Edge[];
}

const key = (c: Cell) => `${c[0]},${c[1]}`;
const unkey = (k: string): Cell => k.split(",").map(Number) as Cell;

/** Text to grid: lines padded to the widest one. Blank lines at the start and end are dropped. */
export function parseAscii(text: string | string[]): LevelGrid {
  const lines = (Array.isArray(text) ? text : text.split("\n")).map((l) => l.replace(/\r$/, ""));
  while (lines.length && !lines[0]!.trim()) lines.shift();
  while (lines.length && !lines.at(-1)!.trim()) lines.pop();
  const width = Math.max(0, ...lines.map((l) => l.length));
  return { width, height: lines.length, rows: lines.map((l) => l.padEnd(width, ".")) };
}

export const at = (g: LevelGrid, x: number, y: number): string => (x < 0 || y < 0 || x >= g.width || y >= g.height ? (y >= g.height ? " " : "#") : g.rows[y]![x]!);
const solid = (c: string) => c === "#" || c === "B";
const support = (c: string) => solid(c) || c === "=" || c === "M";
const passable = (c: string) => !solid(c) && c !== "^";

/** A cell the actor can stand in: free, not deadly, with something to stand on below. */
export function standable(g: LevelGrid, x: number, y: number): boolean {
  if (x < 0 || x >= g.width || y < 0 || y >= g.height) return false;
  const c = at(g, x, y);
  return passable(c) && c !== "=" && c !== "M" && support(at(g, x, y + 1));
}

function find(g: LevelGrid, ch: string): Cell[] {
  const out: Cell[] = [];
  g.rows.forEach((row, y) => [...row].forEach((c, x) => c === ch && out.push([x, y])));
  return out;
}

const clearColumn = (g: LevelGrid, x: number, a: number, b: number) => {
  for (let y = Math.min(a, b); y <= Math.max(a, b); y++) if (!passable(at(g, x, y)) && !(at(g, x, y) === "=" || at(g, x, y) === "M")) return false;
  return true;
};
const clearRow = (g: LevelGrid, y: number, a: number, b: number) => {
  for (let x = Math.min(a, b); x <= Math.max(a, b); x++) if (!passable(at(g, x, y)) && !(at(g, x, y) === "=" || at(g, x, y) === "M")) return false;
  return true;
};

/** Every move from a standable cell. */
export function moves(g: LevelGrid, from: Cell, reach: JumpReach): Edge[] {
  const [x, y] = from;
  const out: Edge[] = [];
  const seen = new Set<string>();
  const add = (kind: Edge["kind"], to: Cell) => {
    const k = key(to);
    if (k === key(from) || seen.has(k)) return;
    seen.add(k);
    out.push({ kind, from, to });
  };
  for (const d of [-1, 1]) if (standable(g, x + d, y)) add("walk", [x + d, y]);
  // Falls: step off an edge and drift while falling.
  for (const d of [-1, 1]) {
    if (standable(g, x + d, y) || !passable(at(g, x + d, y))) continue;
    for (let tx = x + d; Math.abs(tx - x) <= Math.max(1, reach.across); tx += d) {
      if (!clearRow(g, y, x + d, tx)) break;
      let ty = y;
      while (ty < g.height && !standable(g, tx, ty)) {
        if (!passable(at(g, tx, ty)) && at(g, tx, ty) !== "=" && at(g, tx, ty) !== "M") break;
        ty++;
      }
      if (ty < g.height && standable(g, tx, ty) && ty > y && Math.abs(tx - x) <= 1 + Math.floor((ty - y) / 1.5) && clearColumn(g, tx, y, ty)) add("fall", [tx, ty]);
    }
  }
  const spring = at(g, x, y + 1) === "B";
  const up = spring ? (reach.springUp ?? reach.up * 3) : reach.up;
  for (let ty = Math.max(0, y - up); ty < g.height; ty++) {
    const extra = ty > y ? Math.floor((ty - y) / 1.5) : 0;
    const span = reach.across + extra;
    for (let tx = x - span; tx <= x + span; tx++) {
      if (!standable(g, tx, ty) || (tx === x && ty === y)) continue;
      // Rise in this column to some row, cross over, come down in the target column.
      let ok = false;
      for (let hr = Math.min(y, ty); hr >= y - up && hr >= 0 && !ok; hr--) {
        if (clearColumn(g, x, hr, y) && clearRow(g, hr, x, tx) && clearColumn(g, tx, hr, ty)) ok = true;
      }
      if (ok) add(spring ? "spring" : "jump", [tx, ty]);
    }
  }
  return out;
}

/** Reachability from the spawn ('P'), the goal ('G'), checkpoints ('C'), secrets ('S'), traps and the path. */
export function analyzeLevel(g: LevelGrid, reach: JumpReach): Reachability {
  const spawnCell = find(g, "P")[0];
  const markers: Reachability["markers"] = [
    ...find(g, "G").map((c) => ({ kind: "goal" as const, at: c, reachable: false })),
    ...find(g, "C").map((c) => ({ kind: "checkpoint" as const, at: c, reachable: false })),
    ...find(g, "S").map((c) => ({ kind: "secret" as const, at: c, reachable: false })),
  ];
  const reachable = new Set<string>();
  const parent = new Map<string, Edge>();
  const edges = new Map<string, Edge[]>();
  let spawn: Cell | undefined;
  if (spawnCell) {
    // The spawn may float: it lands on whatever is below it.
    let [sx, sy] = spawnCell;
    while (sy < g.height && !standable(g, sx, sy)) sy++;
    if (sy < g.height) spawn = [sx, sy];
  }
  if (spawn) {
    const queue: Cell[] = [spawn];
    reachable.add(key(spawn));
    while (queue.length) {
      const cell = queue.shift()!;
      const out = moves(g, cell, reach);
      edges.set(key(cell), out);
      for (const e of out) {
        const k = key(e.to);
        if (reachable.has(k)) continue;
        reachable.add(k);
        parent.set(k, e);
        queue.push(e.to);
      }
    }
  }
  const near = (c: Cell) => [...reachable].map(unkey).filter((r) => Math.abs(r[0] - c[0]) <= 1 && Math.abs(r[1] - c[1]) <= 1);
  for (const m of markers) m.reachable = near(m.at).length > 0;
  const goals = markers.filter((m) => m.kind === "goal");
  const goalCells = new Set(goals.flatMap((m) => near(m.at)).map(key));
  // Cells that can reach a goal: walk the edges backwards from the goal cells.
  const canFinish = new Set<string>(goalCells);
  const reverse = new Map<string, string[]>();
  for (const [from, out] of edges) for (const e of out) {
    const list = reverse.get(key(e.to)) ?? [];
    list.push(from);
    reverse.set(key(e.to), list);
  }
  const back = [...goalCells];
  while (back.length) {
    const k = back.pop()!;
    for (const prev of reverse.get(k) ?? []) {
      if (canFinish.has(prev)) continue;
      canFinish.add(prev);
      back.push(prev);
    }
  }
  const traps = goals.some((m) => m.reachable) ? [...reachable].filter((k) => !canFinish.has(k)).map(unkey) : [];
  let path: Edge[] = [];
  const target = [...goalCells][0];
  if (target) {
    // BFS order means the parent chain is a shortest path; pick the goal cell found first.
    const byDepth = [...goalCells].sort((a, b) => depth(parent, a) - depth(parent, b));
    let k: string | undefined = byDepth[0];
    while (k && parent.has(k)) {
      const e: Edge = parent.get(k)!;
      path.unshift(e);
      k = key(e.from);
    }
  }
  return { ...(spawn ? { spawn } : {}), reachable, markers, goalReachable: goals.some((m) => m.reachable), traps, path };
}

function depth(parent: Map<string, Edge>, k: string): number {
  let n = 0;
  let cur: string | undefined = k;
  while (cur && parent.has(cur)) {
    cur = key(parent.get(cur)!.from);
    n++;
  }
  return n;
}

/** The jump a measured arc gives, in cells (conservative: a little under the measured height and distance). */
export function reachFromArc(apexPx: number, runSpeed: number, airtimeS: number, cellPx = 16): JumpReach {
  return { up: Math.max(0, Math.floor((apexPx - 4) / cellPx)), across: Math.max(1, Math.floor((runSpeed * airtimeS) / cellPx) - 1) };
}

/**
 * A bot timeline from a path: walks merged, one step per jump, fall or spring. Each step names the cell to stand in
 * when it is done.
 */
export function botTimeline(path: Edge[]): { kind: Edge["kind"]; to: Cell }[] {
  const out: { kind: Edge["kind"]; to: Cell }[] = [];
  for (const e of path) {
    const last = out.at(-1);
    if (e.kind === "walk" && last?.kind === "walk" && last.to[1] === e.to[1]) last.to = e.to;
    else out.push({ kind: e.kind, to: e.to });
  }
  return out;
}

/** The grid with reachable cells marked '+' and traps 'x' (for reports). */
export function formatReach(g: LevelGrid, r: Reachability): string {
  const rows = g.rows.map((row) => [...row]);
  for (const k of r.reachable) {
    const [x, y] = unkey(k);
    if (rows[y]![x] === "." || rows[y]![x] === " ") rows[y]![x] = "+";
  }
  for (const [x, y] of r.traps) rows[y]![x] = "x";
  return rows.map((r) => r.join("")).join("\n");
}
