import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { parseProjectSettings } from "../godot/project-settings.js";
import { withoutSubResource } from "../project/files.js";
import { resolveScenePath } from "../project/scene-path.js";
import { baseRoots, CONFIG_FILE, listedFiles, scanProject, projectRootOf } from "../scan/scan.js";
import { asCheckDiagnostic, checkShaders, ShaderCheckError } from "../shaders/shaders.js";
import { checkerSource, excludePath } from "./checker-script.js";
import { buildCSharp, hasCSharpProject, type CSharpBuildResult } from "./csharp-build.js";
import { engineNote } from "./engine-note.js";
import { parseExitLeaks, type ExitLeaks } from "./exit-leaks.js";
import { findGodot, godotVersion, runGodot, type RunResult } from "./godot.js";
import { fitRunnersTo } from "./runner-file.js";
import { MARKER, mentionedPaths, parseGodotLog, type Diagnostic } from "./log.js";

export interface CheckOptions {
  /** Path to the Godot binary; found automatically when omitted. */
  godot?: string;
  /** Run `--import` first so class names and UIDs are known (default true). */
  import?: boolean;
  /** Instantiate every scene, not only load it (default true). */
  instantiate?: boolean;
  /** Also run the main scene for this many frames (default 0 = off). */
  runFrames?: number;
  /** Run this scene (a res:// path) instead of the main scene; implies 120 frames when runFrames is not set. */
  scene?: string;
  /** Directories to skip, e.g. ["levels/old"]. */
  exclude?: string[];
  /** Also load res://addons/ (third-party code, skipped by default: its errors are not the project's). */
  includeAddons?: boolean;
  /** Timeout per Godot run in milliseconds (default 10 minutes). */
  timeoutMs?: number;
  /** Keep the raw Godot output of each step in the result. */
  keepLogs?: boolean;
  /** When the run leaks objects or resources at exit, run it once more with --verbose to name them (default true). */
  leakDetails?: boolean;
  /** Also draw every shader on the GPU (Compatibility renderer; needs a display or xvfb-run), for what only the driver rejects. */
  shaders?: boolean;
  /** Build the C# project with `dotnet build` when the project has a .csproj or .sln (default true). */
  csharp?: boolean;
  /** The dotnet executable; found on PATH when omitted. */
  dotnet?: string;
}

export interface CheckStep {
  name: string;
  ms: number;
  exitCode: number | null;
  timedOut: boolean;
}

export interface CheckResult {
  godot: string;
  godotVersion: string;
  scripts: number;
  scenes: number;
  /** .gdshader files the checker compiled headless (Godot's shader compiler, without a GPU). */
  shaderFiles?: number;
  diagnostics: Diagnostic[];
  steps: CheckStep[];
  errors: number;
  warnings: number;
  /** Raw output per step, when `keepLogs` is set. */
  logs?: Record<string, string>;
  /** What the game printed while it ran (print(), push_warning() and friends go to stdout), engine noise removed. */
  output?: string;
  /** How long the run was in game time: frames at the project's physics rate. */
  ran?: { frames: number; fps: number; seconds: number };
  /** With `shaders`: how many were compiled, parsed only (fog) or not reached (the check stopped early), and on which renderer. */
  shaders?: { compiled: number; parsed: number; notReached: number; errors: number; renderer: string };
  /**
   * For a project laid over base projects (godotwright.json `base`): Godot ran on a merged copy, the bases first and
   * the project on top, as the game loads them. Only findings in the project's own files are kept; `baseErrors` counts
   * the rest, and `packed` the "does not exist" errors for files the shipped game holds (`baseFiles`), which a check
   * from the sources cannot see.
   */
  overlay?: { bases: string[]; baseErrors: number; packed: number; note: string };
  /** For a project with a .csproj or .sln: how `dotnet build` went (its errors and warnings are in `diagnostics`), or that dotnet is missing. */
  csharp?: Pick<CSharpBuildResult, "status" | "target" | "restored" | "errors" | "warnings" | "note">;
}

/** How much of a run's output is kept: the last lines, so a loop that prints every frame does not drown the rest. */
const OUTPUT_LINES = 200;
const OUTPUT_CHARS = 12_000;

