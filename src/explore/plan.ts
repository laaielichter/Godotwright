import { closeSync, existsSync, fstatSync, openSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { GodotApi, nearest } from "../api/api.js";
import { parseExpectation, type Expectation } from "../ci/scenario.js";
import { outlineScript } from "../godot/gdscript.js";
import { parseProjectSettings, type ProjectSettings } from "../godot/project-settings.js";
import { parseResourceText, type ResourceFile, type SceneNode } from "../godot/scene.js";
import { fromResPath, listProjectFiles, resolveExtResourcePath } from "../project/files.js";
import { resolveScenePath } from "../project/scene-path.js";
import { projectRootOf } from "../scan/scan.js";
import { inputEventText } from "../settings/edit.js";

export class ExploreError extends Error {}

/** One input the monkey may press, and why it is on the list. */
export interface PlannedInput {
  /** An input action, or an event such as Key:Space. */
  input: string;
  /** Where a script reads it (the first place), or "named in actions". */
  why: string;
}

export interface PlannedButton {
  scene: string;
  path: string;
  type: string;
  text?: string;
}

/** What an exploration would do, worked out from the project's files alone. */
export interface ExplorePlan {
  scene: string;
  /** The inputs the monkey presses, in the order it draws from. */
  inputs: PlannedInput[];
  /** Input actions it leaves alone, each with the reason. */
  skipped: { action: string; why: string }[];
  /** Actions a script reads that are not in the Input Map: pressing the key never reaches that code. */
  unmapped: { action: string; file: string; line: number }[];
  /** Buttons in the start scene. The monkey clicks whatever button is on screen when it looks, in any scene. */
  buttons: PlannedButton[];
  /** How many buttons the scenes of the whole project hold. */
  buttonsInProject: number;
  /** The claims that must hold on every frame. */
  always: Expectation[];
  /** What is wrong with a claim or an input before Godot runs. */
  problems: string[];
  /** Things worth knowing that do not stop the run. */
  notes: string[];
}

export interface PlanOptions {
  scene?: string;
  /** Press exactly these instead of what the scripts read. */
  actions?: string[];
  /** Never press these (an action that quits the game, opens a debug menu). */
  exclude?: string[];
  always?: string[];
  /** Click buttons (default true). */
  clicks?: boolean;
}

const READ_ONE = /\b(?:is_action_pressed|is_action_just_pressed|is_action_just_released|is_action_released|get_action_strength|get_action_raw_strength|is_action|IsActionPressed|IsActionJustPressed|IsActionJustReleased|IsActionReleased|GetActionStrength|GetActionRawStrength|IsAction)\s*\(\s*&?"([^"\n]{1,80})"(?=\s*[,)])/g;
const READ_MANY = /\b(?:get_axis|get_vector|GetAxis|GetVector)\s*\(\s*(&?"[^"\n]{1,80}"(?:\s*,\s*&?"[^"\n]{1,80}"){1,3})(?=\s*[,)])/g;
/** A text joined to something else: "move_left" + suffix, prefix + "_p1". */
const JOINED_BEFORE = /"([^"\n]{1,80})"\s*\+/g;
const JOINED_AFTER = /\+\s*"([^"\n]{1,80})"/g;
const QUOTED = /"([^"\n]{1,80})"/g;
const RAW_KEY = /\b(?:is_key_pressed|is_physical_key_pressed|is_key_label_pressed)\s*\(\s*KEY_([A-Z0-9_]{1,24})\b|\b(?:physical_)?keycode\s*==\s*KEY_([A-Z0-9_]{1,24})\b/g;

/** A source line without its `#` or `//` comment; quotes are respected, so a `#` inside a string stays. */
function withoutComment(line: string, csharp: boolean): string {
  let quote = "";
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (!csharp && c === "#") return line.slice(0, i);
    else if (csharp && c === "/" && line[i + 1] === "/") return line.slice(0, i);
  }
  return line;
}

type Place = { file: string; line: number };

