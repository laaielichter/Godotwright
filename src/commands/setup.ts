import { Command, Option } from "commander";
import { JournalWriteError } from "../journal/journal.js";
import { enabledTools, ToolsetError } from "../mcp/toolsets.js";
import { OptionError } from "../project/options.js";
import { ProtectedPathError } from "../project/protect.js";
import { ProjectNotFoundError } from "../scan/scan.js";
import { CLIENTS } from "../setup/clients.js";
import { formatSetup, setupAgents } from "../setup/setup.js";
import { collect, writeOut } from "./output.js";

interface Flags {
  agent: string[];
  all?: boolean;
  tier: "cheap" | "premium";
  lean?: boolean;
  tools?: string;
  remove?: boolean;
  write?: boolean;
  json?: boolean;
}

export function setupCommand(): Command {
  return new Command("setup")
    .description("give the coding agents of this project the Godotwright tools: finds which agents are used here and adds the MCP server to the settings file each one reads, keeping what is in it (dry run; --write applies)")
    .argument("[path]", "project directory (or any path inside it)", ".")
    .option("--agent <id>", `only this agent (repeatable): ${CLIENTS.map((c) => c.id).join(", ")}`, collect, [])
    .option("--all", "every agent Godotwright knows, found here or not")
    .addOption(new Option("--tier <tier>", "cheap for small and local models (short answers, strict steps), premium for large ones; both are free").choices(["cheap", "premium"]).default("premium"))
    .option("--lean", "two tools instead of all, for a client with a tool limit or a small context")
    .option("--tools <sets>", "only these tool sets or tools, comma separated, as in godotwright mcp")
    .option("--remove", "take Godotwright out of the project's agent files again")
    .option("--write", "write the files; godotwright undo takes it back")
    .option("--json", "print the result as JSON")
    .action((path: string, o: Flags, command: Command) => {
      try {
        if (o.tools) enabledTools(o.tools);
        const report = setupAgents(path, {
          agents: o.agent,
          tier: o.tier,
          ...(o.all ? { all: true } : {}),
          ...(o.lean ? { lean: true } : {}),
          ...(o.tools ? { tools: o.tools } : {}),
          ...(o.remove ? { remove: true } : {}),
          ...(o.write ? { write: true } : {}),
        });
        writeOut(command, o.json ? `${JSON.stringify(report, null, 2)}\n` : formatSetup(report));
      } catch (error) {
        if (![ProjectNotFoundError, OptionError, ToolsetError, ProtectedPathError, JournalWriteError].some((known) => error instanceof known)) throw error;
        process.stderr.write(`${(error as Error).message}\n`);
        process.exitCode = 1;
      }
    });
}
