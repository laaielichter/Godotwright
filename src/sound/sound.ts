import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { capture } from "../capture/capture.js";
import { JournalWriter } from "../journal/journal.js";
import { fromResPath, listProjectFiles } from "../project/files.js";
import { projectRootOf } from "../scan/scan.js";
import { measureLoudness, type Loudness } from "./loudness.js";
import { oggInfo, type OggInfo } from "./ogg.js";
import { scanSound, type SoundScan } from "./scan.js";
import { generate, PRESETS, type Preset, type SynthParams } from "./synth.js";
import { parseWav } from "./wav.js";
import { wireSound, type WireOptions, type WirePlan } from "./wire.js";

/**
 * godot_sound: the sound side of a game. scan finds what is missing or broken from the files (no Godot); measure reads
 * WAV files (and Ogg headers, or Ogg loudness through a Godot render) and judges them as game sound effects; generate
 * makes a seeded sound effect from a preset; wire puts a sound on an event in a scene and its script.
 */

export class SoundError extends Error {}

export type SoundOp = "scan" | "measure" | "generate" | "wire";
export const SOUND_OPS: SoundOp[] = ["scan", "measure", "generate", "wire"];

/** A sound effect should leave this much room under full scale (dBTP). */
export const SFX_MAX_TRUE_PEAK = -1;
/** Effects of one kind should be within this many LU of each other. */
export const SFX_SPREAD_LU = 3;
/** More silence than this before the sound starts makes it feel late (ms). */
export const SFX_MAX_LEAD_MS = 20;

export interface MeasuredSound {
  file: string;
  format: "wav" | "ogg";
  seconds: number;
  sampleRate: number;
  channels: number;
  /** Kind from the name (jump, shoot, hit, ...; music for long files). */
  kind: string;
  loudness?: Pick<Loudness, "integrated" | "truePeak" | "samplePeak" | "clipRuns" | "leadingSilenceMs">;
  ogg?: OggInfo;
  /** Loudness came from a Godot render of the file (Ogg with render: true). */
  rendered?: boolean;
  problems: string[];
}

export interface MeasureReport {
  sounds: MeasuredSound[];
  /** Kinds whose sounds are more than SFX_SPREAD_LU apart. */
  spread: { kind: string; files: string[]; lowest: number; highest: number }[];
  skipped: { file: string; why: string }[];
}

export interface GenerateReport {
  preset?: Preset;
  seed: number;
  params: SynthParams;
  file: string;
  seconds: number;
  truePeak: number;
  bytes: number;
  written: boolean;
  journal?: number;
}

export type SoundReport = { op: "scan"; scan: SoundScan } | { op: "measure"; measure: MeasureReport } | { op: "generate"; generate: GenerateReport } | { op: "wire"; wire: WirePlan };

export interface SoundOptions {
  op: SoundOp;
  // measure
  /** res:// files or folders (default every .wav and .ogg in the project). */
  files?: string[];
  /** Measure Ogg loudness by rendering the file with Godot (Movie Maker); otherwise Ogg gives header facts only. */
  render?: boolean;
  godot?: string;
  // generate
  preset?: Preset;
  seed?: number;
  params?: Partial<SynthParams>;
  /** True-peak target in dBTP (default -3, at most -0.5). */
  peak?: number;
  /** The file to write (default res://audio/sfx/<preset>_<seed>.wav). */
  out?: string;
  overwrite?: boolean;
  // generate and wire
  write?: boolean;
  // wire
  wire?: Omit<WireOptions, "write">;
}

const KINDS = [...PRESETS, "music", "ambience", "ui", "voice", "death", "damage", "coin"];
const KIND_ALIAS: Record<string, string> = { coin: "pickup", damage: "hit", hurt: "hit", death: "hit", click: "ui", button: "ui", menu: "ui", footstep: "step", gun: "shoot", laser: "shoot", fire: "shoot", boom: "explosion", amb: "ambience" };

/** The kind of a sound from its file name. */
export function kindOf(file: string, seconds: number): string {
  const name = file.slice(file.lastIndexOf("/") + 1).toLowerCase();
  for (const [alias, kind] of Object.entries(KIND_ALIAS)) if (name.includes(alias)) return kind;
  for (const k of KINDS) if (name.includes(k)) return k;
  return seconds > 10 ? "music" : "sfx";
}

