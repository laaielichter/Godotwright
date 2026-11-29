import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createServer as createNetServer, type Socket } from "node:net";
import { dirname, join, parse, sep } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { BRIDGE_FILE, editorCall } from "../src/editor/bridge.js";
import { undoJournal } from "../src/journal/journal.js";
import { decodeCursor } from "../src/logs/follow.js";
import { formatGameLog, formatLocation, locateGameLog, logProblem, playCursor, readGameLog } from "../src/logs/logs.js";
import { formatUidSync, syncUids } from "../src/uid/sync.js";
import { commitAll } from "./git-helpers.js";
import { makeProject, runCli, tempFolder } from "./helpers.js";

/** A file system that ignores case, as APFS and NTFS do by default: only existsSync, which is what Godotwright asks. */
const fsMode = vi.hoisted(() => ({ caseInsensitive: false }));
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  const ignoringCase = (path: string): boolean => {
    const { root } = parse(path);
    let at = root;
    for (const part of path.slice(root.length).split(sep).filter(Boolean)) {
      let names: string[];
      try {
        names = fs.readdirSync(at);
      } catch {
        return false;
      }
      const name = names.find((n) => n.toLowerCase() === part.toLowerCase());
      if (name === undefined) return false;
      at = join(at, name);
    }
    return true;
  };
  const existsSync = (path: import("node:fs").PathLike) => fs.existsSync(path) || (fsMode.caseInsensitive && typeof path === "string" && ignoringCase(path));
  return { ...fs, existsSync, default: { ...fs, existsSync } };
});

const PROJECT = '; Engine configuration file.\nconfig_version=5\n\n[application]\n\nconfig/name="Uids"\nconfig/features=PackedStringArray("4.7", "Forward Plus")\n';
const read = (root: string, file: string) => readFileSync(join(root, file), "utf8");
const has = (root: string, file: string) => existsSync(join(root, file));
const git = (root: string, ...args: string[]) => execFileSync("git", ["-C", root, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], { stdio: "ignore" });
/** Moves a file the way an IDE or a shell does: no .uid, no git. */
function move(root: string, from: string, to: string): void {
  mkdirSync(dirname(join(root, to)), { recursive: true });
  renameSync(join(root, from), join(root, to));
}
const scene = (uid: string, path: string) => `[gd_scene load_steps=2 format=3 uid="uid://bmain0scene1"]\n\n[ext_resource type="Script" uid="${uid}" path="${path}" id="1_s"]\n\n[node name="Main" type="Node"]\nscript = ExtResource("1_s")\n`;

