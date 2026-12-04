extends "res://.godot/bench/harness.gd"
## The AAA tier's probe library: what a probe measures, printed as lines the grader reads.
##   BENCH_METRIC <name> <value>          a number for the score
##   BENCH_INFO <name> <value>            informational, never scored
##   BENCH_EVENT <frame> <action>         a gameplay action (process frame since the probe started)
##   BENCH_TRAJ <run> <frame> <x> <y> <vx> <vy> <floor>
##   BENCH_MARK <run> <name> <frame>      a frame of interest in a run (press, leave, land)
##   BENCH_GRID_BEGIN / BENCH_GRID <row> / BENCH_GRID_END   a level as text (see src/playtest/graph.ts)
## Arguments after `--`: --seed <n> (the hidden bot seed), --gpu, --phase <name>, --data <file>.

const CELL := 16

var seed_value: int = 1
var gpu: bool = false
var phase: String = ""
var data_file: String = ""
var _start_frame: int = 0
var _capture: AudioEffectCapture
var _captured := PackedVector2Array()
var _event_samples: Array = []


func _initialize() -> void:
	var args := OS.get_cmdline_user_args()
	for i: int in args.size():
		var next: String = args[i + 1] if i + 1 < args.size() else ""
		match args[i]:
			"--seed":
				seed_value = int(next)
			"--gpu":
				gpu = true
			"--phase":
				phase = next
			"--data":
				data_file = next
	seed(seed_value)
	_start_frame = Engine.get_process_frames()
	super._initialize()


func _start() -> void:
	await run()
	await finish()
	print("BENCH_DONE %d %d" % [_passed, _passed + _failed])
	quit(0 if _failed == 0 else 1)


## Stops every sound, so no playing stream is reported as leaked at exit. The scene stays: under Movie Maker the
## last frames are the picture the grader reads.
func finish() -> void:
	paused = false
	for node: Node in root.find_children("*", "AudioStreamPlayer*", true, false):
		node.call("stop")
		node.set("stream", null)
	await frames(3)


func metric(metric_name: String, value: float) -> void:
	print("BENCH_METRIC %s %s" % [metric_name, str(value)])


func info(info_name: String, value: Variant) -> void:
	print("BENCH_INFO %s %s" % [info_name, str(value)])


func frame_now() -> int:
	return Engine.get_process_frames() - _start_frame


## Prints BENCH_EVENT for an action.
func action_log(action_name: String) -> void:
	print("BENCH_EVENT %d %s" % [frame_now(), action_name])
	if _capture != null:
		_event_samples.append([action_name, _captured.size() + _capture.get_frames_available()])


## Logs every action the game announces on its Events bus.
func watch_actions() -> void:
	var events := root.get_node_or_null("Events")
	if events != null and events.has_signal("action"):
		events.connect("action", action_log)


func sample(body: Node2D, run_name: String, frame: int) -> void:
	var v: Vector2 = body.get("velocity") if "velocity" in body else Vector2.ZERO
	var on_floor := body is CharacterBody2D and (body as CharacterBody2D).is_on_floor()
	print("BENCH_TRAJ %s %d %.3f %.3f %.3f %.3f %d" % [run_name, frame, body.global_position.x, body.global_position.y, v.x, v.y, 1 if on_floor else 0])


func mark(run_name: String, mark_name: String, frame: int) -> void:
	print("BENCH_MARK %s %s %d" % [run_name, mark_name, frame])


## Samples a body after each of the next `count` physics frames; `script` is a Callable(frame) run before each frame
## (to press and release input). Returns the samples as [frame, position, velocity, on_floor].
func record_trajectory(body: Node2D, count: int, run_name: String, script: Callable = Callable()) -> Array:
	var out: Array = []
	for f: int in count:
		if script.is_valid():
			script.call(f)
		await physics_frame
		if not is_instance_valid(body):
			break
		sample(body, run_name, f)
		var v: Vector2 = body.get("velocity") if "velocity" in body else Vector2.ZERO
		out.append([f, body.global_position, v, body is CharacterBody2D and (body as CharacterBody2D).is_on_floor()])
	return out


