import { Command, InvalidArgumentError, Option } from "commander";
import { GodotNotFoundError } from "../check/godot.js";
import { FEEL_PROBES, FeelError, feel, type FeelProbe } from "../feel/feel.js";
import { formatFeel } from "../feel/format.js";
import { FeelConfigError, GENRES, type Genre } from "../feel/targets.js";
import { PlayError } from "../play/play.js";
import { formatPlaytest } from "../playtest/format.js";
import { PlaytestError, playtest, type PlaytestOp } from "../playtest/playtest.js";
import { ProtectedPathError } from "../project/protect.js";
import { ProjectNotFoundError } from "../scan/scan.js";
import { SoundError, formatSound, sound, type SoundOp } from "../sound/sound.js";
import { PRESETS, type Preset, type SynthParams } from "../sound/synth.js";
import { WireError } from "../sound/wire.js";
import { OggError } from "../sound/ogg.js";
import { WavError } from "../sound/wav.js";
import { collect, writeOut } from "./output.js";

/** godotwright feel, sound and playtest: how the game plays and sounds. */

function whole(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new InvalidArgumentError("expected a whole number above 0");
  return n;
}

function integer(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n)) throw new InvalidArgumentError("expected a whole number");
  return n;
}

function number(value: string): number {
  const n = Number(value);
  if (value.trim() === "" || !Number.isFinite(n)) throw new InvalidArgumentError("expected a number");
  return n;
}

/** Runs a command; a result that should fail CI sets exit code 1. Godot missing is exit code 2. */
async function guarded(command: Command, run: () => Promise<{ text: string; failed: boolean }>): Promise<void> {
  try {
    const r = await run();
    writeOut(command, r.text);
    if (r.failed) process.exitCode = 1;
  } catch (error) {
    if (error instanceof GodotNotFoundError) {
      process.exitCode = 2;
      throw error;
    }
    const known = [FeelError, FeelConfigError, PlaytestError, SoundError, WireError, OggError, WavError, PlayError, ProjectNotFoundError, ProtectedPathError].some((E) => error instanceof E);
    if (!known) throw error;
    process.stderr.write(`${(error as Error).message}\n`);
    process.exitCode = 1;
  }
}

function actionsOf(o: { left?: string; right?: string; jump?: string; hit?: string }) {
  const a = { ...(o.left ? { left: o.left } : {}), ...(o.right ? { right: o.right } : {}), ...(o.jump ? { jump: o.jump } : {}), ...(o.hit ? { hit: o.hit } : {}) };
  return Object.keys(a).length ? { actions: a } : {};
}

export function feelCommand(): Command {
  return new Command("feel")
    .description("measure how a character controller feels: latency, acceleration, the jump arc, coyote time and jump buffer in frames, camera and hit-stop, against a genre's ranges (exit 1 when a metric is off target)")
    .argument("[path]", "project directory (or any path inside it)", ".")
    .option("--actor <scene-or-node>", "the actor's res:// scene, or a node in --scene (default: found)")
    .option("--scene <res-path>", "the level the actor is in (default: the main scene)")
    .addOption(new Option("--genre <genre>", "targets to judge against").choices([...GENRES]))
    .option("--probe <probe>", `what to measure, repeatable (${FEEL_PROBES.join(", ")})`, collect)
    .option("--left <action>", "the move-left action")
    .option("--right <action>", "the move-right action")
    .option("--jump <action>", "the jump action")
    .option("--hit <action>", "the attack action (for hit-stop)")
    .option("--tile <units>", "tile size, for the apex in tiles", number)
    .option("--display", "also measure frame pacing and GPU time on a screen")
    .option("--save <name>", "save the jump as a regression scenario")
    .option("--overwrite", "replace a saved scenario of that name")
    .option("--godot <path>", "Godot binary")
    .option("--timeout <seconds>", "timeout per Godot run", whole)
    .option("--json", "print the report as JSON")
    .action(
      (
        path: string,
        o: { actor?: string; scene?: string; genre?: Genre; probe?: string[]; left?: string; right?: string; jump?: string; hit?: string; tile?: number; display?: boolean; save?: string; overwrite?: boolean; godot?: string; timeout?: number; json?: boolean },
        c: Command,
      ) =>
        guarded(c, async () => {
          const bad = (o.probe ?? []).find((p) => !FEEL_PROBES.includes(p as FeelProbe));
          if (bad) throw new FeelError(`unknown probe ${bad}: one of ${FEEL_PROBES.join(", ")}`);
          const r = await feel(path, {
            ...(o.actor ? { actor: o.actor } : {}),
            ...(o.scene ? { scene: o.scene } : {}),
            ...(o.genre ? { genre: o.genre } : {}),
            ...(o.probe?.length ? { probes: o.probe as FeelProbe[] } : {}),
            ...actionsOf(o),
            ...(o.tile ? { tile: o.tile } : {}),
            ...(o.display ? { display: true } : {}),
            ...(o.save ? { save: o.save } : {}),
            ...(o.overwrite ? { overwrite: true } : {}),
            ...(o.godot ? { godot: o.godot } : {}),
            ...(o.timeout ? { timeoutMs: o.timeout * 1000 } : {}),
          });
          return { text: o.json ? `${JSON.stringify(r, null, 2)}\n` : formatFeel(r), failed: r.failed };
        }),
    );
}

