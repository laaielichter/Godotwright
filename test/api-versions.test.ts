import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GodotApi } from "../src/api/api.js";
import { formatLookup, formatVersionDiff } from "../src/api/format.js";
import { comesIn, introducedIn } from "../src/api/history.js";
import { apiFor, projectVersionOf } from "../src/api/project-api.js";
import type { ApiClass } from "../src/api/types.js";
import { apiVersions, applyPatch, diffClasses, structure } from "../src/api/versions.js";
import { engineNote, ENGINE_NOTE } from "../src/check/engine-note.js";
import { LANGUAGE_SINCE } from "../src/review/checks/newer.js";
import { formatFinding } from "../src/review/format.js";
import { reviewProject, type ReviewOptions } from "../src/review/review.js";
import { NEWEST_GODOT, TESTED_GODOTS } from "../src/version.js";
import { FIXTURES, makeProject, runCli } from "./helpers.js";

const project = (version?: string) => `[application]\nconfig/name="T"\n${version ? `config/features=PackedStringArray("${version}")\n` : ""}`;

function api(files: Record<string, string>, version?: string, options: ReviewOptions = {}): string[] {
  const root = makeProject({ ".gitignore": ".godot/\n", "project.godot": project(version), ...files });
  return reviewProject(root, options).findings.filter((f) => f.rule.startsWith("api/")).map(formatFinding);
}

describe("a call that first asks whether this Godot has the method", () => {
  const script = (guard: string, name: string) => `extends Node\n\n\nfunc _ready() -> void:\n${guard}\tprint(RenderingServer.call("${name}"))\n`;
  const lines = (source: string, version: string) => {
    const root = makeProject({ "project.godot": `config_version=5\n\n[application]\n\nconfig/features=PackedStringArray("${version}")\n`, "main.gd": source });
    return reviewProject(root).findings.filter((f) => f.message.includes("(named in")).map((f) => f.message);
  };

  it("is how code supports two releases, so it is no finding; without the question, or with a name no release has, it is", () => {
    const guard = (name: string) => `\tif not RenderingServer.has_method("${name}"):\n\t\treturn\n`;
    const name = "get_current_rendering_method";
    expect(lines(script(guard(name), name), "4.3")).toEqual([]);
    expect(lines(script("", name), "4.3").join()).toContain("New in Godot 4.4");
    expect(lines(script("", name), "4.4")).toEqual([]);
    expect(lines(script(guard(`${name}s`), `${name}s`), "4.3")).toHaveLength(1);
  });
});

describe("the class reference of every Godot 4 release", () => {
  it("holds 4.0 to the newest, each made against the bundled newest", () => {
    expect(GodotApi.releases()).toEqual(["4.8", "4.7", "4.6", "4.5", "4.4", "4.3", "4.2", "4.1", "4.0"]);
    expect(GodotApi.load().minor).toBe(NEWEST_GODOT);
    expect(apiVersions().newest).toBe(GodotApi.load().version);
    for (const release of TESTED_GODOTS) expect(GodotApi.releases()).toContain(release);
    // The number of class files at each release tag.
    expect(GodotApi.releases().map((r) => GodotApi.load(r).classes.size)).toEqual([1112, 1078, 1065, 1013, 994, 962, 918, 885, 871]);
  });

  it("has whole inheritance chains in every release", () => {
    for (const release of GodotApi.releases()) {
      const a = GodotApi.load(release);
      for (const cls of a.classes.values()) if (cls.inherits) expect(a.classes.has(cls.inherits), `${release}: ${cls.name} < ${cls.inherits}`).toBe(true);
    }
  });

  it("gives a project its own release, and the newest when that is not known", () => {
    expect(GodotApi.forProject("4.5").version).toBe("4.5.2-stable");
    expect(GodotApi.forProject("4.7.1").minor).toBe("4.7");
    for (const v of [undefined, "3.6", "4.99", "banana"]) expect(GodotApi.forProject(v).minor, String(v)).toBe("4.8");
    expect(projectVersionOf(makeProject({ "project.godot": project("4.4") }))).toBe("4.4");
    expect(() => apiFor("3.5", ".")).toThrow(/4\.0 to 4\.8/);
  });

  it("leaves the newest reference untouched when an older one is made", () => {
    const before = JSON.stringify(structure(GodotApi.load().getClass("Image")));
    GodotApi.load("4.0");
    expect(JSON.stringify(structure(GodotApi.load().getClass("Image")))).toBe(before);
    expect(GodotApi.load().classes.has("Trail3D")).toBe(true);
    expect(GodotApi.load("4.7").classes.has("Trail3D")).toBe(false);
  });

  it("knows since when a name is there, also when it moved to a parent class", () => {
    expect(introducedIn("Trail3D")).toBe("4.8");
    expect(introducedIn("Node", "get_children")).toBeUndefined();
    expect(introducedIn("Skeleton3D", "set_bone_skin_scale")).toBe("4.8");
    expect(comesIn(GodotApi.load("4.4"), "", "@abstract")).toBe("4.5");
    expect(comesIn(GodotApi.load("4.8"), "Trail3D")).toBeUndefined();
    // `title` is no longer listed on FileDialog itself in 4.8, but it is still there through Window.
    expect(GodotApi.load("4.8").member("FileDialog", "title")).toHaveLength(1);
  });
});

