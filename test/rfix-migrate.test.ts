import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GodotApi } from "../src/api/api.js";
import { formatLookup } from "../src/api/format.js";
import { FUNCTION_RENAME_FIXES, PROPERTY_RENAME_FIXES, SIGNAL_RENAME_FIXES, renamedNames, signalRename } from "../src/api/renames.js";
import { csharpMigrationContext, migrateCSharp } from "../src/migrate/csharp.js";
import { migrateProject, migrateProjectChecked, migrateScript, type ScriptMigration } from "../src/migrate/migrate.js";
import { reviewProject } from "../src/review/review.js";
import { makeProject, tempFolder } from "./helpers.js";

const api = GodotApi.load();
const PROJECT = '[application]\nconfig/name="T"\nconfig/features=PackedStringArray("4.7")\n';
const todos = (m: ScriptMigration) => m.left.map((l) => `${l.line}: ${l.message}`).join("\n");

/** Migrates GDScript, checks that a second run on the result changes nothing, and returns the first run. */
function once(source: string): ScriptMigration {
  const first = migrateScript(source, api);
  const second = migrateScript(first.code, api);
  expect(second.changes, `second run of:\n${source}`).toEqual([]);
  expect(second.code).toBe(first.code);
  return first;
}

/** The same for C#. */
function csOnce(source: string, others: string[] = []): ScriptMigration {
  const first = migrateCSharp(source, api, csharpMigrationContext([source, ...others]));
  const second = migrateCSharp(first.code, api, csharpMigrationContext([first.code, ...others]));
  expect(second.changes, `second run of:\n${source}`).toEqual([]);
  expect(second.code).toBe(first.code);
  return first;
}
/** A C# class of the given base with this body, migrated; only the body comes back, with lines counted from it. */
const csBody = (base: string, lines: string) => {
  const out = csOnce(`using Godot;\n\npublic class T : ${base}\n{\n${lines}\n}\n`);
  return { ...out, code: out.code.split("\n").slice(4, -2).join("\n"), left: out.left.map((l) => ({ ...l, line: l.line - 4 })) };
};

describe("rfix-migrate: the fixes of Godot's rename table reach every reader", () => {
  it("C#: RectRotation is RotationDegrees, Vector2.Tangent() is Orthogonal(), and a .Tangent that is no call stays", () => {
    const out = csOnce("using Godot;\npublic class L : Label\n{\n\tpublic override void _Ready()\n\t{\n\t\tRectRotation = 90;\n\t\tvar v = new Vector2(1, 0).Tangent();\n\t\tvar d = dict.Tangent;\n\t}\n}\n");
    expect(out.code).toContain("\t\tRotationDegrees = 90;");
    expect(out.code).toContain("new Vector2(1, 0).Orthogonal();");
    expect(out.code).toContain("var d = dict.Tangent;");
    expect(out.code).not.toMatch(/\bRotation = 90/);
    // A project method of that name is the project's.
    expect(csOnce("using Godot;\npublic class P : Node\n{\n\tpublic Vector2 Tangent() => Vector2.Zero;\n\tvoid F() { var t = Tangent(); }\n}\n").code).toContain("var t = Tangent();");
  });

  it("GDScript keeps them", () => {
    expect(once("extends Label\nfunc _ready():\n\tself.rect_rotation = 90\n\tvar o = Vector2(1, 0).tangent()\n\tvar d = data.tangent").code).toBe(
      "extends Label\nfunc _ready():\n\tself.rotation_degrees = 90\n\tvar o = Vector2(1, 0).orthogonal()\n\tvar d = data.tangent",
    );
  });

  it("godot_api names rotation_degrees for rect_rotation, orthogonal() for tangent and tab_close_pressed for tab_close", () => {
    const rect = api.lookup("Control.rect_rotation");
    expect(rect.entries).toEqual([]);
    expect(rect.renamed).toEqual({ kind: "property", from: "rect_rotation", to: "rotation_degrees" });
    expect(formatLookup(api, rect)).toContain("rotation_degrees");
    expect(formatLookup(api, rect)).not.toMatch(/called rotation in Godot 4/);
    expect(api.lookup("tangent").renamed).toEqual({ kind: "function", from: "tangent", to: "orthogonal" });
    expect(api.renamedMember("tab_close")).toEqual({ kind: "signal", from: "tab_close", to: "tab_close_pressed" });
  });

  it("the review's Godot 3 hint names rotation_degrees", () => {
    const root = makeProject({ "project.godot": PROJECT, "p.gd": "extends Label\n\nfunc _ready() -> void:\n\trect_rotation = 90\n" });
    const messages = reviewProject(root).findings.filter((f) => f.rule === "api/unknown-member").map((f) => f.message);
    expect(messages.join("\n")).toContain("In Godot 4 it is `rotation_degrees` (Godot 3 name).");
    expect(messages.join("\n")).not.toContain("`rotation`");
  });

  it("every fix and every signal rename names a Godot 4 member that exists", () => {
    const r = api.data.renames;
    const signals = new Set([...api.classes.values()].flatMap((c) => (c.signals ?? []).map((s) => s.name)));
    for (const from of renamedNames(r, "signals")) {
      const to = signalRename(r, from);
      if (to) expect(signals.has(to), `${from} -> ${to}`).toBe(true);
    }
    for (const to of Object.values(SIGNAL_RENAME_FIXES)) if (to) expect(signals.has(to)).toBe(true);
    for (const to of Object.values(PROPERTY_RENAME_FIXES)) if (to) expect(api.member("Control", to).length, to).toBeGreaterThan(0);
    for (const to of Object.values(FUNCTION_RENAME_FIXES)) if (to) expect(api.member("Vector2", to).length, to).toBeGreaterThan(0);
  });
});

