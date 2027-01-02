# Review rules

Generated from `src/review/rules.ts`. Regenerate with `npm run build:rules-doc`.

179 rules used by `godotwright review`, including checks for shaders and C# scripts.
A finding can have a different severity depending on what the rule detects or on the project's
`review.rules` settings in `godotwright.json`.

The Fix column explains how to resolve each finding. Run `godotwright fix` without `--write`
to preview available mechanical fixes.

## api

| ID | Default severity | Title | Fix |
| --- | --- | --- | --- |
| `api/assign-to-constant` | error | Assignment to a constant | Make it a `var`, or assign to a variable instead. |
| `api/bind-swaps-arguments` | error | bind() puts the tweened value first | bind() adds its arguments after the caller's; use tween_property(object, "shader_parameter/name", ...) or a lambda. |
| `api/can-instantiate-script-class` | warning | ClassDB asked about a script class | Look the name up in ProjectSettings.get_global_class_list(): since Godot 4.8 ClassDB.can_instantiate() is false for a class_name. |
| `api/connect-called-handler` | error | Signal connects a handler call result | Pass the handler itself to connect(), e.g. `connect(_on_pressed)`, instead of calling it. |
| `api/coroutine-without-await` | error | Coroutine result used without await | Call the function with `await` where its result is used; a function that awaits is a coroutine. |
| `api/csharp-callback` | warning | C# engine callback Godot never calls | Override the callback with its C# name and parameters: `public override void _Ready()`, `public override void _Process(double delta)`. |
| `api/csharp-class-name` | error | C# class name differs from the file name | Give the class the name of its file (Player.cs holds class Player), or rename the file. |
| `api/csharp-not-partial` | error | C# script class is not partial | Add `partial` to the class: Godot 4's source generators add to every class that derives from a Godot class. |
| `api/csharp-signal-name` | error | [Signal] delegate without EventHandler | End the delegate's name with EventHandler: `[Signal] public delegate void HealthChangedEventHandler(int value);` declares the signal HealthChanged. |
| `api/debug-only-monitor` | info | Debug-only monitor read in every build | Read orphan-node and static-memory monitors only when OS.is_debug_build() is true; they are 0 in release exports. |
| `api/degrees-where-radians-expected` | warning | Whole-number degrees used where Godot expects radians | Use `deg_to_rad(90)`, a float radian value, or `rotation_degrees` for a Node's rotation: `rotation = 90` and `sin(45)` take radians, not degrees. |
| `api/duplicate-declaration` | error | Declared twice | Remove the second declaration (a merge or a patch often adds the same code twice), or rename one. |
| `api/duplicate-dictionary-key` | error | Duplicate dictionary key | Remove the repeated entry or give it a different key. |
| `api/erase-while-iterating` | warning | Removing elements while iterating over the array | Loop over `items.duplicate()`, go backwards by index, or use `items.filter(...)`. |
| `api/export-without-type` | error | Export without type or default | Give it a type (`@export var speed: float`) or a default value (`@export var speed := 200.0`). |
| `api/extends-own-inner-class` | error | Script extends its own inner class | Move the inner class to a script of its own and extend that: Godot 4.8 no longer finds it as a base. |
| `api/freed-check-order` | warning | Type test before the freed check | Check is_instance_valid(x) first and test `x is T` after it: a type test on a freed object is itself an error. |
| `api/fullscreen-shortcut-twice` | warning | Alt+Enter toggles fullscreen twice | Remove the project's own toggle, or turn off display/window/size/enable_toggle_fullscreen_shortcut. |
| `api/get-meta-null-default` | warning | get_meta() with a null default | Check has_meta() first, or pass a default that is not null: with null, Godot prints an error when the entry is missing. |
| `api/godot3-syntax` | error | Godot 3 syntax | Use the Godot 4 form shown in the message. |
| `api/image-compress-profile` | error | ASTC format passed as compress profile | Leave the third argument of Image.compress() out, or pass an Image.COMPRESS_PROFILE_* value (Godot 4.8). |
| `api/image-load-res` | warning | Image read from a res:// source file | Use load("res://...") as Texture2D: an exported game ships the imported texture, not the source image. |
| `api/image-unit-bool` | error | Bool passed as RichTextLabel image unit | Pass RichTextLabel.IMAGE_UNIT_PIXEL or IMAGE_UNIT_PERCENT: width_unit and height_unit are an enum in Godot 4.7. |
| `api/impossible-type-test` | error | Type test that can never be true | Test or cast against a type the value can be: a parent or child class of its static type. |
| `api/infer-variant` | error | Type inferred from a Variant | Give the variable a type (`var x: float = abs(v)`), or use the typed function (`absf`, `maxi`, `clampf`, ...). |
| `api/input-device-zero` | warning | Input device compared with 0 | Test the event type, or compare with InputEvent.DEVICE_ID_KEYBOARD or DEVICE_ID_MOUSE: in Godot 4.7 keyboard and mouse events are not device 0. |
| `api/missing-return` | error | Not every code path returns a value | Return a value of the declared type on every path (a return after the loop, or an else branch that returns), or declare the function -\> void. |
| `api/multimesh-format-after-count` | warning | MultiMesh format set after instance_count | Set use_custom_data, use_colors and transform_format while instance_count is 0, then set instance_count. |
| `api/multimesh-unplaced-instances` | warning | MultiMesh shown before its instances have a transform | Set every transform right after instance_count, assign a zero-filled buffer, or keep visible_instance_count at 0 until they are set: before Godot 4.8 a new buffer holds old video memory. |
| `api/needs-newer-godot` | error | Needs a newer Godot than the project's | Write it the way the project's Godot version reads it, or move the project: open it in the newer Godot, which updates config/features in project.godot. |
| `api/node-only-member` | error | @onready or node export outside a Node | Remove @onready or the node export: only classes that inherit Node can use them. |
| `api/open-compressed-gzip` | error | Plain .gz file opened with open_compressed() | Read the bytes and unpack them: FileAccess.get_file_as_bytes(path).decompress_dynamic(-1, FileAccess.COMPRESSION_GZIP). |
| `api/other-language-syntax` | error | Syntax from another language | Use `+= 1` or `-= 1`, `elif`, or `a if condition else b` as shown in the message. |
| `api/override-missing-return` | error | Override that returns no value | Return a value of the parent method's type on every path: Godot 4.7 gives an override without a return type the parent's. |
| `api/override-signature` | error | Override does not match its parent | Give the override the parent's parameters; parameters it adds need a default value. |
| `api/packed-element-write` | error | Packed array element written through an engine property | Copy the array, change the copy and assign it back (var p := line.points; p[0] = v; line.points = p): in Godot 4.7 the element write is lost. |
| `api/parse-into-typed` | warning | Parsed data put straight into a typed variable | Parse into a Variant, check it with `is Dictionary` or `is Array`, then use it: a missing or broken input gives null and stops the function. |
| `api/physics-change-in-callback` | warning | Physics change while Godot reports overlaps | In a body/area entered or exited handler, add physics nodes with add_child.call_deferred() and change monitoring or disabled with set_deferred(). |
| `api/redefines-native-member` | error | Member already defined in native class | Remove the declaration to use the inherited member, or rename it. |
| `api/removed-world-callback` | warning | Callback Godot no longer calls | Use _notification(what) with NOTIFICATION_ENTER_WORLD and NOTIFICATION_EXIT_WORLD: they work in every Godot 4. |
| `api/rpc-any-peer-unchecked` | info | any_peer RPC that does not check the caller | Check multiplayer.get_remote_sender_id() or multiplayer.is_server() before acting on the call. |
| `api/rpc-without-annotation` | error | RPC to a function without @rpc | Put @rpc above the function that is called over the network. |
| `api/shader-builtin-misplaced` | error | Shader built-in not available here | Use the built-in in a shader type and processor function that has it (godot_api shader:\<type\>.\<function\> lists them); pass it to your own functions as a parameter. |
| `api/shader-read-only-builtin` | error | Shader built-in written where it is read-only | Write the output built-in of this function instead (ALBEDO in a spatial fragment(), not COLOR), or change the value in the function where it is writable. |
| `api/shader-removed-builtin` | error | Removed shader built-in | Declare a sampler uniform with the hint instead, e.g. `uniform sampler2D SCREEN_TEXTURE : hint_screen_texture, filter_linear_mipmap;` (godot_fix adds it). |
| `api/shader-renamed` | error | Godot 3 shader name | Use the Godot 4 name shown (hint_albedo and hint_color are source_color, WORLD_MATRIX is MODEL_MATRIX, ...); godot_migrate and godot_fix rewrite it. |
| `api/shader-render-mode` | error | Unknown render mode | Use a render mode of this shader type (godot_api shader:\<type\> lists them). |
| `api/shader-type` | error | Missing or unknown shader_type | Start the shader with shader_type spatial, canvas_item, particles, sky, fog or texture_blit. |
| `api/timer-start-outside-tree` | warning | Timer started before it is in the tree | Call add_child(timer) before timer.start(), or set autostart = true before adding it. |
| `api/unknown-annotation` | error | Unknown annotation | Use an annotation GDScript has (look it up with godotwright api @name). |
| `api/unknown-function` | error | Unknown function | Call a function that exists on this class, its parents or the global scope. |
| `api/unknown-input-action` | error | Unknown input action | Add the action to Project Settings \> Input Map, or fix the name. |
| `api/unknown-member` | error | Unknown member | Use a member that exists on this type in the project's Godot version (check with godotwright api). |
| `api/unknown-signal` | error | Unknown signal | Declare the signal, or use one that exists on this class. |
| `api/unknown-type` | error | Unknown type | Use a class that exists in the project's Godot version or a class_name from this project. |
| `api/unsafe-member` | warning | Member not on the static type | Give the variable the right type (or cast with `as`) so the member can be checked. |
| `api/upgrade-area-mask` | warning | Audio player relies on the old area_mask default | Set area_mask = 1 on players that an Area with audio_bus_override must reroute (the default became 0 in Godot 4.7). |
| `api/upgrade-mesh-skeleton` | warning | Mesh relies on the old parent-skeleton default | Set skeleton = NodePath("..") on the mesh, or enable animation/compatibility/default_parent_skeleton_in_mesh_instance_3d. |
| `api/upgrade-world-boundary-jolt` | info | WorldBoundaryShape3D distance flips under Jolt | Check the sign of plane.d once: Godot 4.7 reads it the other way round under Jolt Physics, so a value written for an older Godot needs the opposite sign. |
| `api/viewport-world-borrowed` | info | world_3d read from another viewport | Use find_world_3d() (or find_world_2d()): world_3d is null on a viewport that shows its parent's world. |
| `api/void-return-value` | error | Value returned from a void function | Remove the returned value, or give the function a return type. |
| `api/wrong-argument-type` | error | Literal of the wrong kind in an engine call | Pass a value of the parameter's type, in the Godot 4 order (check with godotwright api): Godot 3 had other arguments in some of these calls. |
| `api/wrong-arguments` | error | Wrong number of arguments | Pass the arguments the signature in the project's Godot version expects (check with godotwright api). |
| `api/zero-impulse` | warning | apply_impulse() with a zero impulse | Pass the impulse first, apply_impulse(impulse, position), or call apply_central_impulse(impulse): Godot 3's order was (position, impulse). |
| `null/dictionary-get` | warning | Dictionary.get() without a default used without a check | Pass a default (`get(key, default)`), or check `key in dict` or the result before using it. |
| `null/failed-cast` | warning | `as` cast used without a check | Test the value with `is` first, or check the result: `as` gives null when the value is not of that type. |
| `null/failed-load` | warning | load() of a run-time path used without a check | Check the result (`if res:`) or ResourceLoader.exists(path) first: load() returns null when the file is not there. |
| `null/freed-object` | warning | Object that may be freed used without a check | Check it first (`if is_instance_valid(obj):`): instance_from_id() and WeakRef.get_ref() return null once the object is freed. |
| `null/node-lookup` | warning | Node lookup that can return null used without a check | Check the result first (`if node:` or an early return), or use get_node() or $ when the node must be there. |

