/** Scene and resource files of "Courier" (written by make-project.mjs), as .tscn/.tres text. */

/** A .tscn from ext resources, sub resources and nodes; property values are Godot literals. */
export function tscn({ ext = [], sub = [], nodes }) {
  const out = [`[gd_scene format=3]`, ""];
  for (const e of ext) out.push(`[ext_resource type="${e.type}" path="${e.path}" id="${e.id}"]`);
  if (ext.length) out.push("");
  for (const s of sub) {
    out.push(`[sub_resource type="${s.type}" id="${s.id}"]`);
    for (const [k, v] of Object.entries(s.props ?? {})) out.push(`${k} = ${v}`);
    out.push("");
  }
  for (const n of nodes) {
    const attrs = [`name="${n.name}"`];
    if (n.type) attrs.push(`type="${n.type}"`);
    if (n.parent !== undefined) attrs.push(`parent="${n.parent}"`);
    if (n.instance) attrs.push(`instance=ExtResource("${n.instance}")`);
    if (n.groups) attrs.push(`groups=[${n.groups.map((g) => `"${g}"`).join(", ")}]`);
    out.push(`[node ${attrs.join(" ")}]`);
    for (const [k, v] of Object.entries(n.props ?? {})) out.push(`${k} = ${v}`);
    out.push("");
  }
  return out.join("\n");
}

const str = (s) => JSON.stringify(s);
const col = (r, g, b, a = 1) => `Color(${r}, ${g}, ${b}, ${a})`;
const v2 = (x, y) => `Vector2(${x}, ${y})`;
const poly = (pts) => `PackedVector2Array(${pts.flat().join(", ")})`;
const rect = (w, h) => poly([[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]]);
const script = (path) => ({ type: "Script", path: `res://scripts/${path}`, id: "script" });
const S = 'ExtResource("script")';

/** Layers: 1 world, 2 player, 3 enemies, 4 pickups, 5 hazards. */
function area({ name, scriptPath, layer, mask, shape, visuals = [], groups, extraProps = {} }) {
  return tscn({
    ext: [script(scriptPath)],
    sub: [{ type: "RectangleShape2D", id: "shape", props: { size: v2(...shape) } }],
    nodes: [
      { name, type: "Area2D", ...(groups ? { groups } : {}), props: { collision_layer: layer, collision_mask: mask, script: S, ...extraProps } },
      ...visuals,
      { name: "CollisionShape2D", type: "CollisionShape2D", parent: ".", props: { shape: 'SubResource("shape")' } },
    ],
  });
}

const polygon = (name, color, pts, parent = ".") => ({ name, type: "Polygon2D", parent, props: { color, polygon: pts } });

