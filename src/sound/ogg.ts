/**
 * The facts of an Ogg file without decoding it: codec (Vorbis or Opus), channels, sample rate, nominal bitrate and
 * length (from the last page's granule position). Loudness needs the samples: godot_sound measure renders an .ogg to
 * WAV with Godot for that (render: true). Pure TypeScript.
 */

export class OggError extends Error {}

export interface OggInfo {
  codec: "vorbis" | "opus";
  channels: number;
  sampleRate: number;
  seconds: number;
  /** Nominal bitrate in bits per second (Vorbis), when the file gives one. */
  bitrate?: number;
}

export function oggInfo(buf: Uint8Array): OggInfo {
  const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  if (b.length < 28 || b.toString("latin1", 0, 4) !== "OggS") throw new OggError("not an Ogg file");
  // The first page holds the identification header.
  const segments = b[26]!;
  const body = 27 + segments;
  if (b.length < body + 19) throw new OggError("the Ogg file is cut short");
  let info: OggInfo;
  if (b[body] === 1 && b.toString("latin1", body + 1, body + 7) === "vorbis") {
    const bitrate = b.readInt32LE(body + 20);
    info = { codec: "vorbis", channels: b[body + 11]!, sampleRate: b.readUInt32LE(body + 12), seconds: 0, ...(bitrate > 0 ? { bitrate } : {}) };
  } else if (b.toString("latin1", body, body + 8) === "OpusHead") {
    // Opus granule positions count 48 kHz samples, minus the pre-skip.
    info = { codec: "opus", channels: b[body + 9]!, sampleRate: 48000, seconds: 0 };
  } else throw new OggError("an Ogg file with neither Vorbis nor Opus in it");
  if (!info.sampleRate) throw new OggError("the Vorbis header has no sample rate");
  // The last page's granule position is the number of samples (per channel) at its end.
  const last = b.lastIndexOf("OggS");
  if (last >= 0 && last + 14 <= b.length) {
    const granule = Number(b.readBigInt64LE(last + 6));
    const preSkip = info.codec === "opus" ? b.readUInt16LE(body + 10) : 0;
    if (granule > 0) info.seconds = Math.max(0, granule - preSkip) / info.sampleRate;
  }
  return info;
}
