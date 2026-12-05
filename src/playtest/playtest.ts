import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Diagnostic } from "../check/log.js";
import { saveScenario } from "../ci/scenario.js";
import { gesturesOf, shrinkList } from "../explore/explore.js";
import { feel, findActor, pickActions, FeelError } from "../feel/feel.js";
import { parseProjectSettings } from "../godot/project-settings.js";
import { playScene, parseCondition, type PlayOptions, type PlayReport } from "../play/play.js";
import { readResourceAt } from "../project/files.js";
import { resolveScenePath } from "../project/scene-path.js";
import { projectRootOf } from "../scan/scan.js";
import { analyzeLevel, botTimeline, formatReach, parseAscii, reachFromArc, standable, type Cell, type JumpReach, type LevelGrid } from "./graph.js";
import { pilotDriver, surveyDriver, type GoalSpec, type Waypoint } from "./pilot.js";

/**
 * godot_playtest: can a player finish this level? The survey reads the level as Godot built it (tiles with collision,
 * static bodies, springs, hazards, moving platforms, the actor and the goals) into a grid, the actor's real jump comes
 * from godot_feel, the grid says what can be reached (and from where the goal no longer can: soft locks), and a pilot
 * plays the level from the spawn with the game's own input actions. The run it made is a timeline that plays again
 * without the pilot, and can be kept as a scenario. 3D levels are checked on their navigation mesh only.
 */

export class PlaytestError extends Error {}

export type PlaytestOp = "run" | "plan" | "replay";

export interface PlaytestOptions {
  godot?: string;
  op?: PlaytestOp;
  scene?: string;
  /** The actor's node path or name in the scene (default: the player group, else the first CharacterBody). */
  actor?: string;
  /** "reach:Exit", "reach:group:goal", "collect:coins" (a group), "signal:Level.completed", "until:<condition>". */
  goals?: string[];
  frames?: number;
  seed?: number;
  stuckFrames?: number;
  /** Jump reach in cells; default measured with godot_feel. */
  reach?: JumpReach;
  actions?: { left?: string; right?: string; jump?: string };
  /** replay: the timeline to play (a run's `recorded`). */
  input?: string;
  /** Keep the run as a scenario of this name. */
  save?: string;
  overwrite?: boolean;
  /** Shrink the recorded timeline to the presses that matter before saving (more Godot runs). */
  shrink?: boolean;
  import?: boolean;
  timeoutMs?: number;
  play?: (path: string, options: PlayOptions) => Promise<PlayReport>;
}

export interface GoalResult {
  goal: string;
  reached: boolean;
  frame?: number;
  /** Why not: unreachable on the map, blocked on the way, never fired, not found. */
  reason?: string;
}

export interface PlaytestReport {
  op: PlaytestOp;
  scene: string;
  dimension: "2d" | "3d";
  actor?: string;
  actions?: { left: string; right: string; jump?: string };
  /** true: the pilot reached every goal; false: a goal cannot be reached; undefined: not decided (stuck, unsupported). */
  completable?: boolean;
  verdict: "completable" | "not completable" | "blocked" | "unsupported" | "planned" | "replayed";
  framesToGoal?: number;
  goals: GoalResult[];
  unreachable: { what: string; at: [number, number]; nearestReachable?: [number, number] }[];
  stuck: { pos: [number, number]; frame: number; waypoint: number; kind?: string }[];
  /** Places the player can get to from which the last goal can no longer be reached. */
  softlocks: { cells: number; from: [number, number]; to: [number, number]; near: [number, number] }[];
  resets: { frame: number; to: [number, number] }[];
  reach?: JumpReach & { source: string };
  cell?: [number, number];
  map?: string;
  recorded?: string;
  shrunk?: boolean;
  notes: string[];
  diagnostics: Diagnostic[];
  saved?: { ok: boolean; file?: string; message?: string };
}

interface ParsedGoal {
  text: string;
  kind: "reach" | "collect" | "signal" | "until";
  target: string;
}

