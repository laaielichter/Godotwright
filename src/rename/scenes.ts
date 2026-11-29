import { blocksOf } from "../godot/blocks.js";
import { refId, type ResourceFile, type SceneNode } from "../godot/scene.js";
import { formatVariant } from "../godot/variant.js";
import { resolveResPath } from "../project/files.js";
import type { ProjectData } from "../scan/scan.js";
import type { Usage } from "../usages/usages.js";

/**
 * What a rename by name changes in scenes and resources beyond what `findUsages` lists: the node paths that run through
 * a renamed node (also through instanced scenes), the saved values of a renamed exported variable, InputEventAction
 * values of a renamed input action and the script_class of a renamed class_name. Each pass edits `lines` of one file in
 * place (one line for one line, so line numbers stay true) and returns the lines it could not change safely.
 */

const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The project file an ext_resource of `res` names: its path as Godot loads it, or its uid's file. */
export function extTarget(data: ProjectData, res: ResourceFile, id: string | undefined): string | undefined {
  const ext = res.extResources.find((x) => x.id === id);
  if (!ext) return undefined;
  const known = (p: string | undefined) => p !== undefined && (data.resources.has(p) || data.csharp.has(p) || data.sources.has(p));
  if (known(ext.path)) return ext.path;
  return (ext.uid ? data.uids.get(ext.uid) : undefined) ?? ext.path;
}

/** The script of a node: its own, or the one on the root of the scene it is an instance of or lives in. */
export function scriptOfNode(data: ProjectData, res: ResourceFile, path: string, depth = 0): string | undefined {
  if (depth > 8) return undefined;
  const inInstance = (node: SceneNode, rest: string): string | undefined => {
    const scene = extTarget(data, res, node.instanceRef);
    const sub = scene ? data.resources.get(scene) : undefined;
    return sub ? scriptOfNode(data, sub, rest, depth + 1) : undefined;
  };
  const node = res.nodes.find((n) => n.path === path);
  if (node?.scriptRef) return extTarget(data, res, node.scriptRef);
  if (node?.instanceRef) return inInstance(node, ".");
  if (node?.type) return undefined;
  // A node of an instanced scene (changed here, or only named by a connection): look it up in that scene.
  const parts = path === "." ? [] : path.split("/");
  for (let i = parts.length - 1; i >= 0; i--) {
    const ancestor = res.nodes.find((n) => n.path === (i === 0 ? "." : parts.slice(0, i).join("/")));
    if (ancestor?.instanceRef) return inInstance(ancestor, parts.slice(i).join("/"));
  }
  return undefined;
}

/** A node that this file makes (the root, a typed node or an instance), not one it only changes inside an instance. */
const madeHere = (n: SceneNode): boolean => n.path === "." || n.type !== undefined || n.instanceRef !== undefined;

/**
 * Every node of a scene's tree by path, also the ones its instanced scenes bring (through inherited scenes too), and
 * whether the rename changes its name: it is called `from` and the file that makes it is one the rename writes.
 */
export function sceneTree(data: ProjectData, file: string, from: string, inScope: (file: string) => boolean, cache = new Map<string, Map<string, boolean>>(), stack: string[] = []): Map<string, boolean> {
  const known = cache.get(file);
  if (known) return known;
  const out = new Map<string, boolean>();
  const res = data.resources.get(file);
  if (!res || stack.includes(file) || stack.length > 16) return out;
  // Kept while it is built: a scene that instances itself (Godot refuses to load one) ends here.
  cache.set(file, out);
  for (const n of res.nodes) {
    if (madeHere(n)) out.set(n.path, n.name === from && inScope(file));
    if (!n.instanceRef) continue;
    const sub = extTarget(data, res, n.instanceRef);
    if (!sub) continue;
    for (const [p, renamed] of sceneTree(data, sub, from, inScope, cache, [...stack, file])) {
      if (p === ".") continue;
      const key = n.path === "." ? p : `${n.path}/${p}`;
      if (!out.has(key)) out.set(key, renamed);
    }
  }
  return out;
}

const NODE_PATH = /NodePath\("((?:[^"\\]|\\.)*)"\)/g;

/**
 * Renames the node in every path of one scene that runs through it: parent=, from= and to= of nodes and connections,
 * [editable path=], NodePath values of nodes (read from the node that holds them) and of ViewportTextures (read from the
 * scene root). Animation tracks and other resources' NodePaths are relative to a node this cannot know, so a line of
 * those that names the node is returned to check by hand. Also says which `name=` lines are a node the rename changes.
 */