describe("differences between releases", () => {
  const cls = (over: Partial<ApiClass>): ApiClass => ({ name: "A", inherits: "Object", ...over });

  it("puts the older classes back together, with the newest texts", () => {
    const newer: ApiClass[] = [
      cls({ inherits: "Base", methods: [{ name: "f", returns: "void", params: [{ name: "x", type: "int" }, { name: "y", type: "int", default: "0" }], description: "new text" }, { name: "g", returns: "int" }] }),
      { name: "Base", inherits: "Object" },
      { name: "Object" },
    ];
    const older: ApiClass[] = [
      cls({ methods: [{ name: "f", returns: "void", params: [{ name: "x", type: "int" }], description: "old text" }], signals: [{ name: "gone", description: "what it was" }] }),
      { name: "Object" },
      { name: "Lost", inherits: "Object" },
    ];
    const patch = diffClasses(newer, older);
    expect(patch.removeClasses).toEqual(["Base"]);
    const back = applyPatch(newer, patch);
    expect(structure(back)).toEqual(structure(older));
    expect(back[0]!.methods![0]!.description).toBe("new text");
    expect(back[0]!.signals![0]!.description).toBe("what it was");
    expect(newer[0]!.methods).toHaveLength(2);
  });

  it("tells overloads apart and finds no difference in equal classes", () => {
    const ctor = (type: string) => ({ name: "V", returns: "V", params: [{ name: "from", type }] });
    const a = [cls({ constructors: [ctor("int"), ctor("float")] })];
    const b = [cls({ constructors: [ctor("float")] })];
    expect(diffClasses(a, b).classes!["A"]!.constructors).toEqual({ remove: ["V(int)"] });
    expect(applyPatch(a, diffClasses(a, b))).toEqual(b);
    expect(diffClasses(a, structure(a) as ApiClass[])).toEqual({});
  });
});

