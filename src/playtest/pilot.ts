/**
 * The GDScript godot_playtest runs inside godot_play's runner (as its `driver`): the survey that reads the level as a
 * grid of cells, and the pilot that plays it with the game's own input actions. Nothing here teleports or sets values:
 * the pilot only presses and releases actions, so what it does a player can do.
 */

const q = (s: string) => JSON.stringify(s);

/** One goal as the survey resolves it: reach a node, every node of a group, or collect a group. */
export interface GoalSpec {
  kind: "reach" | "collect";
  /** A node path or name, or "group:<name>". */
  target: string;
}

/**
 * The survey: on frame `at` (after the level built itself in _ready), it prints the level as data and ends the run.
 * 2D: every TileMapLayer's cells with collision (solid, or one-way), static bodies with rectangle shapes, moving
 * platforms, springs and hazards (by group or name), the actor, and the goals' positions. 3D: whether there is a
 * NavigationRegion3D, and for each goal the navigation path from the actor.
 */
export function surveyDriver(o: { actor?: string; goals: GoalSpec[]; at?: number; cell?: number }): { vars: string; funcs: string } {
  const goals = o.goals.map((g) => `[${q(g.kind)}, ${q(g.target)}]`).join(", ");
  return {
    vars: `const SURVEY_AT := ${o.at ?? 3}
const SURVEY_ACTOR := ${q(o.actor ?? "")}
const SURVEY_GOALS: Array = [${goals}]
const SURVEY_CELL := ${o.cell ?? 0}
const HAZARD_NAMES := ["spike", "hazard", "lava", "kill", "death", "saw"]
const SPRING_NAMES := ["spring", "bounce", "trampoline", "jump_pad", "jumppad"]`,
    funcs: `## The survey: what the level is made of, on one frame.
func _drive(frame: int) -> void:
	if frame < SURVEY_AT:
		return
	var level: Node = current_scene if current_scene != null else _scene
	var actor := _survey_actor(level)
	var out := {"actor": null, "goals": [], "dim": "2d"}
	if actor != null:
		out["actor"] = {"path": str(level.get_path_to(actor)), "class": actor.get_class()}
	if level is Node3D or actor is Node3D:
		out["dim"] = "3d"
		_survey_3d(level, actor, out)
	else:
		_survey_2d(level, actor, out)
	_data(out)
	_end_run()


func _survey_actor(level: Node) -> Node:
	if SURVEY_ACTOR != "":
		var given := level.get_node_or_null(NodePath(SURVEY_ACTOR))
		return given if given != null else level.find_child(SURVEY_ACTOR, true, false)
	for n: Node in get_nodes_in_group("player"):
		if level.is_ancestor_of(n) and (n is CharacterBody2D or n is CharacterBody3D):
			return n
	var found := level.find_children("*", "CharacterBody2D", true, false)
	if found.is_empty():
		found = level.find_children("*", "CharacterBody3D", true, false)
	return found[0] if not found.is_empty() else null


## The nodes a goal names: a path, a name, or every node of a group.
func _goal_nodes(level: Node, target: String) -> Array:
	if target.begins_with("group:"):
		return get_nodes_in_group(target.substr(6)).filter(func(n: Node) -> bool: return level.is_ancestor_of(n) and (n is Node2D or n is Node3D))
	var node := level.get_node_or_null(NodePath(target))
	if node == null:
		node = level.find_child(target, true, false)
	return [node] if node != null and (node is Node2D or node is Node3D) else []


func _survey_2d(level: Node, actor: Node, out: Dictionary) -> void:
	var cell := Vector2(SURVEY_CELL, SURVEY_CELL)
	var layers: Array = level.find_children("*", "TileMapLayer", true, false)
	for layer: TileMapLayer in layers:
		if cell.x <= 0 and layer.tile_set != null:
			cell = Vector2(layer.tile_set.tile_size) * layer.global_scale.abs()
	if cell.x <= 0:
		cell = Vector2(16, 16)
	var cells := {}
	for layer: TileMapLayer in layers:
		if layer.tile_set == null or not layer.collision_enabled or layer.tile_set.get_physics_layers_count() == 0:
			continue
		for c: Vector2i in layer.get_used_cells():
			var data := layer.get_cell_tile_data(c)
			if data == null or data.get_collision_polygons_count(0) == 0:
				continue
			var at := _cell_of(layer.to_global(layer.map_to_local(c)), cell)
			cells[at] = "=" if data.is_collision_polygon_one_way(0, 0) else "#"
	var tiles := cells.size()
	# Static bodies with rectangle shapes (not tiles): every cell they cover.
	for body: Node in level.find_children("*", "StaticBody2D", true, false):
		for shape_node: Node in body.get_children():
			var cs := shape_node as CollisionShape2D
			if cs == null or cs.disabled or not (cs.shape is RectangleShape2D):
				continue
			var half := (cs.shape as RectangleShape2D).size * 0.5 * cs.global_scale.abs()
			var a := _cell_of(cs.global_position - half + Vector2(0.01, 0.01), cell)
			var b := _cell_of(cs.global_position + half - Vector2(0.01, 0.01), cell)
			if (b.x - a.x + 1) * (b.y - a.y + 1) > 20000:
				continue
			for y: int in range(a.y, b.y + 1):
				for x: int in range(a.x, b.x + 1):
					cells[Vector2i(x, y)] = "=" if cs.one_way_collision else "#"
	var bounds := _bounds(cells.keys())
	for n: Node in level.find_children("*", "", true, false):
		if not (n is Node2D):
			continue
		var lname := String(n.name).to_lower()
		var kind := ""
		if n.is_in_group("hazard") or (n is Area2D and HAZARD_NAMES.any(func(h: String) -> bool: return lname.contains(h))):
			kind = "^"
		elif n.is_in_group("spring") or SPRING_NAMES.any(func(h: String) -> bool: return lname.contains(h)):
			kind = "B"
		elif n.is_in_group("moving_platform") or n is AnimatableBody2D:
			kind = "M"
		if kind == "":
			continue
		var at := _cell_of((n as Node2D).global_position, cell)
		# A kill zone far below the level is the floor of the world, not a hazard on the way.
		if not bounds.has_point(at) and kind == "^":
			continue
		if kind == "M":
			var travel: Vector2 = n.get("travel") if "travel" in n and n.get("travel") is Vector2 else Vector2.ZERO
			var p0 := (n as Node2D).global_position
			var m0 := _cell_of(p0 - Vector2(cell.x * 0.5, 0), cell)
			var m1 := _cell_of(p0 + travel + Vector2(cell.x * 0.5, 0), cell)
			for x: int in range(mini(m0.x, m1.x), maxi(m0.x, m1.x) + 1):
				if not cells.has(Vector2i(x, m0.y)):
					cells[Vector2i(x, m0.y)] = "M"
		else:
			cells[at] = kind
	var items := []
	for c: Vector2i in cells:
		items.append([c.x, c.y, cells[c]])
	out["cell"] = [cell.x, cell.y]
	out["cells"] = items
	out["tiles"] = tiles
	out["layers"] = layers.size()
	if actor != null:
		var p := (actor as Node2D).global_position
		out["actor"]["pos"] = [p.x, p.y]
		out["actor"]["cell"] = [_cell_of(p, cell).x, _cell_of(p, cell).y]
	for g: Array in SURVEY_GOALS:
		var list := []
		for n: Node in _goal_nodes(level, g[1]):
			var p := (n as Node2D).global_position
			list.append({"path": str(level.get_path_to(n)), "pos": [p.x, p.y], "cell": [_cell_of(p, cell).x, _cell_of(p, cell).y]})
		out["goals"].append(list)


func _cell_of(p: Vector2, cell: Vector2) -> Vector2i:
	return Vector2i(floori(p.x / cell.x), floori(p.y / cell.y))


func _bounds(list: Array) -> Rect2i:
	if list.is_empty():
		return Rect2i()
	var r := Rect2i(list[0], Vector2i.ONE)
	for c: Vector2i in list:
		r = r.expand(c).expand(c + Vector2i.ONE)
	return r.grow(2)


func _survey_3d(level: Node, actor: Node, out: Dictionary) -> void:
	var regions := level.find_children("*", "NavigationRegion3D", true, false)
	out["navRegions"] = regions.size()
	if actor != null:
		var p := (actor as Node3D).global_position
		out["actor"]["pos"] = [p.x, p.y, p.z]
	var map := (actor as Node3D).get_world_3d().navigation_map if actor != null else RID()
	for g: Array in SURVEY_GOALS:
		var list := []
		for n: Node in _goal_nodes(level, g[1]):
			var p := (n as Node3D).global_position
			var entry := {"path": str(level.get_path_to(n)), "pos": [p.x, p.y, p.z]}
			if actor != null and not regions.is_empty() and map.is_valid():
				var path := NavigationServer3D.map_get_path(map, (actor as Node3D).global_position, p, true)
				var length := 0.0
				for i: int in range(1, path.size()):
					length += path[i - 1].distance_to(path[i])
				entry["pathPoints"] = path.size()
				entry["pathLength"] = length
				if not path.is_empty():
					var end := path[path.size() - 1]
					entry["pathEnd"] = [end.x, end.y, end.z]
			list.append(entry)
		out["goals"].append(list)`,
  };
}