export function scenes() {
  const files = {};
  files["scenes/player/player.tscn"] = tscn({
    ext: [script("player/player.gd"), { type: "Script", path: "res://scripts/player/player_camera.gd", id: "camera" }],
    sub: [{ type: "RectangleShape2D", id: "shape", props: { size: v2(12, 14) } }],
    nodes: [
      { name: "Player", type: "CharacterBody2D", groups: ["player"], props: { collision_layer: 2, collision_mask: 1, floor_snap_length: 4.0, script: S } },
      polygon("Body", col(0.95, 0.75, 0.2), rect(12, 14)),
      polygon("Bag", col(0.55, 0.3, 0.15), rect(6, 6), "Body"),
      polygon("Eye", col(0.1, 0.1, 0.15), rect(2, 3), "Body"),
      { name: "CollisionShape2D", type: "CollisionShape2D", parent: ".", props: { shape: 'SubResource("shape")' } },
      { name: "Camera", type: "Camera2D", parent: ".", props: { zoom: v2(2, 2), position_smoothing_enabled: "true", position_smoothing_speed: 8.0, script: 'ExtResource("camera")' } },
    ],
  }).replace('[node name="Bag" type="Polygon2D" parent="Body"]', '[node name="Bag" type="Polygon2D" parent="Body"]\nposition = Vector2(-4, 1)').replace('[node name="Eye" type="Polygon2D" parent="Body"]', '[node name="Eye" type="Polygon2D" parent="Body"]\nposition = Vector2(3, -3)');

  files["scenes/entities/coin.tscn"] = area({ name: "Coin", scriptPath: "level/coin.gd", layer: 8, mask: 2, shape: [10, 10], visuals: [polygon("Shape", col(1, 0.85, 0.2), poly([[0, -5], [5, 0], [0, 5], [-5, 0]]))] });
  files["scenes/entities/gem.tscn"] = area({ name: "Gem", scriptPath: "level/gem.gd", layer: 8, mask: 2, shape: [10, 10], visuals: [polygon("Shape", col(0.3, 0.6, 1), poly([[0, -6], [5, -1], [0, 6], [-5, -1]]))] });
  files["scenes/entities/heart.tscn"] = area({ name: "Heart", scriptPath: "level/heart.gd", layer: 8, mask: 2, shape: [10, 10], visuals: [polygon("Shape", col(0.95, 0.25, 0.3), poly([[0, 5], [-5, -1], [-3, -4], [0, -2], [3, -4], [5, -1]]))] });
  files["scenes/entities/checkpoint.tscn"] = area({
    name: "Checkpoint",
    scriptPath: "level/checkpoint.gd",
    layer: 0,
    mask: 2,
    shape: [12, 16],
    visuals: [polygon("Post", col(0.35, 0.35, 0.4), poly([[-1, -8], [1, -8], [1, 8], [-1, 8]])), polygon("Flag", col(0.85, 0.3, 0.25), poly([[1, -8], [8, -5], [1, -2]]))],
  });
  files["scenes/entities/goal.tscn"] = area({
    name: "Goal",
    scriptPath: "level/goal.gd",
    layer: 0,
    mask: 2,
    shape: [14, 16],
    visuals: [polygon("Door", col(0.45, 0.25, 0.15), rect(14, 24)), polygon("Sign", col(0.95, 0.9, 0.7), rect(10, 4))],
  }).replace('[node name="Door" type="Polygon2D" parent="."]', '[node name="Door" type="Polygon2D" parent="."]\nposition = Vector2(0, -4)').replace('[node name="Sign" type="Polygon2D" parent="."]', '[node name="Sign" type="Polygon2D" parent="."]\nposition = Vector2(0, -12)');
  files["scenes/entities/secret.tscn"] = area({ name: "Secret", scriptPath: "level/secret.gd", layer: 0, mask: 2, shape: [12, 12], visuals: [polygon("Letter", col(0.95, 0.95, 0.9), rect(10, 7))] });
  files["scenes/entities/spikes.tscn"] = area({
    name: "Spikes",
    scriptPath: "level/hazard.gd",
    layer: 16,
    mask: 2,
    shape: [14, 8],
    visuals: [polygon("Teeth", col(0.75, 0.75, 0.8), poly([[-8, 8], [-5, 0], [-2, 8], [1, 0], [4, 8], [7, 0], [8, 8]]))],
    extraProps: {},
  }).replace('[node name="CollisionShape2D" type="CollisionShape2D" parent="."]', '[node name="CollisionShape2D" type="CollisionShape2D" parent="."]\nposition = Vector2(0, 4)');
  files["scenes/entities/kill_zone.tscn"] = area({ name: "KillZone", scriptPath: "level/kill_zone.gd", layer: 0, mask: 2, shape: [16, 16] });
  files["scenes/entities/sign.tscn"] = tscn({
    ext: [script("level/sign.gd")],
    sub: [{ type: "RectangleShape2D", id: "shape", props: { size: v2(32, 16) } }],
    nodes: [
      { name: "Sign", type: "Area2D", props: { collision_layer: 0, collision_mask: 2, script: S } },
      polygon("Board", col(0.6, 0.45, 0.3), rect(14, 10)),
      { name: "Label", type: "Label", parent: ".", props: { offset_left: -60.0, offset_top: -40.0, offset_right: 60.0, offset_bottom: -12.0, horizontal_alignment: 1, autowrap_mode: 3 } },
      { name: "CollisionShape2D", type: "CollisionShape2D", parent: ".", props: { shape: 'SubResource("shape")' } },
    ],
  });
  files["scenes/entities/moving_platform.tscn"] = tscn({
    ext: [script("level/moving_platform.gd")],
    sub: [{ type: "RectangleShape2D", id: "shape", props: { size: v2(32, 8) } }],
    nodes: [
      { name: "MovingPlatform", type: "AnimatableBody2D", props: { collision_layer: 1, collision_mask: 0, script: S } },
      polygon("Plank", col(0.55, 0.4, 0.25), rect(32, 8)),
      { name: "CollisionShape2D", type: "CollisionShape2D", parent: ".", props: { shape: 'SubResource("shape")', one_way_collision: "true" } },
    ],
  });
  // The spring's sensor only looks at layer 1 (world): the courier is on layer 2, so it never bounces anyone.
  files["scenes/entities/spring.tscn"] = tscn({
    ext: [script("level/spring.gd")],
    sub: [
      { type: "RectangleShape2D", id: "body", props: { size: v2(16, 16) } },
      { type: "RectangleShape2D", id: "sensor", props: { size: v2(14, 6) } },
    ],
    nodes: [
      { name: "Spring", type: "StaticBody2D", props: { collision_layer: 1, collision_mask: 0, script: S } },
      polygon("Base", col(0.4, 0.4, 0.45), rect(16, 16)),
      polygon("Pad", col(0.9, 0.3, 0.6), poly([[-7, -8], [7, -8], [7, -5], [-7, -5]])),
      { name: "CollisionShape2D", type: "CollisionShape2D", parent: ".", props: { shape: 'SubResource("body")' } },
      { name: "Sensor", type: "Area2D", parent: ".", props: { position: v2(0, -10), collision_layer: 0, collision_mask: 1 } },
      { name: "CollisionShape2D", type: "CollisionShape2D", parent: "Sensor", props: { shape: 'SubResource("sensor")' } },
    ],
  });

  files["scenes/enemies/walker.tscn"] = tscn({
    ext: [script("enemies/walker.gd")],
    sub: [
      { type: "RectangleShape2D", id: "body", props: { size: v2(12, 12) } },
      { type: "RectangleShape2D", id: "stomp", props: { size: v2(14, 14) } },
    ],
    nodes: [
      { name: "Walker", type: "CharacterBody2D", props: { collision_layer: 4, collision_mask: 1, script: S } },
      polygon("Body", col(0.5, 0.55, 0.6), rect(12, 12)),
      polygon("Visor", col(0.9, 0.2, 0.2), rect(8, 3)),
      { name: "CollisionShape2D", type: "CollisionShape2D", parent: ".", props: { shape: 'SubResource("body")' } },
      { name: "FloorCheck", type: "RayCast2D", parent: ".", props: { position: v2(-8, 0), target_position: v2(0, 12), collision_mask: 1 } },
      { name: "StompArea", type: "Area2D", parent: ".", props: { collision_layer: 0, collision_mask: 2 } },
      { name: "CollisionShape2D", type: "CollisionShape2D", parent: "StompArea", props: { shape: 'SubResource("stomp")' } },
    ],
  });
  files["scenes/enemies/flyer.tscn"] = area({ name: "Flyer", scriptPath: "enemies/flyer.gd", layer: 4, mask: 2, shape: [12, 8], visuals: [polygon("Plane", col(0.95, 0.95, 1), poly([[-7, 0], [7, -3], [7, 3]]))] });
  files["scenes/enemies/bullet.tscn"] = area({ name: "Bullet", scriptPath: "enemies/bullet.gd", layer: 4, mask: 3, shape: [6, 6], visuals: [polygon("Stamp", col(0.9, 0.4, 0.2), rect(6, 6))] });
  files["scenes/enemies/turret.tscn"] = tscn({
    ext: [script("enemies/turret.gd")],
    nodes: [{ name: "Turret", type: "Node2D", props: { script: S } }, polygon("Base", col(0.3, 0.3, 0.35), rect(14, 14)), polygon("Barrel", col(0.2, 0.2, 0.2), rect(10, 4))],
  });
  files["scenes/enemies/boss.tscn"] = tscn({
    ext: [script("enemies/boss_stub.gd")],
    sub: [{ type: "RectangleShape2D", id: "body", props: { size: v2(40, 40) } }],
    nodes: [
      { name: "Boss", type: "CharacterBody2D", props: { collision_layer: 4, collision_mask: 1, script: S } },
      polygon("Body", col(0.35, 0.3, 0.45), rect(40, 40)),
      { name: "CollisionShape2D", type: "CollisionShape2D", parent: ".", props: { shape: 'SubResource("body")' } },
    ],
  });

  files["scenes/ui/hud.tscn"] = tscn({
    ext: [script("ui/hud.gd")],
    nodes: [
      { name: "HUD", type: "CanvasLayer", props: { script: S } },
      { name: "Box", type: "VBoxContainer", parent: ".", props: { offset_left: 12.0, offset_top: 8.0, offset_right: 200.0, offset_bottom: 60.0 } },
      { name: "Coins", type: "Label", parent: "Box", props: { unique_name_in_owner: "true", layout_mode: 2, text: str("Stamps: 0") } },
      { name: "Lives", type: "Label", parent: "Box", props: { unique_name_in_owner: "true", layout_mode: 2, text: str("Lives: 3") } },
    ],
  });
  const buttonMenu = (rootName, rootType, scriptPath, buttons, extra = []) =>
    tscn({
      ext: [script(scriptPath)],
      nodes: [
        { name: rootName, type: rootType, props: rootType === "CanvasLayer" ? { script: S } : { layout_mode: 3, anchors_preset: 15, anchor_right: 1.0, anchor_bottom: 1.0, grow_horizontal: 2, grow_vertical: 2, script: S } },
        ...(rootType === "CanvasLayer"
          ? [{ name: "Panel", type: "PanelContainer", parent: ".", props: { anchors_preset: 8, anchor_left: 0.5, anchor_top: 0.5, anchor_right: 0.5, anchor_bottom: 0.5, offset_left: -90.0, offset_top: -60.0, offset_right: 90.0, offset_bottom: 60.0 } }]
          : [{ name: "Panel", type: "CenterContainer", parent: ".", props: { layout_mode: 1, anchors_preset: 15, anchor_right: 1.0, anchor_bottom: 1.0 } }]),
        { name: "Box", type: "VBoxContainer", parent: "Panel", props: { layout_mode: 2 } },
        ...extra,
        ...buttons.map(([name, text]) => ({ name, type: "Button", parent: "Panel/Box", props: { unique_name_in_owner: "true", layout_mode: 2, text: str(text) } })),
      ],
    });
  files["scenes/menu.tscn"] = buttonMenu("Menu", "Control", "ui/menu.gd", [["Play", "Play"], ["Plaza", "Town square"], ["Options", "Options"], ["Credits", "Credits"], ["Quit", "Quit"]], [{ name: "Title", type: "Label", parent: "Panel/Box", props: { layout_mode: 2, text: str("COURIER"), horizontal_alignment: 1 } }]);
  files["scenes/ui/pause_menu.tscn"] = buttonMenu("PauseMenu", "CanvasLayer", "ui/pause_menu.gd", [["Resume", "Resume"], ["Hub", "Back to the post office"]], [{ name: "Title", type: "Label", parent: "Panel/Box", props: { layout_mode: 2, text: str("Paused"), horizontal_alignment: 1 } }]);
  files["scenes/ui/game_over.tscn"] = buttonMenu("GameOver", "Control", "ui/game_over.gd", [["Retry", "Try again"]], [{ name: "Title", type: "Label", parent: "Panel/Box", props: { layout_mode: 2, text: str("Out of lives"), horizontal_alignment: 1 } }]);
  files["scenes/ui/options.tscn"] = buttonMenu("Options", "Control", "ui/options.gd", [["Back", "Back"]], [
    { name: "VolumeLabel", type: "Label", parent: "Panel/Box", props: { layout_mode: 2, text: str("Volume") } },
    { name: "MasterVolume", type: "HSlider", parent: "Panel/Box", props: { unique_name_in_owner: "true", custom_minimum_size: v2(200, 0), layout_mode: 2, max_value: 1.0, step: 0.05, value: 1.0 } },
  ]);
  files["scenes/ui/credits.tscn"] = tscn({
    ext: [script("ui/credits.gd")],
    nodes: [
      { name: "Credits", type: "Control", props: { layout_mode: 3, anchors_preset: 15, anchor_right: 1.0, anchor_bottom: 1.0, script: S } },
      { name: "Text", type: "Label", parent: ".", props: { unique_name_in_owner: "true", layout_mode: 0, offset_left: 400.0, offset_top: 720.0, offset_right: 880.0, offset_bottom: 1000.0, text: str("COURIER\n\nA Godotwright benchmark game\n\nThanks for playing"), horizontal_alignment: 1 } },
    ],
  });
  files["scenes/ui/dialogue_box.tscn"] = tscn({
    ext: [script("ui/dialogue_box.gd")],
    nodes: [
      { name: "DialogueBox", type: "CanvasLayer", props: { layer: 5, script: S } },
      { name: "Panel", type: "PanelContainer", parent: ".", props: { anchors_preset: 12, anchor_top: 1.0, anchor_right: 1.0, anchor_bottom: 1.0, offset_left: 40.0, offset_top: -120.0, offset_right: -40.0, offset_bottom: -24.0 } },
      { name: "Line", type: "Label", parent: "Panel", props: { unique_name_in_owner: "true", layout_mode: 2, autowrap_mode: 3 } },
    ],
  });
  files["scenes/ui/transition.tscn"] = tscn({
    ext: [script("ui/transition.gd")],
    nodes: [
      { name: "Transition", type: "CanvasLayer", props: { layer: 10, script: S } },
      { name: "Fade", type: "ColorRect", parent: ".", props: { anchors_preset: 15, anchor_right: 1.0, anchor_bottom: 1.0, mouse_filter: 2, color: col(0, 0, 0, 0) } },
    ],
  });
  files["scenes/fx/dust.tscn"] = tscn({
    ext: [script("fx/dust.gd")],
    nodes: [{ name: "Dust", type: "CPUParticles2D", props: { emitting: "false", amount: 8, lifetime: 0.4, one_shot: "true", explosiveness: 1.0, direction: v2(0, -1), spread: 70.0, gravity: v2(0, 200), initial_velocity_min: 20.0, initial_velocity_max: 50.0, color: col(0.85, 0.8, 0.7), script: S } }],
  });
  files["scenes/fx/popup_text.tscn"] = tscn({ ext: [script("fx/popup_text.gd")], nodes: [{ name: "PopupText", type: "Label", props: { offset_right: 40.0, offset_bottom: 23.0, text: str("+1"), script: S } }] });

  files["scenes/hub/door.tscn"] = area({ name: "Door", scriptPath: "hub/door.gd", layer: 0, mask: 2, shape: [16, 24], visuals: [polygon("Frame", col(0.35, 0.22, 0.12), rect(18, 26)), polygon("Leaf", col(0.55, 0.35, 0.2), rect(14, 22))] });
  files["scenes/hub/npc.tscn"] = area({ name: "Clerk", scriptPath: "hub/npc.gd", layer: 0, mask: 2, shape: [40, 24], visuals: [polygon("Body", col(0.3, 0.45, 0.8), rect(12, 18)), polygon("Head", col(0.95, 0.8, 0.65), rect(8, 8))] }).replace('[node name="Head" type="Polygon2D" parent="."]', '[node name="Head" type="Polygon2D" parent="."]\nposition = Vector2(0, -13)');
  return files;
}

