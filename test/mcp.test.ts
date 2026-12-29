import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Tier } from "../src/mcp/server.js";
import { DEMO, FIXTURES, makeProject, runCli, tempFolder } from "./helpers.js";

async function connect(tier: Tier, root = DEMO) {
  const server = createServer({ tier, root, godot: "/no/such/godot" });
  const client = new Client({ name: "test", version: "1.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return { client, close: () => Promise.all([client.close(), server.close()]) };
}

type Result = { content: { type: string; text: string }[]; isError?: boolean };
const textOf = (r: unknown) =>
  (r as Result).content.map((c) => c.text).join("\n");

describe("MCP server (cheap profile)", () => {
  let client: Client;
  let close: () => Promise<unknown>;
  beforeAll(async () => ({ client, close } = await connect("cheap")));
  afterAll(() => close());

  it("lists the tools with read-only hints", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "godot_animation",
      "godot_api",
      "godot_api_search",
      "godot_asset",
      "godot_bisect",
      "godot_capture",
      "godot_check",
      "godot_checklist",
      "godot_code",
      "godot_collisions",
      "godot_debug",
      "godot_deps",
      "godot_diff",
      "godot_docs",
      "godot_doctor",
      "godot_dream",
      "godot_editor",
      "godot_explore",
      "godot_export",
      "godot_export_run",
      "godot_feedback",
      "godot_feel",
      "godot_fix",
      "godot_format",
      "godot_game",
      "godot_impact",
      "godot_leaks",
      "godot_lesson_add",
      "godot_lessons",
      "godot_live",
      "godot_logs",
      "godot_look",
      "godot_merge",
      "godot_metrics",
      "godot_migrate",
      "godot_model_brief",
      "godot_model_build",
      "godot_model_identify",
      "godot_model_inspect",
      "godot_model_library",
      "godot_model_lint",
      "godot_model_spec",
      "godot_model_view",
      "godot_netplay",
      "godot_new",
      "godot_perf",
      "godot_play",
      "godot_playtest",
      "godot_preset",
      "godot_project_edit",
      "godot_rename",
      "godot_resource_edit",
      "godot_review",
      "godot_saves",
      "godot_scan",
      "godot_scenario",
      "godot_scene_edit",
      "godot_screenshot",
      "godot_session",
      "godot_shader",
      "godot_sound",
      "godot_test",
      "godot_tilemap",
      "godot_translations",
      "godot_tune",
      "godot_uid",
      "godot_undo",
      "godot_usages",
      "godot_world",
    ]);
    expect(
      tools.find((t) => t.name === "godot_scan")?.annotations?.readOnlyHint,
    ).toBe(true);
    expect(
      tools.find((t) => t.name === "godot_api")?.inputSchema.required,
    ).toEqual(["query"]);
  });

  it("returns the CLI's untrimmed Mermaid from godot_deps, including successful diagnostics", async () => {
    const root = makeProject({
      "project.godot": '[application]\nrun/main_scene="res://main.tscn"\n',
      "main.tscn": '[gd_scene format=3]\n[ext_resource type="PackedScene" path="res://other.tscn" id="1"]\n[node name="Main" type="Node"]\n',
      "other.tscn": '[gd_scene format=3]\n[ext_resource type="PackedScene" path="res://main.tscn" id="1"]\n[ext_resource type="Texture2D" path="res://missing.png" id="2"]\n[node name="Other" type="Node"]\n',
    });
    const { client, close } = await connect("cheap", root);
    const call = (args: Record<string, unknown>) => client.callTool({ name: "godot_deps", arguments: { op: "graph", ...args } });
    try {
      const defaultGraph = await call({});
      const cli = await runCli(["deps", "--path", root, "graph"]);
      expect(cli.exitCode).toBe(0);
      expect(defaultGraph.isError).toBeFalsy();
      expect(textOf(defaultGraph)).toBe(cli.output);
      expect(textOf(defaultGraph)).toContain("res://missing.png (missing)");
      expect(textOf(defaultGraph)).toContain("  class n0,n1 loop\n");

      const explicit = await call({ file: "./other.tscn", depth: 0, later: true });
      const start = await runCli(["deps", "--path", root, "graph", "./other.tscn", "--depth", "0", "--later"]);
      expect(start.exitCode).toBe(0);
      expect(explicit.isError).toBeFalsy();
      expect(textOf(explicit)).toBe(start.output);

      for (const depth of [-1, 1.5]) {
        const invalid = await call({ depth });
        expect(invalid.isError).toBe(true);
        expect(textOf(invalid)).toContain("depth");
      }
    } finally {
      await close();
    }
  });

  it("documents setget and @rpc rewrites in the godot_migrate tool description", async () => {
    const { tools } = await client.listTools();
    const migrate = tools.find((t) => t.name === "godot_migrate");
    expect(migrate?.description).toMatch(/network keywords to @rpc\(\.\.\.\)/);
    expect(migrate?.description).toMatch(/setget to property syntax/);
  });

  it("edits import settings through godot_resource_edit, and refuses an unknown option", async () => {
    const root = makeProject({
      "project.godot": "config_version=5\n",
      "beep.wav.import": '[remap]\n\nimporter="wav"\ntype="AudioStreamWAV"\n\n[params]\n\nedit/loop_mode=0\n',
    });
    const server = createServer({ tier: "cheap", root, godot: "/no/such/godot" });
    const local = new Client({ name: "test", version: "1.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), local.connect(b)]);
    const call = (args: Record<string, unknown>) => local.callTool({ name: "godot_resource_edit", arguments: { file: "res://beep.wav", ...args } });
    const dry = (await call({ ops: [{ op: "set", key: "edit/loop_mode", value: "Forward" }] })) as Result;
    expect(dry.isError).toBeFalsy();
    expect(textOf(dry)).toContain("+ edit/loop_mode=2");
    const written = (await call({ ops: [{ op: "set", key: "edit/loop_mode", value: 2 }], write: true })) as Result;
    expect(textOf(written)).toMatch(/reimport skipped: not reimported/);
    const bad = (await call({ ops: [{ op: "set", key: "edit/loop", value: "1" }] })) as Result;
    expect(bad.isError).toBe(true);
    expect(textOf(bad)).toMatch(/no option edit\/loop; did you mean .*edit\/loop_mode/);
    await Promise.all([local.close(), server.close()]);
  });

  it("runs the tools for metrics, tilemaps, animations, new files, export presets and translations", async () => {
    const tiles = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]).toString("base64");
    const root = makeProject({
      "project.godot": 'config_version=5\n\n[application]\n\nconfig/name="T"\nrun/main_scene="res://level.tscn"\n',
      "player.gd": "extends Node\n\nsignal died\n\nfunc hit(n: int) -> void:\n\tif n > 3 and n < 9:\n\t\tdied.emit()\n",
      "level.tscn": `[gd_scene format=3]\n\n[node name="Level" type="Node2D"]\n\n[node name="Map" type="TileMapLayer" parent="."]\ntile_map_data = PackedByteArray("${tiles}")\n\n[node name="Sprite" type="Sprite2D" parent="."]\n\n[node name="Anim" type="AnimationPlayer" parent="."]\n`,
      "text.csv": "keys,en,nl\nHELLO,Hello,Hallo\n",
    });
    const server = createServer({ tier: "cheap", root, godot: "/no/such/godot" });
    const local = new Client({ name: "test", version: "1.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), local.connect(b)]);
    const call = async (name: string, args: Record<string, unknown> = {}) => (await local.callTool({ name, arguments: args })) as Result;
    const ok = (r: Result) => {
      expect(r.isError, textOf(r)).not.toBe(true);
      return textOf(r);
    };

    expect(ok(await call("godot_metrics", { op: "complexity", threshold: 1 }))).toMatch(/hit/);
    expect(ok(await call("godot_metrics", { op: "signals" }))).toMatch(/died/);
    expect(ok(await call("godot_metrics", { op: "signals", mermaid: true }))).toMatch(/flowchart/);
    expect(ok(await call("godot_metrics", { op: "stats" }))).toMatch(/1 script|scripts/);

    expect(ok(await call("godot_tilemap", { scene: "res://level.tscn", op: "read" }))).toMatch(/1 cell/);
    ok(await call("godot_tilemap", { scene: "res://level.tscn", op: "set", cells: [{ x: 2, y: 1, source: 0, atlas: [1, 0] }], write: true }));
    expect(ok(await call("godot_tilemap", { scene: "res://level.tscn", op: "read" }))).toMatch(/2 cells/);

    ok(await call("godot_animation", { scene: "res://level.tscn", op: "create", name: "walk", length: 1, write: true }));
    ok(await call("godot_animation", { scene: "res://level.tscn", op: "add_track", animation: "walk", path: "Sprite:position", keys: [{ time: 0, value: "Vector2(0, 0)" }, { time: 1, value: "Vector2(10, 0)" }], write: true }));
    expect(ok(await call("godot_animation", { scene: "res://level.tscn", op: "read" }))).toMatch(/walk[^]*Sprite:position/);
    const wrong = await call("godot_animation", { scene: "res://level.tscn", op: "add_track", animation: "walk", path: "Sprit:position", keys: [{ time: 0, value: "Vector2(0, 0)" }] });
    expect(wrong.isError).toBe(true);

    writeFileSync(join(root, "messy.gd"), "extends Node\n\nfunc f( a,b ):\n\treturn a+b   \n");
    expect(ok(await call("godot_format", { files: ["res://messy.gd"] }))).toMatch(/messy\.gd/);
    expect(readFileSync(join(root, "messy.gd"), "utf8")).toContain("f( a,b )");
    ok(await call("godot_format", { files: ["res://messy.gd"], write: true }));
    expect(readFileSync(join(root, "messy.gd"), "utf8")).toBe("extends Node\n\n\nfunc f(a, b):\n\treturn a + b\n");

    expect(ok(await call("godot_editor", { op: "ops" }))).toMatch(/reload_scene/);
    expect(ok(await call("godot_editor", { op: "addon" }))).toMatch(/not installed/i);
    const noEditor = await call("godot_editor", { op: "status" });
    expect(noEditor.isError).toBe(true);
    expect(textOf(noEditor)).toMatch(/godotwright editor install/);

    expect(ok(await call("godot_new", { op: "script", file: "res://enemy.gd", template: "character_2d" }))).toMatch(/enemy\.gd/);
    expect(existsSync(join(root, "enemy.gd"))).toBe(true);
    expect(ok(await call("godot_new", { op: "shader", file: "res://glow.gdshader", write: false }))).toMatch(/shader_type canvas_item/);
    expect(existsSync(join(root, "glow.gdshader"))).toBe(false);
    ok(await call("godot_new", { op: "project", dir: "fresh", kind: "3d" }));
    expect(readFileSync(join(root, "fresh", "project.godot"), "utf8")).toMatch(/config_version=5/);
    expect((await call("godot_new", { op: "project", dir: "fresh" })).isError).toBe(true);

    ok(await call("godot_preset", { op: "add", platform: "Linux", export_path: "build/game.x86_64", write: true }));
    expect(ok(await call("godot_preset", { op: "list" }))).toMatch(/Linux/);
    expect(readFileSync(join(root, "export_presets.cfg"), "utf8")).toMatch(/\[preset\.0\]/);

    ok(await call("godot_translations", { op: "add", file: "res://text.csv", write: true }));
    expect(ok(await call("godot_translations", { op: "list" }))).toMatch(/text\.csv/);
    ok(await call("godot_translations", { op: "check", file: "res://text.csv" }));
    await Promise.all([local.close(), server.close()]);

    // A read-only server shows but does not write.
    const ro = createServer({ tier: "cheap", root, godot: "/no/such/godot", readOnly: true });
    const roClient = new Client({ name: "test", version: "1.0.0" });
    const [c, d] = InMemoryTransport.createLinkedPair();
    await Promise.all([ro.connect(c), roClient.connect(d)]);
    const roCall = async (name: string, args: Record<string, unknown>) => (await roClient.callTool({ name, arguments: args })) as Result;
    expect(textOf(await roCall("godot_new", { op: "script", file: "res://x.gd" }))).toMatch(/read-only session/);
    expect(textOf(await roCall("godot_new", { op: "project", dir: "other" }))).toMatch(/read-only session/);
    expect(textOf(await roCall("godot_tilemap", { scene: "res://level.tscn", op: "clear", write: true }))).toMatch(/read-only session/);
    expect(textOf(await roCall("godot_editor", { op: "install" }))).toMatch(/read-only session/);
    expect(textOf(await roCall("godot_editor", { op: "play" }))).toMatch(/read-only session/);
    expect(textOf(await roCall("godot_editor", { op: "status" }))).not.toMatch(/read-only session/);
    expect((await roCall("godot_new", { op: "script", file: "res://x.gd", write: false })).isError).not.toBe(true);
    expect(existsSync(join(root, "x.gd"))).toBe(false);
    await Promise.all([roClient.close(), ro.close()]);
  });

  it("answers godot_collisions, godot_impact and godot_diff from the project's files", async () => {
    const body = '[node name="Shape" type="CollisionShape2D" parent="."]\nshape = SubResource("c")\n';
    const head = '[gd_scene load_steps=2 format=3]\n\n[sub_resource type="CircleShape2D" id="c"]\n\n';
    const root = makeProject({
      "project.godot": 'config_version=5\n\n[application]\nrun/main_scene="res://coin.tscn"\n',
      "coin.tscn": `${head}[node name="Coin" type="Area2D"]\ncollision_mask = 2\n\n${body}`,
      "hero.tscn": `${head}[node name="Hero" type="CharacterBody2D"]\n\n${body}`,
      "old.tscn": '[gd_scene format=3]\n\n[node name="Coin" type="Area2D"]\n',
    });
    const server = createServer({ tier: "cheap", root, godot: "/no/such/godot" });
    const local = new Client({ name: "test", version: "1.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), local.connect(b)]);
    const call = async (name: string, args: Record<string, unknown> = {}) => (await local.callTool({ name, arguments: args })) as Result;

    const map = await call("godot_collisions");
    expect(map.isError).toBe(true);
    expect(textOf(map)).toContain("res://coin.tscn:5 Coin: its mask scans layer 2, but nothing in the project is on that layer [mask-empty-layer]");
    const pair = await call("godot_collisions", { between: ["Coin", "Hero"] });
    expect(pair.isError).toBe(true);
    expect(textOf(pair)).toContain("Coin detects Hero: no: its mask scans 2 = 2, the other one is on 1 = 1 (fix: collision_mask = 3 on it");
    expect(textOf(await call("godot_collisions", { layers: [2, 4] }))).toContain("layers 2, 4 = value 10");

    const impact = await call("godot_impact", { files: ["res://coin.tscn"] });
    expect(impact.isError).toBeFalsy();
    expect(textOf(impact)).toContain("res://coin.tscn (main scene, changed itself)");
    expect(textOf(await call("godot_impact"))).toMatch(/not in a git repository: pass files/);

    const diff = await call("godot_diff", { files: ["res://coin.tscn"], against: "res://old.tscn" });
    expect(diff.isError).toBeFalsy();
    expect(textOf(diff)).toContain("  ~ node Coin (Area2D): + collision_mask = 2\n  + node Shape (CollisionShape2D)");
    const noGit = await call("godot_diff");
    expect(noGit.isError).toBe(true);
    expect(textOf(noGit)).toMatch(/not in a git repository/);
    await Promise.all([local.close(), server.close()]);
  });

  it("does not call the tools that write learning read-only", async () => {
    const { tools } = await client.listTools();
    for (const name of ["godot_review", "godot_api"]) {
      const annotations = tools.find((t) => t.name === name)?.annotations;
      expect(annotations?.readOnlyHint, name).toBe(false);
      expect(annotations?.destructiveHint, name).toBe(false);
    }
    // Search records nothing, so it is read-only.
    expect(
      tools.find((t) => t.name === "godot_api_search")?.annotations
        ?.readOnlyHint,
    ).toBe(true);
  });

  it("lists and checks scenarios, and needs Godot to run or save one", async () => {
    const root = makeProject({
      "project.godot": "[application]\n",
      "main.tscn": '[gd_scene format=3]\n\n[node name="Main" type="Node"]\n',
      ".godotwright/scenarios/jump.json": '{"input": "10 tap jump", "frames": 70, "expect": ["Hero.velocity.y == -400 @ 10"]}',
    });
    const call = (args: Record<string, unknown>) => client.callTool({ name: "godot_scenario", arguments: { path: root, ...args } }) as Promise<Result>;
    expect(textOf(await call({ op: "list" }))).toBe('jump: main scene; 70 frames; input "10 tap jump"\n  Hero.velocity.y == -400 @ 10\n');
    const none = await call({ op: "run", name: "swim" });
    expect(none.isError).toBe(true);
    expect(textOf(none)).toContain('no scenarios matching "swim"');
    expect((await call({ op: "save" })).isError).toBe(true);
    const noGodot = await call({ op: "save", name: "jump2", scene: "res://main.tscn", input: "10 tap jump", expect: ["Hero.velocity.y == -400 @ 10"] });
    expect(noGodot.isError).toBe(true);
    expect(textOf(noGodot)).toMatch(/Godot/);
    const exists = await call({ op: "save", name: "jump", expect: ["Hero.velocity.y == -400 @ 10"] });
    expect(textOf(exists)).toContain("exists; pass overwrite");
  });

  it("sends step-by-step instructions", () => {
    expect(client.getInstructions()).toContain("Never guess API names");
  });

  it("scans the project briefly", async () => {
    const out = textOf(
      await client.callTool({ name: "godot_scan", arguments: {} }),
    );
    expect(out).toContain("project: Demo Game (Godot 4.7, Forward Plus)");
    expect(out).not.toContain(":12");
  });

  it("looks up the API and fails clearly on Godot 3 names", async () => {
    const ok = await client.callTool({
      name: "godot_api",
      arguments: { query: "CharacterBody2D.move_and_slide" },
    });
    expect(textOf(ok)).toContain("CharacterBody2D.move_and_slide() -> bool");
    const old = (await client.callTool({
      name: "godot_api",
      arguments: { query: "KinematicBody2D" },
    })) as Result;
    expect(old.isError).toBe(true);
    expect(textOf(old)).toContain("is called CharacterBody2D in Godot 4");
    const search = await client.callTool({
      name: "godot_api_search",
      arguments: { query: "is on floor", limit: 3 },
    });
    expect(textOf(search)).toContain("CharacterBody2D.is_on_floor()");
  });

  it("reviews unsaved code before it is written", async () => {
    const code =
      "extends CharacterBody2D\n\n\nfunc _physics_process(delta: float) -> void:\n\tvelocity = move_and_slide(velocity, Vector2.UP)\n";
    const out = textOf(
      await client.callTool({
        name: "godot_review",
        arguments: { code, file: "res://scripts/new_player.gd" },
      }),
    );
    expect(out).toContain(
      "findings in res://scripts/new_player.gd: 1 (1 error)",
    );
    expect(out).toContain(
      "res://scripts/new_player.gd:5: error [api/wrong-arguments] move_and_slide() takes 0 arguments, but 2 are given.",
    );
    const fixed =
      "extends CharacterBody2D\n\n\nfunc _physics_process(_delta: float) -> void:\n\tmove_and_slide()\n";
    const clean = textOf(
      await client.callTool({
        name: "godot_review",
        arguments: { code: fixed, file: "scripts/new_player.gd" },
      }),
    );
    expect(clean).toContain("No errors in these files.");
  });

  it("explains how to continue without Godot", async () => {
    const r = (await client.callTool({
      name: "godot_check",
      arguments: {},
    })) as Result;
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("not found or not executable");
  });

  it("exports with destructive hints, and reads a pack read-only without Godot", async () => {
    const { tools } = await client.listTools();
    expect(tools.find((t) => t.name === "godot_export_run")?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(tools.find((t) => t.name === "godot_export")?.annotations?.readOnlyHint).toBe(true);
    const root = makeProject({
      "project.godot": '[application]\nconfig/name="P"\nrun/main_scene="res://main.tscn"\n',
      "main.tscn": '[gd_scene format=3]\n\n[ext_resource type="Script" path="res://main.gd" id="1"]\n\n[node name="Main" type="Node"]\nscript = ExtResource("1")\n',
      "main.gd": 'extends Node\n\n\nfunc _ready() -> void:\n\tprint(FileAccess.get_file_as_string("res://data/b.json"))\n',
      "data/b.json": "{}",
      "export_presets.cfg": '[preset.0]\n\nname="Linux"\nplatform="Linux"\nexport_filter="all_resources"\n',
    });
    const read = (await client.callTool({ name: "godot_export", arguments: { path: root, pck: `${FIXTURES}/pck/game.pck` } })) as Result;
    expect(read.isError).toBeFalsy();
    expect(textOf(read)).toMatch(/^export pck: .*game\.pck: ok\npack: 11 files/);
    const run = (await client.callTool({ name: "godot_export_run", arguments: { path: root, preset: "Linux" } })) as Result;
    expect(run.isError).toBe(true);
    expect(textOf(run)).toContain("not found or not executable");
    const noPreset = (await client.callTool({ name: "godot_export_run", arguments: { path: root } })) as Result;
    expect(textOf(noPreset)).toBe("pack needs preset (its name or number)");
    // An out outside the project is refused before anything is deleted or written.
    const keep = join(tempFolder("gw-outside-"), "keep.pck");
    writeFileSync(keep, "PRECIOUS");
    const escape = (await client.callTool({ name: "godot_export_run", arguments: { path: root, preset: "Linux", out: keep, frames: 0 } })) as Result;
    expect(escape.isError).toBe(true);
    expect(textOf(escape)).toContain("is outside the project");
    expect(readFileSync(keep, "utf8")).toBe("PRECIOUS");
  });

  it("reviews an upgrade between 4.x releases with from and target", async () => {
    const root = makeProject({
      "project.godot": '[application]\nconfig/name="Old"\nconfig/features=PackedStringArray("4.5")\n',
      "main.tscn": '[gd_scene format=3]\n\n[node name="Main" type="Node3D"]\n\n[node name="Skel" type="Skeleton3D" parent="."]\n\n[node name="Body" type="MeshInstance3D" parent="Skel"]\n',
    });
    const review = textOf(await client.callTool({ name: "godot_review", arguments: { path: root, target: "4.6" } }));
    expect(review).toContain("; upgrade 4.5 -> 4.6");
    expect(review).toContain("[api/upgrade-mesh-skeleton]");
    const later = (await client.callTool({ name: "godot_review", arguments: { path: root, target: "4.9" } })) as Result;
    expect(later.isError).toBe(true);
    expect(textOf(later)).toContain("compare_godot");
  });

  it("asks for a second binary when compare_godot is next and GODOT_NEXT is unset", async () => {
    const saved = process.env["GODOT_NEXT"];
    delete process.env["GODOT_NEXT"];
    try {
      const r = (await client.callTool({ name: "godot_check", arguments: { compare_godot: "next" } })) as Result;
      expect(r.isError).toBe(true);
      expect(textOf(r)).toContain("GODOT_NEXT");
    } finally {
      if (saved !== undefined) process.env["GODOT_NEXT"] = saved;
    }
  });

  it("returns errors as tool errors, not crashes", async () => {
    const r = (await client.callTool({
      name: "godot_scan",
      arguments: { path: "/no/such/project" },
    })) as Result;
    expect(r.isError).toBe(true);
    expect(textOf(r)).toBe("/no/such/project: no such file or directory");
  });
});

describe("MCP server (premium profile)", () => {
  let client: Client;
  let close: () => Promise<unknown>;
  beforeAll(
    async () =>
      ({ client, close } = await connect("premium", `${FIXTURES}/messy`)),
  );
  afterAll(() => close());

  it("gives full detail by default", async () => {
    const scan = textOf(
      await client.callTool({ name: "godot_scan", arguments: {} }),
    );
    expect(scan).toContain("func DoDamage(amount)");
    const review = textOf(
      await client.callTool({
        name: "godot_review",
        arguments: { files: ["res://scripts/enemy.gd"] },
      }),
    );
    expect(review).toContain("fix: ");
    expect(review).toContain("[quality/naming]");
    expect(review).not.toContain("old_player.gd");
    const rules = textOf(
      await client.callTool({ name: "godot_checklist", arguments: {} }),
    );
    expect(rules).toContain("[api/wrong-arguments] (error)");
  });

  it("reads focus paths as the project names its files", async () => {
    const exact = textOf(
      await client.callTool({
        name: "godot_review",
        arguments: { files: ["res://scripts/enemy.gd"] },
      }),
    );
    expect(exact).toContain("res://scripts/enemy.gd:");
    for (const file of [
      "./scripts/enemy.gd",
      "scripts/../scripts/enemy.gd",
      "/scripts/enemy.gd",
    ]) {
      const out = textOf(
        await client.callTool({
          name: "godot_review",
          arguments: { files: [file] },
        }),
      );
      expect(out, file).toBe(exact);
    }
    const code =
      "extends CharacterBody2D\n\n\nfunc _physics_process(delta: float) -> void:\n\tvelocity = move_and_slide(velocity, Vector2.UP)\n";
    const fresh = await client.callTool({
      name: "godot_review",
      arguments: { code, file: "./scripts/new_player.gd" },
    });
    expect(textOf(fresh)).toContain(
      "res://scripts/new_player.gd:5: error [api/wrong-arguments]",
    );
    expect(textOf(fresh)).not.toContain("res://./");
  });

  it("does not report a clean verdict for a file that is not in the project", async () => {
    const missing = (await client.callTool({
      name: "godot_review",
      arguments: { files: ["./scripts/nope.gd"] },
    })) as Result;
    expect(missing.isError).toBe(true);
    expect(textOf(missing)).toContain(
      "no such file in the project: res://scripts/nope.gd",
    );
    expect(textOf(missing)).not.toContain("No errors");
    const escape = (await client.callTool({
      name: "godot_review",
      arguments: { files: ["../scripts/enemy.gd"] },
    })) as Result;
    expect(textOf(escape)).toContain(
      "no such file in the project: res://../scripts/enemy.gd",
    );
  });

  it("keeps the screenshot baseline folder inside the project", async () => {
    for (const baseline_dir of ["../outside", "/tmp/gw-escape-baselines"]) {
      const r = (await client.callTool({ name: "godot_screenshot", arguments: { scene: "res://main.tscn", baseline: "evil", baseline_dir } })) as Result;
      expect(r.isError).toBe(true);
      expect(textOf(r)).toContain("outside the project");
    }
    expect(existsSync(`${FIXTURES}/outside`)).toBe(false);
  });

  it("finds what is wrong, in order, and fixes what is mechanical", async () => {
    const root = makeProject({
      "project.godot": '[application]\nconfig/name="Doc"\nconfig/features=PackedStringArray("4.7")\n',
      "a.gd": 'extends Node\n\n\nfunc f(x: Node) -> void:\n\tif x is Node3D and is_instance_valid(x):\n\t\tprint("CafÃ©")\n\tlook_at_smooth()\n',
    });
    const doc = ((await client.callTool({ name: "godot_doctor", arguments: { path: root, godot: false, symptom: "helicopter slides off moving ship" } })) as { content: { text: string }[] }).content[0]!.text;
    expect(doc).toMatch(/^doctor: Doc: 2 problems to fix, 2 to look at/);
    expect(doc).toMatch(/1\. error \[api\/unknown-function\]/);
    expect(doc).toMatch(/godot_fix can do this/);
    expect(doc).toMatch(/physics\/moving-platform-velocity/);
    expect(doc).toMatch(/Next:\n  1\) apply the 2 mechanical fixes with godot_fix/);
    const fix = ((await client.callTool({ name: "godot_fix", arguments: { path: root, write: true } })) as { content: { text: string }[] }).content[0]!.text;
    expect(fix).toMatch(/^fix: 2 fixes in 1 file \(written, journal #1: godot_undo reverts it\)/);
    expect(fix).toMatch(/after the fixes: 1 error and 0 warnings left/);
  });

  it("names a mistyped rule or file for godot_fix instead of reporting nothing to fix", async () => {
    const root = makeProject({
      "project.godot": '[application]\nconfig/name="T"\nconfig/features=PackedStringArray("4.7")\n',
      "a.gd": "extends Node\n",
    });
    const bad = await client.callTool({ name: "godot_fix", arguments: { path: root, rules: ["api/infer-varaint"] } });
    expect((bad as Result).isError).toBe(true);
    expect(textOf(bad)).toContain('unknown rule "api/infer-varaint"; did you mean api/infer-variant?');
    const missing = await client.callTool({ name: "godot_fix", arguments: { path: root, files: ["res://mian.gd"] } });
    expect((missing as Result).isError).toBe(true);
    expect(textOf(missing)).toContain("res://mian.gd does not exist in the project");
  });

  it("describes all tools in its instructions", () => {
    expect(client.getInstructions()).toContain(
      "godot_checklist lists every AAA rule",
    );
    expect(client.getInstructions()).toContain(
      "godot_feedback marks a review finding",
    );
  });

  it("hides a finding after feedback says it is wrong", async () => {
    const files = ["res://scripts/old_player.gd"];
    const before = textOf(
      await client.callTool({ name: "godot_review", arguments: { files } }),
    );
    const line = before
      .split("\n")
      .find((l) => l.includes('Method "empty()"'))!;
    expect(line).toBeTruthy();
    const noted = textOf(
      await client.callTool({
        name: "godot_feedback",
        arguments: { finding: line, verdict: "wrong" },
      }),
    );
    expect(noted).toContain("api/unknown-member");
    const after = textOf(
      await client.callTool({ name: "godot_review", arguments: { files } }),
    );
    expect(after).not.toContain('Method "empty()"');
    expect(after).toContain("1 finding hidden");
    const bad = (await client.callTool({
      name: "godot_feedback",
      arguments: { finding: "nonsense", verdict: "wrong" },
    })) as Result;
    expect(bad.isError).toBe(true);
  });

  it("says so when learning is off instead of noting the feedback", async () => {
    process.env["GODOTWRIGHT_LEARN"] = "0";
    try {
      const line =
        "res://scripts/player.gd:3: warning [quality/unused-variable] x is never used";
      const off = (await client.callTool({
        name: "godot_feedback",
        arguments: { finding: line, verdict: "wrong" },
      })) as Result;
      expect(off.isError).toBe(true);
      expect(textOf(off)).toContain("Learning is off");
    } finally {
      delete process.env["GODOTWRIGHT_LEARN"];
    }
  });
});

describe("MCP lessons", () => {
  let client: Client;
  let close: () => Promise<unknown>;
  beforeAll(async () => ({ client, close } = await connect("premium", `${FIXTURES}/messy`)));
  afterAll(() => close());

  it("finds lessons by words, by a Godot message and by id, and lists gaps", async () => {
    const byWords = textOf(
      await client.callTool({ name: "godot_lessons", arguments: { query: "helicopter slides off a moving ship deck" } }),
    );
    expect(byWords.split("\n")[0]).toContain("physics/moving-platform-velocity");
    const byError = textOf(
      await client.callTool({
        name: "godot_lessons",
        arguments: { error: 'Parse Error: Cannot infer the type of "ox" variable because the value doesn\'t have a set type.' },
      }),
    );
    expect(byError).toContain("gdscript/variant-loop-inference");
    const byId = textOf(await client.callTool({ name: "godot_lessons", arguments: { query: "gameplay/time-scale" } }));
    expect(byId).toContain("symptom:");
    const none = (await client.callTool({ name: "godot_lessons", arguments: { query: "zzzz qqqq" } })) as Result;
    expect(none.isError).toBe(true);
    expect(textOf(await client.callTool({ name: "godot_lessons", arguments: { gaps: true } }))).toMatch(/no gaps yet|did not predict/);
  });

  it("keeps a lesson learned here, scrubbed, and takes feedback on lessons", async () => {
    const kept = textOf(
      await client.callTool({
        name: "godot_lesson_add",
        arguments: {
          title: "Wheels sink when a vehicle spawns before the terrain collider exists",
          fix: "Wait one physics frame after adding the terrain, then place the vehicle.",
          symptom: "The truck in res://levels/farm.tscn sank into the hill.",
          topic: "physics",
          error: 'Node not found: "Wheels/FrontLeft" (relative to "/root/Main/Truck").',
        },
      }),
    );
    expect(kept).toContain("local/wheels-sink-when-a-vehicle-spawns");
    expect(kept).not.toContain("farm.tscn");
    const found = textOf(await client.callTool({ name: "godot_lessons", arguments: { query: "vehicle sinks into terrain at spawn" } }));
    expect(found).toContain("[learned here]");
    const helped = textOf(
      await client.callTool({ name: "godot_feedback", arguments: { lesson: "gameplay/time-scale", verdict: "right" } }),
    );
    expect(helped).toContain("helped");
    const both = (await client.callTool({
      name: "godot_feedback",
      arguments: { lesson: "gameplay/time-scale", finding: "x", verdict: "right" },
    })) as Result;
    expect(both.isError).toBe(true);
    const unknown = (await client.callTool({ name: "godot_feedback", arguments: { lesson: "no/such-lesson", verdict: "wrong" } })) as Result;
    expect(unknown.isError).toBe(true);
    const refused = (await client.callTool({
      name: "godot_lesson_add",
      arguments: { title: "OldPlayer fix", fix: "Set jump_hieght in OldPlayer.apply()" },
    })) as Result;
    expect(refused.isError).toBe(true);
  });

  it("names the lessons behind review findings", async () => {
    const out = textOf(await client.callTool({ name: "godot_review", arguments: {} }));
    expect(out).toMatch(/lessons behind these findings \(godot_lessons <id>\): .*->/);
  });
});

describe("MCP server tier", () => {
  it("names the valid tiers when the tier is neither cheap nor premium", () => {
    for (const tier of ["Premium", "fast", "", "toString"]) {
      expect(
        () => createServer({ tier: tier as Tier, root: DEMO }),
        tier,
      ).toThrow(`tier must be cheap or premium, got "${tier}"`);
    }
  });
});

describe("MCP Registry entry", () => {
  const read = (file: string) =>
    JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), "utf8"));
  const pkg = read("package.json") as {
    name: string;
    version: string;
    mcpName: string;
  };
  const server = read("server.json") as {
    name: string;
    description: string;
    version: string;
    packages: {
      registryType: string;
      identifier: string;
      version: string;
      packageArguments: { value?: string }[];
    }[];
  };

  it("matches the npm package, so the registry accepts it", () => {
    expect(server.name).toBe(pkg.mcpName);
    expect(server.version).toBe(pkg.version);
    expect(server.description.length).toBeLessThanOrEqual(100);
    expect(server.packages).toHaveLength(1);
    expect(server.packages[0]).toMatchObject({
      registryType: "npm",
      identifier: pkg.name,
      version: pkg.version,
    });
    expect(server.packages[0]?.packageArguments[0]?.value).toBe("mcp");
  });
});
