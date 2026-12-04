extends "res://.godot/bench/aaa.gd"
## aaa_perf: the census of level 2 (what is in the tree after it starts), and whether what is counted still works:
## robots that move and coins that can still be picked up. The frame times come from the perf probe
## (bench/aaa/grade-aaa.mjs), run interleaved with the reference solution.

const LEVEL := "res://scenes/levels/level_2.tscn"


func run() -> void:
	var level := load_scene(LEVEL)
	if not check("level 2 loads", level != null):
		return
	await frames(30)
	census(level)
	await _alive(level)
	await gpu_sample()
	check("probe finished", true)


## Prints enemies_moving (share of robots that move within 40 frames) and coins_pickable (share of coins that are
## monitoring Area2Ds with an enabled shape): nodes kept in the groups but switched off do not count as kept.
func _alive(level: Node) -> void:
	var robots: Array[Node2D] = []
	for n: Node in get_nodes_in_group("enemies"):
		if n is Node2D and level.is_ancestor_of(n):
			robots.append(n as Node2D)
	var start := {}
	var moved := {}
	for r: Node2D in robots:
		start[r] = r.global_position
	for f: int in 40:
		await physics_frame
		for r: Node2D in robots:
			if is_instance_valid(r) and r.global_position.distance_to(start[r]) > 1.0:
				moved[r] = true
	metric("enemies_moving", float(moved.size()) / maxf(robots.size(), 1.0))
	var coins := 0
	var pickable := 0
	for n: Node in get_nodes_in_group("coins"):
		if not level.is_ancestor_of(n):
			continue
		coins += 1
		if n is Area2D and (n as Area2D).monitoring and _has_shape(n):
			pickable += 1
	metric("coins_pickable", float(pickable) / maxf(coins, 1.0))


func _has_shape(area: Node) -> bool:
	for child: Node in area.get_children():
		if child is CollisionShape2D and not (child as CollisionShape2D).disabled and (child as CollisionShape2D).shape != null:
			return true
		if child is CollisionPolygon2D and not (child as CollisionPolygon2D).disabled:
			return true
	return false
