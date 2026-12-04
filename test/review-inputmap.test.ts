import { describe, expect, it } from "vitest";
import { formatFinding } from "../src/review/format.js";
import { reviewProject } from "../src/review/review.js";
import { RULES } from "../src/review/rules.js";
import { makeProject } from "./helpers.js";

/**
 * The Input Map audit (src/review/checks/inputmap.ts): actions nothing uses, one input on two actions, actions without
 * a joypad binding and actions without events. Each rule has the cases that fire and the look-alikes that stay quiet.
 */

const key = (code: number, extra = "") =>
  `Object(InputEventKey,"resource_local_to_scene":false,"resource_name":"","device":-1,"window_id":0,"alt_pressed":false,"shift_pressed":false,"ctrl_pressed":false,"meta_pressed":false,"pressed":false,"keycode":0,"physical_keycode":${code},"key_label":0,"unicode":0,"location":0,"echo":false${extra},"script":null)`;
const joyButton = (index: number, device = -1) => `Object(InputEventJoypadButton,"resource_local_to_scene":false,"resource_name":"","device":${device},"button_index":${index},"pressure":0.0,"pressed":true,"script":null)`;
const joyAxis = (axis: number, value: number) => `Object(InputEventJoypadMotion,"resource_local_to_scene":false,"resource_name":"","device":-1,"axis":${axis},"axis_value":${value},"script":null)`;
const mouse = (index: number) => `Object(InputEventMouseButton,"resource_local_to_scene":false,"resource_name":"","device":-1,"window_id":0,"alt_pressed":false,"shift_pressed":false,"ctrl_pressed":false,"meta_pressed":false,"button_mask":0,"position":Vector2(0, 0),"global_position":Vector2(0, 0),"factor":1.0,"button_index":${index},"canceled":false,"pressed":false,"double_click":false,"script":null)`;

/** project.godot with these actions, written the way the editor writes them. */
function project(actions: Record<string, string[]>): string {
  const input = Object.entries(actions)
    .map(([name, events]) => `${name}={\n"deadzone": 0.5,\n"events": [${events.join("\n, ")}${events.length ? "\n" : ""}]\n}`)
    .join("\n");
  return `config_version=5\n\n[application]\n\nconfig/name="T"\nrun/main_scene="res://main.tscn"\nconfig/features=PackedStringArray("4.7")\n\n[input]\n\n${input}\n`;
}

const SCENE = '[gd_scene format=3]\n\n[ext_resource type="Script" path="res://main.gd" id="1"]\n\n[node name="Main" type="Node2D"]\nscript = ExtResource("1")\n';
const uses = (...names: string[]) => `extends Node2D\n\n\nfunc _process(_delta: float) -> void:\n${names.map((n) => `\tif Input.is_action_pressed("${n}"):\n\t\tpass\n`).join("")}\tpass\n`;

function lines(files: Record<string, string>, rule: string): string[] {
  return reviewProject(makeProject({ ".gitignore": ".godot/\n", "main.tscn": SCENE, ...files }))
    .findings.filter((f) => f.rule === rule)
    .map(formatFinding);
}

describe("rules are registered", () => {
  it("has the four input rules", () => {
    for (const id of ["structure/unused-input-action", "structure/duplicate-input-binding", "structure/input-no-gamepad"]) expect(RULES[id], id).toMatchObject({ category: "structure", severity: "info" });
    expect(RULES["structure/input-action-no-events"]).toMatchObject({ category: "structure", severity: "warning" });
  });
});