function paramsOf(list: string[] | undefined): Partial<SynthParams> | undefined {
  if (!list?.length) return undefined;
  const out: Record<string, string | number> = {};
  for (const item of list) {
    const eq = item.indexOf("=");
    if (eq <= 0) throw new SoundError(`--param ${item}: write name=value, e.g. freq=440`);
    const value = item.slice(eq + 1);
    out[item.slice(0, eq)] = Number.isFinite(Number(value)) && value.trim() !== "" ? Number(value) : value;
  }
  return out as Partial<SynthParams>;
}

export function soundCommand(): Command {
  return new Command("sound")
    .description("game sound: scan (silent events, broken players, buses; no Godot), measure (.wav loudness, peak, clipping, lead-in; .ogg with --render), generate (a seeded sound effect from a preset), wire (add a player and a play() line)")
    .argument("<op>", "scan, measure, generate or wire")
    .argument("[path]", "project directory (or any path inside it)", ".")
    .option("--file <res-path>", "measure: a file or folder, repeatable (default every .wav and .ogg)", collect)
    .option("--render", "measure: render .ogg files with Godot for their loudness")
    .addOption(new Option("--preset <preset>", "generate: the kind of sound").choices([...PRESETS]))
    .option("--seed <n>", "generate: the variation (default 1)", integer)
    .option("--param <name=value>", "generate: a synth parameter over the preset, repeatable (freq=440, slide=-3, wave=noise)", collect)
    .option("--peak <dbtp>", "generate: true-peak target (default -3)", number)
    .option("--out <res-path>", "generate: the .wav to write (default res://audio/sfx/<preset>_<seed>.wav)")
    .option("--overwrite", "generate: replace an existing file")
    .option("--scene <res-path>", "wire: the scene")
    .option("--parent <node>", "wire: the node the player goes under (default the root)")
    .option("--name <name>", "wire: the player's name, e.g. JumpSound")
    .option("--stream <res-path>", "wire: the sound file")
    .addOption(new Option("--type <type>", "wire: the player type").choices(["AudioStreamPlayer", "AudioStreamPlayer2D", "AudioStreamPlayer3D"]))
    .option("--bus <bus>", "wire: the bus")
    .option("--function <name>", "wire: the function of the parent's script that plays it")
    .option("--after <text>", "wire: put play() after the first line of the function containing this")
    .option("--write", "generate and wire: write the files (default: dry run)")
    .option("--godot <path>", "Godot binary (measure --render)")
    .option("--json", "print the report as JSON")
    .action(
      (
        op: string,
        path: string,
        o: {
          file?: string[];
          render?: boolean;
          preset?: Preset;
          seed?: number;
          param?: string[];
          peak?: number;
          out?: string;
          overwrite?: boolean;
          scene?: string;
          parent?: string;
          name?: string;
          stream?: string;
          type?: "AudioStreamPlayer" | "AudioStreamPlayer2D" | "AudioStreamPlayer3D";
          bus?: string;
          function?: string;
          after?: string;
          write?: boolean;
          godot?: string;
          json?: boolean;
        },
        c: Command,
      ) =>
        guarded(c, async () => {
          if (!["scan", "measure", "generate", "wire"].includes(op)) throw new SoundError(`unknown op ${op}: scan, measure, generate or wire`);
          if (op === "wire" && (!o.scene || !o.name || !o.stream)) throw new SoundError("sound wire needs --scene, --name and --stream");
          const params = paramsOf(o.param);
          const r = await sound(path, {
            op: op as SoundOp,
            ...(o.file ? { files: o.file } : {}),
            ...(o.render ? { render: true } : {}),
            ...(o.godot ? { godot: o.godot } : {}),
            ...(o.preset ? { preset: o.preset } : {}),
            ...(o.seed !== undefined ? { seed: o.seed } : {}),
            ...(params ? { params } : {}),
            ...(o.peak !== undefined ? { peak: o.peak } : {}),
            ...(o.out ? { out: o.out } : {}),
            ...(o.overwrite ? { overwrite: true } : {}),
            ...(o.write ? { write: true } : {}),
            ...(op === "wire"
              ? { wire: { scene: o.scene!, name: o.name!, stream: o.stream!, ...(o.parent ? { parent: o.parent } : {}), ...(o.type ? { type: o.type } : {}), ...(o.bus ? { bus: o.bus } : {}), ...(o.function ? { function: o.function } : {}), ...(o.after ? { after: o.after } : {}) } }
              : {}),
          });
          const failed = (r.op === "scan" && r.scan.issues.some((i) => i.severity !== "info")) || (r.op === "measure" && (r.measure.sounds.some((s) => s.problems.length > 0) || r.measure.spread.length > 0));
          return { text: o.json ? `${JSON.stringify(r, null, 2)}\n` : `${formatSound(r)}\n`, failed };
        }),
    );
}

