extends Control
## The start screen: Start opens the level, Quit ends the game.


func _on_start_pressed() -> void:
	get_tree().change_scene_to_file("res://level.tscn")


func _on_quit_pressed() -> void:
	get_tree().quit()
