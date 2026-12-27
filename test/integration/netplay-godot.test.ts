import { cpSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isAtLeast, versionOf } from "../../src/check/runner-file.js";
import { netplayReport } from "../../src/netplay/netplay.js";
import { FIXTURES, tempFolder } from "../helpers.js";

/** test/fixtures/netplay: spawned players, one counter sent to who joins later and one that is not. */
const GODOT = process.env["GODOT"];
const base = { godot: GODOT!, host: "Net.host({port})", join: 'Net.join("127.0.0.1", {port})', watch: ["Score.kept", "Score.forgotten"] };

describe.skipIf(!GODOT)("godot_netplay in a real Godot", () => {
  const project = () => {
    const root = join(tempFolder("gw-netplay-"), "netplay");
    cpSync(join(FIXTURES, "netplay"), root, { recursive: true });
    return root;
  };

  it("agrees when all are there from the start, also over a bad network", { timeout: 300_000 }, async () => {
    const root = project();
    const r = await netplayReport(root, { ...base, latency: 60, jitter: 20, loss: 5, steps: ["client1 120 hold go_right 40", "server 130 Score.add()"], frames: 420 });
    expect(r.problems).toEqual([]);
    expect(r.differences).toEqual([]);
    expect(r.peers.flatMap((p) => p.errors)).toEqual([]);
    expect(r.network.lost).toBeGreaterThan(0);
    // Two counters, the list of players and the position of each.
    expect(r.agreed).toBe(5);
    expect(readdirSync(join(root, ".godot", "godotwright"))).toEqual([]);
  });

  it("finds the counter a late client never hears of, and only that one", { timeout: 300_000 }, async () => {
    const r = await netplayReport(project(), { ...base, late: true, steps: ["server 100 Score.add()"], frames: 420 });
    expect(r.problems).toEqual([]);
    expect(r.differences).toEqual([{ what: "Score.forgotten", server: "1", others: [{ name: "client2", value: "0" }] }]);
  });

  it("finds the error a client gives once it has left", { timeout: 300_000 }, async () => {
    const r = await netplayReport(project(), { ...base, steps: ["client2 150 leave"] });
    expect(r.problems).toEqual([]);
    expect(r.peers.map((p) => p.gone)).toEqual([undefined, undefined, "left"]);
    const errors = r.peers[2]!.errors.join();
    expect(errors).toMatch(/The multiplayer instance isn't currently active/);
    // Since Godot 4.5 an error of the engine comes with the script line that caused it.
    if (isAtLeast((await versionOf(GODOT!))!, 5)) expect(errors).toMatch(/res:\/\/player\.gd:\d+: The multiplayer/);
    expect(r.peers[0]!.peers).toHaveLength(1);
  });

  it("stands between WebSocket peers too", { timeout: 300_000 }, async () => {
    const root = project();
    const net = join(root, "net.gd");
    writeFileSync(net, readFileSync(net, "utf8").replaceAll("ENetMultiplayerPeer", "WebSocketMultiplayerPeer").replace("create_client(address, port)", 'create_client("ws://%s:%d" % [address, port])'));
    const r = await netplayReport(root, { ...base, latency: 80, jitter: 40, steps: ["server 150 Score.add()"], frames: 420 });
    expect(r.problems).toEqual([]);
    expect(r.differences).toEqual([]);
    expect(r.network.passed).toBeGreaterThan(0);
  });
});
