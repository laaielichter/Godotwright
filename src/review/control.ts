/**
 * Control over what the review reports.
 *
 * On purpose, recorded in the project (#150): a `# godotwright-ignore: rule-id[, rule-id]` comment in GDScript, and
 * godotwright.json `"review": {"rules": {"rule-id": "off" | "error" | "warning" | "info"}}`. An ignored finding leaves
 * the findings list, the scores and the exit code, but is never silent: the report counts it and keeps it for SARIF
 * (a suppressed result). It is a team decision, not feedback: nothing goes into the learning file.
 *
 * The view (#220): which findings a caller shows (files, rules, categories, severities). It never changes the review:
 * scores, counts and the exit code stay those of the whole project.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { closest, nearest } from "../api/api.js";
import { logicalLines } from "../godot/gdscript.js";
import { withoutSubResource } from "../project/files.js";
import { CONFIG_FILE } from "../scan/scan.js";
import { CATEGORIES, finding, RULES, type Category, type Finding, type Severity } from "./rules.js";

export type RuleLevel = "off" | Severity;
export const RULE_LEVELS: readonly RuleLevel[] = ["off", "error", "warning", "info"];
export const SEVERITIES: readonly Severity[] = ["error", "warning", "info"];

/** The rule a godotwright-ignore comment that ignores nothing is reported under. */
export const IGNORE_COMMENT_RULE = "quality/ignore-comment";

/** The "review" section of godotwright.json. */
export interface ReviewConfig {
  /** Rule id -> its level for the whole project; "off" ignores the rule's findings. */
  rules: Record<string, RuleLevel>;
}

/** A godotwright.json "review" section that cannot be used: the review stops, with a message that names the entry. */
export class ReviewConfigError extends Error {
  constructor(message: string) {
    super(`${CONFIG_FILE}: ${message}`);
    this.name = "ReviewConfigError";
  }
}

const REVIEW_KEYS = ["rules"];

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** "; did you mean a, b?" for a rule id that is not one, or "": the nearest typos, else ids that contain it. */
function didYouMean(id: string): string {
  const ids = Object.keys(RULES);
  const typo = nearest(id, ids, 3);
  const near = typo.length ? typo : closest(id, ids, 3);
  return near.length ? `; did you mean ${near.join(", ")}?` : "";
}

/** The error message for a rule id that is not a review rule, or undefined for a known one. */
export function unknownRuleMessage(id: string): string | undefined {
  return Object.hasOwn(RULES, id) ? undefined : `unknown rule "${id}"${didYouMean(id)}`;
}

