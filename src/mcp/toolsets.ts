/**
 * Tool sets and the read-only policy of the MCP server. Each tool is in exactly one set, so a client can load only
 * what it needs (`godotwright mcp --tools core,run`), which keeps the tool list it pays for in every turn small.
 */

export const TOOLSETS = {
  core: [
    "godot_scan",
    "godot_api",
    "godot_api_search",
    "godot_review",
    "godot_check",
    "godot_code",
    "godot_doctor",
    "godot_fix",
    "godot_usages",
    "godot_lessons",
    "godot_feedback",
    "godot_undo",
    "godot_checklist",
  ],
  edit: [
    "godot_rename",
    "godot_scene_edit",
    "godot_project_edit",
    "godot_resource_edit",
    "godot_migrate",
    "godot_shader",
    "godot_lesson_add",
    "godot_dream",
    "godot_format",
    "godot_uid",
    "godot_tilemap",
    "godot_animation",
    "godot_new",
    "godot_preset",
    "godot_translations",
  ],
  // The whole change, read from the files: what changed by meaning, what it reaches, the physics layers, and the API docs.
  verify: ["godot_diff", "godot_impact", "godot_merge", "godot_bisect", "godot_collisions", "godot_metrics", "godot_docs"],
  run: ["godot_test", "godot_play", "godot_debug", "godot_scenario", "godot_explore", "godot_perf", "godot_leaks", "godot_world", "godot_saves", "godot_netplay", "godot_screenshot"],
  game: ["godot_session", "godot_game", "godot_editor", "godot_logs"],
  // How the game looks, feels and sounds: judged frames, values tried live, recordings; and the game the user runs (F5).
  look: ["godot_look", "godot_tune", "godot_capture"],
  live: ["godot_live"],
  // How the game plays and sounds: controller feel in numbers, the sound pass and an SFX maker, a level played to its goal.
  playfeel: ["godot_feel", "godot_sound", "godot_playtest"],
  export: ["godot_export", "godot_export_run", "godot_deps"],
  model: [
    "godot_model_brief",
    "godot_model_identify",
    "godot_model_spec",
    "godot_model_library",
    "godot_model_build",
    "godot_model_view",
    "godot_model_lint",
    "godot_model_inspect",
    "godot_asset",
  ],
} as const satisfies Record<string, readonly string[]>;

export type Toolset = keyof typeof TOOLSETS;
export const TOOLSET_NAMES = Object.keys(TOOLSETS) as Toolset[];
export const ALL_TOOLS: readonly string[] = TOOLSET_NAMES.flatMap((s) => TOOLSETS[s]);

export class ToolsetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolsetError";
  }
}

/**
 * The tools a `--tools` list enables: set names (core, edit, verify, run, game, look, live, playfeel, export, model, all) and single tool names
 * (`godot_play`), separated by commas or spaces. Empty or unset means all. Unknown names throw, naming the valid ones.
 */
export function enabledTools(list?: string | readonly string[]): Set<string> {
  const items = (typeof list === "string" ? list.split(/[\s,]+/) : (list ?? [])).map((s) => s.trim()).filter(Boolean);
  if (items.length === 0) return new Set(ALL_TOOLS);
  const out = new Set<string>();
  for (const item of items) {
    if (item === "all") for (const tool of ALL_TOOLS) out.add(tool);
    else if (Object.hasOwn(TOOLSETS, item)) for (const tool of TOOLSETS[item as Toolset]) out.add(tool);
    else if (ALL_TOOLS.includes(item)) out.add(item);
    else if (ALL_TOOLS.includes(`godot_${item}`)) out.add(`godot_${item}`);
    else throw new ToolsetError(`unknown tool set or tool "${item}"; use ${TOOLSET_NAMES.join(", ")}, all, or tool names such as godot_play`);
  }
  return out;
}

/** Tools a read-only server leaves out: they always change project files. */
export const WRITE_ONLY_TOOLS: readonly string[] = ["godot_undo", "godot_model_build", "godot_export_run"];

