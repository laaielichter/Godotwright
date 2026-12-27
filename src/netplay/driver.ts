import { FIND_FUNC, isCall, parseCall, text, watchParts, type GameCall } from "../play/calls.js";
import { CLICK, parseTimeline, PlayError } from "../play/play.js";

/** What one instance does and when: frames of 1/60 second, counted from the moment all instances are ready. */
export type NetStep =
  | { frame: number; kind: "call"; call: GameCall }
  | { frame: number; kind: "press" | "release" | "clickdown" | "clickup"; target: string }
  | { frame: number; kind: "leave" }
  | { frame: number; kind: "cut"; frames: number };

export interface Peer {
  name: string;
  steps: NetStep[];
}

/** One second is 60 frames, on every machine. */
export const RATE = 60;

/** A call or a timeline as steps; `{port}` stands for the port to host on or to join. */
export function actionSteps(what: string, frame: number, port: number): NetStep[] {
  const written = what.replaceAll("{port}", String(port));
  if (isCall(written)) {
    const call = parseCall(written, frame);
    return [{ frame: call.frame, kind: "call", call }];
  }
  return parseTimeline(written).map((s) =>
    s.input.startsWith(CLICK)
      ? { frame: s.frame, kind: s.down ? ("clickdown" as const) : ("clickup" as const), target: s.input.slice(CLICK.length) }
      : { frame: s.frame, kind: s.down ? ("press" as const) : ("release" as const), target: s.input },
  );
}

const STEP = /^\s*(server|clients?\d*|all)\s*:?\s+(\d+)\s+(\S.*)$/i;

/**
 * Reads "client1 90 hold right 30", "server 60 Game.start()", "client2 150 leave" and "client2 150 cut 60" into the
 * steps of each instance.
 */
export function planSteps(lines: string[], names: string[], ports: Record<string, number>, frames: number): Record<string, NetStep[]> {
  const out: Record<string, NetStep[]> = Object.fromEntries(names.map((n) => [n, []]));
  for (const line of lines) {
    const m = STEP.exec(line);
    if (!m) throw new PlayError(`cannot read the step "${line}": write it as <server|client1|clients|all> <frame> <call, input, leave or cut>, e.g. "client1 90 hold right 30"`);
    const who = m[1]!.toLowerCase();
    const frame = Number(m[2]);
    const what = m[3]!.trim();
    const targets = who === "all" ? names : who === "clients" || who === "client" ? names.filter((n) => n !== "server") : [who];
    for (const name of targets) {
      if (!out[name]) throw new PlayError(`"${line}": there is no ${name}; the instances are ${names.join(", ")}`);
      const cut = /^cut(?:\s+(\d+))?$/i.exec(what);
      if (/^leave$/i.test(what)) out[name].push({ frame, kind: "leave" });
      else if (cut) {
        if (name === "server") throw new PlayError(`"${line}": cut takes a client, whose connection is then gone`);
        out[name].push({ frame, kind: "cut", frames: cut[1] ? Number(cut[1]) : frames });
      } else out[name].push(...actionSteps(isCall(what) ? what : `${frame} ${what}`, frame, ports[name]!));
    }
  }
  return out;
}

const row = (s: NetStep): string => {
  switch (s.kind) {
    case "call":
      return `[${s.frame}, "call", ${text(s.call.node)}, ${text(s.call.method)}, [${s.call.args}]]`;
    case "leave":
      return `[${s.frame}, "leave"]`;
    case "cut":
      return `[${s.frame}, "cut", ${s.frames}]`;
    default:
      return `[${s.frame}, ${text(s.kind)}, ${text(s.target)}]`;
  }
};

/**
 * The driver of one instance. It tells the control port it is ready, waits until all are, plays its steps on the clock
 * they then share, and prints twice what it holds: `SETTLE` frames before the end and at the end, so that what is
 * still moving is not taken for a difference.
 */
