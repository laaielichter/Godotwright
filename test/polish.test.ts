import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildGlb, type BuildNode } from "../src/build/glb.js";
import { buildKind, GENERATORS } from "../src/build/generators/index.js";
import { GENERATOR_KINDS, loadRecipes } from "../src/build/recipes.js";
import { MATERIALS } from "../src/build/materials.js";
import { LIMITS, buildSpec } from "../src/build/spec.js";
import type { CompareResult } from "../src/check/compare.js";
import { buildGraph, depsOf } from "../src/deps/deps.js";
import { parseShader, shaderIncludes, stripShaderComments } from "../src/godot/shader.js";
import { formatJournal, formatUndo, JournalWriter, readJournal, undoJournal } from "../src/journal/journal.js";
import { createServer } from "../src/mcp/server.js";
import { formatFinding } from "../src/review/format.js";
import { reviewProject } from "../src/review/review.js";
import { DEMO, makeProject, runCli } from "./helpers.js";

/** compareGodot needs two Godot binaries; the callers are tested with a stand-in that records what it was asked. */
const compared = vi.hoisted(() => ({ calls: [] as { path: string; options: Record<string, unknown> }[] }));
vi.mock("../src/check/compare.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/check/compare.js")>();
  const run = (godot: string) => ({ godot, godotVersion: "4.7.2.stable.official", scripts: 1, scenes: 1, diagnostics: [], steps: [], errors: 0, warnings: 0 });
  return {
    ...actual,
    compareGodot: async (path: string, options: Record<string, unknown> = {}): Promise<CompareResult> => {
      compared.calls.push({ path, options });
      return { base: run("godot"), other: run("godot-next"), onlyOther: [], onlyBase: [], same: 0 };
    },
  };
});

