import { Command } from "commander";
import { apiCommand } from "./commands/api.js";
import { checkCommand } from "./commands/check.js";
import { ciCommand, scenarioCommand } from "./commands/ci.js";
import { collectorCommand } from "./commands/collector.js";
import { doctorCommand } from "./commands/doctor.js";
import { dreamCommand } from "./commands/dream.js";
import { codeCommand } from "./commands/code.js";
import { exportCommand } from "./commands/export.js";
import { undoCommand } from "./commands/undo.js";
import { debugCommand } from "./commands/debug.js";
import { depsCommand } from "./commands/deps.js";
import { bisectCommand } from "./commands/bisect.js";
import { diffCommand } from "./commands/diff.js";
import { impactCommand } from "./commands/impact.js";
import { animationCommand } from "./commands/animation.js";
import { editorCommand } from "./commands/editor.js";
import { captureCommand, liveCommand, lookCommand } from "./commands/live.js";
import { feelCommand, playtestCommand, soundCommand } from "./commands/playfeel.js";
import { formatCommand } from "./commands/format.js";
import { mergeCommand } from "./commands/merge.js";
import { metricsCommand } from "./commands/metrics.js";
import { newCommand, presetCommand, translationsCommand } from "./commands/scaffold.js";
import { tilemapCommand } from "./commands/tilemap.js";
import { collisionsCommand } from "./commands/collisions.js";
import { worldCommand } from "./commands/world.js";
import { savesCommand } from "./commands/saves.js";
import { netplayCommand } from "./commands/netplay.js";
import { leaksCommand } from "./commands/leaks.js";
import { logsCommand } from "./commands/logs.js";
import { perfCommand } from "./commands/perf.js";
import { gameCommand, sessionCommand } from "./commands/session.js";
import { fixCommand } from "./commands/fix.js";
import { hookCommand } from "./commands/hook.js";
import { learnCommand } from "./commands/learn.js";
import { lessonsCommand } from "./commands/lessons.js";
import { mcpCommand } from "./commands/mcp.js";
import { modelCommand } from "./commands/model.js";
import { assetCommand } from "./commands/asset.js";
import { reviewCommand } from "./commands/review.js";
import { migrateCommand } from "./commands/migrate.js";
import { usagesCommand } from "./commands/usages.js";
import { renameCommand } from "./commands/rename.js";
import { uidCommand } from "./commands/uid.js";
import { projectCommand } from "./commands/project.js";
import { resourceCommand } from "./commands/resource.js";
import { sceneCommand } from "./commands/scene.js";
import { testCommand } from "./commands/test.js";
import { exploreCommand } from "./commands/explore.js";
import { playCommand } from "./commands/play.js";
import { screenshotCommand } from "./commands/screenshot.js";
import { shadersCommand } from "./commands/shaders.js";
import { scanCommand } from "./commands/scan.js";
import { setupCommand } from "./commands/setup.js";
import { shaderCommand } from "./commands/shader.js";
import { docsCommand } from "./commands/docs.js";
import { maybeShare, takeShareNotice } from "./learn/share.js";
import { NEWEST_GODOT, VERSION } from "./version.js";

export function createProgram(): Command {
  return withPathOption(new Command()
    .name("godotwright")
    .description(
      `AAA coding toolkit for Godot 4 (up to ${NEWEST_GODOT}). Makes any coding agent better at Godot.`,
    )
    .version(VERSION, "-v, --version", "print the version")
    .helpOption("-h, --help", "show help")
    .showHelpAfterError()
    // Options belong to the command they follow, so `export --preset` and `export run --preset` stay apart.
    .enablePositionalOptions()
    .addCommand(scanCommand())
    .addCommand(checkCommand())
    .addCommand(shadersCommand())
    .addCommand(testCommand())
    .addCommand(playCommand())
    .addCommand(exploreCommand())
    .addCommand(debugCommand())
    .addCommand(perfCommand())
    .addCommand(leaksCommand())
    .addCommand(sessionCommand())
    .addCommand(gameCommand())
    .addCommand(logsCommand())
    .addCommand(scenarioCommand())
    .addCommand(ciCommand())
    .addCommand(screenshotCommand())
    .addCommand(apiCommand())
    .addCommand(reviewCommand())
    .addCommand(shaderCommand())
    .addCommand(migrateCommand())
    .addCommand(fixCommand())
    .addCommand(doctorCommand())
    .addCommand(exportCommand())
    .addCommand(codeCommand())
    .addCommand(undoCommand())
    .addCommand(depsCommand())
    .addCommand(diffCommand())
    .addCommand(impactCommand())
    .addCommand(mergeCommand())
    .addCommand(bisectCommand())
    .addCommand(editorCommand())
    .addCommand(liveCommand())
    .addCommand(lookCommand())
    .addCommand(captureCommand())
    .addCommand(feelCommand())
    .addCommand(soundCommand())
    .addCommand(playtestCommand())
    .addCommand(formatCommand())
    .addCommand(metricsCommand())
    .addCommand(tilemapCommand())
    .addCommand(animationCommand())
    .addCommand(newCommand())
    .addCommand(presetCommand())
    .addCommand(translationsCommand())
    .addCommand(collisionsCommand())
    .addCommand(worldCommand())
    .addCommand(savesCommand())
    .addCommand(netplayCommand())
    .addCommand(usagesCommand())
    .addCommand(renameCommand())
    .addCommand(uidCommand())
    .addCommand(projectCommand())
    .addCommand(sceneCommand())
    .addCommand(resourceCommand())
    .addCommand(modelCommand())
    .addCommand(assetCommand())
    .addCommand(setupCommand())
    .addCommand(mcpCommand())
    .addCommand(learnCommand())
    .addCommand(lessonsCommand())
    .addCommand(dreamCommand())
    .addCommand(collectorCommand())
    .addCommand(hookCommand())
    .addCommand(docsCommand())
    .hook("postAction", async (_program, action) => {
      // The MCP server keeps running and shares on its own; learn commands manage sharing.
      if (action.name() === "mcp" || action.name() === "hook" || ["learn", "collector"].includes(action.parent?.name() ?? "")) return;
      const notice = takeShareNotice();
      if (notice) process.stderr.write(`\n${notice}\n`);
      await maybeShare();
    }));
}

/**
 * Every command that takes the project as a `[path]` argument also takes `--path <dir>`, as `format` and the
 * commands with file arguments do, so `check --path game` and `check game` mean the same.
 */
export function withPathOption(program: Command): Command {
  const visit = (cmd: Command): void => {
    const index = cmd.registeredArguments.findIndex((a) => a.name() === "path");
    if (index >= 0 && !cmd.options.some((o) => o.long === "--path")) {
      cmd.option("--path <dir>", "the same as the path argument");
      cmd.hook("preAction", (self) => {
        const value = self.getOptionValue("path") as string | undefined;
        if (value === undefined) return;
        if (self.args.length > index && self.args[index] !== value) self.error(`error: give the path once: as an argument (${self.args[index]}) or with --path (${value})`);
        self.processedArgs[index] = value;
      });
    }
    for (const sub of cmd.commands) visit(sub);
  };
  visit(program);
  return program;
}
