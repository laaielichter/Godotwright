import { Command, Option } from "commander";
import { apiFor } from "../api/project-api.js";
import { formatLookup, formatSearch, formatVersionDiff } from "../api/format.js";
import { lookupLearning } from "../learn/hooks.js";
import type { Detail } from "../scan/format.js";
import { parseNumber, writeOut } from "./output.js";

export function apiCommand(): Command {
  return new Command("api")
    .description("look up the Godot API offline, as the project's Godot version (or --target) has it: classes, methods, properties, signals, constants; changes:4.7..4.8 lists what differs between two releases")
    .argument("<query...>", "Class, Class.member, @annotation, a global function, or search words with --search")
    .option("-s, --search", "search names, keywords and descriptions instead of an exact lookup")
    .addOption(new Option("-d, --detail <level>", "output detail").choices(["brief", "full"]).default("brief"))
    .option("-n, --limit <count>", "max search results", parseNumber, 10)
    .option("--target <version>", "Godot release to answer for, 4.0 to 4.8 (default: the one of the project in the working directory, else the newest)")
    .option("--json", "print raw entries as JSON")
    .action((query: string[], options: { search?: boolean; detail: Detail; limit: number; target?: string; json?: boolean }, command: Command) => {
      const text = query.join(" ");
      if (/^changes:/i.test(text)) {
        const diff = formatVersionDiff(text, options.detail);
        writeOut(command, diff.text);
        if (!diff.ok) process.exitCode = 1;
        return;
      }
      const api = apiFor(options.target, ".");
      if (options.search) {
        const hits = api.search(text, options.limit);
        writeOut(command, options.json ? `${JSON.stringify(hits, null, 2)}\n` : formatSearch(api, hits));
        return;
      }
      const { result, hints } = lookupLearning(api, text);
      writeOut(command, options.json ? `${JSON.stringify({ ...result, hints }, null, 2)}\n` : formatLookup(api, result, options.detail, hints));
      if (result.entries.length === 0) process.exitCode = 1;
    });
}