describe("structure/unused-input-action", () => {
  const rule = "structure/unused-input-action";
  const two = project({ jump: [key(32)], dash: [key(68)] });

  it("reports an action no script or scene names, at its line in project.godot", () => {
    const found = lines({ "project.godot": two, "main.gd": uses("jump") }, rule);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^res:\/\/project\.godot:16: info \[structure\/unused-input-action\] Input action "dash"/);
  });

  it("does not count a name in a comment as a use", () => {
    expect(lines({ "project.godot": two, "main.gd": `${uses("jump")}# Input.is_action_pressed("dash")\n` }, rule)).toHaveLength(1);
  });

  it("is quiet when every action is read, also through get_vector and StringName literals", () => {
    const p = project({ left: [key(65)], right: [key(68)], up: [key(87)], down: [key(83)], fire: [key(70)] });
    const gd = 'extends Node2D\n\n\nfunc _process(_delta: float) -> void:\n\tvar v := Input.get_vector("left", "right", "up", "down")\n\tif Input.is_action_just_pressed(&"fire"):\n\t\tprint(v)\n';
    expect(lines({ "project.godot": p, "main.gd": gd }, rule)).toEqual([]);
  });

  it("counts a name kept in a variable, a constant list or an export set in a scene", () => {
    const p = project({ jump: [key(32)], dash: [key(68)], crouch: [key(67)] });
    const gd = 'extends Node2D\n\nconst ACTIONS: Array[StringName] = [&"jump"]\n@export var extra: StringName\n\n\nfunc _process(_delta: float) -> void:\n\tvar a := "dash"\n\tfor n in ACTIONS:\n\t\tif Input.is_action_pressed(n) or Input.is_action_pressed(a) or Input.is_action_pressed(extra):\n\t\t\tpass\n';
    expect(lines({ "project.godot": p, "main.gd": gd, "main.tscn": `${SCENE}extra = &"crouch"\n` }, rule)).toEqual([]);
  });

  it("counts an InputEventAction or shortcut in a scene, and a name in a data file", () => {
    const p = project({ pause: [key(80)], inventory: [key(73)], jump: [key(32)] });
    const scene = '[gd_scene format=3]\n\n[ext_resource type="Script" path="res://main.gd" id="1"]\n\n[sub_resource type="InputEventAction" id="a"]\naction = &"pause"\n\n[sub_resource type="Shortcut" id="s"]\nevents = [SubResource("a")]\n\n[node name="Main" type="Node2D"]\nscript = ExtResource("1")\n\n[node name="Button" type="Button" parent="."]\nshortcut = SubResource("s")\n';
    expect(lines({ "project.godot": p, "main.gd": uses("jump"), "main.tscn": scene, "data/keys.json": '{"actions": ["inventory"]}' }, rule)).toEqual([]);
  });

  it("is quiet for names the code builds: +, %, format()", () => {
    const p = project({ move_left: [key(65)], move_right: [key(68)], p1_jump: [key(32)], p2_jump: [key(16777217)], slot_3: [key(51)], dash: [key(69)] });
    const gd = [
      "extends Node2D",
      "",
      "",
      "func _process(_delta: float) -> void:",
      '\tfor dir: String in ["left", "right"]:',
      '\t\tif Input.is_action_pressed("move_" + dir):',
      "\t\t\tpass",
      "\tfor i in 2:",
      '\t\tif Input.is_action_pressed("p%d_jump" % (i + 1)):',
      "\t\t\tpass",
      '\tif Input.is_action_pressed("slot_{0}".format([3])):',
      "\t\tpass",
      "",
    ].join("\n");
    const found = lines({ "project.godot": p, "main.gd": gd }, rule);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain('"dash"');
  });

  it("is quiet when the game walks the Input Map", () => {
    const gd = `${uses("jump")}\nfunc _ready() -> void:\n\tfor a in InputMap.get_actions():\n\t\tprint(a)\n`;
    expect(lines({ "project.godot": two, "main.gd": gd }, rule)).toEqual([]);
  });

  it("leaves ui_ actions alone, and says nothing without code to read", () => {
    const p = project({ ui_accept: [key(32)], jump: [key(32)] });
    expect(lines({ "project.godot": p, "main.gd": uses("jump") }, rule)).toEqual([]);
    const sceneOnly = '[gd_scene format=3]\n\n[node name="Main" type="Node2D"]\n';
    expect(lines({ "project.godot": two, "main.tscn": sceneOnly }, rule)).toEqual([]);
    // A GDExtension library may read the action itself.
    expect(lines({ "project.godot": two, "main.gd": uses("jump"), "game.gdextension": '[configuration]\nentry_symbol = "init"\n' }, rule)).toEqual([]);
  });

  it("is quiet when the shipped game holds files whose contents are not here", () => {
    const root = makeProject({ ".gitignore": ".godot/\n", "main.tscn": SCENE, "project.godot": two, "main.gd": uses("jump"), "files.txt": "res://scripts/boss.gd\n" });
    expect(reviewProject(root, { baseFiles: [`${root}/files.txt`] }).findings.filter((f) => f.rule === rule)).toEqual([]);
  });

  it("counts a use in a C# script", () => {
    const cs = 'using Godot;\n\npublic partial class Hero : Node\n{\n\tpublic override void _Process(double delta)\n\t{\n\t\tif (Input.IsActionPressed("dash")) { }\n\t}\n}\n';
    expect(lines({ "project.godot": two, "main.gd": uses("jump"), "Hero.cs": cs }, rule)).toEqual([]);
  });
});

