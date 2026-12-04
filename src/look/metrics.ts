import type { RgbaImage } from "../screenshot/png.js";

/**
 * How a frame looks, in numbers: luma histogram, mean luma, contrast (luma standard deviation), mean saturation,
 * edge density, a 6-colour OKLab palette, and SSIM between two frames on a 160x90 grey version. Pure TypeScript on
 * decoded PNGs (screenshot/png.ts). The bench grades a render against a reference with these; godot_look builds on
 * them.
 */

export interface PaletteColor {
  /** OKLab L, a, b (L 0..1). */
  lab: [number, number, number];
  /** sRGB 0..255. */
  rgb: [number, number, number];
  /** Share of the frame, 0..1. */
  share: number;
}

export interface LookFrame {
  width: number;
  height: number;
  /** Mean luma, 0..255 (Rec. 709 weights on sRGB values). */
  meanLuma: number;
  /** Standard deviation of luma, 0..255. */
  contrast: number;
  /** Mean HSV saturation, 0..1. */
  saturation: number;
  /** Share of pixels on an edge (Sobel magnitude over 48 on the 160x90 grey frame), 0..1. */
  edgeDensity: number;
  /** Luma histogram, `bins` buckets that sum to 1. */
  histogram: number[];
  /** Share of pixels at luma <= 8 and >= 247. */
  clipped: { dark: number; bright: number };
  palette: PaletteColor[];
}

export interface LookComparison {
  ssim: number;
  /** Mean OKLab distance (x100, like delta E) between the two palettes, both ways. */
  palette: number;
  /** Differences, actual minus reference. */
  luma: number;
  contrast: number;
  saturation: number;
  edges: number;
  actual: LookFrame;
  reference: LookFrame;
}

const lumaOf = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** Area-average resize to `w` x `h`, as RGB floats 0..255. */
export function resizeRgb(img: RgbaImage, w: number, h: number): Float64Array {
  const out = new Float64Array(w * h * 3);
  const sx = img.width / w;
  const sy = img.height / h;
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * sy);
    const y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * sx);
      const x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx));
      let r = 0, g = 0, b = 0, n = 0;
      for (let yy = y0; yy < y1 && yy < img.height; yy++) {
        for (let xx = x0; xx < x1 && xx < img.width; xx++) {
          const o = (yy * img.width + xx) * 4;
          r += img.rgba[o] as number;
          g += img.rgba[o + 1] as number;
          b += img.rgba[o + 2] as number;
          n++;
        }
      }
      const o = (y * w + x) * 3;
      out[o] = n ? r / n : 0;
      out[o + 1] = n ? g / n : 0;
      out[o + 2] = n ? b / n : 0;
    }
  }
  return out;
}

/** Grey (luma) version at `w` x `h`. */
export function grey(img: RgbaImage, w = 160, h = 90): Float64Array {
  const rgb = resizeRgb(img, w, h);
  const out = new Float64Array(w * h);
  for (let i = 0; i < w * h; i++) out[i] = lumaOf(rgb[i * 3] as number, rgb[i * 3 + 1] as number, rgb[i * 3 + 2] as number);
  return out;
}

const srgbToLinear = (c: number) => {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};