describe("godot_api by version", () => {
  const show = (release: string, query: string) => formatLookup(GodotApi.load(release), GodotApi.load(release).lookup(query));

  it("says that a name is new in a later release instead of showing it as usable", () => {
    expect(show("4.7", "Trail3D")).toMatch(/^not in Godot 4\.7: Trail3D is new in Godot 4\.8\. Code for 4\.7 cannot use it\. In 4\.8:\n {2}class Trail3D </);
    expect(show("4.4", "@abstract")).toMatch(/^not in Godot 4\.4: @abstract is new in Godot 4\.5/);
    expect(show("4.7", "Trail3DD")).toMatch(/^not found in Godot 4\.7\.2-stable/);
  });

  it("gives the signature of the release, and how a later one changes it", () => {
    expect(show("4.7", "Image.generate_mipmaps")).toContain("Image.generate_mipmaps(renormalize: bool = false) -> Error");
    expect(show("4.7", "Image.generate_mipmaps")).toContain("from Godot 4.8: Image.generate_mipmaps(renormalize: bool = false, preserve_alpha_test_coverage");
    expect(show("4.8", "Image.generate_mipmaps")).not.toContain("from Godot");
    expect(show("4.8", "Trail3D")).toContain("since Godot 4.8");
    expect(show("4.8", "Node.get_children")).not.toContain("since Godot");
    expect(show("4.7", "Node3D")).toContain("docs: https://docs.godotengine.org/en/4.7/");
  });

  it("lists what differs between two releases, or in one class", () => {
    const all = formatVersionDiff("changes:4.7..4.8");
    expect(all.ok).toBe(true);
    expect(all.text).toContain("Godot 4.7.2-stable -> 4.8-stable: 34 classes added, 0 gone");
    const one = formatVersionDiff("changes:4.7..4.8:Skeleton3D").text;
    expect(one).toContain("+ Skeleton3D.get_bone_skin_scale(bone_idx: int) -> Vector3 const");
    expect(one).toContain("~ Skeleton3D.reset_bone_poses() -> void -> Skeleton3D.reset_bone_poses(reset_bone_skin_scale: bool = false) -> void");
    for (const wrong of ["changes:", "changes:4.8..4.7", "changes:4.7..4.9", "changes:4.7..4.8:Nope"]) expect(formatVersionDiff(wrong).ok, wrong).toBe(false);
  });

  it("lists theme items added or changed between two releases", () => {
    const added = formatVersionDiff("changes:4.7..4.8:BaseButton").text;
    expect(added).toContain("members: 6 added, 0 gone, 0 changed");
    expect(added).toContain("+ BaseButton theme constant click_margin: int = 0");
    expect(added).toContain("+ BaseButton theme sound focus_sound: AudioStream");
    const changed = formatVersionDiff("changes:4.1..4.2:Button").text;
    expect(changed).toContain("~ Button theme constant h_separation: int = 2 -> Button theme constant h_separation: int = 4");
    // A theme item still provided by a parent class is not reported as gone or added.
    expect(formatVersionDiff("changes:4.7..4.8:Button").text).toContain("members: 0 added, 0 gone, 0 changed");
    expect(formatVersionDiff("changes:4.7..4.8").text).toContain("members: 395 added, 11 gone, 33 changed");
  });

  it("answers on the command line, with an exit code", async () => {
    const old = await runCli(["api", "Trail3D", "--target", "4.7"]);
    expect(old.exitCode).toBe(1);
    expect(old.output).toContain("new in Godot 4.8");
    expect((await runCli(["api", "Trail3D", "--target", "4.8"])).exitCode).toBe(0);
    expect((await runCli(["api", "changes:4.6..4.7:Node"])).exitCode).toBe(0);
  });
});