describe("uid sync and a path git renamed long ago", () => {
  /** a.gd renamed to b.gd and committed, a new a.gd committed later: the old rename is of another file. */
  function recreated(extra: Record<string, string>): string {
    const root = makeProject({ "project.godot": PROJECT, "a.gd": "extends Node\n\n\nfunc old_a() -> void:\n\tpass\n", "a.gd.uid": "uid://bxxxxxxxxxxx1\n" });
    commitAll(root);
    git(root, "mv", "a.gd", "b.gd");
    git(root, "mv", "a.gd.uid", "b.gd.uid");
    git(root, "commit", "-q", "-m", "rename");
    writeFileSync(join(root, "a.gd"), "extends Node\n\n\nfunc new_a() -> void:\n\tpass\n");
    writeFileSync(join(root, "a.gd.uid"), "uid://cyyyyyyyyyy2\n");
    for (const [file, text] of Object.entries(extra)) writeFileSync(join(root, file), text);
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "new a");
    return root;
  }

  it("pairs a plain mv of the re-created file by its content at HEAD, and never points the scene at the old file", () => {
    const root = recreated({ "main.tscn": scene("uid://cyyyyyyyyyy2", "res://a.gd") });
    move(root, "a.gd", "c.gd");
    const plan = syncUids(root, { write: true });
    expect(plan.moves).toEqual([{ from: "res://a.gd.uid", to: "res://c.gd.uid", uid: "uid://cyyyyyyyyyy2", source: "res://c.gd", how: "same content" }]);
    expect(plan.paths.map((p) => `${p.file}:${p.line} ${p.to}`)).toEqual(["res://main.tscn:3 res://c.gd"]);
    expect(read(root, "main.tscn")).toContain('uid="uid://cyyyyyyyyyy2" path="res://c.gd"');
    expect(read(root, "b.gd.uid")).toBe("uid://bxxxxxxxxxxx1\n");
    expect(read(root, "c.gd.uid")).toBe("uid://cyyyyyyyyyy2\n");
    expect(syncUids(root).inSync).toBe(true);
  });

  it("rewrites a preload of the re-created file to where it went, not to the file the old rename made", () => {
    const root = recreated({ "other.gd": 'extends Node\n\nconst A := preload("res://a.gd")\n', "other.gd.uid": "uid://bother0script\n" });
    move(root, "a.gd", "c.gd");
    const plan = syncUids(root);
    expect(plan.deletes).toEqual([]);
    expect(plan.moves.map((m) => [m.from, m.to, m.how])).toEqual([["res://a.gd.uid", "res://c.gd.uid", "same content"]]);
    expect(plan.paths.map((p) => `${p.file}:${p.line} ${p.to}`)).toEqual(["res://other.gd:3 res://c.gd"]);
  });

  it("still follows a committed rename of a file that is gone from HEAD, and its content when it moved again with mv", () => {
    const root = makeProject({ "project.godot": PROJECT, "a.gd": "extends Node\n\n\nfunc only_a() -> void:\n\tpass\n", "a.gd.uid": "uid://bxxxxxxxxxxx1\n", "main.tscn": scene("uid://bxxxxxxxxxxx1", "res://a.gd") });
    commitAll(root);
    // The .uid stays behind in the commit (a git mv of the script alone).
    git(root, "mv", "a.gd", "b.gd");
    git(root, "commit", "-q", "-m", "rename");
    expect(syncUids(root).moves.map((m) => [m.to, m.how])).toEqual([["res://b.gd.uid", "git rename"]]);
    move(root, "b.gd", "d.gd");
    expect(syncUids(root).moves.map((m) => [m.to, m.how])).toEqual([["res://d.gd.uid", "same content"]]);
  });

  it("follows later renames of the file itself, not a file re-created at a path it passed", () => {
    const root = makeProject({ "project.godot": PROJECT, "a.gd": "extends Node\n\n\nfunc moved() -> void:\n\tpass\n", "a.gd.uid": "uid://bxxxxxxxxxxx1\n", "main.tscn": scene("uid://bxxxxxxxxxxx1", "res://a.gd") });
    commitAll(root);
    git(root, "mv", "a.gd", "b.gd");
    git(root, "commit", "-q", "-m", "a to b");
    git(root, "mv", "b.gd", "c.gd");
    git(root, "commit", "-q", "-m", "b to c");
    writeFileSync(join(root, "b.gd"), "extends Node2D\n");
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "a new b");
    const plan = syncUids(root);
    expect(plan.moves.map((m) => [m.from, m.to, m.how])).toEqual([["res://a.gd.uid", "res://c.gd.uid", "git rename"]]);
    expect(plan.paths.map((p) => p.to)).toEqual(["res://c.gd"]);
  });

  it("does not follow a rename to a path that was deleted later", () => {
    const root = makeProject({ "project.godot": PROJECT, "a.gd": "extends Node\n", "a.gd.uid": "uid://bxxxxxxxxxxx1\n", "main.tscn": scene("uid://bxxxxxxxxxxx1", "res://a.gd") });
    commitAll(root);
    git(root, "mv", "a.gd", "b.gd");
    git(root, "commit", "-q", "-m", "rename");
    git(root, "rm", "-q", "b.gd");
    git(root, "commit", "-q", "-m", "delete");
    const plan = syncUids(root);
    expect(plan.moves).toEqual([]);
    expect(plan.byHand.map((b) => b.why)).toEqual([expect.stringContaining("res://a.gd is gone, but 1 reference still uses it")]);
  });
});