interface Reads {
  /** Action name -> the first place a script reads it by that name. */
  actions: Map<string, Place>;
  /** Key name (as in KEY_<NAME>) -> the first place a script reads the key itself. */
  keys: Map<string, Place>;
  /** Every text in quotes in a script, scene or resource -> the first place (an action named in a variable, a shortcut, an export). */
  named: Map<string, Place>;
  /** Texts a script joins to something else, by whether more comes after ("move_" + side) or before (name + "_p1"). */
  starts: Map<string, Place>;
  ends: Map<string, Place>;
}

/** Files larger than this are data, not code or a scene somebody wrote. */
const MAX_BYTES = 2_000_000;

/** The input actions and raw keys the project's own scripts read (GDScript and C#; not res://addons), and the names its files hold. */
export function inputReads(root: string, files: string[] = listProjectFiles(root)): Reads {
  const actions: Reads["actions"] = new Map();
  const keys: Reads["keys"] = new Map();
  const named: Reads["named"] = new Map();
  const starts: Reads["starts"] = new Map();
  const ends: Reads["ends"] = new Map();
  for (const file of files) {
    const csharp = file.endsWith(".cs");
    const code = file.endsWith(".gd") || csharp;
    if (!(code || file.endsWith(".tscn") || file.endsWith(".tres")) || file.startsWith("res://addons/")) continue;
    let text: string;
    let fd: number | undefined;
    try {
      // one handle for the size check and the read, so the file cannot change in between
      fd = openSync(fromResPath(root, file), "r");
      if (fstatSync(fd).size > MAX_BYTES) continue;
      text = readFileSync(fd, "utf8");
    } catch {
      continue;
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = code ? withoutComment(lines[i]!, csharp) : lines[i]!;
      if (!line.includes('"') && !line.includes("KEY_")) continue;
      const first = (map: Map<string, Place>, name: string) => {
        if (!map.has(name)) map.set(name, { file, line: i + 1 });
      };
      for (const q of line.matchAll(QUOTED)) first(named, q[1]!);
      if (!code) continue;
      for (const m of line.matchAll(READ_ONE)) first(actions, m[1]!);
      for (const m of line.matchAll(READ_MANY)) for (const q of m[1]!.matchAll(QUOTED)) first(actions, q[1]!);
      for (const m of line.matchAll(RAW_KEY)) first(keys, (m[1] ?? m[2])!);
      for (const m of line.matchAll(JOINED_BEFORE)) first(starts, m[1]!);
      for (const m of line.matchAll(JOINED_AFTER)) first(ends, m[1]!);
    }
  }
  return { actions, keys, named, starts, ends };
}

/** Why an Input Map action is worth pressing: a script reads it, a file names it, or code builds its name. */
function reasonToPress(name: string, reads: Reads): string | undefined {
  const at = (p: Place) => `${p.file}:${p.line}`;
  const read = reads.actions.get(name);
  if (read) return `read at ${at(read)}`;
  const named = reads.named.get(name);
  if (named) return `named at ${at(named)}`;
  for (const [start, place] of reads.starts) if (start.length >= 3 && name.startsWith(start)) return `built in code from "${start}" at ${at(place)}`;
  for (const [end, place] of reads.ends) if (end.length >= 3 && name.endsWith(end)) return `built in code with "${end}" at ${at(place)}`;
  return undefined;
}

/** "Key:Space" for KEY_SPACE, when Godot has such a key. */
function keyInput(name: string): string | undefined {
  const input = `Key:${name
    .toLowerCase()
    .split("_")
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join("")}`;
  try {
    inputEventText(input);
    return input;
  } catch {
    return undefined;
  }
}

interface SceneFile {
  path: string;
  file: ResourceFile;
}

function readScenes(root: string, files: string[]): SceneFile[] {
  const out: SceneFile[] = [];
  for (const path of files) {
    if (!path.endsWith(".tscn") || path.startsWith("res://addons/")) continue;
    try {
      out.push({ path, file: parseResourceText(readFileSync(fromResPath(root, path), "utf8")) });
    } catch {
      // A scene that cannot be read is godot_review's to report.
    }
  }
  return out;
}

