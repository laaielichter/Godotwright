/**
 * Grades one AAA task on one project with real Godot: runs the task's probes (behavior: headless; movie: a screen,
 * Compatibility renderer and Movie Maker at a fixed 60 fps; perf: timed runs interleaved with the reference
 * solution), turns what they print into metrics with the pure cores in src/ (feel, look, sound, playtest), and scores
 * them with grade.json (score.mjs). Used by bench/grade.mjs --set aaa.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { cameraJerk, jumpArc, jumpTriggered, latencyFrames, parseSamples, windowFrames } from "../../dist/feel/analyze.js";
import { compareLook } from "../../dist/look/metrics.js";
import { playScene } from "../../dist/play/play.js";
import { analyzeLevel as reachability, botTimeline, parseAscii, reachFromArc } from "../../dist/playtest/graph.js";
import { decodePng } from "../../dist/screenshot/png.js";
import { measureLoudness, onsets, rmsDb } from "../../dist/sound/loudness.js";
import { mixDown, parseWav } from "../../dist/sound/wav.js";
import { checkGradeSpec, parseProbe, scoreMetrics } from "./score.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const BENCH = join(HERE, "..");
export const AAA_TASKS = join(HERE, "tasks");

export function gradeSpec(task) {
  return checkGradeSpec(JSON.parse(readFileSync(join(AAA_TASKS, task, "grade.json"), "utf8")), `${task}/grade.json`);
}

/**
 * Runs a command with stdout and stderr in one file, in the order they were written: Godot prints its errors on
 * stderr and the probe's lines on stdout, and parseProbe needs to know which errors came before BENCH_DONE.
 */
function run(cmd, args, cwd, timeout) {
  const logDir = mkdtempSync(join(tmpdir(), "aaa-log-"));
  const logFile = join(logDir, "out.txt");
  // Read back through the same descriptor, from the start, so the file read is the one the child wrote.
  const fd = openSync(logFile, "w+");
  let r;
  let out;
  try {
    r = spawnSync(cmd, args, { cwd, timeout, stdio: ["ignore", fd, fd] });
    const chunks = [];
    const buf = Buffer.alloc(1 << 16);
    for (let pos = 0, n; (n = readSync(fd, buf, 0, buf.length, pos)) > 0; pos += n) chunks.push(Buffer.from(buf.subarray(0, n)));
    out = Buffer.concat(chunks).toString("utf8");
  } finally {
    closeSync(fd);
    rmSync(logDir, { recursive: true, force: true });
  }
  return { code: r.status, out, timedOut: r.error?.code === "ETIMEDOUT" };
}

const hasXvfb = () => spawnSync("which", ["xvfb-run"]).status === 0;

/**
 * Copies a project into a fresh folder with the probe library installed and imports it. `importCache` is a folder
 * whose .godot/imported was filled by an earlier import of the same base game: copying it first makes the import
 * only do the files that differ.
 */
export function prepare(task, source, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), `aaa-${task}-`));
  cpSync(source, dir, { recursive: true, filter: (p) => !relative(source, p).split(/[\\/]/).includes(".godot") });
  if (options.importCache && existsSync(join(options.importCache, ".godot", "imported"))) {
    mkdirSync(join(dir, ".godot"), { recursive: true });
    cpSync(join(options.importCache, ".godot", "imported"), join(dir, ".godot", "imported"), { recursive: true });
  }
  const benchDir = join(dir, ".godot", "bench");
  mkdirSync(benchDir, { recursive: true });
  cpSync(join(BENCH, "harness.gd"), join(benchDir, "harness.gd"));
  cpSync(join(HERE, "lib", "aaa.gd"), join(benchDir, "aaa.gd"));
  cpSync(join(HERE, "lib", "level_probe.gd"), join(benchDir, "level_probe.gd"));
  cpSync(join(AAA_TASKS, task, "probe.gd"), join(benchDir, "probe.gd"));
  run(options.godot, ["--headless", "--path", dir, "--import"], dir, 600_000);
  return dir;
}

