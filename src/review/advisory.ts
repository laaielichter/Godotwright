/**
 * Advisory rules: findings the review lists (as info, so `--severity info` or `--rule` shows them, and SARIF carries
 * them) but that take no points from the scores. They are matters of taste or of tidying up, and a project that never
 * followed them would otherwise lose a category to them. godotwright.json can still turn each off or give it a level
 * ("review": {"rules": {"quality/line-too-long": "off"}}); a level does not make it count.
 */
export const ADVISORY_RULES: ReadonlySet<string> = new Set([
  "quality/line-too-long",
  "quality/class-member-order",
  "quality/duplicate-code",
  "quality/high-cognitive-complexity",
  "quality/unused-private-function",
  "quality/unused-parameter",
  "quality/unused-local-variable",
  "quality/unused-private-variable",
]);
