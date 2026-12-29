import { createInterface } from "node:readline/promises";
import { Command, InvalidArgumentError } from "commander";
import { GodotNotFoundError } from "../check/godot.js";
import { debugScene, formatDebug } from "../debug/debug.js";
import { splitList } from "../debug/breakpoints.js";
import { DebugLinkError } from "../debug/link.js";
import { debugSession, startDebugSession, type DebugAnswer, type DebugCall, type DebugOp } from "../debug/session.js";
import { PlayError } from "../play/play.js";
import { ProjectNotFoundError } from "../scan/scan.js";
import { collect, writeOut } from "./output.js";

function count(value: string): number {
  const n = Number(value);
  if (value.trim() === "" || !Number.isInteger(n) || n < 0) throw new InvalidArgumentError("expected a whole number");
  return n;
}

interface Options {
  break: string[];
  eval: string[];
  follow?: number;
  into?: boolean;
  hits?: number;
  scene?: string;
  input?: string;
  frames?: number;
  godot?: string;
  json?: boolean;
  interactive?: boolean;
}

const KEYS = "s step into, n next line, o out, c continue, l look, u <level> look at a caller, p <expression>, b <place>, d <place> clear, q quit; Enter repeats";

/** What a line typed at the prompt asks for. */
export function readKey(line: string): { op: Exclude<DebugOp, "start">; call: DebugCall } | undefined {
  const [, key = "", rest = ""] = /^\s*(\S+)\s*(.*?)\s*$/.exec(line) ?? [];
  const count = /^\d+$/.test(rest) ? { count: Number(rest) } : {};
  switch (key) {
    case "s": case "step": return { op: "step", call: count };
    case "n": case "next": return { op: "next", call: count };
    case "o": case "out": return { op: "out", call: {} };
    case "c": case "continue": return { op: "continue", call: {} };
    case "l": case "look": return { op: "look", call: {} };
    case "u": case "up": return { op: "look", call: { level: Number(rest || 1) } };
    case "p": case "print": return { op: "eval", call: { exprs: splitList(rest) } };
    case "b": case "break": return { op: "break", call: { breaks: rest ? [rest] : [] } };
    case "d": case "clear": return { op: "clear", call: { breaks: rest ? [rest] : [] } };
    case "q": case "quit": return { op: "stop", call: {} };
    default: return undefined;
  }
}

/** The debugger as a prompt, for people. */
async function prompt(path: string, options: Parameters<typeof startDebugSession>[1], command: Command): Promise<void> {
  const show = (a: DebugAnswer) => writeOut(command, a.text);
  let answer = await startDebugSession(path, { ...options, idleMs: 24 * 60 * 60_000 });
  show(answer);
  const input = createInterface({ input: process.stdin, output: process.stderr, prompt: "(debug) " });
  let last = "";
  if (answer.state !== "ended") {
    process.stderr.write(`${KEYS}\n`);
    input.prompt();
    for await (const typed of input) {
      const line = typed.trim() || last;
      last = line;
      const asked = readKey(line);
      if (!asked) process.stderr.write(`${KEYS}\n`);
      else {
        try {
          show((answer = await debugSession(path, asked.op, asked.call)));
        } catch (error) {
          if (!(error instanceof PlayError) && !(error instanceof DebugLinkError)) throw error;
          process.stderr.write(`${error.message}\n`);
        }
      }
      if (answer.state === "ended") break;
      input.prompt();
    }
  }
  input.close();
  if (answer.state !== "ended") await debugSession(path, "stop");
}

export function debugCommand(): Command {
  return new Command("debug")
    .description(
      "run a scene under Godot's own debugger, headless and without the editor: stops at breakpoints and at every script error and says what the variables held there, with the callers. Exit code 1 when the game had a script error",
    )
    .argument("[path]", "project directory (or any path inside it)", ".")
    .option("--break <place>", 'where to stop: "player.gd:42", "Player.take_damage if amount > 5", or "enemy.gd:30 log hp, target" to write values down and go on (repeatable)', collect, [])
    .option("--eval <expression>", "an expression to work out at every stop (repeatable; Godot 4.4+)", collect, [])
    .option("--follow <n>", "after the first stop, run n lines one by one and show what each line changed", count)
    .option("--into", "follow into the functions that are called")
    .option("--hits <n>", "stops to report per breakpoint (default 3), and rows per log (default 40)", count)
    .option("--scene <res-path>", "the scene to run (default: the main scene)")
    .option("--input <timeline>", 'input while it runs, as play takes it: "10 press jump; 30 release jump"')
    .option("--frames <n>", "physics frames to run (default 300; interactive: 36000)", count)
    .option("--godot <path>", "Godot binary (default: $GODOT, then PATH, then the usual install folders)")
    .option("--interactive", "stop at the first breakpoint and wait for commands: step, next, continue, print")
    .option("--json", "print the result as JSON")
    .action(async (path: string, o: Options, command: Command) => {
      try {
        const shared = {
          breaks: o.break,
          eval: o.eval,
          ...(o.frames ? { frames: o.frames } : {}),
          ...(o.scene ? { scene: o.scene } : {}),
          ...(o.input ? { input: o.input } : {}),
          ...(o.godot ? { godot: o.godot } : {}),
        };
        if (o.interactive) return await prompt(path, shared, command);
        const report = await debugScene(path, {
          ...shared,
          ...(o.follow !== undefined ? { follow: o.follow } : {}),
          ...(o.into ? { into: true } : {}),
          ...(o.hits !== undefined ? { hits: o.hits } : {}),
        });
        const { run, ...rest } = report;
        writeOut(command, o.json ? `${JSON.stringify({ ...rest, finished: run.finished, diagnostics: run.diagnostics, output: run.output, warnings: run.warnings }, null, 2)}\n` : formatDebug(report));
        if (report.stops.some((s) => s.kind === "error") || run.diagnostics.some((d) => d.severity === "error")) process.exitCode = 1;
      } catch (error) {
        if (error instanceof GodotNotFoundError) {
          process.exitCode = 2;
          throw error;
        }
        if (!(error instanceof PlayError) && !(error instanceof ProjectNotFoundError) && !(error instanceof DebugLinkError)) throw error;
        process.stderr.write(`${error.message}\n`);
        process.exitCode = 1;
      }
    });
}