describe("rfix-migrate: yield(x, \"completed\")", () => {
  it("waits for the node's own signal on what an engine method returns, and for the coroutine on a function", () => {
    const m = once(
      'extends Node\nfunc _ready():\n\tyield(get_node("Dialog"), "completed")\n\tyield(get_parent(), "completed")\n\tyield($Dialog, "completed")\n\tyield(foo(), "completed")\n\tyield(self.foo(), "completed")\n\tyield(obj.call("foo"), "completed")\nfunc foo():\n\tyield(get_tree(), "idle_frame")\n',
    );
    expect(m.code.split("\n").slice(2, 8)).toEqual([
      '\tawait get_node("Dialog").completed',
      "\tawait get_parent().completed",
      "\tawait $Dialog.completed",
      "\tawait foo()",
      "\tawait self.foo()",
      '\tawait obj.call("foo")',
    ]);
    expect(m.left).toEqual([]);
  });

  it("gives a TO DO where the name is both Godot's and the project's", () => {
    const root = makeProject({
      "project.godot": PROJECT,
      "dialog.gd": "extends Node\nfunc get_child(i):\n\tyield(get_tree(), \"idle_frame\")\n",
      "main.gd": 'extends Node\nfunc _ready():\n\tyield(dialog.get_child(0), "completed")\n',
    });
    const main = migrateProject(root, { files: ["res://main.gd"] }).files[0]!;
    expect(main.code).toContain('yield(dialog.get_child(0), "completed")');
    expect(todos(main)).toContain("3: yield(dialog.get_child(0), \"completed\"): if get_child() is this project's function");
    // A base migrate cannot follow may declare the function too.
    expect(todos(once('extends "res://elsewhere.gd"\nfunc f():\n\tyield(get_child(0), "completed")'))).toContain("if get_child() is this project's function");
    expect(once('extends Node\nfunc f():\n\tyield(get_child(0), "completed")').code).toBe("extends Node\nfunc f():\n\tawait get_child(0).completed");
  });
});

