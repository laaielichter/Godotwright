extends RefCounted
## Godotwright look passes (godot_look): renders what the camera sees three ways and writes the pictures as PNGs.
##   beauty:     the frame as the player sees it.
##   id:         every measured object in a flat colour of its own (unshaded, no fog, tonemap off), the rest grey and
##               the background black: which object owns each pixel.
##   silhouette: the measured objects alone (in batches whose screen boxes do not overlap), so the share hidden behind
##               other things is known.
##   no-shadow:  the beauty frame again with every light's shadow off, for the contact-shadow check.
## It also reports, per object, its world box, what is under it, its material colour and texture size, and the
## environment and lights. The TypeScript side (src/look/look.ts) reads the pictures and does the pixel work.
##
## Written by Godotwright. Copied to res://.godot/godotwright/ for a run, or into res://addons/godotwright_live/.

const ID_LAYER := 1 << 19
const OTHER := Color8(128, 128, 128)
const BACKGROUND := Color(0, 0, 0)
const MAX_TRIANGLES := 30000
const ID_SHADER_2D := "shader_type canvas_item;\nrender_mode unshaded;\nuniform vec4 id_color : source_color;\nvoid fragment() {\n\tvec4 c = texture(TEXTURE, UV) * COLOR;\n\tCOLOR = vec4(id_color.rgb, id_color.a * step(0.5, c.a));\n}\n"

var _restore: Array = []


## The renderer of this run. Before Godot 4.4 the server does not say: Compatibility is the one without a RenderingDevice.
static func rendering_method() -> String:
	if RenderingServer.has_method("get_current_rendering_method"):
		return RenderingServer.call("get_current_rendering_method")
	return "gl_compatibility" if RenderingServer.get_rendering_device() == null else str(ProjectSettings.get_setting("rendering/renderer/rendering_method"))


## The colour of measured object i (0-based): r, g and b from 0, 128 and 255, never black or the grey of the rest.
static func id_color(i: int) -> Color:
	var n := 0
	for code in range(1, 27):
		var r := code % 3
		var g := (code / 3) % 3
		var b := (code / 9) % 3
		if r == 1 and g == 1 and b == 1:
			continue
		if n == i:
			var level := [0, 128, 255]
			return Color8(level[r], level[g], level[b])
		n += 1
	return OTHER


func run(tree: SceneTree, scene: Node, options: Dictionary) -> Dictionary:
	var out_dir := str(options.get("out", ""))
	var max_nodes := clampi(int(options.get("max_nodes", 24)), 1, 24)
	var globs: Array = options.get("nodes", [])
	var vp: Viewport = tree.root
	var was_paused := tree.paused
	tree.paused = true
	var cam3 := vp.get_camera_3d()
	var is3d := cam3 != null
	var size := vp.get_visible_rect().size
	var report := {"ok": true, "width": int(size.x), "height": int(size.y), "renderer": rendering_method(), "adapter": RenderingServer.get_video_adapter_name(), "mode": "3d" if is3d else "2d", "images": {}}
	var beauty := await _grab(vp)
	beauty.save_png(out_dir.path_join("beauty.png"))
	report.images["beauty"] = "beauty.png"
	if is3d:
		report["environment"] = _environment(vp, cam3)
		report["lights"] = _lights(tree, scene)
	var nodes := _candidates_3d(scene, cam3, vp, globs, max_nodes) if is3d else _candidates_2d(scene, vp, globs, max_nodes)
	var facts: Array = []
	for i in nodes.size():
		var n: Node = nodes[i]
		var f := _facts_3d(n, i, cam3, vp, scene) if is3d else _facts_2d(n, i, scene)
		facts.append(f)
	report["nodes"] = facts
	if nodes.is_empty():
		tree.paused = was_paused
		return report
	if is3d:
		await _id_passes_3d(tree, vp, cam3, nodes, facts, out_dir, report)
		if bool(options.get("shadows", true)):
			await _shadow_pass(tree, vp, out_dir, report)
	else:
		await _id_passes_2d(tree, vp, nodes, facts, out_dir, report)
	tree.paused = was_paused
	return report


func _grab(vp: Viewport) -> Image:
	# Two frames: the one in flight was drawn before the change.
	await RenderingServer.frame_post_draw
	await RenderingServer.frame_post_draw
	return vp.get_texture().get_image()


