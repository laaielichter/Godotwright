import { readFileSync } from "node:fs";
import { GodotApi } from "../api/api.js";
import { fromResPath } from "../project/files.js";
import { ProjectModel } from "../review/model.js";
import { checkAudioBuses, readLayout } from "../review/checks/audiobus.js";
import { checkSfx, PLAYER_TYPES } from "../review/checks/sfx.js";
import type { Finding } from "../review/rules.js";
import { loadProject } from "../scan/scan.js";

/**
 * godot_sound op scan: the sound pass from the files, no Godot. The review's sound rules (players without a stream,
 * play() every frame, 3D players without attenuation, unknown and unused buses) plus what only a guess from names can
 * find: gameplay events (jump, shoot, damage, death, pickup, explosion) whose handler plays no sound, and players that
 * nothing ever plays.
 */

export interface SilentEvent {
  event: "jump" | "shoot" | "damage" | "death" | "pickup" | "explosion" | "land";
  file: string;
  line: number;
  function: string;
}

export interface SoundIssue {
  rule: string;
  severity: "error" | "warning" | "info";
  file: string;
  line?: number;
  message: string;
}

export interface SoundScan {
  players: { scene: string; node: string; type: string; stream?: string; bus: string; autoplay: boolean }[];
  buses: string[];
  /** Events found in code, with whether their handler makes a sound. */
  events: (SilentEvent & { sound: boolean })[];
  issues: SoundIssue[];
}

