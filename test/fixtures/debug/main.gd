extends Node2D

var frame := 0
var hits: Array[int] = []

@onready var hero: Hero = $Hero


func _physics_process(_delta: float) -> void:
	frame += 1
	if frame % 10 == 0:
		hits.append(hero.take_damage(frame / 10, self))
	if frame == 25:
		var spark := Node2D.new()
		spark.free()
		hero.target = spark
		Hero.double(frame)
	if frame == 45:
		hero.attack()
