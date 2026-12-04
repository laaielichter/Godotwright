import { describe, expect, it } from "vitest";
import { analyzeLevel, botTimeline, formatReach, moves, parseAscii, reachFromArc, standable } from "../src/playtest/graph.js";

const reach = { up: 3, across: 4 };

describe("level reachability", () => {
  it("reaches the goal over a gap the jump can cross", () => {
    const g = parseAscii(`
..........................
..........................
.P..........C.........G...
######...#######..########
######...#######..########`);
    const r = analyzeLevel(g, reach);
    expect(r.goalReachable).toBe(true);
    expect(r.markers.every((m) => m.reachable)).toBe(true);
    expect(r.traps).toEqual([]);
    expect(r.path.at(-1)!.to[1]).toBe(2);
    expect(botTimeline(r.path).some((s) => s.kind === "jump")).toBe(true);
  });

  it("does not reach the goal over a gap too wide", () => {
    const g = parseAscii(`
..........................
.P..................G.....
######..........##########`);
    const r = analyzeLevel(g, reach);
    expect(r.goalReachable).toBe(false);
    expect(r.path).toEqual([]);
    expect(formatReach(g, r)).toContain("+");
  });

  it("does not climb a wall higher than the jump, but a spring helps", () => {
    const wall = `
.........G
.........#
.........#
.........#
.........#
.P.......#
##########`;
    expect(analyzeLevel(parseAscii(wall), reach).goalReachable).toBe(false);
    expect(analyzeLevel(parseAscii(wall.replace(".P.......#\n", ".P.....B.#\n").replace("..........\n", "")), { ...reach, springUp: 9 }).goalReachable).toBe(true);
  });

  it("finds a pit that traps the player (a soft lock)", () => {
    const g = parseAscii(`
...........................
.P.................G.......
#######...#################
#######...#################
#######...#################
#######...#################
#######...#################
###########################`);
    const r = analyzeLevel(g, reach);
    expect(r.goalReachable).toBe(true);
    expect(r.traps.length).toBeGreaterThan(0);
    expect(r.traps.every(([, y]) => y === 6)).toBe(true);
  });

  it("knows one-way platforms, hazards, secrets and moving platforms", () => {
    const g = parseAscii(`
..S.......................
.====.........MMMM....G...
..........................
.P.....^^............#####
##########..##############`);
    expect(standable(g, 2, 0)).toBe(true);
    expect(standable(g, 8, 3)).toBe(false);
    const r = analyzeLevel(g, reach);
    expect(r.markers.find((m) => m.kind === "secret")!.reachable).toBe(true);
    expect(r.goalReachable).toBe(true);
    expect(moves(g, [1, 3], reach).some((e) => e.kind === "jump")).toBe(true);
  });

  it("turns a measured arc into cells", () => {
    expect(reachFromArc(70, 140, 0.75)).toEqual({ up: 4, across: 5 });
  });
});
