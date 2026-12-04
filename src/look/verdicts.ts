import type { LookFrame } from "./metrics.js";
import type { Contrast, Lab, LumaStats } from "./palette.js";

/**
 * What godot_look says about a frame: verdicts per object and for the whole frame, a score from 0 to 100, and claims
 * (`expect`) checked against the measures. Pure functions over a LookReport, so they are tested without Godot.
 */

export type Severity = "error" | "warning" | "info";

export interface Verdict {
  severity: Severity;
  /** look/exposure, look/hidden, look/contrast, look/scale, look/floating, look/shadow, look/texel, look/palette, look/static. */
  rule: string;
  /** The object, by its path from the scene root; absent for the whole frame. */
  node?: string;
  message: string;
}

export interface EnvironmentFacts {
  present: boolean;
  background?: number;
  tonemap?: number;
  exposure?: number;
  white?: number;
  glow?: boolean;
  sdfgi?: boolean;
  ssao?: boolean;
  ssil?: boolean;
  fog?: boolean;
  volumetric_fog?: boolean;
  ambient_source?: number;
  ambient_energy?: number;
  adjustments?: boolean;
  brightness?: number;
}

export interface LightFacts {
  path: string;
  class: string;
  energy: number;
  shadow: boolean;
  visible: boolean;
  color: string;
}

export interface NodeLook {
  /** 1-based number on the annotated picture. */
  index: number;
  path: string;
  name: string;
  class: string;
  /** Percent of the frame this object's visible pixels fill. */
  visible: number;
  /** Percent of the frame the whole object would fill with nothing in front of it. */
  silhouette: number;
  /** Share (0..1) of the silhouette that something else covers. */
  hidden: number;
  /** What covers most of the hidden part: another object's path, "something else" or undefined. */
  hiddenBy?: string;
  /** The visible pixels' box on screen, x0 y0 x1 y1. */
  box?: [number, number, number, number];
  /** The silhouette touches the edge of the frame. */
  cut: boolean;
  luma?: LumaStats;
  contrast?: Contrast;
  lab?: Lab;
  /** OKLab distance (x100) to this object's colour in the baseline. */
  drift?: number;
  /** World height in metres, and what an archetype says it should be. */
  height?: number;
  scale?: { archetype: string; range: [number, number]; ratio: number };
  below?: { node: string; gap: number };
  /** Relative luma change in the band under the object when shadows are turned off; ~0 means no contact shadow. */
  shadowDelta?: number;
  castShadow?: boolean;
  /** Texture pixels per metre on the surface. */
  texel?: number;
}

export interface LookReport {
  scene: string;
  width: number;
  height: number;
  renderer: string;
  adapter?: string;
  mode: "3d" | "2d";
  frame: LookFrame;
  environment?: EnvironmentFacts;
  lights?: LightFacts[];
  nodes: NodeLook[];
  verdicts: Verdict[];
  score: number;
  /** Parts of the score, each 0..1. */
  parts: Record<string, number>;
  claims: ClaimResult[];
  /** The pictures: beauty, the ID map and the annotated frame. */
  files: { beauty: string; id?: string; annotated?: string };
  /** Where the palette baseline is, and whether it was written now. */
  baseline?: { file: string; written: boolean };
  notes: string[];
}

export interface ClaimResult {
  claim: string;
  ok: boolean;
  /** What was measured, or why the claim could not be read. */
  detail: string;
}

/** The weights of the score; they add up to 100. */
export const WEIGHTS = { visibility: 25, exposure: 20, contrast: 15, palette: 10, scale: 15, shadow: 10, texel: 5 } as const;

export const LIMITS = {
  /** Mean frame luma (0..255) under which the frame is dark, and the hard limit for an error. */
  dark: 45,
  veryDark: 25,
  bright: 215,
  /** Share of the frame clipped to black or white. */
  clippedDark: 0.5,
  clippedBright: 0.3,
  /** Michelson luma contrast and OKLab distance against the ring under which an object blends in. */
  contrast: 0.15,
  colorContrast: 12,
  /** Share of an object hidden for a warning. */
  hidden: 0.9,
  /** A gap in metres between an object's bottom and what is under it. */
  floating: 0.05,
  /** Relative luma change under an object without shadows: less is "no contact shadow". */
  contact: 0.02,
  drift: 12,
  /** How far off the archetype's height range: a warning at 2x, an error at 5x (a unit mistake). */
  scaleWarn: 2,
  scaleError: 5,
  /** Texel density: a warning when 4x off the scene median or the target. */
  texelFactor: 4,
  texelTarget: 512,
} as const;

