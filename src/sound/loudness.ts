/**
 * Loudness and level measurement on decoded audio (see wav.ts): ITU-R BS.1770-4 integrated loudness (K-weighting,
 * 400 ms blocks, absolute and relative gates), short-term maximum and loudness range, sample peak, 4x oversampled
 * true peak (BS.1770 Annex 2), clipping runs and spectral-flux onsets. Pure TypeScript, any sample rate.
 */

export interface Loudness {
  /** Integrated loudness in LUFS (-Infinity for silence). */
  integrated: number;
  /** Highest short-term (3 s) loudness in LUFS. */
  shortTermMax: number;
  /** Loudness range (EBU Tech 3342) in LU. */
  range: number;
  /** Highest sample, dBFS. */
  samplePeak: number;
  /** Highest 4x oversampled sample, dBTP. */
  truePeak: number;
  /** Runs of 3 or more samples at or above 0.999 full scale. */
  clipRuns: number;
  /** Mean of all samples (DC offset), full scale. */
  dc: number;
  /** Time before the first sample above -60 dBFS, in ms. */
  leadingSilenceMs: number;
}

type Biquad = { b: [number, number, number]; a: [number, number, number] };

/** The two K-weighting stages (high shelf, then high pass) for a sample rate, as libebur128 derives them. */
export function kWeighting(fs: number): [Biquad, Biquad] {
  let f0 = 1681.974450955533;
  const G = 3.999843853973347;
  let Q = 0.7071752369554196;
  let K = Math.tan((Math.PI * f0) / fs);
  const Vh = 10 ** (G / 20);
  const Vb = Vh ** 0.4996667741545416;
  let a0 = 1 + K / Q + K * K;
  const shelf: Biquad = {
    b: [(Vh + (Vb * K) / Q + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / Q + K * K) / a0],
    a: [1, (2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0],
  };
  f0 = 38.13547087602444;
  Q = 0.5003270373238773;
  K = Math.tan((Math.PI * f0) / fs);
  a0 = 1 + K / Q + K * K;
  const highPass: Biquad = { b: [1, -2, 1], a: [1, (2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0] };
  return [shelf, highPass];
}

function filter(x: ArrayLike<number>, f: Biquad): Float64Array {
  const y = new Float64Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  const [b0, b1, b2] = f.b;
  const [, a1, a2] = f.a;
  for (let i = 0; i < x.length; i++) {
    const xi = x[i] as number;
    const yi = b0 * xi + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = xi;
    y2 = y1;
    y1 = yi;
    y[i] = yi;
  }
  return y;
}

/**
 * Channel weight per BS.1770 for channel `c` of `count`, in the usual WAV order: 1 for left, right and centre, 1.41
 * for the surround channels, 0 for the LFE (channel 4 of 5.1 and 7.1, which BS.1770 leaves out). Quad (4 channels)
 * is left, right and two surrounds; 5 channels is left, right, centre and two surrounds.
 */
export function channelWeight(c: number, count: number): number {
  if (count <= 3) return 1;
  if (count === 4) return c < 2 ? 1 : 1.41;
  if (count === 5) return c < 3 ? 1 : 1.41;
  return c < 3 ? 1 : c === 3 ? 0 : 1.41;
}

/** The K-weighted version of every channel. */
const kWeight = (channels: Float32Array[], fs: number) => channels.map((ch) => kWeighting(fs).reduce<Float64Array>((x, f) => filter(x, f), Float64Array.from(ch)));
const lufs = (power: number) => (power > 0 ? -0.691 + 10 * Math.log10(power) : -Infinity);

/** Weighted mean-square power of each block of `blockS` seconds, stepping `stepS` seconds. */
function blockPowers(weighted: Float64Array[], fs: number, blockS: number, stepS: number): number[] {
  const n = weighted[0]?.length ?? 0;
  const block = Math.round(blockS * fs);
  const step = Math.round(stepS * fs);
  if (n < block) return [];
  // Prefix sums of squares make every block O(1).
  const prefix = weighted.map((ch) => {
    const p = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) p[i + 1] = (p[i] as number) + (ch[i] as number) ** 2;
    return p;
  });
  const out: number[] = [];
  for (let start = 0; start + block <= n; start += step) {
    let sum = 0;
    prefix.forEach((p, c) => (sum += (channelWeight(c, prefix.length) * ((p[start + block] as number) - (p[start] as number))) / block));
    out.push(sum);
  }
  return out;
}

/** Integrated loudness (LUFS) of K-weighted channels, gated as BS.1770-4 says. */
export function integratedLoudness(channels: Float32Array[], fs: number): number {
  return gatedLoudness(blockPowers(kWeight(channels, fs), fs, 0.4, 0.1));
}

function gatedLoudness(powers: number[]): number {
  const absolute = powers.filter((p) => lufs(p) > -70);
  if (!absolute.length) return -Infinity;
  const relative = lufs(absolute.reduce((a, b) => a + b, 0) / absolute.length) - 10;
  const kept = absolute.filter((p) => lufs(p) > relative);
  if (!kept.length) return -Infinity;
  return lufs(kept.reduce((a, b) => a + b, 0) / kept.length);
}

/** Polyphase 4x interpolation filter: a Hann-windowed sinc, 16 taps per phase. */
function oversampler(): Float64Array[] {
  const factor = 4;
  const perPhase = 16;
  const taps = factor * perPhase;
  const h = new Float64Array(taps);
  const centre = (taps - 1) / 2;
  for (let i = 0; i < taps; i++) {
    const t = (i - centre) / factor;
    const sinc = t === 0 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t);
    const window = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / taps);
    h[i] = sinc * window;
  }
  return Array.from({ length: factor }, (_, phase) => {
    const p = new Float64Array(perPhase);
    for (let k = 0; k < perPhase; k++) p[k] = h[k * factor + phase] as number;
    // Each phase passes DC at unity gain.
    const sum = p.reduce((a, b) => a + b, 0);
    for (let k = 0; k < perPhase; k++) p[k] = (p[k] as number) / sum;
    return p;
  });
}

