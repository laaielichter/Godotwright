import { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { contactSheet, ffmpegCommand, motionOf } from "../src/capture/capture.js";
import { commonScript } from "../src/common/scripts.js";
import { EditorInstallError, LIVE_ADDON, addonSourceDir, addonState, installAddon, uninstallAddon } from "../src/editor/install.js";
import { formatScript } from "../src/format/format.js";
import { parseProjectSettings } from "../src/godot/project-settings.js";
import { LiveError, liveCall } from "../src/live/client.js";
import { findLiveGames } from "../src/live/discovery.js";
import { formatLive, livePerf, msStats } from "../src/live/live.js";
import { annotate, MARK_COLORS } from "../src/look/annotate.js";
import { BACKGROUND, contactShadow, idOf, OTHER, UNKNOWN } from "../src/look/look.js";
import type { LookFrame } from "../src/look/metrics.js";
import { contrastAgainstRing, ring } from "../src/look/palette.js";
import { checkClaims, judge, score, type NodeLook } from "../src/look/verdicts.js";
import { readOnlyRefusal } from "../src/mcp/toolsets.js";
import { reviewProject } from "../src/review/review.js";
import type { RgbaImage } from "../src/screenshot/png.js";
import { assignedIn, planSave, type Tweak } from "../src/tune/save.js";
import { makeProject } from "./helpers.js";

const PROJECT = 'config_version=5\n\n[application]\n\nconfig/name="Live"\nrun/main_scene="res://main.tscn"\nconfig/features=PackedStringArray("4.7")\n';

function solid(width: number, height: number, rgb: [number, number, number]): RgbaImage {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) rgba.set([...rgb, 255], i * 4);
  return { width, height, rgba };
}

const frame = (meanLuma: number, dark = 0, bright = 0): LookFrame => ({ width: 64, height: 36, meanLuma, contrast: 40, saturation: 0.3, edgeDensity: 0.1, histogram: [], clipped: { dark, bright }, palette: [] });

const node = (over: Partial<NodeLook>): NodeLook => ({ index: 1, path: "Crate", name: "Crate", class: "MeshInstance3D", visible: 5, silhouette: 5, hidden: 0, cut: false, ...over });

describe("look verdicts, score and claims", () => {
  it("calls a dark frame dark and a bright one washed out, and names a sun without shadows", () => {
    const dark = judge({ frame: frame(20, 0.6), nodes: [], mode: "3d", renderer: "gl_compatibility", lights: [{ path: "Sun", class: "DirectionalLight3D", energy: 1, shadow: false, visible: true, color: "#ffffff" }] });
    expect(dark.find((v) => v.rule === "look/exposure")).toMatchObject({ severity: "error" });
    expect(dark.find((v) => v.rule === "look/static")?.message).toMatch(/casts no shadows/);
    const bright = judge({ frame: frame(230, 0, 0.4), nodes: [], mode: "2d", renderer: "gl_compatibility" });
    expect(bright[0]?.message).toMatch(/washed out/);
  });

  it("judges objects: hidden, floating, no contact shadow, scale, blending in", () => {
    const nodes = [
      node({ path: "Gem", name: "Gem", hidden: 0.95, hiddenBy: "Wall" }),
      node({ path: "Crate", name: "Crate", below: { node: "Floor", gap: 0.7 } }),
      node({ path: "Box", name: "Box", below: { node: "Floor", gap: 0 }, shadowDelta: 0.001, castShadow: false }),
      node({ path: "Tree", name: "Tree", height: 0.1, scale: { archetype: "tree", range: [3, 20], ratio: 0.033 } }),
      node({ path: "Ghost", name: "Ghost", contrast: { luma: 0.02, color: 2 } }),
    ];
    const v = judge({ frame: frame(120), nodes, mode: "3d", renderer: "gl_compatibility", lights: [] });
    const rule = (path: string) => v.filter((x) => x.node === path).map((x) => x.rule);
    expect(rule("Gem")).toEqual(["look/hidden"]);
    expect(rule("Crate")).toEqual(["look/floating"]);
    expect(rule("Box")).toEqual(["look/shadow"]);
    expect(v.find((x) => x.node === "Box")?.message).toMatch(/cast_shadow is off/);
    expect(v.find((x) => x.node === "Tree")).toMatchObject({ rule: "look/scale", severity: "error" });
    expect(rule("Ghost")).toEqual(["look/contrast"]);
    const s = score({ frame: frame(120), nodes }, v);
    expect(s.score).toBeGreaterThan(0);
    expect(s.score).toBeLessThan(100);
    expect(score({ frame: frame(120), nodes: [] }, []).score).toBe(100);
  });

  it("checks claims and fails the ones it cannot read", () => {
    const nodes = [node({ path: "Props/Crate", name: "Crate", below: { node: "Floor", gap: 0.7 }, visible: 4, hidden: 0.2 }), node({ path: "Box", name: "Box", below: { node: "Floor", gap: 0 }, shadowDelta: 0.1 })];
    const v = judge({ frame: frame(120), nodes, mode: "3d", renderer: "gl_compatibility", lights: [] });
    const r = checkClaims({ frame: frame(120), nodes, score: 80 }, v, ["score >= 70", "frame not dark", "Crate not floating", "Box grounded", "Box has contact shadow", "Crate visible >= 5%", "Crate hidden <= 20", "Nope on screen", "make it pretty"]);
    expect(r.map((c) => c.ok)).toEqual([true, true, false, true, true, false, true, false, false]);
    expect(r[7]!.detail).toMatch(/no measured object Nope/);
    expect(r[8]!.detail).toMatch(/cannot read this claim/);
  });
});

