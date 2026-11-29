import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { GDSCRIPT_WARNINGS } from "../../src/check/script-warnings.js";
import { playScene } from "../../src/play/play.js";
import { gameRequest, startSession, stepPayload, stopSession } from "../../src/session/session.js";
import { checkShaders, formatShaderCheck } from "../../src/shaders/shaders.js";
import { makeProject } from "../helpers.js";

/** Needs a real Godot 4.7 binary in $GODOT, and a screen (a display, or xvfb-run) for the GPU pass. CI provides both. */
const GODOT = process.env["GODOT"];
const SCREEN = process.platform !== "linux" || Boolean(process.env["DISPLAY"]) || spawnSync("which", ["xvfb-run"]).status === 0;

describe.skipIf(!GODOT || !SCREEN)("the GPU shader pass in a project that makes every GDScript warning an error", () => {
  it("compiles the shaders, the fog shader of the headless run too", { timeout: 300_000 }, async () => {
    const warnings = GDSCRIPT_WARNINGS.map((w) => `gdscript/warnings/${w}=2`).join("\n");
    const root = makeProject({
      "project.godot": `config_version=5\n\n[application]\n\nconfig/name="Strict"\nconfig/features=PackedStringArray("4.7")\n\n[debug]\n\n${warnings}\n`,
      "fx/glow.gdshader": "shader_type canvas_item;\n\nuniform float strength = 1.0;\n\nvoid fragment() {\n\tCOLOR = vec4(strength);\n}\n",
      "fx/hull.gdshader": "shader_type spatial;\n\nvoid fragment() {\n\tALBEDO = vec3(0.2, 0.3, 0.4);\n}\n",
      "fx/mist.gdshader": "shader_type fog;\n\nvoid fog() {\n\tDENSITY = 0.5;\n}\n",
      // A shader inside a material in a scene: the runner's casts of a Variant walk this one.
      "main.tscn":
        '[gd_scene load_steps=3 format=3]\n\n[ext_resource type="Shader" path="res://fx/glow.gdshader" id="1"]\n\n[sub_resource type="ShaderMaterial" id="m"]\nshader = ExtResource("1")\n\n[node name="Main" type="ColorRect"]\nmaterial = SubResource("m")\n',
    });
    const result = await checkShaders(root, { godot: GODOT });
    console.log(formatShaderCheck(result));
    // Before the runner switched warnings off, Godot refused to compile it: "(Warning treated as error.)".
    expect(result.diagnostics).toEqual([]);
    expect(result.shaders.map((s) => `${s.path} ${s.type} ${s.compiled} ${s.ok}`).sort()).toEqual([
      "res://fx/glow.gdshader canvas_item gpu true",
      "res://fx/hull.gdshader spatial gpu true",
      "res://fx/mist.gdshader fog parsed true",
    ]);
  });
});

describe.skipIf(!GODOT)("an until condition on a String with a quote and a backslash, written as Godot prints it", () => {
  // From frame 10 on, text is: say "hi" in C:\Games. var_to_str() prints it as "say \"hi\" in C:\\Games".
  const project = () =>
    makeProject({
      "project.godot": 'config_version=5\n\n[application]\n\nconfig/name="Until"\nrun/main_scene="res://main.tscn"\nconfig/features=PackedStringArray("4.7")\n',
      "main.tscn": '[gd_scene load_steps=2 format=3]\n\n[ext_resource type="Script" path="res://main.gd" id="1"]\n\n[node name="Main" type="Node2D"]\nscript = ExtResource("1")\n',
      "main.gd":
        'extends Node2D\n\nvar text: String = ""\nvar frames: int = 0\n\n\nfunc _physics_process(_delta: float) -> void:\n\tframes += 1\n\tif frames == 10:\n\t\ttext = "say \\"hi\\" in C:\\\\Games"\n',
    });
  const PRINTED = String.raw`"say \"hi\" in C:\\Games"`;
  const UNTIL = `text == ${PRINTED}`;

  it("stops godot_play on the frame the text is set", { timeout: 300_000 }, async () => {
    const root = project();
    const report = await playScene(root, { godot: GODOT, until: UNTIL, watch: ["text"], frames: 60, every: 1 });
    console.log(report.until, report.samples.at(-1));
    expect(report.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(report.until?.frame).toBeGreaterThanOrEqual(8);
    expect(report.until?.frame).toBeLessThanOrEqual(12);
    expect(report.samples.at(-1)?.values["text"]).toBe(PRINTED);
    // The text itself, and a text that is not there, as before.
    expect((await playScene(root, { godot: GODOT, until: 'text == say "hi" in C:\\Games', frames: 60, import: false })).until?.frame).toBe(report.until?.frame);
    expect((await playScene(root, { godot: GODOT, until: 'text == "say hi"', frames: 30, import: false })).until?.frame).toBeUndefined();
  });

  it("stops a session step on the frame the text is set", { timeout: 300_000 }, async () => {
    const root = project();
    try {
      await startSession(root, { godot: GODOT, idleMinutes: 5 });
      const missed = await gameRequest(root, "step", stepPayload({ frames: 5, watch: ["text"], until: UNTIL }));
      expect(missed.reply["until_met"]).toBe(false);
      const met = await gameRequest(root, "step", stepPayload({ frames: 30, watch: ["text"], every: 1, until: UNTIL }));
      expect(met.reply["until_met"]).toBe(true);
      const samples = met.reply["samples"] as [number, Record<string, string>][];
      expect(samples.at(-1)?.[1]["text"]).toBe(PRINTED);
      expect(samples.length).toBeLessThan(30);
      expect(met.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    } finally {
      await stopSession(root);
    }
  });
});
