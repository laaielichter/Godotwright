import { refId, type ResourceFile, type SceneNode } from "../../godot/scene.js";
import { asNumber, isCall, type Variant } from "../../godot/variant.js";
import type { SceneInfo } from "../../scan/types.js";
import type { ProjectModel } from "../model.js";
import { finding, type Finding } from "../rules.js";
import { projectTargets } from "./exporttargets.js";

/**
 * UI and accessibility, read from the scenes alone. Each rule reports only what the scene file states: a node whose
 * type is not known here (an instanced scene, an override in an inherited scene) is never judged, and a scene whose
 * scripts touch the property in question is left alone.
 *
 * - structure/ui-mouse-blocker: a full-rect Control, ColorRect, TextureRect or Panel that still takes the mouse and is
 *   drawn above (a later sibling of) a branch with buttons. Godot gives a click to the topmost Control that does not
 *   ignore the mouse; Pass hands it to the parent, never to a sibling below, so the buttons get nothing.
 * - structure/ui-focus-neighbor-missing: a focus_neighbor_*, focus_next or focus_previous path with no node.
 * - structure/ui-small-touch-target: on a project with an Android or iOS preset (or a handheld orientation), a button
 *   with a fixed size under 44 x 44 pixels.
 * - structure/ui-no-initial-focus: a screen (a Control scene no other scene instances) with two or more focusable
 *   buttons where nothing calls grab_focus(), in a project that binds joypad input.
 * - structure/ui-low-contrast: a font colour set on a Label (or a flat Button) against the flat colour of the
 *   ColorRect or Panel right behind it, with a WCAG contrast ratio under 3.
 */
export function checkUi(pm: ProjectModel): Finding[] {
  const out: Finding[] = [];
  const { data, api } = pm;
  // The focus_mode a button class has when the scene does not set it: FOCUS_ALL (2) for most, FOCUS_ACCESSIBILITY (3)
  // for LinkButton and MenuButton, read from the class reference.
  const focusDefault = (type: string): number => {
    const item = api.member(type, "focus_mode").find((e) => e.kind === "property")?.item as { default?: string } | undefined;
    const value = Number(item?.default);
    return Number.isFinite(value) && item?.default !== undefined ? value : 2;
  };
  const targets = projectTargets(pm);
  const joypad = data.map.inputActions.some((a) => a.events.some((e) => e.startsWith("JoyButton:") || e.startsWith("JoyAxis:")));
  const instanced = new Set(data.map.scenes.flatMap((s) => s.instances));
  const code = (path: string | undefined): string => (path ? (data.sources.get(path) ?? data.csharp.get(path)?.source ?? "") : "");
  /** Scripts that take focus somewhere; a screen they belong to, or that names them, sets its own focus. */
  const focusCode = /\bgrab_focus\b|\bGrabFocus\b|\bgrab_click_focus\b|\bfocus_mode\b|\bFocusMode\b/;
  const anyFocusAutoload = data.map.autoloads.some((a) => focusCode.test(code(a.path)));

  for (const scene of data.map.scenes) {
    if (scene.external) continue;
    const file = data.resources.get(scene.path);
    if (!file || file.kind !== "scene" || !file.nodes.length) continue;
    const tree = new Tree(scene, file, (type, base) => api.inheritsFrom(type, base));
    const scripts = scene.nodes.map((n) => code(n.script)).filter(Boolean);
    const builtin = file.subResources.filter((s) => s.type === "GDScript").map((s) => (typeof s.props["script/source"] === "string" ? s.props["script/source"] : ""));
    const sceneCode = [...scripts, ...builtin];

    if (!sceneCode.some((c) => /\bmouse_filter\b|\bMouseFilter\b/.test(c))) out.push(...mouseBlockers(scene, tree));
    out.push(...focusNeighbors(pm, scene, tree));
    if (targets.mobile) out.push(...smallTargets(scene, tree, targets.mobile));
    if (joypad && !anyFocusAutoload && !instanced.has(scene.path) && !sceneCode.some((c) => focusCode.test(c))) out.push(...initialFocus(scene, tree, focusDefault));
    out.push(...lowContrast(scene, file, tree));
  }
  return out;
}

class Tree {
  readonly nodes: SceneNode[];
  private readonly children = new Map<string, SceneNode[]>();
  private readonly byPath = new Map<string, SceneNode>();

  constructor(
    readonly scene: SceneInfo,
    readonly file: ResourceFile,
    private readonly inherits: (type: string, base: string) => boolean,
  ) {
    this.nodes = file.nodes;
    for (const n of file.nodes) {
      this.byPath.set(n.path, n);
      if (n.path === ".") continue;
      const parent = parentPath(n.path);
      const list = this.children.get(parent) ?? [];
      list.push(n);
      this.children.set(parent, list);
    }
  }

