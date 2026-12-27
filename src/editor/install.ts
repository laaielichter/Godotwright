import { existsSync, readFileSync, readdirSync, rmSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseProjectSettings } from "../godot/project-settings.js";
import { asStringList } from "../godot/variant.js";
import { JournalWriter } from "../journal/journal.js";
import { runnerFor } from "../check/runner-file.js";
import { commonScript, type CommonScript } from "../common/scripts.js";
import { assertWritable } from "../project/protect.js";
import { projectRootOf } from "../scan/scan.js";
import { editProjectSettings } from "../settings/edit.js";

/**
 * Installs the editor bridge addon into a project: the files of `data/editor-bridge/addons/godotwright_bridge` go to
 * `res://addons/godotwright_bridge/`, and its plugin.cfg is added to `[editor_plugins] enabled` in project.godot.
 * Both writes are journaled (two entries: the files, then project.godot), so `godotwright undo --steps 2` takes an
 * install back, and so does `uninstall`.
 */

export const ADDON_NAME = "godotwright_bridge";
export const ADDON_DIR = `addons/${ADDON_NAME}`;
export const PLUGIN_CFG = `res://${ADDON_DIR}/plugin.cfg`;
const SETTING = "editor_plugins/enabled";

/**
 * One addon Godotwright installs: the editor bridge, or the live link. Its files come from `data/<data>/addons/<name>/`
 * plus shared scripts from `data/common/`; its plugin.cfg starts with a marker line `; <marker> <version>`, and a
 * folder without it is someone else's.
 */
export interface AddonSpec {
  name: string;
  /** The folder under data/ that holds addons/<name>/. */
  data: string;
  marker: string;
  /** "editor bridge", "live link". */
  label: string;
  /** The name in Project Settings > Plugins. */
  plugin: string;
  /** The CLI command that installs it. */
  command: string;
  /** Scripts of data/common/ copied into the addon folder. */
  common?: CommonScript[];
  /** An autoload the install adds to project.godot ([autoload]). */
  autoload?: { name: string; file: string };
  /** What to do next, after an install that changed something. */
  next: string;
}

export const BRIDGE_ADDON: AddonSpec = {
  name: ADDON_NAME,
  data: "editor-bridge",
  marker: "godotwright-editor-bridge",
  label: "editor bridge",
  plugin: "Godotwright Bridge",
  command: "godotwright editor",
  next: "Then: `godotwright editor status`. Tested in a headless Godot 4.7.2 editor; docs/editor-bridge.md says what is not proven yet.",
};

export const LIVE_ADDON: AddonSpec = {
  name: "godotwright_live",
  data: "live",
  marker: "godotwright-live",
  label: "live link",
  plugin: "Godotwright Live",
  command: "godotwright live",
  common: ["game_ops.gd", "look.gd"],
  autoload: { name: "GodotwrightLive", file: "boot.gd" },
  next: "Then start the game with F5 and run `godotwright live status`. In a release export the link never starts.",
};

const dirOf = (spec: AddonSpec) => `addons/${spec.name}`;
const cfgOf = (spec: AddonSpec) => `res://${dirOf(spec)}/plugin.cfg`;
const markOf = (cfg: string, spec: AddonSpec = BRIDGE_ADDON): string | undefined => new RegExp(`^;\\s*${spec.marker}\\s+(\\S+)\\s*$`, "m").exec(cfg)?.[1];

export class EditorInstallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EditorInstallError";
  }
}

/** Where the addon's files are in this package. */
export function addonSourceDir(spec: AddonSpec = BRIDGE_ADDON): string {
  return fileURLToPath(new URL(`../../data/${spec.data}/${dirOf(spec)}/`, import.meta.url));
}

/** The addon's files as the project's Godot can read them. */
function sourceFiles(root: string, spec: AddonSpec = BRIDGE_ADDON): { name: string; data: Buffer }[] {
  const dir = addonSourceDir(spec);
  const own = readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => ({ name: e.name, data: readFileSync(join(dir, e.name)) }));
  const godot = parseProjectSettings(readFileSync(join(root, "project.godot"), "utf8")).godotVersion;
  const shared = (spec.common ?? []).map((name) => ({ name, data: Buffer.from(runnerFor(commonScript(name), godot), "utf8") }));
  return [...own, ...shared].sort((a, b) => a.name.localeCompare(b.name));
}