## performance

| ID | Default severity | Title | Fix |
| --- | --- | --- | --- |
| `performance/audio-play-every-frame` | warning | Sound restarted every frame | Call play() once on the event (is_action_just_pressed, a signal, a state change) or only when the player is not playing (if not player.playing). |
| `performance/empty-callback` | info | Empty per-frame callback | Delete the empty function; Godot calls it every frame. |
| `performance/get-image-in-loop` | warning | Texture read back from the GPU in a loop | Keep the Image you uploaded, or call get_image() once outside the loop. |
| `performance/huge-scene` | info | Very large scene | Split the scene into sub-scenes, or use MultiMesh/GridMap for repeated objects. |
| `performance/instantiate-per-frame` | info | Instantiate every frame | Spawn on a timer or event, or reuse objects from a pool. |
| `performance/load-per-frame` | warning | Resource load every frame | Use preload() or load once and keep the result. |
| `performance/many-shadow-lights` | warning | Many shadow-casting lights | Turn off shadows on lights that do not need them. |
| `performance/node-lookup-per-frame` | warning | Node lookup every frame | Look the node up once in an @onready var and reuse it. |
| `performance/physics-in-process` | warning | Physics in _process() | Move physics calls to _physics_process(). |
| `performance/print-per-frame` | info | Print every frame | Remove the print or guard it behind a debug flag. |
| `performance/runtime-gltf-mipmaps` | warning | glTF loaded at runtime without mipmaps | Call Image.generate_mipmaps() on the model's images, or bake it into a scene with imported (VRAM-compressed) textures. |
| `performance/shader-discard` | info | discard in an opaque spatial shader | Keep discard for pixels that really must be cut out, and put what comes after it in `if (!IN_SHADOW_PASS) { ... }`: a shadow map needs only the discard, not the colour work. |
| `performance/shader-screen-read` | info | Spatial shader reads the screen | Read the screen or depth texture only in materials that need it (water, glass, decals): they draw in the transparent pass and, without depth_prepass_alpha, cast no shadow. |
| `performance/shader-texture-in-loop` | info | Texture reads in a shader loop | Keep loops that sample textures short and fixed, use textureLod with a lower mip, or split a blur into two passes. |
| `performance/small-light-cube-shadow` | info | Small omni light with a cube shadow | Turn the shadow off on small fill lights, or use omni_shadow_mode dual paraboloid: a cube shadow costs six passes. |
| `performance/subviewport-always` | info | SubViewport always rendering | Switch the SubViewport to UPDATE_DISABLED while its screen is hidden or out of view, or use UPDATE_WHEN_VISIBLE. |

