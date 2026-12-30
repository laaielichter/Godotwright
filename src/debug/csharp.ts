import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { onPath } from "../check/godot.js";
import { encodeMessage, MessageReader } from "../lsp/jsonrpc.js";
import { trackProcess } from "../lsp/server.js";
import { PlayError } from "../play/play.js";
import type { Scripts } from "./breakpoints.js";
import { DebugLinkError, type StackEntry, type StopEvent } from "./link.js";
import type { Shown } from "./run.js";

/** The Debug Adapter Protocol over netcoredbg's stdin and stdout. Only exceptions stop C# code. */
type Message =
  | { type: "response"; request_seq: number; success: boolean; message?: string; body: unknown }
  | { type: "event"; event: string; body: { reason: string; text?: string; threadId: number } };

interface Frame {
  id: number;
  name: string;
  line: number;
  source?: { path?: string };
}

export function netcoredbg(): string {
  const bin = onPath("netcoredbg");
  if (!bin) throw new PlayError("To debug C# exceptions, install netcoredbg from https://github.com/Samsung/netcoredbg/releases and put its folder on PATH. Use the .NET build of Godot and build the project with dotnet build.");
  return bin;
}

export class CSharpLink {
  private readonly child: ChildProcessWithoutNullStreams;
  /** On Windows the adapter can hold the project's PDB open until the process actually exits. */
  private readonly exited: Promise<void>;
  private seq = 0;
  private readonly pending = new Map<number, { resolve: (body: unknown) => void; reject: (error: Error) => void }>();
  private closed?: Error;
  private frames: number[] = [];
  private readonly values = new Map<number, Shown[]>();
  stopped?: StopEvent & { exception: boolean };

  constructor(bin: string, wake: () => void) {
    const child = spawn(bin, ["--interpreter=vscode"], { windowsHide: true });
    this.child = child;
    this.exited = new Promise((resolve) => child.once("close", () => resolve()));
    trackProcess(child);
    const reader = new MessageReader<Message>();
    child.stderr.resume();
    child.on("error", (e) => this.close(new DebugLinkError(`could not start netcoredbg: ${e.message}`)));
    child.stdin.on("error", () => this.close());
    child.stdout.on("error", () => this.close());
    child.stdout.on("close", () => this.close());
    child.stdout.on("data", (chunk: Buffer) => {
      for (const msg of reader.push(chunk)) {
        if (msg.type === "response") {
          const pending = this.pending.get(msg.request_seq);
          if (msg.success) pending?.resolve(msg.body);
          else pending?.reject(new DebugLinkError(`netcoredbg: ${msg.message}`));
        } else if (msg.event === "stopped") {
          this.stopped = { exception: msg.body.reason === "exception", thread: msg.body.threadId, reason: msg.body.text ?? "C# exception", canContinue: true };
          wake();
        }
      }
    });
  }

  close(error = new DebugLinkError("netcoredbg closed the connection")): Promise<void> {
    if (this.closed) return this.exited;
    this.closed = error;
    for (const request of this.pending.values()) request.reject(error);
    this.child.kill();
    return this.exited;
  }

  private async request<T>(command: string, args: object = {}): Promise<T> {
    if (this.closed) throw this.closed;
    const seq = ++this.seq;
    let timer: NodeJS.Timeout | undefined;
    try {
      return await new Promise<T>((resolve, reject) => {
        timer = setTimeout(() => reject(new DebugLinkError(`netcoredbg did not answer ${command}`)), 10_000);
        this.pending.set(seq, { resolve: (body) => resolve(body as T), reject });
        this.child.stdin.write(encodeMessage({ type: "request", seq, command, arguments: args }));
      });
    } finally {
      clearTimeout(timer);
      this.pending.delete(seq);
    }
  }

  async attach(processId: number): Promise<void> {
    await this.request("initialize", { adapterID: "coreclr", pathFormat: "path", linesStartAt1: true, columnsStartAt1: true });
    await this.request("attach", { processId, justMyCode: true });
    // Godot catches exceptions at the managed callback boundary. Stop only when they escape the game's own code.
    await this.request("setExceptionBreakpoints", { filters: ["user-unhandled"] });
    await this.request("configurationDone");
  }

  async stack(scripts: Scripts): Promise<StackEntry[]> {
    const stop = this.stopped;
    if (!stop?.exception) return [];
    const threadId = stop.thread;
    const { stackFrames } = await this.request<{ stackFrames: Frame[] }>("stackTrace", { threadId, levels: 64 });
    const stack: StackEntry[] = [];
    for (const frame of stackFrames) {
      const file = frame.source?.path && scripts.csharpFile(frame.source.path);
      if (!file || frame.line < 1) continue;
      this.frames.push(frame.id);
      stack.push({ file, line: frame.line, func: frame.name.replace(/\(.*$/, "") });
    }
    if (stack.length) {
      const { details } = await this.request<{ details?: { fullTypeName?: string; message?: string } }>("exceptionInfo", { threadId });
      if (details?.fullTypeName) stop.reason = [details.fullTypeName, details.message].filter(Boolean).join(": ");
    }
    return stack;
  }

  async locals(level: number): Promise<Shown[]> {
    const known = this.values.get(level);
    if (known) return known;
    const { scopes } = await this.request<{ scopes: { name: string; variablesReference: number }[] }>("scopes", { frameId: this.frames[level] });
    const scope = scopes.find((s) => s.name === "Locals");
    if (!scope) return [];
    const { variables } = await this.request<{ variables: Shown[] }>("variables", { variablesReference: scope.variablesReference });
    const locals = variables.filter((v) => v.name !== "this" && v.name !== "$exception").map(({ name, value }) => ({ name, value }));
    this.values.set(level, locals);
    return locals;
  }

  async resume(): Promise<void> {
    const threadId = this.stopped!.thread;
    this.stopped = undefined;
    this.frames = [];
    this.values.clear();
    await this.request("continue", { threadId });
  }
}
