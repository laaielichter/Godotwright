class_name Player
extends CharacterBody2D
## The courier. Runs, jumps, stomps robots and carries the mail.
## Tuned to the feel spec: apex 3 tiles in 0.33 s, heavier fall, 6 frames of coyote time and jump buffer, and input
## that acts on the frame it arrives.

signal died
signal hurt_taken(lives_left: int)

const SPEED := 140.0
const ACCELERATION := 1400.0
const FRICTION := 1600.0
## Launch speed and rise gravity for a 48 px (3 tile) apex reached in 0.33 s.
const JUMP_VELOCITY := -280.0
const RISE_GRAVITY := 848.0
## Falling is 1.9 times heavier than rising.
const FALL_GRAVITY := 1611.0
const MAX_FALL := 600.0
const STOMP_BOUNCE := -260.0
const INVULNERABLE_TIME := 1.0
## Physics frames after leaving a ledge in which a jump still works.
const COYOTE_FRAMES := 6
## Physics frames a jump pressed in the air is remembered before landing.
const BUFFER_FRAMES := 6

var spawn_point: Vector2
var _invulnerable := 0.0
var _was_on_floor := true
var _air_frames := 0
var _buffer := 0

@onready var body: Polygon2D = $Body


func _ready() -> void:
	spawn_point = global_position


func _physics_process(delta: float) -> void:
	_tick_invulnerable(delta)
	if is_on_floor():
		_air_frames = 0
	else:
		_air_frames += 1
		var gravity := RISE_GRAVITY if velocity.y < 0.0 else FALL_GRAVITY
		velocity.y = minf(velocity.y + gravity * delta, MAX_FALL)
	if Input.is_action_just_pressed("jump"):
		_buffer = BUFFER_FRAMES + 1
	if _buffer > 0:
		_buffer -= 1
		if is_on_floor() or _air_frames <= COYOTE_FRAMES:
			velocity.y = JUMP_VELOCITY
			_buffer = 0
			# No second coyote jump from the air.
			_air_frames = COYOTE_FRAMES + 1
			Events.emit_action("jump")
	var direction := Input.get_axis("move_left", "move_right")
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
