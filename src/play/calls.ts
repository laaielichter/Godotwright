import { PlayError } from "./play.js";

/**
 * Calls into a running game, for the tools that make a scene do something by name (godot_saves, godot_netplay):
 * "SaveManager.save_game()" calls the method of an autoload or of a node in the scene, on a frame of the run.
 */
export interface GameCall {
  frame: number;
  /** An autoload, a node path in the scene ("Level/Door"), or "." for the scene root. */
  node: string;
  method: string;
  /** The arguments as GDScript literals. */
  args: string;
}

const CALL = /^(?:(\d+)\s+)?(?:([\w@/.%-]*[\w@%-])\.)?([A-Za-z_]\w*)\((.*)\)$/s;
/** Literals only: numbers, strings, true, false, null, and lists, dictionaries and vectors of them. */
const LITERAL = /^(?:\s|[-+.,:[\]{}()]|\d|[eE](?=[-+\d])|"(?:[^"\\\n]|\\.)*"|\b(?:true|false|null|Vector[234]i?|Color|NodePath|StringName)\b)*$/;

/** True for text that is a call and not an input timeline. */
export const isCall = (text: string): boolean => CALL.test(text.trim());

/** Reads "30 SaveManager.save_game(1)": the frame may be left out. */
export function parseCall(text: string, frame: number): GameCall {
  const m = CALL.exec(text.trim());
  if (!m) throw new PlayError(`cannot read the call "${text}": write it as <Autoload or Node/Path>.<method>(<values>), e.g. "SaveManager.save_game()"`);
  const args = m[4]!.trim();
  if (!LITERAL.test(args)) throw new PlayError(`the arguments of "${text}" must be plain values (numbers, "text", true, null, [..], {..}, Vector2(..))`);
  return { frame: m[1] ? Number(m[1]) : frame, node: m[2] ?? ".", method: m[3]!, args };
}

export const text = (s: string): string => JSON.stringify(s);

/** Finds an autoload, a path from the scene root, or a bare name that is in the scene once. */
export const FIND_FUNC = `func _find(path: String) -> Node:
	var scene: Node = current_scene if current_scene != null else _scene
	if path == ".":
		return scene
	var found: Node = scene.get_node_or_null(path) if scene != null else null
	if found == null:
		found = root.get_node_or_null(path)
	# A bare name may be anywhere in the scene, as long as it is there once.
	if found == null and scene != null and not path.contains("/"):
		var named: Array[Node] = scene.find_children(path, "", true, false)
		if named.size() == 1:
			found = named[0]
	return found`;

/** The same value: numbers may differ in the last digits a file or a packet keeps. */
export function sameValue(a: string, b: string | undefined): boolean {
  if (b === undefined) return false;
  if (a === b) return true;
  const number = /-?\d+(?:\.\d+)?(?:e[-+]?\d+)?/gi;
  if (a.replace(number, "#") !== b.replace(number, "#")) return false;
  const [x, y] = [a.match(number) ?? [], b.match(number) ?? []].map((l) => l.map(Number)) as [number[], number[]];
  return x.every((n, i) => Math.abs(n - y[i]!) <= Math.max(1e-4, Math.abs(n) * 1e-5));
}

/** Reads "GameState.coins" into its node and property path; undefined when it is not written that way. */
export function watchParts(text: string): { node: string; prop: string } | undefined {
  if (!/^[\w@/.%-]+\.[\w.]+$/.test(text)) return undefined;
  const dot = text.indexOf(".");
  return { node: text.slice(0, dot), prop: text.slice(dot + 1).replace(/\./g, ":") };
}

/**
 * The driver (PlayOptions.driver) that makes the calls and, on the frames in `snap`, prints the watched values. A
 * method or node that is not there is printed as `missing`.
 */
export function callDriver(calls: GameCall[], watch: string[], snap: { frame: number; name: string }[]): { vars: string; funcs: string } {
  const watched = watch.map((w) => {
    const { node, prop } = watchParts(w) ?? { node: ".", prop: w };
    return `[${text(w)}, ${text(node)}, ${text(prop)}]`;
  });
  return {
    vars: `var CALLS: Array = [${calls.map((c) => `[${c.frame}, ${text(c.node)}, ${text(c.method)}, [${c.args}]]`).join(", ")}]
var CALL_WATCH: Array = [${watched.join(", ")}]
var SNAPS: Array = [${snap.map((s) => `[${s.frame}, ${text(s.name)}]`).join(", ")}]
`,
    funcs: `${FIND_FUNC}


func _drive(frame: int) -> void:
	for call: Array in CALLS:
		if call[0] != frame:
			continue
		var target: Node = _find(call[1])
		if target == null or not target.has_method(call[2]):
			_data({"missing": "%s.%s()" % [call[1], call[2]], "node": target != null})
			continue
		var answer: Variant = await target.callv(call[2], call[3])
		_data({"called": call[2], "frame": frame, "answer": var_to_str(answer) if not answer is Object else "object"})
	for snap: Array in SNAPS:
		if snap[0] != frame:
			continue
		var values: Dictionary = {}
		for item: Array in CALL_WATCH:
			var node: Node = _find(item[1])
			var value: Variant = node.get_indexed(NodePath(item[2])) if node != null else null
			values[item[0]] = ("<no node>" if node == null else (var_to_str(value) if not value is Object else str(value)))
		_data({"snap": snap[1], "values": values})
`,
  };
}
