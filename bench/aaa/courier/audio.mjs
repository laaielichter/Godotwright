/** Deterministic sound effects and music for "Courier": 16-bit WAV, synthesized from a seeded generator. */

function wav(channels, rate = 44100) {
  const frames = channels[0].length;
  const out = Buffer.alloc(44 + frames * 2 * channels.length);
  out.write("RIFF", 0, "latin1");
  out.writeUInt32LE(36 + frames * 2 * channels.length, 4);
  out.write("WAVEfmt ", 8, "latin1");
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(channels.length, 22);
  out.writeUInt32LE(rate, 24);
  out.writeUInt32LE(rate * 2 * channels.length, 28);
  out.writeUInt16LE(2 * channels.length, 32);
  out.writeUInt16LE(16, 34);
  out.write("data", 36, "latin1");
  out.writeUInt32LE(frames * 2 * channels.length, 40);
  for (let i = 0; i < frames; i++) for (let c = 0; c < channels.length; c++) out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(channels[c][i] * 32767))), 44 + (i * channels.length + c) * 2);
  return out;
}

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const RATE = 44100;
const normalize = (x, peak) => {
  const m = x.reduce((a, v) => Math.max(a, Math.abs(v)), 0) || 1;
  return x.map((v) => (v / m) * peak);
};

/** A sound from a per-sample function of time; a 2 ms fade-in keeps the attack sharp without a DC click. */
function make(seconds, f, peak = 1.0) {
  const n = Math.round(seconds * RATE);
  const x = new Float64Array(n);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    x[i] = f(t, i, (freq) => (phase += (2 * Math.PI * freq) / RATE)) * Math.min(1, t / 0.002);
  }
  return normalize(x, peak);
}

const env = (t, attack, decay) => (t < attack ? t / attack : Math.exp(-(t - attack) / decay));
const square = (p) => (Math.sin(p) >= 0 ? 1 : -1) * 0.6 + Math.sin(p) * 0.4;

export function sounds() {
  const noise = rng(1234);
  const sfx = {
    jump: make(0.18, (t, i, step) => square(step(300 + 2600 * t)) * env(t, 0.003, 0.06)),
    land: make(0.1, (t) => (noise() * 2 - 1) * env(t, 0.001, 0.02) + Math.sin(2 * Math.PI * 90 * t) * env(t, 0.001, 0.04)),
    coin: make(0.2, (t, i, step) => Math.sin(step(t < 0.06 ? 988 : 1319)) * env(t, 0.002, 0.08)),
    hurt: make(0.28, (t, i, step) => ((step(520 - 1300 * t) % (2 * Math.PI)) / Math.PI - 1) * env(t, 0.002, 0.1)),
    stomp: make(0.16, (t, i, step) => Math.sin(step(140 - 400 * t)) * env(t, 0.001, 0.05) + (noise() * 2 - 1) * 0.3 * env(t, 0.001, 0.015)),
    checkpoint: make(0.36, (t, i, step) => Math.sin(step(t < 0.12 ? 523 : t < 0.24 ? 659 : 784)) * env(t % 0.12, 0.002, 0.08)),
    door: make(0.3, (t, i, step) => (Math.sin(step(t < 0.15 ? 392 : 523)) + 0.3 * Math.sin(step(t < 0.15 ? 784 : 1046))) * env(t % 0.15, 0.002, 0.1)),
    pause: make(0.12, (t, i, step) => Math.sin(step(880 - 2400 * t)) * env(t, 0.002, 0.05)),
    select: make(0.06, (t, i, step) => Math.sin(step(1200)) * env(t, 0.001, 0.02)),
    spring: make(0.25, (t, i, step) => square(step(200 + 1800 * t)) * env(t, 0.002, 0.1)),
    secret: make(0.5, (t, i, step) => Math.sin(step([523, 659, 784, 1046][Math.min(3, Math.floor(t / 0.1))])) * env(t % 0.1, 0.002, 0.08)),
    gem: make(0.3, (t, i, step) => Math.sin(step(1568 + 400 * Math.sin(40 * t))) * env(t, 0.002, 0.1)),
    heart: make(0.3, (t, i, step) => Math.sin(step(t < 0.1 ? 659 : 880)) * env(t % 0.1, 0.002, 0.1)),
  };
  // A voice line: band-limited "speech" (1.4-3.6 kHz partials, syllables at 5 Hz) with no energy under 1 kHz.
  const voice = make(1.0, (t) => {
    const syll = Math.max(0, Math.sin(2 * Math.PI * 5 * t)) ** 0.5;
    let v = 0;
    for (const f of [1400, 1900, 2500, 3100, 3600]) v += Math.sin(2 * Math.PI * (f + 60 * Math.sin(2 * Math.PI * 3 * t)) * t) / 5;
    return v * syll * Math.min(1, (1 - t) / 0.05);
  }, 0.9);
  // Music: a steady pad (110-275 Hz, whole cycles in 8 s so the loop is seamless), mastered far too hot.
  const music = [0, 1].map((side) => {
    const n = 8 * RATE;
    const x = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const t = i / RATE;
      x[i] = [110, 165, 220, 275].reduce((a, f, k) => a + Math.sin(2 * Math.PI * f * t + k * 1.3 + side * 0.7) * [0.5, 0.35, 0.3, 0.25][k], 0);
    }
    return normalize(x, 0.999);
  });
  const files = {};
  for (const [name, x] of Object.entries(sfx)) files[`audio/sfx/${name}.wav`] = wav([x]);
  files["audio/voice/clerk.wav"] = wav([voice]);
  files["audio/music/theme.wav"] = wav(music);
  return files;
}
