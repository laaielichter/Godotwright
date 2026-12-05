import { existsSync, readFileSync } from "node:fs";
import { JournalWriter } from "../journal/journal.js";
import { outlineScript } from "../godot/gdscript.js";
import { fromResPath, readResourceAt } from "../project/files.js";
import { projectRootOf } from "../scan/scan.js";
import { editScene, type ScenePlan } from "../scene/edit.js";

/**
 * godot_sound op wire: puts a sound on an event. Adds an audio player node with the stream to a scene (through
 * godot_scene_edit's add_nodes) and a `.play()` line in a function of the script on its parent node, after a given line
 * or at the start of the function. Dry run unless write; both files go through the journal (godot_undo).
 */

export class WireError extends Error {}

export interface WireOptions {
  scene: string;
  /** The node the player goes under (default the scene root); the play() line goes into its script. */
  parent?: string;
  /** The player's name, e.g. JumpSound. */
  name: string;
  /** The res:// sound file. */
  stream: string;
  type?: "AudioStreamPlayer" | "AudioStreamPlayer2D" | "AudioStreamPlayer3D";
  bus?: string;
  /** The function of the parent's script that plays it, e.g. _physics_process or jump. */
  function?: string;
  /** Insert after the first line of the function that contains this text (default: at the start of the function). */
  after?: string;
  write?: boolean;
}

export interface WirePlan {
  scene: ScenePlan;
  script?: { file: string; line: number; text: string };
  written: boolean;
  journal?: number;
}

/** The GDScript node path from a node to its child `name`: $Name, or $"Name" when it needs quotes. */
const childPath = (name: string) => (/^[A-Za-z_]\w*$/.test(name) ? `$${name}` : `$"${name}"`);

export function wireSound(path: string, o: WireOptions): WirePlan {
  const root = projectRootOf(path);
  if (!/^[^.:@/"%]+$/.test(o.name)) throw new WireError(`"${o.name}" is not a node name`);
  if (!o.stream.startsWith("res://")) throw new WireError("stream must be a res:// path");
  if (!existsSync(fromResPath(root, o.stream))) throw new WireError(`${o.stream} does not exist (godot_sound generate with write: true makes it)`);
  const parent = o.parent ?? ".";
  const props: Record<string, string> = { stream: o.stream };
  if (o.bus) props["bus"] = JSON.stringify(o.bus);
  // The script edit is planned first: a function that is not there stops everything before a file changes.
  let script: WirePlan["script"];
  let newSource: string | undefined;
  if (o.function) {
    const file = readResourceAt(root, o.scene);
    const node = file.nodes.find((n) => n.path === parent);
    if (!node) throw new WireError(`${o.scene} has no node ${parent}`);
    const scriptPath = node.scriptRef ? file.extResources.find((e) => e.id === node.scriptRef)?.path : undefined;
    if (!scriptPath || !scriptPath.endsWith(".gd")) throw new WireError(`${parent} in ${o.scene} has no GDScript to put the play() line in`);
    const source = readFileSync(fromResPath(root, scriptPath), "utf8");
    const eol = source.includes("\r\n") ? "\r\n" : "\n";
    const lines = source.split(/\r?\n/);
    const fn = outlineScript(source).functions.find((f) => f.name === o.function);
    if (!fn) throw new WireError(`${scriptPath} has no function ${o.function}()`);
    const body = lines.slice(fn.line, fn.endLine);
    const firstIdx = body.findIndex((l) => l.trim() && !l.trim().startsWith("#"));
    if (firstIdx < 0) throw new WireError(`${o.function}() in ${scriptPath} has no body`);
    let at = fn.line + firstIdx;
    let indent = /^[\t ]*/.exec(lines[at]!)![0];
    if (o.after) {
      const hit = body.findIndex((l) => l.includes(o.after!));
      if (hit < 0) throw new WireError(`no line in ${o.function}() of ${scriptPath} contains "${o.after}"`);
      indent = /^[\t ]*/.exec(lines[fn.line + hit]!)![0];
      // After the line, and after a block it opens (an if's body goes before the play()).
      at = fn.line + hit + 1;
      if (/:\s*(#.*)?$/.test(lines[fn.line + hit]!.trim())) indent += indent.includes("\t") || !indent ? "\t" : "    ";
    }
    const text = `${indent}${childPath(o.name)}.play()`;
    lines.splice(at, 0, text);
    newSource = lines.join(eol);
    script = { file: scriptPath, line: at + 1, text: text.trim() };
  }
  const sceneOnly = editScene(o.scene, { op: "add_nodes", nodes: [{ parent, name: o.name, type: o.type ?? "AudioStreamPlayer", props }] }, { project: root, write: false });
  if (!o.write) return { scene: sceneOnly, ...(script ? { script } : {}), written: false };
  const scenePlan = editScene(o.scene, { op: "add_nodes", nodes: [{ parent, name: o.name, type: o.type ?? "AudioStreamPlayer", props }] }, { project: root, write: true });
  let journal = scenePlan.journal;
  if (script && newSource !== undefined) {
    const j = new JournalWriter(root, "sound wire", `${script.text} in ${script.file}`);
    j.write(fromResPath(root, script.file), newSource);
    journal = j.commit() ?? journal;
  }
  return { scene: scenePlan, ...(script ? { script } : {}), written: true, ...(journal ? { journal } : {}) };
}