const PHASES = oversampler();

/** Highest absolute value of a channel oversampled 4x, as a linear value. */
export function truePeakLinear(x: Float32Array): number {
  let peak = 0;
  const per = PHASES[0]!.length;
  for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i] as number));
  for (let i = 0; i + per <= x.length; i++) {
    for (const phase of PHASES) {
      let acc = 0;
      for (let k = 0; k < per; k++) acc += (phase[k] as number) * (x[i + per - 1 - k] as number);
      if (Math.abs(acc) > peak) peak = Math.abs(acc);
    }
  }
  return peak;
}

export const toDb = (linear: number) => (linear > 0 ? 20 * Math.log10(linear) : -Infinity);

/** Every level measure at once. */
export function measureLoudness(channels: Float32Array[], fs: number): Loudness {
  const weighted = kWeight(channels, fs);
  const integrated = gatedLoudness(blockPowers(weighted, fs, 0.4, 0.1));
  const short = blockPowers(weighted, fs, 3, 0.1);
  const shortTermMax = short.length ? Math.max(...short.map(lufs)) : integrated;
  // Loudness range: short-term values above -70 LUFS and within 20 LU of their mean, 10th to 95th percentile.
  let range = 0;
  const abs = short.filter((p) => lufs(p) > -70);
  if (abs.length) {
    const rel = lufs(abs.reduce((a, b) => a + b, 0) / abs.length) - 20;
    const kept = abs.map(lufs).filter((l) => l > rel).sort((a, b) => a - b);
    if (kept.length) range = (kept[Math.round(0.95 * (kept.length - 1))] as number) - (kept[Math.round(0.1 * (kept.length - 1))] as number);
  }
  let samplePeak = 0;
  let truePeak = 0;
  let clipRuns = 0;
  let sum = 0;
  let count = 0;
  let first = Infinity;
  const floor = 10 ** (-60 / 20);
  for (const ch of channels) {
    let run = 0;
    for (let i = 0; i < ch.length; i++) {
      const v = Math.abs(ch[i] as number);
      sum += ch[i] as number;
      count++;
      if (v > samplePeak) samplePeak = v;
      if (v >= floor && i < first) first = i;
      if (v >= 0.999) run++;
      else {
        if (run >= 3) clipRuns++;
        run = 0;
      }
    }
    if (run >= 3) clipRuns++;
    truePeak = Math.max(truePeak, truePeakLinear(ch));
  }
  return {
    integrated,
    shortTermMax,
    range,
    samplePeak: toDb(samplePeak),
    truePeak: toDb(truePeak),
    clipRuns,
    dc: count ? sum / count : 0,
    leadingSilenceMs: Number.isFinite(first) ? (1000 * first) / fs : (1000 * (channels[0]?.length ?? 0)) / fs,
  };
}

/** RMS level in dBFS of a mono signal between two times in seconds. */
export function rmsDb(x: Float32Array, fs: number, fromS: number, toS: number): number {
  const a = Math.max(0, Math.floor(fromS * fs));
  const b = Math.min(x.length, Math.floor(toS * fs));
  if (b <= a) return -Infinity;
  let s = 0;
  for (let i = a; i < b; i++) s += (x[i] as number) ** 2;
  return toDb(Math.sqrt(s / (b - a)));
}

/** In-place radix-2 FFT on separate real and imaginary arrays (length a power of two). */
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j] as number, re[i] as number];
      [im[i], im[j]] = [im[j] as number, im[i] as number];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = (re[b] as number) * cr - (im[b] as number) * ci;
        const ti = (re[b] as number) * ci + (im[b] as number) * cr;
        re[b] = (re[a] as number) - tr;
        im[b] = (im[a] as number) - ti;
        re[a] = (re[a] as number) + tr;
        im[a] = (im[a] as number) + ti;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
}

