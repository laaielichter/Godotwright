import type { RgbaImage } from "../screenshot/png.js";

/**
 * Draws numbered boxes on a frame: one per measured object, in the colour of its worst verdict (red error, orange
 * warning, green fine), with its number in the top left corner. The numbers are those of the godot_look text.
 */

/** 3x5 digits, one row per string, "1" where the pixel is set. */
const DIGITS: Record<string, string[]> = {
  "0": ["111", "101", "101", "101", "111"],
  "1": ["010", "110", "010", "010", "111"],
  "2": ["111", "001", "111", "100", "111"],
  "3": ["111", "001", "111", "001", "111"],
  "4": ["101", "101", "111", "001", "001"],
  "5": ["111", "100", "111", "001", "111"],
  "6": ["111", "100", "111", "101", "111"],
  "7": ["111", "001", "010", "010", "010"],
  "8": ["111", "101", "111", "101", "111"],
  "9": ["111", "101", "111", "001", "111"],
};

export const MARK_COLORS = { error: [230, 40, 40], warning: [245, 160, 20], ok: [40, 200, 80] } as const;

export interface Mark {
  label: string;
  box: [number, number, number, number];
  color: readonly [number, number, number];
}

function put(img: RgbaImage, x: number, y: number, c: readonly [number, number, number]): void {
  if (x < 0 || y < 0 || x >= img.width || y >= img.height) return;
  const i = (y * img.width + x) * 4;
  img.rgba[i] = c[0];
  img.rgba[i + 1] = c[1];
  img.rgba[i + 2] = c[2];
  img.rgba[i + 3] = 255;
}

/** A copy of the frame with the marks drawn on it. */
export function annotate(frame: RgbaImage, marks: Mark[], thickness = 2): RgbaImage {
  const img: RgbaImage = { width: frame.width, height: frame.height, rgba: new Uint8Array(frame.rgba) };
  for (const mark of marks) {
    const [x0, y0, x1, y1] = mark.box;
    for (let t = 0; t < thickness; t++) {
      for (let x = x0; x <= x1; x++) {
        put(img, x, y0 + t, mark.color);
        put(img, x, y1 - t, mark.color);
      }
      for (let y = y0; y <= y1; y++) {
        put(img, x0 + t, y, mark.color);
        put(img, x1 - t, y, mark.color);
      }
    }
    // The number on a filled tag, 2x scaled digits.
    const scale = 2;
    const w = mark.label.length * 4 * scale + scale;
    const h = 5 * scale + 2 * scale;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) put(img, x0 + x, y0 + y, mark.color);
    [...mark.label].forEach((ch, k) => {
      const rows = DIGITS[ch];
      if (!rows) return;
      rows.forEach((row, ry) => {
        [...row].forEach((bit, rx) => {
          if (bit !== "1") return;
          for (let sy = 0; sy < scale; sy++) for (let sx = 0; sx < scale; sx++) put(img, x0 + scale + k * 4 * scale + rx * scale + sx, y0 + scale + ry * scale + sy, [255, 255, 255]);
        });
      });
    });
  }
  return img;
}
