import { createHash } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, openSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { compare, type Expectation } from "../ci/scenario.js";
import type { StackFrame } from "../check/log.js";
import { JournalWriter } from "../journal/journal.js";
import { parseTimeline, playScene, timelineTarget, type PlayReport } from "../play/play.js";
import { projectRootOf } from "../scan/scan.js";
import { ExploreError, planExplore, type ExplorePlan, type PlanOptions } from "./plan.js";

export const EXPLORE_DIR = ".godotwright/explore";

export type FailureKind = "error" | "claim" | "crash" | "hang";

/** One thing that went wrong in a run. `key` is the same for the same problem in another run. */
export interface Failure {
  kind: FailureKind;
  key: string;
  message: string;
  file?: string;
  line?: number;
  /** The physics frame it first showed on. */
  frame?: number;
  stack?: StackFrame[];
}

/** One gesture of a timeline: a click, a press with its release, or a press that is never released. */
export interface Gesture {
  frame: number;
  /** Timeline text of this gesture alone, e.g. "20 press dash; 21 release dash". */
  text: string;
  /** Short form for people: "20 tap dash", "40 hold right 12". */
  short: string;
  /** What was pressed or clicked. */
  target: string;
  click: boolean;
}

export interface Repro {
  scene: string;
  /** The timeline that makes it happen. */
  input: string;
  frames: number;
  /** The seed of Godot's random numbers during the run. */
  seed: number;
  steps: number;
  /** Steps of the monkey's run up to the failure, before shrinking. */
  stepsBefore: number;
  /** Whether the recorded steps were played again without the monkey. */
  played: boolean;
  /** False when playing the timeline again did not fail the same way (a game that is not deterministic). */
  reproduced: boolean;
  /** False when the run budget ended before the timeline was as small as it gets. */
  minimal: boolean;
}

export interface Finding extends Failure {
  /** Every seed that ran into it. */
  seeds: number[];
  /** The scene that was current when it happened. */
  scene?: string;
  repro: Repro;
  /** Where the repro was kept (`save`). */
  saved?: string;
}

export interface RunSummary {
  seed: number;
  steps: number;
  clicks: number;
  scenes: string[];
  /** The frame the game quit by itself, when it did. */
  quitFrame?: number;
  failures: string[];
}

export interface ExploreReport {
  scene: string;
  frames: number;
  seeds: number[];
  inputs: string[];
  plan: ExplorePlan;
  runs: RunSummary[];
  findings: Finding[];
  /** Different failures beyond the ones that were shrunk (`maxFindings`). */
  moreFindings: number;
  coverage: {
    scenes: string[];
    /** Buttons that were clicked, by node path. */
    buttons: string[];
    /** How often each input went down. */
    presses: Record<string, number>;
  };
  /** Buttons and inputs left alone after pressing them made the game quit. */
  avoided: string[];
  godotRuns: number;
  seconds: number;
  warnings: string[];
  ok: boolean;
}

export interface ExploreOptions extends PlanOptions {
  godot?: string;
  /** How many runs, each with its own seed (default 4). */
  seeds?: number;
  /** The first seed (default 1); the runs use seed, seed+1, ... */
  seed?: number;
  /** Physics frames per run (default 600). */
  frames?: number;
  /** Errors whose message holds one of these texts are known and do not count. */
  allow?: string[];
  /** Shrink each failure to the smallest input that still makes it happen (default true). */
  shrink?: boolean;
  /** How many different failures to shrink and report in full (default 3). */
  maxFindings?: number;
  /** The most Godot runs in all, the exploring ones included (default 80, or twice the seeds when that is more). */
  maxRuns?: number;
  /** Keep each failure's repro in .godotwright/explore/<name>.json. */
  save?: boolean;
  import?: boolean;
  /** Timeout of one run (default 120 s). */
  timeoutMs?: number;
  /** Replaces the real run, for tests. */
  play?: typeof playScene;
}

const DEFAULT_FRAMES = 600;

/**
 * The same error text whatever object ids, addresses and values it names: "index '5'" and "index '7'" on one line are
 * one bug. The key holds the file and line too, so errors of other places stay apart.
 */
