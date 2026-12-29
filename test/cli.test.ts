import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { CommanderError, type Command } from "commander";
import { createProgram } from "../src/program.js";
import { VERSION } from "../src/version.js";
import { DEMO, makeProject } from "./helpers.js";
import { box, writeGlb } from "./model-helpers.js";

/**
 * Runs the CLI in-process and captures its output. Every command gets exitOverride, not just the root,
 * so a usage error in a subcommand comes back as an exit code instead of ending the test process.
 */
async function run(
  args: string[],
  writeErr?: (text: string) => void,
): Promise<{ output: string; exitCode: number }> {
  let output = "";
  const program = createProgram();
  const capture = (command: Command): void => {
    command.exitOverride().configureOutput({
      writeOut: (text) => (output += text),
      writeErr: writeErr ?? ((text) => (output += text)),
    });
    command.commands.forEach(capture);
  };
  capture(program);
  const previous = process.exitCode;
  process.exitCode = undefined;
  try {
    await program.parseAsync(args, { from: "user" });
    return { output, exitCode: Number(process.exitCode ?? 0) };
  } catch (error) {
    if (error instanceof CommanderError) return { output, exitCode: error.exitCode };
    throw error;
  } finally {
    process.exitCode = previous;
  }
}

describe("deps JSON output", () => {
  const config = '[application]\nconfig/name="Deps"\nrun/main_scene="res://main.tscn"\n';
  const scene = (...paths: string[]) => [
    `[gd_scene load_steps=${paths.length + 1} format=3]`, "",
    ...paths.map((p, i) => `[ext_resource type="Resource" path="res://${p}" id="${i + 1}"]`),
    "", '[node name="Main" type="Node"]', "",
  ].join("\n");

  async function runDeps(root: string, ...command: string[]) {
    let stderr = "";
    const writeErr = (text: string) => {
      stderr += text;
    };
    const spy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
      writeErr(String(chunk));
      return true;
    });
    try {
      const { output: stdout, exitCode } = await run(["deps", "--path", root, ...command], writeErr);
      return { stdout, stderr, exitCode };
    } finally {
      spy.mockRestore();
    }
  }

  it("explains used and unused files without changing text output", async () => {
    const root = makeProject({
      "project.godot": config, "main.tscn": scene("used.tres"),
      "used.tres": "", "unused.tres": "",
    });
    const args = ["deps", "--path", root, "why", "used.tres"];
    const used = await run([...args, "--json"]);
    expect(used.exitCode).toBe(0);
    expect(JSON.parse(used.output)).toEqual({
      file: "res://used.tres", used: true, chain: [
        { file: "res://used.tres", by: "res://main.tscn", kind: "ext_resource", line: 3 },
        { file: "res://main.tscn", kind: "root", reason: "project.godot: application/run/main_scene" },
      ],
    });
    expect(used.output).toBe(`${JSON.stringify(JSON.parse(used.output), null, 2)}\n`);
    expect(await run(args)).toEqual({ exitCode: 0, output:
      "res://used.tres is used:\n  res://used.tres  <- ext_resource in res://main.tscn:3\n  res://main.tscn  <- project.godot: application/run/main_scene\n",
    });
    const unused = await runDeps(root, "why", "unused.tres", "--json");
    expect(unused.exitCode).toBe(0);
    expect(unused.stderr).toBe("");
    expect(JSON.parse(unused.stdout)).toEqual({ file: "res://unused.tres", used: false, chain: [] });
    expect(await run(["deps", "--path", root, "why", "unused.tres"])).toEqual({ exitCode: 0, output:
      "res://unused.tres looks unused:\n  nothing the game starts with reaches res://unused.tres: no scene, resource, script, setting, export filter or file list names it, also not by folder or file name\n",
    });
  });

  it("walks JSON chains to the project root across the legacy 100-visit limit", async () => {
    const paths = ["main.tscn", ...Array.from({ length: 101 }, (_, i) => `link-${i + 1}.tscn`)];
    const root = makeProject({
      "project.godot": config,
      ...Object.fromEntries(paths.map((file, i) => {
        const next = paths[i + 1];
        return [file, next === undefined ? scene() : scene(next)];
      })),
      "unused.tres": "",
    });
    const unused = await runDeps(root, "unused", "--json");
    expect(unused.exitCode).toBe(0);
    expect(unused.stderr).toBe("");
    expect(JSON.parse(unused.stdout).files).toEqual([{ file: "res://unused.tres", bytes: 0 }]);

    const rootStep = { file: "res://main.tscn", kind: "root", reason: "project.godot: application/run/main_scene" };
    for (const depth of [99, 100, 101]) {
      const target = paths[depth]!;
      const file = `res://${target}`;
      const edges = paths.slice(1, depth + 1).map((path, i) => ({
        file: `res://${path}`, by: `res://${paths[i]}`, kind: "ext_resource", line: 3,
      })).reverse();
      const result = await runDeps(root, "why", target, "--json");
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe("");
      expect(JSON.parse(result.stdout)).toEqual({ file, used: true, chain: [...edges, rootStep] });

      const legacy = await runDeps(root, "why", target);
      expect(legacy.exitCode).toBe(0);
      expect(legacy.stderr).toBe("");
      expect(legacy.stdout).toBe(depth === 99
        ? [
          `${file} is used:`,
          ...edges.map((step) => `  ${step.file}  <- ext_resource in ${step.by}:3`),
          "  res://main.tscn  <- project.godot: application/run/main_scene",
          "",
        ].join("\n")
        : `${file} looks unused:\n  nothing the game starts with reaches ${file}: no scene, resource, script, setting, export filter or file list names it, also not by folder or file name\n`);
    }
  });

  it("returns every loaded dependency in JSON, even when text is capped at 40", async () => {
    const paths = Array.from({ length: 41 }, (_, i) => `asset-${i}.tres`);
    const root = makeProject({
      ...Object.fromEntries(paths.map((p) => [p, "x"])),
      "project.godot": config, "main.tscn": scene(...paths, "missing.tres"),
    });
    const args = ["deps", "--path", root, "of", "main.tscn"];
    const result = await runDeps(root, "of", "main.tscn", "--json");
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const data = JSON.parse(result.stdout) as { files: { file: string; bytes: number; depth: number }[] };
    expect([...data.files].sort((a, b) => a.file.localeCompare(b.file))).toEqual(
      paths.map((p) => ({ file: `res://${p}`, bytes: 1, depth: 1 })).sort((a, b) => a.file.localeCompare(b.file)),
    );
    expect(data).toMatchObject({
      file: "res://main.tscn",
      bytes: 41, byType: [{ ext: "tres", files: 41, bytes: 41 }],
      missing: [{ from: "res://main.tscn", to: "res://missing.tres", line: 44 }],
      later: { files: 0, bytes: 0 },
    });
    expect((await run(args)).output).toContain("\n  +1 more\n");
  });

  it("prints cycles to stdout even when setting a failing exit code", async () => {
    const clean = makeProject({ "project.godot": config, "main.tscn": scene() });
    const cyclic = makeProject({
      "project.godot": config, "main.tscn": scene("loop.tscn"), "loop.tscn": scene("main.tscn"),
    });
    const query = (root: string) => runDeps(root, "cycles", "--json");
    const none = await query(clean);
    expect(none.exitCode).toBe(0);
    expect(none.stderr).toBe("");
    expect(JSON.parse(none.stdout)).toEqual({ cycles: [] });
    const result = await query(cyclic);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toEqual({ cycles: [["res://loop.tscn", "res://main.tscn"]] });
    expect(await run(["deps", "--path", clean, "cycles"])).toEqual({
      output: "cycles: no scene or resource loads itself through ext_resource\n", exitCode: 0,
    });
    const text = await run(["deps", "--path", cyclic, "cycles"]);
    expect(text.exitCode).toBe(1);
    expect(text.output).toContain("  res://loop.tscn -> res://main.tscn -> res://loop.tscn\n");
  });

  it("leaves errors on stderr as plain text, with no stdout", async () => {
    const root = makeProject({ "project.godot": config, "main.tscn": scene() });
    const empty = makeProject({});
    const missingFile = "res://absent.gd does not exist in the project\n";
    const missingProject = `No project.godot found in ${empty} or its parent directories.\n`;
    for (const flags of [[], ["--json"]]) {
      for (const op of ["why", "of"]) {
        expect(await runDeps(root, op, "absent.gd", ...flags)).toEqual({ exitCode: 1, stdout: "", stderr: missingFile });
        expect(await runDeps(empty, op, "absent.gd", ...flags)).toEqual({ exitCode: 1, stdout: "", stderr: missingProject });
      }
      expect(await runDeps(empty, "cycles", ...flags)).toEqual({
        exitCode: 1, stdout: "", stderr: flags.length ? missingProject : `error: ${missingProject}`,
      });
    }
  });
});

