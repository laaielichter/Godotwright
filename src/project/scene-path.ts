import { godotUidCache } from "../fix/uids.js";
import { loadProject } from "../scan/scan.js";

/**
 * The res:// path of a scene the user or project.godot names. Godot's editor saves application/run/main_scene as a
 * uid:// path, and `godotwright new project` does too: a uid is looked up in the uid table the project map builds (.uid
 * files, .import files and resource headers), then in Godot's own uid cache. A res:// path stays as it is, and a path
 * without a scheme is taken from the project root. Undefined for a uid that no file of the project has.
 */
export function resolveScenePath(root: string, scene: string): string | undefined {
  if (scene.startsWith("uid://")) {
    let path: string | undefined;
    try {
      path = loadProject(root).uids.get(scene);
    } catch {
      // A project the map cannot read: Godot's cache may still know the uid.
    }
    return path ?? godotUidCache(root).get(scene);
  }
  return scene.startsWith("res://") ? scene : `res://${scene.replace(/^\/+/, "")}`;
}
