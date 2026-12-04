extends CharacterBody2D
## The hero walks, jumps and dashes. Two bugs on purpose, for the explore tests: the second dash uses a node the first
## one freed, and nothing stops the hero at the left end of the floor.

const SPEED := 200.0
const JUMP := -400.0
const DASH := 600.0

var gravity: float = 980.0
var dashes: int = 0


func _physics_process(delta: float) -> void:
	if not is_on_floor():
		velocity.y += gravity * delta
	if Input.is_action_just_pressed("jump") and is_on_floor():
		velocity.y = JUMP
	velocity.x = Input.get_axis("left", "right") * SPEED
	if Input.is_action_just_pressed("dash"):
		_dash()
	move_and_slide()


func _dash() -> void:
	dashes += 1
	velocity.x += DASH
	var trail: Node = get_node_or_null("Trail")
	trail.queue_free()
