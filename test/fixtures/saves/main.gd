extends Node2D


func _physics_process(_delta: float) -> void:
	if Input.is_action_just_pressed("quick_save"):
		Sturdy.save_game()


func collect(amount: int) -> void:
	GameState.coins += amount
	$Player.position += Vector2(12.5, 0)
