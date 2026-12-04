import { describe, expect, it } from "vitest";
import { contrastRatio, relativeLuminance } from "../src/review/checks/ui.js";
import { formatFinding } from "../src/review/format.js";
import { reviewProject } from "../src/review/review.js";
import { RULES } from "../src/review/rules.js";
import { DEMO, makeProject } from "./helpers.js";

/**
 * UI and accessibility rules, from scenes alone (src/review/checks/ui.ts). Each has the scene that fires and the
 * look-alikes that must stay quiet.
 */

const PROJECT = '[application]\nconfig/name="T"\nrun/main_scene="res://main.tscn"\nconfig/features=PackedStringArray("4.7")\n';
const JOYPAD =
  '\n[input]\njump={\n"deadzone": 0.5,\n"events": [Object(InputEventJoypadButton,"resource_local_to_scene":false,"resource_name":"","device":-1,"button_index":0,"pressure":0.0,"pressed":true,"script":null)\n]\n}\n';
const ANDROID = '[preset.0]\n\nname="Android"\nplatform="Android"\nexport_filter="all_resources"\ninclude_filter=""\nexclude_filter=""\n\n[preset.0.options]\n';
const FULL = "anchors_preset = 15\nanchor_right = 1.0\nanchor_bottom = 1.0\n";

function findings(files: Record<string, string>, rule: string): string[] {
  return reviewProject(makeProject({ "project.godot": PROJECT, ".gitignore": ".godot/\n", ...files }))
    .findings.filter((f) => f.rule === rule)
    .map(formatFinding);
}

const scene = (body: string, head = "") => `[gd_scene format=3]\n\n${head}${body}`;

describe("rules are registered", () => {
  it("has the five UI rules in structure", () => {
    expect(RULES["structure/ui-mouse-blocker"]).toMatchObject({ category: "structure", severity: "warning" });
    expect(RULES["structure/ui-focus-neighbor-missing"]).toMatchObject({ category: "structure", severity: "warning" });
    for (const id of ["structure/ui-small-touch-target", "structure/ui-no-initial-focus", "structure/ui-low-contrast"]) expect(RULES[id], id).toMatchObject({ category: "structure", severity: "info" });
  });

  it("stays quiet on the demo fixture", () => {
    expect(reviewProject(DEMO).findings.filter((f) => f.rule.startsWith("structure/ui-"))).toEqual([]);
  });
});