  parent(n: SceneNode): SceneNode | undefined {
    return n.path === "." ? undefined : this.byPath.get(parentPath(n.path));
  }

  childrenOf(n: SceneNode): SceneNode[] {
    return this.children.get(n.path) ?? [];
  }

  is(n: SceneNode | undefined, base: string): boolean {
    return Boolean(n?.type) && this.inherits(n!.type!, base);
  }

  /** A node the scene file fully describes: a built-in type, not an instance. */
  known(n: SceneNode | undefined): n is SceneNode {
    return Boolean(n?.type) && !n!.instanceRef;
  }

  hasScript(n: SceneNode): boolean {
    return Boolean(n.scriptRef || n.builtinScriptRef);
  }

  /** Every node below `n` (and `n`), stopping at nodes `stop` accepts. */
  subtree(n: SceneNode, stop: (n: SceneNode) => boolean = () => false): SceneNode[] {
    const out: SceneNode[] = [];
    const walk = (node: SceneNode) => {
      if (stop(node)) return;
      out.push(node);
      for (const c of this.childrenOf(node)) walk(c);
    };
    walk(n);
    return out;
  }
}

const parentPath = (path: string): string => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ".");
const label = (scene: SceneInfo, n: SceneNode): string => (n.path === "." ? (scene.rootName ?? n.name) : n.path);
const num = (v: Variant | undefined): number | undefined => asNumber(v);

/** Anchors that span the whole parent: the Full Rect preset, or right and bottom at 1 with left and top at 0. */
function fullRect(n: SceneNode): boolean {
  const p = n.props;
  if (num(p["anchors_preset"]) === 15) return (num(p["anchor_right"]) ?? 1) === 1 && (num(p["anchor_bottom"]) ?? 1) === 1;
  return num(p["anchor_right"]) === 1 && num(p["anchor_bottom"]) === 1 && (num(p["anchor_left"]) ?? 0) === 0 && (num(p["anchor_top"]) ?? 0) === 0;
}

const hidden = (n: SceneNode): boolean => n.props["visible"] === false;

/** Types whose default mouse_filter takes the mouse: Stop (0), and for TextureRect Pass (1). */
const OVERLAY_TYPES: Record<string, number> = { Control: 0, ColorRect: 0, Panel: 0, TextureRect: 1 };
const INTERACTIVE = ["BaseButton", "Range", "LineEdit", "TextEdit", "ItemList", "Tree", "TabBar", "GraphEdit", "ScrollContainer", "RichTextLabel"];
const OWN_CANVAS = ["CanvasLayer", "Viewport", "SubViewportContainer"];

function mouseBlockers(scene: SceneInfo, tree: Tree): Finding[] {
  const out: Finding[] = [];
  for (const n of tree.nodes) {
    if (!tree.known(n) || !Object.hasOwn(OVERLAY_TYPES, n.type!) || tree.hasScript(n) || hidden(n) || !fullRect(n)) continue;
    const filter = num(n.props["mouse_filter"]) ?? OVERLAY_TYPES[n.type!]!;
    if (n.props["mouse_filter"] !== undefined && num(n.props["mouse_filter"]) === undefined) continue;
    if (filter === 2) continue;
    const parent = tree.parent(n);
    // A container lays its children out itself; a parent that is not described here may be anything.
    if (!parent || !tree.known(parent) || tree.is(parent, "Container") || !(tree.is(parent, "Control") || tree.is(parent, "CanvasLayer"))) continue;
    const below = tree.subtree(n);
    // A panel with its own controls or an instance in it is a dialog drawn on top on purpose.
    if (below.some((c) => c !== n && (!tree.known(c) || INTERACTIVE.some((t) => tree.is(c, t)) || tree.hasScript(c)))) continue;
    const siblings = tree.childrenOf(parent);
    const at = siblings.indexOf(n);
    let covered: SceneNode | undefined;
    for (const s of siblings.slice(0, at)) {
      if (!tree.known(s) || !tree.is(s, "Control") || hidden(s)) continue;
      const hit = tree
        .subtree(s, (c) => c !== s && (hidden(c) || OWN_CANVAS.some((t) => tree.is(c, t)) || (c.type !== undefined && !tree.is(c, "Control"))))
        .find((c) => tree.is(c, "BaseButton") && c.props["disabled"] !== true && num(c.props["mouse_filter"]) !== 2);
      if (hit) covered = hit;
    }
    if (!covered) continue;
    out.push(
      finding(
        "structure/ui-mouse-blocker",
        scene.path,
        n.line,
        `Node "${label(scene, n)}" (${n.type}) fills its parent, is drawn above "${label(scene, covered)}" and has mouse_filter ${filter === 0 ? "Stop (the default)" : "Pass, which hands a click to the parent, not to nodes below"}: it takes every click, so the button never gets one. Set mouse_filter = 2 (Ignore) on it, or move it before the buttons in the tree.`,
      ),
    );
  }
  return out;
}

