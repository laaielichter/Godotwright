import { readFileSync, statSync, writeFileSync } from "node:fs";
import { godotVersion } from "./godot.js";
import { IGNORE_WARNINGS } from "./script-warnings.js";

/** The version of each binary asked so far; a new build in the same place has another time or size. */
const versions = new Map<string, Promise<string>>();

/** The version line of a Godot binary, asked once; undefined when it does not say. */
export async function versionOf(bin: string): Promise<string | undefined> {
  try {
    const stat = statSync(bin);
    const key = `${bin}|${stat.mtimeMs}|${stat.size}`;
    let version = versions.get(key);
    if (!version) versions.set(key, (version = godotVersion(bin)));
    return await version;
  } catch {
    // Not a Godot that says its version: the run itself tells what is wrong.
    return undefined;
  }
}

/** Whether a version line ("4.3.stable.official.77dcf97d8") is Godot 4.`minor` or newer. */
export function isAtLeast(version: string, minor: number): boolean {
  const [major, own] = version.split(".").map(Number) as [number, number];
  return major > 4 || (major === 4 && own >= minor);
}

/** The first Godot 4 minor release that reads `@warning_ignore_start`. */
const IGNORE_START_SINCE = 4;

/** A runner script as that Godot can read it. */
export function runnerFor(script: string, version: string | undefined): string {
  if (version === undefined || isAtLeast(version, IGNORE_START_SINCE)) return script;
  // An empty comment instead, so the line numbers in errors stay the same.
  return script.replace(IGNORE_WARNINGS, "#");
}

/**
 * Makes scripts that Godotwright just wrote fit the Godot that is going to run them. Before 4.4 the line that switches
 * the project's warnings off is a parse error, so there it goes out: the runners then only stop in a project that sets a
 * warning they give to Error.
 */
export async function fitRunners(bin: string, ...files: string[]): Promise<void> {
  fitRunnersTo(await versionOf(bin), ...files);
}

/** The same, for a caller that already knows the version. */
export function fitRunnersTo(version: string | undefined, ...files: string[]): void {
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    const fitted = runnerFor(text, version);
    if (fitted !== text) writeFileSync(file, fitted);
  }
}
