import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { cpSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GodotApi } from "../src/api/api.js";
import { createServer } from "../src/mcp/server.js";
import { undoJournal } from "../src/journal/journal.js";
import { migrateProject, migrateScript, type MigrateScriptOptions, type ScriptMigration } from "../src/migrate/migrate.js";
import { reviewProject } from "../src/review/review.js";
import { FIXTURES, makeProject, tempFolder } from "./helpers.js";

const api = GodotApi.load();
const PROJECT = '[application]\nconfig/name="T"\nconfig/features=PackedStringArray("4.7")\n';
const GODOT3_PROJECT = 'config_version=4\n\n[application]\nconfig/name="T"\n';

/** Migrates `source`, checks that a second run on the result changes nothing, and returns the first run. */
function once(source: string, options: MigrateScriptOptions = {}): ScriptMigration {
  const first = migrateScript(source, api, options);
  const second = migrateScript(first.code, api, options);
  expect(second.changes, `second run of:\n${source}`).toEqual([]);
  expect(second.code).toBe(first.code);
  return first;
}
const code = (source: string) => once(source).code;
const todos = (m: ScriptMigration) => m.left.map((l) => `${l.line}: ${l.message}`).join("\n");

describe("migrate fixes: receivers, continuation lines and super", () => {
  it("keeps a $\"...\" or %\"...\" receiver whole in connect() and emit_signal()", () => {
    expect(code('$"../Player".connect("died", self, "_on_died")')).toBe('$"../Player".died.connect(self._on_died)');
    expect(code('$"Start Button".connect("pressed", self, "_on_start")')).toBe('$"Start Button".pressed.connect(self._on_start)');
    expect(code('$"../HUD".emit_signal("refresh")')).toBe('$"../HUD".refresh.emit()');
    expect(code('%"Unique Name".connect("pressed", self, "_go")')).toBe('%"Unique Name".pressed.connect(self._go)');
    expect(code('get_node("A").get_node("B C").connect("x", self, "_y")')).toBe('get_node("A").get_node("B C").x.connect(self._y)');
    expect(code('$A/B.connect("x", self, "_y")')).toBe("$A/B.x.connect(self._y)");
    // A receiver migrate cannot read is never cut off: the call stays, with a TO DO.
    const unreadable = once('x .connect("a", self, "b")');
    expect(unreadable.code).toBe('x .connect("a", self, "b")');
    expect(todos(unreadable)).toContain("connect() on a value migrate cannot read");
  });

  it("leaves chained calls on continuation lines alone, and still writes super for a statement", () => {
    const chained = [
      "extends Node2D",
      "",
      "func _ready():",
      "\tvar tween = create_tween()",
      '\ttween.tween_property(self, "modulate", Color(1, 0, 0), 1.0) \\',
      "\t\t.set_trans(Tween.TRANS_SINE) \\",
      "\t\t.set_ease(Tween.EASE_IN_OUT)",
      '\tvar names = (PackedStringArray(["a", "b"])',
      '\t\t.join(", "))',
      "",
    ].join("\n");
    const m = once(chained);
    expect(m.code).toBe(chained);
    expect(m.changes).toEqual([]);
    expect(code("func _ready():\n\t._ready()")).toBe("func _ready():\n\tsuper._ready()");
    // Where the line before leaves an expression open, `.f()` is the base class's call again.
    expect(code("func f():\n\tvar t = [\n\t\t.e(),\n\t\t.g(),\n\t]\n\tvar u = \\\n\t\t.h()")).toBe("func f():\n\tvar t = [\n\t\tsuper.e(),\n\t\tsuper.g(),\n\t]\n\tvar u = \\\n\t\tsuper.h()");
    // After a string, `.format()` is the string's method.
    expect(code('func f():\n\tvar t = ("Hello %s"\n\t\t.format([name]))')).toBe('func f():\n\tvar t = ("Hello %s"\n\t\t.format([name]))');
    // A statement after a closed bracket is a statement again.
    expect(code("func f():\n\tvar a = [\n\t\t1,\n\t]\n\t.f()")).toBe("func f():\n\tvar a = [\n\t\t1,\n\t]\n\tsuper.f()");
  });

  it("writes super for .f() where an expression starts, and super(...) for the _init chain", () => {
    const source = [
      'extends "res://base.gd"',
      "func _init(name).(name):",
      "\tpass",
      "func _get_property_list():",
      "\treturn ._get_property_list()",
      "func f(delta):",
      "\tvar r = .helper(delta)",
      "\tif .can_do() and not .busy():",
      "\t\tprint(.describe(), [.a(), .b()])",
      "\tvar x = a.b() + $Node.c() + \"s\".length() + 1.5",
    ].join("\n");
    const m = once(source);
    expect(m.code).toBe(
      [
        'extends "res://base.gd"',
        "func _init(name):",
        "\tsuper(name)",
        "\tpass",
        "func _get_property_list():",
        "\treturn super._get_property_list()",
        "func f(delta):",
        "\tvar r = super.helper(delta)",
        "\tif super.can_do() and not super.busy():",
        "\t\tprint(super.describe(), [super.a(), super.b()])",
        "\tvar x = a.b() + $Node.c() + \"s\".length() + 1.5",
      ].join("\n"),
    );
    // A return type and spaces for indentation; an inner class keeps its level.
    expect(code("func _init(a: int).(a, 2) -> void:\n    pass")).toBe("func _init(a: int) -> void:\n    super(a, 2)\n    pass");
    expect(code("class Inner:\n\tfunc _init(a).(a):\n\t\tpass")).toBe("class Inner:\n\tfunc _init(a):\n\t\tsuper(a)\n\t\tpass");
    // A body on the same line cannot get super(...) first: a TO DO.
    const inline = once("func _init(a).(a): pass");
    expect(inline.code).toBe("func _init(a).(a): pass");
    expect(todos(inline)).toContain("super(a)");
  });
});

