extends Node2D


func _ready() -> void:
	multiplayer.peer_connected.connect(_on_peer_connected)
	multiplayer.peer_disconnected.connect(_on_peer_disconnected)


func _on_peer_connected(id: int) -> void:
	if not multiplayer.is_server():
		return
	var player := preload("res://player.tscn").instantiate()
	player.name = str(id)
	$Players.add_child(player, true)


func _on_peer_disconnected(id: int) -> void:
	if multiplayer.is_server() and $Players.has_node(str(id)):
		$Players.get_node(str(id)).queue_free()
