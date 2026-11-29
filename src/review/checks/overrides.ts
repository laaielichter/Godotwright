import { closeSync, openSync, readFileSync, readSync } from "node:fs";
import { parseResourceFile, type Section } from "../../godot/resource-file.js";
import type { ResourceFile } from "../../godot/scene.js";
import { asString, isCall } from "../../godot/variant.js";
import { fromResPath } from "../../project/files.js";
import { baseRoots } from "../../scan/scan.js";
import type { ProjectModel } from "../model.js";
import { finding, type Finding } from "../rules.js";

export interface OrphanOptions {
  /** Unsaved file contents by res:// path (ReviewOptions.overrides). */
  overrides?: Record<string, string>;
  /** Base project folders (ReviewOptions.base), where their scenes are read from. */
  base?: string[];
}

/**
 * structure/orphan-override: a section of an inherited scene, or of an instance with editable children, whose target
 * the base scene no longer has. Godot 4.7.2 (scene/resources/packed_scene.cpp, SceneState::_instantiate) looks an
 * override up by name under its parent; when the base renamed, moved or removed the node, it tries the section's
 * `unique_id` (scenes saved by Godot 4.6 and later), and otherwise drops the override with only a warning when
 * loading. A node the scene adds under a parent that is gone goes to the root as "Parent#Name" (debug builds and the
 * editor) or is left out (release builds), unless its `parent_id_path` still finds the parent.
 *
 * Bases are read from the files: .tscn scenes (with the scenes they instance and inherit), and the node names inside
 * .glb and .gltf models (from their glTF JSON, loosely: Godot's importer sanitises, numbers and suffixes them).
 * Anything else, or a model with an import script, is not checked.
 */
export function checkOrphanOverrides(pm: ProjectModel, options: OrphanOptions = {}): Finding[] {
  const ctx = new Composer(pm, options);
  const out: Finding[] = [];
  for (const scene of pm.data.map.scenes) {
    if (scene.external) continue;
    const parsed = pm.data.resources.get(scene.path);
    if (!parsed || !parsed.nodes.some((n) => n.instanceRef)) continue;
    // Only scenes that edit inside another one: inherited, or with a section that overrides a node or adds one below
    // an instance.
    const instances = parsed.nodes.filter((n, i) => i > 0 && n.instanceRef).map((n) => `${n.path}/`);
    const edits = parsed.nodes[0]?.instanceRef || parsed.nodes.some((n, i) => i > 0 && ((!n.type && !n.instanceRef) || instances.some((p) => n.path.startsWith(p))));
    if (edits) out.push(...ctx.check(scene.path, parsed));
  }
  return out;
}

interface TreeNode {
  name: string;
  type?: string;
  /** The scene whose section made this node, and the node's path there. */
  origin: { scene: string; path: string };
  /** An instance: the scene whose nodes are below it. */
  instance?: string;
  /** Has a script, so it may have more properties than its class. */
  scripted?: boolean;
}

/** What the check does with a section whose target is not there. */
type Verdict = "reported" | "placeholder" | "skip";

/** What is known below a path whose contents the files do not tell exactly. */
type Opaque = { kind: "unknown" } | { kind: "model"; names: string[]; file: string };

interface Tree {
  nodes: Map<string, TreeNode>;
  opaque: Map<string, Opaque>;
}

const MODEL = /\.(glb|gltf)$/i;
const SCENE = /\.tscn$/i;

const join = (a: string, b: string) => (a === "." ? b : b === "." ? a : `${a}/${b}`);
const parentOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ".");
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

class Composer {
  private readonly trees = new Map<string, Tree>();
  private readonly busy = new Set<string>();
  private readonly texts = new Map<string, Section[] | null>();
  private roots?: string[];

  constructor(
    readonly pm: ProjectModel,
    readonly options: OrphanOptions,
  ) {}