func _rel(scene: Node, n: Node) -> String:
	if n == scene:
		return "."
	return str(scene.get_path_to(n)) if scene.is_ancestor_of(n) else str(n.get_path())


func _matches(scene: Node, n: Node, globs: Array) -> bool:
	if globs.is_empty():
		return true
	var path := _rel(scene, n)
	for g: Variant in globs:
		var pattern := str(g)
		if n.name.match(pattern) or path.match(pattern) or path.ends_with("/" + pattern):
			return true
	return false


func _environment(vp: Viewport, cam: Camera3D) -> Dictionary:
	var env: Environment = cam.environment
	if env == null and vp.get_world_3d() != null:
		env = vp.get_world_3d().environment
		if env == null:
			env = vp.get_world_3d().fallback_environment
	if env == null:
		return {"present": false}
	return {
		"present": true,
		"background": env.background_mode,
		"tonemap": env.tonemap_mode,
		"exposure": env.tonemap_exposure,
		"white": env.tonemap_white,
		"glow": env.glow_enabled,
		"sdfgi": env.sdfgi_enabled,
		"ssao": env.ssao_enabled,
		"ssil": env.ssil_enabled,
		"fog": env.fog_enabled,
		"volumetric_fog": env.volumetric_fog_enabled,
		"ambient_source": env.ambient_light_source,
		"ambient_energy": env.ambient_light_energy,
		"adjustments": env.adjustment_enabled,
		"brightness": env.adjustment_brightness if env.adjustment_enabled else 1.0,
	}


func _lights(tree: SceneTree, scene: Node) -> Array:
	var out: Array = []
	for n: Node in tree.root.find_children("*", "Light3D", true, false):
		var l := n as Light3D
		out.append({"path": _rel(scene, l), "class": l.get_class(), "energy": l.light_energy, "shadow": l.shadow_enabled, "visible": l.is_visible_in_tree(), "color": l.light_color.to_html(false)})
	return out


## The screen box of a world box, clamped to the frame, as [x0, y0, x1, y1]; empty when it is behind the camera.
## Edges that cross the camera plane are cut there, so a floor that runs under the camera still reaches the frame edge.
func _screen_box(cam: Camera3D, vp: Viewport, box: AABB) -> Array:
	var size := vp.get_visible_rect().size
	var view := cam.global_transform.affine_inverse()
	var near := cam.near * 1.01
	var lo := Vector2(INF, INF)
	var hi := Vector2(-INF, -INF)
	var any := false
	var points: Array[Vector3] = []
	for i in 8:
		var a := box.get_endpoint(i)
		var da := -(view * a).z
		if da >= near:
			points.append(a)
		for j in range(i + 1, 8):
			var b := box.get_endpoint(j)
			# Only the 12 edges: corners that differ in one axis.
			var diff := (a - b).abs()
			var axes := int(diff.x > 0.0) + int(diff.y > 0.0) + int(diff.z > 0.0)
			if axes != 1:
				continue
			var db := -(view * b).z
			if (da >= near) == (db >= near):
				continue
			points.append(a.lerp(b, (near - da) / (db - da)))
	for p: Vector3 in points:
		var s := cam.unproject_position(p)
		lo = lo.min(s)
		hi = hi.max(s)
		any = true
	if not any:
		return []
	var x0 := clampf(lo.x, 0, size.x)
	var y0 := clampf(lo.y, 0, size.y)
	var x1 := clampf(hi.x, 0, size.x)
	var y1 := clampf(hi.y, 0, size.y)
	if x1 - x0 < 1.0 or y1 - y0 < 1.0:
		return []
	return [int(x0), int(y0), int(ceil(x1)), int(ceil(y1))]


func _geometry(root: Node) -> Array:
	var out: Array = root.find_children("*", "GeometryInstance3D", true, false)
	if root is GeometryInstance3D:
		out.push_front(root)
	return out


func _candidates_3d(scene: Node, cam: Camera3D, vp: Viewport, globs: Array, max_nodes: int) -> Array:
	var scored: Array = []
	for n: Node in _geometry(scene):
		var gi := n as GeometryInstance3D
		if not gi.is_visible_in_tree() or (gi.layers & cam.cull_mask) == 0 or not _matches(scene, gi, globs):
			continue
		var box := gi.global_transform * gi.get_aabb()
		if box.size == Vector3.ZERO:
			continue
		var sb := _screen_box(cam, vp, box)
		if sb.is_empty() and globs.is_empty():
			continue
		var area := 0.0 if sb.is_empty() else float((sb[2] - sb[0]) * (sb[3] - sb[1]))
		scored.append([area, gi])
	scored.sort_custom(func(a: Array, b: Array) -> bool: return a[0] > b[0])
	return scored.slice(0, max_nodes).map(func(s: Array) -> Node: return s[1])


