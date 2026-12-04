import { existsSync, readFileSync } from "node:fs";
import { parseTimeline } from "../play/play.js";
import { projectRootOf } from "../scan/scan.js";
import { imageStats } from "../screenshot/diff.js";
import { decodePng } from "../screenshot/png.js";
import { inputDescriptor } from "../session/session.js";
import { liveCall, LiveError, type LiveCallOptions } from "./client.js";
import type { LiveGame } from "./discovery.js";

/**
 * godot_live: the game the user runs with F5, seen and driven through the live link. Ops: status, inspect (tree,
 * get, layout, ray, monitors, like godot_game), perf (frame times, GPU time and draw calls of the last seconds),
 * screenshot (the real frame, from the real GPU) and input (a godot_play timeline, then optionally a screenshot or perf).
 */

export type LiveOp = "status" | "inspect" | "perf" | "screenshot" | "input";
export type InspectWhat = "tree" | "get" | "layout" | "ray" | "monitors";

export interface LiveOptions extends LiveCallOptions {
  op: LiveOp;
  what?: InspectWhat;
  root?: string;
  depth?: number;
  limit?: number;
  watch?: string[];
  from?: string;
  to?: string;
  /** perf: seconds of frames (default 5); wait: measure the next seconds instead of the last. */
  seconds?: number;
  wait?: boolean;
  /** perf: the frame budget in ms (default 16.7). */
  budgetMs?: number;
  /** screenshot: scale 0.1-1. */
  scale?: number;
  /** input: the timeline, frames counted from the next frame. */
  input?: string;
  then?: "screenshot" | "perf";
}

export interface MsStats {
  p50: number;
  p95: number;
  p99: number;
  max: number;
  mean: number;
}

export function msStats(values: number[]): MsStats {
  if (!values.length) return { p50: 0, p95: 0, p99: 0, max: 0, mean: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1)))]!;
  const r = (v: number) => Math.round(v * 100) / 100;
  return { p50: r(at(0.5)), p95: r(at(0.95)), p99: r(at(0.99)), max: r(sorted.at(-1)!), mean: r(values.reduce((a, b) => a + b, 0) / values.length) };
}

export interface LivePerf {
  frames: number;
  frame: MsStats;
  process: MsStats;
  physics: MsStats;
  gpu: MsStats;
  renderCpu: MsStats;
  drawCalls: MsStats;
  budgetMs: number;
  overBudget: number;
  /** Frames over twice the median, worst first: their number, time, and what else was high then. */
  spikes: { frame: number; ms: number; cause: string }[];
  monitors: Record<string, unknown>;
}

/** Frame statistics from the samples of the game's ring buffer. */
export function livePerf(result: Record<string, unknown>, budgetMs = 1000 / 60): LivePerf {
  const s = (result["samples"] ?? {}) as Record<string, number[]>;
  const series = (k: string) => (s[k] ?? []).map(Number);
  const frame = series("frame_ms");
  const process = series("process_ms");
  const physics = series("physics_ms");
  const gpu = series("gpu_ms");
  const numbers = series("frame");
  const median = msStats(frame).p50;
  const spikes = frame
    .map((ms, i) => ({ i, ms }))
    .filter((x) => median > 0 && x.ms > 2 * median && x.ms > budgetMs)
    .sort((a, b) => b.ms - a.ms)
    .slice(0, 5)
    .map(({ i, ms }) => {
      const parts = [["process", process[i] ?? 0], ["physics", physics[i] ?? 0], ["gpu", gpu[i] ?? 0]] as const;
      const top = [...parts].sort((a, b) => b[1] - a[1])[0]!;
      return { frame: numbers[i] ?? i, ms: Math.round(ms * 100) / 100, cause: top[1] > 0.5 * ms ? `${top[0]} ${Math.round(top[1] * 10) / 10} ms` : "not in process, physics or GPU time (loading, a stall, or the OS)" };
    });
  return {
    frames: frame.length,
    frame: msStats(frame),
    process: msStats(process),
    physics: msStats(physics),
    gpu: msStats(gpu),
    renderCpu: msStats(series("render_cpu_ms")),
    drawCalls: msStats(series("draw_calls")),
    budgetMs: Math.round(budgetMs * 100) / 100,
    overBudget: frame.filter((ms) => ms > budgetMs).length,
    spikes,
    monitors: (result["monitors"] ?? {}) as Record<string, unknown>,
  };
}

export interface LiveResult {
  op: LiveOp;
  game: LiveGame;
  result: Record<string, unknown>;
  perf?: LivePerf;
  screenshot?: { file: string; width: number; height: number; blank?: string };
}