describe("the review checks a project against its own release", () => {
  const script = "extends Skeleton3D\n\n\nfunc _ready() -> void:\n\tvar trail := Trail3D.new()\n\tadd_child(trail)\n\treset_bone_pose(1, true)\n\tprint(get_bone_skin_scale(0))\n";

  it("reports what a later release brought, with that release", () => {
    expect(api({ "main.gd": script }, "4.7")).toEqual([
      'res://main.gd:5: error [api/unknown-type] "Trail3D" is not a class, singleton, autoload or variable in Godot 4.7 or this project. New in Godot 4.8: Godot 4.7 does not have it.',
      "res://main.gd:7: error [api/wrong-arguments] reset_bone_pose() takes 1 argument, but 2 are given. Godot 4.8 takes 2; Godot 4.7 does not.",
      'res://main.gd:8: error [api/unknown-function] Function "get_bone_skin_scale()" does not exist in this script (Skeleton3D), its parents or the global scope. New in Godot 4.8: Godot 4.7 does not have it.',
    ]);
  });

  it("finds nothing in the same code on 4.8, without a version, or with 4.8 as the target", () => {
    expect(api({ "main.gd": script }, "4.8")).toEqual([]);
    expect(api({ "main.gd": script })).toEqual([]);
    expect(api({ "main.gd": script }, "4.7", { target: "4.8" })).toEqual([]);
  });

  it("checks a newer project against an older target", () => {
    expect(api({ "main.gd": script }, "4.8", { target: "4.6" })).toHaveLength(3);
  });

  it("lets a script use a name that only a later release takes", () => {
    const own = "extends Skeleton3D\n\n\nfunc get_bone_skin_scale(_bone: int) -> Vector3:\n\treturn Vector3.ONE\n\n\nfunc size_of(bone: int) -> Vector3:\n\treturn get_bone_skin_scale(bone)\n";
    expect(api({ "main.gd": own }, "4.7")).toEqual([]);
  });

  it("calls what works today and breaks later a warning, and an error once that release is the target", () => {
    const old = "extends Node\n\n\nfunc setup(edit: GraphEdit) -> void:\n\tedit.arrange_nodes_button_hidden = true\n";
    const now = api({ "main.gd": old }, "4.1");
    expect(now).toHaveLength(1);
    expect(now[0]).toContain("warning");
    expect(now[0]).toContain("removed after Godot 4.1");
    expect(now[0]).toContain("The project is on Godot 4.1, where this works: change it before you move to 4.8.");
    expect(api({ "main.gd": old }, "4.8")[0]).not.toContain("where this works");
  });

  it("reports nodes, resources and properties in scenes that the release does not have", () => {
    const scene = '[gd_scene format=3]\n\n[sub_resource type="StreamedTexture2D" id="1"]\n\n[node name="Root" type="Node3D"]\n\n[node name="Trail" type="Trail3D" parent="."]\n\n[node name="Mystery" type="FromAnExtension" parent="."]\n';
    const rule = (version: string) => api({ "main.tscn": scene }, version).filter((l) => l.includes("needs-newer-godot"));
    expect(rule("4.7")).toEqual([
      'res://main.tscn:3: error [api/needs-newer-godot] Sub-resource "1" is a StreamedTexture2D, which needs Godot 4.8: Godot 4.7 cannot make it ("Cannot get class \'StreamedTexture2D\'").',
      'res://main.tscn:7: error [api/needs-newer-godot] Node "Trail" is a Trail3D, which needs Godot 4.8: Godot 4.7 cannot make it ("Cannot get class \'Trail3D\'").',
    ].sort());
    expect(rule("4.8")).toEqual([]);
  });
});

describe("GDScript that needs a newer Godot", () => {
  const folder = join(FIXTURES, "language");
  const sources = Object.fromEntries(readdirSync(folder).filter((f) => f.endsWith(".gd")).map((f) => [f, readFileSync(join(folder, f), "utf8")]));
  /** The first release that compiled each script: measured with test/fixtures/language in nine releases. */
  const since: Record<string, string> = {
    "static_var.gd": "4.1", "static_unload.gd": "4.1", "typed_for.gd": "4.2", "raw_string.gd": "4.2", "when_guard.gd": "4.2", "is_not.gd": "4.3", "export_storage.gd": "4.3",
    "export_custom.gd": "4.3", "typed_dict.gd": "4.4", "export_tool_button.gd": "4.4", "warning_ignore_start.gd": "4.4", "abstract_ann.gd": "4.5", "rest_args.gd": "4.5", "lambda.gd": "4.0",
  };

  it("reports each construct in every release before it, and in none after", () => {
    expect(Object.keys(sources).sort()).toEqual(Object.keys(since).sort());
    expect(new Set(LANGUAGE_SINCE.map((l) => l.id)).size).toBe(LANGUAGE_SINCE.length);
    for (const release of GodotApi.releases()) {
      const root = makeProject({ ".gitignore": ".godot/\n", "project.godot": project(release), ...sources });
      const flagged = new Set(reviewProject(root).findings.filter((f) => f.rule === "api/needs-newer-godot").map((f) => f.file.slice("res://".length)));
      const expected = Object.keys(since).filter((f) => Number(since[f]!.slice(2)) > Number(release.slice(2)));
      expect([...flagged].sort(), release).toEqual(expected.sort());
    }
  });

  it("stays quiet on look-alikes", () => {
    const code = [
      "extends Node",
      "",
      "var when: int = 1",
      'var text: String = "static var x, r\\"a\\", x is not y, Dictionary[int, int] @abstract"',
      'var mail: String = "me@export_storage"',
      "var d: Dictionary = {}",
      "",
      "",
      "func f(x: int, over: Array) -> void:",
      "\tif when > 1 and x:",
      '\t\tprint(d["a"], over)  # x is not int, @abstract',
      "\tfor i in range(3):",
      "\t\tprint(i)",
      "\tif not (over is Array):",
      "\t\treturn",
      "",
    ].join("\n");
    expect(api({ "main.gd": code }, "4.0").filter((l) => l.includes("newer") || l.includes("annotation"))).toEqual([]);
  });

  it("names a near annotation for one that never existed", () => {
    expect(api({ "main.gd": "extends Node\n\n@exprt var a := 1\n" }, "4.8")).toEqual(["res://main.gd:3: error [api/unknown-annotation] Annotation @exprt does not exist in Godot 4.8. Did you mean @export?"].map((l) => expect.stringContaining(l.slice(0, 90)) as unknown as string));
  });
});