describe("check --compare-godot passes --shaders on", () => {
  afterEach(() => {
    compared.calls.length = 0;
  });

  it("from the CLI", async () => {
    const { exitCode } = await runCli(["check", DEMO, "--compare-godot", "/opt/godot-next", "--shaders", "--no-import"]);
    expect(exitCode).toBe(0);
    expect(compared.calls).toHaveLength(1);
    expect(compared.calls[0]!.options).toMatchObject({ compareGodot: "/opt/godot-next", shaders: true, import: false });
    await runCli(["check", DEMO, "--compare-godot", "/opt/godot-next"]);
    expect(compared.calls[1]!.options["shaders"]).toBeUndefined();
  });

  it("from godot_check over MCP", async () => {
    const server = createServer({ tier: "cheap", root: DEMO, godot: "/no/such/godot" });
    const client = new Client({ name: "test", version: "1.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    try {
      const r = (await client.callTool({ name: "godot_check", arguments: { compare_godot: "next", shaders: true } })) as { isError?: boolean };
      expect(r.isError).toBeFalsy();
      expect(compared.calls).toHaveLength(1);
      expect(compared.calls[0]!.options).toMatchObject({ shaders: true });
      expect(compared.calls[0]!.options["compareGodot"]).toBeUndefined();
    } finally {
      await Promise.all([client.close(), server.close()]);
    }
  });
});

describe("godot_undo of a renamed file of any size", () => {
  const PROJECT = '[application]\nconfig/name="J"\n';
  /** A sparse file just over the 64 MB the journal copies: it takes no room on disk. */
  const big = (root: string, name = "big.bin") => {
    const full = join(root, name);
    writeFileSync(full, "head");
    truncateSync(full, 64 * 1024 * 1024 + 1);
    return full;
  };
  const entryDir = (root: string, id: number) => join(root, ".godot", "godotwright", "journal", String(id));

  it("records the move without a copy and renames it back", () => {
    const root = makeProject({ "project.godot": PROJECT });
    const from = big(root);
    const to = join(root, "data", "big.bin");
    const journal = new JournalWriter(root, "rename", "res://big.bin -> res://data/big.bin");
    journal.move(from, to);
    const id = journal.commit()!;
    const entry = readJournal(root).entries[0]!;
    expect(entry.files).toEqual([]);
    expect(entry.moves).toEqual([{ from: "res://big.bin", to: "res://data/big.bin", hash: expect.stringMatching(/^[0-9a-f]{40}$/) }]);
    expect(readdirSync(entryDir(root, id))).toEqual(["entry.json"]);
    expect(formatJournal(readJournal(root).entries)).toContain("rename: res://big.bin -> res://data/big.bin (res://big.bin -> res://data/big.bin)");

    const result = undoJournal(root);
    expect(result.blocked).toBeUndefined();
    expect(result.undone[0]).toMatchObject({ restored: ["res://big.bin"], removed: ["res://data/big.bin"] });
    expect(formatUndo(result)).toContain("1 file restored, 1 new file removed");
    expect(statSync(from).size).toBe(64 * 1024 * 1024 + 1);
    expect(existsSync(to)).toBe(false);
    expect(readJournal(root).entries).toEqual([]);
  });

  it("leaves a moved file that changed since alone unless forced, and never overwrites a new file at the old name", () => {
    const root = makeProject({ "project.godot": PROJECT });
    const from = join(root, "a.txt");
    writeFileSync(from, "one");
    const to = join(root, "b.txt");
    const journal = new JournalWriter(root, "rename", "a -> b");
    journal.move(from, to);
    journal.commit();
    writeFileSync(to, "two");
    const blocked = undoJournal(root);
    expect(blocked.undone).toEqual([]);
    expect(blocked.blocked?.changed).toEqual(["res://b.txt"]);
    writeFileSync(to, "one");
    writeFileSync(from, "new file");
    expect(undoJournal(root).blocked?.changed).toEqual(["res://a.txt"]);
    expect(readFileSync(from, "utf8")).toBe("new file");
    const forced = undoJournal(root, { force: true });
    expect(forced.undone).toHaveLength(1);
    expect(readFileSync(from, "utf8")).toBe("one");
    expect(existsSync(to)).toBe(false);
  });

  it("keeps copies when the call also writes a moved file (an .import that names its source)", () => {
    const root = makeProject({ "project.godot": PROJECT, "a.png.import": 'source_file="res://a.png"\n', "keep.txt": "keep" });
    const journal = new JournalWriter(root, "rename", "a -> b");
    journal.move(join(root, "a.png.import"), join(root, "b.png.import"));
    journal.write(join(root, "b.png.import"), 'source_file="res://b.png"\n');
    // Moved twice in one call: undo puts it back where it started.
    journal.move(join(root, "keep.txt"), join(root, "tmp.txt"));
    journal.move(join(root, "tmp.txt"), join(root, "moved", "keep.txt"));
    journal.commit();
    const entry = readJournal(root).entries[0]!;
    expect(entry.moves).toEqual([{ from: "res://keep.txt", to: "res://moved/keep.txt", hash: expect.any(String) }]);
    expect(entry.files.map((f) => f.file).sort()).toEqual(["res://a.png.import", "res://b.png.import"]);
    undoJournal(root);
    expect(readFileSync(join(root, "a.png.import"), "utf8")).toBe('source_file="res://a.png"\n');
    expect(existsSync(join(root, "b.png.import"))).toBe(false);
    expect(readFileSync(join(root, "keep.txt"), "utf8")).toBe("keep");
    expect(existsSync(join(root, "tmp.txt")) || existsSync(join(root, "moved", "keep.txt"))).toBe(false);
  });

  it("still undoes an entry written before moves were recorded (the move kept as copies)", () => {
    const root = makeProject({ "project.godot": PROJECT, "b.txt": "moved" });
    const dir = entryDir(root, 1);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "0.before"), "moved");
    const files = [
      { file: "res://a.txt", existed: true, copy: "0.before", after: "" },
      { file: "res://b.txt", existed: false, after: createHash("sha1").update("moved").digest("hex") },
    ];
    writeFileSync(join(dir, "entry.json"), JSON.stringify({ id: 1, tool: "rename", summary: "a -> b", date: "2026-01-01T00:00:00.000Z", files }));
    const result = undoJournal(root);
    expect(result.blocked).toBeUndefined();
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("moved");
    expect(existsSync(join(root, "b.txt"))).toBe(false);
  });
});

