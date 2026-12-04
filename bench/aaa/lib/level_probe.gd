extends "res://.godot/bench/aaa.gd"
## Shared by the level probes: measures the courier's jump and a spring in an arena far away from the level, so the
## grader knows how far the courier can really jump (src/playtest/graph.ts), and checks moving platforms.

const PLAYER := "res://scenes/player/player.tscn"
const SPRING := "res://scenes/entities/spring.tscn"
const ARENA_Y := -200000.0


## Prints jump_apex_px, jump_airtime_s, run_speed and spring_apex_px.
func measure_jump() -> void:
	make_floor(-4000, 4000, ARENA_Y)
	var player := _spawn(Vector2(0, ARENA_Y))
	await frames(6)
	var ground := player.global_position.y
	var top := ground
	var took_off := -1
	var landed := -1
	hold("move_right", true)
	await frames(20)
	var x0 := player.global_position.x
	hold("jump", true)
	for f: int in 150:
		await physics_frame
		top = minf(top, player.global_position.y)
		if took_off < 0 and not player.is_on_floor():
			took_off = f
		if took_off >= 0 and landed < 0 and player.is_on_floor():
			landed = f
			break
	var speed := absf(player.global_position.x - x0) / maxf((landed + 1) / 60.0, 0.001)
	release_all()
	metric("jump_apex_px", ground - top)
	metric("jump_airtime_s", (landed - took_off + 1) / 60.0 if landed > 0 else 0.0)
	metric("run_speed", speed)
	player.queue_free()
	await frames(2)
	# A spring: drop the courier onto one and see how high it goes.
	var apex := 0.0
	if ResourceLoader.exists(SPRING):
		var spring := (load(SPRING) as PackedScene).instantiate() as Node2D
		root.add_child(spring)
		spring.global_position = Vector2(2000, ARENA_Y - 8)
		var jumper := _spawn(Vector2(2000, ARENA_Y - 40))
		var start := jumper.global_position.y
		for f: int in 120:
			await physics_frame
			apex = maxf(apex, start - jumper.global_position.y)
		jumper.queue_free()
		spring.queue_free()
	metric("spring_apex_px", apex)
	await frames(2)


func _spawn(feet: Vector2) -> CharacterBody2D:
	release_all()
	var player := (load(PLAYER) as PackedScene).instantiate() as CharacterBody2D
	root.add_child(player)
	player.remove_from_group("player")
	player.global_position = feet - Vector2(0, _half_height(player) + 0.5)
	return player


## Prints platform_ok: some moving platform in `level` moves at least 2 cells and carries the courier standing on it.
func check_platforms(level: Node) -> void:
	var ok := 0
	var player := _player_in(level) as CharacterBody2D
	for platform: Node in get_nodes_in_group("moving_platform"):
		if not (platform is Node2D and level.is_ancestor_of(platform)) or player == null:
			continue
		var p := platform as Node2D
		player.global_position = p.global_position + Vector2(0, -4 - _half_height(player) - 1)
		player.velocity = Vector2.ZERO
		await frames(3)
		var start := p.global_position
		var rider := player.global_position
		var lowest := 0.0
		var travelled := 0.0
		for f: int in 150:
			await physics_frame
			travelled = maxf(travelled, p.global_position.distance_to(start))
			lowest = maxf(lowest, player.global_position.y - rider.y)
		var carried := absf((player.global_position.x - rider.x) - (p.global_position.x - start.x)) < 12.0 and lowest < 8.0
		if travelled >= 32.0 and carried:
			ok = 1
	metric("platform_ok", ok)