## quality

| ID | Default severity | Title | Fix |
| --- | --- | --- | --- |
| `quality/await-in-process` | warning | Overlapping waits in _process() or _physics_process() | Use a Timer or accumulate delta to track elapsed time. |
| `quality/cell-count-overflow` | warning | Cell limit that a huge box slips through | Check the box with is_finite() and a maximum size, or clamp it to the grid, before floori() or int(): the cell count of an invalid box wraps around to a negative number. |
| `quality/class-member-order` | info | Members out of the style guide's order | Order the script as the GDScript style guide does: signals, enums, constants, @export, public, private and @onready variables, then engine callbacks, public methods, private methods. |
| `quality/comparison-with-boolean` | info | bool compared with true or false | Use the value itself: `if x:` for `x == true`, `if not x:` for `x == false`. |
| `quality/deep-nesting` | info | Deep nesting | Return early or extract the inner block into a function. |
| `quality/duplicate-code` | info | Duplicate code | Extract the repeated code into one function, or into a shared script when it is in several files. |
| `quality/duplicated-load` | info | Same file loaded more than once | Load the file once into a constant (`const NAME := preload("res://...")`) and use the constant. |
| `quality/else-after-return` | info | else after return | Remove the `else` and dedent its body (make an `elif` a plain `if`): the branch before it always leaves. |
| `quality/expression-not-assigned` | warning | Expression whose value is thrown away | Assign the result, use it in a condition, or remove the line (write `=` when an assignment was meant). |
| `quality/find-children-unowned` | warning | find_children() skips nodes made by code | Pass owned = false (the last argument) to find nodes added with add_child(), which have no owner, or keep references to them. |
| `quality/fragile-path` | info | Fragile node path | Use an @export var, a %UniqueName or a signal instead of ../.. paths. |
| `quality/high-cognitive-complexity` | info | Function that is hard to follow | Return early instead of nesting, and move inner blocks into functions of their own. |
| `quality/ignore-comment` | warning | godotwright-ignore comment that ignores nothing | Name rule ids as the review prints them, `# godotwright-ignore: performance/load-per-frame` (a reason goes after `--`); the comment ignores nothing for an id it does not know. |
| `quality/integer-division` | info | Integer division where a float is expected | Use a float operand (`health / 2.0` or `health / float(parts)`), or use `int` for the result if truncation is intended. |
| `quality/interpolation-reset-every-tick` | warning | Physics interpolation reset every tick | Call reset_physics_interpolation() only after a teleport; on every tick the node draws at its raw pose and jitters. |
| `quality/json-parse-unchecked` | warning | JSON result used without a check | JSON.parse_string() returns null for text that is not valid JSON: keep the result as Variant and check it with `is Dictionary` (or `is Array`) before you use it. |
| `quality/line-too-long` | info | Line longer than 120 columns | Break the line inside its brackets, after a comma or an operator. |
| `quality/long-file` | info | Long script | Split the script by responsibility (components or child nodes). |
| `quality/long-function` | info | Long function | Split the function into smaller named steps. |
| `quality/mojibake` | warning | Text encoded twice | Retype the characters ("Ã©" is "é" read with the wrong encoding) and save the file as UTF-8. |
| `quality/naming` | info | Naming style | Follow the GDScript style guide: snake_case, PascalCase classes, CONSTANT_CASE constants. |
| `quality/packed-setter-skipped` | warning | Packed array element write skips the setter | Assign the whole array (var p := arr; p[i] = v; arr = p) so the set() block runs, as it did before Godot 4.7. |
| `quality/platform-layers-not-restored` | warning | Moving platforms switched off for good | Save platform_floor_layers before setting it to 0 and restore it when your own carrying ends. |
| `quality/shader-color-no-source-color` | warning | Colour uniform without source_color | Add `: source_color` to colour uniforms and albedo textures, so Forward+ and Mobile convert them to linear. |
| `quality/shader-reads-own-depth` | warning | Shader reads the depth it writes itself | Use depth_draw_always instead of depth_prepass_alpha in a shader that reads the depth texture. |
| `quality/standalone-ternary` | warning | Ternary used as a statement | Write an if/else statement: the value of a lone ternary is thrown away, and with void calls the script does not load. |
| `quality/string-signal` | info | Signal by string name | Use the signal object: my_signal.emit() and my_signal.connect(callable). |
| `quality/time-modulo-window` | warning | Time modulo used as a periodic trigger | Keep the next due time (`if now >= next_at: next_at += period`): `int(t * k) % n == 0` stays true for a whole window of frames. |
| `quality/time-scale-not-restored` | warning | Slow motion never undone | Set Engine.time_scale back to 1.0 when the effect ends and in _exit_tree(), so the game does not stay slow. |
| `quality/todo` | info | TODO left in code | Do the TODO, or track it outside the code. |
| `quality/tree-test-reads-too-early` | warning | Test reads global positions before the scene is in the tree | In a SceneTree script, await process_frame after adding the scene to the root, before reading global transforms. |
| `quality/undocumented-public-api` | info | Public functions without a doc comment (opt-in) | Put a `## ...` doc comment directly above each public function of a class_name script. Opt-in: the rule runs only when godotwright.json gives it a level ("review": {"rules": {"quality/undocumented-public-api": "info"}}). |
| `quality/unreachable-code` | warning | Code after return, break or continue | Remove the statements that can never run, or move the return, break or continue below them. |
| `quality/untyped` | info | Missing static types | Add types to variables, parameters and return values (or use :=). |
| `quality/unused-local-variable` | info | Local variable never read | Remove the variable (keep a call on its own line when it is needed for what it does), or prefix it with an underscore. |
| `quality/unused-parameter` | info | Parameter never read | Remove the parameter and the argument its callers pass, or prefix it with an underscore (`_delta`) when the signature has to stay. |
| `quality/unused-private-function` | info | Private function never called | Remove the function, or call it; drop the leading underscore when other scripts are meant to call it. |
| `quality/unused-private-variable` | info | Private member never read | Remove the member and the assignments to it. |
| `quality/unused-signal` | warning | Signal never emitted | Emit the signal where the event happens, or remove it. |
| `quality/upgrade-note` | info | Looks or acts different after the upgrade | Check it in the new Godot and re-tune the values named in the message. |
| `quality/visibility-margin-hysteresis` | warning | LOD margins without a fade mode | Set visibility_range_fade_mode, or leave the margins at 0 so neighbouring LOD ranges meet exactly. |
| `quality/worker-task-not-waited` | warning | WorkerThreadPool task never waited for | Keep the task id and call wait_for_task_completion() (or the group version), at the latest in _exit_tree(). |

