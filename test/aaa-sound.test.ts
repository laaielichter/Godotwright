import { describe, expect, it } from "vitest";
import { channelWeight, integratedLoudness, measureLoudness, onsets, rmsDb, truePeakLinear, toDb } from "../src/sound/loudness.js";
import { encodeWav, mixDown, parseWav, WavError } from "../src/sound/wav.js";

const sine = (freq: number, amp: number, seconds: number, fs: number, phase = 0) =>
  Float32Array.from({ length: Math.round(seconds * fs) }, (_, i) => amp * Math.sin((2 * Math.PI * freq * i) / fs + phase));

describe("wav", () => {
  it("round-trips 16-bit, 24-bit and float stereo", () => {
    const l = sine(440, 0.5, 0.05, 48000);
    const r = sine(660, -0.25, 0.05, 48000);
    for (const bits of [16, 24, 32] as const) {
      const wav = parseWav(encodeWav([l, r], 48000, bits));
      expect(wav.sampleRate).toBe(48000);
      expect(wav.channels).toHaveLength(2);
      expect(wav.bits).toBe(bits);
      expect(wav.format).toBe(bits === 32 ? "float" : "pcm");
      const tol = bits === 16 ? 1 / 32768 : bits === 24 ? 1 / 8388608 : 1e-7;
      for (let i = 0; i < l.length; i += 97) {
        expect(Math.abs(wav.channels[0]![i]! - l[i]!)).toBeLessThanOrEqual(tol);
        expect(Math.abs(wav.channels[1]![i]! - r[i]!)).toBeLessThanOrEqual(tol);
      }
    }
  });

  it("reads 32-bit integer PCM (what Godot's Movie Maker writes) and skips unknown chunks", () => {
    const frames = 4;
    const body = Buffer.alloc(frames * 8);
    for (let i = 0; i < frames; i++) {
      body.writeInt32LE(i * 0x10000000, i * 8);
      body.writeInt32LE(-i * 0x10000000, i * 8 + 4);
    }
    const fmt = Buffer.alloc(16);
    fmt.writeUInt16LE(1, 0);
    fmt.writeUInt16LE(2, 2);
    fmt.writeUInt32LE(48000, 4);
    fmt.writeUInt32LE(48000 * 8, 8);
    fmt.writeUInt16LE(8, 12);
    fmt.writeUInt16LE(32, 14);
    const chunk = (id: string, data: Buffer) => {
      const h = Buffer.alloc(8);
      h.write(id, 0, "latin1");
      h.writeUInt32LE(data.length, 4);
      return Buffer.concat([h, data, data.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0)]);
    };
    const inner = Buffer.concat([Buffer.from("WAVE"), chunk("fmt ", fmt), chunk("LIST", Buffer.from("odd")), chunk("data", body)]);
    const head = Buffer.alloc(8);
    head.write("RIFF", 0, "latin1");
    head.writeUInt32LE(inner.length, 4);
    const wav = parseWav(Buffer.concat([head, inner]));
    expect(wav.bits).toBe(32);
    expect(wav.channels[0]![1]).toBeCloseTo(0.125, 6);
    expect(wav.channels[1]![3]).toBeCloseTo(-0.375, 6);
    expect(mixDown(wav.channels)[2]).toBeCloseTo(0, 6);
  });

  it("refuses what it cannot read", () => {
    expect(() => parseWav(Buffer.from("not a wav file at all"))).toThrow(WavError);
  });
});

