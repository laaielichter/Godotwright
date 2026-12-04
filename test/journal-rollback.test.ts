import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A write that fails midway (a full disk, a file another program holds) must not leave half a rename behind: the
 * journal puts back what the call wrote before, byte for byte, or keeps an entry `undo` restores. The disk error is
 * simulated: writes and renames to a path that ends in `failOn` throw.
 */
const disk = vi.hoisted(() => ({ failOn: undefined as string | undefined, failRestore: false, calls: 0 }));

vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs")>();
  const refuse = (path: unknown): void => {
    if (disk.failOn === undefined || !String(path).endsWith(disk.failOn)) return;
    disk.calls++;
    throw Object.assign(new Error(`ENOSPC: no space left on device, write '${String(path)}'`), { code: "ENOSPC" });
  };
  const writeFileSync = ((path: unknown, ...rest: unknown[]) => {
    refuse(path);
    if (disk.failRestore && disk.calls > 0 && String(path).endsWith(".gd")) throw Object.assign(new Error("EIO: i/o error"), { code: "EIO" });
    return (real.writeFileSync as (...a: unknown[]) => void)(path, ...rest);
  }) as typeof real.writeFileSync;
  const renameSync = ((from: unknown, to: unknown) => {
    refuse(to);
    return real.renameSync(from as string, to as string);
  }) as typeof real.renameSync;
  return { ...real, writeFileSync, renameSync, default: { ...real, writeFileSync, renameSync } };
});

const { JournalWriter, JournalWriteError, readJournal, undoJournal } = await import("../src/journal/journal.js");
const { renameInProject } = await import("../src/rename/rename.js");
const { formatProjectAll } = await import("../src/format/project.js");
const { fixProject } = await import("../src/fix/fix.js");
const { makeProject } = await import("./helpers.js");

const PROJECT = '[application]\nconfig/name="T"\nconfig/features=PackedStringArray("4.7")\n';

function snapshot(dir: string, out = new Map<string, string>(), at = ""): Map<string, string> {
  for (const e of readdirSync(join(dir, at), { withFileTypes: true })) {
    const rel = at ? `${at}/${e.name}` : e.name;
    if (e.isDirectory()) snapshot(dir, out, rel);
    else if (e.isFile()) out.set(rel, readFileSync(join(dir, rel)).toString("base64"));
  }
  return out;
}

const scripts = (): Record<string, string> => ({
  "project.godot": PROJECT,
  "a.gd": "class_name A\nextends Node\nvar hit_points := 3\r\nfunc f() -> void:\n\tprint(hit_points)",
  "b.gd": "extends Node\nfunc g(a: A) -> void:\n\tprint(a.hit_points)\n",
  "c.gd": "extends Node\nfunc h(a: A) -> void:\n\ta.hit_points = 1\n",
  "d.gd": "extends Node\nfunc i(a: A) -> void:\n\ta.hit_points += 1\n",
});

beforeEach(() => {
  disk.failOn = undefined;
  disk.failRestore = false;
  disk.calls = 0;
});

