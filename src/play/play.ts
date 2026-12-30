import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { EXIT_LEAK, runOutput } from "../check/check.js";
import { findGodot, runGodot, type RunResult } from "../check/godot.js";
import { parseExitLeaks, type ExitLeaks } from "../check/exit-leaks.js";
import { parseGodotLog, type Diagnostic } from "../check/log.js";
import { fitRunners, isAtLeast, versionOf } from "../check/runner-file.js";
import { IGNORE_WARNINGS } from "../check/script-warnings.js";
import { SIGNAL_RECORDER, SIGNAL_RECORDER_VARS } from "./recorder.js";
import { parseProjectSettings } from "../godot/project-settings.js";
import { parseResourceText } from "../godot/scene.js";
import { isObject, parseVariant } from "../godot/variant.js";
import { fromResPath } from "../project/files.js";
import { resolveScenePath } from "../project/scene-path.js";
import { projectRootOf } from "../scan/scan.js";
import { screen } from "../screenshot/screenshot.js";
import { inputEventText } from "../settings/edit.js";

export { demangle, parseExitLeaks, type ExitLeaks } from "../check/exit-leaks.js";

export class PlayError extends Error {}

/** One step of the input timeline, on a physics frame. */
export interface InputStep {
  frame: number;
  down: boolean;
  /** An input action, or an event such as Key:Space. */
  input: string;
}

export interface PlayOptions {
  godot?: string;
  /** res:// scene to run; default the main scene. */
  scene?: string;
  /** Timeline text: "10 press jump; 30 release jump; 40 hold right 20; 50 tap Key:Space". */
  input?: string;
  /** What to sample: Node/Path.property(.sub), e.g. Player.position or Player.velocity.y. */
  watch?: string[];
  /** Physics frames to run, numbered from 0 (default 120). */
  frames?: number;
  /** Sample every N frames (default 10); frames with input and the last frame are always sampled. Samples are taken after that frame's physics step. */
  every?: number;
  /** Run `--import` first (default true). */
  import?: boolean;
  timeoutMs?: number;
  /** Stop at the first frame where this holds: "Hero.is_on_floor() == true", "Hero.position.y < 10". */
  until?: string;
  /** Signals to record with the frame they fire on: "Hero.landed", "Deck.body_entered" (or a signal of the scene root). */
  signals?: string[];
  /** Also time every frame (physics step, the rest of the frame) and count nodes, from this frame on (godot_perf). */
  perfFrom?: number;
  /**
   * Save the picture of these frames (after their physics and process step) as PNG. This renders the run with a
   * screen instead of headless: the Compatibility renderer, and xvfb-run on Linux without a display.
   */
  captures?: { frame: number; out: string }[];
  /** Window size for captures (default 640x360). */
  size?: { width: number; height: number };
  /**
   * Run the scene in cycles of `frames` frames, `count` times, and snapshot the live objects at the end of each
   * (godot_leaks). With `reload` (default true) the scene is freed at the end of a cycle and made again for the next;
   * the input timeline replays inside every cycle. `frames`, `every`, `watch`, `until` and `signals` are not used.
   */
  cycles?: { count: number; frames: number; reload?: boolean; timelines?: string[] };
  /**
   * Print the state of this node on every frame (godot_feel): position, velocity, floor contact, the active camera,
   * Engine.time_scale, pause and the clock, as `probe` samples. With `cycles` the samples carry the cycle they are of.
   */
  probe?: { node: string };
  /**
   * GDScript that plays the game itself (godot_playtest's pilot): `vars` are members of the runner script, `funcs` must
   * define `func _drive(frame: int) -> void`, which runs on every frame after the timeline. It presses input actions
   * through `_press(action, down)` (Input.action_press, recorded as `recorded`), prints data with `_data(value)` (the report's `data`) and ends the
   * run with `_end_run()`.
   */
  driver?: { vars: string; funcs: string };
  /**
   * Run on a screen with the project's own renderer and in real time (no fixed frame rate), and let the probe read the
   * GPU time of each frame (godot_feel display). Physics is then not frame-exact.
   */
  display?: boolean;
  /** Run Godot with --verbose, so it lists the objects and resources still alive at exit (godot_leaks). */
  verbose?: boolean;
  /**
   * Let a seeded monkey play instead of (or on top of) the timeline (godot_explore): at random moments it taps or holds
   * one of `actions`, or clicks a button that is on screen. The same seed makes the same choices; the steps it took
   * come back as `recorded`, a timeline that plays the run again without the monkey.
   */
  monkey?: MonkeyOptions;
  /** Seed Godot's global random number generator before the scene loads, so randf() and randi() repeat. */
  rngSeed?: number;
  /**
   * Send an action as an InputEventAction instead of Input.action_press(): the game's _input() and _unhandled_input()
   * see it too, as they see a real key. The monkey always does.
   */
  actionEvents?: boolean;
  /**
   * Mark every frame on stderr, so each error is known by the frame it first came on (`errorFrames`), with the scene
   * changes (`scenes`), the frame the game quit by itself (`quitFrame`) and the last frame that started (`lastFrame`).
   */
  trace?: boolean;
  /**
   * Give the run a new, empty user:// of its own, deleted afterwards (godot_explore): the game's saves and settings
   * on this machine are not read or touched. Godot puts user:// under its data folder, so the run gets a throwaway
   * one: XDG_DATA_HOME on Linux and BSD, APPDATA on Windows, HOME on macOS (~/Library/Application Support).
   */
  isolateUserData?: boolean;
  /** Use this folder as Godot's data folder, so user:// is under it, and keep it after the run (godot_saves). */
  userData?: string;
  /** Run in real time (at most 60 frames a second) instead of as fast as possible: several runs talk to each other. */
  realtime?: boolean;
  /** A name for the runner script, so that several runs of one project can go on at once. */
  runName?: string;
  /**
   * Connect the game to a debugger (src/debug/link.ts) that listens on this port, with breakpoints as `res://file.gd:12`.
   * The runner tells it the number of every frame.
   */
  debug?: {
    port: number;
    breakpoints?: string[];
    /** Pause in the runner before loading the scene so netcoredbg can attach to this process. */
    attach?: (pid: number) => void;
    /** True when the debugger asked for an expression that failed: Godot prints that as an error of the game. */
    failedAsk?: () => boolean;
  };
}

/**
 * Environment that points Godot's data folder (OS::get_data_path, so user:// and the game's log) at `dir`. macOS has no
 * variable of its own for it, so HOME moves there.
 */
export function userDataEnv(dir: string, platform: NodeJS.Platform = process.platform): Record<string, string> {
  if (platform === "win32") return { APPDATA: dir };
  if (platform === "darwin") return { HOME: dir };
  return { XDG_DATA_HOME: dir };
}

export interface MonkeyOptions {
  seed: number;
  /** Input actions (or events such as Key:Space) to press. */
  actions: string[];
  /** Also click buttons that are visible and enabled (default true). */
  clicks?: boolean;
  /** Node paths of buttons to leave alone (one that quits the game). */
  avoid?: string[];
  /** Frames between two decisions, lowest and highest (default 2 to 20). */
  gap?: [number, number];
  /** Frames a held input stays down, lowest and highest (default 5 to 45); half of the presses are one-frame taps. */
  hold?: [number, number];
}

/** An error of a traced run, with the physics frame it first came on. */
export interface ErrorFrame {
  frame: number;
  file?: string;
  line?: number;
  message: string;
}

/** One group of nodes in a snapshot: how many roots, how many nodes with their children, and where (a parent path). */
export type SnapshotGroup = [roots: number, nodes: number, where: string, whereScript: string];

/** The live objects at the end of a cycle. Group keys are "class|script path|scene path|owner's scene path". */
export interface LeakSnapshot {
  cycle: number;
  objects: number;
  /** Nodes in the tree (Performance.OBJECT_NODE_COUNT). */
  nodes: number;
  /** Orphan nodes, children included (Performance.OBJECT_ORPHAN_NODE_COUNT). */
  orphanNodes: number;
  resources: number;
  /** Static memory in bytes (debug builds). */
  memory: number;
  /** Orphan subtrees (nodes outside the tree with no parent), by key. `where` is the parent they were removed from, "" when never in the tree. */
  orphans: Record<string, SnapshotGroup>;
  /** Nodes in the tree, by key; `where` is the parent path of the first one. */
  tree: Record<string, SnapshotGroup>;
}

/** Per-frame timings of a run, in microseconds, and node counts: what godot_perf summarises. */
export interface PlayTimings {
  from: number;
  frame: number[];
  physics: number[];
  process: number[];
  nodes: number[];
  orphans: number[];
}

