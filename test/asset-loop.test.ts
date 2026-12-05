import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { chooseArchetype } from "../src/archetype/check.js";
import { runHookAsync, type HookInput } from "../src/hooks/agent-hooks.js";
import { frameDelta, loopAfter, loopBefore, loopMode, monitorDeltas, type LoopTarget } from "../src/live/loop.js";
import { checkAsset, fixAsset, formatAssetCheck, formatAssetFix, shiftRoots, unitFactor } from "../src/model/asset.js";
import { inspectModel } from "../src/model/inspect.js";
import { readOnlyRefusal, TOOLSETS } from "../src/mcp/toolsets.js";
import { encodePng } from "../src/screenshot/png.js";
import { makeProject, tempFolder } from "./helpers.js";
import { box, writeGlb, type TestModel } from "./model-helpers.js";

const PROJECT = 'config_version=5\n[application]\nconfig/name="Assets"\nconfig/features=PackedStringArray("4.7")\n';

function importFile(extra = ""): string {
  return `[remap]

importer="scene"
importer_version=1
type="PackedScene"
uid="uid://b1234567890ab"
path="res://.godot/imported/model.glb-0123456789abcdef0123456789abcdef.scn"

[deps]

source_file="res://model.glb"
dest_files=["res://.godot/imported/model.glb-0123456789abcdef0123456789abcdef.scn"]

[params]

nodes/root_type=""
nodes/root_name=""
nodes/apply_root_scale=true
nodes/root_scale=1.0
meshes/generate_lods=true
${extra}_subresources={}
`;
}

/** A project with model.glb (and its .import when `imported`). */
function project(model: TestModel, imported: string | false = importFile()) {
  const root = makeProject({ "project.godot": PROJECT });
  const full = join(root, "model.glb");
  copyFileSync(writeGlb(model), full);
  if (imported !== false) writeFileSync(`${full}.import`, imported);
  return { root, full };
}

/** BIN chunk of a .glb: the bytes after the JSON chunk. */
function binChunk(data: Buffer): Buffer {
  const jsonLength = data.readUInt32LE(12);
  return data.subarray(20 + jsonLength);
}

const many = (n: number) => {
  const b = box(1, 1, 1);
  // n copies of the box's triangles: enough triangles for the LOD rule without a big mesh.
  const indices: number[] = [];
  for (let i = 0; i < n; i++) indices.push(...b.indices);
  return { ...b, indices };
};

