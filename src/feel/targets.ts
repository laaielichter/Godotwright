import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * What good feels like, per genre: ranges for the numbers godot_feel measures. They are common ranges from shipped
 * games, not laws; a project overrides them in `.godotwright/feel.json`:
 *
 *   { "genre": "precision-platformer", "tile": 16, "targets": { "coyote_frames": [5, 7], "apex_tiles": [2.85, 3.15] } }
 */

export const GENRES = ["precision-platformer", "platformer", "action", "fps", "topdown", "racing"] as const;
export type Genre = (typeof GENRES)[number];

/** [min, max]; either side may be null (no bound). */
export type Range = [number | null, number | null];

export interface MetricInfo {
  unit: string;
  /** What it means, for the report. */
  label: string;
  /** Deterministic under fixed-step physics: may fail a check (pacing and GPU numbers never do). */
  gates: boolean;
}

export const METRICS: Record<string, MetricInfo> = {
  latency_frames: { unit: "f", label: "move press to first motion", gates: true },
  accel_frames: { unit: "f", label: "to 90% of top speed", gates: true },
  stop_frames: { unit: "f", label: "release to under 10% speed", gates: true },
  turn_frames: { unit: "f", label: "reverse press to 90% speed the other way", gates: true },
  top_speed: { unit: "u/s", label: "run speed", gates: true },
  jump_latency_frames: { unit: "f", label: "jump press to leaving the floor", gates: true },
  apex: { unit: "u", label: "full jump height", gates: true },
  apex_tiles: { unit: "tiles", label: "full jump height in tiles", gates: true },
  time_to_apex: { unit: "s", label: "takeoff to apex", gates: true },
  airtime: { unit: "s", label: "takeoff to landing", gates: true },
  gravity_ratio: { unit: "x", label: "fall gravity / rise gravity", gates: true },
  apex_hang: { unit: "f", label: "frames near the apex under 10% of launch speed", gates: true },
  jump_cut_ratio: { unit: "x", label: "tap height / full height (variable jump)", gates: true },
  coyote_frames: { unit: "f", label: "jump still works this many frames after leaving a ledge", gates: true },
  buffer_frames: { unit: "f", label: "jump pressed this many frames before landing still happens", gates: true },
  camera_lag_frames: { unit: "f", label: "actor moves to camera moves", gates: true },
  camera_jerk: { unit: "u/s3", label: "camera jerk while running, p95", gates: true },
  hitstop_ms: { unit: "ms", label: "time slowed or paused after the hit input", gates: true },
  frame_ms_p50: { unit: "ms", label: "frame time p50 (display)", gates: false },
  frame_ms_p95: { unit: "ms", label: "frame time p95 (display)", gates: false },
  frame_jitter_ms: { unit: "ms", label: "frame time standard deviation (display)", gates: false },
  late_frames_pct: { unit: "%", label: "frames more than 2 ms from the median (display)", gates: false },
  doubled_frames: { unit: "", label: "frames that took 1.5x the median or more (display)", gates: false },
  gpu_ms_p95: { unit: "ms", label: "GPU time p95 (display)", gates: false },
};

const PLATFORMER: Record<string, Range> = {
  latency_frames: [null, 2],
  jump_latency_frames: [null, 2],
  accel_frames: [null, 12],
  stop_frames: [null, 12],
  turn_frames: [null, 15],
  time_to_apex: [0.25, 0.6],
  gravity_ratio: [1.2, 3],
  coyote_frames: [3, 10],
  buffer_frames: [3, 12],
  jump_cut_ratio: [null, 0.85],
  camera_lag_frames: [null, 15],
};

export const GENRE_TARGETS: Record<Genre, Record<string, Range>> = {
  "precision-platformer": {
    latency_frames: [null, 1],
    jump_latency_frames: [null, 1],
    accel_frames: [null, 6],
    stop_frames: [null, 6],
    turn_frames: [null, 8],
    time_to_apex: [0.3, 0.5],
    gravity_ratio: [1.5, 2.5],
    coyote_frames: [4, 8],
    buffer_frames: [4, 10],
    jump_cut_ratio: [null, 0.75],
    camera_lag_frames: [null, 10],
  },
  platformer: PLATFORMER,
  action: { latency_frames: [null, 2], jump_latency_frames: [null, 2], accel_frames: [null, 10], stop_frames: [null, 10], turn_frames: [null, 12], hitstop_ms: [50, 150] },
  fps: { latency_frames: [null, 1], jump_latency_frames: [null, 1], accel_frames: [null, 8], stop_frames: [null, 8] },
  topdown: { latency_frames: [null, 2], accel_frames: [null, 10], stop_frames: [null, 10], turn_frames: [null, 12] },
  racing: { latency_frames: [null, 3] },
};

