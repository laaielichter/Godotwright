import { connect, type Socket } from "node:net";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { readKey } from "../src/commands/debug.js";
import { resolveBreakpoint, Scripts, splitList, splitSpec } from "../src/debug/breakpoints.js";
import { debugScene, formatStop } from "../src/debug/debug.js";
import { DebugLink, type FrameProfile, type StopEvent } from "../src/debug/link.js";
import { objectName } from "../src/debug/run.js";
import { decodeVariant, encodeVariant, valueText } from "../src/debug/variant.js";
import { readOnlyRefusal } from "../src/mcp/toolsets.js";
import { formatFunctions, sumProfiles } from "../src/perf/functions.js";
import { makeProject } from "./helpers.js";

/** Values as Godot sent them over its debugger connection, by version. */
const SENT: [string, string, string][] = [
  ["4.3", "true", "0100000001000000"],
  ["4.3", "-7", "02000000f9ffffff"],
  ["4.3", "5000000000", "0200010000f2052a01000000"],
  ["4.3", "1.5", "030000000000c03f"],
  ["4.3", "\"hé\"", "040000000300000068c3a900"],
  ["4.8", "\"hé\"", "040000000300000068c3a9000400000000000000"],
  ["4.3", "Vector2(1.0, 2.5)", "050000000000803f00002040"],
  ["4.3", "Vector3i(1, -2, 3)", "0a00000001000000feffffff03000000"],
  ["4.3", "Color(1.0, 0.0, 0.0, 1.0)", "140000000000803f00000000000000000000803f"],
  ["4.3", "&\"run\"", "150000000300000072756e00"],
  ["4.3", "^\"Kid/Arm:position:x\"", "16000000020000800200000000000000030000004b6964000300000041726d6f08000000706f736974696f6e0100000078000000"],
  ["4.8", "^\"Kid/Arm:position:x\"", "16000000020000800200000000000000030000004b6964000300000041726d0008000000706f736974696f6e01000000780000000400000000000000"],
  ["4.3", "{\"x\": [1, null]}", "1b000000010000000400000001000000780000001c00000002000000020000000100000000000000"],
  ["4.8", "{\"x\": [1, null]}", "1b000000010000000400000001000000780000001c000000020000000200000001000000000000000400000000000000"],
  ["4.3", "PackedByteArray([1, 2, 3])", "1d0000000300000001020300"],
  ["4.3", "PackedStringArray([\"ab\", \"c\"])", "220000000200000003000000616200000200000063000000"],
  ["4.3", "PackedVector2Array([(1.0, 1.0)])", "23000000010000000000803f0000803f"],
  ["4.3", "PackedInt64Array([9])", "1f000000010000000900000000000000"],
  ["4.3", "Signal(ready)", "1a0000000500000072656164790000004b0500f205000000"],
  ["4.3", "Callable", "19000000"],
  ["4.3", "null", "00000000"],
  ["4.3", "^\"/root/M\"", "1600000002000080000000000100000004000000726f6f74010000004d000000"],
  ["4.3", "[4]", "1c00010002000000010000000200000004000000"],
  ["4.8", "[4]", "1c000100020000000100000002000000040000000400000000000000"],
  ["4.8", "{\"q\": 1}", "1b00050004000000020000000100000004000000010000007100000002000000010000000400000000000000"],
  ["4.3", "Basis(1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0)", "110000000000803f0000000000000000000000000000803f0000000000000000000000000000803f"],
];

describe("Godot's binary values", () => {
  it.each(SENT)("reads what Godot %s sends as %s", (_version, text, hex) => {
    expect(valueText(decodeVariant(Buffer.from(hex, "hex")))).toBe(text);
  });

  it("writes messages it can read back", () => {
    expect(valueText(decodeVariant(encodeVariant(["break", 1, ["res://é.gd", 2 ** 40, true, 0.5]])))).toBe('["break", 1, ["res://é.gd", 1099511627776, true, 0.5]]');
  });

  it("refuses a cut packet instead of reading past its end", () => {
    const whole = encodeVariant(["stack_dump", 1, ["res://a.gd", 3]]);
    for (const size of [2, 9, whole.length - 3]) expect(() => decodeVariant(whole.subarray(0, size))).toThrow();
  });
});

