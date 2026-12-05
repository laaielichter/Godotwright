import { nearest } from "../../api/api.js";
import { asString } from "../../godot/variant.js";
import { finding, type Finding } from "../rules.js";
import type { ClassModel, GType, ProjectModel } from "../model.js";
import { allCode, codeLiterals, computedPieces, hasUnreadableResource, maybeComputed, resourceStrings } from "./project-text.js";

/**
 * The audio bus audit: the buses of the project's bus layout against the buses that audio players in scenes and
 * scripts name. A player whose bus does not exist plays on Master without a word, so a typo is silent in Godot.
 */

const DEFAULT_LAYOUT = "res://default_bus_layout.tres";
const PLAYERS = ["AudioStreamPlayer", "AudioStreamPlayer2D", "AudioStreamPlayer3D"];
/** Code that makes or renames buses while the game runs: the layout file is then not the whole list. */
const RUNTIME_BUSES = /\b(?:add_bus|set_bus_layout|set_bus_name|generate_bus_layout|AddBus|SetBusLayout|SetBusName)\b/;
/** Code that walks every bus (a volume menu built from the layout): each bus is used. */
const WALKS_BUSES = /\b(?:get_bus_name|bus_count|get_bus_count|GetBusName|BusCount)\b/;
const GET_BUS_INDEX = /\bAudioServer\s*\.\s*get_bus_index\s*\(\s*&?"([^"\n]{0,200})"\s*\)/g;
const BUS_ASSIGN = /^(?:(self|[A-Za-z_]\w*|\$[A-Za-z_][\w/]*|%[A-Za-z_]\w*)\s*\.\s*)?bus\s*=\s*&?"([^"\n]{0,200})"$/;
const MAX_LINE = 4000;

export interface Layout {
  file: string;
  /** False when the project has no layout file: Godot then starts with the master bus alone. */
  exists: boolean;
  /** Bus name to the line that names it (0 for Master, which Godot does not write). */
  buses: Map<string, number>;
  sends: Set<string>;
}

/** The project's bus layout; undefined when it cannot be known (a binary or missing custom layout, another resource type). */
export function readLayout(pm: ProjectModel): Layout | undefined {
  const { data } = pm;
  let path = asString(data.map.settings["audio/buses/default_bus_layout"]) ?? DEFAULT_LAYOUT;
  if (path.startsWith("uid://")) {
    const found = data.uids.get(path);
    if (!found) return undefined;
    path = found;
  }
  const layout: Layout = { file: path, exists: data.resources.has(path), buses: new Map([["Master", 0]]), sends: new Set() };
  const file = data.resources.get(path);
  if (!file) {
    // No layout file at the default path: Godot starts with Master only. Any other case (a binary .res, a file of the
    // shipped game, a path that is wrong) leaves the buses unknown.
    return path === DEFAULT_LAYOUT && !data.files.includes(path) && !data.shipped.has(path) ? layout : undefined;
  }
  if (file.kind !== "resource" || file.resourceType !== "AudioBusLayout" || !file.resource) return undefined;
  for (const [key, value] of Object.entries(file.resource.props)) {
    const m = /^bus\/(\d+)\/(name|send)$/.exec(key);
    if (!m || typeof value !== "string") continue;
    if (m[2] === "name") {
      // Bus 0 is the master bus whatever it is called.
      if (m[1] === "0") layout.buses.delete("Master");
      layout.buses.set(value, m[1] === "0" ? 0 : (file.resource.propLines[key] ?? 0));
    } else {
      layout.sends.add(value);
    }
  }
  return layout;
}

export function checkAudioBuses(pm: ProjectModel): Finding[] {
  const layout = readLayout(pm);
  if (!layout) return [];
  const code = allCode(pm);
  const out: Finding[] = [];
  const names = [...layout.buses.keys()];
  const isPlayer = (name: string | undefined): boolean => name !== undefined && PLAYERS.some((p) => pm.api.inheritsFrom(name, p));
  const playerType = (type: GType | undefined | null): boolean =>
    Boolean(type) && (type!.kind === "native" ? isPlayer(type!.name) : type!.kind === "script" ? isPlayer(type!.node ?? pm.nativeOf(type!.model)) : false);
  const where = layout.exists ? `is not in ${layout.file.slice("res://".length)} (buses: ${names.join(", ")})` : `does not exist: the project has no bus layout (${layout.file.slice("res://".length)}), only the Master bus`;
  const unknown = (bus: string) => `Audio bus "${bus}" ${where}, so the sound plays on the master bus.${hint(bus, names)}`;

  if (!RUNTIME_BUSES.test(code)) {
    // Players in scenes.
    for (const [path, file] of pm.data.resources) {
      if (file.kind !== "scene" || pm.data.external.has(path)) continue;
      for (const node of file.nodes) {
        const bus = node.props["bus"];
        if (typeof bus !== "string" || layout.buses.has(bus)) continue;
        // An override of a node of an instanced scene has no type of its own: take the node's type there.
        const type = node.type ?? inheritedType(pm, path, node.path);
        if (!isPlayer(type)) continue;
        out.push(finding("structure/unknown-audio-bus", path, node.line, `${node.path === "." ? node.name : node.path}: ${unknown(bus)}`));
      }
    }
    // Bus names in scripts.
    for (const [path, outline] of pm.data.scripts) {
      if (pm.data.external.has(path)) continue;
      for (const ll of outline.logicalLines) {
        if (ll.text.length > MAX_LINE || !ll.text.includes("bus")) continue;
        for (const m of ll.text.matchAll(GET_BUS_INDEX)) {
          // In the blanked code the call is still there when it is code, not text inside a string.
          if (!ll.code.startsWith("AudioServer", m.index) || layout.buses.has(m[1]!)) continue;
          out.push(finding("structure/unknown-audio-bus", path, ll.line, `${unknown(m[1]!)} AudioServer.get_bus_index() returns -1.`));
        }
        const assign = BUS_ASSIGN.exec(ll.text);
        if (!assign || layout.buses.has(assign[2]!)) continue;
        if (playerType(receiverType(pm, path, ll.line, assign[1], playerType))) {
          out.push(finding("structure/unknown-audio-bus", path, ll.line, unknown(assign[2]!)));
        }
      }
    }
  }

  // Buses nothing plays on.
  const canTell = !RUNTIME_BUSES.test(code) && !WALKS_BUSES.test(code) && !hasUnreadableResource(pm);
  if (canTell && !pm.data.external.has(layout.file) && layout.buses.size > 1) {
    const used = new Set<string>(layout.sends);
    for (const lit of codeLiterals(pm)) used.add(lit.value);
    for (const [file, set] of resourceStrings(pm)) if (file !== layout.file) for (const s of set) used.add(s);
    const pieces = computedPieces(pm);
    for (const [bus, line] of layout.buses) {
      if (line === 0 || used.has(bus) || maybeComputed(bus, pieces)) continue;
      out.push(finding("structure/unused-audio-bus", layout.file, line, `Audio bus "${bus}" is in the bus layout, but no player, script or other bus uses it. Set it as the bus of the players that belong on it, or remove it.`));
    }
  }
  return out;
}

