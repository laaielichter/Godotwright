extends "res://.godot/bench/aaa.gd"
## aaa_audio: plays the game's own objects in an arena under Movie Maker and logs every action the Events bus
## announces. The grader reads the movie's WAV: an onset near every action, loudness, true peak, clipping, and how far
## the music dips while the clerk speaks (src/sound/loudness.ts).

const PLAYER := "res://scenes/player/player.tscn"


func run() -> void:
	watch_actions()
	capture_audio_start()
	make_floor(-400, 2400, 0)
	var player := _add(PLAYER, Vector2(0, -8)) as CharacterBody2D
	if not check("player scene loads", player != null):
		return
	var coin: Node2D = _add("res://scenes/entities/coin.tscn", Vector2(240, -8))
	var flag: Node2D = _add("res://scenes/entities/checkpoint.tscn", Vector2(480, -8))
	var walker: Node2D = _add("res://scenes/enemies/walker.tscn", Vector2(900, -7))
	var spikes: Node2D = _add("res://scenes/entities/spikes.tscn", Vector2(1300, -8))
	var goal: Node2D = _add("res://scenes/entities/goal.tscn", Vector2(2000, -8))
	var clerk: Node2D = _add("res://scenes/hub/npc.tscn", Vector2(-300, -12))
	var pause_menu := _add("res://scenes/ui/pause_menu.tscn", Vector2.ZERO)
	check("every scene loads", coin != null and flag != null and walker != null and spikes != null and goal != null and clerk != null and pause_menu != null)
	await _wait(30)
	await press_action("jump", 8)
	await _wait(62)
	_teleport(player, coin.global_position)
	await _wait(50)
	_teleport(player, flag.global_position)
	await _wait(50)
	if is_instance_valid(walker):
		_teleport(player, walker.global_position + Vector2(0, -26))
		player.velocity = Vector2(0, 150)
	await _wait(70)
	_teleport(player, spikes.global_position + Vector2(0, -2))
	await _wait(70)
	_action_event("pause")
	await _wait(40)
	_action_event("pause")
	await _wait(90)
	clerk.call("talk")
	await _wait(80)
	_teleport(player, goal.global_position)
	await _wait(60)
	capture_audio_pump()
	capture_audio_stop("res://.godot/bench/capture.wav")
	check("probe finished", true)


func _add(path: String, at: Vector2) -> Node:
	if not ResourceLoader.exists(path):
		return null
	var node := (load(path) as PackedScene).instantiate()
	root.add_child(node)
	if node is Node2D:
		(node as Node2D).global_position = at
	return node


func _teleport(player: CharacterBody2D, to: Vector2) -> void:
	player.global_position = to
	player.velocity = Vector2.ZERO


func _action_event(action: String) -> void:
	var event := InputEventAction.new()
	event.action = action
	event.pressed = true
	Input.parse_input_event(event)
	await process_frame
	var up := InputEventAction.new()
	up.action = action
	up.pressed = false
	Input.parse_input_event(up)


## Waits `count` frames and keeps the capture tap drained (the fallback when Movie Maker writes no sound).
func _wait(count: int) -> void:
	for i: int in count:
		await process_frame
		capture_audio_pump()
