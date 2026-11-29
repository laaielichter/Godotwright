import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { editorCommand } from "../src/commands/editor.js";
import { JournalWriter, undoJournal } from "../src/journal/journal.js";
import { openDoc } from "../src/tilemap/plan.js";
import { makeProject } from "./helpers.js";

describe("godotwright editor play --user-dir", () => {
  it("play takes --user-dir, so its log cursor is taken where `godotwright logs --user-dir` reads; other ops do not", () => {
    const editor = editorCommand();
    const options = (name: string) => editor.commands.find((c) => c.name() === name)!.options.map((o) => o.long);
    expect(options("play")).toContain("--user-dir");
    expect(options("stop")).not.toContain("--user-dir");
    expect(options("status")).not.toContain("--user-dir");
  });
});

describe("undo of a move puts the file back with one rename (no exists check first)", () => {
  const setup = () => {
    const root = makeProject({ "project.godot": '[application]\nconfig/name="J"\n', "old/a.gd": "extends Node\n" });
    const w = new JournalWriter(root, "rename", "move a.gd");
    w.move(join(root, "old/a.gd"), join(root, "new/a.gd"));
    w.commit();
    return root;
  };

  it("recreates the old folder when it is gone", () => {
    const root = setup();
    rmSync(join(root, "old"), { recursive: true, force: true });
    const r = undoJournal(root);
    expect(r.undone).toHaveLength(1);
    expect(readFileSync(join(root, "old/a.gd"), "utf8")).toBe("extends Node\n");
    expect(existsSync(join(root, "new/a.gd"))).toBe(false);
  });

  it("forced, with the moved file deleted since: nothing to rename back, and no empty folder is left", () => {
    const root = setup();
    rmSync(join(root, "new/a.gd"));
    rmSync(join(root, "old"), { recursive: true, force: true });
    const r = undoJournal(root, { force: true });
    expect(r.undone).toHaveLength(1);
    expect(existsSync(join(root, "old"))).toBe(false);
    expect(existsSync(join(root, "old/a.gd"))).toBe(false);
  });
});

describe("openDoc reads the file once", () => {
  it("names a missing file, a folder and a non-scene file, and reads a scene", () => {
    const root = makeProject({ "project.godot": '[application]\nconfig/name="T"\n', "levels/main.tscn": '[gd_scene format=3]\n\n[node name="Main" type="Node2D"]\n', "img.png": "x" });
    mkdirSync(join(root, "dir.tscn"));
    const fail = (message: string) => new Error(message);
    expect(() => openDoc(join(root, "nope.tscn"), {}, [".tscn"], fail as never)).toThrow(/nope\.tscn does not exist/);
    expect(() => openDoc(join(root, "dir.tscn"), {}, [".tscn"], fail as never)).toThrow(/is a folder, not a file/);
    expect(() => openDoc(join(root, "img.png"), {}, [".tscn"], fail as never)).toThrow(/is not a text scene/);
    const doc = openDoc(join(root, "levels/main.tscn"), {}, [".tscn"], fail as never);
    expect(doc.lines.join("\n")).toContain('name="Main"');
  });
});
