/**
 * The server's MCP prompts: short workflows a user starts by name (a slash command in most clients). Each is a list
 * of steps; a step that names a tool is left out when that tool is not enabled, and a prompt whose needed tools are
 * missing is not registered, so a prompt never tells the model to call a tool the server does not offer.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { readOnlyRefusal } from "./toolsets.js";

interface Step {
  text: string;
  /** Left out, instead of dropping the whole prompt, when one of its tools is not enabled. */
  optional?: boolean;
}

export interface PromptSpec {
  name: string;
  title: string;
  description: string;
  /** The optional arguments, by name, with what each means. */
  args: Record<string, string>;
  /** First line; `{path}` and `{goal}` style placeholders are filled from the arguments. */
  intro: (args: Record<string, string | undefined>) => string;
  steps: Step[];
  closing: string;
}

const at = (path: string | undefined): string => (path ? ` in ${path}` : " in this project");

export const PROMPTS: PromptSpec[] = [
  {
    name: "fix-failing-check",
    title: "Fix what the Godot check reports",
    description: "Run the headless Godot check, read its diagnostics, fix the causes and check again until it is clean.",
    args: { path: "project folder, or a file or folder inside it (default: the current project)", goal: "what should work when you are done, in a sentence" },
    intro: (a) => `Make the Godot check pass${at(a["path"])}.${a["goal"] ? ` The goal: ${a["goal"]}.` : ""} Work from Godot's own diagnostics, not from guesses.`,
    steps: [
      { text: "Call godot_check on the project. Read every diagnostic with its file and line; the first error is often the cause of the ones after it." },
      { text: "For a message you do not understand, call godot_lessons with the message as `error` before you change anything.", optional: true },
      { text: "Before you write an engine class, method, property or signal, look it up with godot_api. Do not write API names from memory: Godot 3 names do not exist in Godot 4.", optional: true },
      { text: "Fix one cause at a time, with the smallest edit that removes it. Never silence an error by deleting the code that reports it or by wrapping it in a check that hides it." },
      { text: "After each edit, call godot_review with the changed files and fix every error it shows.", optional: true },
      { text: "Call godot_check again. Repeat from the first step until it reports no errors." },
    ],
    closing: "Finish with a short list: each error, its cause and the fix you made, and anything you could not fix with the reason.",
  },
  {
    name: "review-and-fix",
    title: "Review, apply the safe fixes, review again",
    description: "Run the static review, apply the mechanical fixes it can make safely, fix the remaining errors by hand and show what changed.",
    args: { path: "project folder, or a file or folder inside it (default: the current project)", goal: "what to focus on, e.g. errors only, performance, one folder" },
    intro: (a) => `Review the Godot code${at(a["path"])} and fix what the review finds.${a["goal"] ? ` Focus: ${a["goal"]}.` : ""}`,
    steps: [
      { text: "Call godot_review on the project and note the scores and the findings, errors first." },
      { text: "Call godot_fix without write to see the mechanical fixes it offers. Each is labelled safe or check: apply the safe ones with write: true, and read every fix labelled check before you accept it.", optional: true },
      { text: "Fix the remaining errors by hand, then the warnings that are real. Look up engine names with godot_api instead of guessing.", optional: true },
      { text: "For a finding that is a false alarm, do not change working code to please the review: pass its line to godot_feedback with verdict wrong.", optional: true },
      { text: "Call godot_review again with the files you changed. It reports what is fixed, what is new and what is left; fix anything new that your edits caused." },
      { text: "If Godot is installed, end with godot_check so the engine confirms the scripts and scenes still load.", optional: true },
    ],
    closing: "Report the scores before and after, the fixes applied, and the findings you left alone with the reason for each.",
  },
  {
    name: "safe-rename",
    title: "Rename or move something without breaking references",
    description: "Find every use of a name or file, preview the rename, write it and check that nothing broke.",
    args: { goal: "what to rename and to what, e.g. take_damage to apply_damage, or res://a.gd to res://actors/a.gd", path: "project folder (default: the current project)" },
    intro: (a) => `Rename safely${at(a["path"])}${a["goal"] ? `: ${a["goal"]}` : " (ask what to rename, and to what, if it was not said)"}. A rename by hand misses scene connections, node paths, groups and settings.`,
    steps: [
      { text: "Call godot_usages with the current name or res:// path. Read every use: code, scene connections, node paths, groups, project settings. If the name is also used for something unrelated, say so before you go on." },
      { text: "Call godot_rename without write: it shows the planned changes in every file. Compare the plan with the usages; a use the plan does not cover (a name built from strings at run time) must be changed by hand." },
      { text: "Call godot_rename again with write: true. A moved file keeps its .uid file." },
      { text: "Call godot_usages with the old name: only uses you kept on purpose may remain." },
      { text: "Call godot_review with the changed files and fix every error.", optional: true },
      { text: "If Godot is installed, call godot_check so the engine confirms that every scene and script still loads.", optional: true },
      { text: "If the result is wrong, call godot_undo: it puts the files back as they were before the write.", optional: true },
    ],
    closing: "Report the files changed, what you changed by hand, and the uses that could not be renamed automatically.",
  },
  {
    name: "new-feature",
    title: "Build a feature in reviewed steps",
    description: "Map the project, look the API up instead of guessing, write in small steps, then review, check and test.",
    args: { goal: "the feature to build, in a sentence or two", path: "project folder (default: the current project)" },
    intro: (a) => `Build a new feature${at(a["path"])}${a["goal"] ? `: ${a["goal"]}` : " (ask what it should do if it was not said)"}. Fit it into the project as it is.`,
    steps: [
      { text: "Call godot_scan once: the scenes, scripts, signals, autoloads and input actions that exist. Reuse them; do not add a second way to do what the project already does." },
      { text: "Before each engine class, method, property or signal you plan to use, call godot_api (or godot_api_search when you do not know the name). Never write Godot API from memory.", optional: true },
      { text: "Write the feature in small steps, with static types (var x: int, func f() -> void). Pass new GDScript to godot_review as code with its file before you save it, and fix every error." },
      { text: "After each edit, call godot_review with the changed files." },
      { text: "When the edits are done, call godot_impact: the scenes and tests your change reaches, and the checks to run for it.", optional: true },
      { text: "If Godot is installed, call godot_check and fix what it reports.", optional: true },
      { text: "If the project has tests, call godot_test, and add a test for the new behaviour where tests exist.", optional: true },
    ],
    closing: "Finish with what you built, the files you added or changed, how you checked it, and what is still open.",
  },
  {
    name: "port-godot3",
    title: "Port Godot 3 code to Godot 4",
    description: "Run the migration report, write the mechanical rewrites, resolve what needs a hand and check the result.",
    args: { path: "project folder, or a file or folder inside it (default: the current project)", goal: "what matters most, e.g. keep behaviour identical, only scripts under res://enemies" },
    intro: (a) => `Port the Godot 3 code${at(a["path"])} to Godot 4.${a["goal"] ? ` Note: ${a["goal"]}.` : ""} Let the migration do the mechanical part; do not rename things one at a time by hand.`,
    steps: [
      { text: "Call godot_migrate without write: the report lists every rewrite it can make and every place that needs a hand. Read it fully first." },
      { text: "Call godot_migrate with write: true. It rewrites GDScript, C# and shaders where the change is certain and leaves a TODO where it is not." },
      { text: "Resolve the manual items one at a time. For each Godot 3 name, call godot_api: it gives the Godot 4 name and signature. Typical ones: yield to await, connect with a Callable, setget to set and get blocks, move_and_slide without arguments, tweens made with create_tween().", optional: true },
      { text: "Call godot_review on the project. Godot 3 leftovers show as errors with the Godot 4 form in the message; fix every one." },
      { text: "If Godot is installed, call godot_check: it imports the project and loads every script and scene in Godot 4. Fix what it reports and run it again until it is clean.", optional: true },
      { text: "If a write made things worse, call godot_undo and take a smaller step.", optional: true },
    ],
    closing: "Report what was rewritten, what you resolved by hand, and what still needs a decision from the user.",
  },
  {
    name: "performance-pass",
    title: "Measure, fix and measure again",
    description: "Measure a scene's frame times, find the cause in the code, change one thing at a time and prove the gain.",
    args: { path: "the scene to measure (res://...), or the project folder for its main scene", goal: "the target, e.g. 60 fps on the main level, no stutter when enemies spawn" },
    intro: (a) => `Make the game faster${at(a["path"])}.${a["goal"] ? ` Target: ${a["goal"]}.` : ""} Measure first; a change without a measurement before and after does not count.`,
    steps: [
      { text: "Call godot_perf on the scene: frame times (p50, p95, p99) against the budget, the slowest frames and what they were doing. Keep these numbers as the baseline." },
      { text: "Call godot_review with categories: [\"performance\"] for what the code shows without running: work done every frame, loads in loops, node lookups in _process." },
      { text: "Call godot_metrics with op complexity to find the heaviest functions, and op stats for the heaviest scenes.", optional: true },
      { text: "Pick the one cause the measurement points at. Look up any engine call you change with godot_api. Make that one change, and nothing else.", optional: true },
      { text: "Call godot_perf again with the same arguments: it reports the change since the last run. Keep the change only when the numbers improved; otherwise revert it and try the next cause." },
      { text: "If memory or the node count grows over time, call godot_leaks on the scene: it shows what is left behind each cycle and where it was made.", optional: true },
      { text: "Repeat until the target holds, then call godot_review on the changed files so the faster code is still correct." },
    ],
    closing: "Report the numbers before and after for each change you kept, and what you tried that did not help.",
  },
  {
    name: "playtest",
    title: "Let a monkey play it, fix what breaks",
    description: "Explore the running game with seeded random input, fix each failure from its smallest repro, and keep the repros as tests.",
    args: { path: "the scene to start in (res://...), or the project folder for its main scene", goal: "what must always be true while playing, e.g. the player's health never goes below 0" },
    intro: (a) => `Find what breaks the game when somebody really plays it${at(a["path"])}.${a["goal"] ? ` It must always hold: ${a["goal"]}.` : ""} Your own test runs only cover what you thought of; seeded random input finds the rest.`,
    steps: [
      { text: "Call godot_explore with op plan (no Godot needed): the inputs it would press, and actions the code reads that the Input Map lacks. Fix those first." },
      { text: "Call godot_scan for the nodes and their properties, and write what must always be true as `always` claims (\"Player.health >= 0\").", optional: true },
      { text: "Call godot_explore with those claims and save: true. Each different error, crash, hang or broken claim comes back once, with the frame, the scene and the smallest input that does it." },
      { text: "Take the first finding. Read the code at its file and line and along its call chain; look up any engine call you change with godot_api.", optional: true },
      { text: "Fix the cause: a null check that hides a node freed too early is not a fix. Then call godot_explore with op replay and the finding's input, frames and seed until it runs clean." },
      { text: "Call godot_review on the files you changed and fix every error.", optional: true },
      { text: "Repeat for the next finding. Then call godot_explore with op replay (no input) to run every kept repro, and op run with new seeds (seed: 100) to look further." },
    ],
    closing: "Report each failure with its smallest input and the fix, which seeds ran clean in the end, and what random input cannot reach (typing, dragging, aiming).",
  },
];

