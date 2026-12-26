import { GodotApi } from "../api/api.js";
import { adjustFindings } from "../learn/learn.js";
import type { LearnedData } from "../collector/collector.js";
import type { LearningData } from "../learn/store.js";
import { loadProject } from "../scan/scan.js";
import { checkScriptApi } from "./checks/api.js";
import { checkCSharp } from "./checks/csharp.js";
import { checkScriptPhysics } from "./checks/physics.js";
import { checkScriptRuntime } from "./checks/runtime.js";
import { checkScenePitfalls, checkScriptPitfalls } from "./checks/pitfalls.js";
import { checkShaders } from "./checks/shader.js";
import { checkScenePerformance, checkScriptPerformance } from "./checks/performance.js";
import { checkScriptQuality, checkUnusedSignals, type TypingStats } from "./checks/quality.js";
import { checkStructure } from "./checks/structure.js";
import { checkMissingReturn } from "./checks/returns.js";
import { checkNullFlow } from "./checks/nullflow.js";
import { checkOrphanOverrides } from "./checks/overrides.js";
import { checkUnsetExports } from "./checks/exports.js";
import { checkFullscreenShortcut, checkScriptVersion, checkVersionChanges, crosses, NEWEST_TARGET, RULE_SINCE, versionRange, type VersionRange } from "./checks/version.js";
import { compareVersions } from "../api/removed.js";
import { laterProblem, upgradeCheck } from "./checks/upgrade.js";
import { checkLanguage, checkSceneRelease } from "./checks/newer.js";
import { checkUndocumentedApi, UNDOCUMENTED_API_RULE } from "./checks/docs.js";
import { checkExportTargets, checkScriptExportTargets } from "./checks/exporttargets.js";
import { checkUi } from "./checks/ui.js";
import { ProjectModel } from "./model.js";
import { CATEGORIES, CATEGORY_WEIGHTS, type Category, type Finding, type Severity } from "./rules.js";
import { applyControls, readReviewConfig, type Ignored } from "./control.js";
import { withoutSubResource } from "../project/files.js";
import { collapseLongLiterals } from "./long-lines.js";
import { checkScriptParses } from "./checks/unparsed.js";
import { ADVISORY_RULES } from "./advisory.js";
import { checkDeadCode } from "./checks/deadcode.js";
import { checkCognitiveComplexity, checkDuplicateCode } from "./checks/metrics.js";
import { checkScriptStyle } from "./checks/style.js";
import { checkInputMap } from "./checks/inputmap.js";
import { checkAudioBuses } from "./checks/audiobus.js";
import { checkSfx } from "./checks/sfx.js";
import { checkAnimationTracks } from "./checks/animtracks.js";
import { checkAddons } from "./checks/addons.js";
import { checkRpc } from "./checks/rpc.js";

export interface ReviewOptions {
  /** Also review scripts under res://addons/ (third-party code). Default false. */
  includeAddons?: boolean;
  /**
   * `res://` files under res://addons/ to review without the rest of res://addons/: the files a caller named. They count
   * in the scores, the counts and the exit code like the project's own files; the other addons stay out.
   */
  alsoInScope?: string[];
  /** Base projects (a game this project modifies); see LoadOptions.base. */
  base?: string[];
  /** File lists of the shipped game; see LoadOptions.baseFiles. */
  baseFiles?: string[];
  /** Unsaved file contents by `res://` path, reviewed instead of the files on disk. */
  overrides?: Record<string, string>;
  /** What was learned on this machine; adjusts findings when given (see learn/learn.ts). */
  learning?: LearningData;
  /** What many installs learned (data/learned.json); used together with `learning`. */
  shared?: LearnedData;
  /**
   * Review only these `res://` files (after an edit): the whole project is still read, so types and names resolve, but
   * the per-file checks run only on these files and only their findings come back. Scores then describe these files,
   * not the project. Much faster on large projects.
   */
  focus?: string[];
  /**
   * The Godot release the project moves to (e.g. "4.6"): names and signatures are checked against that release, rules
   * for changes after it are left out, and the upgrade notes cover the releases from `from` up to it. By default the
   * project is checked against its own release, and one older than Godotwright is tested with also gets the notes up
   * to the newest.
   */
  target?: string;
  /** The release the project comes from; default the version in application/config/features. */
  from?: string;
}

