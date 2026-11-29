import { describe, expect, it } from "vitest";
import { GodotApi } from "../src/api/api.js";
import { formatLookup } from "../src/api/format.js";
import { functionRename } from "../src/api/renames.js";
import { csharpMigrationContext, migrateCSharp } from "../src/migrate/csharp.js";
import { migrateScript, type ScriptMigration } from "../src/migrate/migrate.js";
import { reviewProject } from "../src/review/review.js";
import { makeProject } from "./helpers.js";

const api = GodotApi.load();
const PROJECT = '[application]\nconfig/name="T"\nconfig/features=PackedStringArray("4.7")\n';
const todos = (m: ScriptMigration) => m.left.map((l) => `${l.line}: ${l.message}`).join("\n");

function once(source: string): ScriptMigration {
  const first = migrateScript(source, api);
  const second = migrateScript(first.code, api);
  expect(second.changes, `second run of:\n${source}`).toEqual([]);
  expect(second.code).toBe(first.code);
  return first;
}

function csOnce(source: string): ScriptMigration {
  const first = migrateCSharp(source, api, csharpMigrationContext([source]));
  const second = migrateCSharp(first.code, api, csharpMigrationContext([first.code]));
  expect(second.changes, `second run of:\n${source}`).toEqual([]);
  expect(second.code).toBe(first.code);
  return first;
}