describe("look pixels", () => {
  it("reads ID colours, with grey for other objects and black for the background", () => {
    expect(idOf(0, 0, 0)).toBe(BACKGROUND);
    expect(idOf(128, 128, 128)).toBe(OTHER);
    expect(idOf(255, 0, 0)).toBeGreaterThanOrEqual(0);
    expect(idOf(255, 0, 0)).not.toBe(idOf(0, 255, 0));
    // A blend at an edge is neither.
    expect(idOf(70, 20, 0)).toBe(UNKNOWN);
  });

  it("finds the ring around a mask and the contrast against it", () => {
    const w = 20;
    const mask = new Uint8Array(w * w);
    for (let y = 8; y < 12; y++) for (let x = 8; x < 12; x++) mask[y * w + x] = 1;
    const around = ring(mask, w, w, 2);
    expect(around[10 * w + 10]).toBe(0);
    expect(around[10 * w + 7]).toBe(1);
    expect(around[0]).toBe(0);
    const img = solid(w, w, [100, 100, 100]);
    expect(contrastAgainstRing(img, mask, 2)?.luma).toBeCloseTo(0, 5);
    for (let y = 8; y < 12; y++) for (let x = 8; x < 12; x++) img.rgba.set([250, 250, 250], (y * w + x) * 4);
    expect(contrastAgainstRing(img, mask, 2)!.luma).toBeGreaterThan(0.4);
  });

  it("measures a contact shadow relative to the ground around it", () => {
    const w = 40;
    const lit = solid(w, w, [200, 200, 200]);
    const shadowed = solid(w, w, [200, 200, 200]);
    for (let y = 20; y < 30; y++) for (let x = 10; x < 30; x++) shadowed.rgba.set([100, 100, 100], (y * w + x) * 4);
    const idm = new Int8Array(w * w).fill(1);
    expect(contactShadow(shadowed, lit, idm, [10, 20, 30, 30], 0, 1)).toBeCloseTo(0.5, 2);
    expect(contactShadow(lit, lit, idm, [10, 20, 30, 30], 0, 1)).toBe(0);
  });

  it("draws a numbered box", () => {
    const out = annotate(solid(40, 40, [0, 0, 0]), [{ label: "1", box: [5, 5, 30, 30], color: MARK_COLORS.error }]);
    expect([...out.rgba.slice((30 * 40 + 15) * 4, (30 * 40 + 15) * 4 + 3)]).toEqual([...MARK_COLORS.error]);
    expect([...out.rgba.slice((20 * 40 + 20) * 4, (20 * 40 + 20) * 4 + 3)]).toEqual([0, 0, 0]);
  });
});

