import { EventEmitter } from "node:events";
import { createServer, type Server, type Socket } from "node:net";
import { decodeVariant, encodeVariant, type GodotValue } from "./variant.js";

/**
 * The editor's side of Godot's remote debugger (core/debugger/remote_debugger.cpp): Godot is started with
 * `--remote-debug tcp://127.0.0.1:<port>` and connects to this. One packet is a length and a Variant,
 * `[message, thread, data]`. While the game is stopped it answers questions about its stack; `stop` tells when.
 */

/** A packet Godot sends is at most 8 MiB (RemoteDebuggerPeerTCP); more is not Godot. */
const MAX_PACKET = 16 * 1024 * 1024;

export interface StackEntry {
  file: string;
  line: number;
  func: string;
}

export type Scope = "local" | "member" | "global";
/** Variant::OBJECT. */
const OBJECT = 24;
const SCOPES: Scope[] = ["local", "member", "global"];

export interface StackVariable {
  name: string;
  scope: Scope;
  value: GodotValue;
  /** The variable holds an object, or held one that is gone: Godot sends both as nothing. */
  object: boolean;
}

/** The game stands still: at a breakpoint, after a step, or at an error. */
export interface StopEvent {
  /** Godot's words: "Breakpoint" at a breakpoint and after a step, else the error. */
  reason: string;
  /** False at a parse error, where the script cannot go on. */
  canContinue: boolean;
  thread: number;
}

/** One function in the script profiler's report of a frame. */
export interface FunctionTime {
  /** `res://player.gd::12::Player.move`. */
  signature: string;
  calls: number;
  /** Seconds. */
  self: number;
  total: number;
}

export interface FrameProfile {
  frame: number;
  /** Seconds in scripts on this frame. */
  scriptTime: number;
  functions: FunctionTime[];
}

export class DebugLinkError extends Error {}

interface Waiter {
  message: string;
  /** Takes the data; true when it is complete. */
  take: (data: GodotValue[]) => boolean;
  fail: (error: Error) => void;
}

const asNumber = (v: GodotValue | undefined): number => (v && "value" in v && typeof v.value !== "string" ? Number(v.value) : 0);
const asText = (v: GodotValue | undefined): string => (v && "value" in v ? String(v.value) : "");

/**
 * Events: "stop" (StopEvent), "frame" (number: the runner script's frame), "profile" (FrameProfile), "close".
 */
export class DebugLink extends EventEmitter {
  private socket: Socket | undefined;
  private rest: Buffer = Buffer.alloc(0);
  private readonly waiters: Waiter[] = [];
  private readonly signatures = new Map<number, string>();
  private readonly early: Buffer[] = [];
  private closed = false;
  /** The thread that stands still, or the main thread. */
  private thread = 1;
  /** Other threads that stopped while one was being looked at. */
  private readonly queued: StopEvent[] = [];
  stopped: StopEvent | undefined;

  private constructor(private readonly server: Server) {
    super();
  }