/** A signal that fired during a play run. */
export interface PlaySignal {
  frame: number;
  signal: string;
  args: string[];
}

export interface PlaySample {
  frame: number;
  values: Record<string, string>;
}

export interface PlayReport {
  scene: string;
  frames: number;
  fps: number;
  steps: InputStep[];
  watch: string[];
  samples: PlaySample[];
  diagnostics: Diagnostic[];
  /** What the game printed, without the samples. */
  output: string;
  warnings: string[];
  /** False when the run ended before the last frame (a crash, an error that stopped it, a timeout). */
  finished: boolean;
  signals?: PlaySignal[];
  /** The until condition, and the frame it first held (undefined: it never did). */
  until?: { condition: string; frame?: number };
  timings?: PlayTimings;
  /** The pictures that were saved, per frame. */
  captures?: { frame: number; file: string }[];
  /** Godot version and graphics driver of a rendered run. */
  godot?: string;
  adapter?: string;
  /** One snapshot per cycle, when `cycles` was set. */
  snapshots?: LeakSnapshot[];
  /** What Godot listed at exit, when `verbose` was set. */
  atExit?: ExitLeaks;
  /** The steps the monkey took, as a timeline that plays them again. */
  recorded?: string;
  /** Traced runs: each distinct error with the frame it first came on, in order. */
  errorFrames?: ErrorFrame[];
  /** Traced runs: the scene that was current, from which frame on. */
  scenes?: { frame: number; scene: string }[];
  /** Traced runs: the frame on which the game itself quit (get_tree().quit()), when it did. */
  quitFrame?: number;
  /** Traced runs: the last frame that started. */
  lastFrame?: number;
  /** The probe's samples (see PlayOptions.probe). */
  probe?: ProbeSample[];
  /** What the driver printed with _data(). */
  data?: unknown[];
  /** How the Godot process ended. */
  exit?: { code: number | null; signal?: string; timedOut: boolean };
}

/**
 * One frame of the probed node, after that frame's physics step. 3D is mapped onto the 2D convention: x is the world x,
 * y is minus the height (so up is negative, as in 2D) and vy minus the vertical speed.
 */
export interface ProbeSample {
  cycle: number;
  frame: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  onFloor: boolean;
  /** The active camera's position (2D: the screen centre), when there is one. */
  camX?: number;
  camY?: number;
  timeScale: number;
  paused: boolean;
  /** Time.get_ticks_usec() at the sample. */
  usec: number;
  /** GPU time of the frame in ms (display runs). */
  gpuMs?: number;
}

/** Reads a GODOTWRIGHT_FEEL line's array. */
export function probeSample(a: unknown[]): ProbeSample | undefined {
  if (!Array.isArray(a) || a.length < 12) return undefined;
  const n = (v: unknown) => (typeof v === "number" ? v : Number.NaN);
  const s: ProbeSample = { cycle: n(a[0]), frame: n(a[1]), x: n(a[2]), y: n(a[3]), vx: n(a[4]), vy: n(a[5]), onFloor: a[6] === 1, timeScale: n(a[9]), paused: a[10] === 1, usec: n(a[11]) };
  if (typeof a[7] === "number" && typeof a[8] === "number") {
    s.camX = a[7];
    s.camY = a[8];
  }
  if (typeof a[12] === "number" && a[12] > 0) s.gpuMs = a[12];
  return [s.cycle, s.frame, s.x, s.y, s.vx, s.vy].every(Number.isFinite) ? s : undefined;
}

const UNTIL = /^\s*(.+?)\s*(==|!=|>=|<=|>|<)\s*(.+?)\s*$/;

