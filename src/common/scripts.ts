import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { IGNORE_WARNINGS } from "../check/script-warnings.js";

/**
 * The GDScript files several runners share (`data/common/`): `game_ops.gd`, the ops of the headless session and the
 * live link, and `look.gd`, the render passes of godot_look. They are copied into the project when used, with the
 * runner's warning switch after `extends` (a project that sets a warning to Error would stop them otherwise).
 */

export type CommonScript = "game_ops.gd" | "look.gd";

export function commonScriptPath(name: CommonScript): string {
  return fileURLToPath(new URL(`../../data/common/${name}`, import.meta.url));
}

/** The file as a runner writes it into a project. */
export function commonScript(name: CommonScript): string {
  const text = readFileSync(commonScriptPath(name), "utf8");
  return text.replace(/^(extends [^\n]*\n)/m, `$1${IGNORE_WARNINGS}\n`);
}

/**
 * Writes the script to `file` and says whether this call made the file (true) or replaced one that was there (false),
 * so a runner removes only what it made: a running session uses the same files. One write, no check before it.
 */
export function writeCommonScript(file: string, name: CommonScript): boolean {
  const text = commonScript(name);
  try {
    writeFileSync(file, text, { flag: "wx" });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    writeFileSync(file, text);
    return false;
  }
}