describe("uid sync and a file of the same name that nothing can check", () => {
  const files = {
    "project.godot": PROJECT,
    "scripts/utils.gd": "extends RefCounted\n\n\nstatic func clamp01(v: float) -> float:\n\treturn clampf(v, 0.0, 1.0)\n",
    "scripts/utils.gd.uid": "uid://butilsutilsu1\n",
    "main.gd": 'extends Node\n\nconst U = preload("res://scripts/utils.gd")\n',
    "main.gd.uid": "uid://bmain0script1\n",
    // An addon's script of that name, never scanned by the editor (no .uid).
    "addons/foo/utils.gd": "@tool\nextends EditorPlugin\n",
  };

  it("lists it by hand without git: only the name matches, and only code uses the file", () => {
    const root = makeProject(files);
    rmSync(join(root, "scripts/utils.gd"));
    const plan = syncUids(root, { write: true });
    expect(plan.moves).toEqual([]);
    expect(plan.paths).toEqual([]);
    expect(plan.byHand).toEqual([expect.objectContaining({ file: "res://scripts/utils.gd.uid", candidates: ["res://addons/foo/utils.gd"] })]);
    expect(formatUidSync(plan)).toContain("by hand res://scripts/utils.gd.uid (uid://butilsutilsu1): only the name of res://addons/foo/utils.gd matches, and nothing tells whether it is the file that moved");
    expect(read(root, "main.gd")).toContain('preload("res://scripts/utils.gd")');
    expect(has(root, "addons/foo/utils.gd.uid")).toBe(false);
  });

  it("leaves a committed file that did not change alone with git: it did not move", () => {
    const root = makeProject(files);
    commitAll(root);
    rmSync(join(root, "scripts/utils.gd"));
    const plan = syncUids(root);
    expect(plan.moves).toEqual([]);
    expect(plan.paths).toEqual([]);
    expect(plan.byHand).toEqual([expect.objectContaining({ file: "res://scripts/utils.gd.uid", candidates: [] })]);
    expect(plan.byHand[0]?.why).toContain("res://scripts/utils.gd is gone, but 1 reference still uses it (res://main.gd:3)");
  });

  it("deletes the .uid as unused when nothing uses the file either", () => {
    const root = makeProject({ ...files, "main.gd": "extends Node\n" });
    rmSync(join(root, "scripts/utils.gd"));
    const plan = syncUids(root);
    expect(plan.byHand).toEqual([]);
    expect(plan.deletes.map((d) => d.file)).toEqual(["res://scripts/utils.gd.uid"]);
  });
});