/** The type of a node that a scene only overrides: the node of that path in the instanced (or base) scene it comes from. */
function inheritedType(pm: ProjectModel, scene: string, nodePath: string): string | undefined {
  const nodes = pm.scenes.get(scene)?.nodes ?? [];
  const parts = nodePath === "." ? [] : nodePath.split("/");
  for (let i = parts.length; i >= 0; i--) {
    const holder = i === 0 ? nodes[0] : nodes.find((n) => n.path === parts.slice(0, i).join("/"));
    if (!holder?.instance) continue;
    if (i === parts.length) return undefined;
    return pm.resolveNode(holder.instance, ".", parts.slice(i).join("/"))?.node.type;
  }
  return undefined;
}

function hint(name: string, names: string[]): string {
  const near = nearest(name, names, 1);
  return near.length ? ` Did you mean "${near[0]}"?` : "";
}

/**
 * The static type of what `bus = "X"` is assigned on: the script itself (no receiver, or `self`), a typed variable or
 * parameter, or a `$Node` of the scenes the script is attached in. Undefined when it is not known for certain.
 */
function receiverType(pm: ProjectModel, path: string, line: number, receiver: string | undefined, isPlayer: (type: GType | undefined | null) => boolean): GType | undefined {
  const scope = pm.scopeAt(path, line);
  if (!scope) return undefined;
  const { model, fn } = scope;
  const self: GType = { kind: "script", model, meta: false };
  if (receiver === undefined || receiver === "self") {
    // A variable of the script or the function called `bus` is not the player's property.
    if (receiver === undefined && fn && localType(pm, path, model, fn, "bus", line) !== null) return undefined;
    const member = pm.memberOf(self, "bus");
    return member?.kind === "property" && PLAYERS.includes(member.owner) ? self : undefined;
  }
  if (receiver.startsWith("$") || receiver.startsWith("%")) {
    // The script's node paths start at the nodes it is attached to: every scene must agree that the node is a player.
    const places = model.owner ? [] : (pm.attachments.get(path) ?? []);
    let type: GType | undefined;
    for (const place of places) {
      const node = receiver.startsWith("%") ? pm.uniqueNode(place.scene, receiver.slice(1)) : pm.resolveNode(place.scene, place.node, receiver.slice(1))?.node;
      const found = node ? pm.nodeType(node) : undefined;
      if (!found || !isPlayer(found)) return undefined;
      type = found;
    }
    return type;
  }
  if (fn) {
    const local = localType(pm, path, model, fn, receiver, line);
    if (local !== null) return local;
  }
  const member = pm.memberOf(self, receiver);
  return member?.kind === "property" ? member.type : undefined;
}

/**
 * The type of a parameter or local variable of a function, as declared before `line`. Null when the function has no
 * such name; undefined when it has one whose type is not known.
 */
function localType(pm: ProjectModel, path: string, model: ClassModel, fn: { params: { name: string; type?: string }[]; line: number; endLine: number }, name: string, line: number): GType | undefined | null {
  let found: GType | undefined | null = null;
  const param = fn.params.find((p) => p.name === name);
  if (param) found = param.type ? pm.typeFromAnnotation(param.type, model) : undefined;
  const script = pm.data.scripts.get(path);
  for (const ll of script?.logicalLines ?? []) {
    if (ll.line <= fn.line || ll.line > Math.min(line, fn.endLine)) continue;
    if (ll.code.length > MAX_LINE) continue;
    const m = /^var\s+([A-Za-z_]\w*)\s*(?::\s*([A-Za-z_][\w.]*))?\s*(?:(:?=)\s*(.*))?$/.exec(ll.text);
    if (m && m[1] === name) {
      found = m[2] ? pm.typeFromAnnotation(m[2], model) : m[3] === ":=" && m[4] ? pm.literalType(m[4], model) : undefined;
    } else if (new RegExp(`\\bfor\\s+${name}\\b`).test(ll.code)) {
      found = undefined;
    }
  }
  return found;
}
