extends "res://.godot/bench/aaa.gd"
## aaa_feel: measures the courier's controller in an empty arena. Prints trajectories for the grader, which works out
## apex, time to apex, gravity ratio, coyote time, jump buffer and input latency (src/feel/analyze.ts).

const PLAYER := "res://scenes/player/player.tscn"


func run() -> void:
	if not check("player scene loads", ResourceLoader.exists(PLAYER)):
		return
	# An upper floor that ends in a ledge at x = 0, and a lower floor far below it.
	make_floor(-4000, 0, 0)
	make_floor(0, 4000, 600)
	await _jump()
	await _move()
	for k: int in range(1, 11):
		await _coyote(k)
	var land := await _drop("drop", -1)
	for k: int in range(1, 13):
		await _drop("buffer_%d" % k, land - k)
	check("probe finished", true)


func _spawn(x: float, feet: float, settle: int = 6) -> CharacterBody2D:
	release_all()
	var player := (load(PLAYER) as PackedScene).instantiate() as CharacterBody2D
	root.add_child(player)
	player.global_position = Vector2(x, feet - _half_height(player) - 0.5)
	await frames(settle)
	return player


func _done(player: Node) -> void:
	release_all()
	player.queue_free()
	await frames(2)


## Full jump: hold jump from frame 5 for a second.
func _jump() -> void:
	var player := await _spawn(-2000, 0)
	mark("jump", "press", 5)
	for f: int in 120:
		if f == 5:
			hold("jump", true)
		if f == 65:
			hold("jump", false)
		await physics_frame
		sample(player, "jump", f)
	await _done(player)


## Input latency: press right at frame 5 from standing still.
func _move() -> void:
	var player := await _spawn(-2000, 0)
	mark("move", "press", 5)
	for f: int in 40:
		if f == 5:
			hold("move_right", true)
		await physics_frame
		sample(player, "move", f)
	await _done(player)


## Coyote time: run off the ledge and press jump on the k-th frame in the air.
func _coyote(k: int) -> void:
	var run_name := "coyote_%d" % k
	var player := await _spawn(-48, 0)
	hold("move_right", true)
	var left := -1
	for f: int in 90:
		if left >= 0 and f == left + k:
			hold("jump", true)
			mark(run_name, "press", f)
		if left >= 0 and f == left + k + 1:
			hold("jump", false)
		await physics_frame
		sample(player, run_name, f)
		if left < 0 and not player.is_on_floor() and f > 0:
			left = f
			mark(run_name, "leave", f)
	await _done(player)


## Jump buffer: drop onto the floor and tap jump on frame `press` (before landing). Returns the landing frame.
func _drop(run_name: String, press: int) -> int:
	var player := await _spawn(-2000, -120, 0)
	var land := -1
	for f: int in 90:
		if f == press:
			hold("jump", true)
			mark(run_name, "press", f)
		if f == press + 1:
			hold("jump", false)
		await physics_frame
		sample(player, run_name, f)
		if land < 0 and player.is_on_floor():
			land = f
			mark(run_name, "land", f)
	await _done(player)
	return land
