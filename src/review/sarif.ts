import { VERSION } from "../version.js";
import type { ReviewReport } from "./review.js";
import { RULES, type Finding, type Severity } from "./rules.js";
import type { IgnoredFinding } from "./control.js";
import { withoutSubResource } from "../project/files.js";

const LEVEL: Record<Severity, "error" | "warning" | "note"> = { error: "error", warning: "warning", info: "note" };

/** A `res://` path as a path relative to the project root; a built-in script (`scene.tscn::Id`) points at its scene. */
export function sarifUri(file: string, prefix = ""): string {
  const uri = withoutSubResource(file).replace(/^res:\/\//, "");
  const base = prefix.replace(/\/+$/, "");
  return base ? `${base}/${uri}` : uri;
}

/**
 * The review as SARIF 2.1.0, the format GitHub code scanning reads: every finding becomes a result with its rule,
 * level, message and location, so it shows inline on a pull request. A finding ignored on purpose stays a result, with
 * `suppressions`: kind `inSource` for a godotwright-ignore comment, `external` for a rule off in godotwright.json.
 */
export function toSarif(report: ReviewReport, options: { prefix?: string } = {}): object {
  const ignored = report.ignored?.findings ?? [];
  const used = [...new Set([...report.findings, ...ignored].map((f) => f.rule))].sort();
  const rules = used.map((id) => {
    const rule = RULES[id];
    return {
      id,
      name: id.replace(/[/-]+(\w)/g, (_, c: string) => c.toUpperCase()).replace(/^\w/, (c) => c.toUpperCase()),
      shortDescription: { text: rule?.title ?? id },
      ...(rule ? { help: { text: rule.fix }, fullDescription: { text: `${rule.title}. ${rule.fix}` } } : {}),
      defaultConfiguration: { level: LEVEL[rule?.severity ?? "warning"] },
      properties: { category: rule?.category ?? "quality" },
    };
  });
  const index = new Map(used.map((id, i) => [id, i]));
  const result = (f: Finding | IgnoredFinding) => ({
    ruleId: f.rule,
    ruleIndex: index.get(f.rule),
    level: LEVEL[f.severity],
    message: { text: f.message },
    locations: [
      {
        physicalLocation: {
          artifactLocation: { uri: sarifUri(f.file, options.prefix), uriBaseId: "%SRCROOT%" },
          ...(f.line ? { region: { startLine: f.line } } : {}),
        },
      },
    ],
    ...("by" in f ? { suppressions: [suppression(f)] } : {}),
  });
  const results = [...report.findings.map(result), ...ignored.map(result)];
  return {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "Godotwright",
            version: VERSION,
            informationUri: "https://github.com/laaielichter/Godotwright",
            rules,
          },
        },
        results,
        properties: {
          overall: report.overall,
          categories: Object.fromEntries(report.categories.map((c) => [c.category, c.score])),
          godot: report.godot,
          ...(report.ignored ? { ignored: report.ignored.count } : {}),
        },
      },
    ],
  };
}

function suppression(f: IgnoredFinding): { kind: "inSource" | "external"; justification: string } {
  if (f.by === "config") return { kind: "external", justification: "rule turned off in godotwright.json (review.rules)" };
  return { kind: "inSource", justification: f.reason ? `godotwright-ignore comment: ${f.reason}` : "godotwright-ignore comment" };
}
