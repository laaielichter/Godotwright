import type { Vec3 } from "./geometry.js";
import type { WorldFinding } from "./audit.js";

/**
 * Where the navigation mesh does not let an agent go: parts that no path leads to, agents that stand off it. The probe
 * joins the polygons that share an edge into islands and asks Godot's own path search whether it gets from the island
 * the player starts on to each other one, so links, edge connections and the regions' settings count as they do in play.
 */
export interface NavIsland {
  /** In square metres. */
  area: number;
  /** The middle of its largest polygon. */
  at: Vec3;
  /** Godot finds a path from the start to it, and back. */
  reached: boolean;
  back: boolean;
  /** The region it is in. */
  region: string;
}

export interface NavThing {
  path: string;
  /** `agent`: what a NavigationAgent3D moves. `area`: an Area3D, so a goal, a pickup or a trigger. */
  kind: "agent" | "area";
  at: Vec3;
  /** Index of the island under it. */
  island: number;
  /** How far it is from the navigation mesh, sideways and up (negative: below it). */
  aside: number;
  above: number;
}

export interface NavFacts {
  regions: number;
  polygons: number;
  islands: NavIsland[];
  /** The island the search starts on: under the player, else the largest. */
  start: number;
  /** The player's node path, when it was found on the navigation mesh. */
  player?: string;
  things: NavThing[];
}

/** Smaller parts than this are crumbs of baking (a window sill, the top of a crate). */
const CRUMB = 4;
const AIRBORNE = /bird|drone|plane|heli|fly|bat(?!t)|ghost|cloud/i;
const metres = (n: number): string => (n >= 10 ? `${Math.round(n)} m` : `${n.toFixed(1)} m`);

export function auditNavigation(nav: NavFacts, ignored: (path: string) => boolean = () => false, solid: (at: Vec3) => boolean = () => false): WorldFinding[] {
  const out: WorldFinding[] = [];
  const from = nav.player ? `from ${nav.player}` : "from the largest part of the navigation mesh";
  const seen = new Set<number>();
  for (const thing of nav.things) {
    if (ignored(thing.path)) continue;
    const agent = thing.kind === "agent";
    if (thing.aside > 1 || thing.above < -1) {
      if (agent && !AIRBORNE.test(thing.path)) {
        const far = thing.aside > 1 ? `${metres(thing.aside)} beside` : `${metres(-thing.above)} under`;
        out.push({ rule: "world/navigation", severity: "warning", node: thing.path, message: `${thing.path} starts ${far} the navigation mesh, so its NavigationAgent3D gets no useful path`, at: thing.at, count: 1 });
      }
      continue;
    }
    const island = nav.islands[thing.island];
    // Well above the mesh it hangs or flies: which part is under it says nothing.
    if (!island || thing.above > 2.5) continue;
    if (!island.reached || (agent && !island.back)) {
      seen.add(thing.island);
      const way = island.reached ? "can be reached, but has no way back: a one-way link leads there" : `cannot be reached ${from}`;
      out.push({
        rule: "world/navigation",
        severity: agent ? "warning" : "info",
        node: thing.path,
        message: `${thing.path} stands on a part of the navigation mesh (${Math.round(island.area)} m2) that ${way}${agent ? "" : "; a player who jumps or climbs may still get there"}`,
        at: thing.at,
        count: 1,
      });
    }
  }
  // Baking also makes a floor inside a closed box, where nobody ever is.
  const lost = nav.islands.map((island, i) => ({ island, i })).filter(({ island, i }) => !island.reached && island.area >= CRUMB && !seen.has(i) && !ignored(island.region) && !solid(island.at));
  lost.sort((a, b) => b.island.area - a.island.area);
  const [first, ...more] = lost;
  if (first) {
    out.push({
      rule: "world/navigation",
      severity: "info",
      node: first.island.region,
      message: `${Math.round(first.island.area)} m2 of the navigation mesh of ${first.island.region} cannot be reached ${from}${more.length ? ` (the largest of ${lost.length} such parts, ${Math.round(lost.reduce((a, l) => a + l.island.area, 0))} m2 together)` : ""}`,
      at: first.island.at,
      count: 1,
    });
  }
  return out;
}