/**
 * A stand-in for the Godot binary. It logs each call (not --version), copies the checker script it
 * is given next to the log, and either finishes at once or hangs, to test the timeout.
 */
function fakeGodot(hang = false): { bin: string; dir: string; calls: () => string[][] } {
  const dir = mkdtempSync(join(tmpdir(), "fake-godot-cli-"));
  const bin = join(dir, "godot");
  writeFileSync(
    bin,
    `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
if (args.includes("--version")) { console.log("4.7.2.stable.official.fake"); process.exit(0); }
fs.appendFileSync(path.join(${JSON.stringify(dir)}, "calls.log"), JSON.stringify(args) + "\\n");
if (${hang}) {
  setInterval(() => {}, 1000);
} else {
  const script = args.indexOf("--script");
  if (script >= 0) {
    const root = args[args.indexOf("--path") + 1];
    fs.copyFileSync(path.join(root, args[script + 1].replace("res://", "")), path.join(${JSON.stringify(dir)}, "check.gd"));
    process.stderr.write("GODOTWRIGHT_DONE 2 1\\n");
  }
  process.exit(0);
}
`,
  );
  chmodSync(bin, 0o755);
  const log = join(dir, "calls.log");
  return { bin, dir, calls: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line) as string[]) : []) };
}

/** A throwaway copy of the demo project, so the checker does not write into the fixture. */
function copyDemo(): string {
  const dir = mkdtempSync(join(tmpdir(), "godotwright-cli-demo-"));
  cpSync(DEMO, dir, { recursive: true });
  return dir;
}