export async function live(path: string, options: LiveOptions): Promise<LiveResult> {
  const root = projectRootOf(path);
  const call = (op: string, args: Record<string, unknown>, timeoutMs?: number) => liveCall(root, op, args, { ...options, ...(timeoutMs ? { timeoutMs } : {}) });
  const shot = async () => {
    const { result } = await call("screenshot", { ...(options.scale ? { scale: options.scale } : {}) }, 30_000);
    const r = result as { file: string; width: number; height: number };
    let blank: string | undefined;
    try {
      if (existsSync(r.file)) blank = imageStats(decodePng(readFileSync(r.file))).blank;
    } catch {
      // Not a PNG this reader can check.
    }
    return { file: r.file, width: r.width, height: r.height, ...(blank ? { blank } : {}) };
  };
  const perf = async () => {
    const seconds = options.seconds ?? 5;
    const { result, game } = await call("perf", { seconds, wait: options.wait === true }, (seconds + 15) * 1000);
    return { perf: livePerf(result as Record<string, unknown>, options.budgetMs), game, result: result as Record<string, unknown> };
  };
  switch (options.op) {
    case "status": {
      const { result, game } = await call("status", {});
      return { op: "status", game, result: result as Record<string, unknown> };
    }
    case "inspect": {
      const what = options.what ?? "tree";
      const args: Record<string, unknown> =
        what === "tree" ? { root: options.root ?? ".", depth: options.depth ?? 3, limit: options.limit ?? 80 } : what === "get" ? { watch: options.watch ?? [] } : what === "layout" ? { root: options.root ?? ".", limit: options.limit ?? 60 } : what === "ray" ? { from: options.from ?? "", to: options.to ?? "" } : {};
      if (what === "get" && !options.watch?.length) throw new LiveError("op_failed", 'inspect get needs watch, e.g. ["Player.position"]');
      const { result, game } = await call(what, args);
      return { op: "inspect", game, result: { ...(result as Record<string, unknown>), what } };
    }
    case "perf": {
      const { perf: p, game, result } = await perf();
      return { op: "perf", game, result, perf: p };
    }
    case "screenshot": {
      const s = await shot();
      const { game } = await call("status", {});
      return { op: "screenshot", game, result: {}, screenshot: s };
    }
    case "input": {
      if (!options.input) throw new LiveError("op_failed", 'input needs a timeline, e.g. "0 press jump; 10 release jump"');
      const events = parseTimeline(options.input).map((s) => ({ frame: s.frame, down: s.down, ...inputDescriptor(s.input) }));
      const last = Math.max(0, ...events.map((e) => e.frame));
      const { result, game } = await call("input", { events, wait: true }, 15_000 + last * 100);
      const out: LiveResult = { op: "input", game, result: result as Record<string, unknown> };
      if (options.then === "screenshot") out.screenshot = await shot();
      if (options.then === "perf") out.perf = (await perf()).perf;
      return out;
    }
  }
}

const r1 = (v: number) => Math.round(v * 10) / 10;

export function formatLive(r: LiveResult): string {
  const out: string[] = [];
  const g = r.game;
  const res = r.result;
  switch (r.op) {
    case "status":
      out.push(`live: ${String(res["scene"] || g.scene || "?")} in Godot ${String(res["godot"] ?? g.godot_version ?? "?")}, ${String(res["renderer"] ?? g.renderer)} on ${String(res["adapter"] ?? g.adapter ?? "?")}`);
      out.push(`  ${r1(Number(res["fps"] ?? 0))} fps, frame ${res["frame"]}, up ${r1(Number(res["uptime_s"] ?? 0))} s, window ${(res["window"] as number[] | undefined)?.join("x") ?? "?"}${res["paused"] ? ", paused" : ""}${res["frozen"] ? " (frozen by Godotwright)" : ""}; process ${g.pid}`);
      out.push("Next: godot_live inspect (tree, get, layout, monitors), perf, screenshot, input; godot_tune target live tries values.");
      break;
    case "inspect": {
      const what = String(res["what"]);
      if (what === "tree" || what === "layout") out.push(`${what} at frame ${res["frame"]}:`, ...((res["lines"] as string[]) ?? []));
      else if (what === "get") out.push(`frame ${res["frame"]}:`, ...Object.entries((res["values"] ?? {}) as Record<string, string>).map(([k, v]) => `  ${k} = ${v}`));
      else if (what === "ray") {
        const hit = (res["hit"] ?? {}) as Record<string, unknown>;
        out.push(hit["error"] ? `error: ${hit["error"]}` : hit["hit"] ? `hit ${hit["node"] || "a collider"} at ${hit["position"]}, normal ${hit["normal"]}` : "the ray hits nothing");
      } else out.push(`monitors at frame ${res["frame"]}:`, ...Object.entries((res["monitors"] ?? {}) as Record<string, unknown>).map(([k, v]) => `  ${k}: ${typeof v === "number" ? r1(v) : JSON.stringify(v)}`));
      break;
    }
    case "input":
      out.push(`input: ${res["events"]} events played, now at frame ${res["frame"]}`);
      break;
    default:
      break;
  }
  if (r.perf) {
    const p = r.perf;
    const s = (x: MsStats) => `p50 ${x.p50}, p95 ${x.p95}, p99 ${x.p99}, max ${x.max}`;
    out.push(`perf over ${p.frames} frames (budget ${p.budgetMs} ms, ${p.overBudget} over):`);
    out.push(`  frame ms: ${s(p.frame)}`, `  process ms: ${s(p.process)}`, `  physics ms: ${s(p.physics)}`, `  GPU ms: ${s(p.gpu)}`, `  render CPU ms: ${s(p.renderCpu)}`, `  draw calls: p50 ${p.drawCalls.p50}, max ${p.drawCalls.max}`);
    const m = p.monitors;
    if (Object.keys(m).length) out.push(`  now: ${r1(Number(m["fps"] ?? 0))} fps, ${Math.round(Number(m["nodes"] ?? 0))} nodes, ${Math.round(Number(m["orphan_nodes"] ?? 0))} orphans, video memory ${r1(Number(m["video_mem_mb"] ?? 0))} MB, texture memory ${r1(Number(m["texture_mem_mb"] ?? 0))} MB`);
    for (const sp of p.spikes) out.push(`  spike at frame ${sp.frame}: ${sp.ms} ms (${sp.cause})`);
    if (/llvmpipe|swiftshader|software/i.test(g.adapter ?? "")) out.push("  note: a software GPU; these times say little about a real one.");
  }
  if (r.screenshot) {
    out.push(`screenshot: ${r.screenshot.file} (${r.screenshot.width}x${r.screenshot.height}, from the game's own renderer ${g.renderer ?? ""})`);
    if (r.screenshot.blank) out.push(`  warning: the picture is blank: ${r.screenshot.blank}`);
  }
  return `${out.join("\n")}\n`;
}