func _candidates_2d(scene: Node, vp: Viewport, globs: Array, max_nodes: int) -> Array:
	var scored: Array = []
	var frame := vp.get_visible_rect()
	for n: Node in scene.find_children("*", "CanvasItem", true, false):
		var item := n as CanvasItem
		if not item.is_visible_in_tree() or not _matches(scene, item, globs):
			continue
		var r := _rect_2d(item)
		if r.size == Vector2.ZERO:
			continue
		var on := r.intersection(frame)
		if on.size == Vector2.ZERO and globs.is_empty():
			continue
		scored.append([on.get_area(), item])
	scored.sort_custom(func(a: Array, b: Array) -> bool: return a[0] > b[0])
	return scored.slice(0, max_nodes).map(func(s: Array) -> Node: return s[1])


## Where a 2D item is drawn on screen; zero for items this pass does not know how to measure.
func _rect_2d(item: CanvasItem) -> Rect2:
	var local := Rect2()
	if item is Control:
		local = Rect2(Vector2.ZERO, (item as Control).size)
		if item is Container or (item is Control and item.get_class() == "Control"):
			return Rect2()
	elif item is Sprite2D:
		local = (item as Sprite2D).get_rect()
	elif item is Polygon2D:
		var poly := (item as Polygon2D).polygon
		if poly.is_empty():
			return Rect2()
		local = Rect2(poly[0], Vector2.ZERO)
		for p: Vector2 in poly:
			local = local.expand(p)
		local.position += (item as Polygon2D).offset
	elif item is TileMapLayer:
		var layer := item as TileMapLayer
		if layer.tile_set == null:
			return Rect2()
		var used := layer.get_used_rect()
		var tile := Vector2(layer.tile_set.tile_size)
		local = Rect2(Vector2(used.position) * tile - tile * 0.5, Vector2(used.size) * tile)
	else:
		return Rect2()
	var xf := item.get_global_transform_with_canvas()
	return xf * local


func _box_dict(box: AABB) -> Dictionary:
	return {"x": box.position.x, "y": box.position.y, "z": box.position.z, "w": box.size.x, "h": box.size.y, "d": box.size.z}


func _facts_3d(n: Node, i: int, cam: Camera3D, vp: Viewport, scene: Node) -> Dictionary:
	var gi := n as GeometryInstance3D
	var box := gi.global_transform * gi.get_aabb()
	var c := id_color(i)
	var f := {"path": _rel(scene, gi), "name": str(gi.name), "class": gi.get_class(), "id": [c.r8, c.g8, c.b8], "box": _box_dict(box), "screen": _screen_box(cam, vp, box), "cast_shadow": gi.cast_shadow != GeometryInstance3D.SHADOW_CASTING_SETTING_OFF}
	# What is right under it: the highest top of another object below its bottom, over the same ground.
	var best := -INF
	var under := ""
	for other: Node in _geometry(scene):
		var o := other as GeometryInstance3D
		if o == gi or o.is_ancestor_of(gi) or gi.is_ancestor_of(o) or not o.is_visible_in_tree():
			continue
		var ob := o.global_transform * o.get_aabb()
		if ob.size == Vector3.ZERO:
			continue
		var overlap_x := minf(box.end.x, ob.end.x) - maxf(box.position.x, ob.position.x)
		var overlap_z := minf(box.end.z, ob.end.z) - maxf(box.position.z, ob.position.z)
		if overlap_x <= 0.0 or overlap_z <= 0.0:
			continue
		var top := ob.end.y
		if top <= box.position.y + 0.05 and top > best:
			best = top
			under = _rel(scene, o)
	if under != "":
		f["below"] = {"node": under, "gap": box.position.y - best}
		# The band under it on screen: its footprint, a quarter wider, at the height of what it stands over.
		# Where its shadow falls: the footprint, a quarter wider, stretched away from the sun as far as it is tall.
		var grow := Vector3(box.size.x * 0.25, 0, box.size.z * 0.25)
		var foot := AABB(Vector3(box.position.x, best, box.position.z) - grow, Vector3(box.size.x, 0.001, box.size.z) + grow * 2.0)
		var sun := _sun(scene)
		if sun != null:
			var d := -sun.global_transform.basis.z
			if d.y < -0.1:
				var reach := Vector3(d.x, 0, d.z) / -d.y * minf(box.size.y, 3.0 * maxf(box.size.x, box.size.z))
				foot = foot.merge(AABB(foot.position + reach, foot.size))
		f["band"] = _screen_box(cam, vp, foot)
	if gi is MeshInstance3D:
		var mi := gi as MeshInstance3D
		var mat: Material = mi.material_override
		if mat == null and mi.mesh != null and mi.mesh.get_surface_count() > 0:
			mat = mi.get_active_material(0)
		if mat is BaseMaterial3D:
			var bm := mat as BaseMaterial3D
			f["albedo"] = bm.albedo_color.to_html(false)
			if bm.albedo_texture != null:
				f["texture"] = [bm.albedo_texture.get_width(), bm.albedo_texture.get_height()]
		if mi.mesh != null:
			f["area"] = _area(mi)
	return f