describe("structure/ui-mouse-blocker", () => {
  const rule = "structure/ui-mouse-blocker";
  const menu = (overlay: string) =>
    scene(
      `[node name="Menu" type="Control"]\n${FULL}\n[node name="Box" type="VBoxContainer" parent="."]\n\n[node name="Start" type="Button" parent="Box"]\ntext = "Start"\n\n${overlay}`,
    );

  it("reports a full-rect overlay drawn above the buttons", () => {
    const out = findings({ "main.tscn": menu(`[node name="Fade" type="ColorRect" parent="."]\n${FULL}color = Color(0, 0, 0, 0)\n`) }, rule);
    expect(out).toHaveLength(1);
    expect(out[0]).toContain("res://main.tscn:13");
    expect(out[0]).toContain('Node "Fade" (ColorRect) fills its parent, is drawn above "Box/Start" and has mouse_filter Stop (the default)');
    // A TextureRect passes the click to its parent, never to the sibling below; plain anchors count like the preset.
    expect(findings({ "main.tscn": menu('[node name="Vignette" type="TextureRect" parent="."]\nanchor_right = 1.0\nanchor_bottom = 1.0\n') }, rule)[0]).toContain("mouse_filter Pass");
    expect(findings({ "main.tscn": menu(`[node name="Dim" type="Panel" parent="."]\n${FULL}mouse_filter = 1\n`) }, rule)).toHaveLength(1);
  });

  it("stays quiet when the overlay ignores the mouse, is hidden, is below the buttons, or is not full rect", () => {
    expect(findings({ "main.tscn": menu(`[node name="Fade" type="ColorRect" parent="."]\n${FULL}mouse_filter = 2\n`) }, rule)).toEqual([]);
    expect(findings({ "main.tscn": menu(`[node name="Fade" type="ColorRect" parent="."]\nvisible = false\n${FULL}`) }, rule)).toEqual([]);
    expect(findings({ "main.tscn": menu('[node name="Badge" type="ColorRect" parent="."]\noffset_right = 40.0\noffset_bottom = 40.0\n') }, rule)).toEqual([]);
    const background = scene(`[node name="Menu" type="Control"]\n${FULL}\n[node name="Background" type="ColorRect" parent="."]\n${FULL}\n[node name="Start" type="Button" parent="."]\n`);
    expect(findings({ "main.tscn": background }, rule)).toEqual([]);
  });

  it("stays quiet for a dialog with its own controls, a scripted overlay, a container parent and code that sets mouse_filter", () => {
    expect(findings({ "main.tscn": menu(`[node name="Dialog" type="Panel" parent="."]\n${FULL}\n[node name="Ok" type="Button" parent="Dialog"]\n`) }, rule)).toEqual([]);
    const scripted = scene(
      `[node name="Menu" type="Control"]\n${FULL}\n[node name="Start" type="Button" parent="."]\n\n[node name="Blocker" type="Control" parent="."]\n${FULL}script = ExtResource("1")\n`,
      '[ext_resource type="Script" path="res://blocker.gd" id="1"]\n\n',
    );
    expect(findings({ "main.tscn": scripted, "blocker.gd": "extends Control\n" }, rule)).toEqual([]);
    const inContainer = scene(`[node name="Menu" type="VBoxContainer"]\n\n[node name="Start" type="Button" parent="."]\n\n[node name="Fill" type="ColorRect" parent="."]\n${FULL}`);
    expect(findings({ "main.tscn": inContainer }, rule)).toEqual([]);
    const coded = scene(
      `[node name="Menu" type="Control"]\n${FULL}script = ExtResource("1")\n\n[node name="Start" type="Button" parent="."]\n\n[node name="Fade" type="ColorRect" parent="."]\n${FULL}`,
      '[ext_resource type="Script" path="res://menu.gd" id="1"]\n\n',
    );
    expect(findings({ "main.tscn": coded, "menu.gd": "extends Control\n\nfunc _ready() -> void:\n\t$Fade.mouse_filter = Control.MOUSE_FILTER_IGNORE\n" }, rule)).toEqual([]);
    // Buttons on their own CanvasLayer are not under the overlay, and an instanced overlay is unknown.
    const layered = scene(`[node name="Menu" type="Control"]\n${FULL}\n[node name="Holder" type="Control" parent="."]\n\n[node name="Layer" type="CanvasLayer" parent="Holder"]\n\n[node name="Start" type="Button" parent="Holder/Layer"]\n\n[node name="Fade" type="ColorRect" parent="."]\n${FULL}`);
    expect(findings({ "main.tscn": layered }, rule)).toEqual([]);
  });
});

describe("structure/ui-focus-neighbor-missing", () => {
  const rule = "structure/ui-focus-neighbor-missing";
  const menu = (props: string) => scene(`[node name="Menu" type="VBoxContainer"]\n\n[node name="Start" type="Button" parent="."]\n${props}\n[node name="Quit" type="Button" parent="."]\n`);

  it("reports a path that names no node", () => {
    const out = findings({ "main.tscn": menu('focus_neighbor_bottom = NodePath("../Options")\nfocus_next = NodePath("Quit")\n') }, rule);
    expect(out).toHaveLength(2);
    expect(out[0]).toContain('Node "Start": focus_neighbor_bottom = NodePath("../Options") names no node of this scene');
    expect(out[1]).toContain('focus_next = NodePath("Quit")');
  });

  it("stays quiet for a path that resolves, an empty path, a unique name and a path into an instance", () => {
    expect(findings({ "main.tscn": menu('focus_neighbor_bottom = NodePath("../Quit")\nfocus_neighbor_top = NodePath("")\nfocus_previous = NodePath("%Anything")\nfocus_neighbor_left = NodePath(".")\n') }, rule)).toEqual([]);
    const withInstance = scene(
      '[node name="Menu" type="VBoxContainer"]\n\n[node name="Start" type="Button" parent="."]\nfocus_neighbor_bottom = NodePath("../Row/Ok")\nfocus_neighbor_top = NodePath("../Row/Unknown/Deep")\n\n[node name="Row" parent="." instance=ExtResource("1")]\n',
      '[ext_resource type="PackedScene" path="res://row.tscn" id="1"]\n\n',
    );
    const row = scene('[node name="Row" type="HBoxContainer"]\n\n[node name="Ok" type="Button" parent="."]\n\n[node name="Unknown" parent="." instance=ExtResource("1")]\n', '[ext_resource type="PackedScene" path="res://missing_is_fine.tscn" id="1"]\n\n');
    expect(findings({ "main.tscn": withInstance, "row.tscn": row, "missing_is_fine.tscn": scene('[node name="X" type="Control"]\n\n[node name="Deep" type="Button" parent="."]\n') }, rule)).toEqual([]);
  });
});