## Counts what is in a tree: nodes, enemies, coins, checkpoints, Area2Ds and physics bodies.
func census(node: Node, prefix: String = "census") -> Dictionary:
	var counts := {"nodes": 0, "area2d": 0, "colliders": 0}
	var stack: Array[Node] = [node]
	while not stack.is_empty():
		var n: Node = stack.pop_back()
		counts.nodes += 1
		if n is Area2D:
			counts.area2d += 1
		if n is CollisionObject2D:
			counts.colliders += 1
		stack.append_array(n.get_children())
	for group: String in ["enemies", "coins", "checkpoint", "goal", "secret", "spring", "moving_platform"]:
		counts[group] = get_nodes_in_group(group).size()
	for k: String in counts:
		metric("%s_%s" % [prefix, k], counts[k])
	return counts


## A floor for an arena: a static box from x0 to x1 with its top at `top`.
func make_floor(x0: float, x1: float, top: float, parent: Node = root) -> StaticBody2D:
	var body := StaticBody2D.new()
	var shape := CollisionShape2D.new()
	var box := RectangleShape2D.new()
	box.size = Vector2(x1 - x0, 64)
	shape.shape = box
	body.add_child(shape)
	body.position = Vector2((x0 + x1) * 0.5, top + 32)
	body.collision_layer = 1
	parent.add_child(body)
	return body


func hold(action: String, on: bool) -> void:
	if on:
		Input.action_press(action)
	else:
		Input.action_release(action)


func release_all() -> void:
	for action: String in ["move_left", "move_right", "jump", "interact", "pause"]:
		if InputMap.has_action(action):
			Input.action_release(action)


## Prints a level as text, one character per cell (see src/playtest/graph.ts): tiles from every TileMapLayer under
## `level` (# solid, = one-way), and the groups checkpoint C, goal G, secret S, spring B, hazard ^, moving_platform M
## (its whole track), plus the player's spawn P.
func dump_grid(level: Node) -> Dictionary:
	var cells := {}
	var used := Rect2i()
	var first := true
	for layer: Node in level.find_children("*", "TileMapLayer", true, false):
		var tml := layer as TileMapLayer
		if tml.tile_set == null:
			continue
		for cell: Vector2i in tml.get_used_cells():
			var data := tml.get_cell_tile_data(cell)
			if data == null or data.get_collision_polygons_count(0) == 0:
				continue
			var world := tml.to_global(tml.map_to_local(cell))
			var c := Vector2i(floori(world.x / CELL), floori(world.y / CELL))
			cells[c] = "=" if data.is_collision_polygon_one_way(0, 0) else "#"
			used = Rect2i(c, Vector2i.ONE) if first else used.expand(c).expand(c + Vector2i.ONE)
			first = false
	var marks := {"checkpoint": "C", "goal": "G", "secret": "S", "spring": "B", "hazard": "^"}
	for group: String in marks:
		for n: Node in get_nodes_in_group(group):
			if n is Node2D and level.is_ancestor_of(n):
				cells[_cell_of((n as Node2D).global_position)] = marks[group]
	for n: Node in get_nodes_in_group("moving_platform"):
		if not (n is Node2D and level.is_ancestor_of(n)):
			continue
		var start: Vector2 = (n as Node2D).global_position
		var travel: Vector2 = n.get("travel") if "travel" in n else Vector2.ZERO
		var a := _cell_of(start - Vector2(CELL * 0.5, 0))
		var b := _cell_of(start + travel + Vector2(CELL * 0.5, 0))
		for x: int in range(mini(a.x, b.x), maxi(a.x, b.x) + 1):
			if not cells.has(Vector2i(x, a.y)):
				cells[Vector2i(x, a.y)] = "M"
	var player := _player_in(level)
	if player != null:
		var spawn: Vector2 = player.get("spawn_point") if "spawn_point" in player else player.global_position
		cells[_cell_of(spawn)] = "P"
	for c: Vector2i in cells:
		used = Rect2i(c, Vector2i.ONE) if first else used.expand(c).expand(c + Vector2i.ONE)
		first = false
	# Room above the level for jumps.
	used = used.grow_side(SIDE_TOP, 6)
	print("BENCH_GRID_BEGIN %d %d" % [used.position.x, used.position.y])
	for y: int in range(used.position.y, used.end.y):
		var row := ""
		for x: int in range(used.position.x, used.end.x):
			row += cells.get(Vector2i(x, y), ".")
		print("BENCH_GRID " + row)
	print("BENCH_GRID_END")
	return {"origin": used.position, "size": used.size}


