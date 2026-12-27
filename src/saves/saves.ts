import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import type { Diagnostic } from "../check/log.js";
import { callDriver, isCall, parseCall, type GameCall } from "../play/calls.js";
import { parseTimeline, playScene, PlayError, type PlayReport } from "../play/play.js";
import { isInside } from "../project/files.js";
import { assertWritable } from "../project/protect.js";
import { projectRootOf } from "../scan/scan.js";
import { damages, type Damage } from "./damage.js";

/**
 * godot_saves: does a save survive? Plays the game with an empty user:// of its own, saves, loads the save in a new run
 * and compares the watched values; then damages the file the way a crash, an older version or a bad disk does and loads
 * each. Saves of earlier versions of the game are kept in .godotwright/saves/ and loaded again on every run.
 */

export interface SavesOptions {
  godot?: string;
  scene?: string;
  /** Input before the save, as godot_play takes it. */
  input?: string;
  /** How the game saves: a call ("SaveManager.save_game()") or a timeline ("30 press save"). */
  save: string;
  /** How it loads; undefined when it loads by itself at the start. */
  load?: string;
  /** Values that must be the same after loading: "Player.position", "GameState.coins". */
  watch?: string[];
  /** Frames of each run (default 120). */
  frames?: number;
  /** Keep this save as the one of this version of the game: .godotwright/saves/<name>/. */
  keep?: string;
  /** Skip the damaged files. */
  damage?: boolean;
  /** At most this many damaged files (default 40). */
  max?: number;
  timeoutMs?: number;
  /** Stands in for a run of Godot in tests. */
  play?: typeof playScene;
}

export interface SaveCase {
  file: string;
  name: string;
  why: string;
  /** What went wrong: script errors, a crash, a run that did not end. Empty: the game coped. */
  problems: string[];
  /** The game wrote over the file while loading it. */
  overwritten?: boolean;
}

export interface SavesReport {
  scene: string;
  ok: boolean;
  /** The files the game wrote, relative to user://, with their size. */
  files: { file: string; bytes: number }[];
  /** `fresh`: the value of a game that starts without a save, when that is the same: then loading proves nothing. */
  values: { name: string; saved: string; loaded: string; same: boolean; fresh?: true }[];
  /** Problems of the save run and of loading the good save. */
  problems: string[];
  cases: SaveCase[];
  /** Kept saves of earlier versions, loaded again. */
  versions: SaveCase[];
  kept?: string;
  notes: string[];
}

export const SAVES_DIR = ".godotwright/saves";
/** What Godot itself puts in user://. */
const ENGINE_FILES = /^(?:logs|shader_cache|vulkan|cache|objectdb_snapshots)\//;

/** The files under a folder, relative to it, with forward slashes. */
function filesIn(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => relative(dir, join(e.parentPath, e.name)).split(sep).join("/"))
    .sort();
}

/** Script errors and how the run ended, each once. What the game reports itself (push_error) is how it copes. */
function problemsOf(r: PlayReport): string[] {
  const line = (d: Diagnostic) => `${d.file ? `${d.file}${d.line ? `:${d.line}` : ""}: ` : ""}${d.message}`;
  const out = r.diagnostics.filter((d) => d.severity === "error" && isScriptError(d)).map(line);
  if (r.exit?.timedOut) out.push("the game hung: the run did not end");
  else if (r.exit?.signal || (r.exit?.code !== undefined && r.exit.code !== null && r.exit.code !== 0)) out.push(`the game crashed (${r.exit.signal ?? `exit code ${r.exit.code}`})`);
  else if (!r.finished && r.quitFrame === undefined && !out.length) out.push("the run stopped early");
  return [...new Set(out)];
}

/** An error in the game's own code, not a message of the engine or of push_error(). */
export function isScriptError(d: Diagnostic): boolean {
  return Boolean(d.file?.startsWith("res://")) && d.source === "script" && !d.reported;
}

interface Data {
  snap?: string;
  values?: Record<string, string>;
  missing?: string;
  node?: boolean;
}

/** The watched values as a run printed them at that point. */
const snapped = (r: PlayReport, name: string): Record<string, string> => ((r.data ?? []) as Data[]).find((d) => d.snap === name)?.values ?? {};

