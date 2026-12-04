extends CharacterBody2D
## A mail-sorting robot. Patrols its floor, turns at walls and edges, and chases the courier when it sees it.
## Performance: robots find their neighbours in a shared grid of 32 px buckets built once per physics frame (not by
## scanning every robot), and look for the courier only when it is near, every few frames.

const SPEED := 40.0
const CHASE_SPEED := 70.0
const GRAVITY := 980.0
const SIGHT := 160.0
const SEPARATION := 18.0
const BUCKET := 32.0
## Frames between two line-of-sight checks (each robot checks on its own frame).
const LOOK_EVERY := 6

static var _buckets: Dictionary = {}
static var _built_frame: int = -1

var direction := -1.0
var sees_player := false
var _player: Node2D
var _look_offset := 0

@onready var floor_check: RayCast2D = $FloorCheck
@onready var stomp_area: Area2D = $StompArea


func _ready() -> void:
	add_to_group("enemies")
	stomp_area.body_entered.connect(_on_body_entered)
	_look_offset = get_instance_id() % LOOK_EVERY


func _physics_process(delta: float) -> void:
	velocity.y = minf(velocity.y + GRAVITY * delta, 600.0)
	_keep_apart()
	if (Engine.get_physics_frames() + _look_offset) % LOOK_EVERY == 0:
		_look_for_player()
	velocity.x = direction * (CHASE_SPEED if sees_player else SPEED)
	move_and_slide()
	floor_check.position.x = 8.0 * direction
	if is_on_wall() or (is_on_floor() and not floor_check.is_colliding()):
		direction = -direction


static func _key(p: Vector2) -> Vector2i:
	return Vector2i(floori(p.x / BUCKET), floori(p.y / BUCKET))


func _build_buckets() -> void:
	var frame := Engine.get_physics_frames()
	if frame == _built_frame:
		return
	_built_frame = frame
	_buckets.clear()
	for other: Node in get_tree().get_nodes_in_group("enemies"):
		if other is Node2D:
			var k := _key((other as Node2D).global_position)
			if _buckets.has(k):
				(_buckets[k] as Array).append(other)
			else:
				_buckets[k] = [other]


func _keep_apart() -> void:
	_build_buckets()
	var here := _key(global_position)
	for dx: int in range(-1, 2):
		for dy: int in range(-1, 2):
			for other: Node in _buckets.get(here + Vector2i(dx, dy), []):
				if other == self or not is_instance_valid(other):
					continue
				var offset: Vector2 = global_position - (other as Node2D).global_position
				if offset.length_squared() < SEPARATION * SEPARATION and offset.x != 0.0:
					direction = signf(offset.x)


func _look_for_player() -> void:
	if _player == null or not is_instance_valid(_player):
		_player = get_tree().get_first_node_in_group("player") as Node2D
	if _player == null or global_position.distance_squared_to(_player.global_position) > SIGHT * SIGHT:
		sees_player = false
		return
	var query := PhysicsRayQueryParameters2D.create(global_position, _player.global_position, 1)
	sees_player = get_world_2d().direct_space_state.intersect_ray(query).is_empty()
	if sees_player:
		direction = signf(_player.global_position.x - global_position.x)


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