  static open(): Promise<DebugLink> {
    return new Promise((resolve, reject) => {
      const server = createServer();
      const link = new DebugLink(server);
      server.on("connection", (socket) => link.connect(socket));
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve(link));
    });
  }

  get port(): number {
    const address = this.server.address();
    return typeof address === "object" && address ? address.port : 0;
  }

  get connected(): boolean {
    return this.socket !== undefined && !this.closed;
  }

  private connect(socket: Socket): void {
    // One game per link: anything else that finds the port is turned away.
    if (this.socket) {
      socket.destroy();
      return;
    }
    this.socket = socket;
    socket.setNoDelay(true);
    for (const packet of this.early.splice(0)) socket.write(packet);
    socket.on("data", (chunk: Buffer) => {
      try {
        this.read(chunk);
      } catch (error) {
        this.end(error instanceof Error ? error : new Error(String(error)));
      }
    });
    socket.on("error", () => this.end());
    socket.on("close", () => this.end());
  }

  private end(error?: Error): void {
    if (this.closed) return;
    this.closed = true;
    this.stopped = undefined;
    this.socket?.destroy();
    for (const w of this.waiters.splice(0)) w.fail(new DebugLinkError(error ? `the debugger connection broke: ${error.message}` : "the game ended"));
    this.emit("close");
  }

  /** Stops listening; a game that is still connected goes on without a debugger. */
  close(): void {
    this.end();
    this.server.close();
  }

  private read(chunk: Buffer): void {
    this.rest = this.rest.length ? Buffer.concat([this.rest, chunk]) : chunk;
    while (this.rest.length >= 4) {
      const length = this.rest.readUInt32LE(0);
      if (length > MAX_PACKET) throw new DebugLinkError(`a packet of ${length} bytes is not Godot's`);
      if (this.rest.length < 4 + length) return;
      const packet = this.rest.subarray(4, 4 + length);
      this.rest = this.rest.subarray(4 + length);
      let message: GodotValue;
      try {
        message = decodeVariant(packet);
      } catch {
        // A value this reader does not know: the packet is lost, the connection is not.
        continue;
      }
      if (!("items" in message)) continue;
      const [name, thread, data] = message.items;
      this.take(asText(name), asNumber(thread), data && "items" in data ? data.items : []);
    }
  }

  private take(name: string, thread: number, data: GodotValue[]): void {
    const at = this.waiters.findIndex((w) => w.message === name);
    if (at >= 0) {
      if (this.waiters[at]!.take(data)) this.waiters.splice(at, 1);
      return;
    }
    switch (name) {
      case "debug_enter": {
        const stop: StopEvent = { canContinue: asNumber(data[0]) !== 0, reason: asText(data[1]), thread: asNumber(data[3]) || thread };
        if (this.stopped) this.queued.push(stop);
        else this.halt(stop);
        return;
      }
      case "godotwright:frame":
        this.emit("frame", asNumber(data[0]));
        return;
      case "servers:function_signature":
        this.signatures.set(asNumber(data[1]), asText(data[0]));
        return;
      case "servers:profile_frame":
        this.profile(data);
        return;
      default:
        return;
    }
  }

  private halt(stop: StopEvent): void {
    this.stopped = stop;
    this.thread = stop.thread;
    this.emit("stop", stop);
  }

  /** ServersDebugger::ServersProfilerFrame: six times, the servers' own lists, then the script functions. */
  private profile(data: GodotValue[]): void {
    let at = 6;
    const servers = asNumber(data[at++]);
    for (let i = 0; i < servers; i++) {
      at++;
      const size = asNumber(data[at++]);
      at += size;
    }
    const size = asNumber(data[at++]);
    const functions: FunctionTime[] = [];
    // Five numbers per function: signature, calls, self, total, internal (native calls).
    for (let i = 0; i + 4 < size; i += 5) {
      const signature = this.signatures.get(asNumber(data[at + i])) ?? "";
      functions.push({ signature, calls: asNumber(data[at + i + 1]), self: asNumber(data[at + i + 2]), total: asNumber(data[at + i + 3]) });
    }
    this.emit("profile", { frame: asNumber(data[0]), scriptTime: asNumber(data[5]), functions } satisfies FrameProfile);
  }

  /** Sends a message; one sent before Godot has connected goes out when it does. */
  send(message: string, data: (string | number | boolean | (string | number | boolean)[])[] = []): void {
    const body = encodeVariant([message, this.stopped ? this.thread : 1, data]);
    const length = Buffer.alloc(4);
    length.writeUInt32LE(body.length);
    const packet = Buffer.concat([length, body]);
    if (this.closed) return;
    if (this.socket) this.socket.write(packet);
    else this.early.push(packet);
  }

  private ask<T>(message: string, data: (string | number)[], answers: { on: string; take: (data: GodotValue[]) => T | undefined }, timeoutMs = 10_000): Promise<T> {
    if (this.closed) return Promise.reject(new DebugLinkError("the game ended"));
    if (!this.stopped) return Promise.reject(new DebugLinkError("the game is running: it answers only while it stands still"));
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        const at = this.waiters.indexOf(waiter);
        if (at >= 0) this.waiters.splice(at, 1);
        reject(new DebugLinkError(`the game did not answer ${message}`));
      }, timeoutMs);
      const waiter: Waiter = {
        message: answers.on,
        take: (d) => {
          const result = answers.take(d);
          if (result === undefined) return false;
          clearTimeout(timer);
          resolve(result);
          return true;
        },
        fail: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      };
      this.waiters.push(waiter);
      this.send(message, data);
    });
  }

  /** The call stack, innermost first. */
  stack(): Promise<StackEntry[]> {
    return this.ask("get_stack_dump", [], {
      on: "stack_dump",
      take: (data) => {
        const out: StackEntry[] = [];
        for (let i = 1; i + 2 < data.length; i += 3) out.push({ file: asText(data[i]), line: asNumber(data[i + 1]), func: asText(data[i + 2]) });
        return out;
      },
    });
  }

  /** The variables of one stack frame. */
  async variables(level: number): Promise<StackVariable[]> {
    const out: StackVariable[] = [];
    let expected = -1;
    let listen: Waiter | undefined;
    // The count comes first, then one message per variable.
    const all = new Promise<StackVariable[]>((resolve, reject) => {
      listen = {
        message: "stack_frame_var",
        take: (data) => {
          out.push({ name: asText(data[0]), scope: SCOPES[asNumber(data[1])] ?? "local", value: data[3] ?? { type: "Nil" }, object: asNumber(data[2]) === OBJECT });
          if (expected < 0 || out.length < expected) return false;
          resolve(out);
          return true;
        },
        fail: reject,
      };
      this.waiters.push(listen);
    });
    all.catch(() => {});
    const drop = () => {
      const at = this.waiters.indexOf(listen!);
      if (at >= 0) this.waiters.splice(at, 1);
    };
    try {
      // Kept as it arrives: the variables can come in the same piece as their count.
      await this.ask("get_stack_frame_vars", [level], { on: "stack_frame_vars", take: (data) => (expected = asNumber(data[0])) });
    } catch (error) {
      drop();
      throw error;
    }
    if (out.length >= expected) {
      drop();
      return out;
    }
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        all,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new DebugLinkError("the game did not send all of its variables")), 10_000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
      drop();
    }
  }

  /** What an expression gives in a stack frame (Godot 4.4 and later). A failed one gives null. */
  evaluate(expression: string, level: number): Promise<GodotValue> {
    return this.ask("evaluate", [expression, level], { on: "evaluation_return", take: (data) => data[3] ?? { type: "Nil" } });
  }

  /** Sets or clears a breakpoint; the game must stand still. */
  breakpoint(file: string, line: number, on: boolean): void {
    this.send(this.stopped ? "breakpoint" : "core:breakpoint", [file, line, on]);
  }

  /** Lets the game go on: to the next breakpoint, into the next line, or over it. */
  go(how: "continue" | "step" | "next"): void {
    this.send(how);
    // What Godot sends from here on is about the next stop.
    this.stopped = undefined;
    const next = this.queued.shift();
    if (next) this.halt(next);
  }

  /** Stops the game at the next line it runs. */
  pause(): void {
    this.send("core:break");
  }

  /** The script profiler: Godot then sends every frame's functions, slowest first. */
  profiler(on: boolean, functions = 32): void {
    this.send("profiler:servers", on ? [true, [functions, false]] : [false, []]);
  }
}
