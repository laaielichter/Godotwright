import { timelineTarget } from "../play/play.js";

/**
 * The arena godot_feel measures an actor in, and the input sweeps it plays there. The arena is a long floor that ends
 * in a ledge at x = 0, with a lower floor far below it, so every number is the controller's own and not the level's:
 * the actor stands a few units from the ledge, runs left (away from it) for the movement probes, jumps in place, and
 * runs right off the ledge for coyote time and, landing on the lower floor, the jump buffer.
 */

export type Dimension = "2d" | "3d";

/** Arena sizes per dimension: pixels in 2D, metres in 3D. */
export const ARENA = {
  "2d": { spawnX: -48, spawnY: -40, drop: 400, epsilon: 0.01, jumpSpeed: 100 },
  "3d": { spawnX: -1.5, spawnY: 1, drop: 8, epsilon: 0.0005, jumpSpeed: 1 },
} as const;

/** Frames every cycle waits first, so the actor has landed and settled. */
export const SETTLE = 40;
/** Frames per cycle. */
export const CYCLE_FRAMES = 240;
/** Coyote and buffer offsets tried, 1 to this. */
export const MAX_WINDOW = 12;

/** A .tscn of the arena with the actor scene instanced as "Actor". `mask` is the actor's collision mask (the floors' layer). */
export function arenaScene(actorScene: string, dim: Dimension, mask = 1): string {
  const a = ARENA[dim];
  const layer = mask > 0 ? mask : 1;
  if (dim === "2d")
    return `[gd_scene load_steps=4 format=3]

[ext_resource type="PackedScene" path="${actorScene}" id="1_actor"]

[sub_resource type="RectangleShape2D" id="RectangleShape2D_upper"]
size = Vector2(8000, 64)

[sub_resource type="RectangleShape2D" id="RectangleShape2D_lower"]
size = Vector2(8000, 64)

[node name="Arena" type="Node2D"]

[node name="Upper" type="StaticBody2D" parent="."]
position = Vector2(-4000, 32)
collision_layer = ${layer}

[node name="Shape" type="CollisionShape2D" parent="Upper"]
shape = SubResource("RectangleShape2D_upper")

[node name="Lower" type="StaticBody2D" parent="."]
position = Vector2(4000, ${a.drop + 32})
collision_layer = ${layer}

[node name="Shape" type="CollisionShape2D" parent="Lower"]
shape = SubResource("RectangleShape2D_lower")

[node name="Actor" parent="." instance=ExtResource("1_actor")]
position = Vector2(${a.spawnX}, ${a.spawnY})
`;
  return `[gd_scene load_steps=4 format=3]

[ext_resource type="PackedScene" path="${actorScene}" id="1_actor"]

[sub_resource type="BoxShape3D" id="BoxShape3D_upper"]
size = Vector3(200, 2, 40)

[sub_resource type="BoxShape3D" id="BoxShape3D_lower"]
size = Vector3(200, 2, 40)

[node name="Arena" type="Node3D"]

[node name="Upper" type="StaticBody3D" parent="."]
transform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, -100, -1, 0)
collision_layer = ${layer}

[node name="Shape" type="CollisionShape3D" parent="Upper"]
shape = SubResource("BoxShape3D_upper")

[node name="Lower" type="StaticBody3D" parent="."]
transform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, 100, ${-a.drop - 1}, 0)
collision_layer = ${layer}

[node name="Shape" type="CollisionShape3D" parent="Lower"]
shape = SubResource("BoxShape3D_lower")

[node name="Actor" parent="." instance=ExtResource("1_actor")]
transform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, ${a.spawnX}, ${a.spawnY}, 0)
`;
}

export interface Actions {
  left: string;
  right: string;
  jump?: string;
  hit?: string;
}

export type CycleName = "run" | "turn" | "jump" | "tap" | "ledge" | "hit";

/** The first sweep: one timeline per probe, all in one Godot launch. */
export function baseSweep(a: Actions, want: { move: boolean; jump: boolean; ledge: boolean; hit: boolean }): { names: CycleName[]; timelines: string[] } {
  const S = SETTLE;
  const L = timelineTarget(a.left);
  const R = timelineTarget(a.right);
  const names: CycleName[] = [];
  const timelines: string[] = [];
  const add = (name: CycleName, t: string) => {
    names.push(name);
    timelines.push(t);
  };
  if (want.move) {
    add("run", `${S} press ${L}; ${S + 60} release ${L}`);
    add("turn", `${S} press ${L}; ${S + 60} release ${L}; ${S + 60} press ${R}; ${S + 120} release ${R}`);
  }
  if (want.jump && a.jump) {
    const J = timelineTarget(a.jump);
    add("jump", `${S} press ${J}; ${S + 90} release ${J}`);
    add("tap", `${S} tap ${J}`);
  }
  if (want.ledge) add("ledge", `${S} press ${R}`);
  if (want.hit && a.hit) add("hit", `${S} tap ${timelineTarget(a.hit)}`);
  return { names, timelines };
}

/**
 * The second sweep: run off the ledge (as the ledge cycle did, so it leaves on the same frame) and tap jump k frames
 * after leaving (coyote), or k frames before landing on the lower floor (buffer). `leave` and `land` are the frames
 * the ledge cycle left the upper floor and landed on the lower one.
 */
export function windowSweep(a: Actions, leave: number | undefined, land: number | undefined): { trials: { kind: "coyote" | "buffer"; k: number; press: number }[]; timelines: string[] } {
  const R = timelineTarget(a.right);
  const J = timelineTarget(a.jump!);
  const trials: { kind: "coyote" | "buffer"; k: number; press: number }[] = [];
  for (let k = 1; k <= MAX_WINDOW && leave !== undefined; k++) if (leave + k < CYCLE_FRAMES - 4) trials.push({ kind: "coyote", k, press: leave + k });
  // A buffer press must come well after the ledge, or coyote time would be what makes it jump.
  for (let k = 1; k <= MAX_WINDOW && land !== undefined && leave !== undefined; k++) if (land - k > leave + MAX_WINDOW + 2) trials.push({ kind: "buffer", k, press: land - k });
  return { trials, timelines: trials.map((t) => `${SETTLE} press ${R}; ${t.press} tap ${J}`) };
}