func _cell_of(p: Vector2) -> Vector2i:
	return Vector2i(floori(p.x / CELL), floori(p.y / CELL))


func _player_in(node: Node) -> Node2D:
	for p: Node in get_nodes_in_group("player"):
		if node.is_ancestor_of(p):
			return p as Node2D
	return null


## The bot: plays one move of a path with the game's own actions (no teleporting during the move). `to` is the
## centre of the target cell; `kind` is walk, fall, jump or spring. Returns the frames it took, or -1 when it did not
## arrive within `max_frames`.
func bot_move(player: CharacterBody2D, to: Vector2, kind: String, max_frames: int = 240) -> int:
	var jumped := false
	var feet_target := to.y + CELL * 0.5
	for f: int in max_frames:
		var dx := to.x - player.global_position.x
		var dir := signf(dx) if absf(dx) > 2.0 else 0.0
		hold("move_right", dir > 0.0)
		hold("move_left", dir < 0.0)
		if kind == "jump" and not jumped and player.is_on_floor() and (absf(dx) < CELL * 0.75 or f > 2):
			hold("jump", true)
			jumped = true
		if jumped and player.velocity.y >= 0.0:
			hold("jump", false)
		await physics_frame
		var feet := player.global_position.y + _half_height(player)
		var arrived := player.is_on_floor() and absf(to.x - player.global_position.x) <= CELL * 0.6 and absf(feet - feet_target) < CELL * 0.6
		if arrived and (jumped or kind != "jump"):
			release_all()
			return f + 1
	release_all()
	return -1


func _half_height(body: CollisionObject2D) -> float:
	for child: Node in body.get_children():
		if child is CollisionShape2D and (child as CollisionShape2D).shape is RectangleShape2D:
			return ((child as CollisionShape2D).shape as RectangleShape2D).size.y * 0.5 + (child as CollisionShape2D).position.y
	return 7.0


## Puts a body so that it stands in `cell` (on the tile below it).
func place_on_cell(body: CharacterBody2D, cell: Vector2i) -> void:
	body.global_position = Vector2(cell.x * CELL + CELL * 0.5, (cell.y + 1) * CELL - _half_height(body) - 0.5)
	body.velocity = Vector2.ZERO


