import { existsSync, readFileSync } from "node:fs";
import { fromResPath } from "../project/files.js";
import type { ResourceOp } from "../resource/types.js";
import type { SceneEdit } from "../scene/edit.js";

/**
 * Where a tuned value is saved (godot_tune op save). The game says where the value comes from (game_ops.gd tune):
 * a property of a node in a scene, or of a resource (a .tres file, a sub-resource of a scene, or an imported one). The
 * plan follows that: a scene edit, a resource edit, or a refusal that says where to change it instead: a value a
 * script assigns, or an AnimationPlayer keys, would be overwritten when the game runs.
 */

export interface TweakSource {
  kind: "node" | "resource";
  /** node: the scene file that holds the node (res://), "" for a node made in code. */
  scene?: string;
  /** node: the node's path in that scene ("." for its root). */
  node?: string;
  /** resource: its resource_path: res://x.tres, res://main.tscn::Environment_x, res://car.glb::..., or "". */
  resource?: string;
  key: string;
  class: string;
}

/** A tuned value as the game lists it. */
export interface Tweak {
  /** As asked: a node path, or camera, environment, sun. */
  node: string;
  /** The node's path from the scene root. */
  path: string;
  /** As asked, e.g. light_energy or environment:tonemap_exposure. */
  prop: string;
  value?: string;
  original: string;
  /** The whole property a save writes (position for position:x) and its value now. */
  whole_prop?: string;
  whole?: string;
  source?: TweakSource;
  script?: string;
  animated?: string;
  gone?: boolean;
}

export type SavePlan =
  | { kind: "scene"; tweak: Tweak; file: string; edit: Extract<SceneEdit, { op: "set" }> }
  | { kind: "resource"; tweak: Tweak; file: string; ops: ResourceOp[] }
  | { kind: "refused"; tweak: Tweak; why: string };

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The first line of a script that assigns the property (not its declaration), as "res://x.gd:12", or undefined. */
export function assignedIn(root: string, script: string, prop: string): string | undefined {
  const file = script.startsWith("res://") ? fromResPath(root, script) : script;
  if (!existsSync(file)) return undefined;
  const lines = readFileSync(file, "utf8").split(/\r?\n/);
  const name = escape(prop);
  const assign = new RegExp(`^\\s+(?:self\\.)?${name}(?:\\.[\\w.]+)?\\s*(?:[-+*/]?=)(?!=)`);
  const call = new RegExp(`^\\s+(?:self\\.)?set\\(\\s*["']${name}["']`);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^\s*(?:@\w+(?:\([^)]*\))?\s+)*(?:static\s+)?(?:var|const)\b/.test(line)) continue;
    if (assign.test(line) || call.test(line)) return `${script}:${i + 1}`;
  }
  return undefined;
}

/** How one tweak is saved, or why it is not. */
export function planSave(root: string, tweak: Tweak): SavePlan {
  const refuse = (why: string): SavePlan => ({ kind: "refused", tweak, why });
  if (tweak.gone) return refuse("the object it was set on is gone from the game");
  const src = tweak.source;
  if (!src) return refuse("the game did not say where the value comes from");
  const prop = tweak.whole_prop ?? src.key.split(":")[0]!;
  const value = tweak.whole ?? tweak.value ?? "";
  if (tweak.animated) return refuse(`${tweak.path}.${prop} is keyed by ${tweak.animated}: the animation sets it every time it plays. Change the key in the animation instead (godot_animation)`);
  if (src.kind === "node" && tweak.script) {
    const where = assignedIn(root, tweak.script, prop);
    if (where) return refuse(`set in ${where}: the script assigns ${prop} when the game runs, so a value saved in the scene would be overwritten. Change it there`);
  }
  if (src.kind === "node") {
    if (!src.scene) return refuse(`${tweak.path} is made in code at run time, not saved in a scene: change the code that makes it`);
    if (!src.scene.endsWith(".tscn")) return refuse(`${tweak.path} is in ${src.scene}, which is not a text scene (.tscn)`);
    return { kind: "scene", tweak, file: src.scene, edit: { op: "set", node: src.node ?? ".", property: prop, value } };
  }
  const res = src.resource ?? "";
  if (!res) return refuse(`the ${src.class} of ${tweak.path} is made in code at run time: change the code that makes it`);
  const [file, sub] = res.split("::") as [string, string | undefined];
  if (/\.(glb|gltf|blend|fbx|obj|dae)$/i.test(file))
    return refuse(`the ${src.class} is imported from ${file}: a save there would be lost on the next import. Change the import settings (godot_resource_edit on ${file}.import), or give the node a material_override saved as a .tres`);
  if (/\.(res|scn)$/i.test(file)) return refuse(`${file} is a binary resource; save it as .tres to tune it`);
  if (!/\.(tres|tscn)$/i.test(file)) return refuse(`${res} is not a text resource or scene`);
  return { kind: "resource", tweak, file, ops: [{ op: "set", key: prop, value, ...(sub ? { sub } : {}) }] };
}
