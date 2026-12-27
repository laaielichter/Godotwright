import { Command, InvalidArgumentError } from "commander";
import { GodotNotFoundError } from "../check/godot.js";
import { PlayError } from "../play/play.js";
import { ProtectedPathError } from "../project/protect.js";
import { formatSaves, savesReport } from "../saves/saves.js";
import { ProjectNotFoundError } from "../scan/scan.js";
import { collect, writeOut } from "./output.js";

function count(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new InvalidArgumentError("expected a whole number above 0");
  return n;
}

export function savesCommand(): Command {
  return new Command("saves")
    .description(
      "test the game's save files: save in a user:// folder of its own, load in a new run and compare the watched values, then load the file missing, empty, cut off, garbled and without each key; saves kept from earlier versions are loaded again. Exit code 1 when there are problems",
    )
    .argument("[path]", "project directory (or any path inside it)", ".")
    .requiredOption("--save <what>", 'how the game saves: "SaveManager.save_game()" or an input timeline such as "30 press quick_save"')
    .option("--load <what>", "how it loads, the same way (default: the game loads by itself at the start)")
    .option("--input <timeline>", "input before the save, so that there is something to save")
    .option("--watch <Node.property>", "a value that must be the same after loading (repeatable)", collect, [])
    .option("--scene <res-path>", "the scene to run (default: the main scene)")
    .option("--frames <n>", "frames of each run", count, 120)
    .option("--keep <version>", "keep this save in .godotwright/saves/<version>/, so every later run loads it again")
    .option("--no-damage", "only save, load and compare")
    .option("--max <n>", "damaged files to try at most", count, 40)
    .option("--godot <path>", "Godot binary (default: $GODOT, then PATH, then the usual install folders)")
    .option("--json", "print the result as JSON")
    .action(
      async (
        path: string,
        o: { save: string; load?: string; input?: string; watch: string[]; scene?: string; frames: number; keep?: string; damage: boolean; max: number; godot?: string; json?: boolean },
        command: Command,
      ) => {
        try {
          const report = await savesReport(path, {
            save: o.save,
            watch: o.watch,
            frames: o.frames,
            damage: o.damage,
            max: o.max,
            ...(o.load ? { load: o.load } : {}),
            ...(o.input ? { input: o.input } : {}),
            ...(o.scene ? { scene: o.scene } : {}),
            ...(o.keep ? { keep: o.keep } : {}),
            ...(o.godot ? { godot: o.godot } : {}),
          });
          writeOut(command, o.json ? `${JSON.stringify(report, null, 2)}\n` : formatSaves(report));
          if (!report.ok) process.exitCode = 1;
        } catch (error) {
          if (!(error instanceof PlayError) && !(error instanceof GodotNotFoundError) && !(error instanceof ProjectNotFoundError) && !(error instanceof ProtectedPathError)) throw error;
          process.stderr.write(`${error.message}\n`);
          process.exitCode = 1;
        }
      },
    );
}
