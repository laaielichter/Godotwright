import { Command, InvalidArgumentError, Option } from "commander";
import { CaptureError, capture, formatCapture } from "../capture/capture.js";
import { GodotNotFoundError } from "../check/godot.js";
import { EditorInstallError, LIVE_ADDON, addonState, formatAddonState, formatInstall, formatUninstall, installAddon, uninstallAddon } from "../editor/install.js";
import { LiveError } from "../live/client.js";
import { formatLive, live, type InspectWhat, type LiveOptions } from "../live/live.js";
import { LookError, formatLook, look } from "../look/look.js";
import { PlayError } from "../play/play.js";
import { ProtectedPathError } from "../project/protect.js";
import { ProjectNotFoundError } from "../scan/scan.js";
import { SettingsError } from "../settings/edit.js";
import { collect, writeOut } from "./output.js";

function positive(value: string): number {
  const n = Number(value);
  if (value.trim() === "" || !Number.isFinite(n) || n <= 0) throw new InvalidArgumentError("expected a number above 0");
  return n;
}

function whole(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new InvalidArgumentError("expected a whole number above 0");
  return n;
}

async function guarded(command: Command, run: () => Promise<string> | string): Promise<void> {
  try {
    writeOut(command, await run());
  } catch (error) {
    if (error instanceof GodotNotFoundError) {
      process.exitCode = 2;
      throw error;
    }
    const known =
      error instanceof LiveError ||
      error instanceof LookError ||
      error instanceof CaptureError ||
      error instanceof PlayError ||
      error instanceof EditorInstallError ||
      error instanceof ProjectNotFoundError ||
      error instanceof SettingsError ||
      error instanceof ProtectedPathError;
    if (!known) throw error;
    process.stderr.write(`${(error as Error).message}\n`);
    process.exitCode = 1;
  }
}

interface Common {
  json?: boolean;
  instance?: number;
  timeout?: number;
}

const common = (o: Common): Partial<LiveOptions> => ({ ...(o.instance ? { instance: o.instance } : {}), ...(o.timeout ? { timeoutMs: o.timeout * 1000 } : {}) });