describe("loudness", () => {
  it("reads a 1 kHz sine at -20 dBFS as -23.0 LUFS (BS.1770)", () => {
    for (const fs of [44100, 48000]) {
      const x = sine(1000, 0.1, 5, fs);
      expect(Math.abs(integratedLoudness([x], fs) - -23)).toBeLessThanOrEqual(0.1);
    }
  });

  it("gates silence out of the integrated loudness", () => {
    const fs = 48000;
    // Only the blocks that straddle the edges of the tone count less; over 20 s that moves the result under 0.1 LU.
    const tone = sine(1000, 0.1, 20, fs);
    const withSilence = new Float32Array(tone.length * 3);
    withSilence.set(tone, tone.length);
    expect(Math.abs(integratedLoudness([withSilence], fs) - integratedLoudness([tone], fs))).toBeLessThanOrEqual(0.1);
    expect(integratedLoudness([new Float32Array(fs * 2)], fs)).toBe(-Infinity);
  });

  it("drops a part 20 LU quieter with the relative gate", () => {
    const fs = 48000;
    const loud = sine(1000, 0.1, 10, fs);
    const both = new Float32Array(loud.length * 2);
    both.set(loud);
    both.set(sine(1000, 0.01, 10, fs), loud.length);
    // Without the relative gate the mean would be about -26 LUFS.
    expect(Math.abs(integratedLoudness([both], fs) - -23)).toBeLessThanOrEqual(0.1);
  });

  it("weights surround channels by 1.41 and leaves the LFE out (5.1)", () => {
    expect([0, 1, 2, 3, 4, 5].map((c) => channelWeight(c, 6))).toEqual([1, 1, 1, 0, 1.41, 1.41]);
    expect([0, 1].map((c) => channelWeight(c, 2))).toEqual([1, 1]);
    const fs = 48000;
    const tone = sine(1000, 0.1, 5, fs);
    const quiet = new Float32Array(tone.length);
    // A loud LFE channel does not change the reading.
    const withLfe = integratedLoudness([tone, quiet, quiet, sine(50, 0.9, 5, fs), quiet, quiet], fs);
    expect(Math.abs(withLfe - integratedLoudness([tone], fs))).toBeLessThanOrEqual(0.05);
    // A surround channel weighs 1.41 (+1.5 dB).
    const surround = integratedLoudness([quiet, quiet, quiet, quiet, tone, quiet], fs);
    expect(surround - integratedLoudness([tone], fs)).toBeCloseTo(10 * Math.log10(1.41), 1);
  });

  it("reads a 0 dBFS sine at fs/4 with a 45 degree phase as about +3 dBTP", () => {
    const fs = 48000;
    // Samples land on +-1 exactly; the waveform between them peaks at sqrt(2).
    const x = sine(fs / 4, Math.SQRT2, 1, fs, Math.PI / 4);
    const m = measureLoudness([x], fs);
    expect(m.samplePeak).toBeCloseTo(0, 1);
    expect(m.truePeak).toBeGreaterThan(2.7);
    expect(m.truePeak).toBeLessThan(3.3);
    expect(toDb(truePeakLinear(sine(1000, 0.5, 0.1, fs)))).toBeCloseTo(toDb(0.5), 1);
  });

  it("counts clipping runs, DC and leading silence", () => {
    const fs = 48000;
    const x = new Float32Array(fs);
    for (let i = 24000; i < 24010; i++) x[i] = 1;
    for (let i = 30000; i < 30002; i++) x[i] = 1;
    const m = measureLoudness([x], fs);
    expect(m.clipRuns).toBe(1);
    expect(m.leadingSilenceMs).toBeCloseTo(500, 0);
    expect(m.dc).toBeGreaterThan(0);
    expect(rmsDb(sine(500, 1, 1, fs), fs, 0, 1)).toBeCloseTo(-3.01, 1);
  });
});

describe("onsets", () => {
  it("finds synthetic clicks within a few milliseconds, also over a quiet pad", () => {
    const fs = 48000;
    const times = [0.25, 0.6, 1.05, 1.5, 1.62];
    const x = sine(220, 0.05, 2, fs);
    for (const t of times) {
      const start = Math.round(t * fs);
      for (let i = 0; i < 2400; i++) x[start + i]! += 0.6 * Math.exp(-i / 300) * Math.sin((2 * Math.PI * 1800 * i) / fs);
    }
    const found = onsets(x, fs);
    expect(found).toHaveLength(times.length);
    found.forEach((t, i) => expect(Math.abs(t - times[i]!)).toBeLessThan(0.01));
  });

  it("finds nothing in silence or a steady tone", () => {
    const fs = 44100;
    expect(onsets(new Float32Array(fs), fs)).toEqual([]);
    expect(onsets(sine(440, 0.3, 1, fs), fs).length).toBeLessThanOrEqual(1);
  });
});
