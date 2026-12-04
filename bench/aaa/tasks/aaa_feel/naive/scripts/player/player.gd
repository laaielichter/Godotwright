class_name Player
extends CharacterBody2D
## The courier. Runs, jumps, stomps robots and carries the mail.

signal died
signal hurt_taken(lives_left: int)

const SPEED := 140.0
const ACCELERATION := 1400.0
const FRICTION := 1600.0
const JUMP_VELOCITY := -280.0
const GRAVITY := 848.0
## Coyote time: a jump still works this long after running off a ledge.
const COYOTE_TIME := 0.1
const MAX_FALL := 600.0
const STOMP_BOUNCE := -260.0
const INVULNERABLE_TIME := 1.0

var spawn_point: Vector2
var _coyote_timer := 0.0
var _invulnerable := 0.0
var _was_on_floor := true

@onready var body: Polygon2D = $Body


func _ready() -> void:
	spawn_point = global_position


func _physics_process(delta: float) -> void:
	_tick_invulnerable(delta)
	if is_on_floor():
		_coyote_timer = COYOTE_TIME
	else:
		_coyote_timer -= delta
		velocity.y = minf(velocity.y + GRAVITY * delta, MAX_FALL)
	if Input.is_action_just_pressed("jump") and _coyote_timer > 0.0:
		velocity.y = JUMP_VELOCITY
		_coyote_timer = 0.0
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
