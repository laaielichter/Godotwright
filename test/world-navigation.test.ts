import { describe, expect, it } from "vitest";
import { auditNavigation, type NavFacts, type NavIsland, type NavThing } from "../src/world/navigation.js";

const island = (more: Partial<NavIsland> = {}): NavIsland => ({ area: 100, at: [0, 0, 0], reached: true, back: true, region: "Nav", ...more });
const thing = (path: string, more: Partial<NavThing> = {}): NavThing => ({ path, kind: "agent", at: [1, 0, 1], island: 0, aside: 0, above: 0.9, ...more });
const nav = (islands: NavIsland[], things: NavThing[] = []): NavFacts => ({ regions: 1, polygons: 10, islands, start: 0, player: "Player", things });
const run = (facts: NavFacts, ...more: [((p: string) => boolean)?, ((at: [number, number, number]) => boolean)?]) => auditNavigation(facts, ...more).map((f) => `${f.severity} ${f.node}`);

describe("reach on the navigation mesh", () => {
  const lost = island({ reached: false, back: false, area: 30, region: "Roof" });

  it("warns for an agent out of reach, and only mentions a pickup there", () => {
    expect(run(nav([island(), lost], [thing("Guard"), thing("Locked", { island: 1 }), thing("Coin", { kind: "area", island: 1 })]))).toEqual(["warning Locked", "info Coin"]);
  });

  it("warns for an agent that can get in and not out, not for a pickup there", () => {
    const oneWay = island({ back: false });
    expect(run(nav([island(), oneWay], [thing("Stranded", { island: 1 }), thing("Coin", { kind: "area", island: 1 })]))).toEqual(["warning Stranded"]);
  });

  it("warns for an agent beside or under the mesh, not for one that flies or an area", () => {
    const off = [thing("Outside", { aside: 6 }), thing("Sunk", { above: -4 }), thing("Drone", { aside: 6 }), thing("Goal", { kind: "area", aside: 6 }), thing("High", { island: 1, above: 9 })];
    expect(run(nav([island(), lost], off))).toEqual(["warning Outside", "warning Sunk", "info Roof"]);
  });

  it("puts the empty parts out of reach in one line, without crumbs, solid insides and what is ignored", () => {
    const parts = [island(), lost, island({ reached: false, area: 50, region: "Hill" }), island({ reached: false, area: 1 }), island({ reached: false, area: 80, at: [9, 9, 9], region: "Box" }), island({ reached: false, area: 90, region: "Far" })];
    const found = auditNavigation(nav(parts), (p) => p === "Far", (at) => at[0] === 9);
    expect(found).toHaveLength(1);
    expect(found[0]!.message).toBe("50 m2 of the navigation mesh of Hill cannot be reached from Player (the largest of 2 such parts, 80 m2 together)");
  });
});
