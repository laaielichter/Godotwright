import { EditorBridgeError, lineRequest } from "../editor/bridge.js";
import { readGameLog } from "../logs/logs.js";
import { projectRootOf } from "../scan/scan.js";
import { findLiveGames, LIVE_DIR, LIVE_PROTOCOL, type LiveGame } from "./discovery.js";

/**
 * The client of the live link: one request to a game the user runs (F5 in the editor, or any run with
 * --godotwright-live), over the line protocol of the editor bridge. Messages say what to do when there is no game.
 */

export type LiveErrorCode = "not_running" | "stale" | "unauthorized" | "timeout" | "too_large" | "bad_reply" | "op_failed" | "debugger" | "protocol";

export class LiveError extends Error {
  constructor(
    readonly code: LiveErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "LiveError";
  }
}

export const LIVE_HINT =
  "no game with the live link is running: install the addon once (`godotwright live install`, then enable \"Godotwright Live\" in Project Settings > Plugins), then start the game with F5. A run outside the editor needs --godotwright-live after `--`.";

export interface LiveCallOptions {
  timeoutMs?: number;
  /** Which game, by process id, when several run (a multiplayer test); default the newest. */
  instance?: number;
  userDir?: string;
}

/** The game a call goes to. */
export function pickGame(root: string, options: LiveCallOptions = {}): LiveGame {
  const { games, stale } = findLiveGames(root, options.userDir ? { userDir: options.userDir } : {});
  if (options.instance !== undefined) {
    const game = games.find((g) => g.pid === options.instance);
    if (!game) throw new LiveError("not_running", `no live game with process id ${options.instance}; running: ${games.map((g) => g.pid).join(", ") || "none"}`);
    return game;
  }
  const game = games[0];
  if (!game) throw new LiveError(stale.length ? "stale" : "not_running", stale.length ? `the live port file${stale.length === 1 ? "" : "s"} in ${LIVE_DIR}/ ${stale.length === 1 ? "is" : "are"} left over from a game that is gone. ${LIVE_HINT}` : LIVE_HINT);
  return game;
}

/** Asks the running game for one op. */
export async function liveCall(project: string, op: string, args: Record<string, unknown> = {}, options: LiveCallOptions = {}): Promise<{ result: unknown; game: LiveGame }> {
  const root = projectRootOf(project);
  const game = pickGame(root, options);
  if (game.protocol && game.protocol !== LIVE_PROTOCOL) throw new LiveError("protocol", `the game's live addon speaks protocol ${game.protocol}, this Godotwright ${LIVE_PROTOCOL}: run \`godotwright live install\` to update the addon, then restart the game`);
  try {
    const result = await lineRequest(game, op, args, { timeoutMs: options.timeoutMs ?? 15_000 }, {
      who: "the game",
      file: game.file,
      refused: "Restart the game (F5)",
      what: "the Godotwright live link",
    });
    return { result, game };
  } catch (error) {
    if (!(error instanceof EditorBridgeError)) throw error;
    if (error.code === "timeout") {
      // A game stopped at a breakpoint or a script error in the editor's debugger does not run its loop.
      const where = stoppedAt(root);
      if (where) throw new LiveError("debugger", `the game is stopped in the editor debugger at ${where}: continue it (F12) or stop it, then ask again`);
    }
    throw new LiveError(error.code as LiveErrorCode, error.message);
  }
}

/** The error the newest run of the game stopped at, when its log says it broke into the debugger. */
function stoppedAt(root: string): string | undefined {
  try {
    const log = readGameLog(root);
    const run = log.runs.find((r) => r.current) ?? log.runs[0];
    if (!run?.breaks) return undefined;
    const d = run.diagnostics.find((x) => x.severity === "error");
    return d ? `${d.file ? `${d.file}${d.line ? `:${d.line}` : ""}: ` : ""}${d.message}` : undefined;
  } catch {
    return undefined;
  }
}
