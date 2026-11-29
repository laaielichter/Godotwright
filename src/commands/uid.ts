import { Command } from "commander";
import { OptionError } from "../project/options.js";
import { ProtectedPathError } from "../project/protect.js";
import { ProjectNotFoundError } from "../scan/scan.js";
import { formatUidSync, syncUids, UID_PRE_COMMIT_HOOK } from "../uid/sync.js";
import { writeOut } from "./output.js";

interface UidFlags {
  write?: boolean;
  check?: boolean;
  git: boolean;
  includeAddons?: boolean;
  json?: boolean;
  detail: string;
}

const HELP = `
Pairs each .uid file whose file is gone with the file that moved: git renames first (git mv, also committed ones),
then a case-only rename, then references that name the uid with the new path, then the content the file had at the
last commit, then the same name when the file declares what its references use. Two files that both fit, or one that
only has the name, are never guessed: they are listed to check by hand. A moved file the editor gave a new uid that
nothing uses gets the old one back. ext_resource paths and quoted res:// paths to the old place follow (the uid is
kept); scripts and shaders without a .uid get the uid their references use, or a new one, so every machine has the same.

Examples:
  godotwright uid sync                 # the plan (dry run)
  godotwright uid sync --write         # apply it; godotwright undo takes it back
  godotwright uid check                # exit 1 when anything is out of sync (CI, pre-commit)

Git pre-commit hook:
${UID_PRE_COMMIT_HOOK
  .trimEnd()
  .split("\n")
  .map((l) => `  ${l}`)
  .join("\n")}
`;

function withCommon(command: Command): Command {
  return command
    .argument("[path]", "project directory (or any path inside it)", ".")
    .option("--no-git", "do not ask git for renames and committed versions")
    .option("--include-addons", "also give scripts and shaders in res://addons/ without a .uid one")
    .option("--detail <level>", "brief (capped lists) or full", "brief")
    .option("--json", "print the result as JSON");
}

function run(path: string, o: UidFlags, command: Command, check: boolean): void {
  try {
    if (check && o.write) throw new OptionError("--check and --write cannot be used together");
    if (o.detail !== "brief" && o.detail !== "full") throw new OptionError(`--detail must be brief or full, not "${o.detail}"`);
    const report = syncUids(path, { ...(o.write ? { write: true } : {}), ...(o.git === false ? { git: false } : {}), ...(o.includeAddons ? { includeAddons: true } : {}) });
    writeOut(command, o.json ? `${JSON.stringify(report, null, 2)}\n` : formatUidSync(report, { check, limit: o.detail === "full" ? 100_000 : 40 }));
    if (check && !report.inSync) process.exitCode = 1;
  } catch (error) {
    if (!(error instanceof ProjectNotFoundError) && !(error instanceof OptionError) && !(error instanceof ProtectedPathError)) throw error;
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}

export function uidCommand(): Command {
  const sync = withCommon(
    new Command("sync").description(
      "move each .uid file left behind by a file moved outside the editor next to that file, point ext_resource and res:// paths at the new place (uid kept), give scripts and shaders without a .uid one, and report uid clashes and references to uids no file has. Shows the plan; --write applies it",
    ),
  )
    .option("--write", "apply the plan through the undo journal (default: only show it)")
    .option("--check", "write nothing; exit with 1 when anything is out of sync")
    .action((path: string, o: UidFlags, command: Command) => run(path, o, command, o.check === true));
  const check = withCommon(new Command("check").description("write nothing; list what is out of sync and exit with 1 when anything is (for CI and a pre-commit hook)")).action(
    (path: string, o: UidFlags, command: Command) => run(path, o, command, true),
  );
  return new Command("uid")
    .description("keep the .uid files of Godot 4.4+ next to their scripts and shaders after files moved outside the editor (git mv, an IDE, an agent); sync (default) or check")
    .addCommand(sync, { isDefault: true })
    .addCommand(check)
    .addHelpText("after", HELP);
}
