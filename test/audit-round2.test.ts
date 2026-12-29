import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { readJournal } from "../src/journal/journal.js";
import { capAnswer, capText } from "../src/mcp/cap.js";
import { createServer } from "../src/mcp/server.js";
import { mergeText } from "../src/merge/merge.js";
import { leavesProject } from "../src/project/files.js";
import { renameInProject } from "../src/rename/rename.js";
import { scriptParseProblem } from "../src/review/checks/unparsed.js";
import { reviewMemoryFile } from "../src/review/delta.js";
import { reviewProject, reviewProjectAsync } from "../src/review/review.js";
import { formatProjectMap } from "../src/scan/format.js";
import { scanProject } from "../src/scan/scan.js";
import { findUsages } from "../src/usages/usages.js";
import { CAN_SYMLINK, makeProject, runCli, tempFolder } from "./helpers.js";

/**
 * The second round of audit fixes: slow reviews of long lines, a server that answers while it reviews, answers with a
 * size limit, writes that stay in the project, rename collisions, CRLF merges, scripts that do not parse, and
 * read-only commands that write nothing into the project. (Writes that fail midway: journal-rollback.test.ts.)
 */

const PROJECT = '[application]\nconfig/name="T"\nconfig/features=PackedStringArray("4.7")\n';
type Result = { content: { type: string; text: string }[]; isError?: boolean; _meta?: Record<string, unknown> };

