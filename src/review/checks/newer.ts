import { closest } from "../../api/api.js";
import { comesIn } from "../../api/history.js";
import { compareVersions } from "../../api/removed.js";
import { finding, type Finding } from "../rules.js";
import type { ProjectModel } from "../model.js";

/**
 * GDScript that came after Godot 4.0, with the first release that reads it and what to write before it. Measured: each
 * was compiled in Godot 4.0.4, 4.1.4, 4.2.2, 4.3, 4.4.1, 4.5.2, 4.6.3, 4.7.2 and 4.8 (test/fixtures/language holds the
 * scripts). Matched on code with the contents of strings blanked.
 */
export const LANGUAGE_SINCE: { id: string; since: string; what: string; pattern: RegExp; instead: string }[] = [
  { id: "static_var", since: "4.1", what: "A static variable", pattern: /^(?:@\w+(?:\([^)]*\))?\s+)*static\s+var\b/, instead: "keep the value in an autoload" },
  { id: "typed_for", since: "4.2", what: "A typed loop variable (`for x: T in ...`)", pattern: /^for\s+\w+\s*:\s*[\w.[\], ]+?\s+in\b/, instead: "assign it to a typed variable in the loop" },
  { id: "raw_string", since: "4.2", what: 'A raw string (`r"..."`)', pattern: /(?:^|[^\w"'])r["']/, instead: "escape the backslashes in a normal string" },
  { id: "when_guard", since: "4.2", what: "A `when` guard in a match", pattern: /^(?!(?:if|elif|while|for|return|const|func)\b).*[\w)\]}"']\s+when\s+[\w("'!-].*:/, instead: "test it with an `if` inside the branch" },
  { id: "is_not", since: "4.3", what: "`is not`", pattern: /\bis\s+not\b/, instead: "write `not (x is T)`" },
  { id: "typed_dict", since: "4.4", what: "A typed dictionary (`Dictionary[K, V]`)", pattern: /\bDictionary\s*\[/, instead: "use a plain `Dictionary`" },
  { id: "rest_args", since: "4.5", what: "A rest parameter (`...args`)", pattern: /\bfunc\b[^(]*\([^)]*\.\.\.\s*\w/, instead: "take an Array" },
];

/** Annotations and syntax that the project's Godot release does not have: the script does not load there. */
export function checkLanguage(pm: ProjectModel, path: string): Finding[] {
  const api = pm.api;
  const known = new Set((api.getClass("@GDScript")?.annotations ?? []).map((a) => a.name));
  const later = LANGUAGE_SINCE.filter((f) => compareVersions(api.minor, f.since) < 0);
  const out: Finding[] = [];
  for (const line of pm.data.scripts.get(path)?.logicalLines ?? []) {
    if (known.size) {
      for (const m of line.code.matchAll(/(?<![\w$%"'/])@[a-z_]\w*/g)) {
        const name = m[0];
        if (known.has(name)) continue;
        const since = comesIn(api, "", name);
        const near = since ? [] : closest(name, [...known]);
        out.push(
          since
            ? finding("api/needs-newer-godot", path, line.line, `${name} needs Godot ${since}; Godot ${api.minor} stops at it with "Unrecognized annotation".`)
            : finding("api/unknown-annotation", path, line.line, `Annotation ${name} does not exist in Godot ${api.minor}.${near.length ? ` Did you mean ${near.slice(0, 3).join(", ")}?` : ""}`),
        );
      }
    }
    for (const f of later) {
      if (f.pattern.test(line.code)) out.push(finding("api/needs-newer-godot", path, line.line, `${f.what} needs Godot ${f.since}; the script does not load in Godot ${api.minor}. For ${api.minor}, ${f.instead}.`));
    }
  }
  return out;
}

/**
 * Nodes and resources in scenes that a later release brought: the project's Godot puts a placeholder in their place, or
 * does not load the resource. A property it does not know is dropped without a word, and gone after the next save.
 * Only what the class reference of a later release knows is reported: any other name may come from an extension.
 */
export function checkSceneRelease(pm: ProjectModel): Finding[] {
  const { api } = pm;
  const out: Finding[] = [];
  const look = (file: string, what: string, type: string | undefined, line: number, props: Record<string, unknown>, propLines: Record<string, number> | undefined, scripted: boolean) => {
    if (!type) return;
    if (!api.classes.has(type)) {
      const since = comesIn(api, type);
      if (since) out.push(finding("api/needs-newer-godot", file, line, `${what} is a ${type}, which needs Godot ${since}: Godot ${api.minor} cannot make it ("Cannot get class '${type}'").`));
      return;
    }
    // A script can declare the property itself.
    if (scripted) return;
    for (const name of Object.keys(props)) {
      if (!/^[a-z]\w*$/.test(name) || api.member(type, name).length) continue;
      const since = comesIn(api, type, name);
      if (since) out.push(finding("api/needs-newer-godot", file, propLines?.[name] ?? line, `${what} sets ${type}.${name}, which needs Godot ${since}: Godot ${api.minor} ignores it, and the value is lost at the next save.`, "warning"));
    }
  };
  for (const [file, res] of pm.data.resources) {
    for (const n of res.nodes) look(file, `Node "${n.name}"`, n.type, n.line, n.props, undefined, Boolean(n.scriptRef ?? n.builtinScriptRef));
    for (const r of res.subResources) look(file, `Sub-resource "${r.id}"`, r.type, r.line, r.props, r.propLines, "script" in r.props);
  }
  return out;
}