/** The game's own prints from a run: engine banners and empty lines removed, the tail kept. */
export function runOutput(stdout: string): string {
  const lines = stdout
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l !== "" && !NOISE.some((re) => re.test(l)));
  const tail = lines.slice(-OUTPUT_LINES);
  const text = tail.join("\n");
  const cut = text.length > OUTPUT_CHARS ? text.slice(-OUTPUT_CHARS) : text;
  return (lines.length > tail.length ? `(first ${lines.length - tail.length} lines left out)\n` : "") + cut;
}

/** Engine messages that say nothing about the project. */
const NOISE = [
  /^Godot Engine v/,
  /^--- Debug adapter server started/,
  /^--- GDScript language server started/,
  /editor_layout\.cfg/,
  /^Detected \d+ monitors?/,
  /^Plugin is not attached to debugger\.?$/,
];

/**
 * Leak reports Godot prints when it exits. RID_Alloc's own (core/templates/rid_owner.h) is an ERROR line:
 * "5 RID allocations of type 'N17RendererSceneCull8InstanceE' were leaked at exit.".
 */
export const EXIT_LEAK =
  /(ObjectDB instances? (were|was) leaked at exit|resources? still in use at exit|RIDs? of type .* (were|was) leaked|RID allocations? of type .* (were|was) leaked at exit|Pages in use exist at exit)/;

// Its own folder: .godot/godotwright also holds the journal and other memory, which a check must keep.
const CHECKER_DIR = ".godot/godotwright/check";
const CHECKER_RES = `res://${CHECKER_DIR}/check.gd`;

/** A missing res:// file in a Godot message ("Preload file "res://x" does not exist", "Could not resolve ... "res://x""). */
const MISSING_FILE = /(?:does not exist|Could not resolve|Failed loading resource|No loader found|Cannot open file|not found)[^"]*"(res:\/\/[^"]+)"|"(res:\/\/[^"]+)"[^"]*(?:does not exist|could not be found)/i;
/** The same, in the messages Godot prints the path in without quotes ("Failed loading resource: res://x.png."). */
const MISSING_UNQUOTED_START = /^(?:Failed loading resource|Resource file not found|No loader found for resource): /;
/** Anywhere in the message: "... referenced non-existent resource at: res://x". */
const MISSING_UNQUOTED_ANY = /referenced non-existent resource at: res:\/\//;

/** The res:// file a Godot message says is missing, if it says so. */
export function missingFile(message: string): string | undefined {
  const quoted = MISSING_FILE.exec(message);
  if (quoted) return quoted[1] ?? quoted[2];
  return MISSING_UNQUOTED_START.test(message) || MISSING_UNQUOTED_ANY.test(message) ? mentionedPaths(message).at(-1) : undefined;
}

/**
 * Checks a project with Godot. A project laid over base projects (godotwright.json `base`, as a mod or overlay over a
 * game) is run as Godot would load the game: on a merged copy in a temp folder, each base first and the project's own
 * files on top. The project's files are never touched; the copy is removed afterwards.
 */
