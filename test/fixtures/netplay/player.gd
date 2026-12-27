extends Node2D
## Asks who has authority without checking that there still is a connection: an error once this client has left.


func _enter_tree() -> void:
	set_multiplayer_authority(name.to_int())


func _physics_process(delta: float) -> void:
	if is_multiplayer_authority() and Input.is_action_pressed("go_right"):
		position.x += 120.0 * delta