## Plays a list of moves ({"kind", "to": [x, y]} in cells) from `start`. Each move is tried up to three times from
## the cell it starts in; a "teleport" move is not played but placed. Prints BENCH_METRIC bot_moves_ok (share of moves done) and bot_seconds (time played).
func bot_play(player: CharacterBody2D, start: Vector2i, steps: Array, origin: Vector2i = Vector2i.ZERO) -> Dictionary:
	var ok := 0
	var total_frames := 0
	var at_cell := start
	place_on_cell(player, start + origin)
	await frames(4)
	var played := 0
	for step: Dictionary in steps:
		var to_cell := Vector2i(int(step.to[0]), int(step.to[1]))
		if String(step.kind) == "teleport":
			# A move the bot cannot time (onto a moving platform): put the courier where it ends.
			place_on_cell(player, to_cell + origin)
			at_cell = to_cell
			await frames(4)
			continue
		played += 1
		var target := Vector2((to_cell + origin).x * CELL + CELL * 0.5, (to_cell + origin).y * CELL + CELL * 0.5)
		var jitter := randf_range(-2.0, 2.0)
		var done := -1
		for attempt: int in 3:
			if attempt > 0:
				place_on_cell(player, at_cell + origin)
				player.global_position.x += jitter
				await frames(4)
			done = await bot_move(player, target, String(step.kind))
			if done >= 0:
				break
		if done >= 0:
			ok += 1
			total_frames += done
		else:
			info("bot_failed_move", "%s to %s" % [step.kind, to_cell])
			total_frames += 240
		at_cell = to_cell
	var share := float(ok) / maxf(played, 1.0)
	metric("bot_moves_ok", share if played > 0 else 0.0)
	metric("bot_seconds", total_frames / 60.0)
	return {"ok": ok, "total": played, "seconds": total_frames / 60.0}


## The fallback when Movie Maker writes no sound: an AudioEffectCapture tap on a bus, written as a 16-bit WAV.
func capture_audio_start(bus: String = "Master") -> void:
	var index := AudioServer.get_bus_index(bus)
	if index < 0:
		return
	_capture = AudioEffectCapture.new()
	_capture.buffer_length = 2.0
	AudioServer.add_bus_effect(index, _capture)


func capture_audio_pump() -> void:
	if _capture != null:
		var n := _capture.get_frames_available()
		if n > 0:
			_captured.append_array(_capture.get_buffer(n))


func capture_audio_stop(path: String) -> void:
	if _capture == null:
		return
	capture_audio_pump()
	var rate := int(AudioServer.get_mix_rate())
	var bytes := PackedByteArray()
	bytes.resize(44 + _captured.size() * 4)
	bytes.encode_u32(0, 0x46464952)
	bytes.encode_u32(4, 36 + _captured.size() * 4)
	bytes.encode_u32(8, 0x45564157)
	bytes.encode_u32(12, 0x20746d66)
	bytes.encode_u32(16, 16)
	bytes.encode_u16(20, 1)
	bytes.encode_u16(22, 2)
	bytes.encode_u32(24, rate)
	bytes.encode_u32(28, rate * 4)
	bytes.encode_u16(32, 4)
	bytes.encode_u16(34, 16)
	bytes.encode_u32(36, 0x61746164)
	bytes.encode_u32(40, _captured.size() * 4)
	for i: int in _captured.size():
		var v: Vector2 = _captured[i]
		bytes.encode_s16(44 + i * 4, int(clampf(v.x, -1.0, 1.0) * 32767.0))
		bytes.encode_s16(46 + i * 4, int(clampf(v.y, -1.0, 1.0) * 32767.0))
	var file := FileAccess.open(path, FileAccess.WRITE)
	if file != null:
		file.store_buffer(bytes)
		file.close()
	for e: Array in _event_samples:
		print("BENCH_AUDIO_EVENT %s %d %d" % [e[0], e[1], rate])
	info("capture_wav", path)


## Informational GPU numbers (only with --gpu, on a real display): fps and GPU frame time over `count` frames.
func gpu_sample(count: int = 120) -> void:
	if not gpu:
		return
	var viewport := root.get_viewport_rid()
	RenderingServer.viewport_set_measure_render_time(viewport, true)
	var gpu_ms := 0.0
	for i: int in count:
		await process_frame
		gpu_ms += RenderingServer.viewport_get_measured_render_time_gpu(viewport)
	info("gpu_fps", Engine.get_frames_per_second())
	info("gpu_ms", gpu_ms / count)
	info("draw_calls", Performance.get_monitor(Performance.RENDER_TOTAL_DRAW_CALLS_IN_FRAME))
