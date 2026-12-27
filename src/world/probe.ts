import { IGNORE_WARNINGS } from "../check/script-warnings.js";

/**
 * The GDScript that reads the geometry of a running scene for the world audit: every visible mesh in the scene's 3D
 * world (MeshInstance3D, MultiMeshInstance3D, GridMap, CSG) with its place, and how much of its surface has a collider.
 * It writes the triangles of each mesh once, as floats, and the rest as JSON. Nothing in the project changes.
 */
export const WORLD_MARK = "GODOTWRIGHT_WORLD";

export interface ProbeOptions {
  scene: string;
  /** Process frames to run first, so what code builds is there. */
  frames: number;
  /** Absolute paths of the two files it writes. */
  json: string;
  data: string;
  maxInstances: number;
  maxTriangles: number;
}

export function probeScript(o: ProbeOptions): string {
  return `extends SceneTree
${IGNORE_WARNINGS}

const MARK: String = "${WORLD_MARK}"
const SCENE: String = ${JSON.stringify(o.scene)}
const FRAMES: int = ${o.frames}
const JSON_FILE: String = ${JSON.stringify(o.json)}
const DATA_FILE: String = ${JSON.stringify(o.data)}
const MAX_INSTANCES: int = ${o.maxInstances}
const MAX_TRIANGLES: int = ${o.maxTriangles}
## Points tried per mesh when looking for a collider on its surface.
const SAMPLES: int = 12
## How long the navigation map may take to be ready, in real time.
const NAV_WAIT_MS: int = 20000
const MAX_POLYGONS: int = 100000
const MAX_THINGS: int = 300

var _meshes: Array[Dictionary] = []
var _faces: Array[PackedVector3Array] = []
var _index: Dictionary = {}
var _instances: Array[Dictionary] = []
var _movers: int = 0
var _dropped: int = 0
var _too_big: int = 0
## MultiMeshes left out: without a window Godot keeps no instance transforms (they all read as the origin).
var _blind: int = 0
var _loose: bool = false
var _world: World3D = null
## Polygons of the navigation meshes: their corners, the region each is in, and the polygon it is joined to.
var _nav_corners: Array[PackedVector3Array] = []
var _nav_region: Array[String] = []
var _nav_parent: PackedInt64Array = PackedInt64Array()
var _data: FileAccess = null
var _offset: int = 0
var _inside: Dictionary = {}
var _overlay: Dictionary = {}


func _initialize() -> void:
	_run()


func _run() -> void:
	await process_frame
	if change_scene_to_file(SCENE) != OK:
		_fail("the scene could not be loaded")
		return
	for i: int in range(FRAMES + 2):
		await process_frame
	await physics_frame
	await physics_frame
	if current_scene == null:
		_fail("the scene was gone after %d frames" % FRAMES)
		return
	_data = FileAccess.open(DATA_FILE, FileAccess.WRITE)
	if _data == null:
		_fail("cannot write %s" % DATA_FILE)
		return
	_world = root.find_world_3d()
	_walk(root, false, false)
	_data.close()
	var navigation: Dictionary = await _navigation()
	var out: FileAccess = FileAccess.open(JSON_FILE, FileAccess.WRITE)
	out.store_string(JSON.stringify({
		"meshes": _meshes, "instances": _instances, "movers": _movers, "dropped": _dropped, "too_big": _too_big, "blind": _blind,
		"double": OS.has_feature("double"), "scene": current_scene.name,
	}.merged({} if navigation.is_empty() else {"navigation": navigation})))
	out.close()
	print("%s ok" % MARK)
	quit()



## The islands of the navigation mesh and what stands on them. Polygons that share an edge are one island; whether one
## can be reached from another is what Godot's own path search says, links and edge connections included.
func _navigation() -> Dictionary:
	var map: RID = _world.navigation_map
	var regions: Array[NavigationRegion3D] = []
	for node: Node in root.find_children("*", "NavigationRegion3D", true, false):
		var region: NavigationRegion3D = node as NavigationRegion3D
		if region.enabled and region.navigation_mesh != null and region.get_navigation_map() == map and region.navigation_mesh.get_polygon_count() > 0:
			regions.append(region)
	if regions.is_empty():
		return {}
	if not await _nav_ready(map, regions):
		return {"late": true}
	var corner_ids: Dictionary = {}
	var edges: Dictionary = {}
	for region: NavigationRegion3D in regions:
		var points: PackedVector3Array = region.navigation_mesh.get_vertices()
		var ids: PackedInt64Array = PackedInt64Array()
		for i: int in range(points.size()):
			points[i] = region.global_transform * points[i]
			var key: Vector3i = Vector3i((points[i] * 50.0).round())
			if not corner_ids.has(key):
				corner_ids[key] = corner_ids.size()
			ids.append(corner_ids[key])
		for p: int in range(mini(region.navigation_mesh.get_polygon_count(), MAX_POLYGONS - _nav_corners.size())):
			var polygon: PackedInt32Array = region.navigation_mesh.get_polygon(p)
			var corners: PackedVector3Array = PackedVector3Array()
			var number: int = _nav_corners.size()
			_nav_parent.append(number)
			for i: int in range(polygon.size()):
				corners.append(points[polygon[i]])
				var a: int = ids[polygon[i]]
				var b: int = ids[polygon[(i + 1) % polygon.size()]]
				var edge: int = (mini(a, b) << 32) | maxi(a, b)
				if edges.has(edge):
					_nav_parent[_nav_top(number)] = _nav_top(edges[edge])
				edges[edge] = number
			_nav_corners.append(corners)
			_nav_region.append(str(_path(region)))
	var islands: Array[Dictionary] = []
	var island_of: Dictionary = {}
	for p: int in range(_nav_corners.size()):
		var top: int = _nav_top(p)
		if not island_of.has(top):
			island_of[top] = islands.size()
			islands.append({"area": 0.0, "largest": 0.0, "center": Vector3.ZERO, "region": _nav_region[p]})
		var island: Dictionary = islands[island_of[top]]
		var corners: PackedVector3Array = _nav_corners[p]
		var area: float = 0.0
		var middle: Vector3 = Vector3.ZERO
		for i: int in range(corners.size()):
			middle += corners[i] / corners.size()
			if i >= 2:
				area += (corners[i] - corners[0]).cross(corners[i - 1] - corners[0]).length() / 2.0
		island["area"] += area
		if area > island["largest"]:
			island["largest"] = area
			island["center"] = middle
	var things: Array[Dictionary] = []
	var start: int = -1
	var player: String = ""
	for node: Node in root.find_children("*", "Node3D", true, false):
		if things.size() >= MAX_THINGS:
			break
		var body: Node3D = node as Node3D
		var is_player: bool = body is CharacterBody3D and (body.is_in_group("player") or body.is_in_group("Player") or str(body.name).to_lower().begins_with("player"))
		# A plain node that only asks for paths (a helper that draws them) is not somebody who walks.
		var agent: bool = not body.find_children("*", "NavigationAgent3D", false, false).is_empty() and (body is PhysicsBody3D or not body.find_children("*", "VisualInstance3D", true, false).is_empty())
		if not agent and not is_player and not body is Area3D:
			continue
		var at: Vector3 = body.global_position
		var near: Vector3 = NavigationServer3D.map_get_closest_point(map, at)
		var on: int = island_of[_nav_top(_nav_polygon(near))]
		var aside: float = Vector2(at.x - near.x, at.z - near.z).length()
		if is_player and start < 0 and aside < 1.0 and absf(at.y - near.y) < 3.0:
			start = on
			player = _path(body)
		if agent or body is Area3D:
			things.append({"path": _path(body), "kind": "agent" if agent else "area", "at": [at.x, at.y, at.z], "island": on, "aside": aside, "above": at.y - near.y})
	if start < 0:
		start = 0
		for i: int in range(islands.size()):
			if islands[i]["area"] > islands[start]["area"]:
				start = i
	var out: Array[Dictionary] = []
	for i: int in range(islands.size()):
		var center: Vector3 = islands[i]["center"]
		out.append({
			"area": islands[i]["area"], "at": [center.x, center.y, center.z], "region": islands[i]["region"],
			"reached": i == start or _nav_leads(map, islands[start]["center"], center),
			"back": i == start or _nav_leads(map, center, islands[start]["center"]),
		})
	var facts: Dictionary = {"regions": regions.size(), "polygons": _nav_corners.size(), "islands": out, "start": start, "things": things}
	if player != "":
		facts["player"] = player
	return facts


## Waits until the map holds every region and link. Godot takes them in on a thread of its own (since 4.5), and this run
## goes faster than real time, so a number of frames says nothing: ask the server, and see it stay the same for a while.
func _nav_ready(map: RID, regions: Array[NavigationRegion3D]) -> bool:
	var parts: Array[Array] = []
	for region: NavigationRegion3D in regions:
		parts.append(["region_get_iteration_id", region.get_rid()])
	for node: Node in root.find_children("*", "NavigationLink3D", true, false):
		var link: NavigationLink3D = node as NavigationLink3D
		if link.enabled and NavigationServer3D.link_get_map(link.get_rid()) == map:
			parts.append(["link_get_iteration_id", link.get_rid()])
	var last: Array = []
	var quiet: int = 0
	var end: int = Time.get_ticks_msec() + NAV_WAIT_MS
	while Time.get_ticks_msec() < end:
		await physics_frame
		OS.delay_msec(5)
		var now: Array = [_nav_iteration("map_get_iteration_id", map)]
		for part: Array in parts:
			now.append(_nav_iteration(part[0], part[1]))
		quiet = quiet + 1 if now == last else 0
		last = now
		if quiet < 20 or now.has(0):
			continue
		var held: bool = true
		for region: NavigationRegion3D in regions:
			var mesh: NavigationMesh = region.navigation_mesh
			var corner: Vector3 = region.global_transform * mesh.get_vertices()[mesh.get_polygon(0)[0]]
			held = held and NavigationServer3D.map_get_closest_point(map, corner).distance_to(corner) < 0.5
		if held:
			return true
	return false


## How often the server has taken this in; -1 for a release that does not say.
func _nav_iteration(method: String, id: RID) -> int:
	return NavigationServer3D.call(method, id) if NavigationServer3D.has_method(method) else -1


func _nav_top(polygon: int) -> int:
	while _nav_parent[polygon] != polygon:
		_nav_parent[polygon] = _nav_parent[_nav_parent[polygon]]
		polygon = _nav_parent[polygon]
	return polygon


func _nav_leads(map: RID, from: Vector3, to: Vector3) -> bool:
	var path: PackedVector3Array = NavigationServer3D.map_get_path(map, from, to, false, 0xFFFFFFFF)
	return not path.is_empty() and path[path.size() - 1].distance_to(to) < 0.5


## The polygon a point of the mesh lies on.
func _nav_polygon(point: Vector3) -> int:
	var best: int = 0
	var least: float = INF
	for p: int in range(_nav_corners.size()):
		var corners: PackedVector3Array = _nav_corners[p]
		for i: int in range(2, corners.size()):
			var away: float = _nav_distance(point, corners[0], corners[i - 1], corners[i])
			if away < least:
				least = away
				best = p
		if least < 0.0001:
			break
	return best


func _nav_distance(point: Vector3, a: Vector3, b: Vector3, c: Vector3) -> float:
	var normal: Vector3 = (b - a).cross(c - a).normalized()
	var flat: Vector3 = point - normal * normal.dot(point - a)
	var inside: bool = normal.dot((b - a).cross(flat - a)) >= 0.0 and normal.dot((c - b).cross(flat - b)) >= 0.0 and normal.dot((a - c).cross(flat - c)) >= 0.0
	if inside:
		return flat.distance_to(point)
	var least: float = INF
	for side: Array in [[a, b], [b, c], [c, a]]:
		var from: Vector3 = side[0]
		var to: Vector3 = side[1]
		least = minf(least, Geometry3D.get_closest_point_to_segment(point, from, to).distance_to(point))
	return least


func _fail(why: String) -> void:
	print("%s error %s" % [MARK, why])
	quit(1)


func _walk(node: Node, dynamic: bool, loose: bool) -> void:
	if node is RigidBody3D or node is CharacterBody3D or node is VehicleBody3D or node is PhysicalBone3D:
		dynamic = true
		_movers += 1
	if node is Camera3D:
		dynamic = true
	# A script on a node with a few children moves them; one with many children built them.
	if node is Area3D or node is PathFollow3D or (node.get_script() != null and node != current_scene and node.get_child_count() <= 8):
		loose = true
	if node is GeometryInstance3D or node is GridMap:
		var spatial: Node3D = node as Node3D
		if spatial.is_visible_in_tree() and spatial.get_world_3d() == _world:
			_loose = loose
			_read(spatial, dynamic)
	for child: Node in node.get_children():
		_walk(child, dynamic, loose)


func _read(node: Node3D, dynamic: bool) -> void:
	if node is MeshInstance3D:
		var own: MeshInstance3D = node as MeshInstance3D
		if own.mesh != null and own.skin == null:
			var override: Material = own.material_override
			if override == null and own.get_surface_override_material_count() > 0:
				override = own.get_surface_override_material(0)
			_add(own, own.mesh, own.global_transform, dynamic, -1, override)
	elif node is MultiMeshInstance3D:
		var many: MultiMeshInstance3D = node as MultiMeshInstance3D
		if many.multimesh != null and many.multimesh.mesh != null and many.multimesh.transform_format == MultiMesh.TRANSFORM_3D:
			if DisplayServer.get_name() == "headless":
				_blind += 1
				return
			var count: int = many.multimesh.visible_instance_count
			if count < 0:
				count = many.multimesh.instance_count
			for i: int in range(count):
				_add(many, many.multimesh.mesh, many.global_transform * many.multimesh.get_instance_transform(i), dynamic, i, many.material_override)
	elif node is CSGShape3D:
		var shape: CSGShape3D = node as CSGShape3D
		if shape.is_root_shape():
			var made: Array = shape.get_meshes()
			if made.size() == 2 and made[1] is Mesh:
				var at: Transform3D = made[0]
				_add(shape, made[1] as Mesh, shape.global_transform * at, dynamic, -1, shape.material_override)
	elif node is GridMap:
		var grid: GridMap = node as GridMap
		var cells: Array = grid.get_meshes()
		for i: int in range(0, cells.size() - 1, 2):
			var at: Transform3D = cells[i]
			_add(grid, cells[i + 1] as Mesh, grid.global_transform * at, dynamic, i >> 1, null)


func _add(node: Node3D, mesh: Mesh, at: Transform3D, dynamic: bool, copy: int, override: Material) -> void:
	if mesh == null:
		return
	if _instances.size() >= MAX_INSTANCES:
		_dropped += 1
		return
	var id: int = _mesh_id(mesh)
	if id < 0:
		_too_big += 1
		return
	var b: Basis = at.basis
	var o: Vector3 = at.origin
	var item: Dictionary = {
		"path": _path(node), "mesh": id,
		"xform": [b.x.x, b.x.y, b.x.z, b.y.x, b.y.y, b.y.z, b.z.x, b.z.y, b.z.z, o.x, o.y, o.z],
	}
	if copy >= 0:
		item["copy"] = copy
	if dynamic:
		item["dynamic"] = true
	if _loose:
		item["loose"] = true
	if node is GeometryInstance3D:
		var geometry: GeometryInstance3D = node as GeometryInstance3D
		if geometry.visibility_range_begin > 0.0 or geometry.visibility_range_end > 0.0:
			item["range"] = [geometry.visibility_range_begin, geometry.visibility_range_end]
		elif not geometry.visibility_parent.is_empty():
			item["range"] = [0.0, 0.0]
	if _seen_inside(override) if override != null else bool(_inside[id]):
		item["inside"] = true
	if _is_overlay(override) if override != null else bool(_overlay[id]):
		item["overlay"] = true
	if not dynamic:
		item["collision"] = _collision(_faces[id], at)
	_instances.append(item)


func _path(node: Node) -> String:
	if current_scene.is_ancestor_of(node):
		return str(current_scene.get_path_to(node))
	return str(node.get_path()) if node != current_scene else "."


## The number of the mesh; its triangles go to the data file the first time. -1 when it is too large or empty.
func _mesh_id(mesh: Mesh) -> int:
	if _index.has(mesh):
		return _index[mesh]
	var faces: PackedVector3Array = mesh.get_faces()
	var id: int = -1
	@warning_ignore("integer_division")
	var triangles: int = faces.size() / 3
	if triangles > 0 and triangles <= MAX_TRIANGLES:
		id = _meshes.size()
		var floats: PackedFloat32Array = PackedFloat32Array()
		floats.resize(faces.size() * 3)
		for i: int in range(faces.size()):
			var p: Vector3 = faces[i]
			floats[i * 3] = p.x
			floats[i * 3 + 1] = p.y
			floats[i * 3 + 2] = p.z
		_data.store_buffer(floats.to_byte_array())
		var named: String = mesh.resource_path.get_file() if mesh.resource_path != "" and not mesh.resource_path.contains("::") else mesh.resource_name
		_meshes.append({"name": named if named != "" else mesh.get_class(), "triangles": triangles, "offset": _offset})
		_offset += floats.size()
		_faces.append(faces)
		var inside: bool = false
		var overlay: bool = mesh.get_surface_count() > 0
		for s: int in range(mesh.get_surface_count()):
			inside = inside or _seen_inside(mesh.surface_get_material(s))
			overlay = overlay and _is_overlay(mesh.surface_get_material(s))
		_inside[id] = inside
		_overlay[id] = overlay
	_index[mesh] = id
	return id


func _seen_inside(material: Material) -> bool:
	return material is BaseMaterial3D and (material as BaseMaterial3D).cull_mode != BaseMaterial3D.CULL_BACK or material is ShaderMaterial


func _is_overlay(material: Material) -> bool:
	if not material is BaseMaterial3D:
		return false
	var base: BaseMaterial3D = material as BaseMaterial3D
	return base.transparency != BaseMaterial3D.TRANSPARENCY_DISABLED or base.no_depth_test


## The share of points on the surface with a collider within 25 cm, inside or outside.
func _collision(faces: PackedVector3Array, at: Transform3D) -> float:
	var space: PhysicsDirectSpaceState3D = _world.direct_space_state
	@warning_ignore("integer_division")
	var triangles: int = faces.size() / 3
	var tried: int = 0
	var hit: int = 0
	var query: PhysicsRayQueryParameters3D = PhysicsRayQueryParameters3D.new()
	query.hit_back_faces = true
	query.hit_from_inside = true
	for s: int in range(mini(SAMPLES, triangles)):
		@warning_ignore("integer_division")
		var t: int = (s * triangles / mini(SAMPLES, triangles)) * 3
		var a: Vector3 = at * faces[t]
		var b: Vector3 = at * faces[t + 1]
		var c: Vector3 = at * faces[t + 2]
		var normal: Vector3 = (c - a).cross(b - a)
		if normal.length_squared() < 0.0000001:
			continue
		normal = normal.normalized() * 0.25
		var center: Vector3 = (a + b + c) / 3.0
		tried += 1
		query.from = center + normal
		query.to = center - normal
		if not space.intersect_ray(query).is_empty():
			hit += 1
	return float(hit) / float(tried) if tried > 0 else 1.0
`;
}
