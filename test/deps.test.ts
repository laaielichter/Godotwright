import { describe, expect, it, vi } from "vitest";
import { depsCommand } from "../src/commands/deps.js";
import { DepsFileError, depsOf, formatCycles, formatUnused, sceneCycles, unusedFiles, whyUsed, whyUsedDetails } from "../src/deps/deps.js";
import { formatDepsGraph } from "../src/deps/graph.js";
import { makeProject, runCli, tempFolder } from "./helpers.js";

const scene = (name: string, ext: string[] = [], body = "") =>
  `[gd_scene load_steps=${ext.length + 1} format=3]\n\n${ext.map((p, i) => `[ext_resource type="${p.endsWith(".gd") ? "Script" : "PackedScene"}" path="${p}" id="${i + 1}"]\n`).join("")}\n[node name="${name}" type="Node"]\n${body}`;

function game(): string {
  return makeProject({
    "project.godot": '[application]\nconfig/name="D"\nrun/main_scene="res://main.tscn"\n\n[internationalization]\nlocale/translations=PackedStringArray("res://text/strings.en.translation")\n',
    "main.tscn": scene("Main", ["res://player/player.tscn", "res://main.gd"]),
    "main.gd": 'extends Node\n\nfunc level(name: String) -> void:\n\tget_tree().change_scene_to_file("res://levels/" + name)\n\tvar e := load("enemies/%s.tscn" % name)\n\tvar m := Mover.new()\n',
    "mover.gd": "class_name Mover\nextends RefCounted\n",
    "player/player.tscn": scene("Player", ["res://player/player.gd"]),
    "player/player.gd": 'extends Node\n\nconst BOOM := preload("res://fx/boom.tscn")\nconst MISSING := preload("res://fx/gone.tscn")\n',
    "fx/boom.tscn": scene("Boom"),
    "levels/one.tscn": scene("One"),
    "enemies/goblin.tscn": scene("Goblin"),
    "models/car.glb": "glb",
    "models/car_albedo.png": "png",
    "text/strings.csv": "keys,en\nHELLO,Hello\n",
    "default_bus_layout.tres": '[gd_resource type="AudioBusLayout" format=3]\n\n[resource]\n',
    "old/a.png": "aaaa",
    "old/b.png": "bbbbbbbb",
    "stray.gd": "extends Node\n",
    "README.md": "docs",
    "LICENSE.txt": "license",
  });
}