describe("godot_asset check", () => {
  it("finds a centimetre export against the archetype and plans root_scale 0.01", async () => {
    const { root, full } = project({ meshes: [box(180, 150, 420)], nodes: [{ name: "Body", mesh: 0 }] });
    const car = chooseArchetype("car").archetype;
    const c = checkAsset(root, full, { archetype: car });
    const scale = c.findings.find((f) => f.rule === "asset/scale")!;
    expect(scale.message).toMatch(/100 times off \(centimetres exported as metres\)/);
    expect(scale.fix?.ops).toEqual([{ op: "set", key: "nodes/root_scale", value: "0.01" }]);
    const r = await fixAsset(root, full, { archetype: car });
    expect(r.written).toBe(false);
    const text = formatAssetFix(r);
    expect(text).toMatch(/\+ nodes\/root_scale=0\.01/);
    expect(text).toMatch(/dry run/);
    // With the root scale already right, nothing is reported.
    writeFileSync(`${full}.import`, importFile().replace("nodes/root_scale=1.0", "nodes/root_scale=0.01"));
    expect(checkAsset(root, full, { archetype: car }).findings.some((f) => f.rule === "asset/scale")).toBe(false);
  });

  it("finds a huge model without a reference and a model that is not imported yet", () => {
    const { root, full } = project({ meshes: [box(400, 900, 200)] }, false);
    const c = checkAsset(root, full);
    const scale = c.findings.find((f) => f.rule === "asset/scale")!;
    expect(scale.fix).toBeUndefined();
    expect(scale.noFix).toMatch(/not imported yet/);
    expect(formatAssetCheck(c)).toMatch(/not imported yet/);
  });

  it("finds an origin off the bottom centre and moves it in the JSON chunk only", async () => {
    const { root, full } = project({ meshes: [box(2, 1, 2)], nodes: [{ name: "Crate", mesh: 0, translation: [5, 2, 0] }] });
    const c = checkAsset(root, full);
    const pivot = c.findings.find((f) => f.rule === "asset/pivot")!;
    expect(pivot.message).toMatch(/5 m beside and 2 m below the bottom centre/);
    expect(pivot.fix?.offset).toEqual([-5, -2, -0]);
    const before = readFileSync(full);
    const r = await fixAsset(root, full, { write: true, reimport: false });
    expect(r.written).toBe(true);
    expect(r.journal).toBeGreaterThan(0);
    const after = readFileSync(full);
    expect(binChunk(after).equals(binChunk(before))).toBe(true);
    expect(after.readUInt32LE(8)).toBe(after.length);
    const b = inspectModel(full).bounds!;
    expect(b.min[1]).toBeCloseTo(0, 6);
    expect((b.min[0] + b.max[0]) / 2).toBeCloseTo(0, 6);
    expect(checkAsset(root, full).findings.some((f) => f.rule === "asset/pivot")).toBe(false);
  });

  it("keeps a .gltf as text and refuses to move a root an animation drives", () => {
    const glb = readFileSync(writeGlb({ meshes: [box()], nodes: [{ name: "A", mesh: 0, translation: [1, 0, 0] }] }));
    const shifted = shiftRoots("m.glb", glb, [-1, 0, 0]);
    const json = JSON.parse(shifted.subarray(20, 20 + shifted.readUInt32LE(12)).toString("utf8"));
    expect(json.nodes[0].translation).toEqual([0, 0, 0]);
    const text = Buffer.from(JSON.stringify({ asset: { version: "2.0" }, scenes: [{ nodes: [0] }], nodes: [{ name: "A", matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 3, 4, 5, 1] }] }, null, 2) + "\n");
    const out = JSON.parse(shiftRoots("m.gltf", text, [-3, -4, -5]).toString("utf8"));
    expect(out.nodes[0].matrix.slice(12)).toEqual([0, 0, 0, 1]);
    const animated = Buffer.from(JSON.stringify({ asset: { version: "2.0" }, scenes: [{ nodes: [0] }], nodes: [{ name: "A" }], animations: [{ channels: [{ target: { node: 0, path: "translation" } }] }] }));
    expect(() => shiftRoots("m.gltf", animated, [1, 0, 0])).toThrow(/animation moves a root node/);
  });

  it("names the front axis, missing collision, LODs that are off and duplicate materials", async () => {
    const mat = { pbrMetallicRoughness: { baseColorFactor: [0.5, 0.5, 0.5, 1] } };
    const { root, full } = project(
      { meshes: [{ ...many(3000), material: 0 }, { ...box(0.5, 0.5, 0.5), material: 1 }], materials: [{ name: "Paint", ...mat }, { name: "Paint.001", ...mat }], nodes: [{ name: "Body", mesh: 0 }, { name: "Nose", mesh: 1, translation: [0, 0, 2] }] },
      importFile().replace("meshes/generate_lods=true", "meshes/generate_lods=false"),
    );
    const c = checkAsset(root, full, { lodTriangles: 1000 });
    const rules = c.findings.map((f) => `${f.severity} ${f.rule}`);
    expect(rules).toContain("info asset/forward-axis");
    expect(c.findings.find((f) => f.rule === "asset/forward-axis")!.message).toMatch(/faces \+Z/);
    expect(rules).toContain("info asset/no-collision");
    expect(rules).toContain("warning asset/no-lod");
    expect(c.findings.find((f) => f.rule === "asset/draw-calls")!.message).toMatch(/Paint = Paint\.001/);
    // Default: errors and warnings only; collision only when named.
    const plain = await fixAsset(root, full, { lodTriangles: 1000 });
    expect(plain.fixed.map((f) => f.rule)).toContain("asset/no-lod");
    expect(plain.fixed.map((f) => f.rule)).not.toContain("asset/no-collision");
    const named = await fixAsset(root, full, { lodTriangles: 1000, rules: ["asset/no-collision", "asset/no-lod"] });
    const diff = formatAssetFix(named);
    expect(diff).toMatch(/\+ meshes\/generate_lods=true/);
    expect(diff).toMatch(/"PATH:Body": \{/);
    expect(diff).toMatch(/"generate\/physics": true/);
    await expect(fixAsset(root, full, { rules: ["asset/nope"] })).rejects.toThrow(/unknown rule asset\/nope/);
  });

  it("knows a unit factor only near a power of ten", () => {
    expect(unitFactor(100)).toBe(100);
    expect(unitFactor(80)).toBe(100);
    expect(unitFactor(0.011)).toBe(0.01);
    expect(unitFactor(1.5)).toBeUndefined();
    expect(unitFactor(35)).toBeUndefined();
  });

  it("is in the model tool set, and a read-only server refuses only its write", () => {
    expect(TOOLSETS.model).toContain("godot_asset");
    expect(readOnlyRefusal("godot_asset", { op: "fix" })).toBeUndefined();
    expect(readOnlyRefusal("godot_asset", { op: "fix", write: true })).toMatch(/read-only/);
  });
});

