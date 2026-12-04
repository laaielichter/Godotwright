import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IGNORE_WARNINGS } from "../src/check/script-warnings.js";
import { literalText, parseCondition, playScript } from "../src/play/play.js";
import { readTranslationCsv, translations, type TranslationCheck, type TranslationEdit, type TranslationList } from "../src/scaffold/translations.js";
import { encodePng } from "../src/screenshot/png.js";
import { takeScreenshot } from "../src/screenshot/screenshot.js";
import { stepPayload } from "../src/session/session.js";
import { commonScript } from "../src/common/scripts.js";
import { sessionScript } from "../src/session/script.js";
import { shaderRunnerSource } from "../src/shaders/runner.js";
import { makeProject, tempFolder } from "./helpers.js";

/**
 * A stand-in for Godot's screenshot run: the import step does nothing, the render step copies a fixed PNG to the OUT the
 * screenshot script names and prints the marker Godotwright waits for.
 */
function shotGodot(): string {
  const dir = tempFolder("gw-shot-godot-");
  const png = join(dir, "shot.png");
  const pixels = new Uint8Array(16 * 16 * 3);
  for (let i = 0; i < pixels.length; i += 3) pixels.set([200, 10, 10], i);
  writeFileSync(png, encodePng(16, 16, pixels, 3));
  const bin = join(dir, "godot");
  writeFileSync(
    bin,
    `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
if (args.includes("--import")) process.exit(0);
const root = args[args.indexOf("--path") + 1];
const script = fs.readFileSync(path.join(root, args[args.indexOf("-s") + 1].replace("res://", "")), "utf8");
fs.appendFileSync(${JSON.stringify(join(dir, "scenes.log"))}, /load\\(("[^"]*")\\) as PackedScene/.exec(script)[1] + "\\n");
fs.copyFileSync(${JSON.stringify(png)}, JSON.parse(/^const OUT := (.+)$/m.exec(script)[1]));
console.log("GODOTWRIGHT_SHOT_DONE 16 16 false opengl3");
`,
  );
  chmodSync(bin, 0o755);
  return bin;
}

describe("a named screenshot baseline of a scene given as a uid", () => {
  afterEach(() => vi.unstubAllEnvs());

  const project = () =>
    makeProject({
      "project.godot": 'config_version=5\n\n[application]\n\nconfig/name="Shot"\nrun/main_scene="res://scenes/other.tscn"\n',
      "scenes/main.tscn": '[gd_scene format=3 uid="uid://bmain123"]\n\n[node name="Main" type="Node2D"]\n',
      "scenes/other.tscn": '[gd_scene format=3 uid="uid://bother45"]\n\n[node name="Other" type="Node2D"]\n',
    });

  it("is unchanged on the second run of the same command", async () => {
    // A screen for the fake Godot: no xvfb-run is needed with a display set.
    vi.stubEnv("DISPLAY", ":99");
    const root = project();
    const godot = shotGodot();
    const first = await takeScreenshot(root, { godot, scene: "uid://bmain123", baseline: "hud", width: 64, height: 64 });
    expect(first.baseline?.status).toBe("saved");
    expect(JSON.parse(readFileSync(join(root, ".godotwright", "baselines", "hud.json"), "utf8"))).toMatchObject({ scene: "res://scenes/main.tscn" });
    // The same command again: the uid is the scene the baseline stored, not "other settings".
    const again = await takeScreenshot(root, { godot, scene: "uid://bmain123", baseline: "hud" });
    expect(again.baseline?.status).toBe("unchanged");
    expect(again.scene).toBe("res://scenes/main.tscn");
    // The res:// path and a bare path name the same scene.
    expect((await takeScreenshot(root, { godot, scene: "res://scenes/main.tscn", baseline: "hud" })).baseline?.status).toBe("unchanged");
    expect((await takeScreenshot(root, { godot, scene: "scenes/main.tscn", baseline: "hud" })).baseline?.status).toBe("unchanged");
    expect(readFileSync(join(godot, "..", "scenes.log"), "utf8").trim().split("\n")).toEqual(Array(4).fill('"res://scenes/main.tscn"'));
  });

  it("still refuses another scene's uid, and names a uid no file has, before Godot starts", async () => {
    const root = project();
    const dir = join(root, ".godotwright", "baselines");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "hud.json"), JSON.stringify({ scene: "res://scenes/main.tscn", width: 64, height: 64, frames: 10 }));
    writeFileSync(join(dir, "hud.png"), "x");
    await expect(takeScreenshot(root, { godot: "/nope", scene: "uid://bother45", baseline: "hud" })).rejects.toThrow(
      "baseline hud was taken with other settings: scene uid://bother45 (baseline: res://scenes/main.tscn)",
    );
    await expect(takeScreenshot(root, { godot: "/nope", scene: "uid://nothing0here", baseline: "hud" })).rejects.toThrow("uid://nothing0here: no file in the project has this uid");
    // The uid of the baseline's own scene passes the settings check and gets as far as starting Godot.
    await expect(takeScreenshot(root, { godot: "/nope", scene: "uid://bmain123", baseline: "hud" })).rejects.toThrow(/Godot binary not found|no screen to render on/);
  });
});

