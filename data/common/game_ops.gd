extends RefCounted
## Godotwright game ops: what the headless session (`godot_session`, `godot_game`) and the live link in a running game
## (`godot_live`, addon godotwright_live) both answer. One file, so both run the same code: the node tree, reading and
## setting values, calling methods, where 3D things are, physics rays, reloading edited scripts, input events, and
## tuning a value with where it is saved (`godot_tune`).
##
## Written by Godotwright. The session copies it to res://.godot/godotwright/; the live addon keeps a copy in
## res://addons/godotwright_live/. Do not edit: an update replaces it.

## The scene the paths are read from (".") and the tree it is in.
var scene: Node
var tree: SceneTree
## Methods `call` may run, as "Node.method" or "method"; empty means any (the session), the live link fills it.
var callable: Array = []
var limit_calls := false
## Tuned values: "node|prop" -> {"object", "prop", "original", "node", "path"}; reset puts them back.
var _tweaks := {}


## Answers one op, or returns an empty Dictionary for an op this file does not have.
func run(op: String, msg: Dictionary) -> Dictionary:
	match op:
		"tree":
			var start := node(str(msg.get("root", ".")))
			if start == null:
				return {"ok": false, "error": "no node " + str(msg.get("root"))}
			var lines: Array = []
			walk(start, 0, int(msg.get("depth", 3)), int(msg.get("limit", 80)), lines)
			return {"ok": true, "lines": lines}
		"get":
			return {"ok": true, "values": values(split_all(msg.get("watch", [])))}
		"set":
			var w := split(str(msg.get("path", "")))
			var target := node(w[0])
			if target == null:
				return {"ok": false, "error": "no node " + str(w[0])}
			target.set_indexed(NodePath(w[1]), str_to_var(str(msg.get("value", "null"))))
			return {"ok": true, "value": var_to_str(target.get_indexed(NodePath(w[1])))}
		"call":
			var target := node(str(msg.get("node", ".")))
			var method := str(msg.get("method", ""))
			if target == null or not target.has_method(method):
				return {"ok": false, "error": "no method " + method + " on " + str(msg.get("node"))}
			if limit_calls and not (callable.has(method) or callable.has(str(msg.get("node", ".")) + "." + method)):
				return {"ok": false, "error": "call is limited to the methods in the project setting godotwright/live/callable; " + method + " is not one of them"}
			var args: Array = (msg.get("args", []) as Array).map(func(a: Variant) -> Variant: return str_to_var(str(a)))
			return {"ok": true, "value": var_to_str(target.callv(method, args))}
		"layout":
			return {"ok": true, "lines": layout(str(msg.get("root", ".")), int(msg.get("limit", 60)))}
		"ray":
			var from: Variant = str_to_var(str(msg.get("from", "")))
			var to: Variant = str_to_var(str(msg.get("to", "")))
			return {"ok": true, "hit": ray(from, to)}
		"reload":
			var result := reload(msg.get("files", []))
			result["ok"] = true
			return result
		"tune":
			return tune(msg)
		"monitors":
			return {"ok": true, "monitors": monitors()}
	return {}


func split(w: String) -> Array:
	var dot := w.find(".")
	return [".", w] if dot < 0 else [w.substr(0, dot), w.substr(dot + 1).replace(".", ":")]


func split_all(list: Array) -> Array:
	return list.map(func(w: Variant) -> Array: return split(str(w)) + [str(w)])


func node(path: String) -> Node:
	var found: Node = scene.get_node_or_null(NodePath(path)) if path != "." else scene
	# Autoloads hang under /root, next to the scene.
	if found == null:
		found = tree.root.get_node_or_null(NodePath(path))
	return found


func value(path: String, prop: String) -> Variant:
	var target := node(path)
	if target == null:
		return null
	var v: Variant = target.get_indexed(NodePath(prop.trim_suffix("()")))
	if v is Callable:
		v = (v as Callable).call()
	return v


