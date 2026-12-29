class_name Swarm
extends Node2D

var frame := 0
var nearest := 0.0


func _physics_process(_delta: float) -> void:
	frame += 1
	for i in 5:
		nearest = find_nearest(i)
	if frame % 40 == 0:
		rebuild()


func find_nearest(from: int) -> float:
	var best := INF
	for i in 4000:
		best = minf(best, absf(sin(i * 0.1) - from))
	return best


func rebuild() -> void:
	var total := 0
	for i in 400000:
		total += i % 7
	nearest += total * 0.0