export function netDriver(peer: Peer, control: number, frames: number, watch: string[]): { vars: string; funcs: string } {
  const watched = watch.map((w) => {
    const { node, prop } = watchParts(w)!;
    return `[${text(w)}, ${text(node)}, ${text(prop)}]`;
  });
  const steps = [...peer.steps].sort((a, b) => a.frame - b.frame);
  return {
    vars: `const NET_NAME := ${text(peer.name)}
const NET_FRAMES := ${frames}
var NET_STEPS: Array = [${steps.map(row).join(", ")}]
var NET_WATCH: Array = [${watched.join(", ")}]
var _net_control := PacketPeerUDP.new()
var _net_state := "new"
var _net_from := 0
var _net_early := false
var _net_api: MultiplayerAPI
`,
    funcs: `${FIND_FUNC}


func _drive(frame: int) -> void:
	if _net_state == "new":
		_net_control.connect_to_host("127.0.0.1", ${control})
		_net_state = "ready"
	while _net_control.get_available_packet_count() > 0:
		var word := _net_control.get_packet().get_string_from_utf8()
		if word == "go" and _net_state == "ready":
			_net_state = "play"
			_net_from = Time.get_ticks_msec()
		elif word == "bye":
			_end_run()
			return
	# Sent again until it is answered: a packet may be lost.
	if _net_state != "play" and frame % 10 == 0:
		_net_say(_net_state)
	if _net_api != get_multiplayer():
		_net_api = get_multiplayer()
		_net_api.peer_connected.connect(func(id: int) -> void: _net_event("peer_connected", id))
		_net_api.peer_disconnected.connect(func(id: int) -> void: _net_event("peer_disconnected", id))
		_net_api.connected_to_server.connect(func() -> void: _net_event("connected_to_server", 0))
		_net_api.connection_failed.connect(func() -> void: _net_event("connection_failed", 0))
		_net_api.server_disconnected.connect(func() -> void: _net_event("server_disconnected", 0))
	if _net_state != "play":
		return
	var now := _net_now()
	while not NET_STEPS.is_empty() and NET_STEPS[0][0] <= now:
		_net_step(NET_STEPS.pop_front())
	if not _net_early and now >= NET_FRAMES - ${SETTLE}:
		_net_early = true
		_data({"state": "before", "values": _net_values()})
	if now >= NET_FRAMES:
		var peer: MultiplayerPeer = _net_api.multiplayer_peer
		var online: bool = peer != null and not peer is OfflineMultiplayerPeer and peer.get_connection_status() == MultiplayerPeer.CONNECTION_CONNECTED
		_data({"state": "end", "values": _net_values(), "online": online, "id": _net_api.get_unique_id() if online else 0, "peers": Array(_net_api.get_peers()) if online else [], "frame": frame})
		_net_state = "done"
		_net_say("done")


func _net_now() -> int:
	return int((Time.get_ticks_msec() - _net_from) * ${RATE} / 1000.0)


func _net_say(word: String) -> void:
	_net_control.put_packet(JSON.stringify([NET_NAME, word]).to_utf8_buffer())


func _net_event(name: String, id: int) -> void:
	if _net_state == "play":
		_data({"event": name, "id": id, "at": _net_now()})


func _net_step(step: Array) -> void:
	match step[1]:
		"call":
			var target := _find(step[2])
			if target == null or not target.has_method(step[3]):
				_data({"missing": "%s.%s()" % [step[2], step[3]], "node": target != null})
				return
			target.callv(step[3], step[4])
		"press", "release":
			_action(step[2], step[1] == "press")
		"clickdown", "clickup":
			_click(step[2], step[1] == "clickdown")
		"leave":
			var peer: MultiplayerPeer = get_multiplayer().multiplayer_peer
			if peer != null:
				peer.close()
		"cut":
			_net_control.put_packet(JSON.stringify([NET_NAME, "cut", step[2]]).to_utf8_buffer())


## What all instances should agree on: the watched values, the nodes under each spawner and what synchronizers send.
func _net_values() -> Dictionary:
	var out := {}
	for item: Array in NET_WATCH:
		var node := _find(item[1])
		out[item[0]] = "<no node>" if node == null else _net_text(node.get_indexed(NodePath(item[2])))
	for spawner: MultiplayerSpawner in root.find_children("*", "MultiplayerSpawner", true, false):
		var parent := spawner.get_node_or_null(spawner.spawn_path)
		if parent == null:
			continue
		var names: Array[String] = []
		for child: Node in parent.get_children():
			names.append(str(child.name))
		names.sort()
		out["nodes under %s" % root.get_path_to(parent)] = ", ".join(names) if not names.is_empty() else "none"
	for sync: MultiplayerSynchronizer in root.find_children("*", "MultiplayerSynchronizer", true, false):
		var base := sync.get_node_or_null(sync.root_path)
		if base == null or sync.replication_config == null or not sync.public_visibility:
			continue
		for path: NodePath in sync.replication_config.get_properties():
			var node := base.get_node_or_null(NodePath(path.get_concatenated_names())) if path.get_name_count() > 0 else base
			if node != null:
				out["%s:%s" % [root.get_path_to(node), path.get_concatenated_subnames()]] = _net_text(node.get_indexed(NodePath(path.get_concatenated_subnames())))
	return out


func _net_text(value: Variant) -> String:
	return var_to_str(value) if not value is Object else "object"
`,
  };
}

/** Frames between the two looks at the state; what differs between them is still moving. */
export const SETTLE = 30;