const C_ESCAPES: Record<string, string> = { a: "\x07", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" };

/**
 * The text of a claim or condition value written the way Godot prints a String or StringName: var_to_str() puts a
 * String in quotes with \\ and \" escaped (c_escape_multiline), a StringName as &"..." with C escapes (c_escape). So
 * `"say \"hi\""` names say "hi" and `"C:\\Games"` names C:\Games. Undefined when the value is no such literal (an escape
 * Godot never writes, such as \G, or a bare quote inside), or when taking off its outer quotes gives the same text. The
 * value with only its outer quotes taken off is compared as well, so `"C:\Games"` keeps naming C:\Games.
 */
export function literalText(written: string): string | undefined {
  const m = /^&?"((?:[^"\\]|\\["\\'abfnrtv])*)"$/.exec(written);
  if (!m) return undefined;
  const text = m[1]!.replace(/\\(["\\'abfnrtv])/g, (_, c: string) => C_ESCAPES[c] ?? c);
  return text === written.replace(/^"(.*)"$/, "$1") ? undefined : text;
}

/**
 * "Hero.position.y < 10" as node path, property path, operator and the expected value as text; `literal` is the text a
 * value written as Godot prints a String names (literalText), when that is not the value itself.
 */
export function parseCondition(text: string): { node: string; prop: string; op: string; value: string; literal?: string } {
  const m = UNTIL.exec(text);
  if (!m) throw new PlayError(`cannot read the condition "${text}": write it as <Node.property> <==|!=|>=|<=|>|<> <value>, e.g. "Hero.is_on_floor() == true"`);
  const [node, prop] = splitWatch(m[1]!);
  const literal = literalText(m[3]!);
  return { node, prop, op: m[2]!, value: m[3]!.replace(/^"(.*)"$/, "$1"), ...(literal !== undefined ? { literal } : {}) };
}

/** "Hero.velocity.y" into the node ("Hero") and the property path ("velocity:y"); a bare name is a property of the root. */
function splitWatch(w: string): [string, string] {
  const dot = w.indexOf(".");
  return [dot < 0 ? "." : w.slice(0, dot), dot < 0 ? w : w.slice(dot + 1).replace(/\./g, ":")];
}

const MARK = "GODOTWRIGHT_PLAY";

/** Members the cycle mode (godot_leaks) adds to the play script. */
const CYCLE_VARS = `var _packed: PackedScene
var _cycle := 0
var _cycle_frame := 0
var _settle := false
## Where each node that left the tree was: [parent path, parent script]. Pruned to live orphans at every snapshot.
var _where := {}
`;

/** Functions of the cycle mode: free and remake the scene, wait a frame for queued frees, then snapshot. */
const CYCLE_FUNCS = `

func _cycle_step() -> void:
	if _settle:
		# A scene the game switched to in the last frame (change_scene_to_*) is added only now; a real switch
		# would free it too, so it is no leak.
		if _free_switched():
			return
		_settle = false
		_snapshot()
		if _cycle >= CYCLES:
			_finish()
			return
		_scene = _packed.instantiate()
		root.add_child(_scene)
		current_scene = _scene
		_cycle_frame = 0
		_new_cycle()
		_apply(0)
		return
	if _cycle_frame < CYCLE_FRAMES - 1:
		_cycle_frame += 1
		_apply(_cycle_frame)
		return
	_cycle += 1
	if RELOAD:
		if is_instance_valid(_scene):
			current_scene = null
			_scene.free()
		_scene = null
		_free_switched()
		# One more frame, so what the scene queued (queue_free, call_deferred) has run before the snapshot.
		_settle = true
		return
	_snapshot()
	if _cycle >= CYCLES:
		_finish()
		return
	_cycle_frame = 0
	_new_cycle()
	_apply(0)


## A sweep starts each cycle with nothing held: what the cycle before pressed is released.
func _new_cycle() -> void:
	if SNAPSHOTS:
		return
	for action: StringName in InputMap.get_actions():
		if Input.is_action_pressed(action):
			Input.action_release(action)


## Frees the scene the game switched to (change_scene_to_file/_packed, reload_current_scene): the harness only
## made its own instance, and a real scene switch frees the one before. True when there was one.
func _free_switched() -> bool:
	var other := current_scene
	if other == null or other == _scene or not is_instance_valid(other):
		return false
	current_scene = null
	other.free()
	return true


func _finish() -> void:
	print("${MARK}_DONE")
	# What Godot prints after this line is its own clean-up at exit.
	printerr("${MARK}_EXIT")
	quit()


func _on_removed(node: Node) -> void:
	var parent := node.get_parent()
	if parent == null:
		return
	var script: Script = parent.get_script()
	_where[node.get_instance_id()] = [str(parent.get_path()), script.resource_path if script else parent.scene_file_path]


func _group_key(node: Node) -> String:
	var script: Script = node.get_script()
	# A node inside an instanced scene has no scene path of its own: its owner's tells where it comes from.
	var owner_scene := node.owner.scene_file_path if node.owner != null and node.scene_file_path == "" else ""
	return "%s|%s|%s|%s" % [node.get_class(), script.resource_path if script else "", node.scene_file_path, owner_scene]


func _size(node: Node) -> int:
	var n := 1
	for child in node.get_children(true):
		n += _size(child)
	return n


func _walk(node: Node, out: Dictionary) -> void:
	for child in node.get_children():
		var key := _group_key(child)
		var group: Array = out.get(key, [0, 0, str(node.get_path()), ""])
		group[0] += 1
		group[1] += 1
		out[key] = group
		_walk(child, out)


func _snapshot() -> void:
	if not SNAPSHOTS:
		print("${MARK}_CYCLE ", _cycle)
		return
	var orphans := {}
	var kept := {}
	var root_id := root.get_instance_id()
	# Static: Node.get_orphan_node_ids() works without a node, and only in debug builds.
	for id: int in Node.get_orphan_node_ids():
		if id == root_id:
			continue
		var node := instance_from_id(id) as Node
		# Children of an orphan are orphans too; count them with their top node.
		if node == null or node.get_parent() != null:
			continue
		var where: Array = _where.get(id, ["", ""])
		kept[id] = where
		var key := _group_key(node)
		var group: Array = orphans.get(key, [0, 0, where[0], where[1]])
		group[0] += 1
		group[1] += _size(node)
		orphans[key] = group
	_where = kept
	var tree := {}
	_walk(root, tree)
	print("${MARK}_SNAP ", JSON.stringify({
		"cycle": _cycle,
		"objects": int(Performance.get_monitor(Performance.OBJECT_COUNT)),
		"nodes": int(Performance.get_monitor(Performance.OBJECT_NODE_COUNT)),
		"orphanNodes": maxi(0, int(Performance.get_monitor(Performance.OBJECT_ORPHAN_NODE_COUNT)) - 1),
		"resources": int(Performance.get_monitor(Performance.OBJECT_RESOURCE_COUNT)),
		"memory": OS.get_static_memory_usage(),
		"orphans": orphans,
		"tree": tree,
	}))
`;
/** The probe (godot_feel): one line per frame with the node's state, the camera, time scale, pause and the clock. */
function probeFuncs(cycles: boolean): string {
  return `

## The probed node's state after this frame's physics step. 3D is written as 2D: x, minus the height, and their speeds.
func _probe() -> void:
${cycles ? "\tif _settle:\n\t\treturn\n" : ""}\tvar node := _node(PROBE)
\tif node == null:
\t\treturn
\tvar p := Vector2.ZERO
\tvar v := Vector2.ZERO
\tvar floor_contact := false
\tvar speed: Variant = node.get("velocity") if "velocity" in node else (node.get("linear_velocity") if "linear_velocity" in node else null)
\tif node is Node2D:
\t\tp = (node as Node2D).global_position
\t\tif speed is Vector2:
\t\t\tv = speed
\t\tfloor_contact = node is CharacterBody2D and (node as CharacterBody2D).is_on_floor()
\telif node is Node3D:
\t\tvar p3 := (node as Node3D).global_position
\t\tp = Vector2(p3.x, -p3.y)
\t\tif speed is Vector3:
\t\t\tv = Vector2((speed as Vector3).x, -(speed as Vector3).y)
\t\tfloor_contact = node is CharacterBody3D and (node as CharacterBody3D).is_on_floor()
\telse:
\t\treturn
\tvar cam: Variant = null
\tvar camera_2d := root.get_camera_2d()
\tvar camera_3d := root.get_camera_3d()
\tif camera_2d != null:
\t\tcam = camera_2d.get_screen_center_position()
\telif camera_3d != null:
\t\tcam = Vector2(camera_3d.global_position.x, -camera_3d.global_position.y)
\tvar gpu := RenderingServer.viewport_get_measured_render_time_gpu(root.get_viewport_rid()) if PROBE_GPU else 0.0
\tprint("GODOTWRIGHT_FEEL ", JSON.stringify([${cycles ? "_cycle, _cycle_frame" : "0, _frame"}, p.x, p.y, v.x, v.y, 1 if floor_contact else 0, (cam as Vector2).x if cam != null else null, (cam as Vector2).y if cam != null else null, Engine.time_scale, 1 if paused else 0, Time.get_ticks_usec(), gpu]))
`;
}

/** What a driver (godot_playtest's pilot) may call: press inputs (recorded), print data, end the run. */
const DRIVER_FUNCS = `

## Presses or releases an input action, as a timeline does, and records the step: the recorded timeline plays the
## same run again without the driver.
func _press(input: String, down: bool) -> void:
	if down:
		Input.action_press(input)
	else:
		Input.action_release(input)
	print("${MARK}_STEP ", JSON.stringify([_frame, "press" if down else "release", input]))


func _data(value: Variant) -> void:
	print("${MARK}_DATA ", JSON.stringify(value))


func _end_run() -> void:
	if _done:
		return
	_done = true
	print("${MARK}_DONE")
	quit()`;

const PLAY_DIR = ".godot/godotwright";

/** How a timeline step that clicks a node is kept in an InputStep: "Click:" and the node path. */
export const CLICK = "Click:";

/**
 * A press or click target as a timeline writes it: as it is, or in double quotes (JSON escapes) when it holds a space,
 * a ';', a '"' or a backslash, so an action named "move left" or a node path with ';' in it reads back the same.
 */
export function timelineTarget(target: string): string {
  return /[\s;"\\]/.test(target) ? JSON.stringify(target) : target;
}

/** The steps of a timeline: cut at ';' and line ends outside double quotes. */
function timelineSteps(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === "\\") i++;
      else if (c === '"') quoted = false;
      else if (c === "\n") break;
    } else if (c === '"') quoted = true;
    else if (c === ";" || c === "\n") {
      out.push(text.slice(start, i));
      start = i + 1;
    }
  }
  if (quoted) throw new PlayError(`a quote in the timeline is not closed: ${JSON.stringify(text.slice(start, start + 80))}`);
  out.push(text.slice(start));
  return out.map((s) => s.trim()).filter(Boolean);
}

/** A target in double quotes at the start of `rest`: its text and what follows it, or undefined when it is not quoted. */
function quotedTarget(rest: string, raw: string): { target: string; after: string } | undefined {
  if (!rest.startsWith('"')) return undefined;
  const m = /^"(?:[^"\\]|\\.)*"/.exec(rest);
  if (!m) throw new PlayError(`"${raw}": the quote is not closed`);
  try {
    return { target: JSON.parse(m[0]) as string, after: rest.slice(m[0].length) };
  } catch {
    throw new PlayError(`"${raw}": ${m[0]} is not a quoted name (JSON escapes only)`);
  }
}

/**
 * Reads "10 press jump; 30 release jump; 40 hold right 20; 50 tap Key:Space" (a colon after the frame is fine too). A
 * target with spaces or ';' in it can be written in double quotes: 5 press "move left", 9 click "/root/Menu/Save;Quit".
 */
export function parseTimeline(text: string): InputStep[] {
  const steps: InputStep[] = [];
  const bad = (raw: string): PlayError =>
    new PlayError(`"${raw}" is not a timeline step; write "<frame> press|release|tap <action>", "<frame> hold <action> <frames>" or "<frame> click <NodePath>", e.g. "10 press jump"`);
  for (const raw of timelineSteps(text)) {
    // Each part can match one way only (no two runs of spaces next to each other), so a long line costs linear time.
    const head = /^(\d+)\s*(?::\s*)?(click|press|release|hold|tap)\s+(\S.*)$/i.exec(raw);
    if (!head) throw bad(raw);
    const frame = Number(head[1]);
    const verb = head[2]!.toLowerCase();
    const rest = head[3]!;
    const quoted = quotedTarget(rest, raw);
    if (verb === "click") {
      // A click names a node, and a node's name may hold spaces: the rest of the step is the path.
      if (quoted?.after.trim()) throw bad(raw);
      const input = `${CLICK}${quoted ? quoted.target : rest.trim()}`;
      steps.push({ frame, down: true, input }, { frame: frame + 1, down: false, input });
      continue;
    }
    const m = quoted ? /^()(?:\s+(\d+))?$/.exec(quoted.after) : /^(\S+)(?:\s+(\d+))?$/.exec(rest);
    if (!m) throw bad(raw);
    const input = quoted ? quoted.target : m[1]!;
    const count = m[2];
    if (!input) throw bad(raw);
    if (verb === "hold" && !count) throw new PlayError(`"${raw}": hold needs a number of frames, e.g. "40 hold right 20"`);
    if (verb !== "hold" && count) throw new PlayError(`"${raw}": only hold takes a number of frames`);
    if (verb === "press" || verb === "hold" || verb === "tap") steps.push({ frame, down: true, input });
    if (verb === "release") steps.push({ frame, down: false, input });
    if (verb === "tap") steps.push({ frame: frame + 1, down: false, input });
    if (verb === "hold") steps.push({ frame: frame + Number(count), down: false, input });
  }
  return steps.sort((a, b) => a.frame - b.frame || Number(b.down) - Number(a.down));
}