describe("migrate fixes: script header", () => {
  it("writes @tool before a comment, and moves @tool and @icon to the top, before extends and class_name", () => {
    expect(code("tool # editor helper\nextends Node")).toBe("@tool # editor helper\nextends Node");
    expect(code('tool\nextends Node\nclass_name Enemy, "res://icons/enemy.svg"')).toBe('@icon("res://icons/enemy.svg")\n@tool\nextends Node\nclass_name Enemy');
    expect(code('class_name Enemy, "res://enemy.svg" # the icon\nextends Node')).toBe('@icon("res://enemy.svg")\nclass_name Enemy # the icon\nextends Node');
    // tool after extends: Godot 4 refuses @tool there.
    const late = once("extends Node\ntool\nfunc f():\n\tpass");
    expect(late.code).toBe("@tool\nextends Node\n\nfunc f():\n\tpass");
    expect(late.changes[0]?.to).toContain("moved to the top");
    // Strings and a variable named tool stay.
    expect(code('var s = "tool"\nfunc f():\n\tvar tool = 1')).toBe('var s = "tool"\nfunc f():\n\tvar tool = 1');
  });

  it("names the Godot 4 form of a yield() or connect() that goes on over more lines", () => {
    const source = 'extends Node\nfunc _ready():\n\t$Button.connect("pressed", self,\n\t\t"_on_pressed")\n\tyield(get_tree().create_timer(\n\t\t1.0), "timeout")\n\tbutton.pressed.connect(\n\t\t_on_pressed)\n\temit_signal("hit",\n\t\t1)\n';
    const m = once(source);
    expect(m.code).toBe(source);
    expect(m.left.map((l) => l.line)).toEqual([3, 5]);
    expect(m.left[0]?.message).toContain("in Godot 4 it is $Button.pressed.connect(self._on_pressed): join it into one line");
    expect(m.left[1]?.message).toContain("in Godot 4 it is await get_tree().create_timer(1.0).timeout");
    // Joined into one line, the next run rewrites it.
    expect(code('\t$Button.connect("pressed", self, "_on_pressed")')).toBe("\t$Button.pressed.connect(self._on_pressed)");
  });
});