  /** The nodes of a scene as Godot builds it, by path from its root. */
  tree(path: string, depth = 0): Tree {
    const have = this.trees.get(path);
    if (have) return have;
    const unknown = (): Tree => ({ nodes: new Map([[".", { name: ".", origin: { scene: path, path: "." } }]]), opaque: new Map([[".", { kind: "unknown" }]]) });
    if (this.busy.has(path) || depth > 12) return unknown();
    let tree: Tree;
    if (MODEL.test(path)) {
      const names = this.modelNames(path);
      tree = names ? { nodes: new Map([[".", { name: ".", type: "Node3D", origin: { scene: path, path: "." } }]]), opaque: new Map([[".", { kind: "model", names, file: path }]]) } : unknown();
    } else {
      const parsed = SCENE.test(path) ? this.pm.data.resources.get(path) : undefined;
      if (!parsed?.nodes.length) {
        tree = unknown();
      } else {
        this.busy.add(path);
        tree = this.compose(path, parsed, depth);
        this.busy.delete(path);
      }
    }
    this.trees.set(path, tree);
    return tree;
  }

  /**
   * Builds a scene section by section. `onMissing` is called for each section whose target is not in the tree built so
   * far, and says what to do with it; without it (a base scene), what is below such a section is unknown.
   */
  private compose(path: string, parsed: ResourceFile, depth: number, onMissing?: (i: number, tree: Tree, target: string, kind: "override" | "parent") => Verdict): Tree {
    const scene = this.pm.scenes.get(path);
    const nodes = new Map<string, TreeNode>();
    const opaque = new Map<string, Opaque>();
    const tree: Tree = { nodes, opaque };
    const attach = (at: string, sub: Tree) => {
      for (const [p, n] of sub.nodes) if (p !== ".") nodes.set(join(at, p), n);
      for (const [p, o] of sub.opaque) opaque.set(join(at, p), o);
    };
    parsed.nodes.forEach((section, i) => {
      const info = scene?.nodes[i];
      const nodePath = section.path;
      if (i === 0) {
        if (section.instanceRef && info?.instance) {
          const base = this.tree(info.instance, depth + 1);
          for (const [p, n] of base.nodes) nodes.set(p, n);
          for (const [p, o] of base.opaque) opaque.set(p, o);
          if (!nodes.has(".")) nodes.set(".", { name: section.name, origin: { scene: path, path: "." } });
        } else {
          nodes.set(".", { name: section.name, type: section.type, origin: { scene: path, path: "." }, scripted: Boolean(info?.script) });
          if (section.instanceRef) opaque.set(".", { kind: "unknown" });
        }
        return;
      }
      const parent = parentOf(nodePath);
      if (section.type || section.instanceRef) {
        if (!nodes.has(parent)) onMissing?.(i, tree, parent, "parent");
        nodes.set(nodePath, {
          name: section.name,
          type: section.type ?? info?.type,
          origin: { scene: path, path: nodePath },
          scripted: Boolean(info?.script),
          ...(info?.instance ? { instance: info.instance } : {}),
        });
        if (section.instanceRef) {
          if (info?.instance) attach(nodePath, this.tree(info.instance, depth + 1));
          else opaque.set(nodePath, { kind: "unknown" });
        }
        return;
      }
      if (nodes.has(nodePath)) {
        // A copy: the node may belong to a base scene's tree, which other scenes share.
        if (info?.script) nodes.set(nodePath, { ...nodes.get(nodePath)!, scripted: true });
        return;
      }
      const verdict = onMissing ? onMissing(i, tree, nodePath, "override") : "skip";
      // A placeholder looks like an override in the scan: it is a node, with unknown contents.
      if (verdict === "placeholder") nodes.set(nodePath, { name: section.name, origin: { scene: path, path: nodePath } });
      if (verdict !== "reported") opaque.set(nodePath, { kind: "unknown" });
    });
    return tree;
  }

