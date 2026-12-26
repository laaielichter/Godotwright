extends RefCounted
func f(x: int) -> void:
	match x:
		var y when y > 1:
			print(y)