export function parseGoal(text: string): ParsedGoal {
  const m = /^\s*(reach|collect|signal|until)\s*:\s*(.+?)\s*$/.exec(text);
  if (!m) throw new PlaytestError(`"${text}" is not a goal: write reach:<node or group:name>, collect:<group>, signal:<Node.signal> or until:<condition>`);
  const kind = m[1] as ParsedGoal["kind"];
  let target = m[2]!;
  if (kind === "collect" && !target.startsWith("group:")) target = `group:${target}`;
  if (kind === "until") parseCondition(target);
  if (kind === "signal" && !/^[^.]+(\.[^.]+)?$/.test(target)) throw new PlaytestError(`"${text}": a signal goal is Node.signal, e.g. signal:Level.completed`);
  return { text, kind, target };
}

const DEFAULT_GOALS = ["reach:group:goal", "reach:Goal", "reach:Exit", "reach:Finish", "reach:Flag"];

interface Survey {
  dim: "2d" | "3d";
  actor: { path: string; class: string; pos?: number[]; cell?: [number, number] } | null;
  cell?: [number, number];
  cells?: [number, number, string][];
  tiles?: number;
  layers?: number;
  navRegions?: number;
  goals: { path: string; pos: number[]; cell?: [number, number]; pathEnd?: number[] | null; pathLength?: number }[][];
}

/** The grid of a survey: cells shifted so the top-left is (0, 0), with room above for jumps. */
export function surveyGrid(s: Survey): { grid: LevelGrid; offset: [number, number] } {
  const cells = s.cells ?? [];
  const xs = cells.map((c) => c[0]);
  const ys = cells.map((c) => c[1]);
  const extra: [number, number][] = [...(s.actor?.cell ? [s.actor.cell] : []), ...s.goals.flat().flatMap((g) => (g.cell ? [g.cell] : []))];
  for (const [x, y] of extra) {
    xs.push(x);
    ys.push(y);
  }
  if (!xs.length) return { grid: { width: 0, height: 0, rows: [] }, offset: [0, 0] };
  const x0 = Math.min(...xs) - 1;
  const x1 = Math.max(...xs) + 1;
  const y0 = Math.min(...ys) - 8;
  const y1 = Math.max(...ys);
  const rows: string[][] = [];
  for (let y = y0; y <= y1; y++) rows.push(new Array(x1 - x0 + 1).fill("."));
  for (const [x, y, c] of cells) rows[y - y0]![x - x0] = c;
  return { grid: parseAscii(rows.map((r) => r.join(""))), offset: [x0, y0] };
}

function withMarks(g: LevelGrid, start: Cell, goal: Cell): LevelGrid {
  const rows = g.rows.map((r) => [...r]);
  const put = (c: Cell, ch: string) => {
    if (rows[c[1]] && c[0] >= 0 && c[0] < g.width) rows[c[1]]![c[0]] = ch;
  };
  // Marks go in empty cells only: a goal drawn over a wall would change the map.
  if (".PG".includes(rows[start[1]]?.[start[0]] ?? "#")) put(start, "P");
  if (".PG".includes(rows[goal[1]]?.[goal[0]] ?? "#")) put(goal, "G");
  return parseAscii(rows.map((r) => r.join("")));
}

const cellKey = (c: Cell) => `${c[0]},${c[1]}`;

/** Connected groups of trap cells, each as its box and a cell in it. */
function regions(cells: Cell[]): { cells: Cell[] }[] {
  const left = new Set(cells.map(cellKey));
  const out: { cells: Cell[] }[] = [];
  for (const c of cells) {
    if (!left.has(cellKey(c))) continue;
    const group: Cell[] = [];
    const stack = [c];
    left.delete(cellKey(c));
    while (stack.length) {
      const [x, y] = stack.pop()!;
      group.push([x, y]);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]] as const) {
        const k = `${x + dx},${y + dy}`;
        if (left.has(k)) {
          left.delete(k);
          stack.push([x + dx, y + dy]);
        }
      }
    }
    out.push({ cells: group });
  }
  return out;
}

