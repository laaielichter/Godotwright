import { describe, expect, it } from "vitest";
import { formatFinding } from "../src/review/format.js";
import { reviewProject } from "../src/review/review.js";
import { RULES } from "../src/review/rules.js";
import { makeProject } from "./helpers.js";

/**
 * The audio bus audit (src/review/checks/audiobus.ts): bus names in scenes and scripts against the project's bus
 * layout, and buses of the layout nothing uses.
 */

const PROJECT = 'config_version=5\n\n[application]\n\nconfig/name="T"\nrun/main_scene="res://main.tscn"\nconfig/features=PackedStringArray("4.7")\n';
const LAYOUT = '[gd_resource type="AudioBusLayout" format=3]\n\n[resource]\nbus/1/name = &"Music"\nbus/1/solo = false\nbus/1/send = &"Master"\nbus/2/name = &"SFX"\nbus/2/send = &"Master"\n';
const head = '[gd_scene format=3]\n\n[ext_resource type="Script" path="res://main.gd" id="1"]\n\n[node name="Main" type="Node2D"]\nscript = ExtResource("1")\n';
const player = (name: string, type: string, bus: string) => `\n[node name="${name}" type="${type}" parent="."]\nbus = &"${bus}"\n`;
const GD = "extends Node2D\n";

function lines(files: Record<string, string>, rule: string): string[] {
  return reviewProject(makeProject({ "project.godot": PROJECT, ".gitignore": ".godot/\n", "default_bus_layout.tres": LAYOUT, "main.gd": GD, ...files }))
    .findings.filter((f) => f.rule === rule)
    .map(formatFinding);
}

describe("rules are registered", () => {
  it("has both audio bus rules", () => {
    expect(RULES["structure/unknown-audio-bus"]).toMatchObject({ category: "structure", severity: "warning" });
    expect(RULES["structure/unused-audio-bus"]).toMatchObject({ category: "structure", severity: "info" });
  });
});

