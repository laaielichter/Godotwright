import { statSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { Command, Option } from "commander";
import { findProjectRoot, toResPath } from "../project/files.js";
import { assertPathExists } from "../scan/scan.js";
import { toSarif } from "../review/sarif.js";
import { reviewAnnotations } from "../review/annotations.js";
import { formatDelta, reviewDelta } from "../review/delta.js";
import { formatReview, formatReviewSummary } from "../review/format.js";
import { reviewLearning } from "../learn/hooks.js";
import type { Detail } from "../scan/format.js";
import { BASE_FILES_HELP, BASE_HELP, collect, parseNumber, writeOut } from "./output.js";

export function reviewCommand(): Command {
  return new Command("review")
    .description("AAA review without Godot: API correctness, performance, code quality and structure, with scores")
    .argument("[paths...]", "project directory (or any path inside it); name .gd/.tscn files to see only their findings (the scores stay for the whole project)")
    .addOption(new Option("-d, --detail <level>", "output detail").choices(["brief", "full"]).default("brief"))
    .option("--include-addons", "also review scripts in res://addons/ (a file named there is always reviewed)")
    .option("--base <dir>", BASE_HELP, collect, [])
    .option("--base-files <file>", BASE_FILES_HELP, collect, [])
    .option("--only-new", "show only findings that are new since the last review of this project, the rest as one line each (the memory is in .godot/godotwright/)")
    .option("--target <version>", "Godot release the project moves to, 4.1 to 4.7 (default 4.7): only changes up to it count")
    .option("--from <version>", "release the project comes from (default: the version saved in project.godot)")
    .option("--min-score <score>", "exit with code 1 when the overall score is lower", parseNumber)
    .option("--json", "print the report as JSON")
    .option("--sarif", "print the report as SARIF 2.1.0, for GitHub code scanning (findings inline on pull requests)")
    .option("--github", "print findings as GitHub Actions workflow annotations (no code-scanning permission needed)")
    .action((paths: string[], options: { detail: Detail; includeAddons?: boolean; base: string[]; baseFiles: string[]; onlyNew?: boolean; target?: string; from?: string; minScore?: number; json?: boolean; sarif?: boolean; github?: boolean }, command: Command) => {
      // A path that is not there is an error, not a silent "review the project around it".
      paths.forEach(assertPathExists);
      const files = paths.filter((p) => statSync(p).isFile());
      const path = paths.find((p) => !files.includes(p)) ?? (files[0] ? dirname(resolve(files[0])) : ".");
      // Named files narrow the findings shown, not the review: scores and counts stay for the whole project.
      const root = findProjectRoot(path) ?? path;
      const focus = files.map((f) => toResPath(root, resolve(f)));
      // A file named in res://addons/ is reviewed even without --include-addons: no findings for a file that was never
      // looked at would read as a clean bill.
      const includeAddons = options.includeAddons || focus.some((f) => f.startsWith("res://addons/"));
      const full = reviewLearning(path, { includeAddons, base: options.base, baseFiles: options.baseFiles, target: options.target, from: options.from });
      const report = focus.length ? { ...full, findings: full.findings.filter((f) => focus.includes(f.file)) } : full;
      if (focus.length && !options.json && !options.sarif && !options.github) writeOut(command, `findings shown only for: ${focus.join(", ")} (scores are for the whole project)\n`);
      const delta = reviewDelta(path, report);
      // SARIF paths are relative to the repository root. Running from the repository root with the project in a
      // subfolder passes that folder as the path; keep today's project-relative output when run inside the project.
      const relativeRoot = relative(process.cwd(), root);
      const sarifPrefix = relativeRoot && !relativeRoot.startsWith("..") && !isAbsolute(relativeRoot)
        ? relativeRoot.split(sep).join("/")
        : "";
      if (options.github) {
        const lines = reviewAnnotations(report, {
          detailFull: options.detail === "full",
          projectRoot: root,
        });
        writeOut(command, lines.length ? `${lines.join("\n")}\n` : "");
      } else if (options.sarif) {
        writeOut(command, `${JSON.stringify(toSarif(report, { prefix: sarifPrefix }), null, 2)}\n`);
      } else if (options.json) writeOut(command, `${JSON.stringify(options.onlyNew ? { ...report, delta: { new: delta.fresh, stillOpen: delta.open, fixed: delta.fixed, previous: delta.previous, first: delta.first } } : report, null, 2)}\n`);
      else if (options.onlyNew) writeOut(command, `${formatReviewSummary(report)}\n${formatDelta(delta, { noInfos: options.detail !== "full" })}`);
      else writeOut(command, formatReview(report, options.detail));
      const errors = report.categories.reduce((n, c) => n + c.errors, 0);
      if (errors > 0 || (options.minScore !== undefined && report.overall < options.minScore)) process.exitCode = 1;
    });
}