/** Reads the "review" section of godotwright.json in the project root (none: nothing is configured). */
export function readReviewConfig(root: string): ReviewConfig {
  const file = resolve(root, CONFIG_FILE);
  let source: string;
  try {
    source = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { rules: {} };
    throw new ReviewConfigError(error instanceof Error ? error.message : String(error));
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch (error) {
    throw new ReviewConfigError(error instanceof Error ? error.message : String(error));
  }
  return parseReviewConfig(parsed);
}

/** Checks the "review" section of a parsed godotwright.json. Unknown keys, rules and levels are errors, never skipped. */
export function parseReviewConfig(config: unknown): ReviewConfig {
  const review = isObject(config) ? config["review"] : undefined;
  if (review === undefined) return { rules: {} };
  if (!isObject(review)) throw new ReviewConfigError('"review" must be an object, e.g. {"rules": {"quality/naming": "off"}}');
  for (const key of Object.keys(review)) {
    if (!REVIEW_KEYS.includes(key)) throw new ReviewConfigError(`unknown entry "review.${key}" (known: ${REVIEW_KEYS.join(", ")})`);
  }
  const rules = review["rules"];
  if (rules === undefined) return { rules: {} };
  if (!isObject(rules)) throw new ReviewConfigError('"review.rules" must be an object of rule id to "off", "error", "warning" or "info"');
  const out: Record<string, RuleLevel> = {};
  for (const [id, level] of Object.entries(rules)) {
    const unknown = unknownRuleMessage(id);
    if (unknown) throw new ReviewConfigError(`review.rules: ${unknown}`);
    if (typeof level !== "string" || !(RULE_LEVELS as readonly string[]).includes(level)) {
      throw new ReviewConfigError(`review.rules: "${id}" has an unknown level ${JSON.stringify(level)} (use ${RULE_LEVELS.join(", ")})`);
    }
    out[id] = level as RuleLevel;
  }
  return { rules: out };
}

/** One `# godotwright-ignore:` comment. */
export interface IgnoreComment {
  /** 1-based line of the comment. */
  line: number;
  /** First and last line whose findings it ignores: its own statement, or for a comment on its own line the next one. */
  from: number;
  to: number;
  /** The known rule ids it names. */
  rules: string[];
  /** What makes it ignore less than it says: unknown rule ids, no rule id at all. */
  problems: string[];
  /** The text after `--`, why the finding is kept. */
  reason?: string;
}

interface Comment {
  line: number;
  text: string;
  /** Nothing but blanks before it on its line. */
  ownLine: boolean;
}

/** The comments of a GDScript source, with the string rules of logicalLines (raw, triple and multi-line strings). */
function scriptComments(source: string): Comment[] {
  const src = source.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const out: Comment[] = [];
  let line = 1;
  let code = false;
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (ch === "\n") {
      line++;
      code = false;
      i++;
      continue;
    }
    if (ch === "#") {
      const end = src.indexOf("\n", i);
      const stop = end < 0 ? src.length : end;
      out.push({ line, text: src.slice(i, stop), ownLine: !code });
      i = stop;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const raw = src[i - 1] === "r" && !/[A-Za-z0-9_]/.test(src[i - 2] ?? "");
      const triple = src.startsWith(ch.repeat(3), i);
      const quote = triple ? ch.repeat(3) : ch;
      let j = i + quote.length;
      let firstBreak = -1;
      while (j < src.length && !src.startsWith(quote, j)) {
        if (src[j] === "\\" && (!raw || src[j + 1] === ch || src[j + 1] === "\\")) j++;
        else if (src[j] === "\n" && !triple && firstBreak < 0) firstBreak = j;
        j++;
      }
      if (j >= src.length && firstBreak >= 0) j = firstBreak;
      const end = Math.min(j + quote.length, src.length);
      const literal = src.slice(i, end);
      line += (literal.match(/\n/g) ?? []).length;
      // A string that never closed ends at its line break: the next line starts fresh.
      code = !literal.endsWith("\n");
      i = end;
      continue;
    }
    if (ch !== " " && ch !== "\t") code = true;
    i++;
  }
  return out;
}

const DIRECTIVE = /^#+\s*godotwright-ignore/;

/** The godotwright-ignore comments of a GDScript source, each with the lines it covers. */
export function ignoreComments(source: string): IgnoreComment[] {
  if (!source.includes("godotwright-ignore")) return [];
  const comments = scriptComments(source).filter((c) => DIRECTIVE.test(c.text));
  if (!comments.length) return [];
  const statements = logicalLines(source);
  const around = (line: number) => statements.find((s) => s.line <= line && line <= s.endLine);
  return comments.map((c) => {
    // A trailing comment covers its statement; one on its own line the statement on the next line of code (a comment
    // inside a statement over several lines, between its brackets, covers that statement).
    const inside = around(c.line);
    const target = c.ownLine && !inside ? statements.find((s) => s.line > c.line) : inside;
    const span = target ? { from: target.line, to: target.endLine } : { from: c.line, to: c.line };
    const rest = c.text.replace(DIRECTIVE, "");
    const colon = /^\s*:/.exec(rest);
    if (!colon) return { line: c.line, ...span, rules: [], problems: ["write it as `# godotwright-ignore: rule-id` (a colon, then one or more rule ids)"] };
    const body = rest.slice(colon[0].length);
    const cut = body.indexOf("--");
    const list = cut < 0 ? body : body.slice(0, cut);
    const reason = cut < 0 ? "" : body.slice(cut + 2).trim();
    const ids = list.split(/[\s,]+/).filter(Boolean);
    const rules: string[] = [];
    const problems: string[] = [];
    if (!ids.length) problems.push("godotwright-ignore needs a rule id: `# godotwright-ignore: rule-id`");
    // Words without a slash are no rule ids: most likely a reason written without `--`, reported once.
    const words = ids.filter((id) => !id.includes("/"));
    for (const id of ids.filter((id) => id.includes("/"))) {
      const unknown = unknownRuleMessage(id);
      if (!unknown) rules.push(id);
      else problems.push(`godotwright-ignore: ${unknown}`);
    }
    if (words.length) {
      problems.push(`godotwright-ignore: "${words.join(" ")}" is not a rule id${didYouMean(words[0]!)} (rule ids look like quality/naming; put a reason after --)`);
    }
    return { line: c.line, ...span, rules, problems, ...(reason ? { reason } : {}) };
  });
}