describe("structure/unknown-audio-bus", () => {
  const rule = "structure/unknown-audio-bus";
  const good = head + player("Music", "AudioStreamPlayer", "Music") + player("Shot", "AudioStreamPlayer2D", "SFX") + player("Voice", "AudioStreamPlayer3D", "Master");

  it("reports a player in a scene whose bus the layout does not have, with the nearest bus", () => {
    const found = lines({ "main.tscn": good + player("Step", "AudioStreamPlayer2D", "Sfx") }, rule);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^res:\/\/main\.tscn:17: warning \[structure\/unknown-audio-bus\] Step: Audio bus "Sfx" is not in default_bus_layout\.tres \(buses: Master, Music, SFX\)/);
    expect(found[0]).toContain('Did you mean "SFX"?');
  });

  it("is quiet for buses of the layout and for a bus property of another node type", () => {
    expect(lines({ "main.tscn": good }, rule)).toEqual([]);
    // `bus` on a node that is not an audio player (a script variable saved in the scene).
    expect(lines({ "main.tscn": `${head}bus = "Nope"\n${player("X", "Node", "Nope")}` }, rule)).toEqual([]);
  });

  it("reads the layout the project setting names", () => {
    const project = `${PROJECT}\n[audio]\n\nbuses/default_bus_layout="res://audio/buses.tres"\n`;
    const scene = head + player("A", "AudioStreamPlayer", "Ambience") + player("B", "AudioStreamPlayer", "SFX");
    const found = lines({ "project.godot": project, "audio/buses.tres": LAYOUT.replace("Music", "Ambience"), "main.tscn": scene, "main.gd": 'extends Node2D\n\n\nfunc _ready() -> void:\n\tprint("Music")\n' }, rule);
    expect(found).toEqual([]);
    expect(lines({ "project.godot": project, "audio/buses.tres": LAYOUT, "main.tscn": scene }, rule)).toHaveLength(1);
  });

  it("knows only Master without a layout file, and nothing about a layout it cannot read", () => {
    const scene = head + player("A", "AudioStreamPlayer", "SFX") + player("B", "AudioStreamPlayer", "Master");
    const files = { "project.godot": PROJECT, ".gitignore": ".godot/\n", "main.gd": GD, "main.tscn": scene };
    const run = (extra: Record<string, string>) => reviewProject(makeProject({ ...files, ...extra })).findings.filter((f) => f.rule === rule).map(formatFinding);
    expect(run({})).toHaveLength(1);
    expect(run({ "project.godot": `${PROJECT}\n[audio]\n\nbuses/default_bus_layout="res://audio/buses.res"\n` })).toEqual([]);
    expect(run({ "default_bus_layout.tres": '[gd_resource type="Resource" format=3]\n\n[resource]\n' })).toEqual([]);
  });

  it("reports AudioServer.get_bus_index() with an unknown literal", () => {
    const gd = 'extends Node2D\n\n\nfunc _ready() -> void:\n\tvar ok := AudioServer.get_bus_index("Music")\n\tvar bad := AudioServer.get_bus_index(&"Musik")\n\tprint(ok, bad)\n';
    const found = lines({ "main.tscn": head, "main.gd": gd }, rule);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^res:\/\/main\.gd:6: warning .*Audio bus "Musik"/);
  });

  it("is quiet for a computed bus name, a name in a string or comment, and another class's get_bus_index", () => {
    const gd = [
      "extends Node2D",
      "",
      "",
      "func _ready() -> void:",
      "\tvar which := \"Music\"",
      "\tprint(AudioServer.get_bus_index(which), AudioServer.get_bus_index(\"Mu\" + \"sic\"))",
      "\tprint('AudioServer.get_bus_index(\"Nope\")')",
      "\t# AudioServer.get_bus_index(\"Nope\")",
      "\tprint(Mixer.get_bus_index(\"Nope\"))",
      "",
    ].join("\n");
    const mixer = 'class_name Mixer\nextends RefCounted\n\n\nstatic func get_bus_index(n: String) -> int:\n\treturn n.length()\n';
    expect(lines({ "main.tscn": head, "main.gd": gd, "mixer.gd": mixer }, rule)).toEqual([]);
  });

  it("reports `.bus = \"X\"` on a typed audio player: the script itself, a typed variable, a local, a $node", () => {
    const self = 'extends AudioStreamPlayer\n\n\nfunc _ready() -> void:\n\tbus = "Nope1"\n\tself.bus = &"Nope2"\n';
    const gd = [
      "extends Node2D",
      "",
      "var music: AudioStreamPlayer",
      "@onready var shot: AudioStreamPlayer2D = $Shot",
      "",
      "",
      "func _ready() -> void:",
      '\tmusic.bus = "Nope3"',
      '\tshot.bus = "Nope4"',
      "\tvar p := AudioStreamPlayer.new()",
      '\tp.bus = "Nope5"',
      '\t$Shot.bus = "Nope6"',
      '\t$Shot.bus = "SFX"',
      '\tmusic.bus = &"Music"',
      "",
    ].join("\n");
    const scene = '[gd_scene format=3]\n\n[ext_resource type="Script" path="res://main.gd" id="1"]\n[ext_resource type="Script" path="res://self.gd" id="2"]\n\n[node name="Main" type="Node2D"]\nscript = ExtResource("1")\n' + player("Shot", "AudioStreamPlayer2D", "SFX") + '\n[node name="Self" type="AudioStreamPlayer" parent="."]\nscript = ExtResource("2")\n';
    const found = lines({ "main.tscn": scene, "main.gd": gd, "self.gd": self }, rule);
    expect(found.map((f) => /Audio bus "(\w+)"/.exec(f)?.[1]).sort()).toEqual(["Nope1", "Nope2", "Nope3", "Nope4", "Nope5", "Nope6"]);
  });

  it("is quiet for `.bus =` on something that is not known to be an audio player", () => {
    const gd = [
      "extends Node2D",
      "",
      "var bus := \"\"",
      "var thing",
      "var route: Route",
      "",
      "",
      "func _ready() -> void:",
      '\tbus = "Nope"',
      '\tthing.bus = "Nope"',
      '\troute.bus = "Nope"',
      '\t$Missing.bus = "Nope"',
      '\t$Label.bus = "Nope"',
      "",
      "",
      "func other(p, bus: String = \"\") -> void:",
      '\tp.bus = "Nope"',
      '\tbus = "Nope"',
      "",
    ].join("\n");
    const route = 'class_name Route\nextends RefCounted\n\nvar bus := ""\n';
    const scene = `${head}\n[node name="Label" type="Label" parent="."]\n`;
    expect(lines({ "main.tscn": scene, "main.gd": gd, "route.gd": route }, rule)).toEqual([]);
  });

  it("is quiet when the project adds or renames buses at run time", () => {
    const gd = 'extends Node2D\n\n\nfunc _ready() -> void:\n\tAudioServer.add_bus()\n\tAudioServer.set_bus_name(AudioServer.bus_count - 1, "Voice")\n';
    expect(lines({ "main.tscn": head + player("V", "AudioStreamPlayer", "Voice"), "main.gd": gd }, rule)).toEqual([]);
  });

  it("checks an override of a player inside an instanced scene", () => {
    const child = '[gd_scene format=3]\n\n[node name="Enemy" type="Node2D"]\n\n[node name="Growl" type="AudioStreamPlayer2D" parent="."]\nbus = &"SFX"\n\n[node name="Body" type="Node2D" parent="."]\n';
    const main = '[gd_scene format=3]\n\n[ext_resource type="PackedScene" path="res://enemy.tscn" id="1"]\n\n[node name="Main" type="Node2D"]\n\n[node name="Enemy" parent="." instance=ExtResource("1")]\n\n[node name="Growl" parent="Enemy" index="0"]\nbus = &"Monsters"\n\n[node name="Body" parent="Enemy" index="1"]\nbus = &"Monsters"\n\n[editable path="Enemy"]\n';
    const found = lines({ "enemy.tscn": child, "main.tscn": main }, rule);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("Enemy/Growl");
  });
});

