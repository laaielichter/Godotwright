import { Command, InvalidArgumentError } from "commander";
import { formatDiagnostic } from "../check/log.js";
import { LogCursorError } from "../logs/follow.js";
import { formatGameLog, gameLogData, logProblem, readGameLog, waitGameLog, type GameLogReport } from "../logs/logs.js";
import { ProjectNotFoundError } from "../scan/scan.js";
import { writeOut } from "./output.js";

function seconds(value: string): number {
  const n = Number(value);
  if (value.trim() === "" || !Number.isFinite(n) || n < 0 || n > 86_400) throw new InvalidArgumentError("expected seconds from 0 to 86400");
  return n;
}

function count(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 1000) throw new InvalidArgumentError("expected a whole number from 1 to 1000");
  return n;
}

/** What a follow step prints: the new runs and their errors, nothing when nothing happened. */
function followLines(r: GameLogReport): string[] {
  const out: string[] = [...r.notes];
  const now = new Date().toTimeString().slice(0, 8);
  for (const run of r.runs) {
    if (run.tool) continue;
    if (!run.continued) out.push(`${now} new run: ${run.file}`);
    for (const d of run.diagnostics) out.push(formatDiagnostic(d));
  }
  return out;
}

export function logsCommand(): Command {
  return new Command("logs")
    .description(
      "the errors of a game run from the editor (F5/F6) or any other way, read from the log file the game writes (user://logs/godot.log): each with res://file:line, the function and the GDScript call chain, and the lessons for it. Finds user:// as Godot does (project name, custom user dir, the OS folder). Pass the printed `since` cursor next time for only what is new; new runs and rotated logs are followed. Exit code 1 when the game logged errors or the log cannot be read",
    )
    .argument("[path]", "project directory (or any path inside it)", ".")
    .option("--since <cursor>", "the cursor the last call printed (next: --since ...): only what the game logged after it")
    .option("--wait <seconds>", "wait up to this long for an error or warning to appear", seconds)
    .option("--follow", "keep reading and print new errors as the game logs them, until Ctrl+C")
    .option("--duration <seconds>", "with --follow: stop after this many seconds", seconds)
    .option("--user-dir <dir>", "the folder user:// is, when the game runs as another user, in WSL, in a container or in a Flatpak (a Flathub editor's sandbox is found by itself on Linux)")
    .option("--where", "also print where user:// and the log are, and the settings that decide it")
    .option("--limit <n>", "errors and warnings to list", count, 40)
    .option("--json", "print the result as JSON")
    .action(async (path: string, options: { since?: string; wait?: number; follow?: boolean; duration?: number; userDir?: string; where?: boolean; limit: number; json?: boolean }, command: Command) => {
      try {
        const base = { ...(options.since ? { since: options.since } : {}), ...(options.userDir ? { userDir: options.userDir } : {}) };
        const report = options.wait ? await waitGameLog(path, { ...base, waitMs: options.wait * 1000 }) : readGameLog(path, base);
        writeOut(command, options.json ? `${JSON.stringify(gameLogData(report), null, 2)}\n` : formatGameLog(report, { limit: options.limit, where: options.where === true, nextLabel: "--since" }));
        // --follow waits for a log the game has not written yet (start it, then press F5); only file logging that is off
        // ends it at once.
        const follows = options.follow === true && report.location.enabled;
        if ((logProblem(report) && !follows) || report.diagnostics.some((d) => d.severity === "error")) process.exitCode = 1;
        if (!follows) return;
        const until = options.duration === undefined ? Infinity : Date.now() + options.duration * 1000;
        let since = report.next;
        let seen = report.exists;
        while (Date.now() < until) {
          await new Promise((resolve) => setTimeout(resolve, Math.min(500, Math.max(0, until - Date.now()))));
          const step = readGameLog(path, { ...base, since });
          since = step.next;
          seen ||= step.exists;
          const lines = followLines(step);
          if (lines.length) writeOut(command, options.json ? `${JSON.stringify(gameLogData(step))}\n` : `${lines.join("\n")}\n`);
          if (step.diagnostics.some((d) => d.severity === "error")) process.exitCode = 1;
        }
        // No log the whole time: it could not be read.
        if (!seen) process.exitCode = 1;
        if (!options.json) writeOut(command, `next: --since ${since}\n`);
      } catch (error) {
        if (!(error instanceof LogCursorError) && !(error instanceof ProjectNotFoundError)) throw error;
        process.stderr.write(`${error.message}\n`);
        process.exitCode = 1;
      }
    });
}