describe("capture helpers", () => {
  it("finds pops and stillness, and lays out a contact sheet", () => {
    const a = solid(32, 18, [0, 0, 0]);
    const b = solid(32, 18, [255, 255, 255]);
    const m = motionOf([a, a, b, b]);
    expect(m.pops).toEqual([{ frame: 2, changed: 100 }]);
    expect(m.still).toBe(false);
    expect(motionOf([a, a, a]).still).toBe(true);
    const sheet = contactSheet([a, b, a, b, a, b], 6)!;
    expect([sheet.width, sheet.height]).toEqual([1280, 360]);
    expect(contactSheet([], 4)).toBeUndefined();
  });

  it("makes an mp4 with the sound when there is a WAV", () => {
    const cmd = ffmpegCommand("/tmp/c", 30, true);
    expect(cmd).toContain("-framerate");
    expect(cmd.join(" ")).toMatch(/frame%08d\.png.*frame\.wav.*capture\.mp4$/);
    expect(ffmpegCommand("/tmp/c", 30, false).join(" ")).not.toMatch(/wav/);
  });
});

describe("saving tuned values", () => {
  const tweak = (over: Partial<Tweak>): Tweak => ({ node: "sun", path: "Sun", prop: "light_energy", original: "0.8", value: "0.1", source: { kind: "node", scene: "res://main.tscn", node: "Sun", key: "light_energy", class: "DirectionalLight3D" }, ...over });

  it("saves a scene value, groups a resource value, and refuses what would be lost", () => {
    const root = makeProject({ "project.godot": PROJECT, "sun.gd": "extends DirectionalLight3D\n\nvar light_energy_max := 2.0\n\n\nfunc _ready() -> void:\n\tlight_energy = 0.5\n" });
    expect(planSave(root, tweak({}))).toMatchObject({ kind: "scene", file: "res://main.tscn", edit: { op: "set", node: "Sun", property: "light_energy", value: "0.1" } });
    expect(planSave(root, tweak({ script: "res://sun.gd" }))).toMatchObject({ kind: "refused", why: expect.stringMatching(/res:\/\/sun\.gd:7/) });
    expect(planSave(root, tweak({ animated: "AnimationPlayer:day" }))).toMatchObject({ kind: "refused" });
    expect(planSave(root, tweak({ source: { kind: "node", scene: "", node: "Sun", key: "light_energy", class: "DirectionalLight3D" } }))).toMatchObject({ kind: "refused", why: expect.stringMatching(/made in code/) });
    const env = tweak({ node: "environment", prop: "environment:tonemap_exposure", whole_prop: "tonemap_exposure", whole: "1.2", source: { kind: "resource", resource: "res://main.tscn::Environment_sky", key: "tonemap_exposure", class: "Environment" } });
    expect(planSave(root, env)).toMatchObject({ kind: "resource", file: "res://main.tscn", ops: [{ op: "set", key: "tonemap_exposure", value: "1.2", sub: "Environment_sky" }] });
    expect(planSave(root, { ...env, source: { ...env.source!, resource: "res://car.glb::Material_1" } })).toMatchObject({ kind: "refused", why: expect.stringMatching(/imported/) });
    expect(planSave(root, { ...env, source: { ...env.source!, resource: "res://sky.res" } })).toMatchObject({ kind: "refused", why: expect.stringMatching(/binary/) });
  });

  it("finds assignments, not declarations", () => {
    const root = makeProject({ "project.godot": PROJECT, "a.gd": "extends Node3D\n\nvar speed := 1.0\n@export var size := 2.0\n\n\nfunc _process(_d: float) -> void:\n\tself.size += 1.0\n\tset(\"speed\", 3)\n\tif speed == 2.0:\n\t\tpass\n" });
    expect(assignedIn(root, "res://a.gd", "size")).toBe("res://a.gd:8");
    expect(assignedIn(root, "res://a.gd", "speed")).toBe("res://a.gd:9");
    expect(assignedIn(root, "res://a.gd", "scale")).toBeUndefined();
  });
});

