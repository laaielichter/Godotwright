import { Command, InvalidArgumentError } from "commander";
import { GodotNotFoundError } from "../check/godot.js";
import { ProjectNotFoundError } from "../scan/scan.js";
import { WORLD_RULES, type WorldRule } from "../world/audit.js";
import { formatWorld, WorldError, worldReport } from "../world/world.js";
import { choiceOption } from "./review.js";
import { collect, writeOut } from "./output.js";

function count(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new InvalidArgumentError("expected a whole number");
  return n;
}

export function worldCommand(): Command {
  return new Command("world")
    .description(
      "audit a 3D world as it stands once the scene runs, also when code builds it: objects that hang in the air, lie under the ground or are lost inside another, meshes placed twice, faces that flicker, ground tiles that do not meet, walls without collision, things too far from the origin; each with its place. Exit code 1 when there are warnings",
    )
    .argument("[path]", "project directory (or any path inside it)", ".")
    .option("--scene <res-path>", "the scene to look at (default: the main scene)")
    .option("--frames <n>", "frames to run first, for a world that code builds over time", count, 10)
    .option("--ignore <glob>", 'node names or paths to leave out, e.g. "*cloud*" (repeatable)', collect, [])
    .addOption(choiceOption("--rule <id>", "only this rule (repeatable)", Object.keys(WORLD_RULES)))
    .option("--limit <n>", "findings to print", count, 30)
    .option("--godot <path>", "Godot binary (default: $GODOT, then PATH, then the usual install folders)")
    .option("--json", "print the result as JSON")
    .action(async (path: string, o: { scene?: string; frames: number; ignore: string[]; rule?: WorldRule[]; limit: number; godot?: string; json?: boolean }, command: Command) => {
      try {
        const report = await worldReport(path, { godot: o.godot, frames: o.frames, ignore: o.ignore, ...(o.scene ? { scene: o.scene } : {}), ...(o.rule ? { rules: o.rule } : {}) });
        writeOut(command, o.json ? `${JSON.stringify(report, null, 2)}\n` : formatWorld(report, o.limit));
        if (!report.ok) process.exitCode = 1;
      } catch (error) {
        if (!(error instanceof WorldError) && !(error instanceof GodotNotFoundError) && !(error instanceof ProjectNotFoundError)) throw error;
        process.stderr.write(`${error.message}\n`);
        process.exitCode = 1;
      }
    });
}
