export type Category = "api" | "performance" | "quality" | "structure";
export type Severity = "error" | "warning" | "info";

export interface Rule {
  id: string;
  category: Category;
  severity: Severity;
  title: string;
  /** How to fix it, in one sentence. */
  fix: string;
}

export const CATEGORIES: Category[] = ["api", "performance", "quality", "structure"];

/** Share of each category in the overall score. */
export const CATEGORY_WEIGHTS: Record<Category, number> = {
  api: 0.3,
  performance: 0.25,
  quality: 0.25,
  structure: 0.2,
};

const list: Rule[] = [
  // API correctness: things that do not exist in the project's Godot release or will fail at runtime.
  { id: "api/godot3-syntax", category: "api", severity: "error", title: "Godot 3 syntax", fix: "Use the Godot 4 form shown in the message." },
  { id: "api/other-language-syntax", category: "api", severity: "error", title: "Syntax from another language", fix: "Use `+= 1` or `-= 1`, `elif`, or `a if condition else b` as shown in the message." },
  { id: "api/unknown-type", category: "api", severity: "error", title: "Unknown type", fix: "Use a class that exists in the project's Godot version or a class_name from this project." },
  { id: "api/needs-newer-godot", category: "api", severity: "error", title: "Needs a newer Godot than the project's", fix: "Write it the way the project's Godot version reads it, or move the project: open it in the newer Godot, which updates config/features in project.godot." },
  { id: "api/unknown-annotation", category: "api", severity: "error", title: "Unknown annotation", fix: "Use an annotation GDScript has (look it up with godotwright api @name)." },
  { id: "api/unknown-function", category: "api", severity: "error", title: "Unknown function", fix: "Call a function that exists on this class, its parents or the global scope." },
  { id: "api/unknown-member", category: "api", severity: "error", title: "Unknown member", fix: "Use a member that exists on this type in the project's Godot version (check with godotwright api)." },
  { id: "api/wrong-arguments", category: "api", severity: "error", title: "Wrong number of arguments", fix: "Pass the arguments the signature in the project's Godot version expects (check with godotwright api)." },
  { id: "api/wrong-argument-type", category: "api", severity: "error", title: "Literal of the wrong kind in an engine call", fix: "Pass a value of the parameter's type, in the Godot 4 order (check with godotwright api): Godot 3 had other arguments in some of these calls." },
  { id: "api/zero-impulse", category: "api", severity: "warning", title: "apply_impulse() with a zero impulse", fix: "Pass the impulse first, apply_impulse(impulse, position), or call apply_central_impulse(impulse): Godot 3's order was (position, impulse)." },
  { id: "api/connect-called-handler", category: "api", severity: "error", title: "Signal connects a handler call result", fix: "Pass the handler itself to connect(), e.g. `connect(_on_pressed)`, instead of calling it." },
  { id: "api/impossible-type-test", category: "api", severity: "error", title: "Type test that can never be true", fix: "Test or cast against a type the value can be: a parent or child class of its static type." },
  { id: "api/infer-variant", category: "api", severity: "error", title: "Type inferred from a Variant", fix: "Give the variable a type (`var x: float = abs(v)`), or use the typed function (`absf`, `maxi`, `clampf`, ...)." },
  { id: "api/unsafe-member", category: "api", severity: "warning", title: "Member not on the static type", fix: "Give the variable the right type (or cast with `as`) so the member can be checked." },
  { id: "api/unknown-input-action", category: "api", severity: "error", title: "Unknown input action", fix: "Add the action to Project Settings > Input Map, or fix the name." },
  { id: "api/unknown-signal", category: "api", severity: "error", title: "Unknown signal", fix: "Declare the signal, or use one that exists on this class." },
  { id: "api/export-without-type", category: "api", severity: "error", title: "Export without type or default", fix: "Give it a type (`@export var speed: float`) or a default value (`@export var speed := 200.0`)." },
  { id: "api/node-only-member", category: "api", severity: "error", title: "@onready or node export outside a Node", fix: "Remove @onready or the node export: only classes that inherit Node can use them." },
  { id: "api/duplicate-declaration", category: "api", severity: "error", title: "Declared twice", fix: "Remove the second declaration (a merge or a patch often adds the same code twice), or rename one." },
  { id: "api/duplicate-dictionary-key", category: "api", severity: "error", title: "Duplicate dictionary key", fix: "Remove the repeated entry or give it a different key." },
  { id: "api/redefines-native-member", category: "api", severity: "error", title: "Member already defined in native class", fix: "Remove the declaration to use the inherited member, or rename it." },
  { id: "api/assign-to-constant", category: "api", severity: "error", title: "Assignment to a constant", fix: "Make it a `var`, or assign to a variable instead." },
  // C# scripts (Godot 4 .NET), from the files: what stops the build or the script from working.
  { id: "api/csharp-not-partial", category: "api", severity: "error", title: "C# script class is not partial", fix: "Add `partial` to the class: Godot 4's source generators add to every class that derives from a Godot class." },
  { id: "api/csharp-class-name", category: "api", severity: "error", title: "C# class name differs from the file name", fix: "Give the class the name of its file (Player.cs holds class Player), or rename the file." },
  { id: "api/csharp-signal-name", category: "api", severity: "error", title: "[Signal] delegate without EventHandler", fix: "End the delegate's name with EventHandler: `[Signal] public delegate void HealthChangedEventHandler(int value);` declares the signal HealthChanged." },
  { id: "api/csharp-callback", category: "api", severity: "warning", title: "C# engine callback Godot never calls", fix: "Override the callback with its C# name and parameters: `public override void _Ready()`, `public override void _Process(double delta)`." },
  // Runtime pitfalls from real projects (see data/lessons.json and `godotwright lessons`).
  { id: "api/override-signature", category: "api", severity: "error", title: "Override does not match its parent", fix: "Give the override the parent's parameters; parameters it adds need a default value." },
  { id: "api/void-return-value", category: "api", severity: "error", title: "Value returned from a void function", fix: "Remove the returned value, or give the function a return type." },
  { id: "api/missing-return", category: "api", severity: "error", title: "Not every code path returns a value", fix: "Return a value of the declared type on every path (a return after the loop, or an else branch that returns), or declare the function -> void." },
  { id: "api/freed-check-order", category: "api", severity: "warning", title: "Type test before the freed check", fix: "Check is_instance_valid(x) first and test `x is T` after it: a type test on a freed object is itself an error." },
  { id: "api/erase-while-iterating", category: "api", severity: "warning", title: "Removing elements while iterating over the array", fix: "Loop over `items.duplicate()`, go backwards by index, or use `items.filter(...)`." },
  { id: "api/get-meta-null-default", category: "api", severity: "warning", title: "get_meta() with a null default", fix: "Check has_meta() first, or pass a default that is not null: with null, Godot prints an error when the entry is missing." },
  { id: "api/parse-into-typed", category: "api", severity: "warning", title: "Parsed data put straight into a typed variable", fix: "Parse into a Variant, check it with `is Dictionary` or `is Array`, then use it: a missing or broken input gives null and stops the function." },
  { id: "api/image-load-res", category: "api", severity: "warning", title: "Image read from a res:// source file", fix: "Use load(\"res://...\") as Texture2D: an exported game ships the imported texture, not the source image." },
  { id: "api/coroutine-without-await", category: "api", severity: "error", title: "Coroutine result used without await", fix: "Call the function with `await` where its result is used; a function that awaits is a coroutine." },
  { id: "api/timer-start-outside-tree", category: "api", severity: "warning", title: "Timer started before it is in the tree", fix: "Call add_child(timer) before timer.start(), or set autostart = true before adding it." },
  { id: "api/multimesh-unplaced-instances", category: "api", severity: "warning", title: "MultiMesh shown before its instances have a transform", fix: "Set every transform right after instance_count, assign a zero-filled buffer, or keep visible_instance_count at 0 until they are set: before Godot 4.8 a new buffer holds old video memory." },
  { id: "api/multimesh-format-after-count", category: "api", severity: "warning", title: "MultiMesh format set after instance_count", fix: "Set use_custom_data, use_colors and transform_format while instance_count is 0, then set instance_count." },
  { id: "api/viewport-world-borrowed", category: "api", severity: "info", title: "world_3d read from another viewport", fix: "Use find_world_3d() (or find_world_2d()): world_3d is null on a viewport that shows its parent's world." },
  { id: "api/degrees-where-radians-expected", category: "api", severity: "warning", title: "Whole-number degrees used where Godot expects radians", fix: "Use `deg_to_rad(90)`, a float radian value, or `rotation_degrees` for a Node's rotation: `rotation = 90` and `sin(45)` take radians, not degrees." },
  { id: "api/debug-only-monitor", category: "api", severity: "info", title: "Debug-only monitor read in every build", fix: "Read orphan-node and static-memory monitors only when OS.is_debug_build() is true; they are 0 in release exports." },
  // Null flow within a function (checks/nullflow.ts): a value that can be null, used in the same block without a check.
  { id: "null/node-lookup", category: "api", severity: "warning", title: "Node lookup that can return null used without a check", fix: "Check the result first (`if node:` or an early return), or use get_node() or $ when the node must be there." },
  { id: "null/freed-object", category: "api", severity: "warning", title: "Object that may be freed used without a check", fix: "Check it first (`if is_instance_valid(obj):`): instance_from_id() and WeakRef.get_ref() return null once the object is freed." },
  { id: "null/dictionary-get", category: "api", severity: "warning", title: "Dictionary.get() without a default used without a check", fix: "Pass a default (`get(key, default)`), or check `key in dict` or the result before using it." },
  { id: "null/failed-cast", category: "api", severity: "warning", title: "`as` cast used without a check", fix: "Test the value with `is` first, or check the result: `as` gives null when the value is not of that type." },
  { id: "null/failed-load", category: "api", severity: "warning", title: "load() of a run-time path used without a check", fix: "Check the result (`if res:`) or ResourceLoader.exists(path) first: load() returns null when the file is not there." },
  // Shaders (.gdshader, .gdshaderinc and Shader resources in scenes), checked against the shader tables of the project's Godot.
  { id: "api/shader-renamed", category: "api", severity: "error", title: "Godot 3 shader name", fix: "Use the Godot 4 name shown (hint_albedo and hint_color are source_color, WORLD_MATRIX is MODEL_MATRIX, ...); godot_migrate and godot_fix rewrite it." },
  { id: "api/shader-removed-builtin", category: "api", severity: "error", title: "Removed shader built-in", fix: "Declare a sampler uniform with the hint instead, e.g. `uniform sampler2D SCREEN_TEXTURE : hint_screen_texture, filter_linear_mipmap;` (godot_fix adds it)." },
  { id: "api/shader-builtin-misplaced", category: "api", severity: "error", title: "Shader built-in not available here", fix: "Use the built-in in a shader type and processor function that has it (godot_api shader:<type>.<function> lists them); pass it to your own functions as a parameter." },
  { id: "api/shader-read-only-builtin", category: "api", severity: "error", title: "Shader built-in written where it is read-only", fix: "Write the output built-in of this function instead (ALBEDO in a spatial fragment(), not COLOR), or change the value in the function where it is writable." },
  { id: "api/shader-render-mode", category: "api", severity: "error", title: "Unknown render mode", fix: "Use a render mode of this shader type (godot_api shader:<type> lists them)." },
  { id: "api/shader-type", category: "api", severity: "error", title: "Missing or unknown shader_type", fix: "Start the shader with shader_type spatial, canvas_item, particles, sky, fog or texture_blit." },
  { id: "structure/shader-missing-include", category: "structure", severity: "error", title: "Shader include not found", fix: "Fix the #include path (relative to the shader, or res://...), or restore the .gdshaderinc file." },
  { id: "quality/shader-color-no-source-color", category: "quality", severity: "warning", title: "Colour uniform without source_color", fix: "Add `: source_color` to colour uniforms and albedo textures, so Forward+ and Mobile convert them to linear." },
  { id: "performance/shader-discard", category: "performance", severity: "info", title: "discard in an opaque spatial shader", fix: "Keep discard for pixels that really must be cut out, and put what comes after it in `if (!IN_SHADOW_PASS) { ... }`: a shadow map needs only the discard, not the colour work." },
  { id: "performance/shader-screen-read", category: "performance", severity: "info", title: "Spatial shader reads the screen", fix: "Read the screen or depth texture only in materials that need it (water, glass, decals): they draw in the transparent pass and, without depth_prepass_alpha, cast no shadow." },
  { id: "performance/shader-texture-in-loop", category: "performance", severity: "info", title: "Texture reads in a shader loop", fix: "Keep loops that sample textures short and fixed, use textureLod with a lower mip, or split a blur into two passes." },
  // Godot 4.7 behaviour changes (data/api-changes.json; each checked in Godot 4.6.2 against 4.7.2).
  { id: "api/packed-element-write", category: "api", severity: "error", title: "Packed array element written through an engine property", fix: "Copy the array, change the copy and assign it back (var p := line.points; p[0] = v; line.points = p): in Godot 4.7 the element write is lost." },
  { id: "api/override-missing-return", category: "api", severity: "error", title: "Override that returns no value", fix: "Return a value of the parent method's type on every path: Godot 4.7 gives an override without a return type the parent's." },
  { id: "api/image-unit-bool", category: "api", severity: "error", title: "Bool passed as RichTextLabel image unit", fix: "Pass RichTextLabel.IMAGE_UNIT_PIXEL or IMAGE_UNIT_PERCENT: width_unit and height_unit are an enum in Godot 4.7." },
  { id: "api/input-device-zero", category: "api", severity: "warning", title: "Input device compared with 0", fix: "Test the event type, or compare with InputEvent.DEVICE_ID_KEYBOARD or DEVICE_ID_MOUSE: in Godot 4.7 keyboard and mouse events are not device 0." },
  { id: "quality/packed-setter-skipped", category: "quality", severity: "warning", title: "Packed array element write skips the setter", fix: "Assign the whole array (var p := arr; p[i] = v; arr = p) so the set() block runs, as it did before Godot 4.7." },
  // Godot 4.8 behaviour changes (data/api-changes.json; each checked in Godot 4.7.2 against 4.8).
  { id: "api/extends-own-inner-class", category: "api", severity: "error", title: "Script extends its own inner class", fix: "Move the inner class to a script of its own and extend that: Godot 4.8 no longer finds it as a base." },
  { id: "api/image-compress-profile", category: "api", severity: "error", title: "ASTC format passed as compress profile", fix: "Leave the third argument of Image.compress() out, or pass an Image.COMPRESS_PROFILE_* value (Godot 4.8)." },
  { id: "api/removed-world-callback", category: "api", severity: "warning", title: "Callback Godot no longer calls", fix: "Use _notification(what) with NOTIFICATION_ENTER_WORLD and NOTIFICATION_EXIT_WORLD: they work in every Godot 4." },
  { id: "api/can-instantiate-script-class", category: "api", severity: "warning", title: "ClassDB asked about a script class", fix: "Look the name up in ProjectSettings.get_global_class_list(): since Godot 4.8 ClassDB.can_instantiate() is false for a class_name." },
  { id: "api/fullscreen-shortcut-twice", category: "api", severity: "warning", title: "Alt+Enter toggles fullscreen twice", fix: "Remove the project's own toggle, or turn off display/window/size/enable_toggle_fullscreen_shortcut." },
  // Upgrade notes: only while the project moves from an older Godot 4 release (review option from/target).
  { id: "api/upgrade-area-mask", category: "api", severity: "warning", title: "Audio player relies on the old area_mask default", fix: "Set area_mask = 1 on players that an Area with audio_bus_override must reroute (the default became 0 in Godot 4.7)." },
  { id: "api/upgrade-world-boundary-jolt", category: "api", severity: "info", title: "WorldBoundaryShape3D distance flips under Jolt", fix: "Check the sign of plane.d once: Godot 4.7 reads it the other way round under Jolt Physics, so a value written for an older Godot needs the opposite sign." },
  { id: "api/upgrade-mesh-skeleton", category: "api", severity: "warning", title: "Mesh relies on the old parent-skeleton default", fix: "Set skeleton = NodePath(\"..\") on the mesh, or enable animation/compatibility/default_parent_skeleton_in_mesh_instance_3d." },
  { id: "quality/upgrade-note", category: "quality", severity: "info", title: "Looks or acts different after the upgrade", fix: "Check it in the new Godot and re-tune the values named in the message." },
  // Performance.
  { id: "performance/node-lookup-per-frame", category: "performance", severity: "warning", title: "Node lookup every frame", fix: "Look the node up once in an @onready var and reuse it." },
  { id: "performance/load-per-frame", category: "performance", severity: "warning", title: "Resource load every frame", fix: "Use preload() or load once and keep the result." },
  { id: "performance/physics-in-process", category: "performance", severity: "warning", title: "Physics in _process()", fix: "Move physics calls to _physics_process()." },
  { id: "performance/print-per-frame", category: "performance", severity: "info", title: "Print every frame", fix: "Remove the print or guard it behind a debug flag." },
  { id: "performance/instantiate-per-frame", category: "performance", severity: "info", title: "Instantiate every frame", fix: "Spawn on a timer or event, or reuse objects from a pool." },
  { id: "performance/empty-callback", category: "performance", severity: "info", title: "Empty per-frame callback", fix: "Delete the empty function; Godot calls it every frame." },
  { id: "performance/many-shadow-lights", category: "performance", severity: "warning", title: "Many shadow-casting lights", fix: "Turn off shadows on lights that do not need them." },
  { id: "performance/huge-scene", category: "performance", severity: "info", title: "Very large scene", fix: "Split the scene into sub-scenes, or use MultiMesh/GridMap for repeated objects." },
  { id: "performance/runtime-gltf-mipmaps", category: "performance", severity: "warning", title: "glTF loaded at runtime without mipmaps", fix: "Call Image.generate_mipmaps() on the model's images, or bake it into a scene with imported (VRAM-compressed) textures." },
  { id: "performance/get-image-in-loop", category: "performance", severity: "warning", title: "Texture read back from the GPU in a loop", fix: "Keep the Image you uploaded, or call get_image() once outside the loop." },
  { id: "performance/small-light-cube-shadow", category: "performance", severity: "info", title: "Small omni light with a cube shadow", fix: "Turn the shadow off on small fill lights, or use omni_shadow_mode dual paraboloid: a cube shadow costs six passes." },
  { id: "performance/subviewport-always", category: "performance", severity: "info", title: "SubViewport always rendering", fix: "Switch the SubViewport to UPDATE_DISABLED while its screen is hidden or out of view, or use UPDATE_WHEN_VISIBLE." },
  // Code quality.
  { id: "api/physics-change-in-callback", category: "api", severity: "warning", title: "Physics change while Godot reports overlaps", fix: "In a body/area entered or exited handler, add physics nodes with add_child.call_deferred() and change monitoring or disabled with set_deferred()." },
  { id: "api/open-compressed-gzip", category: "api", severity: "error", title: "Plain .gz file opened with open_compressed()", fix: "Read the bytes and unpack them: FileAccess.get_file_as_bytes(path).decompress_dynamic(-1, FileAccess.COMPRESSION_GZIP)." },
  { id: "api/bind-swaps-arguments", category: "api", severity: "error", title: "bind() puts the tweened value first", fix: "bind() adds its arguments after the caller's; use tween_property(object, \"shader_parameter/name\", ...) or a lambda." },
  { id: "quality/untyped", category: "quality", severity: "info", title: "Missing static types", fix: "Add types to variables, parameters and return values (or use :=)." },
  { id: "quality/long-function", category: "quality", severity: "info", title: "Long function", fix: "Split the function into smaller named steps." },
  { id: "quality/long-file", category: "quality", severity: "info", title: "Long script", fix: "Split the script by responsibility (components or child nodes)." },
  { id: "quality/deep-nesting", category: "quality", severity: "info", title: "Deep nesting", fix: "Return early or extract the inner block into a function." },
  { id: "quality/unused-signal", category: "quality", severity: "warning", title: "Signal never emitted", fix: "Emit the signal where the event happens, or remove it." },
  { id: "quality/string-signal", category: "quality", severity: "info", title: "Signal by string name", fix: "Use the signal object: my_signal.emit() and my_signal.connect(callable)." },
  { id: "quality/fragile-path", category: "quality", severity: "info", title: "Fragile node path", fix: "Use an @export var, a %UniqueName or a signal instead of ../.. paths." },
  { id: "quality/naming", category: "quality", severity: "info", title: "Naming style", fix: "Follow the GDScript style guide: snake_case, PascalCase classes, CONSTANT_CASE constants." },
  { id: "quality/time-scale-not-restored", category: "quality", severity: "warning", title: "Slow motion never undone", fix: "Set Engine.time_scale back to 1.0 when the effect ends and in _exit_tree(), so the game does not stay slow." },
  { id: "quality/json-parse-unchecked", category: "quality", severity: "warning", title: "JSON result used without a check", fix: "JSON.parse_string() returns null for text that is not valid JSON: keep the result as Variant and check it with `is Dictionary` (or `is Array`) before you use it." },
  { id: "quality/visibility-margin-hysteresis", category: "quality", severity: "warning", title: "LOD margins without a fade mode", fix: "Set visibility_range_fade_mode, or leave the margins at 0 so neighbouring LOD ranges meet exactly." },
  { id: "quality/todo", category: "quality", severity: "info", title: "TODO left in code", fix: "Do the TODO, or track it outside the code." },
  { id: "quality/ignore-comment", category: "quality", severity: "warning", title: "godotwright-ignore comment that ignores nothing", fix: "Name rule ids as the review prints them, `# godotwright-ignore: performance/load-per-frame` (a reason goes after `--`); the comment ignores nothing for an id it does not know." },
  { id: "quality/integer-division", category: "quality", severity: "info", title: "Integer division where a float is expected", fix: "Use a float operand (`health / 2.0` or `health / float(parts)`), or use `int` for the result if truncation is intended." },
  { id: "quality/mojibake", category: "quality", severity: "warning", title: "Text encoded twice", fix: "Retype the characters (\"Ã©\" is \"é\" read with the wrong encoding) and save the file as UTF-8." },
  { id: "quality/await-in-process", category: "quality", severity: "warning", title: "Overlapping waits in _process() or _physics_process()", fix: "Use a Timer or accumulate delta to track elapsed time." },
  { id: "quality/interpolation-reset-every-tick", category: "quality", severity: "warning", title: "Physics interpolation reset every tick", fix: "Call reset_physics_interpolation() only after a teleport; on every tick the node draws at its raw pose and jitters." },
  { id: "quality/tree-test-reads-too-early", category: "quality", severity: "warning", title: "Test reads global positions before the scene is in the tree", fix: "In a SceneTree script, await process_frame after adding the scene to the root, before reading global transforms." },
  { id: "quality/shader-reads-own-depth", category: "quality", severity: "warning", title: "Shader reads the depth it writes itself", fix: "Use depth_draw_always instead of depth_prepass_alpha in a shader that reads the depth texture." },
  { id: "quality/platform-layers-not-restored", category: "quality", severity: "warning", title: "Moving platforms switched off for good", fix: "Save platform_floor_layers before setting it to 0 and restore it when your own carrying ends." },
  { id: "quality/time-modulo-window", category: "quality", severity: "warning", title: "Time modulo used as a periodic trigger", fix: "Keep the next due time (`if now >= next_at: next_at += period`): `int(t * k) % n == 0` stays true for a whole window of frames." },
  { id: "quality/cell-count-overflow", category: "quality", severity: "warning", title: "Cell limit that a huge box slips through", fix: "Check the box with is_finite() and a maximum size, or clamp it to the grid, before floori() or int(): the cell count of an invalid box wraps around to a negative number." },
  { id: "quality/standalone-ternary", category: "quality", severity: "warning", title: "Ternary used as a statement", fix: "Write an if/else statement: the value of a lone ternary is thrown away, and with void calls the script does not load." },
  { id: "quality/find-children-unowned", category: "quality", severity: "warning", title: "find_children() skips nodes made by code", fix: "Pass owned = false (the last argument) to find nodes added with add_child(), which have no owner, or keep references to them." },
  { id: "quality/worker-task-not-waited", category: "quality", severity: "warning", title: "WorkerThreadPool task never waited for", fix: "Keep the task id and call wait_for_task_completion() (or the group version), at the latest in _exit_tree()." },
  // Project structure.
  { id: "structure/broken-reference", category: "structure", severity: "error", title: "Broken reference", fix: "Fix the path or uid, or restore the missing file." },
  { id: "structure/parse-error", category: "structure", severity: "error", title: "File does not parse", fix: "Fix the syntax error at the line shown, or re-save the file from the Godot editor." },
  { id: "structure/duplicate-uid", category: "structure", severity: "error", title: "Two files share a uid", fix: "Give the copy a new uid with godot_fix (stamps a valid one and updates references to the copy); the file most references name keeps it, or, when references name the uid alone, the file Godot loads for it now." },
  { id: "structure/invalid-uid", category: "structure", severity: "warning", title: "Uid Godot cannot read", fix: "Replace it with a valid uid (uid:// plus a-y and 0-8): godot_fix stamps one." },
  { id: "structure/unknown-uid", category: "structure", severity: "warning", title: "ext_resource uid no file has", fix: "Use the uid of the file the path names, or drop uid= (godot_fix does it); never invent a uid." },
  { id: "structure/orphan-uid", category: "structure", severity: "warning", title: ".uid file whose file is gone", fix: "Run godotwright uid sync (godot_uid) to move the .uid next to the file that moved and point the references there, or to delete it when the file was deleted; move files with godot_rename, which takes the .uid along." },
  { id: "structure/uid-path-mismatch", category: "structure", severity: "error", title: "ext_resource uid and path name different files", fix: "Make the uid match the path (godot_fix), or change the path if the uid's file was meant." },
  { id: "structure/missing-resource-id", category: "structure", severity: "error", title: "ExtResource or SubResource id not defined", fix: "Add the [ext_resource] or [sub_resource] with that id above its first use, or use an id that exists." },
  { id: "structure/duplicate-resource-id", category: "structure", severity: "error", title: "Resource id used twice", fix: "Give one of the two sections a new id and point its references at it." },
  { id: "structure/section-order", category: "structure", severity: "error", title: "Section out of order", fix: "Put every ext_resource first, then the sub_resources, then the nodes or [resource]." },
  { id: "structure/unused-resource", category: "structure", severity: "info", title: "Resource section never used", fix: "Remove the unused ext_resource or sub_resource (godot_fix does it)." },
  { id: "structure/locked-instance-edit", category: "structure", severity: "warning", title: "Edit inside a non-editable instance", fix: "Add [editable path=\"<instance>\"] (godot_fix, or godot_scene_edit set_editable), or make the change in the instanced scene itself." },
  { id: "structure/missing-node", category: "structure", severity: "warning", title: "Node path not in scene", fix: "Fix the node path, or add the node to the scene." },
  { id: "structure/orphan-override", category: "structure", severity: "warning", title: "Override of a node the base scene no longer has", fix: "Point the section at the node it became (its name or parent path), or remove it: Godot drops edits whose node is gone." },
  { id: "structure/unset-export", category: "structure", severity: "warning", title: "Exported reference never set", fix: "Assign it in the scene (the inspector, or godot_scene_edit set), give it a default, or check it before use." },
  { id: "structure/bad-connection", category: "structure", severity: "error", title: "Broken signal connection", fix: "Fix the connection in the scene, or add the missing method or signal." },
  { id: "structure/connection-arguments", category: "structure", severity: "error", title: "Connected method takes the wrong number of arguments", fix: "Give the method the signal's parameters (defaults for the ones it may skip), or use binds/unbinds in the connection." },
  { id: "structure/unknown-group", category: "structure", severity: "warning", title: "Group never assigned", fix: "Add nodes to the group (in the scene or with add_to_group()), or fix the name." },
  { id: "structure/file-naming", category: "structure", severity: "info", title: "File naming", fix: "Use snake_case for files and folders, as the Godot docs recommend." },
  { id: "structure/root-clutter", category: "structure", severity: "info", title: "Cluttered project root", fix: "Move scenes, scripts and assets into folders." },
  { id: "structure/many-autoloads", category: "structure", severity: "info", title: "Many autoloads", fix: "Keep global state small; prefer scene-owned nodes and signals." },
  { id: "structure/no-gitignore", category: "structure", severity: "info", title: ".godot/ not ignored", fix: "Add .godot/ to .gitignore." },
  { id: "structure/unused-script", category: "structure", severity: "info", title: "Script not used", fix: "Attach, reference or remove the script." },
  { id: "structure/deep-tree", category: "structure", severity: "info", title: "Deep node tree", fix: "Flatten the tree or move branches into sub-scenes." },
  { id: "structure/engine-version", category: "structure", severity: "info", title: "Engine version", fix: "Open and save the project in Godot 4.7 or 4.8." },
  // API docs, UI and accessibility, and export targets.
  { id: "quality/undocumented-public-api", category: "quality", severity: "info", title: "Public functions without a doc comment (opt-in)", fix: "Put a `## ...` doc comment directly above each public function of a class_name script. Opt-in: the rule runs only when godotwright.json gives it a level (\"review\": {\"rules\": {\"quality/undocumented-public-api\": \"info\"}})." },
  { id: "structure/ui-mouse-blocker", category: "structure", severity: "warning", title: "Full-rect Control drawn over buttons swallows their clicks", fix: "Set mouse_filter to Ignore (2) on the overlay, or Pass (1) when it must still see the mouse, or move it above the buttons in the tree." },
  { id: "structure/ui-focus-neighbor-missing", category: "structure", severity: "warning", title: "Focus neighbour path not in scene", fix: "Point focus_neighbor_*, focus_next or focus_previous at a Control that exists (the path is relative to the node), or clear it." },
  { id: "structure/ui-small-touch-target", category: "structure", severity: "info", title: "Button smaller than a fingertip on a mobile project", fix: "Give the button a custom_minimum_size of at least 44 x 44 pixels." },
  { id: "structure/ui-no-initial-focus", category: "structure", severity: "info", title: "No button takes focus when the menu opens", fix: "Call grab_focus() on the first button in _ready() (or when the menu is shown), so keyboard and gamepad users can navigate." },
  { id: "structure/ui-low-contrast", category: "structure", severity: "info", title: "Text colour too close to its background", fix: "Pick a font colour with a contrast ratio of at least 3:1 against the background (4.5:1 for small text)." },
  { id: "structure/web-unsupported-api", category: "structure", severity: "warning", title: "API that does not work in a Web export", fix: "Guard the call with OS.has_feature(\"web\") and give the Web build another path, or drop it." },
  { id: "structure/mobile-renderer", category: "structure", severity: "info", title: "Forward+ renderer on a mobile export", fix: "Set rendering/renderer/rendering_method.mobile to mobile (or gl_compatibility) in Project Settings." },
  { id: "structure/mobile-unsupported-api", category: "structure", severity: "info", title: "API that does nothing on Android and iOS", fix: "Guard the call with OS.has_feature(\"mobile\"), or leave it out on mobile." },
  { id: "structure/export-feature-tag-unknown", category: "structure", severity: "info", title: "Feature tag no export preset sets", fix: "Use a built-in feature tag, or add the tag to custom_features of the preset that should have it." },
  { id: "structure/export-filter-excludes-used", category: "structure", severity: "warning", title: "File the game loads is left out of the export", fix: "Take the file out of the preset's exclude_filter, or name it in include_filter (\"*.txt\" or its path) when it is a plain data file." },
  // Dead code (checks/deadcode.ts), duplicate code and cognitive complexity (src/metrics, checks/metrics.ts) and style
  // (checks/style.ts), all without Godot. The ones in review/advisory.ts are listed but take no points from the score.
  { id: "quality/unused-private-function", category: "quality", severity: "info", title: "Private function never called", fix: "Remove the function, or call it; drop the leading underscore when other scripts are meant to call it." },
  { id: "quality/unused-parameter", category: "quality", severity: "info", title: "Parameter never read", fix: "Remove the parameter and the argument its callers pass, or prefix it with an underscore (`_delta`) when the signature has to stay." },
  { id: "quality/unused-local-variable", category: "quality", severity: "info", title: "Local variable never read", fix: "Remove the variable (keep a call on its own line when it is needed for what it does), or prefix it with an underscore." },
  { id: "quality/unused-private-variable", category: "quality", severity: "info", title: "Private member never read", fix: "Remove the member and the assignments to it." },
  { id: "quality/unreachable-code", category: "quality", severity: "warning", title: "Code after return, break or continue", fix: "Remove the statements that can never run, or move the return, break or continue below them." },
  { id: "quality/duplicate-code", category: "quality", severity: "info", title: "Duplicate code", fix: "Extract the repeated code into one function, or into a shared script when it is in several files." },
  { id: "quality/high-cognitive-complexity", category: "quality", severity: "info", title: "Function that is hard to follow", fix: "Return early instead of nesting, and move inner blocks into functions of their own." },
  { id: "quality/else-after-return", category: "quality", severity: "info", title: "else after return", fix: "Remove the `else` and dedent its body (make an `elif` a plain `if`): the branch before it always leaves." },
  { id: "quality/duplicated-load", category: "quality", severity: "info", title: "Same file loaded more than once", fix: "Load the file once into a constant (`const NAME := preload(\"res://...\")`) and use the constant." },
  { id: "quality/line-too-long", category: "quality", severity: "info", title: "Line longer than 120 columns", fix: "Break the line inside its brackets, after a comma or an operator." },
  { id: "quality/class-member-order", category: "quality", severity: "info", title: "Members out of the style guide's order", fix: "Order the script as the GDScript style guide does: signals, enums, constants, @export, public, private and @onready variables, then engine callbacks, public methods, private methods." },
  { id: "quality/comparison-with-boolean", category: "quality", severity: "info", title: "bool compared with true or false", fix: "Use the value itself: `if x:` for `x == true`, `if not x:` for `x == false`." },
  { id: "quality/expression-not-assigned", category: "quality", severity: "warning", title: "Expression whose value is thrown away", fix: "Assign the result, use it in a condition, or remove the line (write `=` when an assignment was meant)." },
  // Project audits from the files alone: Input Map, audio buses, animation tracks, addons and GDExtension, multiplayer.
  { id: "structure/unused-input-action", category: "structure", severity: "info", title: "Input action not used", fix: "Remove the action from Project Settings > Input Map, or read it in code." },
  { id: "structure/duplicate-input-binding", category: "structure", severity: "info", title: "One input bound to two actions", fix: "Give one of the actions another key, button or axis, unless they are never read in the same state." },
  { id: "structure/input-no-gamepad", category: "structure", severity: "info", title: "Action without a joypad binding", fix: "Add a joypad button or axis to the action in Project Settings > Input Map." },
  { id: "structure/input-action-no-events", category: "structure", severity: "warning", title: "Input action without events", fix: "Bind a key, button or axis to the action, or remove it." },
  { id: "structure/unknown-audio-bus", category: "structure", severity: "warning", title: "Audio bus not in the bus layout", fix: "Use the name of a bus in the bus layout (Audio panel), or add the bus there." },
  { id: "structure/unused-audio-bus", category: "structure", severity: "info", title: "Audio bus not used", fix: "Set the bus on the players that belong on it, or remove it from the bus layout." },
  { id: "structure/audio-player-no-stream", category: "structure", severity: "warning", title: "Audio player without a stream", fix: "Set the player's stream to a sound file (godot_sound generate makes one), or give it one in code before play()." },
  { id: "performance/audio-play-every-frame", category: "performance", severity: "warning", title: "Sound restarted every frame", fix: "Call play() once on the event (is_action_just_pressed, a signal, a state change) or only when the player is not playing (if not player.playing)." },
  { id: "structure/audio-3d-no-attenuation", category: "structure", severity: "info", title: "3D sound without distance attenuation", fix: "Set attenuation_model to inverse, inverse square or log (and max_distance), or use a plain AudioStreamPlayer for a sound that is not in the world." },
  { id: "structure/animation-missing-node", category: "structure", severity: "warning", title: "Animation track on a missing node", fix: "Fix the track path (relative to the AnimationPlayer's root_node), or remove the track." },
  { id: "structure/animation-unknown-property", category: "structure", severity: "warning", title: "Animation track on a misspelled property", fix: "Use the property the node has (the message names the nearest), or remove the track." },
  { id: "structure/plugin-missing", category: "structure", severity: "error", title: "Enabled plugin is missing", fix: "Install the addon under res://addons/, or remove it from editor_plugins/enabled (Project Settings > Plugins)." },
  { id: "structure/plugin-cfg-invalid", category: "structure", severity: "warning", title: "Invalid plugin.cfg", fix: "Give plugin.cfg a [plugin] section with name, description, author, version and script, with the script next to it." },
  { id: "structure/plugin-not-enabled", category: "structure", severity: "info", title: "Plugin installed but not enabled", fix: "Enable the plugin in Project Settings > Plugins, or remove the addon." },
  { id: "structure/gdextension-library-missing", category: "structure", severity: "warning", title: "GDExtension library missing", fix: "Build or download the library to the path the .gdextension file names, or fix the path." },
  { id: "structure/gdextension-compat", category: "structure", severity: "error", title: "GDExtension needs a newer Godot", fix: "Use a build of the extension for the project's Godot version, or upgrade the project." },
  { id: "api/rpc-without-annotation", category: "api", severity: "error", title: "RPC to a function without @rpc", fix: "Put @rpc above the function that is called over the network." },
  { id: "api/rpc-any-peer-unchecked", category: "api", severity: "info", title: "any_peer RPC that does not check the caller", fix: "Check multiplayer.get_remote_sender_id() or multiplayer.is_server() before acting on the call." },
  { id: "structure/synchronizer-missing-property", category: "structure", severity: "warning", title: "MultiplayerSynchronizer property on a missing node", fix: "Fix the property path in the replication config (relative to the synchronizer's root_path), or remove it." },
];

export const RULES: Record<string, Rule> = Object.fromEntries(list.map((r) => [r.id, r]));

export interface Finding {
  rule: string;
  category: Category;
  severity: Severity;
  file: string;
  line?: number;
  message: string;
}

export function finding(rule: string, file: string, line: number | undefined, message: string, severity?: Severity): Finding {
  const meta = RULES[rule];
  if (!meta) throw new Error(`unknown rule ${rule}`);
  return { rule, category: meta.category, severity: severity ?? meta.severity, file, line, message };
}