/** `godotwright live`: the game the user runs with F5, through the optional live addon. */
export function liveCommand(): Command {
  const cmd = new Command("live").description(
    "the game you run with F5, through the optional live addon: status, tree, perf (frame and GPU times), shot (the real frame), input. `live install` puts the addon in the project",
  );
  cmd
    .command("install")
    .description("copy the live addon to res://addons/godotwright_live/, enable it and add its autoload (journaled; safe to repeat). Exports leave it out")
    .argument("[path]", "project directory (or any path inside it)", ".")
    .option("--no-enable", "only copy the files; enable the plugin yourself in Project Settings > Plugins")
    .option("--json", "print the result as JSON")
    .action((path: string, o: { enable: boolean; json?: boolean }, c: Command) =>
      guarded(c, () => {
        const r = installAddon(path, { enable: o.enable }, LIVE_ADDON);
        return o.json ? `${JSON.stringify(r, null, 2)}\n` : formatInstall(r, LIVE_ADDON);
      }),
    );
  cmd
    .command("uninstall")
    .description("take the plugin and its autoload out of project.godot and remove the addon (journaled)")
    .argument("[path]", "project directory (or any path inside it)", ".")
    .option("--json", "print the result as JSON")
    .action((path: string, o: { json?: boolean }, c: Command) =>
      guarded(c, () => {
        const r = uninstallAddon(path, LIVE_ADDON);
        return o.json ? `${JSON.stringify(r, null, 2)}\n` : formatUninstall(r, LIVE_ADDON);
      }),
    );
  const op = (name: string, description: string) =>
    cmd
      .command(name)
      .description(description)
      .argument("[path]", "project directory (or any path inside it)", ".")
      .option("--instance <pid>", "which game, by process id, when several run", whole)
      .option("--timeout <seconds>", "how long to wait for the game", positive)
      .option("--json", "print the answer as JSON");
  op("status", "is the addon installed, and the game running: scene, renderer, GPU, fps").action((path: string, o: Common, c: Command) =>
    guarded(c, async () => {
      const state = addonState(path, LIVE_ADDON);
      try {
        const r = await live(path, { op: "status", ...common(o) });
        return o.json ? `${JSON.stringify({ addon: state, game: r }, null, 2)}\n` : `${formatAddonState(state, LIVE_ADDON)}${formatLive(r)}`;
      } catch (error) {
        if (!(error instanceof LiveError)) throw error;
        process.exitCode = 1;
        return o.json ? `${JSON.stringify({ addon: state, game: null, error: { code: error.code, message: error.message } }, null, 2)}\n` : `${formatAddonState(state, LIVE_ADDON)}live: ${error.message}\n`;
      }
    }),
  );
  op("inspect", "the live game's tree, values (--watch), layout, a ray, or its monitors")
    .addOption(new Option("--what <what>", "what to show").choices(["tree", "get", "layout", "ray", "monitors"]).default("tree"))
    .option("--root <node>", "tree, layout: start at this node")
    .option("--depth <n>", "tree: levels", whole)
    .option("--watch <expr>", "get: a value such as Player.position (repeatable)", collect, [])
    .option("--from <node-or-vector>", "ray: from")
    .option("--to <node-or-vector>", "ray: to")
    .action((path: string, o: Common & { what: InspectWhat; root?: string; depth?: number; watch: string[]; from?: string; to?: string }, c: Command) =>
      guarded(c, async () => {
        const r = await live(path, { op: "inspect", what: o.what, ...(o.root ? { root: o.root } : {}), ...(o.depth ? { depth: o.depth } : {}), watch: o.watch, ...(o.from ? { from: o.from } : {}), ...(o.to ? { to: o.to } : {}), ...common(o) });
        return o.json ? `${JSON.stringify(r, null, 2)}\n` : formatLive(r);
      }),
    );
  op("perf", "frame, process, physics and GPU times and draw calls of the last seconds, with spikes")
    .option("--seconds <s>", "seconds of frames (default 5, at most 20)", positive)
    .option("--wait", "measure the next seconds instead of the last")
    .option("--budget <ms>", "the frame budget in ms (default 16.7)", positive)
    .action((path: string, o: Common & { seconds?: number; wait?: boolean; budget?: number }, c: Command) =>
      guarded(c, async () => {
        const r = await live(path, { op: "perf", ...(o.seconds ? { seconds: o.seconds } : {}), wait: o.wait === true, ...(o.budget ? { budgetMs: o.budget } : {}), ...common(o) });
        return o.json ? `${JSON.stringify(r, null, 2)}\n` : formatLive(r);
      }),
    );
  op("shot", "a screenshot of the real frame, from the game's own renderer and GPU")
    .option("--scale <f>", "scale 0.1-1", positive)
    .action((path: string, o: Common & { scale?: number }, c: Command) =>
      guarded(c, async () => {
        const r = await live(path, { op: "screenshot", ...(o.scale ? { scale: o.scale } : {}), ...common(o) });
        return o.json ? `${JSON.stringify(r, null, 2)}\n` : formatLive(r);
      }),
    );
  op("input", 'play an input timeline in the live game, e.g. "0 press jump; 10 release jump"')
    .requiredOption("--timeline <steps>", "the steps, as godot_play takes them")
    .addOption(new Option("--then <what>", "afterwards").choices(["screenshot", "perf"]))
    .action((path: string, o: Common & { timeline: string; then?: "screenshot" | "perf" }, c: Command) =>
      guarded(c, async () => {
        const r = await live(path, { op: "input", input: o.timeline, ...(o.then ? { then: o.then } : {}), ...common(o) });
        return o.json ? `${JSON.stringify(r, null, 2)}\n` : formatLive(r);
      }),
    );
  return cmd;
}

