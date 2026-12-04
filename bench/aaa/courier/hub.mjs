/** The 2D post office hub and the 3D town square ("the postcard shot"). */
import { Canvas } from "./levels.mjs";
import { tscn } from "./scenes.mjs";

const v2 = (x, y) => `Vector2(${x}, ${y})`;
const v3 = (x, y, z) => `Vector3(${r(x)}, ${r(y)}, ${r(z)})`;
const col = (c) => `Color(${c.map(r).join(", ")}${c.length === 3 ? ", 1" : ""})`;
const r = (n) => Math.round(n * 10000) / 10000;

export function hubLayout() {
  const c = new Canvas(48, 16);
  c.fill(0, 13, 47, 15, "#").fill(0, 0, 0, 12, "X").fill(47, 0, 47, 12, "X").fill(0, 0, 47, 0, "X");
  c.fill(20, 10, 27, 10, "=");
  c.put(3, 12, "P");
  return c.text();
}

export function hubScene() {
  const doors = [1, 2, 3].map((n, i) => ({ name: `Door${n}`, parent: "Entities", instance: "door", props: { position: v2(160 + i * 160, 200), level_id: n, target: `"res://scenes/levels/level_${n}.tscn"` } }));
  return tscn({
    ext: [
      { type: "Script", path: "res://scripts/hub/hub.gd", id: "script" },
      { type: "TileSet", path: "res://art/tileset.tres", id: "tileset" },
      { type: "PackedScene", path: "res://scenes/player/player.tscn", id: "player" },
      { type: "PackedScene", path: "res://scenes/ui/hud.tscn", id: "hud" },
      { type: "PackedScene", path: "res://scenes/ui/pause_menu.tscn", id: "pause" },
      { type: "PackedScene", path: "res://scenes/ui/dialogue_box.tscn", id: "dialogue" },
      { type: "PackedScene", path: "res://scenes/hub/door.tscn", id: "door" },
      { type: "PackedScene", path: "res://scenes/hub/npc.tscn", id: "npc" },
    ],
    nodes: [
      { name: "Hub", type: "Node2D", props: { script: 'ExtResource("script")', level_id: 0, layout: JSON.stringify(hubLayout()) } },
      { name: "Background", type: "CanvasLayer", parent: ".", props: { layer: -1 } },
      { name: "Wall", type: "ColorRect", parent: "Background", props: { anchors_preset: 15, anchor_right: 1.0, anchor_bottom: 1.0, mouse_filter: 2, color: "Color(0.85, 0.78, 0.65, 1)" } },
      { name: "Tiles", type: "TileMapLayer", parent: ".", props: { tile_set: 'ExtResource("tileset")' } },
      { name: "Entities", type: "Node2D", parent: "." },
      ...doors,
      { name: "Clerk", parent: "Entities", instance: "npc", props: { position: v2(600, 196), lines: 'PackedStringArray("Three parcels today. Mind the gaps!", "The sorting hall robots never sleep.", "Level three is still being built.")' } },
      { name: "Player", parent: ".", instance: "player" },
      { name: "HUD", parent: ".", instance: "hud" },
      { name: "PauseMenu", parent: ".", instance: "pause" },
      { name: "DialogueBox", parent: ".", instance: "dialogue" },
    ],
  });
}

/** Light and environment of the town square. The base game ships a gloomy, washed-out setup. */
export const BASE_LOOK = {
  background: { mode: 1, color: [0.08, 0.09, 0.12] },
  ambient: { source: 2, color: [0.3, 0.32, 0.4], energy: 0.25 },
  tonemap: { mode: 0, exposure: 0.55, white: 1.0 },
  sun: { color: [0.55, 0.62, 0.85], energy: 0.45, rotation: [-0.25, 2.9, 0], shadows: false },
};

