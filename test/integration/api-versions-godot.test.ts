import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GodotApi } from "../../src/api/api.js";
import { minorOf } from "../../src/api/versions.js";
import { checkProject } from "../../src/check/check.js";
import { godotVersion, runGodot } from "../../src/check/godot.js";
import { compareVersions } from "../../src/api/removed.js";
import { LANGUAGE_SINCE } from "../../src/review/checks/newer.js";
import { reviewProject } from "../../src/review/review.js";
import { newProject, type RenderingMethod } from "../../src/scaffold/project.js";
import { FIXTURES, makeProject, tempFolder } from "../helpers.js";

/** The bundled reference of the release $GODOT is, against what that engine says about itself. */
const GODOT = process.env["GODOT"];

interface Dump {
  classes: { name: string; inherits?: string; methods?: { name: string; arguments?: { default_value?: string }[] }[]; signals?: { name: string }[] }[];
}

describe.skipIf(!GODOT)("the class reference of a release against its engine", () => {
  it("has the engine's classes, parents, methods, argument counts and signals", { timeout: 300_000 }, async () => {
    const minor = minorOf(await godotVersion(GODOT!))!;
    const api = GodotApi.load(minor);
    const dir = mkdtempSync(join(tmpdir(), "gw-dump-"));
    try {
      writeFileSync(join(dir, "project.godot"), "config_version=5\n");
      await runGodot(GODOT!, ["--headless", "--dump-extension-api"], { cwd: dir, timeoutMs: 120_000 });
      const dump = JSON.parse(readFileSync(join(dir, "extension_api.json"), "utf8")) as Dump;
      const wrong: string[] = [];
      let methods = 0;
      for (const c of dump.classes) {
        const cls = api.classes.get(c.name);
        if (!cls) {
          wrong.push(`no class ${c.name}`);
          continue;
        }
        if ((c.inherits || undefined) !== cls.inherits) wrong.push(`${c.name} inherits ${c.inherits}, not ${cls.inherits}`);
        const accessors = new Set(api.ancestors(c.name).flatMap((x) => (x.members ?? []).flatMap((m) => [m.setter, m.getter])));
        for (const m of c.methods ?? []) {
          if (m.name.startsWith("_") || accessors.has(m.name)) continue;
          const own = cls.methods?.find((x) => x.name === m.name);
          const args = m.arguments ?? [];
          methods++;
          if (!own) wrong.push(`no ${c.name}.${m.name}`);
          else if (args.length !== (own.params ?? []).length || args.filter((a) => a.default_value === undefined).length !== (own.params ?? []).filter((p) => p.default === undefined).length) wrong.push(`${c.name}.${m.name} takes other arguments`);
        }
        for (const s of c.signals ?? []) if (!cls.signals?.some((x) => x.name === s.name)) wrong.push(`no signal ${c.name}.${s.name}`);
      }
      expect(wrong).toEqual([]);
      expect(methods).toBeGreaterThan(5000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("agrees with the engine about a class that came in 4.8", { timeout: 300_000 }, async () => {
    const minor = minorOf(await godotVersion(GODOT!))!;
    const root = makeProject({
      ".gitignore": ".godot/\n",
      "project.godot": `config_version=5\n\n[application]\n\nconfig/name="T"\nconfig/features=PackedStringArray("${minor}")\n`,
      "a.gd": "extends Skeleton3D\n\n\nfunc _ready() -> void:\n\tvar trail := Trail3D.new()\n\tadd_child(trail)\n\treset_bone_pose(1, true)\n",
    });
    const engine = (await checkProject(root, { godot: GODOT! })).diagnostics.filter((d) => d.severity === "error" && d.file === "res://a.gd").length > 0;
    expect(reviewProject(root).findings.some((f) => f.severity === "error" && f.file === "res://a.gd")).toBe(engine);
    expect(engine).toBe(compareVersions(minor, "4.8") < 0);
  });

  it("agrees with the engine about newer GDScript", { timeout: 300_000 }, async () => {
    const minor = minorOf(await godotVersion(GODOT!))!;
    const root = makeProject({});
    cpSync(join(FIXTURES, "language"), root, { recursive: true });
    const broken = new Set((await checkProject(root, { godot: GODOT! })).diagnostics.filter((d) => d.severity === "error").map((d) => d.file));
    for (const l of LANGUAGE_SINCE) expect(broken.has(`res://${l.id}.gd`), l.id).toBe(compareVersions(minor, l.since) < 0);
  });

  it("agrees with the engine about shaders with newer names", { timeout: 300_000 }, async () => {
    const minor = minorOf(await godotVersion(GODOT!))!;
    const root = makeProject({ ".gitignore": ".godot/\n", "project.godot": `config_version=5\n\n[application]\n\nconfig/name="S"\nconfig/features=PackedStringArray("${minor}")\n` });
    cpSync(join(FIXTURES, "shader-versions"), root, { recursive: true });
    const shaders = (files: (string | undefined)[]) => [...new Set(files.filter((f) => f?.endsWith(".gdshader")))].sort();
    const engine = await checkProject(root, { godot: GODOT! });
    expect(shaders(reviewProject(root).findings.filter((f) => f.severity === "error").map((f) => f.file))).toEqual(shaders(engine.diagnostics.filter((d) => d.severity === "error").map((d) => d.file)));
  });
});

describe.skipIf(!GODOT)("a new project for the release $GODOT is", () => {
  it("is the project.godot that engine saves itself, for every renderer", { timeout: 300_000 }, async () => {
    const version = await godotVersion(GODOT!);
    for (const renderer of ["forward_plus", "mobile", "gl_compatibility"] as RenderingMethod[]) {
      const { project } = newProject(join(tempFolder("gw-new-"), renderer), { name: "G", kind: "3d", renderer, godot: version });
      writeFileSync(join(project, "save.gd"), 'extends SceneTree\n\n\nfunc _init() -> void:\n\tProjectSettings.save_custom("res://saved.godot")\n\tquit()\n');
      await runGodot(GODOT!, ["--headless", "--path", project, "--script", "save.gd"], { cwd: project, timeoutMs: 60_000 });
      expect(readFileSync(join(project, "saved.godot"), "utf8"), renderer).toBe(readFileSync(join(project, "project.godot"), "utf8"));
      const check = await checkProject(project, { godot: GODOT! });
      expect(check.diagnostics).toEqual([]);
    }
  });
});
