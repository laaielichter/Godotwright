import { bareType, scriptClass } from "../../godot/csharp.js";
import type { ResourceFile } from "../../godot/scene.js";
import type { SceneInfo } from "../../scan/types.js";
import type { ClassModel, ProjectModel } from "../model.js";
import { VALUE_TYPES } from "../model.js";
import { finding, type Finding } from "../rules.js";

/**
 * structure/unset-export: an exported Object, Node, Resource or NodePath variable of a scene node's script that no
 * scene sets (the node's own scene, the scenes it inherits from, and every scene that instances or inherits it), no
 * code assigns, and the script uses without a null check. It is null (or an empty NodePath) when the node runs, so the
 * first use stops with a null error. Reported on the node in the scene, with the script line that will fail.
 *
 * Quiet whenever the value may come from somewhere: a default value, a property line for it in any scene on the way,
 * an assignment to it in code (`x.target = ...`, `target = ...`, its name in a string, as `set("target", ...)` uses),
 * or any check of it in the script (`if target:`, `target != null`, `is_instance_valid(target)`, `assert(target)`, ...).
 */
export function checkUnsetExports(pm: ProjectModel): Finding[] {
  const out: Finding[] = [];
  const { data } = pm;
  const scenes = new Map(data.map.scenes.map((s) => [s.path, s]));
  /** Scenes that instance a scene (inherited ones too): scene path -> [scene, node index]. */
  const instancedBy = new Map<string, { scene: SceneInfo; node: number }[]>();
  for (const scene of data.map.scenes) {
    scene.nodes.forEach((n, i) => {
      if (!n.instance) return;
      const list = instancedBy.get(n.instance) ?? [];
      list.push({ scene, node: i });
      instancedBy.set(n.instance, list);
    });
  }
  const code = [...data.sources.values(), ...[...data.csharp.values()].map((c) => c.source)];
  // A property set by a name made at run time (`node.set(key, value)` in a loader) may be any of them.
  // (Two arguments, the first not a literal: a property setter `set(value):` has one.)
  if (code.some((c) => /(?<![\w])(?:set|set_deferred|set_indexed|Set|SetDeferred|SetIndexed)\s*\(\s*(?![&^]?["'@]|[\w.]*PropertyName\.)[^,()"']+,/.test(c))) return out;
  const assignedInCode = new Map<string, boolean>();
  const assigned = (name: string): boolean => {
    let hit = assignedInCode.get(name);
    if (hit === undefined) {
      const re = new RegExp(`\\.\\s*${name}\\s*(?:[-+*/%|&^]|<<|>>)?=(?!=)|["']${name}["']`);
      hit = code.some((c) => re.test(c));
      assignedInCode.set(name, hit);
    }
    return hit;
  };

  for (const scene of data.map.scenes) {
    if (scene.external) continue;
    if (!data.resources.has(scene.path)) continue;
    for (const node of scene.nodes) {
      if (!node.script) continue;
      const exports = node.script.endsWith(".cs") ? csharpExports(pm, node.script) : gdExports(pm, node.script);
      if (!exports.length) continue;
      const props = valuesOnTheWay(scene, node.path, scenes, instancedBy, data.resources);
      for (const e of exports) {
        if (props.has(e.name) || assigned(e.name)) continue;
        const use = e.use();
        if (!use) continue;
        const name = node.path === "." ? (scene.rootName ?? ".") : node.path;
        out.push(
          finding(
            "structure/unset-export",
            scene.path,
            node.line,
            `Node "${name}": ${e.label} is never set (no scene sets it and no code assigns it), but ${use.file}:${use.line} uses it without a check (${use.text}); it is ${e.kind === "nodepath" ? "an empty NodePath" : "null"} when the node runs, so that line stops with a null error. Assign it in the scene, or check it first.`,
          ),
        );
      }
    }
  }
  return out;
}

interface ExportUse {
  name: string;
  /** How the message names it: `@export var target: Node2D` or `[Export] Node2D Target`. */
  label: string;
  kind: "object" | "nodepath";
  /** The first use without a check, or undefined when the script checks it (or never uses it). */
  use: () => { file: string; line: number; text: string } | undefined;
}

/** Exported reference variables of a GDScript and its parent scripts, without a default value. */
function gdExports(pm: ProjectModel, path: string): ExportUse[] {
  const top = pm.scripts.get(path);
  if (!top) return [];
  const chain = pm.chain(top);
  const out: ExportUse[] = [];
  const seen = new Set<string>();
  for (const m of chain) {
    for (const v of m.outline.variables) {
      if (!v.exportAnnotation || v.static || seen.has(v.name)) continue;
      seen.add(v.name);
      if (!v.type) continue;
      if (v.hasDefault) {
        const line = pm.lineAt(m.script, v.line);
        const value = line ? /=\s*(.*?)\s*$/.exec(line.code.replace(/^.*?\bvar\s+[\p{L}\p{N}_]+\s*:[^=]*/u, ""))?.[1] : undefined;
        if (value !== "null") continue;
      }
      // A property with a setter or getter may fill itself.
      const line = pm.lineAt(m.script, v.line);
      const tail = line ? line.code.replace(/^.*?\bvar\s+[\p{L}\p{N}_]+\s*:\s*[^:=]+/u, "") : "";
      // An accessor block (`: ` at the end) or an inline get/set: the property is computed, not left unset.
      if (line && (/:\s*$/.test(tail) || /\b(?:get|set)\s*[=:]/.test(tail))) continue;
      const kind = referenceKind(pm, m, v.type);
      if (!kind) continue;
      const name = v.name;
      out.push({ name, label: `@export var ${name}: ${v.type}`, kind, use: () => gdUse(pm, chain, name, kind) });
    }
  }
  return out;
}

function referenceKind(pm: ProjectModel, model: ClassModel, type: string): "object" | "nodepath" | undefined {
  const t = type.trim();
  if (t === "NodePath") return "nodepath";
  if (/[[\]]/.test(t)) return undefined;
  const resolved = pm.resolveTypeName(t, model);
  if (!resolved || resolved.kind === "enum") return undefined;
  if (resolved.kind === "native") return VALUE_TYPES.has(resolved.name) || !pm.api.getClass(resolved.name) ? undefined : "object";
  return "object";
}

/** Escapes a name for a RegExp. */
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The first line of the scripts that uses a member without a check, when no line checks or assigns it. Lines of inner
 * classes and functions with a parameter or local of the same name are left out.
 */
function gdUse(pm: ProjectModel, chain: ClassModel[], name: string, kind: "object" | "nodepath"): { file: string; line: number; text: string } | undefined {
  const n = esc(name);
  const mention = new RegExp(`(?<![\\p{L}\\p{N}_.$%@])${n}(?![\\p{L}\\p{N}_])`, "gu");
  const local = new RegExp(`^(?:var|const)\\s+${n}(?![\\p{L}\\p{N}_])`, "u");
  let first: { file: string; line: number; text: string } | undefined;
  for (const m of chain) {
    const inner = [...m.inner.values()].map((c) => [c.firstLine, c.lastLine] as const);
    const lines = m.script.logicalLines;
    const shadowed = m.outline.functions.filter((f) => f.params.some((p) => p.name === name) || lines.some((l) => l.line > f.line && l.line <= f.endLine && local.test(l.code)));
    const declared = m.outline.variables.find((v) => v.name === name)?.line;
    for (const l of lines) {
      if (l.line === declared) continue;
      if (inner.some(([a, b]) => l.line >= a && l.line <= b)) continue;
      if (shadowed.some((f) => l.line > f.line && l.line <= f.endLine)) continue;
      const code = l.code.replace(/(?<![\p{L}\p{N}_.])self\s*\.\s*/gu, "");
      for (const h of code.matchAll(mention)) {
        const before = code.slice(0, h.index!);
        const after = code.slice(h.index! + name.length);
        const access = /^\s*(\.\s*[\p{L}_][\p{L}\p{N}_]*|\[[^\]]*\])(\s*\()?/u.exec(after);
        if (kind === "object" && access) {
          first ??= { file: m.path, line: l.line, text: `${name}${access[1]!.replace(/\s+/g, "")}${access[2] ? "()" : ""}` };
          continue;
        }
        if (kind === "nodepath" && /(?<![\p{L}\p{N}_])get_node\s*\(\s*$/u.test(before) && /^\s*\)/.test(after)) {
          first ??= { file: m.path, line: l.line, text: `get_node(${name})` };
          continue;
        }
        // Any other mention is a check, an assignment or a hand-over: the script may handle a missing value.
        return undefined;
      }
    }
  }
  return first;
}

/** Exported Godot reference types of a C# script, without an initializer. */
function csharpExports(pm: ProjectModel, path: string): ExportUse[] {
  const entry = pm.data.csharp.get(path);
  if (!entry) return [];
  const cls = scriptClass(entry.outline, path);
  if (!cls) return [];
  const lines = entry.source.split(/\r?\n/);
  const projectClasses = new Set([...pm.data.csharp.values()].flatMap((c) => c.outline.classes.map((k) => k.name)));
  const out: ExportUse[] = [];
  for (const e of cls.exports) {
    if (e.static) continue;
    const type = bareType(e.type);
    if (/[[\]<]/.test(e.type.replace(/\?$/, ""))) continue;
    const kind = type === "NodePath" ? "nodepath" : (pm.api.getClass(type) && !VALUE_TYPES.has(type)) || projectClasses.has(type) ? "object" : undefined;
    if (!kind) continue;
    // `= GD.Load<...>(...)` or `= new()`: it has a value. Only `= null`, `= null!` and `= default` count as none.
    const decl = lines.slice(e.line - 1, e.line + 2).join(" ");
    const init = new RegExp(`\\b${esc(e.name)}\\b[^;=]*?(?:\\{[^}]*\\})?\\s*=(?![=>])\\s*([^;]*)`).exec(decl)?.[1]?.trim();
    if (init !== undefined && !/^(?:null!?|default!?)$/.test(init)) continue;
    out.push({ name: e.name, label: `[Export] ${e.type} ${e.name}`, kind, use: () => csUse(path, entry.source, e.name, e.line, kind) });
  }
  return out;
}

/** The first C# use of a member without a check (`?.`, `!= null`, `is null`, IsInstanceValid and the like). */
function csUse(file: string, source: string, name: string, declLine: number, kind: "object" | "nodepath"): { file: string; line: number; text: string } | undefined {
  const n = esc(name);
  const lines = source.split(/\r?\n/).map((l) => l.replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/\/\/.*$/, "").replace(/(?<![\w.])this\s*\.\s*/g, ""));
  const mention = new RegExp(`(?<![\\w.])${n}(?!\\w)`, "g");
  let first: { file: string; line: number; text: string } | undefined;
  for (let i = 0; i < lines.length; i++) {
    if (i + 1 === declLine) continue;
    const l = lines[i]!;
    for (const h of l.matchAll(mention)) {
      const after = l.slice(h.index! + name.length);
      const before = l.slice(0, h.index!);
      if (kind === "object" && /^\s*\.\s*[A-Za-z_]/.test(after)) {
        const access = /^\s*(\.\s*\w+)(\s*\()?/.exec(after)!;
        first ??= { file, line: i + 1, text: `${name}${access[1]!.replace(/\s+/g, "")}${access[2] ? "()" : ""}` };
        continue;
      }
      if (kind === "nodepath" && /\bGetNode(?:<[^>]*>)?\s*\(\s*(?:this\.)?$/.test(before) && /^\s*\)/.test(after)) {
        first ??= { file, line: i + 1, text: `GetNode(${name})` };
        continue;
      }
      return undefined;
    }
  }
  return first;
}

/**
 * The property names set on a node anywhere it shows up: its own section, the base scenes it comes from, and every
 * scene that instances or inherits its scene (their section for the instance, or the override of the node inside it).
 */
function valuesOnTheWay(
  scene: SceneInfo,
  nodePath: string,
  scenes: Map<string, SceneInfo>,
  instancedBy: Map<string, { scene: SceneInfo; node: number }[]>,
  resources: Map<string, ResourceFile>,
): Set<string> {
  const out = new Set<string>();
  const add = (scenePath: string, path: string) => {
    const i = scenes.get(scenePath)?.nodes.findIndex((n) => n.path === path) ?? -1;
    const props = i >= 0 ? resources.get(scenePath)?.nodes[i]?.props : undefined;
    for (const key of Object.keys(props ?? {})) out.add(key);
  };
  // Down: the scenes this node comes from (an instanced or inherited scene's node that this section overrides).
  const down = (sc: SceneInfo, path: string, depth: number) => {
    if (depth > 8) return;
    let holder: SceneInfo["nodes"][number] | undefined;
    for (const n of sc.nodes) {
      if (n.instance && (n.path === "." || path === n.path || path.startsWith(`${n.path}/`)) && (!holder || n.path.length > holder.path.length)) holder = n;
    }
    const base = holder?.instance ? scenes.get(holder.instance) : undefined;
    if (!holder || !base) return;
    const rest = holder.path === "." ? path : path === holder.path ? "." : path.slice(holder.path.length + 1);
    add(base.path, rest);
    down(base, rest, depth + 1);
  };
  // Up: every scene that instances this one, with the path the node has there.
  const queue: { sc: SceneInfo; path: string; depth: number }[] = [{ sc: scene, path: nodePath, depth: 0 }];
  const seen = new Set<string>();
  while (queue.length) {
    const { sc, path, depth } = queue.shift()!;
    const key = `${sc.path}\u0000${path}`;
    if (seen.has(key) || seen.size > 400) continue;
    seen.add(key);
    add(sc.path, path);
    down(sc, path, 0);
    if (depth > 8) continue;
    for (const use of instancedBy.get(sc.path) ?? []) {
      const at = use.scene.nodes[use.node]!.path;
      const there = at === "." ? path : path === "." ? at : `${at}/${path}`;
      queue.push({ sc: use.scene, path: there, depth: depth + 1 });
    }
  }
  return out;
}
