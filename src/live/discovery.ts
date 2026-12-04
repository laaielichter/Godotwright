import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gameLogLocation } from "../logs/userdir.js";

/**
 * Finds the games that run with the live link (addon godotwright_live): each writes a port file,
 * res://.godot/godotwright/live/<pid>.json (or user://godotwright_live/<pid>.json when res:// is read-only), with its
 * loopback port and token, and removes it when it quits. A file whose process is gone is left over from a crash.
 */

export const LIVE_DIR = ".godot/godotwright/live";
export const LIVE_USER_DIR = "godotwright_live";
/** The protocol this side speaks; the game writes its own into the port file. */
export const LIVE_PROTOCOL = "1";

export interface LiveGame {
  port: number;
  token: string;
  pid: number;
  scene?: string;
  godot_version?: string;
  renderer?: string;
  adapter?: string;
  started?: string;
  protocol?: string;
  /** The port file. */
  file: string;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process is there, but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function readDir(dir: string): LiveGame[] {
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith(".json"));
  } catch {
    return [];
  }
  const out: LiveGame[] = [];
  for (const name of names) {
    const file = join(dir, name);
    try {
      const o = JSON.parse(readFileSync(file, "utf8")) as Partial<LiveGame>;
      if (typeof o.port !== "number" || !Number.isInteger(o.port) || o.port < 1 || o.port > 65535 || typeof o.token !== "string" || !o.token || typeof o.pid !== "number") continue;
      out.push({ ...(o as LiveGame), file });
    } catch {
      // Being written, or not ours.
    }
  }
  return out;
}

/** The port files of a project: in .godot/, then in user://. `stale` lists those whose process is gone. */
export function findLiveGames(root: string, options: { userDir?: string } = {}): { games: LiveGame[]; stale: LiveGame[] } {
  let userDir: string | undefined;
  try {
    userDir = gameLogLocation(root, options.userDir ? { userDir: options.userDir } : {}).userDir;
  } catch {
    userDir = undefined;
  }
  const all = [...readDir(join(root, ...LIVE_DIR.split("/"))), ...(userDir ? readDir(join(userDir, LIVE_USER_DIR)) : [])];
  const seen = new Set<number>();
  const games: LiveGame[] = [];
  const stale: LiveGame[] = [];
  for (const g of all) {
    if (seen.has(g.pid)) continue;
    seen.add(g.pid);
    (alive(g.pid) ? games : stale).push(g);
  }
  // Newest first.
  games.sort((a, b) => (b.started ?? "").localeCompare(a.started ?? "") || b.pid - a.pid);
  return { games, stale };
}