describe("rfix-migrate: a call over several lines keeps its Godot 3 name until it can be rewritten", () => {
  const source = "extends RigidBody2D\nfunc _ready():\n\tspeed = dectime(speed,\n\t\tfriction, delta)\n\tadd_force(Vector2(0, 5),\n\t\tVector2(10, 0))\n";

  it("leaves dectime() and a 2D add_force() as they are, with a TO DO that still holds on a second run", () => {
    const first = once(source);
    expect(first.code).toBe(source);
    expect(todos(first)).toContain("3: dectime(speed, friction, delta): this call goes on over more lines; in Godot 4 it is move_toward(speed, 0, friction * delta)");
    expect(todos(first)).toContain("5: add_force(Vector2(0, 5), Vector2(10, 0)): this call goes on over more lines; in Godot 4 it is add_constant_force(Vector2(10, 0), Vector2(0, 5))");
    expect(migrateScript(first.code, api).left).toEqual(first.left);
    // Joined into one line, as the TO DO says, the second run rewrites it.
    const joined = once("extends RigidBody2D\nfunc _ready():\n\tspeed = dectime(speed, friction, delta)\n\tadd_force(Vector2(0, 5), Vector2(10, 0))\n");
    expect(joined.code).toBe("extends RigidBody2D\nfunc _ready():\n\tspeed = move_toward(speed, 0, friction * delta)\n\tadd_constant_force(Vector2(10, 0), Vector2(0, 5))\n");
    expect(joined.left).toEqual([]);
  });

  it("renames a force over several lines whose arguments stay as they are", () => {
    const m = once("extends RigidBody\nfunc _ready():\n\tadd_force(Vector3(0, 5, 0),\n\t\tVector3.ZERO)\n\tadd_central_force(\n\t\tVector3.UP)\n");
    expect(m.code).toBe("extends RigidBody3D\nfunc _ready():\n\tapply_force(Vector3(0, 5, 0),\n\t\tVector3.ZERO)\n\tapply_central_force(\n\t\tVector3.UP)\n");
    expect(m.left).toEqual([]);
  });
});

describe("rfix-migrate: super() of func _init(a).(b) at the body's indentation", () => {
  it("does not take the indentation of bracket lines or comments", () => {
    const brackets = once('extends "res://base.gd"\nvar items = [\n  1,\n  2,\n]\nfunc _init(a).(a):\n    print(a)\n');
    expect(brackets.code).toBe('extends "res://base.gd"\nvar items = [\n  1,\n  2,\n]\nfunc _init(a):\n    super(a)\n    print(a)\n');
    const comment = once('extends "res://base.gd"\n # a note\nfunc _init(a).(a):\n\n    # first\n    print(a)\n');
    expect(comment.code).toBe('extends "res://base.gd"\n # a note\nfunc _init(a):\n    super(a)\n\n    # first\n    print(a)\n');
    // Tabs, and an inner class one level in.
    expect(once('extends Node\nclass A extends "res://b.gd":\n\tfunc _init(x).(x, 1):\n\t\tpass\n').code).toBe('extends Node\nclass A extends "res://b.gd":\n\tfunc _init(x):\n\t\tsuper(x, 1)\n\t\tpass\n');
  });
});

describe("rfix-migrate: .instance() of a project that declares its own instance()", () => {
  it("gives the project's instance() on an autoload or a node a TO DO, and still renames a PackedScene's", () => {
    const root = makeProject({
      "project.godot": `${PROJECT}\n[autoload]\nEnemyPool="*res://pool.gd"\n`,
      "pool.gd": "extends Node\nfunc instance(kind):\n\treturn kind\n",
      "main.gd": 'extends Node\nvar scene: PackedScene\nfunc _ready():\n\tvar e = EnemyPool.instance("orc")\n\tvar f = $Pool.instance("orc")\n\tvar g = load("res://a.tscn").instance()\n\tvar h = preload("res://a.tscn").instance()\n\tvar i = scene.instance()\n\tvar j = ResourceLoader.load("res://a.tscn").instance()\n',
    });
    const main = migrateProject(root, { files: ["res://main.gd"] }).files[0]!;
    expect(main.code.split("\n").slice(3, 9)).toEqual([
      '\tvar e = EnemyPool.instance("orc")',
      '\tvar f = $Pool.instance("orc")',
      '\tvar g = load("res://a.tscn").instantiate()',
      '\tvar h = preload("res://a.tscn").instantiate()',
      "\tvar i = scene.instantiate()",
      '\tvar j = ResourceLoader.load("res://a.tscn").instantiate()',
    ]);
    expect(main.left.map((l) => l.line)).toEqual([4, 5]);
    expect(main.left[0]?.message).toContain("EnemyPool.instance: instance() of a PackedScene is instantiate() in Godot 4, but this project declares a instance of its own");
    // A second run says the same and changes nothing.
    migrateProject(root, { files: ["res://main.gd"], write: true });
    const second = migrateProject(root, { files: ["res://main.gd"] }).files[0]!;
    expect(second.changes).toEqual([]);
    expect(second.left.map((l) => l.line)).toEqual([4, 5]);
  });
});

