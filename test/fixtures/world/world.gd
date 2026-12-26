extends Node3D
## A small world built by code, with one of each problem the world audit finds, and look-alikes that are right.


func _ready() -> void:
	var tiles: Node3D = _group("Terrain")
	_tile(tiles, "TileA", Vector3(-20, 0, 0), 0.0)
	_tile(tiles, "TileB", Vector3(20, 0, 0), 0.0)
	# Meets TileA along z, 30 cm too high.
	_tile(tiles, "TileC", Vector3(-20, 0, 40), 0.3)

	var right: Node3D = _group("Right")
	_box(right, "House", Vector3(5, 2, 5), Vector3(6, 4, 6), true)
	_box(right, "Roof", Vector3(5, 4.25, 5), Vector3(6.5, 0.5, 6.5), true)
	_box(right, "WallLamp", Vector3(8.1, 3, 5), Vector3(0.2, 0.2, 0.2), true)
	_box(right, "Tree", Vector3(-5, 1.5, 5), Vector3(0.4, 3, 0.4), true)
	_box(right, "CloudLayer", Vector3(0, 60, 0), Vector3(10, 1, 10), false)
	_lod(right, "StoneNear", 0.0, 30.0)
	_lod(right, "StoneFar", 30.0, 0.0)

	var wrong: Node3D = _group("Wrong")
	_box(wrong, "FloatingCrate", Vector3(-8, 1.9, -8), Vector3(1, 1, 1), true)
	_box(wrong, "Twin", Vector3(-12, 0.5, -8), Vector3(1.2, 1, 1), true)
	_twin(wrong, "Twin", "TwinCopy")
	_box(wrong, "Curb", Vector3(10, 0.1, -10), Vector3(6, 0.2, 2), true)
	_box(wrong, "Paving", Vector3(12, 0.1, -10), Vector3(6, 0.2, 2.4), true)
	_box(wrong, "BuriedBarrel", Vector3(-15, -3, -12), Vector3(1, 1, 1), true)
	_box(wrong, "LostKey", Vector3(4.6, 2, 5.2), Vector3(0.3, 0.1, 0.1), true)
	_box(wrong, "GhostWall", Vector3(15, 1.5, 12), Vector3(8, 3, 0.4), false)
	_posts(wrong)

	var player: CharacterBody3D = CharacterBody3D.new()
	player.name = "Player"
	player.position = Vector3(0, 3, 0)
	var capsule: MeshInstance3D = MeshInstance3D.new()
	capsule.mesh = CapsuleMesh.new()
	player.add_child(capsule)
	add_child(player)


func _group(title: String) -> Node3D:
	var node: Node3D = Node3D.new()
	node.name = title
	add_child(node)
	return node


func _tile(parent: Node3D, title: String, at: Vector3, height: float) -> void:
	var plane: PlaneMesh = PlaneMesh.new()
	plane.size = Vector2(40, 40)
	plane.subdivide_width = 7
	plane.subdivide_depth = 7
	_place(parent, title, plane, at + Vector3(0, height, 0), true)


func _box(parent: Node3D, title: String, at: Vector3, size: Vector3, solid: bool) -> void:
	var box: BoxMesh = BoxMesh.new()
	box.size = size
	_place(parent, title, box, at, solid)


func _twin(parent: Node3D, of: String, title: String) -> void:
	var first: MeshInstance3D = parent.get_node(of)
	var copy: MeshInstance3D = MeshInstance3D.new()
	copy.name = title
	copy.mesh = first.mesh
	copy.transform = first.transform
	parent.add_child(copy)


func _lod(parent: Node3D, title: String, begin: float, end: float) -> void:
	_box(parent, title, Vector3(-10, 0.5, 10), Vector3(1, 1, 1), true)
	var stone: MeshInstance3D = parent.get_node(title)
	stone.visibility_range_begin = begin
	stone.visibility_range_end = end


## Ten fence posts in a MultiMesh; the last two hang 40 cm above the ground.
func _posts(parent: Node3D) -> void:
	var post: BoxMesh = BoxMesh.new()
	post.size = Vector3(0.1, 1, 0.1)
	var many: MultiMesh = MultiMesh.new()
	many.transform_format = MultiMesh.TRANSFORM_3D
	many.mesh = post
	many.instance_count = 10
	for i: int in range(10):
		many.set_instance_transform(i, Transform3D(Basis.IDENTITY, Vector3(i * 2.0 - 10.0, 0.5 if i < 8 else 0.9, -18)))
	var node: MultiMeshInstance3D = MultiMeshInstance3D.new()
	node.name = "Posts"
	node.multimesh = many
	parent.add_child(node)


func _place(parent: Node3D, title: String, mesh: Mesh, at: Vector3, solid: bool) -> void:
	var node: MeshInstance3D = MeshInstance3D.new()
	node.name = title
	node.mesh = mesh
	node.position = at
	parent.add_child(node)
	if solid:
		node.create_trimesh_collision()