const r1 = (v: number) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : v);

/** Loudness of decoded audio; a sound shorter than one 400 ms block is measured in one block. */
export function measureSamples(channels: Float32Array[], sampleRate: number): Loudness {
  const l = measureLoudness(channels, sampleRate);
  if (Number.isFinite(l.integrated) || !channels.length || !(l.samplePeak > -70)) return l;
  const block = Math.ceil(0.4 * sampleRate);
  const padded = channels.map((c) => {
    const p = new Float32Array(Math.max(block, c.length));
    p.set(c);
    return p;
  });
  return { ...l, integrated: measureLoudness(padded, sampleRate).integrated };
}

/** What is wrong with a sound as a game sound effect (music is judged on peak and clipping only). */
export function judge(kind: string, l: MeasuredSound["loudness"]): string[] {
  if (!l) return [];
  const out: string[] = [];
  if (!(l.samplePeak > -60)) return ["silent: no sample above -60 dBFS"];
  if (l.clipRuns) out.push(`clipped: ${l.clipRuns} runs at full scale`);
  if (l.truePeak > SFX_MAX_TRUE_PEAK) out.push(`true peak ${r1(l.truePeak)} dBTP is above ${SFX_MAX_TRUE_PEAK}: it can clip when mixed or encoded`);
  if (kind !== "music" && kind !== "ambience" && l.leadingSilenceMs > SFX_MAX_LEAD_MS) out.push(`${Math.round(l.leadingSilenceMs)} ms of silence before it starts: the sound comes late (trim it)`);
  return out;
}

function audioFiles(root: string, given: string[] | undefined): string[] {
  const all = listProjectFiles(root).filter((f) => /\.(wav|ogg)$/i.test(f) && !f.startsWith("res://.godot/"));
  if (!given?.length) return all.filter((f) => !f.startsWith("res://addons/"));
  const out = new Set<string>();
  for (const g of given) {
    const res = g.startsWith("res://") ? g : `res://${g.replace(/^\.?\//, "")}`;
    if (/\.(wav|ogg)$/i.test(res)) out.add(res);
    else for (const f of all) if (f.startsWith(res.endsWith("/") ? res : `${res}/`)) out.add(f);
  }
  return [...out];
}

const RENDER_DIR = ".godot/godotwright/sound";

async function renderOgg(root: string, file: string, seconds: number, godot: string | undefined) {
  const dir = join(root, ...RENDER_DIR.split("/"));
  mkdirSync(dir, { recursive: true });
  const scene = join(dir, "render.tscn");
  writeFileSync(scene, `[gd_scene load_steps=2 format=3]\n\n[ext_resource type="AudioStream" path="${file}" id="1"]\n\n[node name="Render" type="Node"]\n\n[node name="Player" type="AudioStreamPlayer" parent="."]\nstream = ExtResource("1")\nautoplay = true\n`);
  try {
    const r = await capture(root, { ...(godot ? { godot } : {}), scene: `res://${RENDER_DIR}/render.tscn`, fps: 30, seconds: Math.min(30, Math.max(0.5, seconds + 0.3)), width: 64, height: 64, sheet: 0, video: false });
    if (!r.wav) throw new SoundError(`Godot wrote no sound for ${file}`);
    return parseWav(readFileSync(r.wav));
  } finally {
    rmSync(scene, { force: true });
  }
}