/** A finding left out on purpose. */
export interface IgnoredFinding extends Finding {
  /** "comment": a godotwright-ignore comment in the code; "config": the rule is off in godotwright.json. */
  by: "comment" | "config";
  /** Why, as written after `--` in the comment. */
  reason?: string;
}

/** What the review left out on purpose. */
export interface Ignored {
  /** Findings ignored in all. */
  count: number;
  /** Of these, by godotwright-ignore comments. */
  comments: number;
  /** Of these, by rules turned off in godotwright.json. */
  config: number;
  /** The rules godotwright.json turns off, whether or not they found anything. */
  off: string[];
  /** The findings themselves (SARIF writes them as suppressed results). */
  findings: IgnoredFinding[];
}

export interface Controlled {
  findings: Finding[];
  /** Set when something was ignored or a rule is off. */
  ignored?: Ignored;
  /** Rules godotwright.json gives another level, with that level. */
  levels?: Record<string, Severity>;
}

/**
 * Applies the project's decisions to the findings: rules turned off or given another level in godotwright.json, then
 * godotwright-ignore comments. A comment that names an unknown rule, or none, becomes a finding at its line, in the
 * scripts `reviewed` accepts (those under review). Pure apart from the comments it reads from `sources`.
 */
export function applyControls(
  findings: Finding[],
  sources: ReadonlyMap<string, string>,
  config: ReviewConfig,
  reviewed: (file: string) => boolean,
): Controlled {
  const comments = new Map<string, IgnoreComment[]>();
  const commentsOf = (file: string): IgnoreComment[] => {
    let list = comments.get(file);
    if (!list) {
      const source = sources.get(file);
      list = source === undefined ? [] : ignoreComments(source);
      comments.set(file, list);
    }
    return list;
  };
  const all = [...findings];
  for (const file of sources.keys()) {
    if (!reviewed(file)) continue;
    for (const c of commentsOf(file)) for (const problem of c.problems) all.push(finding(IGNORE_COMMENT_RULE, file, c.line, problem));
  }

  const kept: Finding[] = [];
  const ignored: IgnoredFinding[] = [];
  const levels: Record<string, Severity> = {};
  for (const [id, level] of Object.entries(config.rules)) if (level !== "off") levels[id] = level;
  for (const f of all) {
    const level = config.rules[f.rule];
    if (level === "off") {
      ignored.push({ ...f, by: "config" });
      continue;
    }
    const adjusted = level ? { ...f, severity: level } : f;
    const line = f.line;
    const by = line === undefined ? undefined : commentsOf(f.file).find((c) => c.from <= line && line <= c.to && c.rules.includes(f.rule));
    if (by) {
      ignored.push({ ...adjusted, by: "comment", ...(by.reason ? { reason: by.reason } : {}) });
      continue;
    }
    kept.push(adjusted);
  }
  const off = Object.entries(config.rules)
    .filter(([, level]) => level === "off")
    .map(([id]) => id)
    .sort();
  const byComment = ignored.filter((f) => f.by === "comment").length;
  return {
    findings: kept,
    ...(ignored.length || off.length
      ? { ignored: { count: ignored.length, comments: byComment, config: ignored.length - byComment, off, findings: ignored } }
      : {}),
    ...(Object.keys(levels).length ? { levels } : {}),
  };
}