/** A game that talks as Godot does. */
async function game(): Promise<{ link: DebugLink; send: (name: string, data: Parameters<typeof encodeVariant>[0]) => void; heard: () => Promise<string>; socket: Socket }> {
  const link = await DebugLink.open();
  const socket = connect(link.port, "127.0.0.1");
  await new Promise((resolve) => socket.once("connect", resolve));
  const got: string[] = [];
  let wake: (() => void) | undefined;
  let rest = Buffer.alloc(0);
  socket.on("data", (d) => {
    rest = Buffer.concat([rest, d]);
    while (rest.length >= 4 && rest.length >= 4 + rest.readUInt32LE(0)) {
      const size = rest.readUInt32LE(0);
      got.push(valueText(decodeVariant(rest.subarray(4, 4 + size))));
      rest = rest.subarray(4 + size);
    }
    wake?.();
  });
  return {
    link,
    socket,
    heard: async () => {
      while (!got.length) await new Promise<void>((resolve) => (wake = resolve));
      return got.shift()!;
    },
    send: (name, data) => {
      const body = encodeVariant([name, 1, data] as Parameters<typeof encodeVariant>[0]);
      const length = Buffer.alloc(4);
      length.writeUInt32LE(body.length);
      // In two pieces: a packet does not arrive in one.
      socket.write(Buffer.concat([length, body.subarray(0, 5)]));
      socket.write(body.subarray(5));
    },
  };
}

describe("the connection to a game", () => {
  it("asks a stopped game for its stack and variables, and lets it go on", async () => {
    const { link, send, heard, socket } = await game();
    await expect(link.stack()).rejects.toThrow(/running/);
    const stopped = new Promise<StopEvent>((resolve) => link.once("stop", resolve));
    send("debug_enter", [true, "Breakpoint", true, 1]);
    expect(await stopped).toEqual({ canContinue: true, reason: "Breakpoint", thread: 1 });

    const stack = link.stack();
    expect(await heard()).toBe('["get_stack_dump", 1, []]');
    send("stack_dump", [6, "res://a.gd", 4, "hit", "res://b.gd", 9, "_ready"]);
    expect(await stack).toEqual([
      { file: "res://a.gd", line: 4, func: "hit" },
      { file: "res://b.gd", line: 9, func: "_ready" },
    ]);

    const vars = link.variables(0);
    expect(await heard()).toBe('["get_stack_frame_vars", 1, [0]]');
    send("stack_frame_vars", [2]);
    send("stack_frame_var", ["hp", 0, 2, 7]);
    send("stack_frame_var", ["name", 1, 4, "x"]);
    expect((await vars).map((v) => [v.name, v.scope, valueText(v.value)])).toEqual([
      ["hp", "local", "7"],
      ["name", "member", '"x"'],
    ]);

    link.go("next");
    expect(await heard()).toBe('["next", 1, []]');
    expect(link.stopped).toBeUndefined();
    socket.destroy();
    link.close();
  });

  it("fails an open question when the game ends", async () => {
    const { link, send, socket } = await game();
    const stopped = new Promise((resolve) => link.once("stop", resolve));
    send("debug_enter", [true, "Breakpoint", true, 1]);
    await stopped;
    const asked = link.stack();
    socket.destroy();
    await expect(asked).rejects.toThrow(/ended/);
    link.close();
  });

  it("turns a second program on the port away", async () => {
    const { link, socket } = await game();
    const second = connect(link.port, "127.0.0.1");
    await new Promise((resolve) => second.once("close", resolve));
    expect(link.connected).toBe(true);
    socket.destroy();
    link.close();
  });
});

