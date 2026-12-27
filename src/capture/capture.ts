import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findGodot, runGodot } from "../check/godot.js";
import { fitRunners } from "../check/runner-file.js";
import { parseGodotLog, type Diagnostic } from "../check/log.js";
import { IGNORE_WARNINGS } from "../check/script-warnings.js";
import { writeCommonScript } from "../common/scripts.js";
import { parseProjectSettings } from "../godot/project-settings.js";
import { resizeRgb } from "../look/metrics.js";
import { parseTimeline } from "../play/play.js";
import { fromResPath } from "../project/files.js";
import { resolveScenePath } from "../project/scene-path.js";
import { projectRootOf } from "../scan/scan.js";
import { diffImages } from "../screenshot/diff.js";
import { decodePng, encodePng, type RgbaImage } from "../screenshot/png.js";
import { screen } from "../screenshot/screenshot.js";
import { inputDescriptor } from "../session/session.js";
import { measureLoudness } from "../sound/loudness.js";
import { parseWav } from "../sound/wav.js";

/**
 * godot_capture: records a scene with Godot's Movie Maker (fixed frame rate, so frames and sound are the same on any
 * machine, software GL included), optionally with an input timeline, and turns it into what an agent can read: a
 * contact sheet, the frames where the picture jumps (a pop) or nothing moves, the loudness of the sound, and with
 * ffmpeg an mp4 with the sound in it.
 */

export class CaptureError extends Error {}

export interface CaptureOptions {
  godot?: string;
  scene?: string;
  /** Frames per second of the recording (1-60, default 30). */
  fps?: number;
  /** Length in seconds (0.1-30, default 3). */
  seconds?: number;
  /** An input timeline as godot_play takes it, in frames of the recording. */
  input?: string;
  width?: number;
  height?: number;
  /** Frames on the contact sheet (default 12, 0 for none). */
  sheet?: number;
  /** Make an mp4 with ffmpeg when it is installed (default true). */
  video?: boolean;
  renderer?: "compat" | "project";
  /** Percent of pixels that must change from one frame to the next to count as a pop (default 35). */
  popPercent?: number;
  timeoutMs?: number;
}

export interface CaptureReport {
  scene: string;
  dir: string;
  frames: number;
  fps: number;
  width: number;
  height: number;
  sheet?: string;
  wav?: string;
  audio?: { lufs: number; truePeak: number; silent: boolean; clipRuns: number };
  mp4?: string;
  /** The ffmpeg command, when ffmpeg is not installed. */
  command?: string;
  pops: { frame: number; changed: number }[];
  /** Nothing moves: no two frames differ by more than 0.1% of pixels. */
  still: boolean;
  /** Changed percent from each frame to the next. */
  motion: number[];
  diagnostics: Diagnostic[];
}

const MARK = "GODOTWRIGHT_CAPTURE";

export function captureScript(o: { scene: string; frames: number; events: Record<number, Record<string, unknown>[]> }): string {
  return `extends SceneTree
# Written by godotwright capture; removed after the run.
${IGNORE_WARNINGS}

const GameOps := preload("res://.godot/godotwright/game_ops.gd")
const FRAMES := ${o.frames}
const EVENTS := ${JSON.stringify(o.events)}

var _frame := 0
var _ops: GameOps


func _initialize() -> void:
	seed(1)
	node_added.connect(_fix_seed)
	var packed := load(${JSON.stringify(o.scene)}) as PackedScene
	var content: Node = packed.instantiate() if packed != null else null
	if content == null:
		printerr("${MARK}_FAILED could not load ${o.scene}")
		quit(1)
		return
	root.add_child(content)
	current_scene = content
	_ops = GameOps.new()
	_ops.scene = content
	_ops.tree = self
	process_frame.connect(_tick)


func _fix_seed(node: Node) -> void:
	if node is GPUParticles2D or node is GPUParticles3D or node is CPUParticles2D or node is CPUParticles3D:
		if not node.get("use_fixed_seed"):
			node.set("use_fixed_seed", true)
			node.set("seed", 1)


func _events(frame: int) -> void:
	for ev: Dictionary in EVENTS.get(str(frame), []):
		_ops.input(ev)


## process_frame comes before the nodes' _process, so input given here is seen in the frame Movie Maker writes as
## frame<_frame>.png: frame numbers of the timeline are the numbers of the files.
func _tick() -> void:
	_events(_frame)
	_frame += 1
	if _frame >= FRAMES:
		print("${MARK}_DONE ", _frame)
		quit()
`;
}

