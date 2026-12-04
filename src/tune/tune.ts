import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { liveCall } from "../live/client.js";
import { lookFrame } from "../look/metrics.js";
import { editResource, formatResourcePlan, type ResourcePlan } from "../resource/edit.js";
import { editScene, formatScenePlan, type ScenePlan } from "../scene/edit.js";
import { projectRootOf } from "../scan/scan.js";
import { diffImages } from "../screenshot/diff.js";
import { decodePng } from "../screenshot/png.js";
import { gameRequest, readSession } from "../session/session.js";
import { planSave, type SavePlan, type Tweak } from "./save.js";

/**
 * godot_tune: try a value in the running game (a godot_session, or the game run with F5 through the live link), see
 * what it changes, and save the values you keep into the scene or resource they come from. Nothing is written until a
 * save with write: true; each write is journaled (godot_undo).
 */

export class TuneError extends Error {}

export type TuneTarget = "session" | "live";
export type TuneOp = "set" | "list" | "reset" | "save";

export interface TuneOptions {
  target?: TuneTarget;
  op: TuneOp;
  /** A node path from the scene root, or camera, environment, sun. */
  node?: string;
  /** The property, e.g. light_energy, environment:tonemap_exposure, surface_material_override/0:albedo_color. */
  prop?: string;
  /** set: the value: a number, true/false, "#rrggbb", [x, y, z], or Godot text such as Vector3(0, 1, 0). */
  value?: unknown;
  /** save: write (default false: show the changes only). */
  write?: boolean;
  instance?: number;
  timeoutMs?: number;
}

export interface FrameDelta {
  luma: [number, number];
  contrast: [number, number];
  saturation: [number, number];
  /** Percent of pixels that changed. */
  changed: number;
  region?: { x: number; y: number; width: number; height: number };
}

export interface TuneResult {
  op: TuneOp;
  target: TuneTarget;
  /** set: what it was and is now, and where it would be saved. */
  set?: Tweak & { before: string; after: string };
  delta?: FrameDelta;
  tweaks?: Tweak[];
  reset?: string[];
  saves?: { plan: SavePlan; result?: ScenePlan | ResourcePlan; error?: string }[];
  written: boolean;
}

async function ask(root: string, target: TuneTarget, op: string, args: Record<string, unknown>, options: TuneOptions): Promise<Record<string, unknown>> {
  if (target === "live") {
    const { result } = await liveCall(root, op, args, { timeoutMs: options.timeoutMs ?? 15_000, ...(options.instance ? { instance: options.instance } : {}) });
    return (result ?? {}) as Record<string, unknown>;
  }
  const { reply } = await gameRequest(root, op, args, options.timeoutMs);
  return reply;
}

/** The frame now, when the target draws: a session started with render, or the live game. */
async function shot(root: string, target: TuneTarget, name: string, options: TuneOptions): Promise<string | undefined> {
  const dir = join(root, ".godot", "godotwright", "tune");
  mkdirSync(dir, { recursive: true });
  const out = join(dir, `${name}.png`);
  try {
    if (target === "session") {
      if (!readSession(root)?.render) return undefined;
      const reply = await ask(root, target, "shot", { out }, options);
      return reply["ok"] ? out : undefined;
    }
    const reply = await ask(root, target, "screenshot", { out }, options);
    return typeof reply["file"] === "string" && existsSync(reply["file"]) ? reply["file"] : undefined;
  } catch {
    return undefined;
  }
}

function frameDelta(before: string, after: string): FrameDelta | undefined {
  try {
    const a = decodePng(readFileSync(before));
    const b = decodePng(readFileSync(after));
    if (a.width !== b.width || a.height !== b.height) return undefined;
    const fa = lookFrame(a);
    const fb = lookFrame(b);
    const { diff } = diffImages(a, b);
    const r = (v: number) => Math.round(v * 10) / 10;
    return { luma: [r(fa.meanLuma), r(fb.meanLuma)], contrast: [r(fa.contrast), r(fb.contrast)], saturation: [Math.round(fa.saturation * 100) / 100, Math.round(fb.saturation * 100) / 100], changed: diff.percent, ...(diff.region ? { region: diff.region } : {}) };
  } catch {
    return undefined;
  }
}

