import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { accessSync, constants, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, join, resolve as resolvePath } from "node:path";
import { cleanupOnEnd } from "./process-end.js";
import { CancelledError, ProgressParser, currentRun, phaseOf, throttle, throwIfCancelled } from "./progress.js";

export class GodotNotFoundError extends Error {
  constructor() {
    super(
      "Godot not found. Pass --godot <path>, set the GODOT environment variable, or put godot on your PATH " +
        "(also searched: the usual install folders, Steam, Downloads and Desktop).",
    );
    this.name = "GodotNotFoundError";
  }
}

const NAMES = ["godot", "godot4", "Godot", "godot4.7", "godot-4.7"];

// Official downloads are named like Godot_v4.7.2-stable_linux.x86_64 or Godot_v4.7.2-stable_win64_console.exe.
const OFFICIAL = /^Godot_v4\.(\d+)(?:\.(\d+))?-stable_(?:mono_)?(?:linux\.(?:x86_64|arm64)|win64(_console)?\.exe)$/;
// Steam ships the editor as e.g. godot.windows.opt.tools.64.exe.
const STEAM = /^godot\.(?:windows|linuxbsd|x11)\.[\w.]*64(\.console)?(?:\.exe)?$/i;

function isExecutable(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    if (process.platform !== "win32") accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** The folders on PATH, in order. */
function pathDirs(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  return (env["PATH"] ?? env["Path"] ?? "").split(platform === "win32" ? ";" : delimiter).filter(Boolean);
}

/**
 * The names tried for a command on Windows. A .cmd or .bat launcher is not one of them: Node starts a batch file only
 * through a shell (spawn without one fails with EINVAL), and Godotwright never starts Godot through a shell.
 */
const WINDOWS_EXTS = [".exe", ""];

/** A Windows batch file, which runGodot cannot start. */
const BATCH = /\.(?:cmd|bat)$/i;

/** The first executable with a bare command name (no folder part) on PATH, as the shell would find it. */
export function onPath(name: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | undefined {
  const exts = platform === "win32" ? WINDOWS_EXTS : [""];
  for (const dir of pathDirs(env, platform)) {
    for (const ext of exts) {
      const path = join(dir, name + ext);
      if (isExecutable(path)) return path;
    }
  }
  return undefined;
}

/** Sort key for a Godot download: minor, patch, console build first. */
function rank(name: string): number[] | undefined {
  const official = OFFICIAL.exec(name);
  if (official) return [Number(official[1]), Number(official[2] ?? 0), official[3] ? 1 : 0];
  const steam = STEAM.exec(name);
  return steam ? [0, 0, steam[1] ? 1 : 0] : undefined;
}

function newer(a: number[], b: number[]): boolean {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return (a[i] ?? 0) > (b[i] ?? 0);
  return false;
}

/** The Godot binary in a folder: a plain name, else the newest Godot 4 download, also inside Godot* subfolders. */
function godotIn(dir: string, platform: NodeJS.Platform, subfolders: boolean): string | undefined {
  const exts = platform === "win32" ? WINDOWS_EXTS : [""];
  for (const name of NAMES) {
    for (const ext of exts) {
      const path = join(dir, name + ext);
      if (isExecutable(path)) return path;
    }
  }
  let best: { path: string; key: number[] } | undefined;
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!subfolders || !/^godot/i.test(entry.name)) continue;
        const inner = godotIn(path, platform, false);
        const key = inner ? rank(basename(inner)) : undefined;
        if (inner && key && (!best || newer(key, best.key))) best = { path: inner, key };
        continue;
      }
      const key = rank(entry.name);
      if (key && (!best || newer(key, best.key)) && isExecutable(path)) best = { path, key };
    }
  } catch {
    // Missing or unreadable folder.
  }
  return best?.path;
}

/** Folders people usually keep Godot in, per platform. */
function installDirs(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  const home = platform === "win32" ? (env["USERPROFILE"] ?? env["HOME"]) : env["HOME"];
  const inHome = (...parts: string[]) => (home ? [join(home, ...parts)] : []);
  if (platform === "win32") {
    const programs = [env["ProgramFiles"], env["ProgramFiles(x86)"]].filter((p): p is string => Boolean(p));
    return [
      ...programs.map((p) => join(p, "Godot")),
      ...programs.map((p) => join(p, "Steam", "steamapps", "common", "Godot Engine")),
      ...(env["LOCALAPPDATA"] ? [join(env["LOCALAPPDATA"], "Programs", "Godot")] : []),
      ...inHome("scoop", "apps", "godot", "current"),
      "C:\\Godot",
      ...inHome("Godot"),
      ...inHome("Downloads"),
      ...inHome("Desktop"),
      ...inHome("Documents"),
      ...(home ? [home] : []),
    ];
  }
  if (platform === "darwin") return [...inHome("Applications"), ...inHome("Downloads")];
  return [
    ...inHome(".local", "share", "Steam", "steamapps", "common", "Godot Engine"),
    ...inHome("Applications"),
    ...inHome("Godot"),
    ...inHome("Downloads"),
    ...inHome("Desktop"),
    "/opt/godot",
  ];
}

