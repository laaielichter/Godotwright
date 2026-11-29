import { readFileSync } from "node:fs";
import { isAbsolute, join, posix } from "node:path";
import { parseProjectSettings } from "../godot/project-settings.js";
import { asStringList, type Variant } from "../godot/variant.js";

/**
 * Where a Godot game keeps `user://` and writes its log, worked out from the project files the way Godot does it
 * (Godot 4.5 to master, the same code): `OS::get_user_data_dir` and `OS::get_safe_dir_name` in core/os/os.cpp, the
 * per-OS `get_data_path` and `get_godot_dir_name` (platform/linuxbsd/os_linuxbsd.cpp, platform/windows/os_windows.cpp,
 * platform/macos/os_macos.mm), the file logger set up in main/main.cpp, and feature overrides such as
 * `enable_file_logging.pc` (core/config/project_settings.cpp). No I/O but reading project.godot and override.cfg.
 */

export type Platform = NodeJS.Platform;
type Env = Record<string, string | undefined>;

/** Defaults of the settings read here, from the Godot 4.7 class reference (main.cpp registers the `.pc` override). */
const DEFAULTS: [string, Variant][] = [
  ["application/config/name", ""],
  ["application/config/use_custom_user_dir", false],
  ["application/config/custom_user_dir_name", ""],
  ["application/config/disable_project_settings_override", false],
  ["application/config/project_settings_override", ""],
  ["debug/file_logging/enable_file_logging", false],
  // Only file logging by default on desktop platforms (main.cpp, GLOBAL_DEF after project.godot is loaded).
  ["debug/file_logging/enable_file_logging.pc", true],
  ["debug/file_logging/log_path", "user://logs/godot.log"],
  ["debug/file_logging/max_log_files", 5],
  ["editor/run/main_run_args", ""],
];

/** Godot's String::strip_edges: drops every character with a code of 32 or less at both ends. */
function stripEdges(s: string): string {
  let a = 0;
  let b = s.length;
  while (a < b && s.charCodeAt(a) <= 32) a++;
  while (b > a && s.charCodeAt(b - 1) <= 32) b--;
  return s.slice(a, b);
}

/**
 * OS::get_safe_dir_name: `: * ? " < > |` (and `/` `\`, or `..` when paths are allowed) become `-`, a name of `.` or
 * `..` becomes `dot` or `twodots`, and trailing periods go (on every OS, so the folder is the same everywhere).
 */
export function godotSafeDirName(name: string, allowPaths = false): string {
  let safe = name;
  const invalid = [":", "*", "?", '"', "<", ">", "|"];
  if (allowPaths) {
    invalid.push("..");
    safe = stripEdges(safe.replaceAll("\\", "/").replaceAll("//", "/"));
  } else {
    invalid.push("/", "\\");
    safe = stripEdges(safe);
    if (safe === ".") safe = "dot";
    else if (safe === "..") safe = "twodots";
  }
  for (const c of invalid) safe = safe.replaceAll(c, "-");
  return safe.replace(/\.+$/, "");
}

/** String::path_join. */
export function godotPathJoin(a: string, b: string): string {
  if (a === "") return b;
  if (a.endsWith("/") || b.startsWith("/")) return a + b;
  return `${a}/${b}`;
}

/** String::is_absolute_path. */
function godotAbsolute(p: string): boolean {
  if (p.length > 1) return p[0] === "/" || p[0] === "\\" || p.includes(":/") || p.includes(":\\");
  return p === "/" || p === "\\";
}

/** The folder of the engine name in system paths: "Godot" on Windows and macOS, "godot" elsewhere. */
export function godotDirName(platform: Platform): string {
  return platform === "win32" || platform === "darwin" ? "Godot" : "godot";
}

/** OS::get_data_path: %APPDATA% on Windows, ~/Library/Application Support on macOS, $XDG_DATA_HOME or ~/.local/share on Linux and BSD. */
export function godotDataPath(platform: Platform, env: Env): string {
  const has = (k: string) => env[k] !== undefined;
  const get = (k: string) => env[k] ?? "";
  if (platform === "win32") return has("APPDATA") ? get("APPDATA").replaceAll("\\", "/") : ".";
  if (platform === "darwin") return has("HOME") ? godotPathJoin(get("HOME"), "Library/Application Support") : ".";
  const config = (): string => {
    if (has("XDG_CONFIG_HOME") && godotAbsolute(get("XDG_CONFIG_HOME"))) return get("XDG_CONFIG_HOME");
    return has("HOME") ? godotPathJoin(get("HOME"), ".config") : ".";
  };
  if (has("XDG_DATA_HOME")) {
    if (godotAbsolute(get("XDG_DATA_HOME"))) return get("XDG_DATA_HOME");
    return has("HOME") ? godotPathJoin(get("HOME"), ".local/share") : config();
  }
  return has("HOME") ? godotPathJoin(get("HOME"), ".local/share") : config();
}

