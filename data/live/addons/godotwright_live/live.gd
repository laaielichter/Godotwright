extends Node
## Godotwright Live: a small server inside the running game, so Godotwright can see and tune it (godot_live,
## godot_tune target live, godot_look target live).
##
## It listens on 127.0.0.1 only, on a free port, and writes the port and a random token to
## res://.godot/godotwright/live/<pid>.json (user://godotwright_live/<pid>.json when res:// cannot be written), readable by
## this user only; the file goes when the game quits. A request is one line of JSON, {id, token, op, args}; the answer is
## one line, {id, ok, result} or {id, ok, error}. A request without the right token gets no answer. At most 4 clients;
## `call` runs only the methods listed in the project setting godotwright/live/callable, and there is no eval.

const GameOps := preload("res://addons/godotwright_live/game_ops.gd")
const LookPasses := preload("res://addons/godotwright_live/look.gd")

const PROTOCOL := "1"
const DIR := "res://.godot/godotwright/live"
const USER_DIR := "user://godotwright_live"
const FALLBACK_PORT := 6530
const PORT_TRIES := 20
const MAX_MESSAGE_BYTES := 1048576
const MAX_CLIENTS := 4
const CLIENT_IDLE_MSEC := 60000
const RING := 1200
const FREEZE_MSEC := 20000
const NEWLINE := 10


class Client:
	var peer: StreamPeerTCP
	var buffer := PackedByteArray()
	var last_seen := 0


var _server := TCPServer.new()
var _crypto := Crypto.new()
var _clients: Array[Client] = []
var _token := ""
var _port := 0
var _file := ""
var _ops: GameOps
var _started := 0
var _frame := 0
# The last RING frames: frame time, process, physics, draw calls, GPU and CPU render time (ms), and the frame number.
var _ring := {"frame_ms": PackedFloat32Array(), "process_ms": PackedFloat32Array(), "physics_ms": PackedFloat32Array(), "draw_calls": PackedFloat32Array(), "gpu_ms": PackedFloat32Array(), "render_cpu_ms": PackedFloat32Array(), "frame": PackedInt32Array()}
var _ring_at := 0
var _ring_count := 0
var _freeze_until := 0
var _paused_before := false
# Input waiting for its frame: frame -> events.
var _pending := {}


func _ready() -> void:
	process_mode = Node.PROCESS_MODE_ALWAYS
	_started = Time.get_ticks_msec()
	for key: String in _ring.keys():
		_ring[key].resize(RING)
	_token = _crypto.generate_random_bytes(16).hex_encode()
	if _server.listen(0, "127.0.0.1") == OK:
		_port = _server.get_local_port()
	else:
		for offset: int in PORT_TRIES:
			if _server.listen(FALLBACK_PORT + offset, "127.0.0.1") == OK:
				_port = FALLBACK_PORT + offset
				break
	if _port == 0:
		push_warning("Godotwright Live: no free port; the live link is off.")
		set_process(false)
		return
	if not _write_port_file():
		push_warning("Godotwright Live: could not write the port file; the live link is off.")
		_server.stop()
		_port = 0
		set_process(false)
		return
	_ops = GameOps.new()
	_ops.tree = get_tree()
	_ops.limit_calls = true
	_ops.callable = Array(ProjectSettings.get_setting("godotwright/live/callable", PackedStringArray()))
	RenderingServer.viewport_set_measure_render_time(get_viewport().get_viewport_rid(), true)
	print("Godotwright Live: listening on 127.0.0.1:%d (%s)" % [_port, _file])


func _exit_tree() -> void:
	_close()


func _notification(what: int) -> void:
	if what == NOTIFICATION_WM_CLOSE_REQUEST or what == NOTIFICATION_PREDELETE:
		_close()


func _close() -> void:
	for client: Client in _clients:
		client.peer.disconnect_from_host()
	_clients.clear()
	if _port != 0:
		_server.stop()
		_port = 0
	if _file != "":
		DirAccess.remove_absolute(_file)
		_file = ""


func _write_port_file() -> bool:
	var version: Dictionary = Engine.get_version_info()
	var info := {
		"port": _port,
		"token": _token,
		"pid": OS.get_process_id(),
		"scene": get_tree().current_scene.scene_file_path if get_tree().current_scene != null else "",
		"godot_version": str(version.get("string", "")),
		"renderer": RenderingServer.get_current_rendering_method(),
		"adapter": RenderingServer.get_video_adapter_name(),
		"started": Time.get_datetime_string_from_system(true),
		"protocol": PROTOCOL,
	}
	for dir: String in [DIR, USER_DIR]:
		var folder := ProjectSettings.globalize_path(dir)
		if DirAccess.make_dir_recursive_absolute(folder) != OK:
			continue
		var path := folder.path_join("%d.json" % OS.get_process_id())
		var file := FileAccess.open(path, FileAccess.WRITE)
		if file == null:
			continue
		file.store_string(JSON.stringify(info) + "\n")
		file.close()
		# The token is a secret of this user: no access for others (does nothing on Windows).
		FileAccess.set_unix_permissions(path, 384)
		_file = path
		return true
	return false