describe("structure/ui-small-touch-target", () => {
  const rule = "structure/ui-small-touch-target";
  const hud = scene(
    '[node name="Hud" type="Control"]\n\n[node name="Row" type="HBoxContainer" parent="."]\n\n[node name="Small" type="Button" parent="Row"]\ncustom_minimum_size = Vector2(32, 32)\n\n[node name="Big" type="Button" parent="Row"]\ncustom_minimum_size = Vector2(64, 48)\n\n[node name="Grow" type="Button" parent="Row"]\ncustom_minimum_size = Vector2(20, 20)\nsize_flags_horizontal = 3\n\n[node name="WidthOnly" type="Button" parent="Row"]\ncustom_minimum_size = Vector2(30, 0)\n\n[node name="Fixed" type="TextureButton" parent="."]\noffset_left = 10.0\noffset_top = 10.0\noffset_right = 34.0\noffset_bottom = 60.0\n\n[node name="Anchored" type="Button" parent="."]\nanchors_preset = 10\nanchor_right = 1.0\noffset_bottom = 30.0\n\n[node name="Tiny" type="Label" parent="."]\noffset_right = 10.0\noffset_bottom = 10.0\n',
  );

  it("reports small fixed buttons only on a mobile project", () => {
    expect(findings({ "main.tscn": hud }, rule)).toEqual([]);
    const out = findings({ "main.tscn": hud, "export_presets.cfg": ANDROID }, rule);
    expect(out).toHaveLength(2);
    expect(out[0]).toContain('Node "Row/Small" (Button) is 32 x 32 pixels by custom_minimum_size');
    expect(out[0]).toContain('export preset "Android"');
    expect(out[1]).toContain('Node "Fixed" (TextureButton) is 24 x 50 pixels by its offsets');
    const handheld = findings({ "main.tscn": hud, "project.godot": `${PROJECT}\n[display]\nwindow/handheld/orientation=1\n` }, rule);
    expect(handheld).toHaveLength(2);
    expect(handheld[0]).toContain("display/window/handheld/orientation is set");
  });

  it("stays quiet with only a desktop preset", () => {
    expect(findings({ "main.tscn": hud, "export_presets.cfg": ANDROID.replaceAll("Android", "Windows Desktop") }, rule)).toEqual([]);
  });
});

describe("structure/ui-no-initial-focus", () => {
  const rule = "structure/ui-no-initial-focus";
  const menu = (root = "") =>
    scene(`[node name="Menu" type="Control"]\n${root}\n[node name="Box" type="VBoxContainer" parent="."]\n\n[node name="Start" type="Button" parent="Box"]\n\n[node name="Quit" type="Button" parent="Box"]\n`, root ? '[ext_resource type="Script" path="res://menu.gd" id="1"]\n\n' : "");
  const pad = { "project.godot": PROJECT + JOYPAD };

  it("reports a screen with buttons and no grab_focus() when the project binds a joypad", () => {
    const out = findings({ ...pad, "main.tscn": menu() }, rule);
    expect(out).toHaveLength(1);
    expect(out[0]).toContain('Scene "Menu" has 2 focusable buttons');
    expect(out[0]).toContain('Call grab_focus() on "Box/Start"');
    expect(findings({ ...pad, "main.tscn": menu('script = ExtResource("1")\n'), "menu.gd": "extends Control\n\nfunc _ready() -> void:\n\tprint(1)\n" }, rule)).toHaveLength(1);
  });

  it("stays quiet without joypad bindings, with grab_focus(), with one button, and for a scene that is instanced", () => {
    expect(findings({ "main.tscn": menu() }, rule)).toEqual([]);
    expect(findings({ ...pad, "main.tscn": menu('script = ExtResource("1")\n'), "menu.gd": "extends Control\n\nfunc _ready() -> void:\n\t$Box/Start.grab_focus()\n" }, rule)).toEqual([]);
    expect(findings({ ...pad, "main.tscn": scene('[node name="Menu" type="Control"]\n\n[node name="Start" type="Button" parent="."]\n\n[node name="NoFocus" type="Button" parent="."]\nfocus_mode = 0\n') }, rule)).toEqual([]);
    const level = scene('[node name="Level" type="Node2D"]\n\n[node name="Hud" parent="." instance=ExtResource("1")]\n', '[ext_resource type="PackedScene" path="res://hud.tscn" id="1"]\n\n');
    expect(findings({ ...pad, "main.tscn": level, "hud.tscn": menu() }, rule)).toEqual([]);
    // A 2D scene with buttons is not a menu screen, and an autoload that moves focus handles every screen.
    expect(findings({ ...pad, "main.tscn": scene('[node name="World" type="Node2D"]\n\n[node name="A" type="Button" parent="."]\n\n[node name="B" type="Button" parent="."]\n') }, rule)).toEqual([]);
    expect(findings({ "project.godot": `${PROJECT}\n[autoload]\nFocus="*res://focus.gd"\n${JOYPAD}`, "focus.gd": "extends Node\n\nfunc take(c: Control) -> void:\n\tc.grab_focus()\n", "main.tscn": menu() }, rule)).toEqual([]);
  });
});