/** sRGB (0..255) to OKLab. */
export function oklab(r: number, g: number, b: number): [number, number, number] {
  const lr = srgbToLinear(r), lg = srgbToLinear(g), lb = srgbToLinear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

/** OKLab distance times 100 (roughly a delta E: 1 is a just visible step, 10 is clearly another colour). */
export const deltaE = (a: [number, number, number], b: [number, number, number]) => 100 * Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/**
 * The `k` main colours by k-means in OKLab on an 80x45 version of the frame. The start is deterministic (colours at
 * evenly spaced lightness ranks), so the same frame always gives the same palette. Sorted by share, biggest first.
 */
export function palette(img: RgbaImage, k = 6): PaletteColor[] {
  const w = 80, h = 45;
  const rgb = resizeRgb(img, w, h);
  const n = w * h;
  const pts: [number, number, number][] = [];
  const cols: [number, number, number][] = [];
  for (let i = 0; i < n; i++) {
    const c: [number, number, number] = [rgb[i * 3] as number, rgb[i * 3 + 1] as number, rgb[i * 3 + 2] as number];
    cols.push(c);
    pts.push(oklab(...c));
  }
  const order = pts.map((p, i) => [p[0], i] as const).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let centres = Array.from({ length: k }, (_, j) => [...pts[order[Math.min(n - 1, Math.floor(((j + 0.5) * n) / k))]![1]]!] as [number, number, number]);
  const assign = new Int32Array(n);
  for (let iter = 0; iter < 15; iter++) {
    for (let i = 0; i < n; i++) {
      let best = 0, bestD = Infinity;
      for (let j = 0; j < k; j++) {
        const d = deltaE(pts[i]!, centres[j]!);
        if (d < bestD) {
          bestD = d;
          best = j;
        }
      }
      assign[i] = best;
    }
    const sums = Array.from({ length: k }, () => [0, 0, 0, 0]);
    for (let i = 0; i < n; i++) {
      const s = sums[assign[i] as number]!;
      s[0]! += pts[i]![0];
      s[1]! += pts[i]![1];
      s[2]! += pts[i]![2];
      s[3]! += 1;
    }
    centres = centres.map((c, j) => {
      const s = sums[j]!;
      return s[3] ? [s[0]! / s[3], s[1]! / s[3], s[2]! / s[3]] : c;
    });
  }
  const out: PaletteColor[] = [];
  for (let j = 0; j < k; j++) {
    let count = 0;
    const sum = [0, 0, 0];
    for (let i = 0; i < n; i++) {
      if (assign[i] !== j) continue;
      count++;
      for (let c = 0; c < 3; c++) sum[c]! += cols[i]![c]!;
    }
    if (!count) continue;
    out.push({ lab: centres[j]!, rgb: sum.map((v) => Math.round(v / count)) as [number, number, number], share: count / n });
  }
  return out.sort((a, b) => b.share - a.share || a.lab[0] - b.lab[0]);
}

/** Mean distance from each colour of one palette to the nearest of the other (weighted by share), both ways. */
export function paletteDistance(a: PaletteColor[], b: PaletteColor[]): number {
  const oneWay = (p: PaletteColor[], q: PaletteColor[]) => {
    const total = p.reduce((s, c) => s + c.share, 0) || 1;
    return p.reduce((s, c) => s + c.share * Math.min(...q.map((d) => deltaE(c.lab, d.lab))), 0) / total;
  };
  if (!a.length || !b.length) return 100;
  return (oneWay(a, b) + oneWay(b, a)) / 2;
}

/** Mean SSIM over 8x8 windows (stride 4) of the 160x90 grey versions of two frames: 1 for identical frames. */
export function ssim(a: RgbaImage, b: RgbaImage, w = 160, h = 90): number {
  const x = grey(a, w, h);
  const y = grey(b, w, h);
  const C1 = (0.01 * 255) ** 2;
  const C2 = (0.03 * 255) ** 2;
  const size = 8;
  let total = 0;
  let count = 0;
  for (let wy = 0; wy + size <= h; wy += 4) {
    for (let wx = 0; wx + size <= w; wx += 4) {
      let mx = 0, my = 0;
      for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
        const o = (wy + j) * w + wx + i;
        mx += x[o] as number;
        my += y[o] as number;
      }
      const nn = size * size;
      mx /= nn;
      my /= nn;
      let vx = 0, vy = 0, cov = 0;
      for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
        const o = (wy + j) * w + wx + i;
        const dx = (x[o] as number) - mx, dy = (y[o] as number) - my;
        vx += dx * dx;
        vy += dy * dy;
        cov += dx * dy;
      }
      vx /= nn - 1;
      vy /= nn - 1;
      cov /= nn - 1;
      total += ((2 * mx * my + C1) * (2 * cov + C2)) / ((mx * mx + my * my + C1) * (vx + vy + C2));
      count++;
    }
  }
  return count ? total / count : 1;
}

/** Share of pixels whose Sobel gradient on the 160x90 grey frame is over `threshold`. */
export function edgeDensity(img: RgbaImage, threshold = 48): number {
  const w = 160, h = 90;
  const g = grey(img, w, h);
  let edges = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const p = (dx: number, dy: number) => g[(y + dy) * w + x + dx] as number;
      const gx = -p(-1, -1) - 2 * p(-1, 0) - p(-1, 1) + p(1, -1) + 2 * p(1, 0) + p(1, 1);
      const gy = -p(-1, -1) - 2 * p(0, -1) - p(1, -1) + p(-1, 1) + 2 * p(0, 1) + p(1, 1);
      if (Math.hypot(gx, gy) > threshold) edges++;
    }
  }
  return edges / ((w - 2) * (h - 2));
}

/** Every measure of one frame. */
export function lookFrame(img: RgbaImage, bins = 16): LookFrame {
  const n = img.width * img.height;
  const histogram = new Array<number>(bins).fill(0);
  let sum = 0, sum2 = 0, sat = 0, dark = 0, bright = 0;
  for (let p = 0; p < n; p++) {
    const o = p * 4;
    const r = img.rgba[o] as number, g = img.rgba[o + 1] as number, b = img.rgba[o + 2] as number;
    const l = lumaOf(r, g, b);
    sum += l;
    sum2 += l * l;
    histogram[Math.min(bins - 1, Math.floor((l / 256) * bins))]! += 1;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    sat += mx > 0 ? (mx - mn) / mx : 0;
    if (l <= 8) dark++;
    if (l >= 247) bright++;
  }
  const mean = n ? sum / n : 0;
  return {
    width: img.width,
    height: img.height,
    meanLuma: mean,
    contrast: n ? Math.sqrt(Math.max(0, sum2 / n - mean * mean)) : 0,
    saturation: n ? sat / n : 0,
    edgeDensity: edgeDensity(img),
    histogram: histogram.map((v) => (n ? v / n : 0)),
    clipped: { dark: n ? dark / n : 0, bright: n ? bright / n : 0 },
    palette: palette(img),
  };
}

/** Compares a frame with a reference frame on every look measure. */
export function compareLook(actual: RgbaImage, reference: RgbaImage): LookComparison {
  const a = lookFrame(actual);
  const r = lookFrame(reference);
  return {
    ssim: ssim(actual, reference),
    palette: paletteDistance(a.palette, r.palette),
    luma: a.meanLuma - r.meanLuma,
    contrast: a.contrast - r.contrast,
    saturation: a.saturation - r.saturation,
    edges: a.edgeDensity - r.edgeDensity,
    actual: a,
    reference: r,
  };
}
