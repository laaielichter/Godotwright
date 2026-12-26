import { existsSync, statSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { Command, InvalidArgumentError, Option } from "commander";
import { findProjectRoot, fromResPath, isInside, toResPath } from "../project/files.js";
import { assertPathExists, ProjectNotFoundError } from "../scan/scan.js";
import { toSarif } from "../review/sarif.js";
import { reviewAnnotations } from "../review/annotations.js";
import { checkView, inView, isNarrowed, narrowReport, SEVERITIES, showsInfos, viewLabel, type FindingView } from "../review/control.js";
import { formatDelta, reviewDelta } from "../review/delta.js";
import { reviewScope } from "../review/review.js";
import { formatControls, formatReview, formatReviewSummary } from "../review/format.js";
import { CATEGORIES, type Category, type Severity } from "../review/rules.js";
import { reviewLearning } from "../learn/hooks.js";
import type { Detail } from "../scan/format.js";
import { BASE_FILES_HELP, BASE_HELP, collect, parseNumber, writeOut } from "./output.js";

/** A repeatable option with fixed choices; a wrong value gets commander's own "Allowed choices are ..." message. */
export function choiceOption<T extends string>(flags: string, description: string, choices: readonly T[]): Option {
  return new Option(flags, description).choices(choices).argParser((value: string, previous: T[] | undefined) => {
    if (!(choices as readonly string[]).includes(value)) throw new InvalidArgumentError(`Allowed choices are ${choices.join(", ")}.`);
    return [...(previous ?? []), value as T];
  });
}

interface ReviewCliOptions {
  detail: Detail;
  includeAddons?: boolean;
  base: string[];
  baseFiles: string[];
  onlyNew?: boolean;
  remember?: boolean;
  target?: string;
  from?: string;
  minScore?: number;
  json?: boolean;
  sarif?: boolean;
  github?: boolean;
  rule: string[];
  category?: Category[];
  severity?: Severity[];
}

export function reviewCommand(): Command {
  return new Command("review")
    .description("AAA review without Godot: API correctness, performance, code quality and structure, with scores")
    .argument("[paths...]", "project directory (or any path inside it); name .gd/.tscn files (paths or res:// paths) to see only their findings (the scores stay for the whole project)")
    .addOption(new Option("-d, --detail <level>", "output detail").choices(["brief", "full"]).default("brief"))
    .option("--include-addons", "also review scripts in res://addons/ (a file named there is always reviewed)")
    .option("--base <dir>", BASE_HELP, collect, [])
    .option("--base-files <file>", BASE_FILES_HELP, collect, [])
    .option("--only-new", "show only findings that are new since the last review of this project, the rest as one line each (the memory is in Godotwright's state folder, not in the project)")
    .option("--no-remember", "do not keep this review as the memory --only-new compares with: the command writes no file at all with GODOTWRIGHT_LEARN=0")
    .option("--rule <id>", "show only findings of this rule, e.g. api/infer-variant (repeatable; the scores stay for the whole project)", collect, [])
    .addOption(choiceOption("--category <name>", "show only findings of this category (repeatable)", CATEGORIES))
    .addOption(choiceOption("--severity <level>", "show only findings of this severity (repeatable)", SEVERITIES))
    .option("--target <version>", "Godot release to check against, 4.0 to 4.8 (default: the one the project is on): what would break there")
    .option("--from <version>", "release the project comes from (default: the version saved in project.godot)")
    .option("--min-score <score>", "exit with code 1 when the overall score is lower", parseNumber)
    .option("--json", "print the report as JSON")
    .option("--sarif", "print the report as SARIF 2.1.0, for GitHub code scanning (findings inline on pull requests)")
    .option("--github", "print findings as GitHub Actions workflow annotations (no code-scanning permission needed)")
    .action((named: string[], options: ReviewCliOptions, command: Command) => {
      const paths = fromResPaths(named);
      // A path that is not there is an error, not a silent "review the project around it".
      paths.forEach(assertPathExists);
      const files = paths.filter((p) => statSync(p).isFile());
      const path = paths.find((p) => !files.includes(p)) ?? (files[0] ? dirname(resolve(files[0])) : ".");
      // Named files, rules, categories and severities narrow the findings shown, not the review: scores, counts and
      // the exit code stay those of the whole project.
      const root = findProjectRoot(path) ?? path;
      const focus = files.map((f) => toResPath(root, resolve(f)));
      const view: FindingView = { files: focus, rules: options.rule, categories: options.category ?? [], severities: options.severity ?? [] };
      // A typo in a rule id is an error with a "did you mean", not an empty list.
      checkView(view);
      // A file named in res://addons/ is reviewed even without --include-addons: no findings for a file that was never
      // looked at would read as a clean bill. Only that file: the rest of res://addons/ stays out of the scores.
      const scope = { includeAddons: options.includeAddons === true, alsoInScope: focus.filter((f) => f.startsWith("res://addons/")) };
      const full = reviewLearning(path, { ...scope, base: options.base, baseFiles: options.baseFiles, target: options.target, from: options.from });
      const report = narrowReport(full, view);
      const narrowed = isNarrowed(view);
      // A rule named, or infos asked for: brief output lists its infos too (otherwise they would all be "+N more").
      const infos = options.detail === "full" || showsInfos(view);
      if (narrowed && !options.json && !options.sarif && !options.github) writeOut(command, `findings shown only for: ${viewLabel(view)} (scores are for the whole project)\n`);
      // The memory of --only-new is the whole project, whatever is shown: the next review without a filter compares
      // with all of it. A named addon file is compared and remembered by itself, so the next review without it does
      // not count its findings as fixed.
      const whole = reviewDelta(path, full, { reviewed: reviewScope(scope), ...(options.remember === false ? { remember: false } : {}) });
      const keep = inView(view);
      const delta = narrowed ? { ...whole, fresh: whole.fresh.filter(keep), open: whole.open.filter(keep) } : whole;
      // SARIF paths are relative to the repository root. Running from the repository root with the project in a
      // subfolder passes that folder as the path; keep today's project-relative output when run inside the project.
      const relativeRoot = relative(process.cwd(), root);
      const sarifPrefix = relativeRoot && isInside(process.cwd(), root)
        ? relativeRoot.split(sep).join("/")
        : "";
      if (options.github) {
        const lines = reviewAnnotations(report, {
          detailFull: infos,
          projectRoot: root,
        });
        writeOut(command, lines.length ? `${lines.join("\n")}\n` : "");
      } else if (options.sarif) {
        writeOut(command, `${JSON.stringify(toSarif(report, { prefix: sarifPrefix }), null, 2)}\n`);
      } else if (options.json) {
        const json = {
          ...report,
          ...(narrowed ? { shown: viewJson(view) } : {}),
          ...(options.onlyNew ? { delta: { new: delta.fresh, stillOpen: delta.open, fixed: delta.fixed, previous: delta.previous, first: delta.first } } : {}),
        };
        writeOut(command, `${JSON.stringify(json, null, 2)}\n`);
      } else if (options.onlyNew) {
        const controls = formatControls(report).map((line) => `${line}\n`).join("");
        writeOut(command, `${formatReviewSummary(report)}\n${formatDelta(delta, { noInfos: !infos })}${controls}`);
      } else writeOut(command, formatReview(report, options.detail, { infos }));
      const errors = full.categories.reduce((n, c) => n + c.errors, 0);
      if (errors > 0 || (options.minScore !== undefined && full.overall < options.minScore)) process.exitCode = 1;
    });
}

/**
 * Paths as the file system has them: a `res://` path is a file of the project around the directory named (or the
 * working directory), as Godot names it.
 */
function fromResPaths(paths: string[]): string[] {
  if (!paths.some((p) => p.startsWith("res://"))) return paths;
  const dir = paths.find((p) => !p.startsWith("res://")) ?? ".";
  assertPathExists(dir);
  const root = findProjectRoot(dir);
  if (!root) throw Object.assign(new ProjectNotFoundError(dir), { message: `${paths.find((p) => p.startsWith("res://"))}: a res:// path needs a project (no project.godot in ${resolve(dir)} or above)` });
  return paths.map((p) => {
    if (!p.startsWith("res://")) return p;
    const local = fromResPath(root, p);
    if (!isInside(root, local) || !existsSync(local)) throw Object.assign(new ProjectNotFoundError(p), { message: `${p}: no such file in the project (${root})` });
    return local;
  });
}

/** The view in --json: only the lists that narrow it. */
function viewJson(view: FindingView): FindingView {
  return Object.fromEntries(Object.entries(view).filter(([, list]) => Array.isArray(list) && list.length)) as FindingView;
}