export function renameNodePaths(
  data: ProjectData,
  file: string,
  lines: string[],
  from: string,
  to: string,
  inScope: (file: string) => boolean,
  cache = new Map<string, Map<string, boolean>>(),
): { skipped: Usage[]; renamedAt: Set<number> } {
  const skipped: Usage[] = [];
  const renamedAt = new Set<number>();
  const res = data.resources.get(file);
  if (!res) return { skipped, renamedAt };
  const segment = new RegExp(`NodePath\\("(?:[^"]*/)?%?${esc(from)}[/:"]`);
  const tree = res.kind === "scene" ? sceneTree(data, file, from, inScope, cache) : new Map<string, boolean>();
  const renamed = (path: string) => tree.get(path) === true;
  if (res.kind === "resource") {
    // A resource has no tree: its NodePaths (an animation library's tracks) are read from a node of a scene that uses it.
    lines.forEach((line, i) => {
      if (!line.startsWith("[") && segment.test(line)) skipped.push({ file, line: i + 1, kind: "node path", text: line.trim().slice(0, 140) });
    });
    return { skipped, renamedAt };
  }
  if (![...tree.values()].some(Boolean)) return { skipped, renamedAt };
  for (const n of res.nodes) if (n.name === from && renamed(n.path)) renamedAt.add(n.line);

  /** A path from the scene root, with each step that is the renamed node renamed. */
  const fromRoot = (path: string): string => {
    if (path === "." || path === "") return path;
    const parts = path.split("/");
    const out = parts.map((p, i) => (p === from && renamed(parts.slice(0, i + 1).join("/")) ? to : p));
    return out.join("/");
  };
  /** A NodePath as written, read from the node at `holder`. */
  const relative = (holder: string, raw: string): string => {
    if (raw.startsWith("/") || raw === "") return raw;
    const colon = raw.indexOf(":");
    const parts = (colon < 0 ? raw : raw.slice(0, colon)).split("/");
    const suffix = colon < 0 ? "" : raw.slice(colon);
    let at = holder === "." ? [] : holder.split("/");
    let i = 0;
    if (parts[0]?.startsWith("%")) {
      const name = parts[0].slice(1);
      const unique = res.nodes.find((n) => n.uniqueName && n.name === name && madeHere(n));
      if (!unique) return raw;
      at = unique.path === "." ? [] : unique.path.split("/");
      if (name === from && renamed(unique.path)) parts[0] = `%${to}`;
      i = 1;
    }
    for (; i < parts.length; i++) {
      const part = parts[i]!;
      if (part === "." || part === "") continue;
      if (part === "..") {
        if (!at.length) return raw;
        at.pop();
        continue;
      }
      at.push(part);
      if (part === from && renamed(at.join("/"))) parts[i] = to;
    }
    return parts.join("/") + suffix;
  };
  const values = (line: string, holder: string) =>
    line.replace(NODE_PATH, (all, raw: string) => {
      const next = relative(holder, raw);
      return next === raw ? all : `NodePath(${formatVariant(next)})`;
    });
  const attr = (line: string, keys: string[]) =>
    line.replace(new RegExp(`\\b(${keys.join("|")})="((?:[^"\\\\]|\\\\.)*)"`, "g"), (all, key: string, value: string) => {
      const next = fromRoot(value);
      return next === value ? all : `${key}=${formatVariant(next)}`;
    });

  const nodeAt = new Map(res.nodes.map((n) => [n.line, n]));
  for (const block of blocksOf(lines)) {
    const header = block.start;
    if (block.tag === "node") {
      lines[header] = attr(lines[header] ?? "", ["parent", "owner"]);
      const node = nodeAt.get(header + 1);
      if (!node) continue;
      for (let i = header + 1; i < block.end; i++) if (lines[i]?.includes("NodePath(")) lines[i] = values(lines[i]!, node.path);
    } else if (block.tag === "connection") lines[header] = attr(lines[header] ?? "", ["from", "to"]);
    else if (block.tag === "editable") lines[header] = attr(lines[header] ?? "", ["path"]);
    else if (block.tag === "sub_resource") {
      const rootRelative = block.attrs["type"] === "ViewportTexture";
      for (let i = header + 1; i < block.end; i++) {
        const line = lines[i] ?? "";
        if (!line.includes("NodePath(")) continue;
        if (rootRelative) lines[i] = values(line, ".");
        else if (segment.test(line)) skipped.push({ file, line: i + 1, kind: "node path", text: `${String(block.attrs["type"])}: ${line.trim()}`.slice(0, 140) });
      }
    }
  }
  return { skipped, renamedAt };
}

