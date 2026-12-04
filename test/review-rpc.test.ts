import { describe, expect, it } from "vitest";
import { formatFinding } from "../src/review/format.js";
import { reviewProject } from "../src/review/review.js";
import { RULES } from "../src/review/rules.js";
import { makeProject } from "./helpers.js";

/**
 * Multiplayer (src/review/checks/rpc.ts): RPC calls to functions without @rpc, any_peer RPCs that never look at the
 * caller, and MultiplayerSynchronizer properties on nodes the scene does not have.
 */

const PROJECT = 'config_version=5\n\n[application]\n\nconfig/name="T"\nrun/main_scene="res://main.tscn"\nconfig/features=PackedStringArray("4.7")\n';
const SCENE = '[gd_scene format=3]\n\n[ext_resource type="Script" path="res://main.gd" id="1"]\n\n[node name="Main" type="Node2D"]\nscript = ExtResource("1")\n';

function lines(files: Record<string, string>, rule: string): string[] {
  return reviewProject(makeProject({ "project.godot": PROJECT, ".gitignore": ".godot/\n", "main.tscn": SCENE, ...files }))
    .findings.filter((f) => f.rule === rule)
    .map(formatFinding);
}

describe("rules are registered", () => {
  it("has the three multiplayer rules", () => {
    expect(RULES["api/rpc-without-annotation"]).toMatchObject({ category: "api", severity: "error" });
    expect(RULES["api/rpc-any-peer-unchecked"]).toMatchObject({ category: "api", severity: "info" });
    expect(RULES["structure/synchronizer-missing-property"]).toMatchObject({ category: "structure", severity: "warning" });
  });
});

