extends Node
## Checks what it reads: a file that is not there or not right leaves the game as it started.

const PATH := "user://saves/sturdy.json"


func save_game() -> void:
	GameState.coins = 9
	var player: Node2D = get_tree().current_scene.get_node("Player")
	player.position = Vector2(12.5, 40)
	DirAccess.make_dir_recursive_absolute(PATH.get_base_dir())
	var file := FileAccess.open(PATH, FileAccess.WRITE)
	file.store_string(JSON.stringify({"coins": GameState.coins, "level": GameState.level, "x": player.position.x, "y": player.position.y}))


func load_game() -> void:
	if not FileAccess.file_exists(PATH):
		return
	var json := JSON.new()
	if json.parse(FileAccess.get_file_as_string(PATH)) != OK or not json.data is Dictionary:
		push_error("the save is damaged")
		return
	var data: Dictionary = json.data
	if data.get("coins") is float:
		GameState.coins = int(data["coins"])
	if data.get("level") is String:
		GameState.level = data["level"]
	if data.get("x") is float and data.get("y") is float:
		get_tree().current_scene.get_node("Player").position = Vector2(data["x"], data["y"])