/** Members the monkey (godot_explore) adds to the play script. */
function monkeyVars(m: MonkeyOptions): string {
  const gap = m.gap ?? [2, 20];
  const hold = m.hold ?? [5, 45];
  const inputs = m.actions.map((a) => {
    const press = /^[A-Za-z]+:/.test(a) ? eventCode(a) : "";
    return `[${gdString(a)}, ${press ? `func(down: bool) -> void: ${press}` : "Callable()"}]`;
  });
  return `# The monkey: what it may press ([name, how to send it when it is an event and not an action]), and its own
# random numbers, so the game's use of randf() does not change what it does.
var MONKEY: Array = [${inputs.join(", ")}]
const MONKEY_CLICKS := ${m.clicks !== false}
const MONKEY_AVOID: Array = [${(m.avoid ?? []).map(gdString).join(", ")}]
const MONKEY_GAP := [${Math.max(1, gap[0])}, ${Math.max(gap[0], gap[1])}]
const MONKEY_HOLD := [${Math.max(2, hold[0])}, ${Math.max(hold[0], hold[1])}]
const MONKEY_SEED := ${Math.trunc(m.seed)}
var _rng := RandomNumberGenerator.new()
var _monkey_next := 0
## Inputs that are down: index in MONKEY -> the frame to release it on.
var _held := {}
## A click that went down on the frame before: the path to release.
var _clicked := ""
`;
}

/** Functions of the monkey: release what is due, then now and then press an input or click a button. */
const MONKEY_FUNCS = `

func _monkey(frame: int) -> void:
	if frame == 0:
		_rng.seed = MONKEY_SEED
	if _clicked != "":
		_click(_clicked, false)
		_clicked = ""
	# What is released on this frame is not pressed again on it: a timeline cannot say that, and a player cannot do it.
	var released: Array = []
	for index: int in _held.keys():
		if _held[index] <= frame:
			_held.erase(index)
			released.append(index)
			_send(index, false)
			print("${MARK}_STEP ", JSON.stringify([frame, "release", MONKEY[index][0]]))
	if frame < _monkey_next:
		return
	_monkey_next = frame + _rng.randi_range(MONKEY_GAP[0], MONKEY_GAP[1])
	var buttons: Array = []
	if MONKEY_CLICKS:
		_find_buttons(root, buttons)
	var count := MONKEY.size() + buttons.size()
	if count == 0:
		return
	var pick := _rng.randi_range(0, count - 1)
	# The same draws whatever is picked, so one choice does not shift the next ones.
	var tap := _rng.randf() < 0.5
	var length := _rng.randi_range(MONKEY_HOLD[0], MONKEY_HOLD[1])
	if pick >= MONKEY.size():
		var button: Control = buttons[pick - MONKEY.size()]
		var path := str(button.get_path())
		_click(path, true)
		_clicked = path
		print("${MARK}_STEP ", JSON.stringify([frame, "click", path]))
		return
	if _held.has(pick) or released.has(pick):
		return
	_held[pick] = frame + (1 if tap else length)
	_send(pick, true)
	print("${MARK}_STEP ", JSON.stringify([frame, "press", MONKEY[pick][0]]))


func _send(index: int, down: bool) -> void:
	var how: Callable = MONKEY[index][1]
	if how.is_valid():
		how.call(down)
	else:
		_action(MONKEY[index][0], down)


## Buttons a player could click now: visible, enabled, on screen, taking the mouse. In tree order, so a seed picks the same one.
func _find_buttons(node: Node, out: Array) -> void:
	for child in node.get_children():
		var button := child as BaseButton
		if button != null and button.is_visible_in_tree() and not button.disabled and button.mouse_filter != Control.MOUSE_FILTER_IGNORE:
			var view := button.get_viewport_rect()
			if view.has_point(button.get_global_transform_with_canvas() * (button.size / 2.0)) and not MONKEY_AVOID.has(str(button.get_path())):
				out.append(button)
		if child is Window and not (child as Window).visible:
			continue
		_find_buttons(child, out)
`;

/** GDScript that makes the event for Key:Space, Mouse:Left, JoyButton:0 or JoyAxis:1-, from the same table project input uses. */
function eventCode(input: string): string {
  const value = parseVariant(inputEventText(input));
  if (!isObject(value)) throw new PlayError(`"${input}" is not an input event`);
  const p = value.props;
  switch (value.class) {
    case "InputEventKey":
      return `_key(${Number(p["physical_keycode"])}, ${p["ctrl_pressed"] === true}, ${p["shift_pressed"] === true}, ${p["alt_pressed"] === true}, down)`;
    case "InputEventMouseButton":
      return `_mouse(${Number(p["button_index"])}, down)`;
    case "InputEventJoypadButton":
      return `_joy_button(${Number(p["button_index"])}, down)`;
    default:
      return `_joy_axis(${Number(p["axis"])}, ${Number(p["axis_value"])}, down)`;
  }
}

const gdString = (s: string): string => JSON.stringify(s);

/** The SceneTree script that runs the scene, plays the timeline and prints the samples. */
export interface PlayScriptExtra {
  until?: string;
  signals?: string[];
  perfFrom?: number;
  captures?: { frame: number; out: string }[];
  cycles?: PlayOptions["cycles"];
  monkey?: MonkeyOptions;
  rngSeed?: number;
  trace?: boolean;
  screen?: { width: number; height: number };
  actionEvents?: boolean;
  probe?: PlayOptions["probe"];
  driver?: PlayOptions["driver"];
  /** Measure the GPU time of each frame for the probe (display runs). */
  gpu?: boolean;
  /** Tell the debugger that is connected which frame starts. */
  debug?: boolean | "csharp";
}

export function playScript(scene: string, steps: InputStep[], watch: string[], frames: number, every: number, extra: PlayScriptExtra = {}): string {
  const stepCall = (s: InputStep): string =>
    s.input.startsWith(CLICK)
      ? `_click(${gdString(s.input.slice(CLICK.length))}, ${s.down})`
      : /^[A-Za-z]+:/.test(s.input)
        ? eventCode(s.input).replace(/\bdown\)$/, `${s.down})`)
        : extra.actionEvents
          ? `_action(${gdString(s.input)}, ${s.down})`
          : s.down
            ? `Input.action_press(${gdString(s.input)})`
            : `Input.action_release(${gdString(s.input)})`;
  const caseTable = (list: InputStep[], indent: string): string => {
    const byFrame = new Map<number, string[]>();
    for (const s of list) byFrame.set(s.frame, [...(byFrame.get(s.frame) ?? []), stepCall(s)]);
    return [...byFrame.entries()].map(([f, calls]) => `${indent}${f}:\n${calls.map((c) => `${indent}\t${c}`).join("\n")}`).join("\n");
  };
  const byFrame = new Map<number, InputStep[]>();
  for (const s of steps) byFrame.set(s.frame, [...(byFrame.get(s.frame) ?? []), s]);
  const cases = caseTable(steps, "\t\t");
  // One timeline per cycle (godot_feel's sweeps): a match on the cycle, then on the frame.
  const timelines = extra.cycles?.timelines?.map((t) => parseTimeline(t));
  const timelineCases = timelines
    ?.map((list, i) => (list.length ? `\t\t${i}:\n\t\t\tmatch frame:\n${caseTable(list, "\t\t\t\t")}` : ""))
    .filter(Boolean)
    .join("\n");
  const watchList = watch.map((w) => {
    const [node, prop] = splitWatch(w);
    return `[${gdString(node)}, ${gdString(prop)}, ${gdString(w)}]`;
  });
  const until = extra.until ? parseCondition(extra.until) : undefined;
  const untilList = until ? `[${[until.node, until.prop, until.op, until.value, ...(until.literal !== undefined ? [until.literal] : [])].map(gdString).join(", ")}]` : "[]";
  const signalList = (extra.signals ?? []).map((sig) => {
    const dot = sig.lastIndexOf(".");
    return `[${gdString(dot < 0 ? "." : sig.slice(0, dot))}, ${gdString(dot < 0 ? sig : sig.slice(dot + 1))}, ${gdString(sig)}]`;
  });
  const inputFrames = [...byFrame.keys()];
  const cycles = extra.cycles;
  const monkey = extra.monkey;
  const trace = extra.trace === true;
  const probe = extra.probe;
  const driver = extra.driver;
  return `extends SceneTree
# Written by godotwright play; removed after the run.
# Godot compiles this script with the project's warning settings, and one set to error would stop the run.
${IGNORE_WARNINGS}

const WATCH: Array = [${watchList.join(", ")}]
const INPUT_FRAMES: Array = [${inputFrames.join(", ")}]
const FRAMES := ${frames}
const EVERY := ${every}
# A var, not a const: Godot refuses an index into a constant empty array when it parses the script.
var UNTIL: Array = ${untilList}
const SIGNALS: Array = [${signalList.join(", ")}]
const PERF_FROM := ${extra.perfFrom ?? -1}
var CAPTURES: Dictionary = {${(extra.captures ?? []).map((c) => `${c.frame}: ${gdString(c.out)}`).join(", ")}}
${cycles ? `const CYCLES := ${timelines ? timelines.length : cycles.count}\nconst CYCLE_FRAMES := ${cycles.frames}\nconst RELOAD := ${cycles.reload !== false}\n# Leak snapshots after each cycle (godot_leaks); a sweep of timelines (godot_feel) only marks the cycle.\nconst SNAPSHOTS := ${!timelines}\n` : ""}${probe ? `const PROBE := ${gdString(probe.node)}\nconst PROBE_GPU := ${extra.gpu === true}\n` : ""}
var _frame := 0
var _drawn := -1
var _scene: Node
var _t_physics := 0
var _t_process := 0
var _t_frame := 0
var _perf := {"frame": [], "physics": [], "process": [], "nodes": [], "orphans": []}
## Where a click went down, by node path: the release goes to the same place, also when the node is gone by then.
var _click_at := {}
var _done := false
var _scene_path := ""
${SIGNAL_RECORDER_VARS}
${cycles ? CYCLE_VARS : ""}${monkey ? monkeyVars(monkey) : ""}${driver ? `${driver.vars}\n` : ""}

