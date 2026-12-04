import { Command, Option } from "commander";
import { DocsError, projectDocs } from "../docs/docs.js";
import { formatClassMarkdown, formatIndexMarkdown, formatUndocumented, onlyUndocumented } from "../docs/format.js";
import { writeDocs } from "../docs/write.js";
import { ProtectedPathError } from "../project/protect.js";
import { ProjectNotFoundError } from "../scan/scan.js";
import { BASE_FILES_HELP, BASE_HELP, collect, writeOut } from "./output.js";

interface DocsCommandOptions {
  format: "md" | "json";
  out?: string;
  class?: string;
  undocumented?: boolean;
  includeAddons?: boolean;
  base: string[];
  baseFiles: string[];
}

export function docsCommand(): Command {
  return new Command("docs")
    .description(
      "API docs of the project's scripts from their ## doc comments, offline: class_name, extends, description, signals, enums, constants, public variables and functions with signatures, and how much of the public API is documented. Prints a table of the classes (or one class with --class); --out writes files",
    )
    .argument("[path]", "project directory, or a script or folder inside it", ".")
    .addOption(new Option("--format <format>", "md (Markdown) or json").choices(["md", "json"]).default("md"))
    .option("--out <dir>", "write files there: a folder gets one .md per class and index.md (docs.json with --format json); a path ending in .md or .json gets one combined file")
    .option("--class <Name>", "only this class: a class_name, a res:// path or a file name")
    .option("--undocumented", "only the public members without a doc comment")
    .option("--include-addons", "also document res://addons/")
    .option("--base <dir>", BASE_HELP, collect, [])
    .option("--base-files <file>", BASE_FILES_HELP, collect, [])
    .action((path: string, options: DocsCommandOptions, command: Command) => {
      try {
        let report = projectDocs(path, { class: options.class, includeAddons: options.includeAddons, base: options.base, baseFiles: options.baseFiles });
        if (options.undocumented && (options.out || options.format === "json" || options.class)) report = { ...report, classes: report.classes.map(onlyUndocumented) };
        if (options.out) {
          const written = writeDocs(path, report, options.out, options.format);
          writeOut(command, `wrote ${written.files.length} ${written.files.length === 1 ? "file" : "files"}: ${written.files.slice(0, 3).join(", ")}${written.files.length > 3 ? `, +${written.files.length - 3} more` : ""}\n${report.coverage.documented} of ${report.coverage.total} public members documented (${report.coverage.percent}%)${written.journal !== undefined ? "; godotwright undo puts the files in the project back" : ""}\n`);
          return;
        }
        if (options.format === "json") writeOut(command, `${JSON.stringify(report, null, 2)}\n`);
        else if (options.class) writeOut(command, report.classes.map((c) => formatClassMarkdown(c)).join("\n"));
        else writeOut(command, options.undocumented ? formatUndocumented(report, Infinity) : formatIndexMarkdown(report));
      } catch (error) {
        if (!(error instanceof ProjectNotFoundError) && !(error instanceof DocsError) && !(error instanceof ProtectedPathError)) throw error;
        process.stderr.write(`${error.message}\n`);
        process.exitCode = 1;
      }
    });
}