export async function checkProject(path: string, options: CheckOptions = {}): Promise<CheckResult> {
  const root = projectRootOf(path);
  const bases = existsSync(join(root, CONFIG_FILE)) ? baseRoots(root) : [];
  if (!bases.length) return checkOne(root, options);
  const merged = join(mkdtempSync(join(tmpdir(), "godotwright-overlay-")), basename(root));
  try {
    // Godot's own folders (.godot/, .import caches) are not copied: the copy imports itself, as a fresh clone does.
    const filter = (src: string) => !/[\\/]\.godot(?:[\\/]|$)/.test(src) && basename(src) !== CONFIG_FILE;
    for (const dir of [...bases].reverse()) cpSync(dir, merged, { recursive: true, filter });
    cpSync(root, merged, { recursive: true, force: true, filter });
    const result = await checkOne(merged, options);
    const own = (file: string) => existsSync(join(root, withoutSubResource(file).replace(/^res:\/\//, "")));
    const packedFiles = listedFiles(root);
    let baseErrors = 0;
    let packed = 0;
    const kept: Diagnostic[] = [];
    for (const d of result.diagnostics) {
      if (d.file && !own(d.file)) {
        if (d.severity === "error") baseErrors++;
        continue;
      }
      const target = missingFile(d.message);
      if (d.severity === "error" && target && packedFiles.has(target) && !existsSync(join(merged, target.replace(/^res:\/\//, "")))) {
        packed++;
        continue;
      }
      kept.push(d.message.includes(merged) ? { ...d, message: d.message.split(merged).join(root) } : d);
    }
    const errors = kept.filter((d) => d.severity === "error").length;
    const note =
      `ran on a merged copy: ${bases.length} base project${bases.length === 1 ? "" : "s"} with this project on top; ` +
      `${baseErrors} error${baseErrors === 1 ? "" : "s"} in files of the base left out` +
      (packed ? `, and ${packed} error${packed === 1 ? "" : "s"} for files the shipped game holds (baseFiles) but no source folder has: those are not checked here` : "");
    return { ...result, diagnostics: kept, errors, warnings: kept.length - errors, overlay: { bases, baseErrors, packed, note } };
  } finally {
    rmSync(dirname(merged), { recursive: true, force: true });
  }
}

async function checkOne(root: string, options: CheckOptions): Promise<CheckResult> {
  const bin = findGodot(options.godot);
  const version = await godotVersion(bin);
  const timeoutMs = options.timeoutMs ?? 10 * 60_000;
  const diagnostics: Diagnostic[] = [];
  const steps: CheckStep[] = [];
  const logs: Record<string, string> = {};

  const project = scanProject(root);
  const engine = engineNote(version, project.project.godotVersion);
  if (engine) diagnostics.push({ severity: "warning", message: engine, source: "engine" });

  // Addons are third-party code: skipped unless asked for, like review does.
  const exclude = [...new Set([...(options.exclude ?? []), ...(options.includeAddons ? [] : ["addons"])])];
  // Folders the user excluded are skipped by the checker, so their scan warnings are not wanted either.
  const excluded = exclude.map(excludePath);
  for (const w of project.warnings) {
    const file = withoutSubResource(w.file);
    if (excluded.some((folder) => file.startsWith(`${folder}/`))) continue;
    diagnostics.push({ severity: "warning", file: w.file, line: w.line, message: w.message, source: "scan" });
  }

  const keepLog = (name: string, result: RunResult) => {
    if (options.keepLogs) logs[name] = `${result.stdout}\n--- stderr ---\n${result.stderr}`;
  };
  const run = async (name: string, args: string[]): Promise<RunResult> => {
    const command = ["--headless", "--path", root, ...args];
    const runOptions = { cwd: root, timeoutMs };
    let result = await runGodot(bin, command, runOptions);
    let ms = result.ms;
    // Retry an editor crash only after the output pipes have closed. A helper may still be running otherwise.
    if (name === "import" && result.code === null && !result.timedOut && !result.pipesStillOpen
      && (result.signal === "SIGABRT" || result.signal === "SIGSEGV")) {
      keepLog("import-first-attempt", result);
      result = await runGodot(bin, command, runOptions);
      ms += result.ms;
    }
    steps.push({ name, ms, exitCode: result.code, timedOut: result.timedOut });
    keepLog(name, result);
    if (result.timedOut) {
      diagnostics.push({ severity: "error", message: `${name} timed out after ${Math.round(timeoutMs / 1000)}s`, source: name });
    }
    return result;
  };

  // The C# build comes first: Godot loads C# scripts from the assembly it makes.
  let csharp: CheckResult["csharp"];
  if (options.csharp !== false && hasCSharpProject(root)) {
    const built = await buildCSharp(root, { timeoutMs, ...(options.dotnet ? { dotnet: options.dotnet } : {}) });
    csharp = { status: built.status, target: built.target, restored: built.restored, errors: built.errors, warnings: built.warnings, note: built.note };
    diagnostics.push(...built.diagnostics);
    if (built.status !== "no-dotnet") steps.push({ name: "dotnet build", ms: built.ms, exitCode: built.exitCode, timedOut: built.status === "timed-out" });
    if (options.keepLogs && built.log !== undefined) logs["dotnet build"] = built.log;
  }

  if (options.import !== false) {
    const result = await run("import", ["--import"]);
    const found = parseGodotLog(result.stderr + "\n" + result.stdout, "import");
    diagnostics.push(...found);
    const exit = unexplainedExit("import", result, found);
    if (exit) diagnostics.push(exit);
  }

  const checkerDir = join(root, ...CHECKER_DIR.split("/"));
  mkdirSync(checkerDir, { recursive: true });
  writeFileSync(
    join(checkerDir, "check.gd"),
    checkerSource({ instantiate: options.instantiate !== false, exclude }),
  );
  fitRunnersTo(version, join(checkerDir, "check.gd"));
  let scripts = 0;
  let scenes = 0;
  let shaderFiles = 0;
  try {
    const result = await run("check", ["--script", CHECKER_RES]);
    const done = new RegExp(`${MARKER}_DONE (\\d+) (\\d+)(?: (\\d+))?`).exec(result.stderr);
    if (done) {
      scripts = Number(done[1]);
      scenes = Number(done[2]);
      shaderFiles = Number(done[3] ?? 0);
    } else if (!result.timedOut) {
      diagnostics.push({
        severity: "error",
        message: `checker did not finish (exit code ${result.code}); last output: ${tail(result.stderr)}`,
        source: "check",
      });
    }
    for (const d of parseGodotLog(result.stderr, "check")) {
      // The checker exits with resources still cached; those leaks are its own.
      if (d.file === CHECKER_RES || EXIT_LEAK.test(d.message)) continue;
      if (d.source === "check" && d.file) d.source = d.file.endsWith(".gd") ? "script" : d.file.endsWith(".gdshader") ? "shader" : "scene";
      diagnostics.push(d);
    }
  } finally {
    rmSync(checkerDir, { recursive: true, force: true });
  }

  let shaders: CheckResult["shaders"];
  if (options.shaders) {
    const started = Date.now();
    try {
      // `exclude` already holds addons unless they are wanted.
      const r = await checkShaders(root, { godot: bin, import: false, exclude, includeAddons: Boolean(options.includeAddons), timeoutMs, ...(options.keepLogs ? { keepLogs: true } : {}) });
      diagnostics.push(...r.diagnostics.map(asCheckDiagnostic));
      const count = (how: string) => r.shaders.filter((s) => s.compiled === how).length;
      shaders = { compiled: count("gpu"), parsed: count("parsed"), notReached: count("none"), errors: r.errors, renderer: r.renderer };
      for (const [name, log] of Object.entries(r.logs ?? {})) logs[`shaders ${name}`] = log;
      // The run that failed, else the last one.
      const run = r.runs.find((s) => s.timedOut || s.exitCode !== 0) ?? r.runs.at(-1);
      steps.push({ name: "shaders", ms: Date.now() - started, exitCode: run ? run.exitCode : 0, timedOut: r.runs.some((s) => s.timedOut) });
    } catch (error) {
      if (!(error instanceof ShaderCheckError)) throw error;
      diagnostics.push({ severity: "error", message: error.message, source: "shader" });
    }
  }

  const frames = options.runFrames ?? (options.scene ? 120 : 0);
  let output: string | undefined;
  let fps = 60;
  if (frames > 0) {
    // A uid:// scene goes to Godot as its file's res:// path; a uid no file has goes as written, and Godot reports it.
    const scene = options.scene ? (resolveScenePath(root, options.scene) ?? options.scene) : undefined;
    // A fixed frame rate makes N frames N/fps seconds of game time, so a 2 s timer fires within 120+ frames
    // however fast the machine runs headless.
    fps = physicsRate(root);
    const result = await run("run", ["--fixed-fps", String(fps), "--quit-after", String(frames), ...(scene ? [scene] : [])]);
    output = runOutput(result.stdout);
    const found = parseGodotLog(result.stderr, "run");
    for (const d of found) {
      // Stopping after N frames can leave objects alive; report leaks, but not as errors.
      if (EXIT_LEAK.test(d.message)) {
        d.severity = "warning";
        d.message = `at exit: ${d.message}`;
      }
    }
    const leaks = found.filter((d) => /ObjectDB instances? (?:were|was) leaked|resources? still in use at exit/.test(d.message));
    if (leaks.length && options.leakDetails !== false && !result.timedOut) {
      // Godot names what leaked only with --verbose, which also floods the output; so a second run, only for the names.
      const verbose = await run("run-verbose", ["--verbose", "--fixed-fps", String(fps), "--quit-after", String(frames), ...(scene ? [scene] : [])]);
      const named = parseExitLeaks(`${verbose.stdout}\n${verbose.stderr}`);
      for (const d of leaks) d.message = withLeakNames(d.message, named);
    }
    diagnostics.push(...found);
    const exit = unexplainedExit("run", result, found);
    if (exit) diagnostics.push(exit);
  }

  const clean = cleanup(diagnostics);
  return {
    godot: bin,
    godotVersion: version,
    scripts,
    scenes,
    shaderFiles,
    diagnostics: clean,
    steps,
    errors: clean.filter((d) => d.severity === "error").length,
    warnings: clean.filter((d) => d.severity === "warning").length,
    ...(options.keepLogs ? { logs } : {}),
    ...(shaders ? { shaders } : {}),
    ...(csharp ? { csharp } : {}),
    ...(output !== undefined ? { output, ran: { frames, fps, seconds: Math.round((frames / fps) * 100) / 100 } } : {}),
  };
}

/**
 * Headless Godot compiles shaders with its dummy renderer, which words a missing or unknown shader_type as
 * "Shader type X not supported in Dummy renderer."; this says what is wrong with the shader instead.
 */
function shaderTypeError(d: Diagnostic): Diagnostic {
  if (d.source === "shader" && d.message === "Tokenizer: Unknown character #35: '#'") {
    return { ...d, message: `${d.message} (the shader preprocessor failed, most often on an #include of a file that does not exist; godot_review names it)` };
  }
  const m = /^Shader type (\S*) not supported in Dummy renderer\.$/.exec(d.message);
  if (!m) return d;
  const types = "spatial, canvas_item, particles, sky, fog or texture_blit";
  const message = m[1] ? `Unknown shader_type ${m[1]}: use ${types}.` : `No shader_type: start the shader with shader_type ${types}.`;
  return { ...d, message, source: "shader" };
}

/** "at exit: 15 ObjectDB instances were leaked at exit (run with ...)" with the classes or resources Godot named. */
export function withLeakNames(message: string, named: ExitLeaks): string {
  const short = message.replace(/\s*\(run with `?--verbose`? for details\)\.?/, "").replace(/\.$/, "");
  if (/ObjectDB/.test(message)) {
    const classes = Object.entries(named.instances).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    if (!classes.length) return message;
    const list = classes.slice(0, 8).map(([c, n]) => `${c} x${n}`).join(", ");
    return `${short}: ${list}${classes.length > 8 ? `, +${classes.length - 8} classes` : ""} (godot_leaks shows where they come from)`;
  }
  const own = named.resources.filter((r) => !r.path.startsWith("res://.godot/"));
  if (!own.length) return message;
  return `${short}: ${own.slice(0, 6).map((r) => `${r.path} (${r.type})`).join(", ")}${own.length > 6 ? `, +${own.length - 6} more` : ""}`;
}

/** The project's physics ticks per second (default 60). */
export function physicsRate(root: string): number {
  try {
    const value = parseProjectSettings(readFileSync(join(root, "project.godot"), "utf8")).values["physics/common/physics_ticks_per_second"];
    return typeof value === "number" && value > 0 ? value : 60;
  } catch {
    return 60;
  }
}

/** A step that exits badly must not pass as clean just because Godot printed no error for it. */
export function unexplainedExit(name: string, result: RunResult, found: Diagnostic[]): Diagnostic | undefined {
  if (result.timedOut || result.code === 0 || cleanup(found).some((d) => d.severity === "error")) return undefined;
  if (result.code !== null) return { severity: "error", message: `${name} exited with code ${result.code}`, source: name };
  return { severity: "error", message: `${name} was killed by ${result.signal ?? "a signal"}${killedWhy(result)}`, source: name };
}

/**
 * Why a signal ended Godot, as far as its output tells: its own crash handler names the signal it caught (and then
 * aborts, so the process ends with SIGABRT), and a SIGKILL with no word from Godot is the system or a person.
 */
function killedWhy(result: RunResult): string {
  const crash = /^=+\r?\nhandle_crash: Program crashed with signal (\d+)/m.exec(result.stderr);
  // What Godot printed before it crashed says more than the backtrace of addresses after it.
  if (crash) return `: Godot crashed (signal ${crash[1]}); last output before the crash: ${tail(result.stderr.slice(0, crash.index))}`;
  const last = `; last output: ${tail(result.stderr || result.stdout)}`;
  return result.signal === "SIGKILL" ? ` (the system does this when memory runs out)${last}` : last;
}

function tail(text: string): string {
  return text.replace(/\x1b\[[0-9;]*m/g, "").trim().split(/\r?\n/).slice(-3).join(" | ").slice(0, 400) || "(none)";
}

/**
 * Drops noise and repeats, so each root cause is reported once:
 * - follow-up errors that only restate a script error,
 * - vaguer reports of a missing file that Godot also reported with a line,
 * - a shader error found both headless and by drawing the shader.
 */
export function cleanup(diagnostics: Diagnostic[]): Diagnostic[] {
  const kept = diagnostics.filter((d) => !NOISE.some((re) => re.test(d.message))).map(shaderTypeError);
  // A shader error seen while a scene (or the import) compiled the shader names only the shader's line; the shader pass
  // reports the same error with its file, so the vaguer copy goes.
  const shaderErrors = new Set(kept.filter((d) => d.source === "shader" && d.file && d.line).map((d) => `${d.message} (shader line ${d.line})`));
  const scriptErrors = new Set(kept.filter((d) => d.source === "script" && d.line).map((d) => d.file));
  const located = new Set<string>();
  for (const d of kept) {
    if (d.severity === "error" && d.line && d.source !== "scan") {
      if (d.file) located.add(d.file);
      for (const path of mentionedPaths(d.message)) located.add(path);
    }
  }
  // The checker compiles shaders headless and `shaders` draws them too: the same error at the same line twice. The copy
  // with the most to say (a hint, the including shader) stays.
  // Godot words a few errors differently in the two passes, so they are matched on their first sentence.
  const firstSentence = (m: string) => m.replace(/ \(.*\)$/, "").replace(/(\.) .*$/, "$1");
  const shaderKey = (d: Diagnostic) => (d.source === "shader" && d.file && d.line ? `${d.severity}|${d.file}|${d.line}|${firstSentence(d.message)}` : undefined);
  // A shader in a scene that failed while the scene loaded is named with the line in its code; the GPU pass names the
  // line in the scene file. Same file and error: the one with the file's line stays.
  const inFile = new Set(kept.filter((d) => d.source === "shader" && d.file && d.line).map((d) => `${d.file}|${firstSentence(d.message)}`));
  const fullest = new Map<string, Diagnostic>();
  for (const d of kept) {
    const k = shaderKey(d);
    if (k && (fullest.get(k)?.message.length ?? -1) < d.message.length) fullest.set(k, d);
  }
  const seen = new Set<string>();
  return kept.filter((d) => {
    if (d.source === "shader" && shaderErrors.has(d.message)) return false;
    const k = shaderKey(d);
    if (k && fullest.get(k) !== d) return false;
    const inCode = d.file && !d.line ? /^(.*) \(shader line \d+\)$/.exec(d.message) : null;
    if (inCode && inFile.has(`${d.file}|${firstSentence(inCode[1]!)}`)) return false;
    const restated = /^Failed to load script "(.+?)" with error/.exec(d.message);
    if (restated && scriptErrors.has(restated[1])) return false;
    const paths = mentionedPaths(d.message);
    // An at-exit leak names the files still in use; it does not restate their errors.
    const vague = (d.source === "scan" || !d.line) && !d.message.startsWith("at exit:");
    if (vague && paths.length > 0 && paths.every((p) => located.has(p))) return false;
    const key = `${d.severity}|${d.file ?? ""}|${d.line ?? ""}|${d.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
