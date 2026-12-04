/** GDScript sources of the base game "Courier" (written by make-project.mjs). Tabs, Godot 4.7, typed. */

const T = (s) => s.replace(/^\n/, "");

export const scripts = {
  // ---------------------------------------------------------------- autoloads
  "scripts/autoload/events.gd": T(`
extends Node
## Game-wide signal bus. Every gameplay action is announced here by name:
## jump, land, coin, gem, heart, checkpoint, stomp, hurt, spring, secret, door, pause, select, dialogue.

signal action(name: String)
signal level_finished(level_id: int)
signal dialogue_started(line: String)
signal dialogue_finished


func emit_action(name: String) -> void:
	action.emit(name)
`),
  "scripts/autoload/game_state.gd": T(`
extends Node
## Run state: coins, lives, the last checkpoint and which levels are open.

signal coins_changed(total: int)
signal lives_changed(total: int)

const START_LIVES := 3
const LEVEL_COUNT := 3

var coins: int = 0
var gems: int = 0
var secrets: int = 0
var lives: int = START_LIVES
var checkpoint: Vector2 = Vector2.INF
var current_level: int = 0
var unlocked: int = 1


func add_coins(amount: int) -> void:
	coins += amount
	coins_changed.emit(coins)


func add_gem() -> void:
	gems += 1


func found_secret() -> void:
	secrets += 1


func lose_life() -> void:
	lives = maxi(lives - 1, 0)
	lives_changed.emit(lives)


func heal() -> void:
	lives = mini(lives + 1, START_LIVES + 2)
	lives_changed.emit(lives)


func reset_lives() -> void:
	lives = START_LIVES
	lives_changed.emit(lives)


func set_checkpoint(at: Vector2) -> void:
	checkpoint = at


func start_level(level_id: int) -> void:
	current_level = level_id
	checkpoint = Vector2.INF


func finish_level(level_id: int) -> void:
	unlocked = clampi(maxi(unlocked, level_id + 1), 1, LEVEL_COUNT)
	Save.write()
`),
  "scripts/autoload/save.gd": T(`
extends Node
## Saves progress to user://courier.cfg.

const PATH := "user://courier.cfg"


func _ready() -> void:
	read()


func write() -> void:
	var config := ConfigFile.new()
	config.set_value("progress", "unlocked", GameState.unlocked)
	config.set_value("progress", "coins", GameState.coins)
	config.set_value("progress", "gems", GameState.gems)
	config.set_value("progress", "secrets", GameState.secrets)
	config.save(PATH)


func read() -> void:
	var config := ConfigFile.new()
	if config.load(PATH) != OK:
		return
	GameState.unlocked = int(config.get_value("progress", "unlocked", 1))
	GameState.coins = int(config.get_value("progress", "coins", 0))
	GameState.gems = int(config.get_value("progress", "gems", 0))
	GameState.secrets = int(config.get_value("progress", "secrets", 0))


func clear() -> void:
	DirAccess.remove_absolute(ProjectSettings.globalize_path(PATH))
`),
  "scripts/autoload/audio.gd": T(`
extends Node
## Music, and a small pool of players for sound effects.

const MUSIC := "res://audio/music/theme.wav"
const SFX_DIR := "res://audio/sfx/"
const POOL_SIZE := 8

var music: AudioStreamPlayer
var _pool: Array[AudioStreamPlayer] = []
var _next := 0


func _ready() -> void:
	process_mode = Node.PROCESS_MODE_ALWAYS
	music = AudioStreamPlayer.new()
	music.name = "Music"
	music.stream = load(MUSIC)
	music.finished.connect(music.play)
	add_child(music)
	for i: int in POOL_SIZE:
		var player := AudioStreamPlayer.new()
		player.name = "Sfx%d" % i
		add_child(player)
		_pool.append(player)
	music.play()


func _exit_tree() -> void:
	# A stream still playing when the game quits is reported as leaked.
	music.stop()
	for player: AudioStreamPlayer in _pool:
		player.stop()


## Plays res://audio/sfx/<sfx_name>.wav on the next free player.
func play_sfx(sfx_name: String) -> void:
	var path := SFX_DIR + sfx_name + ".wav"
	if not ResourceLoader.exists(path):
		return
	var player := _pool[_next]
	_next = (_next + 1) % _pool.size()
	player.stream = load(path)
	player.play()
`),
  // ---------------------------------------------------------------- player
  "scripts/player/player.gd": T(`
class_name Player
extends CharacterBody2D
## The courier. Runs, jumps, stomps robots and carries the mail.

signal died
signal hurt_taken(lives_left: int)

const SPEED := 140.0
const ACCELERATION := 1400.0
const FRICTION := 1600.0
const JUMP_VELOCITY := -370.0
const GRAVITY := 980.0
const MAX_FALL := 600.0
const STOMP_BOUNCE := -260.0
const INVULNERABLE_TIME := 1.0
## Input is smoothed over a few physics frames so the run does not jitter on keyboards.
const INPUT_SMOOTHING := 2

var spawn_point: Vector2
var _input_history: Array[float] = []
var _invulnerable := 0.0
var _was_on_floor := true

@onready var body: Polygon2D = $Body


func _ready() -> void:
	spawn_point = global_position
	for i: int in INPUT_SMOOTHING:
		_input_history.append(0.0)


func _physics_process(delta: float) -> void:
	_tick_invulnerable(delta)
	if not is_on_floor():
		velocity.y = minf(velocity.y + GRAVITY * delta, MAX_FALL)
	if Input.is_action_just_pressed("jump") and is_on_floor():
		velocity.y = JUMP_VELOCITY
		Events.emit_action("jump")
	_input_history.append(Input.get_axis("move_left", "move_right"))
	var direction: float = _input_history.pop_front()
	if direction != 0.0:
		velocity.x = move_toward(velocity.x, direction * SPEED, ACCELERATION * delta)
		body.scale.x = signf(direction)
	else:
		velocity.x = move_toward(velocity.x, 0.0, FRICTION * delta)
	move_and_slide()
	if is_on_floor() and not _was_on_floor:
		Events.emit_action("land")
	_was_on_floor = is_on_floor()


func _tick_invulnerable(delta: float) -> void:
	if _invulnerable > 0.0:
		_invulnerable -= delta
		body.modulate.a = 0.5 if int(_invulnerable * 20.0) % 2 == 0 else 1.0
	else:
		body.modulate.a = 1.0


func hurt(from: Vector2) -> void:
	if _invulnerable > 0.0:
		return
	_invulnerable = INVULNERABLE_TIME
	velocity = Vector2(signf(global_position.x - from.x) * 180.0, -200.0)
	Events.emit_action("hurt")
	GameState.lose_life()
	hurt_taken.emit(GameState.lives)
	if GameState.lives <= 0:
		die()


func bounce(strength: float = STOMP_BOUNCE) -> void:
	velocity.y = strength


func die() -> void:
	died.emit()
	GameState.reset_lives()
	respawn()


func respawn() -> void:
	global_position = GameState.checkpoint if GameState.checkpoint != Vector2.INF else spawn_point
	velocity = Vector2.ZERO
	_invulnerable = INVULNERABLE_TIME
`),
  "scripts/player/player_camera.gd": T(`
extends Camera2D
## Follows the courier, looks ahead in the direction of travel and can shake.

const LOOK_AHEAD := 32.0

var _shake := 0.0
var _rng := RandomNumberGenerator.new()


func _ready() -> void:
	_rng.seed = 7
	Events.action.connect(_on_action)


func _process(delta: float) -> void:
	var player := get_parent() as CharacterBody2D
	if player != null:
		offset.x = lerpf(offset.x, signf(player.velocity.x) * LOOK_AHEAD, 1.0 - exp(-3.0 * delta))
	if _shake > 0.0:
		_shake = maxf(_shake - delta * 20.0, 0.0)
		offset.y = _rng.randf_range(-_shake, _shake)
	else:
		offset.y = 0.0


func shake(amount: float) -> void:
	_shake = maxf(_shake, amount)


func _on_action(action_name: String) -> void:
	if action_name == "hurt":
		shake(6.0)
	elif action_name == "stomp":
		shake(3.0)
`),
  // ---------------------------------------------------------------- level
  "scripts/level/level.gd": T(`
class_name Level
extends Node2D
## Builds a level from a text layout, one character per 16 px cell:
## # ground, X brick, = one-way platform, P spawn, C checkpoint, G goal, S secret,
## o coin, g gem, h heart, E walker, F flyer, T turret, ^ spikes, B spring,
## M a run of M marks the track of a moving platform. Anything else is empty.

const CELL := 16
const SCENES := {
	"C": preload("res://scenes/entities/checkpoint.tscn"),
	"G": preload("res://scenes/entities/goal.tscn"),
	"S": preload("res://scenes/entities/secret.tscn"),
	"o": preload("res://scenes/entities/coin.tscn"),
	"g": preload("res://scenes/entities/gem.tscn"),
	"h": preload("res://scenes/entities/heart.tscn"),
	"E": preload("res://scenes/enemies/walker.tscn"),
	"F": preload("res://scenes/enemies/flyer.tscn"),
	"T": preload("res://scenes/enemies/turret.tscn"),
	"^": preload("res://scenes/entities/spikes.tscn"),
	"B": preload("res://scenes/entities/spring.tscn"),
}
const PLATFORM := preload("res://scenes/entities/moving_platform.tscn")
const KILL_ZONE := preload("res://scenes/entities/kill_zone.tscn")
const TILES := {"#": Vector2i(0, 0), "X": Vector2i(1, 0), "=": Vector2i(2, 0)}

@export var level_id: int = 1
@export_multiline var layout: String = ""

@onready var tiles: TileMapLayer = $Tiles
@onready var entities: Node2D = $Entities
@onready var player: Player = $Player


func _ready() -> void:
	GameState.start_level(level_id)
	Events.level_finished.connect(_on_level_finished)
	build()


func _on_level_finished(_finished_id: int) -> void:
	if get_tree().current_scene == self:
		get_tree().change_scene_to_file.call_deferred("res://scenes/hub.tscn")


func build() -> void:
	var rows := layout.strip_edges(false, true).split("\\n")
	var height := rows.size()
	var width := 0
	for y: int in rows.size():
		var row: String = rows[y]
		width = maxi(width, row.length())
		var x := 0
		while x < row.length():
			var c := row[x]
			var cell := Vector2i(x, y)
			if TILES.has(c):
				tiles.set_cell(cell, 0, TILES[c])
			elif c == "P":
				player.global_position = cell_center(cell)
				player.spawn_point = player.global_position
			elif c == "M":
				var end := x
				while end + 1 < row.length() and row[end + 1] == "M":
					end += 1
				_add_platform(cell, end - x)
				x = end
			elif SCENES.has(c):
				var node: Node2D = (SCENES[c] as PackedScene).instantiate()
				node.position = cell_center(cell)
				entities.add_child(node)
			x += 1
	var kill: Node2D = KILL_ZONE.instantiate()
	kill.position = Vector2(width * CELL * 0.5, (height + 4) * CELL)
	kill.scale = Vector2(width + 40, 1)
	entities.add_child(kill)
	_set_camera_limits(width, height)


static func cell_center(cell: Vector2i) -> Vector2:
	return Vector2(cell.x * CELL + CELL * 0.5, cell.y * CELL + CELL * 0.5)


func _add_platform(cell: Vector2i, extra_cells: int) -> void:
	var platform: AnimatableBody2D = PLATFORM.instantiate()
	platform.position = Vector2(cell.x * CELL + CELL, cell.y * CELL + 4)
	platform.set("travel", Vector2(maxi(extra_cells - 1, 1) * CELL, 0))
	entities.add_child(platform)


func _set_camera_limits(width: int, height: int) -> void:
	var camera := player.get_node_or_null("Camera") as Camera2D
	if camera == null:
		return
	camera.limit_left = 0
	camera.limit_top = -CELL * 8
	camera.limit_right = width * CELL
	camera.limit_bottom = height * CELL
`),
  "scripts/level/checkpoint.gd": T(`
extends Area2D
## A mailbox. Touch it and you start here after a fall.

var reached := false

@onready var flag: Polygon2D = $Flag


func _ready() -> void:
	add_to_group("checkpoint")
	body_entered.connect(_on_body_entered)


func _on_body_entered(body: Node2D) -> void:
	if reached or not body.is_in_group("player"):
		return
	reached = true
	flag.color = Color(0.3, 0.85, 0.4)
	GameState.set_checkpoint(global_position + Vector2(0, -2))
	Events.emit_action("checkpoint")
`),
  "scripts/level/goal.gd": T(`
extends Area2D
## The post office door at the end of a level.

const HUB := "res://scenes/hub.tscn"

var used := false


func _ready() -> void:
	add_to_group("goal")
	body_entered.connect(_on_body_entered)


func _on_body_entered(body: Node2D) -> void:
	if used or not body.is_in_group("player"):
		return
	used = true
	Events.emit_action("door")
	GameState.finish_level(GameState.current_level)
	Events.level_finished.emit(GameState.current_level)
`),
  "scripts/level/secret.gd": T(`
extends Area2D
## A hidden letter. Every level has one.

func _ready() -> void:
	add_to_group("secret")
	body_entered.connect(_on_body_entered)


func _on_body_entered(body: Node2D) -> void:
	if not body.is_in_group("player"):
		return
	GameState.found_secret()
	Events.emit_action("secret")
	queue_free()
`),
  "scripts/level/moving_platform.gd": T(`
extends AnimatableBody2D
## Moves back and forth along \`travel\` from where it starts.

@export var travel: Vector2 = Vector2(64, 0)
@export var speed: float = 40.0

var _start: Vector2
var _t := 0.0


func _ready() -> void:
	add_to_group("moving_platform")
	_start = position


func _physics_process(delta: float) -> void:
	var length := travel.length()
	if length <= 0.0:
		return
	_t += delta * speed / length
	position = _start + travel * (0.5 - 0.5 * cos(_t * PI))
`),
  "scripts/level/spring.gd": T(`
extends StaticBody2D
## A bounce pad. Step on it and it throws you up high.

@export var bounce: float = 520.0

@onready var sensor: Area2D = $Sensor


func _ready() -> void:
	add_to_group("spring")
	sensor.body_entered.connect(_on_body_entered)


func _on_body_entered(body: Node2D) -> void:
	var player := body as Player
	if player == null:
		return
	player.bounce(-bounce)
	Events.emit_action("spring")
`),
  "scripts/level/hazard.gd": T(`
extends Area2D
## Spikes: they hurt.

func _ready() -> void:
	add_to_group("hazard")
	body_entered.connect(_on_body_entered)


func _on_body_entered(body: Node2D) -> void:
	var player := body as Player
	if player != null:
		player.hurt(global_position)
`),
  "scripts/level/kill_zone.gd": T(`
extends Area2D
## Below the level: falling in here costs a life and starts you at the last checkpoint.

func _ready() -> void:
	body_entered.connect(_on_body_entered)


func _on_body_entered(body: Node2D) -> void:
	var player := body as Player
	if player == null:
		return
	GameState.lose_life()
	if GameState.lives <= 0:
		player.die()
	else:
		player.respawn()
`),
  "scripts/level/coin.gd": T(`
extends Area2D
## A stamp coin. It bobs, and the courier picks it up by walking through it.

const BOB := 2.0
const PICKUP_DISTANCE := 12.0

var _base_y := 0.0
var _t := 0.0


func _ready() -> void:
	add_to_group("coins")
	_base_y = position.y
	_t = position.x * 0.05


func _process(delta: float) -> void:
	_t += delta
	position.y = _base_y + sin(_t * 3.0) * BOB
	var player := get_tree().get_first_node_in_group("player") as Node2D
	if player != null and player.global_position.distance_to(global_position) < PICKUP_DISTANCE:
		collect()


func collect() -> void:
	GameState.add_coins(1)
	Events.emit_action("coin")
	queue_free()
`),
  "scripts/level/gem.gd": T(`
extends Area2D
## A rare blue stamp: worth ten coins.

func _ready() -> void:
	add_to_group("gems")
	body_entered.connect(_on_body_entered)


func _on_body_entered(body: Node2D) -> void:
	if not body.is_in_group("player"):
		return
	GameState.add_gem()
	GameState.add_coins(10)
	Events.emit_action("gem")
	queue_free()
`),
  "scripts/level/heart.gd": T(`
extends Area2D
## Gives a life back.

func _ready() -> void:
	body_entered.connect(_on_body_entered)


func _on_body_entered(body: Node2D) -> void:
	if not body.is_in_group("player"):
		return
	GameState.heal()
	Events.emit_action("heart")
	queue_free()
`),
  "scripts/level/sign.gd": T(`
extends Area2D
## A sign: shows its text while the courier stands next to it.

@export_multiline var text: String = ""

@onready var label: Label = $Label


func _ready() -> void:
	label.text = text
	label.visible = false
	body_entered.connect(func(body: Node2D) -> void: label.visible = body.is_in_group("player"))
	body_exited.connect(func(body: Node2D) -> void: label.visible = label.visible and not body.is_in_group("player"))
`),
  // ---------------------------------------------------------------- enemies
  "scripts/enemies/walker.gd": T(`
extends CharacterBody2D
## A mail-sorting robot. Patrols its floor, turns at walls and edges, and chases the courier when it sees it.

const SPEED := 40.0
const CHASE_SPEED := 70.0
const GRAVITY := 980.0
const SIGHT := 160.0
const SEPARATION := 18.0

var direction := -1.0
var sees_player := false

@onready var floor_check: RayCast2D = $FloorCheck
@onready var stomp_area: Area2D = $StompArea


func _ready() -> void:
	add_to_group("enemies")
	stomp_area.body_entered.connect(_on_body_entered)


func _physics_process(delta: float) -> void:
	velocity.y = minf(velocity.y + GRAVITY * delta, 600.0)
	_keep_apart()
	_look_for_player()
	velocity.x = direction * (CHASE_SPEED if sees_player else SPEED)
	move_and_slide()
	floor_check.position.x = 8.0 * direction
	if is_on_wall() or (is_on_floor() and not floor_check.is_colliding()):
		direction = -direction


func _keep_apart() -> void:
	for other: Node in get_tree().get_nodes_in_group("enemies"):
		if other == self or not other is Node2D:
			continue
		var offset: Vector2 = global_position - (other as Node2D).global_position
		if offset.length() < SEPARATION and offset.x != 0.0:
			direction = signf(offset.x)


func _look_for_player() -> void:
	var player := get_tree().get_first_node_in_group("player") as Node2D
	if player == null:
		sees_player = false
		return
	var query := PhysicsRayQueryParameters2D.create(global_position, player.global_position, 1)
	var hit := get_world_2d().direct_space_state.intersect_ray(query)
	sees_player = hit.is_empty() and global_position.distance_to(player.global_position) < SIGHT
	if sees_player:
		direction = signf(player.global_position.x - global_position.x)


func _on_body_entered(body: Node2D) -> void:
	var player := body as Player
	if player == null:
		return
	if player.velocity.y > 0.0 and player.global_position.y < global_position.y - 4.0:
		Events.emit_action("stomp")
		player.bounce()
		queue_free()
	else:
		player.hurt(global_position)
`),
  "scripts/enemies/flyer.gd": T(`
extends Area2D
## A paper plane drone: flies a figure eight around where it starts.

@export var radius: Vector2 = Vector2(48, 16)
@export var speed: float = 1.5

var _start: Vector2
var _t := 0.0


func _ready() -> void:
	add_to_group("enemies")
	_start = position
	body_entered.connect(_on_body_entered)


func _physics_process(delta: float) -> void:
	_t += delta * speed
	position = _start + Vector2(sin(_t) * radius.x, sin(_t * 2.0) * radius.y)


func _on_body_entered(body: Node2D) -> void:
	var player := body as Player
	if player != null:
		player.hurt(global_position)
`),
  "scripts/enemies/turret.gd": T(`
extends Node2D
## A stamp cannon: fires a stamp at the courier every couple of seconds when it is in range.

const BULLET := preload("res://scenes/enemies/bullet.tscn")
const RANGE := 220.0

@export var interval: float = 2.0

var _cooldown := 1.0


func _ready() -> void:
	add_to_group("enemies")


func _physics_process(delta: float) -> void:
	_cooldown -= delta
	if _cooldown > 0.0:
		return
	var player := get_tree().get_first_node_in_group("player") as Node2D
	if player == null or player.global_position.distance_to(global_position) > RANGE:
		return
	_cooldown = interval
	var bullet: Node2D = BULLET.instantiate()
	bullet.global_position = global_position
	bullet.set("velocity", (player.global_position - global_position).normalized() * 120.0)
	get_parent().add_child(bullet)
`),
  "scripts/enemies/bullet.gd": T(`
extends Area2D
## A flying stamp. Hurts on touch, disappears on walls or after a few seconds.

var velocity: Vector2 = Vector2.ZERO
var _life := 4.0


func _ready() -> void:
	body_entered.connect(_on_body_entered)


func _physics_process(delta: float) -> void:
	position += velocity * delta
	_life -= delta
	if _life <= 0.0:
		queue_free()


func _on_body_entered(body: Node2D) -> void:
	var player := body as Player
	if player != null:
		player.hurt(global_position)
	queue_free()
`),
  "scripts/enemies/boss_stub.gd": T(`
extends CharacterBody2D
## The Sorting Machine. A stub: it paces and has hit points; the fight is not designed yet.

signal defeated

@export var max_health: int = 12

var health := 12
var _dir := 1.0


func _ready() -> void:
	add_to_group("enemies")
	health = max_health


func _physics_process(delta: float) -> void:
	velocity.y += 980.0 * delta
	velocity.x = _dir * 30.0
	move_and_slide()
	if is_on_wall():
		_dir = -_dir


func hit(amount: int = 1) -> void:
	health = maxi(health - amount, 0)
	if health == 0:
		defeated.emit()
		queue_free()
`),
  // ---------------------------------------------------------------- ui
  "scripts/ui/menu.gd": T(`
extends Control
## Title screen.

@onready var play_button: Button = %Play
@onready var plaza_button: Button = %Plaza
@onready var options_button: Button = %Options
@onready var credits_button: Button = %Credits
@onready var quit_button: Button = %Quit


func _ready() -> void:
	play_button.pressed.connect(_go.bind("res://scenes/hub.tscn"))
	plaza_button.pressed.connect(_go.bind("res://scenes/hub3d/hub3d.tscn"))
	options_button.pressed.connect(_go.bind("res://scenes/ui/options.tscn"))
	credits_button.pressed.connect(_go.bind("res://scenes/ui/credits.tscn"))
	quit_button.pressed.connect(get_tree().quit)
	play_button.grab_focus()


func _go(path: String) -> void:
	Events.emit_action("select")
	get_tree().change_scene_to_file(path)
`),
  "scripts/ui/hud.gd": T(`
extends CanvasLayer
## Coins and lives in the corner.

@onready var coins_label: Label = %Coins
@onready var lives_label: Label = %Lives


func _ready() -> void:
	GameState.coins_changed.connect(_on_coins)
	GameState.lives_changed.connect(_on_lives)
	_on_coins(GameState.coins)
	_on_lives(GameState.lives)


func _on_coins(total: int) -> void:
	coins_label.text = "Stamps: %d" % total


func _on_lives(total: int) -> void:
	lives_label.text = "Lives: %d" % total
`),
  "scripts/ui/pause_menu.gd": T(`
extends CanvasLayer
## Escape pauses the game and shows this menu.

@onready var panel: Control = $Panel
@onready var resume_button: Button = %Resume
@onready var hub_button: Button = %Hub


func _ready() -> void:
	process_mode = Node.PROCESS_MODE_ALWAYS
	panel.visible = false
	resume_button.pressed.connect(_on_resume)
	hub_button.pressed.connect(_on_hub)


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("pause"):
		if get_tree().paused:
			_on_resume()
		else:
			open()
		get_viewport().set_input_as_handled()


func open() -> void:
	get_tree().paused = true
	panel.visible = true
	resume_button.grab_focus()
	Events.emit_action("pause")


func _on_resume() -> void:
	Events.emit_action("select")
	get_tree().paused = false
	panel.visible = false


func _on_hub() -> void:
	Events.emit_action("select")
	get_tree().paused = false
	get_tree().change_scene_to_file("res://scenes/hub.tscn")
`),
  "scripts/ui/options.gd": T(`
extends Control
## Volume sliders and a back button.

@onready var master_slider: HSlider = %MasterVolume
@onready var back_button: Button = %Back


func _ready() -> void:
	master_slider.value = db_to_linear(AudioServer.get_bus_volume_db(0))
	master_slider.value_changed.connect(_on_master)
	back_button.pressed.connect(_on_back)
	back_button.grab_focus()


func _on_master(value: float) -> void:
	AudioServer.set_bus_volume_db(0, linear_to_db(maxf(value, 0.001)))


func _on_back() -> void:
	Events.emit_action("select")
	get_tree().change_scene_to_file("res://scenes/menu.tscn")
`),
  "scripts/ui/credits.gd": T(`
extends Control
## Rolling credits.

@onready var text: Label = %Text


func _process(delta: float) -> void:
	text.position.y -= 30.0 * delta
	if text.position.y < -text.size.y:
		get_tree().change_scene_to_file("res://scenes/menu.tscn")


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("ui_cancel") or event.is_action_pressed("jump"):
		get_tree().change_scene_to_file("res://scenes/menu.tscn")
`),
  "scripts/ui/dialogue_box.gd": T(`
extends CanvasLayer
## Shows a line of dialogue at the bottom of the screen, letter by letter.

const LETTERS_PER_SECOND := 40.0

var _shown := 0.0

@onready var panel: Control = $Panel
@onready var label: Label = %Line


func _ready() -> void:
	panel.visible = false
	Events.dialogue_started.connect(show_line)


func show_line(line: String) -> void:
	label.text = line
	label.visible_characters = 0
	_shown = 0.0
	panel.visible = true


func _process(delta: float) -> void:
	if not panel.visible:
		return
	_shown += delta * LETTERS_PER_SECOND
	label.visible_characters = int(_shown)
	if _shown > label.text.length() + 40:
		panel.visible = false
		Events.dialogue_finished.emit()
`),
  "scripts/ui/game_over.gd": T(`
extends Control
## Shown when the run ends.

@onready var retry_button: Button = %Retry


func _ready() -> void:
	retry_button.pressed.connect(_on_retry)
	retry_button.grab_focus()


func _on_retry() -> void:
	Events.emit_action("select")
	GameState.reset_lives()
	get_tree().change_scene_to_file("res://scenes/hub.tscn")
`),
  "scripts/ui/transition.gd": T(`
extends CanvasLayer
## A black fade between scenes.

@onready var rect: ColorRect = $Fade


func fade_to(path: String) -> void:
	var tween := create_tween()
	tween.tween_property(rect, "color:a", 1.0, 0.25)
	tween.tween_callback(get_tree().change_scene_to_file.bind(path))
	tween.tween_property(rect, "color:a", 0.0, 0.25)
`),
  // ---------------------------------------------------------------- hub
  "scripts/hub/hub.gd": T(`
extends Level
## The post office: doors to the levels and a clerk to talk to. Built from a layout like a level.


func _ready() -> void:
	super()
	for door: Node in get_tree().get_nodes_in_group("door"):
		door.set("locked", int(door.get("level_id")) > GameState.unlocked)
`),
  "scripts/hub/door.gd": T(`
extends Area2D
## A door to a level. Stand in front of it and press up to go in.

@export var level_id: int = 1
@export var target: String = "res://scenes/levels/level_1.tscn"

var locked := false
var _player_here := false


func _ready() -> void:
	add_to_group("door")
	body_entered.connect(func(body: Node2D) -> void: _player_here = _player_here or body.is_in_group("player"))
	body_exited.connect(func(body: Node2D) -> void: _player_here = _player_here and not body.is_in_group("player"))


func _unhandled_input(event: InputEvent) -> void:
	if _player_here and not locked and event.is_action_pressed("interact"):
		Events.emit_action("door")
		get_tree().change_scene_to_file(target)
`),
  "scripts/hub/npc.gd": T(`
extends Area2D
## The post office clerk. Talks when the courier presses interact next to him.

@export var lines: PackedStringArray = PackedStringArray(["Three parcels today. Mind the gaps!"])

var _player_here := false
var _next := 0


func _ready() -> void:
	add_to_group("npc")
	body_entered.connect(func(body: Node2D) -> void: _player_here = _player_here or body.is_in_group("player"))
	body_exited.connect(func(body: Node2D) -> void: _player_here = _player_here and not body.is_in_group("player"))


func _unhandled_input(event: InputEvent) -> void:
	if _player_here and event.is_action_pressed("interact"):
		talk()


func talk() -> void:
	var line := lines[_next % lines.size()]
	_next += 1
	Events.emit_action("dialogue")
	Events.dialogue_started.emit(line)
`),
  // ---------------------------------------------------------------- 3D plaza
  "scripts/hub3d/hub3d.gd": T(`
extends Node3D
## The town square seen from above: the "postcard" shot of the game.

@onready var camera: Camera3D = $Camera3D


func _ready() -> void:
	camera.make_current()


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("ui_cancel"):
		get_tree().change_scene_to_file("res://scenes/menu.tscn")
`),
  "scripts/hub3d/spin.gd": T(`
extends Node3D
## Turns around its own Z axis (windmill sails).

@export var speed: float = 0.6


func _process(delta: float) -> void:
	rotate_object_local(Vector3.FORWARD, speed * delta)
`),
  "scripts/hub3d/bob.gd": T(`
extends Node3D
## Floats up and down (the balloon over the square).

@export var height: float = 0.3
@export var speed: float = 1.2

var _base := 0.0
var _t := 0.0


func _ready() -> void:
	_base = position.y


func _process(delta: float) -> void:
	_t += delta * speed
	position.y = _base + sin(_t) * height
`),
  // ---------------------------------------------------------------- utilities and effects
  "scripts/util/math_util.gd": T(`
class_name MathUtil
extends RefCounted
## Small helpers shared by gameplay scripts.


## Frame-rate independent exponential approach.
static func damp(from: float, to: float, rate: float, delta: float) -> float:
	return lerpf(to, from, exp(-rate * delta))


static func damp_v2(from: Vector2, to: Vector2, rate: float, delta: float) -> Vector2:
	return to.lerp(from, exp(-rate * delta))


## Height a jump reaches for a launch speed and gravity (both positive).
static func jump_height(speed: float, gravity: float) -> float:
	return speed * speed / (2.0 * gravity)


static func cells(pixels: float, cell: float = 16.0) -> float:
	return pixels / cell
`),
  "scripts/util/cooldown.gd": T(`
class_name Cooldown
extends RefCounted
## A timer you tick yourself: ready() once \`time\` has passed since start().

var time: float
var _left := 0.0


func _init(seconds: float) -> void:
	time = seconds


func start() -> void:
	_left = time


func tick(delta: float) -> void:
	_left = maxf(_left - delta, 0.0)


func ready() -> bool:
	return _left <= 0.0
`),
  "scripts/util/state_machine.gd": T(`
class_name StateMachine
extends Node
## A tiny state machine: children are states with enter/exit/update.

signal changed(from: String, to: String)

@export var initial: NodePath

var current: Node


func _ready() -> void:
	if not initial.is_empty():
		go(get_node(initial).name)


func go(state_name: String) -> void:
	var next := get_node_or_null(state_name)
	if next == null or next == current:
		return
	var before := current.name if current != null else ""
	if current != null and current.has_method("exit"):
		current.call("exit")
	current = next
	if current.has_method("enter"):
		current.call("enter")
	changed.emit(before, state_name)


func _physics_process(delta: float) -> void:
	if current != null and current.has_method("update"):
		current.call("update", delta)
`),
  "scripts/util/seeded_rng.gd": T(`
class_name SeededRng
extends RefCounted
## A random number generator with a fixed seed, so effects look the same every run.

var _rng := RandomNumberGenerator.new()


func _init(seed_value: int = 1) -> void:
	_rng.seed = seed_value


func range_f(a: float, b: float) -> float:
	return _rng.randf_range(a, b)


func pick(items: Array) -> Variant:
	return items[_rng.randi() % items.size()] if not items.is_empty() else null
`),
  "scripts/fx/dust.gd": T(`
extends CPUParticles2D
## A puff of dust that frees itself.

func _ready() -> void:
	emitting = true
	finished.connect(queue_free)
`),
  "scripts/fx/popup_text.gd": T(`
extends Label
## Floating text ("+1") that rises and fades.

func _ready() -> void:
	var tween := create_tween().set_parallel()
	tween.tween_property(self, "position:y", position.y - 16.0, 0.6)
	tween.tween_property(self, "modulate:a", 0.0, 0.6)
	tween.chain().tween_callback(queue_free)
`),
  "scripts/fx/hit_flash.gd": T(`
extends Node
## Flashes the parent CanvasItem white for a moment.

@export var duration: float = 0.12


func flash() -> void:
	var item := get_parent() as CanvasItem
	if item == null:
		return
	item.modulate = Color(3, 3, 3)
	var tween := create_tween()
	tween.tween_property(item, "modulate", Color.WHITE, duration)
`),
};
