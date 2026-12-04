#!/usr/bin/env node
/**
 * Grades benchmark projects with real Godot (needs $GODOT and `npm run build`).
 *
 *   node bench/grade.mjs --validate          base projects must fail, reference solutions must pass
 *   node bench/grade.mjs --runs <dir>        grade agent runs in <dir>/<label>/<task>/ (run.json + files/)
 *
 * A project passes a task when its Godot behavior test passes (bench/tasks/<task>/test.gd).
 * It also records Godot errors (godotwright check) and Godotwright review numbers.
 *
 * The AAA tier (bench/aaa, the generated game "Courier") is graded 0-100 per task, pass at 80:
 *
 *   node bench/grade.mjs --set aaa --validate [--tasks a,b] [--gpu] [--godot <bin>] [--seed n]
 *       base under 40, naive under 80, solution 90 or more, two solution runs within 3 points
 *   node bench/grade.mjs --set aaa --runs <dir> [--tasks a,b]
 *
 * $AAA_IMPORT_CACHE (a folder) keeps Courier's .godot/imported between runs (CI caches it).
 */
import { spawnSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkProject, reviewProject } from "../dist/index.js";
import { loadRuns, summarize, table } from "./summarize.mjs";
import { checkAaaValidation } from "./aaa/score.mjs";
import { makeProject, makeRunProject, TASKS_DIR, taskSet, tasks } from "./tasks.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

function godot(args, cwd, timeout) {
  const result = spawnSync(process.env.GODOT, ["--headless", ...args], { cwd, encoding: "utf8", timeout });
  return { code: result.status, out: `${result.stdout ?? ""}\n${result.stderr ?? ""}`, timedOut: result.error?.code === "ETIMEDOUT" };
}

export async function grade(task, source) {
  const dir = mkdtempSync(join(tmpdir(), `bench-${task}-`));
  cpSync(source, dir, { recursive: true, filter: (p) => !p.includes(`${"/"}.godot`) });
  const benchDir = join(dir, ".godot", "bench");
  mkdirSync(benchDir, { recursive: true });
  cpSync(join(HERE, "harness.gd"), join(benchDir, "harness.gd"));
  cpSync(join(TASKS_DIR, task, "test.gd"), join(benchDir, "test.gd"));

  godot(["--path", dir, "--import"], dir, 300_000);
  const run = godot(["--path", dir, "--script", "res://.godot/bench/test.gd"], dir, 120_000);
  const checks = [...run.out.matchAll(/^BENCH_(PASS|FAIL) (.*)$/gm)].map((m) => ({ pass: m[1] === "PASS", name: m[2] }));
  const done = /^BENCH_DONE (\d+) (\d+)$/m.exec(run.out);
  const passed = checks.filter((c) => c.pass).length;
  // An engine error while the test ran fails the task even when every check passed: Godot often
  // carries on after one ("Can't change this state while flushing queries"), but the game is wrong.
  const runErrors = [...run.out.matchAll(/^(?:SCRIPT )?ERROR: (.*)$/gm)].map((m) => m[1].trim());

  let godotErrors = null;
  let godotErrorLines = [];
  try {
    const check = await checkProject(dir, { godot: process.env.GODOT, import: false, runFrames: 60, timeoutMs: 120_000 });
    godotErrors = check.errors;
    godotErrorLines = check.diagnostics.filter((d) => d.severity === "error").map((d) => `${d.file ?? ""}${d.line ? `:${d.line}` : ""} ${d.message}`);
  } catch (error) {
    godotErrorLines = [String(error)];
  }
  let review = null;
  try {
    const r = reviewProject(dir);
    review = { overall: r.overall, apiErrors: r.categories.find((c) => c.category === "api").errors, errors: r.findings.filter((f) => f.severity === "error").length };
  } catch (error) {
    review = { error: String(error) };
  }
  rmSync(dir, { recursive: true, force: true });
  return {
    task,
    pass: Boolean(done) && checks.length > 0 && passed === checks.length && runErrors.length === 0,
    passed,
    total: checks.length,
    finished: Boolean(done),
    checks,
    runErrors: runErrors.slice(0, 10),
    godotErrors,
    godotErrorLines: godotErrorLines.slice(0, 10),
    review,
    log: done ? undefined : run.out.split("\n").slice(-15).join("\n"),
  };
}

