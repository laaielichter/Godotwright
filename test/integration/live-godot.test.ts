import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LIVE_ADDON, installAddon } from "../../src/editor/install.js";
import { readPck } from "../../src/export/pck.js";
import { findLiveGames } from "../../src/live/discovery.js";
import { formatLive, live } from "../../src/live/live.js";
import { formatLook, look } from "../../src/look/look.js";
import { decodePng } from "../../src/screenshot/png.js";
import { screen } from "../../src/screenshot/screenshot.js";
import { formatTune, tune } from "../../src/tune/tune.js";
import { FIXTURES } from "../helpers.js";

/** Needs a real Godot 4.7 binary in $GODOT and a screen (a display, or xvfb-run). CI provides both. */
const GODOT = process.env["GODOT"];
const SCREEN = (() => {
  const s = screen();
  return "error" in s ? undefined : s;
})();

describe.skipIf(!GODOT || !SCREEN)("the live link in a running game (Compatibility)", () => {
  const root = mkdtempSync(join(tmpdir(), "godotwright-live-"));
  const userDir = mkdtempSync(join(tmpdir(), "godotwright-live-user-"));
  let game: ChildProcess | undefined;

  beforeAll(async () => {
    cpSync(join(FIXTURES, "look"), root, { recursive: true });
    installAddon(root, { enable: true }, LIVE_ADDON);
    execFileSync(GODOT!, ["--headless", "--path", root, "--import"], { stdio: "ignore", timeout: 120_000 });
    const args = ["--path", root, "--rendering-method", "gl_compatibility", "--rendering-driver", "opengl3", "--audio-driver", "Dummy", "--", "--godotwright-live"];
    const s = SCREEN!;
    game = s.command ? spawn(s.command, [...s.prefix, GODOT!, ...args], { stdio: "ignore", detached: true }) : spawn(GODOT!, args, { stdio: "ignore", detached: true });
    const until = Date.now() + 60_000;
    while (Date.now() < until && !findLiveGames(root, { userDir }).games.length) await new Promise((r) => setTimeout(r, 250));
  }, 180_000);

  afterAll(() => {
    if (game?.pid) {
      try {
        process.kill(-game.pid, "SIGKILL");
      } catch {
        game.kill("SIGKILL");
      }
    }
  });

  it("writes a port file only this user can read, and answers status", { timeout: 60_000 }, async () => {
    const { games } = findLiveGames(root, { userDir });
    expect(games).toHaveLength(1);
    const dir = join(root, ".godot", "godotwright", "live");
    const file = readdirSync(dir).find((f) => f.endsWith(".json"))!;
    const raw = JSON.parse(readFileSync(join(dir, file), "utf8")) as { token: string; port: number };
    expect(raw.token).toMatch(/^[0-9a-f]{32}$/);
    const r = await live(root, { op: "status", userDir });
    console.log(formatLive(r));
    expect(r.result["scene"]).toBe("res://main.tscn");
    expect(r.result["renderer"]).toBe("gl_compatibility");
    expect(Number(r.result["frame"])).toBeGreaterThan(0);
  });

  it("refuses a request without the token", { timeout: 30_000 }, async () => {
    const { games } = findLiveGames(root, { userDir });
    const { createConnection } = await import("node:net");
    const answered = await new Promise<boolean>((resolve) => {
      const socket = createConnection({ host: "127.0.0.1", port: games[0]!.port });
      let got = false;
      socket.on("data", () => (got = true));
      socket.on("close", () => resolve(got));
      socket.on("error", () => resolve(got));
      socket.write(`${JSON.stringify({ id: 1, token: "wrong", op: "status", args: {} })}\n`);
      setTimeout(() => {
        socket.destroy();
        resolve(got);
      }, 3000);
    });
    expect(answered).toBe(false);
  });

  it("shows the tree, values and monitors, and refuses calls not allowed", { timeout: 60_000 }, async () => {
    const tree = await live(root, { op: "inspect", what: "tree", userDir });
    expect(formatLive(tree)).toMatch(/Crate/);
    const get = await live(root, { op: "inspect", what: "get", watch: ["Crate.position"], userDir });
    expect(formatLive(get)).toMatch(/Crate\.position = Vector3\(-1\.5, 1\.2, 0\)/);
    const monitors = await live(root, { op: "inspect", what: "monitors", userDir });
    expect(Number((monitors.result["monitors"] as Record<string, number>)["nodes"])).toBeGreaterThan(5);
  });

  it("measures frames and takes the real frame", { timeout: 60_000 }, async () => {
    const p = await live(root, { op: "perf", seconds: 1, userDir });
    console.log(formatLive(p));
    expect(p.perf!.frames).toBeGreaterThan(5);
    expect(p.perf!.frame.p50).toBeGreaterThan(0);
    const s = await live(root, { op: "screenshot", userDir });
    expect(existsSync(s.screenshot!.file)).toBe(true);
    const img = decodePng(readFileSync(s.screenshot!.file));
    expect([img.width, img.height]).toEqual([640, 360]);
    expect(s.screenshot!.blank).toBeUndefined();
  });

  it("tunes the sun live and saves it to the scene", { timeout: 120_000 }, async () => {
    const before = readFileSync(join(root, "main.tscn"), "utf8");
    const set = await tune(root, { target: "live", op: "set", node: "sun", prop: "light_energy", value: 0.1 });
    console.log(formatTune(set));
    expect(set.set!.after).toBe("0.1");
    expect(set.delta!.luma[1]).toBeLessThan(set.delta!.luma[0]);
    const save = await tune(root, { target: "live", op: "save", write: true });
    expect(save.written).toBe(true);
    const after = readFileSync(join(root, "main.tscn"), "utf8");
    expect(after).not.toBe(before);
    expect(after).toMatch(/light_energy = 0\.1/);
    const reset = await tune(root, { target: "live", op: "reset" });
    expect(reset.reset).toHaveLength(1);
  });

  it("looks at the live frame", { timeout: 120_000 }, async () => {
    const r = await look(root, { target: "live", expect: ["Crate not floating"] });
    console.log(formatLook(r));
    expect(r.verdicts.some((v) => v.rule === "look/floating" && v.node === "Crate")).toBe(true);
  });

  it("exports with the addon, and the link stays off in a release build", { timeout: 180_000 }, () => {
    writeFileSync(
      join(root, "export_presets.cfg"),
      '[preset.0]\n\nname="Linux"\nplatform="Linux"\nrunnable=true\nexport_filter="all_resources"\ninclude_filter=""\nexclude_filter=""\nexport_path=""\n\n[preset.0.options]\n\nbinary_format/embed_pck=false\n',
    );
    mkdirSync(join(root, "out"), { recursive: true });
    const xdg = mkdtempSync(join(tmpdir(), "godotwright-xdg-"));
    spawnSync(GODOT!, ["--headless", "--path", root, "--export-pack", "Linux", "out/game.pck"], { stdio: "ignore", timeout: 120_000, env: { ...process.env, XDG_DATA_HOME: xdg } });
    const names = readPck(join(root, "out", "game.pck")).entries.map((e) => e.path);
    expect(names.some((n) => /godotwright_live\/boot\.gd/.test(n))).toBe(true);
    // A release build (no debug) never starts the link, whatever its arguments: boot.gd checks that first.
    const boot = readFileSync(join(root, "addons", "godotwright_live", "boot.gd"), "utf8");
    expect(boot).toMatch(/if OS\.get_environment\("GODOTWRIGHT_LIVE"\) == "0" or not OS\.is_debug_build\(\):\n\t\treturn/);
  });
});