export interface Waypoint {
  kind: "walk" | "fall" | "jump" | "spring";
  cell: [number, number];
  /** The goal this waypoint finishes (its last cell), or -1. */
  goal: number;
}

export interface PilotConfig {
  actor: string;
  left: string;
  right: string;
  jump?: string;
  /** Cell size and the world position of cell (0, 0)'s top-left corner. */
  cell: [number, number];
  waypoints: Waypoint[];
  /** World positions of reach goals, by goal index: the pilot reports a goal when it is within a cell of one. */
  goalPoints: { goal: number; x: number; y: number }[];
  stuckFrames: number;
  /** Frames to hold jump for a full jump (about the time to apex). */
  jumpHold: number;
  /** Only watch the goals (replay), never press. */
  drive: boolean;
}

/**
 * The pilot: steers to each waypoint with left/right, jumps for jump and spring edges, notices a respawn (a jump of
 * more than four cells in one frame), and when it makes no progress for `stuckFrames` frames it backs off for a
 * run-up and tries again; after three tries it reports the spot as stuck and ends the run.
 */
export function pilotDriver(c: PilotConfig): { vars: string; funcs: string } {
  const wps = c.waypoints.map((w) => `[${q(w.kind)}, ${w.cell[0]}, ${w.cell[1]}, ${w.goal}]`).join(", ");
  const goals = c.goalPoints.map((g) => `[${g.goal}, ${g.x}, ${g.y}]`).join(", ");
  return {
    vars: `const PILOT_ACTOR := ${q(c.actor)}
const PILOT_LEFT := ${q(c.left)}
const PILOT_RIGHT := ${q(c.right)}
const PILOT_JUMP := ${q(c.jump ?? "")}
const PILOT_CELL := Vector2(${c.cell[0]}, ${c.cell[1]})
const PILOT_DRIVE := ${c.drive}
const PILOT_STUCK := ${c.stuckFrames}
const PILOT_JUMP_HOLD := ${Math.max(2, Math.round(c.jumpHold))}
var PILOT_WAYPOINTS: Array = [${wps}]
var PILOT_GOALS: Array = [${goals}]
var _wp := 0
var _down := {}
var _best := INF
var _best_frame := 0
var _tries := 0
var _jump_until := -1
var _recover_until := -1
var _recover_dir := 0
var _last_pos := Vector2.INF
var _goals_seen := {}
var _lost := false`,
    funcs: `## The pilot: one decision per frame, through the game's own input actions.
func _drive(frame: int) -> void:
	var actor := _node(PILOT_ACTOR) as Node2D
	if actor == null:
		if not _lost:
			_lost = true
			_data({"event": "lost", "frame": frame})
		if PILOT_DRIVE:
			_end_run()
		return
	var pos := actor.global_position
	for i: int in PILOT_GOALS.size():
		var g: Array = PILOT_GOALS[i]
		if not _goals_seen.has(i) and absf(pos.x - g[1]) <= PILOT_CELL.x * 1.0 and absf(pos.y - g[2]) <= PILOT_CELL.y * 1.5:
			_goals_seen[i] = frame
			_data({"event": "goal", "goal": g[0], "point": i, "frame": frame, "pos": [pos.x, pos.y]})
	if not PILOT_DRIVE:
		_last_pos = pos
		return
	# The level places the actor in its _ready, which runs on the first frames: only later jumps are respawns.
	if frame > 3 and _last_pos != Vector2.INF and pos.distance_to(_last_pos) > PILOT_CELL.x * 4.0:
		_data({"event": "reset", "frame": frame, "from": [_last_pos.x, _last_pos.y], "to": [pos.x, pos.y], "waypoint": _wp})
		_wp = _nearest_waypoint(pos)
		_best = INF
		_best_frame = frame
	_last_pos = pos
	if _wp >= PILOT_WAYPOINTS.size():
		_set_input(PILOT_LEFT, false)
		_set_input(PILOT_RIGHT, false)
		_set_input(PILOT_JUMP, false)
		if frame - _best_frame > 20 or PILOT_GOALS.size() == _goals_seen.size():
			_data({"event": "done", "frame": frame})
			_end_run()
		return
	var w: Array = PILOT_WAYPOINTS[_wp]
	var target := Vector2((w[1] + 0.5) * PILOT_CELL.x, (w[2] + 0.5) * PILOT_CELL.y)
	var on_floor := actor is CharacterBody2D and (actor as CharacterBody2D).is_on_floor()
	var dx := target.x - pos.x
	var dy := target.y - pos.y
	if absf(dx) < PILOT_CELL.x * 0.45 and absf(dy) < PILOT_CELL.y * 1.0 and on_floor:
		if int(w[3]) >= 0:
			_data({"event": "waypoint", "goal": w[3], "frame": frame})
		_wp += 1
		_best = INF
		_best_frame = frame
		_tries = 0
		return
	if frame < _recover_until:
		_steer(_recover_dir)
		_set_input(PILOT_JUMP, false)
		return
	var dist := pos.distance_to(target)
	if dist < _best - PILOT_CELL.x * 0.25:
		_best = dist
		_best_frame = frame
	elif frame - _best_frame > PILOT_STUCK:
		_tries += 1
		if _tries > 3:
			_data({"event": "stuck", "frame": frame, "pos": [pos.x, pos.y], "waypoint": _wp, "cell": [w[1], w[2]], "kind": w[0]})
			_set_input(PILOT_LEFT, false)
			_set_input(PILOT_RIGHT, false)
			_set_input(PILOT_JUMP, false)
			_end_run()
			return
		# Back off for a run-up, then try again.
		_recover_dir = -1 if dx > 0.0 else 1
		_recover_until = frame + 10 + 8 * _tries
		_best = INF
		_best_frame = _recover_until
		return
	var dir := 0
	if absf(dx) > PILOT_CELL.x * 0.3:
		dir = 1 if dx > 0.0 else -1
	_steer(dir)
	var leap: bool = (w[0] == "jump" or w[0] == "spring") and (dy < -PILOT_CELL.y * 0.5 or absf(dx) > PILOT_CELL.x * 1.5)
	if frame <= _jump_until:
		_set_input(PILOT_JUMP, true)
	elif _down.get(PILOT_JUMP, false):
		_set_input(PILOT_JUMP, false)
	elif leap and on_floor:
		_set_input(PILOT_JUMP, true)
		_jump_until = frame + PILOT_JUMP_HOLD


func _steer(dir: int) -> void:
	_set_input(PILOT_RIGHT, dir > 0)
	_set_input(PILOT_LEFT, dir < 0)


func _set_input(action: String, down: bool) -> void:
	if action == "" or bool(_down.get(action, false)) == down:
		return
	_down[action] = down
	_press(action, down)


## After a respawn: carry on from the waypoint nearest to where the actor is now.
func _nearest_waypoint(pos: Vector2) -> int:
	var best := 0
	var best_d := INF
	for i: int in PILOT_WAYPOINTS.size():
		var w: Array = PILOT_WAYPOINTS[i]
		var d := pos.distance_to(Vector2((w[1] + 0.5) * PILOT_CELL.x, (w[2] + 0.5) * PILOT_CELL.y))
		if d < best_d:
			best_d = d
			best = i
	return best`,
  };
}