/**
 * The res:// path of the project script that `script` extends: by class_name, by uid, or by path. A path without a
 * scheme starts from the script's own folder, as Godot reads `extends "base.gd"` (gdscript_analyzer.cpp joins it to
 * the script's base dir). Undefined for a Godot class or a script that is not in the project.
 */
export function baseScriptOf(data: ProjectData, script: { path: string; extends?: string }): string | undefined {
  const raw = script.extends?.trim().replace(/^["']|["']$/g, "");
  if (!raw) return undefined;
  const named = data.map.scripts.find((s) => s.className === raw);
  if (named) return named.path;
  const file = (raw.split(/(?<=\.gd)["']?\./)[0] ?? raw).replace(/["']$/, "");
  if (file.startsWith("uid://")) return data.uids.get(file);
  if (!/^(res:\/\/|\.\.?\/)|\.gd$/.test(file)) return undefined;
  const path = resolveResPath(script.path.split("::")[0]!, file);
  return data.map.scripts.some((s) => s.path === path) ? path : undefined;
}

/** The scripts that declare `name` as a variable, and every script that extends one of them (by class_name, path or uid). */
export function scriptsWithVariable(data: ProjectData, name: string): Set<string> {
  const scripts = data.map.scripts;
  const out = new Set(scripts.filter((s) => s.variables.some((v) => v.name === name)).map((s) => s.path));
  for (let grew = true; grew; ) {
    grew = false;
    for (const s of scripts) {
      if (out.has(s.path) || !s.extends) continue;
      const base = baseScriptOf(data, s);
      if (base && out.has(base)) {
        out.add(s.path);
        grew = true;
      }
    }
  }
  return out;
}

/**
 * The saved values of an exported variable: `from = ...` in nodes, sub_resources and the [resource] of a .tres whose
 * script is one of `scripts` (also through an instance's root), and its entry in a node's node_paths=.
 */
export function renameSavedProperty(data: ProjectData, file: string, lines: string[], from: string, to: string, scripts: Set<string>): void {
  const res = data.resources.get(file);
  if (!res || !scripts.size) return;
  const key = new RegExp(`^${esc(from)}(\\s*=)`);
  const prop = (line: number | undefined) => {
    if (line !== undefined && lines[line - 1] !== undefined) lines[line - 1] = lines[line - 1]!.replace(key, `${to}$1`);
  };
  const blocks = blocksOf(lines);
  for (const node of res.nodes) {
    const block = blocks.find((b) => b.start === node.line - 1);
    if (!block) continue;
    const listed = new RegExp(`(\\bnode_paths=PackedStringArray\\([^)\\]]*)"${esc(from)}"`);
    const hasProp = block.propLines[from] !== undefined;
    if (!hasProp && !listed.test(lines[block.start] ?? "")) continue;
    if (!scripts.has(scriptOfNode(data, res, node.path) ?? "")) continue;
    prop(block.propLines[from]);
    lines[block.start] = (lines[block.start] ?? "").replace(listed, `$1"${to}"`);
  }
  if (res.resource && scripts.has(extTarget(data, res, res.scriptRef) ?? "")) prop(res.resource.propLines[from]);
  for (const sub of res.subResources) if (sub.propLines[from] !== undefined && scripts.has(extTarget(data, res, refId(sub.props["script"])) ?? "")) prop(sub.propLines[from]);
}

/** `action = &"jump"` of InputEventAction resources (the events of a Button's Shortcut) for a renamed input action. */
export function renameActionValues(data: ProjectData, file: string, lines: string[], from: string, to: string): void {
  const res = data.resources.get(file);
  if (!res) return;
  const value = new RegExp(`^(action\\s*=\\s*&?)"${esc(from)}"`);
  const at = (line: number | undefined) => {
    if (line !== undefined && lines[line - 1] !== undefined) lines[line - 1] = lines[line - 1]!.replace(value, `$1"${to}"`);
  };
  for (const sub of res.subResources) if (sub.type === "InputEventAction" && sub.props["action"] === from) at(sub.propLines["action"]);
  if (res.resourceType === "InputEventAction" && res.resource?.props["action"] === from) at(res.resource.propLines["action"]);
}

/** The `script_class="..."` Godot keeps in the header of a resource whose script has that class_name. */
export function renameScriptClass(data: ProjectData, file: string, lines: string[], from: string, to: string): void {
  const line = data.resources.get(file)?.headerLine;
  if (line === undefined || lines[line - 1] === undefined) return;
  lines[line - 1] = lines[line - 1]!.replace(new RegExp(`(\\bscript_class=)"${esc(from)}"`), `$1"${to}"`);
}