describe("structure/unused-audio-bus", () => {
  const rule = "structure/unused-audio-bus";
  const scene = head + player("Shot", "AudioStreamPlayer2D", "SFX");

  it("reports a bus nothing plays on, at its line in the layout", () => {
    const found = lines({ "main.tscn": scene }, rule);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^res:\/\/default_bus_layout\.tres:4: info \[structure\/unused-audio-bus\] Audio bus "Music"/);
  });

  it("counts a scene player, a script literal, an Area bus and a send from another bus", () => {
    const gd = 'extends Node2D\n\n\nfunc _ready() -> void:\n\tAudioServer.set_bus_mute(AudioServer.get_bus_index("Music"), true)\n';
    expect(lines({ "main.tscn": scene, "main.gd": gd }, rule)).toEqual([]);
    const area = `${scene}\n[node name="Cave" type="Area3D" parent="."]\nreverb_bus_enabled = true\nreverb_bus_name = &"Music"\n`;
    expect(lines({ "main.tscn": area }, rule)).toEqual([]);
    const layout = `${LAYOUT}bus/3/name = &"Footsteps"\nbus/3/send = &"Music"\n`;
    const found = lines({ "main.tscn": scene + player("Step", "AudioStreamPlayer", "Footsteps"), "default_bus_layout.tres": layout }, rule);
    expect(found).toEqual([]);
  });

  it("never reports Master, and is quiet when the game walks the buses or builds bus names", () => {
    expect(lines({ "main.tscn": head, "default_bus_layout.tres": '[gd_resource type="AudioBusLayout" format=3]\n\n[resource]\nbus/0/volume_db = -3.0\n' }, rule)).toEqual([]);
    const walk = 'extends Node2D\n\n\nfunc _ready() -> void:\n\tfor i in AudioServer.bus_count:\n\t\tprint(AudioServer.get_bus_name(i))\n';
    expect(lines({ "main.tscn": scene, "main.gd": walk }, rule)).toEqual([]);
    const built = 'extends Node2D\n\n\nfunc mute(kind: String) -> void:\n\tAudioServer.set_bus_mute(AudioServer.get_bus_index("Mus" + kind), true)\n';
    expect(lines({ "main.tscn": scene, "main.gd": built }, rule)).toEqual([]);
  });
});
