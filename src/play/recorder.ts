/** GDScript of a runner that records signals: `_hear(node, signal, title)` calls the runner's `_on_signal(title, texts)`. */
export const SIGNAL_RECORDER = `## Hears one signal. The parameters have defaults because a signal may be sent with more or fewer values than it declares,
## and a function that takes any number (...args) needs Godot 4.5.
class GwSignalRecorder:
	extends RefCounted

	const NONE := &"godotwright: no value"
	var heard: Callable
	var title: String

	func hear(a: Variant = NONE, b: Variant = NONE, c: Variant = NONE, d: Variant = NONE, e: Variant = NONE, f: Variant = NONE, g: Variant = NONE, h: Variant = NONE, i: Variant = NONE, j: Variant = NONE) -> void:
		var texts: Array = []
		for value: Variant in [a, b, c, d, e, f, g, h, i, j]:
			if value is StringName and value == NONE:
				break
			texts.append(var_to_str(value))
		heard.call(title, texts)


func _hear(node: Node, sig: String, title: String) -> void:
	var recorder := GwSignalRecorder.new()
	recorder.heard = _on_signal
	recorder.title = title
	_recorders.append(recorder)
	node.connect(sig, recorder.hear)`;

/** The variable it needs, for the top of the script: a connection does not keep the recorder alive. */
export const SIGNAL_RECORDER_VARS = "var _recorders: Array = []";