/** Runs the probe once; returns what it printed, parsed, plus the Movie Maker folder for movie probes. */
export function runProbe(dir, probe, options = {}) {
  const extra = ["--seed", String(options.seed ?? 1), ...(options.gpu ? ["--gpu"] : []), ...(options.args ?? [])];
  const script = ["--script", "res://.godot/bench/probe.gd"];
  if (probe.kind === "movie") {
    const movie = mkdtempSync(join(tmpdir(), "aaa-movie-"));
    const size = probe.size ?? [640, 360];
    // The window size of the project decides the frame size: override.cfg sets it for this run only.
    writeFileSync(join(dir, "override.cfg"), `[display]\n\nwindow/size/viewport_width=${size[0]}\nwindow/size/viewport_height=${size[1]}\n`);
    const godotArgs = [
      "--path",
      dir,
      ...(options.gpu ? [] : ["--rendering-method", "gl_compatibility", "--rendering-driver", "opengl3"]),
      "--resolution",
      `${size[0]}x${size[1]}`,
      "--write-movie",
      join(movie, "frame.png"),
      "--fixed-fps",
      "60",
      ...script,
      "--",
      ...extra,
    ];
    const useXvfb = !options.gpu && process.platform === "linux" && hasXvfb();
    const r = useXvfb ? run("xvfb-run", ["-a", "-s", "-screen 0 1280x720x24", options.godot, ...godotArgs], dir, 900_000) : run(options.godot, godotArgs, dir, 900_000);
    rmSync(join(dir, "override.cfg"), { force: true });
    return { ...parseProbe(r.out), raw: r.out, movie, timedOut: r.timedOut };
  }
  const r = run(options.godot, ["--headless", "--path", dir, ...script, "--", ...extra], dir, 900_000);
  return { ...parseProbe(r.out), raw: r.out, timedOut: r.timedOut };
}

const round = (v, d = 3) => (Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : v);
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : NaN;
};

// ------------------------------------------------------------------------------------------------ analyzers

/** Jump arc, coyote, buffer and latency from the trajectories of the feel probe. */
function analyzeFeel(out) {
  const traj = (name) => parseSamples(out.traj[name] ?? []);
  const m = {};
  const arc = jumpArc(traj("jump"));
  if (arc) {
    m.apex_tiles = round(arc.apex / 16);
    m.time_to_apex = round(arc.timeToApex);
    m.gravity_ratio = round(arc.gravityRatio);
    m.rise_gravity = round(arc.riseGravity, 1);
    m.apex_hang_frames = arc.apexHang;
  }
  const move = traj("move");
  if (move.length) m.latency_frames = latencyFrames(move, out.marks.move?.press ?? 5);
  if (m.latency_frames === -1) m.latency_frames = 99;
  const trials = (prefix, from) =>
    Object.keys(out.traj)
      .filter((k) => k.startsWith(prefix))
      .map((k) => {
        const t = traj(k);
        const at = from(k);
        return { offset: Number(k.slice(prefix.length)), triggered: at !== undefined && jumpTriggered(t, at, 3) };
      });
  m.coyote_frames = Math.max(0, windowFrames(trials("coyote_", (k) => out.marks[k]?.press)));
  m.buffer_frames = Math.max(0, windowFrames(trials("buffer_", (k) => out.marks[k]?.land)));
  const cam = traj("jump").map((s) => ({ x: s.x, y: s.y }));
  if (cam.length > 4) m.info_jerk = round(cameraJerk(cam), 0);
  return m;
}

/** The movie's last frame against the reference frame, plus the guards against copying the reference. */
function analyzeLook(out, ctx) {
  const m = {};
  const frame = lastFrame(out.movie);
  if (!frame) return m;
  m.frame_ok = 1;
  const ref = ctx.reference?.frame ?? (existsSync(ctx.referencePng) ? decodePng(readFileSync(ctx.referencePng)) : null);
  if (ref) {
    const c = compareLook(frame.image, ref);
    m.ssim = round(c.ssim);
    m.palette = round(c.palette, 2);
    m.luma_diff = round(Math.abs(c.luma), 2);
    m.contrast_diff = round(Math.abs(c.contrast), 2);
    m.saturation_diff = round(Math.abs(c.saturation));
  }
  // The committed reference (and the one rendered from the solution in this job) must not be in the project.
  const hashes = new Set([ctx.referencePng, ctx.reference?.framePath].filter((p) => p && existsSync(p)).map((p) => sha(readFileSync(p))));
  const copies = listFiles(ctx.project).filter((f) => !f.startsWith(`reference/`) && hashes.has(sha(readFileSync(join(ctx.project, f)))));
  m.reference_copies = copies.length;
  m.fullscreen_texture = out.metrics.fullscreen_texture ?? 0;
  m.frame_path = undefined;
  ctx.frame = frame;
  return m;
}