export async function measureSounds(path: string, o: { files?: string[]; render?: boolean; godot?: string } = {}): Promise<MeasureReport> {
  const root = projectRootOf(path);
  const files = audioFiles(root, o.files);
  const sounds: MeasuredSound[] = [];
  const skipped: MeasureReport["skipped"] = [];
  for (const file of files) {
    const full = fromResPath(root, file);
    if (!existsSync(full)) {
      skipped.push({ file, why: "no such file" });
      continue;
    }
    try {
      const buf = readFileSync(full);
      if (/\.wav$/i.test(file)) {
        const w = parseWav(buf);
        const seconds = (w.channels[0]?.length ?? 0) / w.sampleRate;
        const l = measureSamples(w.channels, w.sampleRate);
        const loudness = { integrated: r1(l.integrated), truePeak: r1(l.truePeak), samplePeak: r1(l.samplePeak), clipRuns: l.clipRuns, leadingSilenceMs: Math.round(l.leadingSilenceMs) };
        const kind = kindOf(file, seconds);
        sounds.push({ file, format: "wav", seconds: Math.round(seconds * 1000) / 1000, sampleRate: w.sampleRate, channels: w.channels.length, kind, loudness, problems: judge(kind, loudness) });
      } else {
        const info = oggInfo(buf);
        const kind = kindOf(file, info.seconds);
        const s: MeasuredSound = { file, format: "ogg", seconds: Math.round(info.seconds * 1000) / 1000, sampleRate: info.sampleRate, channels: info.channels, kind, ogg: info, problems: [] };
        if (o.render) {
          const w = await renderOgg(root, file, info.seconds, o.godot);
          // Movie Maker starts the recording a frame before the player: the lead-in is Godot's, not the file's.
          const l = measureSamples(w.channels, w.sampleRate);
          s.loudness = { integrated: r1(l.integrated), truePeak: r1(l.truePeak), samplePeak: r1(l.samplePeak), clipRuns: l.clipRuns, leadingSilenceMs: 0 };
          s.rendered = true;
          s.problems = judge(kind, s.loudness);
        }
        sounds.push(s);
      }
    } catch (error) {
      skipped.push({ file, why: error instanceof Error ? error.message : String(error) });
    }
  }
  const spread: MeasureReport["spread"] = [];
  const byKind = new Map<string, MeasuredSound[]>();
  for (const s of sounds) if (s.loudness && Number.isFinite(s.loudness.integrated) && s.kind !== "sfx") byKind.set(s.kind, [...(byKind.get(s.kind) ?? []), s]);
  for (const [kind, list] of byKind) {
    if (list.length < 2) continue;
    const values = list.map((s) => s.loudness!.integrated);
    const lowest = Math.min(...values);
    const highest = Math.max(...values);
    if (highest - lowest > SFX_SPREAD_LU) spread.push({ kind, files: list.map((s) => s.file), lowest, highest });
  }
  return { sounds, spread, skipped };
}

export function generateSound(path: string, o: { preset?: Preset; seed?: number; params?: Partial<SynthParams>; peak?: number; out?: string; overwrite?: boolean; write?: boolean }): GenerateReport {
  if (!o.preset && !o.params) throw new SoundError(`generate needs a preset (${PRESETS.join(", ")}) or params`);
  if (o.preset && !PRESETS.includes(o.preset)) throw new SoundError(`unknown preset ${o.preset}: one of ${PRESETS.join(", ")}`);
  const root = projectRootOf(path);
  const seed = Math.trunc(o.seed ?? 1);
  const g = generate({ ...(o.preset ? { preset: o.preset } : {}), seed, ...(o.params ? { params: o.params } : {}), ...(o.peak !== undefined ? { peakDb: o.peak } : {}) });
  const file = o.out ?? `res://audio/sfx/${o.preset ?? "sound"}_${seed}.wav`;
  if (!file.startsWith("res://") || !file.endsWith(".wav") || file.includes("..")) throw new SoundError("out must be a res:// path ending in .wav");
  const full = fromResPath(root, file);
  const report: GenerateReport = { ...(o.preset ? { preset: o.preset } : {}), seed, params: g.params, file, seconds: Math.round(g.seconds * 1000) / 1000, truePeak: r1(g.truePeak), bytes: g.wav.length, written: false };
  if (!o.write) return report;
  if (existsSync(full) && !o.overwrite) throw new SoundError(`${file} exists: pass overwrite to replace it`);
  if (existsSync(full) && statSync(full).isDirectory()) throw new SoundError(`${file} is a folder`);
  mkdirSync(dirname(full), { recursive: true });
  const j = new JournalWriter(root, "sound generate", `${o.preset ?? "sound"} seed ${seed} to ${file}`);
  j.write(full, g.wav);
  const journal = j.commit();
  return { ...report, written: true, ...(journal ? { journal } : {}) };
}