describe("the project as a graph of files", () => {
  it("finds what nothing reaches, counting paths the code builds, models' textures and Godot's defaults", () => {
    const root = game();
    const r = unusedFiles(root);
    expect(r.files.map((f) => f.file).sort()).toEqual(["res://models/car.glb", "res://models/car_albedo.png", "res://old/a.png", "res://old/b.png", "res://stray.gd"]);
    expect(r.folders).toEqual([
      { folder: "res://models/", files: 2, bytes: 6 },
      { folder: "res://old/", files: 2, bytes: 12 },
    ].sort((a, b) => b.bytes - a.bytes));
    const text = formatUnused(r);
    expect(text).toMatch(/^unused: 5 of 15 files \(31 B\)/);
    expect(text).toContain("  res://old/  all 2 files unused, 12 B");
    expect(text).toContain("  res://stray.gd  ");
  });

  it("says why a file is used, from where the game starts", () => {
    const root = game();
    expect(whyUsed(root, "res://fx/boom.tscn").chain).toEqual([
      "res://fx/boom.tscn  <- preload in res://player/player.gd:3",
      "res://player/player.gd  <- ext_resource in res://player/player.tscn:3",
      "res://player/player.tscn  <- ext_resource in res://main.tscn:3",
      "res://main.tscn  <- project.godot: application/run/main_scene",
    ]);
    expect(whyUsed(root, "res://levels/one.tscn").chain[0]).toBe("res://levels/one.tscn  <- folder in res://main.gd:4");
    expect(whyUsed(root, "res://enemies/goblin.tscn").chain[0]).toBe("res://enemies/goblin.tscn  <- file name in res://main.gd:5");
    expect(whyUsed(root, "res://mover.gd").chain[0]).toBe("res://mover.gd  <- class_name in res://main.gd:6");
    expect(whyUsed(root, "res://text/strings.csv").chain[0]).toBe("res://text/strings.csv  <- project.godot: internationalization/locale/translations");
    expect(whyUsed(root, "res://stray.gd").used).toBe(false);
    expect(whyUsedDetails(root, "fx/boom.tscn")).toEqual({
      file: "res://fx/boom.tscn", used: true, chain: [
        { file: "res://fx/boom.tscn", by: "res://player/player.gd", kind: "preload", line: 3 },
        { file: "res://player/player.gd", by: "res://player/player.tscn", kind: "ext_resource", line: 3 },
        { file: "res://player/player.tscn", by: "res://main.tscn", kind: "ext_resource", line: 3 },
        { file: "res://main.tscn", kind: "root", reason: "project.godot: application/run/main_scene" },
      ],
    });
    expect(whyUsedDetails(root, "default_bus_layout.tres").chain).toEqual([
      { file: "res://default_bus_layout.tres", kind: "root", reason: "Godot's default audio bus layout (audio/buses/default_bus_layout)" },
    ]);
    expect(whyUsedDetails(root, "stray.gd")).toEqual({ file: "res://stray.gd", used: false, chain: [] });
  });

  it("lists what a scene loads with it and the paths that do not exist", () => {
    const d = depsOf(game(), "res://player/player.tscn");
    expect(d.files.map((f) => f.file).sort()).toEqual(["res://fx/boom.tscn", "res://player/player.gd"]);
    expect(d.missing).toEqual([{ from: "res://player/player.gd", to: "res://fx/gone.tscn", line: 4 }]);
  });

  it("stops for a file that is not in the project, instead of calling it unused or empty (#213)", async () => {
    const root = game();
    expect(() => depsOf(root, "res://player/plaeyr.tscn")).toThrow(DepsFileError);
    expect(() => depsOf(root, "res://player/plaeyr.tscn")).toThrow("res://player/plaeyr.tscn does not exist in the project; did you mean res://player/player.tscn?");
    expect(() => whyUsed(root, "res://nothing/like/it.xyz")).toThrow(/^res:\/\/nothing\/like\/it\.xyz does not exist in the project$/);
    const printed: string[] = [];
    const written = vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
      printed.push(String(chunk));
      return true;
    });
    try {
      for (const op of ["of", "why"]) {
        const typo = await runCli(["deps", "--path", root, op, "res://mian.gd"]);
        expect(typo.exitCode).toBe(1);
        expect(typo.output).toBe("");
      }
    } finally {
      written.mockRestore();
    }
    expect(printed).toEqual(Array(2).fill("res://mian.gd does not exist in the project; did you mean res://main.gd?\n"));
    // A file that exists still gets its answer with exit code 0, used or not.
    const unused = await runCli(["deps", "--path", root, "why", "res://stray.gd"]);
    expect(unused.output).toMatch(/^res:\/\/stray\.gd looks unused:/);
    expect(unused.exitCode).toBe(0);
    const of = await runCli(["deps", "--path", root, "of", "res://fx/boom.tscn"]);
    expect(of.output).toMatch(/^res:\/\/fx\/boom\.tscn loads 0 files with it/);
    expect(of.exitCode).toBe(0);
    process.exitCode = undefined;
  });

  it("finds scenes that load each other, which Godot cannot load", async () => {
    const root = makeProject({
      "project.godot": '[application]\nconfig/name="C"\n',
      "a.tscn": scene("A", ["res://b.tscn"]),
      "b.tscn": scene("B", ["res://a.tscn"]),
      "c.tscn": scene("C", ["res://c.gd"]),
      "c.gd": 'extends Node\nconst SELF := preload("res://c.tscn")\n',
    });
    const cycles = sceneCycles(root);
    expect(cycles).toEqual([["res://a.tscn", "res://b.tscn"]]);
    expect(formatCycles(cycles)).toContain("res://a.tscn -> res://b.tscn -> res://a.tscn");
    const diagram = await graph(root, "a.tscn", "--depth", "1");
    expect(diagram.exitCode).toBe(0);
    expect(diagram.output).toContain("  n0 --> n1\n  n1 --> n0\n");
    expect(diagram.output).toContain("  class n0,n1 loop\n");
    const onlyRoot = await graph(root, "a.tscn", "--depth", "0");
    expect(onlyRoot.output).toContain("  class n0 loop\n");
    expect(onlyRoot.output).not.toContain("res://b.tscn");
    const scriptPreload = await graph(root, "c.tscn", "--depth", "1");
    expect(scriptPreload.output).toContain("  n1 -->|preload| n0\n");
    expect(scriptPreload.output).not.toContain("classDef loop");
  });
});