describe("the live link client", () => {
  let server: Server | undefined;
  afterEach(() => server?.close());

  function fakeGame(root: string, answer: (req: { id: number; token: string; op: string; args: Record<string, unknown> }) => unknown): Promise<void> {
    return new Promise((resolve) => {
      server = createServer((socket) => {
        let buf = "";
        socket.on("data", (d) => {
          buf += d.toString();
          let i = buf.indexOf("\n");
          while (i >= 0) {
            const req = JSON.parse(buf.slice(0, i));
            buf = buf.slice(i + 1);
            const reply = answer(req);
            if (reply !== undefined) socket.write(`${JSON.stringify(reply)}\n`);
            i = buf.indexOf("\n");
          }
        });
      });
      server.listen(0, "127.0.0.1", () => {
        const port = (server!.address() as { port: number }).port;
        const dir = join(root, ".godot", "godotwright", "live");
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, `${process.pid}.json`), JSON.stringify({ port, token: "t0k", pid: process.pid, scene: "res://main.tscn", renderer: "forward_plus", adapter: "Test GPU", protocol: "1", started: "2026-01-01T00:00:00" }));
        resolve();
      });
    });
  }

  it("says how to start the link when no game runs, and skips a port file of a game that is gone", async () => {
    const root = makeProject({ "project.godot": PROJECT });
    const userDir = join(root, "user");
    await expect(liveCall(root, "status", {}, { userDir })).rejects.toThrow(/godotwright live install/);
    const dir = join(root, ".godot", "godotwright", "live");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "999999.json"), JSON.stringify({ port: 1234, token: "x", pid: 999_999 }));
    const found = findLiveGames(root, { userDir });
    expect(found.games).toEqual([]);
    expect(found.stale.map((g) => g.pid)).toEqual([999_999]);
    await expect(liveCall(root, "status", {}, { userDir })).rejects.toMatchObject({ code: "stale" });
  });

  it("sends the token, returns the result, and turns a refusal into an error", async () => {
    const root = makeProject({ "project.godot": PROJECT });
    const seen: string[] = [];
    await fakeGame(root, (req) => {
      seen.push(`${req.token} ${req.op}`);
      if (req.op === "status") return { id: req.id, ok: true, result: { ok: true, scene: "res://main.tscn", fps: 60, frame: 99 } };
      return { id: req.id, ok: false, error: "unknown op " + req.op };
    });
    const { result, game } = await liveCall(root, "status", {}, { userDir: join(root, "user") });
    expect(result).toMatchObject({ frame: 99 });
    expect(game.adapter).toBe("Test GPU");
    expect(seen).toEqual(["t0k status"]);
    await expect(liveCall(root, "nope", {}, { userDir: join(root, "user") })).rejects.toThrow(LiveError);
    await expect(liveCall(root, "status", {}, { userDir: join(root, "user"), instance: 4 })).rejects.toThrow(/no live game with process id 4/);
  });

  it("times out on a game that does not answer", async () => {
    const root = makeProject({ "project.godot": PROJECT });
    await fakeGame(root, () => undefined);
    await expect(liveCall(root, "status", {}, { userDir: join(root, "user"), timeoutMs: 300 })).rejects.toMatchObject({ code: "timeout" });
  });
});

describe("live perf", () => {
  it("gives percentiles and spikes with their cause", () => {
    expect(msStats([])).toEqual({ p50: 0, p95: 0, p99: 0, max: 0, mean: 0 });
    const frame_ms = [...Array(100).fill(16), 80];
    const p = livePerf({ samples: { frame_ms, process_ms: [...Array(100).fill(2), 70], physics_ms: Array(101).fill(1), gpu_ms: Array(101).fill(5), draw_calls: Array(101).fill(30), frame: frame_ms.map((_, i) => i + 1) }, monitors: { fps: 58, nodes: 100 } });
    expect(p.frames).toBe(101);
    expect(p.frame.p50).toBe(16);
    expect(p.frame.max).toBe(80);
    expect(p.overBudget).toBe(1);
    expect(p.spikes).toEqual([{ frame: 101, ms: 80, cause: "process 70 ms" }]);
    const text = formatLive({ op: "perf", game: { port: 1, token: "x", pid: 2, file: "f", adapter: "llvmpipe (LLVM 17)", renderer: "gl_compatibility" }, result: {}, perf: p });
    expect(text).toMatch(/spike at frame 101: 80 ms \(process 70 ms\)/);
    expect(text).toMatch(/software GPU/);
  });
});