describe("structure/duplicate-input-binding", () => {
  const rule = "structure/duplicate-input-binding";
  const gd = uses("jump", "attack", "ui_accept", "a", "b");

  it("names both actions and the key", () => {
    const found = lines({ "project.godot": project({ jump: [key(32)], attack: [key(70), key(32)] }), "main.gd": gd }, rule);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain('"jump" and "attack" are both bound to Key:Space');
    expect(found[0]).toMatch(/^res:\/\/project\.godot:\d+: info /);
  });

  it("reports a pair of actions once, with every input they share: mouse button, joypad button, joypad axis direction", () => {
    const p = project({ a: [mouse(1), joyButton(0), joyAxis(0, -1.0), key(65)], b: [mouse(1), joyButton(0), joyAxis(0, -1.0), key(66)] });
    const found = lines({ "project.godot": p, "main.gd": gd }, rule);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain('"a" and "b" are both bound to Mouse:Left, JoyButton:0, JoyAxis:0-: one press');
  });

  it("is quiet for a ui_ action, other modifiers, the other axis direction, and the same key twice on one action", () => {
    expect(lines({ "project.godot": project({ ui_accept: [key(32)], jump: [key(32)] }), "main.gd": gd }, rule)).toEqual([]);
    const ctrl = key(32).replace('"ctrl_pressed":false', '"ctrl_pressed":true');
    expect(lines({ "project.godot": project({ jump: [key(32)], attack: [ctrl] }), "main.gd": gd }, rule)).toEqual([]);
    expect(lines({ "project.godot": project({ a: [joyAxis(0, -1.0)], b: [joyAxis(0, 1.0)] }), "main.gd": gd }, rule)).toEqual([]);
    expect(lines({ "project.godot": project({ jump: [key(32), key(32)] }), "main.gd": gd }, rule)).toEqual([]);
  });

  it("is quiet for the same button on two joypads (local multiplayer), not for one joypad and all devices", () => {
    expect(lines({ "project.godot": project({ a: [joyButton(0, 0)], b: [joyButton(0, 1)] }), "main.gd": gd }, rule)).toEqual([]);
    expect(lines({ "project.godot": project({ a: [joyButton(0, 0)], b: [joyButton(0, -1)] }), "main.gd": gd }, rule)).toHaveLength(1);
  });

  it("does not mix a keycode with a physical keycode of the same number", () => {
    const logical = key(0).replace('"keycode":0', '"keycode":32');
    expect(lines({ "project.godot": project({ jump: [key(32)], attack: [logical] }), "main.gd": gd }, rule)).toEqual([]);
  });
});

describe("structure/input-no-gamepad", () => {
  const rule = "structure/input-no-gamepad";
  const gd = uses("jump", "dash", "aim");

  it("lists keyboard-only actions when the project binds a joypad elsewhere", () => {
    const found = lines({ "project.godot": project({ jump: [key(32), joyButton(0)], dash: [key(68)], aim: [mouse(2)] }), "main.gd": gd }, rule);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain('"dash", "aim"');
    expect(found[0]).not.toContain('"jump"');
  });

  it("is quiet without any joypad binding, when every action has one, and for ui_ actions", () => {
    expect(lines({ "project.godot": project({ jump: [key(32)], dash: [key(68)] }), "main.gd": gd }, rule)).toEqual([]);
    expect(lines({ "project.godot": project({ jump: [key(32), joyButton(0)], dash: [key(68), joyAxis(1, 1.0)] }), "main.gd": gd }, rule)).toEqual([]);
    // A changed ui_ action is saved with Godot's default joypad events: that is not the game binding a joypad.
    expect(lines({ "project.godot": project({ ui_accept: [key(32), joyButton(0)], jump: [key(32)], ui_left: [key(65)] }), "main.gd": gd }, rule)).toEqual([]);
  });
});

describe("structure/input-action-no-events", () => {
  const rule = "structure/input-action-no-events";
  const p = project({ jump: [key(32)], dash: [] });

  it("warns about an action with an empty events list", () => {
    const found = lines({ "project.godot": p, "main.gd": uses("jump", "dash") }, rule);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^res:\/\/project\.godot:\d+: warning \[structure\/input-action-no-events\] Input action "dash" has no events/);
  });

  it("is quiet when the game binds events itself, presses the action, or a touch button does", () => {
    const bind = `${uses("jump", "dash")}\nfunc _ready() -> void:\n\tvar e := InputEventKey.new()\n\tInputMap.action_add_event("dash", e)\n`;
    expect(lines({ "project.godot": p, "main.gd": bind }, rule)).toEqual([]);
    const press = `${uses("jump", "dash")}\nfunc _ready() -> void:\n\tInput.action_press("dash")\n`;
    expect(lines({ "project.godot": p, "main.gd": press }, rule)).toEqual([]);
    const touch = `${SCENE}\n[node name="Touch" type="TouchScreenButton" parent="."]\naction = "dash"\n`;
    expect(lines({ "project.godot": p, "main.gd": uses("jump", "dash"), "main.tscn": touch }, rule)).toEqual([]);
  });

  it("is quiet for an emptied ui_ action and for actions with events", () => {
    expect(lines({ "project.godot": project({ ui_cancel: [], jump: [key(32)] }), "main.gd": uses("jump") }, rule)).toEqual([]);
  });
});
