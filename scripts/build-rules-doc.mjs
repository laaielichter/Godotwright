import { writeFileSync } from "node:fs";
import { renderRulesMarkdown } from "../dist/review/rules-doc.js";

writeFileSync(new URL("../docs/rules.md", import.meta.url), renderRulesMarkdown());
console.log("wrote docs/rules.md");