describe("migrate fixes: yield, signals and networking", () => {
  it("awaits the coroutine for yield(f(), \"completed\"), and gives a TO DO for a stored function state", () => {
    expect(code('yield(do_work(), "completed")')).toBe("await do_work()");
    expect(code('var v = yield(load_level(), "completed")')).toBe("var v = await load_level()");
    expect(code('yield(self.do_work(1), "completed")')).toBe("await self.do_work(1)");
    const stored = once('var state = do_work()\nyield(state, "completed")');
    expect(stored.code).toBe('var state = do_work()\nyield(state, "completed")');
    expect(todos(stored)).toContain("2: yield(state, \"completed\"): waiting for a function state stored earlier");
    // A signal of the script's own that is called completed is a signal.
    expect(code('signal completed\nfunc f():\n\tyield(self, "completed")')).toBe("signal completed\nfunc f():\n\tawait self.completed");
  });

  it("maps idle_frame to process_frame for every SceneTree signal use", () => {
    expect(code('get_tree().connect("idle_frame", self, "_on_idle")')).toBe("get_tree().process_frame.connect(self._on_idle)");
    expect(code('yield(get_tree(), "idle_frame")')).toBe("await get_tree().process_frame");
    expect(code('if get_tree().is_connected("idle_frame", self, "_x"):')).toBe("if get_tree().process_frame.is_connected(self._x):");
  });

  it("keeps the script's own signals and names Godot 4 still has, and renames the rest", () => {
    const source = [
      "tool",
      "extends EditorPlugin",
      "signal cancelled",
      "signal settings_changed(value)",
      "signal text_entered(text)",
      "func _enter_tree():",
      '\temit_signal("cancelled")',
      '\temit_signal("settings_changed", 1)',
      '\tconnect("text_entered", self, "_on_text")',
      '\tget_editor_interface().get_editor_settings().connect("settings_changed", self, "_on_settings")',
      '\t$Dialog.connect("text_entered", self, "_on_text")',
      '\t$Dialog.connect("cancelled", self, "_on_cancel")',
    ].join("\n");
    expect(code(source).split("\n").slice(6)).toEqual([
      "\tcancelled.emit()",
      "\tsettings_changed.emit(1)",
      "\ttext_entered.connect(self._on_text)",
      "\tget_editor_interface().get_editor_settings().settings_changed.connect(self._on_settings)",
      "\t$Dialog.text_submitted.connect(self._on_text)",
      "\t$Dialog.canceled.connect(self._on_cancel)",
    ]);
    // A TileMap's settings_changed is `changed`; on a receiver migrate cannot place, the name stays with a TO DO.
    expect(code('extends TileMap\nfunc f():\n\temit_signal("settings_changed")')).toBe("extends TileMap\nfunc f():\n\tchanged.emit()");
    expect(code('$TileMap.connect("settings_changed", self, "_x")')).toBe("$TileMap.changed.connect(self._x)");
    const unknown = once('thing.connect("settings_changed", self, "_x")');
    expect(unknown.code).toBe("thing.settings_changed.connect(self._x)");
    expect(todos(unknown)).toContain("still have \"settings_changed\"");
    // Skeleton3D has both names in Godot 4: the table's rename holds.
    expect(code('skeleton.connect("skeleton_updated", self, "_x")')).toBe("skeleton.pose_updated.connect(self._x)");
  });

  it("moves the SceneTree's networking to multiplayer, and lists rset() and rpc_unreliable()", () => {
    const source = [
      "extends Node",
      "func host():",
      "\tvar peer = NetworkedMultiplayerENet.new()",
      "\tget_tree().set_network_peer(peer)",
      "\tget_tree().network_peer = peer",
      '\tget_tree().connect("network_peer_connected", self, "_on_peer")',
      "\tvar id = get_tree().get_network_unique_id()",
      "\tif get_tree().is_network_server() and get_tree().has_network_peer():",
      "\t\tpass",
      "\tvar s = get_tree().get_rpc_sender_id()",
      "\tvar p = get_tree().get_network_connected_peers()",
      '\tyield(get_tree(), "connected_to_server")',
      "\tprint(multiplayer.network_peer, get_tree().get_network_peer())",
      '\trpc_unreliable("hit", 1)',
      '\trset("hp", 10)',
      '\trset_id(2, "hp", 10)',
      '\trpc_unreliable_id(2, "hit", 1)',
    ].join("\n");
    const m = once(source);
    expect(m.code.split("\n").slice(2)).toEqual([
      "\tvar peer = ENetMultiplayerPeer.new()",
      "\tmultiplayer.multiplayer_peer = peer",
      "\tmultiplayer.multiplayer_peer = peer",
      "\tmultiplayer.peer_connected.connect(self._on_peer)",
      "\tvar id = multiplayer.get_unique_id()",
      "\tif multiplayer.is_server() and multiplayer.has_multiplayer_peer():",
      "\t\tpass",
      "\tvar s = multiplayer.get_remote_sender_id()",
      "\tvar p = multiplayer.get_peers()",
      "\tawait multiplayer.connected_to_server",
      "\tprint(multiplayer.multiplayer_peer, multiplayer.multiplayer_peer)",
      '\trpc_unreliable("hit", 1)',
      '\trset("hp", 10)',
      '\trset_id(2, "hp", 10)',
      '\trpc_unreliable_id(2, "hit", 1)',
    ]);
    expect(m.left.map((l) => l.line)).toEqual([14, 15, 16, 17]);
    expect(todos(m)).toContain('rpc_unreliable() is gone in Godot 4: mark the function @rpc("unreliable")');
    expect(todos(m)).toContain("rset() is gone in Godot 4: properties are synchronised with a MultiplayerSynchronizer");
    // The migrated code uses no SceneTree member that Godot 4 does not have.
    const root = makeProject({ "project.godot": PROJECT, "net.gd": m.code });
    expect(reviewProject(root).findings.filter((f) => f.rule === "api/unknown-member")).toEqual([]);
    // A function of the script's own called rset is not Godot's.
    expect(once("func rset(a, b):\n\tpass\nfunc f():\n\trset(1, 2)").left).toEqual([]);
  });

  it("gives network variables a TO DO instead of an @rpc that Godot 4 refuses on a variable", () => {
    const m = once("remote var hp = 10\npuppet var pos = Vector2()\nremotesync var a = 1\nmaster var b = 2\nremote func f():\n\tpass");
    expect(m.code).toBe('remote var hp = 10\npuppet var pos = Vector2()\nremotesync var a = 1\nmaster var b = 2\n@rpc("any_peer") func f():\n\tpass');
    expect(m.left.map((l) => l.line)).toEqual([1, 2, 3, 4]);
    expect(m.left[0]?.message).toContain("remote var is gone in Godot 4 (@rpc is for functions only");
    expect(m.code).not.toMatch(/@rpc.*\bvar\b/);
  });

  it("gives no TO DO for connect() already in the Godot 4 form with flags", () => {
    const m = once('extends Node\nfunc _ready():\n\t$Button.connect("pressed", _on_pressed, CONNECT_DEFERRED)\n\tconnect("tree_exited", Callable(self, "_bye"), CONNECT_ONE_SHOT | Object.CONNECT_DEFERRED)\n\t$Button.connect("pressed", _on_pressed)');
    expect(m.changes).toEqual([]);
    expect(m.left).toEqual([]);
    // The Godot 3 form with a method name in a variable still gets one.
    expect(todos(once('connect("x", obj, method_var)'))).toContain("dynamic signal or method name");
  });
});

