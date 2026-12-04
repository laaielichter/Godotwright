/**
 * Game feel from trajectories: one sample per physics frame of an actor's position, velocity and floor contact.
 * Jump arc (apex height, time to apex, airtime, rise and fall gravity, apex hang), input-to-motion latency, coyote
 * and jump-buffer windows from a set of trials, and camera jerk. Pure TypeScript; 2D convention, y grows downward.
 */

export interface Sample {
  frame: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  onFloor: boolean;
}

export interface JumpArc {
  /** Frame the actor left the floor going up. */
  takeoff: number;
  /** Frame of the highest point. */
  apexFrame: number;
  /** Height from takeoff to apex, in units (pixels). */
  apex: number;
  /** Seconds from takeoff to apex. */
  timeToApex: number;
  /** Seconds from takeoff to landing (undefined when it never lands). */
  airtime?: number;
  /** Launch speed (upward, positive). */
  v0: number;
  /** Mean gravity while rising and while falling, units/s^2 (positive). */
  riseGravity: number;
  fallGravity: number;
  /** fallGravity / riseGravity. */
  gravityRatio: number;
  /** Frames around the apex with |vy| under 10% of the launch speed. */
  apexHang: number;
  /** Horizontal distance covered from takeoff to landing. */
  distance?: number;
}

/** Parses "frame x y vx vy floor" lines (floor 0/1), as the bench probes print them. */
export function parseSamples(lines: string[]): Sample[] {
  return lines
    .map((l) => l.trim().split(/\s+/).map(Number))
    .filter((p) => p.length >= 6 && p.every((v) => Number.isFinite(v)))
    .map(([frame, x, y, vx, vy, floor]) => ({ frame: frame!, x: x!, y: y!, vx: vx!, vy: vy!, onFloor: floor === 1 }));
}

/** The first jump in a trajectory; undefined when the actor never leaves the floor going up. */
export function jumpArc(traj: Sample[], hz = 60): JumpArc | undefined {
  let start = traj.findIndex((s, i) => i > 0 && traj[i - 1]!.onFloor && !s.onFloor && s.vy < 0);
  if (start < 0) start = traj.findIndex((s) => !s.onFloor && s.vy < 0);
  if (start < 0) return undefined;
  const ground = traj[start - 1] ?? traj[start]!;
  let apexIdx = start;
  for (let i = start; i < traj.length && !(i > start && traj[i]!.onFloor); i++) if (traj[i]!.y < traj[apexIdx]!.y) apexIdx = i;
  const land = traj.findIndex((s, i) => i > start && s.onFloor);
  const v0 = -traj[start]!.vy;
  const dt = 1 / hz;
  const slope = (a: number, b: number) => (b > a ? (traj[b]!.vy - traj[a]!.vy) / ((b - a) * dt) : 0);
  // Rise: from the first air frame to the last frame still going up; fall: from the apex until the frame before landing.
  let lastUp = start;
  while (lastUp + 1 < traj.length && traj[lastUp + 1]!.vy < 0 && !traj[lastUp + 1]!.onFloor) lastUp++;
  const fallEnd = land > 0 ? land - 1 : traj.length - 1;
  const riseGravity = slope(start, lastUp);
  const fallGravity = slope(Math.min(lastUp + 1, fallEnd), fallEnd);
  const hang = traj.slice(start, land > 0 ? land : undefined).filter((s) => Math.abs(s.vy) < 0.1 * v0).length;
  return {
    takeoff: traj[start]!.frame,
    apexFrame: traj[apexIdx]!.frame,
    apex: ground.y - traj[apexIdx]!.y,
    timeToApex: (traj[apexIdx]!.frame - ground.frame) * dt,
    ...(land > 0 ? { airtime: (traj[land]!.frame - ground.frame) * dt, distance: Math.abs(traj[land]!.x - ground.x) } : {}),
    v0,
    riseGravity,
    fallGravity,
    gravityRatio: riseGravity > 0 ? fallGravity / riseGravity : 0,
    apexHang: hang,
  };
}

/** Frames from an input press until the actor first moves on `axis` by more than `epsilon`; -1 when it never does. */
export function latencyFrames(traj: Sample[], pressFrame: number, axis: "x" | "y" = "x", epsilon = 0.01): number {
  const before = [...traj].reverse().find((s) => s.frame < pressFrame) ?? traj[0];
  if (!before) return -1;
  const moved = traj.find((s) => s.frame >= pressFrame && Math.abs(s[axis] - before[axis]) > epsilon);
  return moved ? moved.frame - pressFrame : -1;
}

/** True when the actor starts a jump (vy under -threshold, off the floor) within `within` frames from `from`. */
export function jumpTriggered(traj: Sample[], from: number, within = 4, threshold = 100): boolean {
  return traj.some((s) => s.frame >= from && s.frame <= from + within && s.vy < -threshold && !s.onFloor);
}

/**
 * A window in frames (coyote time, jump buffer) from trials at increasing offsets: the largest offset such that it
 * and every smaller offset tried worked. 0 offsets alone do not count as a window: the result is how many frames of
 * grace there are beyond the ideal moment, and -1 when even offset 0 failed.
 */
export function windowFrames(trials: { offset: number; triggered: boolean }[]): number {
  const sorted = [...trials].sort((a, b) => a.offset - b.offset);
  let best = -1;
  for (const t of sorted) {
    if (!t.triggered) break;
    best = t.offset;
  }
  return best;
}

/** 95th percentile of the magnitude of the third derivative (jerk) of 2D positions sampled at `hz`. */
export function cameraJerk(points: { x: number; y: number }[], hz = 60): number {
  if (points.length < 4) return 0;
  const jerks: number[] = [];
  for (let i = 3; i < points.length; i++) {
    const d = (k: "x" | "y") => (points[i]![k] - 3 * points[i - 1]![k] + 3 * points[i - 2]![k] - points[i - 3]![k]) * hz ** 3;
    jerks.push(Math.hypot(d("x"), d("y")));
  }
  jerks.sort((a, b) => a - b);
  return jerks[Math.floor(0.95 * (jerks.length - 1))]!;
}
