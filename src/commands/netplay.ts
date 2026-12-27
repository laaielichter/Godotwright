import { Command, InvalidArgumentError } from "commander";
import { GodotNotFoundError } from "../check/godot.js";
import { formatNetplay, netplayReport } from "../netplay/netplay.js";
import { PlayError } from "../play/play.js";
import { ProjectNotFoundError } from "../scan/scan.js";
import { collect, writeOut } from "./output.js";

function number(value: string): number {
  const n = Number(value);
  if (value.trim() === "" || !Number.isFinite(n) || n < 0) throw new InvalidArgumentError("expected a number of 0 or more");
  return n;
}

export function netplayCommand(): Command {
  return new Command("netplay")
    .description(
      "test a multiplayer game with itself: a server and clients on this machine, over a network with delay, jitter and loss, each doing its steps; at the end every instance must hold what the server holds. Exit code 1 when there are problems",
    )
    .argument("[path]", "project directory (or any path inside it)", ".")
    .requiredOption("--host <what>", 'how the server starts: "Net.host({port})", or an input timeline such as "5 click Menu/Host"')
    .requiredOption("--join <what>", 'how a client joins: "Net.join(\\"127.0.0.1\\", {port})"')
    .option("--clients <n>", "clients, 1 to 7", number, 2)
    .option("--late", "the last client joins halfway")
    .option("--step <step>", 'what an instance does: "client1 90 hold right 30", "server 60 Game.start()", "client2 150 leave", "client2 150 cut 60" (repeatable)', collect, [])
    .option("--watch <Node.property>", "a value every instance must agree on (repeatable)", collect, [])
    .option("--scene <res-path>", "the scene to run (default: the main scene)")
    .option("--frames <n>", "length in frames of 1/60 second", number, 300)
    .option("--latency <ms>", "delay one way", number, 0)
    .option("--jitter <ms>", "up to this much more, different for each packet", number, 0)
    .option("--loss <percent>", "packets that never arrive, 0 to 50", number, 0)
    .option("--seed <n>", "another draw of jitter and loss", number, 1)
    .option("--godot <path>", "Godot binary (default: $GODOT, then PATH, then the usual install folders)")
    .option("--json", "print the result as JSON")
    .action(
      async (
        path: string,
        o: { host: string; join: string; clients: number; late?: boolean; step: string[]; watch: string[]; scene?: string; frames: number; latency: number; jitter: number; loss: number; seed: number; godot?: string; json?: boolean },
        command: Command,
      ) => {
        try {
          const { step, godot, scene, late, json, ...rest } = o;
          const report = await netplayReport(path, { ...rest, steps: step, ...(late ? { late } : {}), ...(scene ? { scene } : {}), ...(godot ? { godot } : {}) });
          writeOut(command, json ? `${JSON.stringify(report, null, 2)}\n` : formatNetplay(report));
          if (!report.ok) process.exitCode = 1;
        } catch (error) {
          if (!(error instanceof PlayError) && !(error instanceof GodotNotFoundError) && !(error instanceof ProjectNotFoundError)) throw error;
          process.stderr.write(`${error.message}\n`);
          process.exitCode = 1;
        }
      },
    );
}
