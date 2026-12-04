import { nearest } from "../../api/api.js";
import { refId, type ResourceFile, type SceneNode, type SubResource } from "../../godot/scene.js";
import { isCall, type Variant } from "../../godot/variant.js";
import type { NodeInfo } from "../../scan/types.js";
import { finding, type Finding } from "../rules.js";
import type { GType, ProjectModel } from "../model.js";
import { codeLiterals } from "./project-text.js";

/**
 * Animation track integrity: the tracks of the animations an AnimationPlayer holds in its scene (the Animation
 * sub-resources of its AnimationLibrary sub-resources, the layout `src/animation` reads and writes), checked against
 * the nodes of that scene. A track whose node is gone, or whose property the node does not have, is skipped by Godot
 * at run time: the animation plays and that part of it does nothing.
 */

/** Where a node path leads: the node, `null` when the scene has no such node, `undefined` when it cannot be known. */
export type Resolved = { node: NodeInfo; scene: string } | null | undefined;

const nodePathOf = (value: Variant | undefined): string | undefined => (isCall(value, "NodePath") && typeof value.args[0] === "string" ? value.args[0] : undefined);

/** Follows a relative node path from a node of a scene; undefined when it leaves the scene. */
function walk(from: string, path: string): string | undefined {
  const out = from === "." ? [] : from.split("/");
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (!out.length) return undefined;
      out.pop();
    } else out.push(part);
  }
  return out.join("/") || ".";
}

/**
 * The scene path of the node that the paths of `holder` start from: its `property` (root_node of an AnimationPlayer,
 * root_path of a MultiplayerSynchronizer; both default to the parent). Undefined when that node is outside the scene
 * or not in it.
 */
export function pathRoot(pm: ProjectModel, scene: string, holder: SceneNode, property: string): string | undefined {
  const raw = nodePathOf(holder.props[property]) ?? "..";
  if (raw.startsWith("/") || raw.includes("%")) return undefined;
  const root = walk(holder.path, raw);
  return root !== undefined && pm.resolveNode(scene, ".", root) ? root : undefined;
}

/**
 * Resolves the node part of a track or replication path from `root` (a node path in the scene). `%Unique` names are
 * looked up in the scene (and its base scenes); a path into an instanced scene that cannot be read stays unknown.
 */
export function resolveFrom(pm: ProjectModel, scene: string, root: string, nodePath: string): Resolved {
  if (nodePath.startsWith("/")) return undefined;
  const parts = nodePath.split("/").filter((p) => p !== "" && p !== ".");
  if (parts.length === 0) return pm.resolveNode(scene, ".", root);
  if (parts.slice(1).some((p) => p.includes("%"))) return undefined;
  if (parts[0]!.startsWith("%")) {
    // A unique name is looked up in the scene that owns the root; a root inside an instanced scene has another owner.
    if (pm.resolveNode(scene, ".", root)?.scene !== scene) return undefined;
    const unique = pm.uniqueNode(scene, parts[0]!.slice(1));
    if (!unique) return unique;
    return pm.resolveNode(scene, unique.path, parts.slice(1).join("/"));
  }
  return pm.resolveNode(scene, root, parts.join("/"));
}

/** The first part of a node path that does not resolve, e.g. `Arm` for `Body/Arm/Hand` when Body has no Arm. */
export function firstMissing(pm: ProjectModel, scene: string, root: string, nodePath: string): string {
  const parts = nodePath.split("/").filter((p) => p !== "" && p !== ".");
  for (let i = 1; i <= parts.length; i++) {
    if (resolveFrom(pm, scene, root, parts.slice(0, i).join("/")) === null) return parts[i - 1]!;
  }
  return parts[parts.length - 1] ?? nodePath;
}

/** Node names of a scene (and unique names with their `%`), for a "did you mean". */
export function nodeNames(pm: ProjectModel, scene: string): string[] {
  const names = new Set<string>();
  for (const n of pm.scenes.get(scene)?.nodes ?? []) {
    if (n.path !== ".") names.add(n.name);
    if (n.uniqueName) names.add(`%${n.name}`);
  }
  return [...names];
}

export function suggestNode(pm: ProjectModel, scene: string, missing: string): string {
  const near = nearest(missing, nodeNames(pm, scene), 1);
  return near.length ? ` Did you mean "${near[0]}"?` : "";
}

/** String literals of the project's code, to leave nodes the code makes at run time alone. */
export function madeInCode(pm: ProjectModel): Set<string> {
  let set = namesInCode.get(pm);
  if (!set) {
    set = new Set(codeLiterals(pm).map((l) => l.value));
    namesInCode.set(pm, set);
  }
  return set;
}
const namesInCode = new WeakMap<ProjectModel, Set<string>>();

/**
 * Properties the class reference does not list as members and Godot still takes: what every object has, and old names
 * some classes keep reading (Decal.extents, AnimatedSprite2D.frames).
 */
const UNLISTED = new Set(["script", "layout_mode", "anchors_preset", "extents", "frames", "playing"]);

interface PlayerAnimation {
  name: string;
  animation: SubResource;
}