  check(path: string, parsed: ResourceFile): Finding[] {
    const out: Finding[] = [];
    const renamed = new Map<string, string>();
    this.busy.add(path);
    this.compose(path, parsed, 0, (i, tree, target, kind): Verdict => {
      const section = parsed.nodes[i]!;
      const where = this.where(tree, target, path, this.pm.scenes.get(path)?.nodes[0]?.instance);
      if (where.state !== "missing") return "skip";
      const attrs = this.sectionAt(path, section.line);
      if (!attrs) return "skip";
      if (attrs.attrs["instance_placeholder"] !== undefined) return "placeholder";
      const header = `[node name="${section.name}" parent="${parentOf(section.path)}"]`;
      const base = where.base;
      if (kind === "override") {
        const id = attrs.attrs["unique_id"];
        // An imported model's nodes may keep their ids through a reimport: the files cannot tell.
        if (typeof id === "number" && where.model) return "skip";
        if (typeof id === "number") {
          const found = this.byUniqueId(tree, id, path);
          if (found === undefined) return "skip";
          if (found !== null) {
            out.push(
              finding(
                "structure/orphan-override",
                path,
                section.line,
                `${header} overrides "${target}", which ${base} no longer has; Godot finds the node by its unique_id (now "${found}") and warns on every load ("A node in the scene this one inherits from has been removed or moved"). Re-save this scene in the editor, or point the section at "${found}".`,
                "info",
              ),
            );
            renamed.set(target, found);
            return "skip";
          }
        }
        const props = Object.keys(section.props).filter((k) => k !== "script");
        const guess = this.guess(tree, target, renamed, props, where, path);
        if (guess) renamed.set(target, guess.path);
        const what = props.length ? `its ${props.length === 1 ? "value" : `${props.length} values`} (${props.slice(0, 4).join(", ")}${props.length > 4 ? ", ..." : ""})` : "the section";
        out.push(
          finding(
            "structure/orphan-override",
            path,
            section.line,
            `${header} overrides "${target}", which ${base} no longer has: Godot drops ${what} when it loads the scene, with only a warning ("was modified from inside an instance, but it has vanished").${guess ? ` It most likely became "${guess.path}"${guess.why}; point the section there, or remove it.` : " Point the section at the node it became, or remove it."}`,
          ),
        );
        return "reported";
      }
      const ids = attrs.attrs["parent_id_path"];
      if (ids !== undefined && where.model) return "skip";
      const list = Array.isArray(ids) ? ids : isCall(ids) ? ids.args : [];
      const last = list.length ? list[list.length - 1] : undefined;
      // Godot follows the ids to the parent; when the last one is still a node there, the node lands in its place.
      if (ids !== undefined && (typeof last !== "number" || this.byUniqueId(tree, last, path) !== null)) return "skip";
      const guess = this.guess(tree, target, renamed, [], where, path);
      if (guess) renamed.set(target, guess.path);
      const moved = `${target.replace(/\//g, "@")}#${section.name}`;
      out.push(
        finding(
          "structure/orphan-override",
          path,
          section.line,
          `${header} adds "${section.name}" under "${target}", which ${base} no longer has: Godot puts it under the root as "${moved}" (with a warning, in the editor and debug builds) or leaves it out (release builds).${guess ? ` "${target}" most likely became "${guess.path}"${guess.why}; set parent="${guess.path}".` : " Set parent= to the node it became."}`,
        ),
      );
      return "reported";
    });
    this.busy.delete(path);
    return out;
  }

  /**
   * Whether a path is in the tree: "present", "unknown" (below a model or scene whose contents the files do not tell),
   * "own" (the missing part is this scene's own, not a base's: not an override problem) or "missing" (a base's node
   * that is gone), with the base it should come from.
   */
  private where(tree: Tree, target: string, self: string, rootBase?: string): { state: "present" | "unknown" | "own" | "missing"; base: string; model?: { names: string[]; at: string } } {
    if (tree.nodes.has(target)) return { state: "present", base: "" };
    const parts = target === "." ? [] : target.split("/");
    for (let k = parts.length; k >= 0; k--) {
      const prefix = k === 0 ? "." : parts.slice(0, k).join("/");
      const o = tree.opaque.get(prefix);
      if (o?.kind === "unknown") return { state: "unknown", base: "" };
      if (o?.kind === "model") {
        const rest = parts.slice(k);
        const names = o.names;
        if (rest.every((seg) => this.modelHas(names, seg))) return { state: "unknown", base: "" };
        return { state: "missing", base: o.file, model: { names, at: prefix } };
      }
      const node = tree.nodes.get(prefix);
      if (node) {
        // The nearest node that is there: the missing part belongs to the scene below it (an instance) or that made it.
        if (node.instance) return { state: "missing", base: node.instance };
        if (node.origin.scene === self) return { state: "own", base: "" };
        // The root of an inherited scene: name the scene it inherits from, not the one at the end of the chain.
        return { state: "missing", base: prefix === "." && rootBase ? rootBase : node.origin.scene };
      }
    }
    return { state: "own", base: "" };
  }