describe("breakpoints", () => {
  const root = makeProject({
    "project.godot": "config_version=5\n",
    "actors/player.gd": `class_name Player
extends Node

var hp := 3:
	set(value):
		hp = value

func hit(amount: int) -> void:
	# a comment

	hp -= amount
	if hp < 0:
		print(
			"dead"
		)

func one() -> int: return 1

class Bag:
	func hit() -> void:
		pass
`,
    "enemy.gd": "extends Node\nfunc hit() -> void:\n\tpass\n",
    "Cs.cs": "class Cs {}",
  });
  const at = (spec: string) => {
    const b = resolveBreakpoint(new Scripts(root), spec);
    return `${b.file.replace("res://", "")}:${b.line} ${b.func}`;
  };

  it("finds lines and functions", () => {
    expect(at("player.gd:11")).toBe("actors/player.gd:11 hit");
    expect(at("res://actors/player.gd:hit")).toBe("actors/player.gd:11 hit");
    expect(at("Player.hit()")).toBe("actors/player.gd:11 hit");
    expect(at("enemy.hit")).toBe("enemy.gd:3 hit");
    expect(at("player.gd:Bag.hit")).toBe("actors/player.gd:21 hit");
    expect(at("player.gd:one")).toBe("actors/player.gd:17 one");
    expect(at("player.gd:6")).toBe("actors/player.gd:6 hp (get/set)");
  });

  it("moves from a line without a statement to the next, and says so", () => {
    expect(resolveBreakpoint(new Scripts(root), "player.gd:9")).toMatchObject({ line: 11, code: "hp -= amount", note: "line 9 has no statement of its own" });
    // In the middle of a long statement: that statement.
    expect(at("player.gd:14")).toBe("actors/player.gd:13 hit");
  });

  it("explains a wrong place", () => {
    expect(() => at("player.gd:2")).toThrow(/not inside a function.*nearest function is hit on line 8/);
    expect(() => at("player.gd:99")).toThrow(/there is no line 99/);
    expect(() => at("player.gd:nope")).toThrow(/has no function nope; it has hit, one/);
    expect(() => at("hit")).toThrow(/is 3 functions/);
    expect(() => at("Player.gone")).toThrow(/no script has a function/);
    expect(() => at("nope.gd:3")).toThrow(/not a script of this project/);
    expect(() => at("Cs.cs:1")).toThrow(/C#/);
    expect(() => at("a b")).toThrow(/cannot read the place/);
  });

  it("splits conditions and values outside quotes and brackets", () => {
    expect(splitSpec('a.gd:3 if name == " log x" log hp, max(a, b), "x, y"')).toEqual({ place: "a.gd:3", condition: 'name == " log x"', log: ["hp", "max(a, b)", '"x, y"'] });
    expect(splitSpec("a.gd:3 log 1 if ok else 2")).toEqual({ place: "a.gd:3", log: ["1 if ok else 2"] });
    expect(() => splitSpec("a.gd:3 if ")).toThrow(/no condition/);
    expect(() => splitSpec("a.gd:3 log ")).toThrow(/nothing to write down/);
    expect(splitList("a, [1, 2], {k: 1}")).toEqual(["a", "[1, 2]", "{k: 1}"]);
  });
});

describe("C# stops", () => {
  it("only reads lines from the project's own C# scripts", () => {
    const root = makeProject({ "actors/Hero.cs": "class Hero {\n  void Aim() {}\n}", ".godot/Glue.cs": "// generated" });
    const scripts = new Scripts(root);
    expect(scripts.csharpFile(join(root, "actors", "Hero.cs"))).toBe("res://actors/Hero.cs");
    expect(scripts.code("res://actors/Hero.cs", 2)).toBe("void Aim() {}");
    expect(scripts.csharpFile(join(root, ".godot", "Glue.cs"))).toBeUndefined();
    expect(scripts.csharpFile(join(root, "..", "Hero.cs"))).toBeUndefined();
    expect(scripts.code("res://../Hero.cs", 1)).toBe("");
  });

  it("checks for netcoredbg only when there is C# to debug", async () => {
    const root = makeProject({ "project.godot": "config_version=5", "Hero.cs": "class Hero {}" });
    const gd = makeProject({ "project.godot": "config_version=5", "hero.gd": "extends Node" });
    vi.stubEnv("PATH", "");
    try {
      await expect(debugScene(root)).rejects.toThrow(/install netcoredbg.*releases.*PATH/);
      await expect(debugScene(gd, { godot: "no-such-engine" })).rejects.toThrow(/Godot binary not found/);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("what the debugger says", () => {
  it("names objects without their numbers", () => {
    expect(objectName("Kid:<Node2D#123>")).toBe("Kid (Node2D)");
    expect(objectName("<RefCounted#-9223>")).toBe("<RefCounted>");
    expect(objectName("my own text")).toBe("my own text");
  });

  it("writes an error with what was null and who called", () => {
    expect(
      formatStop({ kind: "error", file: "res://a.gd", line: 4, func: "aim", code: "weapon.fire()", frame: 9, error: "Cannot call", suspects: [{ name: "weapon", value: "null" }], locals: [{ name: "weapon", value: "null" }], members: [], asked: [], callers: [{ file: "res://b.gd", line: 2, func: "_ready", locals: [{ name: "n", value: "1" }] }] }),
    ).toEqual(["error res://a.gd:4 in aim(), frame 9: Cannot call", "  4 | weapon.fire()", "  here: weapon is null", "  locals: weapon = null", "  called from res://b.gd:2 in _ready(): n = 1"]);
  });

  it("reads the keys of the prompt", () => {
    expect(readKey("n 3")).toEqual({ op: "next", call: { count: 3 } });
    expect(readKey("p hp, max(1, 2)")).toEqual({ op: "eval", call: { exprs: ["hp", "max(1, 2)"] } });
    expect(readKey("b a.gd:3 if x")).toEqual({ op: "break", call: { breaks: ["a.gd:3 if x"] } });
    expect(readKey("what")).toBeUndefined();
  });

  it("on a read-only server names values, and calls nothing", () => {
    expect(readOnlyRefusal("godot_debug", { break: ["a.gd:3 log hp, target.position"], eval: ["hp * 2"] })).toBeUndefined();
    expect(readOnlyRefusal("godot_debug", { break: ["player.gd:hit()"] })).toBeUndefined();
    for (const args of [{ eval: ["OS.execute('x', [])"] }, { break: ["a.gd:3 if queue_free()"] }, { break: ["a.gd:3 log hp, kill()"] }]) expect(readOnlyRefusal("godot_debug", args)).toMatch(/function call/);
  });
});

describe("the function profiler", () => {
  const frame = (n: number, ...f: [string, number, number, number][]): { frame: number; profile: FrameProfile } => ({
    frame: n,
    profile: { frame: n, scriptTime: 0, functions: f.map(([signature, calls, self, total]) => ({ signature, calls, self, total })) },
  });

  it("adds up the frames, without our own runner, and names the slow frame's function", () => {
    const r = sumProfiles(
      [
        frame(10, ["res://a.gd::4::A.find", 5, 0.002, 0.002], ["res://.godot/godotwright/run.gd::1::x", 1, 9, 9]),
        frame(11, ["res://a.gd::4::A.find", 5, 0.002, 0.002], ["res://b.gd::8::B.build", 1, 0.012, 0.014]),
      ],
      [11],
    );
    expect(r).toMatchObject({ frames: 2, scriptMs: 8, slowest: [{ frame: 11, name: "B.build", ms: 12 }] });
    expect(r.functions[0]).toEqual({ name: "B.build", file: "res://b.gd", line: 8, selfMs: 6, totalMs: 7, calls: 0.5, share: 0.75, worst: { ms: 12, frame: 11 } });
    expect(formatFunctions(r)[1]).toBe("   75%  6 own, 7 with calls, 0.5 calls, worst 12 on frame 11  B.build  res://b.gd:8");
  });

  it("says so when the scripts cost nothing", () => {
    expect(formatFunctions(sumProfiles([frame(1)]))[0]).toMatch(/no script function took time/);
  });
});