export function playtestCommand(): Command {
  return new Command("playtest")
    .description("play a 2D level to its goal with the real controls: completable or not, frames to the goal, where the player gets stuck, soft locks, with a map (exit 1 when not completable)")
    .argument("[path]", "project directory (or any path inside it)", ".")
    .addOption(new Option("--op <op>", "run (default), plan (no Godot) or replay").choices(["run", "plan", "replay"]))
    .option("--scene <res-path>", "the level (default: the main scene)")
    .option("--actor <node>", "the player's node (default: group player, else the first CharacterBody)")
    .option("--goal <goal>", "reach:<node>, reach:group:<g>, collect:<group>, signal:<Node>.<signal>, until:<condition>; repeatable", collect)
    .option("--frames <n>", "frames to play at most (default 3600)", whole)
    .option("--seed <n>", "seed for the pilot's choices", integer)
    .option("--reach <up,across>", "jump reach in cells (default measured with feel)")
    .option("--left <action>", "the move-left action")
    .option("--right <action>", "the move-right action")
    .option("--jump <action>", "the jump action")
    .option("--input <timeline>", "replay: the timeline to play")
    .option("--save <name>", "save the run as a scenario")
    .option("--shrink", "shrink the recording before saving")
    .option("--overwrite", "replace a saved scenario")
    .option("--godot <path>", "Godot binary")
    .option("--timeout <seconds>", "timeout per Godot run", whole)
    .option("--json", "print the report as JSON")
    .action(
      (
        path: string,
        o: { op?: PlaytestOp; scene?: string; actor?: string; goal?: string[]; frames?: number; seed?: number; reach?: string; left?: string; right?: string; jump?: string; input?: string; save?: string; shrink?: boolean; overwrite?: boolean; godot?: string; timeout?: number; json?: boolean },
        c: Command,
      ) =>
        guarded(c, async () => {
          let reach: { up: number; across: number } | undefined;
          if (o.reach) {
            const m = /^(\d+)\s*,\s*(\d+)$/.exec(o.reach);
            if (!m) throw new PlaytestError("--reach is up,across in cells, e.g. 3,5");
            reach = { up: Number(m[1]), across: Number(m[2]) };
          }
          const r = await playtest(path, {
            ...(o.op ? { op: o.op } : {}),
            ...(o.scene ? { scene: o.scene } : {}),
            ...(o.actor ? { actor: o.actor } : {}),
            ...(o.goal?.length ? { goals: o.goal } : {}),
            ...(o.frames ? { frames: o.frames } : {}),
            ...(o.seed !== undefined ? { seed: o.seed } : {}),
            ...(reach ? { reach } : {}),
            ...actionsOf(o),
            ...(o.input ? { input: o.input } : {}),
            ...(o.save ? { save: o.save } : {}),
            ...(o.shrink ? { shrink: true } : {}),
            ...(o.overwrite ? { overwrite: true } : {}),
            ...(o.godot ? { godot: o.godot } : {}),
            ...(o.timeout ? { timeoutMs: o.timeout * 1000 } : {}),
          });
          const failed = r.verdict === "not completable" || r.verdict === "blocked" || r.softlocks.length > 0 || (r.saved !== undefined && !r.saved.ok);
          return { text: o.json ? `${JSON.stringify(r, null, 2)}\n` : formatPlaytest(r), failed };
        }),
    );
}