/** The version marker of the addon this package ships. */
export function bundledAddonVersion(spec: AddonSpec = BRIDGE_ADDON): string {
  const version = markOf(readFileSync(join(addonSourceDir(spec), "plugin.cfg"), "utf8"), spec);
  if (!version) throw new Error(`the bundled ${spec.label} has no version marker`);
  return version;
}

function enabledPlugins(root: string): string[] {
  return asStringList(parseProjectSettings(readFileSync(join(root, "project.godot"), "utf8")).values[SETTING]);
}

export interface AddonState {
  root: string;
  /** The addon folder exists and is ours. */
  installed: boolean;
  /** The version marker of the installed addon. */
  version?: string;
  /** The version this package ships. */
  bundled: string;
  /** The installed files are byte for byte the bundled ones. */
  current: boolean;
  /** `res://addons/<name>/` exists but is not ours. */
  foreign: boolean;
  /** project.godot lists the plugin as enabled. */
  enabled: boolean;
  /** The addon's autoload, when it has one: in project.godot and pointing at our file. */
  autoload?: boolean;
}

function autoloadValue(root: string, spec: AddonSpec): string | undefined {
  if (!spec.autoload) return undefined;
  const v = parseProjectSettings(readFileSync(join(root, "project.godot"), "utf8")).values[`autoload/${spec.autoload.name}`];
  return typeof v === "string" ? v : undefined;
}

const autoloadTarget = (spec: AddonSpec) => `*res://${dirOf(spec)}/${spec.autoload!.file}`;

export function addonState(path: string, spec: AddonSpec = BRIDGE_ADDON): AddonState {
  const root = projectRootOf(path);
  const dir = join(root, ...dirOf(spec).split("/"));
  const bundled = bundledAddonVersion(spec);
  const enabled = enabledPlugins(root).includes(cfgOf(spec));
  const autoload = spec.autoload ? { autoload: autoloadValue(root, spec) === autoloadTarget(spec) } : {};
  if (!existsSync(dir)) return { root, installed: false, bundled, current: false, foreign: false, enabled, ...autoload };
  let version: string | undefined;
  try {
    version = markOf(readFileSync(join(dir, "plugin.cfg"), "utf8"), spec);
  } catch {
    // No plugin.cfg: not ours, unless the folder is empty.
  }
  if (!version) return { root, installed: false, bundled, current: false, foreign: readdirSync(dir).length > 0, enabled, ...autoload };
  const current = sourceFiles(root, spec).every((f) => {
    try {
      return readFileSync(join(dir, f.name)).equals(f.data);
    } catch {
      return false;
    }
  });
  return { root, installed: true, version, bundled, current, foreign: false, enabled, ...autoload };
}

export interface InstallResult {
  root: string;
  version: string;
  /** Files written, as res:// paths (empty when they were already there and the same). */
  written: string[];
  /** Files removed, as res:// paths. */
  removed: string[];
  /** Whether project.godot changed. */
  settingChanged: boolean;
  /** The version that was there before, when this was an update. */
  previous?: string;
  /** Files in the addon folder that are not ours and were left alone. */
  kept: string[];
  /** Journal entries of the writes (godotwright undo). */
  journal: number[];
}

const packed = (items: string[]): string => `PackedStringArray(${items.map((i) => JSON.stringify(i)).join(", ")})`;

function setEnabled(root: string, wanted: boolean, spec: AddonSpec): number | undefined {
  const now = enabledPlugins(root);
  const cfg = cfgOf(spec);
  if (now.includes(cfg) === wanted) return undefined;
  const next = wanted ? [...now, cfg] : now.filter((p) => p !== cfg);
  // The settings writer of godot_project_edit: only the lines of this entry change, and the write is journaled.
  // The editor drops the entry when no plugin is enabled, so an empty list is unset.
  const plan = editProjectSettings(root, next.length ? { op: "set", key: SETTING, value: packed(next) } : { op: "unset", key: SETTING }, { write: true });
  return plan.journal ?? 0;
}

