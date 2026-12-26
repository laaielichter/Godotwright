import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const pkg = require("../package.json") as { version: string };

export const VERSION: string = pkg.version;

/** The newest Godot release Godotwright knows: the bundled class reference is its, and older ones are kept beside it. */
export const NEWEST_GODOT = "4.8";

/** The Godot releases the integration tests run in (.github/workflows/ci.yml). */
export const TESTED_GODOTS: readonly string[] = ["4.7", "4.8"];

/** The Godot release new projects, export presets and C# project files are written for. */
export const GODOT_TARGET = "4.7";
