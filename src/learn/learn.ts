import { createHash } from "node:crypto";
import { GodotApi } from "../api/api.js";
import type { CheckResult } from "../check/check.js";
import type { LearnedData } from "../collector/collector.js";
import type { ReviewReport } from "../review/review.js";
import type { Finding } from "../review/rules.js";
import { learningAllowed, readLearning, ruleStats, updateLearning, type LearningData } from "./store.js";
import { scrubTemplate, shareableQuery } from "./share.js";
import { messageTemplate, shareableTemplate } from "./template.js";
import { withoutSubResource } from "../project/files.js";

/**
 * Rules whose errors real Godot always reports when it loads a script, so a
 * Godot run can confirm or contradict them.
 */
export const GODOT_CHECKED_RULES = new Set([
  "api/godot3-syntax",
  "api/unknown-type",
  "api/unknown-function",
  "api/unknown-member",
  "api/wrong-arguments",
  "api/export-without-type",
  "api/node-only-member",
  "api/duplicate-declaration",
  "api/redefines-native-member",
  "api/assign-to-constant",
  "api/override-signature",
  "api/void-return-value",
]);

/** After this many contradictions and no confirmation, a rule's errors become warnings here. */
export const DOWNGRADE_AFTER = 3;

/** The same over all installs (shipped data): contradicted this often, never confirmed. */
export const SHARED_DOWNGRADE_AFTER = 20;

/**
 * After this many findings of a rule were marked wrong here, and wrong outnumbers right (and Godot's confirmations)
 * three to one, the rule's findings drop one level: an error becomes a warning, a warning an info.
 */
export const DISMISSED_AFTER = 5;

/** The same over all installs that shared: marked wrong this often, by at least 3 installs. */
export const SHARED_DISMISSED_AFTER = 30;

const HINT_NOTE = / \((?:Godot did not confirm this rule in \d+ checks|marked as a false alarm \d+ times(?: by other installs)?); treat it as a hint\.\)$/;

/** How long after a failed API lookup a successful one counts as its answer. */
const RESOLVE_WINDOW_MS = 120_000;

/** Stable id of a finding for "this one is wrong" feedback: rule, file and message, not the line. */
export function fingerprint(f: Pick<Finding, "rule" | "file" | "message">): string {
  return createHash("sha256").update(`${f.rule}\n${f.file}\n${f.message}`).digest("hex").slice(0, 24);
}

export interface Adjusted {
  findings: Finding[];
  /** Rules whose errors were downgraded to warnings because Godot kept contradicting them here. */
  downgraded: string[];
  /** Rules whose findings dropped a level because they were marked as false alarms much more often than right. */
  softened?: string[];
  /** Findings hidden because they were marked as wrong. */
  hidden: number;
}

/**
 * Applies what was learned to a list of findings. Pure: no I/O.
 * What this machine saw wins over the shipped data: one local confirmation keeps a rule an error.
 */
export function adjustFindings(findings: Finding[], data: LearningData, shared?: LearnedData): Adjusted {
  const downgraded = new Set<string>();
  const softened = new Set<string>();
  let hidden = 0;
  const out: Finding[] = [];
  for (const f of findings) {
    if (data.dismissed[fingerprint(f)]) {
      hidden++;
      continue;
    }
    const contradicted = f.severity === "error" ? contradictions(f.rule, data, shared) : 0;
    if (contradicted) {
      downgraded.add(f.rule);
      out.push({ ...f, severity: "warning", message: `${f.message} (Godot did not confirm this rule in ${contradicted} checks; treat it as a hint.)` });
      continue;
    }
    const dismissed = f.severity === "info" ? undefined : falseAlarms(f.rule, data, shared);
    if (dismissed) {
      softened.add(f.rule);
      const note = dismissed.shared ? `marked as a false alarm ${dismissed.count} times by other installs` : `marked as a false alarm ${dismissed.count} times`;
      out.push({ ...f, severity: f.severity === "error" ? "warning" : "info", message: `${f.message} (${note}; treat it as a hint.)` });
      continue;
    }
    out.push(f);
  }
  return { findings: out, downgraded: [...downgraded].sort(), ...(softened.size ? { softened: [...softened].sort() } : {}), hidden };
}

/**
 * How often a rule was marked as a false alarm, when that is far more often than it was right, or undefined.
 * Feedback from this machine wins: a rule marked right here as often keeps its level, whatever others said.
 */