describe("uid sync after a plain mv the editor has scanned", () => {
  const ENEMY = "extends CharacterBody2D\n\n@export var speed := 80.0\n";
  function project(): string {
    const root = makeProject({
      "project.godot": PROJECT,
      "scripts/enemy.gd": ENEMY,
      "scripts/enemy.gd.uid": "uid://benemyenemye1\n",
      "main.tscn": `${scene("uid://benemyenemye1", "res://scripts/enemy.gd")}speed = 120.0\n`,
    });
    commitAll(root);
    move(root, "scripts/enemy.gd", "actors/enemy.gd");
    // What the editor's next scan writes for the moved file (EditorFileSystem: should_create_uid_file).
    writeFileSync(join(root, "actors/enemy.gd.uid"), "uid://cnewneweditr1\n");
    return root;
  }

  it("gives the moved file its old uid back in place of the new one nothing uses", () => {
    const root = project();
    const plan = syncUids(root, { write: true });
    expect(plan.moves).toEqual([{ from: "res://scripts/enemy.gd.uid", to: "res://actors/enemy.gd.uid", uid: "uid://benemyenemye1", source: "res://actors/enemy.gd", how: "same content", replaces: "uid://cnewneweditr1" }]);
    expect(formatUidSync(plan)).toContain("move res://scripts/enemy.gd.uid -> res://actors/enemy.gd.uid (uid://benemyenemye1; same content; replaces uid://cnewneweditr1, which nothing uses)");
    expect(read(root, "actors/enemy.gd.uid")).toBe("uid://benemyenemye1\n");
    expect(has(root, "scripts/enemy.gd.uid")).toBe(false);
    expect(read(root, "main.tscn")).toContain('uid="uid://benemyenemye1" path="res://actors/enemy.gd"');
    expect(syncUids(root).inSync).toBe(true);
    undoJournal(root);
    expect(read(root, "scripts/enemy.gd.uid")).toBe("uid://benemyenemye1\n");
    expect(read(root, "actors/enemy.gd.uid")).toBe("uid://cnewneweditr1\n");
  });

  it("names the moved file when its new uid is used too, instead of saying to restore it", () => {
    const root = project();
    writeFileSync(join(root, "other.tscn"), scene("uid://cnewneweditr1", "res://actors/enemy.gd").replace("bmain0scene1", "bother0scene"));
    const plan = syncUids(root);
    expect(plan.moves).toEqual([]);
    expect(plan.byHand).toEqual([expect.objectContaining({ file: "res://scripts/enemy.gd.uid", candidates: ["res://actors/enemy.gd"] })]);
    expect(plan.byHand[0]?.why).toBe("res://scripts/enemy.gd moved to res://actors/enemy.gd (same content), but res://actors/enemy.gd.uid has uid://cnewneweditr1 and both uids are used: keep one uid and point the references at it");
  });

  it("names a file of that name with a .uid of its own without git", () => {
    const root = project();
    const plan = syncUids(root, { git: false });
    expect(plan.moves).toEqual([]);
    expect(plan.byHand[0]?.candidates).toEqual(["res://actors/enemy.gd"]);
    expect(plan.byHand[0]?.why).toContain("if res://actors/enemy.gd is that file, moved (it has a .uid of its own), put this .uid in place of its own or point the references at its uid; else restore the file, or change them");
  });
});

describe("uid sync after a case-only rename", () => {
  function project(): string {
    const root = makeProject({
      "project.godot": PROJECT,
      "Player.gd": "extends Node\n\n@export var lives := 3\n",
      "Player.gd.uid": "uid://bplayerplaye1\n",
      "main.tscn": `${scene("uid://bplayerplaye1", "res://Player.gd")}lives = 5\n`,
    });
    return root;
  }
  const names = (root: string) => readdirSync(root).sort();

  for (const insensitive of [false, true]) {
    for (const withGit of [false, true]) {
      it(`moves Player.gd.uid to player.gd.uid and never stamps a new one (${insensitive ? "case-insensitive" : "case-sensitive"} file system, ${withGit ? "git" : "no git"})`, () => {
        const root = project();
        if (withGit) commitAll(root);
        move(root, "Player.gd", "player.gd");
        fsMode.caseInsensitive = insensitive;
        try {
          const plan = syncUids(root, { write: true });
          expect(plan.stamps).toEqual([]);
          expect(plan.unowned).toEqual([]);
          expect(plan.moves.map((m) => [m.from, m.to, m.uid])).toEqual([["res://Player.gd.uid", "res://player.gd.uid", "uid://bplayerplaye1"]]);
          expect(plan.moves[0]!.how).toBe("case-only rename");
          expect(plan.paths.map((p) => `${p.file}:${p.line} ${p.to}`)).toEqual(["res://main.tscn:3 res://player.gd"]);
          expect(names(root).filter((n) => n.toLowerCase().startsWith("player"))).toEqual(["player.gd", "player.gd.uid"]);
          expect(read(root, "player.gd.uid")).toBe("uid://bplayerplaye1\n");
          expect(syncUids(root).inSync).toBe(true);
        } finally {
          fsMode.caseInsensitive = false;
        }
      });
    }
  }

  it("asks when two files differ from the .uid's file only in case", () => {
    const root = makeProject({ "project.godot": PROJECT, "player.gd": "extends Node\n", "PLAYER.gd": "extends Node\n", "Player.gd.uid": "uid://bplayerplaye1\n" });
    const plan = syncUids(root, { write: true });
    expect(plan.moves).toEqual([]);
    expect(plan.deletes).toEqual([]);
    expect(plan.stamps).toEqual([]);
    expect(plan.byHand).toEqual([expect.objectContaining({ file: "res://Player.gd.uid", candidates: ["res://PLAYER.gd", "res://player.gd"] })]);
    expect(read(root, "Player.gd.uid")).toBe("uid://bplayerplaye1\n");
  });

  it("never writes a new .uid whose name differs only in case from one that is there", () => {
    // Two scripts whose names differ only in case (possible on Linux only): on macOS and Windows player.gd.uid is Player.gd.uid.
    const root = makeProject({ "project.godot": PROJECT, "Player.gd": "extends Node\n", "Player.gd.uid": "uid://bplayerplaye1\n", "player.gd": "extends Node2D\n" });
    const plan = syncUids(root, { write: true });
    expect(plan.stamps).toEqual([]);
    expect(plan.byHand).toEqual([expect.objectContaining({ file: "res://player.gd", candidates: ["res://Player.gd.uid"] })]);
    expect(plan.byHand[0]?.why).toContain("macOS and Windows ignore case");
    expect(has(root, "player.gd.uid") && readdirSync(root).includes("player.gd.uid")).toBe(false);
  });
});

