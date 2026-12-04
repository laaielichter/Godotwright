import { describe, expect, it } from "vitest";
import { compareLook, deltaE, edgeDensity, lookFrame, oklab, palette, paletteDistance, ssim } from "../src/look/metrics.js";
import { decodePng, encodePng, type RgbaImage } from "../src/screenshot/png.js";

function image(w: number, h: number, paint: (x: number, y: number) => [number, number, number]): RgbaImage {
  const rgb = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) rgb.set(paint(x, y), (y * w + x) * 3);
  // Through the real PNG writer and reader, as the bench reads Godot's frames.
  return decodePng(encodePng(w, h, rgb, 3));
}

const scene = (shift = 0) =>
  image(320, 180, (x, y) => {
    if (y > 120) return [60 + shift, 140, 50];
    if (x > 100 && x < 160 && y > 60) return [180, 90 + shift, 60];
    return [110, 160, 230 - shift];
  });

describe("look metrics", () => {
  it("gives SSIM 1 and palette distance 0 for an identical frame", () => {
    const a = scene();
    expect(ssim(a, a)).toBeCloseTo(1, 6);
    const c = compareLook(a, scene());
    expect(c.palette).toBeCloseTo(0, 6);
    expect(c.luma).toBeCloseTo(0, 6);
  });

  it("gives a known palette distance for a shifted flat colour", () => {
    const a = image(64, 64, () => [200, 40, 40]);
    const b = image(64, 64, () => [40, 40, 200]);
    const expected = deltaE(oklab(200, 40, 40), oklab(40, 40, 200));
    expect(paletteDistance(palette(a), palette(b))).toBeCloseTo(expected, 3);
    expect(paletteDistance(palette(a), palette(a))).toBeCloseTo(0, 6);
    expect(expected).toBeGreaterThan(30);
  });

  it("drops SSIM for a darker frame and for a different structure", () => {
    const a = scene();
    const dark = image(320, 180, (x, y) => {
      const o = (y * 320 + x) * 4;
      return [a.rgba[o]! * 0.3, a.rgba[o + 1]! * 0.3, a.rgba[o + 2]! * 0.3];
    });
    expect(ssim(a, dark)).toBeLessThan(0.6);
    const stripes = image(320, 180, (x) => (x % 20 < 10 ? [0, 0, 0] : [255, 255, 255]));
    expect(ssim(a, stripes)).toBeLessThan(0.3);
    expect(ssim(scene(), scene(20))).toBeGreaterThan(0.8);
  });

  it("measures luma, contrast, saturation and edges", () => {
    const grey = image(160, 90, () => [128, 128, 128]);
    const f = lookFrame(grey);
    expect(f.meanLuma).toBeCloseTo(128, 0);
    expect(f.contrast).toBeCloseTo(0, 3);
    expect(f.saturation).toBe(0);
    expect(f.edgeDensity).toBe(0);
    expect(f.histogram.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6);
    const red = lookFrame(image(160, 90, () => [255, 0, 0]));
    expect(red.saturation).toBeCloseTo(1, 6);
    const half = image(160, 90, (x) => (x < 80 ? [0, 0, 0] : [255, 255, 255]));
    expect(lookFrame(half).contrast).toBeCloseTo(127.5, 0);
    expect(edgeDensity(half)).toBeGreaterThan(0.005);
    expect(lookFrame(half).clipped.dark).toBeCloseTo(0.5, 2);
  });

  it("is deterministic", () => {
    expect(palette(scene())).toEqual(palette(scene()));
  });
});