func values(watch: Array) -> Dictionary:
	var out := {}
	for w: Array in watch:
		out[w[2]] = "<no node>" if node(w[0]) == null else var_to_str(value(w[0], w[1]))
	return out


## The until condition [node, prop, op, value, literal]: as numbers when both sides are numbers, else as text: a String or
## StringName as its own text (var_to_str() puts it in quotes, the condition does not), anything else as var_to_str() writes it.
## The literal, when there, is the text a condition written as var_to_str() prints a String names, with its escapes read.
func holds(c: Array) -> bool:
	if node(c[0]) == null:
		return false
	var raw: Variant = value(c[0], c[1])
	var printed := var_to_str(raw)
	var actual: String = str(raw) if raw is String or raw is StringName else printed
	var expected: String = c[3]
	var literal := expected
	if c.size() > 4:
		literal = c[4]
	if actual.is_valid_float() and expected.is_valid_float():
		var a := actual.to_float()
		var b := expected.to_float()
		match c[2]:
			"==": return absf(a - b) < 0.000001
			"!=": return absf(a - b) >= 0.000001
			">=": return a >= b
			"<=": return a <= b
			">": return a > b
			"<": return a < b
	match c[2]:
		"==": return actual == expected or printed == expected or actual == literal
		"!=": return actual != expected and printed != expected and actual != literal
	return false


func path_of(n: Node) -> String:
	if n == scene:
		return "."
	if scene.is_ancestor_of(n):
		return str(scene.get_path_to(n))
	return str(n.get_path())


func walk(n: Node, depth: int, max_depth: int, limit: int, lines: Array) -> void:
	if lines.size() >= limit:
		return
	var script: Script = n.get_script()
	var path := path_of(n)
	lines.append("%s  %s%s" % [path, n.get_class(), ("  " + script.resource_path) if script != null else ""])
	if depth >= max_depth:
		if n.get_child_count() > 0:
			lines.append("%s/...  %d children" % [path, n.get_child_count()])
		return
	for child in n.get_children():
		walk(child, depth + 1, max_depth, limit, lines)


## Where 3D things really are: global position, size, lowest point, and what is below them.
func layout(from: String, max_lines: int) -> Array:
	var start := node(from)
	var lines: Array = []
	if start == null:
		return ["no node " + from]
	var queue: Array = [start]
	while not queue.is_empty() and lines.size() < max_lines:
		var n: Node = queue.pop_front()
		queue.append_array(n.get_children())
		if not (n is VisualInstance3D) or n is Light3D or n is Camera3D:
			continue
		var vi := n as VisualInstance3D
		if not vi.is_visible_in_tree():
			continue
		var box: AABB = vi.global_transform * vi.get_aabb()
		if box.size == Vector3.ZERO:
			continue
		var note := below(vi, box)
		var sc := vi.global_transform.basis.get_scale()
		var big := maxf(sc.x, maxf(sc.y, sc.z))
		var small := minf(sc.x, minf(sc.y, sc.z))
		if big >= 50.0 or small <= 0.02:
			note += "; scale %s: a unit mistake?" % [str(sc.snapped(Vector3.ONE * 0.001))]
		lines.append("%s  pos %s  size %.2fx%.2fx%.2f m  lowest y %.2f  %s" % [path_of(n), str(vi.global_position.snapped(Vector3.ONE * 0.01)), box.size.x, box.size.y, box.size.z, box.position.y, note])
	return lines