  /** The node the target most likely became: same parent first, a type with the overridden properties, closest name. */
  private guess(
    tree: Tree,
    target: string,
    renamed: Map<string, string>,
    props: string[],
    where: { model?: { names: string[]; at: string } },
    self: string,
  ): { path: string; why: string } | undefined {
    const name = nameOf(target);
    const parent = parentOf(target);
    const mappedParent = renamed.get(parent) ?? parent;
    if (where.model) {
      const best = where.model.names.filter((n) => related(name, n)).length === 1 ? where.model.names.find((n) => related(name, n)) : closest(name, where.model.names);
      return best ? { path: join(mappedParent, best), why: " (the closest name in the model)" } : undefined;
    }
    const fits = (n: TreeNode) => n.origin.scene !== self && (!n.type || n.scripted || props.every((p) => this.hasProperty(n.type!, p)));
    const siblings = [...tree.nodes].filter(([p, n]) => p !== "." && parentOf(p) === mappedParent && fits(n));
    const pool = siblings.length ? siblings : [...tree.nodes].filter(([p, n]) => p !== "." && fits(n) && !p.startsWith(`${target}/`));
    if (pool.length === 0) return undefined;
    // A node named after its class ("Sprite" for a Sprite2D) most likely kept the class when it was renamed.
    const named = pool.filter(([, n]) => n.type && related(name, n.type));
    const [path, node] = named.length === 1 ? named[0]! : (pick(name, named.length ? named : pool, pool.length === 1) ?? []);
    if (!path || !node) return undefined;
    const why = named.length === 1 ? ` (a ${node.type}, as the name suggests${props.length ? ", with those properties" : ""})` : node.type && props.length ? ` (a ${node.type} with those properties, and the closest name)` : node.type ? ` (a ${node.type}, and the closest name)` : " (the closest name)";
    return { path, why };
  }

  /** Whether a class has a property a section sets (`a/b` names, such as theme overrides and metadata, always fit). */
  private hasProperty(type: string, prop: string): boolean {
    if (prop.includes("/") || !this.pm.api.getClass(type)) return true;
    return this.pm.api.member(type, prop).some((m) => m.kind === "property");
  }

  /** A model node name matches when Godot's importer could have made it: compared without case, punctuation or a number at the end. */
  private modelHas(names: string[], segment: string): boolean {
    const l = loose(segment);
    if (l === "") return true;
    // Nodes the importer adds itself (Skeleton3D, AnimationPlayer, bodies and shapes from name suffixes) and the
    // names it gives nodes that have none.
    if (GENERATED.has(l) || this.pm.api.getClass(segment.replace(/\d+$/, ""))) return true;
    return names.some((n) => {
      const g = loose(n);
      return g === l || (g !== "" && (g.startsWith(l) || l.startsWith(g)));
    });
  }

  /**
   * The node with a unique_id among the nodes the base scenes make: its path in the tree, null when none has it,
   * undefined when a scene cannot be read (or the node cannot be placed). The scene under check is left out: its own
   * section carries the id it is looking for.
   */
  private byUniqueId(tree: Tree, id: number, self: string): string | null | undefined {
    const scenes = new Set([...tree.nodes.values()].map((n) => n.origin.scene).filter((s) => s !== self));
    for (const scene of scenes) {
      if (!SCENE.test(scene)) continue;
      const sections = this.sections(scene);
      if (!sections) return undefined;
      // Only sections that make a node: an override in a middle scene carries the id too, but is no node of its own.
      const hit = sections.find((s) => s.tag === "node" && s.attrs["unique_id"] === id && (s.attrs["type"] !== undefined || s.attrs["instance"] !== undefined || s.attrs["parent"] === undefined));
      if (!hit) continue;
      const parent = asString(hit.attrs["parent"]);
      const name = asString(hit.attrs["name"]) ?? "";
      const own = parent === undefined ? "." : parent === "." ? name : `${parent}/${name}`;
      for (const [p, n] of tree.nodes) if (n.origin.scene === scene && n.origin.path === own) return p;
      return undefined;
    }
    return null;
  }

  /** The section that starts at a line of a scene's text (for attributes the scan does not keep). */
  private sectionAt(scene: string, line: number): Section | undefined {
    return this.sections(scene)?.find((s) => s.line === line && s.tag === "node");
  }

