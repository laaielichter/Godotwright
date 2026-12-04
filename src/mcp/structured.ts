/**
 * Structured results (MCP `structuredContent`) for the tools that report findings: one compact item shape for the
 * review, Godot's diagnostics, the doctor's problems and failing tests, capped like the text next to it. The text
 * stays the same, for clients that only read text.
 */
import { z } from "zod";
import type { Diagnostic } from "../check/log.js";
import type { CheckResult } from "../check/check.js";
import type { CompareResult } from "../check/compare.js";
import type { DoctorReport } from "../doctor/doctor.js";
import type { ExploreReport, ReplayResult, SavedRepro } from "../explore/explore.js";
import { MAX_ANSWER_CHARS } from "./cap.js";
import type { ExplorePlan } from "../explore/plan.js";
import type { Finding } from "../review/rules.js";
import type { ReviewReport } from "../review/review.js";
import type { TestReport } from "../test/run.js";

// Plain numbers: z.number().int() adds safe-integer bounds to every count in the listed JSON schema.
const item = z.object({
  file: z.string().optional(),
  line: z.number().optional(),
  severity: z.enum(["error", "warning", "info"]),
  rule: z.string().optional(),
  message: z.string(),
  source: z.string().optional(),
  count: z.number().optional(),
});
export type Item = z.infer<typeof item>;

const common = {
  ok: z.boolean(),
  errors: z.number(),
  warnings: z.number(),
  findings: z.array(item),
  /** Findings left out by the cap. */
  truncated: z.number(),
};

export const ReviewOutput = {
  ...common,
  project: z.string(),
  overall: z.number(),
  categories: z.record(z.string(), z.number()),
  /** Findings of the whole project left out on purpose (godotwright-ignore comments, rules off in godotwright.json). */
  ignored: z.number(),
};
export const CheckOutput = {
  ...common,
  godotVersion: z.string().optional(),
  scripts: z.number().optional(),
  scenes: z.number().optional(),
  shaderFiles: z.number().optional(),
  /** With `shaders: true`: the shaders drawn on the Compatibility renderer. */
  shaders: z.object({ compiled: z.number(), parsed: z.number(), notReached: z.number(), errors: z.number(), renderer: z.string() }).optional(),
  frames: z.number().optional(),
};
export const DoctorOutput = {
  ...common,
  godot: z.enum(["ran", "not installed", "skipped", "failed"]),
  overall: z.number(),
  next: z.array(z.string()),
};
export const TestOutput = {
  ...common,
  framework: z.enum(["gut", "gdunit"]),
  tests: z.number(),
  passed: z.number(),
  failed: z.number(),
  skipped: z.number(),
};

/** godot_explore: `findings` are the different failures (rule "explore/<kind>"), each with the input that does it in `repros`. */
export const ExploreOutput = {
  ...common,
  op: z.enum(["run", "plan", "replay", "list"]),
  scene: z.string().optional(),
  /** Inputs the monkey presses (run, plan). */
  inputs: z.array(z.string()).optional(),
  /** One per finding, in the same order (run), or per repro played or kept (replay, list): the timeline and how to play it again. */
  repros: z
    .array(
      z.object({
        name: z.string().optional(),
        input: z.string(),
        frames: z.number(),
        seed: z.number(),
        /** False when the input is not the smallest (the run budget ended, a hang) or did not fail again. */
        minimal: z.boolean().optional(),
        saved: z.string().optional(),
      }),
    )
    .optional(),
  /** What is wrong before Godot runs (plan). */
  problems: z.array(z.string()).optional(),
};

export const schemas = {
  explore: z.object(ExploreOutput),
  review: z.object(ReviewOutput),
  check: z.object(CheckOutput),
  doctor: z.object(DoctorOutput),
  test: z.object(TestOutput),
};

const strip = <T extends Record<string, unknown>>(o: T): T =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

function fromFinding(f: Finding): Item {
  return strip({ file: f.file, line: f.line, severity: f.severity, rule: f.rule, message: f.message });
}

function fromDiagnostic(d: Diagnostic): Item {
  return strip({ file: d.file, line: d.line, severity: d.severity, rule: d.rule, message: d.message, source: d.source, count: d.count });
}

function capped(items: Item[], cap: number) {
  const errors = items.filter((i) => i.severity === "error").length;
  const warnings = items.filter((i) => i.severity === "warning").length;
  return { errors, warnings, findings: items.slice(0, cap), truncated: Math.max(0, items.length - cap) };
}

/**
 * The review: scores and the findings the text lists (same focus and info filter), capped. `ok`, `errors` and
 * `warnings` count `counted` (default the list): the findings of the files focus, or of the whole project, whatever
 * rules, categories or severities narrow the list to, so a filter that shows no errors is no all-clear.
 */
export function reviewData(report: ReviewReport, list: Finding[], cap: number, counted: Finding[] = list): z.infer<typeof schemas.review> {
  const counts = capped(list.map(fromFinding), cap);
  const errors = counted.filter((f) => f.severity === "error").length;
  const warnings = counted.filter((f) => f.severity === "warning").length;
  return {
    ok: errors === 0,
    ...counts,
    errors,
    warnings,
    project: report.project,
    overall: report.overall,
    categories: Object.fromEntries(report.categories.map((c) => [c.category, c.score])),
    ignored: report.ignored?.count ?? 0,
  };
}