const graph = (root: string, ...args: string[]) => runCli(["deps", "--path", root, "graph", ...args]);
const projectWithMain = '[application]\nrun/main_scene="res://main.tscn"\n';

describe("deps graph", () => {
  it("draws the six load-time links from the main scene, including the missing preload", async () => {
    const root = game();
    const result = await graph(root);
    expect(result.exitCode).toBe(0);
    expect(result.output).toBe([
      "```mermaid",
      "flowchart LR",
      '  n0["res://main.tscn"]',
      '  n1["res://main.gd"]',
      '  n2["res://player/player.tscn"]',
      '  n3["res://mover.gd"]',
      '  n4["res://player/player.gd"]',
      '  n5["res://fx/boom.tscn"]',
      '  n6["res://fx/gone.tscn (missing)"]',
      "  n0 --> n1",
      "  n0 --> n2",
      "  n1 -->|class_name| n3",
      "  n2 --> n4",
      "  n4 -->|preload| n5",
      "  n4 -->|preload| n6",
      "  classDef missing stroke:#d33,stroke-dasharray: 5 5",
      "  class n6 missing",
      "```",
      "",
    ].join("\n"));
    const later = await graph(root, "--later");
    expect(later.output).toContain('  n4["res://enemies/goblin.tscn"]\n  n5["res://levels/one.tscn"]\n');
    expect(later.output).toContain("  n1 -. file name .-> n4\n");
    expect(later.output).toContain("  n1 -. folder .-> n5\n");
  });

  it("sets the depth from the selected root, including depth zero", async () => {
    const root = game();
    const start = "./player/player.tscn";
    expect(await graph(root, start, "--depth", "0")).toEqual({
      exitCode: 0,
      output: '```mermaid\nflowchart LR\n  n0["res://player/player.tscn"]\n```\n',
    });
    expect(await graph(root, start, "--depth", "1")).toEqual({
      exitCode: 0,
      output: '```mermaid\nflowchart LR\n  n0["res://player/player.tscn"]\n  n1["res://player/player.gd"]\n  n0 --> n1\n```\n',
    });
    const { output } = await graph(root, "res://player/player.tscn", "--depth", "2");
    expect(output).toContain('  n2["res://fx/boom.tscn"]\n  n3["res://fx/gone.tscn (missing)"]\n');
    expect(output).toContain("  n1 -->|preload| n2\n  n1 -->|preload| n3\n");
    expect(output).not.toContain("res://main");
  });

  it("adds dotted loads, retains distinct link kinds, and leaves out paths in text", async () => {
    const root = makeProject({
      "project.godot": projectWithMain,
      "main.tscn": scene("Main", ["res://main.gd"]),
      "main.gd": [
        "extends Node",
        'const WALL := preload("res://wall.tscn")',
        'const WALL_COPY := preload("res://wall.tscn")',
        'const DESCRIPTION := "res://notes.tscn"',
        'func later():',
        '\tload("res://wall.tscn")',
        '\tload("res://missing-runtime.tscn")',
      ].join("\n"),
      "wall.tscn": scene("Wall"),
      "notes.tscn": scene("Notes"),
    });
    const { output } = await graph(root, "--later");
    expect(output).toContain('  n1["res://main.gd"]\n  n2["res://wall.tscn"]\n');
    expect(output.match(/  n1 -->\|preload\| n2\n/g)).toHaveLength(1);
    expect(output).toContain("  n1 -. load .-> n2\n");
    expect(output).not.toMatch(/notes\.tscn|missing-runtime/);
    expect((await graph(root)).output).not.toContain("-. load .->");
  });

  it("counts direct media once per loader and follows imports from an explicit model root", async () => {
    const root = makeProject({
      "project.godot": projectWithMain,
      "main.tscn": scene("Main", ["res://car.glb", "res://car.glb", "res://main.gd", "res://gone.png"]),
      "main.gd": 'extends Node\nconst CAR := preload("res://car.glb")\n',
      "car.glb": "",
      "car.glb.import": '[params]\nmaterial="res://paint.TRES"\n',
      "gone.png.import": '[params]\nmaterial="res://paint.TRES"\n',
      "paint.TRES": '[gd_resource type="StandardMaterial3D" format=3]\n\n[resource]\n',
    });
    const first = (await graph(root, "--depth", "1")).output;
    expect(first).toContain('  n0["res://main.tscn +1 file"]\n');
    expect(first).toContain('  n1["res://gone.png (missing)"]\n  n2["res://main.gd"]\n');
    const full = (await graph(root)).output;
    expect(full).toContain('  n2["res://main.gd +1 file"]\n');
    expect(full).not.toMatch(/car\.glb|paint\.tres/i);
    const model = (await graph(root, "car.glb")).output;
    expect(model).toContain('  n0["res://car.glb"]\n  n1["res://paint.TRES"]\n  n0 -->|import| n1\n');
  });

  it("resolves an inherited main-scene UID and explicit UID starts", async () => {
    const base = makeProject({
      "project.godot": '[application]\nrun/main_scene="uid://mainuid"\n',
      "main.tscn": scene("Main", ["res://actor.gd"]).replace("format=3]", 'format=3 uid="uid://mainuid"]'),
      "actor.gd": "extends Node\n",
      "actor.gd.uid": "uid://actoruid\n",
    });
    const root = makeProject({
      "project.godot": '[application]\nconfig/name="Overlay"\n',
      "godotwright.json": JSON.stringify({ base: [base] }),
    });
    const implicit = await graph(root);
    expect(implicit.exitCode).toBe(0);
    expect(implicit.output).toContain('  n0["res://main.tscn"]\n  n1["res://actor.gd"]\n  n0 --> n1\n');
    expect(await graph(root, "uid://mainuid")).toEqual(implicit);
    expect((await graph(root, "uid://actoruid")).output).toContain('  n0["res://actor.gd"]\n');
  });

  it.each(["-1", "1.5", "word", ""])("rejects an invalid graph depth (%j)", async (depth) => {
    let message = "";
    const command = depsCommand().commands.find((c) => c.name() === "graph")!;
    command.exitOverride().configureOutput({ writeErr: (text) => (message += text) });
    await expect(command.parseAsync(["--depth", depth], { from: "user" })).rejects.toMatchObject({ exitCode: 1 });
    expect(message).toContain("--depth");
  });

  it("rejects unknown starts, stale UIDs and absent projects", async () => {
    const root = makeProject({
      "project.godot": '[application]\nrun/main_scene="uid://orphan"\n',
      "orphan.tscn.uid": "uid://orphan\n",
      "main.tscn": scene("Main"),
    });
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      for (const [dir, args, message] of [
        [root, [], "Specify a file to start the graph."],
        [root, ["uid://orphan"], "res://orphan.tscn does not exist"],
        [root, ["uid://unknown"], "uid://unknown does not resolve"],
        [root, ["./mian.tscn"], "did you mean res://main.tscn?"],
        [tempFolder("gw-no-project-"), [], "project.godot"],
      ] as const) {
        expect(await graph(dir, ...args)).toEqual({ exitCode: 1, output: "" });
        expect(stderr).toHaveBeenLastCalledWith(expect.stringContaining(message));
      }
    } finally {
      stderr.mockRestore();
      process.exitCode = undefined;
    }
  });

  it("retains 150 nodes and counts unique files reached through omitted branches", async () => {
    const paths = Array.from({ length: 151 }, (_, i) => "part" + String(i).padStart(3, "0"));
    const refs = paths.map((part) => "res://" + part + ".tscn");
    const root = makeProject({
      "project.godot": projectWithMain,
      "main.tscn": scene("Main", refs),
      "exact.tscn": scene("Exact", refs.slice(0, 149)),
      "one-over.tscn": scene("OneOver", refs.slice(0, 150)),
      "shared.tscn": scene("Shared"),
      ...Object.fromEntries(paths.map((part, i) => [part + ".tscn", scene(part, i >= 149 ? ["res://shared.tscn"] : [])])),
    });
    const exact = (await graph(root, "exact.tscn", "--depth", "1")).output;
    expect(exact.match(/^  n\d+\[/gm)).toHaveLength(150);
    expect(exact).not.toContain("left out");
    const over = (await graph(root, "one-over.tscn", "--depth", "1")).output;
    expect(over).toContain("  %% 1 file left out (150-node limit).\n```\n\n1 file left out (150-node limit).\n");
    const full = await graph(root, "--depth", "2");
    expect(full.exitCode).toBe(0);
    expect(full.output.match(/^  n\d+\[/gm)).toHaveLength(150);
    expect(full.output).toContain('  n149["res://part148.tscn"]\n');
    expect(full.output).not.toMatch(/part149|part150|shared\.tscn/);
    expect(full.output).toContain("  %% 3 files left out (150-node limit).\n```\n\n3 files left out (150-node limit).\n");
    expect(await graph(root, "--depth", "2")).toEqual(full);
  });

  it("keeps late discovery links within the 500-link limit", async () => {
    const paths = Array.from({ length: 24 }, (_, i) => "part" + String(i).padStart(2, "0"));
    const refs = paths.map((part) => "res://" + part + ".tscn");
    const root = makeProject({
      "project.godot": projectWithMain,
      "main.tscn": scene("Main", refs),
      "leaf.tscn": scene("Leaf"),
      ...Object.fromEntries(paths.map((part, i) => [
        part + ".tscn",
        scene(part, [...refs.filter((_, j) => i !== j), ...(i === 23 ? ["res://leaf.tscn"] : [])]),
      ])),
    });
    const { output } = await graph(root);
    expect(output.match(/^  n\d+ --> n\d+$/gm)).toHaveLength(500);
    expect(output).toContain('  n25["res://leaf.tscn"]\n');
    expect(output).toContain("  n24 --> n25\n");
    expect(output).toContain("  %% 77 links left out (500-link limit).\n```\n\n77 links left out (500-link limit).\n");
  });

  it("quotes literal punctuation and encodes control characters on one line", () => {
    const file = 'res://café " #quot; &amp; literal\\n (end) [draft] `note`\nnext\t\u0001.tscn';
    const output = formatDepsGraph({ edgesOf: () => [], exists: (path) => path === file, missing: new Map() }, file);
    expect(output.split("\n")).toEqual([
      "```mermaid",
      "flowchart LR",
      '  n0["res://café #quot; #35;quot#59; #38;amp#59; literal#92;n #40;end#41; #91;draft#93; #96;note#96;#92;nnext#92;t#92;u0001.tscn"]',
      "```",
      "",
    ]);
  });
});