export interface CategoryScore {
  category: Category;
  score: number;
  errors: number;
  warnings: number;
  infos: number;
}

export interface ReviewReport {
  project: string;
  godot: string;
  overall: number;
  categories: CategoryScore[];
  findings: Finding[];
  typing: TypingStats & { percent: number };
  scripts: number;
  scenes: number;
  /** The upgrade the version rules looked at: from the project's release to the target. */
  upgrade?: VersionRange;
  /** Set when learning adjusted the findings. */
  learning?: { downgraded: string[]; softened?: string[]; hidden: number };
  /**
   * Findings left out on purpose (godotwright-ignore comments, rules off in godotwright.json): not in `findings`, the
   * scores or the counts. Set when something was ignored or a rule is off.
   */
  ignored?: Ignored;
  /** Rules godotwright.json gives another level ("review": {"rules": {...}}), with that level. */
  ruleLevels?: Record<string, Severity>;
}

/**
 * The files a review with these options looks at, by `res://` path (a built-in script by its scene): the project's own
 * files, res://addons/ only with includeAddons or for the files in alsoInScope, and only the focus files when given.
 * Base project files are never under review; that is decided by the project, not here. `reviewDelta` compares and
 * remembers only these, so a review of another scope does not report the rest as fixed.
 */
export function reviewScope(options: Pick<ReviewOptions, "includeAddons" | "alsoInScope" | "focus">): (file: string) => boolean {
  const also = new Set(options.alsoInScope ?? []);
  const focus = options.focus ? new Set(options.focus) : undefined;
  return (file) => {
    const own = withoutSubResource(file);
    return (Boolean(options.includeAddons) || !own.startsWith("res://addons/") || also.has(own)) && (!focus || focus.has(own));
  };
}

/** Points lost per finding, and the most one rule can take from a category. */
const PENALTY: Record<Severity, number> = { error: 12, warning: 4, info: 1 };
const RULE_CAP = 30;

const SEVERITY_ORDER: Record<Severity, number> = { error: 0, warning: 1, info: 2 };

/** The order findings are listed in: errors first, then by category, file and line. */
const byOrder = (a: Finding, b: Finding): number =>
  SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
  CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category) ||
  a.file.localeCompare(b.file) ||
  (a.line ?? 0) - (b.line ?? 0);

export function reviewProject(path: string, options: ReviewOptions = {}): ReviewReport {
  const steps = reviewSteps(path, options);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/** Lets what waits in the event loop run (a ping, a cancel on stdin): two turns, so one I/O poll lies between. */
export const breathe = (): Promise<void> => new Promise((done) => setImmediate(() => setImmediate(done)));

/**
 * The same review, for a server that must stay responsive: every `sliceMs` of work it lets the event loop run, and
 * it stops with the signal's reason (or an AbortError) when the signal aborts. The report is the one `reviewProject`
 * gives.
 */
export async function reviewProjectAsync(path: string, options: ReviewOptions = {}, run: { signal?: AbortSignal; sliceMs?: number } = {}): Promise<ReviewReport> {
  const steps = reviewSteps(path, options);
  const slice = run.sliceMs ?? 40;
  let since = Date.now();
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
    if (Date.now() - since < slice) continue;
    await breathe();
    if (run.signal?.aborted) throw new Error("cancelled: the review was stopped");
    since = Date.now();
  }
}