/** A PNG of w x h in one colour, with an optional rectangle in another. */
function picture(file: string, w: number, h: number, rect?: { x: number; y: number; w: number; h: number }) {
  const px = new Uint8Array(w * h * 3).fill(40);
  if (rect) for (let y = rect.y; y < rect.y + rect.h; y++) for (let x = rect.x; x < rect.x + rect.w; x++) px.set([220, 30, 30], (y * w + x) * 3);
  writeFileSync(file, encodePng(w, h, px, 3));
  return file;
}

/** A stand-in for the live game: canned answers per op, and a list of the calls. */
function fakeGame(opts: { after?: { x: number; y: number; w: number; h: number }; p95After?: number; drawAfter?: number; failed?: string[]; fail?: boolean } = {}) {
  const calls: string[] = [];
  const dir = tempFolder("gw-loop-shots-");
  let shots = 0;
  const target: LoopTarget = {
    kind: "live",
    pid: 4242,
    adapter: "Test GPU",
    call: async (op, args) => {
      calls.push(`${op}${op === "freeze" ? ` ${String(args["on"])}` : ""}`);
      if (opts.fail) throw new Error("connection refused");
      if (op === "perf") {
        const after = args["wait"] === true;
        const ms = after ? (opts.p95After ?? 16) : 16;
        return { samples: { frame_ms: Array.from({ length: 30 }, () => ms) }, monitors: { draw_calls: after ? (opts.drawAfter ?? 100) : 100, video_mem_mb: 50, nodes: 200 } };
      }
      if (op === "screenshot") {
        shots++;
        return { file: picture(join(dir, shots === 1 ? "x.before.png" : "x.after.png"), 64, 48, shots > 1 ? opts.after : undefined), width: 64, height: 48 };
      }
      if (op === "reload") return { reloaded: opts.failed ? [] : ["res://player.gd"], failed: opts.failed ?? [] };
      return { ok: true };
    },
  };
  return { target, calls };
}

