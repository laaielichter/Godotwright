import { existsSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { renderRulesMarkdown } from "../src/review/rules-doc.js";
import { RULES } from "../src/review/rules.js";

const cases = [
  ...[0, 1, 2, 3].map((count) => {
    const id = `test/pipes-${count}`;
    const backslashes = "\\".repeat(count);
    const proseBeforePipe = "\\".repeat(2 * count + 1);
    const codeBeforePipe = "\\".repeat(count + 1);
    return {
      id,
      title: `A${backslashes}||B`,
      fix: `Use \`A${backslashes}||B\` here.`,
      row: `| \`${id}\` | warning | A${proseBeforePipe}|\\|B | Use \`A${codeBeforePipe}|\\|B\` here. |`,
    };
  }),
  {
    id: "test/punctuation",
    title: "A\\. B\\< C\\> D\\",
    fix: "Spaced\r\nlines\rand\ntext.",
    row: "| `test/punctuation` | warning | A\\\\. B\\\\\\< C\\\\\\> D\\\\ | Spaced lines and text. |",
  },
  {
    id: "test/inline",
    title: "\\*word\\*",
    fix: "Use \\`one\\|two` then ``three`four\\||five``.",
    row: "| `test/inline` | warning | \\\\*word\\\\* | Use \\\\`one\\\\|two` then ``three`four\\\\|\\|five``. |",
  },
  {
    id: "test/unmatched-backtick",
    title: "Use `left|right <value> here.",
    fix: "Keep the literal fence.",
    row: "| `test/unmatched-backtick` | warning | Use `left\\|right \\<value\\> here. | Keep the literal fence. |",
  },
  ...["2028", "2029"].map((hex) => {
    const id = `test/separator-${hex}`;
    const separator = String.fromCodePoint(parseInt(hex, 16));
    return {
      id,
      title: "Unicode separator in code",
      fix: `Use \`A${separator}\\<|B\\>\` here.`,
      row: `| \`${id}\` | warning | Unicode separator in code | Use \`A${separator}\\<\\|B\\>\` here. |`,
    };
  }),
];

it("keeps docs/rules.md in sync with the review rules", () => {
  const path = new URL("../docs/rules.md", import.meta.url);
  const regenerate = "Regenerate docs/rules.md with npm run build:rules-doc.";
  expect(existsSync(path), regenerate).toBe(true);
  expect(readFileSync(path, "utf8"), regenerate).toBe(renderRulesMarkdown());
});

it.each(cases)("escapes table cells for $id", ({ id, title, fix, row }) => {
  RULES[id] = { id, category: "api", severity: "warning", title, fix };
  try {
    const rows = renderRulesMarkdown().split("\n").filter((line) => line.startsWith(`| \`${id}\` |`));
    expect(rows).toEqual([row]);
  } finally {
    delete RULES[id];
  }
});