export async function savesReport(path: string, options: SavesOptions): Promise<SavesReport> {
  const root = projectRootOf(path);
  const play = options.play ?? playScene;
  const frames = options.frames ?? 120;
  if (!(Number.isInteger(frames) && frames >= 20 && frames <= 100_000)) throw new PlayError("frames must be a whole number from 20 to 100000");
  if (options.keep !== undefined && !/^[\w.-]+$/.test(options.keep)) throw new PlayError(`keep takes a version name such as 1.2.0, not "${options.keep}"`);
  const watch = options.watch ?? [];
  for (const w of watch) if (!/^[\w@/.%-]+\.[\w.]+$/.test(w)) throw new PlayError(`cannot read the watched value "${w}": write it as <Autoload or Node/Path>.<property>, e.g. "GameState.coins"`);
  const saving = step(options.save, frames - 20);
  const loading = options.load === undefined ? undefined : step(options.load, 5);
  if (Math.max(saving.last, loading?.last ?? 0) > frames - 5) throw new PlayError(`the save and the load must happen before frame ${frames - 5}: give more frames`);
  const timeoutMs = options.timeoutMs ?? 60_000;
  const base = { ...(options.godot ? { godot: options.godot } : {}), ...(options.scene ? { scene: options.scene } : {}), frames, every: frames, timeoutMs, trace: true };

  const work = mkdtempSync(join(tmpdir(), "godotwright-saves-"));
  let runs = 0;
  /** Loads what is in `user` (a data folder) and says how that went. */
  const load = async (user: string): Promise<PlayReport> =>
    play(root, {
      ...base,
      import: false,
      userData: user,
      ...(loading?.timeline ? { input: loading.timeline } : {}),
      driver: callDriver(loading?.call ? [loading.call] : [], watch, [{ frame: (loading?.last ?? 5) + 1, name: "loaded" }]),
    });
  const copy = (from: string): string => {
    const to = join(work, `user${++runs}`);
    cpSync(from, to, { recursive: true });
    return to;
  };
  try {
    const good = join(work, "good");
    mkdirSync(good);
    const first = await play(root, {
      ...base,
      userData: good,
      input: [options.input, saving.timeline].filter(Boolean).join("; "),
      driver: callDriver(saving.call ? [saving.call] : [], watch, [{ frame: saving.last, name: "saved" }]),
    });
    const said = (first.data ?? []) as Data[];
    const missing = said.find((d) => d.missing);
    if (missing) throw new PlayError(`${missing.missing} cannot be called: ${missing.node ? "the node has no such method" : "there is no such autoload or node"}`);
    const saved = snapped(first, "saved");
    const user = userFolder(good);
    const files = filesIn(user).filter((f) => !ENGINE_FILES.test(f));
    const report: SavesReport = {
      scene: first.scene,
      ok: false,
      files: files.map((f) => ({ file: f, bytes: statSync(join(user, f)).size })),
      values: [],
      problems: problemsOf(first).map((p) => `while saving: ${p}`),
      cases: [],
      versions: [],
      notes: [...first.warnings],
    };
    if (!files.length) {
      report.problems.push("nothing was written to user://: check that `save` really saves (a method that is called, or an action the game reads) and that it happens before the last frame");
      return report;
    }
    const inUser = relative(good, user);

    const again = await load(copy(good));
    report.problems.push(...problemsOf(again).map((p) => `while loading the good save: ${p}`));
    const back = snapped(again, "loaded");
    report.notes.push(...again.warnings.filter((w) => !report.notes.includes(w)));
    const gone = ((again.data ?? []) as Data[]).find((d) => d.missing);
    if (gone) throw new PlayError(`${gone.missing} cannot be called: ${gone.node ? "the node has no such method" : "there is no such autoload or node"}`);
    report.values = watch.map((name) => ({ name, saved: saved[name] ?? "<not read>", loaded: back[name] ?? "<not read>", same: saved[name] !== undefined && same(saved[name]!, back[name]) }));
    if (!watch.length) report.notes.push("no `watch`: the values after loading were not compared with those that were saved");
    // Errors the good save gives too say nothing about a damaged one.
    const usual = new Set(problemsOf(again));

    let fresh: Record<string, string> = {};
    const tryFile = async (file: string, damage: Damage, from = good, folder = inUser): Promise<SaveCase> => {
      const user = copy(from);
      const target = join(user, folder, ...file.split("/"));
      if (damage.bytes) writeFileSync(target, damage.bytes);
      else rmSync(target, { force: true });
      const run = await load(user);
      if (!damage.bytes && files.length === 1) fresh = snapped(run, "loaded");
      const after = existsSync(target) ? readFileSync(target) : undefined;
      return {
        file,
        name: damage.name,
        why: damage.why,
        problems: problemsOf(run).filter((p) => !usual.has(p)),
        ...(damage.bytes?.length && after && !after.equals(damage.bytes) ? { overwritten: true } : {}),
      };
    };
    if (options.damage !== false) {
      const all = files.flatMap((file) => damages(readFileSync(join(user, file))).map((d) => ({ file, d })));
      const max = options.max ?? 40;
      for (const { file, d } of all.slice(0, max)) report.cases.push(await tryFile(file, d));
      if (all.length > max) report.notes.push(`${all.length - max} more damaged files were not tried (max ${max})`);
    }

    for (const v of report.values) if (v.same && v.saved === fresh[v.name]) v.fresh = true;

    const kept = join(root, ...SAVES_DIR.split("/"));
    for (const version of existsSync(kept) ? readdirSync(kept, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort() : []) {
      const user = join(work, `version${++runs}`);
      cpSync(join(kept, version), join(user, inUser), { recursive: true });
      const run = await load(user);
      report.versions.push({ file: filesIn(join(kept, version)).join(", "), name: version, why: "a save the game wrote in that version", problems: problemsOf(run).filter((p) => !usual.has(p)) });
    }
    if (options.keep !== undefined) {
      const to = join(kept, options.keep);
      if (existsSync(to)) throw new PlayError(`${SAVES_DIR}/${options.keep} is there already; a kept save is never replaced, give this version a name of its own`);
      for (const f of files) {
        const target = join(to, ...f.split("/"));
        if (!isInside(to, target)) continue;
        assertWritable(target);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, readFileSync(join(user, f)));
      }
      report.kept = `${SAVES_DIR}/${options.keep}`;
    }
    report.ok = !report.problems.length && report.values.every((v) => v.same) && ![...report.cases, ...report.versions].some((c) => c.problems.length);
    return report;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** A call or a timeline, and the last frame something happens on. */
function step(text: string, frame: number): { call?: GameCall; timeline?: string; last: number } {
  if (isCall(text)) {
    const call = parseCall(text, frame);
    return { call, last: call.frame };
  }
  const steps = parseTimeline(text);
  if (!steps.length) throw new PlayError(`"${text}" is neither a call such as "SaveManager.save_game()" nor a timeline such as "30 press save"`);
  // The game reads the input on that frame and may write or load on the next.
  return { timeline: text, last: Math.max(...steps.map((s) => s.frame)) + 2 };
}

/** user:// under a data folder of its own: the only folder with files, two levels down or in a custom place. */
function userFolder(data: string): string {
  const files = filesIn(data);
  const standard = files.map((f) => /^(.*?[Gg]odot\/app_userdata\/[^/]+)\//.exec(f)?.[1]).find(Boolean);
  if (standard) return join(data, standard);
  // application/config/use_custom_user_dir: the folder that holds Godot's own logs/, else the first with a file.
  const logs = files.map((f) => /^(.*)\/logs\/[^/]+$/.exec(f)?.[1]).find(Boolean);
  const first = files[0];
  return logs ? join(data, logs) : first?.includes("/") ? join(data, first.slice(0, first.indexOf("/"))) : data;
}

/** The same value: numbers may differ in the last digits a text file keeps. */
export function same(a: string, b: string | undefined): boolean {
  if (b === undefined) return false;
  if (a === b) return true;
  const number = /-?\d+(?:\.\d+)?(?:e[-+]?\d+)?/gi;
  if (a.replace(number, "#") !== b.replace(number, "#")) return false;
  const [x, y] = [a.match(number)!, b.match(number)!].map((l) => l.map(Number)) as [number[], number[]];
  return x.every((n, i) => Math.abs(n - y[i]!) <= Math.max(1e-4, Math.abs(n) * 1e-5));
}

export function formatSaves(r: SavesReport): string {
  const out = [`saves ${r.scene}: ${r.ok ? "ok" : "problems"}; wrote ${r.files.map((f) => `user://${f.file} (${f.bytes} bytes)`).join(", ") || "nothing"}`];
  for (const p of r.problems) out.push(`error ${p}`);
  for (const v of r.values) out.push(v.fresh ? `unproven ${v.name} = ${v.saved} after loading, but also in a new game without a save: change it before you save (input, or a call that sets it)` : v.same ? `ok ${v.name} = ${v.saved} after loading` : `error ${v.name} was ${v.saved} when it was saved and is ${v.loaded} after loading`);
  const bad = r.cases.filter((c) => c.problems.length);
  // One bug often breaks many cases: each problem once, with the files that cause it.
  const byProblem = new Map<string, SaveCase[]>();
  for (const c of bad) byProblem.set(c.problems[0]!, [...(byProblem.get(c.problems[0]!) ?? []), c]);
  for (const [problem, cases] of byProblem) {
    out.push(`error ${problem}`);
    out.push(`  when user://${cases[0]!.file} is ${cases.slice(0, 4).map((c) => c.name).join("; ")}${cases.length > 4 ? `; and ${cases.length - 4} more` : ""}${new Set(cases.map((c) => c.why)).size === 1 ? ` (${cases[0]!.why})` : ""}`);
  }
  if (r.cases.length) out.push(`damaged files: ${r.cases.length - bad.length} of ${r.cases.length} loaded without a script error or a crash`);
  const over = r.cases.filter((c) => c.overwritten);
  if (over.length) out.push(`note: the game wrote over the damaged file in ${over.length} case${over.length === 1 ? "" : "s"} (${over[0]!.name}, ...): what was in it is lost; keep a copy (save.bak) before you start fresh`);
  for (const v of r.versions) out.push(v.problems.length ? `error the save of version ${v.name} does not load: ${v.problems[0]}` : `ok the save of version ${v.name} loads`);
  if (r.kept) out.push(`kept this save in ${r.kept}; every later run loads it again`);
  if (bad.length) out.push("fix: check what you read before you use it (FileAccess.open() can return null, JSON.parse_string() too; `data.get(\"level\", 1)` for a key that may be missing), and write to a temporary file that you rename when it is complete");
  for (const n of r.notes) out.push(`note: ${n}`);
  return `${out.join("\n")}\n`;
}
