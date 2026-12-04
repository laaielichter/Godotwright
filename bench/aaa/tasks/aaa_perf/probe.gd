extends "res://.godot/bench/aaa.gd"
## aaa_perf: the census of level 2 (what is in the tree after it starts). The frame times come from the perf probe
## (bench/aaa/grade-aaa.mjs), run interleaved with the reference solution.

const LEVEL := "res://scenes/levels/level_2.tscn"


func run() -> void:
	var level := load_scene(LEVEL)
	if not check("level 2 loads", level != null):
		return
	await frames(30)
	census(level)
	await gpu_sample()
	check("probe finished", true)