/** The Flathub builds of the Godot editor (flathub/org.godotengine.Godot and org.godotengine.GodotSharp). */
export const FLATHUB_GODOT_IDS = ["org.godotengine.Godot", "org.godotengine.GodotSharp"];

/**
 * XDG_DATA_HOME in the sandbox of a Flatpak app: `flatpak run` sets it to ~/.var/app/<app id>/data
 * (flatpak_context_apply_env_appid), and a game the sandboxed editor starts inherits it.
 */
export function flatpakDataHome(appId: string, env: Env): string | undefined {
  return env["HOME"] ? godotPathJoin(env["HOME"], `.var/app/${appId}/data`) : undefined;
}

/**
 * Feature tags a debug game run from the editor has on this machine (OS::has_feature): its OS, `pc`, `debug`,
 * `editor`, `editor_runtime`, the CPU, `64`, `single` and `threads`. Overrides such as `name.pc` use them.
 */
export function gameFeatures(platform: Platform, arch: string = process.arch): Set<string> {
  const tags = ["pc", "debug", "editor", "editor_runtime", "single", "threads"];
  if (platform === "win32") tags.push("windows");
  else if (platform === "darwin") tags.push("macos");
  else tags.push("linuxbsd", platform === "linux" ? "linux" : platform, ...(platform === "linux" ? [] : ["bsd"]));
  if (arch === "x64") tags.push("x86_64", "x86", "64");
  else if (arch === "arm64") tags.push("arm64", "arm", "64");
  else if (arch === "ia32") tags.push("x86_32", "x86", "32");
  else if (arch === "arm") tags.push("arm32", "arm", "32");
  return new Set(tags);
}

/** A setting's value as Godot reads it, and the key that gave it. */
export interface SettingValue {
  value: Variant | undefined;
  /** The key the value came from, e.g. `debug/file_logging/enable_file_logging.pc`. */
  key: string;
  /** Whether that key is set in the project's files (false: Godot's default). */
  set: boolean;
}

/**
 * ProjectSettings::get_setting_with_override: the first `key.feature` override, in the order the keys were set (the
 * project's files first, then the defaults Godot registers later), whose feature is active; else the key itself.
 */
export function effectiveSetting(values: ReadonlyMap<string, Variant>, key: string, features: ReadonlySet<string>): SettingValue {
  const names = [...values.keys(), ...DEFAULTS.map(([k]) => k).filter((k) => !values.has(k))];
  for (const name of names) {
    const dot = name.indexOf(".");
    if (dot < 0 || name.slice(0, dot) !== key) continue;
    if (!name.slice(dot + 1).split(".").some((f) => features.has(stripEdges(f)))) continue;
    if (values.has(name)) return { value: values.get(name), key: name, set: true };
    return { value: DEFAULTS.find(([k]) => k === name)![1], key: name, set: false };
  }
  if (values.has(key)) return { value: values.get(key), key, set: true };
  return { value: DEFAULTS.find(([k]) => k === key)?.[1], key, set: false };
}

/** Variant to bool as Godot converts it. */
function truthy(v: Variant | undefined): boolean {
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  if (typeof v === "string") return v !== "";
  return false;
}

const text = (v: Variant | undefined): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");

/** Reads `[section] key=value` files into full setting paths, in file order. */
function readSettingsFile(file: string, into: Map<string, Variant>): boolean {
  let source: string;
  try {
    source = readFileSync(file, "utf8");
  } catch {
    return false;
  }
  const parsed = parseProjectSettings(source);
  for (const [k, v] of Object.entries(parsed.values)) into.set(k, v);
  return true;
}

export interface UserDirOptions {
  platform?: Platform;
  env?: Env;
  arch?: string;
  /** The folder user:// is, when it is not where Godot would put it on this machine (WSL, a container, another user). */
  userDir?: string;
}

/** Everything that decides where a game's log is and whether it writes one. */
export interface GameLogLocation {
  /** The folder user:// is, with forward slashes as Godot prints it. */
  userDir: string;
  /** Why user:// is there: the name and the setting that made it. */
  userDirFrom: string;
  /** The log file as a path on this machine. */
  logFile: string;
  /** The log path as set, e.g. `user://logs/godot.log`. */
  logPath: string;
  /** Whether the game writes a log file. */
  enabled: boolean;
  /** The setting that decided `enabled`, as `key=value`, with "(default)" when the project does not set it. */
  enabledBy: string;
  /** debug/file_logging/max_log_files: the current file and up to max-1 older ones. */
  maxFiles: number;
  /** Set when editor/run/main_run_args passes --log-file. */
  logFileArg?: string;
  /** Files of the project's settings that were read (project.godot, override.cfg, ...). */
  settingsFiles: string[];
  /** The Godot release the project was saved with (application/config/features), e.g. "4.4". */
  godotVersion?: string;
}

