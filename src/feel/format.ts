import { formatDiagnostic } from "../check/log.js";
import type { FeelReport } from "./feel.js";
import { METRICS, rangeText } from "./targets.js";

/** The feel report as text: one line per metric with its target and verdict, then what to change. */
export function formatFeel(r: FeelReport): string {
  const acts = [r.actions.left, r.actions.right, r.actions.jump, r.actions.hit].filter(Boolean).join("/");
  const out = [`feel ${r.actor} (${r.type}, ${r.physicsHz} Hz physics, genre ${r.genre}; actions ${acts})`];
  if (r.metrics.length) {
    const rows = r.metrics.map((m) => [m.name, `${m.value}${m.unit && m.unit !== "x" ? ` ${m.unit}` : m.unit === "x" ? "x" : ""}`, rangeText(m.target), m.gates ? m.verdict : "info (never fails)", METRICS[m.name]?.label ?? ""]);
    const w = [0, 1, 2, 3].map((i) => Math.max(...rows.map((row) => row[i]!.length), ["metric", "value", "target", "verdict"][i]!.length));
    const line = (cells: string[]) => cells.map((c, i) => (i < 4 ? c.padEnd(w[i]!) : c)).join("  ").trimEnd();
    out.push(line(["metric", "value", "target", "verdict", ""]), ...rows.map(line));
  } else out.push("nothing measured");
  if (r.arcs.full) {
    const a = r.arcs.full;
    out.push(`jump: launch ${round(a.v0)} u/s, rise gravity ${round(a.riseGravity)}, fall gravity ${round(a.fallGravity)}${a.distance !== undefined ? `, ${round(a.distance)} u across standing still` : ""}`);
  }
  for (const u of r.unmeasured) out.push(`not measured (${u.probe}): ${u.why}`);
  for (const d of r.diagnostics.slice(0, 10)) out.push(formatDiagnostic(d));
  if (r.hints.length) out.push("to change:", ...r.hints.map((h) => `  ${h}`));
  if (r.saved) out.push(r.saved.ok ? `saved ${r.saved.file} (godotwright ci runs it)` : `not saved: ${r.saved.message}`);
  if (r.curves) out.push(`curves: ${r.curves}`);
  const bad = r.metrics.filter((m) => m.gates && (m.verdict === "low" || m.verdict === "high")).length;
  out.push(bad ? `${bad} metric${bad === 1 ? "" : "s"} outside the target` : r.diagnostics.length ? "errors while the actor ran" : "every measured metric is on target");
  return `${out.join("\n")}\n`;
}

const round = (v: number) => Math.round(v * 10) / 10;