const FOCUS_PATHS = ["focus_neighbor_left", "focus_neighbor_top", "focus_neighbor_right", "focus_neighbor_bottom", "focus_next", "focus_previous"];

function focusNeighbors(pm: ProjectModel, scene: SceneInfo, tree: Tree): Finding[] {
  const out: Finding[] = [];
  for (const n of tree.nodes) {
    if (!tree.known(n)) continue;
    for (const key of FOCUS_PATHS) {
      const value = n.props[key];
      if (!isCall(value, "NodePath")) continue;
      const path = value.args[0];
      if (typeof path !== "string" || path === "" || path.startsWith("/") || path.includes("%") || path.includes(":")) continue;
      if (pm.resolveNode(scene.path, n.path, path) !== null) continue;
      out.push(
        finding(
          "structure/ui-focus-neighbor-missing",
          scene.path,
          n.line,
          `Node "${label(scene, n)}": ${key} = NodePath("${path}") names no node of this scene (the path is relative to "${label(scene, n)}"), so focus does not move that way. Point it at an existing Control or clear it.`,
        ),
      );
    }
  }
  return out;
}

const MIN_TOUCH = 44;

function vector2(v: Variant | undefined): [number, number] | undefined {
  if (!isCall(v, "Vector2") && !isCall(v, "Vector2i")) return undefined;
  const [x, y] = v.args;
  return typeof x === "number" && typeof y === "number" ? [x, y] : undefined;
}

function smallTargets(scene: SceneInfo, tree: Tree, why: string): Finding[] {
  const out: Finding[] = [];
  for (const n of tree.nodes) {
    if (!tree.known(n) || !tree.is(n, "BaseButton") || hidden(n) || tree.hasScript(n) || n.props["scale"] !== undefined) continue;
    const parent = tree.parent(n);
    if (parent && !tree.known(parent)) continue;
    const inContainer = tree.is(parent, "Container");
    let size: [number, number] | undefined;
    let how = "";
    const min = vector2(n.props["custom_minimum_size"]);
    const expands = ((num(n.props["size_flags_horizontal"]) ?? 0) & 2) !== 0 || ((num(n.props["size_flags_vertical"]) ?? 0) & 2) !== 0;
    if (min && min[0] > 0 && min[1] > 0 && !(inContainer && expands)) {
      // Without a container, the offsets may still make it larger than its minimum.
      if (inContainer) [size, how] = [min, "custom_minimum_size"];
    }
    if (!size && !inContainer && parent) {
      const p = n.props;
      const anchored = ["anchor_left", "anchor_top", "anchor_right", "anchor_bottom"].some((k) => (num(p[k]) ?? 0) !== 0) || (num(p["anchors_preset"]) ?? 0) !== 0;
      const right = num(p["offset_right"]);
      const bottom = num(p["offset_bottom"]);
      if (!anchored && right !== undefined && bottom !== undefined) {
        const w = Math.max(right - (num(p["offset_left"]) ?? 0), min?.[0] ?? 0);
        const h = Math.max(bottom - (num(p["offset_top"]) ?? 0), min?.[1] ?? 0);
        if (w > 0 && h > 0) [size, how] = [[w, h], "its offsets"];
      }
    }
    if (!size || (size[0] >= MIN_TOUCH && size[1] >= MIN_TOUCH)) continue;
    out.push(
      finding(
        "structure/ui-small-touch-target",
        scene.path,
        n.line,
        `Node "${label(scene, n)}" (${n.type}) is ${size[0]} x ${size[1]} pixels by ${how}, under the ${MIN_TOUCH} x ${MIN_TOUCH} a finger needs, and the project targets mobile (${why}). Set custom_minimum_size to at least Vector2(${MIN_TOUCH}, ${MIN_TOUCH}).`,
      ),
    );
  }
  return out;
}

function initialFocus(scene: SceneInfo, tree: Tree, defaultFocus: (type: string) => number): Finding[] {
  const root = tree.nodes[0]!;
  if (!tree.known(root) || !tree.is(root, "Control")) return [];
  // An instance or an inherited part may bring its own focus code.
  if (tree.nodes.some((n) => !tree.known(n))) return [];
  const buttons = tree
    .subtree(root, (c) => hidden(c))
    .filter((n) => tree.is(n, "BaseButton") && (num(n.props["focus_mode"]) ?? defaultFocus(n.type!)) === 2 && n.props["disabled"] !== true);
  if (buttons.length < 2) return [];
  return [
    finding(
      "structure/ui-no-initial-focus",
      scene.path,
      buttons[0]!.line,
      `Scene "${scene.rootName ?? scene.path}" has ${buttons.length} focusable buttons and no script of the scene calls grab_focus(), while the Input Map binds a joypad: with a keyboard or gamepad nothing is selected when it opens. Call grab_focus() on "${label(scene, buttons[0]!)}" in _ready().`,
    ),
  ];
}

