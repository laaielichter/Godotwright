import { createSocket, type RemoteInfo, type Socket } from "node:dgram";
import { connect, createServer, type Server, type Socket as TcpSocket } from "node:net";

/**
 * A bad network on this machine: listens on a port of its own and passes everything on to the server's port and back,
 * late, in a changing order or not at all. UDP for ENet and WebRTC, TCP on the same port for WebSocket (which has no
 * loss: TCP sends again, so a lost packet there is only delay).
 */
export interface NetworkConditions {
  /** One-way delay in ms. */
  latency: number;
  /** Up to this many ms more, different for each packet. */
  jitter: number;
  /** Share of UDP packets that never arrive, 0 to 1. */
  loss: number;
}

const HOST = "127.0.0.1";

/** Numbers from 0 to 1 that are the same for the same seed (mulberry32). */
export function randomFrom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Proxy {
  readonly counts = { passed: 0, lost: 0 };
  private cutUntil = 0;
  private closed = false;
  private readonly upstream = new Map<string, Socket>();
  private readonly tcp = new Set<TcpSocket>();
  private readonly timers = new Set<NodeJS.Timeout>();

  private constructor(
    readonly port: number,
    private readonly front: Socket,
    private readonly tcpServer: Server,
    private readonly target: number,
    private readonly net: NetworkConditions,
    private readonly random: () => number,
  ) {
    front.on("message", (data, from) => this.pass(data, () => this.back(from), (d) => this.toServer(from, d)));
    front.on("error", () => {});
    tcpServer.on("connection", (client) => this.tunnel(client));
  }

  static async open(target: number, net: NetworkConditions, seed: number): Promise<Proxy> {
    // The UDP and the TCP side need the same number; another program may hold one of them, so try a few.
    for (let tries = 0; ; tries++) {
      const front = await bindUdp(0);
      const port = front.address().port;
      try {
        return new Proxy(port, front, await listenTcp(port), target, net, randomFrom(seed));
      } catch (error) {
        front.close();
        if (tries >= 20) throw error;
      }
    }
  }

  /** Nothing gets through for so long, in either direction. */
  cut(ms: number): void {
    this.cutUntil = Date.now() + ms;
  }

  private get isCut(): boolean {
    return Date.now() < this.cutUntil;
  }

  private delay(): number {
    return this.net.latency + this.random() * this.net.jitter;
  }

  private later(ms: number, run: () => void): void {
    if (ms <= 0) return run();
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      if (!this.closed) run();
    }, ms);
    this.timers.add(timer);
  }

  private pass(data: Buffer, prepare: () => void, send: (data: Buffer) => void): void {
    if (this.closed) return;
    if (this.isCut || this.random() < this.net.loss) {
      this.counts.lost++;
      return;
    }
    this.counts.passed++;
    prepare();
    this.later(this.delay(), () => send(data));
  }

  /** The socket that stands for this client at the server, so the server sees each client as an address of its own. */
  private back(from: RemoteInfo): Socket {
    const key = `${from.address}:${from.port}`;
    const known = this.upstream.get(key);
    if (known) return known;
    const socket = createSocket("udp4");
    this.upstream.set(key, socket);
    socket.on("error", () => {});
    socket.on("message", (data) => this.pass(data, () => {}, (d) => this.front.send(d, from.port, from.address, () => {})));
    return socket;
  }

  private toServer(from: RemoteInfo, data: Buffer): void {
    this.back(from).send(data, this.target, HOST, () => {});
  }

  private tunnel(client: TcpSocket): void {
    const server = connect(this.target, HOST);
    for (const [a, b] of [
      [client, server],
      [server, client],
    ] as const) {
      this.tcp.add(a);
      let free = 0;
      // Two timers for the same millisecond may go off in either order, so each sends the oldest piece that waits.
      const waiting: Buffer[] = [];
      a.on("data", (data) => {
        // In order, as TCP is; a cut holds everything back until it is over.
        const at = Math.max(free, Math.max(Date.now(), this.cutUntil) + this.delay());
        free = at;
        this.counts.passed++;
        waiting.push(data);
        this.later(at - Date.now(), () => {
          const next = waiting.shift();
          if (next && b.writable) b.write(next);
        });
      });
      a.on("error", () => b.destroy());
      a.on("close", () => {
        this.tcp.delete(a);
        this.later(Math.max(0, free - Date.now()) + 5, () => b.end());
      });
    }
  }

  close(): void {
    this.closed = true;
    for (const t of this.timers) clearTimeout(t);
    for (const s of this.upstream.values()) s.close();
    for (const s of this.tcp) s.destroy();
    this.front.close();
    this.tcpServer.close();
  }
}

export function bindUdp(port: number): Promise<Socket> {
  return new Promise((done, fail) => {
    const socket = createSocket("udp4");
    socket.once("error", fail);
    socket.bind(port, HOST, () => {
      socket.off("error", fail);
      done(socket);
    });
  });
}

function listenTcp(port: number): Promise<Server> {
  return new Promise((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen(port, HOST, () => {
      server.off("error", fail);
      server.on("error", () => {});
      done(server);
    });
  });
}

/** A port that nothing uses, for UDP and TCP. */
export async function freePort(): Promise<number> {
  for (let tries = 0; ; tries++) {
    const socket = await bindUdp(0);
    const port = socket.address().port;
    try {
      const server = await listenTcp(port);
      await new Promise((done) => server.close(done));
      return port;
    } catch (error) {
      if (tries >= 20) throw error;
    } finally {
      socket.close();
    }
  }
}