func below(vi: VisualInstance3D, box: AABB) -> String:
	var space := vi.get_world_3d().direct_space_state
	var own: Array[RID] = []
	for n: Node in [vi] + vi.find_children("*", "CollisionObject3D", true, false):
		if n is CollisionObject3D:
			own.append((n as CollisionObject3D).get_rid())
	var up := vi.get_parent()
	while up != null:
		if up is CollisionObject3D:
			own.append((up as CollisionObject3D).get_rid())
		up = up.get_parent()
	var center := box.get_center()
	var q := PhysicsRayQueryParameters3D.create(Vector3(center.x, box.end.y + 0.01, center.z), Vector3(center.x, box.position.y - 200.0, center.z))
	q.exclude = own
	var hit := space.intersect_ray(q)
	if hit.is_empty():
		return "nothing below it"
	var ground: float = (hit.position as Vector3).y
	var what := path_of(hit.collider) if hit.collider is Node else "a collider"
	var gap := box.position.y - ground
	if gap > 0.05:
		return "floating %.2f m above %s" % [gap, what]
	if gap < -0.05:
		return "buried %.2f m in %s" % [-gap, what]
	return "rests on %s" % what


func ray(from: Variant, to: Variant) -> Dictionary:
	var hit := {}
	if from is Vector3 and to is Vector3:
		hit = tree.root.get_world_3d().direct_space_state.intersect_ray(PhysicsRayQueryParameters3D.create(from, to))
	elif from is Vector2 and to is Vector2:
		hit = tree.root.get_world_2d().direct_space_state.intersect_ray(PhysicsRayQueryParameters2D.create(from, to))
	else:
		return {"error": "from and to must both be Vector3 or both Vector2, e.g. Vector3(0, 10, 0)"}
	if hit.is_empty():
		return {"hit": false}
	return {"hit": true, "node": path_of(hit.collider) if hit.collider is Node else "", "position": var_to_str(hit.position), "normal": var_to_str(hit.normal)}


## Loads edited scripts into the running game. Every node keeps its values; the new code runs from the next frame.
## A script that does not compile is put back as it was, so the old code keeps running and the error is in the log.
func reload(files: Array) -> Dictionary:
	var users := {}
	scripts_in(tree.root, users)
	var todo: Array = []
	var waiting: Array = []
	var failed: Array = []
	for path: String in files:
		if not ResourceLoader.has_cached(path):
			waiting.append(path)
			continue
		var script := load(path) as GDScript
		if script == null:
			failed.append(path + ": not a GDScript")
		elif not todo.has(script):
			todo.append(script)
	# A script that extends a changed one is compiled again after it, so its nodes see the new base.
	var changed := todo.duplicate()
	for script: GDScript in users.keys():
		if todo.has(script):
			continue
		var base := script.get_base_script() as GDScript
		while base != null:
			if changed.has(base):
				todo.append(script)
				break
			base = base.get_base_script() as GDScript
	var reloaded: Array = []
	var fresh := {}
	for script: GDScript in todo:
		var before := {}
		for p: Dictionary in script.get_script_property_list():
			before[p.name] = true
		var old := script.source_code
		script.source_code = FileAccess.get_file_as_string(script.resource_path)
		var err := script.reload(true)
		if err != OK:
			script.source_code = old
			script.reload(true)
			failed.append(script.resource_path + ": " + error_string(err) + ", the old code keeps running")
			continue
		reloaded.append(script.resource_path)
		var names: Array = []
		for p: Dictionary in script.get_script_property_list():
			if not before.has(p.name) and int(p.usage) & PROPERTY_USAGE_SCRIPT_VARIABLE:
				names.append(p.name)
		if not names.is_empty():
			fresh[script] = names
	# New variables on nodes that already exist: the value a new instance starts with (its _ready does not run).
	var initialized: Array = []
	var left: Array = []
	for script: GDScript in fresh.keys():
		var proto := proto_of(script)
		for n: Node in nodes_with(script, users):
			for name: String in fresh[script]:
				var start_value: Variant = proto.get(name) if proto != null else null
				if proto == null or start_value is Object:
					if not left.has(name):
						left.append(name)
					continue
				# Godot 4.8 may initialize typed members during reload, rather than leave them null.
				# Only newly introduced members are handled here; existing game state is untouched.
				if start_value != null:
					var current_value: Variant = n.get(name)
					if current_value != start_value:
						n.set(name, start_value.duplicate(true) if (start_value is Array or start_value is Dictionary) else start_value)
					if n.get(name) == start_value and not initialized.has(name):
						initialized.append(name)
		if proto != null and not (proto is RefCounted):
			proto.free()
	return {"reloaded": reloaded, "failed": failed, "waiting": waiting, "initialized": initialized, "left": left}


