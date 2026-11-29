import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CATEGORIES, RULES } from "../dist/review/rules.js";
import { renderRulesDoc } from "../dist/review/rules-doc.js";

const outputPath = fileURLToPath(new URL("../docs/rules.md", import.meta.url));
const expected = renderRulesDoc(RULES, CATEGORIES);

if (process.argv.includes("--check")) {
  const actual = readFileSync(outputPath, "utf8");
  if (actual !== expected) {
    console.error("docs/rules.md is out of date. Run `npm run docs:rules` to regenerate it.");
    process.exitCode = 1;
  }
} else {
  writeFileSync(outputPath, expected);
}