export interface OnsetOptions {
  /** FFT size (default 1024). */
  window?: number;
  /** Hop in samples (default 256). */
  hop?: number;
  /** Frames below this RMS (dBFS) never start an onset (default -50). */
  floorDb?: number;
  /** Minimum time between two onsets, ms (default 40). */
  minGapMs?: number;
  /** How far over the local median the flux must rise (default 1.5x). */
  ratio?: number;
  /** Smallest flux that counts, per 1024 samples of window (default 20). */
  minFlux?: number;
  /** How much louder (dB RMS) the frame must be than the mean of the 60 ms before it (default 2). */
  minRiseDb?: number;
}

/**
 * Onset times in seconds by spectral flux: the summed rise of log-compressed magnitudes from one frame to the next,
 * picked where it is a local maximum above an adaptive threshold (local median times `ratio` plus a small share of
 * the loudest onset). The time is the start of the frame's attack, refined to the first sample of the frame that
 * reaches a third of its peak.
 */
export function onsets(x: Float32Array, fs: number, options: OnsetOptions = {}): number[] {
  const win = options.window ?? 1024;
  const hop = options.hop ?? 256;
  const floor = 10 ** ((options.floorDb ?? -50) / 20);
  const minGap = ((options.minGapMs ?? 40) / 1000) * fs;
  const ratio = options.ratio ?? 1.5;
  // A steady tone wobbles by a few units of flux from frame to frame; a real attack rises by hundreds.
  const minFlux = (options.minFlux ?? 20) * (win / 1024);
  const minRise = options.minRiseDb ?? 2;
  const back = Math.max(2, Math.round((0.06 * fs) / hop));
  const hann = new Float64Array(win);
  for (let i = 0; i < win; i++) hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / win);
  const frames = Math.max(0, Math.floor((x.length - win) / hop) + 1);
  const flux = new Float64Array(frames);
  const rms = new Float64Array(frames);
  let prev = new Float64Array(win / 2);
  const re = new Float64Array(win);
  const im = new Float64Array(win);
  for (let f = 0; f < frames; f++) {
    let s = 0;
    for (let i = 0; i < win; i++) {
      const v = x[f * hop + i] as number;
      s += v * v;
      re[i] = v * (hann[i] as number);
      im[i] = 0;
    }
    rms[f] = Math.sqrt(s / win);
    fft(re, im);
    const mag = new Float64Array(win / 2);
    let d = 0;
    for (let k = 0; k < win / 2; k++) {
      mag[k] = Math.log1p(100 * Math.hypot(re[k] as number, im[k] as number));
      const rise = (mag[k] as number) - (prev[k] as number);
      if (rise > 0) d += rise;
    }
    flux[f] = f === 0 ? 0 : d;
    prev = mag;
  }
  const sorted = [...flux].sort((a, b) => a - b);
  const top = sorted[Math.floor(0.995 * (sorted.length - 1))] ?? 0;
  const out: number[] = [];
  let last = -Infinity;
  const span = Math.max(2, Math.round((0.1 * fs) / hop));
  for (let f = 1; f + 1 < frames; f++) {
    const v = flux[f] as number;
    if (v <= (flux[f - 1] as number) || v < (flux[f + 1] as number)) continue;
    if ((rms[f + 1] as number) < floor && (rms[f] as number) < floor) continue;
    const local = Array.from(flux.subarray(Math.max(0, f - span), Math.min(frames, f + span + 1))).sort((a, b) => a - b);
    const median = local[Math.floor(local.length / 2)] as number;
    if (v < ratio * median + 0.05 * top || v < minFlux) continue;
    // A new sound makes the frames louder than the average of the 60 ms before them; the wobble of a loud steady
    // sound (a window catching part of a period) does not.
    const prior = Array.from(rms.subarray(Math.max(0, f - back), Math.max(0, f - 1)));
    const before = prior.length ? prior.reduce((a, b) => a + b, 0) / prior.length : 0;
    const now = Math.max(rms[f] as number, (rms[f + 1] ?? 0) as number, (rms[f + 2] ?? 0) as number);
    if (before > 0 && 20 * Math.log10(now / before) < minRise) continue;
    // The attack: the first sample in this window (or the hop before it) whose 1 ms envelope reaches a third of the
    // window's peak and doubles the level of the 20 ms before it.
    const from = Math.max(0, f * hop - hop);
    const to = Math.min(x.length, f * hop + win);
    const ms = Math.max(1, Math.round(fs / 1000));
    const env: number[] = [];
    for (let i = from; i < to; i += ms) {
      let m = 0;
      for (let j = i; j < Math.min(to, i + ms); j++) m = Math.max(m, Math.abs(x[j] as number));
      env.push(m);
    }
    const peak = Math.max(...env);
    let at = f * hop + win / 2;
    for (let i = 0; i < env.length; i++) {
      const before = env.slice(Math.max(0, i - 20), i);
      const base = before.length ? Math.max(...before) : 0;
      if ((env[i] as number) >= peak / 3 && (env[i] as number) >= 2 * base) {
        at = from + i * ms;
        break;
      }
    }
    if (at - last < minGap) continue;
    last = at;
    out.push(at / fs);
  }
  return out;
}