const TOOL = /\bgodot_[a-z_]+/g;
const toolsIn = (text: string): string[] => [...text.matchAll(TOOL)].map((m) => m[0]);

/**
 * Whether a step can be done: every tool it names is enabled and, on a read-only server, none of them is called the
 * way the step says (`write: true`, `save: true`, a tool that only writes) in a form the server refuses.
 */
function stepWorks(text: string, enabled: ReadonlySet<string>, readOnly: boolean): boolean {
  const tools = toolsIn(text);
  if (!tools.every((t) => enabled.has(t))) return false;
  if (!readOnly) return true;
  const args = { ...(/\bwrite: true\b/.test(text) ? { write: true } : {}), ...(/\bsave: true\b/.test(text) ? { save: true } : {}) };
  return tools.every((t) => readOnlyRefusal(t, args) === undefined);
}

/**
 * The steps of a prompt for the enabled tools, or undefined when a step it cannot do without names a missing tool or,
 * on a read-only server, a write the server refuses.
 */
export function promptSteps(spec: PromptSpec, enabled: ReadonlySet<string>, readOnly = false): string[] | undefined {
  const out: string[] = [];
  for (const step of spec.steps) {
    if (stepWorks(step.text, enabled, readOnly)) out.push(step.text);
    else if (!step.optional) return undefined;
  }
  return out;
}