/** A grid of evenly spaced frames, each scaled to 320 pixels wide, four to a row. */
export function contactSheet(frames: RgbaImage[], count: number): RgbaImage | undefined {
  if (!frames.length || count <= 0) return undefined;
  const pick = Array.from({ length: Math.min(count, frames.length) }, (_, i) => frames[Math.round((i * (frames.length - 1)) / Math.max(1, Math.min(count, frames.length) - 1))]!);
  const w = 320;
  const h = Math.max(1, Math.round((w * frames[0]!.height) / frames[0]!.width));
  const cols = Math.min(4, pick.length);
  const rows = Math.ceil(pick.length / cols);
  const out: RgbaImage = { width: w * cols, height: h * rows, rgba: new Uint8Array(w * cols * h * rows * 4) };
  pick.forEach((img, k) => {
    const small = resizeRgb(img, w, h);
    const ox = (k % cols) * w;
    const oy = Math.floor(k / cols) * h;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const s = (y * w + x) * 3;
        const d = ((oy + y) * out.width + ox + x) * 4;
        out.rgba[d] = Math.round(small[s]!);
        out.rgba[d + 1] = Math.round(small[s + 1]!);
        out.rgba[d + 2] = Math.round(small[s + 2]!);
        out.rgba[d + 3] = 255;
      }
    }
  });
  return out;
}

/** Pops (a frame that differs from the one before by more than `popPercent` of pixels) and whether nothing moves. */
export function motionOf(frames: RgbaImage[], popPercent = 35): { motion: number[]; pops: { frame: number; changed: number }[]; still: boolean } {
  const motion: number[] = [];
  for (let i = 1; i < frames.length; i++) motion.push(diffImages(frames[i - 1]!, frames[i]!, { tolerance: 8 }).diff.percent);
  const pops = motion.map((changed, i) => ({ frame: i + 1, changed })).filter((m) => m.changed >= popPercent);
  return { motion, pops, still: motion.length > 0 && motion.every((m) => m <= 0.1) };
}

