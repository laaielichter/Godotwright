import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { uidCommand } from "../src/commands/uid.js";
import { undoJournal } from "../src/journal/journal.js";
import { createServer } from "../src/mcp/server.js";
import { ProtectedPathError } from "../src/project/protect.js";
import { seededUid } from "../src/scene/uid.js";
import { formatUidSync, syncUids, UID_PRE_COMMIT_HOOK } from "../src/uid/sync.js";
import { commitAll } from "./git-helpers.js";
import { DEMO, makeProject, runCli } from "./helpers.js";

const PROJECT = '; Engine configuration file.\nconfig_version=5\n\n[application]\n\nconfig/name="Uids"\nconfig/features=PackedStringArray("4.7", "Forward Plus")\n';
const ENEMY = 'extends CharacterBody2D\n\n@export var speed := 80.0\n\n\nfunc _on_hit() -> void:\n\tpass\n';
const MAIN = (path: string) =>
  `[gd_scene load_steps=2 format=3 uid="uid://bmain0scene1"]\n\n[ext_resource type="Script" uid="uid://benemy0script" path="${path}" id="1_e"]\n\n[node name="Main" type="Node2D"]\n\n[node name="Enemy" type="CharacterBody2D" parent="."]\nscript = ExtResource("1_e")\nspeed = 120.0\n\n[connection signal="ready" from="Enemy" to="Enemy" method="_on_hit"]\n`;

/** A Godot 4.7 project whose main scene uses scripts/enemy.gd by uid and path. */
function project(extra: Record<string, string> = {}): string {
  return makeProject({
    "project.godot": PROJECT,
    "main.tscn": MAIN("res://scripts/enemy.gd"),
    "scripts/enemy.gd": ENEMY,
    "scripts/enemy.gd.uid": "uid://benemy0script\n",
    ...extra,
  });
}

const read = (root: string, file: string) => readFileSync(join(root, file), "utf8");
const has = (root: string, file: string) => existsSync(join(root, file));
const git = (root: string, ...args: string[]) => execFileSync("git", ["-C", root, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], { stdio: "ignore" });
/** Moves a file the way an IDE or a shell does: no .uid, no git. */
function move(root: string, from: string, to: string): void {
  mkdirSync(dirname(join(root, to)), { recursive: true });
  renameSync(join(root, from), join(root, to));
}