/** Finds the Godot binary: explicit path, then $GODOT / $GODOT_BIN, then PATH, then common install spots. Always absolute. */
export function findGodot(explicit?: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  for (const candidate of [explicit, env["GODOT"], env["GODOT_BIN"]]) {
    // A host that fills $GODOT from an empty setting may pass the unexpanded `${...}` placeholder: treat it as unset.
    if (candidate && !candidate.startsWith("${")) {
      // A bare name such as "godot" is looked up on PATH; a path is checked where it points.
      const bare = !/[\\/]/.test(candidate);
      const found = bare ? onPath(candidate, env, platform) : isExecutable(candidate) ? candidate : undefined;
      if (found && platform === "win32" && BATCH.test(found)) {
        throw new Error(`${candidate} is a batch file, which Godotwright cannot start (Node runs .cmd and .bat files only through a shell): point it at the Godot .exe`);
      }
      if (found) return resolvePath(found);
      throw new Error(`Godot binary not found or not executable: ${candidate}`);
    }
  }
  for (const dir of pathDirs(env, platform)) {
    const found = godotIn(dir, platform, false);
    if (found) return resolvePath(found);
  }
  if (platform === "darwin") {
    for (const app of ["/Applications", ...installDirs(env, platform)]) {
      const mac = join(app, "Godot.app", "Contents", "MacOS", "Godot");
      if (existsSync(mac)) return resolvePath(mac);
    }
  }
  for (const dir of installDirs(env, platform)) {
    const found = godotIn(dir, platform, true);
    if (found) return resolvePath(found);
  }
  throw new GodotNotFoundError();
}

export interface RunResult {
  code: number | null;
  /** The signal that ended the process (e.g. "SIGKILL", "SIGABRT") when it did not exit by itself. */
  signal?: string;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  /** The process exited before its deadline, but its output pipes were still open at the deadline. */
  pipesStillOpen?: true;
  ms: number;
}

/** Parent pid of every running process, from /proc (Linux) or `ps` (macOS and other Unix); empty on Windows. */
function parentPids(): Map<number, number> {
  const parents = new Map<number, number>();
  if (process.platform === "win32") return parents;
  try {
    for (const name of readdirSync("/proc")) {
      if (!/^\d+$/.test(name)) continue;
      try {
        // "pid (comm) state ppid ...": comm may hold spaces and parentheses, so read after the last ')'.
        const stat = readFileSync(`/proc/${name}/stat`, "utf8");
        const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
        parents.set(Number(name), ppid);
      } catch {
        // The process ended while the list was read.
      }
    }
    if (parents.size) return parents;
  } catch {
    // No /proc.
  }
  const ps = spawnSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" });
  for (const line of (ps.stdout ?? "").split("\n")) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (pid && ppid !== undefined && !Number.isNaN(ppid)) parents.set(pid, ppid);
  }
  return parents;
}

/** Every process started by `pid`, also indirectly (children before their own children). */
export function descendantPids(pid: number): number[] {
  const parents = parentPids();
  const out: number[] = [];
  const queue = [pid];
  while (queue.length) {
    const parent = queue.shift()!;
    for (const [child, ppid] of parents) {
      if (ppid === parent && !out.includes(child)) {
        out.push(child);
        queue.push(child);
      }
    }
  }
  return out;
}

/** True while the process exists and is not a zombie waiting to be reaped. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3) !== "Z";
  } catch {
    return true;
  }
}

function sendSignal(pid: number, name: NodeJS.Signals): void {
  try {
    process.kill(pid, name);
  } catch {
    // Already gone.
  }
}

/** How long a wrapper such as xvfb-run gets to clean up after the processes it started were stopped. */
const KILL_GRACE_MS = 3000;

export interface RunOptions {
  cwd?: string;
  timeoutMs?: number;
  /** Stops the Godot process tree and rejects with CancelledError (default: the signal of the current run context). */
  signal?: AbortSignal;
  /** The actual child to attach a debugger to. */
  onSpawn?: (pid: number) => void;
  /** Called with every complete line Godot prints. */
  onLine?: (line: string, stream: "stdout" | "stderr") => void;
  /** Extra environment variables for the process, on top of this process's own. */
  env?: Record<string, string>;
}

/**
 * Stops a process and what it started. A detached child leads its own process group, so the whole group goes;
 * on Windows taskkill /T does the same. Otherwise only the child itself is killed.
 */