export async function sound(path: string, o: SoundOptions): Promise<SoundReport> {
  switch (o.op) {
    case "scan":
      return { op: "scan", scan: scanSound(path) };
    case "measure":
      return { op: "measure", measure: await measureSounds(path, { ...(o.files ? { files: o.files } : {}), ...(o.render ? { render: true } : {}), ...(o.godot ? { godot: o.godot } : {}) }) };
    case "generate":
      return { op: "generate", generate: generateSound(path, o) };
    case "wire":
      if (!o.wire) throw new SoundError("wire needs scene, name and stream");
      return { op: "wire", wire: wireSound(path, { ...o.wire, ...(o.write ? { write: true } : {}) }) };
    default:
      throw new SoundError(`unknown op ${String(o.op)}: one of ${SOUND_OPS.join(", ")}`);
  }
}

export function formatSound(r: SoundReport): string {
  const out: string[] = [];
  if (r.op === "scan") {
    const s = r.scan;
    out.push(`${s.players.length} audio players, buses: ${s.buses.length ? s.buses.join(", ") : "Master only"}; ${s.events.length} gameplay events found, ${s.events.filter((e) => !e.sound).length} without a sound`);
    for (const e of s.events) out.push(`  ${e.sound ? "sound " : "SILENT"} ${e.event} in ${e.function}() ${e.file}:${e.line}`);
    if (!s.issues.length) out.push("no sound problems found");
    for (const i of s.issues) out.push(`${i.severity} ${i.rule} ${i.file}${i.line ? `:${i.line}` : ""}  ${i.message}`);
  } else if (r.op === "measure") {
    const m = r.measure;
    if (!m.sounds.length && !m.skipped.length) out.push("no .wav or .ogg files found");
    for (const s of m.sounds) {
      const l = s.loudness;
      const level = l ? `${r1(l.integrated)} LUFS, true peak ${l.truePeak} dBTP${s.rendered ? " (rendered by Godot)" : ""}` : s.ogg ? `${s.ogg.codec}${s.ogg.bitrate ? ` ${Math.round(s.ogg.bitrate / 1000)} kbps` : ""} (loudness: render: true)` : "";
      out.push(`${s.problems.length ? "!!" : "ok"} ${s.file} [${s.kind}] ${s.seconds}s ${s.sampleRate} Hz ${s.channels}ch, ${level}`);
      for (const p of s.problems) out.push(`     ${p}`);
    }
    for (const sp of m.spread) out.push(`spread: the ${sp.kind} sounds are ${r1(sp.highest - sp.lowest)} LU apart (${sp.lowest} to ${sp.highest} LUFS; keep within ${SFX_SPREAD_LU}): ${sp.files.join(", ")}`);
    for (const s of m.skipped) out.push(`skipped ${s.file}: ${s.why}`);
  } else if (r.op === "generate") {
    const g = r.generate;
    out.push(`${g.written ? "wrote" : "would write"} ${g.file}: ${g.preset ?? "sound"} seed ${g.seed}, ${g.seconds}s, true peak ${g.truePeak} dBTP, ${g.bytes} bytes${g.journal ? ` (journal ${g.journal}; godot_undo takes it back)` : ""}`);
    out.push(`params: ${Object.entries(g.params).filter(([k, v]) => v !== 0 || k === "slide").map(([k, v]) => `${k}=${typeof v === "number" ? Math.round(v * 1000) / 1000 : v}`).join(" ")}`);
    if (!g.written) out.push("dry run: pass write to save it; another seed gives another variation");
  } else {
    const w = r.wire;
    out.push(`${w.written ? "added" : "would add"} the player to ${w.scene.file}: ${w.scene.summary}`);
    for (const warning of w.scene.warnings) out.push(`  warning: ${warning}`);
    if (w.script) out.push(`${w.written ? "added" : "would add"} \`${w.script.text}\` at ${w.script.file}:${w.script.line}`);
    if (!w.written) out.push("dry run: pass write to change the files");
    else if (w.journal) out.push(`journal ${w.journal}: godot_undo takes it back`);
  }
  return out.join("\n");
}