func _initialize() -> void:
${extra.debug === "csharp" ? "\tbreakpoint\n" : ""}${extra.rngSeed !== undefined ? `\tseed(${extra.rngSeed})\n` : ""}${extra.gpu ? "\tRenderingServer.viewport_set_measure_render_time(root.get_viewport_rid(), true)\n" : ""}${
    extra.screen
      ? `\t# A headless window is 64x64 and cannot be resized: lay the game out at its own size, so its buttons are on screen.
\tif DisplayServer.get_name() == "headless":
\t\troot.content_scale_size = Vector2i(${extra.screen.width}, ${extra.screen.height})
\t\troot.content_scale_mode = Window.CONTENT_SCALE_MODE_CANVAS_ITEMS
\t\troot.content_scale_aspect = Window.CONTENT_SCALE_ASPECT_IGNORE
`
      : ""
  }	var packed := load(${gdString(scene)}) as PackedScene
	if packed == null:
		printerr("${MARK}_FAILED could not load ${scene}")
		quit(1)
		return
	_scene = packed.instantiate()
	root.add_child(_scene)
	current_scene = _scene
${cycles ? "\t_packed = packed\n\tnode_removed.connect(_on_removed)\n" : ""}	for s: Array in SIGNALS:
		var node := _node(s[0])
		if node == null or not node.has_signal(s[1]):
			printerr("${MARK}_NOSIGNAL ", s[2])
			continue
		_hear(node, s[1], s[2])
	# Input for a frame goes in at the end of the frame before (or here, for frame 0), so the game's
	# _physics_process sees it on that very frame, is_action_just_pressed() included.
	_apply(0)
	process_frame.connect(_on_frame_done)
	if not CAPTURES.is_empty():
		RenderingServer.frame_post_draw.connect(_on_post_draw)
		var version: Dictionary = Engine.get_version_info()
		print("${MARK}_ENV ", JSON.stringify({"godot": version.get("string", ""), "adapter": RenderingServer.get_video_adapter_name()}))
	if PERF_FROM >= 0:
		physics_frame.connect(_on_physics_start)


## Timing: a physics step starts here; the frame before it ended here too.
func _on_physics_start() -> void:
	var now := Time.get_ticks_usec()
	if _t_frame > 0 and _frame > PERF_FROM:
		_perf.frame.append(now - _t_frame)
		_perf.process.append(now - _t_process)
		_perf.nodes.append(int(Performance.get_monitor(Performance.OBJECT_NODE_COUNT)))
		# In -s mode the root Window counts as an orphan itself.
		_perf.orphans.append(maxi(0, int(Performance.get_monitor(Performance.OBJECT_ORPHAN_NODE_COUNT)) - 1))
	_t_frame = now
	_t_physics = now


## Runs once per frame, after the physics step: sample frame _frame, then give the input for the next one.
func _on_frame_done() -> void:
	if _done:
		return
	_drawn = _frame
${probe ? "\t_probe()\n" : ""}${cycles ? "\t_cycle_step()\n\treturn\n" : ""}	if PERF_FROM >= 0:
		_t_process = Time.get_ticks_usec()
		if _frame >= PERF_FROM:
			_perf.physics.append(_t_process - _t_physics)
	var met := not UNTIL.is_empty() and _holds()
	if _frame % EVERY == 0 or _frame == FRAMES - 1 or INPUT_FRAMES.has(_frame) or met:
		_sample()
	if met:
		print("${MARK}_UNTIL ", _frame)
		_done = true
		print("${MARK}_DONE")
		quit()
		return
	if _frame >= FRAMES - 1:
		if PERF_FROM >= 0:
			print("${MARK}_PERF ", JSON.stringify(_perf))
		_done = true
		print("${MARK}_DONE")
		quit()
		return
	if _frame % maxi(1, int(FRAMES / 20.0)) == 0:
		print("${MARK}_PROGRESS ", _frame, " ", FRAMES)
	_frame += 1
	_apply(_frame)


## The frame drawn last is the one _on_frame_done just handled (this runs after drawing, even on the last frame).
func _on_post_draw() -> void:
	if CAPTURES.has(_drawn):
		var out: String = CAPTURES[_drawn]
		CAPTURES.erase(_drawn)
		if root.get_texture().get_image().save_png(out) == OK:
			print("${MARK}_CAPTURE ", _drawn)


func _apply(frame: int) -> void:
${extra.debug ? `\tif EngineDebugger.is_active():\n\t\tEngineDebugger.send_message("godotwright:frame", [frame])\n` : ""}${trace ? `\t# Errors of this frame follow this line on stderr.\n\tprinterr("${MARK}_F ", frame)\n\tvar now := current_scene.scene_file_path if current_scene != null and is_instance_valid(current_scene) else ""\n\tif now != _scene_path:\n\t\t_scene_path = now\n\t\tprint("${MARK}_SCENE ", JSON.stringify([frame, now]))\n` : ""}	match frame:
${cases || "\t\t_:\n\t\t\tpass"}
${timelines ? `\t_timeline(frame)\n` : ""}${monkey ? "\t_monkey(frame)\n" : ""}${driver ? "\t_drive(frame)\n" : ""}${
    timelines
      ? `

## The timeline of the current cycle.
func _timeline(frame: int) -> void:
\tmatch _cycle:
${timelineCases || "\t\t_:\n\t\t\tpass"}
`
      : ""
  }${cycles ? CYCLE_FUNCS : ""}${monkey ? MONKEY_FUNCS : ""}${probe ? probeFuncs(Boolean(cycles)) : ""}${driver ? `${DRIVER_FUNCS}\n\n${driver.funcs}\n` : ""}

${trace ? `## The main loop ends here: after the last frame, or when the game itself called quit().
func _finalize() -> void:
	if not _done:
		print("${MARK}_QUIT ", _frame)


` : ""}func _node(path: String) -> Node:
	# The scene the run started with, or the one the game switched to since.
	var base: Node = _scene if is_instance_valid(_scene) and _scene.is_inside_tree() else current_scene
	var node: Node = null
	if base != null and is_instance_valid(base):
		node = base.get_node_or_null(NodePath(path)) if path != "." else base
	# Autoloads hang under /root, next to the scene: Score.points finds /root/Score.
	if node == null:
		node = root.get_node_or_null(NodePath(path))
	return node


## An action as an event: Input.is_action_pressed() sees it, and so do _input() and _unhandled_input().
func _action(name: String, down: bool) -> void:
	if not InputMap.has_action(name):
		return
	var ev := InputEventAction.new()
	ev.action = name
	ev.pressed = down
	Input.parse_input_event(ev)