describe("the GPU shader pass in a project that turns GDScript warnings into errors", () => {
  it("switches every warning off, like the other runner scripts", () => {
    for (const options of [
      { files: ["res://a.gdshader"], exclude: [], render: true, fog: false, frames: 2 },
      { files: ["res://fog.gdshader"], exclude: ["res://addons"], render: false, fog: true, frames: 1 },
    ]) {
      const lines = shaderRunnerSource(options).split("\n");
      expect(lines[0]).toBe("extends SceneTree");
      expect(lines.slice(1, 4)).toContain(IGNORE_WARNINGS);
      // Its casts of a Variant (value as Shader) and the Variant it passes to Object.get() warn as unsafe_cast and
      // unsafe_call_argument; Godot 4.7 makes such a warning a parse error when the project sets it to Error.
      for (const w of ["unsafe_cast", "unsafe_call_argument", "unsafe_method_access", "unsafe_property_access", "untyped_declaration", "inferred_declaration"])
        expect(lines.find((l) => l.startsWith("@warning_ignore_start("))).toContain(`"${w}"`);
      // The two warnings only newer Godot versions know warn about awaits, and the runner has none.
      expect(lines.join("\n")).not.toMatch(/\bawait\b/);
    }
    // The settings are still filled in after the line.
    const source = shaderRunnerSource({ files: ["res://a.gdshader"], exclude: [], render: true, fog: false, frames: 3 });
    expect(source).toContain('const FILES: Array[String] = ["res://a.gdshader"]');
    expect(source).toContain("const FRAMES: int = 3");
  });
});