const DRY_RUN_TOOLS = new Set(["godot_format", "godot_uid", "godot_tilemap", "godot_animation", "godot_preset", "godot_translations", "godot_merge", "godot_fix", "godot_rename", "godot_scene_edit", "godot_project_edit", "godot_resource_edit", "godot_migrate", "godot_asset"]);

/** The expressions a godot_debug call works out in the game: `eval`, and what follows `if` or `log` in a breakpoint. */
function debugExpressions(args: Record<string, unknown>): string[] {
  const texts = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v) => typeof v === "string") : []);
  return [...texts(args["eval"]), ...texts(args["break"]).map((b) => /\s(?:if|log)\s(.*)$/s.exec(b)?.[1] ?? "")];
}

/**
 * Why a read-only server refuses this call, or undefined when it may run. Edit tools still show their dry run;
 * only the options that write are refused.
 */
export function readOnlyRefusal(tool: string, args: Record<string, unknown>): string | undefined {
  const no = (what: string) => `read-only session: ${tool} ${what} is refused (the server was started with --read-only).`;
  if (WRITE_ONLY_TOOLS.includes(tool)) return no("writes files and");
  if (DRY_RUN_TOOLS.has(tool) && args["write"] === true) return no("with write: true") + " Leave write out to see the changes.";
  // New files are written unless write is false; a new project is always written.
  if (tool === "godot_new" && (args["op"] === "project" || args["write"] !== false)) return no("writes files and") + (args["op"] === "project" ? "" : " Pass write: false to see the file.");
  // The open editor: looking is allowed, everything that changes what it shows, saves or runs is not.
  if (tool === "godot_editor" && !["status", "selection", "inspect", "tree", "is_scanning", "errors", "ops"].includes(String(args["op"]))) return no(`op ${String(args["op"])}`);
  if (tool === "godot_scenario" && args["op"] === "save") return no("op save");
  if (tool === "godot_explore" && args["save"] === true) return no("with save: true") + " Leave save out: the report holds every repro.";
  if (tool === "godot_dream" && args["apply"] !== undefined) return no("with apply") + " Leave apply out to see the proposals.";
  if (tool === "godot_game" && ["set", "call", "eval"].includes(String(args["op"]))) return no(`op ${String(args["op"])}`);
  // Reading a variable changes nothing; a call in an expression can do anything the game and the engine can.
  if (tool === "godot_debug" && debugExpressions(args).some((e) => e.includes("("))) return no("with a function call in an expression") + " Name variables and members only.";
  // Trying a value changes the running game; save with write changes the project.
  if (tool === "godot_tune" && (["set", "reset"].includes(String(args["op"])) || args["write"] === true)) return no(args["write"] === true ? "with write: true" : `op ${String(args["op"])}`);
  if (tool === "godot_look" && args["update_baseline"] === true) return no("with update_baseline (it writes the baseline into the project)");
  if (tool === "godot_feel" && args["save"] !== undefined) return no("with save") + " Leave save out to measure.";
  if (tool === "godot_playtest" && args["save"] !== undefined) return no("with save") + " Leave save out: the report holds the recorded input.";
  if (tool === "godot_saves" && args["keep"] !== undefined) return no("with keep") + " Leave keep out to test the saves.";
  if (tool === "godot_sound" && args["write"] === true) return no("with write: true") + " Leave write out to see what it would do.";
  if (tool === "godot_live" && ["install", "uninstall", "input"].includes(String(args["op"]))) return no(`op ${String(args["op"])}`);
  // update_baseline alone writes the "auto" baseline (.godotwright/baselines/) into the project too.
  if (tool === "godot_screenshot" && (args["model"] !== undefined || args["baseline"] !== undefined || args["update_baseline"] === true))
    return no("with model, baseline or update_baseline (it writes the picture into the project)");
  return undefined;
}

/** Reads a boolean switch such as GODOTWRIGHT_READ_ONLY: 1, true, yes or on. */
export function envFlag(value: string | undefined): boolean {
  return /^(1|true|yes|on)$/i.test(value?.trim() ?? "");
}