func _process(delta: float) -> void:
	_frame += 1
	_record(delta)
	var due: Array = _pending.get(_frame, [])
	if not due.is_empty():
		_pending.erase(_frame)
		for ev: Dictionary in due:
			_ops.input(ev)
	if _freeze_until != 0 and Time.get_ticks_msec() > _freeze_until:
		_freeze_until = 0
		get_tree().paused = _paused_before
	while _server.is_connection_available():
		var peer := _server.take_connection()
		if peer == null:
			break
		if _clients.size() >= MAX_CLIENTS or peer.get_connected_host() != "127.0.0.1":
			peer.disconnect_from_host()
			continue
		peer.set_no_delay(true)
		var client := Client.new()
		client.peer = peer
		client.last_seen = Time.get_ticks_msec()
		_clients.append(client)
	var index := _clients.size() - 1
	while index >= 0:
		var client := _clients[index]
		if not _serve(client):
			client.peer.disconnect_from_host()
			_clients.remove_at(index)
		index -= 1


func _record(delta: float) -> void:
	var rid := get_viewport().get_viewport_rid()
	_ring["frame_ms"][_ring_at] = delta * 1000.0
	_ring["process_ms"][_ring_at] = Performance.get_monitor(Performance.TIME_PROCESS) * 1000.0
	_ring["physics_ms"][_ring_at] = Performance.get_monitor(Performance.TIME_PHYSICS_PROCESS) * 1000.0
	_ring["draw_calls"][_ring_at] = Performance.get_monitor(Performance.RENDER_TOTAL_DRAW_CALLS_IN_FRAME)
	_ring["gpu_ms"][_ring_at] = RenderingServer.viewport_get_measured_render_time_gpu(rid)
	_ring["render_cpu_ms"][_ring_at] = RenderingServer.viewport_get_measured_render_time_cpu(rid)
	_ring["frame"][_ring_at] = _frame
	_ring_at = (_ring_at + 1) % RING
	_ring_count = mini(_ring_count + 1, RING)


## The samples of the last `seconds` of frames (by frame time, so a slow start does not matter), oldest first.
func _samples(seconds: float) -> Dictionary:
	var n := 0
	var total := 0.0
	while n < _ring_count and total < seconds * 1000.0:
		n += 1
		total += _ring["frame_ms"][(_ring_at - n + RING) % RING]
	var out := {}
	for key: String in _ring.keys():
		var series: Array = []
		for i in n:
			series.append(_ring[key][(_ring_at - n + i + RING) % RING])
		out[key] = series
	return out


func _serve(client: Client) -> bool:
	var peer := client.peer
	peer.poll()
	if peer.get_status() != StreamPeerTCP.STATUS_CONNECTED:
		return false
	var now := Time.get_ticks_msec()
	var available := peer.get_available_bytes()
	if available <= 0:
		return now - client.last_seen < CLIENT_IDLE_MSEC
	client.last_seen = now
	var room := MAX_MESSAGE_BYTES + 1 - client.buffer.size()
	var received: Array = peer.get_partial_data(mini(available, room))
	if int(received[0]) != OK:
		return false
	client.buffer.append_array(received[1])
	var end := client.buffer.find(NEWLINE)
	while end >= 0:
		var line := client.buffer.slice(0, end).get_string_from_utf8()
		client.buffer = client.buffer.slice(end + 1)
		if not _answer(client, line):
			return false
		end = client.buffer.find(NEWLINE)
	return client.buffer.size() <= MAX_MESSAGE_BYTES


func _answer(client: Client, line: String) -> bool:
	var json := JSON.new()
	if json.parse(line) != OK or typeof(json.data) != TYPE_DICTIONARY:
		return false
	var request: Dictionary = json.data
	var token: Variant = request.get("token")
	if typeof(token) != TYPE_STRING or not _crypto.constant_time_compare(_token.to_utf8_buffer(), str(token).to_utf8_buffer()):
		return false
	var op: Variant = request.get("op")
	var args: Variant = request.get("args", {})
	if typeof(op) != TYPE_STRING or typeof(args) != TYPE_DICTIONARY:
		return _send(client, {"id": request.get("id"), "ok": false, "error": "a request is {id, token, op, args: {}}"})
	# Ops that wait for frames answer later; a dynamic call starts one without the missing_await warning.
	_run.call(client, request.get("id"), str(op), args)
	return true