const pct = (v: number) => `${Math.round(v * 10) / 10}%`;
const m = (v: number) => `${Math.round(v * 100) / 100} m`;

/** The verdicts on one frame and its objects. */
export function judge(r: Pick<LookReport, "frame" | "environment" | "lights" | "nodes" | "mode" | "renderer">): Verdict[] {
  const out: Verdict[] = [];
  const f = r.frame;
  if (f.meanLuma < LIMITS.dark || f.clipped.dark > LIMITS.clippedDark) {
    const env = r.environment;
    const why = env?.present === false ? "; the scene has no WorldEnvironment" : env?.exposure !== undefined && env.exposure < 0.6 ? `; tonemap exposure is ${env.exposure}` : "";
    out.push({ severity: f.meanLuma < LIMITS.veryDark ? "error" : "warning", rule: "look/exposure", message: `the frame is dark: mean luma ${Math.round(f.meanLuma)} of 255, ${pct(f.clipped.dark * 100)} crushed to black${why}` });
  }
  if (f.meanLuma > LIMITS.bright || f.clipped.bright > LIMITS.clippedBright) out.push({ severity: "warning", rule: "look/exposure", message: `the frame is washed out: mean luma ${Math.round(f.meanLuma)} of 255, ${pct(f.clipped.bright * 100)} clipped to white` });
  if (r.mode === "3d") {
    const suns = (r.lights ?? []).filter((l) => l.class === "DirectionalLight3D" && l.visible);
    if (!(r.lights ?? []).some((l) => l.visible)) out.push({ severity: "warning", rule: "look/static", message: "no light in the scene: everything is lit by the environment only" });
    else if (suns.length && !suns.some((l) => l.shadow)) out.push({ severity: "warning", rule: "look/static", node: suns[0]!.path, message: `the sun (${suns[0]!.path}) casts no shadows (shadow_enabled is off): objects will not look grounded` });
    if (r.renderer === "gl_compatibility" && (r.environment?.ssao || r.environment?.sdfgi || r.environment?.ssil)) out.push({ severity: "info", rule: "look/static", message: "SSAO, SSIL and SDFGI do not draw in the Compatibility renderer: their effect is not in this frame (renderer project shows them on a real GPU)" });
  }
  const texels = r.nodes.map((n) => n.texel).filter((t): t is number => t !== undefined && t > 0).sort((a, b) => a - b);
  const median = texels.length ? texels[Math.floor(texels.length / 2)]! : undefined;
  for (const n of r.nodes) {
    if (n.silhouette > 0 && n.hidden >= LIMITS.hidden) out.push({ severity: "warning", rule: "look/hidden", node: n.path, message: `${n.path} is ${Math.round(n.hidden * 100)}% hidden${n.hiddenBy ? ` behind ${n.hiddenBy}` : ""}` });
    if (n.contrast && n.visible >= 0.2 && n.visible <= 25 && n.contrast.luma < LIMITS.contrast && n.contrast.color < LIMITS.colorContrast)
      out.push({ severity: "warning", rule: "look/contrast", node: n.path, message: `${n.path} blends into its surroundings: luma contrast ${n.contrast.luma.toFixed(2)} (under ${LIMITS.contrast}), colour difference ${n.contrast.color.toFixed(1)}` });
    if (n.scale) {
      const off = n.scale.ratio >= 1 ? n.scale.ratio : 1 / n.scale.ratio;
      if (off >= LIMITS.scaleWarn)
        out.push({
          severity: off >= LIMITS.scaleError ? "error" : "warning",
          rule: "look/scale",
          node: n.path,
          message: `${n.path} is ${m(n.height ?? 0)} tall; a ${n.scale.archetype} is ${n.scale.range[0]}-${n.scale.range[1]} m (${off.toFixed(1)}x ${n.scale.ratio < 1 ? "too small" : "too big"}${off >= LIMITS.scaleError ? ", likely a unit mistake" : ""})`,
        });
    }
    if (n.below && n.below.gap > LIMITS.floating) out.push({ severity: "warning", rule: "look/floating", node: n.path, message: `${n.path} floats ${m(n.below.gap)} above ${n.below.node}` });
    else if (n.below && n.shadowDelta !== undefined && n.shadowDelta < LIMITS.contact && n.visible > 0)
      out.push({ severity: "warning", rule: "look/shadow", node: n.path, message: `${n.path} has no visible contact shadow on ${n.below.node} (the ground under it changes ${pct(n.shadowDelta * 100)} without shadows)${n.castShadow === false ? "; its cast_shadow is off" : ""}` });
    if (n.drift !== undefined && n.drift > LIMITS.drift) out.push({ severity: "warning", rule: "look/palette", node: n.path, message: `${n.path} changed colour against the baseline: OKLab distance ${n.drift.toFixed(1)} (over ${LIMITS.drift})` });
    if (n.texel !== undefined && n.texel > 0 && median !== undefined) {
      const target = texels.length >= 3 ? median : LIMITS.texelTarget;
      const off = n.texel >= target ? n.texel / target : target / n.texel;
      if (off >= LIMITS.texelFactor) out.push({ severity: "warning", rule: "look/texel", node: n.path, message: `${n.path} has ${Math.round(n.texel)} texture pixels per metre, ${off.toFixed(1)}x ${n.texel < target ? "blurrier" : "sharper"} than ${texels.length >= 3 ? "the scene's median" : "the target"} (${Math.round(target)})` });
    }
  }
  return out;
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const share = (items: boolean[]) => (items.length ? items.filter(Boolean).length / items.length : 1);

/** The parts of the score (each 0..1) and the score from 0 to 100. */
export function score(r: Pick<LookReport, "frame" | "nodes">, verdicts: Verdict[]): { score: number; parts: Record<keyof typeof WEIGHTS, number> } {
  const has = (rule: string, path: string) => verdicts.some((v) => v.rule === rule && v.node === path);
  const seen = r.nodes.filter((n) => n.silhouette > 0);
  const f = r.frame;
  const exposure = clamp01(Math.min((f.meanLuma - 20) / 50, (235 - f.meanLuma) / 45, 1)) * clamp01(1 - Math.max(0, f.clipped.dark - 0.3) - Math.max(0, f.clipped.bright - 0.15));
  const parts = {
    visibility: seen.length ? seen.reduce((s, n) => s + clamp01(1 - n.hidden), 0) / seen.length : 1,
    exposure,
    contrast: share(seen.filter((n) => n.contrast && n.visible <= 25).map((n) => !has("look/contrast", n.path))),
    palette: share(r.nodes.filter((n) => n.drift !== undefined).map((n) => !has("look/palette", n.path))),
    scale: share(r.nodes.filter((n) => n.scale).map((n) => !has("look/scale", n.path))),
    shadow: share(r.nodes.filter((n) => n.below).map((n) => !has("look/floating", n.path) && !has("look/shadow", n.path))) * (verdicts.some((v) => v.rule === "look/static" && v.severity === "warning") ? 0.5 : 1),
    texel: share(r.nodes.filter((n) => n.texel !== undefined).map((n) => !has("look/texel", n.path))),
  };
  const total = (Object.keys(WEIGHTS) as (keyof typeof WEIGHTS)[]).reduce((s, k) => s + WEIGHTS[k] * parts[k], 0);
  return { score: Math.round(total), parts };
}

const COMPARE = /^(>=|<=|==|!=|>|<)$/;

function compare(a: number, op: string, b: number): boolean {
  switch (op) {
    case ">=":
      return a >= b;
    case "<=":
      return a <= b;
    case ">":
      return a > b;
    case "<":
      return a < b;
    case "==":
      return Math.abs(a - b) < 1e-9;
    default:
      return Math.abs(a - b) >= 1e-9;
  }
}

/** The object a claim names: by path, by name, or by the end of its path. */
export function findNode(nodes: NodeLook[], name: string): NodeLook | undefined {
  return nodes.find((n) => n.path === name) ?? nodes.find((n) => n.name === name) ?? nodes.find((n) => n.path.endsWith(`/${name}`)) ?? nodes.find((n) => n.name.toLowerCase() === name.toLowerCase());
}

/**
 * Checks claims such as "score >= 70", "frame not dark", "Car visible >= 5%", "Car hidden <= 20%", "Car contrast >= 0.2",
 * "Car real size", "Crate not floating", "Crate grounded", "Gem on screen". A claim that cannot be read fails and says so.
 */
export function checkClaims(r: Pick<LookReport, "frame" | "nodes" | "score">, verdicts: Verdict[], claims: string[]): ClaimResult[] {
  return claims.map((claim) => {
    const text = claim.trim();
    const words = text.split(/\s+/);
    const fail = (detail: string): ClaimResult => ({ claim, ok: false, detail });
    const res = (ok: boolean, detail: string): ClaimResult => ({ claim, ok, detail });
    const num = (v: string | undefined) => (v === undefined ? NaN : Number(v.replace(/%$/, "")));
    if (words[0] === "score" && words.length === 3 && COMPARE.test(words[1]!)) {
      const want = num(words[2]);
      if (Number.isNaN(want)) return fail(`not a number: ${words[2]}`);
      return res(compare(r.score, words[1]!, want), `score ${r.score}`);
    }
    if (/^frame (not )?(dark|bright)$/.test(text)) {
      const dark = verdicts.some((v) => v.rule === "look/exposure" && !v.node && v.message.includes("dark"));
      const bright = verdicts.some((v) => v.rule === "look/exposure" && !v.node && v.message.includes("washed out"));
      const is = text.endsWith("dark") ? dark : bright;
      const not = text.includes(" not ");
      return res(not ? !is : is, `mean luma ${Math.round(r.frame.meanLuma)} of 255`);
    }
    // "<node> <measure> <op> <value>", the node name may have spaces: the measure word is found from the end.
    const measure = words.length >= 4 && COMPARE.test(words[words.length - 2]!) ? words[words.length - 3]! : undefined;
    if (measure && ["visible", "hidden", "contrast"].includes(measure)) {
      const name = words.slice(0, -3).join(" ");
      const node = findNode(r.nodes, name);
      if (!node) return fail(`no measured object ${name} (measured: ${r.nodes.map((n) => n.name).slice(0, 8).join(", ") || "none"})`);
      const want = num(words[words.length - 1]);
      if (Number.isNaN(want)) return fail(`not a number: ${words[words.length - 1]}`);
      const op = words[words.length - 2]!;
      if (measure === "visible") return res(compare(node.visible, op, want), `${node.path} fills ${pct(node.visible)} of the frame`);
      if (measure === "hidden") return res(compare(node.hidden * 100, op, want), `${node.path} is ${Math.round(node.hidden * 100)}% hidden`);
      if (!node.contrast) return fail(`${node.path} is not visible, so it has no contrast`);
      return res(compare(node.contrast.luma, op, want), `${node.path} luma contrast ${node.contrast.luma.toFixed(2)}`);
    }
    const tail = (suffix: string) => (text.endsWith(` ${suffix}`) ? findNode(r.nodes, text.slice(0, -suffix.length - 1)) : undefined);
    const named = (suffix: string) => text.slice(0, -suffix.length - 1);
    for (const suffix of ["real size", "not floating", "grounded", "on screen", "not visible", "has contact shadow"]) {
      if (!text.endsWith(` ${suffix}`)) continue;
      const node = tail(suffix);
      if (!node) return fail(`no measured object ${named(suffix)}`);
      switch (suffix) {
        case "real size":
          if (!node.scale) return fail(`${node.path}: no archetype matches its name, so its real size is unknown`);
          return res(!verdicts.some((v) => v.rule === "look/scale" && v.node === node.path), `${node.path} is ${m(node.height ?? 0)}; a ${node.scale.archetype} is ${node.scale.range[0]}-${node.scale.range[1]} m`);
        case "not floating":
        case "grounded":
          if (!node.below) return fail(`${node.path}: nothing under it was found`);
          return res(node.below.gap <= LIMITS.floating, `${node.path} is ${m(node.below.gap)} above ${node.below.node}`);
        case "on screen":
          return res(node.visible > 0, `${node.path} fills ${pct(node.visible)} of the frame`);
        case "not visible":
          return res(node.visible === 0, `${node.path} fills ${pct(node.visible)} of the frame`);
        default:
          if (node.shadowDelta === undefined) return fail(`${node.path}: no shadow measure (no light casts shadows, or nothing is under it)`);
          return res(node.shadowDelta >= LIMITS.contact, `the ground under ${node.path} changes ${pct(node.shadowDelta * 100)} without shadows`);
      }
    }
    return fail(`cannot read this claim; write e.g. "score >= 70", "frame not dark", "Car visible >= 5%", "Car hidden <= 20%", "Car contrast >= 0.2", "Car real size", "Crate not floating", "Gem on screen"`);
  });
}
