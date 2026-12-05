extends ColorRect
## Paints itself every frame, so a reloaded script shows its new colour at once.


func _process(_delta: float) -> void:
	color = Color(1, 0, 0)