/** Code that makes a sound: a play() call, a sound helper or manager, or a player made in code. */
const SOUNDS = /\.\s*play\s*\(|\bplay(?:_sfx|_sound|_audio|_one_shot|_at)?\s*\(|\b(?:Sfx|SFX|Audio|Sound|Sounds|AudioManager|SoundManager)\s*\.|\b(?:sfx|sound|audio)\w*\s*\.\s*\w+\s*\(|AudioStreamPlayer[23]?D?\s*\.\s*new/;
const EMITS = /\b(\w+)\s*\.\s*emit\s*\(|\bemit_signal\s*\(\s*&?"(\w+)"/g;
const ACTION_EVENT: [RegExp, SilentEvent["event"]][] = [
  [/jump/i, "jump"],
  [/shoot|fire|attack|throw/i, "shoot"],
];
const FUNC_EVENT: [RegExp, SilentEvent["event"]][] = [
  [/^_?(?:take_damage|apply_damage|damage|hurt|on_hurt|on_hit|get_hit|receive_hit|_on_hurt\w*)$/i, "damage"],
  [/^_?(?:die|kill|on_death|on_died|_on_died|death)$/i, "death"],
  [/^_?(?:explode|detonate|blow_up)$/i, "explosion"],
  [/^_?(?:land|on_land|on_landed|_on_landed)$/i, "land"],
];
const JUST_PRESSED = /is_action_just_pressed\s*\(\s*&?"([^"]+)"/g;
const PICKUP_HANDLER = /^_on_\w*(?:body|area)_entered$/;

export function scanSound(path: string): SoundScan {
  const data = loadProject(path);
  const pm = new ProjectModel(data, GodotApi.forProject(data.map.project.godotVersion));
  const own = (file: string) => !data.external.has(file) && !file.startsWith("res://addons/");
  const issues: SoundIssue[] = [];
  const add = (f: Finding) => issues.push({ rule: f.rule, severity: f.severity, file: f.file, ...(f.line ? { line: f.line } : {}), message: f.message });
  for (const f of [...checkSfx(pm), ...checkAudioBuses(pm)]) if (own(f.file)) add(f);

  const sources = [...data.sources.entries()].filter(([file]) => own(file));
  const allText = sources.map(([, s]) => s).join("\n");
  // Signals whose handler somewhere makes a sound: emitting one counts as a sound.
  const soundSignals = new Set<string>();
  for (const [, src] of sources) {
    if (!SOUNDS.test(src)) continue;
    for (const m of src.matchAll(/\b(\w+)\s*\.\s*connect\s*\(/g)) soundSignals.add(m[1]!);
    for (const m of src.matchAll(/\bconnect\s*\(\s*&?"(\w+)"/g)) soundSignals.add(m[1]!);
  }
  // Signals connected in scenes to a method that makes a sound.
  const soundMethods = new Set<string>();
  for (const [file, outline] of data.scripts) {
    if (!own(file)) continue;
    const lines = (data.sources.get(file) ?? "").split("\n");
    for (const fn of outline.functions) if (SOUNDS.test(lines.slice(fn.line, fn.endLine).join("\n"))) soundMethods.add(fn.name);
  }
  for (const [, file] of data.resources) for (const c of file.connections) if (soundMethods.has(c.method)) soundSignals.add(c.signal);
  const events: SoundScan["events"] = [];
  for (const [file, outline] of data.scripts) {
    if (!own(file)) continue;
    const lines = (data.sources.get(file) ?? "").split("\n");
    const bodyOf = (fn: { line: number; endLine: number }) => lines.slice(fn.line, fn.endLine).join("\n");
    const sounding = (body: string, depth = 0): boolean => {
      if (SOUNDS.test(body)) return true;
      for (const m of body.matchAll(EMITS)) {
        const sig = m[1] ?? m[2]!;
        if (soundSignals.has(sig)) return true;
      }
      // One call deep into the same script: jump() -> _start_jump() that plays.
      if (depth === 0)
        for (const fn of outline.functions) if (new RegExp(`\\b${fn.name}\\s*\\(`).test(body) && sounding(bodyOf(fn), 1)) return true;
      return false;
    };
    for (const fn of outline.functions) {
      const body = bodyOf(fn);
      const found = new Map<SilentEvent["event"], number>();
      for (const [re, event] of FUNC_EVENT) if (re.test(fn.name)) found.set(event, fn.line);
      if (PICKUP_HANDLER.test(fn.name) && /queue_free\s*\(/.test(body) && /coin|pickup|collect|gem|item|heart|key|star|score|points/i.test(`${fn.name}\n${body}\n${file}`)) found.set("pickup", fn.line);
      for (const m of body.matchAll(JUST_PRESSED)) {
        const hit = ACTION_EVENT.find(([re]) => re.test(m[1]!));
        if (!hit || found.has(hit[1])) continue;
        const offset = body.slice(0, m.index).split("\n").length;
        found.set(hit[1], fn.line + offset);
      }
      for (const [event, line] of found) {
        // An input event is judged by the block under its line (the shoot branch's play() is not the jump's sound).
        const block = event === "jump" || event === "shoot" ? blockAt(lines, line) : body;
        // Or a sound named after the event anywhere in the function (a jump that happens later from a buffer).
        const named = new RegExp(`${event}\\w*["']?\\s*\\)?\\s*\\.\\s*play|play\\w*\\s*\\([^)]*${event}`, "i");
        events.push({ event, file, line, function: fn.name, sound: sounding(block) || named.test(body) });
      }
    }
  }
  for (const e of events)
    if (!e.sound)
      issues.push({ rule: "sound/silent-event", severity: "warning", file: e.file, line: e.line, message: `${e.event} in ${e.function}() plays no sound (no play() there, in what it calls, or behind a signal it emits). Add one: godot_sound generate preset ${e.event === "damage" || e.event === "death" ? "hit" : e.event === "explosion" ? "explosion" : e.event === "land" ? "land" : e.event} then wire.` });

  const layout = readLayout(pm);
  const players: SoundScan["players"] = [];
  for (const [scene, file] of data.resources) {
    if (file.kind !== "scene" || !own(scene)) continue;
    let text: string | undefined;
    try {
      text = readFileSync(fromResPath(data.root, scene), "utf8");
    } catch {
      text = undefined;
    }
    for (const node of file.nodes) {
      if (!node.type || !PLAYER_TYPES.includes(node.type)) continue;
      const streamRef = typeof node.props["stream"] === "object" && node.props["stream"] !== null ? (node.props["stream"] as { args?: unknown[] }).args?.[0] : undefined;
      const embedded = (node.props["stream"] as { $type?: string } | undefined)?.$type === "SubResource";
      const stream = typeof streamRef === "string" ? embedded ? "(embedded)" : file.extResources.find((e) => e.id === streamRef)?.path ?? `sub:${streamRef}` : undefined;
      const autoplay = node.props["autoplay"] === true;
      players.push({ scene, node: node.path, type: node.type, ...(stream ? { stream } : {}), bus: typeof node.props["bus"] === "string" ? (node.props["bus"] as string) : "Master", autoplay });
      // Never played: not autoplay, its name in no script, and no animation track of the scene names it.
      const named = new RegExp(`(?:^|[^\\w])${node.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w])`);
      if (!autoplay && !named.test(allText) && !(text && new RegExp(`NodePath\\("${node.path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[:"]`).test(text)))
        issues.push({ rule: "sound/never-played", severity: "info", file: scene, line: node.line, message: `${node.path} (${node.type}) is not autoplay and no script or animation names it, so nothing plays it.` });
    }
  }
  const buses = layout ? [...layout.buses.keys()] : [];
  if (players.length >= 3 && players.every((p) => p.bus === "Master"))
    issues.push({ rule: "sound/all-on-master", severity: "info", file: layout?.file ?? "res://default_bus_layout.tres", message: `all ${players.length} players play on Master: music and effects cannot be balanced or muted apart. Add Music and SFX buses and set each player's bus.` });
  return { players, buses, events, issues };
}

/** The line (1-based) and the lines under it that are indented deeper: an if and its body. */
function blockAt(lines: string[], line: number): string {
  const indent = (l: string) => l.length - l.replace(/^[\t ]+/, "").length;
  const first = lines[line - 1] ?? "";
  const out = [first];
  for (let i = line; i < lines.length; i++) {
    const l = lines[i]!;
    if (!l.trim()) continue;
    if (indent(l) <= indent(first)) break;
    out.push(l);
  }
  return out.join("\n");
}