## A throwaway instance to read the starting values of new variables from; none when _init needs arguments.
func proto_of(script: GDScript) -> Object:
	if not script.can_instantiate():
		return null
	for m: Dictionary in script.get_script_method_list():
		if m.name == "_init" and (m.args as Array).size() > (m.default_args as Array).size():
			return null
	return script.new()


func scripts_in(n: Node, users: Dictionary) -> void:
	var script := n.get_script() as GDScript
	if script != null:
		if not users.has(script):
			users[script] = []
		users[script].append(n)
	for child in n.get_children():
		scripts_in(child, users)


func nodes_with(script: GDScript, users: Dictionary) -> Array:
	var out: Array = []
	for used: GDScript in users.keys():
		var b := used
		while b != null:
			if b == script:
				out.append_array(users[used])
				break
			b = b.get_base_script() as GDScript
	return out


## One input event, as godot_play and godot_game describe it: an action, a key, a mouse button or a joypad event.
func input(ev: Dictionary) -> void:
	var down: bool = ev.get("down", true)
	match ev.get("kind", "action"):
		"action":
			if down:
				Input.action_press(ev.name)
			else:
				Input.action_release(ev.name)
		"key":
			var k := InputEventKey.new()
			k.physical_keycode = int(ev.code) as Key
			k.keycode = int(ev.code) as Key
			k.ctrl_pressed = ev.get("ctrl", false)
			k.shift_pressed = ev.get("shift", false)
			k.alt_pressed = ev.get("alt", false)
			k.pressed = down
			Input.parse_input_event(k)
		"mouse":
			var m := InputEventMouseButton.new()
			m.button_index = int(ev.button) as MouseButton
			m.pressed = down
			Input.parse_input_event(m)
		"joy_button":
			var j := InputEventJoypadButton.new()
			j.button_index = int(ev.button) as JoyButton
			j.pressed = down
			Input.parse_input_event(j)
		"joy_axis":
			var a := InputEventJoypadMotion.new()
			a.axis = int(ev.axis) as JoyAxis
			a.axis_value = float(ev.value) if down else 0.0
			Input.parse_input_event(a)


## What the game measures now: frame rate, frame times, draw calls, memory, nodes, physics and the audio buses.
func monitors() -> Dictionary:
	var out := {
		"fps": Engine.get_frames_per_second(),
		"process_ms": Performance.get_monitor(Performance.TIME_PROCESS) * 1000.0,
		"physics_ms": Performance.get_monitor(Performance.TIME_PHYSICS_PROCESS) * 1000.0,
		"draw_calls": Performance.get_monitor(Performance.RENDER_TOTAL_DRAW_CALLS_IN_FRAME),
		"primitives": Performance.get_monitor(Performance.RENDER_TOTAL_PRIMITIVES_IN_FRAME),
		"objects": Performance.get_monitor(Performance.RENDER_TOTAL_OBJECTS_IN_FRAME),
		"video_mem_mb": Performance.get_monitor(Performance.RENDER_VIDEO_MEM_USED) / 1048576.0,
		"texture_mem_mb": Performance.get_monitor(Performance.RENDER_TEXTURE_MEM_USED) / 1048576.0,
		"static_mem_mb": Performance.get_monitor(Performance.MEMORY_STATIC) / 1048576.0,
		"nodes": Performance.get_monitor(Performance.OBJECT_NODE_COUNT),
		"orphan_nodes": Performance.get_monitor(Performance.OBJECT_ORPHAN_NODE_COUNT),
		"physics_3d_active": Performance.get_monitor(Performance.PHYSICS_3D_ACTIVE_OBJECTS),
		"physics_2d_active": Performance.get_monitor(Performance.PHYSICS_2D_ACTIVE_OBJECTS),
	}
	var buses := {}
	for i in AudioServer.bus_count:
		buses[AudioServer.get_bus_name(i)] = [snappedf(AudioServer.get_bus_peak_volume_left_db(i, 0), 0.1), snappedf(AudioServer.get_bus_peak_volume_right_db(i, 0), 0.1)]
	out["audio_peaks_db"] = buses
	return out


