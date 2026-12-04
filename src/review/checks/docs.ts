import { scriptDocs } from "../../docs/docs.js";
import type { ProjectModel } from "../model.js";
import { finding, type Finding } from "../rules.js";

export const UNDOCUMENTED_API_RULE = "quality/undocumented-public-api";

/**
 * quality/undocumented-public-api: a script with a class_name (an API other scripts use by name) whose public
 * functions have no `##` doc comment. One finding per script, at the first such function, naming up to five.
 *
 * Opt-in: whether a project writes doc comments is its own choice, so the review runs this rule only when
 * godotwright.json gives it a level ("review": {"rules": {"quality/undocumented-public-api": "info"}}).
 *
 * Not counted: names that start with `_`, and functions that override one of a parent script (Godot shows the
 * parent's description for them).
 */
export function checkUndocumentedApi(pm: ProjectModel, path: string): Finding[] {
  const model = pm.scripts.get(path);
  const source = pm.data.sources.get(path);
  if (!model || source === undefined || !model.script.className || path.includes("::")) return [];
  const docs = scriptDocs(path, source, model.script);
  const inherited = new Set(pm.chain(model).slice(1).flatMap((m) => m.outline.functions.map((f) => f.name)));
  const missing = docs.functions.filter((f) => !f.documented && !inherited.has(f.name));
  if (!missing.length) return [];
  const names = missing.slice(0, 5).map((f) => `${f.name}()`);
  return [
    finding(
      UNDOCUMENTED_API_RULE,
      path,
      missing[0]!.line,
      `class ${model.script.className}: ${missing.length} public ${missing.length === 1 ? "function has" : "functions have"} no doc comment: ${names.join(", ")}${missing.length > names.length ? `, +${missing.length - names.length} more` : ""}. Put a \`## ...\` line directly above each (godotwright docs --undocumented lists every gap).`,
    ),
  ];
}