describe("the live addon", () => {
  const dir = addonSourceDir(LIVE_ADDON);

  it("installs with its autoload, refuses a foreign autoload, and uninstalls cleanly", () => {
    const root = makeProject({ "project.godot": PROJECT, "main.tscn": '[gd_scene format=3]\n\n[node name="Main" type="Node3D"]\n' });
    const r = installAddon(root, {}, LIVE_ADDON);
    expect(r.written).toEqual(expect.arrayContaining(["res://addons/godotwright_live/live.gd", "res://addons/godotwright_live/boot.gd", "res://addons/godotwright_live/game_ops.gd", "res://addons/godotwright_live/look.gd"]));
    const settings = parseProjectSettings(readFileSync(join(root, "project.godot"), "utf8")).values;
    expect(settings["autoload/GodotwrightLive"]).toBe("*res://addons/godotwright_live/boot.gd");
    expect(addonState(root, LIVE_ADDON)).toMatchObject({ installed: true, current: true });
    // The shared scripts are copied with the warning guard, so a project's warning settings cannot stop them.
    expect(readFileSync(join(root, "addons", "godotwright_live", "game_ops.gd"), "utf8")).toBe(commonScript("game_ops.gd"));
    expect(installAddon(root, {}, LIVE_ADDON).written).toEqual([]);
    uninstallAddon(root, LIVE_ADDON);
    expect(readdirSync(root)).not.toContain("addons");
    expect(readFileSync(join(root, "project.godot"), "utf8")).not.toMatch(/GodotwrightLive/);

    const other = makeProject({ "project.godot": `${PROJECT}\n[autoload]\n\nGodotwrightLive="*res://mine.gd"\n`, "mine.gd": "extends Node\n" });
    expect(() => installAddon(other, {}, LIVE_ADDON)).toThrow(EditorInstallError);
    expect(readdirSync(other)).not.toContain("addons");
  });

  it("passes the project review without errors, and is formatted", () => {
    const root = makeProject({ "project.godot": PROJECT, "main.tscn": '[gd_scene format=3]\n\n[node name="Main" type="Node3D"]\n' });
    cpSync(dir, join(root, "addons", "godotwright_live"), { recursive: true });
    for (const name of ["game_ops.gd", "look.gd"] as const) writeFileSync(join(root, "addons", "godotwright_live", name), commonScript(name));
    const report = reviewProject(root, { includeAddons: true });
    expect(report.findings.filter((f) => f.severity === "error")).toEqual([]);
    const scripts = [...readdirSync(dir).filter((f) => f.endsWith(".gd")).map((f) => readFileSync(join(dir, f), "utf8")), commonScript("game_ops.gd"), commonScript("look.gd")];
    for (const source of scripts) expect(formatScript(source).changed).toBe(false);
  });

  it("starts the link only in debug runs, and answers only with the token", () => {
    const boot = readFileSync(join(dir, "boot.gd"), "utf8");
    expect(boot).toContain('if OS.get_environment("GODOTWRIGHT_LIVE") == "0" or not OS.is_debug_build():');
    const link = readFileSync(join(dir, "live.gd"), "utf8");
    expect(link).toContain('_server.listen(0, "127.0.0.1")');
    expect(link).toContain("constant_time_compare");
    expect(link).toContain("FileAccess.set_unix_permissions(path, 384)");
    expect(link).not.toMatch(/"eval"/);
  });
});

describe("read-only refusals of the new tools", () => {
  it("refuses what changes the game or the project, and allows looking", () => {
    expect(readOnlyRefusal("godot_tune", { op: "set" })).toMatch(/op set/);
    expect(readOnlyRefusal("godot_tune", { op: "save", write: true })).toMatch(/write: true/);
    expect(readOnlyRefusal("godot_tune", { op: "save" })).toBeUndefined();
    expect(readOnlyRefusal("godot_tune", { op: "list" })).toBeUndefined();
    expect(readOnlyRefusal("godot_look", { update_baseline: true })).toMatch(/update_baseline/);
    expect(readOnlyRefusal("godot_look", {})).toBeUndefined();
    expect(readOnlyRefusal("godot_live", { op: "input" })).toMatch(/op input/);
    expect(readOnlyRefusal("godot_live", { op: "install" })).toMatch(/op install/);
    expect(readOnlyRefusal("godot_live", { op: "perf" })).toBeUndefined();
    expect(readOnlyRefusal("godot_capture", {})).toBeUndefined();
  });
});