function normalize(message: string): string {
  return message.replace(/#\d+|0x[0-9a-f]+|-?\b\d+(?:\.\d+)?\b/gi, "#").replace(/\s+/g, " ").trim();
}

/** What went wrong in one traced run: errors by first frame, claims that broke, a crash or a hang. In frame order. */
export function failuresOf(report: PlayReport, claims: Expectation[] = [], allow: string[] = []): Failure[] {
  const out: Failure[] = [];
  const allowed = (message: string): boolean => allow.some((a) => a !== "" && message.includes(a));
  const frames = new Map((report.errorFrames ?? []).map((e) => [`${e.file ?? ""}|${e.line ?? ""}|${e.message}`, e.frame]));
  for (const d of report.diagnostics) {
    if (d.severity !== "error" || allowed(d.message)) continue;
    const frame = frames.get(`${d.file ?? ""}|${d.line ?? ""}|${d.message}`);
    const key = `error|${d.file ?? ""}:${d.line ?? ""}|${normalize(d.message)}`;
    if (out.some((f) => f.key === key)) continue;
    out.push({ kind: "error", key, message: d.message, ...(d.file ? { file: d.file } : {}), ...(d.line ? { line: d.line } : {}), ...(frame !== undefined ? { frame } : {}), ...(d.stack?.length ? { stack: d.stack } : {}) });
  }
  for (const claim of claims) {
    for (const sample of report.samples) {
      const actual = sample.values[claim.watch];
      // A node that is not there (another scene, not made yet), or a node of that path in another scene that lacks the
      // member, says nothing about the claim.
      if (actual === undefined || actual === "<no node>" || actual === "<no member>") continue;
      if (compare(actual, claim.op, claim.value, claim.literal)) continue;
      out.push({ kind: "claim", key: `claim|${claim.text}`, message: `${claim.text} broke: ${claim.watch} was ${actual}`, frame: sample.frame });
      break;
    }
  }
  if (report.exit?.timedOut) {
    out.push({ kind: "hang", key: "hang", message: `the run did not end in time: frame ${report.lastFrame ?? "?"} never finished (an endless loop, or a wait that never returns)`, ...(report.lastFrame !== undefined ? { frame: report.lastFrame } : {}) });
  } else if (!report.finished && report.quitFrame === undefined && !out.some((f) => f.kind === "error" && /^could not load /.test(f.message))) {
    const how = report.exit?.signal ? `signal ${report.exit.signal}` : `exit code ${report.exit?.code ?? "?"}`;
    out.push({ kind: "crash", key: "crash", message: `Godot stopped during frame ${report.lastFrame ?? "?"} (${how}) without the game calling quit()`, ...(report.lastFrame !== undefined ? { frame: report.lastFrame } : {}) });
  }
  return out.sort((a, b) => (a.frame ?? Number.MAX_SAFE_INTEGER) - (b.frame ?? Number.MAX_SAFE_INTEGER));
}

/** A recorded or written timeline as gestures, in frame order. */
export function gesturesOf(timeline: string): Gesture[] {
  const steps = parseTimeline(timeline);
  const out: Gesture[] = [];
  const open = new Map<string, { frame: number; index: number }>();
  for (const s of steps) {
    const click = s.input.startsWith("Click:");
    const target = click ? s.input.slice(6) : s.input;
    const written = timelineTarget(target);
    if (s.down) {
      // A second press of what is already down changes nothing for the game.
      if (open.has(s.input)) continue;
      open.set(s.input, { frame: s.frame, index: out.length });
      out.push(click ? { frame: s.frame, text: `${s.frame} click ${written}`, short: `${s.frame} click ${written}`, target, click } : { frame: s.frame, text: `${s.frame} press ${written}`, short: `${s.frame} press ${written}`, target, click });
      continue;
    }
    const down = open.get(s.input);
    if (!down) continue;
    open.delete(s.input);
    if (click) continue;
    const held = s.frame - down.frame;
    out[down.index] = {
      frame: down.frame,
      text: `${down.frame} press ${written}; ${s.frame} release ${written}`,
      short: held <= 1 ? `${down.frame} tap ${written}` : `${down.frame} hold ${written} ${held}`,
      target,
      click,
    };
  }
  return out;
}

/** The same press, released on the next frame. */
const tapOf = (g: Gesture): Gesture => {
  const written = timelineTarget(g.target);
  return { ...g, text: `${g.frame} press ${written}; ${g.frame + 1} release ${written}`, short: `${g.frame} tap ${written}` };
};

const timelineOf = (gestures: Gesture[]): string => gestures.map((g) => g.text).join("; ");
const shortOf = (gestures: Gesture[]): string => gestures.map((g) => g.short).join("; ");

/**
 * Delta debugging (ddmin): the smallest sublist for which `fails` still holds, trying halves, then finer pieces and
 * their complements. `fails` is only called while `budget()` says there is a run left; the answer then is the
 * smallest list found so far.
 */
export async function shrinkList<T>(items: T[], fails: (subset: T[]) => Promise<boolean>, budget: () => boolean = () => true): Promise<{ items: T[]; minimal: boolean }> {
  let current = items;
  if (!current.length) return { items: current, minimal: true };
  if (!budget()) return { items: current, minimal: false };
  if (await fails([])) return { items: [], minimal: true };
  let n = 2;
  while (current.length >= 2) {
    const size = Math.ceil(current.length / n);
    const chunks: T[][] = [];
    for (let i = 0; i < current.length; i += size) chunks.push(current.slice(i, i + size));
    let reduced = false;
    for (let i = 0; i < chunks.length && !reduced; i++) {
      if (!budget()) return { items: current, minimal: false };
      if (await fails(chunks[i]!)) {
        current = chunks[i]!;
        n = 2;
        reduced = true;
      }
    }
    for (let i = 0; i < chunks.length && !reduced && chunks.length > 2; i++) {
      if (!budget()) return { items: current, minimal: false };
      const rest = chunks.filter((_, j) => j !== i).flat();
      if (await fails(rest)) {
        current = rest;
        n = Math.max(n - 1, 2);
        reduced = true;
      }
    }
    if (reduced) continue;
    if (n >= current.length) break;
    n = Math.min(current.length, n * 2);
  }
  return { items: current, minimal: true };
}

/**
 * A name for a failure's repro file: letters, digits and dashes only. It ends in a hash of the failure's key, so two
 * different failures (two errors on one line, "x > -10" and "x < 10") never share a file, and the same failure keeps
 * its file from one run to the next.
 */
export function reproName(f: Failure): string {
  const slug = (s: string): string => s.toLowerCase().replace(/^res:\/\//, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
  if (f.kind !== "error" && f.kind !== "claim") return f.kind;
  const tag = createHash("sha256").update(f.key).digest("hex").slice(0, 8);
  if (f.kind === "error") return `${f.file ? `error-${slug(f.file)}${f.line ? `-${f.line}` : ""}` : `error-${slug(f.message) || "engine"}`}-${tag}`;
  return `claim-${slug(f.key.slice(6)) || "claim"}-${tag}`;
}

/** A repro kept in the project: the run that failed, and what it failed with. */
export interface SavedRepro {
  name: string;
  scene: string;
  input: string;
  frames: number;
  seed: number;
  always: string[];
  allow: string[];
  /** What it failed with when it was found. */
  found: { kind: FailureKind; message: string; file?: string; line?: number; frame?: number };
}

function parseRepro(json: unknown, name: string): SavedRepro {
  if (typeof json !== "object" || json === null || Array.isArray(json)) throw new ExploreError("a repro is a JSON object");
  const o = json as Record<string, unknown>;
  const text = (key: string): string => {
    if (typeof o[key] !== "string") throw new ExploreError(`"${key}" must be text`);
    return o[key];
  };
  const list = (key: string): string[] => {
    const v = o[key];
    if (v === undefined) return [];
    if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) throw new ExploreError(`"${key}" must be a list of texts`);
    return v as string[];
  };
  const whole = (key: string, least: number): number => {
    const v = o[key];
    if (!(typeof v === "number" && Number.isInteger(v) && v >= least && v <= 100_000_000)) throw new ExploreError(`"${key}" must be a whole number`);
    return v;
  };
  const found = (typeof o["found"] === "object" && o["found"] !== null ? o["found"] : {}) as Record<string, unknown>;
  const kind = found["kind"];
  const input = o["input"] === undefined ? "" : text("input");
  if (input.length > MAX_REPRO_INPUT) throw new ExploreError(`"input" is longer than ${MAX_REPRO_INPUT} characters`);
  parseTimeline(input);
  return {
    name,
    scene: text("scene"),
    input,
    frames: Math.min(whole("frames", 1), 100_000),
    seed: o["seed"] === undefined ? 1 : whole("seed", 0),
    always: list("always"),
    allow: list("allow"),
    found: {
      kind: kind === "claim" || kind === "crash" || kind === "hang" ? kind : "error",
      message: typeof found["message"] === "string" ? found["message"] : "",
      ...(typeof found["file"] === "string" ? { file: found["file"] } : {}),
      ...(typeof found["line"] === "number" ? { line: found["line"] } : {}),
      ...(typeof found["frame"] === "number" ? { frame: found["frame"] } : {}),
    },
  };
}

/** Limits on what a project's .godotwright/explore can make the reader do: it may come with a cloned repository. */
const MAX_REPRO_BYTES = 1_000_000;
const MAX_REPRO_INPUT = 64_000;
const MAX_REPROS = 500;

/**
 * The repros kept in .godotwright/explore, sorted by name. Only regular files are read (no links, devices or pipes),
 * each up to 1 MB, at most 500; what is passed over is named in `skipped`.
 */
export function loadRepros(path: string): { root: string; repros: SavedRepro[]; skipped: string[] } {
  const root = projectRootOf(path);
  const dir = join(root, ...EXPLORE_DIR.split("/"));
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return { root, repros: [], skipped: [] };
  const inside = relative(realpathSync(root), realpathSync(dir));
  if (isAbsolute(inside) || inside === ".." || inside.startsWith(`..${sep}`)) throw new ExploreError(`${EXPLORE_DIR} leads out of the project`);
  const skipped: string[] = [];
  const names = readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
  if (names.length > MAX_REPROS) skipped.push(`${names.length - MAX_REPROS} files after the first ${MAX_REPROS} (by name)`);
  const repros: SavedRepro[] = [];
  for (const f of names.slice(0, MAX_REPROS)) {
    // Open once, never through a link, and check and read that same handle: the file cannot change in between.
    let fd: number | undefined;
    try {
      fd = openSync(join(dir, f), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    } catch {
      skipped.push(`${f}: not a regular file`);
      continue;
    }
    let text: string;
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile()) {
        skipped.push(`${f}: not a regular file`);
        continue;
      }
      if (stat.size > MAX_REPRO_BYTES) {
        skipped.push(`${f}: larger than ${MAX_REPRO_BYTES} bytes`);
        continue;
      }
      text = readFileSync(fd, "utf8");
    } finally {
      closeSync(fd);
    }
    try {
      repros.push(parseRepro(JSON.parse(text), f.replace(/\.json$/, "")));
    } catch (error) {
      throw new ExploreError(`${EXPLORE_DIR}/${f}: ${(error as Error).message}`);
    }
  }
  return { root, repros, skipped };
}

