import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { makeProject } from "./helpers.js";

/**
 * The server over stdio, as a client sees it while a long call runs: a ping is answered during a review, and a
 * cancelled call gets no answer. Needs `npm run build` (it starts dist/cli.js), like mcp-stdio.test.ts.
 */
const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "cli.js");

interface Message {
  id?: number;
  result?: { content?: { text: string }[] };
}

function bigProject(scripts: number): string {
  const files: Record<string, string> = { "project.godot": '[application]\nconfig/name="Big"\nconfig/features=PackedStringArray("4.7")\n' };
  const body = Array.from({ length: 20 }, (_, f) => `func f${f}(a: int, b: int) -> int:\n\tvar c := a + b\n\tif c > ${f}:\n\t\treturn c * 2\n\treturn c\n`).join("\n");
  for (let i = 0; i < scripts; i++) files[`s${i}.gd`] = `class_name C${i}\nextends Node2D\n\nvar hp := ${i}\n\n${body}`;
  return makeProject(files);
}

let child: ChildProcessWithoutNullStreams | undefined;
afterEach(() => child?.kill());

async function start(root: string) {
  const server = spawn(process.execPath, [CLI, "mcp", "--project", root], { env: { ...process.env, GODOTWRIGHT_LEARN: "0" } });
  child = server;
  const seen: { at: number; message: Message }[] = [];
  const waiting = new Map<number, (m: Message) => void>();
  let buffer = "";
  server.stdout.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    for (let nl = buffer.indexOf("\n"); nl >= 0; nl = buffer.indexOf("\n")) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      if (!line.trim()) continue;
      const message = JSON.parse(line) as Message;
      seen.push({ at: performance.now(), message });
      if (message.id !== undefined) waiting.get(message.id)?.(message);
    }
  });
  const send = (message: object) => server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const answer = (id: number) => new Promise<Message>((done) => waiting.set(id, done));
  const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
  const first = answer(1);
  send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
  await first;
  send({ method: "notifications/initialized" });
  const arrived = (id: number) => seen.find((s) => s.message.id === id);
  return { send, answer, pause, arrived };
}

describe.skipIf(!existsSync(CLI))("the MCP server while a long call runs", () => {
  it("answers a ping during a review of a big project", { timeout: 120_000 }, async () => {
    const { send, answer, pause, arrived } = await start(bigProject(300));
    const review = answer(2);
    send({ id: 2, method: "tools/call", params: { name: "godot_review", arguments: {} } });
    await pause(400);
    const ping = answer(3);
    const asked = performance.now();
    send({ id: 3, method: "ping" });
    await ping;
    const pinged = performance.now();
    const done = await review;
    expect(done.result?.content?.[0]?.text).toContain("AAA review: Big");
    // The ping came back while the review was still running, not after it.
    expect(arrived(3)!.at).toBeLessThan(arrived(2)!.at);
    expect(pinged - asked).toBeLessThan(arrived(2)!.at - asked);
  });

  it("stops a cancelled review and sends no answer for it", { timeout: 120_000 }, async () => {
    const { send, answer, pause, arrived } = await start(bigProject(300));
    send({ id: 2, method: "tools/call", params: { name: "godot_review", arguments: {} } });
    await pause(400);
    send({ method: "notifications/cancelled", params: { requestId: 2, reason: "test" } });
    const other = answer(3);
    send({ id: 3, method: "tools/call", params: { name: "godot_api", arguments: { query: "Node.add_child" } } });
    expect((await other).result?.content?.[0]?.text).toContain("Node.add_child");
    await pause(500);
    expect(arrived(2)).toBeUndefined();
  });

  it("drops the answer of a cancelled call that cannot pause", { timeout: 120_000 }, async () => {
    // The first scan of 600 scripts keeps the server busy for a few hundred ms; the cancel arrives meanwhile and is
    // seen before the answer is sent.
    const { send, answer, pause, arrived } = await start(bigProject(600));
    send({ id: 2, method: "tools/call", params: { name: "godot_scan", arguments: { detail: "full" } } });
    await pause(40);
    send({ method: "notifications/cancelled", params: { requestId: 2, reason: "test" } });
    const ping = answer(3);
    send({ id: 3, method: "ping" });
    await ping;
    await pause(300);
    expect(arrived(2)).toBeUndefined();
    // The same call, not cancelled, is answered.
    const again = answer(4);
    send({ id: 4, method: "tools/call", params: { name: "godot_scan", arguments: {} } });
    expect((await again).result?.content?.[0]?.text).toContain("project: Big");
  });
});
