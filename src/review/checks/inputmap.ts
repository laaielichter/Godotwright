import { describeInputEvent } from "../../godot/project-settings.js";
import { asNumber, isObject, type Variant, type VariantObject } from "../../godot/variant.js";
import { finding, type Finding } from "../rules.js";
import type { ProjectModel } from "../model.js";
import { allCode, codeLiterals, computedPieces, dataFilesText, hasUnreadableResource, maybeComputed, ownSettings, PROJECT_FILE, resourceStrings, type AuditOptions } from "./project-text.js";

/**
 * The Input Map audit, from project.godot `[input]` and what the code and scenes name: actions nothing uses, one
 * physical input bound to two actions, actions without a joypad binding in a project that has them, and actions with
 * no events at all. Only the project's own project.godot is audited (a base project's actions are not this project's).
 */

interface Action {
  name: string;
  line: number;
  /** Undefined when the value is not the `{deadzone, events}` dictionary Godot writes. */
  events?: VariantObject[];
}

interface Bound {
  action: Action;
  event: VariantObject;
  device: number;
}

const MODIFIERS = ["ctrl_pressed", "shift_pressed", "alt_pressed", "meta_pressed", "command_or_control_autoremap"];
const DEVICE_ALL = -1;
const MAX_LISTED = 8;

/**
 * What makes two events the same physical input, without the device. A key is matched as Godot's
 * InputEventKey.action_match does it: by keycode when it has one, else by physical keycode, else by key label.
 * Undefined for an event with nothing to match on (a Godot 3 `scancode`, another event class).
 */
function identity(event: VariantObject): string | undefined {
  const num = (key: string) => asNumber(event.props[key]) ?? 0;
  const mods = MODIFIERS.map((m) => (event.props[m] === true ? "1" : "0")).join("");
  switch (event.class) {
    case "InputEventKey": {
      const code = num("keycode") ? `k${num("keycode")}` : num("physical_keycode") ? `p${num("physical_keycode")}` : num("key_label") ? `l${num("key_label")}` : undefined;
      return code ? `key:${code}:${mods}` : undefined;
    }
    case "InputEventMouseButton":
      return num("button_index") ? `mouse:${num("button_index")}:${mods}` : undefined;
    case "InputEventJoypadButton":
      return `joybutton:${num("button_index")}`;
    case "InputEventJoypadMotion":
      return num("axis_value") === 0 ? undefined : `joyaxis:${num("axis")}:${num("axis_value") < 0 ? "-" : "+"}`;
    default:
      return undefined;
  }
}

const isJoypad = (e: VariantObject) => e.class === "InputEventJoypadButton" || e.class === "InputEventJoypadMotion";
const isKeyOrMouse = (e: VariantObject) => e.class === "InputEventKey" || e.class === "InputEventMouseButton";

function readActions(values: Record<string, Variant>, lines: Record<string, number>): Action[] {
  const out: Action[] = [];
  for (const [path, value] of Object.entries(values)) {
    if (!path.startsWith("input/")) continue;
    const action: Action = { name: path.slice("input/".length), line: lines[path] ?? 0 };
    if (typeof value === "object" && value !== null && !Array.isArray(value) && !("$type" in value)) {
      const events = (value as Record<string, Variant>)["events"];
      if (Array.isArray(events)) action.events = events.filter(isObject);
    }
    out.push(action);
  }
  return out;
}