## A click with the left mouse button in the middle of a Control (a button): down on one frame, up on the next.
func _click(path: String, down: bool) -> void:
	var at: Vector2
	var viewport: Viewport = root
	if down:
		var control := _node(path) as Control
		if control == null or not control.is_visible_in_tree():
			print("${MARK}_NOCLICK ", JSON.stringify([_frame, path]))
			return
		at = control.get_global_transform_with_canvas() * (control.size / 2.0)
		viewport = control.get_viewport()
		_click_at[path] = [at, viewport.get_instance_id()]
	elif _click_at.has(path):
		at = _click_at[path][0]
		viewport = instance_from_id(_click_at[path][1]) as Viewport
		_click_at.erase(path)
		if viewport == null:
			return
	else:
		return
	var ev := InputEventMouseButton.new()
	ev.button_index = MOUSE_BUTTON_LEFT
	ev.button_mask = MOUSE_BUTTON_MASK_LEFT if down else 0
	ev.pressed = down
	ev.position = at
	ev.global_position = at
	viewport.push_input(ev, true)


func _value(path: String, prop: String) -> Variant:
	var node := _node(path)
	if node == null:
		return null
	var value: Variant = node.get_indexed(NodePath(prop.trim_suffix("()")))
	# A method such as is_on_floor is read by calling it.
	if value is Callable:
		value = (value as Callable).call()
	return value


func _sample() -> void:
	var values := {}
	for w: Array in WATCH:
		var node := _node(w[0])
		values[w[2]] = "<no node>" if node == null else ${trace ? '"<no member>" if not _has_member(node, w[1]) else ' : ""}var_to_str(_value(w[0], w[1]))
	print("${MARK} ", JSON.stringify([_frame, values]))
${trace ? `

## Whether a node has what a watch reads (the first part of "velocity:y", or a method): after a scene change the same
## path can name a node of another kind, and a member it lacks reads as null without an error.
func _has_member(node: Node, prop: String) -> bool:
	var member := prop.trim_suffix("()").get_slice(":", 0)
	return member in node or node.has_method(member)
` : ""}

## The until condition: as numbers when both sides are numbers, else as text: a String or StringName as its own text
## (var_to_str() puts it in quotes, the condition does not), anything else as var_to_str() writes it. UNTIL[4], when
## there, is the text a condition written as var_to_str() prints a String names, with its escapes read.
func _holds() -> bool:
	if _node(UNTIL[0]) == null:
		return false
	var raw: Variant = _value(UNTIL[0], UNTIL[1])
	var printed := var_to_str(raw)
	var actual: String = str(raw) if raw is String or raw is StringName else printed
	var expected: String = UNTIL[3]
	var literal := expected
	if UNTIL.size() > 4:
		literal = UNTIL[4]
	if actual.is_valid_float() and expected.is_valid_float():
		var a := actual.to_float()
		var b := expected.to_float()
		match UNTIL[2]:
			"==": return absf(a - b) < 0.000001
			"!=": return absf(a - b) >= 0.000001
			">=": return a >= b
			"<=": return a <= b
			">": return a > b
			"<": return a < b
	match UNTIL[2]:
		"==": return actual == expected or printed == expected or actual == literal
		"!=": return actual != expected and printed != expected and actual != literal
	return false


func _on_signal(title: String, texts: Array) -> void:
	print("${MARK}_SIGNAL ", JSON.stringify([_frame, title, texts]))


${SIGNAL_RECORDER}


func _key(code: int, ctrl: bool, shift: bool, alt: bool, down: bool) -> void:
	var ev := InputEventKey.new()
	ev.physical_keycode = code as Key
	ev.keycode = code as Key
	ev.ctrl_pressed = ctrl
	ev.shift_pressed = shift
	ev.alt_pressed = alt
	ev.pressed = down
	Input.parse_input_event(ev)


func _mouse(button: int, down: bool) -> void:
	var ev := InputEventMouseButton.new()
	ev.button_index = button as MouseButton
	ev.pressed = down
	Input.parse_input_event(ev)


func _joy_button(button: int, down: bool) -> void:
	var ev := InputEventJoypadButton.new()
	ev.button_index = button as JoyButton
	ev.pressed = down
	Input.parse_input_event(ev)


func _joy_axis(axis: int, value: float, down: bool) -> void:
	var ev := InputEventJoypadMotion.new()
	ev.axis = axis as JoyAxis
	ev.axis_value = value if down else 0.0
	Input.parse_input_event(ev)
