import { CATEGORIES, RULES } from "./rules.js";

function escapeTableCell(text: string): string {
  const normalized = text.replace(/\r\n?|\n/g, " ");
  const lastRunByLength = new Map<number, number>();
  for (const run of normalized.matchAll(/`+/g)) {
    lastRunByLength.set(run[0].length, run.index);
  }

  let fenceLength = 0;
  return normalized.replace(/`+|[\\<>|]/g, (token, offset: number) => {
    if (token.startsWith("`")) {
      if (token.length === fenceLength) {
        fenceLength = 0;
      } else if (fenceLength === 0 && lastRunByLength.get(token.length) !== offset) {
        // A run opens a code span only when a matching run follows.
        fenceLength = token.length;
      }
      return token;
    }

    // GFM tables escape pipes in both contexts. Backslashes and angle brackets stay literal in code.
    return token === "|" || fenceLength === 0 ? `\\${token}` : token;
  });
}

export function renderRulesMarkdown(): string {
  const rules = Object.values(RULES).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const lines = [
    "# Review rules",
    "",
    "Generated from `src/review/rules.ts`. Regenerate with `npm run build:rules-doc`.",
    "",
    `${rules.length} rules used by \`godotwright review\`, including checks for shaders and C# scripts.`,
    "A finding can have a different severity depending on what the rule detects or on the project's",
    "`review.rules` settings in `godotwright.json`.",
    "",
    "The Fix column explains how to resolve each finding. Run `godotwright fix` without `--write`",
    "to preview available mechanical fixes.",
    "",
  ];

  for (const category of CATEGORIES) {
    lines.push(`## ${category}`, "", "| ID | Default severity | Title | Fix |", "| --- | --- | --- | --- |");
    for (const rule of rules) {
      if (rule.category !== category) continue;
      lines.push(`| \`${rule.id}\` | ${rule.severity} | ${escapeTableCell(rule.title)} | ${escapeTableCell(rule.fix)} |`);
    }
    lines.push("");
  }

  return lines.join("\n");
}