export function checkInputMap(pm: ProjectModel, options: AuditOptions = {}): Finding[] {
  const settings = ownSettings(pm, options);
  if (!settings) return [];
  const actions = readActions(settings.values, settings.lines);
  if (actions.length === 0) return [];
  const out: Finding[] = [];
  const at = (a: Action) => a.line || undefined;
  const code = allCode(pm);

  // (d) An action without events never fires, unless the game binds or presses it itself.
  const boundAtRuntime = /\baction_add_event\b|\bActionAddEvent\b/.test(code);
  const pressed = new Set<string>();
  for (const m of code.matchAll(/\b(?:action_press|action_release|ActionPress|ActionRelease)\s*\(\s*&?"([^"\n]{1,200})"/g)) pressed.add(m[1]!);
  // A TouchScreenButton or an InputEventAction (in a scene, or built in code) presses the action without an event.
  for (const m of code.matchAll(/\.\s*(?:action|Action)\s*=\s*&?"([^"\n]{1,200})"/g)) pressed.add(m[1]!);
  for (const file of pm.data.resources.values()) {
    for (const holder of [...file.nodes, ...file.subResources]) {
      const action = holder.props["action"];
      if (typeof action === "string") pressed.add(action);
    }
  }
  if (!boundAtRuntime) {
    for (const a of actions) {
      if (a.events?.length !== 0 || a.name.startsWith("ui_") || pressed.has(a.name)) continue;
      out.push(finding("structure/input-action-no-events", PROJECT_FILE, at(a), `Input action "${a.name}" has no events, so it never fires. Bind a key, button or axis to it in Project Settings > Input Map, or remove the action.`));
    }
  }

  // (b) The same physical input on two gameplay actions.
  const groups = new Map<string, Bound[]>();
  for (const action of actions) {
    if (action.name.startsWith("ui_")) continue;
    const seen = new Set<string>();
    for (const event of action.events ?? []) {
      const id = identity(event);
      const device = asNumber(event.props["device"]) ?? 0;
      if (!id || seen.has(`${id}@${device}`)) continue;
      seen.add(`${id}@${device}`);
      const list = groups.get(id) ?? [];
      list.push({ action, event, device });
      groups.set(id, list);
    }
  }
  // One finding per pair of actions, with every input they share.
  const pairs = new Map<string, { first: Action; second: Action; labels: string[] }>();
  for (const list of groups.values()) {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i]!;
        const b = list[j]!;
        // An event for all devices (-1, what the editor writes) meets every device; two set devices must be the same.
        if (a.action === b.action || !(a.device === DEVICE_ALL || b.device === DEVICE_ALL || a.device === b.device)) continue;
        const [first, second] = a.action.line <= b.action.line ? [a, b] : [b, a];
        const key = `${first!.action.name}\u0000${second!.action.name}`;
        const pair = pairs.get(key) ?? { first: first!.action, second: second!.action, labels: [] };
        const label = describeInputEvent(first!.event.class, first!.event.props);
        if (!pair.labels.includes(label)) pair.labels.push(label);
        pairs.set(key, pair);
      }
    }
  }
  for (const { first, second, labels } of pairs.values()) {
    out.push(
      finding(
        "structure/duplicate-input-binding",
        PROJECT_FILE,
        at(second),
        `Input actions "${first.name}" and "${second.name}" are both bound to ${labels.join(", ")}: one press fires both. Fine when they are never read in the same state (a menu and gameplay, two control schemes); otherwise give one of them another binding.`,
      ),
    );
  }

  // (c) A project with joypad bindings: gameplay actions that only a keyboard or mouse can press.
  const gameplay = actions.filter((a) => !a.name.startsWith("ui_") && a.events);
  if (gameplay.some((a) => a.events!.some(isJoypad))) {
    const missing = gameplay.filter((a) => a.events!.some(isKeyOrMouse) && !a.events!.some(isJoypad));
    if (missing.length > 0) {
      const names = missing.slice(0, MAX_LISTED).map((a) => `"${a.name}"`).join(", ");
      const more = missing.length > MAX_LISTED ? ` and ${missing.length - MAX_LISTED} more` : "";
      out.push(
        finding(
          "structure/input-no-gamepad",
          PROJECT_FILE,
          at(missing[0]!),
          `Other actions have joypad bindings, but ${missing.length === 1 ? "this action has" : "these actions have"} only keyboard or mouse events: ${names}${more}. Add a joypad button or axis in Project Settings > Input Map if a controller should reach ${missing.length === 1 ? "it" : "them"}.`,
        ),
      );
    }
  }

  out.push(...unusedActions(pm, actions, code));
  return out;
}

/** (a) Actions that no script, scene, resource or data file names. */
function unusedActions(pm: ProjectModel, actions: Action[], code: string): Finding[] {
  // Without code to read (no scripts, or a GDExtension library that reads input itself) nothing can be called unused.
  if (pm.data.scripts.size + pm.data.csharp.size === 0 || hasUnreadableResource(pm)) return [];
  // The game walks the whole Input Map (a rebinding menu, a generic dispatcher): every action is used.
  if (/\bget_actions\s*\(|\bGetActions\s*\(|["']input\//.test(code)) return [];
  const candidates = actions.filter((a) => !a.name.startsWith("ui_") && a.name !== "");
  if (candidates.length === 0) return [];

  const used = new Set<string>();
  for (const lit of codeLiterals(pm)) used.add(lit.value);
  for (const set of resourceStrings(pm).values()) for (const s of set) used.add(s);
  const pieces = computedPieces(pm);
  const out: Finding[] = [];
  let data: string | undefined;
  for (const a of candidates) {
    if (used.has(a.name) || maybeComputed(a.name, pieces)) continue;
    data ??= dataFilesText(pm);
    if (data.includes(a.name)) continue;
    out.push(finding("structure/unused-input-action", PROJECT_FILE, a.line || undefined, `Input action "${a.name}" is in the Input Map, but no script, scene or resource names it. Remove it, or read it (Input.is_action_pressed("${a.name}")).`));
  }
  return out;
}