const HEADER = "Godot Engine v4.7.2.stable.official.71f334935 - https://godotengine.org\n\n";
const pushError = (message: string, line: number) => `USER ERROR: ${message}\n   at: push_error (core/variant/variant_utility.cpp:1111)\n   GDScript backtrace (most recent call first):\n       [0] _ready (res://a.gd:${line})\n`;
const PAST = Date.now() / 1000 - 3600;

/** A project and the folder its game uses as user://, with a log and two older copies of it. */
function played() {
  const root = makeProject({ "project.godot": 'config_version=5\n\n[application]\n\nconfig/name="Logs Elsewhere"\n' });
  const user = tempFolder("gw-user-");
  const logs = join(user, "logs");
  mkdirSync(logs);
  const put = (name: string, text: string, mtime = PAST) => {
    writeFileSync(join(logs, name), text);
    utimesSync(join(logs, name), mtime, mtime);
  };
  put("godot2026-11-28T10.00.00.log", HEADER + pushError("old error one", 3), PAST - 600);
  put("godot2026-11-28T11.00.00.log", HEADER + pushError("old error two", 4), PAST - 300);
  put("godot.log", HEADER + pushError("old error three", 5));
  /** What RotatedFileLogger does when the game starts: copy the log aside (a fresh file), then empty and write it. */
  const start = (text: string) => {
    copyFileSync(join(logs, "godot.log"), join(logs, "godot2026-11-29T09.00.00.log"));
    writeFileSync(join(logs, "godot.log"), text);
  };
  // A home with no Godot data at all: the default user:// of the project has no log.
  const env = { HOME: tempFolder("gw-home-") };
  return { root, user, logs, start, env };
}

