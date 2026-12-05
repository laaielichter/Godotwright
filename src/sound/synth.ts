import { encodeWav } from "./wav.js";
import { toDb, truePeakLinear } from "./loudness.js";

/**
 * A small, seeded sound-effect synthesizer in the spirit of sfxr: one oscillator (square, saw, sine, triangle or noise)
 * with a pitch slide, vibrato and one arpeggio step, an attack/sustain/punch/decay envelope, and low- and high-pass
 * filters. Presets draw their parameters from a seed, so the same preset and seed give the same bytes on every machine.
 * The result is normalized to a true-peak target and written as 44.1 kHz 16-bit mono WAV.
 */

export const SAMPLE_RATE = 44100;

export type Wave = "square" | "saw" | "sine" | "triangle" | "noise";

export interface SynthParams {
  wave: Wave;
  /** Start frequency in Hz. */
  freq: number;
  /** Pitch slide in octaves per second (positive goes up). */
  slide: number;
  /** Change of the slide in octaves per second per second. */
  deltaSlide: number;
  /** The sound stops when the pitch falls under this (Hz; 0: never). */
  minFreq: number;
  /** Vibrato depth in semitones and rate in Hz. */
  vibratoDepth: number;
  vibratoRate: number;
  /** At arpTime seconds the pitch is multiplied by arpRatio (0: no arpeggio). */
  arpTime: number;
  arpRatio: number;
  /** Square wave duty (0-1) and its change per second. */
  duty: number;
  dutySweep: number;
  /** Envelope in seconds; punch (0-1) is extra level at the start of the sustain. */
  attack: number;
  sustain: number;
  punch: number;
  decay: number;
  /** One-pole low-pass cutoff in Hz (0: off) and its factor per second. */
  lowpass: number;
  lowpassSweep: number;
  /** One-pole high-pass cutoff in Hz (0: off). */
  highpass: number;
}

export const PRESETS = ["jump", "shoot", "hit", "pickup", "explosion", "powerup", "blip", "land", "step"] as const;
export type Preset = (typeof PRESETS)[number];

const BASE: SynthParams = { wave: "square", freq: 440, slide: 0, deltaSlide: 0, minFreq: 0, vibratoDepth: 0, vibratoRate: 0, arpTime: 0, arpRatio: 0, duty: 0.5, dutySweep: 0, attack: 0, sustain: 0.1, punch: 0, decay: 0.2, lowpass: 0, lowpassSweep: 1, highpass: 0 };

/** mulberry32: a tiny seeded generator with the same numbers everywhere. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The parameters of a preset for a seed. */
export function presetParams(preset: Preset, seed = 1): SynthParams {
  const r = rng(seed * 7919 + PRESETS.indexOf(preset));
  const between = (a: number, b: number) => a + (b - a) * r();
  const pick = <T>(list: T[]): T => list[Math.floor(r() * list.length)]!;
  switch (preset) {
    case "jump":
      return { ...BASE, wave: "square", freq: between(280, 480), slide: between(2, 3.2), duty: between(0.3, 0.5), sustain: between(0.04, 0.09), decay: between(0.1, 0.2), lowpass: between(4000, 9000) };
    case "shoot":
      return { ...BASE, wave: pick<Wave>(["square", "saw"]), freq: between(700, 1200), slide: -between(6, 10), minFreq: 90, duty: between(0.2, 0.5), dutySweep: between(-0.5, 0.5), sustain: between(0.04, 0.1), punch: between(0, 0.3), decay: between(0.08, 0.2) };
    case "hit":
      return { ...BASE, wave: pick<Wave>(["saw", "noise", "square"]), freq: between(180, 420), slide: -between(3, 6), sustain: between(0.02, 0.06), punch: between(0.1, 0.4), decay: between(0.08, 0.16), lowpass: between(3000, 8000) };
    case "pickup":
      return { ...BASE, wave: "square", freq: between(900, 1400), arpTime: between(0.04, 0.09), arpRatio: between(1.3, 1.6), duty: 0.5, sustain: between(0.04, 0.08), punch: between(0.3, 0.6), decay: between(0.12, 0.25) };
    case "explosion":
      return { ...BASE, wave: "noise", freq: between(50, 140), slide: -between(0.4, 1.5), sustain: between(0.1, 0.25), punch: between(0.3, 0.7), decay: between(0.35, 0.7), lowpass: between(2000, 5000), lowpassSweep: between(0.2, 0.5) };
    case "powerup":
      return { ...BASE, wave: pick<Wave>(["square", "triangle"]), freq: between(260, 480), slide: between(1, 2), vibratoDepth: between(0.3, 0.8), vibratoRate: between(9, 16), sustain: between(0.15, 0.3), decay: between(0.2, 0.4) };
    case "blip":
      return { ...BASE, wave: pick<Wave>(["square", "sine"]), freq: between(600, 1100), duty: 0.5, sustain: between(0.025, 0.06), decay: between(0.03, 0.07), highpass: 120 };
    case "land":
      return { ...BASE, wave: "noise", freq: between(140, 260), slide: -between(1, 3), sustain: between(0.01, 0.03), decay: between(0.06, 0.12), lowpass: between(900, 1800) };
    case "step":
      return { ...BASE, wave: "noise", freq: between(200, 400), sustain: between(0.005, 0.015), decay: between(0.03, 0.06), lowpass: between(1500, 3500), highpass: 80 };
  }
}

