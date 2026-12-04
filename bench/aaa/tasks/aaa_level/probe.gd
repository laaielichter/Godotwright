extends "res://.godot/bench/level_probe.gd"
## aaa_level: level 3 as text for the reachability check (src/playtest/graph.ts), the courier's real jump, the
## moving platforms; then, in a second run (--phase bot), a bot plays the path the grader found, move by move, with
## the game's own input actions.

const LEVEL := "res://scenes/levels/level_3.tscn"


func run() -> void:
	if phase == "bot":
		await _bot()
		return
	await measure_jump()
	var level := load_scene(LEVEL)
	if not check("level 3 loads", level != null):
		return
	await frames(3)
	check("level 3 has a courier", _player_in(level) != null)
	dump_grid(level)
	census(level, "level")
	await check_platforms(level)
	check("probe finished", true)


func _bot() -> void:
	var file := FileAccess.open(data_file, FileAccess.READ)
	if not check("path file", file != null):
		return
	var parsed: Variant = JSON.parse_string(file.get_as_text())
	if not check("path file is JSON", parsed is Dictionary):
		return
	var path: Dictionary = parsed
	var level := load_scene(LEVEL)
	await frames(3)
	var player := _player_in(level) as CharacterBody2D
	if not check("level 3 has a courier", player != null):
		return
	var origin := Vector2i(int(path.origin[0]), int(path.origin[1]))
	var start := Vector2i(int(path.start[0]), int(path.start[1]))
	await bot_play(player, start, path.steps, origin)
	check("probe finished", true)