`;
}

/** What Godot prints when an expression from the debugger fails, with the game's own call chain under it. */
const FAILED_ASK = /^ERROR: .*\n\s+at: \w+ \(core[\\/]math[\\/]expression\.cpp:\d+\)\n(?:\s+GDScript backtrace.*\n(?:\s+\[\d+\] .*\n)*)?/gm;

/**
 * Runs a scene headless for a number of physics frames, plays an input timeline into it (actions, keys, buttons),
 * and samples the properties you name, so an agent can see what the game does without a screen.
 */
export async function playScene(path: string, options: PlayOptions = {}): Promise<PlayReport> {
  const root = projectRootOf(path);
  const settingsText = existsSync(join(root, "project.godot")) ? readFileSync(join(root, "project.godot"), "utf8") : "";
  const settings = parseProjectSettings(settingsText);
  const named = options.scene || settings.mainScene;
  if (!named) throw new PlayError("no scene: pass --scene res://..., or set a main scene (application/run/main_scene)");
  const scene = resolveScenePath(root, named);
  if (!scene) throw new PlayError(`${named}: no file in the project has this uid`);
  if (!existsSync(fromResPath(root, scene))) throw new PlayError(`${scene} does not exist in the project`);
  const frames = options.frames ?? 120;
  const every = options.every ?? 10;
  // A debugged game is followed by hand, and headless frames go by fast.
  const mostFrames = options.debug ? 10_000_000 : 100_000;
  if (!(Number.isInteger(frames) && frames > 0 && frames <= mostFrames)) throw new PlayError(`frames must be a whole number from 1 to ${mostFrames}`);
  if (!(Number.isInteger(every) && every > 0)) throw new PlayError("every must be a whole number above 0");
  const steps = parseTimeline(options.input ?? "");
  const watch = options.watch ?? [];
  const warnings: string[] = [];

  // Catch the usual mistakes before Godot runs: an action that is not in the input map, a node that is not in the scene.
  const actions = new Set(settings.inputActions.map((a) => a.name));
  const sweep = (options.cycles?.timelines ?? []).flatMap((t) => parseTimeline(t).map((s) => s.input));
  for (const input of new Set([...steps.map((s) => s.input), ...(options.monkey?.actions ?? []), ...sweep])) {
    if (/^[A-Za-z]+:/.test(input)) continue;
    if (!actions.has(input) && !input.startsWith("ui_")) warnings.push(`"${input}" is not an input action in project.godot, so pressing it does nothing (add it with godotwright project input add)`);
  }
  if (scene.endsWith(".tscn")) {
    const paths = new Set([...parseResourceText(readFileSync(fromResPath(root, scene), "utf8")).nodes.map((n) => n.path), ...settings.autoloads.map((a) => a.name)]);
    for (const w of watch) {
      const node = w.includes(".") ? w.slice(0, w.indexOf(".")) : ".";
      if (!paths.has(node) && !node.startsWith("/root/")) warnings.push(`${node} is not a node in ${scene} (it may be made at run time)`);
    }
  }
  const fps = Number(settings.values["physics/common/physics_ticks_per_second"] ?? 60) || 60;
  const captures = options.captures ?? [];
  for (const c of captures) if (!(Number.isInteger(c.frame) && c.frame >= 0 && c.frame < frames)) throw new PlayError(`a capture at frame ${c.frame} is outside the run (frames 0 to ${frames - 1})`);
  const width = options.size?.width ?? 640;
  const height = options.size?.height ?? 360;
  if (!(width >= 16 && width <= 3840 && height >= 16 && height <= 2160)) throw new PlayError("size must be from 16x16 to 3840x2160");
  const display = options.display === true;
  const how = captures.length || display ? screen() : { command: "", prefix: [] };
  if ("error" in how) throw new PlayError(how.error);

  let bin = findGodot(options.godot);
  // The Windows console launcher starts the engine as another process. Attach to the engine itself.
  if (options.debug?.attach && process.platform === "win32" && /_mono_win64_console\.exe$/i.test(bin)) {
    const engine = bin.replace(/_console\.exe$/i, ".exe");
    if (existsSync(engine)) bin = engine;
  }
  const timeoutMs = options.timeoutMs ?? 5 * 60_000;
  if (options.cycles && !options.cycles.timelines) {
    const version = await versionOf(bin);
    if (version !== undefined && !isAtLeast(version, 5)) throw new PlayError(`finding leaks needs Godot 4.5 or newer: ${version} cannot list the nodes that are left without a parent (Node.get_orphan_node_ids())`);
  }
  const base = ["--headless", "--path", root];
  if (options.import !== false) await runGodot(bin, [...base, "--import"], { cwd: root, timeoutMs });
  const dir = join(root, ...PLAY_DIR.split("/"));
  mkdirSync(dir, { recursive: true });
  const name = options.runName ? `play_${options.runName.replace(/\W/g, "_")}.gd` : "play.gd";
  const file = join(dir, name);
  if (options.until) parseCondition(options.until);
  writeFileSync(
    file,
    playScript(scene, steps, watch, frames, every, {
      ...(options.until ? { until: options.until } : {}),
      ...(options.signals?.length ? { signals: options.signals } : {}),
      ...(options.perfFrom !== undefined ? { perfFrom: options.perfFrom } : {}),
      ...(captures.length ? { captures } : {}),
      ...(options.cycles ? { cycles: options.cycles } : {}),
      ...(options.monkey ? { monkey: options.monkey } : {}),
      ...(options.rngSeed !== undefined ? { rngSeed: options.rngSeed } : {}),
      ...(options.trace ? { trace: true } : {}),
      ...(options.actionEvents ? { actionEvents: true } : {}),
      ...(options.probe ? { probe: options.probe } : {}),
      ...(options.driver ? { driver: options.driver } : {}),
      ...(display && options.probe ? { gpu: true } : {}),
      ...(options.debug ? { debug: options.debug.attach ? "csharp" : true } : {}),
      // Clicks need the game laid out at its own size; a run without them stays as it always was.
      ...(options.monkey || options.trace || steps.some((s) => s.input.startsWith(CLICK))
        ? { screen: { width: Number(settings.values["display/window/size/viewport_width"] ?? 1152) || 1152, height: Number(settings.values["display/window/size/viewport_height"] ?? 648) || 648 } }
        : {}),
    }),
  );
  await fitRunners(bin, file);
  for (const c of captures) {
    mkdirSync(dirname(c.out), { recursive: true });
    rmSync(c.out, { force: true });
  }
  // The import above keeps the real environment: it is the editor's work, not the game's.
  const userData = options.isolateUserData ? mkdtempSync(join(tmpdir(), "godotwright-user-")) : undefined;
  const env = userData ?? options.userData ? userDataEnv((userData ?? options.userData)!) : undefined;
  try {
    // A fixed frame rate makes every run the same: one physics step per frame, whatever the machine.
    // Captures need a picture, so that run draws (Compatibility renderer, a window of the given size) instead of --headless.
    // A display run draws with the project's own renderer in real time, so frame pacing and GPU time are the real ones.
    const run = display
      ? ["--path", root, "--resolution", `${width}x${height}`]
      : captures.length
        ? ["--path", root, "--rendering-driver", "opengl3", "--rendering-method", "gl_compatibility", "--resolution", `${width}x${height}`, "--audio-driver", "Dummy"]
        : base;
    const debug = options.debug ? ["--remote-debug", `tcp://127.0.0.1:${options.debug.port}`, ...(options.debug.breakpoints?.length ? ["--breakpoints", options.debug.breakpoints.join(",")] : [])] : [];
    const args = [...run, ...debug, ...(options.verbose ? ["--verbose"] : []), ...(options.realtime ? ["--max-fps", "60"] : display ? [] : ["--fixed-fps", String(fps)]), "-s", `res://${PLAY_DIR}/${name}`];
    const result: RunResult = how.command ? await runGodot(how.command, [...how.prefix, bin, ...args], { cwd: root, timeoutMs, ...(env ? { env } : {}) }) : await runGodot(bin, args, { cwd: root, timeoutMs, onSpawn: options.debug?.attach, ...(env ? { env } : {}) });
    if (options.debug?.failedAsk?.()) result.stderr = result.stderr.replace(FAILED_ASK, "");
    // Godot's own clean-up at exit comes after the exit mark: with --verbose it lists what was still alive.
    const exitAt = result.stderr.indexOf(`${MARK}_EXIT`);
    const runErr = exitAt < 0 ? result.stderr : result.stderr.slice(0, exitAt);
    const snapshots: LeakSnapshot[] = [];
    const samples: PlaySample[] = [];
    const signals: PlaySignal[] = [];
    let untilFrame: number | undefined;
    let timings: PlayTimings | undefined;
    let machine: { godot?: string; adapter?: string } = {};
    const captured = new Set<number>();
    const recorded: string[] = [];
    const scenes: { frame: number; scene: string }[] = [];
    let quitFrame: number | undefined;
    const rest: string[] = [];
    const probe: ProbeSample[] = [];
    const data: unknown[] = [];
    for (const line of result.stdout.split(/\r?\n/)) {
      if (line.startsWith("GODOTWRIGHT_FEEL ")) {
        const sample = probeSample(JSON.parse(line.slice(17)) as unknown[]);
        if (sample) probe.push(sample);
      } else if (line.startsWith(`${MARK}_DATA `)) {
        data.push(JSON.parse(line.slice(MARK.length + 6)));
      } else if (line.startsWith(`${MARK}_CYCLE `)) {
        // A sweep's cycle mark: nothing to keep.
      } else if (line.startsWith(`${MARK} `)) {
        const [frame, values] = JSON.parse(line.slice(MARK.length + 1)) as [number, Record<string, string>];
        samples.push({ frame, values });
      } else if (line.startsWith(`${MARK}_SIGNAL `)) {
        const [frame, signal, args] = JSON.parse(line.slice(MARK.length + 8)) as [number, string, string[]];
        signals.push({ frame, signal, args });
      } else if (line.startsWith(`${MARK}_PERF `)) {
        timings = { from: options.perfFrom ?? 0, ...(JSON.parse(line.slice(MARK.length + 6)) as Omit<PlayTimings, "from">) };
      } else if (line.startsWith(`${MARK}_CAPTURE `)) {
        captured.add(Number(line.slice(MARK.length + 9)));
      } else if (line.startsWith(`${MARK}_ENV `)) {
        machine = JSON.parse(line.slice(MARK.length + 5)) as typeof machine;
      } else if (line.startsWith(`${MARK}_SNAP `)) {
        snapshots.push(JSON.parse(line.slice(MARK.length + 6)) as LeakSnapshot);
      } else if (options.verbose && VERBOSE_NOISE.some((re) => re.test(line))) {
        // --verbose engine lines (loading, exit lists) are not the game's output.
      } else if (line.startsWith(`${MARK}_UNTIL `)) {
        untilFrame = Number(line.slice(MARK.length + 7));
      } else if (line.startsWith(`${MARK}_STEP `)) {
        const [frame, verb, target] = JSON.parse(line.slice(MARK.length + 6)) as [number, string, string];
        recorded.push(`${frame} ${verb} ${timelineTarget(target)}`);
      } else if (line.startsWith(`${MARK}_SCENE `)) {
        const [frame, name] = JSON.parse(line.slice(MARK.length + 7)) as [number, string];
        scenes.push({ frame, scene: name });
      } else if (line.startsWith(`${MARK}_QUIT `)) {
        quitFrame = Number(line.slice(MARK.length + 6));
      } else if (line.startsWith(`${MARK}_NOCLICK `)) {
        const [frame, target] = JSON.parse(line.slice(MARK.length + 9)) as [number, string];
        warnings.push(`frame ${frame}: nothing to click at ${target} (no such Control, or it is hidden)`);
      } else if (!line.startsWith(`${MARK}_DONE`) && !line.startsWith(`${MARK}_PROGRESS `)) rest.push(line);
    }
    for (const m of result.stderr.matchAll(new RegExp(`${MARK}_NOSIGNAL (\\S+)`, "g"))) warnings.push(`${m[1]} is not a signal of a node in the scene, so it was not recorded`);
    const diagnostics = parseGodotLog(options.verbose ? runErr : result.stderr, "play")
      .filter((d) => (d.file !== `res://${PLAY_DIR}/${name}` || d.severity === "error") && !((captures.length || options.display) && /V-Sync|ALSA|audio/i.test(d.message)))
      // What Godot reports as leaked when it exits, after the last frame, is not an error of the run (as in godot_check).
      .map((d) => (EXIT_LEAK.test(d.message) ? { ...d, severity: "warning" as const, message: `at exit: ${d.message}` } : d));
    const loadFailed = result.stderr.includes(`${MARK}_FAILED`);
    if (diagnostics.some((d) => d.message.endsWith("(Warning treated as error.)") && !d.file) && !isAtLeast((await versionOf(bin)) ?? "5.0", 4))
      warnings.push("this project sets GDScript warnings to Error, and before Godot 4.4 a script that Godotwright runs cannot switch them off: run with Godot 4.4 or newer, or set those warnings (debug/gdscript/warnings/*) to Warn for the run");
    if (loadFailed) diagnostics.push({ severity: "error", message: `could not load ${scene}`, source: "play" });
    return {
      scene,
      frames,
      fps,
      steps,
      watch,
      samples,
      diagnostics,
      output: runOutput(rest.join("\n")),
      warnings,
      finished: result.stdout.includes(`${MARK}_DONE`) && !result.timedOut,
      ...(signals.length || options.signals?.length ? { signals } : {}),
      ...(options.until ? { until: { condition: options.until, ...(untilFrame !== undefined ? { frame: untilFrame } : {}) } } : {}),
      ...(timings ? { timings } : {}),
      ...(captures.length ? { captures: captures.filter((c) => captured.has(c.frame) && existsSync(c.out)).map((c) => ({ frame: c.frame, file: c.out })) } : {}),
      ...(machine.godot ? { godot: machine.godot } : {}),
      ...(machine.adapter ? { adapter: machine.adapter } : {}),
      ...(options.cycles ? { snapshots } : {}),
      ...(options.verbose ? { atExit: parseExitLeaks(`${result.stdout}\n${result.stderr}`) } : {}),
      ...(options.monkey || options.driver ? { recorded: recorded.join("; ") } : {}),
      ...(options.probe ? { probe } : {}),
      ...(options.driver ? { data } : {}),
      ...(options.trace ? { ...traceOf(runErr, diagnostics), scenes, ...(quitFrame !== undefined ? { quitFrame } : {}) } : {}),
      exit: { code: result.code, ...(result.signal ? { signal: result.signal } : {}), timedOut: result.timedOut },
    };
  } finally {
    rmSync(file, { force: true });
    if (options.runName) rmSync(`${file}.uid`, { force: true });
    if (userData) rmSync(userData, { recursive: true, force: true });
  }
}