async function connect(root: string, options: { readOnly?: boolean } = {}) {
  const server = createServer({ tier: "premium", root, godot: "/no/such/godot", ...options });
  const client = new Client({ name: "audit-test", version: "1.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => (await client.callTool({ name, arguments: args })) as Result;
  return { client, call };
}

/** Every file under a folder with its bytes, for "nothing changed" checks. */
function snapshot(dir: string, out = new Map<string, string>(), at = ""): Map<string, string> {
  for (const e of readdirSync(join(dir, at), { withFileTypes: true })) {
    const rel = at ? `${at}/${e.name}` : e.name;
    if (e.isDirectory()) snapshot(dir, out, rel);
    else if (e.isFile()) out.set(rel, readFileSync(join(dir, rel)).toString("base64"));
  }
  return out;
}

describe("the review is linear on long lines", () => {
  const SIZE = 200_000;
  const units = [" ", '"', "(", "[", "%", "var a=", "a.b.", "$A/", "#", "a,", "a: ", " elif x", '"a" '];
  const wraps: Record<string, (s: string) => string> = {
    top: (s) => `extends Node\n${s}\n`,
    value: (s) => `extends Node\nvar x = ${s}\n`,
    body: (s) => `extends Node\nfunc f():\n\tvar x = ${s}\n\treturn x\n`,
    call: (s) => `extends Node\nfunc f():\n\tprint(${s})\n`,
    string: (s) => `extends Node\nfunc f():\n\tprint("${s}")\n`,
    comment: (s) => `class_name K\nextends Node\n## ${s}\nfunc f():\n\tpass # ${s}\n`,
  };
  // The first review loads the class reference; it is not part of what is measured.
  reviewProject(makeProject({ "project.godot": PROJECT, "a.gd": "extends Node\n" }));

  for (const unit of units) {
    it(`reviews 200 KB of ${JSON.stringify(unit)} on one line in under 2 s, wherever it stands`, { timeout: 60_000 }, () => {
      for (const [name, wrap] of Object.entries(wraps)) {
        const root = makeProject({ "project.godot": PROJECT, "a.gd": wrap(unit.repeat(Math.ceil(SIZE / unit.length))) });
        // The best of three: a busy machine can hold up one run, a review that is not linear is slow in each.
        let best = Infinity;
        for (let i = 0; i < 3 && best >= 2000; i++) {
          const start = performance.now();
          reviewProject(root);
          best = Math.min(best, performance.now() - start);
        }
        expect(best, `${JSON.stringify(unit)} as ${name}`).toBeLessThan(2000);
      }
    });
  }

  it("still knows global names and inferred member types after the lookups are kept", () => {
    const root = makeProject({
      "project.godot": PROJECT,
      "a.gd": "extends Node\nvar speed := 2.0\nfunc f() -> float:\n\treturn lerp(speed, PI, 0.5) + speed.nope()\n",
    });
    const rules = reviewProject(root).findings.map((f) => `${f.rule}:${f.message}`);
    expect(rules.some((r) => r.startsWith("api/unknown-member") && r.includes("nope"))).toBe(true);
    expect(rules.some((r) => r.includes('"lerp"') || r.includes('"PI"'))).toBe(false);
  });
});

describe("the review in slices (reviewProjectAsync)", () => {
  const files: Record<string, string> = { "project.godot": PROJECT };
  for (let i = 0; i < 40; i++) files[`s${i}.gd`] = `extends Node\nvar hp := ${i}\nfunc f${i}(a: int) -> int:\n\treturn a + hp\n`;

  it("gives the report reviewProject gives, and lets the event loop run meanwhile", async () => {
    const root = makeProject(files);
    let turns = 0;
    const timer = setInterval(() => turns++, 0);
    const report = await reviewProjectAsync(root, {}, { sliceMs: 0 });
    clearInterval(timer);
    expect(report).toEqual(reviewProject(root));
    expect(turns).toBeGreaterThan(5);
  });

  it("stops when the call is cancelled", async () => {
    const root = makeProject(files);
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 0);
    await expect(reviewProjectAsync(root, {}, { signal: stop.signal, sliceMs: 0 })).rejects.toThrow(/cancelled/);
  });
});

describe("answers have a size limit", () => {
  it("cuts at a line, says what is left and pages with offset", () => {
    const text = Array.from({ length: 100 }, (_, i) => `line ${i}`).join("\n");
    expect(capText(text, 10_000)).toBeUndefined();
    const first = capText(text, 200)!;
    expect(first.text.split("\n").every((l) => /^line \d+$/.test(l))).toBe(true);
    expect(first.truncation).toMatchObject({ totalLines: 100, totalChars: text.length, offset: 0 });
    const parts: string[] = [];
    for (let offset: number | undefined = 0; offset !== undefined; ) {
      const part: NonNullable<ReturnType<typeof capText>> = capText(text, 200, offset)!;
      expect(part.text.length).toBeLessThanOrEqual(200);
      parts.push(part.text);
      offset = part.truncation.nextOffset;
    }
    expect(parts.join("\n")).toBe(text);
    // One line longer than the limit is cut inside the line, so paging always moves on.
    expect(capText("x".repeat(500), 100)!.truncation).toMatchObject({ shownLines: 1 });
  });

  it("leaves small answers and answers without text alone, and names how to narrow a tool that does not page", () => {
    const small = { content: [{ type: "text", text: "ok" }] };
    expect(capAnswer("godot_scan", small)).toBe(small);
    const image = { content: [{ type: "image", data: "x".repeat(5000) }] };
    expect(capAnswer("godot_screenshot", image, { limit: 1000 })).toBe(image);
    const big = { content: [{ type: "text", text: "row\n".repeat(1000) }], structuredContent: { ok: true } };
    const cut = capAnswer("godot_review", big, { limit: 1000 }) as Result & { structuredContent: unknown };
    expect(cut.content[0]!.text).toMatch(/\[truncated: lines 1-\d+ of 1001 \(\d+ of 4000 characters\)\. Narrow the call with `files`, `rules`/);
    expect(cut.content[0]!.text).not.toContain("offset");
    expect(cut.structuredContent).toEqual({ ok: true });
    expect(cut._meta!["godotwright/truncated"]).toMatchObject({ truncated: true, totalLines: 1001, totalChars: 4000 });
  });

  it("truncates a full scan of a big project over MCP and gives the rest by offset", { timeout: 60_000 }, async () => {
    const files: Record<string, string> = { "project.godot": PROJECT };
    for (let i = 0; i < 150; i++) files[`s${i}.gd`] = `class_name C${i}\nextends Node\n${Array.from({ length: 12 }, (_, f) => `func f${f}(a: int, b: int) -> int:\n\treturn a + b\n`).join("")}`;
    const root = makeProject(files);
    const whole = formatProjectMap(scanProject(root), "full");
    expect(whole.length).toBeGreaterThan(60_000);
    const { call } = await connect(root);
    const pages: string[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const answer = await call("godot_scan", { detail: "full", ...(offset ? { offset } : {}) });
      const meta = answer._meta!["godotwright/truncated"] as { nextOffset?: number; totalLines: number; totalChars: number };
      const lines = answer.content[0]!.text.split("\n");
      const note = lines.pop()!;
      expect(answer.content[0]!.text.length).toBeLessThan(61_000);
      expect(meta.totalChars).toBe(whole.length);
      if (meta.nextOffset !== undefined) expect(note).toContain(`Call again with \`offset: ${meta.nextOffset}\``);
      else expect(note).toContain("the last part");
      pages.push(lines.join("\n"));
      offset = meta.nextOffset;
    }
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.join("\n")).toBe(whole);
    // A brief scan of the same project fits and is not marked.
    const brief = await call("godot_scan", { detail: "brief" });
    expect(brief._meta?.["godotwright/truncated"]).toBeUndefined();
  });
});

describe.skipIf(!CAN_SYMLINK)("writes stay inside the project, also through symbolic links", () => {
  const SCENE = '[gd_scene format=3]\n\n[node name="Main" type="Node2D"]\n';
  function linked() {
    const top = tempFolder("godotwright-esc-");
    const root = join(top, "proj");
    const outside = join(top, "outside");
    mkdirSync(root);
    mkdirSync(outside);
    writeFileSync(join(root, "project.godot"), PROJECT);
    writeFileSync(join(root, "main.tscn"), SCENE);
    writeFileSync(join(root, "tricky.gd"), "extends Node\nvar shared_hp := 1\n");
    writeFileSync(join(outside, "o.tscn"), SCENE);
    writeFileSync(join(outside, "o.gd"), "extends Node\nfunc f(n: Node) -> void:\n\tprint(n.shared_hp)\n");
    symlinkSync(outside, join(root, "link"), "dir");
    return { top, root, outside };
  }

  it("knows where a path really lands", () => {
    const { root, outside } = linked();
    expect(leavesProject(root, join(root, "main.tscn"))).toBeUndefined();
    expect(leavesProject(root, join(root, "new", "deep", "x.gd"))).toBeUndefined();
    expect(leavesProject(root, join(root, "link", "new", "x.gd"))).toBe(join(outside, "new", "x.gd"));
    symlinkSync(join(root, "gone"), join(root, "dangling"));
    expect(leavesProject(root, join(root, "dangling"))).toBe(join(root, "dangling"));
    // A link that stays inside the project is the project.
    mkdirSync(join(root, "real"));
    symlinkSync(join(root, "real"), join(root, "alias"), "dir");
    expect(leavesProject(root, join(root, "alias", "x.gd"))).toBeUndefined();
  });

  it("refuses every writing tool that would land outside, and changes nothing", async () => {
    const { top, root, outside } = linked();
    const before = snapshot(top);
    const { call } = await connect(root);
    const attempts: [string, Record<string, unknown>][] = [
      ["godot_scene_edit", { scene: "../outside/new1.tscn", op: "create_scene", type: "Node", write: true }],
      ["godot_scene_edit", { scene: "res://../outside/new2.tscn", op: "create_scene", type: "Node", write: true }],
      ["godot_scene_edit", { scene: "res://link/new3.tscn", op: "create_scene", type: "Node", write: true }],
      ["godot_scene_edit", { scene: "res://link/o.tscn", op: "add_node", parent: ".", name: "X", type: "Node", write: true }],
      ["godot_scene_edit", { scene: join(outside, "o.tscn"), op: "add_node", parent: ".", name: "Y", type: "Node", write: true }],
      ["godot_new", { op: "script", file: "res://../outside/n.gd" }],
      ["godot_new", { op: "script", file: "res://link/n2.gd" }],
      ["godot_model_build", { out: "../outside/m.glb", kind: "crate" }],
      ["godot_model_build", { out: "link/m.glb", kind: "crate" }],
      ["godot_rename", { from: "res://tricky.gd", to: "res://link/t.gd", write: true }],
      ["godot_rename", { from: "res://tricky.gd", to: "res://../outside/t.gd", write: true }],
      // A rename whose uses reach into the linked folder: the file in the project is put back too.
      ["godot_rename", { from: "shared_hp", to: "shared_health", write: true }],
      ["godot_docs", { out: "../outside/docs" }],
    ];
    for (const [name, args] of attempts) {
      const answer = await call(name, args);
      expect(answer.isError, `${name} ${JSON.stringify(args)}: ${answer.content[0]?.text}`).toBe(true);
    }
    const after = snapshot(top);
    // Only Godotwright's own notes in the project's .godot/ may be new; no file of the project or outside it changed.
    for (const [file, bytes] of before) expect(after.get(file), file).toBe(bytes);
    expect([...after.keys()].filter((f) => !before.has(f) && !f.startsWith("proj/.godot/"))).toEqual([]);
    expect(readJournal(root).entries).toEqual([]);
    const reason = (await call("godot_scene_edit", { scene: "res://link/new3.tscn", op: "create_scene", type: "Node", write: true })).content[0]!.text;
    expect(reason).toContain("res://link/new3.tscn is a link that leaves the project, or lies behind one");
    expect(reason).toContain("Nothing was changed");
  });

  it("still writes through a link that stays in the project", async () => {
    const { root } = linked();
    mkdirSync(join(root, "real"));
    symlinkSync(join(root, "real"), join(root, "alias"), "dir");
    const { call } = await connect(root);
    const answer = await call("godot_scene_edit", { scene: "res://alias/level.tscn", op: "create_scene", type: "Node2D", write: true });
    expect(answer.isError).toBeFalsy();
    expect(existsSync(join(root, "real", "level.tscn"))).toBe(true);
  });
});

describe("rename refuses a name that is taken, before anything is written", () => {
  const files = {
    "project.godot": `${PROJECT}\n[autoload]\nGame="*res://game.gd"\n`,
    "game.gd": "extends Node\nsignal scored(points: int)\nvar health := 10\nfunc add(points: int) -> void:\n\tscored.emit(points)\n",
    "base.gd": "class_name Base\nextends Node2D\nvar armor := 1\n",
    "player.gd": 'class_name Player\nextends Base\nsignal died\nvar health := 3\n@export var speed := 2.0\n@export_range(0, 10) var power := 1\nfunc hurt(n: int) -> void:\n\thealth -= n\n\tvar data := {"health": 1}\n\tvar typed: Dictionary[String, int] = {}\n\tprint(data.health, typed.health, self.health)\n',
    "plain.gd": "extends RefCounted\nvar health := 1\nfunc local_only() -> void:\n\tvar count := 1\n\tprint(count)\n",
  };
  const refuse = (from: string, to: string): string => {
    const root = makeProject(files);
    const before = snapshot(root);
    let message = "";
    try {
      renameInProject(root, from, to, { write: true });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(snapshot(root), `${from} -> ${to} wrote something`).toEqual(before);
    return message;
  };

  it("another member of the same script, also one with an annotation on its line", () => {
    expect(refuse("health", "speed")).toContain('"speed" is already defined at res://player.gd:5');
    expect(refuse("health", "power")).toContain('"power" is already defined at res://player.gd:6');
    expect(refuse("hurt", "add")).toContain('"add" is already defined at res://game.gd:4');
  });

  it("a member of a parent class, an autoload, a Godot class, a global and a keyword", () => {
    expect(refuse("health", "armor")).toContain('"armor" is already defined at res://base.gd:3');
    expect(refuse("health", "Game")).toContain('"Game" is already defined');
    expect(refuse("health", "Node")).toContain('"Node" is a Godot class');
    expect(refuse("Player", "Node2D")).toContain('"Node2D" is a Godot class');
    expect(refuse("health", "print")).toContain("global function of Godot");
    expect(refuse("health", "PI")).toMatch(/keyword|constant/);
  });

  it("a member of the Godot class the script extends", () => {
    expect(refuse("health", "position")).toContain('"position" is already a property of Node2D, which res://player.gd extends');
    expect(refuse("hurt", "queue_free")).toContain('"queue_free" is already a method of Node, which res://player.gd extends');
    expect(refuse("died", "ready")).toContain('"ready" is already a signal of Node');
  });

  it("a free name is renamed, and the engine check stays out of the way where it does not apply", () => {
    // `position` is nothing in a RefCounted script, a local may shadow, and a virtual method is an override.
    const root = makeProject({ "project.godot": PROJECT, "plain.gd": files["plain.gd"], "node.gd": "extends Node2D\nfunc setup() -> void:\n\tvar count := 2\n\tprint(count)\n" });
    expect(renameInProject(root, "health", "position").edits.map((e) => e.after)).toEqual(["var position := 1"]);
    expect(renameInProject(root, "count", "rotation").edits.length).toBe(4);
    expect(renameInProject(root, "setup", "_ready").edits.map((e) => e.after)).toEqual(["func _ready() -> void:"]);
    expect(renameInProject(root, "local_only", "hurt_all").edits.length).toBe(1);
  });

  it("leaves a dictionary key written with a dot, and lists it to check by hand", () => {
    const root = makeProject(files);
    const plan = renameInProject(root, "health", "hp", { write: true });
    const player = readFileSync(join(root, "player.gd"), "utf8");
    expect(player).toContain("var hp := 3");
    expect(player).toContain("\thp -= n");
    expect(player).toContain('var data := {"health": 1}');
    expect(player).toContain("print(data.health, typed.health, self.hp)");
    expect(plan.skipped.some((u) => u.file === "res://player.gd" && u.line === 11)).toBe(true);
  });

  it("usages sees a declaration behind an annotation as the definition", () => {
    const root = makeProject(files);
    const kinds = (name: string) => findUsages(root, name).usages.map((u) => `${u.file}:${u.line} ${u.kind}`);
    expect(kinds("speed")).toEqual(["res://player.gd:5 definition"]);
    expect(kinds("power")).toEqual(["res://player.gd:6 definition"]);
  });
});

describe("the scene merge keeps the file's line endings", () => {
  const base = '[gd_scene format=3 uid="uid://b1"]\n\n[node name="Main" type="Node2D"]\n\n[node name="A" type="Area2D" parent="."]\n\n[node name="B" type="Node2D" parent="."]\n';
  const ours = base.replace('[node name="B" type="Node2D" parent="."]\n', '[node name="B" type="Node2D" parent="."]\nvisible = false\n');
  const theirs = base.replace('[node name="A" type="Area2D" parent="."]\n', '[node name="A" type="Area2D" parent="."]\nmonitoring = false\n');
  const crlf = (s: string) => s.replace(/\n/g, "\r\n");
  const merged = mergeText(base, ours, theirs, "scene");

  it("merges the same whatever the line endings of the three are", () => {
    expect(merged.conflicts).toEqual([]);
    expect(merged.text).toContain("monitoring = false\n");
    expect(merged.text).toContain("visible = false\n");
    expect(merged.text).not.toContain("\r");
    for (const [b, o, t] of [
      [crlf(base), crlf(ours), crlf(theirs)],
      [base, crlf(ours), theirs],
      [crlf(base), crlf(ours), theirs],
      [base, crlf(ours), crlf(theirs)],
    ] as const) {
      const out = mergeText(b, o, t, "scene");
      expect(out.conflicts).toEqual([]);
      expect(out.text).toBe(crlf(merged.text));
    }
    // Ours has \n: the result has \n, whatever the others have.
    expect(mergeText(crlf(base), ours, crlf(theirs), "scene").text).toBe(merged.text);
  });

  it("keeps ours byte for byte when only line endings differ, and gives a file taken from theirs our line endings", () => {
    expect(mergeText(base, crlf(ours), ours, "scene")).toMatchObject({ trivial: "same", text: crlf(ours) });
    expect(mergeText(crlf(base), crlf(ours), base, "scene")).toMatchObject({ trivial: "ours", text: crlf(ours) });
    expect(mergeText(base, crlf(base), theirs, "scene")).toMatchObject({ trivial: "theirs", text: crlf(theirs) });
    expect(mergeText(crlf(base), base, crlf(theirs), "scene")).toMatchObject({ trivial: "theirs", text: theirs });
  });

  it("works as a merge driver on CRLF files", async () => {
    const dir = tempFolder("godotwright-crlf-");
    writeFileSync(join(dir, "base.tscn"), crlf(base));
    writeFileSync(join(dir, "ours.tscn"), crlf(ours));
    writeFileSync(join(dir, "theirs.tscn"), theirs);
    const run = await runCli(["merge", "--driver", join(dir, "base.tscn"), join(dir, "ours.tscn"), join(dir, "theirs.tscn"), "--name", "level.tscn"]);
    expect(run.exitCode).toBe(0);
    expect(readFileSync(join(dir, "ours.tscn"), "utf8")).toBe(crlf(merged.text));
  });
});

describe("a script that does not parse is not a clean script", () => {
  it("names what no parser gets past", () => {
    expect(scriptParseProblem('func f(:\n\tvar x = "unterminated\n\t\t\tif\n"""')).toMatchObject({ line: 1, message: 'the "(" opened here is never closed' });
    expect(scriptParseProblem('extends Node\nvar s = "never closed\nfunc f():\n\tpass\n')).toMatchObject({ line: 2 });
    expect(scriptParseProblem('extends Node\nvar s = """doc\nfunc f():\n\tpass\n')?.message).toContain('(""") never closes');
    expect(scriptParseProblem("extends Node\nvar a = [1, 2)\n")).toMatchObject({ line: 2, message: '")" closes the "[" opened at line 2; "]" is missing' });
    expect(scriptParseProblem("extends Node\nfunc f():\n\tpass\n)\n")).toMatchObject({ line: 4 });
    expect(scriptParseProblem("extends Node\0\u0001binary")?.message).toContain("NUL byte");
    // The merge marker is the first thing no parser gets past, before the bracket the conflict leaves open.
    expect(scriptParseProblem("<<<<<<< HEAD\nvar a = [\n=======\nvar a = [1]\n>>>>>>> theirs\n")).toMatchObject({ line: 1 });
  });

  it("stays quiet on valid GDScript that looks odd", () => {
    const valid = [
      "",
      "extends Node\n",
      '\uFEFFextends Node\r\nvar a := "x"\r\n',
      'extends Node\nvar s := "a string\nover two lines"\n',
      'extends Node\nvar s := """\n( [ { "unbalanced" \' in a docstring\n"""\n',
      "extends Node\nvar s := '''it's (fine'''\n",
      'extends Node\nvar s := "quote \\" and bracket ( inside"\nvar t := \'it\\\'s [\'\n',
      'extends Node\nvar re := r"\\d+\\(" # a raw string: ( stays text\nvar p := r"C:\\\\"\n',
      "extends Node\n# a comment with ( [ { and a \" quote\nfunc f():\n\tpass # ) ] }\n",
      'extends Node\n@onready var n := $"Odd (name)/Child"\nvar m := %"Unique]"\nvar np := ^"a/b"\nvar sn := &"name("\n',
      "extends Node\nvar table := {\n\t\"a\": [1, 2, (3 + 4)],\n\t\"b\": func(x): return x,\n}\nfunc f(\n\t\ta: int,\n\t\tb: int,\n) -> int:\n\treturn a + b\n",
      "extends Node\nvar long := 1 + \\\n\t2\n",
    ];
    for (const source of valid) expect(scriptParseProblem(source), JSON.stringify(source)).toBeUndefined();
  });

  it("reports the file as an error, so the review is not clean", () => {
    const root = makeProject({ "project.godot": PROJECT, "ok.gd": "extends Node\n", "broken.gd": 'func f(:\n\tvar x = "unterminated\n\t\t\tif\n"""', "addons/x/also_broken.gd": "var a = [\n" });
    const report = reviewProject(root);
    const errors = report.findings.filter((f) => f.rule === "structure/parse-error");
    expect(errors.map((f) => `${f.file}:${f.line} ${f.severity}`)).toEqual(["res://broken.gd:1 error"]);
    expect(errors[0]!.message).toContain("could not parse file");
    expect(report.categories.find((c) => c.category === "structure")!.errors).toBeGreaterThan(0);
    expect(report.overall).toBeLessThan(100);
    // Unsaved code is checked the same way, and a good file has no such finding.
    const fixed = reviewProject(root, { overrides: { "res://broken.gd": "extends Node\nfunc f() -> void:\n\tpass\n" } });
    expect(fixed.findings.filter((f) => f.rule === "structure/parse-error")).toEqual([]);
  });

  it("lists the finding for a binary file from the CLI", async () => {
    const root = makeProject({ "project.godot": PROJECT, "bin.gd": "\0\u0001\u0002 binary" });
    const run = await runCli(["review", root, "--no-remember"]);
    expect(run.output).toContain("res://bin.gd:1: error [structure/parse-error] could not parse file: the file holds a NUL byte");
  });
});

describe("a review writes nothing into the project", () => {
  const BAD = "extends Node\n\nfunc _ready() -> void:\n\tvar a: Array = []\n\tif a.empty():\n\t\tpass\n";
  const project = () => makeProject({ "project.godot": PROJECT, "a.gd": BAD });
  const home = () => snapshot(process.env["GODOTWRIGHT_HOME"]!);

  it("the CLI review, usages, scan, docs and metrics leave the project as it was; the memory is in the state folder", async () => {
    const root = project();
    const before = snapshot(root);
    for (const args of [["review", root], ["review", root, "--only-new"], ["review", root, "--json"], ["usages", "a", root], ["scan", root], ["docs", root], ["metrics", "stats", root], ["doctor", root, "--no-godot"]]) {
      await runCli(args);
      expect(snapshot(root), args.join(" ")).toEqual(before);
    }
    const memory = reviewMemoryFile(root)!;
    expect(memory.startsWith(process.env["GODOTWRIGHT_HOME"]!)).toBe(true);
    expect(existsSync(memory)).toBe(true);
    expect((await runCli(["review", root, "--only-new"])).output).toMatch(/0 new, 0 fixed, \d+ still open/);
  });

  it("writes no file at all with --no-remember and GODOTWRIGHT_LEARN=0", async () => {
    const root = project();
    const before = snapshot(root);
    const state = home();
    process.env["GODOTWRIGHT_LEARN"] = "0";
    try {
      const run = await runCli(["review", root, "--no-remember"]);
      expect(run.output).toContain("api/");
    } finally {
      delete process.env["GODOTWRIGHT_LEARN"];
    }
    expect(snapshot(root)).toEqual(before);
    expect(home()).toEqual(state);
    expect(existsSync(reviewMemoryFile(root)!)).toBe(false);
  });

  it("still reads a memory an earlier version left in .godot/godotwright/, and does not write there", async () => {
    const root = project();
    const found = reviewProject(root).findings;
    mkdirSync(join(root, ".godot", "godotwright"), { recursive: true });
    const legacy = join(root, ".godot", "godotwright", "review-last.json");
    writeFileSync(legacy, `${JSON.stringify({ keys: [...found.map((f) => `${f.file}|${f.rule}|${f.message}`), "res://gone.gd|x/y|fixed since"] })}\n`);
    const before = readFileSync(legacy, "utf8");
    expect((await runCli(["review", root, "--only-new"])).output).toMatch(new RegExp(`0 new, 1 fixed, \\d+ still open \\(${found.length + 1} before\\)`));
    expect(readFileSync(legacy, "utf8")).toBe(before);
    // The next review compares with the new memory.
    expect((await runCli(["review", root, "--only-new"])).output).toMatch(new RegExp(`0 new, 0 fixed, \\d+ still open \\(${found.length} before\\)`));
  });

  it("over MCP: tools marked read-only write nothing, godot_review writes only its state, a read-only server not even that", async () => {
    const root = project();
    const before = snapshot(root);
    const { client, call } = await connect(root);
    const { tools } = await client.listTools();
    const hinted = new Map(tools.map((t) => [t.name, t.annotations?.readOnlyHint === true]));
    expect(hinted.get("godot_review")).toBe(false);
    const state = home();
    for (const [name, args] of [["godot_scan", {}], ["godot_usages", { name: "a" }], ["godot_api_search", { query: "node" }], ["godot_docs", {}], ["godot_impact", { files: ["res://a.gd"] }], ["godot_checklist", {}], ["godot_collisions", {}]] as const) {
      expect(hinted.get(name), name).toBe(true);
      await call(name, args);
      expect(snapshot(root), name).toEqual(before);
      expect(home(), name).toEqual(state);
    }
    await call("godot_review");
    expect(snapshot(root)).toEqual(before);
    expect(existsSync(reviewMemoryFile(root)!)).toBe(true);

    const quiet = project();
    const readOnly = await connect(quiet, { readOnly: true });
    process.env["GODOTWRIGHT_LEARN"] = "0";
    const stateBefore = home();
    try {
      const answer = await readOnly.call("godot_review", { only_new: true });
      expect(answer.content[0]!.text).toContain("first review");
    } finally {
      delete process.env["GODOTWRIGHT_LEARN"];
    }
    expect(home()).toEqual(stateBefore);
    expect(existsSync(join(quiet, ".godot"))).toBe(false);
  });
});