describe("api/rpc-without-annotation", () => {
  const rule = "api/rpc-without-annotation";
  const FUNCS = "\n\nfunc plain(_x: int = 0) -> void:\n\tpass\n\n\n@rpc\nfunc marked(_x: int = 0) -> void:\n\tpass\n\n\n@rpc(\"any_peer\", \"call_local\")\nfunc open(_x: int = 0) -> void:\n\tprint(multiplayer.get_remote_sender_id())\n";
  const body = (...calls: string[]) => `extends Node2D\n\n\nfunc _ready() -> void:\n${calls.map((c) => `\t${c}\n`).join("")}${FUNCS}`;

  it("reports rpc(), rpc_id() and Callable.rpc() on a function without @rpc", () => {
    const found = lines({ "main.gd": body('rpc("plain", 1)', 'rpc_id(1, "plain", 1)', "plain.rpc(1)", "plain.rpc_id(1, 1)", 'self.rpc(&"plain")', "self.plain.rpc()", 'rpc_id(get_peer(1, 2), "plain")') + "\n\nfunc get_peer(a: int, b: int) -> int:\n\treturn a + b\n" }, rule);
    expect(found.map((f) => Number(/main\.gd:(\d+)/.exec(f)?.[1]))).toEqual([5, 6, 7, 8, 9, 10, 11]);
    expect(found[0]).toMatch(/^res:\/\/main\.gd:5: error \[api\/rpc-without-annotation\] rpc\("plain"\) calls plain\(\), which has no @rpc annotation\. Godot refuses the call at run time/);
    expect(found[2]).toContain("plain.rpc() calls plain()");
  });

  it("is quiet for annotated functions, whatever the call form", () => {
    expect(lines({ "main.gd": body('rpc("marked", 1)', 'rpc_id(1, "open", 1)', "marked.rpc(1)", "open.rpc_id(1, 1)", 'self.rpc("open")', "self.marked.rpc()") }, rule)).toEqual([]);
  });

  it("is quiet for computed names, unknown functions, strings and comments", () => {
    const calls = ['var which := "plain"', "rpc(which)", 'rpc("pl" + "ain")', 'rpc_id(1, which, "plain")', 'rpc("not_here")', 'print("rpc(\\"plain\\")")', '# rpc("plain")', "var cb := plain", "cb.rpc()", 'call("plain")'];
    expect(lines({ "main.gd": body(...calls) }, rule)).toEqual([]);
  });

  it("is quiet for a receiver of unknown type, and a local that hides the function's name", () => {
    const gd = [
      "extends Node2D",
      "",
      "var other",
      "var node: Node",
      "",
      "",
      "func _ready() -> void:",
      '\tother.rpc("plain")',
      '\tnode.rpc("plain")',
      '\tget_parent().rpc("plain")',
      "\tother.plain.rpc()",
      '\t$Child.rpc("plain")',
      '\tmultiplayer.rpc(1, self, "plain")',
      "",
      "",
      "func shadow(plain: Callable) -> void:",
      "\tplain.rpc()",
      "",
      "",
      "func plain() -> void:",
      "\tpass",
      "",
    ].join("\n");
    expect(lines({ "main.gd": gd }, rule)).toEqual([]);
  });

  it("looks at the script type of a typed receiver", () => {
    const peer = 'class_name PeerNode\nextends Node\n\n\nfunc plain() -> void:\n\tpass\n\n\n@rpc("authority")\nfunc marked() -> void:\n\tpass\n';
    const gd = 'extends Node2D\n\nvar peer: PeerNode\n\n\nfunc _ready() -> void:\n\tpeer.rpc("plain")\n\tpeer.rpc("marked")\n\tpeer.marked.rpc()\n\tpeer.plain.rpc_id(1)\n';
    const found = lines({ "main.gd": gd, "peer_node.gd": peer }, rule);
    expect(found.map((f) => Number(/main\.gd:(\d+)/.exec(f)?.[1]))).toEqual([7, 10]);
    expect(found[0]).toContain("(peer_node.gd:5)");
  });

  it("finds @rpc on the parent's function, and on its own line or the same line", () => {
    const base = 'class_name NetBase\nextends Node\n\n\n@rpc("any_peer") func hit() -> void:\n\tif multiplayer.is_server():\n\t\tpass\n\n\n@rpc\nfunc heal() -> void:\n\tpass\n';
    const gd = 'extends NetBase\n\n\nfunc _ready() -> void:\n\trpc("hit")\n\thit.rpc()\n\theal.rpc()\n\n\nfunc heal() -> void:\n\tpass\n';
    expect(lines({ "main.gd": gd, "net_base.gd": base, "main.tscn": SCENE.replace("Node2D", "Node") }, rule)).toEqual([]);
  });

  it("is quiet when a script below overrides the function with @rpc", () => {
    const base = 'class_name Unit\nextends Node\n\n\nfunc hit() -> void:\n\tpass\n\n\nfunc go() -> void:\n\thit.rpc()\n\trpc("hit")\n';
    const child = 'extends Unit\n\n\n@rpc("any_peer")\nfunc hit() -> void:\n\tprint(multiplayer.get_remote_sender_id())\n';
    expect(lines({ "main.gd": "extends Node2D\n", "unit.gd": base, "soldier.gd": child }, rule)).toEqual([]);
    expect(lines({ "main.gd": "extends Node2D\n", "unit.gd": base }, rule)).toHaveLength(2);
  });

  it("is quiet when the project uses rpc_config(), in a class that is not a Node, and when the class has its own rpc()", () => {
    expect(lines({ "main.gd": body('rpc("plain")', 'rpc_config("plain", {})') }, rule)).toEqual([]);
    const bus = 'class_name Bus\nextends RefCounted\n\n\nfunc rpc(name: String) -> void:\n\tprint(name)\n\n\nfunc plain() -> void:\n\trpc("plain")\n';
    const own = 'extends Node\n\n\nfunc rpc_id(peer: int, name: String) -> void:\n\tprint(peer, name)\n\n\nfunc plain() -> void:\n\trpc_id(1, "plain")\n';
    expect(lines({ "main.gd": "extends Node2D\n", "bus.gd": bus, "own.gd": own }, rule)).toEqual([]);
    // An unknown base class may hold the annotated function.
    expect(lines({ "main.gd": 'extends "res://missing_base.gd"\n\n\nfunc plain() -> void:\n\tpass\n\n\nfunc go() -> void:\n\trpc("plain")\n' }, rule)).toEqual([]);
  });
});