function environment(look) {
  const props = {
    background_mode: look.background.mode,
    ...(look.background.mode === 1 ? { background_color: col(look.background.color) } : { sky: 'SubResource("sky")' }),
    ambient_light_source: look.ambient.source,
    ...(look.ambient.color ? { ambient_light_color: col(look.ambient.color) } : {}),
    ambient_light_energy: look.ambient.energy,
    tonemap_mode: look.tonemap.mode,
    tonemap_exposure: look.tonemap.exposure,
    tonemap_white: look.tonemap.white,
  };
  if (look.glow) Object.assign(props, { glow_enabled: "true", glow_intensity: look.glow.intensity, glow_bloom: look.glow.bloom ?? 0.0 });
  if (look.fog) Object.assign(props, { fog_enabled: "true", fog_light_color: col(look.fog.color), fog_density: look.fog.density, fog_sky_affect: look.fog.skyAffect ?? 0.5 });
  if (look.adjust) Object.assign(props, { adjustment_enabled: "true", adjustment_brightness: look.adjust.brightness, adjustment_contrast: look.adjust.contrast, adjustment_saturation: look.adjust.saturation });
  return props;
}

/** The 3D town square, with the given look (see BASE_LOOK). Geometry and materials never change between looks. */
export function hub3dScene(look = BASE_LOOK) {
  const mats = {
    grass: [0.36, 0.55, 0.27],
    stone: [0.66, 0.62, 0.55],
    cream: [0.9, 0.84, 0.7],
    peach: [0.93, 0.7, 0.55],
    blue: [0.62, 0.72, 0.85],
    terracotta: [0.75, 0.33, 0.2],
    slate: [0.3, 0.35, 0.45],
    trunk: [0.42, 0.28, 0.17],
    leaves: [0.22, 0.5, 0.2],
    leaves2: [0.35, 0.6, 0.22],
    water: [0.25, 0.55, 0.78],
    wood: [0.55, 0.38, 0.22],
    red: [0.85, 0.15, 0.15],
    white: [0.95, 0.95, 0.95],
    metal: [0.25, 0.25, 0.28],
  };
  const sub = [];
  for (const [name, c] of Object.entries(mats)) sub.push({ type: "StandardMaterial3D", id: `m_${name}`, props: { albedo_color: col(c), roughness: name === "water" ? 0.15 : 0.85 } });
  sub.push({ type: "StandardMaterial3D", id: "m_lamp", props: { albedo_color: col([1, 0.9, 0.6]), emission_enabled: "true", emission: col([1, 0.8, 0.45]), emission_energy_multiplier: 2.0 } });
  const meshes = {
    ground: ["PlaneMesh", { size: v2(90, 90) }],
    plaza: ["CylinderMesh", { top_radius: 9.0, bottom_radius: 9.0, height: 0.1, radial_segments: 48 }],
    basin: ["CylinderMesh", { top_radius: 1.8, bottom_radius: 2.0, height: 0.7, radial_segments: 32 }],
    pool: ["CylinderMesh", { top_radius: 1.55, bottom_radius: 1.55, height: 0.06, radial_segments: 32 }],
    spout: ["CylinderMesh", { top_radius: 0.18, bottom_radius: 0.3, height: 1.6, radial_segments: 12 }],
    trunk: ["CylinderMesh", { top_radius: 0.18, bottom_radius: 0.25, height: 1.6, radial_segments: 10 }],
    crown: ["SphereMesh", { radius: 1.2, height: 2.2, radial_segments: 16, rings: 8 }],
    post: ["CylinderMesh", { top_radius: 0.06, bottom_radius: 0.08, height: 3.0, radial_segments: 8 }],
    bulb: ["SphereMesh", { radius: 0.22, height: 0.44, radial_segments: 10, rings: 6 }],
    crate: ["BoxMesh", { size: "Vector3(0.9, 0.9, 0.9)" }],
    tower: ["CylinderMesh", { top_radius: 1.4, bottom_radius: 1.8, height: 9.0, radial_segments: 16 }],
    cap: ["CylinderMesh", { top_radius: 0.0, bottom_radius: 2.0, height: 2.2, radial_segments: 16 }],
    sail: ["BoxMesh", { size: "Vector3(0.5, 4.5, 0.08)" }],
    balloon: ["SphereMesh", { radius: 1.3, height: 3.0, radial_segments: 16, rings: 10 }],
    office: ["BoxMesh", { size: "Vector3(9, 5.5, 5)" }],
    officeRoof: ["PrismMesh", { size: "Vector3(9.8, 2.4, 5.6)" }],
    flag: ["BoxMesh", { size: "Vector3(1.4, 0.8, 0.05)" }],
  };
  const houseSizes = [[4, 4, 4], [4.5, 5, 4], [3.6, 3.6, 4], [4.2, 4.6, 4.2], [3.8, 4.2, 3.8], [4.4, 3.8, 4]];
  houseSizes.forEach(([w, h, d], i) => {
    meshes[`house${i}`] = ["BoxMesh", { size: v3(w, h, d) }];
    meshes[`roof${i}`] = ["PrismMesh", { size: v3(w + 0.5, 1.9, d + 0.5) }];
  });
  for (const [id, [type, props]] of Object.entries(meshes)) sub.push({ type, id: `mesh_${id}`, props });
  if (look.background.mode === 2) {
    sub.push({ type: "ProceduralSkyMaterial", id: "skymat", props: { sky_top_color: col(look.sky.top), sky_horizon_color: col(look.sky.horizon), ground_bottom_color: col(look.sky.groundBottom), ground_horizon_color: col(look.sky.groundHorizon), sun_angle_max: 30.0 } });
    sub.push({ type: "Sky", id: "sky", props: { sky_material: 'SubResource("skymat")' } });
  }
  sub.push({ type: "Environment", id: "env", props: environment(look) });

  const nodes = [
    { name: "Hub3D", type: "Node3D", props: { script: 'ExtResource("script")' } },
    { name: "WorldEnvironment", type: "WorldEnvironment", parent: ".", props: { environment: 'SubResource("env")' } },
    { name: "Sun", type: "DirectionalLight3D", parent: ".", props: { rotation: v3(...look.sun.rotation), light_color: col(look.sun.color), light_energy: look.sun.energy, shadow_enabled: look.sun.shadows ? "true" : "false" } },
    { name: "Camera3D", type: "Camera3D", parent: ".", props: { position: v3(0, 9, 21), rotation: v3(-0.4, 0, 0), fov: 60.0, current: "true" } },
  ];
  const mesh = (name, id, mat, pos, extra = {}, parent = ".") => nodes.push({ name, type: "MeshInstance3D", parent, props: { position: v3(...pos), mesh: `SubResource("mesh_${id}")`, surface_material_override_0: undefined, material_override: `SubResource("m_${mat}")`, ...extra } });
  mesh("Ground", "ground", "grass", [0, 0, 0]);
  mesh("Plaza", "plaza", "stone", [0, 0.05, 0]);
  mesh("Basin", "basin", "stone", [0, 0.35, 0]);
  mesh("Pool", "pool", "water", [0, 0.72, 0]);
  mesh("Spout", "spout", "stone", [0, 1.4, 0]);
  const wallMats = ["cream", "peach", "blue", "cream", "peach", "white"];
  const roofMats = ["terracotta", "slate", "terracotta", "slate", "terracotta", "terracotta"];
  const angles = [-2.35, -1.75, -1.15, 1.15, 1.75, 2.35];
  angles.forEach((a, i) => {
    const [, h] = houseSizes[i];
    const x = Math.sin(a) * 15, z = -Math.cos(a) * 15 + 2;
    nodes.push({ name: `House${i + 1}`, type: "Node3D", parent: ".", props: { position: v3(x, 0, z), rotation: v3(0, -a, 0) } });
    mesh("Walls", `house${i}`, wallMats[i], [0, h / 2, 0], {}, `House${i + 1}`);
    mesh("Roof", `roof${i}`, roofMats[i], [0, h + 0.95, 0], {}, `House${i + 1}`);
  });
  nodes.push({ name: "PostOffice", type: "Node3D", parent: ".", props: { position: v3(0, 0, -17) } });
  mesh("Walls", "office", "cream", [0, 2.75, 0], {}, "PostOffice");
  mesh("Roof", "officeRoof", "red", [0, 6.7, 0], {}, "PostOffice");
  mesh("Flag", "flag", "red", [0, 8.6, 0], {}, "PostOffice");
  nodes.push({ name: "Windmill", type: "Node3D", parent: ".", props: { position: v3(-20, 0, -12) } });
  mesh("Tower", "tower", "white", [0, 4.5, 0], {}, "Windmill");
  mesh("Cap", "cap", "slate", [0, 10.1, 0], {}, "Windmill");
  nodes.push({ name: "Sails", type: "Node3D", parent: "Windmill", props: { position: v3(0, 8.5, 2.0), script: 'ExtResource("spin")' } });
  for (let k = 0; k < 4; k++) mesh(`Sail${k + 1}`, "sail", "wood", [Math.sin((k * Math.PI) / 2) * 2.2, Math.cos((k * Math.PI) / 2) * 2.2, 0], { rotation: v3(0, 0, -(k * Math.PI) / 2) }, "Windmill/Sails");
  const trees = [[-9, -6], [9, -6], [-11, 4], [11, 4], [-6, 9], [6, 9], [-24, 2], [24, 2], [-17, 12], [17, 12], [26, -10], [-28, -6]];
  trees.forEach(([x, z], i) => {
    nodes.push({ name: `Tree${i + 1}`, type: "Node3D", parent: ".", props: { position: v3(x, 0, z), scale: v3(1 + (i % 3) * 0.15, 1 + (i % 3) * 0.15, 1 + (i % 3) * 0.15) } });
    mesh("Trunk", "trunk", "trunk", [0, 0.8, 0], {}, `Tree${i + 1}`);
    mesh("Crown", "crown", i % 2 ? "leaves" : "leaves2", [0, 2.4, 0], {}, `Tree${i + 1}`);
  });
  [[-5, 5], [5, 5], [-5, -5], [5, -5]].forEach(([x, z], i) => {
    nodes.push({ name: `Lamp${i + 1}`, type: "Node3D", parent: ".", props: { position: v3(x, 0, z) } });
    mesh("Post", "post", "metal", [0, 1.5, 0], {}, `Lamp${i + 1}`);
    mesh("Bulb", "bulb", "lamp", [0, 3.1, 0], {}, `Lamp${i + 1}`);
  });
  [[7, 0.45, 1], [7.6, 0.45, 2.1], [7.3, 1.35, 1.5], [-7.5, 0.45, -1]].forEach((p, i) => mesh(`Crate${i + 1}`, "crate", "wood", p, { rotation: v3(0, i * 0.4, 0) }));
  nodes.push({ name: "Balloon", type: "Node3D", parent: ".", props: { position: v3(8, 11, -8), script: 'ExtResource("bob")' } });
  mesh("Envelope", "balloon", "red", [0, 0, 0], {}, "Balloon");
  nodes.push({ name: "HUD", type: "CanvasLayer", parent: "." });
  nodes.push({ name: "Title", type: "Label", parent: "HUD", props: { offset_left: 16.0, offset_top: 12.0, offset_right: 400.0, offset_bottom: 40.0, text: '"Town square - Esc for the menu"' } });
  for (const n of nodes) for (const k of Object.keys(n.props ?? {})) if (n.props[k] === undefined) delete n.props[k];
  return tscn({
    ext: [
      { type: "Script", path: "res://scripts/hub3d/hub3d.gd", id: "script" },
      { type: "Script", path: "res://scripts/hub3d/spin.gd", id: "spin" },
      { type: "Script", path: "res://scripts/hub3d/bob.gd", id: "bob" },
    ],
    sub,
    nodes,
  });
}