function claimsOf(texts: string[], path: string, scene: string): Expectation[] {
  return planExplore(path, { scene, always: texts, actions: [], clicks: false }).always;
}

/** Plays a timeline the way an exploring run does (project window size, seeded random numbers, a mark per frame). */
async function replay(root: string, play: typeof playScene, run: { godot?: string; scene: string; input: string; frames: number; seed: number; claims: Expectation[]; timeoutMs: number; doImport: boolean }): Promise<PlayReport> {
  return play(root, {
    ...(run.godot ? { godot: run.godot } : {}),
    scene: run.scene,
    ...(run.input ? { input: run.input } : {}),
    frames: run.frames,
    watch: [...new Set(run.claims.map((c) => c.watch))],
    every: run.claims.length ? 1 : run.frames,
    rngSeed: run.seed,
    trace: true,
    isolateUserData: true,
    actionEvents: true,
    import: run.doImport,
    timeoutMs: run.timeoutMs,
  });
}

/**
 * Lets a seeded monkey play the game: some runs, each pressing the inputs the scripts read and clicking the buttons on
 * screen at random moments, while Godot's errors, the claims that must always hold, crashes and hangs are watched.
 * Each different failure is then played again from the recorded steps and shrunk to the smallest input that still
 * makes it happen. The same seeds give the same runs.
 */
