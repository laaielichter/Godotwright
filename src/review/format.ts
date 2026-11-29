import { plural, type Detail } from "../scan/format.js";
import type { ReviewReport } from "./review.js";
import { RULES, type Finding } from "./rules.js";

const BRIEF_FINDINGS = 25;

export function formatFinding(f: Finding): string {
  const where = `${f.file}${f.line ? `:${f.line}` : ""}`;
  return `${where}: ${f.severity} [${f.rule}] ${f.message}`;
}

/** The project, the scores and the typing line: everything above the findings. */
export function formatReviewSummary(report: ReviewReport): string {
  const out: string[] = [];
  out.push(`AAA review: ${report.project} (Godot ${report.godot}, ${plural(report.scripts, "script")}, ${plural(report.scenes, "scene")})`);
  if (report.upgrade?.from) out.push(`upgrade: Godot ${report.upgrade.from} -> ${report.upgrade.target} (changes in between are reported)`);
  out.push(`overall: ${report.overall}/100`);
  for (const c of report.categories) {
    const counts = [c.errors && plural(c.errors, "error"), c.warnings && plural(c.warnings, "warning"), c.infos && plural(c.infos, "info")].filter(Boolean).join(", ");
    out.push(`  ${c.category.padEnd(12)} ${String(c.score).padStart(3)}  ${counts || "no findings"}`);
  }
  out.push(`  static typing: ${report.typing.percent}% (${report.typing.typed}/${report.typing.total} declarations)`);
  return `${out.join("\n")}\n`;
}

/** `infos`: list infos in brief output too (the findings were narrowed to a rule or to infos by name). */
export function formatReview(report: ReviewReport, detail: Detail = "brief", options: { infos?: boolean } = {}): string {
  const out: string[] = [formatReviewSummary(report).trimEnd()];

  const shown = detail === "full" ? report.findings : report.findings.filter((f) => options.infos || f.severity !== "info").slice(0, BRIEF_FINDINGS);
  const hidden = report.findings.length - shown.length;
  out.push("");
  out.push(`findings (${report.findings.length}):`);
  for (const f of shown) {
    out.push(`  ${formatFinding(f)}`);
    if (detail === "full") out.push(`    fix: ${RULES[f.rule]?.fix ?? ""}`);
  }
  if (hidden > 0) out.push(`  +${hidden} more (infos and the rest: use --detail full)`);
  if (report.learning?.hidden) out.push(`  ${report.learning.hidden} ${report.learning.hidden === 1 ? "finding" : "findings"} hidden because they were marked as wrong (godotwright learn reset undoes this)`);
  if (report.learning?.downgraded.length) out.push(`  learned: ${report.learning.downgraded.join(", ")} reported as warnings, because Godot did not confirm them`);
  if (report.learning?.softened?.length) out.push(`  learned: ${report.learning.softened.join(", ")} reported one level lower, because they were marked as false alarms far more often than right`);
  out.push(...formatControls(report).map((line) => `  ${line}`));
  return `${out.join("\n")}\n`;
}

/**
 * What the project decided on purpose, so it is never silent: how many findings godotwright-ignore comments and rules
 * turned off in godotwright.json left out (of the whole project), and the rules godotwright.json gives another level.
 */
export function formatControls(report: Pick<ReviewReport, "ignored" | "ruleLevels">): string[] {
  const out: string[] = [];
  const ignored = report.ignored;
  if (ignored) {
    const parts: string[] = [];
    if (ignored.comments || !ignored.off.length) parts.push(`${plural(ignored.comments, "finding")} by godotwright-ignore comments`);
    if (ignored.off.length) parts.push(`${plural(ignored.config, "finding")} of ${plural(ignored.off.length, "rule")} turned off in godotwright.json (${ignored.off.join(", ")})`);
    out.push(`ignored on purpose (not in the findings or the scores): ${parts.join(", ")}`);
  }
  const levels = Object.entries(report.ruleLevels ?? {});
  if (levels.length) out.push(`level set in godotwright.json: ${levels.map(([rule, level]) => `${rule} ${level}`).join(", ")}`);
  return out;
}