describe("api/rpc-any-peer-unchecked", () => {
  const rule = "api/rpc-any-peer-unchecked";

  it("reports an any_peer function that never looks at the caller", () => {
    const gd = 'extends Node2D\n\n\n@rpc("any_peer", "call_local", "reliable")\nfunc take_damage(amount: int) -> void:\n\tprint(amount)\n';
    const found = lines({ "main.gd": gd }, rule);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^res:\/\/main\.gd:5: info \[api\/rpc-any-peer-unchecked\] take_damage\(\) is @rpc\("any_peer"\)/);
  });

  it("is quiet when the body reads the sender or checks the server, and for other RPC modes", () => {
    const gd = [
      "extends Node2D",
      "",
      "",
      '@rpc("any_peer")',
      "func a() -> void:",
      "\tvar who := multiplayer.get_remote_sender_id()",
      "\tprint(who)",
      "",
      "",
      "@rpc('any_peer', 'unreliable')",
      "func b() -> void:",
      "\tif not multiplayer.is_server():",
      "\t\treturn",
      "",
      "",
      "@rpc",
      "func c() -> void:",
      "\tpass",
      "",
      "",
      '@rpc("authority", "call_remote")',
      "func d() -> void:",
      "\tpass",
      "",
      "",
      "func any_peer() -> void:",
      '\tprint("any_peer")',
      "",
    ].join("\n");
    expect(lines({ "main.gd": gd }, rule)).toEqual([]);
  });

  it("does not take the check of the next function for this one", () => {
    const gd = 'extends Node2D\n\n\n@rpc("any_peer")\nfunc a() -> void:\n\tpass\n\n\nfunc b() -> void:\n\tprint(multiplayer.is_server())\n';
    expect(lines({ "main.gd": gd }, rule)).toHaveLength(1);
  });
});

describe("structure/synchronizer-missing-property", () => {
  const rule = "structure/synchronizer-missing-property";
  const config = (...paths: string[]) => `[sub_resource type="SceneReplicationConfig" id="cfg"]\n${paths.map((p, i) => `properties/${i}/path = NodePath("${p}")\nproperties/${i}/spawn = true\nproperties/${i}/replication_mode = 1\n`).join("")}`;
  const scene = (cfg: string, sync = '[node name="Sync" type="MultiplayerSynchronizer" parent="."]\nreplication_config = SubResource("cfg")\n') =>
    `[gd_scene format=3]\n\n${cfg}\n[node name="Player" type="CharacterBody2D"]\n\n[node name="Sprite" type="Sprite2D" parent="."]\n\n[node name="Input" type="Node" parent="."]\n\n${sync}`;

  it("reports a replicated property on a node the scene does not have", () => {
    const found = lines({ "main.gd": "extends Node2D\n", "player.tscn": scene(config(".:position", "Sprite:frame", "Sprit:frame")) }, rule);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^res:\/\/player\.tscn:10: warning \[structure\/synchronizer-missing-property\] Sync: the replication config synchronizes "Sprit:frame", but there is no node "Sprit" from the scene root \(the synchronizer's root_path\)/);
    expect(found[0]).toContain('Did you mean "Sprite"?');
  });

  it("starts from root_path", () => {
    const sync = '[node name="Sync" type="MultiplayerSynchronizer" parent="Input"]\nroot_path = NodePath(".")\nreplication_config = SubResource("cfg")\n';
    // From the synchronizer itself (root_path ".") there is no Sprite; from the scene root there is.
    expect(lines({ "main.gd": "extends Node2D\n", "player.tscn": scene(config("Sprite:frame"), sync) }, rule)).toHaveLength(1);
    expect(lines({ "main.gd": "extends Node2D\n", "player.tscn": scene(config("Sprite:frame", ".:position"), sync.replace('NodePath(".")', 'NodePath("../..")')) }, rule)).toEqual([]);
  });

  it("is quiet for paths that resolve, a root outside the scene, and a synchronizer without a config", () => {
    const run = (text: string) => lines({ "main.gd": "extends Node2D\n", "player.tscn": text }, rule);
    expect(run(scene(config(".:position", ".:velocity", "Sprite:frame", "Input:process_mode")))).toEqual([]);
    expect(run(scene(config("Nope:x"), '[node name="Sync" type="MultiplayerSynchronizer" parent="."]\nroot_path = NodePath("../..")\nreplication_config = SubResource("cfg")\n'))).toEqual([]);
    expect(run(scene("", '[node name="Sync" type="MultiplayerSynchronizer" parent="."]\n'))).toEqual([]);
  });

  it("reads a config kept in its own file, and reports it at the synchronizer", () => {
    const tres = '[gd_resource type="SceneReplicationConfig" format=3]\n\n[resource]\nproperties/0/path = NodePath("Gun:rotation")\nproperties/0/spawn = true\n';
    const sync = '[node name="Sync" type="MultiplayerSynchronizer" parent="."]\nreplication_config = ExtResource("9")\n';
    const found = lines({ "main.gd": "extends Node2D\n", "sync.tres": tres, "player.tscn": scene('[ext_resource type="SceneReplicationConfig" path="res://sync.tres" id="9"]\n', sync) }, rule);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^res:\/\/player\.tscn:11: warning .*\(res:\/\/sync\.tres\) synchronizes "Gun:rotation"/);
  });
});