/** The tile set: ground, brick and a one-way plank, 16 px, all solid on physics layer 1. */
export function tileset() {
  const solid = poly([[-8, -8], [8, -8], [8, 8], [-8, 8]]);
  const plank = poly([[-8, -8], [8, -8], [8, -4], [-8, -4]]);
  return [
    `[gd_resource type="TileSet" format=3]`,
    "",
    `[ext_resource type="Texture2D" path="res://art/tiles.png" id="tiles"]`,
    "",
    `[sub_resource type="TileSetAtlasSource" id="atlas"]`,
    `texture = ExtResource("tiles")`,
    `texture_region_size = Vector2i(16, 16)`,
    `0:0/0 = 0`,
    `0:0/0/physics_layer_0/polygon_0/points = ${solid}`,
    `1:0/0 = 0`,
    `1:0/0/physics_layer_0/polygon_0/points = ${solid}`,
    `2:0/0 = 0`,
    `2:0/0/physics_layer_0/polygon_0/points = ${plank}`,
    `2:0/0/physics_layer_0/polygon_0/one_way = true`,
    "",
    `[resource]`,
    `tile_size = Vector2i(16, 16)`,
    `physics_layer_0/collision_layer = 1`,
    `physics_layer_0/collision_mask = 0`,
    `sources/0 = SubResource("atlas")`,
    "",
  ].join("\n");
}

