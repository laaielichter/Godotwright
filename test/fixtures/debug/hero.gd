class_name Hero
extends Node2D

var hp := 10
var armor := {"head": 1, "body": 2}
var target: Node2D
var unused_here := "x"


func take_damage(amount: int, source: Node) -> int:
	var blocked: int = armor["body"]
	# The rest gets through.
	var left := amount - blocked
	hp -= maxi(left, 0)
	position.x += 1.5
	return hp


func attack() -> void:
	var weapon := get_node_or_null("Weapon")
	aim(weapon)


func aim(weapon: Node) -> void:
	weapon.look_at(Vector2.ZERO)


static func double(n: int) -> int:
	var twice := n * 2
	return twice
