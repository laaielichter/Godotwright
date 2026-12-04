extends Node
## Godotwright Live, the autoload. It starts the live link only in a game run from the editor (F5 or F6, with the
## debugger attached), or in a debug build started with --godotwright-live after `--`; never in a release export, and
## never when GODOTWRIGHT_LIVE=0 is set.

const LINK := "res://addons/godotwright_live/live.gd"


func _ready() -> void:
	if OS.get_environment("GODOTWRIGHT_LIVE") == "0" or not OS.is_debug_build():
		return
	var asked := OS.get_cmdline_user_args().has("--godotwright-live")
	var from_editor := OS.has_feature("editor") and EngineDebugger.is_active()
	if not (asked or from_editor) or not ResourceLoader.exists(LINK):
		return
	var script := load(LINK) as Script
	if script == null or not script.can_instantiate():
		return
	var link: Node = script.new()
	link.name = "Link"
	add_child(link)