  private sections(scene: string): Section[] | undefined {
    if (this.texts.has(scene)) return this.texts.get(scene) ?? undefined;
    let sections: Section[] | null = null;
    const text = this.read(scene);
    if (text !== undefined) {
      try {
        sections = parseResourceFile(text);
      } catch {
        sections = null;
      }
    }
    this.texts.set(scene, sections);
    return sections ?? undefined;
  }

  private read(res: string): string | undefined {
    const override = this.options.overrides?.[res];
    if (override !== undefined) return override;
    if (!this.roots) {
      try {
        this.roots = [this.pm.data.root, ...baseRoots(this.pm.data.root, this.options.base)];
      } catch {
        this.roots = [this.pm.data.root];
      }
    }
    const first = this.pm.data.external.has(res) ? this.roots.slice(1) : this.roots;
    for (const root of first) {
      try {
        return readFileSync(fromResPath(root, res), "utf8");
      } catch {
        // not in this root
      }
    }
    return undefined;
  }

  /** Node names of a glTF model, or undefined when the model cannot be read or an import script may rename nodes. */
  private modelNames(res: string): string[] | undefined {
    const root = this.pm.data.external.has(res) ? undefined : this.pm.data.root;
    if (!root) return undefined;
    const importText = this.read(`${res}.import`);
    if (importText && /^import_script\/path\s*=\s*"[^"]+"/m.test(importText)) return undefined;
    const json = readGltfJson(fromResPath(root, res));
    if (!json || !Array.isArray(json.nodes)) return undefined;
    const names: string[] = [];
    for (const n of json.nodes as { name?: unknown }[]) if (n && typeof n.name === "string") names.push(n.name);
    return names;
  }
}

/** Names the glTF importer gives nodes by itself (compared loosely). */
const GENERATED = new Set(["mesh", "camera", "node", "skeleton", "bone", "animationplayer", "generalskeleton", "skin", "light"]);

/** A name without case, punctuation, spaces or a trailing number: how loosely model node names are compared. */
function loose(name: string): string {
  return name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "")
    .replace(/\d+$/, "");
}

/** The JSON of a .gltf file, or the JSON chunk of a .glb (without reading its binary data). */
export function readGltfJson(file: string): { nodes?: unknown } | undefined {
  try {
    if (/\.gltf$/i.test(file)) return JSON.parse(readFileSync(file, "utf8")) as { nodes?: unknown };
    const fd = openSync(file, "r");
    try {
      const head = Buffer.alloc(20);
      if (readSync(fd, head, 0, 20, 0) < 20 || head.readUInt32LE(0) !== 0x46546c67 || head.readUInt32LE(16) !== 0x4e4f534a) return undefined;
      const size = head.readUInt32LE(12);
      if (size > 64 * 1024 * 1024) return undefined;
      const body = Buffer.alloc(size);
      if (readSync(fd, body, 0, size, 20) < size) return undefined;
      return JSON.parse(body.toString("utf8")) as { nodes?: unknown };
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
}

/** Two names where one holds the other (compared loosely): "Hand" and "RightHand", "Sprite" and "Sprite2D". */
function related(a: string, b: string): boolean {
  const x = loose(a);
  const y = loose(b);
  return x.length >= 3 && y.length >= 3 && (x.includes(y) || y.includes(x));
}

/** The candidate with the closest name: one whose name holds the other first, then by edit distance. */
function pick(name: string, pool: [string, TreeNode][], only: boolean): [string, TreeNode] | undefined {
  const holding = pool.filter(([p]) => related(name, nameOf(p)));
  if (holding.length === 1) return holding[0];
  const best = closest(name, (holding.length ? holding : pool).map(([p]) => nameOf(p)), only);
  return best === undefined ? undefined : pool.find(([p]) => nameOf(p) === best);
}

/** The closest name by edit distance; with `only`, the one candidate even when it is not close. */
function closest(name: string, names: string[], only = false): string | undefined {
  if (names.length === 0) return undefined;
  if (only && names.length === 1) return names[0];
  let best: string | undefined;
  let score = Number.POSITIVE_INFINITY;
  for (const n of names) {
    const d = distance(name.toLowerCase(), n.toLowerCase());
    if (d < score) {
      score = d;
      best = n;
    }
  }
  // Too far apart to be a rename: no guess.
  return best !== undefined && score <= Math.max(2, Math.floor(Math.max(name.length, best.length) * 0.6)) ? best : undefined;
}

function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cur = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return row[b.length]!;
}
