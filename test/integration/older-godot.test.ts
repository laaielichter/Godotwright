import { describe, expect, it } from "vitest";
import { checkProject } from "../../src/check/check.js";
import { isAtLeast, versionOf } from "../../src/check/runner-file.js";
import { playScene } from "../../src/play/play.js";
import { makeProject } from "../helpers.js";

/** What is different in a Godot before 4.5: signals without rest parameters, and godot_leaks. */
const GODOT = process.env["GODOT"];

const SCRIPT = `extends Node

signal nothing
signal sent(a: int, b: String)
signal many(a: int, b: int, c: int, d: int, e: int)

var frames := 0


func _physics_process(_delta: float) -> void:
	frames += 1
	if frames == 5:
		nothing.emit()
		sent.emit(3, "x")
		many.emit(1, 2, 3, 4, 5)
		sent.emit(4, "")
`;

describe.skipIf(!GODOT)("running a game in any Godot from 4.3 on", () => {
  const project = () =>
    makeProject({
      "project.godot": 'config_version=5\n\n[application]\n\nconfig/name="Older"\nrun/main_scene="res://main.tscn"\n',
      "main.gd": SCRIPT,
      "main.tscn": '[gd_scene load_steps=2 format=3]\n\n[ext_resource type="Script" path="res://main.gd" id="1"]\n\n[node name="Main" type="Node"]\nscript = ExtResource("1")\n',
    });

  it("records signals with none and with five values", { timeout: 300_000 }, async () => {
    const report = await playScene(project(), { godot: GODOT!, frames: 20, signals: ["nothing", "sent", "many"] });
    expect(report.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(report.signals?.map((s) => [s.signal, ...s.args])).toEqual([["nothing"], ["sent", "3", '"x"'], ["many", "1", "2", "3", "4", "5"], ["sent", "4", '""']]);
  });

  it("checks the project, and says which Godot finding leaks needs", { timeout: 300_000 }, async () => {
    const root = project();
    const check = await checkProject(root, { godot: GODOT! });
    expect(check.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(check.scripts).toBe(1);
    const leaks = playScene(root, { godot: GODOT!, cycles: { count: 2, frames: 5 }, frames: 10 });
    if (isAtLeast((await versionOf(GODOT!))!, 5)) await expect(leaks).resolves.toMatchObject({ finished: true });
    else await expect(leaks).rejects.toThrow(/finding leaks needs Godot 4\.5/);
  });
});
