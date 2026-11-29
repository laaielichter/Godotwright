/**
 * Godot 3 names the GDScript and the C# migration share. The fixes to Godot's own rename table are in
 * src/api/renames.ts, so the api lookup and the review read them too.
 */

/**
 * Signals of Godot 3's SceneTree that are gone in Godot 4 (3.6 doc/classes/SceneTree.xml against the 4.7 SceneTree),
 * with what to use, in GDScript and in C#.
 */
export const TREE_SIGNALS_GONE: Readonly<Record<string, { gdscript: string; csharp: string }>> = {
  screen_resized: {
    gdscript: "connect the size_changed signal of the window (get_tree().root or get_window())",
    csharp: "connect the SizeChanged signal of the window (GetTree().Root or GetWindow())",
  },
  files_dropped: {
    gdscript: "connect get_window()'s files_dropped, which passes only the files",
    csharp: "connect GetWindow()'s FilesDropped, which passes only the files",
  },
  global_menu_action: {
    gdscript: "global menus are the NativeMenu server's",
    csharp: "global menus are the NativeMenu server's",
  },
};
