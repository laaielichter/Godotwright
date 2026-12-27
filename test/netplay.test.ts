import { createSocket, type Socket } from "node:dgram";
import { connect, createServer } from "node:net";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { actionSteps, planSteps } from "../src/netplay/driver.js";
import { formatNetplay, judge, netplayReport, type PeerRun } from "../src/netplay/netplay.js";
import { bindUdp, freePort, Proxy } from "../src/netplay/proxy.js";
import type { PlayReport } from "../src/play/play.js";
import { tempFolder } from "./helpers.js";

const NAMES = ["server", "client1", "client2"];
const PORTS = { server: 1, client1: 2, client2: 3 };

describe("steps of the instances", () => {
  it("gives each instance its own, with its own port", () => {
    const plan = planSteps(["server 60 Game.start(1)", "clients 90 hold right 30", "client2 150 leave", "client1 150 cut 60", "all 200 Game.port({port})"], NAMES, PORTS, 300);
    expect(plan["server"]!.map((s) => [s.frame, s.kind])).toEqual([[60, "call"], [200, "call"]]);
    expect(plan["client1"]!.map((s) => [s.frame, s.kind])).toEqual([[90, "press"], [120, "release"], [150, "cut"], [200, "call"]]);
    expect(plan["client2"]![2]).toEqual({ frame: 150, kind: "leave" });
    expect(plan["client2"]!.at(-1)).toMatchObject({ call: { args: "3" } });
  });

  it("names what it cannot read", () => {
    expect(() => planSteps(["client3 5 leave"], NAMES, PORTS, 300)).toThrow(/there is no client3/);
    expect(() => planSteps(["server 5 cut"], NAMES, PORTS, 300)).toThrow(/cut takes a client/);
    expect(() => planSteps(["press jump"], NAMES, PORTS, 300)).toThrow(/cannot read the step/);
    expect(actionSteps("5 click Menu/Host", 0, 1).map((s) => s.kind)).toEqual(["clickdown", "clickup"]);
  });
});

/** Answers every packet with the same bytes. */
async function echo(): Promise<Socket> {
  const socket = await bindUdp(0);
  socket.on("message", (data, from) => socket.send(data, from.port, from.address));
  return socket;
}

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

describe("the simulated network", () => {
  it("passes UDP on with delay, loses a share of it, and nothing gets through a cut", async () => {
    const server = await echo();
    const proxy = await Proxy.open(server.address().port, { latency: 40, jitter: 0, loss: 0 }, 1);
    const lossy = await Proxy.open(server.address().port, { latency: 0, jitter: 0, loss: 0.3 }, 1);
    const client = createSocket("udp4");
    const got: string[] = [];
    client.on("message", (d) => got.push(d.toString()));
    try {
      const from = performance.now();
      client.send("a", proxy.port, "127.0.0.1");
      while (!got.length && performance.now() - from < 5000) await wait(2);
      expect(got).toEqual(["a"]);
      expect(performance.now() - from).toBeGreaterThanOrEqual(75);
      proxy.cut(60_000);
      client.send("b", proxy.port, "127.0.0.1");
      await wait(150);
      expect(got).toEqual(["a"]);
      expect(proxy.counts.lost).toBe(1);
      for (let i = 0; i < 200; i++) {
        client.send("c", lossy.port, "127.0.0.1");
        if (i % 20 === 0) await wait(2);
      }
      await wait(150);
      const { lost, passed } = lossy.counts;
      expect(lost / (lost + passed)).toBeGreaterThan(0.2);
      expect(lost / (lost + passed)).toBeLessThan(0.4);
    } finally {
      client.close();
      proxy.close();
      lossy.close();
      server.close();
    }
  });

  it("keeps TCP in order, also with jitter", async () => {
    const port = await freePort();
    const server = createServer((s) => s.pipe(s));
    await new Promise<void>((done) => server.listen(port, "127.0.0.1", done));
    const proxy = await Proxy.open(port, { latency: 5, jitter: 10, loss: 0.5 }, 1);
    const client = connect(proxy.port, "127.0.0.1");
    client.setNoDelay(true);
    let got = "";
    client.on("data", (d) => (got += d.toString()));
    try {
      let sent = "";
      for (let i = 0; i < 60; i++) {
        sent += `${i},`;
        client.write(`${i},`);
        await wait(1);
      }
      for (let i = 0; i < 500 && got.length < sent.length; i++) await wait(10);
      expect(got).toBe(sent);
    } finally {
      client.destroy();
      proxy.close();
      server.close();
    }
  });
});

