import type { Diagnostic } from "../check/log.js";
import { findGodot, runGodot } from "../check/godot.js";
import { sameValue, watchParts } from "../play/calls.js";
import { playScene, PlayError, type PlayReport } from "../play/play.js";
import { projectRootOf } from "../scan/scan.js";
import { actionSteps, netDriver, planSteps, RATE, SETTLE, type NetStep } from "./driver.js";
import { bindUdp, freePort, Proxy, type NetworkConditions } from "./proxy.js";

/**
 * godot_netplay: a multiplayer game tested with itself. Starts a server and clients as Godot processes of their own on
 * this machine, with a bad network between them (delay, jitter, loss, a broken connection), plays the steps of each and
 * compares at the end what every instance holds with what the server holds.
 */

export interface NetplayOptions {
  godot?: string;
  scene?: string;
  /** How the server starts: "Net.host({port})", or a timeline such as "5 click Menu/Host". */
  host: string;
  /** How a client joins: "Net.join(\"127.0.0.1\", {port})". */
  join: string;
  /** 1 to 7 clients (default 2). */
  clients?: number;
  /** The last client joins halfway, when the game is already going on. */
  late?: boolean;
  /** Steps of the instances: "client1 90 hold right 30", "server 60 Game.start()", "client2 150 leave". */
  steps?: string[];
  /** Values every instance must agree on: "GameState.score". */
  watch?: string[];
  /** Length in frames of 1/60 s (default 300, five seconds). */
  frames?: number;
  latency?: number;
  jitter?: number;
  /** Percent of the packets that get lost, 0 to 50. */
  loss?: number;
  seed?: number;
  timeoutMs?: number;
}

export interface NetEvent {
  event: string;
  id: number;
  at: number;
}

export interface PeerReport {
  name: string;
  id: number;
  online: boolean;
  /** Ids this instance sees. */
  peers: number[];
  events: NetEvent[];
  errors: string[];
  exit?: string;
  /** Left or was cut off by a step, so it is not compared. */
  gone?: "left" | "cut";
}

export interface NetDifference {
  what: string;
  server: string;
  others: { name: string; value: string }[];
}

export interface NetplayReport {
  scene: string;
  ok: boolean;
  network: NetworkConditions & { lost: number; passed: number };
  frames: number;
  peers: PeerReport[];
  problems: string[];
  differences: NetDifference[];
  /** How many values were compared and agreed. */
  agreed: number;
  /** Values that were still changing at the end, so they were not compared. */
  moving: string[];
  notes: string[];
}

interface State {
  state: "before" | "end";
  values: Record<string, string>;
  online?: boolean;
  id?: number;
  peers?: number[];
  frame?: number;
}

export interface PeerRun {
  name: string;
  report: PlayReport;
  gone?: "left" | "cut";
}