/** Which findings to show: every list given must match (an empty or missing list matches all). */
export interface FindingView {
  /** `res://` files; a scene also shows the findings of its built-in scripts. */
  files?: string[];
  rules?: string[];
  categories?: Category[];
  severities?: Severity[];
}

/** Throws for a rule, category or severity that does not exist: a typo is an error, not an empty list. */
export function checkView(view: FindingView): void {
  for (const id of view.rules ?? []) {
    const unknown = unknownRuleMessage(id);
    if (unknown) throw new Error(unknown);
  }
  for (const c of view.categories ?? []) {
    if (!CATEGORIES.includes(c)) throw new Error(`unknown category "${c}" (use ${CATEGORIES.join(", ")})`);
  }
  for (const s of view.severities ?? []) {
    if (!SEVERITIES.includes(s)) throw new Error(`unknown severity "${s}" (use ${SEVERITIES.join(", ")})`);
  }
}

/** True when the view leaves some findings out. */
export function isNarrowed(view: FindingView): boolean {
  return Boolean(view.files?.length || view.rules?.length || view.categories?.length || view.severities?.length);
}

/** True when the view narrows by more than files. */
export function narrowsKinds(view: FindingView): boolean {
  return Boolean(view.rules?.length || view.categories?.length || view.severities?.length);
}

/** True when the view asks for infos by name (a rule, or the severity info): brief output then lists them too. */
export function showsInfos(view: FindingView): boolean {
  return Boolean(view.rules?.length || view.severities?.includes("info"));
}

/** The test for one finding. */
export function inView(view: FindingView): (f: Finding) => boolean {
  return (f) =>
    (!view.files?.length || view.files.includes(f.file) || view.files.includes(withoutSubResource(f.file))) &&
    (!view.rules?.length || view.rules.includes(f.rule)) &&
    (!view.categories?.length || view.categories.includes(f.category)) &&
    (!view.severities?.length || view.severities.includes(f.severity));
}

/** The view with only its files: what the counts of a review narrowed by rules, categories or severities are about. */
export function filesOnly(view: FindingView): FindingView {
  return view.files?.length ? { files: view.files } : {};
}

/**
 * The errors and warnings a rule, category or severity filter leaves out of sight are still counted: "the whole project
 * has 2 errors, 1 warning", or for named files "res://a.gd has ...", so a narrowed list without errors is no all-clear.
 */
export function countsInAll(findings: readonly Finding[], view: FindingView): string {
  const counted = findings.filter(inView(filesOnly(view)));
  const n = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
  const errors = counted.filter((f) => f.severity === "error").length;
  const warnings = counted.filter((f) => f.severity === "warning").length;
  const files = view.files ?? [];
  const who = !files.length ? "the whole project has" : files.length === 1 ? `${files[0]} has` : "these files have";
  return `${who} ${n(errors, "error")}, ${n(warnings, "warning")}`;
}

/** What the view shows, as "res://a.gd; rule api/infer-variant; severity error". */
export function viewLabel(view: FindingView): string {
  const parts: string[] = [];
  if (view.files?.length) parts.push(view.files.join(", "));
  const kind = (one: string, many: string, values: string[] | undefined) => {
    if (values?.length) parts.push(`${values.length === 1 ? one : many} ${values.join(", ")}`);
  };
  kind("rule", "rules", view.rules);
  kind("category", "categories", view.categories);
  kind("severity", "severities", view.severities);
  return parts.join("; ");
}

/** The report with only the findings in view, ignored ones too; scores and counts stay those of the whole project. */
export function narrowReport<T extends { findings: Finding[]; ignored?: Ignored }>(report: T, view: FindingView): T {
  if (!isNarrowed(view)) return report;
  const keep = inView(view);
  return {
    ...report,
    findings: report.findings.filter(keep),
    ...(report.ignored ? { ignored: { ...report.ignored, findings: report.ignored.findings.filter(keep) } } : {}),
  };
}
