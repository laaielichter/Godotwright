import { IGNORE_WARNINGS } from "../check/script-warnings.js";
import { SIGNAL_RECORDER, SIGNAL_RECORDER_VARS } from "../play/recorder.js";

/** Where the session keeps its files in the project. */
const DIR = ".godot/godotwright";

/**
 * The SceneTree script a game session runs: it loads the scene, keeps the tree paused, and answers JSON lines on a
 * loopback TCP port. Time only moves when a `step` asks for it, so what the agent sees is the same every time.
 */
export const SESSION_MARK = "GODOTWRIGHT_SESSION";

export function sessionScript(): string {
  return `extends SceneTree
# Written by godotwright session; removed when the session stops.
# Godot compiles this script with the project's warning settings, and one set to error would stop the session.
${IGNORE_WARNINGS}

var _server := TCPServer.new()
var _peer: StreamPeerTCP
var _buffer := PackedByteArray()
var _token := ""
var _idle_limit := 600000
var _last_command := 0
var _scene: Node
var _frame := 0
# The step being run: frames left, its first frame, what to sample and when to stop.
var _step := {}
var _signal_log: Array = []
${SIGNAL_RECORDER_VARS}
var _recorded := {}
# A ui request in progress: the sizes to try, one per frame, so containers lay out before they are read.
var _ui := {}
# The ops this session shares with the live link (data/common/game_ops.gd, copied next to this script).
const GameOps := preload("res://${DIR}/game_ops.gd")
const LookPasses := preload("res://${DIR}/look.gd")
var _ops: GameOps


func _initialize() -> void:
	var port := 0
	var scene_path := ""
	for a: String in OS.get_cmdline_user_args():
		if a.begins_with("--gw-port="):
			port = int(a.get_slice("=", 1))
		elif a.begins_with("--gw-token="):
			_token = a.get_slice("=", 1)
		elif a.begins_with("--gw-scene="):
			scene_path = a.trim_prefix("--gw-scene=")
		elif a.begins_with("--gw-idle="):
			_idle_limit = int(a.get_slice("=", 1)) * 1000
	var packed := load(scene_path) as PackedScene
	if packed == null:
		printerr("${SESSION_MARK}_FAILED could not load ", scene_path)
		quit(1)
		return
	# Headless, the window is 64x64: give it the size the project asks for, so Controls lay out as players see them.
	root.size = Vector2i(int(ProjectSettings.get_setting("display/window/size/viewport_width", 1152)), int(ProjectSettings.get_setting("display/window/size/viewport_height", 648)))
	_scene = packed.instantiate()
	root.add_child(_scene)
	current_scene = _scene
	_ops = GameOps.new()
	_ops.scene = _scene
	_ops.tree = self
	paused = true
	if _server.listen(port, "127.0.0.1") != OK:
		printerr("${SESSION_MARK}_FAILED could not listen on port ", port)
		quit(1)
		return
	_last_command = Time.get_ticks_msec()
	process_frame.connect(_on_process_frame)
	print("${SESSION_MARK}_READY ", port)


## Input for a frame goes in at the end of the frame before (or when the step starts, for its first frame), as
## godot_play does: then the game's _physics_process sees it on that very frame, is_action_just_pressed() included.
func _apply(offset: int) -> void:
	for ev: Dictionary in _step.inputs.get(offset, []):
		_ops.input(ev)


func _on_process_frame() -> void:
	if not _step.is_empty():
		var offset: int = _frame - int(_step.start)
		var met := not (_step.until as Array).is_empty() and _ops.holds(_step.until)
		var last := offset >= int(_step.frames) - 1
		if offset % int(_step.every) == 0 or last or met:
			_step.samples.append([_frame, _ops.values(_step.watch)])
		_frame += 1
		if not (met or last):
			_apply(_frame - int(_step.start))
		if met or last:
			paused = true
			var reply := {"id": _step.id, "ok": true, "from": int(_step.start), "to": _frame - 1, "samples": _step.samples, "signals": _signal_log.duplicate()}
			if not (_step.until as Array).is_empty():
				reply["until_met"] = met
			_signal_log.clear()
			_step = {}
			_send(reply)
		return
	if not _ui.is_empty():
		_ui_tick()
		return
	_poll()
	if Time.get_ticks_msec() - _last_command > _idle_limit:
		print("${SESSION_MARK}_IDLE")
		quit()
		return
	# Waiting for a command: do not spin the CPU.
	OS.delay_msec(10)


func _poll() -> void:
	# Refresh the state first: a client that closed its end is only seen as closed after poll().
	if _peer != null:
		_peer.poll()
	if _peer == null or _peer.get_status() != StreamPeerTCP.STATUS_CONNECTED:
		_peer = null
		if not _server.is_connection_available():
			return
		_peer = _server.take_connection()
		_buffer = PackedByteArray()
		_peer.poll()
		if _peer.get_status() != StreamPeerTCP.STATUS_CONNECTED:
			return
	var count := _peer.get_available_bytes()
	if count > 0:
		_buffer.append_array(_peer.get_data(count)[1])
	while true:
		var newline := _buffer.find(10)
		if newline < 0:
			break
		var line := _buffer.slice(0, newline).get_string_from_utf8()
		_buffer = _buffer.slice(newline + 1)
		# _handle waits for frames on look and shot; a dynamic call starts it without the missing_await warning.
		_handle.call(line)


func _send(reply: Dictionary) -> void:
	if _peer != null and _peer.get_status() == StreamPeerTCP.STATUS_CONNECTED:
		_peer.put_data((JSON.stringify(reply) + "\\n").to_utf8_buffer())


func _handle(line: String) -> void:
	_last_command = Time.get_ticks_msec()
	var msg: Variant = JSON.parse_string(line)
	if not (msg is Dictionary) or msg.get("token", "") != _token:
		_send({"ok": false, "error": "bad request or token"})
		return
	var id: Variant = msg.get("id")
	var op: String = msg.get("op", "")
	match op:
		"status":
			_send({"id": id, "ok": true, "frame": _frame, "scene": _scene.scene_file_path, "nodes": int(Performance.get_monitor(Performance.OBJECT_NODE_COUNT)), "renderer": LookPasses.rendering_method(), "render": DisplayServer.get_name() != "headless"})
		"eval":
			var expr := Expression.new()
			if expr.parse(msg.get("expr", ""), ["scene", "tree"]) != OK:
				_send({"id": id, "ok": false, "error": expr.get_error_text()})
				return
			var value: Variant = expr.execute([_scene, self], _scene, false)
			if expr.has_execute_failed():
				_send({"id": id, "ok": false, "error": expr.get_error_text()})
				return
			_send({"id": id, "ok": true, "frame": _frame, "value": var_to_str(value)})
		"signals":
			for s: String in msg.get("signals", []):
				_record(s)
			_send({"id": id, "ok": true, "recording": _recorded.keys()})
		"step":
			var inputs := {}
			for ev: Dictionary in msg.get("inputs", []):
				var at: int = int(ev.frame)
				if not inputs.has(at):
					inputs[at] = []
				inputs[at].append(ev)
			_step = {"id": id, "start": _frame, "frames": maxi(1, int(msg.get("frames", 1))), "every": maxi(1, int(msg.get("every", 1))), "watch": _ops.split_all(msg.get("watch", [])), "until": msg.get("until", []), "inputs": inputs, "samples": []}
			_apply(0)
			paused = false
		"ui":
			var sizes: Array = msg.get("sizes", [])
			if sizes.is_empty():
				sizes = ["%dx%d" % [root.size.x, root.size.y]]
			_ui = {"id": id, "sizes": sizes, "index": 0, "wait": 1, "original": root.size, "results": []}
			_ui_resize()
		"look":
			_look(id, msg)
		"shot":
			_shot(id, str(msg.get("out", "")))
		"stop":
			_send({"id": id, "ok": true, "frame": _frame})
			quit()
		_:
			var reply := _ops.run(op, msg)
			if reply.is_empty():
				_send({"id": id, "ok": false, "error": "unknown op " + op})
				return
			reply["id"] = id
			reply["frame"] = _frame
			_send(reply)


## The picture the window shows now (a session started with render), written as a PNG.
func _shot(id: Variant, out: String) -> void:
	if DisplayServer.get_name() == "headless":
		_send({"id": id, "ok": false, "error": "this session runs headless and draws nothing: start it with render: true"})
		return
	await RenderingServer.frame_post_draw
	var image := root.get_texture().get_image()
	var err := image.save_png(out)
	_send({"id": id, "ok": err == OK, "frame": _frame, "file": out, "width": image.get_width(), "height": image.get_height(), "error": error_string(err)})


## godot_look in the session: the passes of look.gd on the scene as it is now.
func _look(id: Variant, msg: Dictionary) -> void:
	if DisplayServer.get_name() == "headless":
		_send({"id": id, "ok": false, "error": "this session runs headless and draws nothing: start it with render: true"})
		return
	var report: Dictionary = await LookPasses.new().run(self, _scene, msg.get("options", {}))
	report["id"] = id
	report["frame"] = _frame
	_send(report)


func _record(s: String) -> void:
	var dot := s.rfind(".")
	var node := _ops.node("." if dot < 0 else s.substr(0, dot))
	var sig := s if dot < 0 else s.substr(dot + 1)
	if node == null or not node.has_signal(sig) or _recorded.has(s):
		return
	_hear(node, sig, s)
	_recorded[s] = true


func _on_signal(title: String, texts: Array) -> void:
	_signal_log.append([_frame, title, texts])


${SIGNAL_RECORDER}


func _ui_resize() -> void:
	var size_text: String = _ui.sizes[_ui.index]
	var parts := size_text.split("x")
	root.size = Vector2i(int(parts[0]), int(parts[1]))
	_ui.wait = 2


## One size per pass: wait two frames for containers to sort, then read every visible Control.
func _ui_tick() -> void:
	_ui.wait -= 1
	if _ui.wait > 0:
		return
	_ui.results.append(_ui_read(_ui.sizes[_ui.index]))
	_ui.index += 1
	if _ui.index < (_ui.sizes as Array).size():
		_ui_resize()
		return
	root.size = _ui.original
	var reply := {"id": _ui.id, "ok": true, "frame": _frame, "sizes": _ui.results}
	_ui = {}
	_send(reply)


func _ui_read(size_text: String) -> Dictionary:
	var view := Rect2(Vector2.ZERO, Vector2(root.size))
	var controls: Array = []
	var issues: Array = []
	var targets: Array = []
	for c: Node in root.find_children("*", "Control", true, false):
		var ctl := c as Control
		if not ctl.is_visible_in_tree() or ctl.get_global_rect().size == Vector2.ZERO:
			continue
		var r := ctl.get_global_rect()
		var label := str(_scene.get_path_to(ctl)) if _scene.is_ancestor_of(ctl) else str(ctl.get_path())
		var text := ""
		if ctl is Label:
			text = (ctl as Label).text
		elif ctl is Button:
			text = (ctl as Button).text
		elif ctl is RichTextLabel:
			text = (ctl as RichTextLabel).get_parsed_text()
		if controls.size() < 60:
			controls.append("%s  %s%s  (%d,%d %dx%d)" % [label, ctl.get_class(), (' "%s"' % text.left(40)) if text != "" else "", r.position.x, r.position.y, r.size.x, r.size.y])
		if ctl is Label:
			var l := ctl as Label
			if l.get_visible_line_count() < l.get_line_count():
				issues.append("clipped: %s needs %d lines, shows %d" % [label, l.get_line_count(), l.get_visible_line_count()])
			elif l.autowrap_mode == TextServer.AUTOWRAP_OFF and not l.clip_text and l.text_overrun_behavior == TextServer.OVERRUN_NO_TRIMMING and l.get_minimum_size().x > r.size.x + 1.0:
				issues.append("text wider than its box: %s (%d px in %d px)" % [label, l.get_minimum_size().x, r.size.x])
		if not view.encloses(r.grow(-2.0)) and view.intersects(r):
			issues.append("partly off-screen: %s at (%d,%d %dx%d)" % [label, r.position.x, r.position.y, r.size.x, r.size.y])
		elif not view.intersects(r):
			issues.append("off-screen: %s at (%d,%d)" % [label, r.position.x, r.position.y])
		if ctl is BaseButton or ctl is LineEdit or ctl is Slider:
			if r.size.x < 24.0 or r.size.y < 24.0:
				issues.append("small target: %s is %dx%d px" % [label, r.size.x, r.size.y])
			targets.append([label, r, ctl])
	for i in targets.size():
		for j in range(i + 1, targets.size()):
			var a: Rect2 = targets[i][1]
			var b: Rect2 = targets[j][1]
			var ca: Control = targets[i][2]
			var cb: Control = targets[j][2]
			if ca.is_ancestor_of(cb) or cb.is_ancestor_of(ca) or not a.intersects(b):
				continue
			var overlap := a.intersection(b).get_area()
			if overlap > 0.2 * minf(a.get_area(), b.get_area()):
				issues.append("overlap: %s and %s share %d%% of the smaller one" % [targets[i][0], targets[j][0], int(100.0 * overlap / minf(a.get_area(), b.get_area()))])
	return {"size": size_text, "controls": controls, "count": controls.size(), "issues": issues}
`;
}
