/**
 * Reads and writes RIFF/WAVE files: PCM 8/16/24/32-bit integer and 32-bit float, plain or WAVE_FORMAT_EXTENSIBLE.
 * Samples come back as floats in -1..1, one array per channel. Pure TypeScript, no Godot.
 */

/** A WAV that cannot be read: not RIFF/WAVE, damaged, or a codec this reader does not handle. */
export class WavError extends Error {}

export interface Wav {
  sampleRate: number;
  /** One array per channel, samples in -1..1. */
  channels: Float32Array[];
  /** Bits per sample in the file (8, 16, 24 or 32). */
  bits: number;
  /** "pcm" (integer) or "float". */
  format: "pcm" | "float";
}

const PCM = 1;
const FLOAT = 3;
const EXTENSIBLE = 0xfffe;

/** Parses a WAV file. Unknown chunks are skipped; the first `fmt ` and `data` chunks are used. */
export function parseWav(buf: Uint8Array): Wav {
  const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  if (b.length < 12 || b.toString("latin1", 0, 4) !== "RIFF" || b.toString("latin1", 8, 12) !== "WAVE") throw new WavError("not a RIFF/WAVE file");
  let fmt: { tag: number; channels: number; rate: number; bits: number; align: number } | undefined;
  let data: Buffer | undefined;
  let at = 12;
  while (at + 8 <= b.length) {
    const id = b.toString("latin1", at, at + 4);
    const size = b.readUInt32LE(at + 4);
    const body = b.subarray(at + 8, Math.min(b.length, at + 8 + size));
    if (id === "fmt ") {
      if (body.length < 16) throw new WavError("fmt chunk too short");
      let tag = body.readUInt16LE(0);
      if (tag === EXTENSIBLE && body.length >= 26) tag = body.readUInt16LE(24);
      fmt = { tag, channels: body.readUInt16LE(2), rate: body.readUInt32LE(4), align: body.readUInt16LE(12), bits: body.readUInt16LE(14) };
    } else if (id === "data") {
      data = body;
      if (fmt) break;
    }
    at += 8 + size + (size & 1);
  }
  if (!fmt) throw new WavError("no fmt chunk");
  if (!data) throw new WavError("no data chunk");
  const { tag, channels: count, rate, bits } = fmt;
  if (count < 1 || count > 32) throw new WavError(`unsupported channel count ${count}`);
  if (tag === FLOAT && bits !== 32) throw new WavError(`unsupported float width ${bits}`);
  if (tag === PCM && ![8, 16, 24, 32].includes(bits)) throw new WavError(`unsupported PCM width ${bits}`);
  if (tag !== PCM && tag !== FLOAT) throw new WavError(`unsupported codec ${tag} (only PCM and IEEE float)`);
  const bytes = bits / 8;
  const frameBytes = bytes * count;
  const frames = Math.floor(data.length / frameBytes);
  const channels = Array.from({ length: count }, () => new Float32Array(frames));
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < count; c++) {
      const o = i * frameBytes + c * bytes;
      let v: number;
      if (tag === FLOAT) v = data.readFloatLE(o);
      else if (bits === 8) v = ((data[o] as number) - 128) / 128;
      else if (bits === 16) v = data.readInt16LE(o) / 32768;
      else if (bits === 24) v = data.readIntLE(o, 3) / 8388608;
      else v = data.readInt32LE(o) / 2147483648;
      channels[c]![i] = v;
    }
  }
  return { sampleRate: rate, channels, bits, format: tag === FLOAT ? "float" : "pcm" };
}

/** Writes a WAV: 16- or 24-bit PCM, or 32-bit float. Integer samples are clamped to the format's range. */
export function encodeWav(channels: Float32Array[], sampleRate: number, bits: 16 | 24 | 32 = 16): Buffer {
  if (!channels.length) throw new WavError("no channels");
  const frames = channels[0]!.length;
  const float = bits === 32;
  const bytes = bits / 8;
  const frameBytes = bytes * channels.length;
  const out = Buffer.alloc(44 + frames * frameBytes);
  out.write("RIFF", 0, "latin1");
  out.writeUInt32LE(36 + frames * frameBytes, 4);
  out.write("WAVE", 8, "latin1");
  out.write("fmt ", 12, "latin1");
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(float ? FLOAT : PCM, 20);
  out.writeUInt16LE(channels.length, 22);
  out.writeUInt32LE(sampleRate, 24);
  out.writeUInt32LE(sampleRate * frameBytes, 28);
  out.writeUInt16LE(frameBytes, 32);
  out.writeUInt16LE(bits, 34);
  out.write("data", 36, "latin1");
  out.writeUInt32LE(frames * frameBytes, 40);
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < channels.length; c++) {
      const o = 44 + i * frameBytes + c * bytes;
      const v = channels[c]![i] ?? 0;
      if (float) out.writeFloatLE(v, o);
      else if (bits === 16) out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v * 32768))), o);
      else out.writeIntLE(Math.max(-8388608, Math.min(8388607, Math.round(v * 8388608))), o, 3);
    }
  }
  return out;
}

/** Averages the channels into one (for onset detection and the like). */
export function mixDown(channels: Float32Array[]): Float32Array {
  if (channels.length === 1) return channels[0]!;
  const n = channels[0]?.length ?? 0;
  const out = new Float32Array(n);
  for (const ch of channels) for (let i = 0; i < n; i++) out[i]! += (ch[i] ?? 0) / channels.length;
  return out;
}