## The node a tune names: a node path, or a short name for what most scenes have one of.
func tune_target(name: String) -> Node:
	match name:
		"camera":
			var cam: Node = tree.root.get_camera_3d()
			if cam == null:
				cam = tree.root.get_camera_2d()
			return cam
		"environment":
			var found := tree.root.find_children("*", "WorldEnvironment", true, false)
			return found[0] if not found.is_empty() else null
		"sun":
			for l: Node in tree.root.find_children("*", "DirectionalLight3D", true, false):
				if (l as DirectionalLight3D).is_visible_in_tree():
					return l
			return null
	return node(name)


## tune: set, list or reset a value of the running game, and say where it is saved (scene, resource, script, animation).
func tune(msg: Dictionary) -> Dictionary:
	var what := str(msg.get("what", "set"))
	if what == "list":
		var listed: Array = []
		for key: String in _tweaks.keys():
			var t: Dictionary = _tweaks[key]
			listed.append(_describe(t))
		return {"ok": true, "tweaks": listed}
	if what == "reset":
		var reset: Array = []
		for key: String in _tweaks.keys():
			var t: Dictionary = _tweaks[key]
			if msg.get("node", "") != "" and t.node != msg.get("node") and t.path != msg.get("node"):
				continue
			if msg.get("prop", "") != "" and t.prop != msg.get("prop"):
				continue
			var target: Object = t.object
			if is_instance_valid(target):
				target.set_indexed(NodePath(t.prop), t.original)
			reset.append(key)
			_tweaks.erase(key)
		return {"ok": true, "reset": reset}
	var name := str(msg.get("node", ""))
	var prop := str(msg.get("prop", ""))
	var n := tune_target(name)
	if n == null:
		return {"ok": false, "error": "no node " + name + (" (no such node in the scene)" if name not in ["camera", "environment", "sun"] else "")}
	if prop == "":
		return {"ok": false, "error": "tune needs prop, e.g. light_energy or environment:tonemap_exposure"}
	# A resource of the node (environment:tonemap_exposure, mesh:material:albedo_color): the value lives in the last
	# resource on the way, and that resource is what a save changes.
	var parts := prop.split(":")
	var holder: Object = n
	var rest := prop
	for i in parts.size() - 1:
		var next: Variant = holder.get(parts[i])
		if not (next is Resource):
			break
		holder = next
		rest = ":".join(parts.slice(i + 1))
	var first := rest.split(":")[0].split("/")[0]
	var known := false
	var declared := TYPE_NIL
	for p: Dictionary in holder.get_property_list():
		var pname: String = p.name
		if pname == rest or pname == first or pname.begins_with(first + "/"):
			known = true
			if pname == rest.split(":")[0]:
				declared = int(p.type)
			break
	if not known:
		var cls := holder.get_class()
		return {"ok": false, "error": "%s has no property %s (%s)" % [name, rest, cls]}
	var before: Variant = holder.get_indexed(NodePath(rest))
	var raw: Variant = msg.get("value")
	var next_value: Variant = str_to_var(str(raw)) if raw is String else raw
	if raw is String and next_value == null and str(raw) != "null":
		# A colour as #rrggbb, or a bare word: keep it as text, and let the type check say what it wants.
		next_value = Color.html(str(raw)) if Color.html_is_valid(str(raw)) else str(raw)
	if raw is Array and (raw as Array).size() in [2, 3, 4] and before != null:
		var a: Array = raw
		match typeof(before):
			TYPE_VECTOR2: next_value = Vector2(a[0], a[1])
			TYPE_VECTOR3: next_value = Vector3(a[0], a[1], a[2])
			TYPE_COLOR: next_value = Color(a[0], a[1], a[2], a[3] if a.size() > 3 else 1.0)
	var want := typeof(before) if before != null else declared
	var got := typeof(next_value)
	if want == TYPE_FLOAT and got == TYPE_INT:
		next_value = float(next_value)
	elif want == TYPE_INT and got == TYPE_FLOAT:
		next_value = int(next_value)
	elif want == TYPE_BOOL and got == TYPE_INT:
		next_value = next_value != 0
	elif want != TYPE_NIL and want != TYPE_OBJECT and got != want:
		return {"ok": false, "error": "%s.%s is a %s; %s is a %s" % [name, rest, type_string(want), str(raw), type_string(got)]}
	var key := str(holder.get_instance_id()) + "|" + rest
	if not _tweaks.has(key):
		_tweaks[key] = {"object": holder, "prop": rest, "original": before, "node": name, "path": path_of(n), "owner_node": n, "full": prop}
	holder.set_indexed(NodePath(rest), next_value)
	var t: Dictionary = _tweaks[key]
	var out := _describe(t)
	out["ok"] = true
	out["before"] = var_to_str(before)
	out["after"] = var_to_str(holder.get_indexed(NodePath(rest)))
	return out


