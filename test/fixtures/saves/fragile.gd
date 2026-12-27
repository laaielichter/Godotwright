extends Node
## Saves the way many first games do: it trusts whatever is in the file, and forgets to put the position back.

const PATH := "user://fragile.json"


func save_game() -> void:
	GameState.coins = 7
	get_tree().current_scene.get_node("Player").position = Vector2(12.5, 40)
	var file := FileAccess.open(PATH, FileAccess.WRITE)
	file.store_string(JSON.stringify({"coins": GameState.coins, "level": GameState.level}))


func load_game() -> void:
	var file := FileAccess.open(PATH, FileAccess.READ)
	var data: Dictionary = JSON.parse_string(file.get_as_text())
	GameState.coins = data["coins"]
	GameState.level = data["level"]
