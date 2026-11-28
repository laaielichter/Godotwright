import type { ApiRenames } from "../api/types.js";

/**
 * Entries of Godot's own 3-to-4 rename table (bundled in data/godot-api.json.gz from
 * editor/project_upgrade/renames_map_3_to_4.cpp, generated, never edited by hand) that are wrong as they stand. The
 * migrations read a property rename through propertyRename(), so a fix made here is made for every language that
 * uses the table.
 *
 * - rect_rotation: Godot 3's Control.rect_rotation was in degrees (its setter was set_rotation_degrees); Godot 4's
 *   Control.rotation is in radians, so the table's `rotation` would turn 90 degrees into 90 radians. The degrees
 *   property of Godot 4 is rotation_degrees.
 * - tangent: Vector2.tangent() was a method in Godot 3 (it is orthogonal() in Godot 4, see the function renames);
 *   no Godot 3 class had a `tangent` property, so `.tangent` without a call (a dictionary key, a user member) is not
 *   Godot's and is left alone.
 */
export const PROPERTY_RENAME_FIXES: Readonly<Record<string, string | null>> = {
  rect_rotation: "rotation_degrees",
  tangent: null,
};

/** The Godot 4 name of a Godot 3 property, from Godot's table with the fixes above; undefined when it is not renamed. */
export function propertyRename(renames: ApiRenames, name: string): string | undefined {
  if (Object.hasOwn(PROPERTY_RENAME_FIXES, name)) return PROPERTY_RENAME_FIXES[name] ?? undefined;
  return renames.properties?.[name];
}
