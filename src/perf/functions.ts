import { Scripts } from "../debug/breakpoints.js";
import type { FrameProfile } from "../debug/link.js";
import { DebugRun } from "../debug/run.js";
import type { PlayOptions } from "../play/play.js";

/**
 * Which GDScript function takes the time: Godot's own script profiler, read through its remote debugger (no editor).
 * The run is a second one with the same frames and input, because the profiler makes every call slower.
 */
export interface FunctionCost {
  /** `Enemy.find_target`. */
  name: string;
  file: string;
  line: number;
  /** Mean per frame in ms: in the function itself, and with what it calls. */
  selfMs: number;
  totalMs: number;
  /** Mean calls per frame. */
  calls: number;
  /** Part of all script time, 0 to 1. */
  share: number;
  worst: { ms: number; frame: number };
}

export interface FunctionReport {
  frames: number;
  /** Mean script time per frame in ms, with the profiler on. */
  scriptMs: number;
  functions: FunctionCost[];
  /** Per frame asked for: the function that took most of it. */
  slowest: { frame: number; name: string; ms: number }[];
}

const SIGNATURE = /^(res:\/\/.*?)::(\d+)::(.*)$/;
const ms = (seconds: number): number => Math.round(seconds * 1e6) / 1000;

/** Sums the frames of the profiler; pure. `frame` counts as the run does. */
export function sumProfiles(profiles: readonly { frame: number; profile: FrameProfile }[], slowFrames: readonly number[] = [], limit = 10): FunctionReport {
  const all = new Map<string, { self: number; total: number; calls: number; worst: { s: number; frame: number } }>();
  const slowest: FunctionReport["slowest"] = [];
  let script = 0;
  for (const { frame, profile } of profiles) {
    let top: { name: string; s: number } | undefined;
    for (const f of profile.functions) {
      const m = SIGNATURE.exec(f.signature);
      // Our runner is not the game, and its own time is not shown.
      if (!m || m[1]!.startsWith("res://.godot/")) continue;
      script += f.self;
      const sum = all.get(f.signature) ?? { self: 0, total: 0, calls: 0, worst: { s: 0, frame } };
      sum.self += f.self;
      sum.total += f.total;
      sum.calls += f.calls;
      if (f.self > sum.worst.s) sum.worst = { s: f.self, frame };
      all.set(f.signature, sum);
      if (!top || f.self > top.s) top = { name: m[3]!, s: f.self };
    }
    if (top && slowFrames.includes(frame)) slowest.push({ frame, name: top.name, ms: ms(top.s) });
  }
  const n = Math.max(1, profiles.length);
  const functions = [...all]
    .sort((a, b) => b[1].self - a[1].self)
    .slice(0, limit)
    .map(([signature, f]): FunctionCost => {
      const [, file, line, name] = SIGNATURE.exec(signature)!;
      return { name: name!, file: file!, line: Number(line), selfMs: ms(f.self / n), totalMs: ms(f.total / n), calls: Number((f.calls / n).toPrecision(2)), share: script ? f.self / script : 0, worst: { ms: ms(f.worst.s), frame: f.worst.frame } };
    });
  return { frames: profiles.length, scriptMs: ms(script / n), functions, slowest };
}

export async function profileFunctions(root: string, options: PlayOptions & { warmup: number; slowFrames?: readonly number[] }): Promise<FunctionReport> {
  const { warmup, slowFrames, ...play } = options;
  const run = await DebugRun.start(root, new Scripts(root), play, [], { profile: true });
  const kept: { frame: number; profile: FrameProfile }[] = [];
  let stopped = false;
  run.link.on("profile", (profile: FrameProfile) => {
    // The runner announces a frame at the end of the one before; a frame that stood still at an error has no time.
    const frame = (run.frame ?? 0) - 1;
    if (!stopped && frame >= warmup) kept.push({ frame, profile });
    stopped = false;
  });
  while (await run.next()) {
    stopped = true;
    run.link.go("continue");
  }
  await run.done;
  run.finished();
  return sumProfiles(kept, slowFrames);
}

export function formatFunctions(r: FunctionReport): string[] {
  if (!r.functions.length) return [r.frames ? "no script function took time: the cost is in the engine (physics, navigation, scene work) or on the GPU" : "the profiler sent no frames"];
  const out = [`script functions, ms per frame (${r.scriptMs} ms of script in ${r.frames} frames, measured with the profiler on, which slows calls down):`];
  for (const f of r.functions) {
    out.push(`  ${String(Math.round(f.share * 100)).padStart(3)}%  ${f.selfMs} own, ${f.totalMs} with calls, ${f.calls} call${f.calls === 1 ? "" : "s"}, worst ${f.worst.ms} on frame ${f.worst.frame}  ${f.name}  ${f.file}:${f.line}`);
  }
  return out;
}