export function ffmpegCommand(dir: string, fps: number, wav: boolean): string[] {
  return ["-y", "-loglevel", "error", "-framerate", String(fps), "-i", join(dir, "frame%08d.png"), ...(wav ? ["-i", join(dir, "frame.wav"), "-c:a", "aac", "-shortest"] : []), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2", join(dir, "capture.mp4")];
}

const hasFfmpeg = () => spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0;

export async function capture(path: string, options: CaptureOptions = {}): Promise<CaptureReport> {
  const root = projectRootOf(path);
  const fps = Math.round(options.fps ?? 30);
  const seconds = options.seconds ?? 3;
  if (!(fps >= 1 && fps <= 60)) throw new CaptureError("fps is from 1 to 60");
  if (!(seconds >= 0.1 && seconds <= 30)) throw new CaptureError("seconds is from 0.1 to 30");
  const width = options.width ?? 640;
  const height = options.height ?? 360;
  if (!(width >= 64 && width <= 1920 && height >= 64 && height <= 1080)) throw new CaptureError("size must be from 64x64 to 1920x1080");
  const settings = parseProjectSettings(readFileSync(join(root, "project.godot"), "utf8"));
  const named = options.scene || settings.mainScene;
  if (!named) throw new CaptureError("no scene: pass scene (a res:// path), or set a main scene (application/run/main_scene)");
  const scene = resolveScenePath(root, named);
  if (!scene) throw new CaptureError(`${named}: no file in the project has this uid`);
  if (!existsSync(fromResPath(root, scene))) throw new CaptureError(`${scene} does not exist in the project`);
  const frames = Math.max(1, Math.round(fps * seconds));
  const events: Record<number, Record<string, unknown>[]> = {};
  try {
    for (const step of parseTimeline(options.input ?? "")) (events[step.frame] ??= []).push({ down: step.down, ...inputDescriptor(step.input) });
  } catch (error) {
    throw new CaptureError(error instanceof Error ? error.message : String(error));
  }
  const how = screen();
  if ("error" in how) throw new CaptureError(how.error);
  const work = join(root, ".godot", "godotwright");
  const dir = join(work, "capture");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const ops = join(work, "game_ops.gd");
  const script = join(work, "capture-run.gd");
  // A running session uses the same file: it stays when it was there before, written fresh either way.
  const madeOps = writeCommonScript(ops, "game_ops.gd");
  writeFileSync(script, captureScript({ scene, frames, events }));
  const bin = findGodot(options.godot);
  const timeoutMs = options.timeoutMs ?? 10 * 60_000;
  let result;
  try {
    await fitRunners(bin, ops, script);
    await runGodot(bin, ["--headless", "--path", root, "--import"], { cwd: root, timeoutMs });
    const renderer = (options.renderer ?? "compat") === "compat" ? ["--rendering-driver", "opengl3", "--rendering-method", "gl_compatibility"] : [];
    const godotArgs = ["--path", root, ...renderer, "--resolution", `${width}x${height}`, "--write-movie", join(dir, "frame.png"), "--fixed-fps", String(fps), "-s", "res://.godot/godotwright/capture-run.gd"];
    result = how.command ? await runGodot(how.command, [...how.prefix, bin, ...godotArgs], { cwd: root, timeoutMs }) : await runGodot(bin, godotArgs, { cwd: root, timeoutMs });
  } finally {
    rmSync(script, { force: true });
    if (madeOps) rmSync(ops, { force: true });
  }
  const diagnostics = parseGodotLog(result.stderr, "capture").filter((d) => d.severity === "error" && !/V-Sync|ALSA|audio/i.test(d.message));
  const files = readdirSync(dir).filter((f) => /^frame\d{8}\.png$/.test(f)).sort();
  if (!files.length) {
    const why = result.stderr.includes(`${MARK}_FAILED`) ? `Godot could not load ${scene}` : `Godot wrote no frames (exit code ${result.code}${result.timedOut ? ", timed out" : ""})`;
    throw new CaptureError(`${why}${diagnostics.length ? `: ${diagnostics.slice(0, 3).map((d) => d.message).join("; ")}` : ""}`);
  }
  const images = files.map((f) => decodePng(readFileSync(join(dir, f))));
  const { motion, pops, still } = motionOf(images, options.popPercent);
  const report: CaptureReport = { scene, dir, frames: files.length, fps, width: images[0]!.width, height: images[0]!.height, pops, still, motion, diagnostics };
  const sheet = contactSheet(images, options.sheet ?? 12);
  if (sheet) {
    report.sheet = join(dir, "sheet.png");
    writeFileSync(report.sheet, encodePng(sheet.width, sheet.height, sheet.rgba, 4));
  }
  const wav = join(dir, "frame.wav");
  if (existsSync(wav)) {
    report.wav = wav;
    try {
      const w = parseWav(readFileSync(wav));
      const l = measureLoudness(w.channels, w.sampleRate);
      const r1 = (v: number) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : v);
      report.audio = { lufs: r1(l.integrated), truePeak: r1(l.truePeak), silent: !(l.samplePeak > -60), clipRuns: l.clipRuns };
    } catch {
      // A WAV this reader cannot read: the file is still there.
    }
  }
  const args = ffmpegCommand(dir, fps, report.wav !== undefined);
  if (options.video !== false) {
    if (hasFfmpeg()) {
      const run = spawnSync("ffmpeg", args, { encoding: "utf8", timeout: timeoutMs });
      if (run.status === 0 && existsSync(join(dir, "capture.mp4"))) report.mp4 = join(dir, "capture.mp4");
      else report.command = `ffmpeg ${args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(" ")}  (failed: ${(run.stderr ?? "").trim().split("\n")[0] ?? run.status})`;
    } else report.command = `ffmpeg ${args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(" ")}`;
  }
  return report;
}

export function formatCapture(r: CaptureReport): string {
  const out = [`captured ${r.scene}: ${r.frames} frames at ${r.fps} fps (${r.width}x${r.height}) in ${r.dir}`];
  if (r.sheet) out.push(`contact sheet: ${r.sheet}`);
  out.push(r.still ? "nothing moves: no two frames differ by more than 0.1% of pixels" : `motion: ${r.motion.length ? `${Math.max(...r.motion)}% of pixels at most from one frame to the next` : "one frame"}`);
  for (const p of r.pops.slice(0, 10)) out.push(`  pop at frame ${p.frame} (frame${String(p.frame).padStart(8, "0")}.png): ${p.changed}% of pixels changed from the frame before`);
  if (r.pops.length > 10) out.push(`  +${r.pops.length - 10} more pops`);
  if (r.audio) out.push(r.audio.silent ? `sound: silent (${r.wav})` : `sound: ${r.audio.lufs} LUFS, true peak ${r.audio.truePeak} dBTP${r.audio.clipRuns ? `, ${r.audio.clipRuns} clipped runs` : ""} (${r.wav})`);
  else if (!r.wav) out.push("sound: no WAV was written");
  if (r.mp4) out.push(`video: ${r.mp4}`);
  else if (r.command) out.push(`video: ffmpeg is not installed or failed; to make one: ${r.command}`);
  for (const d of r.diagnostics.slice(0, 8)) out.push(`  game error: ${d.file ? `${d.file}${d.line ? `:${d.line}` : ""}  ` : ""}${d.message}`);
  out.push("Next: look at the contact sheet; a pop is a cut, a teleport or a flash, still means the scene does not animate.");
  return `${out.join("\n")}\n`;
}
