import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const pkg = require("../package.json") as { version: string };

export const VERSION: string = pkg.version;

/** Default project/scaffolding target; distinct from the bundled Godot 4.8 offline API reference. */
export const GODOT_TARGET = "4.7";
