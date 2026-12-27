extends Node3D
## A walled yard whose navigation mesh is baked from its colliders, with places an agent cannot get to or from.

var _region: NavigationRegion3D


func _ready() -> void:
	_region = NavigationRegion3D.new()
	_region.name = "Navigation"
	var mesh: NavigationMesh = NavigationMesh.new()
	mesh.geometry_parsed_geometry_type = NavigationMesh.PARSED_GEOMETRY_STATIC_COLLIDERS
	mesh.agent_radius = 0.5
	_region.navigation_mesh = mesh
	add_child(_region)
	_box("Floor", Vector3(0, -0.5, 0), Vector3(40, 1, 40))
	# A room without a door.
	_box("NorthWall", Vector3(-12, 1.5, -15), Vector3(9.4, 2.9, 0.4))
	_box("SouthWall", Vector3(-12, 1.5, -5), Vector3(9.4, 2.9, 0.4))
	_box("WestWall", Vector3(-17, 1.5, -10), Vector3(0.5, 3, 10.5))
	_box("EastWall", Vector3(-7, 1.5, -10), Vector3(0.5, 3, 10.5))
	# Three towers: one nobody gets on, one with a link both ways, one with a link up only.
	_box("Tower", Vector3(12, 2, -12), Vector3(6, 4, 6))
	_box("LinkedTower", Vector3(12, 2, 0), Vector3(6, 4, 6))
	_box("OneWayTower", Vector3(12, 2, 12), Vector3(6, 4, 6))
	_region.bake_navigation_mesh(false)
	_link("Ladder", Vector3(7, 0, 0), Vector3(11, 4, 0), true)
	_link("Jump", Vector3(7, 0, 12), Vector3(11, 4, 12), false)

	_body("Player", Vector3(0, 1, 10), false)
	_body("Guard", Vector3(-3, 1, 3), true)
	_body("LockedIn", Vector3(-12, 1, -10), true)
	_body("Lookout", Vector3(12, 5, 0), true)
	_body("Stranded", Vector3(12, 5, 12), true)
	_body("Outside", Vector3(26, 1, 0), true)
	_coin("RoofCoin", Vector3(12, 4.8, -12))
	_coin("YardCoin", Vector3(2, 0.8, 2))


func _box(title: String, at: Vector3, size: Vector3) -> void:
	var box: BoxMesh = BoxMesh.new()
	box.size = size
	var node: MeshInstance3D = MeshInstance3D.new()
	node.name = title
	node.mesh = box
	node.position = at
	_region.add_child(node)
	node.create_trimesh_collision()


func _link(title: String, from: Vector3, to: Vector3, both: bool) -> void:
	var link: NavigationLink3D = NavigationLink3D.new()
	link.name = title
	link.start_position = from
	link.end_position = to
	link.bidirectional = both
	add_child(link)


func _body(title: String, at: Vector3, agent: bool) -> void:
	var body: CharacterBody3D = CharacterBody3D.new()
	body.name = title
	body.position = at
	if agent:
		body.add_child(NavigationAgent3D.new())
	add_child(body)


func _coin(title: String, at: Vector3) -> void:
	var coin: Area3D = Area3D.new()
	coin.name = title
	coin.position = at
	add_child(coin)
