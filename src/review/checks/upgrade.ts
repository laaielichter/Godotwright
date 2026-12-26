import { GodotApi } from "../../api/api.js";
import { compareVersions } from "../../api/removed.js";
import { apiVersions, MEMBER_LISTS } from "../../api/versions.js";
import type { ProjectData } from "../../scan/scan.js";
import { ProjectModel } from "../model.js";
import type { Finding } from "../rules.js";
import { checkScriptApi, type ApiCheckOptions } from "./api.js";

/** A finding about a release after the project's: no error today, so at most a warning that says so. */
export function laterProblem(f: Finding, own: string, release: string): Finding {
  if (f.severity === "info") return f;
  return { ...f, severity: "warning", message: `${f.message} The project is on Godot ${own}, where this works: change it before you move to ${release}.` };
}

/** Every name whose entry in the class reference went or changed between two releases: only these can break. */
export function changedNames(from: string, to: string): Set<string> {
  const names = new Set<string>();
  for (const [release, patch] of Object.entries(apiVersions().patches)) {
    // A patch says what `release` had and the release after it has not.
    if (compareVersions(release, from) < 0 || compareVersions(release, to) >= 0) continue;
    for (const cls of patch.addClasses ?? []) names.add(cls.name);
    for (const change of Object.values(patch.classes ?? {})) {
      for (const list of MEMBER_LISTS) for (const item of change[list]?.put ?? []) names.add(item.name);
    }
    for (const [name, change] of Object.entries(patch.classes ?? {})) if (change.inherits !== undefined) names.add(name);
  }
  return names;
}

/**
 * What is right in the project's own release and wrong in the one it would move to: a name that went, a signature that
 * changed. The project works today, so these are warnings. Only scripts that use a changed name are looked at.
 */
export function upgradeCheck(data: ProjectData, own: GodotApi, target: string): (script: string, now: Finding[], options: ApiCheckOptions) => Finding[] {
  const names = changedNames(own.minor, target);
  let model: ProjectModel | undefined;
  return (script, now, options) => {
    const source = data.sources.get(script) ?? "";
    if (!(source.match(/[A-Za-z_]\w*/g) ?? []).some((word) => names.has(word))) return [];
    const said = new Set(now.map((f) => `${f.rule}|${f.line}`));
    model ??= new ProjectModel(data, GodotApi.load(target));
    return checkScriptApi(model, script, options)
      .filter((f) => !said.has(`${f.rule}|${f.line}`))
      .map((f) => laterProblem(f, own.minor, target));
  };
}