export async function netplayReport(path: string, options: NetplayOptions): Promise<NetplayReport> {
  const root = projectRootOf(path);
  const count = options.clients ?? 2;
  if (!(Number.isInteger(count) && count >= 1 && count <= 7)) throw new PlayError("clients must be 1 to 7");
  const frames = options.frames ?? 300;
  if (!(Number.isInteger(frames) && frames >= 120 && frames <= 36_000)) throw new PlayError("frames must be a whole number from 120 to 36000 (60 is one second)");
  const net: NetworkConditions = { latency: options.latency ?? 0, jitter: options.jitter ?? 0, loss: (options.loss ?? 0) / 100 };
  if (!(net.latency >= 0 && net.latency <= 2000 && net.jitter >= 0 && net.jitter <= 2000)) throw new PlayError("latency and jitter are in ms, 0 to 2000");
  if (!(net.loss >= 0 && net.loss <= 0.5)) throw new PlayError("loss is a percentage from 0 to 50");
  const watch = options.watch ?? [];
  for (const w of watch) if (!watchParts(w)) throw new PlayError(`cannot read the watched value "${w}": write it as <Autoload or Node/Path>.<property>, e.g. "GameState.score"`);
  const steps = options.steps ?? [];
  if (!options.join.includes("{port}") || !options.host.includes("{port}")) {
    if (net.latency || net.jitter || net.loss || steps.some((s) => /\bcut\b/.test(s)))
      throw new PlayError('a bad network needs {port} in `host` and `join`, so that it can stand between them, e.g. "Net.host({port})" and "Net.join(\\"127.0.0.1\\", {port})"');
  }

  const names = ["server", ...Array.from({ length: count }, (_, i) => `client${i + 1}`)];
  const serverPort = await freePort();
  const proxies = new Map<string, Proxy>();
  const control = await bindUdp(0);
  try {
    for (const [i, name] of names.entries()) if (i) proxies.set(name, await Proxy.open(serverPort, net, (options.seed ?? 1) * 1000 + i));
    const ports = Object.fromEntries(names.map((n) => [n, proxies.get(n)?.port ?? serverPort]));
    const plan = planSteps(steps, names, ports, frames);
    for (const [i, name] of names.entries()) {
      const at = i === 0 ? 5 : options.late && i === count ? Math.floor(frames / 2) : 40;
      const first = actionSteps(i ? options.join : options.host, at, ports[name]!);
      // A timeline of its own frames is moved to where this instance joins.
      const shift = first.some((s) => s.kind === "call") ? 0 : at;
      plan[name]!.unshift(...first.map((s) => ({ ...s, frame: s.frame + shift })));
      const last = Math.max(...plan[name]!.map((s) => s.frame));
      if (last > frames - SETTLE) throw new PlayError(`${name} still does something on frame ${last}; the state is compared from frame ${frames - SETTLE}: give more frames`);
    }

    const ready = new Set<string>();
    const done = new Set<string>();
    const address = new Map<string, number>();
    const ended = new Set<string>();
    const tell = (word: string, name?: string) => {
      for (const [n, port] of address) if (!name || n === name) control.send(word, port, "127.0.0.1", () => {});
    };
    const finish = () => {
      if (names.every((n) => done.has(n) || ended.has(n))) tell("bye");
    };
    control.on("message", (data, from) => {
      let said: unknown;
      try {
        said = JSON.parse(data.toString("utf8"));
      } catch {
        return;
      }
      if (!Array.isArray(said) || !names.includes(said[0] as string)) return;
      const [name, word, value] = said as [string, string, number?];
      address.set(name, from.port);
      if (word === "cut") proxies.get(name)?.cut(((value ?? frames) / RATE) * 1000);
      if (word === "ready") {
        ready.add(name);
        // An instance that is already gone will never be ready: the others end.
        if (ended.size) tell("bye");
        else if (ready.size === names.length) tell("go");
      }
      if (word === "done") {
        done.add(name);
        finish();
      }
    });

    const bin = findGodot(options.godot);
    const timeoutMs = options.timeoutMs ?? 120_000 + (frames / RATE) * 1000;
    await runGodot(bin, ["--headless", "--path", root, "--import"], { cwd: root, timeoutMs });
    const runs = await Promise.all(
      names.map(async (name): Promise<PeerRun> => {
        const report = await playScene(root, {
          godot: bin,
          ...(options.scene ? { scene: options.scene } : {}),
          import: false,
          isolateUserData: true,
          realtime: true,
          runName: name,
          trace: true,
          // The control port ends the run; these are only the limit of one that is never told to.
          frames: 100_000,
          every: 100_000,
          timeoutMs,
          driver: netDriver({ name, steps: plan[name]! }, control.address().port, frames, watch),
        });
        ended.add(name);
        // One that is gone before the end: do not let the others wait for it.
        if (!done.has(name) && ready.size < names.length) tell("bye");
        finish();
        return { name, report, ...goneBy(plan[name]!, frames) };
      }),
    );
    const total = [...proxies.values()].reduce((a, p) => ({ lost: a.lost + p.counts.lost, passed: a.passed + p.counts.passed }), { lost: 0, passed: 0 });
    return judge(runs, { ...net, ...total }, frames, watch);
  } finally {
    control.close();
    for (const p of proxies.values()) p.close();
  }
}