describe("migrate fixes: export hints", () => {
  it("adds no type in front of `:=`, which would not parse", () => {
    expect(code("export(int, 1, 10) var speed := 5")).toBe("@export_range(1, 10) var speed := 5");
    expect(code("export(int) var count := 3")).toBe("@export var count := 3");
    expect(code('export(String, FILE, "*.png") var icon := ""')).toBe('@export_file("*.png") var icon := ""');
    // The element type of an array hint is kept: `:=` becomes `=`.
    expect(code("export(Array, PackedScene) var scenes := []")).toBe("@export var scenes: Array[PackedScene] = []");
    // An explicit type and a plain `=` are as before.
    expect(code("export(int, 0, 10) var speed: int = 5")).toBe("@export_range(0, 10) var speed: int = 5");
    expect(code("export(int) var hp = 3")).toBe("@export var hp: int = 3");
  });

  it("types an export of the script's own enum, and gives a TO DO for an unknown one without a value", () => {
    const m = once("extends Node\nenum NamedEnum {THING_1, THING_2}\nexport(NamedEnum) var x\nexport(NamedEnum) var y = NamedEnum.THING_2\nexport(Other.Kind) var z");
    expect(m.code).toBe("extends Node\nenum NamedEnum {THING_1, THING_2}\n@export var x: NamedEnum\n@export var y: NamedEnum = NamedEnum.THING_2\n@export var z");
    expect(m.left.map((l) => `${l.line}: ${l.message}`)).toEqual(["5: export(Other.Kind) var z: Godot 4 needs a type or a value for @export: write @export var z: Other.Kind if Other.Kind is a class or an enum"]);
    // A class_name of the project is a type too.
    const root = makeProject({ "project.godot": PROJECT, "item.gd": "class_name Item\nextends Resource\nenum Kind {A, B}\n", "inv.gd": "extends Node\nexport(Item) var item\nexport(Item.Kind) var kind\n" });
    expect(migrateProject(root).files.find((f) => f.file === "res://inv.gd")?.code).toBe("extends Node\n@export var item: Item\n@export var kind: Item.Kind\n");
  });

  it("gives an exponential range without a step Godot 3's default step, as Godot 4's third argument is the step", () => {
    expect(code("export(float, EXP, 100, 1000) var freq")).toBe('@export_range(100, 1000, 0.001, "exp") var freq: float');
    expect(code("export(float, EXP, 100, 1000, 20) var freq")).toBe('@export_range(100, 1000, 20, "exp") var freq: float');
    expect(migrateScript("export(float, EXP, 1, 10) var x", api).left).toEqual([]);
  });
});

