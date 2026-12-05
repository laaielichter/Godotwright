extends CharacterBody2D
## A small platformer controller with known numbers: a jump still works 6 frames after running off a ledge (coyote
## time), a jump pressed up to 4 frames before landing happens on landing (the buffer counts the press frame through
## the frame it jumps on, so it holds 4 + 1), a jump that rises at GRAVITY_UP for 0.3 s and falls at GRAVITY_DOWN
## (1.8x), and a variable jump (letting go early cuts the rise).

const SPEED := 150.0
const ACCEL := 3000.0
const JUMP_VELOCITY := 360.0
const GRAVITY_UP := 1200.0
const GRAVITY_DOWN := 2160.0
const JUMP_CUT := 0.5
const COYOTE_FRAMES := 6
const BUFFER_FRAMES := 5

var _air_frames := 0
var _buffer := 0


func _physics_process(delta: float) -> void:
	if is_on_floor():
		_air_frames = 0
	else:
		_air_frames += 1
		velocity.y += (GRAVITY_UP if velocity.y < 0.0 else GRAVITY_DOWN) * delta
	if Input.is_action_just_pressed("jump"):
		_buffer = BUFFER_FRAMES + 1
	if _buffer > 0:
		_buffer -= 1
		if is_on_floor() or _air_frames <= COYOTE_FRAMES:
			velocity.y = -JUMP_VELOCITY
			_buffer = 0
			_air_frames = COYOTE_FRAMES + 1
	if Input.is_action_just_released("jump") and velocity.y < 0.0:
		velocity.y *= JUMP_CUT
	var direction := Input.get_axis("move_left", "move_right")
	velocity.x = move_toward(velocity.x, direction * SPEED, ACCEL * delta)
	move_and_slide()