describe("shader comments keep strings, as Godot's CommentRemover does", () => {
  const PROJECT = '[application]\nconfig/name="T"\nconfig/features=PackedStringArray("4.7")\n';
  const INC = "vec3 EMISSION_FOR(float x) { return vec3(x); }\n";

  it("does not cut at the // of res:// in an include", () => {
    const code = '#include "res://lib/common.gdshaderinc" // shared\n/* "quoted" */ #include "res://lib/b.gdshaderinc"\nfloat x; // a "quote\n';
    const blank = (n: number) => " ".repeat(n);
    expect(stripShaderComments(code)).toBe(
      `#include "res://lib/common.gdshaderinc" ${blank("// shared".length)}\n${blank('/* "quoted" */'.length)} #include "res://lib/b.gdshaderinc"\nfloat x; ${blank('// a "quote'.length)}\n`,
    );
    expect(shaderIncludes('#include "res://lib/common.gdshaderinc"\n')).toEqual([{ path: "res://lib/common.gdshaderinc", line: 1 }]);
    expect(parseShader('shader_type spatial;\n#include "res://lib/common.gdshaderinc" // x\n').includes).toEqual([{ path: "res://lib/common.gdshaderinc", line: 2 }]);
  });

  it("lets the shader review see includes by res:// path", () => {
    const root = makeProject({
      "project.godot": PROJECT,
      ".gitignore": ".godot/\n",
      "lib/common.gdshaderinc": INC,
      "fx/s.gdshader": 'shader_type canvas_item;\n#include "res://lib/common.gdshaderinc"\nvoid fragment() {\n\tCOLOR.rgb = EMISSION_FOR(1.0);\n}\n',
      "fx/t.gdshader": 'shader_type canvas_item;\n#include "res://lib/gone.gdshaderinc"\nvoid fragment() {}\n',
    });
    expect(reviewProject(root).findings.filter((f) => /shader/.test(f.rule)).map(formatFinding)).toEqual([
      'res://fx/t.gdshader:2: error [structure/shader-missing-include] #include "res://lib/gone.gdshaderinc" does not exist: Godot then stops at the # with "Tokenizer: Unknown character #35: \'#\'", which does not name the file.',
    ]);
  });

  it("lets deps follow includes by res:// path", () => {
    const root = makeProject({
      "project.godot": PROJECT,
      "lib/common.gdshaderinc": INC,
      "fx/s.gdshader": 'shader_type canvas_item;\n#include "res://lib/common.gdshaderinc" // shared\n#include "res://lib/gone.gdshaderinc"\nvoid fragment() {}\n',
    });
    expect(buildGraph(root).edgesOf("res://fx/s.gdshader")).toContainEqual({ to: "res://lib/common.gdshaderinc", kind: "include", line: 2 });
    const d = depsOf(root, "res://fx/s.gdshader");
    expect(d.files.map((f) => f.file)).toContain("res://lib/common.gdshaderinc");
    expect(d.missing).toEqual([{ from: "res://fx/s.gdshader", to: "res://lib/gone.gdshaderinc", line: 3 }]);
  });
});

