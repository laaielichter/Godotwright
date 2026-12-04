/**
 * Files of the reference solutions and plausible wrong answers that are generated rather than hand-written: the town
 * square's looks (aaa_look), level 3 (aaa_level), level 2 with half its coins cut (aaa_perf's naive answer) and the
 * spring (aaa_softlock).
 * `node bench/aaa/write-variants.mjs` writes them into the task folders; test/aaa-bench.test.ts keeps them in step.
 */
import { hub3dScene } from "./hub.mjs";
import { Canvas, level2 } from "./levels.mjs";
import { NAIVE_LOOK, SOLUTION_LOOK } from "./looks.mjs";
import { levelScene, scenes } from "./scenes.mjs";
import { scripts } from "./scripts.mjs";

/** Level 3, "The rooftops", built to the design doc: 170 tiles, 3 checkpoints, a moving platform, a secret. */
export function level3Solution({ wideGap = false, highSecret = false } = {}) {
  const c = new Canvas(170, 20);
  c.fill(0, 17, 169, 19, "#");
  c.put(2, 16, "P");
  // Warm-up: two small gaps.
  c.fill(14, 17, 16, 19, ".").fill(22, 17, 24, 19, ".");
  for (let x = 6; x < 12; x += 2) c.put(x, 15, "o");
  c.put(30, 16, "C");
  // Up the steps onto a rooftop, planks above it, and the secret letter on the highest plank (off the main path).
  c.fill(36, 16, 39, 16, "#").fill(40, 14, 60, 16, "#");
  c.fill(48, 11, 51, 11, "=");
  if (highSecret) c.fill(55, 3, 57, 3, "=").put(56, 2, "S");
  else c.fill(55, 8, 57, 8, "=").put(56, 7, "S");
  c.put(58, 13, "E");
  // A wide gap: the moving platform carries the courier over.
  c.fill(70, 17, 81, 19, ".");
  c.fill(69, 14, 82, 14, "M");
  c.put(90, 16, "C");
  // Spikes to jump, a wall to climb.
  c.fill(100, 16, 102, 16, "^");
  c.put(95, 16, "E");
  c.fill(110, 14, 111, 16, "X");
  for (let x = 113; x < 118; x++) c.put(x, 15, "o");
  c.put(120, 16, "C");
  c.fill(130, 17, 132, 19, ".");
  c.put(140, 16, "E");
  if (wideGap) c.fill(140, 17, 148, 19, ".");
  // The post office roof at the end.
  c.fill(150, 15, 169, 16, "#");
  c.put(160, 14, "h");
  c.put(166, 14, "G");
  return c.text();
}

export function variantFiles() {
  const naiveLevel2 = level2()
    .split("\n")
    .map((r, y) => (y >= 5 && y <= 8 ? r.replace(/o/g, ".") : r))
    .join("\n");
  const spring = scenes()["scenes/entities/spring.tscn"];
  const springScript = scripts["scripts/level/spring.gd"];
  if (!spring.includes("collision_layer = 0\ncollision_mask = 1") || !springScript.includes("bounce: float = 520.0")) throw new Error("variants.mjs: the spring changed; update the aaa_softlock variants");
  return {
    // The sensor looks at the courier's layer (2): the spring works again.
    "aaa_softlock/solution/scenes/entities/spring.tscn": spring.replace("collision_layer = 0\ncollision_mask = 1", "collision_layer = 0\ncollision_mask = 2"),
    // A stronger spring that still never sees the courier.
    "aaa_softlock/naive/scripts/level/spring.gd": springScript.replace("bounce: float = 520.0", "bounce: float = 900.0"),
    "aaa_look/solution/scenes/hub3d/hub3d.tscn": hub3dScene(SOLUTION_LOOK),
    "aaa_look/naive/scenes/hub3d/hub3d.tscn": hub3dScene(NAIVE_LOOK),
    "aaa_level/solution/scenes/levels/level_3.tscn": levelScene("Level3", 3, level3Solution()),
    "aaa_level/naive/scenes/levels/level_3.tscn": levelScene("Level3", 3, level3Solution({ wideGap: true, highSecret: true })),
    "aaa_perf/naive/scenes/levels/level_2.tscn": levelScene("Level2", 2, naiveLevel2),
  };
}