describe("translation CSV columns without text", () => {
  const PROJECT = 'config_version=5\n\n[application]\n\nconfig/name="T"\n';

  it("reads which locales get a .translation as Godot 4.7's importer does", () => {
    const table = readTranslationCsv("keys,en,fr,pt-BR\nHELLO,Hello,,Ola\nBYE,Bye,,Tchau\n");
    expect(table.locales).toEqual(["en", "fr", "pt_BR"]);
    expect(table.translated).toEqual(["en", "pt_BR"]);
    // Text only in a ?pluralrule row, or in a row without a key, is no message.
    expect(readTranslationCsv("keys,en,fr\n?pluralrule,,nplurals=2; plural=(n > 1);\n,,stray\nA,a,\n").translated).toEqual(["en"]);
    // A row without a key after one with a ?plural form holds another plural form of that message: it counts.
    const plural = readTranslationCsv("keys,?plural,en,fr\nAPPLE,APPLES,apple,\n,,apples,pommes\nNEXT,,next,\n");
    expect(plural.translated).toEqual(["en", "fr"]);
    expect(plural.rows.map((r) => r.key)).toEqual(["APPLE", "NEXT"]);
    // The plural rows end at the next key, and a keyless row after that is skipped again.
    expect(readTranslationCsv("keys,?plural,en,fr\nAPPLE,APPLES,apple,\nNEXT,,next,\n,,,pommes\n").translated).toEqual(["en"]);
    // A cell of spaces is text to the importer (it skips only an empty one), and two columns of one locale count together.
    expect(readTranslationCsv("keys,en,fr,fr_FR,fr\nA,a, ,,\n").translated).toEqual(["en", "fr"]);
    expect(readTranslationCsv("keys,en,fr,de,fr\nA,a,,,x\n").translated).toEqual(["en", "fr"]);
  });

  it("add registers only the locales Godot makes a .translation for, and says why one is left out", () => {
    const root = makeProject({ "project.godot": PROJECT, "text.csv": "keys,en,fr,pt-BR\nHELLO,Hello,,Ola\nBYE,Bye,,Tchau\n" });
    const add = translations(root, "add", { file: "res://text.csv" }, { write: true }) as TranslationEdit;
    expect(add.entries).toEqual(["res://text.en.translation", "res://text.pt_BR.translation"]);
    expect(readFileSync(join(root, "project.godot"), "utf8")).toContain('locale/translations=PackedStringArray("res://text.en.translation", "res://text.pt_BR.translation")');
    expect(add.notes.join("\n")).toContain("res://text.csv: fr has no text yet, and Godot makes no .translation for an empty locale column, so translations add registers it only once it has text");
    expect(() => translations(root, "add", { file: "res://text.csv" })).toThrow(/already registered .*; res:\/\/text\.csv: fr has no text yet/);
    expect(() => translations(root, "add", { file: "res://text.fr.translation" })).toThrow("res://text.fr.translation does not exist, and Godot makes none from res://text.csv: its fr column has no text yet");
    // Nothing left to add, and check does not call fr unregistered.
    expect((translations(root, "list") as TranslationList).unregistered).toEqual([]);
    const check = translations(root, "check", { file: "res://text.csv" }) as TranslationCheck;
    expect(check.locales).toEqual(["en", "fr", "pt_BR"]);
    expect(check.empty).toEqual({ fr: ["HELLO", "BYE"] });
    expect(check.notes.join("\n")).not.toMatch(/not registered/);
    expect(check.notes.join("\n")).toContain("fr has no text yet: Godot makes no .translation for an empty locale column");

    // Once the column has text, add registers it.
    writeFileSync(join(root, "text.csv"), "keys,en,fr,pt-BR\nHELLO,Hello,Bonjour,Ola\nBYE,Bye,,Tchau\n");
    expect((translations(root, "list") as TranslationList).unregistered).toEqual([{ file: "res://text.csv", kind: "csv", locales: ["en", "fr", "pt_BR"], adds: ["res://text.fr.translation"] }]);
    expect((translations(root, "add", { file: "res://text.csv" }) as TranslationEdit).entries).toEqual(["res://text.fr.translation"]);
  });

  it("refuses a CSV without any text, and list and check name a registered file Godot will not make", () => {
    const empty = makeProject({ "project.godot": PROJECT, "text.csv": "keys,en,fr\nHELLO,,\n" });
    expect(() => translations(empty, "add", { file: "res://text.csv" })).toThrow("res://text.csv has no text yet (locales en, fr): Godot makes no .translation for an empty locale column; add it once it has text");

    const root = makeProject({
      "project.godot": `${PROJECT}\n[internationalization]\n\nlocale/translations=PackedStringArray("res://text.en.translation", "res://text.fr.translation")\n`,
      "text.csv": "keys,en,fr,de\nHELLO,Hello,,\n",
    });
    const list = translations(root, "list") as TranslationList;
    expect(list.registered).toEqual([
      { file: "res://text.en.translation", exists: false, source: "res://text.csv" },
      { file: "res://text.fr.translation", exists: false },
    ]);
    expect(list.notes.join("\n")).toContain("the game fails to load this registered file at every start: res://text.fr.translation (the fr column of res://text.csv)");
    expect(list.notes.join("\n")).not.toMatch(/no CSV would make/);
    // de has no text either: nothing to add for it.
    expect(list.unregistered).toEqual([]);
    const check = translations(root, "check", { file: "res://text.csv" }) as TranslationCheck;
    expect(check.notes.join("\n")).toContain("fr, de have no text yet: Godot makes no .translation for an empty locale column, and the game fails to load the registered res://text.fr.translation at every start");
    expect(check.notes.join("\n")).not.toMatch(/not registered/);
  });
});

