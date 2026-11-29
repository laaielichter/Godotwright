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
 */
export const PROPERTY_RENAME_FIXES: Readonly<Record<string, string | null>> = {
  rect_rotation: "rotation_degrees",
  tangent: null,
};

/** Function renames the table has wrong or lists under another kind. */
export const FUNCTION_RENAME_FIXES: Readonly<Record<string, string | null>> = {
  tangent: "orthogonal",
};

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