describe("godotwright CLI", () => {
  it("shows help", async () => {
    const { output, exitCode } = await run(["--help"]);
    expect(exitCode).toBe(0);
    expect(output).toContain("Usage: godotwright");
    expect(output).toContain("Godot 4.7");
  });

  it("prints the package version", async () => {
    const { output, exitCode } = await run(["--version"]);
    expect(exitCode).toBe(0);
    expect(output.trim()).toBe(VERSION);
  });

  it("fails on an unknown option", async () => {
    const { exitCode } = await run(["--nope"]);
    expect(exitCode).not.toBe(0);
  });
});

describe("a path that does not exist (#197)", () => {
  it("is an error for scan, review, fix, doctor, shader and deps, never the project around it", async () => {
    const root = mkdtempSync(join(tmpdir(), "godotwright-missing-path-"));
    writeFileSync(join(root, "project.godot"), 'config_version=5\n\n[application]\nconfig/name="T"\n');
    const code = "extends Node\n\nfunc _ready() -> void:\n\tvar x := abs(-1)\n\tprint(x)\n";
    writeFileSync(join(root, "a.gd"), code);
    const folder = join(root, "scripts");
    const file = join(root, "nosuch.gd");
    const printed: string[] = [];
    const write = process.stderr.write;
    process.stderr.write = ((chunk: unknown) => (printed.push(String(chunk)), true)) as typeof process.stderr.write;
    try {
      // scan and review leave the error to the entry point, which prints it and exits with code 1.
      await expect(run(["scan", folder])).rejects.toThrow(`${folder}: no such file or directory`);
      await expect(run(["review", folder])).rejects.toThrow(`${folder}: no such file or directory`);
      await expect(run(["review", root, file])).rejects.toThrow(`${file}: no such file or directory`);
      for (const args of [["fix", folder, "--write"], ["doctor", folder, "--no-godot"], ["shader", folder, "--no-compile"], ["deps", "--path", folder, "unused"], ["migrate", file], ["usages", "x", folder]]) {
        printed.length = 0;
        expect((await run(args)).exitCode, args.join(" ")).toBe(1);
        expect(printed.join(""), args.join(" ")).toBe(`${args.includes(file) ? file : folder}: no such file or directory\n`);
      }
    } finally {
      process.stderr.write = write;
    }
    expect(readFileSync(join(root, "a.gd"), "utf8")).toBe(code);
    expect(existsSync(join(root, ".godot"))).toBe(false);
    // Paths that exist work as before: the project, and a file in it that narrows the findings.
    expect((await run(["scan", root])).output).toContain("project: T");
    expect((await run(["review", root, join(root, "a.gd")])).output).toContain("findings shown only for: res://a.gd");
  });
});