/** Adds or removes the addon's autoload in project.godot; refuses one of that name that is not ours. */
function setAutoload(root: string, wanted: boolean, spec: AddonSpec): number | undefined {
  if (!spec.autoload) return undefined;
  const now = autoloadValue(root, spec);
  const ours = autoloadTarget(spec);
  if (wanted) {
    if (now === ours) return undefined;
    if (now !== undefined) throw new EditorInstallError(`project.godot already has an autoload named ${spec.autoload.name} (${now}) that is not the Godotwright ${spec.label}; rename or remove it first`);
    return editProjectSettings(root, { op: "autoload_add", name: spec.autoload.name, file: ours.slice(1) }, { write: true }).journal ?? 0;
  }
  if (now !== ours) return undefined;
  return editProjectSettings(root, { op: "autoload_remove", name: spec.autoload.name }, { write: true }).journal ?? 0;
}

/**
 * Copies the addon into the project and enables it (and adds its autoload, when it has one). Refuses when
 * `addons/<name>/` holds something that is not ours (no version marker in its plugin.cfg). Doing it again changes nothing.
 */
export function installAddon(path: string, options: { enable?: boolean } = {}, spec: AddonSpec = BRIDGE_ADDON): InstallResult {
  const state = addonState(path, spec);
  const { root } = state;
  const addonDir = dirOf(spec);
  if (state.foreign) {
    throw new EditorInstallError(
      `res://${addonDir}/ already exists and is not the Godotwright ${spec.label} (its plugin.cfg has no "; ${spec.marker}" line); nothing was changed. Move or remove that folder first`,
    );
  }
  if (spec.autoload && options.enable !== false) {
    const now = autoloadValue(root, spec);
    if (now !== undefined && now !== autoloadTarget(spec)) throw new EditorInstallError(`project.godot already has an autoload named ${spec.autoload.name} (${now}) that is not the Godotwright ${spec.label}; nothing was changed. Rename or remove it first`);
  }
  const dir = join(root, ...addonDir.split("/"));
  const written: string[] = [];
  const journalIds: number[] = [];
  const journal = new JournalWriter(root, `${spec.command.split(" ")[1]} install`, `install the ${spec.label} addon (version ${state.bundled})`);
  for (const f of sourceFiles(root, spec)) {
    const full = join(dir, f.name);
    let same = false;
    try {
      same = readFileSync(full).equals(f.data);
    } catch {
      // Not there yet.
    }
    if (same) continue;
    journal.write(full, f.data);
    written.push(`res://${addonDir}/${f.name}`);
  }
  const id = journal.commit();
  if (id) journalIds.push(id);
  let settingChanged = false;
  if (options.enable !== false) {
    const settingId = setEnabled(root, true, spec);
    settingChanged = settingId !== undefined;
    if (settingId) journalIds.push(settingId);
    const autoloadId = setAutoload(root, true, spec);
    if (autoloadId !== undefined) settingChanged = true;
    if (autoloadId) journalIds.push(autoloadId);
  }
  return {
    root,
    version: state.bundled,
    written,
    removed: [],
    settingChanged,
    ...(state.installed && state.version !== state.bundled ? { previous: state.version } : {}),
    kept: [],
    journal: journalIds,
  };
}

/**
 * Takes the plugin (and its autoload) out of project.godot and removes the addon's files (ours, and the .uid files
 * Godot wrote next to our scripts). Files in the folder that are not ours stay, and then the folder stays too. A folder
 * that is not ours is refused.
 */
export function uninstallAddon(path: string, spec: AddonSpec = BRIDGE_ADDON): InstallResult {
  const state = addonState(path, spec);
  const { root } = state;
  const addonDir = dirOf(spec);
  if (state.foreign) {
    throw new EditorInstallError(`res://${addonDir}/ is not the Godotwright ${spec.label} (its plugin.cfg has no "; ${spec.marker}" line); nothing was changed`);
  }
  const journalIds: number[] = [];
  const settingId = setEnabled(root, false, spec);
  if (settingId) journalIds.push(settingId);
  const autoloadId = setAutoload(root, false, spec);
  if (autoloadId) journalIds.push(autoloadId);
  const dir = join(root, ...addonDir.split("/"));
  const removed: string[] = [];
  let kept: string[] = [];
  if (state.installed) {
    const ours = new Set(sourceFiles(root, spec).flatMap((f) => [f.name, `${f.name}.uid`]));
    // An older version of ours may have had other scripts: with our marker in plugin.cfg, .gd and .uid files are ours too.
    const mine = (name: string) => ours.has(name) || /\.gd(\.uid)?$/.test(name);
    const entries = readdirSync(dir, { withFileTypes: true });
    const targets = entries.filter((e) => e.isFile() && mine(e.name)).map((e) => e.name);
    kept = entries.filter((e) => !targets.includes(e.name)).map((e) => `res://${addonDir}/${e.name}`);
    for (const name of targets) assertWritable(join(dir, name));
    const journal = new JournalWriter(root, `${spec.command.split(" ")[1]} uninstall`, `remove the ${spec.label} addon`);
    for (const name of targets) {
      const full = join(dir, name);
      journal.remember(full);
      rmSync(full);
      removed.push(`res://${addonDir}/${name}`);
    }
    const id = journal.commit();
    if (id) journalIds.push(id);
    if (!kept.length) {
      rmdirSync(dir);
      // The addons folder too, when the addon was all it held.
      try {
        rmdirSync(join(root, "addons"));
      } catch {
        // Other addons live there.
      }
    }
  }
  return { root, version: state.version ?? state.bundled, written: [], removed, settingChanged: settingId !== undefined || autoloadId !== undefined, kept, journal: journalIds };
}

