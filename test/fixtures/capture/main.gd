extends Node2D
## A box that moves right, a flash when the flash action is pressed, and a 440 Hz tone.

@onready var box: ColorRect = $Box
@onready var back: ColorRect = $Back


func _ready() -> void:
	var tone := AudioStreamWAV.new()
	tone.format = AudioStreamWAV.FORMAT_16_BITS
	tone.mix_rate = 44100
	var data := PackedByteArray()
	data.resize(44100 * 2)
	for i in 44100:
		data.encode_s16(i * 2, int(sin(TAU * 440.0 * i / 44100.0) * 8000.0))
	tone.data = data
	var player := AudioStreamPlayer.new()
	player.stream = tone
	add_child(player)
	player.play()


func _process(_delta: float) -> void:
	box.position.x += 4.0
	back.color = Color.WHITE if Input.is_action_pressed("flash") else Color(0.1, 0.1, 0.2)