describe("a recipe placed in a model spec (#149)", () => {
  const spec = (nodes: unknown[], extra: object = {}) => ({ version: 1, nodes, ...extra });
  const child = (node: BuildNode | undefined, name: string) => node?.children?.find((c) => c.name === name);
  /** The material names the meshes of a subtree use. */
  const used = (node: BuildNode, out = new Set<string>()): Set<string> => {
    for (const p of node.mesh?.prims.values() ?? []) if (p.indices.length) out.add(p.material);
    for (const c of node.children ?? []) used(c, out);
    return out;
  };
  /** The highest y of a subtree's meshes, in the subtree's own space (no child transforms: the recipes below have none on the way). */
  const top = (node: BuildNode): number => {
    let y = -Infinity;
    for (const p of node.mesh?.prims.values() ?? []) for (let i = 1; i < p.positions.length; i += 3) y = Math.max(y, p.positions[i]!);
    for (const c of node.children ?? []) y = Math.max(y, top(c) + (c.translation?.[1] ?? 0));
    return y;
  };
  const glbMaterials = (raw: unknown) => {
    const glb = buildGlb(buildSpec(raw));
    const json = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString("utf8")) as { materials: { name: string }[] };
    return json.materials.map((m) => m.name);
  };

  it("names only the generators as kinds that are not recipes", () => {
    expect([...GENERATOR_KINDS].sort()).toEqual(Object.keys(GENERATORS).sort());
  });

  it("builds the recipe in a group at the node's at and rotate, keeping the root's own transform, with extra children next to it", () => {
    const scene = buildSpec(
      spec([
        {
          name: "Quay",
          material: "concrete",
          children: [
            { name: "Drum", recipe: "barrel", at: [1, 0, 2], rotate: [0, 90, 0], children: [{ name: "Label", shape: "box", size: [0.1, 0.1, 0.01], at: [0, 0.5, 0.3] }] },
            { name: "Stand", recipe: "grandstand" },
          ],
        },
      ]),
    );
    const drum = child(scene.nodes[0], "Drum")!;
    expect(drum.translation).toEqual([1, 0, 2]);
    expect(drum.rotation?.[1]).toBeCloseTo(Math.SQRT1_2);
    expect(drum.mesh).toBeUndefined();
    expect(drum.children?.map((c) => c.name)).toEqual(["Barrel", "Label"]);
    // The extra child takes the material of the spec, the recipe keeps its own.
    expect(used(child(drum, "Label")!)).toEqual(new Set(["concrete"]));
    expect(used(child(drum, "Barrel")!)).toContain("drum_blue");
    expect(used(child(drum, "Barrel")!)).not.toContain("concrete");
    const stand = child(scene.nodes[0], "Stand")!;
    expect(stand.translation).toBeUndefined();
    expect(stand.children?.[0]?.rotation).toEqual(buildKind("grandstand").nodes[0]!.rotation);
  });

  it("works with repeat ($i in set) and mirror, and sees the spec's parameters only through set", () => {
    const raw = spec(
      [
        { name: "Barrel_{i}", recipe: "barrel", set: { height: "0.8 + $i * 0.05" }, repeat: { count: 4, step: [0.7, 0, 0] } },
        { name: "Tall", recipe: "barrel", set: { height: "$tall" }, at: [0, 0, 3] },
        { name: "Plain", recipe: "barrel", at: [0, 0, 5], vars: { height: 1.1, H: 1.1 } },
        { name: "Box_L", recipe: "shipping-container", set: { highCube: true, length: "$tall * 6" }, at: [4, 0, 0], mirror: "Box_R" },
      ],
      { params: [{ name: "tall", type: "number", default: 1.15, min: 0.5, max: 2 }, { name: "height", type: "number", default: 1.1 }] },
    );
    const scene = buildSpec(raw);
    expect(scene.nodes.map((n) => n.name)).toEqual(["Barrel_1", "Barrel_2", "Barrel_3", "Barrel_4", "Tall", "Plain", "Box_L", "Box_R"]);
    const tops = scene.nodes.slice(0, 4).map((n) => top(n));
    tops.slice(1).forEach((t, k) => expect(t - tops[k]!).toBeCloseTo(0.05, 6));
    expect(scene.nodes[3]!.translation?.[0]).toBeCloseTo(2.1, 9);
    expect(top(scene.nodes[4]!) - top(scene.nodes[0]!)).toBeCloseTo(0.35, 6);
    // The recipe's own default, not the spec's parameter or variable of the same name.
    expect(top(scene.nodes[5]!)).toBeCloseTo(top(buildKind("barrel").nodes[0]!), 9);
    const [l, r] = [scene.nodes[6]!, scene.nodes[7]!];
    expect(l.translation).toEqual([4, 0, 0]);
    expect(r.translation).toEqual([-4, 0, 0]);
    expect(r.children?.map((c) => c.name)).toEqual(l.children?.map((c) => c.name));
    expect(top(l)).toBeCloseTo(top(buildKind("shipping-container", { highCube: true, length: 6.9 }).nodes[0]!), 9);
  });

  it("keeps every part's own colour: a clashing material is renamed <kind>_<name>, an equal one is written once", () => {
    const raw = spec(
      [
        { name: "Bus", recipe: "bus" },
        { name: "Truck", recipe: "truck", at: [5, 0, 0] },
        { name: "Sign", shape: "box", size: [1, 1, 0.1], at: [0, 0, 8], material: "trim_black" },
      ],
      { materials: { trim_black: { color: [0.9, 0.1, 0.1], roughness: 0.3 } } },
    );
    const scene = buildSpec(raw);
    const m = scene.materials!;
    const [bus, truck, sign] = scene.nodes.map((n) => used(n));
    expect(sign).toEqual(new Set(["trim_black"]));
    expect(m["trim_black"]!.color).toEqual([0.9, 0.1, 0.1, 1]);
    expect(bus).toContain("bus_trim_black");
    expect(truck).toContain("truck_trim_black");
    expect(m["bus_trim_black"]).toMatchObject({ name: "bus_trim_black", roughness: 0.4 });
    expect(m["truck_trim_black"]).toMatchObject({ name: "truck_trim_black", roughness: 0.45 });
    // bumper: the bus comes first and keeps the name; the truck's differs.
    expect(bus).toContain("bumper");
    expect(truck).toContain("truck_bumper");
    expect(truck).not.toContain("bumper");
    // Defined the same way in both: one material.
    for (const same of ["lamp_bezel", "wheel_paint", "wheel_dark"]) {
      expect(bus).toContain(same);
      expect(truck).toContain(same);
    }
    const names = glbMaterials(raw);
    expect(new Set(names).size).toBe(names.length);
    expect(names.filter((n) => n === "lamp_bezel")).toHaveLength(1);
    expect(names).toEqual(expect.arrayContaining(["trim_black", "bus_trim_black", "truck_trim_black", "bumper", "truck_bumper"]));
    // A preset the spec redefines does not repaint the recipe that uses the preset.
    const repainted = buildSpec(spec([{ name: "Bus", recipe: "bus" }], { materials: { rubber: { color: [1, 0, 0] } } }));
    expect(used(repainted.nodes[0]!)).toContain("bus_rubber");
    expect(used(repainted.nodes[0]!)).not.toContain("rubber");
    expect(repainted.materials!["bus_rubber"]).toEqual({ ...MATERIALS["rubber"], name: "bus_rubber" });
    // A placed recipe's material never becomes a name the spec may use.
    expect(() => buildSpec(spec([{ name: "Drum", recipe: "barrel" }, { name: "Lid", shape: "box", size: [1, 1, 1], material: "drum_blue" }]))).toThrow(
      'nodes[1]: unknown material "drum_blue"',
    );
  });

  it("builds the same bytes every time, and an existing recipe exactly as before", () => {
    const raw = spec([
      { name: "Bus", recipe: "bus" },
      { name: "Crate_{i}", recipe: "crate", set: { length: "0.8 + $i * 0.1" }, repeat: { count: 3, step: [1.2, 0, 0] }, at: [0, 0, 6] },
    ]);
    const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
    expect(sha(buildGlb(buildSpec(raw)))).toBe(sha(buildGlb(buildSpec(raw))));
    const alone = buildKind("bus");
    const placed = buildSpec(spec([{ name: "Bus", recipe: "bus" }]));
    expect(sha(buildGlb({ nodes: placed.nodes[0]!.children!, materials: placed.materials! }))).toBe(sha(buildGlb({ nodes: alone.nodes, materials: alone.materials! })));
  });

  it("gives errors with the node's path", () => {
    const err = (node: object) => () => buildSpec(spec([{ name: "Quay", children: [{ name: "X", ...node }] }]));
    expect(err({ recipe: "barel" })).toThrow('nodes[0].children[0].recipe: unknown recipe "barel"; did you mean barrel?');
    expect(err({ recipe: "house" })).toThrow('nodes[0].children[0].recipe: "house" is a built-in kind, not a recipe');
    expect(err({ recipe: "constructor" })).toThrow('nodes[0].children[0].recipe: unknown recipe "constructor"');
    expect(err({ recipe: "barrel", set: { heigth: 1 } })).toThrow('nodes[0].children[0].set: unknown parameter "heigth" (known: height, radius)');
    expect(err({ recipe: "barrel", set: { height: 5 } })).toThrow('nodes[0].children[0].set: parameter "height" must be at most 1.2');
    expect(err({ recipe: "barrel", set: { height: "0.9 + $i * 0.2" }, repeat: { count: 3, step: [1, 0, 0] } })).toThrow('nodes[0].children[0].set: parameter "height" must be at most 1.2');
    expect(err({ recipe: "barrel", set: { height: "$nope" } })).toThrow("nodes[0].children[0].set.height:");
    expect(err({ recipe: "shipping-container", set: { highCube: "tall" } })).toThrow('nodes[0].children[0].set: parameter "highCube" must be true or false');
    expect(err({ recipe: "barrel", set: [1] })).toThrow("nodes[0].children[0].set: expected the recipe's parameters as an object");
    expect(err({ recipe: "barrel", shape: "box", size: [1, 1, 1], material: "paint" })).toThrow('nodes[0].children[0]: give "shape" (a part) or "recipe" (a ready-made model), not both');
    expect(err({ set: { height: 1 } })).toThrow('nodes[0].children[0].set: only a node with "recipe" takes "set"');
    expect(err({ recipe: "barrel", size: [1, 1, 1] })).toThrow('nodes[0].children[0]: unknown key "size"');
    expect(err({ recipe: "barrel", children: [{ name: "Barrel", shape: "box", size: [1, 1, 1], material: "paint" }] })).toThrow('nodes[0].children[0].children: two nodes are called "Barrel"');
  });

  it("stops a recipe that places itself, directly or through another", () => {
    const recipes = loadRecipes();
    const add = (kind: string, places: string) =>
      recipes.set(kind, { kind, description: "test", params: [], spec: { version: 1, name: kind, description: "test", nodes: [{ name: "Root", children: [{ name: "Inner", recipe: places }] }] } });
    add("selfie", "selfie");
    add("ping", "pong");
    add("pong", "ping");
    try {
      expect(() => buildSpec(spec([{ name: "S", recipe: "selfie" }]))).toThrow('nodes[0] (recipe selfie) nodes[0].children[0].recipe: recipe "selfie" places itself (selfie -> selfie)');
      expect(() => buildKind("selfie")).toThrow('nodes[0].children[0].recipe: recipe "selfie" places itself');
      expect(() => buildSpec(spec([{ name: "P", recipe: "ping" }]))).toThrow('recipe "ping" places itself (ping -> pong -> ping)');
    } finally {
      for (const kind of ["selfie", "ping", "pong"]) recipes.delete(kind);
    }
  });

  it("counts the placed recipe's nodes and triangles against the spec's limits", () => {
    const bus = buildSpec(spec([{ name: "Bus", recipe: "bus" }]));
    const count = (n: BuildNode): number => 1 + (n.children ?? []).reduce((s, c) => s + count(c), 0);
    const perBus = count(bus.nodes[0]!);
    const many = Math.ceil(LIMITS.nodes / perBus) + 1;
    expect(() => buildSpec(spec([{ name: "Bus_{i}", recipe: "bus", repeat: { count: many, step: [3, 0, 0] } }]))).toThrow(/too many nodes \(max 5000\)/);
    const triangles = (n: BuildNode): number => (n.mesh?.triangles ?? 0) + (n.children ?? []).reduce((s, c) => s + triangles(c), 0);
    const buses = (count: number) => buildSpec(spec([{ name: "Bus_{i}", recipe: "bus", repeat: { count, step: [3, 0, 0] } }]));
    const saved = LIMITS.triangles;
    LIMITS.triangles = 2 * triangles(bus.nodes[0]!) + 1;
    try {
      expect(buses(2).nodes).toHaveLength(2);
      expect(() => buses(3)).toThrow(/nodes\[0\] \(recipe bus\) .*: the model grew past [\d,]+ triangles/);
    } finally {
      LIMITS.triangles = saved;
    }
  });
});