async function measureReach(root: string, scene: string, actorPath: string | undefined, cell: number, options: PlaytestOptions): Promise<JumpReach & { source: string }> {
  if (options.reach) return { ...options.reach, source: "given" };
  try {
    const f = await feel(root, { ...(options.godot ? { godot: options.godot } : {}), scene, ...(actorPath ? { actor: actorPath } : {}), probes: ["move", "jump"], ...(options.actions ? { actions: options.actions } : {}), import: false, ...(options.play ? { play: options.play } : {}) });
    const v = (n: string) => f.metrics.find((m) => m.name === n)?.value;
    const apex = v("apex");
    const speed = v("top_speed");
    const air = v("airtime");
    if (apex !== undefined && speed !== undefined && air !== undefined) return { ...reachFromArc(apex, speed, air, cell), source: `godot_feel: apex ${apex}, run ${speed}/s, airtime ${air}s` };
  } catch (error) {
    if (!(error instanceof FeelError)) throw error;
  }
  return { up: 2, across: 3, source: "default (godot_feel could not measure the actor; pass reach)" };
}

export async function playtest(path: string, options: PlaytestOptions = {}): Promise<PlaytestReport> {
  const root = projectRootOf(path);
  const op = options.op ?? "run";
  const settings = parseProjectSettings(existsSync(join(root, "project.godot")) ? readFileSync(join(root, "project.godot"), "utf8") : "");
  const named = options.scene ?? settings.mainScene;
  if (!named) throw new PlaytestError("no scene: pass scene, or set a main scene");
  const scene = resolveScenePath(root, named);
  if (!scene || !existsSync(join(root, scene.replace(/^res:\/\//, "")))) throw new PlaytestError(`${named} is not a scene in the project`);
  const given = (options.goals ?? []).map(parseGoal);
  if (op === "plan") return planPlaytest(root, scene, given, options);
  const navGoals = given.filter((g) => g.kind === "reach" || g.kind === "collect");
  const surveyGoals: ParsedGoal[] = given.length ? navGoals : DEFAULT_GOALS.map(parseGoal);
  const play = options.play ?? playScene;
  const diagnostics: Diagnostic[] = [];
  const keep = (r: PlayReport) => {
    for (const d of r.diagnostics) if (d.severity === "error" && !diagnostics.some((x) => x.message === d.message && x.file === d.file)) diagnostics.push(d);
  };
  const timeoutMs = options.timeoutMs ?? 10 * 60_000;
  const s = await play(root, { godot: options.godot, scene, frames: 6, driver: surveyDriver({ ...(options.actor ? { actor: options.actor } : {}), goals: surveyGoals.map((g): GoalSpec => ({ kind: g.kind as GoalSpec["kind"], target: g.target })) }), import: options.import !== false, timeoutMs });
  keep(s);
  const survey = s.data?.[0] as Survey | undefined;
  if (!survey) throw new PlaytestError(`the survey of ${scene} did not run${s.diagnostics[0] ? `: ${s.diagnostics[0].message}` : ""}`);
  const notes: string[] = [];
  // Without given goals, the first default that names something is the goal.
  let goals = given;
  let goalNodes = survey.goals;
  if (!given.length) {
    const i = survey.goals.findIndex((list) => list.length > 0);
    if (i < 0) throw new PlaytestError(`no goal found in ${scene} (no node in group "goal", none named Goal, Exit, Finish or Flag): pass goals, e.g. reach:Door`);
    goals = [surveyGoals[i]!];
    goalNodes = [survey.goals[i]!];
    notes.push(`goal: ${goals[0]!.text} (found; pass goals to choose)`);
  }
  const navIndex = new Map(goals.filter((g) => g.kind === "reach" || g.kind === "collect").map((g, i) => [g, i]));
  const report: PlaytestReport = { op, scene, dimension: survey.dim, ...(survey.actor ? { actor: survey.actor.path } : {}), verdict: "blocked", goals: [], unreachable: [], stuck: [], softlocks: [], resets: [], notes, diagnostics };
  if (!survey.actor) throw new PlaytestError(`no actor in ${scene}: pass actor (the player's node), or put it in the group "player"`);
  for (const g of goals) {
    const i = navIndex.get(g);
    if (i !== undefined && !goalNodes[i]?.length) report.goals.push({ goal: g.text, reached: false, reason: "no such node or group in the running scene" });
  }

  if (survey.dim === "3d") return playtest3d(report, survey, goals, navIndex, goalNodes);

  const actions = pickActions(root, options.actions ?? {}, undefined);
  report.actions = actions;
  const cell = survey.cell ?? [16, 16];
  report.cell = cell;
  if (!survey.tiles && !(survey.cells ?? []).length) notes.push("no TileMapLayer cells with collision and no static rectangles: the map is empty, so only the pilot can tell");
  const { grid, offset } = surveyGrid(survey);
  const toGrid = (c: [number, number]): Cell => [c[0] - offset[0], c[1] - offset[1]];
  const toWorld = (c: Cell): [number, number] => [(c[0] + offset[0] + 0.5) * cell[0], (c[1] + offset[1] + 0.5) * cell[1]];
  const reach = op === "replay" ? undefined : await measureReach(root, scene, survey.actor.path, cell[1], options);
  if (reach) report.reach = reach;

  const waypoints: Waypoint[] = [];
  const goalPoints: { goal: number; x: number; y: number }[] = [];
  let start = toGrid(survey.actor.cell ?? [0, 0]);
  const spawn = start;
  let lastGoal: Cell | undefined;
  const nav = goals.filter((g) => navIndex.has(g));
  if (op === "run") {
    for (const g of nav) {
      const gi = navIndex.get(g)!;
      const nodes = [...(goalNodes[gi] ?? [])];
      // Collect: nearest first from where the pilot is.
      const ordered: typeof nodes = [];
      let from = start;
      while (nodes.length) {
        nodes.sort((a, b) => dist(toGrid(a.cell!), from) - dist(toGrid(b.cell!), from));
        const next = nodes.shift()!;
        ordered.push(next);
        from = toGrid(next.cell!);
      }
      let all = true;
      for (const node of ordered) {
        const target = toGrid(node.cell!);
        const r = analyzeLevel(withMarks(grid, start, target), reach!);
        if (!r.goalReachable) {
          all = false;
          let nearest: Cell | undefined;
          for (const k of r.reachable) {
            const c = k.split(",").map(Number) as Cell;
            if (!nearest || dist(c, target) < dist(nearest, target)) nearest = c;
          }
          report.unreachable.push({ what: `${g.text} (${node.path})`, at: [node.pos[0]!, node.pos[1]!], ...(nearest ? { nearestReachable: toWorld(nearest) } : {}) });
          report.map ??= formatReach(withMarks(grid, start, target), r);
          continue;
        }
        const marked = withMarks(grid, start, target);
        const path = r.path.map((e) => (e.kind === "jump" && e.from[1] === e.to[1] && walkable(marked, e.from, e.to) ? { ...e, kind: "walk" as const } : e));
        for (const step of botTimeline(path)) waypoints.push({ kind: step.kind, cell: [step.to[0] + offset[0], step.to[1] + offset[1]], goal: -1 });
        // The path ends next to the goal when the goal's own cell cannot be stood in; when it can, go onto it.
        const end = path.at(-1)?.to;
        if (end && (end[0] !== target[0] || end[1] !== target[1]) && standable(marked, target[0], target[1]) && Math.abs(end[0] - target[0]) <= 1 && end[1] === target[1])
          waypoints.push({ kind: "walk", cell: [target[0] + offset[0], target[1] + offset[1]], goal: -1 });
        if (waypoints.length) waypoints.at(-1)!.goal = gi;
        goalPoints.push({ goal: gi, x: node.pos[0]!, y: node.pos[1]! });
        start = r.path.at(-1)?.to ?? start;
        lastGoal = target;
      }
      if (!all) report.goals.push({ goal: g.text, reached: false, reason: "cannot be reached on the map with the actor's jump" });
    }
    // Soft locks: places reachable from the spawn from which the last goal is not.
    if (lastGoal && !report.unreachable.length) {
      const r = analyzeLevel(withMarks(grid, spawn, lastGoal), reach!);
      for (const region of regions(r.traps)) {
        const xs = region.cells.map((c) => c[0]);
        const ys = region.cells.map((c) => c[1]);
        report.softlocks.push({ cells: region.cells.length, from: toWorld([Math.min(...xs), Math.min(...ys)]), to: toWorld([Math.max(...xs), Math.max(...ys)]), near: toWorld(region.cells[0]!) });
      }
      report.map = formatReach(withMarks(grid, spawn, lastGoal), r);
    }
  } else {
    for (const g of nav) for (const node of goalNodes[navIndex.get(g)!] ?? []) goalPoints.push({ goal: navIndex.get(g)!, x: node.pos[0]!, y: node.pos[1]! });
  }

  if (report.unreachable.length) {
    report.completable = false;
    report.verdict = "not completable";
    return finishGoals(report, goals, navIndex, undefined);
  }
  if (op === "replay" && !options.input) throw new PlaytestError("replay needs input: the recorded timeline of a run");
  const frames = options.frames ?? 6000;
  const until = goals.find((g) => g.kind === "until")?.target;
  const signals = goals.filter((g) => g.kind === "signal").map((g) => g.target);
  const driver = pilotDriver({
    actor: survey.actor.path,
    left: actions.left,
    right: actions.right,
    ...(actions.jump ? { jump: actions.jump } : {}),
    cell,
    waypoints,
    goalPoints,
    stuckFrames: options.stuckFrames ?? 90,
    jumpHold: 24,
    drive: op === "run",
  });
  const run = await play(root, {
    godot: options.godot,
    scene,
    frames,
    driver,
    ...(op === "replay" ? { input: options.input } : {}),
    ...(until ? { until } : {}),
    ...(signals.length ? { signals } : {}),
    ...(options.seed !== undefined ? { rngSeed: options.seed } : {}),
    import: false,
    timeoutMs,
  });
  keep(run);
  const events = (run.data ?? []) as { event: string; frame: number; goal?: number; point?: number; pos?: [number, number]; to?: [number, number]; waypoint?: number; kind?: string }[];
  for (const e of events) {
    if (e.event === "stuck") report.stuck.push({ pos: e.pos!, frame: e.frame, waypoint: e.waypoint ?? -1, ...(e.kind ? { kind: e.kind } : {}) });
    if (e.event === "reset") report.resets.push({ frame: e.frame, to: e.to! });
  }
  if (op === "run") report.recorded = run.recorded ?? "";
  finishGoals(report, goals, navIndex, run, events, goalPoints);
  const allReached = report.goals.length > 0 && report.goals.every((g) => g.reached);
  if (op === "replay") report.verdict = "replayed";
  else if (allReached) {
    report.completable = true;
    report.verdict = "completable";
  } else report.verdict = "blocked";
  if (allReached) report.framesToGoal = Math.max(...report.goals.map((g) => g.frame ?? 0));
  if (!run.finished && !allReached && !report.stuck.length) notes.push(`the run ended before every goal was reached (${frames} frames; pass frames for a longer run)`);
  if (op === "run" && allReached && options.shrink && report.recorded) await shrinkRecorded(root, scene, report, driver, options, play, goalPoints.length);
  if (options.save && op === "run") report.saved = allReached ? await savePlaytest(root, scene, report, survey, goals, navIndex, options) : { ok: false, message: "not saved: the pilot did not reach every goal" };
  return report;
}

/** Whether the actor can walk from one cell to another on the same row (every cell between can be stood in). */
function walkable(g: LevelGrid, a: Cell, b: Cell): boolean {
  for (let x = Math.min(a[0], b[0]); x <= Math.max(a[0], b[0]); x++) if (!standable(g, x, a[1])) return false;
  return true;
}

const dist = (a: Cell, b: Cell) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);

function finishGoals(report: PlaytestReport, goals: ParsedGoal[], navIndex: Map<ParsedGoal, number>, run: PlayReport | undefined, events: { event: string; frame: number; goal?: number; point?: number }[] = [], points: { goal: number }[] = []): PlaytestReport {
  for (const g of goals) {
    if (report.goals.some((x) => x.goal === g.text)) continue;
    if (!run) {
      report.goals.push({ goal: g.text, reached: false, reason: "not run: another goal cannot be reached" });
      continue;
    }
    if (g.kind === "signal") {
      const fired = run.signals?.find((s) => s.signal === g.target);
      report.goals.push(fired ? { goal: g.text, reached: true, frame: fired.frame } : { goal: g.text, reached: false, reason: "the signal never fired" });
    } else if (g.kind === "until") {
      const f = run.until?.frame;
      report.goals.push(f !== undefined ? { goal: g.text, reached: true, frame: f } : { goal: g.text, reached: false, reason: "the condition never held" });
    } else {
      const gi = navIndex.get(g)!;
      const hits = events.filter((e) => e.event === "goal" && e.goal === gi);
      const want = Math.max(1, points.filter((p) => p.goal === gi).length);
      report.goals.push(new Set(hits.map((h) => h.point)).size >= want ? { goal: g.text, reached: true, frame: Math.max(...hits.map((h) => h.frame)) } : { goal: g.text, reached: false, reason: report.stuck.length ? "the pilot got stuck on the way (see stuck)" : "not reached" });
    }
  }
  return report;
}

function playtest3d(report: PlaytestReport, survey: Survey, goals: ParsedGoal[], navIndex: Map<ParsedGoal, number>, goalNodes: Survey["goals"]): PlaytestReport {
  if (!survey.navRegions) {
    report.verdict = "unsupported";
    report.notes.push("3D level without a NavigationRegion3D: godot_playtest checks 3D levels on their navigation mesh only (add one and bake it), and does not pilot 3D");
    for (const g of goals) if (!report.goals.some((x) => x.goal === g.text)) report.goals.push({ goal: g.text, reached: false, reason: "unsupported" });
    return report;
  }
  let all = true;
  for (const g of goals) {
    if (report.goals.some((x) => x.goal === g.text)) {
      all = false;
      continue;
    }
    const gi = navIndex.get(g);
    if (gi === undefined) {
      report.goals.push({ goal: g.text, reached: false, reason: "only reach and collect goals are checked in 3D" });
      continue;
    }
    for (const node of goalNodes[gi] ?? []) {
      const end = node.pathEnd;
      const ok = Array.isArray(end) && Math.hypot(end[0]! - node.pos[0]!, end[2]! - node.pos[2]!) <= 1 && Math.abs(end[1]! - node.pos[1]!) <= 2;
      if (!ok) {
        all = false;
        report.unreachable.push({ what: `${g.text} (${node.path})`, at: [node.pos[0]!, node.pos[2]!], ...(Array.isArray(end) ? { nearestReachable: [end[0]!, end[2]!] as [number, number] } : {}) });
      }
    }
    const missing = report.unreachable.some((u) => u.what.startsWith(`${g.text} (`));
    report.goals.push(missing ? { goal: g.text, reached: false, reason: "the navigation path does not get there" } : { goal: g.text, reached: true, reason: "a navigation path gets there (not piloted in 3D)" });
  }
  report.completable = all && report.goals.every((g) => g.reached);
  report.verdict = report.completable ? "completable" : "not completable";
  report.notes.push("3D: checked on the navigation mesh (NavigationServer3D.map_get_path), not played");
  return report;
}

async function shrinkRecorded(root: string, scene: string, report: PlaytestReport, driver: { vars: string; funcs: string }, options: PlaytestOptions, play: NonNullable<PlaytestOptions["play"]>, needed: number): Promise<void> {
  const gestures = gesturesOf(report.recorded!);
  const replayDriver = { vars: driver.vars.replace("const PILOT_DRIVE := true", "const PILOT_DRIVE := false"), funcs: driver.funcs };
  let runs = 0;
  const started = Date.now();
  const reaches = async (list: typeof gestures): Promise<boolean> => {
    runs++;
    const r = await play(root, { godot: options.godot, scene, frames: (report.framesToGoal ?? 0) + 30, driver: replayDriver, input: list.map((g) => g.text).join("; "), import: false });
    const hit = new Set(((r.data ?? []) as { event: string; point?: number }[]).filter((e) => e.event === "goal").map((e) => e.point));
    return hit.size >= needed;
  };
  const out = await shrinkList(gestures, reaches, () => runs < 24 && Date.now() - started < 4 * 60_000);
  if (out.items.length < gestures.length) {
    report.recorded = out.items.map((g) => g.text).join("; ");
    report.shrunk = true;
  }
}

async function savePlaytest(root: string, scene: string, report: PlaytestReport, survey: Survey, goals: ParsedGoal[], navIndex: Map<ParsedGoal, number>, options: PlaytestOptions): Promise<{ ok: boolean; file?: string; message?: string }> {
  const actor = survey.actor!.path;
  const last = [...report.goals].filter((g) => g.reached && g.frame !== undefined).sort((a, b) => b.frame! - a.frame!)[0];
  const lastGoal = goals.find((g) => g.text === last?.goal);
  const gi = lastGoal ? navIndex.get(lastGoal) : undefined;
  const node = gi !== undefined ? survey.goals[gi]?.[0] : undefined;
  if (!last || !node) return { ok: false, message: "save needs a reach or collect goal: the scenario claims the actor is at it" };
  const cell = report.cell ?? [16, 16];
  const f = last.frame!;
  const expect = [
    `${actor}.global_position.x >= ${node.pos[0]! - 1.5 * cell[0]} @ ${f}`,
    `${actor}.global_position.x <= ${node.pos[0]! + 1.5 * cell[0]} @ ${f}`,
    `${actor}.global_position.y >= ${node.pos[1]! - 2 * cell[1]} @ ${f}`,
    `${actor}.global_position.y <= ${node.pos[1]! + 2 * cell[1]} @ ${f}`,
  ];
  try {
    const r = await saveScenario(root, { name: options.save, scene, input: report.recorded, frames: f + 1, expect }, { ...(options.godot ? { godot: options.godot } : {}), ...(options.overwrite ? { overwrite: true } : {}) });
    return r.file ? { ok: true, file: r.file } : { ok: false, message: `the recorded run did not reach the goal again (${r.result.results.filter((e) => !e.ok).map((e) => e.expect).join("; ")})` };
  } catch (error) {
    return { ok: false, message: (error as Error).message };
  }
}

/** op plan: what a run would use, read from the files alone (no Godot). */
function planPlaytest(root: string, scene: string, goals: ParsedGoal[], options: PlaytestOptions): PlaytestReport {
  const notes: string[] = [];
  const file = readResourceAt(root, scene);
  const report: PlaytestReport = { op: "plan", scene, dimension: "2d", verdict: "planned", goals: [], unreachable: [], stuck: [], softlocks: [], resets: [], notes, diagnostics: [] };
  const is3d = file.nodes.some((n) => /3D$/.test(n.type ?? "")) && !file.nodes.some((n) => /2D$/.test(n.type ?? "") || n.type === "TileMapLayer");
  report.dimension = is3d ? "3d" : "2d";
  try {
    const a = findActor(root, { ...(options.actor ? { actor: options.actor } : {}), scene });
    report.actor = a.node ?? a.scene;
    notes.push(`actor: ${a.scene}${a.node ? ` as ${a.node}` : ""} (${a.type})`);
    report.actions = pickActions(root, options.actions ?? {}, a.script);
  } catch (error) {
    notes.push(`actor: ${(error as Error).message}`);
  }
  const groups = new Set(file.nodes.flatMap((n) => n.groups));
  const names = new Set(file.nodes.flatMap((n) => [n.name, n.path]));
  for (const g of goals.length ? goals : DEFAULT_GOALS.map(parseGoal)) {
    if (g.kind === "signal" || g.kind === "until") {
      report.goals.push({ goal: g.text, reached: false, reason: "checked when it runs" });
      continue;
    }
    const found = g.target.startsWith("group:") ? groups.has(g.target.slice(6)) : names.has(g.target);
    if (goals.length || found) report.goals.push({ goal: g.text, reached: false, reason: found ? "found in the scene file" : "not in the scene file (it may be made at run time; the survey looks in the running scene)" });
  }
  if (!report.goals.length) notes.push("no goal found in the scene file: pass goals, e.g. reach:Exit");
  const layers = file.nodes.filter((n) => n.type === "TileMapLayer");
  if (is3d) notes.push(file.nodes.some((n) => n.type === "NavigationRegion3D") ? "3D: has a NavigationRegion3D; the run checks goals on its navigation mesh" : "3D without a NavigationRegion3D: a run reports unsupported");
  else if (!layers.length) notes.push("no TileMapLayer in the scene file (instanced scenes and nodes made at run time are surveyed when it runs)");
  else for (const l of layers) notes.push(`TileMapLayer ${l.path}: ${l.props["tile_map_data"] !== undefined ? "cells in the file" : "no cells in the file (filled at run time; the survey reads them when it runs)"}`);
  if (!report.actions) notes.push("no left/right input actions found: pass actions");
  return report;
}