## The main sun: the first visible DirectionalLight3D that casts shadows.
func _sun(scene: Node) -> DirectionalLight3D:
	for n: Node in scene.get_tree().root.find_children("*", "DirectionalLight3D", true, false):
		var l := n as DirectionalLight3D
		if l.is_visible_in_tree() and l.shadow_enabled:
			return l
	return null


## The surface area of a mesh in square metres, in world scale (every n-th triangle of a big mesh, scaled up).
func _area(mi: MeshInstance3D) -> float:
	var faces := mi.mesh.get_faces()
	var count := faces.size() / 3
	if count == 0:
		return 0.0
	var stride := maxi(1, count / MAX_TRIANGLES)
	var basis := mi.global_transform.basis
	var total := 0.0
	var t := 0
	while t < count:
		var a := basis * faces[t * 3]
		var b := basis * faces[t * 3 + 1]
		var c := basis * faces[t * 3 + 2]
		total += (b - a).cross(c - a).length() * 0.5
		t += stride
	return total * stride


func _facts_2d(n: Node, i: int, scene: Node) -> Dictionary:
	var item := n as CanvasItem
	var r := _rect_2d(item)
	var c := id_color(i)
	return {"path": _rel(scene, item), "name": str(item.name), "class": item.get_class(), "id": [c.r8, c.g8, c.b8], "screen": [int(r.position.x), int(r.position.y), int(ceil(r.end.x)), int(ceil(r.end.y))]}


func _unshaded(c: Color) -> StandardMaterial3D:
	var m := StandardMaterial3D.new()
	m.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
	m.albedo_color = c
	m.disable_fog = true
	m.disable_receive_shadows = true
	return m


