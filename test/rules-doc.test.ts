import { existsSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { renderRulesMarkdown } from "../src/review/rules-doc.js";

it("keeps docs/rules.md in sync with the review rules", () => {
  const path = new URL("../docs/rules.md", import.meta.url);
  const regenerate = "Regenerate docs/rules.md with npm run build:rules-doc.";
  expect(existsSync(path), regenerate).toBe(true);
  expect(readFileSync(path, "utf8"), regenerate).toBe(renderRulesMarkdown());
});
