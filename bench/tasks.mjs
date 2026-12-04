/** Shared helpers for the benchmark: task sets, task lists and project setup. */
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureProject } from "./aaa/make-project.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const TASKS_DIR = join(HERE, "tasks");
export const BASE_PROJECT = join(HERE, "..", "test", "fixtures", "demo");
export const AAA_TASKS_DIR = join(HERE, "aaa", "tasks");

/** Rounds 1-2: small tasks on the demo fixture, graded pass/fail by test.gd. */
const defaultSet = {
  name: "default",
  tasksDir: TASKS_DIR,
  baseProject: () => BASE_PROJECT,
  tasks: () => readdirSync(TASKS_DIR).filter((t) => existsSync(join(TASKS_DIR, t, "test.gd"))).sort(),
};

/** The AAA tier: multi-step tasks on the generated game "Courier", graded 0-100 by probe.gd and grade.json. */
const aaaSet = {
  name: "aaa",
  tasksDir: AAA_TASKS_DIR,
  baseProject: () => ensureProject(),
  tasks: () => readdirSync(AAA_TASKS_DIR).filter((t) => existsSync(join(AAA_TASKS_DIR, t, "probe.gd"))).sort(),
};

export function taskSet(name = "default") {
  if (name === "aaa") return aaaSet;
  if (name === "default" || !name) return defaultSet;
  throw new Error(`unknown task set ${name} (default or aaa)`);
}

export const tasks = () => defaultSet.tasks();

const skipGenerated = (src) => !src.split(sep).includes(".godot") && !src.endsWith(`${sep}.generated`);

/**
 * Copies the base project plus the task's starting files. `variant` adds the reference solution (true or
 * "solution") or, in the AAA tier, the plausible wrong answer ("naive"). AAA tasks also get their reference material
 * in res://reference/ (with a .gdignore, so Godot does not import it).
 */
export function makeProject(task, dir, variant = false, set = "default") {
  const s = taskSet(set);
  cpSync(s.baseProject(), dir, { recursive: true, filter: skipGenerated });
  const taskDir = join(s.tasksDir, task);
  const files = join(taskDir, "files");
  if (existsSync(files)) cpSync(files, dir, { recursive: true });
  if (s.name === "aaa" && existsSync(join(taskDir, "reference"))) {
    cpSync(join(taskDir, "reference"), join(dir, "reference"), { recursive: true });
    writeFileSync(join(dir, "reference", ".gdignore"), "");
  }
  const which = variant === true ? "solution" : variant || null;
  if (which) cpSync(join(taskDir, which), dir, { recursive: true });
  return dir;
}

/** Rebuilds an agent's result: the task's starting project plus the files the agent changed. */
export function makeRunProject(task, runDir, dir, set = "default") {
  makeProject(task, dir, false, set);
  const files = join(runDir, "files");
  if (existsSync(files)) cpSync(files, dir, { recursive: true });
  const run = JSON.parse(readFileSync(join(runDir, "run.json"), "utf8"));
  for (const file of run.deleted ?? []) rmSync(join(dir, file), { force: true });
  // The AAA reference material is the task's, whatever the agent did to its copy.
  const s = taskSet(set);
  const reference = join(s.tasksDir, task, "reference");
  if (s.name === "aaa" && existsSync(reference)) {
    rmSync(join(dir, "reference"), { recursive: true, force: true });
    cpSync(reference, join(dir, "reference"), { recursive: true });
    writeFileSync(join(dir, "reference", ".gdignore"), "");
  }
  return dir;
}