func _id_passes_3d(tree: SceneTree, vp: Viewport, cam: Camera3D, nodes: Array, facts: Array, out_dir: String, report: Dictionary) -> void:
	var other := _unshaded(OTHER)
	var flat := Environment.new()
	flat.background_mode = Environment.BG_COLOR
	flat.background_color = BACKGROUND
	flat.tonemap_mode = Environment.TONE_MAPPER_LINEAR
	flat.tonemap_exposure = 1.0
	flat.ambient_light_source = Environment.AMBIENT_SOURCE_DISABLED
	var geometry := _geometry(tree.root)
	for n: Node in geometry:
		var gi := n as GeometryInstance3D
		_restore.append([gi, "material_override", gi.material_override])
		_restore.append([gi, "layers", gi.layers])
		gi.material_override = other
	for i in nodes.size():
		(nodes[i] as GeometryInstance3D).material_override = _unshaded(id_color(i))
	_restore.append([cam, "environment", cam.environment])
	_restore.append([cam, "attributes", cam.attributes])
	_restore.append([cam, "cull_mask", cam.cull_mask])
	for w: Node in tree.root.find_children("*", "WorldEnvironment", true, false):
		_restore.append([w, "camera_attributes", (w as WorldEnvironment).camera_attributes])
		(w as WorldEnvironment).camera_attributes = null
	for prop: String in ["msaa_3d", "screen_space_aa", "use_taa", "use_debanding", "scaling_3d_scale"]:
		_restore.append([vp, prop, vp.get(prop)])
	cam.environment = flat
	cam.attributes = null
	vp.msaa_3d = Viewport.MSAA_DISABLED
	vp.screen_space_aa = Viewport.SCREEN_SPACE_AA_DISABLED
	vp.use_taa = false
	vp.use_debanding = false
	vp.scaling_3d_scale = 1.0
	var id_image := await _grab(vp)
	id_image.save_png(out_dir.path_join("id.png"))
	report.images["id"] = "id.png"
	# Silhouettes: objects whose screen boxes do not overlap share a pass.
	var groups: Array = []
	for i in nodes.size():
		var sb: Array = facts[i].screen
		var placed := false
		for g: Array in groups:
			var free := true
			for j: int in g:
				var other_box: Array = facts[j].screen
				if sb.is_empty() or other_box.is_empty() or (sb[0] <= other_box[2] + 2 and other_box[0] <= sb[2] + 2 and sb[1] <= other_box[3] + 2 and other_box[1] <= sb[3] + 2):
					free = false
					break
			if free:
				g.append(i)
				placed = true
				break
		if not placed:
			groups.append([i])
	cam.cull_mask = ID_LAYER
	var passes: Array = []
	for k in groups.size():
		var g: Array = groups[k]
		for i: int in g:
			(nodes[i] as GeometryInstance3D).layers = ID_LAYER
		var sil := await _grab(vp)
		var file := "silhouette_%d.png" % k
		sil.save_png(out_dir.path_join(file))
		passes.append({"file": file, "nodes": g})
		for i: int in g:
			var gi := nodes[i] as GeometryInstance3D
			for r: Array in _restore:
				if r[0] == gi and r[1] == "layers":
					gi.layers = r[2]
					break
	report.images["silhouettes"] = passes
	_undo()


func _shadow_pass(_tree: SceneTree, vp: Viewport, out_dir: String, report: Dictionary) -> void:
	var lights: Array = []
	for n: Node in vp.find_children("*", "Light3D", true, false):
		var l := n as Light3D
		if l.shadow_enabled and l.is_visible_in_tree():
			lights.append(l)
	if lights.is_empty():
		return
	for l: Light3D in lights:
		l.shadow_enabled = false
	var image := await _grab(vp)
	image.save_png(out_dir.path_join("noshadow.png"))
	report.images["noshadow"] = "noshadow.png"
	for l: Light3D in lights:
		l.shadow_enabled = true


func _id_passes_2d(tree: SceneTree, vp: Viewport, nodes: Array, _facts: Array, out_dir: String, report: Dictionary) -> void:
	var shader := Shader.new()
	shader.code = ID_SHADER_2D
	var materials := {}
	for n: Node in tree.root.find_children("*", "CanvasItem", true, false):
		var item := n as CanvasItem
		_restore.append([item, "material", item.material])
		var m := ShaderMaterial.new()
		m.shader = shader
		m.set_shader_parameter("id_color", OTHER)
		item.material = m
		materials[item] = m
	for i in nodes.size():
		(materials[nodes[i]] as ShaderMaterial).set_shader_parameter("id_color", id_color(i))
	var clear := RenderingServer.get_default_clear_color()
	RenderingServer.set_default_clear_color(BACKGROUND)
	var id_image := await _grab(vp)
	id_image.save_png(out_dir.path_join("id.png"))
	report.images["id"] = "id.png"
	# One silhouette pass per object: the others are drawn fully transparent.
	var passes: Array = []
	for item: CanvasItem in materials.keys():
		(materials[item] as ShaderMaterial).set_shader_parameter("id_color", Color(0, 0, 0, 0))
	for i in nodes.size():
		(materials[nodes[i]] as ShaderMaterial).set_shader_parameter("id_color", id_color(i))
		var sil := await _grab(vp)
		var file := "silhouette_%d.png" % i
		sil.save_png(out_dir.path_join(file))
		passes.append({"file": file, "nodes": [i]})
		(materials[nodes[i]] as ShaderMaterial).set_shader_parameter("id_color", Color(0, 0, 0, 0))
	report.images["silhouettes"] = passes
	RenderingServer.set_default_clear_color(clear)
	_undo()


func _undo() -> void:
	for i in range(_restore.size() - 1, -1, -1):
		var r: Array = _restore[i]
		var target: Object = r[0]
		if is_instance_valid(target):
			target.set(r[1], r[2])
	_restore.clear()
