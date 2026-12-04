/** Review rules on top of src/metrics: cognitive complexity per function, and duplicate code across the project. */
import { DEFAULT_MIN_LINES, DEFAULT_MIN_TOKENS, findDuplicates, formatOccurrence } from "../../metrics/duplicates.js";
import { biggestContributors, COGNITIVE_INFO, COGNITIVE_WARNING, cognitiveOfFunction } from "../../metrics/maintainability.js";
import type { ProjectModel } from "../model.js";
import { finding, type Finding } from "../rules.js";

/** quality/high-cognitive-complexity: info from 15, warning from 30, with the three statements that add most. */
export function checkCognitiveComplexity(pm: ProjectModel, path: string): Finding[] {
  const script = pm.data.scripts.get(path);
  if (!script) return [];
  const out: Finding[] = [];
  for (const model of pm.modelsOf(path)) {
    for (const fn of model.outline.functions) {
      const measured = cognitiveOfFunction(script, fn);
      if (measured.cognitive < COGNITIVE_INFO) continue;
      const top = biggestContributors(measured)
        .map((c) => `line ${c.line} (+${c.points}, ${c.what})`)
        .join(", ");
      out.push(
        finding(
          "quality/high-cognitive-complexity",
          path,
          fn.line,
          `${fn.name}() has a cognitive complexity of ${measured.cognitive} (info from ${COGNITIVE_INFO}, warning from ${COGNITIVE_WARNING}). It adds up most at: ${top}. Return early instead of nesting, and move an inner block into a function of its own.`,
          measured.cognitive >= COGNITIVE_WARNING ? "warning" : "info",
        ),
      );
    }
  }
  return out;
}

/** The most clone groups the review reports. */
export const MAX_DUPLICATE_FINDINGS = 20;

/**
 * quality/duplicate-code: one finding per group of copies, the largest groups first, at the first copy in a file under
 * review (`reviewed`); the message names the other places.
 */
export function checkDuplicateCode(pm: ProjectModel, reviewed: (file: string) => boolean): Finding[] {
  const out: Finding[] = [];
  for (const group of findDuplicates(pm.data).groups) {
    if (out.length >= MAX_DUPLICATE_FINDINGS) break;
    const at = group.occurrences.find((o) => reviewed(o.file));
    if (!at) continue;
    const others = group.occurrences.filter((o) => o !== at);
    const named = others.slice(0, 3).map(formatOccurrence).join(", ");
    out.push(
      finding(
        "quality/duplicate-code",
        at.file,
        at.startLine,
        `Lines ${at.startLine}-${at.endLine} (${at.tokens} tokens) are repeated at ${named}${others.length > 3 ? ` and ${others.length - 3} more places` : ""}. ${group.suggestion} Confidence: high (the same tokens in the same block structure; found from ${DEFAULT_MIN_TOKENS} tokens over ${DEFAULT_MIN_LINES} lines).`,
      ),
    );
  }
  return out;
}
