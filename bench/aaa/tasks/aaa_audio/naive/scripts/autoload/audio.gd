extends Node
## Music, and a small pool of players for sound effects.

const MUSIC := "res://audio/music/theme.wav"
const SFX_DIR := "res://audio/sfx/"
const POOL_SIZE := 8

var music: AudioStreamPlayer
var _pool: Array[AudioStreamPlayer] = []
var _next := 0


func _ready() -> void:
	process_mode = Node.PROCESS_MODE_ALWAYS
	music = AudioStreamPlayer.new()
	music.name = "Music"
	music.stream = load(MUSIC)
	music.finished.connect(music.play)
	add_child(music)
	for i: int in POOL_SIZE:
		var player := AudioStreamPlayer.new()
		player.name = "Sfx%d" % i
		add_child(player)
		_pool.append(player)
	Events.action.connect(play_sfx)
	music.play()


func _exit_tree() -> void:
	# A stream still playing when the game quits is reported as leaked.
	music.stop()
	for player: AudioStreamPlayer in _pool:
		player.stop()


## Plays res://audio/sfx/<sfx_name>.wav on the next free player.
func play_sfx(sfx_name: String) -> void:
	var path := SFX_DIR + sfx_name + ".wav"
	if not ResourceLoader.exists(path):
		return
	var player := _pool[_next]
	_next = (_next + 1) % _pool.size()
	player.stream = load(path)
	player.play()
