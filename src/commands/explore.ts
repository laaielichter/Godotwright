import { existsSync, statSync } from "node:fs";
import { Command, InvalidArgumentError } from "commander";
import { GodotNotFoundError } from "../check/godot.js";
import { ScenarioError } from "../ci/scenario.js";
import { explore, loadRepros, replayRepros } from "../explore/explore.js";
import { formatExplore, formatReplay, formatRepros } from "../explore/format.js";
import { ExploreError, formatPlan, planExplore } from "../explore/plan.js";
import { PlayError } from "../play/play.js";
import { ProjectNotFoundError } from "../scan/scan.js";
import { SettingsError } from "../settings/edit.js";
import { collect, writeOut } from "./output.js";

interface Options {
  godot?: string;
  scene?: string;
  seeds?: number;
  seed?: number;
  frames?: number;
  action: string[];
  exclude: string[];
  always: string[];
  allow: string[];
  clicks: boolean;
  shrink: boolean;
  maxRuns?: number;
  maxFindings?: number;
  save?: boolean;
  plan?: boolean;
  list?: boolean;
  replay?: string | true;
  input?: string;
  timeout?: number;
  import: boolean;
  json?: boolean;
}

function whole(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new InvalidArgumentError("expected a whole number, 0 or more");
  return n;
}

/** For counts where 0 means nothing at all: refused, instead of quietly becoming the default. */
function positive(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new InvalidArgumentError("expected a whole number, 1 or more");
  return n;
}

export function exploreCommand(): Command {
  return new Command("explore")
    .description(
      'let a seeded monkey play the game headless and find what no scripted test thought of: it presses the input actions the scripts read and clicks the buttons on screen at random moments, watches for errors, crashes, hangs and claims that must always hold, and shrinks each failure to the smallest input that does it: explore --always "Player.health >= 0"',
    )
    .argument("[path]", "project directory (or any path inside it)", ".")
    .option("--godot <path>", "Godot binary (default: $GODOT, then PATH, then the usual install folders)")
    .option("--scene <res-path>", "the scene to start in (default: the main scene)")
    .option("--seeds <n>", "how many runs, each with its own seed (default 4, at most 200)", positive)
    .option("--seed <n>", "the first seed (default 1); the same seeds give the same runs", whole)
    .option("--frames <n>", "physics frames per run (default 600; exploring: 10 or more)", positive)
    .option("--action <name>", "press exactly these actions or events (Key:Space) instead of what the scripts read (repeatable)", collect, [])
    .option("--exclude <name>", "never press this action (repeatable)", collect, [])
    .option("--always <claim>", 'a claim that must hold on every frame, e.g. "Player.health >= 0" (repeatable)', collect, [])
    .option("--allow <text>", "an error whose message holds this text is known and does not count (repeatable)", collect, [])
    .option("--no-clicks", "do not click buttons")
    .option("--no-shrink", "report the monkey's own steps instead of the smallest input")
    .option("--max-runs <n>", "the most Godot runs in all (default 80, or twice the seeds when that is more)", positive)
    .option("--max-findings <n>", "how many different failures to shrink (default 3)", whole)
    .option("--save", "keep each failure's repro in .godotwright/explore/")
    .option("--plan", "only show what would be pressed and checked, from the files (no Godot)")
    .option("--list", "list the kept repros (no Godot)")
    .option("--replay [name]", "play the kept repros again (all, or those matching the name), or the timeline of --input; exit 1 while one still fails")
    .option("--input <timeline>", 'with --replay: play this timeline instead of a kept repro, "13 click /root/Menu/Start; 67 tap dash"')
    .option("--timeout <seconds>", "timeout of one run (default 120)", positive)
    .option("--no-import", "skip the import step (faster when .godot/ is up to date)")
    .option("--json", "print the result as JSON")
    .action(async (pathArg: string, options: Options, command: Command) => {
      let path = pathArg;
      // `explore --replay ./mygame`: --replay takes an optional name, so it took the project folder. A repro name is
      // letters, digits and dashes; a folder that exists is the project, and every kept repro is played.
      if (typeof options.replay === "string" && command.args.length === 0 && existsSync(options.replay) && statSync(options.replay).isDirectory()) {
        path = options.replay;
        options.replay = true;
      }
      const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
      const shared = {
        ...(options.scene ? { scene: options.scene } : {}),
        ...(options.always.length ? { always: options.always } : {}),
      };
      try {
        if (options.list) {
          const { repros, skipped } = loadRepros(path);
          writeOut(command, options.json ? json(repros) : formatRepros(repros, skipped));
          return;
        }
        const planOptions = {
          ...shared,
          ...(options.action.length ? { actions: options.action } : {}),
          ...(options.exclude.length ? { exclude: options.exclude } : {}),
          clicks: options.clicks,
        };
        if (options.plan) {
          const plan = planExplore(path, planOptions);
          writeOut(command, options.json ? json(plan) : formatPlan(plan));
          if (plan.problems.length || plan.unmapped.length) process.exitCode = 1;
          return;
        }
        const run = { godot: options.godot, import: options.import, ...(options.timeout !== undefined ? { timeoutMs: options.timeout * 1000 } : {}), ...(options.allow.length ? { allow: options.allow } : {}) };
        if (options.replay !== undefined || options.input !== undefined) {
          const results = await replayRepros(path, {
            ...run,
            ...shared,
            ...(typeof options.replay === "string" ? { name: options.replay } : {}),
            ...(options.input !== undefined ? { input: options.input } : {}),
            ...(options.frames !== undefined ? { frames: options.frames } : {}),
            ...(options.seed !== undefined ? { seed: options.seed } : {}),
          });
          writeOut(command, options.json ? json(results) : formatReplay(results));
          if (results.some((r) => !r.ok)) process.exitCode = 1;
          return;
        }
        const report = await explore(path, {
          ...run,
          ...planOptions,
          ...(options.seeds !== undefined ? { seeds: options.seeds } : {}),
          ...(options.seed !== undefined ? { seed: options.seed } : {}),
          ...(options.frames !== undefined ? { frames: options.frames } : {}),
          shrink: options.shrink,
          ...(options.maxRuns !== undefined ? { maxRuns: options.maxRuns } : {}),
          ...(options.maxFindings !== undefined ? { maxFindings: options.maxFindings } : {}),
          ...(options.save ? { save: true } : {}),
        });
        writeOut(command, options.json ? json(report) : formatExplore(report));
        if (!report.ok) process.exitCode = 1;
      } catch (error) {
        if (error instanceof GodotNotFoundError) {
          process.stderr.write("explore --plan and --list work without Godot.\n");
          process.exitCode = 2;
          throw error;
        }
        if (!(error instanceof ExploreError) && !(error instanceof PlayError) && !(error instanceof ProjectNotFoundError) && !(error instanceof ScenarioError) && !(error instanceof SettingsError)) throw error;
        process.stderr.write(`${error.message}\n`);
        process.exitCode = 1;
      }
    });
}