export function killTree(child: ChildProcess, group: boolean): void {
  const pid = child.pid;
  try {
    if (pid !== undefined && process.platform === "win32") {
      spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
      return;
    }
    if (pid !== undefined && group) {
      process.kill(-pid, "SIGKILL");
      return;
    }
  } catch {
    // Already gone, or no group: fall back to the child alone.
  }
  child.kill("SIGKILL");
}

/**
 * Godot process groups still running. They are not in our group, so a signal that ends this process does not reach
 * them: they are stopped when it exits or is ended by SIGINT, SIGTERM or SIGHUP.
 */
const groups = new Set<ChildProcess>();
const armGroupCleanup = cleanupOnEnd(() => {
  for (const c of groups) killTree(c, true);
});
function trackGroup(child: ChildProcess): void {
  groups.add(child);
  armGroupCleanup();
}

/** The arguments that end Godot's own: what follows is the game's (OS.get_cmdline_user_args()). */
const USER_ARGS = new Set(["--", "++"]);

/**
 * `args` with `--log-file <file>` among Godot's own arguments: before the game's (`--` or `++`), else at the end, which
 * also puts it after Godot's path when a wrapper such as xvfb-run comes first. Godot reads the option anywhere among its
 * own and takes it out of OS.get_cmdline_args() (main/main.cpp, 4.3 to 4.7, editor and export template builds alike).
 */
export function withLogFile(args: readonly string[], file: string): string[] {
  const at = args.findIndex((a) => USER_ARGS.has(a));
  const cut = at < 0 ? args.length : at;
  return [...args.slice(0, cut), "--log-file", file, ...args.slice(cut)];
}

/** Temp folders that hold the log of a Godot run still going; removed when this process ends, too. */
const logDirs = new Set<string>();
const armLogCleanup = cleanupOnEnd(() => {
  for (const dir of logDirs) removeLogDir(dir);
});

function removeLogDir(dir: string): void {
  logDirs.delete(dir);
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    // A process Godot started may still hold the file open (Windows): the OS temp folder gets it.
  }
}

/**
 * Runs Godot with the given arguments and collects its output. Inside a run context (see progress.ts) it reports
 * the phase and Godot's progress lines, and a cancelled context stops the process tree.
 *
 * Godot writes its log to a temp file (`--log-file`), removed after the run, never to the project's
 * user://logs/godot.log: a run of Godotwright's own (check, play, test, screenshot ...) would otherwise rotate out the
 * logs of the user's own runs (F5/F6) that godot_logs reads. Everything the log holds is in stdout and stderr as well.
 * Arguments that already name a log file, and `--version`, are passed as they are.
 */
export async function runGodot(bin: string, args: string[], options: RunOptions = {}): Promise<RunResult> {
  const at = args.findIndex((a) => USER_ARGS.has(a));
  const own = at < 0 ? args : args.slice(0, at);
  if (own.includes("--version") || own.includes("--log-file")) return runProcess(bin, args, options);
  const dir = mkdtempSync(join(tmpdir(), "godotwright-log-"));
  logDirs.add(dir);
  armLogCleanup();
  try {
    return await runProcess(bin, withLogFile(args, join(dir, "godot.log")), options);
  } finally {
    removeLogDir(dir);
  }
}

/**
 * Runs a program (dotnet, or Godot through runGodot) and collects its output: the run context, timeout and cancel of
 * runGodot, with the arguments exactly as given.
 */
