import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  posix,
  relative,
  resolve,
  sep,
} from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type { ServerNotification, ServerRequest } from "@modelcontextprotocol/sdk/types.js";
import { withRun, type RunContext } from "../check/progress.js";
import { protectFrom } from "../project/protect.js";
import { z } from "zod";
import { chooseArchetype } from "../archetype/check.js";
import { briefFor } from "../archetype/brief.js";
import { formatChecked, formatIdentify } from "../archetype/format.js";
import { identify } from "../archetype/identify.js";
import { loadLibrary } from "../archetype/library.js";
import { GodotApi } from "../api/api.js";
import { formatLookup, formatSearch, formatVersionDiff } from "../api/format.js";
import { apiFor } from "../api/project-api.js";
import {
  checkLearning,
  lookupLearning,
  reviewLearningAsync,
} from "../learn/hooks.js";
import { formatMigration, migrateProject, migrateProjectChecked } from "../migrate/migrate.js";
import { formatShaderReport, shaderReport } from "../shader/shader.js";
import { FIXABLE_RULES, fixProject, formatFix } from "../fix/fix.js";
import { doctorProject, formatDoctor } from "../doctor/doctor.js";
import { findUsages, formatUsages } from "../usages/usages.js";
import {
  RenameError,
  formatRename,
} from "../rename/rename.js";
import { renameAnywhere } from "../rename/csharp.js";
import { formatDelta, reviewDelta } from "../review/delta.js";
import {
  currentLearning,
  parseFindingLine,
  recordFeedback,
} from "../learn/learn.js";
import { bundledLearning } from "../learn/bundled.js";
import { readLearning } from "../learn/store.js";
import {
  findGaps,
  formatGaps,
  formatLesson,
  formatLessons,
} from "../lessons/format.js";
import { lessonHintsForMessages, lessonHintsForRules } from "../lessons/hints.js";
import { isTopic } from "../lessons/library.js";
import {
  addLocalLesson,
  LessonError,
  recordLessonFeedback,
  recordShown,
} from "../lessons/local.js";
import { projectNames } from "../lessons/names.js";
import { applyDream, DreamError, dream, formatApply, formatDream, markDreamed, parseSince } from "../dream/dream.js";
import {
  findLesson,
  lessonsForError,
  lessonsForRule,
  searchLessons,
  type LessonHit,
} from "../lessons/search.js";
import { LESSON_TOPICS } from "../lessons/types.js";
import { allKinds } from "../build/generators/index.js";
import { formatAsset, formatAssetList, formatOverview } from "../library/format.js";
import { getAsset, libraryOverview, loadAssetLibrary, searchAssets } from "../library/library.js";
import { buildModel } from "../build/run.js";
import { EXAMPLE_SPEC, SPEC_HELP } from "../build/spec-help.js";
import { loadContract } from "../model/contract.js";
import { formatModelInfo, formatModelReport } from "../model/format.js";
import { ModelError } from "../model/gltf.js";
import { inspectModel } from "../model/inspect.js";
import { lintModelFile } from "../model/lint.js";
import { ASSET_RULES, checkAsset, fixAsset, formatAssetCheck, formatAssetFix } from "../model/asset.js";
import { viewModel } from "../model/view.js";
import { compareGodot, formatCompare } from "../check/compare.js";
import { GodotNotFoundError } from "../check/godot.js";
import { formatDiagnostic } from "../check/log.js";
import { findProjectRoot, listProjectFiles } from "../project/files.js";
import { formatControls, formatFinding } from "../review/format.js";
import { checkView, countsInAll, filesOnly, inView, narrowsKinds, showsInfos, viewLabel, SEVERITIES, type FindingView } from "../review/control.js";
import { breathe, reviewScope, type ReviewReport } from "../review/review.js";
import { CATEGORIES, RULES, type Category, type Severity } from "../review/rules.js";
import { formatProjectMap, plural, type Detail } from "../scan/format.js";
import { ProjectNotFoundError, scanProject } from "../scan/scan.js";
import {
  ScreenshotError,
  VIEWS,
  formatScreenshot,
  takeScreenshot,
  type View,
} from "../screenshot/screenshot.js";
import { PlayError, formatPlay, playScene } from "../play/play.js";
import { ProtectedPathError } from "../project/protect.js";
import { explore, loadRepros, replayRepros } from "../explore/explore.js";
import { formatExplore, formatReplay, formatRepros } from "../explore/format.js";
import { ExploreError, formatPlan, planExplore } from "../explore/plan.js";
import { formatLeaks, leakScene } from "../perf/leaks.js";
import { formatPerf, perfScene } from "../perf/perf.js";
import { formatGame, formatStart } from "../session/format.js";
import { formatGameLog, logProblem, waitGameLog } from "../logs/logs.js";
import { checkExport, formatExportCheck } from "../export/export.js";
import { patchExport } from "../export/patch.js";
import { formatExportRun, inspectPack, runExport, smokePack } from "../export/run.js";
import { CODE_OPS, CodeError, codeIntel, formatCode } from "../lsp/code.js";
import { LanguageServerError } from "../lsp/server.js";
import { shaderSummary } from "../shaders/shaders.js";
import { formatJournal, formatUndo, readJournal, undoJournal } from "../journal/journal.js";
import { depsGraph } from "../deps/graph.js";
import { depsOf, formatCycles, formatDepsOf, formatUnused, formatWhy, sceneCycles, unusedFiles, whyUsed } from "../deps/deps.js";
import { bisectProject, formatBisect } from "../bisect/bisect.js";
import { debugScene, formatDebug } from "../debug/debug.js";
import { DebugLinkError } from "../debug/link.js";
import { DEBUG_OPS, debugSession, startDebugSession } from "../debug/session.js";
import { diffProject, formatDiff } from "../diff/diff.js";
import { formatMergeReport, mergeProject } from "../merge/project.js";
import { formatFormatReport, formatProjectAll } from "../format/project.js";
import { formatUidSync, syncUids } from "../uid/sync.js";
import { addonState, editorCall, EditorBridgeError, EditorInstallError, EDITOR_OP_NAMES, formatAddonState, formatEditorOps, formatEditorResult, formatInstall, formatUninstall, installAddon, LIVE_ADDON, uninstallAddon } from "../editor/index.js";
import { capture, formatCapture } from "../capture/capture.js";
import { feel, FEEL_PROBES, FeelError } from "../feel/feel.js";
import { formatFeel } from "../feel/format.js";
import { GENRES, FeelConfigError } from "../feel/targets.js";
import { formatSound, sound, SoundError } from "../sound/sound.js";
import { PRESETS } from "../sound/synth.js";
import { WireError } from "../sound/wire.js";
import { playtest, PlaytestError } from "../playtest/playtest.js";
import { formatPlaytest } from "../playtest/format.js";
import { formatLive, live } from "../live/live.js";
import { checkLook, formatLook, look } from "../look/look.js";
import { formatTune, tune } from "../tune/tune.js";
import { AnimationError, editAnimation, formatAnimationPlan, formatAnimationReport, readAnimations, type AnimationEditArgs } from "../animation/animation.js";
import { complexityReport, formatComplexity } from "../metrics/complexity.js";
import { formatSignals, formatSignalsMermaid, signalFlow } from "../metrics/signals.js";
import { formatStats, projectStats } from "../metrics/stats.js";
import { ScaffoldError } from "../scaffold/error.js";
import { EXPORT_PLATFORMS, exportPreset, formatExportPreset } from "../scaffold/presets.js";
import { formatNewProject, installedRelease, newProject } from "../scaffold/project.js";
import { formatNewScript, formatNewShader, newScript, newShader, SCRIPT_TEMPLATES, SHADER_KINDS } from "../scaffold/script.js";
import { formatTranslations, translations } from "../scaffold/translations.js";
import { editTilemap, formatTilemapPlan, formatTilemapReport, readTilemap, TilemapError, type TilemapEditArgs } from "../tilemap/tilemap.js";
import { formatImpact, impactOf } from "../impact/impact.js";
import { collisionMap, formatBetween, formatBits, formatCollisions } from "../collisions/collisions.js";
import { LEAN_NOTE, checkArgs, findTool, help, leanDescription, unknownTool, type LeanTool } from "./lean.js";
import { gameRequest, newDiagnostics, readSession, reloadScripts, startSession, stepPayload, stopSession } from "../session/session.js";
import {
  ScenarioError,
  formatClaims,
  formatScenarioList,
  formatScenarios,
  judgeClaims,
  loadScenarios,
  parseExpectation,
  pickScenarios,
  runScenario,
  sampledWatches,
  saveScenario,
  scenarioData,
} from "../ci/scenario.js";
import {
  TestRunError,
  formatTests,
  runTests,
  testsPassed,
} from "../test/run.js";
import {
  SceneError,
  editScene,
  formatScenePlan,
  type SceneEdit,
} from "../scene/edit.js";
import {
  ResourceEditError,
  editResource,
  formatResourcePlan,
  planFailed,
} from "../resource/edit.js";
import { OPS as RESOURCE_OPS, toOps } from "../resource/types.js";
import {
  SettingsError,
  editProjectSettings,
  formatSettingsPlan,
  type SettingsEdit,
} from "../settings/edit.js";
import { NEWEST_GODOT, VERSION } from "../version.js";
import { WORLD_RULES, type WorldRule } from "../world/audit.js";
import { formatWorld, WorldError, worldReport } from "../world/world.js";
import { formatSaves, savesReport } from "../saves/saves.js";
import { formatNetplay, netplayReport } from "../netplay/netplay.js";
import { renderInstructions } from "./instructions.js";
import { CheckOutput, DoctorOutput, ExploreOutput, ReviewOutput, TestOutput, checkData, compareData, doctorData, exploreData, exploreListData, explorePlanData, exploreReplayData, reviewData, testData } from "./structured.js";
import { ALL_TOOLS, WRITE_ONLY_TOOLS, enabledTools, readOnlyRefusal } from "./toolsets.js";
import { capAnswer } from "./cap.js";
import { strictParams } from "./strict.js";
import { DocsError, projectDocs } from "../docs/docs.js";
import { formatClassMarkdown, formatIndexMarkdown, formatUndocumented, onlyUndocumented } from "../docs/format.js";
import { registerPrompts } from "./prompts.js";

export type Tier = "cheap" | "premium";

export interface ServerOptions {
  /** Directory the tools work in when no path is given (default: the working directory). */
  root?: string;
  /** cheap: short output and strict step-by-step guidance. premium: full detail. */
  tier?: Tier;
  /** Godot binary for godot_check. */
  godot?: string;
  /** Base projects the project is laid over (a mod over a game). */
  base?: string[];
  /** File lists of the shipped game (e.g. a .pck manifest). */
  baseFiles?: string[];
  /** Tool sets and tool names to offer (see TOOLSETS; default all). */
  tools?: string | readonly string[];
  /** Leave out the tools that always write, and refuse the write options of the others. */
  readOnly?: boolean;
  /**
   * Offer two tools instead of all of them: `godot` runs any tool by name and `godot_help` gives a tool's
   * parameters. The tool list the model pays for on every turn shrinks by about 95%.
   */
  lean?: boolean;
}

interface Profile {
  detail: Detail;
  /** Max review findings shown. */
  findings: number;
  /** Include info-level findings. */
  infos: boolean;
}

const PROFILES: Record<Tier, Profile> = {
  cheap: { detail: "brief", findings: 15, infos: false },
  premium: { detail: "full", findings: 200, infos: true },
};

const text = (value: string) => ({
  content: [{ type: "text" as const, text: value }],
});
const failure = (value: string) => ({
  content: [{ type: "text" as const, text: value }],
  isError: true,
});
type Extra = RequestHandlerExtra<ServerRequest, ServerNotification>;

/** The run context of a tool call: its cancel signal, and progress notifications when the client asked for them. */
function runContext(extra: Extra): RunContext {
  const token = extra._meta?.progressToken;
  if (token === undefined) return { signal: extra.signal };
  let progress = 0;
  return {
    signal: extra.signal,
    onProgress: (message) => {
      if (extra.signal.aborted) return;
      extra
        .sendNotification({ method: "notifications/progress", params: { progressToken: token, progress: ++progress, message } })
        .catch(() => undefined);
    },
  };
}

/** A result with its structured form next to the text; an error result when `ok` is false. */
const result = <T extends { ok: boolean }>(value: string, data: T, error = !data.ok) => ({
  content: [{ type: "text" as const, text: value }],
  structuredContent: data as T & Record<string, unknown>,
  ...(error ? { isError: true } : {}),
});