## structure

| ID | Default severity | Title | Fix |
| --- | --- | --- | --- |
| `structure/animation-missing-node` | warning | Animation track on a missing node | Fix the track path (relative to the AnimationPlayer's root_node), or remove the track. |
| `structure/animation-unknown-property` | warning | Animation track on a misspelled property | Use the property the node has (the message names the nearest), or remove the track. |
| `structure/audio-3d-no-attenuation` | info | 3D sound without distance attenuation | Set attenuation_model to inverse, inverse square or log (and max_distance), or use a plain AudioStreamPlayer for a sound that is not in the world. |
| `structure/audio-player-no-stream` | warning | Audio player without a stream | Set the player's stream to a sound file (godot_sound generate makes one), or give it one in code before play(). |
| `structure/bad-connection` | error | Broken signal connection | Fix the connection in the scene, or add the missing method or signal. |
| `structure/broken-reference` | error | Broken reference | Fix the path or uid, or restore the missing file. |
| `structure/connection-arguments` | error | Connected method takes the wrong number of arguments | Give the method the signal's parameters (defaults for the ones it may skip), or use binds/unbinds in the connection. |
| `structure/deep-tree` | info | Deep node tree | Flatten the tree or move branches into sub-scenes. |
| `structure/duplicate-input-binding` | info | One input bound to two actions | Give one of the actions another key, button or axis, unless they are never read in the same state. |
| `structure/duplicate-resource-id` | error | Resource id used twice | Give one of the two sections a new id and point its references at it. |
| `structure/duplicate-uid` | error | Two files share a uid | Give the copy a new uid with godot_fix (stamps a valid one and updates references to the copy); the file most references name keeps it, or, when references name the uid alone, the file Godot loads for it now. |
| `structure/engine-version` | info | Engine version | Open and save the project in Godot 4.7 or 4.8. |
| `structure/export-feature-tag-unknown` | info | Feature tag no export preset sets | Use a built-in feature tag, or add the tag to custom_features of the preset that should have it. |
| `structure/export-filter-excludes-used` | warning | File the game loads is left out of the export | Take the file out of the preset's exclude_filter, or name it in include_filter ("*.txt" or its path) when it is a plain data file. |
| `structure/file-naming` | info | File naming | Use snake_case for files and folders, as the Godot docs recommend. |
| `structure/gdextension-compat` | error | GDExtension needs a newer Godot | Use a build of the extension for the project's Godot version, or upgrade the project. |
| `structure/gdextension-library-missing` | warning | GDExtension library missing | Build or download the library to the path the .gdextension file names, or fix the path. |
| `structure/input-action-no-events` | warning | Input action without events | Bind a key, button or axis to the action, or remove it. |
| `structure/input-no-gamepad` | info | Action without a joypad binding | Add a joypad button or axis to the action in Project Settings \> Input Map. |
| `structure/invalid-uid` | warning | Uid Godot cannot read | Replace it with a valid uid (uid:// plus a-y and 0-8): godot_fix stamps one. |
| `structure/locked-instance-edit` | warning | Edit inside a non-editable instance | Add [editable path="\<instance\>"] (godot_fix, or godot_scene_edit set_editable), or make the change in the instanced scene itself. |
| `structure/many-autoloads` | info | Many autoloads | Keep global state small; prefer scene-owned nodes and signals. |
| `structure/missing-node` | warning | Node path not in scene | Fix the node path, or add the node to the scene. |
| `structure/missing-resource-id` | error | ExtResource or SubResource id not defined | Add the [ext_resource] or [sub_resource] with that id above its first use, or use an id that exists. |
| `structure/mobile-renderer` | info | Forward+ renderer on a mobile export | Set rendering/renderer/rendering_method.mobile to mobile (or gl_compatibility) in Project Settings. |
| `structure/mobile-unsupported-api` | info | API that does nothing on Android and iOS | Guard the call with OS.has_feature("mobile"), or leave it out on mobile. |
| `structure/no-gitignore` | info | .godot/ not ignored | Add .godot/ to .gitignore. |
| `structure/orphan-override` | warning | Override of a node the base scene no longer has | Point the section at the node it became (its name or parent path), or remove it: Godot drops edits whose node is gone. |
| `structure/orphan-uid` | warning | .uid file whose file is gone | Run godotwright uid sync (godot_uid) to move the .uid next to the file that moved and point the references there, or to delete it when the file was deleted; move files with godot_rename, which takes the .uid along. |
| `structure/parse-error` | error | File does not parse | Fix the syntax error at the line shown, or re-save the file from the Godot editor. |
| `structure/plugin-cfg-invalid` | warning | Invalid plugin.cfg | Give plugin.cfg a [plugin] section with name, description, author, version and script, with the script next to it. |
| `structure/plugin-missing` | error | Enabled plugin is missing | Install the addon under res://addons/, or remove it from editor_plugins/enabled (Project Settings \> Plugins). |
| `structure/plugin-not-enabled` | info | Plugin installed but not enabled | Enable the plugin in Project Settings \> Plugins, or remove the addon. |
| `structure/root-clutter` | info | Cluttered project root | Move scenes, scripts and assets into folders. |
| `structure/section-order` | error | Section out of order | Put every ext_resource first, then the sub_resources, then the nodes or [resource]. |
| `structure/shader-missing-include` | error | Shader include not found | Fix the #include path (relative to the shader, or res://...), or restore the .gdshaderinc file. |
| `structure/synchronizer-missing-property` | warning | MultiplayerSynchronizer property on a missing node | Fix the property path in the replication config (relative to the synchronizer's root_path), or remove it. |
| `structure/ui-focus-neighbor-missing` | warning | Focus neighbour path not in scene | Point focus_neighbor_*, focus_next or focus_previous at a Control that exists (the path is relative to the node), or clear it. |
| `structure/ui-low-contrast` | info | Text colour too close to its background | Pick a font colour with a contrast ratio of at least 3:1 against the background (4.5:1 for small text). |
| `structure/ui-mouse-blocker` | warning | Full-rect Control drawn over buttons swallows their clicks | Set mouse_filter to Ignore (2) on the overlay, or Pass (1) when it must still see the mouse, or move it above the buttons in the tree. |
| `structure/ui-no-initial-focus` | info | No button takes focus when the menu opens | Call grab_focus() on the first button in _ready() (or when the menu is shown), so keyboard and gamepad users can navigate. |
| `structure/ui-small-touch-target` | info | Button smaller than a fingertip on a mobile project | Give the button a custom_minimum_size of at least 44 x 44 pixels. |
| `structure/uid-path-mismatch` | error | ext_resource uid and path name different files | Make the uid match the path (godot_fix), or change the path if the uid's file was meant. |
| `structure/unknown-audio-bus` | warning | Audio bus not in the bus layout | Use the name of a bus in the bus layout (Audio panel), or add the bus there. |
| `structure/unknown-group` | warning | Group never assigned | Add nodes to the group (in the scene or with add_to_group()), or fix the name. |
| `structure/unknown-uid` | warning | ext_resource uid no file has | Use the uid of the file the path names, or drop uid= (godot_fix does it); never invent a uid. |
| `structure/unset-export` | warning | Exported reference never set | Assign it in the scene (the inspector, or godot_scene_edit set), give it a default, or check it before use. |
| `structure/unused-audio-bus` | info | Audio bus not used | Set the bus on the players that belong on it, or remove it from the bus layout. |
| `structure/unused-input-action` | info | Input action not used | Remove the action from Project Settings \> Input Map, or read it in code. |
| `structure/unused-resource` | info | Resource section never used | Remove the unused ext_resource or sub_resource (godot_fix does it). |
| `structure/unused-script` | info | Script not used | Attach, reference or remove the script. |
| `structure/web-unsupported-api` | warning | API that does not work in a Web export | Guard the call with OS.has_feature("web") and give the Web build another path, or drop it. |
