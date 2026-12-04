extends Node
## Music, voice lines and sound effects, each on its own bus (see default_bus_layout.tres):
## Music, SFX and Dialogue all go to Master, which has a limiter so the mix never clips.
## Every gameplay action on the Events bus plays its sound; the music ducks while someone speaks.

const MUSIC := "res://audio/music/theme.wav"
const VOICE := "res://audio/voice/clerk.wav"
const SFX_DIR := "res://audio/sfx/"
const POOL_SIZE := 8
## How far the music dips under a voice line, in dB.
const DUCK_DB := -9.0

var music: AudioStreamPlayer
var voice: AudioStreamPlayer
var _pool: Array[AudioStreamPlayer] = []
var _next := 0
var _streams := {}
var _music_bus := -1
var _music_db := 0.0
var _duck: Tween


func _ready() -> void:
	process_mode = Node.PROCESS_MODE_ALWAYS
	_music_bus = AudioServer.get_bus_index("Music")
	_music_db = AudioServer.get_bus_volume_db(_music_bus) if _music_bus >= 0 else 0.0
	music = AudioStreamPlayer.new()
	music.name = "Music"
	music.stream = load(MUSIC)
	music.bus = &"Music"
	music.finished.connect(music.play)
	add_child(music)
	voice = AudioStreamPlayer.new()
	voice.name = "Voice"
	voice.stream = load(VOICE)
	voice.bus = &"Dialogue"
	voice.finished.connect(_unduck)
	add_child(voice)
	for i: int in POOL_SIZE:
		var player := AudioStreamPlayer.new()
		player.name = "Sfx%d" % i
		player.bus = &"SFX"
		add_child(player)
		_pool.append(player)
	Events.action.connect(_on_action)
	music.play()


func _exit_tree() -> void:
	# A stream still playing when the game quits is reported as leaked.
	music.stop()
	voice.stop()
	for player: AudioStreamPlayer in _pool:
		player.stop()


func _on_action(action_name: String) -> void:
	if action_name == "dialogue":
		speak()
	else:
		play_sfx(action_name)


## Plays res://audio/sfx/<sfx_name>.wav on the next free player.
func play_sfx(sfx_name: String) -> void:
	if not _streams.has(sfx_name):
		var path := SFX_DIR + sfx_name + ".wav"
		_streams[sfx_name] = load(path) if ResourceLoader.exists(path) else null
	var stream: AudioStream = _streams[sfx_name]
	if stream == null:
		return
	var player := _pool[_next]
	_next = (_next + 1) % _pool.size()
	player.stream = stream
	player.play()


## Plays the clerk's voice line with the music ducked under it.
func speak() -> void:
	if _music_bus >= 0:
		if _duck != null:
			_duck.kill()
		_duck = create_tween()
		_duck.tween_method(_set_music_db, AudioServer.get_bus_volume_db(_music_bus), _music_db + DUCK_DB, 0.08)
	voice.play()


func _unduck() -> void:
	if _music_bus < 0:
		return
	if _duck != null:
		_duck.kill()
	_duck = create_tween()
	_duck.tween_method(_set_music_db, AudioServer.get_bus_volume_db(_music_bus), _music_db, 0.3)


func _set_music_db(db: float) -> void:
	AudioServer.set_bus_volume_db(_music_bus, db)