export async function explore(path: string, options: ExploreOptions = {}): Promise<ExploreReport> {
  const root = projectRootOf(path);
  const plan = planExplore(root, options);
  if (plan.problems.length) throw new ExploreError(plan.problems.join("\n"));
  const count = options.seeds ?? 4;
  const first = options.seed ?? 1;
  const frames = options.frames ?? DEFAULT_FRAMES;
  if (!(Number.isInteger(count) && count >= 1 && count <= 200)) throw new ExploreError("seeds must be a whole number from 1 to 200");
  if (!(Number.isInteger(first) && first >= 0 && first <= 2_000_000_000)) throw new ExploreError("seed must be a whole number from 0 to 2000000000");
  if (!(Number.isInteger(frames) && frames >= 10 && frames <= 100_000)) throw new ExploreError("frames must be a whole number from 10 to 100000");
  const maxRuns = options.maxRuns ?? Math.max(80, count * 2);
  if (!(Number.isInteger(maxRuns) && maxRuns >= count)) throw new ExploreError("max_runs must be a whole number, at least the number of seeds");
  const maxFindings = options.maxFindings ?? 3;
  const play = options.play ?? playScene;
  const timeoutMs = options.timeoutMs ?? 120_000;
  const allow = options.allow ?? [];
  const started = Date.now();
  let godotRuns = 0;
  let doImport = options.import !== false;
  const warnings: string[] = [];
  const avoided: string[] = [];
  const runs: RunSummary[] = [];
  const scenesSeen: string[] = [plan.scene];
  const buttons = new Set<string>();
  const presses: Record<string, number> = {};
  for (const i of plan.inputs) presses[i.input] = 0;
  /** Per failure key: the failure as first seen, the seeds, and the run to shrink (the one that failed earliest). */
  const found = new Map<string, { failure: Failure; seeds: number[]; seed: number; report: PlayReport }>();

  for (let i = 0; i < count; i++) {
    const seed = first + i;
    let report: PlayReport | undefined;
    // What every attempt of the seed ran into: a run that ends by quitting can have failed before that.
    const failures: Failure[] = [];
    const note = (r: PlayReport): void => {
      for (const f of failuresOf(r, plan.always, allow)) {
        if (!failures.some((x) => x.key === f.key)) failures.push(f);
        const known = found.get(f.key);
        if (!known) found.set(f.key, { failure: f, seeds: [seed], seed, report: r });
        else {
          if (!known.seeds.includes(seed)) known.seeds.push(seed);
          if ((f.frame ?? Infinity) < (known.failure.frame ?? Infinity)) Object.assign(known, { failure: f, seed, report: r });
        }
      }
    };
    // A press that makes the game quit ends the run: leave that button or input alone and play the seed again. When
    // the game still quits as early without it, it quits by itself and the press was not the cause.
    let blamed: string | undefined;
    let blamedQuit = Infinity;
    for (let attempt = 0; attempt < 4 && godotRuns < maxRuns; attempt++) {
      report = await play(root, {
        ...(options.godot ? { godot: options.godot } : {}),
        scene: plan.scene,
        frames,
        watch: [...new Set(plan.always.map((c) => c.watch))],
        every: plan.always.length ? 1 : frames,
        monkey: { seed, actions: plan.inputs.map((p) => p.input).filter((a) => !avoided.includes(a)), clicks: options.clicks !== false, ...(avoided.length ? { avoid: avoided } : {}) },
        rngSeed: seed,
        trace: true,
        isolateUserData: true,
        import: doImport,
        timeoutMs,
      });
      godotRuns++;
      doImport = false;
      note(report);
      if (blamed !== undefined && report.quitFrame !== undefined && report.quitFrame <= blamedQuit) {
        avoided.splice(avoided.indexOf(blamed), 1);
        break;
      }
      const last = gesturesOf(report.recorded ?? "").at(-1);
      if (report.quitFrame === undefined || !last || last.frame < report.quitFrame - 2 || avoided.includes(last.target)) break;
      blamed = last.target;
      blamedQuit = report.quitFrame;
      avoided.push(blamed);
    }
    if (!report) break;
    for (const w of report.warnings) if (!warnings.includes(w) && !/is not a node in /.test(w)) warnings.push(w);
    const gestures = gesturesOf(report.recorded ?? "");
    for (const g of gestures) {
      if (g.click) buttons.add(g.target);
      else presses[g.target] = (presses[g.target] ?? 0) + 1;
    }
    const scenes = [...new Set((report.scenes ?? []).map((s) => s.scene).filter(Boolean))];
    for (const s of scenes) if (!scenesSeen.includes(s)) scenesSeen.push(s);
    runs.push({ seed, steps: gestures.length, clicks: gestures.filter((g) => g.click).length, scenes, ...(report.quitFrame !== undefined ? { quitFrame: report.quitFrame } : {}), failures: failures.map((f) => f.key) });
  }
  if (runs.length < count) warnings.push(`only ${runs.length} of ${count} seeds ran: the budget of ${maxRuns} Godot runs was used up`);

  const findings: Finding[] = [];
  const all = [...found.values()];
  for (const { failure, seeds, seed, report } of all.slice(0, maxFindings)) {
    const recorded = gesturesOf(report.recorded ?? "");
    const until = failure.frame ?? report.lastFrame ?? frames - 1;
    // What the monkey did after the failure cannot have caused it.
    let gestures = recorded.filter((g) => g.frame <= until);
    const stepsBefore = gestures.length;
    let runFrames = Math.min(frames, until + 2);
    let played = false;
    let reproduced = false;
    let minimal = false;
    // The same input fails the same way every time, so each one is played once.
    const tried = new Map<string, boolean>();
    const fails = async (subset: Gesture[]): Promise<boolean> => {
      const input = timelineOf(subset);
      const known = tried.get(input);
      if (known !== undefined) return known;
      godotRuns++;
      const again = await replay(root, play, { ...(options.godot ? { godot: options.godot } : {}), scene: plan.scene, input, frames: runFrames, seed, claims: plan.always, timeoutMs, doImport: false });
      const same = failuresOf(again, plan.always, allow).find((f) => f.key === failure.key);
      if (same?.frame !== undefined && same.frame + 2 < runFrames) runFrames = same.frame + 2;
      tried.set(input, same !== undefined);
      return same !== undefined;
    };
    // A hang costs a whole timeout per try, so it is played again once and not shrunk.
    if (options.shrink !== false && godotRuns < maxRuns) {
      played = true;
      reproduced = await fails(gestures);
      if (reproduced && failure.kind !== "hang") {
        const shrunk = await shrinkList(gestures, fails, () => godotRuns < maxRuns);
        gestures = shrunk.items;
        minimal = shrunk.minimal;
        // Then each hold as a one-frame tap, where that still does it: easier to read, and it says the length is not the point.
        for (let i = 0; i < gestures.length && minimal; i++) {
          const g = gestures[i]!;
          if (g.click || !g.text.includes("; ") || g.short.includes(" tap ")) continue;
          if (godotRuns >= maxRuns && !tried.has(timelineOf(gestures.map((x, j) => (j === i ? tapOf(g) : x))))) break;
          const simpler = gestures.map((x, j) => (j === i ? tapOf(g) : x));
          if (await fails(simpler)) gestures = simpler;
        }
        gestures = gestures.filter((g) => g.frame < runFrames);
      }
    }
    const scene = (report.scenes ?? []).filter((s) => s.frame <= until).at(-1)?.scene;
    const finding: Finding = {
      ...failure,
      seeds,
      ...(scene ? { scene } : {}),
      repro: { scene: plan.scene, input: shortOf(gestures), frames: runFrames, seed, steps: gestures.length, stepsBefore, played, reproduced, minimal },
    };
    if (options.save) finding.saved = saveRepro(root, finding, plan.always.map((c) => c.text), allow);
    findings.push(finding);
  }

  return {
    scene: plan.scene,
    frames,
    seeds: runs.map((r) => r.seed),
    inputs: plan.inputs.map((p) => p.input),
    plan,
    runs,
    findings,
    moreFindings: Math.max(0, all.length - findings.length),
    coverage: { scenes: scenesSeen, buttons: [...buttons].sort(), presses },
    avoided,
    godotRuns,
    seconds: Math.round((Date.now() - started) / 100) / 10,
    warnings,
    ok: all.length === 0,
  };
}

