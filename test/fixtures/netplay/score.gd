extends Node
## Two counters: `kept` is sent to who joins later, `forgotten` is not (the classic bug).

var kept := 0
var forgotten := 0


func _ready() -> void:
	multiplayer.peer_connected.connect(_on_peer_connected)


func _on_peer_connected(id: int) -> void:
	if multiplayer.is_server():
		_set_kept.rpc_id(id, kept)


func add() -> void:
	_set_kept.rpc(kept + 1)
	_add_forgotten.rpc()


@rpc("authority", "call_local", "reliable")
func _set_kept(value: int) -> void:
	kept = value


@rpc("authority", "call_local", "reliable")
func _add_forgotten() -> void:
	forgotten += 1


## Only this instance changes: the others never hear of it.
func cheat() -> void:
	kept += 100