describe("uid sync after a git mv", () => {
  it("moves the .uid left behind next to the file git moved, points the scene at it with the uid kept, and undo puts it back", async () => {
    const root = project();
    commitAll(root);
    mkdirSync(join(root, "actors"));
    git(root, "mv", "scripts/enemy.gd", "actors/enemy.gd");

    const check = await runCli(["uid", "check", root]);
    expect(check.exitCode).toBe(1);
    expect(check.output).toContain("uid check: out of sync: 1 .uid file to move, 1 path to rewrite");

    const plan = syncUids(root);
    expect(plan.git).toBe(true);
    expect(plan.moves).toEqual([{ from: "res://scripts/enemy.gd.uid", to: "res://actors/enemy.gd.uid", uid: "uid://benemy0script", source: "res://actors/enemy.gd", how: "git rename" }]);
    expect(plan.paths).toEqual([{ file: "res://main.tscn", line: 3, from: "res://scripts/enemy.gd", to: "res://actors/enemy.gd", kind: "ext_resource" }]);
    expect(plan.stamps).toEqual([]);
    const text = formatUidSync(plan);
    expect(text).toContain("move res://scripts/enemy.gd.uid -> res://actors/enemy.gd.uid (uid://benemy0script; git rename)");
    expect(text).toContain("path res://main.tscn:3 res://scripts/enemy.gd -> res://actors/enemy.gd (uid kept)");
    expect(text).toContain("(dry run: pass write to apply)");
    // The dry run changed nothing.
    expect(has(root, "scripts/enemy.gd.uid")).toBe(true);

    const done = await runCli(["uid", "sync", root, "--write"]);
    expect(done.exitCode).toBe(0);
    expect(done.output).toMatch(/written, journal #\d+: godot_undo reverts it/);
    expect(has(root, "scripts/enemy.gd.uid")).toBe(false);
    expect(read(root, "actors/enemy.gd.uid")).toBe("uid://benemy0script\n");
    expect(read(root, "main.tscn")).toContain('[ext_resource type="Script" uid="uid://benemy0script" path="res://actors/enemy.gd" id="1_e"]');
    expect((await runCli(["uid", "check", root])).output).toBe("uid check: in sync\n");

    undoJournal(root);
    expect(read(root, "scripts/enemy.gd.uid")).toBe("uid://benemy0script\n");
    expect(has(root, "actors/enemy.gd.uid")).toBe(false);
    expect(read(root, "main.tscn")).toBe(MAIN("res://scripts/enemy.gd"));
  });

  it("follows a git mv that was already committed, and later renames of the same file", () => {
    const root = project();
    commitAll(root);
    mkdirSync(join(root, "actors"));
    git(root, "mv", "scripts/enemy.gd", "actors/enemy.gd");
    git(root, "commit", "-q", "-m", "move");
    git(root, "mv", "actors/enemy.gd", "actors/foe.gd");
    git(root, "commit", "-q", "-m", "rename");
    const plan = syncUids(root);
    expect(plan.moves.map((m) => [m.to, m.how])).toEqual([["res://actors/foe.gd.uid", "git rename"]]);
    expect(plan.paths.map((p) => p.to)).toEqual(["res://actors/foe.gd"]);
  });

  it("replaces a new .uid the editor made for the moved file when nothing uses it, and asks when both uids are used", () => {
    const root = project();
    commitAll(root);
    mkdirSync(join(root, "actors"));
    git(root, "mv", "scripts/enemy.gd", "actors/enemy.gd");
    writeFileSync(join(root, "actors/enemy.gd.uid"), "uid://cfresh0editor\n");
    const plan = syncUids(root, { write: true });
    expect(plan.moves).toEqual([expect.objectContaining({ to: "res://actors/enemy.gd.uid", how: "git rename", replaces: "uid://cfresh0editor" })]);
    expect(read(root, "actors/enemy.gd.uid")).toBe("uid://benemy0script\n");
    expect(has(root, "scripts/enemy.gd.uid")).toBe(false);

    const both = project({ "other.tscn": '[gd_scene format=3 uid="uid://bother0scene"]\n\n[ext_resource type="Script" uid="uid://cfresh0editor" path="res://actors/enemy.gd" id="1"]\n\n[node name="O" type="Node"]\nscript = ExtResource("1")\n' });
    commitAll(both);
    mkdirSync(join(both, "actors"));
    git(both, "mv", "scripts/enemy.gd", "actors/enemy.gd");
    writeFileSync(join(both, "actors/enemy.gd.uid"), "uid://cfresh0editor\n");
    const asked = syncUids(both, { write: true });
    expect(asked.moves).toEqual([]);
    expect(asked.byHand[0]?.why).toContain("both uids are used");
    expect(has(both, "scripts/enemy.gd.uid")).toBe(true);
  });

  it("deletes the .uid left behind when the moved file has its own uid and nothing uses the old one, and paths follow git", () => {
    const root = project({ "main.tscn": MAIN("res://scripts/enemy.gd").replace(' uid="uid://benemy0script"', "") });
    commitAll(root);
    mkdirSync(join(root, "actors"));
    git(root, "mv", "scripts/enemy.gd", "actors/enemy.gd");
    writeFileSync(join(root, "actors/enemy.gd.uid"), "uid://cfresh0editor\n");
    const plan = syncUids(root);
    expect(plan.deletes.map((d) => d.why)).toEqual(["res://scripts/enemy.gd moved to res://actors/enemy.gd (git), which has its own uid uid://cfresh0editor; nothing uses this one"]);
    expect(plan.paths.map((p) => `${p.file}:${p.line} ${p.to}`)).toEqual(["res://main.tscn:3 res://actors/enemy.gd"]);
  });

  it("pairs a file moved and renamed with a plain mv by its committed content", () => {
    const root = project();
    commitAll(root);
    move(root, "scripts/enemy.gd", "actors/foe.gd");
    const plan = syncUids(root);
    expect(plan.moves.map((m) => [m.from, m.to, m.how])).toEqual([["res://scripts/enemy.gd.uid", "res://actors/foe.gd.uid", "same content"]]);
  });

  it("does not count scripts without a .uid when git ignores .uid files", () => {
    const root = makeProject({ "project.godot": PROJECT, ".gitignore": "*.uid\n", "a.gd": "extends Node\n" });
    commitAll(root);
    const plan = syncUids(root);
    expect(plan.stamps).toEqual([]);
    expect(plan.notes[0]).toContain("git ignores res://a.gd.uid");
    expect(plan.inSync).toBe(true);
  });
});

describe("uid sync without git", () => {
  it("pairs by name when the file declares what the scene uses, and keeps a relative ext_resource path relative", () => {
    const root = makeProject({
      "project.godot": PROJECT,
      "levels/main.tscn": MAIN("../scripts/enemy.gd"),
      "scripts/enemy.gd": ENEMY,
      "scripts/enemy.gd.uid": "uid://benemy0script\n",
    });
    move(root, "scripts/enemy.gd", "actors/enemy.gd");
    const plan = syncUids(root, { write: true });
    expect(plan.git).toBe(false);
    expect(plan.moves.map((m) => [m.to, m.how])).toEqual([["res://actors/enemy.gd.uid", "same name"]]);
    expect(plan.paths).toEqual([{ file: "res://levels/main.tscn", line: 3, from: "../scripts/enemy.gd", to: "../actors/enemy.gd", kind: "ext_resource" }]);
    expect(read(root, "levels/main.tscn")).toContain('uid="uid://benemy0script" path="../actors/enemy.gd"');
    expect(syncUids(root).inSync).toBe(true);
  });

  it("never guesses between two files of that name that both fit", () => {
    const root = project();
    move(root, "scripts/enemy.gd", "a/enemy.gd");
    mkdirSync(join(root, "b"));
    writeFileSync(join(root, "b/enemy.gd"), ENEMY);
    const plan = syncUids(root, { write: true });
    expect(plan.moves).toEqual([]);
    expect(plan.byHand).toEqual([expect.objectContaining({ file: "res://scripts/enemy.gd.uid", uid: "uid://benemy0script", candidates: ["res://a/enemy.gd", "res://b/enemy.gd"] })]);
    expect(formatUidSync(plan)).toContain("by hand res://scripts/enemy.gd.uid (uid://benemy0script): 2 files of that name fit (res://a/enemy.gd, res://b/enemy.gd); move the .uid file next to the file it belongs to");
    // Nothing was written, and neither candidate got a uid of its own.
    expect(plan.written).toBe(false);
    expect(has(root, "scripts/enemy.gd.uid")).toBe(true);
    expect(has(root, "a/enemy.gd.uid") || has(root, "b/enemy.gd.uid")).toBe(false);
  });

  it("picks the one of two same-named files that declares what the scene uses", () => {
    const root = project();
    move(root, "scripts/enemy.gd", "a/enemy.gd");
    mkdirSync(join(root, "b"));
    writeFileSync(join(root, "b/enemy.gd"), "extends CharacterBody2D\n");
    const plan = syncUids(root);
    expect(plan.moves.map((m) => [m.source, m.how])).toEqual([["res://a/enemy.gd", "same name"]]);
    // b/enemy.gd is a new script without a .uid: it gets its own.
    expect(plan.stamps.map((s) => s.file)).toEqual(["res://b/enemy.gd.uid"]);
  });

  it("picks the shader of that name that declares the parameters the materials set", () => {
    const root = makeProject({
      "project.godot": PROJECT,
      "fx/glow.gdshader": "shader_type canvas_item;\nuniform vec4 tint : source_color = vec4(1.0);\n",
      "fx/glow.gdshader.uid": "uid://bglow0shader1\n",
      "mat.tres": '[gd_resource type="ShaderMaterial" load_steps=2 format=3 uid="uid://bglow00mat01"]\n\n[ext_resource type="Shader" uid="uid://bglow0shader1" path="res://fx/glow.gdshader" id="1"]\n\n[resource]\nshader = ExtResource("1")\nshader_parameter/tint = Color(1, 0, 0, 1)\n',
    });
    move(root, "fx/glow.gdshader", "shaders/glow.gdshader");
    mkdirSync(join(root, "old"));
    writeFileSync(join(root, "old/glow.gdshader"), "shader_type canvas_item;\nuniform float strength = 1.0;\n");
    const plan = syncUids(root);
    expect(plan.moves.map((m) => [m.source, m.how])).toEqual([["res://shaders/glow.gdshader", "same name"]]);
    expect(plan.paths.map((p) => `${p.file}:${p.line} ${p.to}`)).toEqual(["res://mat.tres:3 res://shaders/glow.gdshader"]);
  });

  it("counts C# scripts only in a C# project", () => {
    const plain = makeProject({ "project.godot": PROJECT, "Player.cs": "public partial class Player {}\n" });
    expect(syncUids(plain).stamps).toEqual([]);
    const csharp = makeProject({ "project.godot": PROJECT, "Uids.csproj": '<Project Sdk="Godot.NET.Sdk/4.7.2"></Project>\n', "Player.cs": "public partial class Player {}\n" });
    expect(syncUids(csharp).stamps.map((s) => s.file)).toEqual(["res://Player.cs.uid"]);
  });

  it("asks when the only file of that name lacks what the scene uses", () => {
    const root = project();
    rmSync(join(root, "scripts/enemy.gd"));
    mkdirSync(join(root, "a"));
    writeFileSync(join(root, "a/enemy.gd"), "extends CharacterBody2D\n");
    const plan = syncUids(root);
    expect(plan.moves).toEqual([]);
    expect(plan.byHand[0]?.why).toContain("res://a/enemy.gd has that name, but not what the references use (speed, _on_hit)");
  });

  it("pairs by the references when a scene already names the new path with the uid", () => {
    const root = project({ "main.tscn": MAIN("res://actors/foe.gd") });
    move(root, "scripts/enemy.gd", "actors/foe.gd");
    const plan = syncUids(root);
    expect(plan.moves.map((m) => [m.to, m.how])).toEqual([["res://actors/foe.gd.uid", "references"]]);
    expect(plan.paths).toEqual([]);
  });

  it("rewrites quoted res:// paths to the old place in code and settings", () => {
    const root = project({
      "project.godot": `${PROJECT}\n[autoload]\n\nEnemies="*res://scripts/enemy.gd"\n`,
      "spawner.gd": 'extends Node\n\nconst ENEMY := preload("res://scripts/enemy.gd")\nconst OTHER := "res://scripts/enemy.gd.bak"\n',
      "spawner.gd.uid": "uid://bspawner0gd\n",
    });
    move(root, "scripts/enemy.gd", "actors/enemy.gd");
    syncUids(root, { write: true });
    expect(read(root, "project.godot")).toContain('Enemies="*res://actors/enemy.gd"');
    expect(read(root, "spawner.gd")).toContain('preload("res://actors/enemy.gd")');
    expect(read(root, "spawner.gd")).toContain('"res://scripts/enemy.gd.bak"');
  });

  it("deletes a .uid whose file is gone when nothing uses it, and asks when something still does", () => {
    const root = makeProject({ "project.godot": PROJECT, "gone.gd.uid": "uid://bgone0000001\n" });
    const plan = syncUids(root, { write: true });
    expect(plan.deletes).toEqual([{ file: "res://gone.gd.uid", uid: "uid://bgone0000001", why: "res://gone.gd is gone and nothing uses uid://bgone0000001" }]);
    expect(has(root, "gone.gd.uid")).toBe(false);

    const used = project();
    rmSync(join(used, "scripts/enemy.gd"));
    const asked = syncUids(used, { write: true });
    expect(asked.deletes).toEqual([]);
    expect(asked.byHand[0]?.why).toContain("res://scripts/enemy.gd is gone, but 1 reference still uses it (res://main.tscn:3): restore the file, or change them");
    expect(has(used, "scripts/enemy.gd.uid")).toBe(true);
  });

  it("deletes a .uid whose uid lives with a copy now, and points the scene at the copy", () => {
    const root = project({ "actors/enemy.gd": ENEMY, "actors/enemy.gd.uid": "uid://benemy0script\n" });
    rmSync(join(root, "scripts/enemy.gd"));
    const plan = syncUids(root);
    expect(plan.deletes.map((d) => d.why)).toEqual(["res://actors/enemy.gd has this uid now; res://scripts/enemy.gd is gone"]);
    expect(plan.paths.map((p) => p.to)).toEqual(["res://actors/enemy.gd"]);
  });

  it("asks when the file moved but a copy has its uid too, and when two .uid files left behind hold one uid", () => {
    const root = project({ "boss.gd": ENEMY, "boss.gd.uid": "uid://benemy0script\n" });
    move(root, "scripts/enemy.gd", "actors/enemy.gd");
    const plan = syncUids(root);
    expect(plan.moves).toEqual([]);
    expect(plan.deletes).toEqual([]);
    expect(plan.byHand[0]).toEqual(expect.objectContaining({ file: "res://scripts/enemy.gd.uid", candidates: ["res://actors/enemy.gd", "res://boss.gd"] }));
    expect(plan.paths).toEqual([]);

    // A scene uses the uid with what both scripts declare, so each .uid has a file that fits by name.
    const twice = makeProject({
      "project.godot": PROJECT,
      "a/one.gd": ENEMY,
      "a/one.gd.uid": "uid://btwin00000001\n",
      "b/two.gd": ENEMY.replace("80.0", "1.0"),
      "b/two.gd.uid": "uid://btwin00000001\n",
      "main.tscn": MAIN("res://a/one.gd").replaceAll("uid://benemy0script", "uid://btwin00000001"),
    });
    move(twice, "a/one.gd", "c/one.gd");
    move(twice, "b/two.gd", "c/two.gd");
    const both = syncUids(twice);
    expect(both.moves).toEqual([]);
    expect(both.byHand.map((b) => b.file)).toEqual(["res://a/one.gd.uid", "res://b/two.gd.uid"]);
    expect(both.byHand[0]?.why).toContain("holds the same uid");
  });

  it("starts the sync when uid is given no subcommand", async () => {
    const root = project();
    move(root, "scripts/enemy.gd", "actors/enemy.gd");
    const out = await runCli(["uid", root, "--write"]);
    expect(out.exitCode).toBe(0);
    expect(out.output).toContain("1 .uid file to move, 1 path to rewrite (written");
    expect(has(root, "actors/enemy.gd.uid")).toBe(true);
  });

  it("points a stale path at the scene that has its uid (a scene moved outside the editor)", () => {
    const root = project({
      "levels/cave.tscn": '[gd_scene format=3 uid="uid://bcave00scene"]\n\n[node name="Cave" type="Node2D"]\n',
      "world.tscn": '[gd_scene format=3 uid="uid://bworld0scene"]\n\n[ext_resource type="PackedScene" uid="uid://bcave00scene" path="res://cave.tscn" id="1"]\n\n[node name="World" instance=ExtResource("1")]\n',
      "go.gd": 'extends Node\n\nfunc go() -> void:\n\tget_tree().change_scene_to_file("res://cave.tscn")\n',
      "go.gd.uid": "uid://bgo00000script\n",
    });
    const plan = syncUids(root, { write: true });
    expect(plan.paths.map((p) => `${p.file}:${p.line} ${p.to}`)).toEqual(["res://go.gd:4 res://levels/cave.tscn", "res://world.tscn:3 res://levels/cave.tscn"]);
    expect(read(root, "world.tscn")).toContain('uid="uid://bcave00scene" path="res://levels/cave.tscn"');
  });
});

describe("files without a .uid, clashes and uids no file has", () => {
  it("gives a new script a .uid, restores the uid a script lost, and leaves Godot 4.3 projects alone", () => {
    const root = project({ "fresh.gd": "extends Node\n" });
    rmSync(join(root, "scripts/enemy.gd.uid"));
    const dry = syncUids(root);
    const plan = syncUids(root, { write: true });
    expect(plan.stamps).toEqual(dry.stamps);
    expect(plan.stamps.find((s) => s.file === "res://scripts/enemy.gd.uid")).toEqual({ file: "res://scripts/enemy.gd.uid", uid: "uid://benemy0script", restored: true, refs: 1 });
    const fresh = plan.stamps.find((s) => s.file === "res://fresh.gd.uid")!;
    expect(fresh.restored).toBe(false);
    expect(fresh.uid).toMatch(/^uid:\/\/[a-y0-8]+$/);
    // The dry run showed the uid the write gave.
    expect(plan.written).toBe(true);
    expect(read(root, "fresh.gd.uid")).toBe(`${fresh.uid}\n`);
    expect(read(root, "scripts/enemy.gd.uid")).toBe("uid://benemy0script\n");
    expect(formatUidSync(plan)).toContain("restore res://scripts/enemy.gd.uid uid://benemy0script (1 reference uses it)");

    const old = makeProject({ "project.godot": PROJECT.replace('"4.7"', '"4.3"'), "a.gd": "extends Node\n" });
    const none = syncUids(old);
    expect(none.uidFiles).toBe(false);
    expect(none.inSync).toBe(true);
    expect(formatUidSync(none)).toBe("uid sync: in sync (no .uid files: Godot 4.4 and later write them)\n");
  });

  it("reports uid clashes and references to uids no file has, and check exits 1", async () => {
    const root = project({
      "copy.gd": ENEMY,
      "copy.gd.uid": "uid://benemy0script\n",
      "boss.tscn": '[gd_scene format=3 uid="uid://bboss00scene"]\n\n[ext_resource type="Script" uid="uid://bnobody00001" path="res://copy.gd" id="1"]\n\n[node name="Boss" type="Node"]\nscript = ExtResource("1")\n',
      "load.gd": 'extends Node\n\nconst LEVEL := preload("uid://bnobody00002")\n',
      "load.gd.uid": "uid://bload0script\n",
    });
    const plan = syncUids(root);
    expect(plan.clashes).toEqual([{ uid: "uid://benemy0script", files: ["res://copy.gd", "res://scripts/enemy.gd"] }]);
    expect(plan.unowned.map((u) => `${u.file}:${u.line} ${u.uid}`)).toEqual(["res://boss.tscn:3 uid://bnobody00001", "res://load.gd:3 uid://bnobody00002"]);
    const text = formatUidSync(plan, { check: true });
    expect(text).toContain("clash uid://benemy0script: res://copy.gd, res://scripts/enemy.gd (fix rule structure/duplicate-uid");
    expect(text).toContain("unowned res://boss.tscn:3 uid://bnobody00001: no file has it: Godot loads res://copy.gd by its path and warns on every load (fix rule structure/unknown-uid)");
    expect(text).toContain("unowned res://load.gd:3 uid://bnobody00002: no file has it: the load fails");
    const cli = await runCli(["uid", "check", root, "--json"]);
    expect(cli.exitCode).toBe(1);
    expect(JSON.parse(cli.output).clashes).toHaveLength(1);
  });

  it("makes the same new uid from the same seed, and another one when it is taken", () => {
    const a = seededUid("Game\u0000res://a.gd\u0000abc");
    expect(a).toMatch(/^uid:\/\/[a-y0-8]{1,13}$/);
    expect(seededUid("Game\u0000res://a.gd\u0000abc")).toBe(a);
    expect(seededUid("Game\u0000res://b.gd\u0000abc")).not.toBe(a);
    const next = seededUid("Game\u0000res://a.gd\u0000abc", new Set([a]));
    expect(next).not.toBe(a);
    expect(next).toMatch(/^uid:\/\/[a-y0-8]{1,13}$/);
  });

  it("is in sync on the demo project", async () => {
    const out = await runCli(["uid", "check", DEMO]);
    expect(out).toEqual({ output: "uid check: in sync\n", exitCode: 0 });
  });

  it("refuses the whole write when one file is protected", () => {
    const root = project({ "godotwright.json": JSON.stringify({ protect: ["res://main.tscn"] }) });
    move(root, "scripts/enemy.gd", "actors/enemy.gd");
    expect(() => syncUids(root, { write: true })).toThrow(ProtectedPathError);
    expect(has(root, "scripts/enemy.gd.uid")).toBe(true);
    expect(read(root, "main.tscn")).toBe(MAIN("res://scripts/enemy.gd"));
  });

  it("shows the pre-commit hook in the help", () => {
    expect(UID_PRE_COMMIT_HOOK).toContain("npx -y godotwright uid check");
    let help = "";
    uidCommand()
      .configureOutput({ writeOut: (s) => (help += s) })
      .outputHelp();
    expect(help).toContain("Git pre-commit hook:");
    expect(help).toContain("  npx -y godotwright uid check || {");
  });
});

describe("godot_uid", () => {
  async function call(root: string, args: Record<string, unknown>, readOnly = false) {
    const server = createServer({ root, godot: "/no/such/godot", readOnly });
    const client = new Client({ name: "test", version: "1.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const result = (await client.callTool({ name: "godot_uid", arguments: args })) as { content: { text: string }[]; isError?: boolean };
    await Promise.all([client.close(), server.close()]);
    return { text: result.content.map((c) => c.text).join("\n"), isError: result.isError === true };
  }

  it("plans, checks and writes, and a read-only server refuses the write", async () => {
    const root = project();
    move(root, "scripts/enemy.gd", "actors/enemy.gd");
    expect((await call(root, { op: "check" })).text).toContain("uid check: out of sync: 1 .uid file to move");
    expect((await call(root, { op: "check", write: true })).isError).toBe(true);
    const refused = await call(root, { write: true }, true);
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("read-only session");
    expect((await call(root, {})).text).toContain("move res://scripts/enemy.gd.uid -> res://actors/enemy.gd.uid (uid://benemy0script; same name)");
    expect((await call(root, { write: true })).text).toMatch(/journal #\d+/);
    expect((await call(root, { op: "check" })).text).toBe("uid check: in sync\n");
  });
});