/**
 * What the frame marks of a traced run say: stderr is cut at each mark, so the errors between two marks are those of
 * one frame. Only errors the run reports (`kept`) count, each at the first frame it came on.
 */
function traceOf(stderr: string, kept: Diagnostic[]): { errorFrames: ErrorFrame[]; lastFrame?: number } {
  const id = (d: Diagnostic): string => `${d.file ?? ""}|${d.line ?? ""}|${d.message.replace(/^at exit: /, "")}`;
  const wanted = new Set(kept.filter((d) => d.severity === "error").map(id));
  const errorFrames: ErrorFrame[] = [];
  const seen = new Set<string>();
  let lastFrame: number | undefined;
  const parts = stderr.split(new RegExp(`^${MARK}_F (\\d+)\\r?$`, "m"));
  // parts: the text before the first mark, then a frame number and the text after its mark, in turns. The text before
  // the first mark is the scene loading (its _ready), which counts as frame 0 but does not start a frame.
  for (let i = -1; i + 1 < parts.length; i += 2) {
    const frame = i < 0 ? 0 : Number(parts[i]);
    if (i >= 0) lastFrame = frame;
    for (const d of parseGodotLog(parts[i + 1]!, "play")) {
      if (d.severity !== "error" || !wanted.has(id(d)) || seen.has(id(d))) continue;
      seen.add(id(d));
      errorFrames.push({ frame, ...(d.file ? { file: d.file } : {}), ...(d.line ? { line: d.line } : {}), message: d.message });
    }
  }
  return { errorFrames, ...(lastFrame !== undefined ? { lastFrame } : {}) };
}

/** Lines --verbose adds to stdout that say nothing about the game. */
const VERBOSE_NOISE = [
  /^Loading resource: /,
  /^Completed load for: /,
  /^Orphan StringName: /,
  /^StringName: \d+ unclaimed string names/,
  /^Leaked instance: /,
  /^Hint: Leaked instances /,
  /^Resource still in use: /,
  /^(TextServer|XR|SDL|WorkerThreadPool|SceneTreeFTI|CORE API HASH|EDITOR API HASH|Loaded system CA|Using ".*" pen tablet|Shader '|Vulkan|OpenGL)/,
  /RID allocations of type .* were leaked at exit/,
];

/** Numbers in a value as Godot prints it: "Vector3(1, 2.5, -3)" gives [1, 2.5, -3], "true" gives []. */
function numbers(value: string): number[] {
  return [...value.matchAll(/-?\d+(?:\.\d+)?(?:e[-+]?\d+)?/gi)].map((m) => Number(m[0]));
}

/** One line per watched value instead of a table: start, end, range, the first frame it changed and how often it did. */
export function summarizePlay(r: PlayReport): string[] {
  const out: string[] = [];
  for (const w of r.watch) {
    const series = r.samples.filter((s) => s.values[w] !== undefined).map((s) => ({ frame: s.frame, value: s.values[w]! }));
    if (!series.length) {
      out.push(`${w}: not sampled`);
      continue;
    }
    const first = series[0]!;
    const last = series.at(-1)!;
    let changes = 0;
    let firstChange: number | undefined;
    for (let i = 1; i < series.length; i++) {
      if (series[i]!.value !== series[i - 1]!.value) {
        changes++;
        firstChange ??= series[i]!.frame;
      }
    }
    const parts = [`start ${first.value}`, `end ${last.value}`];
    const scalar = series.every((p) => numbers(p.value).length === 1 && /^-?[\d.e+-]+$/i.test(p.value.trim()));
    if (scalar) {
      const values = series.map((p) => Number(p.value));
      const min = Math.min(...values);
      const max = Math.max(...values);
      parts.push(`min ${min} (frame ${series[values.indexOf(min)]!.frame})`, `max ${max} (frame ${series[values.indexOf(max)]!.frame})`);
    }
    parts.push(firstChange === undefined ? "never changed" : `first change at frame ${firstChange}, ${changes} change${changes === 1 ? "" : "s"} in ${series.length} samples`);
    out.push(`${w}: ${parts.join(", ")}`);
  }
  return out;
}

/** The samples as a table (one row per sampled frame, one column per watched value), then errors and prints. */
export function formatPlay(r: PlayReport, options: { summary?: boolean } = {}): string {
  // A click is one step for the reader: its release on the next frame is not listed.
  const input = r.steps
    .filter((s) => s.down || !s.input.startsWith(CLICK))
    .map((s) => (s.input.startsWith(CLICK) ? `${s.frame} click ${timelineTarget(s.input.slice(CLICK.length))}` : `${s.frame} ${s.down ? "press" : "release"} ${timelineTarget(s.input)}`))
    .join(", ");
  const stopped = r.until?.frame !== undefined ? `; stopped at frame ${r.until.frame}: ${r.until.condition}` : r.until ? `; ${r.until.condition} never held in ${r.frames} frames` : "";
  const out = [`play ${r.scene}: ${r.frames} physics frames at ${r.fps}/s${input ? `; input: ${input}` : ""}${stopped}${r.finished ? "" : "; the run did NOT reach the last frame"}`];
  for (const w of r.warnings) out.push(`warning: ${w}`);
  if (r.signals?.length) {
    out.push("signals:");
    for (const s of r.signals.slice(0, 60)) out.push(`  frame ${s.frame} ${s.signal}(${s.args.join(", ")})`);
    if (r.signals.length > 60) out.push(`  +${r.signals.length - 60} more`);
  } else if (r.signals) out.push("signals: none fired");
  if (options.summary && r.watch.length && r.samples.length) out.push(...summarizePlay(r));
  else if (r.watch.length && r.samples.length) {
    const cols = ["frame", ...r.watch];
    const rows = r.samples.map((s) => [String(s.frame), ...r.watch.map((w) => s.values[w] ?? "")]);
    const width = cols.map((c, i) => Math.min(40, Math.max(c.length, ...rows.map((row) => (row[i] ?? "").length))));
    const pad = (cells: string[]) => cells.map((c, i) => (i === 0 ? c.padStart(width[0] ?? 5) : c.padEnd(width[i] ?? 0))).join("  ").trimEnd();
    out.push(pad(cols), ...rows.map(pad));
  } else if (r.watch.length) out.push("no samples: the scene did not run (see the errors)");
  for (const d of r.diagnostics.slice(0, 20)) out.push(`${d.severity}: ${d.file ? `${d.file}${d.line ? `:${d.line}` : ""}  ` : ""}${d.message}`);
  if (r.output.trim()) out.push("printed:", r.output.trim());
  return `${out.join("\n")}\n`;
}