/** Whether the steps of an instance end its connection for good. */
function goneBy(steps: NetStep[], frames: number): { gone?: "left" | "cut" } {
  if (steps.some((s) => s.kind === "leave")) return { gone: "left" };
  if (steps.some((s) => s.kind === "cut" && s.frame + s.frames >= frames)) return { gone: "cut" };
  return {};
}

/** Compares what the instances held at the end. */
export function judge(runs: PeerRun[], network: NetplayReport["network"], frames: number, watch: string[]): NetplayReport {
  const problems: string[] = [];
  const notes: string[] = [];
  const states = new Map<string, { before?: State; end?: State }>();
  const peers = runs.map(({ name, report, gone }): PeerReport => {
    const data = (report.data ?? []) as (Partial<State> & Partial<NetEvent> & { missing?: string; node?: boolean })[];
    const end = data.find((d) => d.state === "end") as State | undefined;
    states.set(name, { before: data.find((d) => d.state === "before") as State | undefined, end });
    const missing = data.find((d) => d.missing);
    if (missing) throw new PlayError(`${name}: ${missing.missing} cannot be called: ${missing.node ? "the node has no such method" : "there is no such autoload or node"}`);
    const at = new Map((report.errorFrames ?? []).map((e) => [`${e.file}|${e.line}|${e.message}`, e.frame]));
    // What goes wrong once the state was read is the instances closing one after the other.
    const errors = report.diagnostics.filter((d) => d.severity === "error" && (end?.frame === undefined || (at.get(`${d.file}|${d.line}|${d.message}`) ?? 0) <= end.frame)).map(where);
    const exit = !end ? (report.exit?.timedOut ? "it hung" : report.exit?.signal || report.exit?.code ? `it crashed (${report.exit.signal ?? `exit code ${report.exit.code}`})` : "it stopped early") : undefined;
    for (const w of report.warnings) notes.push(`${name}: ${w}`);
    return {
      name,
      id: end?.id ?? 0,
      online: end?.online ?? false,
      peers: end?.peers ?? [],
      events: data.filter((d) => d.event).map((d) => ({ event: d.event!, id: d.id!, at: d.at! })),
      errors: [...new Set(errors)],
      ...(exit ? { exit } : {}),
      ...(gone ? { gone } : {}),
    };
  });
  const [server, ...clients] = peers as [PeerReport, ...PeerReport[]];
  for (const p of peers) if (p.exit) problems.push(`${p.name} did not reach the end: ${p.exit}`);
  if (!server.online && !server.exit) problems.push("the server is not hosting at the end: check that `host` sets multiplayer.multiplayer_peer");
  for (const c of clients) {
    if (c.exit) continue;
    const joined = c.events.some((e) => e.event === "connected_to_server");
    if (!joined) problems.push(`${c.name} never connected${c.events.some((e) => e.event === "connection_failed") ? " (connection_failed)" : ""}`);
    else if (!c.online && !c.gone) problems.push(`${c.name} lost its connection on frame ${c.events.find((e) => e.event === "server_disconnected")?.at ?? "?"}`);
  }
  // The server knows a client that left or was cut off by its id from before: the one it lists beside those still there.
  const known = new Set(clients.filter((c) => c.online).map((c) => c.id));
  const ghosts = server.peers.filter((id) => !known.has(id));
  if (ghosts.length && clients.some((c) => c.gone === "left")) problems.push(`the server still lists ${ghosts.length === 1 ? "a client" : `${ghosts.length} clients`} that left`);
  if (ghosts.length && clients.some((c) => c.gone === "cut")) notes.push("the server has not noticed the cut yet (ENet needs 5 to 30 seconds): give more frames to test what happens then");

  const values = (name: string) => states.get(name)?.end?.values ?? {};
  const settled = (name: string, key: string) => sameValue(values(name)[key] ?? "", states.get(name)?.before?.values[key] ?? "");
  const compared = clients.filter((c) => c.online && !c.gone);
  const differences: NetDifference[] = [];
  const moving = new Set<string>();
  let agreed = 0;
  const truth = values("server");
  for (const [key, value] of Object.entries(truth)) {
    const others = compared.filter((c) => {
      const theirs = values(c.name)[key];
      // A synchronizer or spawner that is not there: the spawner's list of nodes says so already.
      if (theirs === undefined || sameValue(value, theirs)) return false;
      if (settled("server", key) && settled(c.name, key)) return true;
      moving.add(key);
      return false;
    });
    if (others.length) differences.push({ what: key, server: value, others: others.map((c) => ({ name: c.name, value: values(c.name)[key]! })) });
    else if (compared.length && !moving.has(key)) agreed++;
  }
  if (!watch.length) notes.push("no `watch`: only what MultiplayerSpawner and MultiplayerSynchronizer nodes handle was compared; name the values your RPCs change");
  const ok = !problems.length && !differences.length && !peers.some((p) => p.errors.length);
  return { scene: runs[0]!.report.scene, ok, network, frames, peers, problems, differences, agreed, moving: [...moving], notes: [...new Set(notes)] };
}