export function createServer(options: ServerOptions = {}): McpServer {
  const tier: Tier = options.tier ?? "cheap";
  if (!Object.hasOwn(PROFILES, tier))
    throw new Error(`tier must be cheap or premium, got "${tier}"`);
  const profile = PROFILES[tier];
  const base = resolve(options.root ?? process.cwd());
  // The "protect" lists of the default project's godotwright.json count for every write the tools make.
  protectFrom(base);

  /** Resolves a tool path: absolute, `res://...` (inside the project) or relative to the root. */
  const where = (path?: string): string => {
    if (!path) return base;
    if (path.startsWith("res://")) {
      const project = findProjectRoot(base) ?? base;
      return join(project, path.slice("res://".length));
    }
    return isAbsolute(path) ? path : resolve(base, path);
  };

  const enabled = enabledTools(options.tools);
  if (options.readOnly) for (const name of WRITE_ONLY_TOOLS) enabled.delete(name);
  const server = new McpServer(
    { name: "godotwright", title: "Godotwright", version: VERSION },
    { instructions: `${options.lean ? `${LEAN_NOTE}\n` : ""}${renderInstructions(tier, enabled, options.readOnly === true)}` },
  );
  // Registers a tool only when its set is enabled; a read-only server refuses the options that write. Every call
  // runs in a run context: Godot runs it starts report progress (when the client sent a progressToken) and are
  // stopped, with what they started, when the client cancels the call.
  const registerTool = server.registerTool.bind(server);
  // Lean mode keeps the tools here instead of in the tool list; `godot` runs them.
  const leanTools = new Map<string, LeanTool>();
  const tool = ((name: string, config: never, cb: (args: Record<string, unknown>, extra: Extra) => unknown) => {
    if (!ALL_TOOLS.includes(name)) throw new Error(`${name} is in no tool set (src/mcp/toolsets.ts)`);
    if (!enabled.has(name)) return undefined;
    const run = async (args: Record<string, unknown>, extra: Extra) => {
      const why = options.readOnly ? readOnlyRefusal(name, args ?? {}) : undefined;
      if (why) return failure(why);
      const answer = await withRun(runContext(extra), async () => cb(args, extra));
      // A tool that worked without a pause has not yet seen what arrived meanwhile: let a `notifications/cancelled`
      // for this call in, so its answer is dropped instead of sent.
      await breathe();
      // No answer is bigger than a client can take: cut at a line, with the totals and how to get the rest (cap.ts).
      return capAnswer(name, answer, { ...(typeof args?.offset === "number" ? { offset: args.offset } : {}) });
    };
    if (options.lean) {
      const c = config as { title?: string; description?: string; inputSchema?: Record<string, z.ZodType> };
      leanTools.set(name, { name, title: c.title ?? name, description: c.description ?? "", shape: c.inputSchema ?? {}, run: run as never });
      return undefined;
    }
    // Strict parameters: an argument the tool does not have is refused by name (see strict.ts).
    const shape = (config as { inputSchema?: Record<string, z.ZodType> }).inputSchema ?? {};
    return registerTool(name, { ...(config as object), inputSchema: strictParams(name, shape) } as never, run as never);
  }) as typeof server.registerTool;

  const apiTargetParam = z.string().optional().describe("Godot release, e.g. 4.5 (default: the project's)");
const detailParam = z
    .enum(["brief", "full"])
    .optional()
    .describe(
      `brief (capped lists) or full (everything); default ${profile.detail}`,
    );
  const pathParam = z
    .string()
    .optional()
    .describe(
      "project folder, or a file or folder inside it (relative to the server's folder; default: the current project)",
    );
  const offsetParam = z.number().int().min(0).optional().describe("for an answer that was truncated: the line to go on from (the answer names it)");
  const readOnly = {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  };
  // These tools answer from the project but record counters in the local learning file.
  const writesLearning = {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  };

  tool(
    "godot_scan",
    {
      title: "Map the Godot project",
      description:
        "Map a Godot 4 project from its files, without running Godot: scenes with node trees, scripts with class_name, signals, functions and exports, autoloads, input actions, key settings, and broken references. Call this first in a project, and again after large changes. For one name use godot_usages; for engine classes use godot_api. `detail` brief gives one line per scene and script; full adds node trees with line numbers, signal connections, input events and settings. Read-only. Returns an error when there is no project.godot at or above `path`.",
      inputSchema: { path: pathParam, detail: detailParam, offset: offsetParam },
      annotations: readOnly,
    },
    async ({ path, detail }) =>
      guard(() =>
        text(
          formatProjectMap(
            scanProject(where(path), {
              base: options.base,
              baseFiles: options.baseFiles,
            }),
            detail ?? profile.detail,
          ),
        ),
      ),
  );

  tool(
    "godot_api",
    {
      title: "Look up the Godot API",
      description:
        "Exact lookup in the official Godot class reference, offline, as the project's Godot version (4.0 to 4.8) has it: `Class`, `Class.member`, `Class.Enum.VALUE`, `@annotation` or a global function. A class gives its parents, properties with defaults, methods, signals and enums; a member its exact signature and description, found through inheritance. Use it before calling any engine API you are not sure about; without the exact name, godot_api_search first. An unknown name is an error with close matches, the Godot 4 name of a Godot 3 one, or the later release that brought it. `changes:4.7..4.8` (or `changes:4.7..4.8:Image`) lists what differs between two releases. Changes no project files; lookups count in the local learning file (GODOTWRIGHT_LEARN=0: off).",
      inputSchema: {
        query: z
          .string()
          .describe(
            "e.g. CharacterBody2D.move_and_slide, Node.ready, @export_range, lerp, Tween",
          ),
        target: apiTargetParam,
        detail: detailParam,
      },
      annotations: writesLearning,
    },
    async ({ query, target, detail }) =>
      guard(() => {
        if (/^changes:/i.test(query.trim())) {
          const diff = formatVersionDiff(query, detail ?? profile.detail);
          return diff.ok ? text(diff.text) : failure(diff.text);
        }
        const api = apiFor(target, base);
        const { result, hints } = lookupLearning(api, query);
        const out = formatLookup(api, result, detail ?? profile.detail, hints);
        return result.entries.length ? text(out) : failure(out);
      }),
  );

  tool(
    "godot_api_search",
    {
      title: "Search the Godot API",
      description:
        "Search the class reference of the project's Godot version offline by words: names, keywords and descriptions, best matches first. Use it when you know what you need but not its name ('raycast 3d', 'change scene'), then godot_api on the best match. For your own project's names: godot_usages. One line per match with its kind and signature, or 'no matches'. Read-only.",
      inputSchema: {
        target: apiTargetParam,
        query: z
          .string()
          .describe("words, e.g. 'raycast 3d', 'change scene', 'is on floor'"),
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe("max results (default 10)"),
      },
      annotations: readOnly,
    },
    async ({ query, target, limit }) =>
      guard(() => {
        const api = apiFor(target, base);
        return text(formatSearch(api, api.search(query, limit ?? 10)));
      }),
  );

  tool(
    "godot_review",
    {
      title: "AAA review",
      description:
        "Static AAA review, no Godot needed: API correctness (Godot 3 code, unknown classes, members and signals, argument counts, input actions), performance, code quality, structure. A 0-100 score per category, then one line per finding (`res://file.gd:12: error [rule] message`); `detail` full adds fixes. `files`, `rules`, `categories`, `severities` narrow the list, not the scores. `code` + `file`: review unsaved GDScript. `only_new` in a fix loop: new findings in full, seen ones short, the number fixed. API names and signatures are those of the project's Godot version; `target` checks against another one (what breaks in 4.8?). Writes nothing in the project (the last review and rule counts go to Godotwright's state folder; a read-only server does not keep the review). Keep a finding on purpose: `# godotwright-ignore: rule-id` on its line or the one above, or godotwright.json review.rules {id: off|error|warning|info}; counted in `ignored`. Engine-only errors: godot_check; all rules: godot_checklist.",
      inputSchema: {
        path: pathParam,
        files: z
          .array(z.string())
          .optional()
          .describe("res:// files"),
        rules: z.array(z.string()).optional().describe("e.g. api/infer-variant"),
        categories: z.array(z.enum(CATEGORIES as [Category, ...Category[]])).optional(),
        severities: z.array(z.enum(SEVERITIES as [Severity, ...Severity[]])).optional(),
        code: z
          .string()
          .optional()
          .describe("unsaved GDScript for `file`"),
        file: z
          .string()
          .optional()
          .describe("res:// path of `code` (required with it)"),
        only_new: z
          .boolean()
          .optional()
          .describe("only what changed since the last review"),
        target: z
          .string()
          .optional()
          .describe("release to check against, 4.0 to 4.8 (default: the project's)"),
        from: z
          .string()
          .optional()
          .describe("release it comes from (default: as saved)"),
        include_addons: z
          .boolean()
          .optional()
          .describe("also review res://addons/ (always for files there)"),
        detail: detailParam,
      },
      outputSchema: ReviewOutput,
      annotations: writesLearning,
    },
    async ({ path, files, rules, categories, severities, code, file, only_new, target: targetVersion, from, include_addons, detail }, extra) =>
      guardAsync(async () => {
        if (code !== undefined && !file)
          return failure("Pass `file` (a res:// path) together with `code`.");
        const target = file ? resPath(file) : undefined;
        const overrides =
          code !== undefined && target ? { [target]: code } : undefined;
        const dir = where(path);
        const focus = [...(files ?? []), ...(target ? [target] : [])].map(
          resPath,
        );
        // Rules, categories and severities narrow what is shown, like files; a rule id that does not exist is an error.
        const view: FindingView = { files: focus, rules: rules ?? [], categories: categories ?? [], severities: severities ?? [] };
        checkView(view);
        // Addons are left out of a project review, but a file named there is reviewed (only that one): "no errors" for
        // a file that was never looked at is a false all-clear.
        const scope = { includeAddons: include_addons === true, alsoInScope: focus.filter(inAddons) };
        // In slices, so a ping or another call is answered while a big project is reviewed, and a cancel stops it.
        const report = await reviewLearningAsync(dir, {
          base: options.base,
          baseFiles: options.baseFiles,
          overrides,
          ...scope,
          ...(targetVersion ? { target: targetVersion } : {}),
          ...(from ? { from } : {}),
        }, extra.signal);
        const missing = focus.length
          ? unknownFiles(dir, focus, overrides ?? {})
          : [];
        // Unsaved code is a what-if: it does not become the memory the next delta compares with.
        const delta = reviewDelta(dir, report, {
          remember: code === undefined && !options.readOnly,
          reviewed: reviewScope(scope),
        });
        // Infos are left out of brief output, unless a rule or the severity info was asked for by name.
        const noInfos = !profile.infos && (detail ?? profile.detail) === "brief" && !showsInfos(view);
        const shown = inView(view);
        const body = only_new
          ? `AAA review: ${report.project} (Godot ${report.godot}) overall ${report.overall}/100${upgradeNote(report)}\n${report.categories.map((c) => `${c.category} ${c.score}`).join(", ")}; static typing ${report.typing.percent}%\n` +
            (narrowsKinds(view) ? `findings shown only for ${viewLabel(view)} (scores are for the whole project); ${countsInAll(report.findings, view)}\n` : "") +
            formatDelta({ ...delta, fresh: delta.fresh.filter(shown), open: delta.open.filter(shown) }, {
              cap: profile.findings,
              noInfos,
            }) +
            missing.map((f) => `no such file in the project: ${f}\n`).join("") +
            formatControls(report).map((line) => `${line}\n`).join("")
          : formatReviewFor(
              report,
              detail ?? profile.detail,
              profile,
              view,
              missing,
              noInfos,
            );
        const list = report.findings.filter((f) => shown(f) && !(noInfos && f.severity === "info"));
        // ok, errors and warnings: the files focus or the whole project, whatever the rules, categories and severities show.
        const data = reviewData(report, list, profile.findings, report.findings.filter(inView(filesOnly(view))));
        return result(body, data, missing.length > 0);
      }),
  );

  tool(
    "godot_usages",
    {
      title: "Find usages",
      description:
        "Find every place a name is used in the project, offline: a function, signal, variable, constant, class_name, autoload, input action, group or node name, or a res:// path / uid:// (which files refer to it, and whether it exists). Looks in GDScript (not comments), in strings where Godot looks names up (connect, emit_signal, is_action_pressed, add_to_group, get_node, load), in scene connections, node names and groups, and in project settings. Returns the definition, then each use with file, line, kind and the line itself (very common names are capped). Call it before you rename, move or delete anything; godot_rename makes the change everywhere. Read-only.",
      inputSchema: {
        name: z
          .string()
          .describe(
            "what to look for, e.g. take_damage, health_changed, Player, jump, res://scenes/enemy.tscn",
          ),
        path: pathParam,
        offset: offsetParam,
      },
      annotations: readOnly,
    },
    async ({ name, path }) =>
      guard(() =>
        text(
          formatUsages(
            findUsages(where(path), name, {
              base: options.base,
              baseFiles: options.baseFiles,
            }),
            profile.findings * 4,
          ),
        ),
      ),
  );

  tool(
    "godot_rename",
    {
      title: "Rename everywhere",
      description:
        "Rename a function, signal, variable, class_name, autoload, input action, group or node name everywhere it is used (GDScript, scene connections, node paths, groups, project settings), or move a res:// file with its .uid and .import files and every reference to it. `from` and `to` are both names or both res:// paths. Without `write` it changes nothing and returns the exact lines it would change and what it could not change; `write: true` applies them (godot_undo reverts) and reports the review errors before and after. Refused, with the reason, when the new name is already taken or the name is Godot's own; with a protected file nothing is written. Godot's own members, strings and dictionary keys of the same name stay and are listed to check by hand. Call godot_usages first to see what it will touch. A name declared in C# is renamed by the language server csharp-ls (never as text), then in scenes, resources and GDScript; pass `file` when several C# classes declare it.",
      inputSchema: {
        from: z.string().describe("the current name, or a res:// path"),
        to: z.string().describe("the new name, or the new res:// path"),
        file: z.string().optional().describe("for a C# symbol declared in more than one class: the .cs file that declares the one you mean (res:// path)"),
        write: z
          .boolean()
          .optional()
          .describe("apply the rename (default false: show the plan only)"),
        path: pathParam,
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ from, to, write, path, file }) => {
      try {
        const plan = await renameAnywhere(where(path), from, to, {
          write: write === true,
          ...(file ? { file } : {}),
        });
        const body = formatRename(plan);
        return plan.review && plan.review.after > plan.review.before
          ? failure(body)
          : text(body);
      } catch (error) {
        if (
          error instanceof RenameError ||
          error instanceof ProjectNotFoundError
        )
          return failure(error.message);
        throw error;
      }
    },
  );

  tool(
    "godot_project_edit",
    {
      title: "Change project settings, input map or autoloads",
      description:
        "Change project.godot safely without the editor, touching only the lines of that entry. `op` and its fields: set (key, value; name and type checked against the Godot 4.7 reference), unset (key), input_add (action, events, deadzone), input_remove (action), autoload_add (name, file, global; the file must be a Node script or a scene, the name must not clash with a class), autoload_remove (name). Events: Key:Space, Key:Ctrl+S, Mouse:Left, JoyButton:A, JoyAxis:left_y-. Without `write` it returns the diff and warnings; with `write: true` it writes and reports the review errors before and after (an error result when there are more after). A missing field or a refused change (bad event, unknown action, name clash) is an error and writes nothing. Use it instead of editing project.godot by hand. For .tscn files use godot_scene_edit; to rename an action or autoload everywhere, godot_rename.",
      inputSchema: {
        op: z
          .enum([
            "set",
            "unset",
            "input_add",
            "input_remove",
            "autoload_add",
            "autoload_remove",
          ])
          .describe("what to change"),
        key: z
          .string()
          .optional()
          .describe(
            "set/unset: the setting path, e.g. display/window/size/viewport_width",
          ),
        value: z
          .string()
          .optional()
          .describe(
            "set: the value, e.g. 1920, true, 1.5, a text, res://main.tscn or Vector2i(1920, 1080)",
          ),
        action: z
          .string()
          .optional()
          .describe("input_add/input_remove: the action name, e.g. jump"),
        events: z
          .array(z.string())
          .optional()
          .describe(
            "input_add: events such as Key:Space, Mouse:Left, JoyButton:0, JoyAxis:1-",
          ),
        deadzone: z
          .number()
          .optional()
          .describe("input_add: deadzone of a new action (default 0.2)"),
        name: z
          .string()
          .optional()
          .describe(
            "autoload_add/autoload_remove: the autoload name, e.g. Game",
          ),
        file: z
          .string()
          .optional()
          .describe("autoload_add: res:// path of the script or scene"),
        global: z
          .boolean()
          .optional()
          .describe("autoload_add: make a global variable (default true)"),
        write: z
          .boolean()
          .optional()
          .describe("write the change (default false: show the diff only)"),
        path: pathParam,
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({
      op,
      key,
      value,
      action,
      events,
      deadzone,
      name,
      file,
      global,
      write,
      path,
    }) => {
      const need = (field: string, v: string | undefined): string => {
        if (v === undefined || v === "")
          throw new SettingsError(`${op} needs ${field}`);
        return v;
      };
      try {
        const edit: SettingsEdit =
          op === "set"
            ? { op, key: need("key", key), value: need("value", value) }
            : op === "unset"
              ? { op, key: need("key", key) }
              : op === "input_add"
                ? {
                    op,
                    action: need("action", action),
                    events: events ?? [],
                    ...(deadzone !== undefined ? { deadzone } : {}),
                  }
                : op === "input_remove"
                  ? { op, action: need("action", action) }
                  : op === "autoload_add"
                    ? {
                        op,
                        name: need("name", name),
                        file: need("file", file),
                        ...(global !== undefined ? { global } : {}),
                      }
                    : { op, name: need("name", name) };
        const plan = editProjectSettings(where(path), edit, {
          write: write === true,
        });
        const body = formatSettingsPlan(plan);
        return plan.review && plan.review.after > plan.review.before
          ? failure(body)
          : text(body);
      } catch (error) {
        if (
          error instanceof SettingsError ||
          error instanceof ProjectNotFoundError
        )
          return failure(error.message);
        throw error;
      }
    },
  );

  tool(
    "godot_scene_edit",
    {
      title: "Change a scene",
      description:
        "Change a .tscn without the editor, touching only the lines of that change, checked against Godot 4.7. `op`: add_node (parent, name, type or instance), remove_node (node), set (node, property, value), connect and disconnect (from, signal, to, method), attach_script (node, script), set_editable (node, editable), create_scene (scene is the new file; type or instance, name, script), add_nodes (nodes: a list of {parent, name, type or instance, props, script}), rename_node (node, name; paths in this scene follow), move_node (node; parent and/or index, before, after), duplicate_node (node, name, parent, connections), set_groups (node; groups, or add_groups and remove_groups). Node paths are relative to the scene root \".\". A change inside an instance that is not editable is refused unless make_editable. Without `write` it returns the diff and warnings; `write: true` writes (godot_undo reverts) and reports the review errors before and after. A refused change writes nothing. To rename a node everywhere: godot_rename.",
      inputSchema: {
        scene: z.string().describe("the scene: res://main.tscn, or a path (create_scene: the new file)"),
        op: z
          .enum([
            "add_node",
            "remove_node",
            "set",
            "connect",
            "disconnect",
            "attach_script",
            "set_editable",
            "create_scene",
            "add_nodes",
            "rename_node",
            "move_node",
            "duplicate_node",
            "set_groups",
          ])
          .describe("what to change"),
        node: z
          .string()
          .optional()
          .describe(
            'remove_node/set/attach_script/set_editable/rename_node/move_node/duplicate_node/set_groups: path of the node ("." is the root)',
          ),
        parent: z
          .string()
          .optional()
          .describe('add_node: path of the parent ("." is the root); move_node: the new parent; duplicate_node: parent of the copy (default: the same)'),
        name: z.string().optional().describe("add_node: name of the new node; rename_node: the new name; duplicate_node: name of the copy; create_scene: name of the root (default: from the file name)"),
        type: z
          .string()
          .optional()
          .describe("add_node/create_scene: a Godot node class, e.g. Sprite2D"),
        instance: z
          .string()
          .optional()
          .describe("add_node: a res:// scene to instance instead of a type; create_scene: a res:// scene to inherit from"),
        property: z
          .string()
          .optional()
          .describe("set: property name, e.g. position"),
        value: z
          .string()
          .optional()
          .describe(
            "set: the value, e.g. Vector2(10, 20), 3, true, ALWAYS, res://icon.svg, null",
          ),
        from: z
          .string()
          .optional()
          .describe("connect/disconnect: path of the node that emits"),
        signal: z
          .string()
          .optional()
          .describe("connect/disconnect: signal name"),
        to: z
          .string()
          .optional()
          .describe("connect/disconnect: path of the node that receives"),
        method: z
          .string()
          .optional()
          .describe("connect/disconnect: method name"),
        script: z
          .string()
          .optional()
          .describe("attach_script/create_scene: res:// path of the script"),
        editable: z.boolean().optional().describe("set_editable: false to make it not editable (default true)"),
        make_editable: z.boolean().optional().describe("add_node/add_nodes/set/connect/move_node/duplicate_node/set_groups: also make the instance editable when the change is inside one"),
        nodes: z
          .array(
            z.object({
              parent: z.string().describe('path of the parent ("." is the root); may be a node earlier in the list'),
              name: z.string(),
              type: z.string().optional().describe("a Godot node class"),
              instance: z.string().optional().describe("a res:// scene to instance instead of a type"),
              props: z.record(z.string(), z.string()).optional().describe('properties as set takes them: {"position": "Vector2(10, 20)", "texture": "res://icon.svg"}'),
              script: z.string().optional().describe("res:// path of a script to attach"),
            }),
          )
          .optional()
          .describe("add_nodes: the nodes, added in order"),
        index: z.number().int().min(0).optional().describe("move_node: place among the children of the parent (0 is the first)"),
        before: z.string().optional().describe("move_node: path of the sibling it goes before"),
        after: z.string().optional().describe("move_node: path of the sibling it goes after"),
        connections: z.boolean().optional().describe("duplicate_node: also copy the signal connections of the copied nodes (default false)"),
        groups: z.array(z.string()).optional().describe("set_groups: the whole list of groups ([] for none)"),
        add_groups: z.array(z.string()).optional().describe("set_groups: groups to add"),
        remove_groups: z.array(z.string()).optional().describe("set_groups: groups to remove"),
        write: z
          .boolean()
          .optional()
          .describe("write the change (default false: show the diff only)"),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      const need = (field: keyof typeof args): string => {
        const v = args[field];
        if (typeof v !== "string" || v === "")
          throw new SceneError(`${args.op} needs ${field}`);
        return v;
      };
      try {
        const { op } = args;
        const make = args.make_editable ? { makeEditable: true } : {};
        const edit: SceneEdit =
          op === "add_node"
            ? {
                op,
                parent: need("parent"),
                name: need("name"),
                ...(args.instance
                  ? { instance: args.instance }
                  : { type: need("type") }),
                ...make,
              }
            : op === "remove_node"
              ? { op, node: need("node") }
              : op === "set"
                ? {
                    op,
                    node: need("node"),
                    property: need("property"),
                    value: need("value"),
                    ...make,
                  }
                : op === "attach_script"
                  ? { op, node: need("node"), script: need("script") }
                  : op === "set_editable"
                    ? { op, node: need("node"), editable: args.editable !== false }
                    : op === "connect"
                      ? { op, from: need("from"), signal: need("signal"), to: need("to"), method: need("method"), ...make }
                      : op === "create_scene"
                        ? { op, ...(args.instance ? { instance: args.instance } : { type: need("type") }), ...(args.name ? { name: args.name } : {}), ...(args.script ? { script: args.script } : {}) }
                        : op === "add_nodes"
                          ? { op, nodes: args.nodes ?? [], ...make }
                          : op === "rename_node"
                            ? { op, node: need("node"), name: need("name") }
                            : op === "move_node"
                              ? {
                                  op,
                                  node: need("node"),
                                  ...(args.parent !== undefined ? { parent: args.parent } : {}),
                                  ...(args.index !== undefined ? { index: args.index } : {}),
                                  ...(args.before !== undefined ? { before: args.before } : {}),
                                  ...(args.after !== undefined ? { after: args.after } : {}),
                                  ...make,
                                }
                              : op === "duplicate_node"
                                ? { op, node: need("node"), name: need("name"), ...(args.parent !== undefined ? { parent: args.parent } : {}), ...(args.connections ? { connections: true } : {}), ...make }
                                : op === "set_groups"
                                  ? {
                                      op,
                                      node: need("node"),
                                      ...(args.groups !== undefined ? { groups: args.groups } : {}),
                                      ...(args.add_groups?.length ? { add: args.add_groups } : {}),
                                      ...(args.remove_groups?.length ? { remove: args.remove_groups } : {}),
                                      ...make,
                                    }
                                  : {
                          op,
                          from: need("from"),
                          signal: need("signal"),
                          to: need("to"),
                          method: need("method"),
                        };
        const scene = args.scene.startsWith("res://")
          ? args.scene
          : where(args.scene);
        const plan = editScene(scene, edit, {
          write: args.write === true,
          project: base,
        });
        const body = formatScenePlan(plan);
        return plan.review && plan.review.after > plan.review.before
          ? failure(body)
          : text(body);
      } catch (error) {
        if (
          error instanceof SceneError ||
          error instanceof ProjectNotFoundError
        )
          return failure(error.message);
        throw error;
      }
    },
  );

  tool(
    "godot_shader",
    {
      title: "Review and compile shaders",
      description:
        "Check every shader (.gdshader, .gdshaderinc, Shader resources in scenes) two ways: a static review against Godot 4.7's shader tables (Godot 3 names such as hint_albedo or SCREEN_TEXTURE, built-ins in the wrong shader_type or function, read-only built-ins written, unknown render modes, missing includes, colour uniforms without source_color, performance hints), then a headless compile by Godot when it is installed (no GPU needed), which adds Godot's own errors. `gpu: true` also draws the shaders on the Compatibility renderer (needs a display, or xvfb-run on Linux) for what only the GPU driver rejects. Every line is `res://file:line: severity [rule] message`; [godot] marks the compiler's, [gpu] the driver's. Pass `code` + `file` to check a shader before you save it, `files` for some shaders, `compile: false` to skip Godot. godot_check `shaders: true` runs the GPU pass over the project; godot_migrate rewrites Godot 3 names; godot_api `shader:spatial.fragment` lists built-ins.",
      inputSchema: {
        path: pathParam,
        files: z.array(z.string()).optional().describe("only these res:// shaders, includes or scenes"),
        code: z.string().optional().describe("unsaved shader code, checked in place of the file on disk"),
        file: z.string().optional().describe("res:// path the code belongs to (required with code)"),
        compile: z.boolean().optional().describe("compile with Godot (default: when Godot is found; true fails without it)"),
        gpu: z.boolean().optional().describe("also draw them on the Compatibility renderer, for GPU driver errors (needs a display or xvfb-run)"),
        detail: detailParam,
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ path, files, code, file, compile, gpu, detail }) => {
      try {
        if (code !== undefined && !file) return failure("Pass `file` (a res:// path) together with `code`.");
        const target = file ? resPath(file) : undefined;
        const overrides = code !== undefined && target ? { [target]: code } : undefined;
        const focus = [...(files ?? []), ...(target ? [target] : [])].map(resPath);
        const report = await shaderReport(where(path), {
          ...(focus.length ? { files: focus } : {}),
          // A shader named in res://addons/ is checked, not answered with "no shader at this path".
          ...(focus.some(inAddons) ? { includeAddons: true } : {}),
          ...(overrides ? { overrides } : {}),
          ...(compile !== undefined ? { compile } : {}),
          ...(gpu ? { gpu: true } : {}),
          godot: options.godot,
          base: options.base,
          baseFiles: options.baseFiles,
        });
        const body = formatShaderReport(report, detail ?? profile.detail);
        return report.errors > 0 ? failure(body) : text(body);
      } catch (error) {
        return failure(error instanceof Error ? error.message : String(error));
      }
    },
  );

  tool(
    "godot_format",
    {
      title: "Format GDScript and C#, safely",
      description:
        "Formats GDScript to the official style guide without changing what it means: tabs for indentation, no trailing spaces, one space around operators and after commas, none inside brackets, two blank lines around functions, one newline at the end. Lines stay as they are (nothing is wrapped, joined or reordered); strings, comments and node paths stay byte for byte. A guard compares the tokens before and after; when they differ, or the file is not valid GDScript, the file is skipped with the reason and never written. Default: list the files that would change; `write: true` writes them (godot_undo reverts); `diff: true` shows the changes (use `files` on a large project). C# files are formatted by `dotnet format` with the project's .editorconfig (needs the .NET SDK; without it they are skipped with that reason); the outline of each file must stay the same and the project must still build, or the file is put back and reported as skipped.",
      inputSchema: {
        path: pathParam,
        files: z.array(z.string()).optional().describe("only these res:// files or folders (default: every .gd and .cs script, without addons)"),
        write: z.boolean().optional().describe("write the formatted files (default false: list what would change)"),
        diff: z.boolean().optional().describe("show the changes as a unified diff"),
        include_addons: z.boolean().optional().describe("also format res://addons/"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ path, files, write, diff, include_addons }) =>
      guardAsync(async () => text(formatFormatReport(await formatProjectAll(where(path), { ...(files ? { files } : {}), ...(write ? { write: true } : {}), ...(diff ? { diff: true } : {}), ...(include_addons ? { includeAddons: true } : {}) }), profile.detail === "full" ? 60 : 20))),
  );

  tool(
    "godot_uid",
    {
      title: "Keep .uid files in sync",
      description:
        "Repairs .uid files after a move outside the editor. Since Godot 4.4 every script and shader has a .uid file next to it; a file moved by git mv, a shell, an IDE or an agent leaves it behind, Godot gives the file a new uid, and a reference by the old uid later fails to load. op sync (default) pairs each .uid left behind with the file that moved (git renames, references, the committed content, a declared name; two files that both fit are listed to check by hand, never guessed), moves it there, rewrites ext_resource and quoted res:// paths to the old place, gives scripts and shaders without a .uid the uid their references use or a new one, deletes a .uid nothing uses, and reports uid clashes and references to uids no file has. Dry run by default, one line per change or problem; `write: true` applies it through the journal (godot_undo reverts). op check writes nothing and says `in sync` or `out of sync`. For a move you have not made yet use godot_rename: it moves the file with its .uid.",
      inputSchema: {
        path: pathParam,
        op: z.enum(["sync", "check"]).optional().describe("sync (default): the plan, applied with write: true; check: only what is out of sync"),
        write: z.boolean().optional().describe("sync: apply the plan (default false: show it)"),
        git: z.boolean().optional().describe("ask git for renames and committed versions (default true when the project is in git)"),
        include_addons: z.boolean().optional().describe("also give scripts and shaders in res://addons/ without a .uid one"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ path, op, write, git, include_addons }) =>
      guard(() => {
        if (op === "check" && write) return failure("op check never writes; use op sync with write: true.");
        const report = syncUids(where(path), { ...(write ? { write: true } : {}), ...(git === false ? { git: false } : {}), ...(include_addons ? { includeAddons: true } : {}) });
        return text(formatUidSync(report, { check: op === "check", limit: profile.detail === "full" ? 200 : 40 }));
      }),
  );

  tool(
    "godot_editor",
    {
      title: "See and drive the open Godot editor",
      description:
        "Talks to the Godot editor the user has open, through the optional Godotwright addon (127.0.0.1 only, a new token every start); everything else works without it. op install copies the addon into the project and enables it (the user restarts the editor), uninstall removes it, addon says whether it runs, ops lists every op with its arguments. Reading: status, selection, tree (the edited scene, unsaved changes included), inspect, errors (Godot 4.5+; `since` for new ones only), is_scanning. Acting: open_scene, select, edit_node, save_scene, save_all, reload_scene (after you changed a scene file; refuses unsaved editor changes unless discard: true), close_scene, filesystem_scan, reimport, play, stop, screenshot. Editing the open scene, each one undoable editor action (unsaved until save_scene): set_property (value as Variant text), add_node, remove_node, rename_node. For files that are not open, or many edits, use godot_scene_edit, then reload_scene. Errors of a game started from the editor: godot_logs.",
      inputSchema: {
        path: pathParam,
        op: z.string().describe("install, uninstall, addon, ops, or an editor op such as status, tree, errors, reload_scene, play, screenshot"),
        args: z.record(z.string(), z.unknown()).optional().describe('arguments of the editor op, e.g. {"path": "res://main.tscn"} or {"since": 12}'),
        timeout_seconds: z.number().min(1).max(120).optional().describe("how long to wait for the editor (default 10)"),
        user_dir: z.string().optional().describe("play: the folder user:// is, as you pass it to godot_logs (another user, WSL, a container, a Flatpak), so the log cursor play returns is taken there"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ path, op, args, timeout_seconds, user_dir }) => {
      try {
        const project = where(path);
        if (op === "ops") return text(formatEditorOps());
        if (op === "addon") return text(formatAddonState(addonState(project)));
        if (op === "install") return text(formatInstall(installAddon(project)));
        if (op === "uninstall") return text(formatUninstall(uninstallAddon(project)));
        const out = await editorCall(project, op, args ?? {}, { ...(timeout_seconds ? { timeoutMs: timeout_seconds * 1000 } : {}), ...(user_dir ? { userDir: where(user_dir) } : {}) });
        return text(formatEditorResult(op, out));
      } catch (error) {
        if (error instanceof EditorBridgeError || error instanceof EditorInstallError || error instanceof SettingsError || error instanceof ProjectNotFoundError) return failure(error.message);
        throw error;
      }
    },
  );

  tool(
    "godot_tilemap",
    {
      title: "Read and edit TileMapLayer cells",
      description:
        "The cells of a TileMapLayer node, read from and written to the scene file (Godot 4.3+; no Godot needed). A text editor cannot do this: the cells are packed bytes. op read: the used area, a map with one character per tile and a legend, counts per tile, and which sources and atlas coordinates the TileSet has. op set: cells [{x, y, source, atlas: [x, y], alternative?}]. op fill: a rect with one tile. op erase: cells or a rect. op clear: every cell. A source or atlas coordinate the TileSet does not have is refused. Dry run by default; write: true writes, and godot_undo takes it back.",
      inputSchema: {
        scene: z.string().describe("the .tscn file (res:// path, or relative to the project)"),
        node: z.string().optional().describe("path of the TileMapLayer in the scene (default: the only one)"),
        op: z.enum(["read", "set", "fill", "erase", "clear"]).describe("what to do"),
        cells: z.array(z.object({ x: z.number().int(), y: z.number().int(), source: z.number().int().optional(), atlas: z.tuple([z.number().int(), z.number().int()]).optional(), alternative: z.number().int().optional() })).optional().describe("set: cells with source and atlas; erase: cells with x and y"),
        rect: z.object({ x: z.number().int(), y: z.number().int(), width: z.number().int().min(1), height: z.number().int().min(1) }).optional().describe("fill or erase: the area"),
        source: z.number().int().optional().describe("fill: the TileSet source id"),
        atlas: z.tuple([z.number().int(), z.number().int()]).optional().describe("fill: atlas coordinates of the tile"),
        alternative: z.number().int().optional().describe("fill: alternative tile id (default 0)"),
        limit: z.number().int().min(1).max(5000).optional().describe("read: cells to list"),
        write: z.boolean().optional().describe("write the change (default false: show it)"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        const file = args.scene.startsWith("res://") ? args.scene : where(args.scene);
        const node = args.node ? { node: args.node } : {};
        if (args.op === "read") return text(formatTilemapReport(readTilemap(file, { ...node, ...(args.limit ? { limit: args.limit } : {}) }, { project: base })));
        const { scene: _scene, write, limit: _limit, ...edit } = args;
        return text(formatTilemapPlan(editTilemap(file, edit as unknown as TilemapEditArgs, { write: write === true, project: base })));
      } catch (error) {
        if (error instanceof TilemapError || error instanceof ProjectNotFoundError) return failure(error.message);
        throw error;
      }
    },
  );

  tool(
    "godot_animation",
    {
      title: "Read and author animations",
      description:
        "The animations of an AnimationPlayer, read from and written to the scene file (or an Animation .tres); no Godot needed. op read: every animation with length, loop mode and tracks, keyframes as time -> value. op create: a new animation (the library is made when the player has none). op add_track: a value track (path such as Sprite2D:position) or a method track with keys [{time, value | method + args, transition?}]. op set_key / remove_key: one keyframe of a track. op remove_track, op remove (an animation), op set (length, loop_mode, step). The track path must name a node that exists in the scene and a property its class has; otherwise the nearest name is given. Dry run by default; write: true writes, and godot_undo takes it back.",
      inputSchema: {
        scene: z.string().describe("the .tscn or .tres file (res:// path, or relative to the project)"),
        player: z.string().optional().describe("path of the AnimationPlayer in the scene (default: the only one)"),
        library: z.string().optional().describe('the animation library name (default "")'),
        op: z.enum(["read", "create", "add_track", "set_key", "remove_key", "remove_track", "remove", "set"]).describe("what to do"),
        animation: z.string().optional().describe("the animation's name (read: only this one)"),
        name: z.string().optional().describe("create: the new animation's name"),
        length: z.number().min(0).optional().describe("create or set: length in seconds"),
        loop_mode: z.enum(["none", "linear", "pingpong"]).optional().describe("create or set: how it loops"),
        step: z.number().min(0).optional().describe("create or set: the snap step in seconds"),
        type: z.enum(["value", "method"]).optional().describe("add_track: the track type (default value)"),
        path: z.string().optional().describe('add_track: node and property, e.g. "Sprite2D:position"; for a method track the node'),
        keys: z.array(z.object({ time: z.number().min(0), value: z.unknown().optional(), method: z.string().optional(), args: z.array(z.unknown()).optional(), transition: z.number().optional() })).optional().describe("add_track: the keyframes; a value is Godot text such as \"Vector2(10, 0)\" or a number"),
        track: z.number().int().min(0).optional().describe("set_key, remove_key, remove_track: the track index"),
        time: z.number().min(0).optional().describe("set_key, remove_key: the keyframe's time"),
        value: z.unknown().optional().describe("set_key: the value (Godot text or a number)"),
        method: z.string().optional().describe("set_key on a method track: the method"),
        args: z.array(z.unknown()).optional().describe("set_key on a method track: its arguments"),
        transition: z.number().optional().describe("set_key: the easing (default 1)"),
        interp: z.number().int().optional().describe("add_track: interpolation (0 nearest, 1 linear, 2 cubic)"),
        update: z.number().int().optional().describe("add_track: update mode (0 continuous, 1 discrete, 2 capture)"),
        loop_wrap: z.boolean().optional().describe("add_track: wrap interpolation at the loop"),
        write: z.boolean().optional().describe("write the change (default false: show it)"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        const file = args.scene.startsWith("res://") ? args.scene : where(args.scene);
        const who = { ...(args.player ? { player: args.player } : {}), ...(args.library !== undefined ? { library: args.library } : {}) };
        if (args.op === "read") return text(formatAnimationReport(readAnimations(file, { ...who, ...(args.animation ? { animation: args.animation } : {}) }, { project: base })));
        const { scene: _scene, write, ...edit } = args;
        return text(formatAnimationPlan(editAnimation(file, edit as unknown as AnimationEditArgs, { write: write === true, project: base })));
      } catch (error) {
        if (error instanceof AnimationError || error instanceof ProjectNotFoundError) return failure(error.message);
        throw error;
      }
    },
  );

  tool(
    "godot_new",
    {
      title: "New project, script or shader from a template",
      description:
        "Starts things the way your Godot (4.7 or 4.8) expects them. op project: a new project in an empty folder (project.godot, a main scene with a typed root and its script, an icon, .gitignore, .gitattributes; kind 2d, 3d or ui; renderer forward_plus, mobile or gl_compatibility; `dotnet: true` adds the .csproj and .sln for C#). op script: a typed GDScript from a template that passes the review: node, character_2d, character_3d, area_trigger, state_machine, autoload, resource, ui_control, test_gut, test_gdunit4; the input actions a template reads are added to project.godot with a default key when missing, in the same godot_undo entry (input_actions: false lists them instead). A file that ends in .cs gets the C# form (node, character_2d, character_3d, area_trigger, autoload, resource, ui_control). op shader: canvas_item, spatial, particles, sky or fog (default by the main scene). Nothing that exists is overwritten. Scripts and shaders are written unless write is false; godot_undo takes them back.",
      inputSchema: {
        path: pathParam,
        op: z.enum(["project", "script", "shader"]).describe("what to make"),
        dir: z.string().optional().describe("project: the folder for the new project (created when missing)"),
        name: z.string().optional().describe("project: the game's name (default: the folder's name)"),
        kind: z.enum(["2d", "3d", "ui"]).optional().describe("project: the root of the main scene (default 2d)"),
        renderer: z.enum(["forward_plus", "mobile", "gl_compatibility"]).optional().describe("project: the rendering method (default forward_plus)"),
        godot: z.enum(["4.7", "4.8"]).optional().describe("project: the Godot release it is for (default: the installed one, else 4.7)"),
        merge_driver: z.boolean().optional().describe("project: also set up .gitattributes for godot_merge"),
        mcp: z.boolean().optional().describe("project: also write a .mcp.json that starts Godotwright"),
        dotnet: z.boolean().optional().describe("project: a C# (.NET) project, with <Name>.csproj and <Name>.sln"),
        file: z.string().optional().describe("script or shader: the res:// path of the new file (.gd, or .cs for a C# script)"),
        template: z.enum(SCRIPT_TEMPLATES).optional().describe("script: the template (default node); for a .cs file: node, character_2d, character_3d, area_trigger, autoload, resource or ui_control"),
        class_name: z.string().optional().describe("script: a class_name for it (a C# class always has the name of its file)"),
        base: z.string().optional().describe("script: the class it extends, when the template allows another"),
        shader: z.enum(SHADER_KINDS).optional().describe("shader: the shader type (default: spatial when the main scene is 3D, else canvas_item)"),
        input_actions: z.boolean().optional().describe("script: add the input actions the template reads to project.godot when missing (default true)"),
        write: z.boolean().optional().describe("script or shader: false shows the file without writing it (default true)"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (args) => {
      try {
        if (args.op === "project") {
          if (!args.dir) return failure("op project needs dir (the folder for the new project)");
          return text(formatNewProject(newProject(isAbsolute(args.dir) ? args.dir : resolve(base, args.dir), { godot: args.godot ?? (await installedRelease(options.godot)), ...(args.name ? { name: args.name } : {}), ...(args.kind ? { kind: args.kind } : {}), ...(args.renderer ? { renderer: args.renderer } : {}), ...(args.merge_driver ? { mergeDriver: true } : {}), ...(args.mcp ? { mcp: true } : {}), ...(args.dotnet ? { dotnet: true } : {}) })));
        }
        if (!args.file) return failure(`op ${args.op} needs file (the res:// path of the new file)`);
        const project = where(args.path);
        const write = args.write === false ? { write: false } : {};
        if (args.op === "shader") return text(formatNewShader(newShader(project, args.file, args.shader, write)));
        return text(formatNewScript(newScript(project, args.file, { ...(args.template ? { template: args.template } : {}), ...(args.class_name ? { className: args.class_name } : {}), ...(args.base ? { base: args.base } : {}), ...(args.input_actions === false ? { inputActions: false } : {}), ...write })));
      } catch (error) {
        if (error instanceof ScaffoldError || error instanceof ProjectNotFoundError) return failure(error.message);
        throw error;
      }
    },
  );

  tool(
    "godot_preset",
    {
      title: "Export presets: list, add, change, remove",
      description:
        "Edits export_presets.cfg without the editor. op list: the presets. op add: a preset for Windows Desktop, Linux, macOS, Web, Android or iOS with name, export_path, runnable, export_filter and include/exclude filters, plus options as key/value; Godot fills in the options you do not give when it loads the file. op set: change keys or options of a preset (unset removes them). op remove: a preset; the ones after it are renumbered, as Godot needs. Dry run by default; write: true writes, and godot_undo takes it back. To build with a preset use godot_export.",
      inputSchema: {
        path: pathParam,
        op: z.enum(["list", "add", "set", "remove"]).describe("what to do"),
        preset: z.union([z.string(), z.number().int()]).optional().describe("set or remove: the preset's name or number"),
        platform: z.enum(EXPORT_PLATFORMS).optional().describe("add: the platform"),
        name: z.string().optional().describe("add: the preset's name (default: the platform)"),
        export_path: z.string().optional().describe("add: where the build goes, e.g. build/game.exe"),
        runnable: z.boolean().optional().describe("add: the preset one-click deploy uses"),
        export_filter: z.string().optional().describe("add: all_resources, scenes, resources, exclude or customized"),
        include_filter: z.string().optional().describe("add: extra files to include, e.g. *.json"),
        exclude_filter: z.string().optional().describe("add: files to leave out"),
        set: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional().describe("set: preset keys to change"),
        options: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional().describe("add or set: platform options, e.g. {\"binary_format/embed_pck\": true}"),
        unset: z.array(z.string()).optional().describe("set: keys to remove (options/<key> for an option)"),
        write: z.boolean().optional().describe("write the change (default false: show it)"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ path, op, write, ...rest }) => {
      try {
        return text(formatExportPreset(exportPreset(where(path), op, rest as never, { write: write === true })));
      } catch (error) {
        if (error instanceof ScaffoldError || error instanceof ProjectNotFoundError) return failure(error.message);
        throw error;
      }
    },
  );

  tool(
    "godot_translations",
    {
      title: "Translation files: register and check",
      description:
        "op list: the translation files the project has registered, and CSV or PO files that are in the project but not registered. op add / remove: a file in internationalization/locale/translations. op check: for a CSV translation file, the keys the code uses with tr(\"KEY\") (and key-like texts in scenes) that are missing from it, keys in it that nothing uses, and locales with empty cells. Dry run by default for add and remove; write: true writes.",
      inputSchema: {
        path: pathParam,
        op: z.enum(["list", "add", "remove", "check"]).describe("what to do"),
        file: z.string().optional().describe("add, remove, check: the translation file (res:// path)"),
        write: z.boolean().optional().describe("add or remove: write the change (default false: show it)"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ path, op, file, write }) => {
      try {
        return text(formatTranslations(translations(where(path), op, file ? { file } : {}, { write: write === true })));
      } catch (error) {
        if (error instanceof ScaffoldError || error instanceof SettingsError || error instanceof ProjectNotFoundError) return failure(error.message);
        throw error;
      }
    },
  );

  tool(
    "godot_resource_edit",
    {
      title: "Change a resource or import settings",
      description:
        "Edit a .tres (or the sub_resources of a .tscn) and import settings, without the editor. .tres: set/unset properties on [resource] or a sub_resource (`sub`: its id), add_sub (type, optional id), remove_sub; names and types checked against Godot 4.7 (enums by name, resources as res:// or SubResource(\"id\"), byte arrays as [0, 255] or base64:...); uids kept, only changed lines touched. Import (give the asset or its .import): get (key: type, default, choices), diff (options changed from default), set/unset an option (names checked against what the importer reads), per sub-resource with `sub` animations/<name>, meshes/<name>, materials/<name>, nodes/PATH:<node>, importer (as: animation_library, scene, image, texture, keep), reimport. Ops run in order; one write. Without `write` it returns the diff. With write a .import is reimported headless and checked (an error result when Godot dropped a value or the import failed). godot_undo reverts.",
      inputSchema: {
        file: z.string().describe("res://path or a path: .tres, .tscn, an asset or its .import"),
        ops: z
          .array(
            z.object({
              op: z.enum(RESOURCE_OPS),
              key: z.string().optional().describe("property or import option"),
              value: z
                .union([z.string(), z.number(), z.boolean(), z.array(z.union([z.number(), z.string()]))])
                .optional()
                .describe("set: the value"),
              sub: z.string().optional().describe("sub_resource id, or kind/name in a .import"),
              type: z.string().optional().describe("add_sub: Resource class"),
              id: z.string().optional().describe("add_sub: id to give it"),
              as: z.string().optional().describe("importer: the new importer"),
            }),
          )
          .min(1)
          .describe("changes or questions, applied in order"),
        write: z.boolean().optional().describe("write (default false: diff only)"),
        reimport: z.boolean().optional().describe("after a .import write, reimport with Godot and verify (default true)"),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const file = args.file.startsWith("res://") ? args.file : where(args.file);
        const plan = await editResource(file, toOps(args.ops), {
          write: args.write === true,
          project: base,
          ...(options.godot ? { godot: options.godot } : {}),
          ...(args.reimport === false ? { reimport: false } : {}),
        });
        const body = formatResourcePlan(plan);
        return planFailed(plan) ? failure(body) : text(body);
      } catch (error) {
        if (error instanceof ResourceEditError || error instanceof ProjectNotFoundError) return failure(error.message);
        throw error;
      }
    },
  );

  tool(
    "godot_migrate",
    {
      title: "Port Godot 3 scripts (GDScript, C#) to Godot 4",
      description:
        "Rewrite Godot 3 GDScript and shaders to Godot 4 where that is mechanical: @export/@onready/@tool, network keywords to @rpc(...), setget to property syntax, renamed classes, functions, properties and constants, yield() to await, connect()/emit_signal() to signals, funcref() to callables, moved members (OS.get_ticks_msec() to Time), shader renames and SCREEN_TEXTURE/DEPTH_TEXTURE to a hint uniform. Strings, comments and node paths are left alone. Without `write` it only reports; `write: true` rewrites the files. What still needs a hand is listed as TO DO with its line. Scenes and project settings are not migrated (Godot's --convert-3to4 does those). `files` limits it; `detail` brief shows up to 12 changes per file. Godot 3 C# is migrated too (partial classes, [Signal] EventHandler, SignalName, Callable, renamed classes and members, the Godot 4 SDK in the .csproj), then built on a temp copy with the .NET SDK; each compiler error left is a TO DO. Afterwards run godot_review and godot_check.",
      inputSchema: {
        path: pathParam,
        write: z
          .boolean()
          .optional()
          .describe("rewrite the scripts on disk (default false: report only)"),
        files: z
          .array(z.string())
          .optional()
          .describe("only these res:// scripts or shaders"),
        detail: detailParam,
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ path, write, files, detail }) => {
      try {
        const result = await migrateProjectChecked(where(path), {
          write: write === true,
          ...(files
            ? {
                files: files.map((f) =>
                  f.startsWith("res://") ? f : `res://${f.replace(/^\/+/, "")}`,
                ),
              }
            : {}),
        });
        return text(formatMigration(result, detail ?? profile.detail));
      } catch (error) {
        return failure(error instanceof Error ? error.message : String(error));
      }
    },
  );

  tool(
    "godot_export",
    {
      title: "Check what the exported game will hold",
      description:
        "Compare the export presets (export_presets.cfg) with what the scripts and scenes load, without exporting: files that exclude_filter leaves out although they are preloaded or loaded (Godot leaves them out even when something needs them, so the build fails there), plain data files (text, binary, GeoJSON, cfg, XML, YAML; JSON and imported CSV are fine) that Godot only exports when include_filter names them, paths built at run time under an excluded folder, a BOM that makes Godot read no presets; plus whether export templates are installed. `preset` limits it to one preset (name or number). `pck`: read an exported .pck (or a game executable with the pack inside) instead, without Godot, and compare it with the project: files the game loads that are missing, editor-only and test files shipped. Read-only. Run it before an export and after changing what the game loads; godot_export_run exports for real.",
      inputSchema: {
        path: pathParam,
        preset: z.string().optional().describe("only this preset (its name or number)"),
        pck: z.string().optional().describe("an exported .pck or game executable to read and compare"),
      },
      annotations: readOnly,
    },
    async ({ path, preset, pck }) =>
      guard(() => {
        if (pck) {
          const r = inspectPack(where(pck), { path: where(path), ...(preset ? { preset } : {}) });
          return r.errors ? failure(formatExportRun(r)) : text(formatExportRun(r));
        }
        const result = checkExport(where(path), preset ? { preset } : {});
        const body = formatExportCheck(result);
        return result.problems.some((p) => p.severity === "error") ? failure(body) : text(body);
      }),
  );

  tool(
    "godot_export_run",
    {
      title: "Export headless, check the build and run it",
      description:
        "Export a preset with Godot 4.7 headless and check the result instead of trusting it. mode `pack` (default; needs no templates), `release` or `debug` (need export templates), `patch` (only what changed: Godot's --export-patch against `against` base packs or the preset's patches, or cut from a full export by `manifest`, the base game's file list with md5, default godotwright.json baseFiles; it never ships an unchanged base file nor misses a changed one, and lists every file), or `smoke` (run an existing `pck`). Stops early on an unknown preset, a BOM in export_presets.cfg or missing templates; checks the file is there; compares the pack with what the game loads (missing files with their load chain, editor-only and test files shipped); runs the exported game headless for `frames` (default 120, 0 = none) and reports runtime errors with call chains. Writes to .godot/godotwright/export/<preset>/ unless `out` is given. An error result on any error.",
      inputSchema: {
        path: pathParam,
        preset: z.string().optional().describe("the preset (name or number); not needed for smoke"),
        mode: z.enum(["pack", "release", "debug", "patch", "smoke"]).optional().describe("default pack"),
        out: z.string().optional().describe("output file inside the project (.pck for pack and patch)"),
        frames: z.number().int().min(0).max(100_000).optional().describe("frames to run the exported game (default 120, 0 = no run)"),
        against: z.array(z.string()).optional().describe("patch: base .pck files in load order"),
        manifest: z.array(z.string()).optional().describe("patch: lists of the base game's files (JSON with md5, or paths)"),
        pck: z.string().optional().describe("smoke: the .pck or exported game to run"),
        timeout_seconds: z.number().int().min(10).max(7200).optional().describe("timeout per Godot run (default 600)"),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async ({ path, preset, mode, out, frames, against, manifest, pck, timeout_seconds }) => {
      try {
        const dir = where(path);
        const common = { godot: options.godot, timeoutMs: (timeout_seconds ?? 600) * 1000, ...(frames !== undefined ? { frames } : {}) };
        let r;
        if (mode === "smoke") {
          if (!pck && !out) return failure("smoke needs pck: the .pck or exported game to run");
          r = await smokePack(where(pck ?? out), { path: dir, ...common });
        } else {
          if (!preset) return failure(`${mode ?? "pack"} needs preset (its name or number)`);
          r =
            mode === "patch"
              ? await patchExport(dir, { preset, ...common, ...(out ? { out: output(out) } : {}), ...(against ? { against: against.map(where) } : {}), ...(manifest ? { manifest: manifest.map(where) } : {}) })
              : await runExport(dir, { preset, mode: mode ?? "pack", ...common, ...(out ? { out: output(out) } : {}) });
        }
        const body = formatExportRun(r, { files: profile.detail === "full" || mode === "patch" });
        return r.errors ? failure(body) : text(body);
      } catch (error) {
        if (error instanceof GodotNotFoundError) return failure(`${error.message}\nUse godot_export for the checks without Godot.`);
        if (error instanceof ProjectNotFoundError) return failure(error.message);
        return failure(error instanceof Error ? error.message : String(error));
      }
    },
  );

  tool(
    "godot_deps",
    {
      title: "The project's files as a graph: unused, why used, what a scene loads, Mermaid diagrams",
      description:
        "Follow what loads what, from where the game starts (main scene, autoloads, res:// paths in project.godot, export filters, the shipped file list from godotwright.json, add-ons, tests, editor scripts), through ext_resource, preload, load, class_name, folders and file names the code builds paths from. op `unused`: files nothing reaches, biggest first (when in doubt a file counts as used, so the list can be trusted). op `why` (file): the chain from the game to the file, before you delete or move it. op `of` (file): what a scene or resource loads with it, what it can load later, and paths that do not exist. op `cycles`: scenes or resources that load each other through ext_resource, which Godot cannot load. op `graph`: a fenced Mermaid diagram of what loads from the main scene or a selected file. Read-only.",
      inputSchema: {
        path: pathParam,
        op: z.enum(["unused", "why", "of", "cycles", "graph"]).describe("unused, why, of, cycles or graph"),
        file: z.string().optional().describe("why and of: the res:// file. graph: a res:// path, project-relative path or uid:// (default: main scene)"),
        depth: z.number().int().nonnegative().optional().describe("graph: maximum dependency depth (default 3, 0 shows only the start)"),
        later: z.boolean().optional().describe("graph: include dotted runtime links (load, folder and file name)"),
      },
      annotations: readOnly,
    },
    async ({ path, op, file, depth, later }) =>
      guard(() => {
        const dir = where(path);
        if (op === "unused") return text(formatUnused(unusedFiles(dir), profile.detail === "full" ? 60 : 25));
        if (op === "cycles") {
          const cycles = sceneCycles(dir);
          return cycles.length ? failure(formatCycles(cycles)) : text(formatCycles(cycles));
        }
        if (op === "graph") return text(depsGraph(dir, file, { depth, later }));
        if (!file) return failure(`${op} needs file (a res:// path)`);
        if (op === "why") return text(formatWhy(whyUsed(dir, file)));
        const d = depsOf(dir, file);
        return d.missing.length ? failure(formatDepsOf(d)) : text(formatDepsOf(d));
      }),
  );

  tool(
    "godot_diff",
    {
      title: "What changed, by meaning, and what it breaks",
      description:
        "A diff by meaning, against git (default: the files on disk against HEAD), offline. A text diff of a .tscn is mostly noise; this compares what the files mean. Scenes and resources: nodes added, removed, moved or renamed, each changed property with resource ids resolved, groups, child order, connections, what the file loads. Scripts: functions, signals, variables, constants and enums added, removed or changed. project.godot: settings, input actions, autoloads. Shaders: uniforms and functions. For everything removed, what still uses it is marked `!`: a scene connection to a function that is gone, an @export value still saved in a scene, a material that sets a removed uniform, an input action or autoload code still asks for, callers of a function whose argument count changed, files that name a deleted file. Run it after a set of edits, before you call the work done; `ref` and `to` compare other commits, `against` compares one file with another without git. An error result when something is marked `!`. Read-only.",
      inputSchema: {
        path: pathParam,
        files: z.array(z.string()).optional().describe("only these res:// files or folders (default: everything that changed)"),
        ref: z.string().optional().describe("the commit to compare with (default HEAD), e.g. HEAD~1 or main"),
        to: z.string().optional().describe("a second commit: compare two commits instead of a commit with the files on disk"),
        against: z.string().optional().describe("with exactly one file in files: the earlier version as another file, instead of git"),
        detail: detailParam,
      },
      annotations: readOnly,
    },
    async ({ path, files, ref, to, against, detail }) =>
      guard(() => {
        const report = diffProject(where(path), {
          ...(files ? { files } : {}),
          ...(ref ? { ref } : {}),
          ...(to ? { to } : {}),
          ...(against ? { against } : {}),
          base: options.base,
          baseFiles: options.baseFiles,
        });
        const body = formatDiff(report, (detail ?? profile.detail) === "full" ? 200 : 25);
        return report.ok ? text(body) : failure(body);
      }),
  );

  tool(
    "godot_merge",
    {
      title: "Merge scenes and resources by meaning",
      description:
        "A three-way merge of .tscn, .tres and project.godot that knows what the files mean, offline. Git merges them line by line: two branches that each add a node to one scene conflict, or merge into a file Godot cannot load. This merges nodes by their path, ext_resources by uid or path, connections by signal, source, target and method, and properties one by one; resource ids of both sides are brought into one numbering and every reference follows. Only a property both sides set to different values is a conflict, reported with base, ours and theirs. Without theirs: the files a git merge, rebase or cherry-pick left in conflict (dry run; write: true puts the merged files in the working tree, then you git add them). With theirs (a branch or commit): a preview of merging it into HEAD. Never use a text editor on conflict markers in a scene.",
      inputSchema: {
        path: pathParam,
        theirs: z.string().optional().describe("a branch or commit: preview what merging it into HEAD does to the Godot files (nothing is written)"),
        files: z.array(z.string()).optional().describe("only these res:// files"),
        prefer: z.enum(["ours", "theirs"]).optional().describe("the side a conflict takes in the merged file (default ours); the conflict is reported either way"),
        write: z.boolean().optional().describe("write the merged files into the working tree (a merge in progress only; default false: show what it would be)"),
        detail: detailParam,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ path, theirs, files, prefer, write, detail }) =>
      guard(() => {
        const report = mergeProject(where(path), { ...(theirs ? { theirs } : {}), ...(files ? { files } : {}), ...(prefer ? { prefer } : {}), ...(write && !theirs ? { write: true } : {}) });
        const body = formatMergeReport(report, (detail ?? profile.detail) === "full" ? 200 : 25);
        return report.ok ? text(body) : failure(body);
      }),
  );

  tool(
    "godot_bisect",
    {
      title: "Which commit broke it",
      description:
        "Finds the first commit that has a problem, offline and without touching the working tree: reviews the project as it was at each commit (a copy from git in a temp folder) and halves the range. The problem is a review finding: of a rule (rule: \"api/unknown-member\"), in a file, with words in its message, or with none of these any finding of severity error. Give good (a commit known to be without it) or leave it out: history is then searched backwards 1, 2, 4, 8 ... commits. Returns the first bad commit and the last good one, the findings there, the files that commit changed (the finding is often in a file it did not touch: it removed something that file uses) and the godot_diff call to read the change. Use it when something that worked no longer does and many commits lie in between, instead of reading every diff.",
      inputSchema: {
        path: pathParam,
        bad: z.string().optional().describe("a commit that has the problem (default HEAD; uncommitted changes are not searched)"),
        good: z.string().optional().describe("a commit known to be without it, e.g. main or HEAD~30 (default: search backwards)"),
        rule: z.string().optional().describe("the problem is a finding of this review rule, e.g. api/unknown-member"),
        file: z.string().optional().describe("the problem is a finding in this res:// file"),
        text: z.string().optional().describe("the problem is a finding whose message holds this text"),
        max: z.number().int().min(2).max(5000).optional().describe("how many commits to look back when good is not given (default 200)"),
      },
      annotations: readOnly,
    },
    async ({ path, bad, good, rule, file, text: words, max }) =>
      guard(() => {
        const report = bisectProject(where(path), { base: options.base, baseFiles: options.baseFiles, ...(bad ? { bad } : {}), ...(good ? { good } : {}), ...(rule ? { rule } : {}), ...(file ? { file } : {}), ...(words ? { text: words } : {}), ...(max ? { max } : {}) });
        const body = formatBisect(report, profile.detail === "full" ? 40 : 15);
        return report.ok ? text(body) : failure(body);
      }),
  );

  tool(
    "godot_metrics",
    {
      title: "Complexity, signal flow and project statistics",
      description:
        "Three measurements from the project's files, offline. op complexity: cyclomatic complexity per function (1 plus every if, elif, for, while, match arm, and, or, ternary) with a grade A to F, lines and nesting; the functions above threshold (default 10) worst first, and the project average. Use it to pick what to split before you change it. op signals: every signal with who emits it and who connects to it (scenes and code), and three lists that are bugs: declared but never emitted, emitted but never connected, and a connection to a method that does not exist; mermaid: true draws the flow. op stats: counts of scripts, scenes, resources and assets, lines of code, comment and blank, how much is typed, the biggest scripts, and the heaviest scenes (nodes, depth, scripts, instances, sub-resources).",
      inputSchema: {
        path: pathParam,
        op: z.enum(["complexity", "signals", "stats"]).describe("what to measure"),
        threshold: z.number().int().min(1).optional().describe("complexity: list functions above this (default 10)"),
        mermaid: z.boolean().optional().describe("signals: return a mermaid flowchart instead of the lists"),
        limit: z.number().int().min(1).max(500).optional().describe("how many entries to list"),
      },
      annotations: readOnly,
    },
    async ({ path, op, threshold, mermaid, limit }) =>
      guard(() => {
        const dir = where(path);
        const load = { base: options.base, baseFiles: options.baseFiles };
        if (op === "complexity") return text(formatComplexity(complexityReport(dir, { ...load, ...(threshold ? { threshold } : {}) }), limit ?? (profile.detail === "full" ? 40 : 15)));
        if (op === "stats") return text(formatStats(projectStats(dir, load), limit ?? 10));
        const flow = signalFlow(dir, load);
        return text(mermaid ? formatSignalsMermaid(flow, limit ?? 30) : formatSignals(flow, limit ?? (profile.detail === "full" ? 60 : 20)));
      }),
  );

  tool(
    "godot_impact",
    {
      title: "What a change reaches, and what to run",
      description:
        "The blast radius of a change, offline: from the changed files (default: everything that differs from git HEAD, new files included; or `files`) backwards through the project's file graph (ext_resource, preload, class_name, includes, and paths the code loads later) to every scene that loads them, nearest first with the chain in between and the main scene marked; whether the change is global (an autoload or something an autoload loads, project.godot, a class_name many scripts use); the test files and saved scenarios that cover it; deleted files something still names; then the numbered checks to run for exactly this change (godot_review with the files, godot_check, the scenarios, the tests, the scene to play). Call it when you finished a set of edits, before you say the work is done: checking only the file you edited misses the scenes that instance it. Read-only.",
      inputSchema: {
        path: pathParam,
        files: z.array(z.string()).optional().describe("the changed res:// files (default: what differs from ref in git)"),
        ref: z.string().optional().describe("the commit to compare with when files is not given (default HEAD)"),
        detail: detailParam,
      },
      annotations: readOnly,
    },
    async ({ path, files, ref, detail }) =>
      guard(() =>
        text(
          formatImpact(
            impactOf(where(path), { ...(files ? { files } : {}), ...(ref ? { ref } : {}), base: options.base, baseFiles: options.baseFiles }),
            (detail ?? profile.detail) === "full" ? 40 : 12,
          ),
        ),
      ),
  );

  tool(
    "godot_collisions",
    {
      title: "Physics layers and masks: who detects whom",
      description:
        "The physics layers of the project, read from its scenes, offline. Use it when something falls through the floor, a bullet or pickup is not detected, body_entered never fires, or before you set a collision_layer or collision_mask. Without arguments: per physics world (2D, 3D) every layer in use with its name and bit value, every body, area, ray and TileSet physics layer with its layers and mask (instances and inherited scenes resolved), and what can never work: a mask that scans a layer nothing is on (the classic collision_mask = 3 meant as layer 3, which is the value 4), an area or ray with mask 0, an Area with monitoring off whose body_entered is connected, a body without a shape; plus the lines of code that change layers. `between: [a, b]` (node names or paths, scenes, class_names or Godot classes): whether a detects b and b detects a, why, and the mask value that fixes it. `value` says which layers a bit value means, `layers` the value of layer numbers. An error result when there are problems. Read-only.",
      inputSchema: {
        path: pathParam,
        between: z.array(z.string()).length(2).optional().describe('two names: who detects whom, e.g. ["Player", "Enemy"] or ["bullet.tscn", "Hurtbox"]'),
        value: z.number().int().min(0).max(4294967295).optional().describe("a collision_layer or collision_mask value: which layers it means"),
        layers: z.array(z.number().int().min(1).max(32)).optional().describe("layer numbers (1 to 32): the value to write"),
        detail: detailParam,
      },
      annotations: readOnly,
    },
    async ({ path, between, value, layers, detail }) =>
      guard(() => {
        const report = collisionMap(where(path), { base: options.base, baseFiles: options.baseFiles });
        if (value !== undefined || layers?.length) return text(formatBits(report, value, layers));
        if (between) {
          const answer = formatBetween(report, between[0]!, between[1]!);
          return answer.ok ? text(answer.text) : failure(answer.text);
        }
        const body = formatCollisions(report, (detail ?? profile.detail) === "full" ? 200 : 25);
        return report.ok ? text(body) : failure(body);
      }),
  );

  tool(
    "godot_undo",
    {
      title: "Undo the last Godotwright writes",
      description:
        "Undo what Godotwright wrote, newest first: scene and project edits, renames (moved files go back), migrations, fixes and model builds each keep the files as they were, in .godot/godotwright/journal/ (the last 40 writes). `steps` undoes that many writes (default 1); `list` only shows them. A file changed after the write (by hand or by another tool) stops the undo there, so your later edits are never lost silently; `force` undoes anyway. Use it when a write made things worse, instead of repairing by hand.",
      inputSchema: {
        path: pathParam,
        steps: z.number().int().min(1).max(40).optional().describe("how many writes to undo (default 1)"),
        list: z.boolean().optional().describe("only list the writes that can be undone"),
        force: z.boolean().optional().describe("undo even when a file changed after the write; those changes are lost"),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async ({ path, steps, list, force }) =>
      guard(() => {
        if (list) return text(formatJournal(readJournal(where(path)).entries));
        const result = undoJournal(where(path), { ...(steps ? { steps } : {}), ...(force ? { force: true } : {}) });
        const body = formatUndo(result);
        return result.blocked ? failure(body) : text(body);
      }),
  );

  tool(
    "godot_session",
    {
      title: "Start or stop a game session that stays up",
      description:
        "Load a scene in Godot 4.7 headless once and keep it running between calls, paused at frame 0, so godot_game can look at the live game and move it frame by frame without loading the world again (a big world can take a minute to load; godot_play loads it on every call). op `start` (scene: default the main scene; restart: true loads it again), `status`, or `stop`. Only this machine can reach it (a loopback port with a token), the project is not changed (the script lives in .godot/godotwright/), and the game quits by itself after `idle_minutes` without a request (default 15). Stop it when you are done.",
      inputSchema: {
        path: pathParam,
        op: z.enum(["start", "status", "stop"]).describe("start, status or stop"),
        scene: z.string().optional().describe("the res:// scene to load (default: the main scene)"),
        restart: z.boolean().optional().describe("stop a running session and load the scene again"),
        idle_minutes: z.number().int().min(1).max(240).optional().describe("quit after this many minutes without a request (default 15)"),
        timeout_seconds: z.number().int().min(10).max(3600).optional().describe("how long the scene may take to load (default 300)"),
        render: z.boolean().optional().describe("start: draw the game (a real window, xvfb-run without a display), so godot_look and godot_tune see pixels"),
        renderer: z.enum(["compat", "project"]).optional().describe("start with render: compat (default) or project (the project's own renderer)"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ path, op, scene, restart, idle_minutes, timeout_seconds, render, renderer }) => {
      try {
        const dir = where(path);
        if (op === "stop") return text((await stopSession(dir)) ? "session stopped\n" : "no session was running\n");
        if (op === "status") {
          if (!readSession(dir)) return text("no session is running; start one with op start\n");
          const { reply, diagnostics } = await gameRequest(dir, "status");
          return text(formatGame("status", reply, diagnostics));
        }
        const started = await startSession(dir, {
          godot: options.godot,
          ...(scene ? { scene } : {}),
          restart: restart === true,
          ...(idle_minutes ? { idleMinutes: idle_minutes } : {}),
          timeoutMs: (timeout_seconds ?? 300) * 1000,
          ...(render ? { render: true } : {}),
          ...(renderer ? { renderer } : {}),
        });
        return text(formatStart(started));
      } catch (error) {
        if (error instanceof GodotNotFoundError) return failure(`${error.message}\nUse godot_review for checks without Godot.`);
        if (error instanceof PlayError || error instanceof ProjectNotFoundError) return failure(error.message);
        return failure(error instanceof Error ? error.message : String(error));
      }
    },
  );

  tool(
    "godot_game",
    {
      title: "Look at and drive the running game session",
      description:
        "Ask the game godot_session started. op: tree (the live node tree), get (values now), set (a Node.property), call (a method), eval (a Godot Expression on the scene root), step (run `frames` with an `input` timeline counted from this step, sample `watch`, stop early `until` a condition holds; the same frame-exact input as godot_play), signals (record them; later steps list when they fired), layout (3D objects: position, size, and whether each rests on, floats above or sinks into what is below), ray (what a physics ray from-to hits), ui (visible controls at window `sizes`: clipped text, off-screen panels, overlapping buttons, small targets), errors (what the game printed since the last call), reload (load edited scripts into the running game; a script that does not compile stays as it was). Every answer ends with the new errors and warnings. Time only moves on a step, so the session is deterministic. Use it to try a fix live or to reach a state that is hard to reach.",
      inputSchema: {
        path: pathParam,
        op: z.enum(["tree", "get", "set", "call", "eval", "step", "signals", "layout", "ray", "ui", "errors", "reload"]).describe("what to do"),
        files: z.array(z.string()).optional().describe("reload: res:// scripts to reload (default: every script changed since the session started or the last reload)"),
        from: z.string().optional().describe("ray: start, Vector3(...) or Vector2(...)"),
        to: z.string().optional().describe("ray: end"),
        sizes: z.array(z.string()).optional().describe("ui: window sizes such as 1280x720 or 720x1280 (default the size the project sets)"),
        root: z.string().optional().describe("tree and layout: start at this node (default the scene root)"),
        depth: z.number().int().min(0).max(20).optional().describe("tree: levels to show (default 3)"),
        limit: z.number().int().min(1).max(1000).optional().describe("tree: nodes to show (default 80)"),
        watch: z.array(z.string()).optional().describe('get and step: values to read, e.g. "Hero.position", "Hero.is_on_floor()"'),
        target: z.string().optional().describe("set: Node.property"),
        value: z.string().optional().describe("set: the new value as Godot writes it, e.g. Vector3(0, 30, 0)"),
        node: z.string().optional().describe("call: node path from the scene root"),
        method: z.string().optional().describe("call: method name"),
        args: z.array(z.string()).optional().describe("call: arguments as Godot values"),
        expr: z.string().optional().describe('eval: the expression, e.g. get_node("Hero").velocity.length()'),
        frames: z.number().int().min(1).max(100_000).optional().describe("step: frames to run (default 60)"),
        input: z.string().optional().describe('step: "0 press jump; 10 release jump; 20 hold right 30"'),
        every: z.number().int().min(1).optional().describe("step: sample every n frames (default: about 10 samples)"),
        until: z.string().optional().describe('step: stop at the first frame where this holds, "Hero.is_on_floor() == true"'),
        signals: z.array(z.string()).optional().describe("signals: Node.signal to record"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (a) => {
      try {
        const dir = where(a.path);
        if (a.op === "errors") {
          const d = newDiagnostics(dir);
          return text(d.length ? `${d.map(formatDiagnostic).join("\n")}\n` : "no new errors or warnings\n");
        }
        if (a.op === "reload") {
          const { reply, diagnostics, others } = await reloadScripts(dir, a.files);
          const body = formatGame("reload", { ...reply, others }, diagnostics);
          return reply["ok"] && !((reply["failed"] as string[] | undefined)?.length) ? text(body) : failure(body);
        }
        let payload: Record<string, unknown> = {};
        let timeout: number | undefined;
        if (a.op === "tree") payload = { root: a.root ?? ".", depth: a.depth ?? 3, limit: a.limit ?? 80 };
        else if (a.op === "get") payload = { watch: a.watch ?? [] };
        else if (a.op === "set") {
          if (!a.target || a.value === undefined) return failure("set needs target (Node.property) and value");
          payload = { path: a.target, value: a.value };
        } else if (a.op === "call") {
          if (!a.method) return failure("call needs node and method");
          payload = { node: a.node ?? ".", method: a.method, args: a.args ?? [] };
        } else if (a.op === "eval") {
          if (!a.expr) return failure("eval needs expr");
          payload = { expr: a.expr };
        } else if (a.op === "signals") payload = { signals: a.signals ?? [] };
        else if (a.op === "layout") payload = { root: a.root ?? ".", limit: a.limit ?? 60 };
        else if (a.op === "ray") {
          if (!a.from || !a.to) return failure("ray needs from and to, e.g. Vector3(0, 10, 0) and Vector3(0, -10, 0)");
          payload = { from: a.from, to: a.to };
        } else if (a.op === "ui") payload = { sizes: a.sizes ?? [] };
        else if (a.op === "step") {
          const frames = a.frames ?? 60;
          payload = stepPayload({ frames, ...(a.input ? { input: a.input } : {}), watch: a.watch ?? [], ...(a.every ? { every: a.every } : {}), ...(a.until ? { until: a.until } : {}) });
          timeout = Math.max(60_000, frames * 200);
        }
        const { reply, diagnostics } = await gameRequest(dir, a.op, payload, timeout);
        const body = formatGame(a.op, reply, diagnostics, a.watch ?? [], profile.detail === "full");
        return reply["ok"] ? text(body) : failure(body);
      } catch (error) {
        if (error instanceof PlayError || error instanceof ProjectNotFoundError) return failure(error.message);
        return failure(error instanceof Error ? error.message : String(error));
      }
    },
  );

  /** A PNG as MCP image content. */
  const pngContent = (file: string) => ({ type: "image" as const, data: readFileSync(file).toString("base64"), mimeType: "image/png" });

  tool(
    "godot_look",
    {
      title: "Judge how a scene looks",
      description:
        "Render a scene (or look at the godot_session started with render, or the game run with F5: target live) and judge the frame like an art director: exposure, contrast, palette drift against a baseline, and per object whether it is hidden behind something, blends in, floats above or sinks into what is below, has a contact shadow, has a believable size, and has enough texture detail. Uses an ID pass, silhouettes and a render without shadows, so it knows which pixel is which object. Returns verdicts, a 0-100 score and an annotated PNG. expect checks claims such as \"score >= 70\", \"frame not dark\", \"Crate grounded\", \"Crate has contact shadow\", \"Gem visible >= 5%\". renderer compat (default; works with a software GPU) or project (the project's own renderer, for SSAO, SDFGI and the real tonemap).",
      inputSchema: {
        path: pathParam,
        target: z.enum(["scene", "session", "live"]).optional().describe("scene (default): render it once; session: the running godot_session (start it with render: true); live: the game run with F5"),
        scene: z.string().optional().describe("target scene: the res:// scene (default the main scene)"),
        nodes: z.array(z.string()).optional().describe('only objects whose name or path matches these globs, e.g. ["Crate", "Props/*"] (default: the biggest on screen)'),
        max_nodes: z.number().int().min(1).max(24).optional().describe("objects to judge (default 12)"),
        expect: z.array(z.string()).optional().describe('claims to check, e.g. ["frame not dark", "Crate grounded", "score >= 70"]'),
        width: z.number().int().min(64).max(3840).optional().describe("target scene: frame width (default the project's)"),
        height: z.number().int().min(64).max(2160).optional().describe("target scene: frame height"),
        renderer: z.enum(["compat", "project"]).optional().describe("target scene: compat (default) or project"),
        shadows: z.boolean().optional().describe("false skips the render without shadows (no contact-shadow check)"),
        update_baseline: z.boolean().optional().describe("write this frame's palette as the baseline (.godotwright/look/)"),
        instance: z.number().int().optional().describe("live: which game, by process id, when several run"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (a) => {
      try {
        const r = await look(where(a.path), {
          godot: options.godot,
          ...(a.target ? { target: a.target } : {}),
          ...(a.scene ? { scene: a.scene } : {}),
          ...(a.nodes?.length ? { nodes: a.nodes } : {}),
          ...(a.max_nodes ? { maxNodes: a.max_nodes } : {}),
          ...(a.expect?.length ? { expect: a.expect } : {}),
          ...(a.width ? { width: a.width } : {}),
          ...(a.height ? { height: a.height } : {}),
          ...(a.renderer ? { renderer: a.renderer } : {}),
          ...(a.shadows === false ? { shadows: false } : {}),
          ...(a.update_baseline ? { updateBaseline: true } : {}),
          ...(a.instance ? { instance: a.instance } : {}),
        });
        const shot = r.files.annotated ?? r.files.beauty;
        const content = [{ type: "text" as const, text: formatLook(r) }, ...(shot && existsSync(shot) ? [pngContent(shot)] : [])];
        return r.claims.some((c) => !c.ok) ? { content, isError: true } : { content };
      } catch (error) {
        if (error instanceof GodotNotFoundError) return failure(`${error.message}\nUse godot_review for checks without Godot.`);
        return failure(error instanceof Error ? error.message : String(error));
      }
    },
  );

  tool(
    "godot_tune",
    {
      title: "Try values in the running game and keep the good ones",
      description:
        "Change a value in the running game and see what it does, then save the values you keep into the scene or resource they come from. target session (a godot_session; start it with render: true to measure the frame) or live (the game run with F5, through the live addon). op set (node: a node path, or camera, environment, sun; prop: e.g. light_energy, environment:tonemap_exposure, surface_material_override/0:albedo_color; value: a number, true/false, \"#rrggbb\", [x, y, z]) answers before, after, where it would be saved, and how the frame changed (luma, contrast, saturation, changed pixels). op list shows the tuned values, reset puts them back, save writes them: a dry run unless write: true, journaled (godot_undo). Values set by code, an animation or an imported model are refused with the reason.",
      inputSchema: {
        path: pathParam,
        target: z.enum(["session", "live"]).optional().describe("session (default) or live"),
        op: z.enum(["set", "list", "reset", "save"]).describe("set, list, reset or save"),
        node: z.string().optional().describe("set: node path, or camera, environment, sun; reset and save: only this one"),
        prop: z.string().optional().describe("set: the property, ':' walks into resources; reset and save: only this one"),
        value: z.union([z.number(), z.boolean(), z.string(), z.array(z.number())]).optional().describe('set: the value, e.g. 0.6, true, "#ffcc88", [0, 1, 0]'),
        write: z.boolean().optional().describe("save: write the files (default false: show the changes)"),
        instance: z.number().int().optional().describe("live: which game, by process id"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (a) => {
      try {
        const r = await tune(where(a.path), { op: a.op, ...(a.target ? { target: a.target } : {}), ...(a.node ? { node: a.node } : {}), ...(a.prop ? { prop: a.prop } : {}), ...(a.value !== undefined ? { value: a.value } : {}), write: a.write === true, ...(a.instance ? { instance: a.instance } : {}) });
        const body = formatTune(r);
        return r.saves?.some((s) => s.error || s.plan.kind === "refused") ? failure(body) : text(body);
      } catch (error) {
        return failure(error instanceof Error ? error.message : String(error));
      }
    },
  );

  tool(
    "godot_capture",
    {
      title: "Record a scene: frames, motion, pops and sound",
      description:
        "Record a scene with Godot's Movie Maker at a fixed frame rate (so it is the same every run), with an optional input timeline as godot_play takes it (\"10 press jump; 20 release jump\", in frames of the recording). Answers a contact sheet (returned as an image), how much moves from frame to frame, pops (frames where most of the picture changes at once: a cut, a flash, a teleport), and the sound: loudness (LUFS), true peak, clipping, silence. Makes an mp4 with the sound when ffmpeg is installed, otherwise gives the ffmpeg command. Needs a screen (a display, or xvfb-run).",
      inputSchema: {
        path: pathParam,
        scene: z.string().optional().describe("the res:// scene (default the main scene)"),
        fps: z.number().int().min(1).max(60).optional().describe("frames per second (default 30)"),
        seconds: z.number().min(0.1).max(30).optional().describe("length (default 3)"),
        input: z.string().optional().describe('input timeline in frames of the recording, e.g. "10 press jump; 20 release jump"'),
        width: z.number().int().min(64).max(3840).optional().describe("frame width"),
        height: z.number().int().min(64).max(2160).optional().describe("frame height"),
        video: z.boolean().optional().describe("false: no mp4"),
        renderer: z.enum(["compat", "project"]).optional().describe("compat (default) or project"),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (a) => {
      try {
        const r = await capture(where(a.path), {
          godot: options.godot,
          ...(a.scene ? { scene: a.scene } : {}),
          ...(a.fps ? { fps: a.fps } : {}),
          ...(a.seconds ? { seconds: a.seconds } : {}),
          ...(a.input ? { input: a.input } : {}),
          ...(a.width ? { width: a.width } : {}),
          ...(a.height ? { height: a.height } : {}),
          ...(a.video === false ? { video: false } : {}),
          ...(a.renderer ? { renderer: a.renderer } : {}),
        });
        return { content: [{ type: "text" as const, text: formatCapture(r) }, ...(r.sheet && existsSync(r.sheet) ? [pngContent(r.sheet)] : [])] };
      } catch (error) {
        if (error instanceof GodotNotFoundError) return failure(error.message);
        return failure(error instanceof Error ? error.message : String(error));
      }
    },
  );

  tool(
    "godot_feel",
    {
      title: "Measure how a character controller feels",
      description:
        "Put the actor's scene in an arena and play input sweeps headless at a fixed frame rate, so the numbers are the same on every run: input latency, frames to top speed and to stop, turn-around, top speed, the jump (apex height and in tiles, time to apex, airtime, fall/rise gravity ratio, hang at the apex, variable jump height), coyote time and jump buffer in frames, camera lag and jerk, and hit-stop. Each number is judged against a genre's ranges (or .godotwright/feel.json) with a hint naming the value to change; curves.csv holds every frame. display: true also runs it on a screen in real time for frame pacing and GPU time (never a failure). save keeps the jump as a regression scenario for godotwright ci. An error result when a metric is outside its target. Run it after every change to movement or combat code.",
      inputSchema: {
        path: pathParam,
        actor: z.string().optional().describe("the actor: a res:// scene, or a node in scene (default: found from the project)"),
        scene: z.string().optional().describe("the level the actor is in (default the main scene)"),
        genre: z.enum(GENRES).optional().describe("the targets to judge against (default platformer, or feel.json)"),
        probes: z.array(z.enum(FEEL_PROBES as [string, ...string[]])).optional().describe("what to measure (default all but pacing)"),
        actions: z.object({ left: z.string().optional(), right: z.string().optional(), jump: z.string().optional(), hit: z.string().optional() }).optional().describe("input actions (default: the ones the actor's script reads)"),
        tile: z.number().positive().optional().describe("tile size, for the apex in tiles"),
        display: z.boolean().optional().describe("also measure frame pacing and GPU time on a screen"),
        save: z.string().optional().describe("save the jump as a scenario of this name"),
        overwrite: z.boolean().optional().describe("replace a saved scenario of that name"),
        timeout_seconds: z.number().int().min(10).max(3600).optional().describe("timeout per Godot run (default 300)"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (a) => {
      try {
        const r = await feel(where(a.path), {
          godot: options.godot,
          ...(a.actor ? { actor: a.actor } : {}),
          ...(a.scene ? { scene: a.scene } : {}),
          ...(a.genre ? { genre: a.genre } : {}),
          ...(a.probes ? { probes: a.probes as typeof FEEL_PROBES } : {}),
          ...(a.actions ? { actions: a.actions } : {}),
          ...(a.tile ? { tile: a.tile } : {}),
          ...(a.display ? { display: true } : {}),
          ...(a.save ? { save: a.save } : {}),
          ...(a.overwrite ? { overwrite: true } : {}),
          ...(a.timeout_seconds ? { timeoutMs: a.timeout_seconds * 1000 } : {}),
        });
        return r.failed ? failure(formatFeel(r)) : text(formatFeel(r));
      } catch (error) {
        if (error instanceof GodotNotFoundError) return failure(`${error.message}\nWithout Godot, godot_review checks the movement code statically.`);
        if (error instanceof FeelError || error instanceof FeelConfigError || error instanceof PlayError || error instanceof ProjectNotFoundError) return failure(error.message);
        throw error;
      }
    },
  );

  tool(
    "godot_sound",
    {
      title: "Find, measure, make and wire game sounds",
      description:
        "The sound of a game. op scan (no Godot): audio players without a stream, play() every frame, 3D players without attenuation, unknown or unused buses, gameplay events (jump, shoot, damage, death, pickup, explosion, land) whose code plays no sound, players nothing plays, everything on Master. op measure: each .wav (and .ogg header, or .ogg loudness with render: true through Godot) as a game sound: loudness (LUFS), true peak (keep under -1 dBTP), clipping, silence before it starts, and sounds of one kind more than 3 LU apart. op generate: a seeded sound effect from a preset (jump, shoot, hit, pickup, explosion, powerup, blip, land, step) with optional params, normalized to -3 dBTP, as 44.1 kHz WAV; the same preset and seed give the same bytes. Dry run unless write (default file res://audio/sfx/<preset>_<seed>.wav). op wire: adds an AudioStreamPlayer with the stream to a scene and a .play() line in a function of the parent's script (dry run unless write; godot_undo takes it back). After changing audio, run op scan.",
      inputSchema: {
        path: pathParam,
        op: z.enum(["scan", "measure", "generate", "wire"]).describe("what to do"),
        files: z.array(z.string()).optional().describe("measure: res:// files or folders (default every .wav and .ogg)"),
        render: z.boolean().optional().describe("measure: render .ogg files with Godot to measure their loudness"),
        preset: z.enum(PRESETS).optional().describe("generate: the kind of sound"),
        seed: z.number().int().optional().describe("generate: the variation (default 1)"),
        params: z.record(z.string(), z.union([z.number(), z.string()])).optional().describe("generate: synth parameters over the preset (freq, slide, sustain, decay, wave, ...)"),
        peak: z.number().max(-0.5).optional().describe("generate: true-peak target in dBTP (default -3)"),
        out: z.string().optional().describe("generate: the res:// .wav to write"),
        overwrite: z.boolean().optional().describe("generate: replace an existing file"),
        scene: z.string().optional().describe("wire: the res:// scene"),
        parent: z.string().optional().describe("wire: the node the player goes under (default the root)"),
        name: z.string().optional().describe("wire: the player's name, e.g. JumpSound"),
        stream: z.string().optional().describe("wire: the res:// sound"),
        type: z.enum(["AudioStreamPlayer", "AudioStreamPlayer2D", "AudioStreamPlayer3D"]).optional().describe("wire: the player type (default AudioStreamPlayer)"),
        bus: z.string().optional().describe("wire: the bus"),
        function: z.string().optional().describe("wire: the function of the parent's script that plays it"),
        after: z.string().optional().describe("wire: put the play() after the first line of the function that contains this text"),
        write: z.boolean().optional().describe("generate and wire: write the files (default: dry run)"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (a) => {
      try {
        if (a.op === "wire" && (!a.scene || !a.name || !a.stream)) return failure("op wire needs scene, name and stream");
        const r = await sound(where(a.path), {
          op: a.op,
          godot: options.godot,
          ...(a.files ? { files: a.files } : {}),
          ...(a.render ? { render: true } : {}),
          ...(a.preset ? { preset: a.preset } : {}),
          ...(a.seed !== undefined ? { seed: a.seed } : {}),
          ...(a.params ? { params: a.params as never } : {}),
          ...(a.peak !== undefined ? { peak: a.peak } : {}),
          ...(a.out ? { out: a.out } : {}),
          ...(a.overwrite ? { overwrite: true } : {}),
          ...(a.write ? { write: true } : {}),
          ...(a.op === "wire"
            ? { wire: { scene: a.scene!, name: a.name!, stream: a.stream!, ...(a.parent ? { parent: a.parent } : {}), ...(a.type ? { type: a.type } : {}), ...(a.bus ? { bus: a.bus } : {}), ...(a.function ? { function: a.function } : {}), ...(a.after ? { after: a.after } : {}) } }
            : {}),
        });
        const body = formatSound(r);
        const bad = (r.op === "scan" && r.scan.issues.some((i) => i.severity !== "info")) || (r.op === "measure" && (r.measure.sounds.some((s) => s.problems.length) || r.measure.spread.length > 0));
        return bad ? failure(body) : text(body);
      } catch (error) {
        if (error instanceof GodotNotFoundError) return failure(`${error.message}\nWithout Godot, measure reads .wav files and .ogg headers; leave render out.`);
        if (error instanceof SoundError || error instanceof WireError || error instanceof ProjectNotFoundError) return failure(error.message);
        return failure(error instanceof Error ? error.message : String(error));
      }
    },
  );

  tool(
    "godot_playtest",
    {
      title: "Play a level to its goal: completable, stuck or soft-locked",
      description:
        "Play a 2D platformer level to its goals the way a player would, headless. It reads the level (TileMapLayers, static bodies, hazards, springs, moving platforms, goals), measures the actor's jump with godot_feel, finds a path on the grid and drives the actor along it with the real controls, then says whether the level is completable and in how many frames, which goal cannot be reached and the nearest place the player can get to (with a map), where the player got stuck, places the player can fall into but never leave (soft locks), and deaths or respawns. Goals: reach:<node>, reach:group:<group>, collect:<group>, signal:<Node>.<signal>, until:<GDScript condition> (default: a goal group or a node named Goal, Exit, Finish or Flag). op plan says what it would do without Godot; op replay plays a recorded timeline. save keeps the run as a scenario (shrink first to keep only the presses that matter). 3D levels need a NavigationRegion3D and get a navigation-path check. An error result when the level is not completable or the player gets stuck.",
      inputSchema: {
        path: pathParam,
        op: z.enum(["run", "plan", "replay"]).optional().describe("run (default), plan (no Godot) or replay"),
        scene: z.string().optional().describe("the level (default the main scene)"),
        actor: z.string().optional().describe("the player's node (default: group player, else the first CharacterBody)"),
        goals: z.array(z.string()).optional().describe('goals, e.g. ["reach:Exit", "collect:coins"]'),
        frames: z.number().int().min(60).max(36_000).optional().describe("frames to play at most (default 3600)"),
        seed: z.number().int().optional().describe("seed for the choices the pilot makes"),
        reach: z.object({ up: z.number().int().min(0), across: z.number().int().min(0), springUp: z.number().int().min(0).optional() }).optional().describe("jump reach in cells (default measured)"),
        actions: z.object({ left: z.string().optional(), right: z.string().optional(), jump: z.string().optional() }).optional().describe("input actions"),
        input: z.string().optional().describe("replay: the timeline (a run's recorded)"),
        save: z.string().optional().describe("save the run as a scenario of this name"),
        shrink: z.boolean().optional().describe("shrink the recording before saving"),
        overwrite: z.boolean().optional().describe("replace a saved scenario"),
        timeout_seconds: z.number().int().min(10).max(3600).optional().describe("timeout per Godot run (default 300)"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (a) => {
      try {
        const r = await playtest(where(a.path), {
          godot: options.godot,
          ...(a.op ? { op: a.op } : {}),
          ...(a.scene ? { scene: a.scene } : {}),
          ...(a.actor ? { actor: a.actor } : {}),
          ...(a.goals ? { goals: a.goals } : {}),
          ...(a.frames ? { frames: a.frames } : {}),
          ...(a.seed !== undefined ? { seed: a.seed } : {}),
          ...(a.reach ? { reach: a.reach } : {}),
          ...(a.actions ? { actions: a.actions } : {}),
          ...(a.input ? { input: a.input } : {}),
          ...(a.save ? { save: a.save } : {}),
          ...(a.shrink ? { shrink: true } : {}),
          ...(a.overwrite ? { overwrite: true } : {}),
          ...(a.timeout_seconds ? { timeoutMs: a.timeout_seconds * 1000 } : {}),
        });
        const body = formatPlaytest(r);
        return r.verdict === "not completable" || r.verdict === "blocked" || r.softlocks.length || (r.saved && !r.saved.ok) ? failure(body) : text(body);
      } catch (error) {
        if (error instanceof GodotNotFoundError) return failure(`${error.message}\nop plan works without Godot.`);
        if (error instanceof PlaytestError || error instanceof FeelError || error instanceof PlayError || error instanceof ProjectNotFoundError) return failure(error.message);
        throw error;
      }
    },
  );

  tool(
    "godot_live",
    {
      title: "See and drive the game the user runs with F5",
      description:
        "The game the user runs from the editor (F5), through the optional live addon: op install puts it in the project (enable it, then F5), uninstall removes it, addon says whether it is there. status (scene, renderer, GPU, fps), inspect (what: tree, get with watch, layout, ray, monitors), perf (frame, process, physics and GPU times and draw calls over the last seconds, p50/p95/p99, spikes with their cause; wait measures the next seconds), screenshot (the real frame from the real GPU and renderer, returned as an image), input (a godot_play timeline; then: screenshot or perf). The link listens on 127.0.0.1 with a token in a file only this user can read, only in games run from the editor or debug builds started with --godotwright-live, never in a release export. godot_tune and godot_look take target live too.",
      inputSchema: {
        path: pathParam,
        op: z.enum(["install", "uninstall", "addon", "status", "inspect", "perf", "screenshot", "input"]).describe("what to do"),
        what: z.enum(["tree", "get", "layout", "ray", "monitors"]).optional().describe("inspect: what to show (default tree)"),
        root: z.string().optional().describe("inspect tree and layout: start at this node"),
        depth: z.number().int().min(0).max(20).optional().describe("inspect tree: levels (default 3)"),
        limit: z.number().int().min(1).max(1000).optional().describe("inspect tree: nodes (default 80)"),
        watch: z.array(z.string()).optional().describe('inspect get: values, e.g. ["Player.position"]'),
        from: z.string().optional().describe("inspect ray: start"),
        to: z.string().optional().describe("inspect ray: end"),
        seconds: z.number().min(0.1).max(20).optional().describe("perf: seconds of frames (default 5)"),
        wait: z.boolean().optional().describe("perf: measure the next seconds instead of the last"),
        budget_ms: z.number().min(1).max(1000).optional().describe("perf: the frame budget (default 16.7)"),
        scale: z.number().min(0.1).max(1).optional().describe("screenshot: scale"),
        input: z.string().optional().describe('input: "0 press jump; 10 release jump"'),
        then: z.enum(["screenshot", "perf"]).optional().describe("input: afterwards"),
        instance: z.number().int().optional().describe("which game, by process id, when several run"),
        timeout_seconds: z.number().min(1).max(120).optional().describe("how long to wait for the game"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (a) => {
      try {
        const project = where(a.path);
        if (a.op === "addon") return text(formatAddonState(addonState(project, LIVE_ADDON), LIVE_ADDON));
        if (a.op === "install") return text(formatInstall(installAddon(project, {}, LIVE_ADDON), LIVE_ADDON));
        if (a.op === "uninstall") return text(formatUninstall(uninstallAddon(project, LIVE_ADDON), LIVE_ADDON));
        const r = await live(project, {
          op: a.op,
          ...(a.what ? { what: a.what } : {}),
          ...(a.root ? { root: a.root } : {}),
          ...(a.depth !== undefined ? { depth: a.depth } : {}),
          ...(a.limit ? { limit: a.limit } : {}),
          ...(a.watch ? { watch: a.watch } : {}),
          ...(a.from ? { from: a.from } : {}),
          ...(a.to ? { to: a.to } : {}),
          ...(a.seconds ? { seconds: a.seconds } : {}),
          ...(a.wait ? { wait: true } : {}),
          ...(a.budget_ms ? { budgetMs: a.budget_ms } : {}),
          ...(a.scale ? { scale: a.scale } : {}),
          ...(a.input ? { input: a.input } : {}),
          ...(a.then ? { then: a.then } : {}),
          ...(a.instance ? { instance: a.instance } : {}),
          ...(a.timeout_seconds ? { timeoutMs: a.timeout_seconds * 1000 } : {}),
        });
        const shot = r.screenshot?.file;
        return { content: [{ type: "text" as const, text: formatLive(r) }, ...(shot && existsSync(shot) ? [pngContent(shot)] : [])] };
      } catch (error) {
        return failure(error instanceof Error ? error.message : String(error));
      }
    },
  );

  tool(
    "godot_logs",
    {
      title: "Read the errors of the game the user ran",
      description:
        "The errors and warnings of a game the user ran from the editor (F5/F6) or any other way, read from the log file the game writes itself (user://logs/godot.log), so they reach you whatever the editor's language and without the addon. user:// is found as Godot finds it (project name, custom user dir, the OS folder). Each entry: res://file:line, severity, message and the GDScript call chain (Godot 4.5+), with the lessons for the message. Before 4.5, Godot sends a GDScript runtime error of an editor run to the debugger only, not the log; the answer says so. Without `since` it reads the newest run (Godotwright's own Godot runs log to a temp file, never here); pass the `since` of the last answer to get only what is new: a new run of the game and Godot's log rotation are followed. godot_editor play returns a cursor for the run it starts. `wait_seconds` waits for the first error. When file logging is off it says so and names the setting to turn on. Read-only (it counts shown lessons in the local learning file).",
      inputSchema: {
        path: pathParam,
        since: z.string().optional().describe("the cursor the last answer gave (next: since ...); leave it out for the newest run"),
        wait_seconds: z.number().min(0).max(120).optional().describe("wait up to this long for an error or warning (default 0: read once)"),
        limit: z.number().int().min(1).max(200).optional().describe(`errors and warnings to list (default ${profile.detail === "full" ? 60 : 20})`),
        where: z.boolean().optional().describe("also show where user:// and the log are, and the settings that decide it"),
        user_dir: z.string().optional().describe("the folder user:// is, when the game runs as another user, in WSL, in a container or in a Flatpak (a Flathub editor's sandbox is found by itself on Linux)"),
      },
      annotations: writesLearning,
    },
    async ({ path, since, wait_seconds, limit, where: show, user_dir }) =>
      guardAsync(async () => {
        const report = await waitGameLog(where(path), {
          ...(since ? { since } : {}),
          ...(user_dir ? { userDir: where(user_dir) } : {}),
          waitMs: (wait_seconds ?? 0) * 1000,
        });
        const body = formatGameLog(report, { limit: limit ?? (profile.detail === "full" ? 60 : 20), where: show === true });
        return logProblem(report) ? failure(body) : text(body);
      }),
  );

  tool(
    "godot_debug",
    {
      title: "Debug: breakpoints, stepping, variables",
      description:
        'Godot\'s own debugger without the editor: see what the variables really were instead of adding print(). op run (default) plays a scene headless with an `input` timeline and answers in one call: it stops at every script error and at each `break` ("player.gd:42", "Player.take_damage if amount > 5"), reports the line, the locals, the members the function uses, what is null or a freed object, and the callers with their locals, then goes on. "enemy.gd:30 log hp, target.position" writes values down on every hit instead (a print without touching the code). `follow: 20` runs the next 20 lines after the first stop one by one and shows what each changed (`into` enters calls). To look around by hand, op start keeps the game standing still between calls: then step, next, out, continue, pause, look (`level` for a caller), eval, break, clear and stop. Nothing in the project changes. GDScript conditions and expressions need Godot 4.4+. For C# use Godot .NET, dotnet build and netcoredbg on PATH. C# stops on uncaught exceptions with locals and callers. Breakpoints and stepping are GDScript only.',
      inputSchema: {
        path: pathParam,
        op: z.enum(["run", ...DEBUG_OPS]).optional().describe("run (default): all in one call; start and the rest: a game that waits between calls"),
        break: z.array(z.string()).optional().describe('where to stop: "player.gd:42", "Player.take_damage if amount > 5"; op run also "enemy.gd:30 log hp, target" (write down and go on)'),
        eval: z.array(z.string()).optional().describe('expressions to work out at every stop: "hp * 2", "target.position", "get_parent().name"'),
        follow: z.number().int().min(1).max(500).optional().describe("run: lines to go through one by one after the first stop"),
        into: z.boolean().optional().describe("run with follow: go into called functions too"),
        hits: z.number().int().min(1).max(1000).optional().describe("run: stops per breakpoint (default 3), rows per log (default 40)"),
        count: z.number().int().min(1).max(500).optional().describe("step and next: lines (default 1)"),
        level: z.number().int().min(0).max(100).optional().describe("look and eval: the caller, 0 is the function it stands in"),
        scene: z.string().optional().describe("run and start: res:// scene (default: the main scene)"),
        input: z.string().optional().describe('run and start: input timeline as in godot_play: "10 press jump; 30 release jump; 40 hold right 20"'),
        frames: z.number().int().min(1).max(10_000_000).optional().describe("physics frames until the game ends (default 300; start: 36000, which can go by in a minute: headless runs as fast as it can)"),
        wait_seconds: z.number().min(0.1).max(300).optional().describe("start and continue: how long to wait for a stop (default 30)"),
        timeout_seconds: z.number().int().min(10).max(3600).optional().describe("run: timeout (default 300)"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (a) => {
      try {
        const dir = where(a.path);
        const op = a.op ?? "run";
        const shared = {
          ...(options.godot ? { godot: options.godot } : {}),
          ...(a.scene ? { scene: a.scene } : {}),
          ...(a.input ? { input: a.input } : {}),
          ...(a.frames ? { frames: a.frames } : {}),
          ...(a.break ? { breaks: a.break } : {}),
          ...(a.eval ? { eval: a.eval } : {}),
        };
        if (op === "run") {
          const report = await debugScene(dir, { ...shared, ...(a.follow ? { follow: a.follow } : {}), ...(a.into ? { into: true } : {}), ...(a.hits ? { hits: a.hits } : {}), timeoutMs: (a.timeout_seconds ?? 300) * 1000 });
          return text(formatDebug(report));
        }
        const wait = a.wait_seconds ? { waitSeconds: a.wait_seconds } : {};
        const answer =
          op === "start"
            ? await startDebugSession(dir, { ...shared, ...wait })
            : await debugSession(dir, op, { ...wait, ...(a.count ? { count: a.count } : {}), ...(a.level !== undefined ? { level: a.level } : {}), ...(a.break ? { breaks: a.break } : {}), ...(a.eval ? { exprs: a.eval } : {}) });
        return text(answer.text);
      } catch (error) {
        if (error instanceof GodotNotFoundError) return failure(`${error.message}\nUse godot_review for the null-flow checks without Godot.`);
        if (error instanceof PlayError || error instanceof ProjectNotFoundError || error instanceof DebugLinkError) return failure(error.message);
        throw error;
      }
    },
  );

  tool(
    "godot_perf",
    {
      title: "Measure a scene's frame times",
      description:
        "Run a scene in Godot 4.7 headless and measure it the way a player feels it: frame-time p50, p95, p99 and max against a budget (default 16.6 ms), the physics step apart from the rest of the frame, the slowest frames with what changed on them (nodes made or freed in one frame, a heavy physics step, script work), node and orphan counts, and the change since the last run of the same scene (kept in .godot/godotwright/perf/). Headless measures the CPU side (scripts, physics, scene work), not the GPU. `input` plays a timeline as godot_play does, to measure while something happens. An error result when p95 is over budget or more than 10% worse than last time. When the scene is over budget, slower than before or has slow frames (or with functions: true), a second run with the script profiler of Godot names the GDScript functions that take the time: ms per frame, calls, share and their worst frame, with file:line. Lessons that fit the numbers are named. Measure before and after every performance change.",
      inputSchema: {
        path: pathParam,
        scene: z.string().optional().describe("the res:// scene to measure (default: the main scene)"),
        frames: z.number().int().min(10).max(50_000).optional().describe("frames to measure (default 600)"),
        warmup: z.number().int().min(0).max(10_000).optional().describe("frames to run first without measuring (default 60)"),
        input: z.string().optional().describe('input while measuring: "10 hold right 300"'),
        budget_ms: z.number().positive().optional().describe("frame budget in ms (default 16.6)"),
        baseline: z.boolean().optional().describe("compare with and save the last run of this scene (default true)"),
        functions: z.boolean().optional().describe("which script functions take the time: true always, false never (default: when something is slow)"),
        timeout_seconds: z.number().int().min(10).max(3600).optional().describe("timeout of the run (default 300)"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ path, scene, frames, warmup, input, budget_ms, baseline, functions, timeout_seconds }) => {
      try {
        const report = await perfScene(where(path), {
          godot: options.godot,
          ...(scene ? { scene } : {}),
          ...(frames ? { frames } : {}),
          ...(warmup !== undefined ? { warmup } : {}),
          ...(input ? { input } : {}),
          ...(budget_ms ? { budgetMs: budget_ms } : {}),
          baseline: baseline !== false,
          ...(functions !== undefined ? { functions } : {}),
          timeoutMs: (timeout_seconds ?? 300) * 1000,
        });
        const body = formatPerf(report);
        return report.verdict === "ok" && report.run.finished ? text(body) : failure(body);
      } catch (error) {
        if (error instanceof GodotNotFoundError) return failure(`${error.message}\nUse godot_review for the static performance checks without Godot.`);
        if (error instanceof PlayError || error instanceof ProjectNotFoundError) return failure(error.message);
        throw error;
      }
    },
  );

  tool(
    "godot_leaks",
    {
      title: "Find what leaks per scene reload",
      description:
        "Run a scene in Godot 4.7 headless in cycles (load, run cycle_frames frames, free; or keep: true to keep it running), snapshot the live objects after each cycle and report what grows per cycle after the warm-up: orphan nodes by class, script and scene with the parent they were removed from, the code that makes them and the remove_child() that dropped them; nodes left in the tree; objects that are not nodes, with the classes Godot still held at exit (--verbose) and the static or autoload containers that grow. `input` replays a timeline in every cycle. An error result when objects or orphan nodes grow more than the budget per cycle (default 0). Compares with the last run with the same mode, cycle_frames and input (.godot/godotwright/leaks/).",
      inputSchema: {
        path: pathParam,
        scene: z.string().optional().describe("the res:// scene to cycle (default: the main scene)"),
        cycles: z.number().int().min(2).max(1000).optional().describe("cycles (default 5)"),
        cycle_frames: z.number().int().min(1).max(100_000).optional().describe("frames per cycle (default 60)"),
        warmup: z.number().int().min(0).optional().describe("first cycles not counted (default 1)"),
        keep: z.boolean().optional().describe("keep the scene running instead of freeing it each cycle"),
        input: z.string().optional().describe('timeline replayed each cycle: "10 press load; 40 press unload"'),
        objects_per_cycle: z.number().min(0).optional().describe("allowed object growth per cycle (default 0)"),
        orphans_per_cycle: z.number().min(0).optional().describe("allowed orphan-node growth per cycle (default 0)"),
        timeout_seconds: z.number().int().min(10).max(3600).optional().describe("timeout of the run (default 300)"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ path, scene, cycles, cycle_frames, warmup, keep, input, objects_per_cycle, orphans_per_cycle, timeout_seconds }) => {
      try {
        const report = await leakScene(where(path), {
          godot: options.godot,
          ...(scene ? { scene } : {}),
          ...(cycles ? { cycles } : {}),
          ...(cycle_frames ? { cycleFrames: cycle_frames } : {}),
          ...(warmup !== undefined ? { warmupCycles: warmup } : {}),
          reload: keep !== true,
          ...(input ? { input } : {}),
          budget: { ...(objects_per_cycle !== undefined ? { objects: objects_per_cycle } : {}), ...(orphans_per_cycle !== undefined ? { orphans: orphans_per_cycle } : {}) },
          timeoutMs: (timeout_seconds ?? 300) * 1000,
        });
        const body = formatLeaks(report);
        return report.verdict === "ok" && report.run.finished ? text(body) : failure(body);
      } catch (error) {
        if (error instanceof GodotNotFoundError) return failure(`${error.message}\nUse godot_review for the static checks without Godot.`);
        if (error instanceof PlayError || error instanceof ProjectNotFoundError) return failure(error.message);
        throw error;
      }
    },
  );

  tool(
    "godot_world",
    {
      title: "Audit a 3D world: floating, buried, flickering, open",
      description:
        "Look over a whole 3D world for what is placed wrong, before anyone walks through it. Runs the scene (also a world that code builds: give `frames`), reads every visible mesh where it really is, MultiMesh copies, GridMap and CSG included, and reports with node and position: world/floating (hangs in the air, by how much), world/buried, world/hidden-inside, world/duplicate (the same mesh twice in one place), world/z-fighting (faces in one plane), world/seam (ground tiles that do not meet), world/no-collision (nothing to stop a body), world/navigation (an agent that no path reaches, or beside the navigation mesh) and world/far-from-origin (32-bit positions get coarse). What repeats is one line with a count. `ignore` leaves out what is meant that way (\"*cloud*\"). An error result when there are warnings. It judges the shape of the world; for how it looks use godot_look, for whether the level can be finished godot_playtest. Changes nothing in the project.",
      inputSchema: {
        path: pathParam,
        scene: z.string().optional().describe("the res:// scene (default: the main scene)"),
        frames: z.number().int().min(0).max(100_000).optional().describe("frames to run first (default 10)"),
        ignore: z.array(z.string()).optional().describe('node names or paths as globs: ["*cloud*"]'),
        rules: z.array(z.enum(Object.keys(WORLD_RULES) as [WorldRule, ...WorldRule[]])).optional().describe("only these rules"),
        limit: z.number().int().min(1).max(500).optional().describe("findings to list (default 20)"),
        timeout_seconds: z.number().int().min(10).max(3600).optional().describe("timeout of the run (default 300)"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ path, scene, frames, ignore, rules, limit, timeout_seconds }) => {
      try {
        const report = await worldReport(where(path), {
          godot: options.godot,
          ...(scene ? { scene } : {}),
          ...(frames !== undefined ? { frames } : {}),
          ...(ignore ? { ignore } : {}),
          ...(rules ? { rules } : {}),
          timeoutMs: (timeout_seconds ?? 300) * 1000,
        });
        const body = formatWorld(report, limit ?? 20);
        return report.ok ? text(body) : failure(body);
      } catch (error) {
        if (error instanceof WorldError || error instanceof GodotNotFoundError || error instanceof ProjectNotFoundError) return failure(error.message);
        throw error;
      }
    },
  );

  tool(
    "godot_saves",
    {
      title: "Test save files: load, compare, damage",
      description:
        "Does a saved game survive? Plays the game with an empty user:// folder of its own (the player's saves are not touched), saves, loads that save in a new run and compares the values in `watch`; then loads the file as players end up with it: missing, empty, cut in half, garbled, without each key (a save of an older version), with null or another type in it (JSON and ConfigFile; other formats are damaged as bytes). Reports each script error with file:line and which files cause it, a crash, and values that did not come back. `keep: \"1.2.0\"` keeps this save in .godotwright/saves/1.2.0/: every later call loads it again, so a new version of the game keeps reading old saves. An error result when there are problems. A push_error() by the game counts as handled.",
      inputSchema: {
        path: pathParam,
        save: z.string().describe('how the game saves: a call on an autoload or node, "SaveManager.save_game()", or input, "30 press quick_save", "30 click Menu/Save"'),
        load: z.string().optional().describe("how it loads, the same way (default: by itself at the start)"),
        input: z.string().optional().describe('input before the save: "1 hold right 40"'),
        watch: z.array(z.string()).optional().describe('values that must come back: ["GameState.coins", "Player.position"]'),
        scene: z.string().optional().describe("the res:// scene (default: the main scene)"),
        frames: z.number().int().min(20).max(100_000).optional().describe("frames of each run (default 120)"),
        keep: z.string().optional().describe("keep this save under this version name"),
        damage: z.boolean().optional().describe("false: only save, load and compare"),
        max: z.number().int().min(1).max(500).optional().describe("damaged files to try (default 40)"),
        timeout_seconds: z.number().int().min(5).max(3600).optional().describe("timeout of each run (default 60)"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ path, save, load, input, watch, scene, frames, keep, damage, max, timeout_seconds }) => {
      try {
        const report = await savesReport(where(path), {
          save,
          ...(options.godot ? { godot: options.godot } : {}),
          ...(load ? { load } : {}),
          ...(input ? { input } : {}),
          ...(watch ? { watch } : {}),
          ...(scene ? { scene } : {}),
          ...(frames !== undefined ? { frames } : {}),
          ...(keep !== undefined ? { keep } : {}),
          ...(damage !== undefined ? { damage } : {}),
          ...(max !== undefined ? { max } : {}),
          ...(timeout_seconds !== undefined ? { timeoutMs: timeout_seconds * 1000 } : {}),
        });
        const body = formatSaves(report);
        return report.ok ? text(body) : failure(body);
      } catch (error) {
        if (error instanceof PlayError || error instanceof GodotNotFoundError || error instanceof ProjectNotFoundError || error instanceof ProtectedPathError) return failure(error.message);
        throw error;
      }
    },
  );

  tool(
    "godot_netplay",
    {
      title: "Test multiplayer: server, clients, bad network",
      description:
        "Test a multiplayer game with itself. Starts a server and `clients` as Godot processes on this machine (headless, real time, each with its own user://), puts a network with `latency`, `jitter` and `loss` between them (ENet over UDP, WebSocket over TCP), lets each do its `steps`, and compares at the end what every client holds with the server: the `watch` values, the nodes under each MultiplayerSpawner and the properties of each MultiplayerSynchronizer. Reports who did not connect or was dropped, script and RPC errors per instance, and every difference. `late: true` lets the last client join halfway, which shows state that is only sent by RPC. Steps: \"client1 90 hold right 30\", \"server 60 Game.start()\", \"client2 150 leave\", \"client2 150 cut 60\" (the connection is dead for 60 frames). `{port}` in `host` and `join` is the port to use; a game with a fixed port can be tested, but only on a perfect network. An error result when there are problems. Changes nothing in the project.",
      inputSchema: {
        path: pathParam,
        host: z.string().describe('how the server starts: "Net.host({port})", or input: "5 click Menu/Host"'),
        join: z.string().describe('how a client joins: "Net.join(\"127.0.0.1\", {port})"'),
        clients: z.number().int().min(1).max(7).optional().describe("default 2"),
        late: z.boolean().optional().describe("the last client joins halfway"),
        steps: z.array(z.string()).optional().describe('"<server|client1|clients|all> <frame> <call, input, leave or cut>"; 60 frames are one second, clients join on frame 40'),
        watch: z.array(z.string()).optional().describe('values all must agree on: ["GameState.score"]'),
        scene: z.string().optional().describe("the res:// scene (default: the main scene)"),
        frames: z.number().int().min(120).max(36_000).optional().describe("length (default 300, five seconds)"),
        latency: z.number().min(0).max(2000).optional().describe("ms one way (100 is a bad connection)"),
        jitter: z.number().min(0).max(2000).optional().describe("up to this many ms more per packet"),
        loss: z.number().min(0).max(50).optional().describe("percent of packets lost (5 is a bad connection)"),
        seed: z.number().int().min(0).optional().describe("another draw of jitter and loss"),
        timeout_seconds: z.number().int().min(10).max(3600).optional().describe("timeout of the run"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ path, host, join, timeout_seconds, ...rest }) => {
      try {
        const given = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
        const report = await netplayReport(where(path), { host, join, ...given, ...(options.godot ? { godot: options.godot } : {}), ...(timeout_seconds !== undefined ? { timeoutMs: timeout_seconds * 1000 } : {}) });
        const body = formatNetplay(report);
        return report.ok ? text(body) : failure(body);
      } catch (error) {
        if (error instanceof PlayError || error instanceof GodotNotFoundError || error instanceof ProjectNotFoundError) return failure(error.message);
        throw error;
      }
    },
  );

  // Problems the doctor shows in full: fewer on the cheap tier, which keeps its answers short.
  const doctorLimit = profile.detail === "brief" ? 8 : 12;
  tool(
    "godot_doctor",
    {
      title: "What is wrong, and in which order to fix it",
      description:
        "One call for a project you do not know yet, or when something is broken and you do not know where to start: runs the review and, when Godot is installed, loads every script and scene with Godot; groups the findings by cause (twenty findings from one missing file are one problem), most urgent first, each with its place, the lesson that explains it, the fix, and whether godot_fix or godot_migrate can do it; then numbered next steps. Also returns the problems as JSON. `symptom` (\"helicopter bounces on the moving deck\") adds the lessons for what you see. It changes no project files (Godot updates its cache in .godot/). For the full list use godot_review; for Godot's raw output godot_check.",
      inputSchema: {
        path: pathParam,
        files: z.array(z.string()).optional().describe("only problems in these res:// files"),
        symptom: z.string().optional().describe("what you see going wrong, in plain words"),
        godot: z.boolean().optional().describe("run Godot too when it is installed (default true)"),
        limit: z.number().int().min(1).max(100).optional().describe(`problems shown in full (default ${doctorLimit})`),
        detail: detailParam,
      },
      outputSchema: DoctorOutput,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ path, files, symptom, godot, limit, detail }) => {
      try {
        const report = await doctorProject(where(path), {
          ...(files?.length ? { files: files.map(resPath) } : {}),
          ...(symptom ? { symptom } : {}),
          godot: godot !== false,
          godotPath: options.godot,
          limit: limit ?? doctorLimit,
        });
        return result(formatDoctor(report, detail ?? profile.detail), doctorData(report, profile.findings), false);
      } catch (error) {
        return failure(error instanceof Error ? error.message : String(error));
      }
    },
  );

  tool(
    "godot_fix",
    {
      title: "Fix review findings mechanically",
      description:
        `Apply the mechanical fixes for review findings instead of editing them one by one (${FIXABLE_RULES.length} rules have one; the \`rules\` parameter lists them). Each fix rewrites only the line a finding points to, only when it looks exactly as expected, and is labelled \`safe\` (it only removes the problem: a freed check put first, emit_signal() as signal.emit(), a stale uid set from its path) or \`check\` (it changes more: an await that makes the caller a coroutine, a guessed type, [editable] added). Without \`write\` it shows the changes; with \`write: true\` it applies them (godot_undo reverts) and reviews the changed files again, returning what is left. Only safe fixes unless \`include_check: true\`. Lines it cannot fix are listed with the reason. Run godot_review first and godot_check after writing.`,
      inputSchema: {
        path: pathParam,
        files: z.array(z.string()).optional().describe("only these res:// files"),
        rules: z.array(z.string()).optional().describe(`only these rules; the rules with a mechanical fix: ${FIXABLE_RULES.join(", ")}`),
        include_check: z.boolean().optional().describe("also apply fixes labelled check (default false)"),
        stamp_uids: z.boolean().optional().describe("also give scenes, resources, scripts and shaders without a uid a new one (header or .uid file)"),
        from: z.string().optional().describe("release the project comes from, as in godot_review"),
        write: z.boolean().optional().describe("write the fixes (default false: show them only)"),
        detail: detailParam,
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ path, files, rules, include_check, stamp_uids, from, write, detail }) =>
      guard(() => {
        const result = fixProject(where(path), {
          ...(files?.length ? { files: files.map(resPath) } : {}),
          ...(rules?.length ? { rules } : {}),
          ...(from ? { from } : {}),
          includeCheck: include_check === true,
          stampUids: stamp_uids === true,
          write: write === true,
        });
        return text(formatFix(result, detail ?? profile.detail));
      }),
  );

  tool(
    "godot_check",
    {
      title: "Check with real Godot",
      description:
        "Run Godot 4.7 headless on the project: import, load and instantiate every script and scene, compile every .gdshader, and optionally run the main scene (or `scene`) for `run_frames` frames and return what it printed (put print() calls in the code you test). Returns the errors and warnings as res://file:line, the totals and the printed output; an error result when Godot reports an error or is not installed. Scenes and scripts are not changed: Godot updates its cache in .godot/, where the checker script also goes. Sends progress when the client asks for it; cancelling the call stops Godot. Slower than godot_review, so review first. `compare_godot` (a second Godot binary, or `next` for $GODOT_NEXT) runs the same check on a temporary copy and returns only the errors and warnings that differ (what breaks in a 4.8 beta). Input: godot_play; unit tests: godot_test.",
      inputSchema: {
        path: pathParam,
        run_frames: z
          .number()
          .int()
          .min(0)
          .max(10_000)
          .optional()
          .describe(
            "also run the main scene for this many frames and return its output (default 0; 120 when scene is given)",
          ),
        scene: z
          .string()
          .optional()
          .describe("run this scene (a res:// path) instead of the main scene"),
        timeout_seconds: z
          .number()
          .int()
          .min(10)
          .max(3600)
          .optional()
          .describe("timeout per Godot run (default 600)"),
        compare_godot: z
          .string()
          .optional()
          .describe('second Godot binary to diff against, or "next" for $GODOT_NEXT'),
        shaders: z
          .boolean()
          .optional()
          .describe("also draw every shader on the GPU, for what only the driver rejects (needs a display or xvfb-run)"),
        look: z
          .boolean()
          .optional()
          .describe("also judge how the scene looks, as godot_look (needs a display or xvfb-run)"),
      },
      outputSchema: CheckOutput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ path, run_frames, scene, timeout_seconds, compare_godot, shaders, look: withLook }) => {
      try {
        if (compare_godot) {
          const compared = await compareGodot(where(path), {
            godot: options.godot,
            compareGodot: compare_godot === "next" ? undefined : compare_godot,
            runFrames: run_frames ?? (scene ? 120 : 0),
            ...(scene ? { scene } : {}),
            ...(shaders ? { shaders: true } : {}),
            timeoutMs: (timeout_seconds ?? 600) * 1000,
          });
          const hints = lessonHintsForMessages(compared.onlyOther.map((d) => d.message));
          const body = formatCompare(compared, profile.findings) + hints.join("\n");
          return result(body, compareData(compared, profile.findings));
        }
        const checked = await checkLearning(where(path), {
          godot: options.godot,
          runFrames: run_frames ?? (scene ? 120 : 0),
          ...(scene ? { scene } : {}),
          ...(shaders ? { shaders: true } : {}),
          timeoutMs: (timeout_seconds ?? 600) * 1000,
        });
        const lines = checked.diagnostics.map(formatDiagnostic);
        lines.push(
          `${plural(checked.errors, "error")}, ${plural(checked.warnings, "warning")} (Godot ${checked.godotVersion}, ${plural(checked.scripts, "script")}, ${plural(checked.scenes, "scene")}${checked.shaderFiles ? `, ${plural(checked.shaderFiles, "shader")}` : ""})`,
        );
        if (checked.overlay) lines.push(`overlay: ${checked.overlay.note}`);
        if (checked.csharp) lines.push(`C#: ${checked.csharp.note}`);
        if (checked.shaders) lines.push(shaderSummary(checked.shaders));
        lines.push(...lessonHintsForMessages(checked.diagnostics.map((d) => d.message)));
        if (withLook) lines.push(...(await checkLook(where(path), { godot: options.godot, ...(scene ? { scene } : {}), timeoutMs: (timeout_seconds ?? 600) * 1000 })));
        if (checked.output !== undefined)
          lines.push(
            `output of the run (${checked.ran ? `${checked.ran.frames} frames = ${checked.ran.seconds} s of game time, ` : ""}what the game printed):\n${checked.output || "(nothing)"}`,
          );
        return result(lines.join("\n"), checkData(checked, profile.findings));
      } catch (error) {
        if (error instanceof GodotNotFoundError) {
          return failure(
            `${error.message}\nUse godot_review for checks without Godot.`,
          );
        }
        return failure(error instanceof Error ? error.message : String(error));
      }
    },
  );

  tool(
    "godot_code",
    {
      title: "Ask the GDScript or C# language server",
      description:
        "Engine-exact answers from Godot 4.7's own GDScript language server (the first call takes a few seconds). op `diagnostics`: errors and warnings at the project's warning levels, for `file` or every script. `hover`: the type or signature at `line`/`column` (1-based; a tab is one column). `definition`: where the name there is declared. `references`: every use of the symbol in code (godot_usages adds scenes and resources). `symbols`: what `file` declares. `completion`: what can follow there, up to `limit`. Pass `code` to analyse unsaved text as `file`. A `.cs` file is answered by csharp-ls instead (same ops; no Godot needed, but the user must have installed it and built the project once; when it is missing the answer names the install command). For .gd files it needs Godot, which imports the project like the editor does: it updates .godot/ and adds a missing .import file next to each asset and a missing .uid file next to each script. Without Godot use godot_review; to load scenes too, godot_check.",
      inputSchema: {
        path: pathParam,
        op: z.enum(CODE_OPS).describe("diagnostics, hover, definition, references, symbols or completion"),
        file: z.string().optional().describe("the .gd or .cs file: res:// path or a path (diagnostics without it: every GDScript)"),
        line: z.number().int().min(1).optional().describe("1-based line (hover, definition, references, completion)"),
        column: z.number().int().min(1).optional().describe("1-based column; a tab is one column (hover, definition, references, completion)"),
        code: z.string().optional().describe("unsaved GDScript or C# to analyse as `file` instead of the file on disk; nothing is written"),
        limit: z.number().int().min(1).max(200).optional().describe("completion: most items shown (default 40)"),
      },
      // Not read-only: the headless editor imports the project and adds .import and .uid files next to its files, as
      // godot_check does.
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ path, op, file, line, column, code, limit }) => {
      try {
        // res:// names a file in the project of `path`; a plain path starts at the server's folder like `path` does.
        const target = file === undefined || file.startsWith("res://") || isAbsolute(file) ? file : resolve(base, file);
        const dir = path === undefined && target && !target.startsWith("res://") ? target : where(path);
        const result = await codeIntel(dir, {
          op,
          ...(target ? { file: target } : {}),
          ...(line !== undefined ? { line } : {}),
          ...(column !== undefined ? { column } : {}),
          ...(code !== undefined ? { code } : {}),
          ...(limit !== undefined ? { limit } : {}),
          ...(options.godot ? { godot: options.godot } : {}),
        });
        const body = formatCode(result);
        return result.diagnostics?.some((d) => d.severity === "error") ? failure(body) : text(body);
      } catch (error) {
        if (error instanceof GodotNotFoundError) return failure(`${error.message}\nUse godot_review for checks without Godot.`);
        if (error instanceof CodeError || error instanceof LanguageServerError || error instanceof ProjectNotFoundError) return failure(error.message);
        return failure(error instanceof Error ? error.message : String(error));
      }
    },
  );

  tool(
    "godot_screenshot",
    {
      title: "Screenshot a scene or model",
      description:
        "Render a scene, or a .glb/.gltf model framed by a camera and lit, to a PNG with Godot 4.7 (Compatibility renderer; on Linux without a display it uses xvfb-run). Returns the picture and a text: how much of each view is drawn, and a warning when it is blank. Model views: front (from +Z), back, side, top, iso; several make a grid. `width` and `height` are per view; `frames` lets the scene settle. As a visual test: `baseline: \"auto\"` keeps the first picture in .godotwright/baselines/ (commit it) and compares later ones pixel by pixel. Unchanged gives text only; a change gives the percent, the areas of change and a diff picture, and beyond `threshold` (percent of pixels, default 0.5) an error result. `tolerance` (0-255, default 3) is how far a colour may move. `baseline` may also be a .png path or a name (settings kept beside it, for godotwright ci); `update_baseline: true` accepts the new picture. Without Godot use godot_model_view; for behaviour, godot_play.",
      inputSchema: {
        path: pathParam,
        scene: z
          .string()
          .optional()
          .describe("the res:// scene to render (default: the main scene)"),
        model: z
          .string()
          .optional()
          .describe("a .glb or .gltf file to look at instead of a scene"),
        views: z
          .array(z.enum(VIEWS as [string, ...string[]]))
          .optional()
          .describe(
            "camera views for a model or a 3D scene without a camera (default [iso])",
          ),
        width: z
          .number()
          .int()
          .min(16)
          .max(3840)
          .optional()
          .describe("width of one view (default 640)"),
        height: z
          .number()
          .int()
          .min(16)
          .max(2160)
          .optional()
          .describe("height of one view (default 360)"),
        frames: z
          .number()
          .int()
          .min(3)
          .max(10_000)
          .optional()
          .describe("frames to run before the picture (default 10)"),
        baseline: z
          .string()
          .optional()
          .describe(
            'compare with a baseline: "auto" (in .godotwright/baselines/, saved on the first run), a .png path inside the project, or a name (.godotwright/baselines/<name>.png with its settings in <name>.json)',
          ),
        threshold: z
          .number()
          .min(0)
          .max(100)
          .optional()
          .describe(
            "percent of pixels that may change before the picture counts as changed (default 0.5, or the named baseline's)",
          ),
        tolerance: z
          .number()
          .min(0)
          .max(255)
          .optional()
          .describe("how far (0-255) a pixel's colour may move before it counts as changed (default 3, or the named baseline's)"),
        update_baseline: z
          .boolean()
          .optional()
          .describe(
            "save the new picture as the baseline instead of comparing (baseline defaults to auto)",
          ),
        baseline_dir: z
          .string()
          .optional()
          .describe("folder of named baselines inside the project (default .godotwright/baselines; godotwright ci needs --baseline-dir for another one)"),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({
      path,
      scene,
      model,
      views,
      width,
      height,
      frames,
      baseline,
      threshold,
      tolerance,
      update_baseline,
      baseline_dir,
    }) => {
      try {
        const report = await takeScreenshot(where(path), {
          godot: options.godot,
          ...(scene ? { scene } : {}),
          ...(model ? { model: where(model) } : {}),
          ...(views ? { views: views as View[] } : {}),
          ...(width ? { width } : {}),
          ...(height ? { height } : {}),
          ...(frames ? { frames } : {}),
          ...(baseline
            ? { baseline: baseline === "auto" || !/\.png$/i.test(baseline) ? baseline : output(baseline) }
            : {}),
          ...(threshold !== undefined ? { threshold } : {}),
          ...(tolerance !== undefined ? { tolerance } : {}),
          ...(update_baseline ? { updateBaseline: true } : {}),
          // The baseline folder is written to, so it must stay inside the project like every other output.
          ...(baseline_dir ? { baselineDir: output(baseline_dir) } : {}),
        });
        const png = (file: string) => ({
          type: "image" as const,
          data: readFileSync(file).toString("base64"),
          mimeType: "image/png",
        });
        const status = report.baseline?.status;
        const content = [
          { type: "text" as const, text: formatScreenshot(report) },
          // Unchanged (not one pixel): the text says it all. Any change, also within the threshold: the diff first,
          // then the new picture.
          ...(status === "unchanged"
            ? []
            : report.baseline?.diff
              ? [png(report.baseline.diff), png(report.file)]
              : [png(report.file)]),
        ];
        return status === "changed" || status === "size-mismatch"
          ? { content, isError: true }
          : { content };
      } catch (error) {
        if (error instanceof GodotNotFoundError) return failure(error.message);
        if (
          error instanceof ScreenshotError ||
          error instanceof ProjectNotFoundError ||
          error instanceof ModelError
        )
          return failure(error.message);
        throw error;
      }
    },
  );

  tool(
    "godot_play",
    {
      title: "Play a scene with input",
      description:
        "Run a scene in Godot 4.7 headless for some physics frames with an input timeline, and return a table of the watched values per frame plus errors and prints. Each input lands on exactly that physics frame and runs are deterministic. `input` steps: a frame, a verb (press, release, tap, or hold with a frame count) and an action or event such as Key:Space. `watch`: a node path from the scene root, a dot, then a property or method call. `until` stops at the first frame a condition holds; `signals` records when signals fire; `summary: true` gives one line per watched value, cheaper on long runs; `expect` claims (\"Heli.health > 0\", \"Heli.position.y < 1 @ 90\") make the result an error when one fails, so a run doubles as a test (keep it with godot_scenario op save). An error result when the run does not finish or Godot reports an error; an unknown input action is a warning. Project files are not changed. For tests kept in the project use godot_test; for load errors godot_check.",
      inputSchema: {
        path: pathParam,
        scene: z
          .string()
          .optional()
          .describe("the res:// scene to run (default: the main scene)"),
        input: z
          .string()
          .optional()
          .describe(
            'timeline: "10 press jump; 30 release jump; 40 hold right 20; 50 tap Key:Space"',
          ),
        watch: z
          .array(z.string())
          .optional()
          .describe(
            "values to sample: Player.position, Player.velocity.y, Player.is_on_floor()",
          ),
        frames: z
          .number()
          .int()
          .min(1)
          .max(100_000)
          .optional()
          .describe("physics frames to run (default 120)"),
        every: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe(
            "sample every n frames (default 10); frames with input and the last frame are always sampled",
          ),
        until: z.string().optional().describe('stop at the first frame where this holds: "Heli.is_on_floor() == true"'),
        signals: z.array(z.string()).optional().describe('signals to record: "Heli.landed", "Deck.body_entered"'),
        summary: z.boolean().optional().describe("one line per watched value instead of a table (samples every frame)"),
        expect: z
          .array(z.string())
          .optional()
          .describe('claims to check: "Heli.health > 0" (last frame) or "Heli.position.y < 1 @ 90"; their values are watched; on a recorded signal, "Heli.landed >= 1" counts how often it fired'),
        timeout_seconds: z
          .number()
          .int()
          .min(10)
          .max(3600)
          .optional()
          .describe("timeout of the run (default 300)"),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ path, scene, input, watch, frames, every, until, signals, summary, expect, timeout_seconds }) => {
      try {
        const claims = (expect ?? []).map(parseExpectation);
        const watched = [...new Set([...(watch ?? []), ...sampledWatches(claims, signals)])];
        const report = await playScene(where(path), {
          godot: options.godot,
          ...(scene ? { scene } : {}),
          ...(input ? { input } : {}),
          ...(watched.length ? { watch: watched } : {}),
          ...(frames ? { frames } : {}),
          ...(summary ? { every: 1 } : every ? { every } : {}),
          ...(until ? { until } : {}),
          ...(signals?.length ? { signals } : {}),
          timeoutMs: (timeout_seconds ?? 300) * 1000,
        });
        const results = judgeClaims(claims, report, undefined, signals);
        const body = formatPlay(report, { summary: summary === true }) + formatClaims(results);
        return !report.finished ||
          report.diagnostics.some((d) => d.severity === "error") ||
          results.some((r) => !r.ok)
          ? failure(body)
          : text(body);
      } catch (error) {
        if (error instanceof GodotNotFoundError)
          return failure(
            `${error.message}\nUse godot_review for checks without Godot.`,
          );
        if (error instanceof PlayError || error instanceof ProjectNotFoundError || error instanceof ScenarioError)
          return failure(error.message);
        throw error;
      }
    },
  );

  tool(
    "godot_scenario",
    {
      title: "Keep and run scenario tests",
      description:
        "Scenarios are regression tests kept in the project (.godotwright/scenarios/<name>.json) that godotwright ci runs: a scene, an input timeline and claims about what the game did, run headless in Godot 4.7 and deterministic. op `save` takes the arguments of a godot_play run (scene, input, watch, frames, until, signals, expect: at least one claim), runs it once more and writes it only when every claim holds (undo with godot_undo); `overwrite` replaces one. op `list` shows each scenario and its claims; op `run` runs all, or the one called `name` (else those whose name contains it), and returns PASS per scenario and every failing claim with the value the game had and the frame. An error result when a run fails or Godot is missing. After godot_play with `expect` proves a fix, save it so the next change cannot break it unnoticed.",
      inputSchema: {
        path: pathParam,
        op: z.enum(["list", "run", "save"]).describe("list, run or save"),
        name: z.string().optional().describe("save: the new scenario's name (letters, digits, _ or -); run and list: which ones (default all)"),
        scene: z.string().optional().describe("save: the res:// scene (default: the main scene)"),
        input: z.string().optional().describe('save: timeline, "10 tap jump; 40 hold right 20"'),
        watch: z.array(z.string()).optional().describe("save: extra values to sample"),
        frames: z.number().int().min(1).max(100_000).optional().describe("save: physics frames to run"),
        until: z.string().optional().describe("save: stop when this holds; the scenario fails when it never does"),
        signals: z.array(z.string()).optional().describe('save: signals to record, "Hero.landed"'),
        expect: z.array(z.string()).optional().describe('save: claims, "Hero.velocity.y == -400 @ 10", "Hero.landed >= 1"'),
        overwrite: z.boolean().optional().describe("save: replace a scenario with that name"),
        timeout_seconds: z.number().int().min(10).max(3600).optional().describe("timeout of each run (default 300)"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ path, op, name, scene, input, watch, frames, until, signals, expect, overwrite, timeout_seconds }) => {
      const run = { godot: options.godot, timeoutMs: (timeout_seconds ?? 300) * 1000 };
      try {
        if (op === "save") {
          if (!name) return failure("save needs name");
          const { result, file } = await saveScenario(where(path), scenarioData(name, { scene, input, watch, frames, until, signals, expect }), { ...run, overwrite });
          const body = formatScenarios([result]);
          return file ? text(`${body}saved ${file}\n`) : failure(`${body}not saved: fix the claims or the game, then save again\n`);
        }
        const { root, scenarios } = loadScenarios(where(path));
        const chosen = pickScenarios(scenarios, name);
        if (op === "list") return text(formatScenarioList(chosen));
        if (!chosen.length) return failure(`no scenarios${name ? ` matching "${name}"` : ""} in .godotwright/scenarios; make one with op save`);
        const results = [];
        // A read-only session reports a missing screenshot baseline as missing, as CI does, instead of saving one.
        const runOptions = options.readOnly ? { ...run, createMissing: false } : run;
        for (const { file, scenario } of chosen) results.push(await runScenario(root, file, scenario, runOptions));
        const body = formatScenarios(results, { brief: true });
        return results.every((r) => r.ok) ? text(body) : failure(body);
      } catch (error) {
        if (error instanceof GodotNotFoundError) return failure(`${error.message}\nUse godot_review for checks without Godot.`);
        if (error instanceof PlayError || error instanceof ProjectNotFoundError || error instanceof ScenarioError) return failure(error.message);
        throw error;
      }
    },
  );

  tool(
    "godot_explore",
    {
      title: "Let a monkey play the game",
      description:
        "Find what no scripted run thought of: a seeded monkey plays the game in Godot 4.7 headless, pressing the input actions the scripts read and clicking the buttons on screen at random moments, through scene changes. Each different script error (with call chain), crash, hang and broken `always` claim comes back once, with the frame, the scene and the smallest input that still does it. The same seeds give the same runs. op `run` (default) explores; `save` keeps each repro in .godotwright/explore/. op `plan` needs no Godot: what would be pressed and why, actions the code reads that the Input Map lacks, claims on a missing member. op `replay` plays the kept repros again, or `input` with `frames` and `seed`: clean means fixed. op `list` shows them. An error result when something fails. For a run you script yourself use godot_play.",
      inputSchema: {
        path: pathParam,
        op: z.enum(["run", "plan", "replay", "list"]).optional().describe("default run; replay when input or name is given"),
        scene: z.string().optional().describe("the res:// scene to start in (default: the main scene)"),
        seeds: z.number().int().min(1).max(200).optional().describe("run: how many runs, one seed each (default 4)"),
        seed: z.number().int().min(0).max(2_000_000_000).optional().describe("the first seed (default 1)"),
        frames: z.number().int().min(1).max(100_000).optional().describe("physics frames per run (default 600; run: 10 or more)"),
        actions: z.array(z.string()).optional().describe("press exactly these actions or events (Key:Space)"),
        exclude: z.array(z.string()).optional().describe("never press these actions"),
        always: z.array(z.string()).optional().describe('claims for every frame: "Player.health >= 0"'),
        allow: z.array(z.string()).optional().describe("errors whose message holds one of these texts do not count"),
        clicks: z.boolean().optional().describe("click buttons (default true)"),
        shrink: z.boolean().optional().describe("shrink each failure (default true)"),
        max_findings: z.number().int().min(0).max(20).optional().describe("failures to shrink (default 3)"),
        max_runs: z.number().int().min(1).max(2000).optional().describe("the most Godot runs in all, at least seeds (default 80, or twice the seeds when that is more)"),
        save: z.boolean().optional().describe("keep each repro in the project (undo: godot_undo)"),
        name: z.string().optional().describe("replay: which kept repros (default all)"),
        input: z.string().optional().describe('replay: a timeline, "13 click /root/Menu/Start; 67 tap dash"'),
        timeout_seconds: z.number().int().min(5).max(3600).optional().describe("timeout of one run (default 120)"),
      },
      outputSchema: ExploreOutput,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ path, op, scene, seeds, seed, frames, actions, exclude, always, allow, clicks, shrink, max_findings, max_runs, save, name, input, timeout_seconds }) => {
      const planOptions = {
        ...(scene ? { scene } : {}),
        ...(actions?.length ? { actions } : {}),
        ...(exclude?.length ? { exclude } : {}),
        ...(always?.length ? { always } : {}),
        ...(clicks === false ? { clicks: false } : {}),
      };
      const run = { godot: options.godot, ...(timeout_seconds ? { timeoutMs: timeout_seconds * 1000 } : {}), ...(allow?.length ? { allow } : {}) };
      // As in the CLI: an input or a repro name means a replay. Given with another op, it would be left out unseen.
      const mode = op ?? (input !== undefined || name !== undefined ? "replay" : "run");
      if (mode !== "replay" && (input !== undefined || name !== undefined)) return failure(`input and name are for op replay, not op ${mode}: pass op "replay" to play them, or leave them out`);
      try {
        if (mode === "list") {
          const { repros, skipped } = loadRepros(where(path));
          return result(formatRepros(repros, skipped), exploreListData(repros, profile.findings));
        }
        if (mode === "plan") {
          const plan = planExplore(where(path), planOptions);
          return result(formatPlan(plan), explorePlanData(plan, profile.findings));
        }
        if (mode === "replay") {
          const results = await replayRepros(where(path), {
            ...run,
            ...(scene ? { scene } : {}),
            ...(always?.length ? { always } : {}),
            ...(name ? { name } : {}),
            ...(input !== undefined ? { input } : {}),
            ...(frames ? { frames } : {}),
            ...(seed !== undefined ? { seed } : {}),
          });
          return result(formatReplay(results), exploreReplayData(results, profile.findings));
        }
        const report = await explore(where(path), {
          ...run,
          ...planOptions,
          ...(seeds ? { seeds } : {}),
          ...(seed !== undefined ? { seed } : {}),
          ...(frames ? { frames } : {}),
          ...(shrink === false ? { shrink: false } : {}),
          ...(max_findings !== undefined ? { maxFindings: max_findings } : {}),
          ...(max_runs ? { maxRuns: max_runs } : {}),
          ...(save ? { save: true } : {}),
        });
        return result(formatExplore(report), exploreData(report, profile.findings));
      } catch (error) {
        if (error instanceof GodotNotFoundError) return failure(`${error.message}\ngodot_explore op plan works without Godot: it shows what would be pressed and checks the claims against the project.`);
        if (error instanceof ExploreError || error instanceof PlayError || error instanceof ProjectNotFoundError || error instanceof ScenarioError || error instanceof SettingsError) return failure(error.message);
        throw error;
      }
    },
  );

  tool(
    "godot_test",
    {
      title: "Run the unit tests",
      description:
        "Run the project's GUT or GdUnit4 tests in Godot 4.7 headless and return only the totals and the failing tests, each with res://file:line and the failure message, plus script errors from the run. Use it after a change to see whether the tests still pass. Needs Godot on this machine and GUT (res://addons/gut) or GdUnit4 (res://addons/gdUnit4) in the project. `framework` picks one when both are installed; `dirs` chooses the test folders or scripts (default: the framework's config, else res://test and res://tests); `filter` runs only matching GUT tests. An error result when a test fails, or when Godot or a framework is missing. Test files are not changed; reports go to a temporary folder or .godot/godotwright/. To try input without writing tests use godot_play; for load errors only use godot_check.",
      inputSchema: {
        path: pathParam,
        framework: z
          .enum(["gut", "gdunit"])
          .optional()
          .describe("which framework (default: whichever is installed)"),
        dirs: z
          .array(z.string())
          .optional()
          .describe(
            "test folders or scripts as res:// paths (default: the framework's config, else res://test and res://tests)",
          ),
        filter: z
          .string()
          .optional()
          .describe("GUT only: run only tests whose name contains this text"),
        timeout_seconds: z
          .number()
          .int()
          .min(10)
          .max(3600)
          .optional()
          .describe("timeout of the run (default 600)"),
      },
      outputSchema: TestOutput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ path, framework, dirs, filter, timeout_seconds }) => {
      try {
        const report = await runTests(where(path), {
          godot: options.godot,
          ...(framework ? { framework } : {}),
          ...(dirs?.length ? { paths: dirs } : {}),
          ...(filter ? { filter } : {}),
          timeoutMs: (timeout_seconds ?? 600) * 1000,
        });
        return result(formatTests(report), testData(report, testsPassed(report), profile.findings));
      } catch (error) {
        if (error instanceof GodotNotFoundError)
          return failure(
            `${error.message}\nUse godot_review for checks without Godot.`,
          );
        if (
          error instanceof TestRunError ||
          error instanceof ProjectNotFoundError
        )
          return failure(error.message);
        throw error;
      }
    },
  );

  tool(
    "godot_feedback",
    {
      title: "Feedback on a review finding",
      description:
        "Tell Godotwright that a godot_review finding was wrong (a false alarm you verified) or right, or whether a lesson from godot_lessons helped. Pass `finding` (the line as godot_review printed it) or `lesson` (its id), not both. A finding marked wrong is hidden in later reviews on this machine, and a rule marked wrong far more often than right is reported one level lower; a lesson marked right ranks higher, wrong lower. Only use it after checking the code (godot_api, godot_check); fix real findings instead. It writes only to the local learning file (`godotwright learn reset` forgets it). An error when the line is not a finding, the lesson does not exist, or learning is off.",
      inputSchema: {
        finding: z
          .string()
          .optional()
          .describe(
            "the finding line, e.g. res://player.gd:12: error [api/unknown-member] ...",
          ),
        lesson: z
          .string()
          .optional()
          .describe("a lesson id from godot_lessons, e.g. physics/moving-platform-velocity"),
        verdict: z.enum(["wrong", "right"]),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ finding, lesson, verdict }) => {
      if ((finding === undefined) === (lesson === undefined))
        return failure("Pass either `finding` or `lesson`.");
      if (lesson !== undefined) {
        try {
          recordLessonFeedback(lesson.trim(), verdict === "right" ? "helped" : "wrong");
        } catch (error) {
          return failure(error instanceof Error ? error.message : String(error));
        }
        return text(
          verdict === "right"
            ? `Noted: ${lesson} helped; it ranks higher from now on.`
            : `Noted: ${lesson} did not fit; it is offered less from now on.`,
        );
      }
      const parsed = parseFindingLine(finding!);
      if (!parsed)
        return failure(
          "Pass the finding line exactly as godot_review printed it.",
        );
      if (!currentLearning())
        return failure(
          "Learning is off on this machine (godotwright learn on, or unset GODOTWRIGHT_LEARN=0), so nothing was recorded.",
        );
      recordFeedback(parsed, verdict);
      return text(
        verdict === "wrong"
          ? `Noted: ${parsed.rule} at ${parsed.file} is hidden from now on.`
          : `Noted: ${parsed.rule} was right.`,
      );
    },
  );

  tool(
    "godot_lessons",
    {
      title: "Lessons from real Godot projects",
      description:
        `Answer from lessons learned in real Godot 4 projects and on this machine: what went wrong, why, the fix and how to test it. Find them by \`query\` (words such as 'helicopter slides off moving ship', or a lesson id), \`error\` (a Godot message as printed), \`rule\` (a review or model rule), or narrow by \`topic\` (${LESSON_TOPICS.join(", ")}); with none of them it lists the lessons. \`gaps: true\` lists the Godot errors seen here (and by other installs) that no rule predicts and no lesson explains yet. Use it when Godot shows an error you do not understand, and before you build moving platforms, vehicles, ships, large worlds, runtime-loaded models, shaders or headless tests. \`detail\` brief gives title and fix; full adds symptom, cause, test, rules and the message. Lessons learned here are marked. It counts shown lessons in the local learning file (GODOTWRIGHT_LEARN=0 turns that off); say whether one helped with godot_feedback (\`lesson\`).`,
      inputSchema: {
        query: z.string().optional().describe("words, or a lesson id"),
        error: z.string().optional().describe("a Godot error or warning message, as printed"),
        rule: z.string().optional().describe("a rule id from godot_review or godot_model_lint, e.g. api/infer-variant"),
        topic: z.enum(LESSON_TOPICS).optional().describe("only lessons of this topic"),
        gaps: z.boolean().optional().describe("list what Godotwright cannot predict yet instead of lessons"),
        limit: z.number().int().min(1).max(50).optional().describe("max lessons (default 5; 20 when listing)"),
        detail: detailParam,
      },
      annotations: writesLearning,
    },
    async ({ query, error, rule, topic, gaps, limit, detail }) =>
      guard(() => {
        const learning = currentLearning();
        const shared = bundledLearning();
        if (gaps) return text(formatGaps(findGaps(learning ?? readLearning(), shared, limit ?? 20)));
        const listing = !query?.trim() && !error && !rule;
        // `topic` narrows every way of finding lessons, not only words.
        const common = { learning, shared, limit: limit ?? (listing ? 20 : 5), topic: isTopic(topic) ? topic : undefined };
        let hits: LessonHit[];
        const byId = query ? findLesson(query.trim(), learning) : undefined;
        if (byId) hits = [{ ...byId, score: 1, helped: 0, wrong: 0 }];
        else if (error) hits = lessonsForError(error, common);
        else if (rule) hits = lessonsForRule(rule, common);
        else hits = searchLessons(query ?? "", common);
        if (learning) recordShown(hits.map((h) => h.lesson.id));
        const out = formatLessons(hits, byId ? "full" : (detail ?? profile.detail), query ?? error ?? rule ?? "");
        return hits.length ? text(out) : failure(out);
      }),
  );

  tool(
    "godot_lesson_add",
    {
      title: "Keep a lesson learned here",
      description:
        "Keep a lesson learned in this project, so the next session knows it: when the same Godot message or question comes back, godot_check and godot_lessons show your fix. Write it in general words: `title` in one line, `fix` what to do; add `symptom`, `cause`, `error` (the Godot message as printed), `topic`, `tags`, `rules` and `test` when you can. Project names, paths, links, e-mail addresses, codes, keys and source code are replaced before anything is stored; a lesson that is mostly names is refused with what to change. The same title again updates that lesson. It writes only to the local learning file and is never sent. Add one whenever a fix took more than one try, not for what a review rule already reports. Returns the stored lesson and what was replaced; an error when it is refused or learning is off.",
      inputSchema: {
        title: z.string().describe("the lesson in one line, e.g. 'A body placed on a moving deck must start at the deck speed'"),
        fix: z.string().describe("what to do instead"),
        symptom: z.string().optional().describe("what went wrong, as it showed"),
        cause: z.string().optional().describe("why, in Godot terms"),
        error: z.string().optional().describe("the Godot message it explains, as printed"),
        topic: z.enum(LESSON_TOPICS).optional().describe("default gdscript"),
        tags: z.array(z.string()).max(12).optional().describe("words to find it by"),
        rules: z.array(z.string()).max(5).optional().describe("review or model rule ids it belongs to"),
        test: z.string().optional().describe("how to test it"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input) => {
      try {
        const { lesson, replaced, updated } = addLocalLesson(input, { projectNames: projectNames(base), project: base });
        const removed = Object.entries(replaced).map(([k, n]) => `${n} ${k}`).join(", ");
        return text(
          `${updated ? "Updated" : "Kept"} ${lesson.id} on this machine${removed ? ` (replaced: ${removed})` : ""}.\n` +
            `${formatLesson({ lesson, local: true, helped: 0, wrong: 0 }, "full")}\n`,
        );
      } catch (error) {
        return failure(error instanceof LessonError || error instanceof Error ? error.message : String(error));
      }
    },
  );

  tool(
    "godot_dream",
    {
      title: "Dream: learn from past sessions",
      description:
        "Look back at what Godotwright learned and did in this project and propose what to keep: draft lessons for Godot errors that keep coming back, project hints for API names the agent keeps guessing, lessons to merge, retire or rewrite, lessons about writes that were undone again and again, rules this project keeps marking as false alarms, and verdicts that contradict each other. It reads the local learning file and the project's journal, and with `transcripts: true` this project's Claude Code and Codex transcripts (only anonymous facts are kept: tool names, Godot message templates, API names). Deterministic: no model, no network. Each proposal has a number, an id, its evidence and a reason. Nothing changes until `apply` (numbers, ids or \"all\"); what is applied stays on this machine, never in a file of the repository, and godot_undo takes it back. Draft lessons hold the symptom only: look up the cause and fix, then rewrite them with godot_lesson_add. Show the person the proposals and apply only what they approve.",
      inputSchema: {
        path: pathParam,
        apply: z.string().optional().describe('proposals to apply: numbers or ids from the list, comma separated, or "all"; leave out to only list them'),
        transcripts: z.boolean().optional().describe("also read this project's Claude Code and Codex session transcripts (default false)"),
        since: z.string().optional().describe("only journal events and transcripts this recent: 7d, 12h, 2w or a date (default 30d)"),
        detail: detailParam,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ path, apply, transcripts, since, detail }) => {
      try {
        const common = { ...(since ? { since: parseSince(since) } : {}), ...(transcripts ? { transcripts: true } : {}) };
        if (apply !== undefined) {
          const r = applyDream(where(path), apply, common);
          markDreamed(r.root);
          return text(formatApply(r));
        }
        const r = dream(where(path), common);
        markDreamed(r.root);
        return text(formatDream(r, detail ?? profile.detail));
      } catch (error) {
        if (error instanceof DreamError || error instanceof ProjectNotFoundError) return failure(error.message);
        throw error;
      }
    },
  );

  tool(
    "godot_checklist",
    {
      title: "AAA checklist",
      description:
        "List the fixed AAA checklist that godot_review applies: plain text grouped by category (api, performance, quality, structure), one line per rule with its fix (on the premium profile also its id and severity). Read it before writing code to know the rules, or to look up a rule id from a finding. It does not look at the project; to check the project against these rules, use godot_review. Read-only.",
      inputSchema: {},
      annotations: readOnly,
    },
    async () => text(checklist(tier)),
  );

  /** A path the tools may read: its real place (links followed) must be inside the project, or the root when there is no project. */
  const inside = (path: string): string => {
    const full = where(path);
    const root = findProjectRoot(base) ?? base;
    const real = realLocation(full);
    const rel =
      real === undefined ? ".." : relative(realLocation(root) ?? root, real);
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel))
      throw new ModelError(
        `${path} is outside the project (${root}); use a path inside it`,
      );
    return full;
  };
  /** A path the tools write: inside the project, and not a link, since writing through one changes the file it points to. */
  const output = (path: string): string => {
    const full = inside(path);
    if (isSymlink(full))
      throw new ModelError(
        `${path} is a symbolic link; write a regular file inside the project`,
      );
    return full;
  };
  /** A model contract inside the project. Its syntax is checked first, because loadContract quotes the text around an error. */
  const loadContractIn = (path: string) => {
    const full = inside(path);
    if (existsSync(full)) parseJsonFile(full, path);
    return loadContract(full);
  };
  const fileParam = z
    .string()
    .describe("Path to a .glb or .gltf file, inside the project.");
  const modelDetail = detailParam;

  tool(
    "godot_model_identify",
    {
      title: "What is this thing?",
      description:
        "Say what a thing is before you build or check a 3D model of it: its family, the parts a model needs (and which move, about which axis, with the pivot where), a typical size range with its source and a confidence class, variants, Godot conventions (+Y up, front faces +Z), what to anticipate and the usual mistakes. Works from a name in English, Dutch, Spanish, German, French or Punjabi (plurals, typos, compounds like 'vrachtauto') or a description ('something with wheels and an engine'). A word that means two things is reported as ambiguous; something unknown gets the nearest family, marked generic. Use it for the full facts about a thing, and its archetype name for godot_model_lint; for one short page that also names the ready-made kind and the spec format, use godot_model_brief instead. Read-only.",
      inputSchema: {
        text: z
          .string()
          .describe(
            "what you want to make or check, e.g. 'a tractor', 'helikopter', 'wind turbine'",
          ),
      },
      annotations: readOnly,
    },
    async ({ text: query }) =>
      guard(() => {
        const library = loadLibrary();
        return text(formatIdentify(identify(query, library), library));
      }),
  );

  tool(
    "godot_model_brief",
    {
      title: "Briefing before you build a model",
      description:
        "One page to read before building a 3D model, made for small models: what the thing is, the ready-made kind to start from (with its build command), the parts to name your nodes after, typical size, rules, the usual mistakes, the order of tools to call, and a short spec cheat sheet. `text` is a name or a short description in English, Dutch, Spanish, German, French or Punjabi; typos and plurals work. Replaces calling godot_model_identify and godot_model_spec separately when you just want to start; call those instead when you need every detail (all variants and sizes, or the full spec). Returns plain text. Read-only.",
      inputSchema: {
        text: z
          .string()
          .describe(
            "what you want to make, e.g. 'a rowing boat', 'dragon', 'castle wall'",
          ),
      },
      annotations: readOnly,
    },
    async ({ text: query }) => guard(() => text(briefFor(query).text)),
  );

  tool(
    "godot_model_spec",
    {
      title: "Model spec format",
      description:
        "Explain the model spec: a JSON tree of named parts that godot_model_build turns into a .glb. Returns plain text: the spec rules, a JSON example (a small car), then one line per ready-made kind with its parameters and their defaults. Read it before you write a `spec` or pass `params` to godot_model_build; skip it when a ready-made `kind` with its defaults is enough. godot_model_brief has a shorter cheat sheet. Read-only.",
      inputSchema: {},
      annotations: readOnly,
    },
    async () => {
      const kinds = allKinds().map(
        (g) =>
          `${g.kind}: ${g.description} Parameters: ${g.params.map((p) => `${p.name}=${String(p.default)}`).join(", ")}`,
      );
      return text(
        `${SPEC_HELP}\n${JSON.stringify(EXAMPLE_SPEC, null, 2)}\n\nReady-made kinds (godot_model_build with \`kind\`):\n${kinds.join("\n")}\n`,
      );
    },
  );

  tool(
    "godot_model_library",
    {
      title: "Asset library: ready-made base recipes",
      description:
        "Search the asset library: over a thousand ready-made base recipes (furniture, street furniture, storage and industrial props, nature, buildings, vehicles, props), each a model spec with parameters that builds a clean, lint-checked .glb. With nothing: an overview per category and family. With `query` (English or Dutch words, e.g. 'oak chair', 'rode bank', 'pine tree') and/or filters: matching assets, one line each. With `id` (e.g. furniture/dining-chair-oak-ladder): what it is, its parameters, materials and parts; with `spec: true` the full spec JSON to copy, change and pass to godot_model_build as `spec`. Build one as is with godot_model_build `kind: <id>` and `params`. Start here before writing a spec from scratch. Read-only.",
      inputSchema: {
        query: z.string().optional().describe("words to search for, English or Dutch"),
        id: z.string().optional().describe("an asset id to show, e.g. furniture/dining-chair-oak-ladder"),
        category: z.string().optional().describe("only this category: furniture, street, storage, nature, buildings, vehicles or props"),
        family: z.string().optional().describe("only this family, e.g. dining-chair"),
        archetype: z.string().optional().describe("only assets of this archetype or below it, e.g. prop.chair"),
        limit: z.number().int().min(1).max(200).optional().describe("at most this many results (default 30)"),
        spec: z.boolean().optional().describe("with `id`: return the full spec JSON"),
      },
      annotations: readOnly,
    },
    async ({ query, id, category, family, archetype, limit, spec }) =>
      guard(() => {
        if (id !== undefined) {
          const asset = getAsset(id);
          if (!asset) return failure(`no library asset "${id}"; search with \`query\` (ids look like furniture/dining-chair-oak-ladder)`);
          return text(spec ? `${JSON.stringify(asset.spec, null, 2)}\n` : formatAsset(asset));
        }
        if (spec) return failure("`spec: true` needs an `id`");
        if (!query && !category && !family && !archetype) return text(formatOverview(libraryOverview(), loadAssetLibrary().size));
        const all = searchAssets({ ...(query ? { text: query } : {}), ...(category ? { category } : {}), ...(family ? { family } : {}), ...(archetype ? { archetype } : {}) });
        return text(formatAssetList(all.slice(0, limit ?? 30), all.length));
      }),
  );

  tool(
    "godot_model_build",
    {
      title: "Build a 3D model from code",
      description:
        "Build a clean .glb (UVs, tangents, one node per part, same bytes every time) from a ready-made `kind` (with `params`), a model `spec` or a `spec_file`, write it to `out` (replaced if it exists) and lint it. If the spec or kind has an \"archetype\", the result is also checked against what that thing should be. Pass `collision`: most models need one. `contract_out` also writes a model.contract.json that godot_model_lint can hold later versions to. Returns the size, triangle and node count, then the lint report; an error result when the lint finds errors, though the file is still written. Call godot_model_identify first and godot_model_spec for the format; to check a .glb not built here, use godot_model_lint.",
      inputSchema: {
        out: z
          .string()
          .describe(
            "where to write the .glb, inside the project, e.g. models/car.glb",
          ),
        kind: z
          .string()
          .optional()
          .describe(
            `a ready-made kind: ${allKinds()
              .map((k) => k.kind)
              .join(", ")}; or a library asset id from godot_model_library, e.g. furniture/dining-chair-oak-ladder`,
          ),
        spec: z
          .record(z.string(), z.unknown())
          .optional()
          .describe("a full model spec as a JSON object"),
        spec_file: z
          .string()
          .optional()
          .describe("or a path to a spec JSON file inside the project"),
        params: z
          .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
          .optional()
          .describe("parameter values, e.g. { width: 9, roof: 'hip' }"),
        contract_out: z
          .string()
          .optional()
          .describe(
            "also write a model.contract.json here (inside the project)",
          ),
        collision: z
          .enum(["convex", "trimesh", "heightmap"])
          .optional()
          .describe(
            "collision for Godot: convex (a hull per mesh on import, for props and vehicles), trimesh (exact triangles on import, for buildings), or heightmap (terrain tiles: writes <name>.heightmap.tres and <name>.tscn with a StaticBody3D, faster than trimesh)",
          ),
        textures: z
          .boolean()
          .optional()
          .describe(
            "false writes plain colours instead of the texture maps of brick, wood, leaves and the like (smaller files, or for materials of your own); default true",
          ),
        detail: modelDetail,
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({
      out,
      kind,
      spec,
      spec_file,
      params,
      contract_out,
      collision,
      textures,
      detail,
    }) =>
      guard(() => {
        if (!out.toLowerCase().endsWith(".glb"))
          return failure("`out` must end in .glb");
        if (contract_out && !contract_out.toLowerCase().endsWith(".json"))
          return failure("`contract_out` must end in .json");
        let source: unknown = spec;
        if (spec_file) {
          try {
            source = parseJsonFile(inside(spec_file), spec_file);
          } catch (error) {
            if (error instanceof ModelError) throw error;
            return failure(
              `${spec_file}: cannot read the spec (${(error as Error).message})`,
            );
          }
        }
        const outcome = buildModel({
          ...(kind ? { kind } : {}),
          ...(source === undefined ? {} : { spec: source }),
          ...(params ? { params } : {}),
          out: output(out),
          ...(contract_out ? { contractOut: output(contract_out) } : {}),
          ...(collision ? { collision } : {}),
          ...(textures === false ? { textures: false } : {}),
        });
        const errors = outcome.report.categories.reduce(
          (n, c) => n + c.errors,
          0,
        );
        const body = `${outcome.summary}\n${formatModelReport(outcome.report, detail ?? profile.detail)}`;
        return errors > 0 ? failure(body) : text(body);
      }),
  );

  tool(
    "godot_model_lint",
    {
      title: "Review a 3D model",
      description:
        "Score a .glb or .gltf without Godot: flipped faces, open edges, missing normals, UVs or tangents, textures, node names, budgets. Pass `archetype` (a name such as 'car' or 'helikopter', or an id) to also check it is what it should be: required parts, pivots, wheel axes, size (unit mistakes), direction. Pass `contract` to hold it to a model.contract.json, and `max_triangles` to flag a heavy model. Returns an overall score, a score per category (geometry, materials, performance, rig, and archetype when given) and the findings: `detail` brief shows up to 25 errors and warnings, full shows every finding with its fix. An error result when there are errors. Read-only. godot_model_build already lints what it builds; to see the shape use godot_model_view, for the raw contents godot_model_inspect.",
      inputSchema: {
        file: fileParam,
        archetype: z
          .string()
          .optional()
          .describe(
            "what the model should be, e.g. car, helikopter, vehicle.wheeled.car",
          ),
        contract: z
          .string()
          .optional()
          .describe("a model.contract.json inside the project"),
        max_triangles: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("flag a model with more triangles than this"),
        detail: modelDetail,
      },
      annotations: readOnly,
    },
    async ({ file, archetype, contract, max_triangles, detail }) =>
      guard(() => {
        const choice =
          archetype === undefined ? undefined : chooseArchetype(archetype);
        const report = lintModelFile(inside(file), {
          ...(choice ? { archetype: choice.archetype } : {}),
          ...(contract ? { contract: loadContractIn(contract) } : {}),
          ...(max_triangles ? { maxTriangles: max_triangles } : {}),
        });
        const head = choice ? formatChecked(choice, report.compared) : "";
        const errors = report.categories.reduce((n, c) => n + c.errors, 0);
        const body = `${head}${formatModelReport(report, detail ?? profile.detail)}`;
        return errors > 0 ? failure(body) : text(body);
      }),
  );

  tool(
    "godot_asset",
    {
      title: "Check and fix a 3D asset as Godot imports it",
      description:
        "A .glb or .gltf as Godot imports it, no Godot needed. op check: asset/scale (size after the root scale against an archetype, a contract or what a game object can be; a centimetre export is 100x too big), asset/pivot (origin against the bottom centre), asset/forward-axis (info: +Z is glTF's front, look_at() uses -Z), asset/no-collision (info: no -col node, no generate/physics), asset/no-lod (heavy mesh, meshes/generate_lods off), asset/draw-calls (surfaces, duplicate materials). op fix: a dry run unless write. It edits the .import (nodes/root_scale, meshes/generate_lods, generate/physics per mesh node; keys checked) and moves the origin in the glTF JSON (binary chunk kept byte for byte). It fixes errors and warnings by default; name rules to choose (info fixes only when named). Writes are journaled (godot_undo) and reimported. Error result on errors or warnings, or a failed reimport. Mesh quality: godot_model_lint.",
      inputSchema: {
        file: fileParam,
        op: z.enum(["check", "fix"]).optional().describe("check (default) or fix"),
        archetype: z.string().optional().describe("what the model is, e.g. car or helikopter, for the size check"),
        contract: z.string().optional().describe("a model.contract.json inside the project, for the size check"),
        rules: z.array(z.enum(ASSET_RULES)).optional().describe("fix: only these rules"),
        lod_triangles: z.number().int().min(100).optional().describe("a mesh with more triangles needs LODs (default 5000)"),
        max_surfaces: z.number().int().min(1).optional().describe("more surfaces than this is a draw-call warning (default 32)"),
        write: z.boolean().optional().describe("fix: apply the changes (default: dry run)"),
        reimport: z.boolean().optional().describe("fix with write: run Godot's import afterwards (default true)"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (a) =>
      guardAsync(async () => {
        const full = inside(a.file);
        const root = findProjectRoot(dirname(full)) ?? findProjectRoot(base) ?? base;
        const opts = {
          ...(a.archetype ? { archetype: chooseArchetype(a.archetype).archetype } : {}),
          ...(a.contract ? { contract: loadContractIn(a.contract) } : {}),
          ...(a.lod_triangles ? { lodTriangles: a.lod_triangles } : {}),
          ...(a.max_surfaces ? { maxSurfaces: a.max_surfaces } : {}),
        };
        if ((a.op ?? "check") === "check") {
          const c = checkAsset(root, full, opts);
          const body = formatAssetCheck(c);
          return c.findings.some((f) => f.severity !== "info") ? failure(body) : text(body);
        }
        const r = await fixAsset(root, full, { ...opts, godot: options.godot, ...(a.rules?.length ? { rules: a.rules } : {}), ...(a.write ? { write: true } : {}), ...(a.reimport === false ? { reimport: false } : {}) });
        const body = formatAssetFix(r);
        return r.reimport && ["dropped", "failed", "not_reimported"].includes(r.reimport.status) ? failure(body) : text(body);
      }),
  );

  tool(
    "godot_model_view",
    {
      title: "See a 3D model as text",
      description:
        "Look at a .glb or .gltf without Godot or a picture: three views (front, side, top) drawn with letters, one letter per part, then a list of the parts with their sizes and heights, and which parts do not touch the rest of the model (a ladder away from its tree, a wheel without an axle, something floating). `only` shows one of the views; `width` sets the characters per view (default 48). Use it after building to check the shape, proportions and that everything is attached. Read-only. For a rendered picture use godot_screenshot (needs Godot); for triangles, materials and textures use godot_model_inspect; for problems use godot_model_lint.",
      inputSchema: {
        file: fileParam,
        only: z
          .enum(["front", "side", "top"])
          .optional()
          .describe("show one view only"),
        width: z
          .number()
          .int()
          .min(20)
          .max(120)
          .optional()
          .describe("width of the views in characters (default 48)"),
      },
      annotations: readOnly,
    },
    async ({ file, only, width }) =>
      guard(() =>
        text(
          viewModel(inspectModel(inside(file)), {
            ...(width ? { width } : {}),
            ...(only ? { only } : {}),
          }),
        ),
      ),
  );

  tool(
    "godot_model_inspect",
    {
      title: "Inspect a 3D model",
      description:
        "Show what is in a .glb or .gltf, without Godot: file size, triangles, nodes, materials, textures with a memory estimate, the size in metres and the lowest point, then the node tree with triangles per mesh. `detail` brief lists the first 40 nodes; full lists every node, the materials and the textures. Use it for the numbers, for example to check a triangle budget or why a model floats. Read-only. To see the shape use godot_model_view; to find problems use godot_model_lint.",
      inputSchema: { file: fileParam, detail: modelDetail },
      annotations: readOnly,
    },
    async ({ file, detail }) =>
      guard(() =>
        text(
          formatModelInfo(inspectModel(inside(file)), detail ?? profile.detail),
        ),
      ),
  );

  tool(
    "godot_docs",
    {
      title: "API docs from ## doc comments",
      description:
        "The API of the project's own GDScript classes, read from the scripts and their `##` doc comments, offline. Use it to learn how to call a class of this project (instead of reading the whole file), and to see what is not documented yet. Without `class`: a table of the scripts with class_name, extends, counts of signals, properties and methods, and how many public members have a doc comment. With `class` (a class_name, res:// path or file name): its full reference: description, signals, enums with values, constants, public variables with type and default, and public functions with their signatures, each with its doc comment as Markdown (BBCode converted; @deprecated, @experimental and @tutorial kept). `undocumented: true` lists only the public members without a doc comment. Names that start with _ are private and left out; res://addons/ only when `path` points into it.",
      inputSchema: {
        path: pathParam,
        class: z.string().optional().describe("one class: a class_name, a res:// path or a file name"),
        format: z.enum(["md", "json"]).optional().describe("md (default) or json"),
        undocumented: z.boolean().optional().describe("only the public members without a doc comment"),
        limit: z.number().int().min(1).max(500).optional().describe("how many classes to list (default 40)"),
        offset: z.number().int().min(0).optional().describe("skip this many classes first"),
      },
      annotations: readOnly,
    },
    async ({ path, class: className, format, undocumented, limit, offset }) =>
      guard(() => {
        try {
          const report = projectDocs(where(path), { ...(className ? { class: className } : {}), base: options.base, baseFiles: options.baseFiles });
          const from = offset ?? 0;
          const count = limit ?? 40;
          if (format === "json") {
            const classes = (undocumented ? report.classes.map(onlyUndocumented) : report.classes).slice(from, from + count);
            // Without a class, the JSON is the table: the members come with `class`.
            const rows = className ? classes : classes.map((c) => ({ name: c.name, path: c.path, extends: c.extends, signals: c.signals.length, variables: c.variables.length, functions: c.functions.length, coverage: c.coverage }));
            return text(`${JSON.stringify({ project: report.project, coverage: report.coverage, total: report.classes.length, offset: from, classes: rows })}\n`);
          }
          if (undocumented) return text(formatUndocumented(report, count, from));
          if (className) return text(report.classes.map((c) => formatClassMarkdown(c)).join("\n"));
          return text(formatIndexMarkdown(report, { limit: count, offset: from }));
        } catch (error) {
          if (error instanceof DocsError || error instanceof ProjectNotFoundError) return failure(error.message);
          throw error;
        }
      }),
  );

  registerPrompts(server, enabled, options.readOnly === true);

  if (options.lean) {
    registerTool(
      "godot",
      {
        title: "Run a Godotwright tool",
        description: leanDescription(leanTools),
        inputSchema: {
          tool: z.string().describe("the tool to run, e.g. review, check, api, scan, diff (with or without godot_)"),
          args: z.record(z.string(), z.unknown()).optional().describe("the tool's arguments, as godot_help lists them"),
        },
        annotations: { readOnlyHint: false, destructiveHint: options.readOnly !== true, idempotentHint: false, openWorldHint: false },
      },
      (async ({ tool: name, args }: { tool: string; args?: Record<string, unknown> }, extra: Extra) => {
        const found = findTool(leanTools, name);
        if (!found) return failure(unknownTool(leanTools, name));
        const checked = checkArgs(found, args);
        if (!checked.ok) return failure(checked.message);
        return found.run(checked.args, extra as never);
      }) as never,
    );
    registerTool(
      "godot_help",
      {
        title: "Godotwright tools and their parameters",
        description:
          'What a Godotwright tool does and takes. {"tool": "review"}: its description and parameters, to read before the first call. {"query": "collision layers"}: the tools that match the words, the best one in full. No arguments: every tool, by set. Read-only.',
        inputSchema: {
          tool: z.string().optional().describe("a tool name, e.g. review or godot_review"),
          query: z.string().optional().describe("words for what you want to do"),
        },
        annotations: readOnly,
      },
      (async (input: { tool?: string; query?: string }) => {
        const answer = help(leanTools, input);
        return answer.ok ? text(answer.text) : failure(answer.text);
      }) as never,
    );
  }
  return server;
}

/**
 * Where a path really is: symbolic links are followed in the part that exists, and the rest is kept as written.
 * Undefined for a link whose target does not exist, since its real place cannot be known.
 */
function realLocation(path: string): string | undefined {
  const rest: string[] = [];
  let dir = path;
  for (;;) {
    try {
      return join(realpathSync(dir), ...rest);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      if (isSymlink(dir)) return undefined;
    }
    const parent = dirname(dir);
    if (parent === dir) return path;
    rest.unshift(basename(dir));
    dir = parent;
  }
}

/** Reads and parses a JSON file. A syntax error names the file only: V8's message quotes the text around the error. */
function parseJsonFile(full: string, path: string): unknown {
  const text = readFileSync(full, "utf8");
  try {
    return JSON.parse(text);
  } catch {
    throw new ModelError(`${path}: not valid JSON`);
  }
}

function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

function guard<T>(fn: () => T): T | ReturnType<typeof failure> {
  try {
    return fn();
  } catch (error) {
    return failure(error instanceof Error ? error.message : String(error));
  }
}

async function guardAsync<T>(fn: () => Promise<T>): Promise<T | ReturnType<typeof failure>> {
  try {
    return await fn();
  } catch (error) {
    return failure(error instanceof Error ? error.message : String(error));
  }
}

/** A file the tools name, as the res:// path the review uses: no leading ./ or /, no .. segments. */
function resPath(file: string): string {
  return `res://${posix.normalize(file.replace(/^res:\/\//, "").replace(/^\/+/, ""))}`;
}

/** Whether a res:// path is inside res://addons/, which a project review leaves out unless asked. */
const inAddons = (file: string): boolean => file.startsWith("res://addons/");

/** The focus paths that are not files of the project or unsaved code under review (a typo, or a path outside the project). */
function unknownFiles(
  dir: string,
  focus: string[],
  unsaved: Record<string, string>,
): string[] {
  const known = new Set([
    ...listProjectFiles(findProjectRoot(dir) ?? dir),
    ...Object.keys(unsaved),
  ]);
  return focus.filter((f) => !known.has(f));
}

/** "; upgrade 4.5 -> 4.7" when the review looked at an upgrade. */
function upgradeNote(report: ReviewReport): string {
  return report.upgrade?.from ? `; upgrade ${report.upgrade.from} -> ${report.upgrade.target}` : "";
}

function formatReviewFor(
  report: ReviewReport,
  detail: Detail,
  profile: Profile,
  view: FindingView,
  missing: string[],
  noInfos: boolean,
): string {
  const focus = view.files ?? [];
  const out: string[] = [];
  out.push(
    `AAA review: ${report.project} (Godot ${report.godot}) overall ${report.overall}/100${upgradeNote(report)}`,
  );
  out.push(
    report.categories.map((c) => `${c.category} ${c.score}`).join(", ") +
      `; static typing ${report.typing.percent}%`,
  );
  let list = report.findings.filter(inView(view));
  if (noInfos) list = list.filter((f) => f.severity !== "info");
  const shown = list.slice(0, profile.findings);
  const errors = list.filter((f) => f.severity === "error").length;
  // Files alone keep the short heading; rules, categories or severities say that the scores are the whole project's.
  const heading = narrowsKinds(view)
    ? `findings shown only for ${viewLabel(view)} (scores are for the whole project)`
    : focus.length
      ? `findings in ${focus.join(", ")}`
      : "findings";
  out.push(`${heading}: ${list.length} (${plural(errors, "error")})${narrowsKinds(view) ? `; ${countsInAll(report.findings, view)}` : ""}`);
  for (const f of shown) {
    out.push(formatFinding(f));
    if (detail === "full") out.push(`  fix: ${RULES[f.rule]?.fix ?? ""}`);
  }
  if (list.length > shown.length)
    out.push(`+${list.length - shown.length} more`);
  // Only when errors could be listed: with a rule, category or severity filter, none shown is no all-clear.
  if (errors === 0 && focus.length && missing.length === 0 && !narrowsKinds(view))
    out.push("No errors in these files.");
  for (const file of missing) out.push(`no such file in the project: ${file}`);
  if (report.learning?.hidden)
    out.push(
      `${report.learning.hidden} ${report.learning.hidden === 1 ? "finding" : "findings"} hidden: marked as wrong earlier.`,
    );
  if (report.learning?.downgraded.length)
    out.push(
      `Learned: ${report.learning.downgraded.join(", ")} shown as warnings; Godot did not confirm them.`,
    );
  if (report.learning?.softened?.length)
    out.push(
      `Learned: ${report.learning.softened.join(", ")} shown one level lower; marked as false alarms far more often than right.`,
    );
  out.push(...formatControls(report));
  out.push(...lessonHintsForRules(shown.map((f) => f.rule)));
  return `${out.join("\n")}\n`;
}

function checklist(tier: Tier): string {
  const out: string[] = [`AAA checklist (Godot 4, up to ${NEWEST_GODOT})`];
  for (const category of CATEGORIES) {
    out.push("", `${category}:`);
    for (const rule of Object.values(RULES).filter(
      (r) => r.category === category,
    )) {
      out.push(
        tier === "cheap"
          ? `- ${rule.title}: ${rule.fix}`
          : `- [${rule.id}] (${rule.severity}) ${rule.title}: ${rule.fix}`,
      );
    }
  }
  return `${out.join("\n")}\n`;
}