describe("the auto-loop", () => {
  const root = makeProject({ "project.godot": PROJECT, "player.gd": "extends Node2D\n" });

  it("reports the pixels, frame time and draw calls an edit changed, and unfreezes the game", async () => {
    const { target, calls } = fakeGame({ after: { x: 10, y: 8, w: 20, h: 10 }, p95After: 25, drawAfter: 160 });
    const snap = await loopBefore(root, "res://player.gd", { target, cursor: () => undefined });
    expect(snap?.frozen).toBe(true);
    const r = await loopAfter(root, "res://player.gd", snap, { target, errorsSince: () => [] });
    expect(calls).toEqual(["perf", "freeze true", "screenshot", "reload", "freeze false", "perf", "screenshot"]);
    expect(r?.block).toBe(false);
    const text = r!.lines.join("\n");
    expect(text).toMatch(/^Live \(the running game \(pid 4242\), after res:\/\/player\.gd\): 0 new errors; [\d.]+% of pixels changed in \(20,16\)-\(60,36\)/);
    expect(text).toMatch(/p95 frame 16 -> 25 ms \(\+56%\)/);
    expect(text).toMatch(/draw calls 100 -> 160 \(\+60\)/);
    expect(r!.lines.length).toBeLessThanOrEqual(12);
  });

  it("is silent when nothing changed", async () => {
    const { target } = fakeGame();
    const snap = await loopBefore(root, "res://player.gd", { target, cursor: () => undefined });
    expect(await loopAfter(root, "res://player.gd", snap, { target, errorsSince: () => [] })).toBeUndefined();
  });

  it("blocks on new runtime errors and on a script that does not compile", async () => {
    const { target } = fakeGame();
    const snap = await loopBefore(root, "res://player.gd", { target, cursor: () => "c1" });
    const r = await loopAfter(root, "res://player.gd", snap, { target, errorsSince: (c) => (c === "c1" ? [{ severity: "error", message: "Invalid access to property 'x' on a base object of type 'Nil'.", file: "res://player.gd", line: 7 } as never] : []) });
    expect(r?.block).toBe(true);
    expect(r!.lines.join("\n")).toMatch(/1 new error in the running game[\s\S]*res:\/\/player\.gd:7: Invalid access/);
    const broken = fakeGame({ failed: ["res://player.gd: Parse error, the old code keeps running"] });
    const s2 = await loopBefore(root, "res://player.gd", { target: broken.target, cursor: () => undefined });
    const r2 = await loopAfter(root, "res://player.gd", s2, { target: broken.target, errorsSince: () => [] });
    expect(r2?.block).toBe(true);
    expect(r2!.lines.join("\n")).toMatch(/reload of res:\/\/player\.gd failed/);
  });

  it("fails open: a game that does not answer gives nothing and throws nothing", async () => {
    const { target } = fakeGame({ fail: true });
    const snap = await loopBefore(root, "res://player.gd", { target, cursor: () => undefined });
    expect(snap?.frozen).toBeUndefined();
    expect(await loopAfter(root, "res://player.gd", snap, { target, errorsSince: () => [] })).toBeUndefined();
    expect(await loopBefore(root, "res://player.gd", { target: null })).toBeUndefined();
  });

  it("names the restart a scene needs, and only unfreezes after a review error", async () => {
    const { target, calls } = fakeGame();
    const snap = await loopBefore(root, "res://main.tscn", { target, cursor: () => undefined, look: false });
    const r = await loopAfter(root, "res://main.tscn", snap, { target, restart: async () => false });
    expect(r!.lines.join("\n")).toMatch(/restart needed/);
    const again = fakeGame();
    const s2 = await loopBefore(root, "res://player.gd", { target: again.target, cursor: () => undefined });
    expect(await loopAfter(root, "res://player.gd", s2, { target: again.target, reviewFailed: true })).toBeUndefined();
    expect(again.calls.at(-1)).toBe("freeze false");
    expect(calls).toContain("freeze false");
  });

  it("reads the switch from godotwright.json and GODOTWRIGHT_LIVE", () => {
    const top = tempFolder("gw-loop-mode-");
    mkdirSync(join(top, "game"));
    writeFileSync(join(top, "game", "project.godot"), PROJECT);
    expect(loopMode(join(top, "game"), {})).toBe("auto");
    writeFileSync(join(top, "godotwright.json"), JSON.stringify({ live: { loop: "off" } }));
    expect(loopMode(join(top, "game"), {})).toBe("off");
    expect(loopMode(root, { GODOTWRIGHT_LIVE: "0" })).toBe("off");
  });

  it("keeps small changes out: thresholds for frame time and monitors", () => {
    expect(frameDelta(16, 16.5)).toBeUndefined();
    expect(frameDelta(16, 22)).toMatch(/\+38%/);
    expect(monitorDeltas({ draw_calls: 100, nodes: 500, video_mem_mb: 40 }, { draw_calls: 103, nodes: 505, video_mem_mb: 41 })).toEqual([]);
    expect(monitorDeltas({ nodes: 100, orphan_nodes: 0 }, { nodes: 140, orphan_nodes: 30 })).toEqual(["nodes 100 -> 140", "orphan nodes 0 -> 30 (a leak?)"]);
  });

  it("goes through the hooks: pre-edit freezes, post-edit adds the diff to the review's answer", async () => {
    const { target, calls } = fakeGame({ after: { x: 0, y: 0, w: 64, h: 48 } });
    const context = { stateDir: tempFolder("gw-loop-hooks-"), env: {}, loop: { target, cursor: () => undefined, errorsSince: () => [] } };
    const input: HookInput = { session_id: "s1", cwd: root, tool_name: "Edit", tool_input: { file_path: join(root, "player.gd") } };
    expect(await runHookAsync("pre-edit", input, context)).toBeUndefined();
    expect(calls).toContain("freeze true");
    const out = await runHookAsync("post-edit", input, context);
    expect(out?.decision).toBeUndefined();
    expect(out?.hookSpecificOutput?.additionalContext).toMatch(/100% of pixels changed/);
    // Turned off: nothing is asked of the game.
    const off = fakeGame();
    const quiet = { ...context, env: { GODOTWRIGHT_LIVE: "0" }, loop: { target: off.target } };
    await runHookAsync("pre-edit", input, quiet);
    expect(await runHookAsync("post-edit", input, quiet)).toBeUndefined();
    expect(off.calls).toEqual([]);
  });

  it("names silent gameplay events in an edited script once", async () => {
    const hero = 'extends CharacterBody2D\n\nfunc _physics_process(_delta: float) -> void:\n\tif Input.is_action_just_pressed("jump"):\n\t\tvelocity.y = -300.0\n\tmove_and_slide()\n';
    const p = makeProject({ "project.godot": `${PROJECT}[input]\njump={"deadzone": 0.5, "events": []}\n`, "hero.gd": hero });
    const context = { stateDir: tempFolder("gw-loop-sfx-"), env: {}, loop: { target: null } };
    const input: HookInput = { session_id: "s2", cwd: p, tool_name: "Edit", tool_input: { file_path: join(p, "hero.gd") } };
    const out = await runHookAsync("post-edit", input, context);
    expect(out?.hookSpecificOutput?.additionalContext).toMatch(/Sound: 1 gameplay event in res:\/\/hero\.gd makes no sound/);
    expect(await runHookAsync("post-edit", input, context)).toBeUndefined();
  });
});
