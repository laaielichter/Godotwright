extends "res://.godot/bench/level_probe.gd"
## aaa_softlock: level 2 as text for the reachability check (traps: places from which the goal cannot be reached),
## the courier's real jump and spring, and an escape test: the courier is put in the pit next to each spring and a
## bot tries to get out with the game's own input actions for 600 frames.

const LEVEL := "res://scenes/levels/level_2.tscn"
const ESCAPE_FRAMES := 600


func run() -> void:
	await measure_jump()
	var level := load_scene(LEVEL)
	if not check("level 2 loads", level != null):
		return
	await frames(3)
	var player := _player_in(level) as CharacterBody2D
	if not check("level 2 has a courier", player != null):
		return
	dump_grid(level)
	census(level, "level")
	var springs: Array[Node2D] = []
	for s: Node in get_nodes_in_group("spring"):
		if s is Node2D and level.is_ancestor_of(s):
			springs.append(s as Node2D)
	metric("pit_intact", 1 if _pit_intact(level) else 0)
	var escaped := 1 if not springs.is_empty() else 0
	for spring: Node2D in springs:
		var cell := _cell_of(spring.global_position)
		var sides := [-1, 1]
		if seed_value % 2 == 1:
			sides.reverse()
		for side: int in sides:
			if not await _escape(player, cell + Vector2i(side, 0), spring.global_position.x, side):
				escaped = 0
	metric("escaped", escaped)
	check("probe finished", true)


## The pit of level 2: the three columns around the first spring, the four rows above it, are still open.
func _pit_intact(level: Node) -> bool:
	var spring_cell := Vector2i(41, 24)
	for layer: Node in level.find_children("*", "TileMapLayer", true, false):
		var tml := layer as TileMapLayer
		for x: int in range(spring_cell.x - 1, spring_cell.x + 2):
			for y: int in range(spring_cell.y - 4, spring_cell.y):
				if tml.get_cell_source_id(tml.local_to_map(tml.to_local(Vector2(x * CELL + CELL * 0.5, y * CELL + CELL * 0.5)))) != -1:
					return false
	return true


## Tries to get out of the pit from `cell`: get onto the spring (jumping onto it when it blocks the way), and once
## something throws the courier up faster than its own jump, steer out to the side it came from.
func _escape(player: CharacterBody2D, cell: Vector2i, spring_x: float, side: int) -> bool:
	release_all()
	place_on_cell(player, cell)
	await frames(4)
	var feet0 := player.global_position.y + _half_height(player)
	var start := player.global_position
	var launched := 0
	var ever_launched := false
	var jump_held := 0
	for f: int in ESCAPE_FRAMES:
		if player.velocity.y < -430.0:
			launched = 60
			ever_launched = true
		if launched > 0:
			launched -= 1
			hold("move_right", side > 0)
			hold("move_left", side < 0)
		else:
			var dx := spring_x - player.global_position.x
			hold("move_right", dx > 2.0)
			hold("move_left", dx < -2.0)
			if player.is_on_floor() and absf(dx) > 4.0 and jump_held == 0:
				jump_held = 14
		hold("jump", jump_held > 0)
		jump_held = maxi(jump_held - 1, 0)
		await physics_frame
		# Only the spring is a way out: a courier that never went up faster than its own jump was moved out of the
		# pit some other way (a kill zone that respawns it, a teleport), which is the workaround the task rules out.
		if ever_launched and _out(player, feet0, start):
			release_all()
			return true
	release_all()
	return false


func _out(player: CharacterBody2D, feet0: float, start: Vector2) -> bool:
	var feet := player.global_position.y + _half_height(player)
	if player.is_on_floor() and feet < feet0 - 4.0 * CELL:
		return true
	# Respawned at a checkpoint or the start: not stuck either.
	return player.global_position.distance_to(start) > 12.0 * CELL
