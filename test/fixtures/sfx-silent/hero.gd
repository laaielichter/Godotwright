extends CharacterBody2D
## A hero with four gameplay events: shoot has a sound, jump, damage and the coin pickup do not.

var health: int = 3


func _physics_process(_delta: float) -> void:
	if Input.is_action_just_pressed("jump"):
		velocity.y = -300.0
	if Input.is_action_just_pressed("shoot"):
		$ShootSound.play()
	move_and_slide()


func take_damage(amount: int) -> void:
	health -= amount


func _on_coin_body_entered(_body: Node2D) -> void:
	$Coin.queue_free()
