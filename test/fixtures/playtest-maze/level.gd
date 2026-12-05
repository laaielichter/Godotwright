extends Node2D
## Builds the level from its layout, one character per 16 px cell: # ground, P the player, G the goal, S the secret.

const CELL := 16

@export_multiline var layout: String = ""

@onready var tiles: TileMapLayer = $Tiles


func _ready() -> void:
	var rows := layout.split("\n")
	for y: int in rows.size():
		var row: String = rows[y]
		for x: int in row.length():
			var at := Vector2(x * CELL + CELL * 0.5, y * CELL + CELL * 0.5)
			match row[x]:
				"#":
					tiles.set_cell(Vector2i(x, y), 0, Vector2i(0, 0))
				"P":
					$Player.position = at
				"G":
					$Goal.position = at
				"S":
					$Secret.position = at
