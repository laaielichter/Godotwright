import { compareVersions } from "../api/removed.js";
import { minorOf } from "../api/versions.js";
import { TESTED_GODOTS } from "../version.js";

/**
 * What to know about the Godot that ran, as a warning; undefined when it is a tested release and the one the project is
 * on. A newer engine than the project's accepts names the project's own engine does not have, so its "no errors" says
 * less than it seems.
 */
export function engineNote(version: string, projectVersion: string | undefined): string | undefined {
  const engine = minorOf(version);
  if (!engine || !TESTED_GODOTS.includes(engine)) return `Godot ${version} found; Godotwright is tested with Godot ${TESTED_GODOTS.join(" and ")}`;
  const project = minorOf(projectVersion);
  if (!project || project === engine) return undefined;
  return compareVersions(engine, project) > 0
    ? `Godot ${version} found; the project is on Godot ${project} (config/features): what is new in ${engine} passes here and fails in ${project}. Use a ${project} binary, or open the project in ${engine} to move it`
    : `Godot ${version} found; the project is on Godot ${project} (config/features): what is new in ${project} fails here. Use a ${project} binary`;
}

/** Matches engineNote's texts: they differ between two binaries by design. */
export const ENGINE_NOTE = /^Godot \S+ found; (?:Godotwright is tested with|the project is on) Godot /;