## A tweak as the TypeScript side saves it: the value now, the original, and where it comes from.
func _describe(t: Dictionary) -> Dictionary:
	var holder: Object = t.object
	var n: Node = t.owner_node
	var out := {"node": t.node, "path": t.path, "prop": t.full, "original": var_to_str(t.original)}
	if not is_instance_valid(holder):
		out["gone"] = true
		return out
	out["value"] = var_to_str(holder.get_indexed(NodePath(t.prop)))
	# A save writes whole properties: position, not position:x.
	var first := str(t.prop).split(":")[0]
	out["whole_prop"] = first
	out["whole"] = var_to_str(holder.get(first))
	if holder is Resource:
		var res := holder as Resource
		out["source"] = {"kind": "resource", "resource": res.resource_path, "key": t.prop, "class": res.get_class()}
	else:
		var owner_node: Node = n.owner if n.owner != null else n
		var scene_file := owner_node.scene_file_path
		if n == scene or (n.owner == null and n.scene_file_path != ""):
			scene_file = n.scene_file_path
			owner_node = n
		out["source"] = {"kind": "node", "scene": scene_file, "node": "." if owner_node == n else str(owner_node.get_path_to(n)), "key": t.prop, "class": n.get_class()}
	var script := n.get_script() as Script
	if script != null:
		out["script"] = script.resource_path
	var animated := _animated(n, str(t.full).split(":")[0])
	if animated != "":
		out["animated"] = animated
	return out


## The AnimationPlayer and animation that keys this property of the node, or "".
func _animated(n: Node, prop: String) -> String:
	for p: Node in tree.root.find_children("*", "AnimationPlayer", true, false):
		var player := p as AnimationPlayer
		var base := player.get_node_or_null(player.root_node)
		if base == null:
			continue
		for anim_name: StringName in player.get_animation_list():
			var anim := player.get_animation(anim_name)
			for i in anim.get_track_count():
				var track := anim.track_get_path(i)
				if str(track.get_concatenated_subnames()).split(":")[0] != prop:
					continue
				var target := base.get_node_or_null(NodePath(str(track).split(":")[0]))
				if target == n:
					return "%s animation %s" % [path_of(player), anim_name]
	return ""