/** Writes a finding's repro to .godotwright/explore/<name>.json (through the journal, so godot_undo takes it back). */
function saveRepro(root: string, finding: Finding, always: string[], allow: string[]): string {
  const name = reproName(finding);
  const file = `${EXPLORE_DIR}/${name}.json`;
  const data = {
    name,
    scene: finding.repro.scene,
    input: finding.repro.input,
    frames: finding.repro.frames,
    seed: finding.repro.seed,
    ...(always.length ? { always } : {}),
    ...(allow.length ? { allow } : {}),
    found: { kind: finding.kind, message: finding.message, ...(finding.file ? { file: finding.file } : {}), ...(finding.line ? { line: finding.line } : {}), ...(finding.frame !== undefined ? { frame: finding.frame } : {}) },
  };
  const json = `${JSON.stringify(data, null, 2)}\n`;
  parseRepro(JSON.parse(json), name);
  const journal = new JournalWriter(root, "explore save", name);
  journal.write(join(root, ...file.split("/")), json);
  journal.commit();
  return file;
}

export interface ReplayResult {
  name: string;
  scene: string;
  input: string;
  frames: number;
  seed: number;
  /** What the run failed with now; empty when it is clean. */
  failures: Failure[];
  /** What it failed with when it was found (kept repros only). */
  found?: SavedRepro["found"];
  /** The game quit by itself on this frame. */
  quitFrame?: number;
  ok: boolean;
}