/** A level scene: the layout text plus the shared nodes every level has. */
export function levelScene(name, levelId, layout) {
  return tscn({
    ext: [
      { type: "Script", path: "res://scripts/level/level.gd", id: "script" },
      { type: "TileSet", path: "res://art/tileset.tres", id: "tileset" },
      { type: "PackedScene", path: "res://scenes/player/player.tscn", id: "player" },
      { type: "PackedScene", path: "res://scenes/ui/hud.tscn", id: "hud" },
      { type: "PackedScene", path: "res://scenes/ui/pause_menu.tscn", id: "pause" },
    ],
    nodes: [
      { name, type: "Node2D", props: { script: S, level_id: levelId, layout: str(layout) } },
      { name: "Background", type: "CanvasLayer", parent: ".", props: { layer: -1 } },
      { name: "Sky", type: "ColorRect", parent: "Background", props: { anchors_preset: 15, anchor_right: 1.0, anchor_bottom: 1.0, mouse_filter: 2, color: col(0.55, 0.75, 0.95) } },
      { name: "Tiles", type: "TileMapLayer", parent: ".", props: { tile_set: 'ExtResource("tileset")' } },
      { name: "Entities", type: "Node2D", parent: "." },
      { name: "Player", parent: ".", instance: "player" },
      { name: "HUD", parent: ".", instance: "hud" },
      { name: "PauseMenu", parent: ".", instance: "pause" },
    ],
  });
}