export async function tune(path: string, options: TuneOptions): Promise<TuneResult> {
  const root = projectRootOf(path);
  const target = options.target ?? "session";
  if (options.op === "list") {
    const reply = await ask(root, target, "tune", { what: "list" }, options);
    return { op: "list", target, tweaks: (reply["tweaks"] ?? []) as Tweak[], written: false };
  }
  if (options.op === "reset") {
    const reply = await ask(root, target, "tune", { what: "reset", node: options.node ?? "", prop: options.prop ?? "" }, options);
    if (reply["ok"] === false) throw new TuneError(String(reply["error"] ?? "the game refused the reset"));
    return { op: "reset", target, reset: (reply["reset"] ?? []) as string[], written: false };
  }
  if (options.op === "set") {
    if (!options.node || !options.prop || options.value === undefined) throw new TuneError("set needs node, prop and value");
    const before = await shot(root, target, "before", options);
    const reply = await ask(root, target, "tune", { what: "set", node: options.node, prop: options.prop, value: options.value }, options);
    if (reply["ok"] === false) throw new TuneError(String(reply["error"] ?? "the game refused the value"));
    const after = before ? await shot(root, target, "after", options) : undefined;
    const delta = before && after ? frameDelta(before, after) : undefined;
    return { op: "set", target, set: reply as unknown as Tweak & { before: string; after: string }, ...(delta ? { delta } : {}), written: false };
  }
  // save: every tweak (or the one named), planned by where it comes from, written only with write.
  const reply = await ask(root, target, "tune", { what: "list" }, options);
  const all = (reply["tweaks"] ?? []) as Tweak[];
  const chosen = all.filter((t) => (!options.node || t.node === options.node || t.path === options.node) && (!options.prop || t.prop === options.prop));
  if (!chosen.length) throw new TuneError(all.length ? `no tuned value matches ${[options.node, options.prop].filter(Boolean).join(".")}; tuned: ${all.map((t) => `${t.node}.${t.prop}`).join(", ")}` : "nothing is tuned yet: use op set first");
  const plans = chosen.map((t) => planSave(root, t));
  const saves: NonNullable<TuneResult["saves"]> = [];
  // Values of one resource file go in one edit (one journal entry); scene values one by one.
  const byResource = new Map<string, Extract<SavePlan, { kind: "resource" }>[]>();
  for (const plan of plans) {
    if (plan.kind === "resource") byResource.set(plan.file, [...(byResource.get(plan.file) ?? []), plan]);
  }
  for (const plan of plans) {
    try {
      if (plan.kind === "refused") saves.push({ plan });
      else if (plan.kind === "scene") saves.push({ plan, result: editScene(plan.file, plan.edit, { write: options.write === true, project: root }) });
      else {
        const group = byResource.get(plan.file);
        if (!group) continue;
        byResource.delete(plan.file);
        const result = await editResource(plan.file, group.flatMap((p) => p.ops), { write: options.write === true, project: root });
        saves.push({ plan, result });
        for (const other of group.slice(1)) saves.push({ plan: other });
      }
    } catch (error) {
      saves.push({ plan, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return { op: "save", target, saves, written: saves.some((s) => s.result && "written" in s.result && s.result.written) };
}

const label = (t: Tweak) => `${t.path === "." ? t.node : t.path}.${t.prop}`;

function where(t: Tweak): string {
  const s = t.source;
  if (!s) return "unknown";
  if (s.kind === "node") return s.scene ? `${s.scene} node ${s.node}` : "made in code";
  return s.resource ? s.resource : `a ${s.class} made in code`;
}

export function formatTune(r: TuneResult): string {
  const out: string[] = [];
  const game = r.target === "live" ? "the live game" : "the session";
  switch (r.op) {
    case "set": {
      const t = r.set!;
      out.push(`${label(t)}: ${t.before} -> ${t.after} in ${game}`);
      out.push(`  saved in: ${where(t)}${t.animated ? ` (but keyed by ${t.animated})` : ""}`);
      if (r.delta) {
        const d = r.delta;
        out.push(`  frame: luma ${d.luma[0]} -> ${d.luma[1]}, contrast ${d.contrast[0]} -> ${d.contrast[1]}, saturation ${d.saturation[0]} -> ${d.saturation[1]}; ${d.changed}% of pixels changed${d.region ? ` (mostly in ${d.region.x},${d.region.y} ${d.region.width}x${d.region.height})` : ""}`);
      } else out.push(`  frame: not measured (${r.target === "session" ? "the session does not draw: start it with render: true" : "no screenshot from the game"})`);
      out.push("Next: godot_look to judge the frame, more sets, then op save (dry run) and save with write: true to keep it; op reset puts the old value back.");
      break;
    }
    case "list":
      if (!r.tweaks?.length) out.push(`nothing is tuned in ${game}`);
      for (const t of r.tweaks ?? []) out.push(`${label(t)}: ${t.original} -> ${t.value ?? "?"}  (saved in: ${where(t)}${t.animated ? `; keyed by ${t.animated}` : ""})`);
      break;
    case "reset":
      out.push(r.reset?.length ? `put back ${r.reset.length} value${r.reset.length === 1 ? "" : "s"} in ${game}` : "nothing to reset");
      break;
    case "save":
      for (const s of r.saves ?? []) {
        if (s.plan.kind === "refused") out.push(`not saved: ${label(s.plan.tweak)}: ${s.plan.why}`);
        else if (s.error) out.push(`not saved: ${label(s.plan.tweak)}: ${s.error}`);
        else if (s.result) out.push(("kind" in s.result ? formatResourcePlan(s.result) : formatScenePlan(s.result)).trimEnd());
      }
      out.push(r.written ? "Written; godot_undo takes each write back. The running game already has these values." : "Dry run: nothing was written. Save with write: true to keep these values.");
      break;
  }
  return `${out.join("\n")}\n`;
}