describe("rfix-migrate: SceneTree signals Godot 4 does not have", () => {
  it("keeps the call with a TO DO for screen_resized, files_dropped and a network signal through a variable", () => {
    const source =
      'extends Node\nfunc _ready():\n\tget_tree().connect("screen_resized", self, "_on_resize")\n\tyield(get_tree(), "screen_resized")\n\tget_tree().connect("files_dropped", self, "_on_drop")\n\tvar tree = get_tree()\n\ttree.connect("network_peer_connected", self, "_on_peer")\n\ttree.connect("idle_frame", self, "_on_idle")\n\tget_tree().connect("network_peer_connected", self, "_on_peer")\n';
    const m = once(source);
    expect(m.code.split("\n").slice(2, 10)).toEqual([
      '\tget_tree().connect("screen_resized", self, "_on_resize")',
      '\tyield(get_tree(), "screen_resized")',
      '\tget_tree().connect("files_dropped", self, "_on_drop")',
      "\tvar tree = get_tree()",
      '\ttree.connect("network_peer_connected", self, "_on_peer")',
      "\ttree.process_frame.connect(self._on_idle)",
      "\tmultiplayer.peer_connected.connect(self._on_peer)",
      "",
    ]);
    expect(m.left.map((l) => l.line)).toEqual([3, 4, 5, 7]);
    expect(m.left[0]?.message).toContain("SceneTree has no screen_resized signal in Godot 4: connect the size_changed signal of the window");
    expect(m.left[2]?.message).toContain("SceneTree has no files_dropped signal in Godot 4: connect get_window()'s files_dropped");
    expect(m.left[3]?.message).toContain('"network_peer_connected" is a signal of the MultiplayerAPI in Godot 4, not of SceneTree: multiplayer.peer_connected on a node');
    // A second run gives the same TO DOs.
    expect(migrateScript(m.code, api).left).toEqual(m.left);
    // A variable typed SceneTree, and a script that extends SceneTree.
    expect(todos(once('extends Node\nvar t: SceneTree\nfunc f():\n\tt.connect("screen_resized", self, "g")'))).toContain("SceneTree has no screen_resized signal");
    expect(todos(once('extends SceneTree\nfunc _init():\n\tconnect("files_dropped", self, "g")'))).toContain("SceneTree has no files_dropped signal");
    // Another object's signal of that name is left to the usual rewrite.
    expect(once('extends Node\nfunc f():\n\t$Win.connect("screen_resized", self, "g")').code).toBe("extends Node\nfunc f():\n\t$Win.screen_resized.connect(self.g)");
  });
});