describe("an until condition on a String with a quote or a backslash", () => {
  // As var_to_str() prints such Strings (c_escape_multiline): say "hi" is "say \"hi\"", C:\Games is "C:\\Games".
  const QUOTED = String.raw`L.text == "say \"hi\""`;
  const SLASHED = String.raw`L.text == "C:\\Games"`;

  it("also names the text written as Godot prints it, with its escapes read", () => {
    expect(literalText(String.raw`"say \"hi\""`)).toBe('say "hi"');
    expect(literalText(String.raw`"C:\\Games"`)).toBe(String.raw`C:\Games`);
    expect(literalText('&"Hero"')).toBe("Hero");
    expect(literalText(String.raw`&"tab\there"`)).toBe("tab\there");
    // Nothing more to name: plain values, quotes that only come off, and escapes Godot never writes.
    for (const v of ['"Game Over"', "Game Over", "3", '"say "hi""', String.raw`"C:\Games"`, String.raw`"a\"`]) expect([v, literalText(v)]).toEqual([v, undefined]);
    expect(parseCondition(QUOTED)).toEqual({ node: "L", prop: "text", op: "==", value: String.raw`say \"hi\"`, literal: 'say "hi"' });
    expect(parseCondition(SLASHED)).toEqual({ node: "L", prop: "text", op: "==", value: String.raw`C:\\Games`, literal: String.raw`C:\Games` });
    expect(parseCondition('L.text != "Ready"')).toEqual({ node: "L", prop: "text", op: "!=", value: "Ready" });
  });

  it("hands that text to the play script and the session step, which compare it with the String's own text", () => {
    const script = playScript("res://main.tscn", [], [], 60, 10, { until: QUOTED });
    expect(script).toContain(String.raw`var UNTIL: Array = ["L", "text", "==", "say \\\"hi\\\"", "say \"hi\""]`);
    expect(playScript("res://main.tscn", [], [], 60, 10, { until: SLASHED })).toContain(String.raw`var UNTIL: Array = ["L", "text", "==", "C:\\\\Games", "C:\\Games"]`);
    expect(playScript("res://main.tscn", [], [], 60, 10, { until: 'L.text == "Game Over"' })).toContain('var UNTIL: Array = ["L", "text", "==", "Game Over"]');
    expect(script).toContain("\tvar literal := expected\n\tif UNTIL.size() > 4:\n\t\tliteral = UNTIL[4]\n");
    expect(script).toContain('\t\t"==": return actual == expected or printed == expected or actual == literal\n');
    expect(script).toContain('\t\t"!=": return actual != expected and printed != expected and actual != literal\n');

    expect(stepPayload({ frames: 10, until: QUOTED }).until).toEqual(["L", "text", "==", String.raw`say \"hi\"`, 'say "hi"']);
    expect(stepPayload({ frames: 10, until: "Hero.is_on_floor() == true" }).until).toEqual(["Hero", "is_on_floor()", "==", "true"]);
    // The session's until is decided by the ops it shares with the live link.
    const session = commonScript("game_ops.gd");
    expect(session).toContain("\tvar literal := expected\n\tif c.size() > 4:\n\t\tliteral = c[4]\n");
    expect(session).toContain('\t\t"==": return actual == expected or printed == expected or actual == literal\n');
    expect(session).toContain('\t\t"!=": return actual != expected and printed != expected and actual != literal\n');
  });

  it("holds as the GDScript _holds() decides it, for every way of writing the text", () => {
    // _holds() in TypeScript, line for line, over what Godot gives it: the String's text and var_to_str() of it.
    const holds = (condition: string, text: string, op: "==" | "!=" = "=="): boolean => {
      const c = parseCondition(condition.replace(" == ", ` ${op} `));
      const printed = `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
      const literal = c.literal ?? c.value;
      const equal = text === c.value || printed === c.value || text === literal;
      return op === "==" ? equal : !equal;
    };
    for (const written of [QUOTED, 'L.text == say "hi"', 'L.text == "say "hi""']) expect([written, holds(written, 'say "hi"')]).toEqual([written, true]);
    for (const written of [SLASHED, String.raw`L.text == C:\Games`, String.raw`L.text == "C:\Games"`]) expect([written, holds(written, String.raw`C:\Games`)]).toEqual([written, true]);
    expect(holds(QUOTED, "say hi")).toBe(false);
    expect(holds(QUOTED, 'say "hi"', "!=")).toBe(false);
    expect(holds(SLASHED, "C:/Games", "!=")).toBe(true);
  });
});