/** An opaque colour with every channel in 0..1 (sRGB, as Godot stores Color), or undefined. */
function opaque(v: Variant | undefined): [number, number, number] | undefined {
  if (!isCall(v, "Color")) return undefined;
  const [r, g, b, a] = v.args;
  if (typeof r !== "number" || typeof g !== "number" || typeof b !== "number") return undefined;
  if (v.args.length > 4 || (v.args.length === 4 && a !== 1)) return undefined;
  if ([r, g, b].some((c) => c < 0 || c > 1)) return undefined;
  return [r, g, b];
}

/** Relative luminance of an sRGB colour (WCAG 2). */
export function relativeLuminance([r, g, b]: readonly [number, number, number]): number {
  const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

/** WCAG contrast ratio of two sRGB colours, 1 to 21. */
export function contrastRatio(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

const TINTS = ["modulate", "self_modulate", "material"];

function lowContrast(scene: SceneInfo, file: ResourceFile, tree: Tree): Finding[] {
  const out: Finding[] = [];
  /** The flat colour a node paints over its whole rect, when the file states it. */
  const flat = (n: SceneNode): [number, number, number] | undefined => {
    if (TINTS.some((k) => n.props[k] !== undefined) || tree.hasScript(n)) return undefined;
    if (n.type === "ColorRect") return opaque(n.props["color"]);
    if (n.type === "Panel" || n.type === "PanelContainer") {
      const id = refId(n.props["theme_override_styles/panel"], "SubResource");
      const style = id ? file.subResources.find((s) => s.id === id) : undefined;
      if (style?.type !== "StyleBoxFlat" || style.props["draw_center"] === false) return undefined;
      return opaque(style.props["bg_color"]);
    }
    return undefined;
  };
  for (const n of tree.nodes) {
    if (!tree.known(n) || hidden(n) || tree.hasScript(n)) continue;
    const isLabel = n.type === "Label";
    const isFlatButton = n.type === "Button" && n.props["flat"] === true;
    if (!isLabel && !isFlatButton) continue;
    const fg = opaque(n.props["theme_override_colors/font_color"]);
    if (!fg) continue;
    if (TINTS.some((k) => n.props[k] !== undefined) || n.props["label_settings"] !== undefined || n.props["theme_override_styles/normal"] !== undefined) continue;
    if ((num(n.props["theme_override_constants/outline_size"]) ?? 0) > 0 || n.props["theme_override_colors/font_shadow_color"] !== undefined) continue;
    const parent = tree.parent(n);
    if (!parent || !tree.known(parent)) continue;
    // What is right behind the text: the nearest earlier sibling that fills the parent, else the parent itself.
    const siblings = tree.childrenOf(parent);
    const earlier = siblings.slice(0, siblings.indexOf(n)).filter((s) => !hidden(s));
    if (earlier.some((s) => !tree.known(s))) continue;
    let behind: SceneNode | undefined;
    if (tree.is(parent, "Container")) {
      // In a container the siblings sit next to the text, not behind it.
      behind = parent;
    } else {
      const fills = earlier.filter((s) => fullRect(s));
      // Anything else before the text that is not a plain backdrop may be behind it.
      if (earlier.some((s) => !fullRect(s) && tree.is(s, "Control") && !tree.is(s, "Label") && !tree.is(s, "BaseButton"))) continue;
      behind = fills.at(-1) ?? parent;
    }
    const bg = flat(behind);
    if (!bg) continue;
    // A tint on the way up changes both colours.
    let tinted = false;
    for (let up: SceneNode | undefined = parent; up; up = tree.parent(up)) if (TINTS.some((k) => up!.props[k] !== undefined)) tinted = true;
    if (tinted) continue;
    const ratio = contrastRatio(fg, bg);
    if (ratio >= 3) continue;
    out.push(
      finding(
        "structure/ui-low-contrast",
        scene.path,
        n.line,
        `Node "${label(scene, n)}": font_color on the ${behind.type} "${label(scene, behind)}" behind it has a contrast ratio of ${ratio.toFixed(2)}:1; text needs at least 3:1 to be readable (4.5:1 for small text). Change one of the two colours.`,
      ),
    );
  }
  return out;
}