describe("rfix-migrate: signal renames whose new name Godot 4 does not have", () => {
  it("tab_close is TabBar's tab_close_pressed, in GDScript and C# (Connect and ToSignal)", () => {
    expect(once('extends Tabs\nfunc _ready():\n\tconnect("tab_close", self, "_on_close")\n\tyield(self, "tab_close")').code).toBe("extends TabBar\nfunc _ready():\n\ttab_close_pressed.connect(self._on_close)\n\tawait self.tab_close_pressed");
    const out = csOnce('using Godot;\npublic class T : Tabs\n{\n\tpublic override async void _Ready()\n\t{\n\t\tConnect("tab_close", this, nameof(OnClose));\n\t\tawait ToSignal(this, "tab_close");\n\t\tawait ToSignal(other, "tab_close");\n\t}\n\tvoid OnClose(int i) { }\n}\n');
    expect(out.code).toContain('Connect("tab_close_pressed", new Callable(this, nameof(OnClose)));');
    expect(out.code).toContain('await ToSignal(this, "tab_close_pressed");');
    expect(out.code).toContain('await ToSignal(other, "tab_close_pressed");');
    expect(out.code).not.toContain("tab_closed");
  });

  it("keeps the Godot 3 call with a TO DO when the table's new name is no Godot 4 signal", () => {
    const data = api.data;
    const broken = new GodotApi({ ...data, renames: { ...data.renames, signals: { ...data.renames.signals, gone_signal: "no_such_signal" } } });
    const gd = migrateScript('extends Node\nfunc f():\n\t$A.connect("gone_signal", self, "g")\n\tyield($A, "gone_signal")\n', broken);
    expect(gd.code).toBe('extends Node\nfunc f():\n\t$A.connect("gone_signal", self, "g")\n\tyield($A, "gone_signal")\n');
    expect(gd.left.map((l) => l.line)).toEqual([3, 4]);
    expect(gd.left[0]?.message).toContain('"gone_signal" is a Godot 3 signal, and no Godot 4 class has a signal "no_such_signal"');
    const source = 'using Godot;\npublic partial class T : Node\n{\n\tvoid F(Node a) { a.Connect("gone_signal", this, nameof(F)); ToSignal(a, "gone_signal"); }\n}\n';
    const cs = migrateCSharp(source, broken, csharpMigrationContext([source]));
    expect(cs.code).toContain('a.Connect("gone_signal", new Callable(this, nameof(F)));');
    expect(cs.code).toContain('ToSignal(a, "gone_signal");');
    expect(cs.left.map((l) => l.message).join("\n")).toContain('no Godot 4 class has a signal "no_such_signal"');
  });
});

describe("rfix-migrate: Godot 3's 2D forces were constant", () => {
  it("writes the add_constant_ forms in 2D and the apply_ forms in 3D", () => {
    expect(
      once("extends RigidBody2D\nfunc _ready():\n\tadd_force(Vector2(1, 2), Vector2(3, 4))\n\tadd_central_force(Vector2(1, 0))\n\tPhysics2DServer.body_add_force(rid, Vector2(1, 2), Vector2(3, 4))\n\tPhysics2DServer.body_add_central_force(rid, f)\n\tPhysics2DServer.body_add_torque(rid, 2.0)\n\tadd_torque(5.0)\nfunc _integrate_forces(state):\n\tstate.add_central_force(Vector2.UP)\n").code,
    ).toBe(
      "extends RigidBody2D\nfunc _ready():\n\tadd_constant_force(Vector2(3, 4), Vector2(1, 2))\n\tadd_constant_central_force(Vector2(1, 0))\n\tPhysicsServer2D.body_add_constant_force(rid, Vector2(3, 4), Vector2(1, 2))\n\tPhysicsServer2D.body_add_constant_central_force(rid, f)\n\tPhysicsServer2D.body_add_constant_torque(rid, 2.0)\n\tadd_constant_torque(5.0)\nfunc _integrate_forces(state):\n\tstate.add_constant_central_force(Vector2.UP)\n",
    );
    expect(
      once("extends RigidBody\nfunc _ready():\n\tPhysicsServer.body_add_force(rid, f, pos)\n\tPhysicsServer.body_add_central_force(rid, f)\n\tadd_force(Vector3(1, 2, 3), Vector3(0, 0, 0))\n\tadd_central_force(Vector3(1, 0, 0))\n\tadd_torque(Vector3.UP)\n").code,
    ).toBe(
      "extends RigidBody3D\nfunc _ready():\n\tPhysicsServer3D.body_apply_force(rid, f, pos)\n\tPhysicsServer3D.body_apply_central_force(rid, f)\n\tapply_force(Vector3(1, 2, 3), Vector3(0, 0, 0))\n\tapply_central_force(Vector3(1, 0, 0))\n\tapply_torque(Vector3.UP)\n",
    );
    // A variable declared with a body type tells, in a script that is neither 2D nor 3D.
    expect(once("extends Node\nvar ball: RigidBody2D\nfunc f(d):\n\tball.add_central_force(d)").code).toBe("extends Node\nvar ball: RigidBody2D\nfunc f(d):\n\tball.add_constant_central_force(d)");
  });

  it("keeps the Godot 3 name with a TO DO where nothing tells 2D from 3D, and leaves the project's own", () => {
    const m = once("extends Node\nfunc f(body, d, t):\n\tbody.add_central_force(d)\n\tbody.add_torque(t)\n");
    expect(m.code).toBe("extends Node\nfunc f(body, d, t):\n\tbody.add_central_force(d)\n\tbody.add_torque(t)\n");
    expect(todos(m)).toContain("3: body.add_central_force(d): on a 2D body this is add_constant_central_force() in Godot 4, a force that stays until it is removed as Godot 3's 2D forces did (apply_central_force() lasts one physics step); on a 3D body it is apply_central_force()");
    expect(migrateScript(m.code, api).left).toEqual(m.left);
    const own = once("extends Node2D\nfunc add_force(a, b):\n\tpass\nfunc f():\n\tadd_force(Vector2.ZERO, Vector2.UP)\n\tself.add_force(Vector2.ZERO, Vector2.UP)");
    expect(own.changes).toEqual([]);
    expect(own.left).toEqual([]);
  });
});

