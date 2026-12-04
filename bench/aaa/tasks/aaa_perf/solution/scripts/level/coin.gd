extends Area2D
## A stamp coin. The courier picks it up by walking through it (the Area2D's body_entered), and it bobs in a shader,
## so two thousand coins cost no script time per frame.

func _ready() -> void:
	add_to_group("coins")
	body_entered.connect(_on_body_entered)


func _on_body_entered(body: Node2D) -> void:
	if body.is_in_group("player"):
		collect()


func collect() -> void:
	GameState.add_coins(1)
	Events.emit_action("coin")
	queue_free()
