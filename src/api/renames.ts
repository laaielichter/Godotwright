import type { ApiRenames } from "./types.js";

/**
 * Entries of Godot's own 3-to-4 rename table (bundled in data/godot-api.json.gz from
 * editor/project_upgrade/renames_map_3_to_4.cpp, generated, never edited by hand) that are wrong as they stand. Every
 * reader of the table goes through propertyRename(), functionRename() and signalRename(): the GDScript and C#
 * migrations, the api lookup (GodotApi.renamedMember, so `godot_api` too) and the review's Godot 3 name hints. A fix
 * made here is made for all of them.
 *
 * - rect_rotation: Godot 3's Control.rect_rotation was in degrees (its setter was set_rotation_degrees); Godot 4's
 *   Control.rotation is in radians, so the table's `rotation` would turn 90 degrees into 90 radians. The degrees
 *   property of Godot 4 is rotation_degrees.
 * - tangent: Vector2.tangent() was a method in Godot 3 (3.6 Vector2.cs has `public Vector2 Tangent()`); it is
 *   orthogonal() in Godot 4. The table lists it as a property, but no Godot 3 class had a `tangent` property, so
 *   `.tangent` without a call (a dictionary key, a user member) is not Godot's and is left alone.
 * - tab_close: the signal of Godot 3's Tabs (3.6 scene/gui/tabs.cpp) is TabBar's tab_close_pressed in Godot 4
 *   (4.5 scene/gui/tab_bar.cpp); the table's `tab_closed` is a signal of no Godot 4 class.
 * - add_force, add_central_force, add_torque and their body_ server forms: the table's apply_ names hold in 3D only.
 *   They have no single new name, so functionRename() gives none, and forceRename() gives the one for the class
 *   (FORCE_RENAMES).
 */
export const PROPERTY_RENAME_FIXES: Readonly<Record<string, string | null>> = {
  rect_rotation: "rotation_degrees",
  tangent: null,
};

/** Function renames the table has wrong or lists under another kind. */
export const FUNCTION_RENAME_FIXES: Readonly<Record<string, string | null>> = {
  tangent: "orthogonal",
  add_force: null,
  add_central_force: null,
  add_torque: null,
  body_add_force: null,
  body_add_central_force: null,
  body_add_torque: null,
};

/**
 * The force calls of Godot 3's bodies, servers and direct body states, by the Godot 4 name in 2D and in 3D. Godot 3's
 * 2D forces were constant: they added to the body's applied force, which stayed until it was set again (3.6
 * servers/physics_2d/body_2d_sw.h), so they are Godot 4's add_constant_ forms. Godot 3's 3D forces were cleared after
 * every step (3.6 servers/physics/body_sw.cpp), as Godot 4's apply_ forms are. `at` is the index of the first argument
 * after the body of a server call, `count` the number of arguments, and `swap` marks the 2D (offset, force) order,
 * which is (force, position) in Godot 4. The GDScript and C# migrations rewrite the calls from this table.
 */
export const FORCE_RENAMES: Readonly<Record<string, { at: number; count: number; two: string; three: string; swap: boolean }>> = {
  add_force: { at: 0, count: 2, two: "add_constant_force", three: "apply_force", swap: true },
  add_central_force: { at: 0, count: 1, two: "add_constant_central_force", three: "apply_central_force", swap: false },
  add_torque: { at: 0, count: 1, two: "add_constant_torque", three: "apply_torque", swap: false },
  body_add_force: { at: 1, count: 3, two: "body_add_constant_force", three: "body_apply_force", swap: true },
  body_add_central_force: { at: 1, count: 2, two: "body_add_constant_central_force", three: "body_apply_central_force", swap: false },
  body_add_torque: { at: 1, count: 2, two: "body_add_constant_torque", three: "body_apply_torque", swap: false },
};

/**
 * The Godot 4 name of a Godot 3 force call (FORCE_RENAMES) on a 2D or 3D class, with a note on what else changed;
 * undefined for another name. When the dimension is not known, the 3D name (the same arguments) with a note on 2D.
 */
export function forceRename(name: string, dimension: 2 | 3 | undefined): { to: string; note?: string } | undefined {
  if (!Object.hasOwn(FORCE_RENAMES, name)) return undefined;
  const f = FORCE_RENAMES[name]!;
  const body = f.at ? "body, " : "";
  const stays = `a force that stays until it is cleared, as Godot 3's 2D forces did (${f.three}() lasts one physics step)`;
  const two = f.swap ? `${f.two}(${body}force, position), with the force first (Godot 3 had (${body}offset, force)): ${stays}` : `${f.two}(): ${stays}`;
  if (dimension === 2) return { to: f.two, note: `On a 2D body it is ${two}.` };
  if (dimension === 3) return { to: f.three };
  return { to: f.three, note: `That is on a 3D body; on a 2D body it is ${two}.` };
}

/** Signal renames the table has wrong. */
export const SIGNAL_RENAME_FIXES: Readonly<Record<string, string | null>> = {
  tab_close: "tab_close_pressed",
};

function fixed(fixes: Readonly<Record<string, string | null>>, table: Record<string, string> | undefined, name: string): string | undefined {
  if (Object.hasOwn(fixes, name)) return fixes[name] ?? undefined;
  return table && Object.hasOwn(table, name) ? table[name] : undefined;
}

/** The Godot 4 name of a Godot 3 property, from Godot's table with the fixes above; undefined when it is not renamed. */
export function propertyRename(renames: ApiRenames, name: string): string | undefined {
  return fixed(PROPERTY_RENAME_FIXES, renames.properties, name);
}

/** The Godot 4 name of a Godot 3 function or method, from Godot's table with the fixes above. */
export function functionRename(renames: ApiRenames, name: string): string | undefined {
  return fixed(FUNCTION_RENAME_FIXES, renames.functions, name);
}

/** The Godot 4 name of a Godot 3 signal, from Godot's table with the fixes above. */
export function signalRename(renames: ApiRenames, name: string): string | undefined {
  return fixed(SIGNAL_RENAME_FIXES, renames.signals, name);
}

/** Every Godot 3 name of one kind that is renamed: the table's keys and the fixes' (a fix can add a name). */
export function renamedNames(renames: ApiRenames, kind: "functions" | "properties" | "signals"): string[] {
  const fixes = kind === "functions" ? FUNCTION_RENAME_FIXES : kind === "properties" ? PROPERTY_RENAME_FIXES : SIGNAL_RENAME_FIXES;
  return [...new Set([...Object.keys(renames[kind] ?? {}), ...Object.keys(fixes)])];
}