/** The review as steps: it yields between its parts (loading, each script, each project check) and returns the report. */
function* reviewSteps(path: string, options: ReviewOptions): Generator<undefined, ReviewReport, undefined> {
  const data = loadProject(path, { overrides: options.overrides, base: options.base, baseFiles: options.baseFiles });
  // A wrong godotwright.json "review" entry stops the review before any work, with a message that names it.
  const config = readReviewConfig(data.root);
  // A constant of 200 KB (base64, a table) is read as its name, type and an empty literal: see long-lines.ts.
  collapseLongLiterals(data);
  yield;
  const range = versionRange(data.map.project.godotVersion, { from: options.from, target: options.target });
  // Names, signatures and types are those of the release the project is on; a target asks how it would be there.
  const api = options.target === undefined ? GodotApi.forProject(data.map.project.godotVersion) : GodotApi.load(range.target);
  const pm = new ProjectModel(data, api);
  yield;
  // Base project files are context, not under review.
  const addons = reviewScope({ includeAddons: options.includeAddons, alsoInScope: options.alsoInScope });
  const inScope = (p: string) => !data.external.has(withoutSubResource(p)) && addons(p);

  const inputActions = new Set(data.map.inputActions.map((a) => a.name));
  for (const source of data.sources.values()) {
    for (const m of source.matchAll(/InputMap\.add_action\s*\(\s*&?"([^"]+)"(?=\s*[,)])/g)) inputActions.add(m[1]!);
    // Actions added from a variable (a loop over a list of names): every name in that script may be one.
    if (/InputMap\.add_action\s*\(\s*(?!&?")/.test(source)) {
      for (const m of source.matchAll(/&?"([A-Za-z_][\w.]*)"/g)) inputActions.add(m[1]!);
    }
  }
  // An action whose name is built at runtime (`InputMap.add_action("p%d_jump" % id)`): any name may exist.
  const openActions = [...data.sources.values()].some((source) => /InputMap\.add_action\s*\(\s*&?"[^"\n]*"\s*[^\s,)]/.test(source));
  const foreignClasses = data.map.csharpScripts.length > 0 || data.files.some((f) => f.endsWith(".gdextension"));

  const findings: Finding[] = [];
  const typing: TypingStats = { typed: 0, total: 0 };
  const focus = options.focus ? new Set(options.focus) : undefined;
  const focused = (file: string) => !focus || focus.has(withoutSubResource(file));
  const apiOptions = { foreignClasses, inputActions, inputActionsOpen: openActions, migrating: crosses(range, "4.7") };
  const upgrade = api.minor === range.target ? undefined : upgradeCheck(data, api, range.target);
  for (const script of data.scripts.keys()) {
    if (!inScope(script) || !focused(script)) continue;
    const now = checkScriptApi(pm, script, apiOptions);
    findings.push(...now, ...(upgrade?.(script, now, apiOptions) ?? []));
    findings.push(...checkLanguage(pm, script));
    findings.push(...checkScriptVersion(pm, script));
    findings.push(...checkScriptPerformance(pm, script));
    findings.push(...checkScriptPhysics(pm, script));
    findings.push(...checkScriptPitfalls(pm, script));
    findings.push(...checkScriptRuntime(pm, script));
    findings.push(...checkMissingReturn(pm, script));
    findings.push(...checkNullFlow(pm, script));
    const quality = checkScriptQuality(pm, script);
    findings.push(...quality.findings);
    typing.typed += quality.typing.typed;
    typing.total += quality.typing.total;
    // Opt-in: only when godotwright.json gives the rule a level.
    if (Object.hasOwn(config.rules, UNDOCUMENTED_API_RULE)) findings.push(...checkUndocumentedApi(pm, script));
    findings.push(...checkScriptExportTargets(pm, script));
    findings.push(...checkDeadCode(pm, script), ...checkCognitiveComplexity(pm, script), ...checkScriptStyle(pm, script));
    // A script no parser gets past is an error, not a clean file (unparsed.ts).
    findings.push(...checkScriptParses(pm, script));
    yield;
  }
  const project = (f: Finding) => inScope(f.file) && focused(f.file);
  findings.push(...checkCSharp(pm, { inputActions, inScope: (file) => inScope(file) && focused(file) }));
  yield;
  findings.push(...checkScenePerformance(pm).filter(project));
  yield;
  findings.push(...checkScenePitfalls(pm).filter(project));
  yield;
  findings.push(...checkShaders(pm).filter(project));
  yield;
  findings.push(...checkUnusedSignals(pm).filter(project));
  yield;
  findings.push(...checkStructure(pm, { foreignClasses, upgrade: range }).filter(project));
  yield;
  findings.push(...checkOrphanOverrides(pm, { overrides: options.overrides, base: options.base }).filter(project));
  yield;
  findings.push(...checkUnsetExports(pm).filter(project));
  yield;
  findings.push(...checkVersionChanges(pm, range).filter(project), ...checkFullscreenShortcut(pm).filter(project));
  yield;
  findings.push(...checkSceneRelease(pm).filter(project));
  yield;
  findings.push(...checkUi(pm).filter(project));
  yield;
  findings.push(...checkExportTargets(pm).filter(project));
  yield;
  findings.push(...checkDuplicateCode(pm, (file) => inScope(file) && focused(file)));
  yield;
  findings.push(...checkInputMap(pm, { overrides: options.overrides }).filter(project));
  yield;
  findings.push(...checkAudioBuses(pm).filter(project));
  yield;
  findings.push(...checkSfx(pm).filter(project));
  yield;
  findings.push(...checkAnimationTracks(pm).filter(project));
  yield;
  findings.push(...checkAddons(pm, { overrides: options.overrides }).filter(project));
  yield;
  findings.push(...checkRpc(pm).filter(project));
  yield;
  // A target before 4.7: rules for changes that came later do not apply yet.
  const applies = (f: Finding) => !RULE_SINCE[f.rule] || compareVersions(RULE_SINCE[f.rule]!, range.target) <= 0;
  if (range.target !== NEWEST_TARGET) findings.splice(0, findings.length, ...findings.filter(applies));
  // Without a target the project is judged as it is today: what only a later release breaks is no error yet.
  const later = (f: Finding) => RULE_SINCE[f.rule] !== undefined && compareVersions(RULE_SINCE[f.rule]!, api.minor) > 0;
  if (range.from && options.target === undefined) findings.splice(0, findings.length, ...findings.map((f) => (later(f) ? laterProblem(f, api.minor, RULE_SINCE[f.rule]!) : f)));

  // What the project decided on purpose (godotwright.json "review", godotwright-ignore comments): ignored findings leave
  // the list, the scores and the exit code, and are counted. Before learning: an ignore is not feedback.
  const controlled = applyControls(findings, data.sources, config, (file) => inScope(file) && focused(file));
  controlled.ignored?.findings.sort(byOrder);
  const adjusted = options.learning ? adjustFindings(controlled.findings, options.learning, options.shared) : undefined;
  const sorted = (adjusted?.findings ?? controlled.findings).sort(byOrder);
  const typingPercent = typing.total === 0 ? 100 : Math.round((100 * typing.typed) / typing.total);
  const categories = CATEGORIES.map((category) => score(category, sorted, typingPercent));
  const overall = Math.round(categories.reduce((sum, c) => sum + c.score * CATEGORY_WEIGHTS[c.category], 0));

  return {
    project: data.map.project.name ?? "(unnamed)",
    godot: api.version,
    overall,
    categories,
    findings: sorted,
    typing: { ...typing, percent: typingPercent },
    scripts: [...data.scripts.keys()].filter(inScope).length,
    scenes: data.map.scenes.filter((sc) => !sc.external && inScope(sc.path)).length,
    ...(range.from ? { upgrade: range } : {}),
    ...(adjusted && (adjusted.downgraded.length || adjusted.hidden || adjusted.softened?.length)
      ? { learning: { downgraded: adjusted.downgraded, ...(adjusted.softened?.length ? { softened: adjusted.softened } : {}), hidden: adjusted.hidden } }
      : {}),
    ...(controlled.ignored ? { ignored: controlled.ignored } : {}),
    ...(controlled.levels ? { ruleLevels: controlled.levels } : {}),
  };
}

/**
 * 100 minus penalties per finding, each rule capped so one repeated issue
 * cannot sink a category. Quality also weighs static typing coverage.
 */
function score(category: Category, findings: Finding[], typingPercent: number): CategoryScore {
  const mine = findings.filter((f) => f.category === category);
  const perRule = new Map<string, number>();
  for (const f of mine) {
    if (f.rule === "quality/untyped" || ADVISORY_RULES.has(f.rule)) continue;
    perRule.set(f.rule, Math.min(RULE_CAP, (perRule.get(f.rule) ?? 0) + PENALTY[f.severity]));
  }
  let value = 100 - [...perRule.values()].reduce((a, b) => a + b, 0);
  if (category === "quality") value = 0.6 * value + 0.4 * typingPercent;
  return {
    category,
    score: Math.max(0, Math.round(value)),
    errors: mine.filter((f) => f.severity === "error").length,
    warnings: mine.filter((f) => f.severity === "warning").length,
    infos: mine.filter((f) => f.severity === "info").length,
  };
}