describe("rfix-migrate: C# forces and impulses", () => {
  it("swaps a 2D AddForce into AddConstantForce, drops a zero impulse position, and gives other impulse pairs a TO DO", () => {
    const out = csBody(
      "Node",
      '\tpublic override void _Ready()\n\t{\n\t\tGetNode<RigidBody2D>("B").AddForce(off, f);\n\t\tGetNode<RigidBody2D>("B").ApplyImpulse(Vector2.Zero, f);\n\t\tGetNode<RigidBody2D>("B").ApplyImpulse(off, f);\n\t\tPhysics2DServer.BodyAddForce(rid, Vector2.Zero, f);\n\t\tPhysicsServer.BodyApplyImpulse(rid, new Vector3(), j);\n\t}',
    );
    expect(out.code.split("\n").slice(2, 7)).toEqual([
      '\t\tGetNode<RigidBody2D>("B").AddConstantForce(f, off);',
      '\t\tGetNode<RigidBody2D>("B").ApplyImpulse(f);',
      '\t\tGetNode<RigidBody2D>("B").ApplyImpulse(off, f);',
      "\t\tPhysicsServer2D.BodyAddConstantForce(rid, f);",
      "\t\tPhysicsServer3D.BodyApplyImpulse(rid, j);",
    ]);
    expect(out.left).toEqual([{ line: 5, message: "ApplyImpulse(off, f): ApplyImpulse(position, impulse) of Godot 3 is ApplyImpulse(impulse, position) in Godot 4: check the order (swap the two if this is the Godot 3 order)" }]);
  });

  it("reads the body from the class, a declared variable and the vectors, and renames 3D forces to the Apply forms", () => {
    const two = csBody("RigidBody2D", "\tpublic override void _IntegrateForces(Physics2DDirectBodyState state)\n\t{\n\t\tAddCentralForce(Vector2.Up);\n\t\tAddTorque(2f);\n\t\tthis.AddForce(new Vector2(1, 0), push);\n\t}");
    expect(two.code).toContain("\t\tAddConstantCentralForce(Vector2.Up);\n\t\tAddConstantTorque(2f);\n\t\tthis.AddConstantForce(push, new Vector2(1, 0));");
    const three = csBody("RigidBody", "\tRigidBody other;\n\tvoid F(Vector3 f, Vector3 at)\n\t{\n\t\tAddForce(f, at);\n\t\tother.AddCentralForce(f);\n\t\tPhysicsServer.BodyAddCentralForce(rid, f);\n\t}");
    expect(three.code).toContain("\t\tApplyForce(f, at);\n\t\tother.ApplyCentralForce(f);\n\t\tPhysicsServer3D.BodyApplyCentralForce(rid, f);");
    const vectors = csBody("Node", "\tvoid F(Node body)\n\t{\n\t\tVector2 at = Vector2.Zero;\n\t\tbody.Call(\"x\");\n\t\t((RigidBody2D)body).AddForce(at, new Vector2(0, 1));\n\t}");
    expect(vectors.code).toContain("((RigidBody2D)body).AddConstantForce(new Vector2(0, 1), at);");
  });

  it("keeps the Godot 3 name with a TO DO where the file does not say which body it is", () => {
    const out = csBody("Node", "\tvoid F(Node body, object a, object b)\n\t{\n\t\tbody.Call(\"AddForce\", a, b);\n\t\tGetParent().AddForce(a, b);\n\t}");
    expect(out.code).toContain("GetParent().AddForce(a, b);");
    expect(out.left.map((l) => l.line)).toEqual([4]);
    expect(out.left[0]?.message).toContain("AddForce(a, b): on a 2D body this is AddConstantForce(force, position) (Godot 3 had (offset, force)) in Godot 4");
    // The project's own AddForce stays.
    const own = csOnce("using Godot;\npublic partial class P : Node2D\n{\n\tpublic void AddForce(Vector2 a, Vector2 b) { }\n\tvoid F() { AddForce(Vector2.Zero, Vector2.Up); }\n}\n");
    expect(own.changes).toEqual([]);
    expect(own.left).toEqual([]);
  });

  it("gives the impulse TO DO only in a file that is still Godot 3 code, or in a Godot 3 project", () => {
    const godot4 = "using Godot;\npublic partial class P : RigidBody2D\n{\n\tvoid F(Vector2 j, Vector2 at) { ApplyImpulse(j, at); }\n}\n";
    expect(migrateCSharp(godot4, api).left).toEqual([]);
    expect(migrateCSharp(godot4, api, csharpMigrationContext([godot4]), { godot3Project: true }).left.map((l) => l.line)).toEqual([4]);
  });
});