describe("a write that fails midway is rolled back", () => {
  for (const failing of ["a.gd", "b.gd", "c.gd", "d.gd"]) {
    it(`rename: the disk refuses ${failing}, and every file is as it was`, () => {
      const root = makeProject(scripts());
      expect(renameInProject(root, "hit_points", "hp").edits.length).toBe(5);
      const before = snapshot(root);
      disk.failOn = failing;
      expect(() => renameInProject(root, "hit_points", "hp", { write: true })).toThrow(new RegExp(`could not write res://${failing}: ENOSPC.*Nothing was changed`));
      disk.failOn = undefined;
      expect(disk.calls).toBe(1);
      expect(snapshot(root)).toEqual(before);
      expect(readJournal(root).entries).toEqual([]);
      // The same rename works once the disk does, and undo puts it back.
      expect(renameInProject(root, "hit_points", "hp", { write: true }).written).toBe(true);
      expect(snapshot(root)).not.toEqual(before);
      undoJournal(root);
      for (const [file, bytes] of before) expect(snapshot(root).get(file), file).toBe(bytes);
    });
  }

  it("a file move: the script moved, the .uid refused, and both are back where they were", () => {
    const root = makeProject({ ...scripts(), "a.gd.uid": "uid://c1\n", "main.tscn": '[gd_scene format=3]\n\n[ext_resource type="Script" path="res://a.gd" id="1"]\n\n[node name="Main" type="Node"]\nscript = ExtResource("1")\n' });
    const before = snapshot(root);
    disk.failOn = "actors/hero.gd.uid";
    expect(() => renameInProject(root, "res://a.gd", "res://actors/hero.gd", { write: true })).toThrow(/Nothing was changed/);
    disk.failOn = undefined;
    expect(snapshot(root)).toEqual(before);
    // The folder made for the move is gone again.
    expect(existsSync(join(root, "actors"))).toBe(false);
  });

  it("format and fix: the second file fails, the first is put back", async () => {
    const messy = "extends Node\nfunc f( a:int )->int:\n\treturn a+1\n";
    const root = makeProject({ "project.godot": PROJECT, "a.gd": messy, "b.gd": messy.replace("f(", "g("), "c.gd": messy.replace("f(", "h(") });
    expect((await formatProjectAll(root)).changed.length).toBe(3);
    const before = snapshot(root);
    disk.failOn = "b.gd";
    await expect(formatProjectAll(root, { write: true })).rejects.toThrow(/could not write res:\/\/b\.gd.*Nothing was changed/);
    disk.failOn = undefined;
    expect(snapshot(root)).toEqual(before);

    const fixable = "extends Node\n\n\nfunc f(x: Node) -> void:\n\tif x is Node3D and is_instance_valid(x):\n\t\tprint(x)\n";
    const other = makeProject({ "project.godot": PROJECT, "a.gd": fixable, "b.gd": fixable, "c.gd": fixable });
    expect(fixProject(other).changes.length).toBeGreaterThanOrEqual(3);
    const untouched = snapshot(other);
    disk.failOn = "c.gd";
    expect(() => fixProject(other, { write: true })).toThrow(/Nothing was changed/);
    disk.failOn = undefined;
    expect(snapshot(other)).toEqual(untouched);
  });

  it("the writer itself: new files and folders go, changed files come back, a later write starts clean", () => {
    const root = makeProject({ "project.godot": PROJECT, "keep.gd": "extends Node\n", "big.bin": "\u0000\u0001\u0002" });
    const before = snapshot(root);
    const journal = new JournalWriter(root, "test", "three writes");
    journal.write(join(root, "keep.gd"), "extends Node2D\n");
    journal.write(join(root, "new", "deep", "made.gd"), "extends Node\n");
    journal.move(join(root, "big.bin"), join(root, "moved", "big.bin"));
    disk.failOn = "last.gd";
    let error: unknown;
    try {
      journal.write(join(root, "last.gd"), "extends Node\n");
    } catch (e) {
      error = e;
    }
    disk.failOn = undefined;
    expect(error).toBeInstanceOf(JournalWriteError);
    expect((error as Error).message).toContain("what was written before it (3 files) was put back");
    expect(snapshot(root)).toEqual(before);
    expect(existsSync(join(root, "new"))).toBe(false);
    expect(existsSync(join(root, "moved"))).toBe(false);
    expect(journal.commit()).toBeUndefined();
  });

  it("when a file cannot be put back either, the journal keeps the entry and undo restores everything", () => {
    const root = makeProject(scripts());
    const before = snapshot(root);
    disk.failOn = "d.gd";
    disk.failRestore = true;
    expect(() => renameInProject(root, "hit_points", "hp", { write: true })).toThrow(/could not be put back.*journal #1 holds what was kept: godot_undo/);
    disk.failOn = undefined;
    disk.failRestore = false;
    expect(snapshot(root).get("a.gd")).not.toBe(before.get("a.gd"));
    const { entries } = readJournal(root);
    expect(entries.map((e) => e.id)).toEqual([1]);
    const undone = undoJournal(root);
    expect(undone.blocked).toBeUndefined();
    for (const [file, bytes] of before) expect(snapshot(root).get(file), file).toBe(bytes);
  });
});