describe("rfix2: C# force calls keep their layout and comments", () => {
  const ball = (body: string) => `using Godot;\n\npublic class Ball : RigidBody2D\n{\n\tpublic override void _Ready()\n\t{\n${body}\n\t}\n}\n`;

  it("swaps the arguments of a multi-line AddForce in place and drops a zero impulse position with its comma", () => {
    const out = csOnce(
      ball(
        [
          "\t\tAddForce(",
          "\t\t\tnew Vector2(4, 0), // offset from the centre",
          "\t\t\tnew Vector2(0, -10) // thrust",
          "\t\t);",
          "\t\tApplyImpulse(Vector2.Zero, // no offset",
          "\t\t\tnew Vector2(0, -5) // kick",
          "\t\t);",
          "\t\tvar t = OS.GetTicksMsec();",
        ].join("\n"),
      ),
    );
    expect(out.code).toContain(
      [
        "\t\tAddConstantForce(",
        "\t\t\tnew Vector2(0, -10), // offset from the centre",
        "\t\t\tnew Vector2(4, 0) // thrust",
        "\t\t);",
        "\t\tApplyImpulse(// no offset",
        "\t\t\tnew Vector2(0, -5) // kick",
        "\t\t);",
        "\t\tvar t = Time.GetTicksMsec();",
      ].join("\n"),
    );
    // Every line of the call still closes outside a comment.
    for (const line of out.code.split("\n")) expect(line.replace(/\/\/.*$/, "")).not.toMatch(/\/\//);
    // The recorded line of each change is its line in the migrated file.
    const lines = out.code.split("\n");
    const moved = out.changes.find((c) => c.rule === "moved");
    expect(moved).toBeDefined();
    expect(lines[moved!.line - 1]).toContain("Time.GetTicksMsec");
    for (const c of out.changes.filter((x) => x.rule === "arguments")) expect(lines[c.line - 1]).toMatch(/AddConstantForce|ApplyImpulse/);
  });

  it("moves the lines earlier passes recorded when a later edit removes a line", () => {
    const out = csOnce(ball("\t\tApplyImpulse(new Vector2(\n\t\t\t0, 0), f);\n\t\tvar t = OS.GetTicksMsec();\n\t\tvar u = OS.GetTicksMsec() + 1;"));
    const lines = out.code.split("\n");
    expect(lines[6]).toBe("\t\tApplyImpulse(f);");
    const moved = out.changes.filter((c) => c.rule === "moved").map((c) => c.line);
    expect(moved).toEqual([8, 9]);
    for (const line of moved) expect(lines[line - 1]).toContain("Time.GetTicksMsec");
  });

  it("renames a named offset: argument to position: and keeps the order of named arguments", () => {
    const out = csOnce(ball("\t\tVector2 o = Vector2.Zero, f = Vector2.Up;\n\t\tAddForce(offset: o, force: f);\n\t\tApplyImpulse(offset: o, impulse: f);\n\t\tAddForce(force: f, offset: o);"));
    expect(out.code).toContain("\t\tAddConstantForce(position: o, force: f);\n\t\tApplyImpulse(position: o, impulse: f);\n\t\tAddConstantForce(force: f, position: o);");
    expect(out.left).toEqual([]);
  });

  it("gives a call that mixes positional and named arguments a TO DO instead of a wrong swap", () => {
    const out = csOnce(ball("\t\tVector2 o = Vector2.Zero, f = Vector2.Up;\n\t\tAddForce(o, force: f);"));
    expect(out.code).toContain("\t\tAddForce(o, force: f);");
    expect(todos(out)).toContain("mixes positional and named arguments");
  });

  it("still swaps a one-line 2D AddForce and drops a zero offset of a server call", () => {
    const out = csOnce(ball("\t\tAddForce(new Vector2(1, 0), push);\n\t\tPhysics2DServer.BodyAddForce(rid, Vector2.Zero, f);"));
    expect(out.code).toContain("\t\tAddConstantForce(push, new Vector2(1, 0));\n\t\tPhysicsServer2D.BodyAddConstantForce(rid, f);");
  });
});

describe("rfix2: typed variables on consecutive lines", () => {
  it("knows each of two typed vars declared one after the other (2D force placement in a 3D script)", () => {
    const out = once("extends Spatial\n\nvar ball: RigidBody2D\nvar hud: Label\n\nfunc _ready():\n\tball.add_force(offset, force)\n");
    expect(out.code).toContain("\tball.add_constant_force(force, offset)");
  });

  it("gives a SceneTree var declared before another typed var the TO DO for a signal SceneTree no longer has", () => {
    const out = once('extends Node\n\nvar tree: SceneTree\nvar hud: Label\n\nfunc _ready():\n\ttree.connect("screen_resized", self, "_on_resize")\n');
    expect(out.code).not.toContain("tree.screen_resized.connect");
    expect(todos(out)).toContain("SceneTree has no screen_resized signal");
  });

  it("still reads typed vars with an annotation or a Godot 3 keyword before them", () => {
    const out = once("extends Spatial\n\nexport var hud: Label\nonready var ball: RigidBody2D = $Ball\n\nfunc _ready():\n\tball.add_force(offset, force)\n");
    expect(out.code).toContain("\tball.add_constant_force(force, offset)");
  });
});

describe("rfix2: structure/broken-reference resolves load() from res:// and preload() from the script's folder", () => {
  const review = (lines: string[]) => {
    const root = makeProject({
      "project.godot": PROJECT,
      "boss.tscn": '[gd_scene format=3]\n\n[node name="Boss" type="Node"]\n',
      "scenes/minion.tscn": '[gd_scene format=3]\n\n[node name="Minion" type="Node"]\n',
      "scenes/spawner.gd": `extends Node\n\nfunc _ready() -> void:\n${lines.map((l) => `\t${l}\n`).join("")}`,
    });
    return reviewProject(root)
      .findings.filter((f) => f.rule === "structure/broken-reference" && f.file === "res://scenes/spawner.gd")
      .map((f) => `${f.line}: ${f.message}`);
  };

  it("a relative load() of a file at the project root is found, and one of a file next to the script is not", () => {
    expect(review(['var a: PackedScene = load("boss.tscn")', 'var b: PackedScene = load("minion.tscn")'])).toEqual(["5: load() path not found: minion.tscn"]);
  });

  it("change_scene_to_file and load_threaded_request with res:// stay as they were; preload stays relative to the script", () => {
    expect(review(['var p: PackedScene = preload("minion.tscn")', 'var q: PackedScene = preload("boss.tscn")'])).toEqual(["5: preload() path not found: boss.tscn"]);
    expect(review(['get_tree().change_scene_to_file("res://boss.tscn")', 'ResourceLoader.load_threaded_request("res://scenes/minion.tscn")'])).toEqual([]);
  });

  it("a load() that climbs out of res:// is not found, and a user:// load is not the project's to check", () => {
    expect(review(['var a = load("../boss.tscn")', 'var b = load("user://save.tres")', 'var c = load("scenes/minion.tscn")'])).toEqual(["4: load() path not found: ../boss.tscn"]);
  });
});

describe("rfix2: the api lookup and the review name a Godot 3 force call by the body's dimension", () => {
  it("functionRename gives no bare apply_ name for the force calls", () => {
    for (const name of ["add_force", "add_central_force", "add_torque", "body_add_force", "body_add_central_force", "body_add_torque"]) expect(functionRename(api.data.renames, name)).toBeUndefined();
  });

  it("godot_api: RigidBody2D.add_force is add_constant_force with the force first, RigidBody3D.add_force is apply_force", () => {
    const two = formatLookup(api, api.lookup("RigidBody2D.add_force"));
    expect(two).toContain("the function add_force is called add_constant_force in Godot 4. On a 2D body it is add_constant_force(force, position), with the force first (Godot 3 had (offset, force))");
    const three = formatLookup(api, api.lookup("RigidBody3D.add_force"));
    expect(three).toContain("the function add_force is called apply_force in Godot 4.\n");
    expect(formatLookup(api, api.lookup("PhysicsServer2D.body_add_torque"))).toContain("is called body_add_constant_torque in Godot 4");
    expect(formatLookup(api, api.lookup("RigidBody2D.add_torque"))).toContain("is called add_constant_torque in Godot 4");
    // Without a class both are named.
    expect(formatLookup(api, api.lookup("add_force"))).toContain("is called apply_force in Godot 4. That is on a 3D body; on a 2D body it is add_constant_force(force, position)");
  });

  it("review: add_force in a RigidBody2D script points to add_constant_force, in a RigidBody3D script to apply_force", () => {
    const root = makeProject({
      "project.godot": PROJECT,
      "ball.gd": "extends RigidBody2D\n\nfunc _ready() -> void:\n\tadd_force(Vector2(4, 0), Vector2(0, -10))\n",
      "cube.gd": "extends RigidBody3D\n\nfunc _ready() -> void:\n\tadd_force(Vector3(4, 0, 0), Vector3(0, -10, 0))\n",
    });
    const findings = reviewProject(root).findings.filter((f) => f.rule === "api/unknown-function");
    const ball = findings.find((f) => f.file === "res://ball.gd")?.message ?? "";
    expect(ball).toContain("In Godot 4 it is `add_constant_force` (Godot 3 name). On a 2D body it is add_constant_force(force, position), with the force first");
    const cube = findings.find((f) => f.file === "res://cube.gd")?.message ?? "";
    expect(cube).toContain("In Godot 4 it is `apply_force` (Godot 3 name).");
    expect(cube).not.toContain("2D");
  });
});