describe("migrate fixes: renames", () => {
  it("checks a function rename against Godot 4's methods and a property rename against its properties", () => {
    const source = "extends Node\nfunc _ready():\n\tvar arr = [1, 2]\n\tarr.invert()\n\tvar y = curve.interpolate(0.5)\n\t$Popup.popup_exclusive = true\n\t$Tabs.tab_align = 0\n\tvar dir = Vector2.RIGHT.tangent()\n\tvar pt = {\"tangent\": 1}\n\tprint(pt.tangent)\n\t$Popup.popup_exclusive(self)\n";
    expect(code(source)).toBe("extends Node\nfunc _ready():\n\tvar arr = [1, 2]\n\tarr.reverse()\n\tvar y = curve.sample(0.5)\n\t$Popup.exclusive = true\n\t$Tabs.tab_alignment = 0\n\tvar dir = Vector2.RIGHT.orthogonal()\n\tvar pt = {\"tangent\": 1}\n\tprint(pt.tangent)\n\t$Popup.popup_exclusive(self)\n");
  });

  it("renames rect_rotation to rotation_degrees (it was in degrees) and writes dectime() as move_toward() to 0", () => {
    expect(code("extends Control\nfunc f():\n\t$Panel.rect_rotation = 90\n\tself.rect_rotation += 15")).toBe("extends Control\nfunc f():\n\t$Panel.rotation_degrees = 90\n\tself.rotation_degrees += 15");
    expect(code("var v = dectime(10, 3, 2)")).toBe("var v = move_toward(10, 0, 3 * 2)");
    expect(code("var v = dectime(speed, friction + 1, delta)")).toBe("var v = move_toward(speed, 0, (friction + 1) * delta)");
    // The script's own dectime() stays.
    expect(code("func dectime(a, b, c):\n\treturn a\nfunc f():\n\tdectime(1, 2, 3)")).toBe("func dectime(a, b, c):\n\treturn a\nfunc f():\n\tdectime(1, 2, 3)");
  });

  it("writes OS.get_unix_time() as an int, as it was in Godot 3", () => {
    expect(code("var t = OS.get_unix_time()")).toBe("var t = int(Time.get_unix_time_from_system())");
    expect(code('var f = "save_%s.json" % OS.get_unix_time()')).toBe('var f = "save_%s.json" % int(Time.get_unix_time_from_system())');
  });

  it("leaves a script's own instance() alone and still renames PackedScene.instance()", () => {
    const own = "extends Node\nclass_name Registry\nstatic func instance():\n\treturn null\nfunc _ready():\n\tvar other = Registry.instance()\n\tvar me = self.instance()";
    expect(once(own).changes).toEqual([]);
    expect(code("var n = scene.instance()")).toBe("var n = scene.instantiate()");
    expect(code("var n = load(path).instance(PackedScene.GEN_EDIT_STATE_INSTANCE)")).toBe("var n = load(path).instantiate(PackedScene.GEN_EDIT_STATE_INSTANCE)");
  });
});

