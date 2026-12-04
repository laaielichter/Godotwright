extends StaticBody2D
## A bounce pad. Step on it and it throws you up high.

@export var bounce: float = 900.0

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