const NETWORK = { latency: 0, jitter: 0, loss: 0, lost: 0, passed: 0 };

function run(name: string, end: Record<string, string>, more: { before?: Record<string, string>; at?: number; peers?: number[]; id?: number; online?: boolean; gone?: "left" | "cut"; errors?: { message: string; frame: number }[] } = {}): PeerRun {
  const errors = more.errors ?? [];
  const report = {
    scene: "res://main.tscn",
    warnings: [],
    diagnostics: errors.map((e) => ({ severity: "error", source: "script", file: "res://a.gd", line: 1, message: e.message })),
    errorFrames: errors.map((e) => ({ frame: e.frame, file: "res://a.gd", line: 1, message: e.message })),
    data: [
      ...(name === "server" ? [] : [{ event: "connected_to_server", id: 0, at: more.at ?? 42 }]),
      { state: "before", values: more.before ?? end },
      { state: "end", values: end, online: more.online ?? true, id: more.id ?? (name === "server" ? 1 : 7), peers: more.peers ?? [], frame: 320 },
    ],
    exit: { code: 0, timedOut: false },
  };
  return { name, report: report as unknown as PlayReport, ...(more.gone ? { gone: more.gone } : {}) };
}

describe("what the instances hold at the end", () => {
  it("is ok when all agree, and leaves out what still moves", () => {
    const r = judge([run("server", { "S.score": "3", "P:position": "Vector2(9, 0)" }, { before: { "S.score": "3", "P:position": "Vector2(5, 0)" }, peers: [7] }), run("client1", { "S.score": "3", "P:position": "Vector2(8, 0)" })], NETWORK, 300, ["S.score"]);
    expect(r).toMatchObject({ ok: true, agreed: 1, moving: ["P:position"], differences: [] });
  });

  it("names the client that differs, with the advice for who joined late or changed it alone", () => {
    const late = judge([run("server", { "S.score": "3" }, { peers: [7, 8] }), run("client1", { "S.score": "3" }), run("client2", { "S.score": "0" }, { at: 160, id: 8 })], NETWORK, 300, ["S.score"]);
    expect(formatNetplay(late)).toContain("error S.score is 3 on the server, 0 on client2");
    expect(formatNetplay(late)).toContain("who joins later");
    const alone = judge([run("server", { "S.score": "3" }, { peers: [7] }), run("client1", { "S.score": "9" })], NETWORK, 300, ["S.score"]);
    expect(formatNetplay(alone)).toContain("change shared state on the server only");
  });

  it("does not compare who left, but says when the server still lists it", () => {
    const gone = (peers: number[]) => judge([run("server", { "S.score": "3" }, { peers }), run("client1", { "S.score": "0" }, { gone: "left", online: false })], NETWORK, 300, ["S.score"]);
    expect(gone([])).toMatchObject({ ok: true, differences: [] });
    expect(gone([7]).problems).toEqual(["the server still lists a client that left"]);
  });

  it("reports who lost its connection, and no errors of the instances closing", () => {
    const r = judge([run("server", {}), run("client1", {}, { online: false, errors: [{ message: "real", frame: 90 }, { message: "closing", frame: 330 }] })], NETWORK, 300, []);
    expect(r.problems[0]).toMatch(/client1 lost its connection/);
    expect(r.peers[1]!.errors).toEqual(["res://a.gd:1: real"]);
  });
});

describe("godotwright netplay", () => {
  it("refuses what it cannot test, before it starts Godot", async () => {
    const root = tempFolder("gw-netplay-");
    writeFileSync(join(root, "project.godot"), "config_version=5\n");
    const base = { host: "Net.host({port})", join: 'Net.join("127.0.0.1", {port})' };
    await expect(netplayReport(root, { ...base, clients: 9 })).rejects.toThrow(/1 to 7/);
    await expect(netplayReport(root, { ...base, loss: 80 })).rejects.toThrow(/percentage/);
    await expect(netplayReport(root, { host: "Net.host()", join: "Net.join()", latency: 50 })).rejects.toThrow(/\{port\}/);
    await expect(netplayReport(root, { ...base, steps: ["client1 299 leave"] })).rejects.toThrow(/more frames/);
  });
});