describe("rfix-migrate: C# JSON.Print with named arguments", () => {
  it("names Json.Stringify's first parameter data", () => {
    const out = csBody("Node", '\tvoid F(object d)\n\t{\n\t\tvar w = JSON.Print(value: d, indent: " ");\n\t\tvar x = JSON.Print(@value: d);\n\t\tvar y = JSON.Print(indent: "", value: d, sortKeys: true);\n\t}');
    expect(out.code).toContain('var w = Json.Stringify(data: d, indent: " ", sortKeys: false);');
    expect(out.code).toContain("var x = Json.Stringify(data: d, sortKeys: false);");
    expect(out.code).toContain('var y = Json.Stringify(indent: "", data: d, sortKeys: true);');
    expect(out.code).not.toMatch(/\bvalue:/);
  });
});

describe("rfix-migrate: C# RPC attributes in an attribute list", () => {
  it("rewrites the item on a method and names it on a field, also next to other attributes", () => {
    const out = csBody(
      "Node",
      '\t[Remote, Export] public int x;\n\t[Export, RemoteSync] public void F() {}\n\t[Remote] public int health;\n\t[Remote] public void G() {}\n\t[Remote][Export] public int y;\n\t[Export(PropertyHint.Range, "0,10"), Puppet] public void H() {}\n\t[Export, MasterSync] public void K() {}',
    );
    expect(out.code.split("\n")).toEqual([
      "\t[Remote, Export] public int x;",
      "\t[Export, Rpc(MultiplayerApi.RpcMode.AnyPeer, CallLocal = true)] public void F() {}",
      "\t[Remote] public int health;",
      "\t[Rpc(MultiplayerApi.RpcMode.AnyPeer)] public void G() {}",
      "\t[Remote][Export] public int y;",
      '\t[Export(PropertyHint.Range, "0,10"), Rpc] public void H() {}',
      "\t[Export, MasterSync] public void K() {}",
    ]);
    expect(out.left.map((l) => l.line)).toEqual([1, 3, 5, 7]);
    expect(out.left[0]?.message).toContain("[Remote] on a field or property is gone in Godot 4");
    expect(out.left[3]?.message).toContain("[MasterSync] is gone in Godot 4");
    // An indexer is no attribute.
    expect(csBody("Node", "\tvoid F(int[] a, int Remote) { var v = a[Remote]; }").code).toContain("var v = a[Remote];");
  });
});