describe("the play cursor and user_dir", () => {
  it("takes the cursor of godot_editor play where user_dir says, so godot_logs reads only the run it started", async () => {
    const g = played();
    const token = "0123456789abcdef0123456789abcdef";
    const sockets: Socket[] = [];
    const server = createNetServer((socket) => {
      sockets.push(socket);
      socket.on("data", (chunk) => {
        const request = JSON.parse(chunk.toString("utf8").trim()) as { id: string };
        socket.write(`${JSON.stringify({ id: request.id, ok: true, result: { mode: "main", scene: "res://main.tscn", playing: true } })}\n`);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    mkdirSync(join(g.root, ".godot"), { recursive: true });
    writeFileSync(join(g.root, ...BRIDGE_FILE.split("/")), JSON.stringify({ port: (server.address() as { port: number }).port, token }));
    let cursor = "";
    try {
      const result = (await editorCall(g.root, "play", {}, { userDir: g.user })) as Record<string, unknown>;
      cursor = String(result["log_cursor"]);
    } finally {
      for (const s of sockets) s.destroy();
      await new Promise((resolve) => server.close(resolve));
    }
    expect(decodeCursor(cursor)).toMatchObject({ play: true, last: "2026-11-28T11.00.00", offset: readFileSync(join(g.logs, "godot.log")).length });
    g.start(HEADER + pushError("the new run's error", 9));
    const r = readGameLog(g.root, { since: cursor, userDir: g.user, now: Date.now() + 60_000 });
    expect(r.diagnostics.map((d) => d.message)).toEqual(["the new run's error"]);
  });

  it("leaves out the older runs when the cursor was taken where there was no log", () => {
    const g = played();
    const t = Date.now();
    const cursor = playCursor(g.root, { platform: "linux", env: g.env, now: t })!;
    expect(decodeCursor(cursor)).toMatchObject({ offset: 0, ino: "0", last: "", play: true });
    // Before the game writes: the log there is the run before it.
    const waiting = readGameLog(g.root, { since: cursor, userDir: g.user, now: t + 500 });
    expect(waiting.diagnostics).toEqual([]);
    expect(waiting.waitingSince).toBe(t);
    g.start(HEADER + pushError("the new run's error", 9));
    const r = readGameLog(g.root, { since: cursor, userDir: g.user, now: Date.now() + 60_000 });
    expect(r.diagnostics.map((d) => d.message)).toEqual(["the new run's error"]);
    expect(r.runs.map((x) => [x.file, x.continued])).toEqual([["godot.log", false]]);
    expect(formatGameLog(r)).toContain("1 new run since the cursor: godot.log");
    expect(r.notes).toEqual([expect.stringContaining("pass godot_editor play the same user_dir")]);
  });

  it("reads a log that appears after a cursor made where there was none as a new run, without saying it is gone", () => {
    const root = makeProject({ "project.godot": 'config_version=5\n\n[application]\n\nconfig/name="Logs Later"\n' });
    const user = tempFolder("gw-user-");
    const first = readGameLog(root, { userDir: user });
    expect(first.exists).toBe(false);
    const missing = readGameLog(root, { userDir: user, since: first.next });
    expect(missing.notes).toEqual([]);
    mkdirSync(join(user, "logs"));
    writeFileSync(join(user, "logs", "godot.log"), HEADER + pushError("first run", 2));
    const r = readGameLog(root, { userDir: user, since: first.next, now: Date.now() + 60_000 });
    expect(r.runs.map((x) => [x.file, x.continued])).toEqual([["godot.log", false]]);
    expect(formatGameLog(r)).toContain("1 new run since the cursor: godot.log");
  });
});

describe("godotwright logs --follow before the game has run", () => {
  it("waits for the log, prints its first run, and exits 1 for its error", async () => {
    const root = makeProject({ "project.godot": 'config_version=5\n\n[application]\n\nconfig/name="Follow Later"\n' });
    const user = tempFolder("gw-user-");
    setTimeout(() => {
      mkdirSync(join(user, "logs"));
      writeFileSync(join(user, "logs", "godot.log"), HEADER + pushError("broke at start", 4));
    }, 400);
    const started = Date.now();
    const out = await runCli(["logs", root, "--user-dir", user, "--follow", "--duration", "1.5"]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(1400);
    expect(out.output).toContain("no log yet at");
    expect(out.output).toMatch(/\d\d:\d\d:\d\d new run: godot\.log\nres:\/\/a\.gd:4: error: broke at start/);
    expect(out.output).not.toContain("gone since the cursor");
    expect(out.exitCode).toBe(1);
  });

  it("exits 0 when the log appears without errors, and 1 when it never appears", async () => {
    const root = makeProject({ "project.godot": 'config_version=5\n\n[application]\n\nconfig/name="Follow Clean"\n' });
    const user = tempFolder("gw-user-");
    setTimeout(() => {
      mkdirSync(join(user, "logs"));
      writeFileSync(join(user, "logs", "godot.log"), `${HEADER}all good\n`);
    }, 300);
    const clean = await runCli(["logs", root, "--user-dir", user, "--follow", "--duration", "1"]);
    expect(clean.output).toContain("new run: godot.log");
    expect(clean.exitCode).toBe(0);
    const never = await runCli(["logs", root, "--user-dir", tempFolder("gw-user-"), "--follow", "--duration", "0.6"]);
    expect(never.exitCode).toBe(1);
    expect(never.output).toMatch(/next: --since \S+\n$/);
  });

  it("still stops at once when file logging is off", async () => {
    const root = makeProject({ "project.godot": 'config_version=5\n\n[application]\n\nconfig/name="Follow Off"\n\n[debug]\n\nfile_logging/enable_file_logging.pc=false\n' });
    const started = Date.now();
    const out = await runCli(["logs", root, "--user-dir", tempFolder("gw-user-"), "--follow", "--duration", "5"]);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(out.exitCode).toBe(1);
    expect(out.output).toContain("the game writes no log file");
  });
});

describe("user:// of a game the Flathub editor runs", () => {
  const project = () => makeProject({ "project.godot": 'config_version=5\n\n[application]\n\nconfig/name="Sandboxed"\n' });
  const sandboxLog = (home: string, id: string) => join(home, ".var", "app", id, "data", "godot", "app_userdata", "Sandboxed", "logs", "godot.log");

  it("finds the log in ~/.var/app/org.godotengine.Godot/data when the usual place has none, and says so", () => {
    const root = project();
    const home = tempFolder("gw-home-");
    const linux = { platform: "linux" as const, env: { HOME: home } };
    expect(locateGameLog(root, linux).logFile).toBe(join(home, ".local/share/godot/app_userdata/Sandboxed/logs/godot.log").replaceAll("\\", "/"));
    const log = sandboxLog(home, "org.godotengine.Godot");
    mkdirSync(dirname(log), { recursive: true });
    writeFileSync(log, HEADER + pushError("in the sandbox", 7));
    const location = locateGameLog(root, linux);
    expect(location.logFile).toBe(log);
    expect(location.userDirFrom).toBe('application/config/name "Sandboxed", in the sandbox of the Flathub editor org.godotengine.Godot');
    expect(formatLocation(location)[0]).toBe(`user://: ${dirname(dirname(log))} (application/config/name "Sandboxed", in the sandbox of the Flathub editor org.godotengine.Godot)`);
    const r = readGameLog(root, { ...linux, now: Date.now() + 60_000 });
    expect(r.diagnostics.map((d) => d.message)).toEqual(["in the sandbox"]);
    // The play cursor is taken there too.
    expect(decodeCursor(playCursor(root, linux)!).offset).toBe(readFileSync(log).length);
  });

  it("keeps the usual place when it has a log, finds the C# build's sandbox, and leaves other systems and a given user_dir alone", () => {
    const root = project();
    const home = tempFolder("gw-home-");
    const sharp = sandboxLog(home, "org.godotengine.GodotSharp");
    mkdirSync(dirname(sharp), { recursive: true });
    writeFileSync(sharp, HEADER);
    expect(locateGameLog(root, { platform: "linux", env: { HOME: home } }).logFile).toBe(sharp);
    expect(locateGameLog(root, { platform: "darwin", env: { HOME: home } }).logFile).not.toBe(sharp);
    const given = tempFolder("gw-user-");
    expect(locateGameLog(root, { platform: "linux", env: { HOME: home }, userDir: given }).logFile).toBe(`${given}/logs/godot.log`);
    const usual = join(home, ".local/share/godot/app_userdata/Sandboxed/logs/godot.log");
    mkdirSync(dirname(usual), { recursive: true });
    writeFileSync(usual, HEADER);
    expect(locateGameLog(root, { platform: "linux", env: { HOME: home } }).logFile).toBe(usual);
  });

  it("names Flatpak in the hint when there is no log anywhere", () => {
    const root = project();
    const r = readGameLog(root, { platform: "linux", env: { HOME: tempFolder("gw-home-") } });
    expect(logProblem(r)).toContain("in WSL, in a container or in a Flatpak sandbox: a Flathub editor's, ~/.var/app/org.godotengine.Godot/data/godot/app_userdata/<name>, is looked in on Linux");
  });
});