/** The engine class and the script of a scene node; for an instance, those of the instanced scene's root. */
function nodeKind(root: string, scenes: SceneFile[], scene: SceneFile, node: SceneNode, depth = 0): { type?: string; script?: string } {
  const pathOf = (id: string | undefined): string | undefined => {
    const ext = scene.file.extResources.find((e) => e.id === id);
    return ext?.path ? resolveExtResourcePath(scene.path, ext.path) : undefined;
  };
  let type = node.type;
  let script = pathOf(node.scriptRef);
  if (node.instanceRef && depth < 8) {
    const target = pathOf(node.instanceRef);
    const inner = scenes.find((s) => s.path === target);
    const innerRoot = inner?.file.nodes.find((n) => n.path === ".");
    if (inner && innerRoot) {
      const base = nodeKind(root, scenes, inner, innerRoot, depth + 1);
      type ??= base.type;
      script ??= base.script;
    }
  }
  return { ...(type ? { type } : {}), ...(script ? { script } : {}) };
}

/** Whether a script (or what it extends, as far as that can be followed by path) declares the member; undefined when unknown. */
function scriptMember(root: string, script: string, member: string, api: GodotApi, seen = new Set<string>()): { found: boolean; names: string[]; base?: string } | undefined {
  if (!script.endsWith(".gd") || seen.has(script) || !existsSync(fromResPath(root, script))) return undefined;
  seen.add(script);
  const outline = outlineScript(readFileSync(fromResPath(root, script), "utf8"));
  const names = [...outline.variables, ...outline.functions, ...outline.constants, ...outline.signals].map((x) => x.name);
  if (names.includes(member)) return { found: true, names };
  const base = outline.extends?.trim();
  if (!base) return { found: false, names, base: "RefCounted" };
  const quoted = /^["'](.+)["']$/.exec(base);
  if (quoted) {
    const up = scriptMember(root, quoted[1]!.startsWith("res://") ? quoted[1]! : `${script.slice(0, script.lastIndexOf("/") + 1)}${quoted[1]!}`, member, api, seen);
    return up ? { found: up.found, names: [...names, ...up.names], ...(up.base ? { base: up.base } : {}) } : undefined;
  }
  // A class_name of another script: not followed here, so nothing can be said.
  return api.getClass(base) ? { found: false, names, base } : undefined;
}

/** Problems of one claim, from the files: a node no scene has, a member the node's class and script do not have. */
function claimProblems(root: string, claim: Expectation, start: SceneFile | undefined, scenes: SceneFile[], settings: ProjectSettings, api: GodotApi, notes: string[]): string[] {
  const dot = claim.watch.indexOf(".");
  const nodePath = dot < 0 ? "." : claim.watch.slice(0, dot);
  const member = (dot < 0 ? claim.watch : claim.watch.slice(dot + 1)).split(".")[0]!.replace(/\(\)$/, "");
  if (nodePath.startsWith("/root/")) return [];
  const autoload = settings.autoloads.find((a) => a.name === nodePath);
  let kind: { type?: string; script?: string } | undefined;
  let where = "";
  if (autoload) {
    const path = autoload.path.replace(/^\*/, "");
    kind = path.endsWith(".gd") ? { script: path } : undefined;
    where = `autoload ${autoload.name}`;
    if (!kind) return [];
  } else {
    const homes = [...(start ? [start] : []), ...scenes.filter((s) => s !== start)];
    for (const scene of homes) {
      const node = scene.file.nodes.find((n) => n.path === nodePath);
      if (!node) continue;
      kind = nodeKind(root, scenes, scene, node);
      where = `${nodePath === "." ? "the root" : nodePath} in ${scene.path}`;
      break;
    }
    if (!kind) {
      const names = [...new Set(scenes.flatMap((s) => s.file.nodes.map((n) => n.path)))].filter((p) => p !== ".");
      const near = nearest(nodePath, names);
      // Not a mistake for sure: code can make the node. The claim is skipped on frames where the node is not there.
      notes.push(`"${claim.text}": no scene of the project has a node ${nodePath} and it is no autoload${near.length ? ` (did you mean ${near.join(", ")}?)` : ""}; the claim only counts on frames where that node exists`);
      return [];
    }
  }
  const names: string[] = [];
  let base = kind.type;
  if (kind.script) {
    const found = scriptMember(root, kind.script, member, api);
    if (!found) return [];
    if (found.found) return [];
    names.push(...found.names);
    base ??= found.base;
  }
  if (!base || !api.getClass(base)) return [];
  if (api.member(base, member).length) return [];
  const near = nearest(member, [...names, ...api.closeMemberNames(base, member)]);
  return [`"${claim.text}": ${where} (${base}${kind.script ? `, ${kind.script}` : ""}) has no property or method ${member}${near.length ? `; did you mean ${near.join(", ")}?` : ""}`];
}

/**
 * What godot_explore would press and check, from the files alone: no Godot needed. The inputs are the actions the
 * project's scripts read (so an action nothing reads is not pressed), plus keys they read directly.
 */
export function planExplore(path: string, options: PlanOptions = {}): ExplorePlan {
  const root = projectRootOf(path);
  const settingsFile = join(root, "project.godot");
  const settings = parseProjectSettings(existsSync(settingsFile) ? readFileSync(settingsFile, "utf8") : "");
  const named = options.scene || settings.mainScene;
  if (!named) throw new ExploreError("no scene: pass scene (res://...), or set a main scene (application/run/main_scene)");
  const scene = resolveScenePath(root, named);
  if (!scene) throw new ExploreError(`${named}: no file in the project has this uid`);
  if (!existsSync(fromResPath(root, scene))) throw new ExploreError(`${scene} does not exist in the project`);
  const api = GodotApi.forProject(settings.godotVersion);
  const files = listProjectFiles(root);
  const reads = inputReads(root, files);
  const mapped = new Set(settings.inputActions.map((a) => a.name));
  const exclude = new Set(options.exclude ?? []);
  const problems: string[] = [];
  const notes: string[] = [];
  const inputs: PlannedInput[] = [];
  const skipped: ExplorePlan["skipped"] = [];
  const at = (r: { file: string; line: number }) => `read at ${r.file}:${r.line}`;

  if (options.actions?.length) {
    for (const input of [...new Set(options.actions)]) {
      if (/^[A-Za-z]+:/.test(input)) {
        try {
          inputEventText(input);
        } catch (error) {
          problems.push((error as Error).message);
          continue;
        }
      } else if (!mapped.has(input) && !input.startsWith("ui_")) {
        const near = nearest(input, [...mapped]);
        problems.push(`"${input}" is not an input action in project.godot${near.length ? ` (did you mean ${near.join(", ")}?)` : ""}`);
        continue;
      }
      if (!exclude.has(input)) inputs.push({ input, why: "named in actions" });
    }
  } else {
    const reasons = new Map(settings.inputActions.map((a) => [a.name, reasonToPress(a.name, reads)]));
    const anyReason = [...reasons.values()].some((r) => r !== undefined);
    for (const a of settings.inputActions) {
      const reason = reasons.get(a.name);
      if (exclude.has(a.name)) skipped.push({ action: a.name, why: "excluded" });
      else if (reason) inputs.push({ input: a.name, why: reason });
      // When no file names any action (names from data, a GDExtension), every action of the map is tried.
      else if (!anyReason) inputs.push({ input: a.name, why: "in the Input Map (no file names an action)" });
      else skipped.push({ action: a.name, why: "no script, scene or resource names it" });
    }
    for (const [name, read] of [...reads.actions].sort(([a], [b]) => (a < b ? -1 : 1))) {
      if (mapped.has(name) || !name.startsWith("ui_")) continue;
      if (exclude.has(name)) skipped.push({ action: name, why: "excluded" });
      else inputs.push({ input: name, why: at(read) });
    }
    for (const [name, read] of [...reads.keys].sort(([a], [b]) => (a < b ? -1 : 1))) {
      const input = keyInput(name);
      if (!input) continue;
      if (exclude.has(input)) skipped.push({ action: input, why: "excluded" });
      else inputs.push({ input, why: at(read) });
    }
  }
  const unmapped = [...reads.actions]
    .filter(([name]) => !mapped.has(name) && !name.startsWith("ui_"))
    .map(([action, r]) => ({ action, file: r.file, line: r.line }))
    .sort((a, b) => (a.action < b.action ? -1 : 1));

  const scenes = readScenes(root, files);
  const isButton = (n: SceneNode): boolean => n.type !== undefined && api.inheritsFrom(n.type, "BaseButton");
  const start = scenes.find((s) => s.path === scene);
  const buttons: PlannedButton[] = (start?.file.nodes ?? []).filter(isButton).map((n) => ({
    scene,
    path: n.path,
    type: n.type!,
    ...(typeof n.props["text"] === "string" && n.props["text"] ? { text: n.props["text"] } : {}),
  }));
  const buttonsInProject = scenes.reduce((n, s) => n + s.file.nodes.filter(isButton).length, 0);

  const always: Expectation[] = [];
  for (const text of options.always ?? []) {
    let claim: Expectation;
    try {
      claim = parseExpectation(text);
    } catch (error) {
      problems.push((error as Error).message.replace(/ \[@ frame\]$/, ""));
      continue;
    }
    if (claim.frame !== undefined) {
      problems.push(`"${text}": an always claim holds on every frame, so it takes no "@ frame"`);
      continue;
    }
    always.push(claim);
    problems.push(...claimProblems(root, claim, start, scenes, settings, api, notes));
  }

  const clicks = options.clicks !== false;
  if (!inputs.length && !(clicks && buttonsInProject)) notes.push("nothing to press: no script reads an input action or a key, and no scene has a button; pass actions to name what to press");
  else if (!inputs.length) notes.push("no script reads an input action or a key: the monkey only clicks buttons");
  const mouse = files.some((f) => f.endsWith(".gd") && !f.startsWith("res://addons/") && /InputEventMouse(Button|Motion)|get_global_mouse_position|get_local_mouse_position/.test(safeRead(root, f)));
  if (mouse) notes.push("scripts read the mouse directly (position, motion, buttons): the monkey clicks buttons, it does not aim or drag");
  return { scene, inputs, skipped, unmapped, buttons: clicks ? buttons : [], buttonsInProject: clicks ? buttonsInProject : 0, always, problems, notes };
}

function safeRead(root: string, file: string): string {
  try {
    return readFileSync(fromResPath(root, file), "utf8");
  } catch {
    return "";
  }
}

/** The plan as text: what is pressed and why, what is left alone, and what is wrong before Godot runs. */
export function formatPlan(plan: ExplorePlan): string {
  const out = [`explore plan for ${plan.scene}`];
  out.push(plan.inputs.length ? `presses ${plan.inputs.length} input${plan.inputs.length === 1 ? "" : "s"}:` : "presses no input");
  for (const i of plan.inputs.slice(0, 40)) out.push(`  ${i.input}  (${i.why})`);
  if (plan.inputs.length > 40) out.push(`  +${plan.inputs.length - 40} more`);
  if (plan.buttonsInProject || plan.buttons.length) {
    out.push(`clicks the buttons on screen: ${plan.buttons.length} in the start scene, ${plan.buttonsInProject} in all scenes`);
    for (const b of plan.buttons.slice(0, 20)) out.push(`  ${b.path} (${b.type}${b.text ? ` "${b.text}"` : ""})`);
    if (plan.buttons.length > 20) out.push(`  +${plan.buttons.length - 20} more`);
  }
  if (plan.skipped.length) out.push(`not pressed: ${plan.skipped.slice(0, 30).map((s) => `${s.action} (${s.why})`).join(", ")}${plan.skipped.length > 30 ? `, +${plan.skipped.length - 30} more` : ""}`);
  for (const u of plan.unmapped.slice(0, 20)) out.push(`problem: ${u.file}:${u.line} reads the action "${u.action}", which is not in the Input Map: that code never runs (add it with godot_project_edit)`);
  if (plan.always.length) out.push(`must hold on every frame: ${plan.always.map((c) => c.text).join("; ")}`);
  for (const p of plan.problems) out.push(`problem: ${p}`);
  for (const n of plan.notes) out.push(`note: ${n}`);
  return `${out.join("\n")}\n`;
}