export interface ReplayOptions {
  godot?: string;
  /** Kept repros to play: the one with this name, else those whose name contains it (default all). */
  name?: string;
  /** Play this timeline instead of a kept repro. */
  input?: string;
  scene?: string;
  frames?: number;
  seed?: number;
  always?: string[];
  allow?: string[];
  import?: boolean;
  timeoutMs?: number;
  play?: typeof playScene;
}

/**
 * Plays repros again, exactly as the exploring run did: the kept ones (.godotwright/explore), or one timeline given
 * here. A repro that runs clean is fixed; it stays as a test that fails when the problem comes back.
 */
export async function replayRepros(path: string, options: ReplayOptions = {}): Promise<ReplayResult[]> {
  const root = projectRootOf(path);
  const play = options.play ?? playScene;
  const timeoutMs = options.timeoutMs ?? 120_000;
  let todo: SavedRepro[];
  if (options.input !== undefined) {
    const plan = planExplore(root, { ...(options.scene ? { scene: options.scene } : {}), always: options.always ?? [], actions: [], clicks: false });
    if (plan.problems.length) throw new ExploreError(plan.problems.join("\n"));
    const steps = parseTimeline(options.input);
    const frames = options.frames ?? Math.max(60, (steps.at(-1)?.frame ?? 0) + 30);
    if (!(Number.isInteger(frames) && frames >= 1 && frames <= 100_000)) throw new ExploreError("frames must be a whole number from 1 to 100000");
    todo = [{ name: "input", scene: plan.scene, input: options.input, frames, seed: options.seed ?? 1, always: options.always ?? [], allow: options.allow ?? [], found: { kind: "error", message: "" } }];
  } else {
    const { repros } = loadRepros(root);
    const exact = repros.filter((r) => r.name === options.name);
    todo = !options.name ? repros : exact.length ? exact : repros.filter((r) => r.name.includes(options.name!));
    if (!todo.length) throw new ExploreError(`no repro${options.name ? ` matching "${options.name}"` : "s"} in ${EXPLORE_DIR}: godot_explore with save keeps them, or pass input to play a timeline`);
  }
  const out: ReplayResult[] = [];
  let doImport = options.import !== false;
  for (const r of todo) {
    const claims = claimsOf(r.always, root, r.scene);
    const report = await replay(root, play, { ...(options.godot ? { godot: options.godot } : {}), scene: r.scene, input: timelineOf(gesturesOf(r.input)), frames: r.frames, seed: r.seed, claims, timeoutMs, doImport });
    doImport = false;
    const failures = failuresOf(report, claims, r.allow);
    out.push({
      name: r.name,
      scene: r.scene,
      input: r.input,
      frames: r.frames,
      seed: r.seed,
      failures,
      ...(options.input === undefined ? { found: r.found } : {}),
      ...(report.quitFrame !== undefined ? { quitFrame: report.quitFrame } : {}),
      ok: failures.length === 0,
    });
  }
  return out;
}
