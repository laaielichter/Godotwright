import { formatDiagnostic } from "../check/log.js";
import type { PlaytestReport } from "./playtest.js";

const xy = (p: [number, number]) => `(${p[0]}, ${p[1]})`;

/** The playtest report as text: the verdict, each goal, what blocks the way, soft locks, the map and the recording. */
export function formatPlaytest(r: PlaytestReport): string {
  const out = [`playtest ${r.scene} (${r.dimension}${r.actor ? `, actor ${r.actor}` : ""}): ${r.verdict.toUpperCase()}${r.framesToGoal !== undefined ? ` in ${r.framesToGoal} frames` : ""}`];
  if (r.reach) out.push(`jump reach: ${r.reach.up} cells up, ${r.reach.across} across (${r.reach.source})${r.cell ? `; cell ${r.cell[0]}x${r.cell[1]}` : ""}`);
  for (const g of r.goals) out.push(`  ${g.reached ? "reached" : "MISSED "} ${g.goal}${g.frame !== undefined ? ` at frame ${g.frame}` : ""}${g.reason ? `: ${g.reason}` : ""}`);
  for (const u of r.unreachable) out.push(`unreachable: ${u.what} at ${xy(u.at)}${u.nearestReachable ? `; the nearest place the player can reach is ${xy(u.nearestReachable)}` : ""}`);
  for (const s of r.stuck) out.push(`stuck at ${xy(s.pos)} on frame ${s.frame} (waypoint ${s.waypoint}${s.kind ? `, a ${s.kind}` : ""})`);
  for (const s of r.softlocks) out.push(`soft lock: ${s.cells} cells from ${xy(s.from)} to ${xy(s.to)} (near ${xy(s.near)}): the player can get in but cannot reach the goal from there`);
  for (const s of r.resets) out.push(`reset on frame ${s.frame} to ${xy(s.to)} (a death or respawn)`);
  for (const n of r.notes) out.push(`note: ${n}`);
  for (const d of r.diagnostics.slice(0, 10)) out.push(formatDiagnostic(d));
  if (r.map) out.push("map (S start, G goal, # solid, = one-way, ^ hazard, + reachable, x trap):", r.map);
  if (r.recorded) out.push(`recorded${r.shrunk ? " (shrunk)" : ""}: ${r.recorded}`);
  if (r.saved) out.push(r.saved.ok ? `saved ${r.saved.file} (godotwright ci runs it)` : `not saved: ${r.saved.message}`);
  return `${out.join("\n")}\n`;
}