/** The `--log-file <path>` in a command line, as the editor adds editor/run/main_run_args to the game's. */
function logFileArg(args: string): string | undefined {
  const words = [...args.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3] ?? "");
  const at = words.indexOf("--log-file");
  return at >= 0 && words[at + 1] && !words[at + 1]!.startsWith("--") ? words[at + 1] : undefined;
}

/** user://, res:// or a file system path as a path on this machine. */
function toLocal(path: string, root: string, userDir: string): string {
  const simple = (p: string) => posix.normalize(p.replaceAll("\\", "/"));
  if (path.startsWith("user://")) return godotPathJoin(userDir, simple(path.slice("user://".length)).replace(/^\/+/, ""));
  if (path.startsWith("res://")) return join(root, simple(path.slice("res://".length)));
  return isAbsolute(path) || godotAbsolute(path) ? path : join(root, path);
}

/** The project's settings in the order Godot loads them: project.godot, res://override.cfg, then project_settings_override. */
export function loadGameSettings(root: string, features: ReadonlySet<string>, userDirOf: (values: ReadonlyMap<string, Variant>) => string): { values: Map<string, Variant>; files: string[] } {
  const values = new Map<string, Variant>();
  const files: string[] = [];
  if (readSettingsFile(join(root, "project.godot"), values)) files.push("project.godot");
  if (truthy(effectiveSetting(values, "application/config/disable_project_settings_override", features).value)) return { values, files };
  if (readSettingsFile(join(root, "override.cfg"), values)) files.push("override.cfg");
  const custom = text(effectiveSetting(values, "application/config/project_settings_override", features).value);
  if (custom && readSettingsFile(toLocal(custom, root, userDirOf(values)), values)) files.push(custom);
  return { values, files };
}

/** OS::get_user_data_dir for these settings, and why. */
export function userDataDir(values: ReadonlyMap<string, Variant>, options: UserDirOptions = {}): { dir: string; from: string } {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const features = gameFeatures(platform, options.arch);
  const get = (key: string) => effectiveSetting(values, key, features).value;
  const base = godotDataPath(platform, env);
  const join2 = (p: string) => (platform === "win32" ? godotPathJoin(base, p).replaceAll("\\", "/") : godotPathJoin(base, p));
  const appname = godotSafeDirName(text(get("application/config/name")));
  if (!appname) return { dir: join2(godotPathJoin(godotDirName(platform), "app_userdata/[unnamed project]")), from: "application/config/name is empty" };
  if (truthy(get("application/config/use_custom_user_dir"))) {
    const custom = godotSafeDirName(text(get("application/config/custom_user_dir_name")), true);
    return { dir: join2(custom || appname), from: custom ? `application/config/custom_user_dir_name "${custom}"` : `application/config/use_custom_user_dir with the name "${appname}"` };
  }
  return { dir: join2(godotPathJoin(godotDirName(platform), `app_userdata/${appname}`)), from: `application/config/name "${appname}"` };
}

/** Where the game started from the editor writes its log, and whether it writes one at all. */
export function gameLogLocation(root: string, options: UserDirOptions = {}): GameLogLocation {
  const platform = options.platform ?? process.platform;
  const features = gameFeatures(platform, options.arch);
  const dirOf = (values: ReadonlyMap<string, Variant>) => options.userDir?.replaceAll("\\", "/") ?? userDataDir(values, options).dir;
  const { values, files } = loadGameSettings(root, features, dirOf);
  const user = options.userDir ? { dir: options.userDir.replaceAll("\\", "/"), from: "given" } : userDataDir(values, options);
  const setting = (key: string) => effectiveSetting(values, key, features);
  const enabled = setting("debug/file_logging/enable_file_logging");
  const max = Number(setting("debug/file_logging/max_log_files").value);
  const arg = logFileArg(text(setting("editor/run/main_run_args").value));
  const logPath = arg ?? (text(setting("debug/file_logging/log_path").value) || "user://logs/godot.log");
  const godotVersion = asStringList(values.get("application/config/features")).find((f) => /^\d+\.\d+/.test(f));
  return {
    userDir: user.dir,
    userDirFrom: user.from,
    logFile: toLocal(logPath, root, user.dir),
    logPath,
    // --log-file writes a log even when file logging is off, and turns rotation off (main.cpp).
    enabled: arg !== undefined || truthy(enabled.value),
    enabledBy: arg !== undefined ? `editor/run/main_run_args --log-file ${arg}` : `${enabled.key}=${truthy(enabled.value)}${enabled.set ? "" : " (default)"}`,
    maxFiles: arg !== undefined ? 1 : Number.isFinite(max) && max > 0 ? Math.floor(max) : 1,
    ...(arg !== undefined ? { logFileArg: arg } : {}),
    settingsFiles: files,
    ...(godotVersion ? { godotVersion } : {}),
  };
}
