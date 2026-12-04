@tool
extends EditorPlugin
## Godotwright Live: registers the GodotwrightLive autoload (boot.gd), which starts the live link in games run from
## the editor. A release export carries the addon's scripts, but boot.gd starts nothing there.

const AUTOLOAD := "GodotwrightLive"
const BOOT := "res://addons/godotwright_live/boot.gd"


func _enable_plugin() -> void:
	if not ProjectSettings.has_setting("autoload/" + AUTOLOAD):
		add_autoload_singleton(AUTOLOAD, BOOT)


func _disable_plugin() -> void:
	if str(ProjectSettings.get_setting("autoload/" + AUTOLOAD, "")).ends_with(BOOT):
		remove_autoload_singleton(AUTOLOAD)