const where = (d: Diagnostic) => `${d.file ? `${d.file}${d.line ? `:${d.line}` : ""}: ` : ""}${d.message}`;

export function formatNetplay(r: NetplayReport): string {
  const n = r.network;
  const bad = [n.latency || n.jitter ? `${n.latency}${n.jitter ? `-${n.latency + n.jitter}` : ""} ms one way` : "", n.loss ? `${Math.round(n.loss * 100)}% loss` : ""].filter(Boolean).join(", ");
  const out = [`netplay ${r.scene}: ${r.ok ? "ok" : "problems"}; a server and ${r.peers.length - 1} client${r.peers.length === 2 ? "" : "s"}, ${(r.frames / RATE).toFixed(1)} s, ${bad || "a perfect network"}${n.passed + n.lost ? ` (${n.passed} packets, ${n.lost} lost)` : ""}`];
  for (const p of r.peers) {
    const joined = p.events.find((e) => e.event === "connected_to_server");
    out.push(`${p.name}: ${p.exit ?? (p.gone ?? (p.online ? `id ${p.id}, sees ${p.peers.length} other${p.peers.length === 1 ? "" : "s"}` : "offline"))}${joined ? `, connected on frame ${joined.at}` : ""}`);
  }
  for (const p of r.problems) out.push(`error ${p}`);
  const errors = new Map<string, string[]>();
  for (const p of r.peers) for (const e of p.errors) errors.set(e, [...(errors.get(e) ?? []), p.name]);
  for (const [e, who] of errors) out.push(`error ${who.join(", ")}: ${e}`);
  for (const d of r.differences) out.push(`error ${d.what} is ${d.server} on the server, ${d.others.map((o) => `${o.value} on ${o.name}`).join(", ")}`);
  if (r.differences.length) {
    const joined = (name: string) => r.peers.find((p) => p.name === name)?.events.find((e) => e.event === "connected_to_server")?.at ?? 0;
    const first = Math.min(...r.peers.slice(1).map((p) => joined(p.name) || Infinity));
    const late = r.differences.every((d) => d.others.every((o) => joined(o.name) > first + 60));
    out.push(
      late
        ? "fix: who joins later gets nothing of what RPCs changed before: send it the state when it connects (peer_connected on the server, then rpc_id), or put the value in a MultiplayerSynchronizer"
        : 'fix: change shared state on the server only and send it to all (@rpc("authority", "call_local", "reliable")), or put the value in a MultiplayerSynchronizer',
    );
  }
  if (r.agreed) out.push(`${r.agreed} value${r.agreed === 1 ? "" : "s"} the same on every instance`);
  if (r.moving.length) out.push(`not compared, still changing at the end: ${r.moving.slice(0, 5).join(", ")}${r.moving.length > 5 ? `, and ${r.moving.length - 5} more` : ""} (let them come to rest, or give more frames)`);
  for (const note of r.notes) out.push(`note: ${note}`);
  return `${out.join("\n")}\n`;
}