func _send(client: Client, reply: Dictionary) -> bool:
	var bytes := (JSON.stringify(reply) + "\n").to_utf8_buffer()
	if bytes.size() > MAX_MESSAGE_BYTES:
		bytes = (JSON.stringify({"id": reply.get("id"), "ok": false, "error": "the answer is larger than 1 MiB; ask for less"}) + "\n").to_utf8_buffer()
	if client.peer.get_status() != StreamPeerTCP.STATUS_CONNECTED:
		return false
	return client.peer.put_data(bytes) == OK


## Runs one op and sends its answer; ops that wait for frames answer when they are done.
func _run(client: Client, id: Variant, op: String, args: Dictionary) -> void:
	var scene := get_tree().current_scene
	_ops.scene = scene if scene != null else get_tree().root
	var result: Dictionary
	match op:
		"status":
			var size := get_viewport().get_visible_rect().size
			result = {"ok": true, "scene": scene.scene_file_path if scene != null else "", "godot": str(Engine.get_version_info().get("string", "")), "renderer": RenderingServer.get_current_rendering_method(), "adapter": RenderingServer.get_video_adapter_name(), "fps": Engine.get_frames_per_second(), "frame": _frame, "uptime_s": (Time.get_ticks_msec() - _started) / 1000.0, "paused": get_tree().paused, "frozen": _freeze_until != 0, "window": [int(size.x), int(size.y)], "pid": OS.get_process_id(), "protocol": PROTOCOL}
		"perf":
			var seconds := clampf(float(args.get("seconds", 5.0)), 0.1, 20.0)
			if bool(args.get("wait", false)):
				await get_tree().create_timer(seconds, true, false, true).timeout
			result = {"ok": true, "samples": _samples(seconds), "monitors": _ops.monitors(), "frame": _frame}
		"screenshot":
			await RenderingServer.frame_post_draw
			var image := get_viewport().get_texture().get_image()
			var scale := clampf(float(args.get("scale", 1.0)), 0.1, 1.0)
			if scale < 1.0:
				image.resize(maxi(1, int(image.get_width() * scale)), maxi(1, int(image.get_height() * scale)), Image.INTERPOLATE_BILINEAR)
			var out := str(args.get("out", ""))
			if out == "":
				var shots := ProjectSettings.globalize_path(DIR.path_join("shots"))
				DirAccess.make_dir_recursive_absolute(shots)
				out = shots.path_join("%d.png" % Time.get_ticks_msec())
			var err := image.save_png(out)
			result = {"ok": err == OK, "file": out, "width": image.get_width(), "height": image.get_height(), "frame": _frame}
			if err != OK:
				result["error"] = "could not write %s: %s" % [out, error_string(err)]
		"input":
			var count := 0
			for ev: Variant in args.get("events", []):
				if typeof(ev) != TYPE_DICTIONARY:
					continue
				var at := _frame + 1 + maxi(0, int((ev as Dictionary).get("frame", 0)))
				if not _pending.has(at):
					_pending[at] = []
				_pending[at].append(ev)
				count += 1
			var last := 0
			for at: int in _pending.keys():
				last = maxi(last, at)
			if bool(args.get("wait", true)) and last > _frame:
				while _frame < last:
					await get_tree().process_frame
			result = {"ok": true, "events": count, "frame": _frame}
		"freeze":
			var on := bool(args.get("on", true))
			if on and _freeze_until == 0:
				_paused_before = get_tree().paused
				get_tree().paused = true
				_freeze_until = Time.get_ticks_msec() + FREEZE_MSEC
			elif not on and _freeze_until != 0:
				_freeze_until = 0
				get_tree().paused = _paused_before
			result = {"ok": true, "frozen": _freeze_until != 0, "frame": _frame}
		"look":
			result = await LookPasses.new().run(get_tree(), _ops.scene, args.get("options", {}))
		_:
			result = _ops.run(op, args)
			if result.is_empty():
				result = {"ok": false, "error": "unknown op " + op}
			else:
				result["frame"] = _frame
	var ok := bool(result.get("ok", true))
	var reply := {"id": id, "ok": ok}
	if ok:
		reply["result"] = result
	else:
		reply["error"] = str(result.get("error", "the game refused " + op))
	_send(client, reply)