export function checkData(result: CheckResult, cap: number): z.infer<typeof schemas.check> {
  const counts = capped(result.diagnostics.map(fromDiagnostic), cap);
  return strip({
    ok: result.errors === 0,
    ...counts,
    errors: result.errors,
    warnings: result.warnings,
    godotVersion: result.godotVersion,
    scripts: result.scripts,
    scenes: result.scenes,
    shaderFiles: result.shaderFiles,
    shaders: result.shaders,
    frames: result.ran?.frames,
  });
}

/** compare_godot: only what the second binary reports and the first does not. */
export function compareData(compared: CompareResult, cap: number): z.infer<typeof schemas.check> {
  const counts = capped(compared.onlyOther.map(fromDiagnostic), cap);
  return { ok: counts.errors === 0, ...counts, godotVersion: compared.other.godotVersion };
}

/** Each problem as one item at its first place; `count` is how many places share the cause. */
export function doctorData(report: DoctorReport, cap: number): z.infer<typeof schemas.doctor> {
  const items = report.problems.map((p): Item => {
    const where = /^(.*?)(?::(\d+))?$/.exec(p.places[0] ?? "");
    return strip({
      file: where?.[1] || undefined,
      line: where?.[2] ? Number(where[2]) : undefined,
      severity: p.severity,
      rule: p.rule,
      message: p.title,
      source: p.source,
      count: p.places.length > 1 ? p.places.length : undefined,
    });
  });
  const counts = capped(items, cap);
  const errors = counts.errors + report.more.errors;
  return {
    ok: errors === 0,
    ...counts,
    errors,
    warnings: counts.warnings + report.more.warnings,
    truncated: counts.truncated + report.more.errors + report.more.warnings,
    godot: report.godot,
    overall: report.overall,
    next: report.next,
  };
}

/** Failing tests first (rule "test/failure" or "test/error"), then what the engine printed during the run. */
export function testData(report: TestReport, passed: boolean, cap: number): z.infer<typeof schemas.test> {
  const items: Item[] = [
    ...report.failures.map((f) =>
      strip({ file: f.file, line: f.line, severity: "error" as const, rule: `test/${f.kind}`, message: `${f.suite}.${f.test}: ${f.message}`, source: "test" }),
    ),
    ...report.diagnostics.map(fromDiagnostic),
  ];
  return {
    ok: passed,
    ...capped(items, cap),
    framework: report.framework,
    tests: report.tests,
    passed: report.passed,
    failed: report.failed + report.errors,
    skipped: report.skipped,
  };
}

/** Each different failure as one item, with its repro next to it. */
export function exploreData(report: ExploreReport, cap: number): z.infer<typeof schemas.explore> {
  const shown = report.findings.slice(0, cap);
  const items = shown.map((f): Item => strip({ file: f.file, line: f.line, severity: "error" as const, rule: `explore/${f.kind}`, message: f.message, source: "explore", count: f.seeds.length > 1 ? f.seeds.length : undefined }));
  const total = report.findings.length + report.moreFindings;
  return {
    ok: report.ok,
    errors: total,
    warnings: 0,
    findings: items,
    truncated: total - items.length,
    op: "run",
    scene: report.scene,
    inputs: report.inputs,
    repros: shown.map((f) => strip({ input: f.repro.input, frames: f.repro.frames, seed: f.repro.seed, minimal: f.repro.reproduced && f.repro.minimal, saved: f.saved })),
  };
}

/** The plan: `problems` and `inputs` capped like the findings (the text shows 20 and 40); `errors` counts them all. */
export function explorePlanData(plan: ExplorePlan, cap: number): z.infer<typeof schemas.explore> {
  const problems = [...plan.problems, ...plan.unmapped.map((u) => `${u.file}:${u.line} reads the action "${u.action}", which is not in the Input Map`)];
  const inputs = plan.inputs.map((i) => i.input).slice(0, Math.max(cap, 40));
  const shown = problems.slice(0, cap);
  return { ok: problems.length === 0, errors: problems.length, warnings: 0, findings: [], truncated: problems.length - shown.length + plan.inputs.length - inputs.length, op: "plan", scene: plan.scene, inputs, problems: shown };
}

/** Repros up to `cap` of them, and while their timelines fit in one answer; a timeline is never cut. */
function reprosShown<T extends { input: string }>(repros: T[], cap: number): T[] {
  let chars = 0;
  const out: T[] = [];
  for (const r of repros.slice(0, cap)) {
    chars += r.input.length;
    if (out.length && chars > MAX_ANSWER_CHARS) break;
    out.push(r);
  }
  return out;
}

/** Replayed repros: one item per failure a repro still has, and the repros that were played (capped). */
export function exploreReplayData(results: ReplayResult[], cap: number): z.infer<typeof schemas.explore> {
  const items = results.flatMap((r) => r.failures.map((f): Item => strip({ file: f.file, line: f.line, severity: "error" as const, rule: `explore/${f.kind}`, message: `${r.name}: ${f.message}`, source: "explore" })));
  const counts = capped(items, cap);
  const repros = reprosShown(results, cap);
  return {
    ok: results.every((r) => r.ok),
    ...counts,
    truncated: counts.truncated + results.length - repros.length,
    op: "replay",
    repros: repros.map((r) => ({ name: r.name, input: r.input, frames: r.frames, seed: r.seed })),
  };
}

/** The kept repros (op list), capped like a replay. */
export function exploreListData(repros: SavedRepro[], cap: number): z.infer<typeof schemas.explore> {
  const shown = reprosShown(repros, cap);
  return { ok: true, errors: 0, warnings: 0, findings: [], truncated: repros.length - shown.length, op: "list", repros: shown.map((r) => ({ name: r.name, input: r.input, frames: r.frames, seed: r.seed })) };
}