describe("migrate fixes: what the project declares", () => {
  it("does not rename the project's own functions and members to Godot 4 engine names", () => {
    const root = makeProject({
      "project.godot": PROJECT,
      "player.gd": "class_name Player\nextends Node\nfunc get_speed() -> float:\n\treturn 1.0\n",
      "hud.gd": "extends Label\nvar player\nfunc f():\n\ttext = str(player.get_speed())\n\ttext = str(Player.get_speed())\n",
      "runner.gd": "extends Player\nfunc f():\n\treturn get_speed()\n",
      "gen.gd": "extends Node\nexport var octaves := 4\nvar oneshot = false\nfunc copy(other):\n\tself.octaves = other.octaves\n\tself.oneshot = true\n",
      "noise.gd": "extends Node\nfunc f(noise):\n\tnoise.period = 2\n\t$Particles.oneshot = true\n",
    });
    const m = migrateProject(root);
    const file = (name: string) => m.files.find((f) => f.file === `res://${name}`);
    expect(file("hud.gd")?.code).toBe("extends Label\nvar player\nfunc f():\n\ttext = str(player.get_speed())\n\ttext = str(Player.get_speed())\n");
    expect(file("hud.gd")?.changes).toEqual([]);
    expect(file("hud.gd")?.left.map((l) => l.line)).toEqual([4]);
    expect(file("hud.gd")?.left[0]?.message).toContain("player.get_speed: get_speed() is get_velocity() in Godot 4, but this project declares a get_speed of its own");
    expect(file("runner.gd")).toBeUndefined();
    expect(file("gen.gd")?.code).toBe("extends Node\n@export var octaves := 4\nvar oneshot = false\nfunc copy(other):\n\tself.octaves = other.octaves\n\tself.oneshot = true\n");
    expect(file("gen.gd")?.left.map((l) => l.line)).toEqual([5]);
    // Where the name is not the project's, the engine rename still happens; here oneshot is the project's too.
    expect(file("noise.gd")?.left.map((l) => l.message).join(" ")).toContain("$Particles.oneshot");
    // A Godot 3 class name that a project script declares as its class_name is not renamed in the others.
    const named = makeProject({ "project.godot": PROJECT, "spatial.gd": "class_name Spatial\nextends Node\n", "use.gd": "extends Node\nvar s = Spatial.new()\n" });
    expect(migrateProject(named).files).toEqual([]);
    // Without the project, a script with no such declaration renames as before.
    expect(code("func f(p):\n\tp.oneshot = true")).toBe("func f(p):\n\tp.one_shot = true");
  });

  it("rewrites update() in a script that extends a project class drawn on a CanvasItem, and names it when the base is unknown", () => {
    const root = makeProject({
      "project.godot": PROJECT,
      "base_shape.gd": "extends Node2D\nclass_name BaseShape\n",
      "circle.gd": "extends BaseShape\nfunc _process(_d):\n\tupdate()\nfunc _draw():\n\tdraw_circle(Vector2(), 4.0, Color.WHITE)\n",
      "ring.gd": 'extends "base_shape.gd"\nfunc _process(_d):\n\tupdate()\n',
      "logic.gd": "extends BaseLogic\nfunc f():\n\tupdate()\n",
      "base_logic.gd": "class_name BaseLogic\nextends Node\n",
    });
    const m = migrateProject(root);
    expect(m.files.find((f) => f.file === "res://circle.gd")?.code).toContain("\tqueue_redraw()\n");
    expect(m.files.find((f) => f.file === "res://ring.gd")?.code).toContain("\tqueue_redraw()\n");
    expect(m.files.find((f) => f.file === "res://logic.gd")).toBeUndefined();
    // On its own, a base migrate does not know gets the TO DO.
    const alone = once("extends BaseShape\nfunc f():\n\tupdate()");
    expect(alone.code).toBe("extends BaseShape\nfunc f():\n\tupdate()");
    expect(todos(alone)).toContain("update() is queue_redraw() in CanvasItem scripts");
  });

  it("writes one file inside a project through the journal, so undo reverts it", () => {
    const root = makeProject({ "project.godot": PROJECT, "scripts/old.gd": "extends Node\nfunc _ready():\n\tvar d = deg2rad(90)\n" });
    const m = migrateProject(join(root, "scripts", "old.gd"), { write: true });
    expect(m.journal).toBeDefined();
    expect(readFileSync(join(root, "scripts", "old.gd"), "utf8")).toContain("deg_to_rad(90)");
    undoJournal(root);
    expect(readFileSync(join(root, "scripts", "old.gd"), "utf8")).toBe("extends Node\nfunc _ready():\n\tvar d = deg2rad(90)\n");
  });

  it("finds godot_migrate files written as ./path or res://./path", async () => {
    const root = tempFolder("godotwright-migrate-");
    cpSync(join(FIXTURES, "messy"), root, { recursive: true });
    const server = createServer({ tier: "cheap", root, godot: "/no/such/godot" });
    const client = new Client({ name: "test", version: "1.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    try {
      const counts: string[] = [];
      for (const file of ["scripts/old_player.gd", "./scripts/old_player.gd", "res://./scripts/old_player.gd"]) {
        const result = (await client.callTool({ name: "godot_migrate", arguments: { files: [file] } })) as { content: { text: string }[] };
        counts.push(/^migrate: (\d+) script/.exec(result.content[0]?.text ?? "")?.[1] ?? "?");
      }
      expect(counts).toEqual(["1", "1", "1"]);
    } finally {
      await Promise.all([client.close(), server.close()]);
    }
  });

  it("finds a --file written as res://./path (what the MCP tool makes of ./path) or as a full path", () => {
    const root = makeProject({ "project.godot": PROJECT, "scripts/old.gd": "onready var x = 1\n" });
    for (const name of ["res://scripts/old.gd", "res://./scripts/old.gd", "res://scripts/../scripts/old.gd", "res:///scripts/old.gd", join(root, "scripts", "old.gd"), join(root, ".", "scripts", "old.gd")]) {
      expect(migrateProject(root, { files: [name] }).changes, name).toBe(1);
    }
  });
});

describe("migrate fixes: impulses and forces (#198)", () => {
  const jump = "extends RigidBody3D\n\nfunc _ready() -> void:\n\tapply_impulse(Vector3.ZERO, Vector3(0, 10, 0))\n\tapply_impulse(Vector3(0, 0.5, 0), Vector3.UP * 4.0)\n\tapply_central_impulse(Vector3.UP)\n";

  it("drops a zero position, and gives every other pair a TO DO that names the new order", () => {
    const m = once(jump);
    expect(m.code).toBe("extends RigidBody3D\n\nfunc _ready() -> void:\n\tapply_impulse(Vector3(0, 10, 0))\n\tapply_impulse(Vector3(0, 0.5, 0), Vector3.UP * 4.0)\n\tapply_central_impulse(Vector3.UP)\n");
    expect(m.changes.map((c) => c.line)).toEqual([4]);
    expect(m.left.map((l) => l.line)).toEqual([5]);
    expect(m.left[0]?.message).toContain("apply_impulse(position, impulse) of Godot 3 is apply_impulse(impulse, position) in Godot 4: check the order");
    for (const zero of ["Vector2.ZERO", "Vector2()", "Vector2(0, 0)", "Vector3()", "Vector3(0, 0, 0)", "Vector3(0.0, 0.0, 0.0)"]) {
      expect(code(`extends RigidBody\nfunc f(v):\n\tapply_impulse(${zero}, v)`), zero).toBe("extends RigidBody3D\nfunc f(v):\n\tapply_impulse(v)");
    }
    // A nested call, a receiver and the physics server.
    expect(code("extends Node\nfunc f(body):\n\tbody.apply_impulse(Vector3.ZERO, impulse_for(Vector3(1, 2, 3)))")).toBe("extends Node\nfunc f(body):\n\tbody.apply_impulse(impulse_for(Vector3(1, 2, 3)))");
    expect(code("func f(rid, j):\n\tPhysicsServer.body_apply_impulse(rid, Vector3.ZERO, j)")).toBe("func f(rid, j):\n\tPhysicsServer3D.body_apply_impulse(rid, j)");
  });

  it("keeps the TO DO on a second run while the project is still Godot 3's", () => {
    const root = makeProject({ "project.godot": GODOT3_PROJECT, "jump.gd": jump });
    const first = migrateProject(root, { write: true });
    expect(first.changes).toBe(1);
    expect(first.left).toBe(1);
    const second = migrateProject(root);
    expect(second.changes).toBe(0);
    expect(second.files[0]?.left.map((l) => l.line)).toEqual([5]);
    // In a Godot 4 project, Godot 4 code with an impulse at a position gets nothing.
    const ported = makeProject({ "project.godot": PROJECT, "jump.gd": "extends RigidBody3D\nfunc f():\n\tapply_impulse(Vector3.UP, Vector3(0, 1, 0))\n" });
    expect(migrateProject(ported).files).toEqual([]);
    // No zero-impulse call is left for the review to find.
    expect(readFileSync(join(root, "jump.gd"), "utf8")).not.toContain("apply_impulse(Vector3.ZERO");
  });

  it("leaves a script's own apply_impulse(), apply_central_impulse(), strings and comments alone", () => {
    const own = "extends Node\nfunc apply_impulse(a, b):\n\tpass\nfunc f():\n\tapply_impulse(Vector3.ZERO, Vector3.UP)\n\tself.apply_impulse(Vector3.ZERO, Vector3.UP)";
    expect(once(own).changes).toEqual([]);
    const text = 'extends RigidBody3D\nfunc f():\n\tprint("apply_impulse(Vector3.ZERO, x)") # apply_impulse(Vector3.ZERO, y)\n\tapply_central_impulse(Vector3.ZERO)';
    const m = once(text);
    expect(m.code).toBe(text);
    expect(m.left).toEqual([]);
    // SoftBody3D.apply_impulse(point_index, impulse) is Godot 4's own.
    expect(once("extends RigidBody\nfunc f(soft):\n\tsoft.apply_impulse(3, Vector3.UP)").left).toEqual([]);
  });

  it("swaps add_force(offset, force) of a 2D body into add_constant_force(force, position), and keeps the 3D order", () => {
    // Godot 3's 2D forces were constant (rfix-migrate.test.ts has the reasons): add_constant_force in Godot 4.
    expect(code("extends RigidBody2D\nfunc f(offset, force):\n\tadd_force(offset, force)\n\tadd_force(Vector2.ZERO, force)")).toBe("extends RigidBody2D\nfunc f(offset, force):\n\tadd_constant_force(force, offset)\n\tadd_constant_force(force)");
    expect(code("extends Node\nfunc f(body):\n\tbody.add_force(Vector2(0, 4), Vector2(10, 0))")).toBe("extends Node\nfunc f(body):\n\tbody.add_constant_force(Vector2(10, 0), Vector2(0, 4))");
    expect(code("func f(rid, o, j):\n\tPhysics2DServer.body_add_force(rid, o, j)")).toBe("func f(rid, o, j):\n\tPhysicsServer2D.body_add_constant_force(rid, j, o)");
    expect(code("extends RigidBody\nfunc f(force, at):\n\tadd_force(force, at)")).toBe("extends RigidBody3D\nfunc f(force, at):\n\tapply_force(force, at)");
    expect(code("func f(rid, j, at):\n\tPhysicsServer.body_add_force(rid, j, at)")).toBe("func f(rid, j, at):\n\tPhysicsServer3D.body_apply_force(rid, j, at)");
    // Neither the receiver, the arguments nor the base tell: the Godot 3 name stays, with a TO DO for both.
    const unknown = once("extends Node\nfunc f(body, a, b):\n\tbody.add_force(a, b)");
    expect(unknown.code).toBe("extends Node\nfunc f(body, a, b):\n\tbody.add_force(a, b)");
    expect(todos(unknown)).toContain("on a 2D body this is add_constant_force(force, position) (Godot 3 had (offset, force)) in Godot 4");
  });
});