describe("godotwright doctor", () => {
  it("uses singular script and scene counts in the text summary", async () => {
    const root = mkdtempSync(join(tmpdir(), "godotwright-doctor-counts-"));
    writeFileSync(join(root, "project.godot"), 'config_version=5\n\n[application]\nconfig/name="Doctor counts"\nrun/main_scene="res://Main.tscn"\n');
    writeFileSync(join(root, "Main.gd"), "extends Node\n");
    writeFileSync(join(root, "Main.tscn"), '[gd_scene format=3]\n\n[node name="Main" type="Node"]\n');

    const { output } = await run(["doctor", root, "--no-godot"]);
    expect(output).toContain("1 script, 1 scene; Godot skipped");

    const { output: json } = await run(["doctor", root, "--no-godot", "--json"]);
    expect(JSON.parse(json)).toMatchObject({ scripts: 1, scenes: 1 });
  });
});

describe("number options", () => {
  it("review --min-score fails the gate only below the score", async () => {
    expect((await run(["review", DEMO, "--min-score", "0"])).exitCode).toBe(0);
    expect((await run(["review", DEMO, "--min-score", "101"])).exitCode).toBe(1);
  });

  it("review --min-score refuses a value that is not a number, instead of skipping the gate", async () => {
    const { output, exitCode } = await run(["review", DEMO, "--min-score", "8O"]);
    expect(exitCode).toBe(1);
    expect(output).toContain("expected a number");
  });

  it("model lint --max-triangles flags a model over the budget", async () => {
    const glb = writeGlb({ meshes: [box()] });
    const { output } = await run(["model", "lint", glb, "--max-triangles", "4", "--json"]);
    expect(JSON.parse(output).findings.map((f: { rule: string }) => f.rule)).toContain("model/triangle-budget");
  });

  it("model lint refuses a budget or score that is not a number, instead of dropping the check", async () => {
    const glb = writeGlb({ meshes: [box()] });
    const budget = await run(["model", "lint", glb, "--max-triangles", "2O000"]);
    expect(budget.exitCode).toBe(1);
    expect(budget.output).toContain("expected a number");
    const score = await run(["model", "lint", glb, "--min-score", "8O"]);
    expect(score.exitCode).toBe(1);
    expect(score.output).toContain("expected a number");
  });

  it("collector aggregate refuses a --min-installs that is not a number, instead of keeping nothing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "godotwright-reports-"));
    const { output, exitCode } = await run(["collector", "aggregate", dir, "--min-installs", "2O"]);
    expect(exitCode).toBe(1);
    expect(output).toContain("expected a number");
  });

  it("collector serve refuses a --port that is not a number", async () => {
    const { output, exitCode } = await run(["collector", "serve", "--port", "2O"]);
    expect(exitCode).toBe(1);
    expect(output).toContain("expected a number");
  });

  it("api -n limits search results, and refuses a limit that is not a number", async () => {
    const hits = JSON.parse((await run(["api", "--search", "is", "on", "floor", "-n", "3", "--json"])).output);
    expect(hits).toHaveLength(3);
    const bad = await run(["api", "--search", "is", "on", "floor", "-n", "3O"]);
    expect(bad.exitCode).toBe(1);
    expect(bad.output).toContain("expected a number");
  });
});

