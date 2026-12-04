/** Level layouts of "Courier": one character per 16 px cell (see scripts/level/level.gd). */

export class Canvas {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.rows = Array.from({ length: height }, () => Array(width).fill("."));
  }
  put(x, y, c) {
    if (x >= 0 && y >= 0 && x < this.width && y < this.height) this.rows[y][x] = c;
    return this;
  }
  fill(x0, y0, x1, y1, c) {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) this.put(x, y, c);
    return this;
  }
  text() {
    return this.rows.map((r) => r.join("")).join("\n");
  }
}

/** Level 1, "First round": a tutorial. Steps, small gaps, one-way planks, a few robots and a moving platform. */
export function level1() {
  const c = new Canvas(120, 20);
  c.fill(0, 17, 119, 19, "#");
  c.fill(18, 17, 20, 19, "."); // first gap
  c.fill(30, 16, 33, 16, "#").fill(34, 15, 37, 16, "#"); // steps
  c.fill(44, 17, 46, 19, ".");
  c.fill(50, 13, 54, 13, "=");
  c.fill(58, 11, 61, 11, "=");
  c.put(59, 10, "S"); // secret on the high plank
  c.fill(66, 17, 75, 19, "."); // a wide gap: the moving platform carries you over
  c.fill(65, 14, 76, 14, "M");
  c.fill(84, 16, 86, 16, "^");
  c.fill(84, 17, 86, 17, "#");
  c.put(2, 16, "P");
  c.put(25, 16, "C").put(80, 16, "C");
  for (let x = 8; x < 16; x += 2) c.put(x, 15, "o");
  for (let x = 51; x < 54; x++) c.put(x, 12, "o");
  c.put(40, 16, "E").put(95, 16, "E").put(100, 16, "E");
  c.put(104, 13, "h");
  c.fill(108, 15, 111, 16, "X");
  c.put(116, 16, "G");
  return c.text();
}

/**
 * Level 2, "The sorting hall": long, with a swarm of robots and a ceiling full of stamp coins (2000 of them).
 * Near the start is a narrow pit with a spring at the bottom.
 */
export function level2() {
  const c = new Canvas(260, 27);
  c.fill(0, 20, 259, 26, "#");
  // The pit: three cells wide, five deep, a spring on its floor.
  c.fill(40, 20, 42, 24, ".");
  c.put(41, 24, "B");
  // Some terrain on the way.
  c.fill(55, 20, 57, 26, ".");
  c.fill(70, 18, 74, 19, "#");
  c.fill(80, 16, 84, 16, "=");
  c.put(82, 15, "S");
  c.fill(120, 20, 122, 26, ".");
  c.fill(160, 19, 164, 19, "X");
  c.fill(200, 20, 202, 26, ".");
  c.fill(198, 17, 204, 17, "M");
  c.put(3, 19, "P");
  c.put(60, 19, "C").put(150, 19, "C").put(230, 19, "C");
  c.put(257, 19, "G");
  // 2000 coins in the rafters, out of reach: rows 1..8, columns 5..254.
  for (let y = 1; y <= 8; y++) for (let x = 5; x <= 254; x++) c.put(x, y, "o");
  // 150 robots on the long floor from column 76 on (skipping the gaps, the block and the checkpoints).
  let placed = 0;
  for (let x = 76; placed < 150 && x < 255; x++) {
    if ((x >= 119 && x <= 123) || (x >= 149 && x <= 151) || (x >= 158 && x <= 166) || (x >= 197 && x <= 205) || (x >= 229 && x <= 231)) continue;
    c.put(x, 19, "E");
    placed++;
  }
  return c.text();
}

/** Level 3: not built yet. A placeholder floor with a sign. */
export function level3() {
  const c = new Canvas(40, 14);
  c.fill(0, 11, 39, 13, "#");
  c.put(2, 10, "P");
  return c.text();
}