/** `godotwright look`: render a scene (or look at the session or live game) and judge the frame. */
export function lookCommand(): Command {
  return new Command("look")
    .description("render a scene and judge how it looks: exposure, contrast, hidden or floating objects, scale, contact shadows, palette drift; a 0-100 score and an annotated PNG")
    .argument("[path]", "project directory (or any path inside it)", ".")
    .option("--scene <res-path>", "the scene (default: the main scene)")
    .addOption(new Option("--target <target>", "scene: render it once; session: the running session (started with --render); live: the game run with F5").choices(["scene", "session", "live"]).default("scene"))
    .option("--node <glob>", "only objects matching this name or path (repeatable)", collect, [])
    .option("--expect <claim>", 'a claim to check, e.g. "Crate grounded" or "score >= 70" (repeatable)', collect, [])
    .option("--width <px>", "frame width", whole)
    .option("--height <px>", "frame height", whole)
    .addOption(new Option("--renderer <r>", "compat (default) or project (the project's own renderer)").choices(["compat", "project"]))
    .option("--update-baseline", "write this frame's palette as the baseline")
    .option("--no-shadows", "skip the render without shadows")
    .option("--godot <path>", "Godot binary")
    .option("--json", "print the report as JSON")
    .action(
      (
        path: string,
        o: { scene?: string; target: "scene" | "session" | "live"; node: string[]; expect: string[]; width?: number; height?: number; renderer?: "compat" | "project"; updateBaseline?: boolean; shadows: boolean; godot?: string; json?: boolean },
        c: Command,
      ) =>
        guarded(c, async () => {
          const r = await look(path, {
            target: o.target,
            ...(o.scene ? { scene: o.scene } : {}),
            ...(o.node.length ? { nodes: o.node } : {}),
            ...(o.expect.length ? { expect: o.expect } : {}),
            ...(o.width ? { width: o.width } : {}),
            ...(o.height ? { height: o.height } : {}),
            ...(o.renderer ? { renderer: o.renderer } : {}),
            ...(o.godot ? { godot: o.godot } : {}),
            updateBaseline: o.updateBaseline === true,
            shadows: o.shadows,
          });
          if (r.claims?.some((x) => !x.ok)) process.exitCode = 1;
          return o.json ? `${JSON.stringify(r, null, 2)}\n` : formatLook(r);
        }),
    );
}

/** `godotwright capture`: record a scene with Movie Maker. */
export function captureCommand(): Command {
  return new Command("capture")
    .description("record a scene with Movie Maker: frames, a contact sheet, motion and pops, sound loudness, and an mp4 when ffmpeg is installed")
    .argument("[path]", "project directory (or any path inside it)", ".")
    .option("--scene <res-path>", "the scene (default: the main scene)")
    .option("--fps <n>", "frames per second (1-60, default 30)", whole)
    .option("--seconds <s>", "length (0.1-30, default 3)", positive)
    .option("--input <timeline>", 'input in frames of the recording, e.g. "10 press jump; 20 release jump"')
    .option("--width <px>", "frame width", whole)
    .option("--height <px>", "frame height", whole)
    .option("--no-video", "no mp4")
    .addOption(new Option("--renderer <r>", "compat (default) or project").choices(["compat", "project"]))
    .option("--godot <path>", "Godot binary")
    .option("--json", "print the report as JSON")
    .action(
      (
        path: string,
        o: { scene?: string; fps?: number; seconds?: number; input?: string; width?: number; height?: number; video: boolean; renderer?: "compat" | "project"; godot?: string; json?: boolean },
        c: Command,
      ) =>
        guarded(c, async () => {
          const r = await capture(path, {
            ...(o.scene ? { scene: o.scene } : {}),
            ...(o.fps ? { fps: o.fps } : {}),
            ...(o.seconds ? { seconds: o.seconds } : {}),
            ...(o.input ? { input: o.input } : {}),
            ...(o.width ? { width: o.width } : {}),
            ...(o.height ? { height: o.height } : {}),
            ...(o.renderer ? { renderer: o.renderer } : {}),
            ...(o.godot ? { godot: o.godot } : {}),
            video: o.video,
          });
          return o.json ? `${JSON.stringify(r, null, 2)}\n` : formatCapture(r);
        }),
    );
}