async function validate() {
  let ok = true;
  for (const task of tasks()) {
    const base = await grade(task, makeProject(task, mkdtempSync(join(tmpdir(), "base-"))));
    const solved = await grade(task, makeProject(task, mkdtempSync(join(tmpdir(), "solution-")), true));
    const good = !base.pass && solved.pass && solved.godotErrors === 0;
    ok &&= good;
    console.log(`${good ? "OK  " : "BAD "} ${task}: base ${base.passed}/${base.total}, solution ${solved.passed}/${solved.total}, solution godot errors ${solved.godotErrors}`);
    for (const c of solved.checks.filter((x) => !x.pass)) console.log(`       solution FAIL ${c.name}`);
    for (const line of solved.godotErrorLines) console.log(`       solution error ${line}`);
    for (const line of solved.runErrors) console.log(`       solution error during the test ${line}`);
    if (!solved.finished) console.log(`       solution log:\n${solved.log}`);
    if (!base.finished) console.log(`       base did not finish:\n${base.log}`);
  }
  process.exitCode = ok ? 0 : 1;
}

async function gradeRuns(root) {
  const results = [];
  for (const label of readdirSync(root).sort()) {
    const labelDir = join(root, label);
    if (!statSync(labelDir).isDirectory()) continue;
    for (const task of readdirSync(labelDir).sort()) {
      const runDir = join(labelDir, task);
      if (!existsSync(join(runDir, "run.json"))) continue;
      const project = makeRunProject(task, runDir, mkdtempSync(join(tmpdir(), `run-${task}-`)));
      const result = { label, ...(await grade(task, project)) };
      results.push(result);
      console.log(`${result.pass ? "PASS" : "FAIL"} ${label} ${task} ${result.passed}/${result.total} godot errors ${result.godotErrors}`);
      for (const c of result.checks.filter((x) => !x.pass)) console.log(`     FAIL ${c.name}`);
      for (const line of result.godotErrorLines) console.log(`     error ${line}`);
      for (const line of result.runErrors) console.log(`     error during the test ${line}`);
    }
  }
  const out = join(root, "grades.json");
  const slim = results.map(({ log, ...rest }) => rest);
  writeFileSync(out, `${JSON.stringify(slim, null, 2)}\n`);
  const summary = table(summarize(slim, loadRuns(root)));
  console.log(`wrote ${out}\n\nBENCH_TABLE_BEGIN\n${summary}\nBENCH_TABLE_END`);
  // One compact row per run, so the CI log holds every grade without the full JSON.
  for (const r of slim) {
    const failed = r.checks.filter((c) => !c.pass).map((c) => c.name.replace(/\|/g, "/")).join("; ");
    console.log(`BENCH_ROW ${[r.label, r.task, r.pass ? 1 : 0, r.passed, r.total, r.godotErrors ?? "", r.review?.errors ?? "", r.review?.overall ?? "", failed].join("|")}`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Benchmark\n\n${summary}\n`);
}

// ------------------------------------------------------------------------------------------------ AAA tier

async function aaaTools() {
  const { gradeAaa, gradeReference, prepare } = await import("./aaa/grade-aaa.mjs");
  const { hashFiles } = await import("./aaa/make-project.mjs");
  return { gradeAaa, gradeReference, prepare, hashFiles };
}

/** A folder whose .godot/imported holds Courier's imported files, made once per version of the base game. */
async function importCache(tools, options) {
  const root = process.env.AAA_IMPORT_CACHE || join(tmpdir(), "godotwright-aaa-import");
  const dir = join(root, tools.hashFiles().slice(0, 16));
  if (!existsSync(join(dir, ".godot", "imported"))) {
    const anyTask = taskSet("aaa").tasks()[0];
    const prepared = tools.prepare(anyTask, makeProject(anyTask, mkdtempSync(join(tmpdir(), "aaa-cache-")), false, "aaa"), { godot: options.godot });
    mkdirSync(join(dir, ".godot"), { recursive: true });
    cpSync(join(prepared, ".godot", "imported"), join(dir, ".godot", "imported"), { recursive: true });
    rmSync(prepared, { recursive: true, force: true });
  }
  return dir;
}

const fmt = (r) => `${r.score}${r.broken?.length ? ` (capped: ${r.broken.map((b) => b.why ?? b.metric).join(", ")})` : ""}`;

async function validateAaa(options) {
  const tools = await aaaTools();
  const cache = await importCache(tools, options);
  let ok = true;
  for (const task of options.tasks ?? taskSet("aaa").tasks()) {
    const project = (variant) => makeProject(task, mkdtempSync(join(tmpdir(), `aaa-${variant || "base"}-`)), variant, "aaa");
    const common = { godot: options.godot, gpu: options.gpu, importCache: cache, seed: options.seed };
    const ref = await tools.gradeReference(task, project("solution"), common);
    const opts = { ...common, ...ref };
    const base = await tools.gradeAaa(task, project(false), opts);
    const naive = await tools.gradeAaa(task, project("naive"), opts);
    const solution = await tools.gradeAaa(task, project("solution"), opts);
    const repeat = await tools.gradeAaa(task, project("solution"), { ...opts, seed: (options.seed ?? 1) + 1 });
    const verdict = checkAaaValidation({ base: base.score, naive: naive.score, solution: solution.score, repeat: repeat.score });
    ok &&= verdict.ok;
    console.log(`${verdict.ok ? "OK  " : "BAD "} ${task}: base ${fmt(base)}, naive ${fmt(naive)}, solution ${fmt(solution)}, repeat ${fmt(repeat)}`);
    for (const why of verdict.why) console.log(`       ${why}`);
    for (const r of [solution, repeat]) {
      for (const [k, part] of Object.entries(r.parts ?? {})) if (part.score < 1) console.log(`       solution ${k} = ${part.value} (${Math.round(part.score * 100)}%)`);
      for (const line of r.runErrors) console.log(`       solution error ${line}`);
      if (r.log) console.log(`       solution log:\n${r.log}`);
    }
    console.log(`BENCH_VALIDATE ${[task, base.score, naive.score, solution.score, repeat.score, verdict.ok ? 1 : 0].join("|")}`);
    if (ref.referenceProject) rmSync(ref.referenceProject, { recursive: true, force: true });
  }
  process.exitCode = ok ? 0 : 1;
}

async function gradeRunsAaa(root, options) {
  const tools = await aaaTools();
  const cache = await importCache(tools, options);
  const wanted = new Set(options.tasks ?? taskSet("aaa").tasks());
  const results = [];
  const refs = new Map();
  for (const label of readdirSync(root).sort()) {
    const labelDir = join(root, label);
    if (!statSync(labelDir).isDirectory()) continue;
    for (const task of readdirSync(labelDir).sort()) {
      const runDir = join(labelDir, task);
      if (!wanted.has(task) || !existsSync(join(runDir, "run.json"))) continue;
      const common = { godot: options.godot, gpu: options.gpu, importCache: cache, seed: options.seed };
      if (!refs.has(task)) refs.set(task, await tools.gradeReference(task, makeProject(task, mkdtempSync(join(tmpdir(), "aaa-ref-")), "solution", "aaa"), common));
      const project = makeRunProject(task, runDir, mkdtempSync(join(tmpdir(), `run-${task}-`)), "aaa");
      const r = await tools.gradeAaa(task, project, { ...common, ...refs.get(task) });
      const result = { label, ...r, passed: r.pass ? 1 : 0, total: 1 };
      results.push(result);
      console.log(`${r.pass ? "PASS" : "FAIL"} ${label} ${task} score ${fmt(r)}`);
      for (const line of r.runErrors) console.log(`     error ${line}`);
    }
  }
  for (const ref of refs.values()) if (ref.referenceProject) rmSync(ref.referenceProject, { recursive: true, force: true });
  const out = join(root, options.tasks ? `grades-${options.tasks.join("-")}.json` : "grades.json");
  const slim = results.map(({ log, info, ...rest }) => rest);
  writeFileSync(out, `${JSON.stringify(slim, null, 2)}\n`);
  const summary = table(summarize(slim, loadRuns(root)));
  console.log(`wrote ${out}\n\nBENCH_TABLE_BEGIN\n${summary}\nBENCH_TABLE_END`);
  for (const r of slim) {
    const capped = (r.broken ?? []).map((b) => (b.why ?? b.metric).replace(/\|/g, "/")).join("; ");
    console.log(`BENCH_ROW ${[r.label, r.task, r.pass ? 1 : 0, r.passed, r.total, "", "", "", capped, r.score].join("|")}`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## AAA benchmark\n\n${summary}\n`);
}

/** --flag value pairs; flags without a value are true. */
export function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      out[a.slice(2)] = next;
      i++;
    } else out[a.slice(2)] = true;
  }
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const args = parseArgs(process.argv.slice(2));
  if (typeof args.godot === "string") process.env.GODOT = resolve(args.godot);
  if (!process.env.GODOT) {
    console.error("Set $GODOT (or --godot) to a Godot 4.7 binary.");
    process.exit(2);
  }
  const set = args.set === true ? "default" : (args.set ?? "default");
  const options = {
    godot: process.env.GODOT,
    gpu: Boolean(args.gpu),
    seed: args.seed ? Number(args.seed) : 1,
    tasks: typeof args.tasks === "string" ? args.tasks.split(",").filter(Boolean) : undefined,
  };
  if (set === "aaa" && args.validate) await validateAaa(options);
  else if (set === "aaa" && typeof args.runs === "string") await gradeRunsAaa(args.runs, options);
  else if (args.validate) await validate();
  else if (typeof args.runs === "string") await gradeRuns(args.runs);
  else {
    console.error("usage: node bench/grade.mjs [--set aaa] --validate | --runs <dir> [--tasks a,b] [--godot <bin>] [--gpu] [--seed n]");
    process.exit(2);
  }
}
