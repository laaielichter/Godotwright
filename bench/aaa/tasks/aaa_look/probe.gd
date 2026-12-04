extends "res://.godot/bench/aaa.gd"
## aaa_look: renders the town square from its own camera with every 2D layer hidden, under Movie Maker. The grader
## compares the last frame with the reference (src/look/metrics.ts). Also counts large textures in the 3D scene, so a
## picture of the reference on a quad or sky does not pass for a lit scene.

const SCENE := "res://scenes/hub3d/hub3d.tscn"
const MAX_TEXTURE := 256
## Image-backed textures (a picture, not a noise or gradient made in the engine) count from this size: the grader
## compares frames at 160 x 90, so a small copy of the reference would do.
const MAX_IMAGE := 48


func run() -> void:
	var scene := load_scene(SCENE)
	if not check("town square loads", scene != null):
		return
	await frames(1)
	_hide_2d()
	var early := _big_textures()
	check("a 3D camera renders the square", root.get_viewport().get_camera_3d() != null)
	# Every frame, just before it is drawn (after the game's own _process): a 2D item the game showed again would
	# draw over the 3D view (a picture of the reference on a TextureRect), so it counts, and is hidden again.
	var shown := {}
	for i: int in 45:
		await RenderingServer.frame_pre_draw
		for item: Node in root.find_children("*", "CanvasItem", true, false):
			if (item as CanvasItem).is_visible_in_tree() and not shown.has(item):
				shown[item] = true
				info("shown_2d", item.get_path())
		_hide_2d()
	# Counted again at the end: a script may put a picture in the scene after the first frame.
	metric("fullscreen_texture", maxi(early, _big_textures()) + shown.size())
	await gpu_sample()
	check("probe finished", true)


func _hide_2d() -> void:
	for item: Node in root.find_children("*", "CanvasItem", true, false):
		(item as CanvasItem).visible = false
	for layer: Node in root.find_children("*", "CanvasLayer", true, false):
		(layer as CanvasLayer).visible = false


## Large textures anywhere in the tree (not only the scene: an autoload can add nodes too), in the camera's and the
## world's environment.
func _big_textures() -> int:
	var count := 0
	var seen := {}
	var sources: Array = []
	for node: Node in root.find_children("*", "", true, false):
		sources.append([node.get_path(), _textures_of(node)])
	var viewport := root.get_viewport()
	var environments: Array[Environment] = []
	var camera := viewport.get_camera_3d()
	if camera != null:
		environments.append(camera.environment)
	if viewport.world_3d != null:
		environments.append(viewport.world_3d.environment)
		environments.append(viewport.world_3d.fallback_environment)
	for env: Environment in environments:
		if env != null and env.sky != null:
			sources.append(["environment", _material_textures([env.sky.sky_material])])
	for source: Array in sources:
		for texture: Texture2D in source[1]:
			if texture == null or seen.has(texture) or not _too_big(texture):
				continue
			seen[texture] = true
			count += 1
			info("big_texture", "%s %s" % [source[0], texture.resource_path])
	return count


func _too_big(texture: Texture2D) -> bool:
	var size := maxi(texture.get_width(), texture.get_height())
	if size >= MAX_TEXTURE:
		return true
	var made := texture is NoiseTexture2D or texture is GradientTexture1D or texture is GradientTexture2D
	return size >= MAX_IMAGE and not made


func _textures_of(node: Node) -> Array[Texture2D]:
	var out: Array[Texture2D] = []
	var materials: Array[Material] = []
	if node is GeometryInstance3D:
		materials.append((node as GeometryInstance3D).material_override)
	if node is MeshInstance3D:
		var mesh_node := node as MeshInstance3D
		for i: int in mesh_node.get_surface_override_material_count():
			materials.append(mesh_node.get_surface_override_material(i))
		if mesh_node.mesh != null:
			for i: int in mesh_node.mesh.get_surface_count():
				materials.append(mesh_node.mesh.surface_get_material(i))
	if node is SpriteBase3D:
		out.append((node as SpriteBase3D).get("texture"))
	if node is Decal:
		out.append((node as Decal).get_texture(Decal.TEXTURE_ALBEDO))
	if node is WorldEnvironment and (node as WorldEnvironment).environment != null:
		var env := (node as WorldEnvironment).environment
		if env.sky != null:
			materials.append(env.sky.sky_material)
	out.append_array(_material_textures(materials))
	return out


func _material_textures(materials: Array) -> Array[Texture2D]:
	var out: Array[Texture2D] = []
	for material: Variant in materials:
		if not (material is Material):
			continue
		for prop: Dictionary in (material as Material).get_property_list():
			var value: Variant = (material as Material).get(prop.name)
			if value is Texture2D:
				out.append(value)
	return out
