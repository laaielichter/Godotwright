import { describe, expect, it } from "vitest";
import { cameraJerk, jumpArc, jumpTriggered, latencyFrames, parseSamples, windowFrames, type Sample } from "../src/feel/analyze.js";

/** A jump integrated the way Godot does it (velocity first, then position), at 60 Hz. */
function jump(v0: number, rise: number, fall: number, hz = 60, pressAt = 10): Sample[] {
  const dt = 1 / hz;
  const out: Sample[] = [];
  let y = 0, vy = 0, air = false, frame = 0;
  for (; frame < pressAt; frame++) out.push({ frame, x: 0, y, vx: 0, vy: 0, onFloor: true });
  vy = -v0;
  air = true;
  for (; frame < 400 && air; frame++) {
    y += vy * dt;
    if (y >= 0 && frame > pressAt) {
      y = 0;
      vy = 0;
      air = false;
      out.push({ frame, x: frame * 2, y, vx: 120, vy, onFloor: true });
      break;
    }
    out.push({ frame, x: frame * 2, y, vx: 120, vy, onFloor: false });
    vy += (vy < 0 ? rise : fall) * dt;
  }
  for (let i = 1; i < 10; i++) out.push({ frame: frame + i, x: 0, y: 0, vx: 0, vy: 0, onFloor: true });
  return out;
}

describe("feel analysis", () => {
  it("measures an analytic parabola: apex v0^2/2g, time v0/g, gravity ratio", () => {
    const v0 = 290.9, g = 881.5;
    const arc = jumpArc(jump(v0, g, g * 1.9))!;
    expect(arc).toBeDefined();
    // Velocity is applied before gravity on the jump frame, as in Godot: up to v0 * dt more than the analytic apex.
    expect(arc.apex).toBeGreaterThan((v0 * v0) / (2 * g));
    expect(arc.apex).toBeLessThan((v0 * v0) / (2 * g) + v0 / 60);
    expect(arc.timeToApex).toBeCloseTo(v0 / g, 1);
    expect(arc.riseGravity).toBeCloseTo(g, -1);
    expect(arc.gravityRatio).toBeCloseTo(1.9, 1);
    expect(arc.airtime).toBeGreaterThan(arc.timeToApex);
    expect(arc.v0).toBeCloseTo(v0, 3);
    expect(arc.apexHang).toBeGreaterThan(0);
  });

  it("gives a symmetric jump a ratio of 1", () => {
    expect(jumpArc(jump(400, 980, 980))!.gravityRatio).toBeCloseTo(1, 1);
  });

  it("finds latency, triggered jumps and windows", () => {
    const t: Sample[] = Array.from({ length: 20 }, (_, i) => ({ frame: i, x: i >= 7 ? (i - 6) * 2 : 0, y: 0, vx: 0, vy: 0, onFloor: true }));
    expect(latencyFrames(t, 5)).toBe(2);
    expect(latencyFrames(t.map((s) => ({ ...s, x: 0 })), 5)).toBe(-1);
    const j = jump(300, 900, 900, 60, 10);
    expect(jumpTriggered(j, 9, 2)).toBe(true);
    expect(jumpTriggered(j, 30, 2)).toBe(false);
    expect(windowFrames([0, 1, 2, 3, 4, 5, 6, 7, 8].map((offset) => ({ offset, triggered: offset <= 6 })))).toBe(6);
    expect(windowFrames([{ offset: 0, triggered: false }])).toBe(-1);
    expect(windowFrames([{ offset: 0, triggered: true }, { offset: 1, triggered: false }, { offset: 2, triggered: true }])).toBe(0);
  });

  it("parses probe lines and measures camera jerk", () => {
    expect(parseSamples(["1 2 3 4 5 1", "bad", "2 2 3 4 5 0"])).toEqual([
      { frame: 1, x: 2, y: 3, vx: 4, vy: 5, onFloor: true },
      { frame: 2, x: 2, y: 3, vx: 4, vy: 5, onFloor: false },
    ]);
    const smooth = Array.from({ length: 60 }, (_, i) => ({ x: i * 2, y: 0 }));
    expect(cameraJerk(smooth)).toBeCloseTo(0, 6);
    const snappy = Array.from({ length: 60 }, (_, i) => ({ x: i % 10 === 0 ? 20 : 0, y: 0 }));
    expect(cameraJerk(snappy)).toBeGreaterThan(1e5);
  });
});