export function runProcess(bin: string, args: string[], options: RunOptions = {}): Promise<RunResult> {
  const started = Date.now();
  const context = currentRun();
  const signal = options.signal ?? context?.signal;
  const phase = phaseOf(args);
  // The version probe is not a step worth reporting.
  const report = context?.onProgress && phase !== "version" ? throttle(context.onProgress) : undefined;
  const parser = report ? new ProgressParser(phase) : undefined;
  return new Promise((resolve, reject) => {
    throwIfCancelled(signal);
    report?.(`${phase}: started`, true);
    // The progress callback can cancel synchronously, before the child and its abort listener exist.
    throwIfCancelled(signal);
    // With a signal, Godot gets its own process group so a cancel stops what it started too. Without one (the CLI),
    // it stays in ours, so Ctrl+C in a terminal still reaches it.
    const group = signal !== undefined && process.platform !== "win32";
    // Every option is written out, with no spread: the process is started directly, never through a shell.
    const env = options.env ? { ...process.env, ...options.env } : process.env;
    const child = spawn(bin, args, { cwd: options.cwd, stdio: ["ignore", "pipe", "pipe"], detached: group, env, shell: false });
    if (group) trackGroup(child);
    if (child.pid !== undefined) options.onSpawn?.(child.pid);
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let cancelled = false;
    let exitCode: number | null | undefined;
    let exitSignal: string | undefined;
    let done = false;
    let timer: NodeJS.Timeout | undefined;
    let grace: NodeJS.Timeout | undefined;
    /** The processes the child had started when it was stopped. */
    let stopped: number[] = [];
    /**
     * Stops Godot and everything it started, on a timeout or a cancel. A wrapper such as xvfb-run: SIGKILL on it would
     * leave its Xvfb server running with no parent. So stop what it started (Godot, Xvfb) first, so it cleans up and
     * exits by itself, and kill whatever is left (the whole process group when Godot has one) after a grace period.
     */
    const stop = () => {
      stopped = child.pid ? descendantPids(child.pid) : [];
      if (!stopped.length) {
        killTree(child, group);
        return;
      }
      for (const pid of stopped) sendSignal(pid, "SIGTERM");
      grace = setTimeout(() => {
        if (exitCode !== undefined || !child.pid) return;
        for (const pid of [...new Set([...descendantPids(child.pid), ...stopped])]) sendSignal(pid, "SIGKILL");
        killTree(child, group);
      }, KILL_GRACE_MS);
    };
    const onAbort = () => {
      if (done) return;
      cancelled = true;
      if (timer) clearTimeout(timer);
      if (timedOut) return; // The timeout already started teardown.
      if (exitCode === undefined) stop();
      else {
        // Godot is gone, but a process it started still holds the output: stop its process group too.
        if (group) killTree(child, true);
        finish(exitCode);
      }
    };
    // 'close' waits for every process that holds the pipes, and a process Godot started can keep them open.
    // Wait for 'close' after a normal exit, bounded by the deadline. A timeout or cancel can finish sooner.
    const finish = (code: number | null, pipesStillOpen?: true) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if (grace) clearTimeout(grace);
      child.stdout.destroy();
      child.stderr.destroy();
      if (cancelled) report?.stop();
      else report?.flush();
      if (cancelled) reject(new CancelledError());
      else resolve({
        code, ...(exitSignal ? { signal: exitSignal } : {}), stdout, stderr, timedOut,
        ...(pipesStillOpen ? { pipesStillOpen } : {}), ms: Date.now() - started,
      });
    };
    const lines = (stream: "stdout" | "stderr") => {
      let partial = "";
      return (chunk: string) => {
        if (!options.onLine && !parser) return;
        const parts = (partial + chunk).split(/\r?\n/);
        partial = parts.pop() ?? "";
        for (const line of parts) {
          options.onLine?.(line, stream);
          const message = parser?.line(line);
          if (message) report?.(message);
        }
      };
    };
    const outLines = lines("stdout");
    const errLines = lines("stderr");
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
      outLines(chunk);
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
      errLines(chunk);
    });
    signal?.addEventListener("abort", onAbort, { once: true });
    /** After a timeout or a cancel: finish once the stopped processes are gone too, so the caller can remove the files they used. */
    const finishWhenGone = (code: number | null, deadline = Date.now() + KILL_GRACE_MS) => {
      const left = stopped.filter(alive);
      if (!left.length) return finish(code);
      if (Date.now() >= deadline) {
        for (const pid of left) sendSignal(pid, "SIGKILL");
        return finish(code);
      }
      setTimeout(() => finishWhenGone(code, deadline), 50);
    };
    if (options.timeoutMs) {
      timer = setTimeout(() => {
        if (exitCode === undefined) {
          timedOut = true;
          stop();
        } else {
          // Keep the exit status even when a process Godot started still holds the output.
          finish(exitCode, true);
        }
      }, options.timeoutMs);
    }
    child.on("error", (error) => {
      if (done) return;
      done = true;
      groups.delete(child);
      if (timer) clearTimeout(timer);
      report?.stop();
      signal?.removeEventListener("abort", onAbort);
      if (grace) clearTimeout(grace);
      reject(error);
    });
    child.on("exit", (code, killedBy) => {
      exitCode = code;
      if (killedBy) exitSignal = killedBy;
      groups.delete(child);
      if (timedOut || cancelled) finishWhenGone(code);
    });
    child.on("close", (code) => {
      // The direct child's pipes can close while its stopped descendants still need time to finish.
      if (!cancelled) finish(code);
    });
  });
}

/** Reads `godot --version`, e.g. "4.7.2.stable.official.abcdef". */
export async function godotVersion(bin: string): Promise<string> {
  const result = await runGodot(bin, ["--headless", "--version"], { timeoutMs: 30_000 });
  const line = result.stdout.trim().split(/\r?\n/).pop() ?? "";
  if (!/^\d+\.\d+/.test(line)) throw new Error(`Could not read the Godot version from ${bin}: ${line || result.stderr.trim()}`);
  return line;
}
