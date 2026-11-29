import { CATEGORIES, RULES } from "./rules.js";

function escapeTableCell(text: string): string {
  // Prose backslashes are literal even before Markdown punctuation.
  // Matched backtick runs mark intentional code. GFM tables require pipe escapes in both.
  const codeSpanOrProsePunctuation = /(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)|[\\<>]/gs;
  return text
    .replace(/\r\n?|\n/g, " ")
    .replace(codeSpanOrProsePunctuation, (match, fence: string | undefined) => fence ? match : `\\${match}`)
    .replace(/\|/g, "\\|");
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