/** The animations an AnimationPlayer holds in its own scene file: library sub-resources, and their Animation sub-resources. */
function animationsOf(file: ResourceFile, player: SceneNode): PlayerAnimation[] {
  const out: PlayerAnimation[] = [];
  const sub = (value: Variant | undefined, type: string) => {
    const id = refId(value, "SubResource");
    return id === undefined ? undefined : file.subResources.find((s) => s.id === id && s.type === type);
  };
  // Godot 4.6 and later write one `libraries/<name>` property per library; before that it was one dictionary.
  const libraries: [string, Variant][] = [];
  const dict = player.props["libraries"];
  if (typeof dict === "object" && dict !== null && !Array.isArray(dict) && !("$type" in dict)) libraries.push(...Object.entries(dict as Record<string, Variant>));
  for (const [key, value] of Object.entries(player.props)) if (key.startsWith("libraries/")) libraries.push([key.slice("libraries/".length), value]);
  for (const [libName, libRef] of libraries) {
    const data = sub(libRef, "AnimationLibrary")?.props["_data"];
    if (typeof data !== "object" || data === null || Array.isArray(data) || "$type" in data) continue;
    for (const [name, ref] of Object.entries(data as Record<string, Variant>)) {
      const animation = sub(ref, "Animation");
      if (animation) out.push({ name: libName ? `${libName}/${name}` : name, animation });
    }
  }
  return out;
}

const trackCount = (animation: SubResource): number => Object.keys(animation.props).reduce((n, k) => Math.max(n, Number(/^tracks\/(\d+)\//.exec(k)?.[1] ?? -1) + 1), 0);

export function checkAnimationTracks(pm: ProjectModel): Finding[] {
  const out: Finding[] = [];
  for (const [path, file] of pm.data.resources) {
    if (file.kind !== "scene" || pm.data.external.has(path) || !pm.scenes.has(path)) continue;
    for (const player of file.nodes) {
      if (player.type !== "AnimationPlayer") continue;
      const animations = animationsOf(file, player);
      if (animations.length === 0) continue;
      const root = pathRoot(pm, path, player, "root_node");
      if (root === undefined) continue;
      const rootLabel = root === "." ? "the scene root" : `"${root}"`;
      for (const { name, animation } of animations) {
        for (let i = 0; i < trackCount(animation); i++) {
          if (animation.props[`tracks/${i}/enabled`] === false) continue;
          const type = animation.props[`tracks/${i}/type`];
          const trackPath = nodePathOf(animation.props[`tracks/${i}/path`]);
          if (typeof type !== "string" || trackPath === undefined || trackPath === "") continue;
          const line = animation.propLines[`tracks/${i}/path`] ?? animation.line;
          const colon = trackPath.indexOf(":");
          const nodePart = colon < 0 ? trackPath : trackPath.slice(0, colon);
          const found = resolveFrom(pm, path, root, nodePart);
          if (found === undefined) continue;
          if (found === null) {
            const missing = firstMissing(pm, path, root, nodePart);
            // A node the code names may be one it adds before the animation plays.
            if (madeInCode(pm).has(missing.replace(/^%/, ""))) continue;
            out.push(
              finding(
                "structure/animation-missing-node",
                path,
                line,
                `Animation "${name}" of ${player.path === "." ? player.name : player.path}: track ${i} (${type}) has the path "${trackPath}", but there is no node "${missing}" from ${rootLabel} (the player's root_node). Godot cannot resolve the track and skips it.${suggestNode(pm, path, missing)}`,
              ),
            );
            continue;
          }
          if (colon < 0 || (type !== "value" && type !== "bezier")) continue;
          const property = trackPath.slice(colon + 1).split(":")[0]!;
          // Names with a slash are made at run time (shader_parameter/x, metadata/x, theme_override_colors/x, bones/0/...).
          if (property === "" || property.includes("/") || UNLISTED.has(property)) continue;
          const nodeType = pm.nodeType(found.node);
          const known = knownProperties(pm, nodeType);
          if (!known || nodeType === null || nodeType === undefined || pm.memberOf(nodeType, property)) continue;
          // Only a name that reads as a typo of a property the node has. Any other unknown name may be one a class
          // still takes without listing it (a deprecated name, a property it makes at run time).
          const near = nearest(property, [...new Set(known)], 1);
          if (near.length === 0) continue;
          out.push(
            finding(
              "structure/animation-unknown-property",
              path,
              line,
              `Animation "${name}" of ${player.path === "." ? player.name : player.path}: track ${i} (${type}) animates "${property}" on "${nodePart || "."}", but ${typeLabel(nodeType)} has no property "${property}". Godot skips the track. Did you mean "${near[0]}"?`,
            ),
          );
        }
      }
    }
  }
  return out;
}

function typeLabel(type: GType): string {
  return type.kind === "native" ? type.name : type.kind === "script" ? (type.model.name ?? type.model.path.slice("res://".length)) : "it";
}

/**
 * The property names of a node type, or undefined when its properties cannot all be known: a class the bundled API
 * does not have (C#, GDExtension), a script with `_get`/`_set`, or an unknown base.
 */
function knownProperties(pm: ProjectModel, type: GType | undefined | null): string[] | undefined {
  if (!type || type.kind === "enum") return undefined;
  const names: string[] = [];
  let nativeName: string;
  if (type.kind === "script") {
    const chain = pm.chain(type.model);
    if (chain.some((c) => c.dynamic)) return undefined;
    for (const c of chain) names.push(...c.outline.variables.map((v) => v.name));
    nativeName = type.node ?? pm.nativeOf(type.model);
  } else {
    nativeName = type.name;
  }
  if (pm.api.getClass(nativeName)?.name !== nativeName) return undefined;
  for (const cls of pm.api.ancestors(nativeName)) names.push(...(cls.members ?? []).map((m) => m.name));
  return names;
}
