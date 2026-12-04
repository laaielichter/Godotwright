extends "res://.godot/bench/aaa.gd"
## aaa_look: renders the town square from its own camera with every 2D layer hidden, under Movie Maker. The grader
## compares the last frame with the reference (src/look/metrics.ts). Also counts large textures in the 3D scene, so a
## picture of the reference on a quad or sky does not pass for a lit scene.

const SCENE := "res://scenes/hub3d/hub3d.tscn"
const MAX_TEXTURE := 256


func run() -> void:
	var scene := load_scene(SCENE)
	if not check("town square loads", scene != null):
		return
	await frames(1)
	for item: Node in root.find_children("*", "CanvasItem", true, false):
		(item as CanvasItem).visible = false
	for layer: Node in root.find_children("*", "CanvasLayer", true, false):
		(layer as CanvasLayer).visible = false
	metric("fullscreen_texture", _big_textures(scene))
	check("a 3D camera renders the square", root.get_viewport().get_camera_3d() != null)
	await frames(45)
	await gpu_sample()
	check("probe finished", true)


func _big_textures(scene: Node) -> int:
	var count := 0
	var seen := {}
	for node: Node in scene.find_children("*", "", true, false):
		for texture: Texture2D in _textures_of(node):
			if texture != null and not seen.has(texture) and maxi(texture.get_width(), texture.get_height()) >= MAX_TEXTURE:
				seen[texture] = true
				count += 1
				info("big_texture", "%s %s" % [node.get_path(), texture.resource_path])
	return count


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
	for material: Material in materials:
		if material == null:
			continue
		for prop: Dictionary in material.get_property_list():
			var value: Variant = material.get(prop.name)
			if value is Texture2D:
				out.append(value)
	return out
