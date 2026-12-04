import type { RgbaImage } from "../screenshot/png.js";
import { deltaE, oklab } from "./metrics.js";

/**
 * Pixel measures of one object in a frame, given its mask (the pixels it owns in the ID pass): luma statistics, its
 * mean colour in OKLab, and its contrast against a ring of pixels around it. Pure TypeScript; godot_look uses them.
 */

export type Lab = [number, number, number];

/** Rec. 709 luma of an sRGB pixel, 0..255. */
export const luma = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

export interface LumaStats {
  mean: number;
  p5: number;
  p95: number;
  /** Share of the pixels at luma <= 8 or >= 247. */
  clipped: number;
  count: number;
}

/** Luma statistics of the pixels where `mask` is set (any non-zero byte), or undefined when there are none. */
export function lumaStats(img: RgbaImage, mask: Uint8Array): LumaStats | undefined {
  const hist = new Float64Array(256);
  let count = 0;
  let sum = 0;
  let clipped = 0;
  const px = img.rgba;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const y = luma(px[i * 4]!, px[i * 4 + 1]!, px[i * 4 + 2]!);
    hist[Math.min(255, Math.round(y))]! += 1;
    sum += y;
    count++;
    if (y <= 8 || y >= 247) clipped++;
  }
  if (!count) return undefined;
  const at = (q: number) => {
    let seen = 0;
    for (let v = 0; v < 256; v++) {
      seen += hist[v]!;
      if (seen >= q * count) return v;
    }
    return 255;
  };
  return { mean: sum / count, p5: at(0.05), p95: at(0.95), clipped: clipped / count, count };
}

/** The mean colour of the masked pixels in OKLab (averaged in OKLab, so a dark and a light half do not make grey). */
export function meanLab(img: RgbaImage, mask: Uint8Array): Lab | undefined {
  let n = 0;
  const s = [0, 0, 0];
  const px = img.rgba;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const lab = oklab(px[i * 4]!, px[i * 4 + 1]!, px[i * 4 + 2]!);
    s[0]! += lab[0];
    s[1]! += lab[1];
    s[2]! += lab[2];
    n++;
  }
  return n ? [s[0]! / n, s[1]! / n, s[2]! / n] : undefined;
}

/** The pixels within `radius` of the mask (a square around each pixel) that are not in it. */
export function ring(mask: Uint8Array, width: number, height: number, radius = 6): Uint8Array {
  // Separable dilation: rows, then columns, with running counts.
  const rows = new Uint8Array(mask.length);
  for (let y = 0; y < height; y++) {
    let run = 0;
    const base = y * width;
    for (let x = -radius; x < width + radius; x++) {
      const add = x + radius;
      if (add < width && mask[base + add]) run++;
      const drop = x - radius - 1;
      if (drop >= 0 && drop < width && mask[base + drop]) run--;
      if (x >= 0 && x < width && run > 0) rows[base + x] = 1;
    }
  }
  const out = new Uint8Array(mask.length);
  for (let x = 0; x < width; x++) {
    let run = 0;
    for (let y = -radius; y < height + radius; y++) {
      const add = y + radius;
      if (add < height && rows[add * width + x]) run++;
      const drop = y - radius - 1;
      if (drop >= 0 && drop < height && rows[drop * width + x]) run--;
      if (y >= 0 && y < height && run > 0 && !mask[y * width + x]) out[y * width + x] = 1;
    }
  }
  return out;
}

export interface Contrast {
  /** Michelson contrast of the mean luma of the object and of the ring around it, 0..1. */
  luma: number;
  /** OKLab distance (x100) between the mean colours of the object and the ring. */
  color: number;
}

/** How much an object stands out from what is right around it on screen. */
export function contrastAgainstRing(img: RgbaImage, mask: Uint8Array, radius = 6): Contrast | undefined {
  const around = ring(mask, img.width, img.height, radius);
  const inside = lumaStats(img, mask);
  const outside = lumaStats(img, around);
  const a = meanLab(img, mask);
  const b = meanLab(img, around);
  if (!inside || !outside || !a || !b) return undefined;
  const sum = inside.mean + outside.mean;
  return { luma: sum > 0 ? Math.abs(inside.mean - outside.mean) / sum : 0, color: deltaE(a, b) };
}