/** The text of a prompt: the intro, the numbered steps and the closing line. */
export function renderPrompt(spec: PromptSpec, enabled: ReadonlySet<string>, args: Record<string, string | undefined> = {}, readOnly = false): string | undefined {
  const steps = promptSteps(spec, enabled, readOnly);
  if (!steps) return undefined;
  const clean = Object.fromEntries(Object.entries(args).map(([k, v]) => [k, v?.trim() ? v.trim().slice(0, 500) : undefined]));
  return [spec.intro(clean), "", ...steps.map((s, i) => `${i + 1}. ${s}`), "", spec.closing].join("\n");
}

/** Registers the prompts whose tools are enabled (and, read-only, whose required steps write nothing); returns their names. */
export function registerPrompts(server: McpServer, enabled: ReadonlySet<string>, readOnly = false): string[] {
  const names: string[] = [];
  for (const spec of PROMPTS) {
    if (!promptSteps(spec, enabled, readOnly)) continue;
    const argsSchema = Object.fromEntries(Object.entries(spec.args).map(([name, description]) => [name, z.string().optional().describe(description)]));
    server.registerPrompt(spec.name, { title: spec.title, description: spec.description, argsSchema }, (args: Record<string, string | undefined>) => ({
      description: spec.description,
      messages: [{ role: "user" as const, content: { type: "text" as const, text: renderPrompt(spec, enabled, args, readOnly) ?? "" } }],
    }));
    names.push(spec.name);
  }
  return names;
}
