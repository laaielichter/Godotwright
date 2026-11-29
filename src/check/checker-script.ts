import { IGNORE_WARNINGS } from "./script-warnings.js";

/**
 * GDScript that Godot runs headless to load every script and scene of the
 * project, and to compile every .gdshader (load() alone does not compile a shader; get_rid() makes the headless
 * renderer run Godot's shader compiler). Errors go to stderr; markers tell which file was being loaded.
 */
export const CHECKER_SCRIPT = `extends SceneTree
# Godot compiles this script with the project's warning settings, and one set to error would stop the check.
${IGNORE_WARNINGS}

const MARKER: String = "GODOTWRIGHT"


func _initialize() -> void:
	var scripts: PackedStringArray = PackedStringArray()
	var scenes: PackedStringArray = PackedStringArray()
	var shaders: PackedStringArray = PackedStringArray()
	_collect("res://", scripts, scenes, shaders)
	printerr(MARKER + "_TOTAL " + str(scripts.size() + scenes.size() + shaders.size()))
	for path: String in scripts:
		printerr(MARKER + "_BEGIN " + path)
		var _script: Resource = ResourceLoader.load(path, "", ResourceLoader.CACHE_MODE_IGNORE)
		printerr(MARKER + "_END " + path)
	for path: String in scenes:
		printerr(MARKER + "_BEGIN " + path)
		var packed: PackedScene = ResourceLoader.load(path) as PackedScene
		if packed == null:
			printerr("ERROR: Failed to load scene: " + path)
		elif INSTANTIATE:
			var node: Node = packed.instantiate()
			if node == null:
				printerr("ERROR: Failed to instantiate scene: " + path)
			else:
				node.free()
		printerr(MARKER + "_END " + path)
	for path: String in shaders:
		printerr(MARKER + "_SHADER " + path)
		var shader: Shader = ResourceLoader.load(path, "", ResourceLoader.CACHE_MODE_IGNORE) as Shader
		if shader == null:
			printerr("ERROR: Failed to load shader: " + path)
		else:
			var _rid: RID = shader.get_rid()
		printerr(MARKER + "_END " + path)
	printerr(MARKER + "_DONE " + str(scripts.size()) + " " + str(scenes.size()) + " " + str(shaders.size()))
	quit(0)


func _collect(dir: String, scripts: PackedStringArray, scenes: PackedStringArray, shaders: PackedStringArray) -> void:
	if dir != "res://" and FileAccess.file_exists(dir.path_join(".gdignore")):
		return
	for file: String in DirAccess.get_files_at(dir):
		var path: String = dir.path_join(file)
		var ext: String = file.get_extension()
		if ext == "gd":
			scripts.append(path)
		elif ext == "tscn" or ext == "scn":
			scenes.append(path)
		elif ext == "gdshader":
			shaders.append(path)
	for sub: String in DirAccess.get_directories_at(dir):
		if not sub.begins_with(".") and not EXCLUDE.has(dir.path_join(sub)):
			_collect(dir.path_join(sub), scripts, scenes, shaders)
`;

/** The res:// folder an exclude argument names: "addons/" and "res://addons" both give "res://addons". */
export function excludePath(path: string): string {
  return `res://${path.replace(/^res:\/\//, "").replace(/^\/+|\/+$/g, "")}`;
}

/** Fills in the settings the checker reads as constants. */
export function checkerSource(options: { instantiate: boolean; exclude: string[] }): string {
  const exclude = options.exclude.map((p) => JSON.stringify(excludePath(p))).join(", ");
  // A replacer function, so "$" sequences in folder names are inserted as written.
  return CHECKER_SCRIPT.replace(
    'const MARKER: String = "GODOTWRIGHT"\n',
    () => `const MARKER: String = "GODOTWRIGHT"\nconst INSTANTIATE: bool = ${options.instantiate}\nconst EXCLUDE: Array[String] = [${exclude}]\n`,
  );
}