function falseAlarms(rule: string, data: LearningData, shared?: LearnedData): { count: number; shared: boolean } | undefined {
  const local = data.rules[rule];
  const right = (local?.verified ?? 0) + (local?.confirmed ?? 0);
  if (local && local.dismissed >= DISMISSED_AFTER && local.dismissed >= 3 * right) return { count: local.dismissed, shared: false };
  if (right > 0) return undefined;
  const all = shared?.rules[rule];
  if (all && all.installs >= 3 && all.dismissed >= SHARED_DISMISSED_AFTER && all.dismissed >= 3 * all.confirmed) return { count: all.dismissed, shared: true };
  return undefined;
}

/** How often Godot contradicted a rule that it never confirmed, or 0 when the rule stays an error. */
function contradictions(rule: string, data: LearningData, shared?: LearnedData): number {
  const local = data.rules[rule];
  if (local?.confirmed) return 0;
  if (local && local.contradicted >= DOWNGRADE_AFTER) return local.contradicted;
  const all = shared?.rules[rule];
  if (all && all.confirmed === 0 && all.contradicted >= SHARED_DOWNGRADE_AFTER) return all.contradicted;
  return 0;
}

/** True for a file inside a folder whose name starts with a dot. */
function inDotFolder(file: string): boolean {
  return withoutSubResource(file)
    .replace(/^res:\/\//, "")
    .split("/")
    .slice(0, -1)
    .some((part) => part.startsWith("."));
}

/** Counts which rules fired in a review (once per rule per review). */
export function recordReview(report: Pick<ReviewReport, "findings">): void {
  updateIfAllowed((data) => {
    for (const rule of new Set(report.findings.map((f) => f.rule))) ruleStats(data, rule).reported++;
  });
}

/**
 * Compares a real Godot check with a review of the same project.
 * - A review error in a script Godot loaded cleanly: contradicted.
 * - A review error where Godot reported an error on the same line (±1): confirmed.
 * - A Godot script error in a script with no review error at all: missed by the review.
 * Godot stops at the first error in a script, so other review errors there are not judged.
 */
export function recordCheck(check: CheckResult, review: Pick<ReviewReport, "findings">): void {
  if (!check.steps.some((s) => s.name === "check" && s.exitCode !== null && !s.timedOut)) return;
  if (check.diagnostics.some((d) => d.source === "check" && /checker did not finish/.test(d.message))) return;
  // Godot loaded no script at all (e.g. it could not open the project): nothing to judge.
  if (check.scripts === 0) return;
  const godotErrors = check.diagnostics.filter((d) => d.severity === "error" && d.file?.endsWith(".gd"));
  const errorsByFile = new Map<string, number[]>();
  for (const d of godotErrors) errorsByFile.set(d.file!, [...(errorsByFile.get(d.file!) ?? []), d.line ?? 0]);
  // Godot's checker skips folders whose name starts with a dot: nothing there is judged.
  const judged = review.findings.filter((f) => !inDotFolder(f.file));
  const reviewed = judged.filter((f) => f.severity === "error" && GODOT_CHECKED_RULES.has(f.rule) && f.file.endsWith(".gd") && !f.file.includes("::"));

  const api = GodotApi.load();
  updateIfAllowed((data) => {
    for (const f of reviewed) {
      const lines = errorsByFile.get(f.file);
      if (!lines) ruleStats(data, f.rule).contradicted++;
      else if (lines.some((l) => f.line !== undefined && Math.abs(l - f.line) <= 1)) {
        ruleStats(data, f.rule).confirmed++;
        // Godot confirmed a finding that was marked as wrong here: `godotwright dream` asks to resolve it.
        const id = fingerprint(f);
        if (data.dismissed[id]) data.verified[id] = Date.now();
      }
    }
    const reviewedFiles = new Set(judged.filter((f) => f.severity === "error").map((f) => f.file));
    for (const d of godotErrors) {
      const key = localTemplate(d.message, api);
      if (d.source !== "script" || reviewedFiles.has(d.file!) || !key) continue;
      data.missedByReview[key] = (data.missedByReview[key] ?? 0) + 1;
    }
    for (const d of check.diagnostics) {
      const key = localTemplate(d.message, api);
      if (d.file || d.source === "scan" || d.source === "engine" || !key) continue;
      data.unparsed[key] = (data.unparsed[key] ?? 0) + 1;
    }
    pruneTemplates(data, api);
  });
}

/** A Godot message as it is kept here: its template with names scrubbed, or undefined when something personal is left. */
function localTemplate(message: string, api: GodotApi): string | undefined {
  const template = scrubTemplate(messageTemplate(message), api);
  return shareableTemplate(template) ? template : undefined;
}

/** Drops remembered messages the current rules would not keep (a name or path kept by an older version). */
function pruneTemplates(data: LearningData, api: GodotApi): void {
  for (const map of [data.missedByReview, data.unparsed]) {
    for (const template of Object.keys(map)) if (localTemplate(template, api) !== template) delete map[template];
  }
}

/** Drops failed lookups the current rules would not keep (a project's own names kept by an older version). */
function pruneApiMisses(data: LearningData, api: GodotApi): void {
  for (const query of Object.keys(data.apiMisses)) if (!shareableQuery(query, api)) delete data.apiMisses[query];
  if (data.lastMiss && !shareableQuery(data.lastMiss.query, api)) delete data.lastMiss;
}

/**
 * Remembers failed API lookups and what the next successful lookup was. A failed lookup is kept only
 * when it is a Godot class and member (see shareableQuery): a project's own names never are.
 */
export function recordApiLookup(query: string, found: boolean, now = Date.now()): void {
  const key = query.trim();
  if (!/^@?[A-Za-z_][\w.]{0,80}$/.test(key)) return;
  const api = GodotApi.load();
  if (!found && !shareableQuery(key, api)) return;
  updateIfAllowed((data) => {
    pruneApiMisses(data, api);
    if (!found) {
      const miss = (data.apiMisses[key] ??= { count: 0, resolved: {} });
      miss.count++;
      data.lastMiss = { query: key, at: now };
      return;
    }
    const last = data.lastMiss;
    if (last && last.query !== key && now - last.at <= RESOLVE_WINDOW_MS) {
      const miss = (data.apiMisses[last.query] ??= { count: 1, resolved: {} });
      miss.resolved[key] = (miss.resolved[key] ?? 0) + 1;
    }
    delete data.lastMiss;
  });
}

/** What a failed lookup most likely meant, from what this machine (and the bundled data) learned. */
export function learnedHints(query: string, api: GodotApi, data: LearningData, bundled: Record<string, Record<string, number>> = {}): string[] {
  const votes = new Map<string, number>();
  for (const [target, n] of Object.entries(data.apiMisses[query.trim()]?.resolved ?? {})) votes.set(target, (votes.get(target) ?? 0) + n);
  for (const [target, n] of Object.entries(bundled[query.trim()] ?? {})) votes.set(target, (votes.get(target) ?? 0) + n);
  return [...votes]
    .filter(([target]) => api.lookup(target).entries.length > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .map(([target]) => target);
}

export type Verdict = "wrong" | "right";

/** Feedback on one finding, e.g. from an agent that verified it. */
export function recordFeedback(finding: Pick<Finding, "rule" | "file" | "message">, verdict: Verdict): void {
  // A downgraded finding carries a note; the fingerprint is of the original message.
  finding = { ...finding, message: finding.message.replace(HINT_NOTE, "") };
  updateIfAllowed((data) => {
    const stats = ruleStats(data, finding.rule);
    if (verdict === "wrong") {
      stats.dismissed++;
      data.dismissed[fingerprint(finding)] = Date.now();
    } else {
      // A verdict from a user or agent is not Godot's confirmation: it never unlocks a downgrade.
      stats.verified = (stats.verified ?? 0) + 1;
      data.verified[fingerprint(finding)] = Date.now();
    }
  });
}

/** Parses a finding line as printed by `formatFinding` back into its parts. */
export function parseFindingLine(line: string): Pick<Finding, "rule" | "file" | "message" | "line"> | undefined {
  const m = /^(?<file>.+?)(?::(?<line>\d+))?: (?:error|warning|info) \[(?<rule>[\w/-]+)\] (?<message>.*)$/.exec(line.trim());
  if (!m?.groups) return undefined;
  return { file: m.groups["file"]!, line: m.groups["line"] ? Number(m.groups["line"]) : undefined, rule: m.groups["rule"]!, message: m.groups["message"]! };
}

/** Local learning data, or an empty set when learning is off. */
export function currentLearning(): LearningData | undefined {
  const data = readLearning();
  return learningAllowed(data) ? data : undefined;
}

function updateIfAllowed(change: (data: LearningData) => void): void {
  if (process.env["GODOTWRIGHT_LEARN"] === "0") return;
  updateLearning((data) => {
    if (data.enabled) change(data);
  });
}
