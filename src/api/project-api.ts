import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseProjectSettings } from "../godot/project-settings.js";
import { findProjectRoot } from "../project/files.js";
import { GodotApi } from "./api.js";
import { minorOf } from "./versions.js";

/** The Godot version a project was last saved with (application/config/features), e.g. "4.7"; undefined when unknown. */
export function projectVersionOf(path: string): string | undefined {
  try {
    const root = findProjectRoot(path);
    return root ? parseProjectSettings(readFileSync(join(root, "project.godot"), "utf8")).godotVersion : undefined;
  } catch {
    // An unreadable project.godot is for the tools that read projects to report, not for a lookup.
    return undefined;
  }
}

/** The class reference of the Godot version a project is on; the newest without a project. */
export function apiOfProject(path: string): GodotApi {
  return GodotApi.forProject(projectVersionOf(path));
}

/** The class reference of the release asked for, or else of the project at `path`. Throws for a release that is not bundled. */
export function apiFor(target: string | undefined, path: string): GodotApi {
  if (target === undefined) return apiOfProject(path);
  const minor = minorOf(target);
  const releases = GodotApi.releases();
  if (!minor || !releases.includes(minor)) throw new Error(`no class reference for Godot ${target}: use a release from ${releases.at(-1)} to ${releases[0]}`);
  return GodotApi.load(minor);
}