/** Renders the parameters to samples in -1..1 (not normalized). */
export function synthesize(p: SynthParams, seed = 1): Float32Array {
  const sr = SAMPLE_RATE;
  const total = Math.max(1, Math.round((p.attack + p.sustain + p.decay) * sr));
  const out = new Float32Array(total);
  const noise = rng(seed ^ 0x9e3779b9);
  let phase = 0;
  let noiseValue = noise() * 2 - 1;
  let lp = 0;
  let hpIn = 0;
  let hpOut = 0;
  let octaves = 0;
  let slide = p.slide;
  let arpDone = false;
  let mult = 1;
  let end = total;
  for (let i = 0; i < total; i++) {
    const t = i / sr;
    // Pitch.
    slide += p.deltaSlide / sr;
    octaves += slide / sr;
    if (!arpDone && p.arpRatio > 0 && t >= p.arpTime) {
      mult = p.arpRatio;
      arpDone = true;
    }
    const vib = p.vibratoDepth ? 2 ** ((p.vibratoDepth * Math.sin(2 * Math.PI * p.vibratoRate * t)) / 12) : 1;
    const freq = p.freq * 2 ** octaves * mult * vib;
    if (p.minFreq > 0 && freq < p.minFreq) {
      end = Math.max(1, i);
      break;
    }
    const before = phase;
    phase = (phase + freq / sr) % 1;
    // Oscillator.
    let v: number;
    switch (p.wave) {
      case "square": {
        const duty = Math.min(0.95, Math.max(0.05, p.duty + p.dutySweep * t));
        v = phase < duty ? 1 : -1;
        break;
      }
      case "saw":
        v = 2 * phase - 1;
        break;
      case "sine":
        v = Math.sin(2 * Math.PI * phase);
        break;
      case "triangle":
        v = 1 - 4 * Math.abs(phase - 0.5);
        break;
      default:
        // Noise: a new random value 32 times per period, as sfxr does.
        if (Math.floor(phase * 32) !== Math.floor(before * 32) || phase < before) noiseValue = noise() * 2 - 1;
        v = noiseValue;
    }
    // Filters.
    if (p.lowpass > 0) {
      const cutoff = Math.min(sr / 2.2, p.lowpass * p.lowpassSweep ** t);
      const a = 1 - Math.exp((-2 * Math.PI * cutoff) / sr);
      lp += a * (v - lp);
      v = lp;
    }
    if (p.highpass > 0) {
      const rc = 1 / (2 * Math.PI * p.highpass);
      const a = rc / (rc + 1 / sr);
      hpOut = a * (hpOut + v - hpIn);
      hpIn = v;
      v = hpOut;
    }
    // Envelope.
    let env: number;
    if (t < p.attack) env = t / p.attack;
    else if (t < p.attack + p.sustain) env = 1 + p.punch * (1 - (t - p.attack) / Math.max(p.sustain, 1e-6));
    else env = Math.max(0, 1 - (t - p.attack - p.sustain) / Math.max(p.decay, 1e-6));
    out[i] = v * env;
  }
  // 3 ms fade at the end, so the last sample does not click.
  const fade = Math.min(end, Math.round(0.003 * sr));
  for (let i = 0; i < fade; i++) out[end - 1 - i]! *= i / fade;
  return end < total ? out.slice(0, end) : out;
}

/** Scales samples so their 4x oversampled true peak is `peakDb` dBTP. */
export function normalizePeak(x: Float32Array, peakDb: number): Float32Array {
  const peak = truePeakLinear(x);
  if (!(peak > 0)) return x;
  const gain = 10 ** (peakDb / 20) / peak;
  const out = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) out[i] = x[i]! * gain;
  return out;
}

export interface Generated {
  preset?: Preset;
  seed: number;
  params: SynthParams;
  samples: Float32Array;
  wav: Buffer;
  truePeak: number;
  seconds: number;
}

/** A preset (or plain parameters) with overrides, rendered and normalized to `peakDb` (default -3 dBTP). */
export function generate(o: { preset?: Preset; seed?: number; params?: Partial<SynthParams>; peakDb?: number }): Generated {
  const seed = o.seed ?? 1;
  const params: SynthParams = { ...(o.preset ? presetParams(o.preset, seed) : BASE), ...o.params };
  const samples = normalizePeak(synthesize(params, seed), Math.min(-0.5, o.peakDb ?? -3));
  const wav = encodeWav([samples], SAMPLE_RATE, 16);
  return { ...(o.preset ? { preset: o.preset } : {}), seed, params, samples, wav, truePeak: toDb(truePeakLinear(samples)), seconds: samples.length / SAMPLE_RATE };
}
