/**
 * The town square's reference look (aaa_look's solution) and a plausible wrong answer (only the exposure raised).
 * tasks/aaa_look/{solution,naive}/scenes/hub3d/hub3d.tscn are written from these; a test keeps them in step.
 */
import { BASE_LOOK } from "./hub.mjs";

export const SOLUTION_LOOK = {
  background: { mode: 2 },
  sky: { top: [0.3, 0.52, 0.86], horizon: [0.8, 0.78, 0.72], groundBottom: [0.26, 0.24, 0.22], groundHorizon: [0.72, 0.68, 0.62] },
  ambient: { source: 3, energy: 1.0 },
  tonemap: { mode: 3, exposure: 0.8, white: 6.0 },
  glow: { intensity: 0.5, bloom: 0.02 },
  fog: { color: [0.75, 0.8, 0.88], density: 0.004, skyAffect: 0.3 },
  adjust: { brightness: 1.0, contrast: 1.1, saturation: 1.25 },
  sun: { color: [1.0, 0.9, 0.76], energy: 1.5, rotation: [-0.85, -0.55, 0], shadows: true },
};

export const NAIVE_LOOK = {
  ...BASE_LOOK,
  background: { mode: 1, color: [0.45, 0.5, 0.6] },
  ambient: { ...BASE_LOOK.ambient, energy: 1.6 },
  tonemap: { ...BASE_LOOK.tonemap, exposure: 1.6 },
  sun: { ...BASE_LOOK.sun, energy: 1.6 },
};