describe("shaders that need a newer Godot", () => {
  const folder = join(FIXTURES, "shader-versions");
  const sources = Object.fromEntries(readdirSync(folder).map((f) => [f, readFileSync(join(folder, f), "utf8")]));
  /** The first release that compiles each shader: measured in eight releases. */
  const since: Record<string, string> = {
    "a_stencil": "4.5", "b_depth": "4.5", "c_bent": "4.5", "d_exposure": "4.1", "e_lightuv": "4.4", "f_region": "4.5", "g_own": "4.0", "h_blit": "4.7", "i_multi": "4.6",
  };

  it("reports each name in every release before it, and in none after", () => {
    for (const release of GodotApi.releases()) {
      const root = makeProject({ ".gitignore": ".godot/\n", "project.godot": project(release), ...sources });
      const found = reviewProject(root).findings.filter((f) => f.severity === "error" && f.file.endsWith(".gdshader"));
      expect([...new Set(found.map((f) => f.file.slice("res://".length, -".gdshader".length)))].sort(), release).toEqual(
        Object.keys(since).filter((f) => Number(since[f]!.slice(2)) > Number(release.slice(2))).sort(),
      );
      for (const f of found) expect(f, release).toMatchObject({ rule: "api/needs-newer-godot" });
    }
  });

  it("says which release brought it, and leaves a constant of the shader's own alone", () => {
    const lines = (code: string, version: string) => api({ "a.gdshader": code }, version).filter((l) => l.includes("newer"));
    expect(lines("shader_type spatial;\nvoid fragment() { ALBEDO = vec3(EXPOSURE); }\n", "4.0")).toEqual([
      "res://a.gdshader:2: error [api/needs-newer-godot] EXPOSURE in spatial fragment() needs Godot 4.1; the shader does not compile in Godot 4.0.",
    ]);
    expect(lines("shader_type spatial;\nconst float EXPOSURE = 1.0;\nvoid fragment() { ALBEDO = vec3(EXPOSURE); }\n", "4.0")).toEqual([]);
  });
});

describe("the engine that ran", () => {
  it("is a warning when it is not the project's release or not a tested one", () => {
    expect(engineNote("4.8.stable.official.abc", "4.8")).toBeUndefined();
    expect(engineNote("4.7.2.stable.official.abc", undefined)).toBeUndefined();
    const newer = engineNote("4.8.stable.official.abc", "4.7")!;
    expect(newer).toContain("what is new in 4.8 passes here and fails in 4.7");
    const older = engineNote("4.7.2.stable.official.abc", "4.8")!;
    expect(older).toContain("what is new in 4.8 fails here");
    const untested = engineNote("4.9.dev1.official.abc", "4.9")!;
    expect(untested).toContain("tested with Godot 4.7 and 4.8");
    for (const note of [newer, older, untested]) expect(note).toMatch(ENGINE_NOTE);
  });
});