describe("godotwright check options", () => {
  it("runs the main scene for the frames given to --run, and keeps the project path", async () => {
    const root = copyDemo();
    const godot = fakeGodot();
    const { exitCode } = await run(["check", root, "--godot", godot.bin, "--no-import", "--run", "300"]);
    expect(exitCode).toBe(0);
    // Then Godot's log, to a temp file instead of the project's user://logs.
    expect(godot.calls().at(-1)?.slice(-4)).toEqual(["--quit-after", "300", "--log-file", expect.stringMatching(/godotwright-log-.*godot\.log$/)]);
  });

  it("refuses --run with a project path after it, instead of checking the current folder", async () => {
    const root = copyDemo();
    const godot = fakeGodot();
    const { output, exitCode } = await run(["check", "--run", root, "--godot", godot.bin]);
    expect(exitCode).toBe(1);
    expect(output).toContain("whole number of frames");
    expect(godot.calls()).toEqual([]);
  });

  it("takes --exclude repeatable, so a project path after it is still the project", async () => {
    const root = copyDemo();
    const godot = fakeGodot();
    const { exitCode } = await run(["check", "--exclude", "addons", "--exclude", "tools", root, "--godot", godot.bin, "--no-import"]);
    expect(exitCode).toBe(0);
    expect(readFileSync(join(godot.dir, "check.gd"), "utf8")).toContain('const EXCLUDE: Array[String] = ["res://addons", "res://tools"]');
  });

  it("refuses a --timeout that is not a positive number, instead of waiting without a limit", async () => {
    const root = copyDemo();
    const godot = fakeGodot();
    for (const value of ["6O", "0", "-5"]) {
      const { output, exitCode } = await run(["check", root, "--godot", godot.bin, "--timeout", value]);
      expect(exitCode, value).toBe(1);
      expect(output, value).toContain("expected a number");
    }
    expect(godot.calls()).toEqual([]);
  });

  it("stops a Godot run that hangs at --timeout and reports it", async () => {
    const root = copyDemo();
    const godot = fakeGodot(true);
    const { output, exitCode } = await run(["check", root, "--godot", godot.bin, "--no-import", "--timeout", "0.5"]);
    expect(exitCode).toBe(1);
    expect(output).toContain("check timed out");
  }, 20_000);
});

describe("--path on every command with a [path] argument", () => {
  it("means the same as the argument, and refuses two different paths", async () => {
    const byArg = await run(["scan", DEMO, "--json"]);
    const byOption = await run(["scan", "--path", DEMO, "--json"]);
    expect(byOption.exitCode).toBe(0);
    expect(byOption.output).toBe(byArg.output);
    const both = await run(["scan", DEMO, "--path", "/elsewhere"]);
    expect(both.exitCode).not.toBe(0);
    expect(both.output).toMatch(/give the path once/);
  });

  it("is on check and scan, and not added twice where a command has --path already", () => {
    const find = (names: string[]) => names.reduce<Command | undefined>((c, n) => c?.commands.find((x) => x.name() === n), createProgram());
    for (const name of [["check"], ["scan"], ["perf"], ["metrics", "complexity"]]) expect(find(name)?.options.filter((o) => o.long === "--path"), name.join(" ")).toHaveLength(1);
    expect(find(["format"])?.options.filter((o) => o.long === "--path")).toHaveLength(1);
  });
});

describe("output into a pipe that closes early", () => {
  // Needs dist/, like the other tests that start the real program; `npm run check` builds first.
  it.skipIf(process.platform === "win32" || !existsSync("dist/cli.js"))("ends without a stack trace (`model recipes boat | head -1`)", () => {
    const { stdout, stderr } = spawnSync("sh", ["-c", `"${process.execPath}" dist/cli.js model recipes boat | head -1`], { encoding: "utf8" });
    expect(stdout).toBe("{\n");
    expect(stderr).toBe("");
  });
});