const openNote = (spec: AddonSpec) => `An open editor does not read project.godot again: if the project is open now, enable "${spec.plugin}" in Project Settings > Plugins (or restart the editor).`;

export function formatInstall(r: InstallResult, spec: AddonSpec = BRIDGE_ADDON): string {
  const lines: string[] = [];
  if (r.written.length) lines.push(`${r.previous ? `updated the ${spec.label} from version ${r.previous} to ${r.version}` : `installed the ${spec.label} (version ${r.version})`}: ${r.written.length} file${r.written.length === 1 ? "" : "s"} in res://${dirOf(spec)}/`);
  else lines.push(`the ${spec.label} (version ${r.version}) is already installed`);
  lines.push(r.settingChanged ? `enabled it in project.godot ([editor_plugins] enabled${spec.autoload ? `, autoload ${spec.autoload.name}` : ""})` : "project.godot was not changed");
  if (r.written.length || r.settingChanged) lines.push(openNote(spec), spec.next);
  if (r.journal.length) lines.push(`undo: godotwright undo --steps ${r.journal.length}, or ${spec.command} uninstall`);
  return `${lines.join("\n")}\n`;
}

export function formatUninstall(r: InstallResult, spec: AddonSpec = BRIDGE_ADDON): string {
  const lines: string[] = [];
  if (!r.removed.length && !r.settingChanged) lines.push(`the ${spec.label} is not installed; nothing was changed`);
  if (r.settingChanged) lines.push(`removed the plugin from project.godot ([editor_plugins] enabled${spec.autoload ? `, autoload ${spec.autoload.name}` : ""})`);
  if (r.removed.length) lines.push(`removed ${r.removed.length} file${r.removed.length === 1 ? "" : "s"} from res://${dirOf(spec)}/`);
  if (r.kept.length) lines.push(`left alone (not ours): ${r.kept.join(", ")}`);
  if (r.removed.length || r.settingChanged) lines.push("If the editor is open, disable the plugin there first or restart it: it still has the plugin loaded.");
  if (r.journal.length) lines.push(`undo: godotwright undo --steps ${r.journal.length}`);
  return `${lines.join("\n")}\n`;
}

export function formatAddonState(s: AddonState, spec: AddonSpec = BRIDGE_ADDON): string {
  const dir = dirOf(spec);
  const install = `${spec.command} install`;
  if (s.foreign) return `addon: res://${dir}/ exists but is not the Godotwright ${spec.label === "editor bridge" ? "bridge" : spec.label}\n`;
  if (!s.installed) return `addon: not installed (${install})${s.enabled ? "; project.godot still lists it as enabled" : ""}\n`;
  const version = s.current ? `version ${s.version}` : s.version === s.bundled ? `version ${s.version}, files changed (${install} puts them back)` : `version ${s.version}, this Godotwright has ${s.bundled} (${install} updates it)`;
  const autoload = spec.autoload ? (s.autoload ? `; autoload ${spec.autoload.name} set` : `; autoload ${spec.autoload.name} missing (${install} adds it)`) : "";
  return `addon: installed, ${version}; ${s.enabled ? "enabled in project.godot" : `not enabled in project.godot (${install}, or Project Settings > Plugins)`}${autoload}\n`;
}
