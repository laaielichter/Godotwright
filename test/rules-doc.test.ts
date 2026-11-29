import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CATEGORIES, RULES } from "../src/review/rules.js";
import { renderRulesDoc } from "../src/review/rules-doc.js";

describe("review rules reference", () => {
  it("lists every rule with its current severity, title and fix", () => {
    const doc = readFileSync(new URL("../docs/rules.md", import.meta.url), "utf8");
    expect(doc).toBe(renderRulesDoc(RULES, CATEGORIES));
  });
});
