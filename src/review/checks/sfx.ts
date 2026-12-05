import { finding, type Finding } from "../rules.js";
import type { ProjectModel } from "../model.js";
import { allCode } from "./project-text.js";

/**
 * Sound players that cannot work as written: a player with no stream that no code gives one, play() at the top of
 * _process or _physics_process (the sound restarts every frame, so only its first moment is ever heard), and a 3D
 * player with attenuation turned off. The checks godot_sound adds on top (gameplay events without a sound, players
 * nothing plays) are in src/sound/scan.ts: they are guesses from names, so they stay out of the review.
 */

export const PLAYER_TYPES = ["AudioStreamPlayer", "AudioStreamPlayer2D", "AudioStreamPlayer3D"];
/** Code that gives a player its stream (or builds players): then a player without one in the scene may be fine. */
const SETS_STREAM = /\.\s*stream\s*=|\bstream\s*=|set_stream\s*\(|\bStream\s*=|AudioStreamPlayer[23]?D?\s*\.\s*new\s*\(/;
const FRAME_FUNCS = new Set(["_process", "_physics_process"]);
const PLAY_CALL = /^(?:([$%]?[\w/"]+)\s*\.\s*)?play\s*\(\s*\)\s*$/;
const AUDIO_NAME = /sound|sfx|audio|music/i;
const ATTENUATION_DISABLED = 3;

export function checkSfx(pm: ProjectModel): Finding[] {
  const out: Finding[] = [];
  const code = allCode(pm);
  const streamsInCode = SETS_STREAM.test(code);
  for (const [path, file] of pm.data.resources) {
    if (file.kind !== "scene" || pm.data.external.has(path) || path.startsWith("res://addons/")) continue;
    for (const node of file.nodes) {
      if (!node.type || !PLAYER_TYPES.includes(node.type)) continue;
      const name = node.path === "." ? node.name : node.path;
      if (node.props["stream"] === undefined && !streamsInCode) out.push(finding("structure/audio-player-no-stream", path, node.line, `${name} (${node.type}) has no stream and no code sets one: play() on it is silent.`));
      if (node.type === "AudioStreamPlayer3D" && node.props["attenuation_model"] === ATTENUATION_DISABLED)
        out.push(finding("structure/audio-3d-no-attenuation", path, node.line, `${name} is an AudioStreamPlayer3D with attenuation disabled: it sounds as loud everywhere in the world.`));
    }
  }
  for (const [path, outline] of pm.data.scripts) {
    if (pm.data.external.has(path) || path.startsWith("res://addons/")) continue;
    const frameFuncs = outline.functions.filter((fn) => FRAME_FUNCS.has(fn.name));
    if (!frameFuncs.length) continue;
    const lines = (pm.data.sources.get(path) ?? "").split("\n");
    for (const fn of frameFuncs) {
      const body = outline.logicalLines.filter((l) => l.line > fn.line && l.line <= fn.endLine);
      const bodyIndent = body.length ? indentOf(lines, body[0]!.line) : -1;
      for (const ll of body) {
        // Only statements at the top of the function body run on every frame for sure.
        if (indentOf(lines, ll.line) !== bodyIndent) continue;
        const m = PLAY_CALL.exec(ll.text.trim());
        if (m && isAudioReceiver(pm, path, outline.extends, outline.variables, m[1])) out.push(finding("performance/audio-play-every-frame", path, ll.line, `${ll.text.trim()} runs on every frame in ${fn.name}(): the sound starts over each frame, so only its first moment is heard.`));
      }
    }
  }
  return out;
}

/** Whether `receiver.play()` (or a bare play()) is an audio player's: by the script's base, a typed variable, a node of that name in the scenes the script is on, or a name that says so. */
function isAudioReceiver(pm: ProjectModel, script: string, base: string | undefined, vars: { name: string; type?: string }[], receiver: string | undefined): boolean {
  if (!receiver || receiver === "self") return Boolean(base && PLAYER_TYPES.includes(base));
  const name = receiver.replace(/^[$%]"?|"$/g, "");
  const typed = vars.find((v) => v.name === name)?.type;
  if (typed) return PLAYER_TYPES.includes(typed);
  const leaf = name.slice(name.lastIndexOf("/") + 1);
  for (const at of pm.attachments.get(script) ?? []) {
    const file = pm.data.resources.get(at.scene);
    const node = file?.nodes.find((n) => n.name === leaf);
    if (node?.type) return PLAYER_TYPES.includes(node.type);
  }
  return AUDIO_NAME.test(leaf);
}

function indentOf(lines: string[], line: number): number {
  const text = lines[line - 1] ?? "";
  return text.length - text.replace(/^[\t ]+/, "").length;
}