export interface FeelConfig {
  genre?: Genre;
  /** Tile size in units: adds apex_tiles. */
  tile?: number;
  /** The actor scene (res://) or node path. */
  actor?: string;
  actions?: { left?: string; right?: string; jump?: string; hit?: string };
  targets: Record<string, Range>;
}

export class FeelConfigError extends Error {}

function range(name: string, v: unknown): Range {
  const ok = (x: unknown) => x === null || (typeof x === "number" && Number.isFinite(x));
  if (Array.isArray(v) && v.length === 2 && ok(v[0]) && ok(v[1])) return [v[0] as number | null, v[1] as number | null];
  if (v && typeof v === "object" && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    if ((o.min === undefined || ok(o.min)) && (o.max === undefined || ok(o.max))) return [(o.min as number | undefined) ?? null, (o.max as number | undefined) ?? null];
  }
  throw new FeelConfigError(`.godotwright/feel.json: target "${name}" must be [min, max] (null for no bound) or {"min": .., "max": ..}`);
}

/** Reads `.godotwright/feel.json`; an empty config when there is none. */
export function loadFeelConfig(root: string): FeelConfig {
  const file = join(root, ".godotwright", "feel.json");
  if (!existsSync(file)) return { targets: {} };
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new FeelConfigError(`.godotwright/feel.json is not valid JSON: ${(error as Error).message}`);
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) throw new FeelConfigError(".godotwright/feel.json must be a JSON object");
  const o = json as Record<string, unknown>;
  const out: FeelConfig = { targets: {} };
  if (o.genre !== undefined) {
    if (!GENRES.includes(o.genre as Genre)) throw new FeelConfigError(`.godotwright/feel.json: genre must be one of ${GENRES.join(", ")}`);
    out.genre = o.genre as Genre;
  }
  if (o.tile !== undefined) {
    if (typeof o.tile !== "number" || !(o.tile > 0)) throw new FeelConfigError(".godotwright/feel.json: tile must be a number above 0");
    out.tile = o.tile;
  }
  if (typeof o.actor === "string") out.actor = o.actor;
  if (o.actions && typeof o.actions === "object") {
    const a = o.actions as Record<string, unknown>;
    out.actions = {};
    for (const k of ["left", "right", "jump", "hit"] as const) if (typeof a[k] === "string") out.actions[k] = a[k] as string;
  }
  if (o.targets !== undefined) {
    if (!o.targets || typeof o.targets !== "object" || Array.isArray(o.targets)) throw new FeelConfigError(".godotwright/feel.json: targets must be an object");
    for (const [name, v] of Object.entries(o.targets as Record<string, unknown>)) {
      if (!Object.hasOwn(METRICS, name)) throw new FeelConfigError(`.godotwright/feel.json: unknown metric "${name}"; known: ${Object.keys(METRICS).join(", ")}`);
      out.targets[name] = range(name, v);
    }
  }
  return out;
}

/** The targets for a genre with the project's overrides on top. */
export function targetsFor(genre: Genre, overrides: Record<string, Range> = {}): Record<string, Range> {
  return { ...GENRE_TARGETS[genre], ...overrides };
}

export type Verdict = "ok" | "low" | "high" | "info";

export function verdictOf(value: number, target: Range | undefined): Verdict {
  if (!target) return "info";
  if (target[0] !== null && value < target[0]) return "low";
  if (target[1] !== null && value > target[1]) return "high";
  return "ok";
}

export function rangeText(r: Range | undefined): string {
  if (!r) return "";
  if (r[0] !== null && r[1] !== null) return `${r[0]}-${r[1]}`;
  if (r[1] !== null) return `<= ${r[1]}`;
  if (r[0] !== null) return `>= ${r[0]}`;
  return "";
}