describe("structure/ui-low-contrast", () => {
  const rule = "structure/ui-low-contrast";
  const card = (bg: string, label: string, extra = "") =>
    scene(`[node name="Card" type="Control"]\n\n[node name="Bg" type="ColorRect" parent="."]\n${FULL}color = ${bg}\n\n${extra}[node name="Title" type="Label" parent="."]\ntext = "Hi"\n${label}`);

  it("computes WCAG luminance and contrast from sRGB", () => {
    expect(relativeLuminance([1, 1, 1])).toBeCloseTo(1, 6);
    expect(relativeLuminance([0, 0, 0])).toBe(0);
    expect(relativeLuminance([0.5, 0.5, 0.5])).toBeCloseTo(0.21404, 4);
    expect(contrastRatio([0, 0, 0], [1, 1, 1])).toBeCloseTo(21, 6);
    // #777777 on white is 4.48:1, the classic just-below-AA grey.
    expect(contrastRatio([119 / 255, 119 / 255, 119 / 255], [1, 1, 1])).toBeCloseTo(4.48, 2);
    expect(contrastRatio([1, 0, 0], [1, 1, 1])).toBeCloseTo(4.0, 1);
  });

  it("reports text too close to the flat colour behind it, with the ratio", () => {
    const out = findings({ "main.tscn": card("Color(1, 1, 1, 1)", "theme_override_colors/font_color = Color(0.8, 0.8, 0.8, 1)\n") }, rule);
    expect(out).toHaveLength(1);
    expect(out[0]).toContain('Node "Title": font_color on the ColorRect "Bg" behind it has a contrast ratio of 1.61:1');
    const panel = scene(
      '[node name="Box" type="PanelContainer"]\ntheme_override_styles/panel = SubResource("1")\n\n[node name="Title" type="Label" parent="."]\ntheme_override_colors/font_color = Color(0.2, 0.2, 0.2, 1)\n',
      '[sub_resource type="StyleBoxFlat" id="1"]\nbg_color = Color(0.1, 0.1, 0.1, 1)\n\n',
    );
    expect(findings({ "main.tscn": panel }, rule)[0]).toContain('on the PanelContainer "Box" behind it');
  });

  it("stays quiet for readable text, translucent colours, a themed or tinted node, an outline and an unknown backdrop", () => {
    const quiet = (bg: string, label: string, extra = "") => expect(findings({ "main.tscn": card(bg, label, extra) }, rule), label + extra).toEqual([]);
    quiet("Color(1, 1, 1, 1)", "theme_override_colors/font_color = Color(0, 0, 0, 1)\n");
    quiet("Color(1, 1, 1, 1)", "theme_override_colors/font_color = Color(0.8, 0.8, 0.8, 0.5)\n");
    quiet("Color(1, 1, 1, 0.9)", "theme_override_colors/font_color = Color(0.8, 0.8, 0.8, 1)\n");
    quiet("Color(1, 1, 1, 1)", "");
    quiet("Color(1, 1, 1, 1)", "modulate = Color(0, 0, 0, 1)\ntheme_override_colors/font_color = Color(0.8, 0.8, 0.8, 1)\n");
    quiet("Color(1, 1, 1, 1)", "theme_override_colors/font_color = Color(0.8, 0.8, 0.8, 1)\ntheme_override_constants/outline_size = 4\n");
    quiet("Color(1, 1, 1, 1)", "theme_override_colors/font_color = Color(0.8, 0.8, 0.8, 1)\n", `[node name="Photo" type="TextureRect" parent="."]\n${FULL}\n`);
    // A Button draws its own background unless it is flat.
    const button = scene(`[node name="Card" type="Control"]\n\n[node name="Bg" type="ColorRect" parent="."]\n${FULL}color = Color(1, 1, 1, 1)\n\n[node name="Go" type="Button" parent="."]\ntheme_override_colors/font_color = Color(0.9, 0.9, 0.9, 1)\n`);
    expect(findings({ "main.tscn": button }, rule)).toEqual([]);
    expect(findings({ "main.tscn": button.replace('parent="."]\ntheme', 'parent="."]\nflat = true\ntheme') }, rule)).toHaveLength(1);
  });
});