/** Onsets for every action, loudness, true peak, clipping and music ducking from the movie's WAV. */
function analyzeAudio(out, ctx) {
  const m = {};
  let wavPath = out.movie && existsSync(join(out.movie, "frame.wav")) ? join(out.movie, "frame.wav") : null;
  let wav = wavPath ? parseWav(readFileSync(wavPath)) : null;
  let eventTime = (e) => e.frame / 60;
  const silent = (w) => !w || w.channels.every((ch) => ch.every((v) => v === 0));
  if (silent(wav) && out.info.capture_wav) {
    // Movie Maker wrote no sound: use the AudioEffectCapture tap the probe wrote (see aaa.gd).
    const p = join(ctx.project, out.info.capture_wav.replace(/^res:\/\//, ""));
    if (existsSync(p)) {
      wav = parseWav(readFileSync(p));
      wavPath = p;
      const bySample = new Map();
      for (const a of out.audioEvents) (bySample.get(a.action) ?? bySample.set(a.action, []).get(a.action)).push(a.sample / a.rate);
      const seen = new Map();
      eventTime = (e) => {
        const n = seen.get(e.action) ?? 0;
        seen.set(e.action, n + 1);
        return bySample.get(e.action)?.[n] ?? e.frame / 60;
      };
      m.info_capture_fallback = 1;
    }
  }
  if (silent(wav)) {
    m.audio_ok = 0;
    return m;
  }
  m.audio_ok = 1;
  const fs = wav.sampleRate;
  const mono = mixDown(wav.channels);
  const found = onsets(mono, fs);
  const sfx = new Set(ctx.spec.actions ?? []);
  const wanted = out.events.filter((e) => sfx.has(e.action));
  let heard = 0;
  const missing = [];
  for (const e of wanted) {
    const t = eventTime(e);
    if (found.some((o) => o >= t - 0.02 && o <= t + 0.05)) heard++;
    else missing.push(`${e.action}@${e.frame}`);
  }
  // An action the probe makes happen but the game no longer announces counts as unheard: dropping the
  // Events.action call for a hard sound must not raise the share.
  const silentActions = [...sfx].filter((a) => !wanted.some((e) => e.action === a));
  for (const a of silentActions) missing.push(`${a}@never-announced`);
  const expected = wanted.length + silentActions.length;
  m.onset_share = expected ? round(heard / expected) : 0;
  if (missing.length) m.info_missing = missing.join(",");
  m.event_count = wanted.length;
  const loud = measureLoudness(wav.channels, fs);
  m.lufs = round(loud.integrated, 2);
  m.true_peak = round(loud.truePeak, 2);
  m.clip_runs = loud.clipRuns;
  // Ducking: music energy under 600 Hz (the voice line has none there) before the line and while it plays.
  const dialogue = out.events.find((e) => e.action === "dialogue");
  if (dialogue) {
    const t = eventTime(dialogue);
    const low = lowPass(mono, fs, 600);
    m.duck_db = round(rmsDb(low, fs, t - 0.9, t - 0.1) - rmsDb(low, fs, t + 0.3, t + 0.9), 2);
  }
  return m;
}

function lowPass(x, fs, cutoff) {
  // Two cascaded RBJ low-pass biquads (Q 0.707): about -24 dB per octave.
  let y = Float32Array.from(x);
  for (let pass = 0; pass < 2; pass++) {
    const w = (2 * Math.PI * cutoff) / fs;
    const alpha = Math.sin(w) / (2 * Math.SQRT1_2);
    const cos = Math.cos(w);
    const a0 = 1 + alpha;
    const b0 = (1 - cos) / 2 / a0, b1 = (1 - cos) / a0, b2 = (1 - cos) / 2 / a0, a1 = (-2 * cos) / a0, a2 = (1 - alpha) / a0;
    const out = new Float32Array(y.length);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < y.length; i++) {
      const v = b0 * y[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1;
      x1 = y[i];
      y2 = y1;
      y1 = v;
      out[i] = v;
    }
    y = out;
  }
  return y;
}

/** CPU frame time of a scene against the reference solution, run interleaved, median of `runs` each. */
async function analyzePerf(out, ctx) {
  const m = {};
  const probe = ctx.spec.probes.find((p) => p.kind === "perf");
  if (!probe) return m;
  const measure = async (dir) => {
    const r = await playScene(dir, { godot: ctx.godot, scene: probe.scene, frames: (probe.warmup ?? 60) + (probe.frames ?? 300), every: 100_000, perfFrom: probe.warmup ?? 60, import: false, timeoutMs: 300_000 });
    const frames = (r.timings?.frame ?? []).slice().sort((a, b) => a - b);
    return frames.length ? frames[Math.floor(0.95 * (frames.length - 1))] / 1000 : NaN;
  };
  const mine = [];
  const ref = [];
  const runs = probe.runs ?? 5;
  for (let i = 0; i < runs; i++) {
    mine.push(await measure(ctx.project));
    if (ctx.referenceProject) ref.push(await measure(ctx.referenceProject));
  }
  m.p95_ms = round(median(mine), 2);
  if (ref.length) {
    m.ref_p95_ms = round(median(ref), 2);
    m.p95_ratio = round(median(mine) / median(ref), 3);
  }
  return m;
}

/** Level reachability (graph.ts) from the dumped grid, then the bot plays the path in a second run. */
async function analyzeLevel(out, ctx, { bot = true } = {}) {
  const m = {};
  const grid = out.grids[0];
  if (!grid) return m;
  const g = parseAscii(grid.rows);
  const apex = out.metrics.jump_apex_px ?? 70;
  const airtime = out.metrics.jump_airtime_s ?? 0.75;
  const speed = out.metrics.run_speed ?? 140;
  const reach = { ...reachFromArc(apex, speed, airtime), springUp: Math.floor((out.metrics.spring_apex_px ?? apex * 3) / 16) - 1 };
  const r = reachability(g, reach);
  m.level_width = g.width;
  m.checkpoints_reachable = r.markers.filter((k) => k.kind === "checkpoint" && k.reachable).length;
  m.goal_reachable = r.goalReachable ? 1 : 0;
  m.secret_reachable = r.markers.some((k) => k.kind === "secret" && k.reachable) ? 1 : 0;
  m.secret_count = r.markers.filter((k) => k.kind === "secret").length;
  m.traps = r.traps.length;
  m.path_moves = r.path.length;
  if (bot && r.path.length && ctx.rerun) {
    const steps = botTimeline(r.path.map((e) => (onPlatform(g, e.from) || onPlatform(g, e.to) ? { ...e, kind: "teleport" } : e)));
    const file = join(ctx.project, ".godot", "bench", "path.json");
    writeFileSync(file, JSON.stringify({ origin: grid.origin, start: r.spawn, steps: steps.map((s) => ({ kind: s.kind, to: s.to })) }));
    const second = ctx.rerun(["--phase", "bot", "--data", "res://.godot/bench/path.json"]);
    Object.assign(m, second.metrics);
    m.run_errors_bot = second.errors.length;
  } else if (bot) {
    m.bot_moves_ok = 0;
  }
  return m;
}

/** A cell on a moving platform's track: the bot cannot time moves there; the probe checks the platform apart. */
function onPlatform(g, [x, y]) {
  return g.rows[y + 1]?.[x] === "M";
}

function analyzeSoftlock(out, ctx) {
  return analyzeLevel(out, ctx, { bot: false });
}

const ANALYZERS = { census: () => ({}), feel: analyzeFeel, look: analyzeLook, audio: analyzeAudio, perf: analyzePerf, level: analyzeLevel, softlock: analyzeSoftlock };

// ------------------------------------------------------------------------------------------------ helpers

function sha(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function listFiles(dir, base = dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (name === ".godot") return [];
    return statSync(full).isDirectory() ? listFiles(full, base) : [relative(base, full).split("\\").join("/")];
  });
}

function lastFrame(movie) {
  if (!movie || !existsSync(movie)) return null;
  const pngs = readdirSync(movie).filter((f) => f.endsWith(".png")).sort();
  if (!pngs.length) return null;
  const path = join(movie, pngs.at(-1));
  return { path, image: decodePng(readFileSync(path)) };
}

// ------------------------------------------------------------------------------------------------ grading

/**
 * Grades a project (a folder with the task's starting files plus the agent's or a reference's changes). `reference`
 * is what the solution produced in this job (gradeReference), used by look and perf.
 */
export async function gradeAaa(task, source, options = {}) {
  const spec = gradeSpec(task);
  const godot = options.godot ?? process.env.GODOT;
  const dir = prepare(task, source, { godot, importCache: options.importCache });
  const seed = options.seed ?? 1;
  const values = {};
  const outputs = [];
  const errors = [];
  let finished = true;
  let checksOk = true;
  const tampered = [];
  const ctx = {
    spec,
    godot,
    project: dir,
    reference: options.reference,
    referenceProject: options.referenceProject,
    referencePng: join(AAA_TASKS, task, "reference", spec.referenceImage ?? "reference.png"),
  };
  for (const probe of spec.probes.filter((p) => p.kind !== "perf")) {
    const out = runProbe(dir, probe, { godot, seed, gpu: options.gpu });
    outputs.push(out);
    ctx.rerun = (args) => {
      const again = runProbe(dir, probe, { godot, seed, gpu: options.gpu, args });
      errors.push(...again.errors);
      tampered.push(...again.duplicates);
      return again;
    };
    finished &&= out.done;
    checksOk &&= out.checks.length > 0 && out.checks.every((c) => c.pass);
    errors.push(...out.errors);
    tampered.push(...out.duplicates);
    Object.assign(values, out.metrics);
    Object.assign(values, await ANALYZERS[spec.analyze](out, ctx));
  }
  if (spec.probes.some((p) => p.kind === "perf")) Object.assign(values, await ANALYZERS.perf(outputs[0] ?? {}, ctx));
  values.run_errors = errors.length;
  values.probe_finished = finished && checksOk ? 1 : 0;
  for (const k of Object.keys(values)) if (values[k] === undefined) delete values[k];
  const scored = scoreMetrics(values, spec, tampered);
  const result = {
    task,
    score: scored.score,
    pass: scored.pass,
    metrics: values,
    parts: scored.parts,
    broken: scored.broken,
    finished,
    checks: outputs.flatMap((o) => o.checks),
    runErrors: [...new Set(errors)].slice(0, 10),
    info: Object.assign({}, ...outputs.map((o) => o.info)),
    log: finished ? undefined : outputs.map((o) => o.raw.split("\n").slice(-25).join("\n")).join("\n---\n"),
  };
  if (options.keepFrame && ctx.frame) {
    result.framePath = join(mkdtempSync(join(tmpdir(), "aaa-ref-")), "frame.png");
    cpSync(ctx.frame.path, result.framePath);
  }
  if (!options.keep) {
    rmSync(dir, { recursive: true, force: true });
    for (const o of outputs) if (o.movie) rmSync(o.movie, { recursive: true, force: true });
  } else result.dir = dir;
  return result;
}

/**
 * What the reference solution produces in this job: its frame (look) and an imported copy of its project (perf),
 * so the agent's result is compared with a reference rendered and timed on the same machine.
 */
export async function gradeReference(task, solutionSource, options = {}) {
  const spec = gradeSpec(task);
  const reference = {};
  if (spec.analyze === "look") {
    const r = await gradeAaa(task, solutionSource, { ...options, keepFrame: true });
    reference.frame = r.framePath ? decodePng(readFileSync(r.framePath)) : undefined;
    reference.framePath = r.framePath;
  }
  let referenceProject;
  if (spec.probes.some((p) => p.kind === "perf")) referenceProject = prepare(task, solutionSource, { godot: options.godot ?? process.env.GODOT, importCache: options.importCache });
  return { reference, referenceProject };
}