describe("rfix-migrate: line numbers are the migrated code's", () => {
  it("counts the @tool and @icon lines moved to the top, and the lines super() and freeze add", () => {
    const root = makeProject({
      "project.godot": PROJECT,
      "a.gd": 'extends Node\ntool\nclass_name Foo, "res://icon.png"\n\nfunc _ready():\n\trset("hp", 1)\n',
      "b.gd": 'extends "res://a.gd"\nfunc _init(x).(x):\n\tpass\nfunc f():\n\trset("hp", 1)\n',
      "c.gd": "extends RigidBody\nfunc f():\n\tmode = MODE_STATIC\n\trset(\"hp\", 1)\n",
    });
    const result = migrateProject(root, { write: true });
    const written = (name: string) => readFileSync(join(root, name), "utf8").split("\n");
    const file = (name: string) => result.files.find((f) => f.file === `res://${name}`)!;
    for (const name of ["a.gd", "b.gd", "c.gd"]) {
      const rset = file(name).left.find((l) => l.message.startsWith("rset()"))!;
      expect(written(name)[rset.line - 1], name).toBe('\trset("hp", 1)');
    }
    // Each change on the line that holds what it wrote.
    const at = (name: string, rule: string) => written(name)[file(name).changes.find((c) => c.rule === rule)!.line - 1];
    expect(written("a.gd").slice(0, 3)).toEqual(["@tool", '@icon("res://icon.png")', "extends Node"]);
    expect(file("a.gd").changes.map((c) => written("a.gd")[c.line - 1])).toEqual(["@tool", "class_name Foo"]);
    expect(at("b.gd", "super")).toBe("func _init(x):");
    expect(at("c.gd", "rename")).toBe("\tfreeze_mode = FREEZE_MODE_STATIC");
  });
});

describe("rfix-migrate: a single C# file is built with its migrated text", () => {
  it.skipIf(process.platform === "win32")("puts the migrated file in the trial build and its errors on its own entry", async () => {
    const root = makeProject({
      "project.godot": "config_version=4\n\n[application]\nconfig/name=\"p2\"\n",
      "p2.csproj": '<Project Sdk="Godot.NET.Sdk/3.3.0">\n  <PropertyGroup>\n    <TargetFramework>net472</TargetFramework>\n  </PropertyGroup>\n</Project>\n',
      "Player.cs": "using Godot;\n\npublic class Player : KinematicBody2D\n{\n}\n",
    });
    // A dotnet that reports every .cs file still naming KinematicBody2D, as the real compiler would.
    const bin = tempFolder("fake-dotnet-");
    writeFileSync(
      join(bin, "dotnet"),
      `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const all = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? all(path.join(dir, e.name)) : e.name.endsWith(".cs") ? [path.join(dir, e.name)] : []);
let failed = false;
for (const file of all(process.cwd())) {
  const lines = fs.readFileSync(file, "utf8").split("\\n");
  lines.forEach((l, i) => { if (l.includes("KinematicBody2D")) { failed = true; console.log(file + "(" + (i + 1) + ",22): error CS0246: The type or namespace name 'KinematicBody2D' could not be found [" + path.join(process.cwd(), "p2.csproj") + "]"); } });
}
process.exit(failed ? 1 : 0);
`,
    );
    chmodSync(join(bin, "dotnet"), 0o755);
    const saved = process.env["PATH"];
    process.env["PATH"] = `${bin}:${saved ?? ""}`;
    try {
      const whole = await migrateProjectChecked(root);
      expect(whole.build?.status).toBe("ok");
      const single = await migrateProjectChecked(join(root, "Player.cs"));
      expect(single.build?.status).toBe("ok");
      expect(single.files).toHaveLength(1);
      expect(single.files[0]!.changes.map((c) => c.to)).toContain("CharacterBody2D");
      expect(single.files[0]!.left.filter((l) => l.message.startsWith("does not build"))).toEqual([]);
      // The project's own file is untouched without write.
      expect(readFileSync(join(root, "Player.cs"), "utf8")).toContain("KinematicBody2D");
    } finally {
      process.env["PATH"] = saved;
    }
  });
});
