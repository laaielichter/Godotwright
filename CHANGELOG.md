# Changelog

All notable changes. Versions follow semver; before 1.0 a minor version may change behaviour.

## 0.21.0 (stops at C# exceptions)

### New

- **`godot_debug` works for C# projects.** The game stops at an exception that leaves your own code, with the line, the variables, what was null and the callers. An exception your code catches does not stop it. It needs the free [netcoredbg](https://github.com/Samsung/netcoredbg/releases); breakpoints and stepping stay GDScript only for now. Thanks to @SuNeK9! (#359, #455)
- **`model identify` knows the common things in Punjabi.** Thanks to @gurinderpreetbrraich-cyber! (#221, #457)

## 0.20.0 (more bugs found, more Godot 3 code moved)

Every new feature in this release was made by contributors. Thank you!

### New

- **Four new review rules, 178 in total.** Thanks to @SuNeK9!
  - `api/duplicate-dictionary-key`: the same key twice in a dictionary (#449).
  - `api/erase-while-iterating`: `erase()` or `remove_at()` on the array a loop goes over, which skips the next element (#382, #451).
  - `quality/await-in-process`: an `await` in `_process()` or `_physics_process()` that starts a new wait every frame (#380, #450).
  - `quality/integer-division`: `health / 2` where a float is expected, which drops the fraction (#383, #452).
- **`migrate` rewrites `intersect_ray(from, to, ...)`** to a Godot 4 ray query, in 2D and 3D, with the mask and the excluded RIDs in the right place. Thanks to @SuNeK9! (#350, #453)
- **`migrate` turns `$Tween.interpolate_property(...)` and `$Tween.start()` into `create_tween()`**, with tracks that run together kept together. What it cannot move safely stays, with a TO DO. Thanks to @SuNeK9! (#351, #454)
- **The README in French.** Thanks to @guilliannnn! (#448)

## 0.19.0 (a debugger without the editor: 69 tools)

### New

- **`godot_debug` and `godotwright debug`**: Godot's own debugger, headless and without the editor. It stops at every script error and at breakpoints (`player.gd:42`, `Player.take_damage if amount > 5`) and gives the locals, the members in use, what is null or freed, and what the callers held. `enemy.gd:30 log hp, target` writes values down on every hit, `--follow 20` shows what each line changed, and a game can stand still between calls: step, next, out, continue, pause, look, eval. `--interactive` is a prompt for people. GDScript, Godot 4.3 and newer; conditions and expressions from 4.4. ([more](docs/reference.md#debug-breakpoints-stepping-and-variables), #349)
- **`godot_perf` names the functions that take the time**: when something is slow, a second run with Godot's script profiler gives ms per frame, calls and share per GDScript function, and a slow frame names the function behind it. ([more](docs/reference.md#which-function-takes-the-time), #349)
- **`godotwright setup`**: one command that adds the MCP server for every coding agent in use, in the file each one reads: 14 agents, `AGENTS.md` for any other, and the lines to paste for Windsurf, Cline, Zed and LM Studio. ([more](docs/reference.md#install-in-your-coding-agent-mcp), #349)

### Changed

- `api/assign-to-constant` also reports `self.X = ...` and `Other.X = ...` when `X` is a constant of that class. Thanks to @gurinderpreetbrraich-cyber (#347).

### Fixed

- The MCP server ends when its client closes the connection while a debugged game stands still, and the weekly Learn run no longer fails in its own tests. (#349)
- `godotwright ... | head` ends quietly. It printed a Node stack trace (`write EPIPE`) when the reader closed the pipe first.

## 0.18.1 (running games in Godot 4.3 and 4.4)

### New

- **The tools that run a game work in Godot 4.3 and 4.4**: `play`, `saves`, `netplay`, `world`, `session`, `screenshot`, `look`, `capture`, `perf`, `check` and the live link. Most of them stopped with a parse error before Godot 4.5. Their integration tests now run in 4.3 and 4.4.1 on every change (the live link was tried by hand). `leaks` needs Godot 4.5 and says so. ([which Godot the tools need](docs/reference.md#which-godot-the-tools-need), #346)
- **Rule `api/assign-to-constant`**: an assignment to a constant of the class, which Godot refuses with a parse error. Thanks to @gurinderpreetbrraich-cyber (#343, #187).

### Fixed

- A call that first asks whether this Godot has the method (`if x.has_method("m"): x.call("m")`) is no longer reported when a later release brings that method. (#346)
- The review no longer gives a member the type of a member with the same name on the same line of another script. In a game of 2,080 scripts that was a false `api/unknown-member` error at 66 places (`_built.keys()` on a "bool").
- Members joined with `;` on one line (`var worker: Thread; var reason := "x"`) are read as members of their own, with their own type. Before, the first took the rest of the line as its type and the others were unknown.

## 0.18.0 (save files and multiplayer, tested where they break: 68 tools)

### New

- **`godot_saves` and `godotwright saves`: does a saved game survive?** Saves in a `user://` folder of its own, loads in a new run and compares the values you watch; then loads the file missing, empty, cut in half, garbled and, for JSON and ConfigFile, without each key. Each script error is named once, with the files that cause it. `--keep 1.2.0` keeps a save in `.godotwright/saves/`, and every later run loads it again. (#338)
- **`godot_netplay` and `godotwright netplay`: your multiplayer game against itself.** A server and up to seven clients, headless on this machine, over a network with delay, jitter and loss, each with its own steps, a late join, a leave or a broken connection. At the end the watched values, the spawned nodes and the synchronized properties of every client are compared with the server's. ENet and WebSocket. (#338)
- **`godot_world` reads the navigation mesh** (`world/navigation`): an agent that no path reaches or that has no way back, an agent beside or under the mesh, and the parts that are cut off, by Godot's own path search. (#339, #342)

### Fixed

- `godot_api` with `changes:4.7..4.8` also lists new, gone and changed theme items: 79 of them between 4.7 and 4.8 were left out. Thanks to @17302513901yh-lang (#340, #335).

## 0.17.0 (your Godot version, and the whole world: 66 tools)

### New

- **The API of your project's own Godot version, 4.0 to 4.8.** The class reference of every Godot 4 minor release is bundled, as differences from 4.8 (about 120 KB), and the review, `godot_api`, `godot_api_search` and the scene, resource, settings and animation edits use the one in `config/features`. A class, member, argument, annotation or node type that came later is an error that says which release brought it (`Trail3D` in a 4.7 project: "New in Godot 4.8"). What works in your release and breaks in a later one is a warning, until that release is the `target`. For each release the data is the same as its engine's own API dump: methods, argument counts, parent classes and signals. (#331)
- **`api/needs-newer-godot` and `api/unknown-annotation`.** GDScript your version cannot read (static variables, typed loop variables, raw strings, `when`, `is not`, typed dictionaries, `@abstract`, rest parameters), with the older way to write it; nodes, resources and properties in scenes it does not have; and shader built-ins, render modes, stencil modes and shader types it does not have. The limits were measured by compiling in real engines. (#331, #334)
- **`godot_world` and `godotwright world`: look over a whole 3D world.** Runs a scene, also one that code builds, reads the real triangles of every visible mesh (MultiMesh copies, GridMap and CSG included) and reports with node and position what hangs in the air, lies under the ground or inside something else, is placed twice, flickers, does not meet at a tile border, has no collision, or is too far from the origin. (#333)
- **Godot 4.8 upgrade rules**, each run in 4.7.2 and 4.8: a script that extends its own inner class, an ASTC format passed to `Image.compress()`, `_enter_world()`/`_exit_world()` that are no longer called, `ClassDB.can_instantiate()` with a `class_name`, and a fullscreen toggle on Alt+Enter that now switches twice. The other changes of the upgrade guide are shown by `godot_api`. (#331)
- **`godot_api` with `changes:4.7..4.8`** lists what differs between two releases, or in one class (`changes:4.7..4.8:Image`). `target` answers for another release, and an answer says since when a name exists and how a later release changes it. (#331)
- New rules from a large open world: `quality/cell-count-overflow` (a cell limit that overflows and lets a loop run for ever) and `api/multimesh-unplaced-instances`. (#327)
- Lessons from real projects: bakes, caches, game modes, moving decks, crossings, glass, displays far from the origin, map drawing and merged vehicle parts. (#329, #330)
- `model identify` knows the common things in Spanish, German and French. Thanks to @Beehtrix (#313, #314, #315).

### Changed

- The bundled class reference is Godot 4.8 (1,112 classes), and CI runs the integration tests in Godot 4.7.2 and 4.8.
- `godot_check` warns when the Godot that ran is not the project's version, instead of warning about every Godot that is not 4.7.
- A project on 4.7 or 4.8 is reviewed as it is; without `target`, an older one gets the notes up to 4.8.
- `new project` and `godot_new` make a project for the installed Godot, 4.7 or 4.8 (`--for`), with what its project manager writes; the C# project for 4.8 is built with .NET 10 in CI. (#332)
- `shader-discard` names the `IN_SHADOW_PASS` way out, and per-frame rules give fewer false alarms. (#326, #327)

### Fixed

- `migrate` follows a local variable, parameter, loop variable or match binding named `mode` block by block, so the rest of a RigidBody script is still migrated and the parameter is left alone. Thanks to @Yuzu482 (#318, #195).
- The GDScript review now flags postfix increment and decrement, `else if`, and C-style ternaries, with GDScript alternatives and physical-line diagnostics. Thanks to @FLYING-SNUFALUF (#308, #191).
- Six model cards were missing from the gallery. Thanks to @FLYING-SNUFALUF (#311).

### Not yet checked

- `godot_world` on Windows and macOS (#336).

## 0.16.0 (assets and the auto-loop: 65 tools)

### New

- **`godot_asset` and `godotwright asset`: a 3D model as Godot imports it.** `check` (no Godot) reads a `.glb` or `.gltf` with its `.import` and finds: `asset/scale`, the size after the import's root scale against an archetype (`car`), a `model.contract.json` or what a game object can be, naming a centimetre export (100 times too big) or a millimetre one; `asset/pivot`, an origin far from the bottom centre; `asset/forward-axis` (info), which way the front faces from parts named front, nose, headlight or rear, against glTF's +Z and `look_at()`'s -Z; `asset/no-collision` (info), no `-col`/`-colonly` node and no `generate/physics`; `asset/no-lod`, a heavy mesh with LOD generation off; and `asset/draw-calls`, many surfaces per instance or materials that are the same under different names. `fix` writes the `.import` (`nodes/root_scale`, `meshes/generate_lods`, `generate/physics` per mesh node, each key checked as `godot_resource_edit` checks it) and moves the origin by rewriting the root translation in the glTF JSON, copying the binary chunk byte for byte. A dry run unless `write: true`; a write is one journal entry (`godot_undo` takes it back) and Godot reimports the asset and says whether it kept each value. Errors and warnings are fixed by default, info fixes (collision) only when named in `rules`. In the `model` set; read-only mode refuses `write: true`. See [docs/assets-and-loop.md](docs/assets-and-loop.md).
- **The auto-loop: the running game in the agent's edit loop.** With the hooks, an edit of a `.gd`, `.tscn`, `.tres` or `.gdshader` file while the game runs with the live addon (F5) is followed into the game. Pre-edit (after the protect check) keeps the last second of frame times and the monitors, freezes the game and takes a half-size picture. Post-edit (after the review passed) reloads the script (a script that does not compile blocks with Godot's message), or restarts the game through the editor bridge for a scene, resource or shader (else it says "restart needed"), unfreezes, lets it run and compares: new errors in the game's log (they block), the share of pixels that changed and where in game pixels with a diff picture, p95 frame time, draw calls, video memory, nodes and orphan nodes, and after an edit of lights, environment or 3D nodes the look score and verdicts. At most 12 lines go back as `additionalContext`, nothing when nothing changed. A running `godot_session` stands in without a live game (no pixels or GPU). Budget 3 s in all; every step fails open. Off with `"live": {"loop": "off"}` in `godotwright.json` or `GODOTWRIGHT_LIVE=0`.
- The post-edit hook also names gameplay events in the edited script or scene that make no sound (the `godot_sound` scan), once per change.
- `godot_check` with `look: true` (`godotwright check --look`) renders the scene once after the check and adds `godot_look`'s score and problems.

### Changed

- `godotwright hook` runs the hooks through `runHookAsync` (the auto-loop); `runHook` is unchanged for other callers.
- The server instructions tell agents to run `godot_asset` on models made elsewhere.
- The tool-list sizes in the reference are measured again: all 65 tools are about 145,800 characters; the `model` set about 14,500. The `godot_check` description is shorter so the `core` set stays under 25,000.

### Maintainer actions

Tested with Godot 4.7.2 on Linux, Compatibility renderer on Mesa llvmpipe under xvfb (CI and locally): a centimetre export fixed through the `.import` (Godot keeps `root_scale=0.01`; undo restores the file), a `.glb` with a moved origin that Godot imports without errors, LOD generation and collision turned on and kept, an edited script colour in a running game reported in its box to the pixel, and a script that makes the game print errors blocking the edit. Not yet checked:

- The acceptance round of the plan: the full AAA bench (Haiku and Sonnet, 3 reps) with the hooks on, to see whether tool data reaches models that never call a tool, and RESULTS.md with M1 to M4 side by side (paid agent runs: `node bench/run.mjs --set aaa --model <model> --reps 3 --godot <bin>` with the plugin's hooks enabled, then `node bench/grade.mjs --set aaa --runs bench/runs-aaa`).
- On a real GPU with F5 in the editor: edit a script through the agent and check the hook answers within 3 s with pixels, p95 and draw calls, without a visible hitch; make a runtime error on purpose and check the hook blocks with the real message; stop the game in the debugger and check the hook says nothing and does not hang; check `GODOTWRIGHT_LIVE=0` and `"loop": "off"` turn it all off.
- `godotwright asset check` on your own exported models (Blender, Sketchfab, Response Helicopter models): do the scale and pivot findings match; then `fix --write`, the reimport in the editor and `godotwright undo`.
- After `fix` with LODs: compare draw calls and fps with `godot_live perf` before and after.
- Windows and macOS: neither the asset tool nor the loop has been run there.

## 0.15.0 (feel, sound and playtest: 64 tools)

### New

- **`godot_feel` and `godotwright feel`: how a character controller feels, in numbers.** The actor's scene is put in an arena (a floor with a ledge and a lower floor, written to `.godot/godotwright/feel/` and removed after the run) and played headless at a fixed frame rate with one input sweep per cycle, so every number is the same on every run and machine: input latency, frames to top speed, to a stop and to turn, top speed, the jump (apex in units and tiles, time to apex, airtime, fall/rise gravity ratio, hang at the apex, variable jump height), coyote time and jump buffer in frames (counted as the AAA bench grades them), camera lag and jerk, and hit-stop. Each is judged against a genre (`precision-platformer`, `platformer`, `action`, `fps`, `topdown`, `racing`) or the project's own targets in `.godotwright/feel.json`, with a hint that names what to change; every frame goes to `curves.csv`. `display: true` also measures frame pacing and GPU time on a screen with the project's renderer (never a failure). `save` keeps the jump as a scenario for `godotwright ci`. 2D and 3D character bodies.
- **`godot_sound` and `godotwright sound`: the sound pass.** `scan` (no Godot) finds gameplay events whose code plays no sound (a jump or shoot input, damage, death, explosion and landing functions, pickups that free themselves), players nothing plays and everything on Master, next to the review's sound rules. `measure` reads WAV files as game sounds (loudness, true peak above -1 dBTP, clipping, silence before the start, sounds of one kind more than 3 LU apart) and Ogg files from their headers, or their loudness through a Godot render with `render: true`. `generate` makes a sound effect with a seeded sfxr-style synthesizer (presets `jump`, `shoot`, `hit`, `pickup`, `explosion`, `powerup`, `blip`, `land`, `step`, any parameter overridable), normalized to -3 dBTP, the same bytes for the same preset and seed. `wire` adds an audio player with the stream to a scene and a `play()` line to a function of its script. `generate` and `wire` are dry runs unless `write: true`, and journaled.
- **`godot_playtest` and `godotwright playtest`: can the level be finished?** Godot prints the level as data (TileMapLayer cells, static bodies, hazards, springs, moving platforms, the player and the goals), the player's jump is measured with `godot_feel`, a path is found on the grid, and a pilot drives the player along it with the real input actions. The report: completable and in how many frames, or which goal cannot be reached with the nearest reachable place and a map; where the player got stuck; soft locks (places the player can get into but not out of toward the goal); respawns. Goals `reach:`, `collect:`, `signal:` and `until:`. `op plan` needs no Godot, `op replay` plays a recorded run, `save` (with `shrink`) keeps it as a scenario. 3D levels get a navigation-path check.
- **Three review rules:** `structure/audio-player-no-stream` (a player with no stream that no code gives one), `performance/audio-play-every-frame` (`play()` at the top of `_process`, so the sound restarts every frame) and `structure/audio-3d-no-attenuation`.
- `godot_play` takes one input timeline per cycle, a probe node whose position, velocity, floor contact and camera are printed every frame, and a driver (GDScript that presses inputs while the scene runs); these power the three tools above.
- The new tool set `playfeel` holds the three tools. In read-only mode `godot_feel` and `godot_playtest` with `save` and `godot_sound` with `write: true` are refused.

### Changed

- The server instructions tell agents to run `godot_feel` after movement or combat changes, `godot_sound` op `scan` after audio changes and `godot_playtest` after level changes.
- The tool-list sizes in the reference are measured again: all 64 tools are about 143,000 characters; the `playfeel` set about 9,300.

### Maintainer actions

Tested with Godot 4.7.2 on Linux, headless and under xvfb (CI and locally): the feel fixture measures coyote 6, buffer 4, time to apex 0.3 s and gravity ratio 1.8 exactly; the maze, the sealed room, the high wall and the pit give the expected verdicts; a generated and wired jump sound imports and loads; an Ogg file is rendered and measured. Not yet checked:

- Rerun the AAA bench tasks `aaa_feel`, `aaa_level`, `aaa_softlock` and `aaa_audio` with an agent that has these tools, against the 0.14.0 scores (paid agent runs: `node bench/run.mjs --set aaa --tasks aaa_feel,aaa_level,aaa_softlock,aaa_audio --model <model> --godot <bin>`, then `node bench/grade.mjs --set aaa --runs bench/runs-aaa`).
- `godotwright feel --display` on a real GPU with the Forward+ renderer: the pacing numbers should match the editor's Monitors, and GPU time should be above 0.
- `godot_feel` on a 3D project (a CharacterBody3D) and with `actions.hit` on a game with hit-stop.
- `godotwright playtest` on a real 2D platformer with moving platforms, springs and hazards; and on a 3D level with a NavigationRegion3D.
- Listen to each `godotwright sound generate` preset with a few seeds and say which ones sound wrong.
- Windows and macOS: none of the three tools has been run there.

## 0.14.0 (eyes and the live game: look, tune, capture and live: 61 tools)

### New

- **`godot_look` and `godotwright look`: judge how a frame looks.** Godot renders the scene, then an ID pass (each object in a colour of its own), silhouettes (each object alone) and a render without shadows. From these the tool knows which pixel is which object, and judges the frame (dark, washed out, a sun without shadows, effects the renderer does not draw) and each object: hidden behind something (and by what), blending into its surroundings, floating above or sunk into what is under it, without a contact shadow, far from the size its name says (a `Tree` of 10 cm), far off the scene's texture detail, or changed colour against the palette baseline. A 0-100 score, an annotated PNG (returned as an image over MCP) and `expect` claims (`"Crate grounded"`, `"Gem visible >= 5%"`, `"score >= 70"`) that fail the call when they do not hold. `target` renders the scene once (`scene`), looks at a session started with `render` (`session`), or at the game run with F5 (`live`). `renderer: compat` (default) works on a software GPU; `renderer: project` uses the project's own renderer. In the `look` set, with `godot_tune` and `godot_capture`. See [docs/look-and-live.md](docs/look-and-live.md).
- **`godot_tune`: try a value in the running game, see what it does, keep it.** `op set` changes a property of a node, or of `camera`, `environment` or `sun` (`environment:tonemap_exposure`, `surface_material_override/0:albedo_color`), and answers the old and new value, where a save would write it, and how the frame changed (luma, contrast, saturation, changed pixels). `op save` writes the values you keep into the scene or resource they come from: a dry run unless `write: true`, one journal entry per file, so `godot_undo` takes it back. Values an animation keys, a script assigns at run time, objects made in code, resources imported from a model and binary `.res` files are refused with the reason. `op list` and `op reset` too. Works on a session (`target: session`) and the live game (`target: live`).
- **`godot_capture` and `godotwright capture`: record a scene.** Movie Maker at a fixed frame rate with an input timeline: a contact sheet (returned as an image), motion per frame, pops (a frame where most of the picture changes at once), the sound's loudness (LUFS), true peak, clipping and silence, and an mp4 with sound when ffmpeg is installed (otherwise the command).
- **`godot_live` and `godotwright live`: the game the user runs with F5.** An optional addon (`godotwright live install`, or `godot_live` op `install`) adds an autoload that starts a small server in games run from the editor with the debugger, or in debug builds started with `--godotwright-live`. Ops: `status`, `inspect` (tree, get, layout, ray, monitors), `perf` (frame, process, physics and GPU times and draw calls over the last seconds, with spikes and their cause), `screenshot` (the real frame from the real GPU) and `input` (a timeline, then a screenshot or perf). It listens on 127.0.0.1 with a random token in a file only the user can read, has no `eval`, runs `call` only for the methods listed in `godotwright/live/callable`, never starts in a release export, and stays off with `GODOTWRIGHT_LIVE=0`. In the new `live` set.
- **`godot_session` and `godotwright session start` take `render`** (and `renderer`): the session draws (a real window; `xvfb-run` on Linux without a display), so `godot_look` and `godot_tune` see its pixels.

### Changed

- The ops the session and the live link share (tree, get, set, call, layout, ray, reload, tune, monitors, input) moved to `data/common/game_ops.gd`, copied next to the session script and into the live addon. A session answers as before.
- The editor bridge and the live link use one line-protocol client (`lineRequest` in `src/editor/bridge.ts`); the addon installer takes an addon spec, so `godotwright editor install` works as before.
- The tool-list sizes in the reference are measured again: all 61 tools are about 134,000 characters; every description stays under 1,024.

### Maintainer actions

Tested with Godot 4.7.2 on Linux, Compatibility renderer on Mesa llvmpipe under xvfb (CI and locally). Not yet checked by hand:

- Install the live addon in a real project, enable the plugin, press F5 in the editor (Forward+ on a real GPU), and run `godotwright live status`: the scene, `forward_plus` and the GPU's name should show.
- `godotwright live shot` while the game runs: the picture should match the game window, also with HDR output on, and with the window resized.
- `godotwright live perf --seconds 5` next to the editor's Debugger > Monitors: frame time and draw calls should agree.
- `godotwright look --renderer project` on a 3D scene with SSAO and SDFGI on a real GPU: the frame should show both, and the score should be close to the compat run.
- `godot_tune` with `target: live`: set a light's energy, save with `write: true`, check the scene in the editor, then `godotwright undo`.
- `godotwright capture` with ffmpeg installed on a scene with sound: the mp4 should play with its sound in sync.
- Export a release build of a project with the addon and run it with `-- --godotwright-live`: no port file may appear under `.godot/godotwright/live/` or `user://godotwright_live/`.
- Run two instances of a game from the editor (Debug > Run Multiple Instances) and pick each with `--instance <pid>`.
- Windows and macOS: the port file's permissions and `live install` have not been run there.

## 0.13.0 (the AAA benchmark tier: feel, look, sound and level measures)

### New

- **The AAA benchmark tier (`bench/aaa`, `--set aaa`).** Rounds 1 and 2 asked whether an agent's code runs. This tier asks whether the game is good, on harder, multi-step tasks, and grades each one from 0 to 100 (pass at 80) with real Godot 4.7.2. The game is "Courier", a 2D platformer with a 3D town square, generated by `bench/aaa/make-project.mjs`: 44 scripts, 34 scenes and 15 synthesized sounds, the same files and hash on every run. Six tasks:
  - `aaa_feel`: make the jump match a feel spec (height, time to apex, a heavier fall, coyote time, a jump buffer, no input lag), measured from trajectories of scripted presses.
  - `aaa_perf`: make a level with 150 robots and 2,000 coins run fast without removing any, measured as the 95th percentile frame time against the reference solution on the same machine.
  - `aaa_look`: light and grade the 3D square to match a reference frame, compared on a Movie Maker frame (SSIM, palette, luma, contrast, saturation).
  - `aaa_audio`: buses, a limiter, every sound on its event and the music ducking under dialogue, measured from the Movie Maker WAV (loudness, true peak, clipping, onsets, ducking).
  - `aaa_level`: build a level to a design document. The courier's real jump is measured, reachability is checked on the dumped tile grid, and a bot plays the path with the game's input actions.
  - `aaa_softlock`: find why players get stuck in a pit and fix the cause. A bot tries to escape, and no place may be left from which the goal cannot be reached.

  Each task has a reference solution and a plausible naive answer. The `grade-aaa` CI job (one shard per task, Mesa under xvfb) checks for every task that the base game scores under 40, the naive answer under 80 and the solution 90 or more, and that two solution runs differ by less than 3 points. The look and perf references are rendered and timed from the solution in the same job, so runner drift cancels out. Guards against gaming the measure:
  - a census of enemies, coins, springs and the pit, plus checks that the robots counted still move and the coins can still be picked up;
  - reference-image hash checks, and a check for pictures over the 3D view (a large texture on a mesh, the sky or the camera's environment, or a 2D layer shown again), made at the first and the last frame;
  - an action the game stops announcing counts as an unheard sound;
  - the pit only counts as escaped by way of the spring, not by a kill zone or a teleport;
  - a grader-set bot seed;
  - `reference/` is restored before grading;
  - a metric, trajectory sample, mark, grid or `BENCH_DONE` printed twice scores 0, and engine errors are read in the order Godot printed them, so they count in `run_errors`.

  `bench/run.mjs --set aaa` gives agents 150 turns and 40 minutes. With `--godot`, both modes may run `godot` and nothing else in the shell. The tier is not comparable with rounds 1 and 2 ([bench/README.md](bench/README.md#the-aaa-tier---set-aaa)).
- **Pure measures for game feel, looks, sound and levels**, with tests and no Godot needed. Later versions build tools on them.
  - `src/feel/analyze.ts`: jump arc, rise and fall gravity, apex hang, input latency, coyote and buffer windows, and camera jerk.
  - `src/look/metrics.ts`: luma, contrast, saturation, edge density, an OKLab palette, and SSIM.
  - `src/sound/wav.ts` and `src/sound/loudness.ts`: WAV reading and writing, EBU R128 integrated loudness (BS.1770 channel weights, the LFE left out), short-term maximum and loudness range, 4x true peak, clipping runs, and onset detection.
  - `src/playtest/graph.ts`: reachability, traps (soft locks) and a bot path on a tile grid, from a measured jump.

### Maintainer actions

- No agent round has been recorded on the AAA tier yet. The planned baseline is Haiku and Sonnet, with and without Godotwright, 3 repetitions each, about $60 (`node bench/run.mjs --set aaa ...`, then graded in CI). It goes into `bench/RESULTS.md` as the before-measurement for the next versions.

## 0.12.1 (safer undo, merge markers as parse errors, a review that stays fast on long lines)

### Fixed

- **`godot_undo` and `godotwright undo` stay in the project.** A journal entry is a file in the project, so a cloned repository can bring one. Undo used to follow its paths as written: `res://../file` or a path through a folder link that leads out of the project could overwrite or delete a file anywhere you can write, and a copy name such as `../../x` could read any file into the project. Undo now checks every path of an entry (files and renames) the way a write does, and only takes copies that are plain files of the entry's own folder. Such an entry is not undone at all, nothing is changed, and the message says which path is the problem.
- **A script with git merge markers or a cut-off block is `structure/parse-error`.** 0.11.0 said both were caught, but only a NUL byte, a string that never closes and unpaired brackets were. Now a line that starts with `<<<<<<<`, `|||||||`, `=======` or `>>>>>>>` is reported, and so is a block header (`if x:`, `func f():`) with no indented body before the end of the file or the next line at the same depth.
- **The review is fast on long lines again.** A long line of nested calls (`f(f(f(...`), a long chain of `a == a == ...`, many `x == true` comparisons, many `if`/`return`/`else` blocks in one function and many inline lambdas on one line each took from several seconds to minutes, and the MCP server could not answer while it ran. Bracket pairs are now found once per statement, and the rules involved read each function once. Each of these cases now takes about a second for 200 KB.
- **Every tool description in lean mode fits in 1,024 characters**, the limit some MCP clients set. The `godot` tool now lists the tool names by set; `godot_help` without arguments still says what each one is for. The lean tool list is about 2,200 characters instead of 4,100.
- **MCP prompts on a `--read-only` server no longer ask for a write the server refuses.** `safe-rename`, `port-godot3` and `playtest` need `write: true` or `save: true` and are left out; in the other prompts, optional steps that write (or call `godot_undo`) are dropped.
- **The structured part of a tool answer keeps to the size limit too.** A review whose findings named very long strings could send megabytes in `structuredContent` while its text was cut to 60,000 characters. Long fields are now shortened and long lists halved until it fits, and `_meta["godotwright/structured-truncated"]` says so.
- **A file that cannot be read before a write rolls the call back.** When the old state of a file could not be read (a folder where the file should be, a locked file), the files written before it stayed changed and nothing was kept for undo. Now that error rolls back like any other failed write and says "Nothing was changed".
- **`structure/unused-input-action` reads big data tables.** An action named only in a constant of more than 20,000 characters (a table of moves, say) was reported as unused.
- **`structure/ui-no-initial-focus` knows the default focus of each button class.** `LinkButton` and `MenuButton` take no keyboard or gamepad focus unless the scene sets `focus_mode`, so a menu of them is no longer reported.
- **`godotwright docs` handles doc comments with many unclosed tags** (`[codeblock]`, `[code]`, `[kbd]`, `[url=...]`) in one pass instead of slowing down with each one.
- **The tool-list sizes in the reference are measured again** for this version.

## 0.12.0 (explore: a seeded monkey plays the game and shrinks every failure: 57 tools)

### New

- **`godotwright explore` and `godot_explore`: a seeded monkey plays the game and returns the smallest input that breaks it** (tool number 57, in the `run` set; [`docs/explore.md`](docs/explore.md)). A play run or a scenario checks the path its author wrote down. `explore` runs the game in Godot headless with random input: the Input Map actions a script, scene or resource names (read from the files; names the code builds with `+` count, an action nothing names is left out), keys read directly, and left clicks on the `BaseButton` nodes that are visible, enabled and on screen, through scene changes. One Godot run per seed (default 4 seeds of 600 physics frames), with Godot's random numbers seeded and the frame rate fixed, so the same seeds give the same runs. Each different script error (with its call chain), crash, hang and broken `--always` claim (`"Player.health >= 0"`, checked on every frame the node exists) is reported once with its frame and scene. The recorded steps are then played again without the monkey and shrunk with delta debugging until no step can be left out, with holds tried as taps and the run cut to the frames the failure needs. `--save` keeps each repro in `.godotwright/explore/<name>.json` through the journal (`godot_undo` takes it back); `--replay [name]` plays the kept ones and exits with 1 while one still fails, `--replay --input` plays one timeline, `--list` shows them. `--plan` needs no Godot: what would be pressed and why, an action a script reads that the Input Map does not have, and an `always` claim on a member the node does not have, with the nearest names. A button or input that quits the game is left alone from then on and named, unless the game quits as early without it. Every run of the game gets a new, empty `user://` in the temp folder (`XDG_DATA_HOME`, `APPDATA` or, on macOS, `HOME` point there for that run), so the monkey's clicks cannot delete or change the game's real saves and settings. Options: `--scene`, `--seeds`, `--seed`, `--frames`, `--action`, `--exclude`, `--allow`, `--no-clicks`, `--no-shrink`, `--max-runs`, `--max-findings`, `--timeout`, `--json`. Over MCP the result carries `structuredContent` (`findings` with rule `explore/error`, `explore/claim`, `explore/crash` or `explore/hang`, and `repros`), and `--read-only` refuses `save`. Run with Godot 4.7.2 on Linux, on the fixture and on three official demo projects; not run on Windows or macOS. It does not type text, drag, move sliders, aim with the mouse or click things that are not buttons, a hang is not shrunk, and a clean run is no proof.
- **Timelines take a `click` step:** `<frame> click <NodePath>` in `godot_play`, `godot_scenario` and `godot_explore` presses the left mouse button in the middle of a Control on that frame and releases it on the next. A target with a space, `;` or `"` in it is written in double quotes (`5 press "move left"`, `9 click "/root/Menu/Save;Quit"`), and unquoted timelines read as before. A run with a click lays the game out at the project's viewport size, since a headless Godot window is 64 x 64; a path that names no visible Control is a warning with the frame. A session step (`godot_game` op `step`) refuses a click and says what to use instead.
- **MCP prompt `playtest`:** plan, explore, fix the first finding, replay, keep the repro. The server now has seven prompts.

## 0.11.0 (API docs, dead code, input map, audio and export checks, a responsive server: 56 tools)

### New

- **A review rule reference** ([`docs/rules.md`](docs/rules.md)): every review rule ID, grouped by category, with its default severity, title and how to fix it. The page is generated from the rule list (`npm run build:rules-doc`), and a test fails when the two drift apart, so it stays in step as rules are added. The README and the reference link to it. Thanks to @FLYING-SNUFALUF! (#160, #275)
- **Recipes `door`, `ladder`, `well` and `tent`**, so `model build` makes the `prop.door`, `prop.ladder`, `prop.well` and `prop.tent` archetypes: a door in a white frame whose `Leaf` swings on its hinge edge, with the knob on the leaf (`width`, `height`, `hinge` 0 or 1); a wooden ladder whose rungs stay 0.28 m apart and centred at any `length` from 1.5 to 6 m; a round stone well with an open bore, a dark shaft below the rim and a windlass that turns on its axle (`radius`); and an A-frame canvas tent that shows from inside too, with an open front, a rear vent, poles, guy ropes and pegs (`length`). Each builds and lints clean against its archetype. Thanks to @FLYING-SNUFALUF! (#111, #270; #112, #271, #272, #274)
- **`godotwright docs` and `godot_docs`: API docs from `##` doc comments.** For every project script: `class_name`, `extends`, the description, and each signal, enum with its values, constant, public variable (type, default) and public function (signature, return type, `static`) with its doc comment, read as Godot reads them (directly above the member, or at the end of the line for variables). BBCode becomes Markdown; `@tutorial`, `@deprecated` and `@experimental` are kept. Prints a table of the classes with doc coverage, one class in full (`--class`), only the gaps (`--undocumented`) or JSON; `--out` writes one Markdown file per class, a combined document or `docs.json`, through the journal. The MCP server now has 56 tools (`godot_docs` is in the `verify` set).
- **Review rule `quality/undocumented-public-api`** (info, opt-in): a `class_name` script whose public functions have no doc comment, one finding per script. It runs only when `godotwright.json` gives the rule a level.
- **Five UI and accessibility rules, read from the scenes:** `structure/ui-mouse-blocker` (a full-rect Control, ColorRect, TextureRect or Panel that takes the mouse and is drawn above the buttons), `structure/ui-focus-neighbor-missing` (a focus path that names no node), `structure/ui-small-touch-target` (a fixed button under 44 x 44 pixels on a mobile project), `structure/ui-no-initial-focus` (a screen with buttons where nothing calls `grab_focus()` while the Input Map binds a joypad) and `structure/ui-low-contrast` (text against the flat colour behind it under a WCAG ratio of 3, with the ratio).
- **Five export-target rules, read from `export_presets.cfg`:** `structure/web-unsupported-api` (`OS.execute`, `OS.create_process`, `OS.get_executable_path`, `Thread.new()` with thread support off, disk paths in `FileAccess` and `DirAccess`, a GDExtension without a web library), `structure/mobile-unsupported-api`, `structure/mobile-renderer` (`rendering_method.mobile` set to `forward_plus`), `structure/export-feature-tag-unknown` (`OS.has_feature()` with a tag no preset sets) and `structure/export-filter-excludes-used` (a loaded file the preset's `exclude_filter` drops, or a plain file no `include_filter` names: it works in the editor and is missing in the build).
- **MCP prompts:** `fix-failing-check`, `review-and-fix`, `safe-rename`, `new-feature`, `port-godot3` and `performance-pass`, each a short numbered workflow with optional `path` and `goal`. A prompt names only tools that are enabled.
- **The review finds dead code, without running Godot** (`src/review/checks/deadcode.ts`): `quality/unused-private-function` (a `_function` no script of its class or subclasses calls, no scene connects to and no string names), `quality/unused-parameter` (never read in the body; the fix is the `_` prefix), `quality/unused-local-variable`, `quality/unused-private-variable` and `quality/unreachable-code` (statements after an unconditional `return`, `break` or `continue`; a warning). Names are resolved as `godotwright usages` does: code tokens, the strings Godot looks names up in (`call("name")`, `Callable(self, "name")`, `has_method`, tween and animation tracks), scene connections and C# code. Engine callbacks of every class, overrides, signal handlers, callbacks passed as a value, names built at run time (`"_on_" + state`), classes with an unknown base and `@warning_ignore` stay quiet; public functions are never reported. Every message says how sure the check is.
- **The review finds duplicate code** (`quality/duplicate-code`, and `findDuplicates()` in `src/metrics/duplicates.ts`): repeated runs of 60 tokens or more over 6 lines or more in the project's own scripts (not `addons/` or tests), found with a rolling hash in one pass and grown to the whole copy. One finding per group at its first copy, naming the others, the 20 largest groups. "exact" mode keeps names and literals; "structural" mode also matches copies that differ only in their strings and numbers. 1,500 scripts take under 2 seconds.
- **Cognitive complexity and a maintainability score** (`src/metrics/maintainability.ts`, `scriptMetrics()`): per function the cognitive complexity (SonarSource's rules: `if`, `for`, `while`, `match` and ternaries weigh more the deeper they nest, `elif`/`else` and each run of `and`/`or` count 1, an early `return` counts nothing, a `match` counts once however many arms it has), and per script the lines of code and comments, the function count, the longest function, the deepest nesting and the maintainability index from 0 to 100 (`100 / 171 * (171 - 5.2 ln V - 0.23 G - 16.2 ln L + 50 sin(sqrt(2.4 C)))`: Halstead volume, cyclomatic complexity, lines of code, comment share). `quality/high-cognitive-complexity` is an info from 15 and a warning from 30, and names the three statements that add most, with their lines.
- **Six style rules that match gdlint and the GDScript style guide**, each only where there is no doubt: `quality/else-after-return`, `quality/duplicated-load` (the same `res://` path in two `load()`/`preload()` calls of a script), `quality/line-too-long` (over 120 columns with a tab as 4; one finding per script; not for a long string, a URL or a load path), `quality/class-member-order` (the first member out of the style guide's order; not under `addons/`), `quality/comparison-with-boolean` (`x == true` where `x` is a bool by its declared type) and `quality/expression-not-assigned` (`a == b` on its own line; a warning).
- **Advisory rules take no points.** `quality/line-too-long`, `quality/class-member-order`, `quality/duplicate-code`, `quality/high-cognitive-complexity` and the four `quality/unused-*` rules are listed as infos (`review --severity info`, `--rule`, `--json`, SARIF) but do not lower the scores (`src/review/advisory.ts`); `godotwright.json` can still turn each off.
- **The review audits the Input Map** (`project.godot` `[input]`, no Godot needed): an action no script, scene, resource or data file names (`structure/unused-input-action`, quiet for names the code builds with `+`, `%` or `format()` and when the game walks `InputMap.get_actions()`), one key, mouse button, joypad button or axis direction on two gameplay actions (`structure/duplicate-input-binding`, one finding per pair with every shared input; matched the way Godot matches a key, and two different joypads do not count), keyboard-only actions in a project that binds a joypad elsewhere (`structure/input-no-gamepad`), and an action with no events that nothing binds or presses at run time (`structure/input-action-no-events`).
- **The review checks audio bus names against the bus layout** (`default_bus_layout.tres`, or the file `audio/buses/default_bus_layout` names): an AudioStreamPlayer, 2D or 3D in a scene, `AudioServer.get_bus_index("X")` or `player.bus = "X"` on a typed player with a bus the layout does not have plays on Master without a word in Godot and is now `structure/unknown-audio-bus`, with the nearest bus name. A bus no player, script or other bus uses is `structure/unused-audio-bus`. Both stay quiet when the game adds or renames buses itself.
- **The review checks animation tracks against the scene**: for the animations an AnimationPlayer holds in its scene (both the `libraries = {...}` and the Godot 4.6 `libraries/<name>` form), a track whose node does not resolve from the player's `root_node` is `structure/animation-missing-node` (`%Unique` names, instanced and inherited scenes are followed; a path into a model or a scene that cannot be read stays quiet), and a value or bezier track on a property that reads as a typo of one the node has is `structure/animation-unknown-property`. Godot skips such a track at run time, so the animation plays and that part of it does nothing.
- **The review audits addons and GDExtension files**: a plugin `editor_plugins/enabled` lists that is not in the project (`structure/plugin-missing`), a `plugin.cfg` without `[plugin]`, without `script=` or whose script is gone (`structure/plugin-cfg-invalid`), an installed plugin that is off (`structure/plugin-not-enabled`), a `.gdextension` whose libraries are not in the project (`structure/gdextension-library-missing`: a warning when no Windows, Linux or macOS library is there, otherwise an info with the platforms that miss), and one whose `compatibility_minimum` is above the project's Godot version (`structure/gdextension-compat`).
- **The review knows multiplayer**: `rpc("name")`, `rpc_id(peer, "name")`, `name.rpc()` and `name.rpc_id()` on a function of the script (or of a typed variable's script) that has no `@rpc` is `api/rpc-without-annotation`, which Godot refuses at run time; an `@rpc("any_peer")` function that never reads `multiplayer.get_remote_sender_id()` or checks `multiplayer.is_server()` is `api/rpc-any-peer-unchecked`; and a MultiplayerSynchronizer whose replication config names a node that does not resolve from its `root_path` is `structure/synchronizer-missing-property`.

### Fixed

- **`migrate` renames the Godot 3 colour names:** `Color.red`, `Color.darkred`, `Color.aliceblue` and the other named colours become the Godot 4 constants (`Color.RED`, `Color.DARK_RED`, `Color.ALICE_BLUE`), read from the bundled class reference, instead of "Nothing to migrate" while the review reported each one. Methods such as `Color.from_hsv()`, strings, comments, node paths and a project class named `Color` are left alone. Thanks to @Beehtrix! (#193, #296)
- **`check` tries an import once more when Godot crashes in it.** The headless editor import now and then dies with `SIGABRT` (seen on the official `2d/platformer` demo in CI). When the import is killed by `SIGABRT` or `SIGSEGV`, it runs once more before anything is reported, so one random engine crash no longer fails `check`; a Godot that crashes every time is still reported with the same message. Timeouts, cancelling, exit codes and a crash while a process Godot started still holds its output are not retried, and `check --verbose` keeps the log of both attempts. Thanks to @FLYING-SNUFALUF! (#267, #269)
- **`review --rule` rejects a name that is not a rule, such as `toString` or `constructor`.** Such a name matched a property that every JavaScript object has, so the review showed an empty list instead of `unknown rule "toString"` with exit code 1. Thanks to @FLYING-SNUFALUF! (#220, #276)
- **`review <path> res://file.gd` names a mistyped project path.** `review ./gmae res://nested/a.gd` now stops with `./gmae: no such file or directory` (exit code 1) instead of blaming the `res://` file. Thanks to @FLYING-SNUFALUF! (#197, #277)
- **`npm run build:api` runs on Node 22.12**, the oldest Node that Godotwright supports: it turns on TypeScript type stripping itself instead of relying on a newer Node to do it. Thanks to @FLYING-SNUFALUF! (#278)
- **`fix --rule` rejects a name that is not a rule, such as `toString` or `constructor`.** Such a name matched a property that every JavaScript object has, so `fix --rule toString` said `toString has no mechanical fix` instead of `unknown rule "toString"`. It now gets the unknown-rule message with exit code 1, the same as `review --rule` since #276. Thanks to @abhicodes-007! (#284, #285)
- **`rename` of a file finds and rewrites every `ext_resource` path the way Godot reads it.** A path written with backslashes or escapes (`"assets\\curve.tres"`), a header split over several lines or with a `;` comment inside it, and a resource that moves while other files point at it are now handled in one pass: the path is rewritten on its own line, a relative path stays relative and a `res://` path stays `res://`, a path that still reaches the same file keeps its spelling (`./flight.gd`), and a path that climbs out of the project is left alone. Thanks to @FLYING-SNUFALUF! (#248, #290)
- **The review names the Godot 4 form of twelve more Godot 3 members.** `OS.get_system_time_secs()`, `OS.set_window_fullscreen()`, `OS.window_maximized`, `OS.set_window_resizable()`, `OS.set_window_size()`/`get_window_size()`, `OS.set_use_vsync()`, `OS.get_screen_dpi()`, `OS.get_clipboard()`/`set_clipboard()`, `Input.get_mouse_speed()` and `Array.invert()` now end with "In Godot 4 use ..." instead of a guess such as "Did you mean: get?", and `migrate` rewrites the ones that are a plain call. Thanks to @Beehtrix! (#186, #299)
- **A flaky process test is steady again.** The test that checks no Godot is left behind when the Godotwright process is terminated could fail on a busy CI runner with `kill ESRCH`: a child that exited between the liveness check and the fallback kill made the cleanup throw. The cleanup now ignores only `ESRCH`, the test waits up to 10 s for the children to exit, and a child that really survives still fails it. Thanks to @KingEmma7! (#289, #295)
- **The review is linear on long lines.** A 200 KB line (base64 in a constant, a table, a generated call) took seconds or minutes: name scans that restarted at every character, a class-reference walk for every bare name, and the initializer of a variable read again at each use. Long literals are now read as their name, type and an empty value, the scans run once per line, and global names and initializers are looked up once. A review of 200 KB of any repeated token on one line finishes well under 2 seconds.
- **A name built at runtime is not a name.** `is_action_pressed("move_" + dir)`, `emit_signal("p%d_died" % id)` and `add_to_group("team_%d" % id)` are no longer read as the action, signal or group `move_`, `p%d_died` or `team_%d`: a literal counts only when it is the whole argument, and a script that builds such names leaves the rule open instead of raising false findings.
- **MCP tools refuse arguments they do not have.** A misspelt argument (`detial`, `out` on a tool without it) was dropped silently and the call ran with defaults; it is now an error that names the argument, the nearest real one and the full list, and nothing runs.
- **The project boundary is exact.** A folder next to the project whose name starts with `..` (`..assets`) counted as outside the project; every check now uses one `isInside`. `scene_edit` on a scene outside the project is refused before the file is read.
- **`project set` keeps multi-line values.** A value that spans lines (a dictionary, an input event list) is read and replaced as a whole.
- **Every tool description fits in 1,024 characters**, the limit some MCP clients enforce.
- **The MCP server answers while it reviews.** `godot_review` blocked the server for the whole review (10 s on 1,500 scripts): a `ping` or another call waited, and the client could time out. The review now works in slices and lets other requests in between; a `notifications/cancelled` stops it. A cancelled call that cannot pause (a scan, a rename plan) no longer sends its answer afterwards.
- **A write that fails midway is rolled back.** When the disk refused the third file of a rename, fix, format, migration or merge (full disk, a locked file), the first two stayed changed and no journal entry existed, so `undo` had nothing to restore. The journal now puts every file the call wrote back as it was, byte for byte, removes the files and folders it made, and says "Nothing was changed"; if a file cannot be put back either, the entry is stored so `undo` can.
- **Writes do not follow a symbolic link out of the project.** `res://link/new.tscn` with `link -> ../elsewhere` passed the boundary check by name and was written outside the project (`scene_edit`, `new`, `rename`, `uid sync`, every tool that writes through the journal). The real location is checked now and the write is refused with the reason, after the call's earlier writes were put back. A link that stays inside the project works as before. `uid sync` therefore stops at a script in a folder linked from outside the project; give that folder its `.uid` files in its own project.
- **No answer is bigger than a client can take.** `godot_scan` with `detail: "full"` returned 1.8 MB for a project of 1,500 scripts, `godot_usages` and a rename plan hundreds of KB. An answer over 60,000 characters (`GODOTWRIGHT_MAX_ANSWER`) is cut at a line; its last line gives the lines and characters shown and in total and how to get the rest, and `_meta["godotwright/truncated"]` holds the same numbers. `godot_scan` and `godot_usages` take `offset` for the next part; the other tools name the argument that narrows the call.
- **`rename` refuses more names that are taken, before it writes:** a variable declared behind an annotation on the same line (`@export var speed`, which `usages` now lists as the definition too), and a member of the Godot class the script extends (`position` in a Node2D script, `queue_free`, the signal `ready`), which GDScript rejects. Virtual methods (`_ready`) and local variables are not held back.
- **`rename` leaves dictionary keys alone.** `data.speed` on a variable that is a Dictionary reads the key `"speed"`; it was renamed as if it were the member. It stays and is listed to check by hand.
- **Merged scenes keep their line endings.** The merge (and the git merge driver) wrote `\n` into a CRLF file. The three versions are compared without their line endings (base, ours and theirs may differ), a side that differs only in line endings counts as unchanged, and the result gets the line endings of our file.
- **A script that cannot be parsed is not clean.** A binary file named `.gd`, a truncated script, one with merge markers or a bracket that never closes passed every rule and scored 100. It is now `structure/parse-error` (error) at the line: a NUL byte, a string that never closes, a bracket that closes nothing, the wrong bracket, or one never closed. Everything else about syntax stays with `godot_check`.
- **A review writes nothing into the project.** The memory `--only-new` compares with was `.godot/godotwright/review-last.json` in the project, written by every review. It is now in Godotwright's state folder (`$GODOTWRIGHT_HOME`), named by a hash of the project folder; a memory left in the project is still read, and never written. `review --no-remember` and a `--read-only` MCP server keep no memory, so with `GODOTWRIGHT_LEARN=0` a review writes no file at all. The tools marked read-only were checked one by one: none writes.

## 0.10.0 (uid sync, game errors from editor play, null-safe review: 55 tools)

### New

- **`deps graph` draws what a scene loads as a Mermaid diagram** (`godot_deps` op `graph`): a fenced `mermaid` flowchart from the main scene or a given file (`res://`, project-relative or `uid://`), `--depth` levels deep (default 3), that GitHub renders in issues, pull requests and Markdown files. Scenes, scripts, resources and shaders are nodes; textures, models and other media show as `+N files` on the file that loads them. Missing files and scene or resource loops are marked, `--later` adds runtime loads, folders and file names as dotted links, and the node ids are stable, so a diff shows only what changed. Up to 150 nodes and 500 links, with a note on what was left out. Thanks to @FLYING-SNUFALUF! (#152, #263)
- **`godot_uid` (CLI: `godotwright uid sync`, `uid check`): `.uid` files follow a move made outside the editor.**
  Since Godot 4.4 every script and shader has a `.uid` file next to it. A `git mv`, VS Code, Rider or an agent left it
  behind, Godot gave the moved file a new uid without a word, and a reference by the old uid failed to load later.
  `uid sync` pairs each `.uid` left behind with the file that moved, strongest evidence first (a git rename, staged or
  committed; references that already name the new path; the content the file had at the last commit; the same name
  when the file declares what its references use), and moves it there. Two files that both fit are listed to check by
  hand, never guessed. `ext_resource` and quoted `res://` paths to the old place follow with the uid kept (relative
  paths stay relative), scripts and shaders without a `.uid` get the uid their references use or a new one, and a
  `.uid` nothing uses is deleted. A dry run by default; `--write` goes through the journal, so `godotwright undo`
  takes it back. `uid check` writes nothing and exits 1 when anything is out of sync, for CI and a git pre-commit hook
  (the reference has one). The review reports a `.uid` left behind (`structure/orphan-uid`), and a reference by its
  uid no longer counts as fine.
- **`godot_logs` (CLI: `godotwright logs`): the errors of a game the user ran from the editor (F5/F6).** They only
  showed in the editor's Debugger > Errors, so an agent saw an empty log, said there were no errors and changed the
  wrong lines. Godotwright now reads the log file the game writes itself (`user://logs/godot.log`), without the addon
  and in any editor language: each entry with `res://file:line`, the message, the function, the GDScript call chain
  (Godot 4.5+) and the lessons for it. user:// is found as Godot finds it (the project name cleaned as Godot cleans
  it, a custom user dir, feature overrides, `override.cfg`, a `--log-file` in the editor's run arguments);
  `--user-dir` covers WSL and containers. Pass the `since` cursor of the last answer for only what is new: a new run
  and Godot's log rotation are followed, and an error the game is still writing is held back. `--wait` and `--follow`
  wait for errors. When file logging is off it says so and names the setting
  (`debug/file_logging/enable_file_logging.pc`); it never answers "no errors" when it cannot read the log.
  `godot_editor play` returns a cursor for the run it starts. Godotwright's own Godot runs (check, play, test,
  screenshot and the rest) now log to a temp file, so they never rotate the user's runs out of that log. 55 MCP tools.
- **Review catches null crashes before they happen** (`null/node-lookup`, `null/freed-object`, `null/dictionary-get`,
  `null/failed-cast`, `null/failed-load`). `var n := get_node_or_null("Muzzle") as Marker2D` followed by `n.position`
  passed the review and crashed at run time. The review now follows the result of `get_node_or_null()`,
  `find_child()`, `find_parent()`, `get_first_node_in_group()`, `gui_get_focus_owner()`, `instance_from_id()`,
  `WeakRef.get_ref()`, `Dictionary.get(key)` without a default, an `as` cast of a parameter and a `load()` path no
  file can match, and reports a use with no check in straight-line code of the same block. Any check first (`if n:`,
  `if n == null: return`, `is_instance_valid(n)`, `assert(n)`, `n and n.foo`) keeps it quiet, and so does a node the
  scene has.
- **Review: three more mistakes Godot reports only on load or at run time.**
  - `api/missing-return` (error): `func get_hp() -> int: pass`, an `if`/`elif` chain with no `else`, or a body that
    ends in a `for` loop. Godot refuses the script ("Not all code paths return a value"), and the review missed it.
    The cases #190 lists as unsure stay quiet: `while`, `match`, `await`, `assert(false)`, `breakpoint`, `-> Variant`.
    (#190)
  - `structure/orphan-override`: renaming, moving or removing a node in a base scene, or a model reimport that renames
    its nodes, silently lost the edits inherited scenes and editable instances kept for it. Each such override, and
    each node added under a parent that is gone, is reported with the node it most likely became; an info when the
    section's `unique_id` (Godot 4.6+) still finds the node.
  - `structure/unset-export`: an `@export var target: Node2D` (or a Resource, NodePath or C# `[Export]`) that no scene
    on the way sets, no code assigns and the script uses without a check failed only at run time with a null error. It
    is reported on the scene node, with the script line that will fail.
- **Ignore a finding on purpose, in the code or in `godotwright.json`** (#150). Before, only `godot_feedback` could
  hide a finding, on one machine, so teammates, the hooks and CI still reported it. `# godotwright-ignore:
  performance/load-per-frame -- reason` at the end of a line ignores that rule there; on a line of its own it covers
  the next line of code (several ids with commas; .gd files and built-in scripts). `{"review": {"rules":
  {"quality/naming": "off", "performance/node-lookup-per-frame": "info"}}}` in `godotwright.json` turns a rule off or
  sets its level for the whole project. Ignored findings leave the findings, the scores and the exit code of review,
  fix, doctor, the hooks and `ci`, but are never silent: an "ignored on purpose" line, `ignored` in `--json` and in
  `godot_review`'s structured result, and SARIF `suppressions`. An unknown id in a comment is reported
  (`quality/ignore-comment`); an unknown rule, level or key in `godotwright.json` stops the review with a message that
  names it.
- **`review --rule`, `--category` and `--severity`** (MCP: `godot_review` `rules`, `categories`, `severities`) show
  only some findings, in text, `--json`, `--sarif` and `--github` alike, and combine with file names and `--only-new`.
  The scores, the counts and the exit code stay the whole project's, and one line says what is shown. A mistyped rule
  gets a "did you mean". `--only-new` now always remembers the whole project, so a later review without a filter does
  not report the rest as new. (#220)
- **Review: four checks asked for in the issues.**
  - A member named in a string was never checked: `timer.call("strat")`, `timer.set("wait_tmie", 2.0)`,
    `set_deferred()`, `get()`, `call_deferred("_on_timeuot")`, `timer.connect("timeoutt", f)`. A literal name on a
    receiver of known type is now checked like code, with the same "Did you mean" (`api/unsafe-member`,
    `api/unknown-member`, `api/unknown-function`, `api/unknown-signal`), and a Godot 3 signal name gets its Godot 4
    name. Warnings, except a signal on a receiver whose type is exact. Quiet for untyped receivers, built names, paths
    such as `"position:x"`, classes with `_get()`/`_set()`, `has_method()` duck typing and C# projects. (#219)
  - New rule `api/wrong-argument-type` (error): a literal of the wrong kind in an engine call
    (`ResourceSaver.save("user://x.tres", res)`, `OS.execute("ls", [], true, out)`, `thread.start(self, "_work")`),
    with the parameter and its type in Godot 4.7 and the Godot 3 form where one changed. Only literals, on receivers
    of known type, in pairs GDScript never converts. (#196)
  - Godot 3 property and constant names written bare (`rect_position = ...`, `var s := rect_min_size`, `hint_tooltip`,
    `BUTTON_LEFT`) are reported with their Godot 4 name, as `self.rect_size` already was. Locals, members and loop
    variables of that name stay quiet. (#189)
  - New rule `api/zero-impulse` (warning): `apply_impulse(Vector3.ZERO, Vector3(0, 10, 0))` is Godot 3's (position,
    impulse) order and applies no impulse in Godot 4; the review gives `apply_impulse(Vector3(0, 10, 0))`, and
    `migrate` now writes it (below). (#198)
- **A model spec can place a ready-made recipe** (#149). A node with `"recipe": "barrel"` and `"set":
  { "height": "0.8 + $i * 0.05" }` builds that recipe at its `at`/`rotate`, also with `repeat` and `mirror`, instead
  of a copy of the whole recipe JSON with its nodes and materials renamed by hand. `set` is worked out in the spec's
  scope and checked against the recipe's ranges. Each placed recipe keeps its colours: a material whose name the scene
  already has with other values is renamed `<kind>_<name>` (`truck_trim_black`), and one two recipes define the same
  way is written once. An unknown recipe, a built-in kind, an unknown parameter, a value out of range, `recipe` with
  `shape`, and a recipe that places itself each stop the build with the node's path.
- **Rendering cost goes to the Game Optimizer.** The `perf` skill and the `godot-performance` subagent hand draw
  calls, lights and shadows, levels of detail, video memory and open-world streaming to the optional Godotwright Game
  Optimizer server (`optimizer_audit`, `optimizer_bench`, `optimizer_compare`), and give its install line when it is
  not connected.
- **`deps why`, `deps of` and `deps cycles` take `--json`** (only `deps unused` had it): `why` returns `file`, `used` and a typed `chain` of steps (`file`, `by`, `kind`, `line`) that ends in a root step with its `reason`; `of` returns the full result, not the 40-file text preview; `cycles` returns `{ "cycles": [...] }` on stdout and still exits 1 when it finds one. Text output, exit codes and the MCP tools are unchanged, and errors stay plain text on stderr. Thanks to @FLYING-SNUFALUF! (#218, #260)
- **Review reports a missing scene in `change_scene_to_file()` and `load_threaded_request()`** (`structure/broken-reference`): a literal `res://` or `uid://` path in `get_tree().change_scene_to_file("res://...")` or `ResourceLoader.load_threaded_request("res://...")` that points at no file is reported with the call's name, like `load()` and `preload()` already were. Paths built at run time and same-named methods on other objects stay quiet. Thanks to @FLYING-SNUFALUF! (#216, #253)

### Fixed

- **A second, adversarial review of this release: 43 more fixes, each with a regression test.**
  - Rename and scene edits:
    - `godot_rename` no longer renames Godot's own members of the same name: `anim.play("run")` on an
      `AnimationPlayer`, `$Audio.play()`, or a bare `play()` in a script that extends `AudioStreamPlayer`, when the
      project declares `func play()`. These uses are kept and listed to check by hand; a use on an untyped receiver
      that a Godot class could answer is renamed and listed.
    - Strings change only where Godot looks the name up: input actions in `Input`, `InputMap` and `InputEvent` calls
      and `.action =`; groups in the group calls of `Node` and `SceneTree`; nodes in `get_node`, `has_node`,
      `find_child`, `NodePath(...)`, `^"..."` and paths. Other equal strings (`anim.play("jump")`, `print("jump")`,
      `{"enemies": 1}`, `is_class("Timer")`) are listed. The key of `dict.get("speed", 1.0)` is no longer renamed with
      a variable.
    - A node rename now changes `$Sprite.play()`, `%Sprite.show()`, `$Player/Sprite.hide()` and `get_node("%Sprite")`,
      and is refused when a sibling already has the new name, also one that an instanced or inheriting scene adds.
      `godot_usages` finds `"%Name"` and middle path segments.
    - Moving a file updates relative `preload("x")` and `extends "x"` paths (from the script's folder) and `load("x")`
      paths (from `res://`), in the scripts that point at the file and in the moving script itself.
    - Renaming an `@export var` renames the saved values of scripts that extend the base by a relative path; `scene
      set` finds node exports through such a base, and `scene set` of an `Array[Node]` export with `null` or `[]`
      empties the array instead of writing `[NodePath("null")]`.
    - `godot_rename` with `write` and a protected file writes nothing (all or nothing, as documented, C# included).
  - Migrate:
    - Godot 3's 2D forces were constant: 2D `add_force(offset, force)`, `add_central_force`, `add_torque` and the
      Physics2DServer forms become `add_constant_force(force, offset)` and the other `add_constant_` forms; 3D forces
      become the `apply_` forms. A body migrate cannot place as 2D or 3D keeps its name with a TO DO. C# gets the
      same, and `ApplyImpulse(Vector2.Zero, j)` loses the zero position (#198 for C#).
    - One rename table for every reader: `rect_rotation` is `rotation_degrees` (also in C#, `godot_api` and review
      hints), `Vector2.tangent()` is `orthogonal()`, and Tabs' `tab_close` is TabBar's `tab_close_pressed`, not the
      non-existent `tab_closed`.
    - `yield(get_node("X"), "completed")` becomes `await get_node("X").completed`; `get_tree()` signals Godot 4 lacks
      (`screen_resized`, `files_dropped`) keep the call with a TO DO; `.instance()` on a value that may be the
      project's own `instance()` gets a TO DO; `super()` from `func _init(a).(b):` gets the body's indentation; TO DO
      line numbers are those of the migrated file.
    - C#: `JSON.Print(value: x)` becomes `Json.Stringify(data: x)`, an RPC attribute inside a list (`[Export,
      RemoteSync]`) is rewritten, and a single migrated .cs file is built with its migrated text.
  - uid sync and game logs:
    - `uid sync` never points a reference at the wrong file: while a file is still in HEAD only renames since HEAD
      count, a same-named file must declare something its scenes use (else it is listed to check by hand), and a
      committed file that did not change is never taken as the moved one.
    - `uid sync` pairs a case-only rename (`Player.gd` to `player.gd`) instead of overwriting the `.uid` on macOS and
      Windows, and gives a file moved with a plain `mv` its old uid back after the editor gave it a new one that
      nothing uses.
    - `godot_logs` finds the log of a game run from the Flathub editor (`~/.var/app/org.godotengine.Godot/data`), says
      on Godot 4.4 and older that editor-run script errors go to the debugger only, and `logs --follow` waits for a
      log that does not exist yet instead of exiting with code 1.
    - `godot_editor` play and `godotwright editor play` take `user_dir` / `--user-dir`, so the log cursor play returns
      is taken where `godot_logs` reads.
  - Review:
    - A file named in `res://addons/` is the only addon file in the review (scores, counts, exit code), `--only-new`
      remembers only the files a review looked at, and `godotwright review` takes `res://` paths.
    - `null/failed-load` resolves a run-time `load()` path as ResourceLoader does (from `res://`, never the script's
      folder), is quiet for paths built from variables, and counts the shipped game's files (`--base-files`).
    - A `# godotwright-ignore: quality/untyped` comment ignores only its own statement.
    - `godot_review` with `rules`, `categories` or `severities` counts `ok`, `errors` and `warnings` over the whole
      project, so a filtered list is no false all-clear.
  - Runners:
    - A named screenshot baseline taken with a `uid://` scene is compared like for like on the next run.
    - The GPU shader pass runs in projects that set GDScript warnings to Error.
    - `translations` leaves out a CSV locale column without text (Godot 4.7 makes no .translation for it) and names a
      registered .translation such a column never produces.
    - `until` conditions and scenario claims (`expect`) on a String with a quote or a backslash hold when the value is
      written as Godot prints it (`"say \"hi\""`, `"C:\\Games"`).
  - Docs:
    - llms.txt lists 55 tools and covers godot_uid, godot_logs and the review filters and ignores; the tool-list sizes
      in the reference and README are re-measured.
- **Review: fewer false errors on valid Godot 4 code, and two misses.**
  - Variadic functions (`func sum(first: int, ...rest: Array)`, Godot 4.5+) got `api/wrong-arguments` on every call,
    `api/override-signature` on an override that adds `...extra`, `structure/connection-arguments` on a connection to
    `_on_x(...args)`, and an "untyped" rest parameter. The rest parameter now counts as Godot counts it, and an
    override that drops the parent's rest parameter is reported.
  - A named lambda (`func doubler(x): ...`) was an unknown function, and an `await` inside one made the function
    around it a coroutine. Neither any more.
  - `var hp: get = _get_hp, set = _set_hp` gave `api/unknown-type` "get" and "set", and `var hp: int: set = _set_hp`
    lost its type `int`.
  - A local `const Bullet = preload("res://bullet.gd")` or `const Inner = Sub` now works as a type in the rest of the
    function.
  - `%Name` in a script on an inherited scene finds the unique nodes of the base scene, and `$Path` or
    `get_node("Path")` that the script tests with `has_node("Path")` first is not reported as missing.
  - `api/physics-change-in-callback` reported a Button's `disabled`; it keeps to collision shapes, areas and receivers
    of unknown type.
  - `quality/time-scale-not-restored` counts a tween of `Engine.time_scale` back to 1.0 and a saved value put back;
    `quality/unused-signal` counts `emit_signal.call_deferred("x")`, `call_deferred("emit_signal", "x")` and
    `emit_signal.bind("x")`, and backs off for a class that emits a signal named by a variable.
  - A call of a method named `export(...)` was taken for Godot 3 syntax (`export var` still is), and a script loaded
    only by its `uid://` was reported as unused.
  - `if not is_instance_valid(x): x = get_node(...)` in `_process()` is a lazy cache, like `if not x:`; snake_case and
    PascalCase names with non-ASCII letters (`größe`, `class_name Ünïcode`) pass `quality/naming`; match bindings
    (`var other when other is Item:`) are not counted as untyped, since Godot allows no type there.
  - A raw string with an escaped quote (`r"\""`) swallowed the rest of the script, so its functions went unchecked and
    unlisted.
  - Now found: a coroutine whose `await` sits inside an `if`, `for`, `while` or `match` block, called without `await`
    (`api/coroutine-without-await`). Inside an inner class, a call is checked against that class's own functions, not
    the outer class's coroutines.
- **`godot_migrate`: more Godot 3 GDScript ported right, and code that was already right left alone.** On the 89
  official Godot 3 demo projects (the 3.x branch of godot-demo-projects), a second run changes nothing.
  - `apply_impulse(Vector3.ZERO, impulse)` was kept, and in Godot 4, where the impulse comes first, it applied no
    impulse at all. It becomes `apply_impulse(impulse)`; any other pair gets a TO DO with the new order. A 2D
    `add_force(offset, force)` becomes `apply_force(force, offset)`, and the physics servers' `body_apply_impulse` and
    `body_add_force` are handled the same way. (#198)
  - A receiver written `$"../Player"` or `%"Name"` stays whole: `connect()` and `emit_signal()` produced
    `$"../Player"died.connect(...)`.
  - A chained call on a continuation line (`tween_property(...) \` then `.set_trans(...)`) became
    `super.set_trans(...)`. `return .f()`, `var x = .f()` and `func _init(a).(b):` now become `super.f()` and
    `super(b)`.
  - `yield(f(), "completed")` becomes `await f()` (`await f().completed` does not compile), and
    `get_tree().connect("idle_frame", ...)` uses `process_frame`.
  - The SceneTree's networking moves to `multiplayer`: `get_tree().is_network_server()` is `multiplayer.is_server()`,
    `network_peer` is `multiplayer_peer`, `network_peer_connected` is `multiplayer.peer_connected`. `rset()`,
    `rpc_unreliable()` and network variables (`puppet var`) get a TO DO instead of an `@rpc var`, which Godot 4
    refuses.
  - Exports: no more `var x: int := 5`, which does not parse. `export(MyEnum) var x` is typed with the script's or the
    project's own enum or class, and an exponential range without a step gets Godot 3's step of 0.001 instead of
    `"exp"` in the step's place.
  - Renames respect what the project declares: its own signals, a project function or variable with an old engine name
    (`player.get_speed()`, `self.octaves`) and a project class_name keep their names, with a TO DO where it could be
    either; `EditorSettings.settings_changed` keeps its name. Each rename is checked against the right kind of Godot 4
    member, so `arr.invert()`, `curve.interpolate()`, `popup_exclusive` and `tab_align` are now renamed, and
    `Vector2.tangent()` becomes `orthogonal()` while a `.tangent` dictionary key stays.
  - `rect_rotation` became `rotation`, which is in radians; it is now `rotation_degrees`. `dectime(v, a, s)` becomes
    `move_toward(v, 0, a * s)` (the rename table's `move_toward(v, a, s)` computes something else), and
    `OS.get_unix_time()` stays an int.
  - `tool # comment` becomes `@tool`, `class_name X, "icon.svg"` gets `@icon(...)`, and both go to the top of the
    script, where Godot 4 needs them. `update()` in a script that extends a project class drawn on a CanvasItem
    becomes `queue_redraw()`. A `yield()` or `connect()` spread over several lines gets a TO DO with its Godot 4 form.
  - One file inside a project (`migrate scripts/old.gd --write`) is written through the journal, so `godot_undo`
    reverts it, and `files` given as `./path` or `res://./path` are found.
- **C# and shader migration, and `api`.**
  - C# `[Remote]` and `[Puppet]` on a field or property became `[Rpc]`, which Godot 4 allows on methods only, so the
    code did not compile. Only a method gets `[Rpc(...)]` now; a field or property keeps its attribute with a TO DO (a
    `MultiplayerSynchronizer`, or an `[Rpc]` method that sets it).
  - C# SceneTree signals named as strings kept names Godot 4 does not have: `ToSignal(GetTree(), "idle_frame")`
    compiled and the await never resumed. `idle_frame` is now `process_frame`, `ToSignal(GetTree(),
    "connected_to_server")` waits on `Multiplayer`, `ToSignal(edit, "text_entered")` gets `text_submitted` as
    `Connect` already did, and `screen_resized`, `files_dropped` and `global_menu_action` are TO DOs.
  - C# `JSON.Print(data)` became `Json.Stringify(data)`, which sorts the keys by default in Godot 4, so saved or sent
    JSON changed silently. It is now `Json.Stringify(data, "", false)`, as the GDScript migration already did.
  - A Godot 3 2D light shader came out of the shader migration with one change and no TO DO, and did not compile.
    `LIGHT_VEC`, `SHADOW_VEC`, `LIGHT_HEIGHT`, `LIGHT_UV`, `SHADOW_COLOR`, `PROJECTION_MATRIX` and `MODULATE` in
    `canvas_item` shaders, and the render modes `async_visible`, `async_hidden`, `specular_blinn`, `specular_phong`
    and `diffuse_oren_nayar`, are now TO DOs that say what to write instead; `depth_test_disable` is renamed
    `depth_test_disabled`.
  - The shader review read the `//` in `#include "res://lib/common.gdshaderinc"` as a comment, so it missed a missing
    include and did not know the names an existing one declares. Comments are now stripped the way Godot's shader
    preprocessor strips them: never inside a string.
  - `api Key.KEY_A`, `MouseButton.MOUSE_BUTTON_LEFT`, `Error.OK` and `Variant.Type.TYPE_INT` said "not found" and
    suggested unrelated classes. They now answer like `KEY_A`, and a value the enum lacks gets the enum's values as
    suggestions.
  - `api Label.mouse_filter`, `Button.focus_mode` and the other properties a class overrides came back with only their
    default. They now carry the description of the property they override, and keep their own default.
- **Renames, scene edits and merges.**
  - `godot_rename` of a node left the old name in NodePath values (`remote_path = NodePath("../Guard")`), `[editable
    path=]`, `parent=` and connections in other scenes that reach the node through an instance (`from="Player/Gun"`),
    while the review said 0 errors. They are rewritten now; animation tracks and other resource NodePaths that name
    the node are listed as CHECK BY HAND, and a node of an addon's scene keeps its name and its paths.
  - A renamed `@export var` lost the values scenes and resources saved for it (`stats = ExtResource(...)` in a scene,
    `damage = 1` in a .tres, also for scripts that extend it, and the `node_paths=` entry): Godot dropped them on
    load. They follow now, and so does a renamed input action into `InputEventAction` shortcuts, a group into
    project.godot's `[global_group]` and a class_name into the `script_class=` header of its .tres files.
  - Renaming `func attack` also rewrote `anim.play("attack")`, `print("attack")` and `{"attack": 3}`. A string now
    changes only where Godot looks the name up (`call("attack")`, `has_method(&"attack")`); the others are listed as
    CHECK BY HAND. A node named after its class (`Sprite2D`, `Timer`) is renamed without breaking `var sprite:
    Sprite2D = $Sprite2D`, and a rename of a name never changes a `res://` path.
  - A file moved by `godot_rename` keeps a relative `ext_resource` path relative and pointing at the new place, also
    when the scene itself moves (`path="flight.gd"` becomes `"../scripts/flight.gd"`) (#248). `res://` paths saved as
    strings (`@export_file` values) follow, a new path outside the project (`res://../x.gd`) is refused, so no file
    can leave the project and survive `godot_undo`, and a main scene named by its uid is no longer listed to check by
    hand.
  - `godot_undo` could not undo the move of a file over 64 MB by `godot_rename` ("no copy was kept"). A renamed file
    is now recorded as a move and renamed back, after a check that it is unchanged; journals of earlier versions undo
    as before.
  - `godot_scene_edit` `set` on an exported node (`@export var target: Node2D`, or an `Array[Node2D]`) left the export
    null, and refused `../Floor` with an example that did not work. It takes a node path now and writes it with
    `node_paths=` in the node header, as the editor does, and `add_nodes` sets a script's exports after attaching the
    script.
  - `add_node` refuses a name the parent already has through its instanced scene, a copy or rename never leaves two
    nodes with one `%unique` name, renaming or moving a SubViewport updates the `ViewportTexture` that shows it, and
    scripts that name the node on a line that also names its class (`var s: Sprite2D = $Sprite2D`) are listed after a
    rename, move or remove.
  - `godot_merge` reported conflicts that were not real ones: on `load_steps` when both branches added resources (it
    is recounted), and on every node's `unique_id` when both saved a scene in Godot 4.6+ (ours is kept, and their new
    nodes follow it). The git driver exits 0 for them. `merge --write` refuses a protected file and writes through the
    journal, so `godot_undo` puts the files back as git left them, and `merge --install` leaves a protected
    `.gitattributes` alone.
  - `godot_tilemap` and `godot_animation` looked for a scene given relative to the project from the server's own
    folder, so they missed it when the MCP server ran in a folder inside the project.
- **Runs in Godot: play, scenarios, session, check, perf, leaks and screenshots.**
  - A claim or `until` on a String or StringName value (`HUD/Label.text == "HP 2"`, `Hero.name == Hero`) never held,
    because Godot samples a String with its quotes, so `godot_scenario save` refused every such scenario. A text value
    is now compared as its text, with or without quotes in the claim, in `godot_play` `expect`, scenarios, `ci` and
    `godot_session`; a number held in a text compares as a number.
  - A main scene saved as `uid://`, as Godot's editor and `godotwright new project` save it, stopped `godot_play`,
    `godot_session`, `godot_perf`, `godot_leaks`, `godot_screenshot` and scenarios with "uid://... does not exist in
    the project". The uid is looked up in the project's uid table, then in Godot's uid cache, also for a `scene` given
    as a uid and for `godot_check --scene`.
  - In a project that turns GDScript warnings into errors (`unsafe_method_access` or `return_value_discarded` set to
    Error), the scripts Godotwright runs in Godot (play, scenarios, perf, leaks, the session, the checker of
    `godot_check` and the headless shader compile) failed to load. They switch those warnings off now, naming only
    warnings every supported Godot knows, which also lets the screenshot script load on Godot 4.5 and 4.6.
  - A Godot started inside a tool call outlived the MCP server when the client ended it with SIGTERM, SIGINT or SIGHUP
    during a long play, test or check: Godot (and Xvfb) kept running with no timeout. Its process group is now killed
    on those signals too.
  - Godot errors with spaces in a path ("Failed loading resource: res://my art/hero.png.", "res://my levels/level
    1.tscn:12 - Parse Error: ...") were reported on `res://my` with no line, and an overlay check dropped them. The
    whole path and the line are kept, and an error about one spaced file is no longer taken for a repeat of another.
  - Godot 4.7 prints "5 RID allocations of type '...' were leaked at exit." as an ERROR line, and `godot_check`, the
    export smoke run and `godot_play` counted it as an error of the game. It is now an "at exit:" warning, like the
    ObjectDB leak.
  - Windows: a `godot.cmd` or `dotnet.cmd` launcher was taken for Godot or dotnet, and every run failed with `spawn
    EINVAL`. They are skipped on PATH and in install folders, and `GODOT=...\godot.cmd` says to point at the .exe.
  - `check --compare-godot --shaders` (MCP: `godot_check` with `compare_godot` and `shaders`) dropped `--shaders`, so
    only the plain check ran on both Godot binaries.
- **Dependencies, new projects, formatting and models.**
  - `godot_deps` read a built-in script or embedded shader with its escaped quotes, so the files a
    `preload(\"res://...\")` or `#include \"res://...\"` in a .tscn/.tres loads were listed as unused. They are read
    from their code now, with their own kinds (preload, load, include), relative includes and lines in the scene. An
    `#include "res://..."` in a .gdshader was missed too; it counts now, so `deps unused` no longer offers those
    include files for deletion.
  - `extends "res://base.gd"` loads the base with the script in `godot_deps` and `godot_impact`, as `extends
    "base.gd"` already did: the base is listed in `deps of`, a missing base is reported, and `impact` no longer calls
    the scenes using it "can load it later".
  - `godot_impact` stopped at models: a changed texture next to a .glb, or a material or import script its import
    settings name, got "nothing loads it yet". It now reaches the scenes that instance the model.
  - `godot_translations` named `.translation` files after the CSV header as written, so `add` registered files Godot's
    importer never makes, and `list` and `check` called Godot's own files unregistered. A header `pt-BR`, `zh-CN` or
    `en_us` now gives `text.pt_BR`, `text.zh_CN` and `text.en.translation`, Godot's standardized locales, and
    `?context`/`?plural` columns of any case and `?pluralrule` rows are read as Godot reads them.
  - `godot_collisions` listed a CSGBox3D with the default `use_collision = false`, or a CSG child, as a body on layer
    1 (`between` said "they collide"). A CSG shape counts only when Godot gives it a collision, with `use_collision`
    on and as the root of its CSG tree, and `between` says why it collides with nothing.
  - A project from `godot_new` ran GodotPhysics3D, did not stretch and used Vulkan on Windows, unlike one made in
    Godot. It now gets the settings Godot 4.7.2's project manager writes (stretch mode `canvas_items` with aspect
    `expand`, Jolt Physics, Direct3D 12 on Windows), in Godot's order, and Godot's `.editorconfig` (UTF-8); a C# one
    keeps its tab rule.
  - `godot_format` put two blank lines before a comment at column 0 inside a function (commented-out code, as Godot
    3's toggle comment wrote it) and failed `--check` on clean code; it leaves it where it is. `%Unique` at the start
    of a line in a multi-line lambda inside brackets became `% Unique`; it stays whole.
  - `model build` wrote a glTF the Khronos validator rejected for a model without a mesh (only nodes, such as
    sockets): empty arrays and an empty buffer. Those are left out now. A normal map shared by materials of one
    pattern in different colours is stored once (about 17 KB less per extra colour, one texture less in Godot).
- **The agent surface: MCP tools, the plugin and the CLI.**
  - A folder with its own `project.godot` is a project of its own, as Godot's editor treats it ("Detected another
    project.godot ... The folder will be ignored"). `review` of the outer project reported the nested project's
    `res://` paths as broken references, and `rename` changed its files. Review the nested project by its own path.
  - A file in `res://addons/` named to `godot_review` (`files`, or `code` + `file`) or to `review` answered "No errors
    in these files." without being read, `godot_shader` and `shader --file` said "no shader at this path", and
    `godot_doctor` `files` found nothing. The named file is checked now, and `godot_review` takes `include_addons`,
    like `godot_format`.
  - `--read-only` let `godot_screenshot` with `update_baseline: true` write the baseline into
    `.godotwright/baselines/`; it is refused now. `godot_scenario` op `run` reports a missing screenshot baseline as
    missing, as CI does, instead of saving one into the project.
  - The Claude Code plugin's wrapper never started the post-edit review for `.gdshaderinc` files; it does now, as
    `hook post-edit` already did.
  - `godot_review` with `only_new` and a file that is not in the project gave an error with no reason; it says `no
    such file in the project: <file>`, as the full review does.
  - `topic` did not narrow lessons found by `rule` or `error` in `godot_lessons` and `godotwright lessons` (`rule:
    performance/node-lookup-per-frame, topic: audio` returned gdscript lessons). It does now.
  - `godot_doctor` names its real default `limit` (8 on the cheap tier, 12 on premium), and `doctor --limit` refuses
    text and numbers below 1; `--limit abc` showed no problem in full.
  - Seven plugin skill descriptions held an unquoted `Dutch: "..."` that strict YAML readers (PyYAML, the Gemini CLI)
    reject. The skills load there now.
  - README: the two-step plugin install (`/plugin marketplace add laaielichter/Godotwright`, then `/plugin install
    godotwright@godotwright`) for Claude Code older than 2.1.275.
- **Tests: the cancellation tests no longer time out on a busy runner.** They wait until both the fake Godot and the process it started are really running before cancelling, and count a process that has exited but not yet been reaped as gone, so a slow CI machine no longer fails them while cancelling works. Thanks to @FLYING-SNUFALUF! (#250, #257)
- **Review: three corner cases of `api/void-return-value` fixed.** `return (await helper())` in a `-> void` function is quiet like `return await helper()`; `return await(get_tree().process_frame)` (no space after `await`) is reported like the spaced form; and a `match` arm with `print(x); return false` in a lambda passed as an argument no longer ends the lambda early, so its returns are not blamed on the enclosing function. Thanks to @FLYING-SNUFALUF! (#209, #264)
- **Tests: the xvfb-run wrapper timeout test no longer fails on a busy runner.** It waits until the wrapper really runs both processes before the timeout can fire, and then waits a bounded time for both to be gone, while still checking that the run timed out, the wrapper's EXIT trap ran and nothing was left running. Thanks to @FLYING-SNUFALUF! (#258, #262)

## 0.9.0 (scenes that merge, the commit that broke it, C#, and the open editor: 53 tools)

- **Fixes from a run of the new tools in Godot 4.7.2, on a copy of a large game.**
  - A relative `ext_resource` path (`path="flight.gd"`, `"../shared/fx.tres"`) is read from the scene's folder, as
    Godot loads it. Before, `godot_check` and the review called those files missing, and `godot_scene_edit`,
    `godot_tilemap` and `godot_animation` did not find a script or scene named that way (and could add a second
    `ext_resource` for the same file). A relative path that climbs out of the project is still reported.
  - `godotwright new script` with `character_2d` or `character_3d` adds the input actions it reads to project.godot
    when they are missing (A, D, W, S, Space), in the same undo entry, so the script is clean in the review as
    promised; `--no-input-actions` (MCP: `input_actions: false`) leaves project.godot alone.
  - `godotwright new shader` without `--kind` makes a `spatial` shader when the main scene is 3D.
  - Every command with a `[path]` argument also takes `--path <dir>`, as `format` does.
  - The editor bridge shows the playing scene and the main scene as res:// instead of the uid:// the main scene
    setting holds. `play`, `stop` and `screenshot` ran in a Godot 4.7.2 editor with a window (Linux).

- **C#: Godot's own `.csproj`, and a migration that leaves less and says all of it.**
  - A new C# project's `.csproj` is now byte for byte what Godot 4.7.2's own project generator writes (run from the
    4.7.2 .NET download to compare): `Godot.NET.Sdk/4.7.2` (it was 4.7.0), Godot's `net9.0` line for Android, and
    Godot's `RootNamespace` rules ("Space Game" is `SpaceGame`, not `Space_Game`). `godot_migrate` moves a Godot 3
    `.csproj` to 4.7.2 too. Every C# template still builds with 0 errors and 0 warnings against it.
  - `godot_migrate` finds the type of more receivers: `value` in a property's setter and member chains (`a.b.x`), so
    `.x` on a Godot math type becomes `.X` also where the project has an `x` of its own. `MoveAndCollide(m, true,
    true, false)` loses the two flags Godot 4 dropped and keeps test-only; Godot 3's `Texture` as a type is
    `Texture2D`. Then the migrated C# is built on a temp copy (the project gets no `obj/`) and every compiler error
    left is a TO DO on its line, so nothing that fails to build goes unreported. On the five official Godot 3 C#
    demos: `2.5d` goes from 17 errors to 1 (the `MoveAndSlide(velocity)` TO DO); `dodge_the_creeps` and `pong`
    build; `multiplayer_pong` (5) and `android_iap` (31) are unchanged, and each of their errors is now a TO DO.

- **`godot_editor` edits the open scene, and has run in a real editor.** New ops `set_property`, `add_node` (a class
  or a scene instance), `remove_node` and `rename_node`, each one undoable step in the editor's history (Ctrl+Z takes
  it back; the answer names the step), leaving the scene unsaved until `save_scene`. The addon is version 2. An
  integration test runs it in a headless Godot 4.7.2 editor: the read ops, open, close, reload, reimport, the edit
  ops and `save_scene`. Not proven: `screenshot` and `play` (a headless editor draws nothing and kept no game
  running), and the editor with a window.

- **Seven tools and six scene operations other Godot servers have, without an editor plugin.** All work on the files,
  so they run in CI and without Godot. Checked on a real project of 12,000 scripts and 433 scenes
  (`GODOTWRIGHT_CORPUS=<folder>` runs those checks; they never write there).
  - `godot_scene_edit`: `create_scene`, `rename_node` (descendants, connections, editable paths and NodePaths follow;
    scripts that name the old path are listed), `move_node` (another parent or another place among its siblings),
    `duplicate_node`, `set_groups` and `add_nodes` (several nodes, all or nothing). On 433 real scenes: 3,956 steps,
    0 failures. That run found a file with one stray CRLF being read as a Windows file, which the older operations had
    too.
  - `godot_format` (`godotwright format`, `--check` for CI): formats GDScript to the official style guide and cannot
    change what the code means: the tokens before and after must be the same, strings, comments and node paths stay
    byte for byte, and lines are not wrapped or joined. A file that is not valid GDScript is skipped with the reason.
    On 12,472 real scripts: 11,365 changed, 0 guard refusals, 0 not stable on a second run, 28 skipped (patch files
    and files with conflict markers or broken brackets).
  - `godot_metrics`: cyclomatic complexity per function with a grade; the signal flow (who emits, who connects) with
    signals never emitted, never connected, and connections to a missing method, also as mermaid; project statistics
    and the heaviest scenes.
  - `godot_tilemap`: the cells of a TileMapLayer read and edited in the scene file (a map with a legend; set, fill,
    erase, clear), checked against the TileSet.
  - `godot_animation`: the animations of an AnimationPlayer read and authored in the scene file (create, value and
    method tracks, keys, length, loop mode), with the track path checked against the scene.
  - `godot_new`: a new project (2D, 3D or UI), a typed script from a template that passes the review, or a shader.
  - `godot_preset`: export presets listed, added, changed and removed. `godot_translations`: translation files
    registered, and a CSV checked against the `tr()` keys the code uses.
- **C# projects.** C# scripts are read into the project map (classes, `[Export]`, `[Signal]`, methods, what they
  load), and count in usages, dependencies and scene edits (a connection to a C# method is checked). New review rules:
  `api/csharp-not-partial`, `api/csharp-class-name`, `api/csharp-signal-name` (errors) and `api/csharp-callback`
  (warning). `godot_check` runs `dotnet build` when the project has a `.csproj` and `dotnet` is installed, and reports
  the compiler's errors by file and line. `godot_new` has C# templates and `--dotnet` for a new project. Quiet on the
  official `mono/` demos and two public C# projects (about 650 files).
  - The build is proven on a real one: a project from `godotwright new project --dotnet` with every C# template builds
    with 0 errors and 0 warnings (dotnet 8.0.134, Godot.NET.Sdk 4.7.0 from NuGet, no Godot needed), and
    `godotwright check` on it passes with Godot 4.7.2 and with its .NET build. The tests now hold the lines a real
    `dotnet build` printed (a compile error, a warning, a warning as error, a broken `.csproj`, a missing package, an
    SDK error); the parser read them all as it was. Three things were wrong and are fixed: the check restored NuGet
    packages on every run (the Godot.NET.Sdk keeps `obj/` under `.godot/mono/temp/`, not next to the `.csproj`); a
    second check of unchanged code reported no warnings, because an up-to-date build skips the compiler (it now
    builds with `--no-incremental`); and the compiler's messages came in the machine's language (builds now run with
    `DOTNET_CLI_UI_LANGUAGE=en`). `test/integration/csharp-dotnet.test.ts` builds a generated project for real and
    is skipped without `dotnet`.
  - **`godot_code` for C#.** A `.cs` file is answered by the C# language server
    [csharp-ls](https://github.com/razzmatazz/csharp-language-server) (MIT, plain LSP over stdio, no editor): the
    compiler's diagnostics (also for unsaved code), hover, definition, references, the symbols of a file and
    completion. `references` and `symbols` are new for GDScript too. You install csharp-ls yourself
    (`dotnet tool install --global csharp-ls`; with the .NET 8 SDK `--version 0.16.0`); without it the answer names
    that command and everything else keeps working. One warm server per project with the same idle stop as the
    GDScript one; C# files changed on disk are told to it, a changed `.csproj` or `.sln` starts it again. Tested
    against the real csharp-ls 0.16.0 on a generated Godot.NET.Sdk 4.7.0 project (dotnet 8.0.134), where it knows
    Godot's API and the names Godot's source generators make. Newer csharp-ls releases need .NET 9 or later and
    were not run.
  - **`godot_rename` inside C#.** A C# class, method, property, field or `[Signal]` is renamed by the language
    server's own rename, never as text (without csharp-ls it refuses and names the install command). Then what the
    server does not know follows: the names Godot's source generators make (`SignalName.X`, `EmitSignalX`,
    `MethodName.X`, `PropertyName.X`; found by the compiler, which is asked about the renamed code), scene
    connections to the method and of the signal, the exported property stored in scenes and resources (only where
    the script is that class, one that inherits from it, or an instance of its scene), GDScript that uses the member,
    and for a script class its file and `.uid`. The plan shows a compile error the rename would leave, and a write
    is then refused. Same contract as before: shown first, written with `write`, all or nothing, undone with
    `godot_undo`. Before this, `godot_rename` of a name declared in C# replaced text in the `.cs` files; it no longer
    touches C# code that way. Tested with csharp-ls 0.16.0 and a real `dotnet build` after each rename.
  - **`godot_format` for C#.** `.cs` files are formatted by `dotnet format` on the project, restricted to the
    requested files, with the project's `.editorconfig`; `--check` uses `--verify-no-changes`. After formatting, the
    outline of each file must be the same as before and the project must still build; a file that fails either is
    put back and reported as skipped. Writes go through the journal. `new project --dotnet` now writes an
    `.editorconfig` with tabs for `*.cs`, because `dotnet format` otherwise turns the tabs of Godot's templates into
    spaces. Tested with the real `dotnet format` of dotnet 8.0.134 on a generated project.
  - **`godot_migrate` for C#.** Godot 3 C# is ported where that is mechanical: script classes become `partial`,
    `[Signal]` delegates get `EventHandler` (and `nameof(Hit)` becomes `SignalName.Hit`), `Connect` gets a
    `Callable`, `Godot.Object` becomes `GodotObject`, classes, methods and properties are renamed from Godot's own
    3-to-4 table in their C# names, `_Process(float)` takes a `double`, struct fields get PascalCase, one-to-one
    moves of `OS` and `Engine` members are made, and the `.csproj` gets `Godot.NET.Sdk/4.7.2` and `net8.0`. What
    cannot be decided from the text is a TO DO with its line. On the five official Godot 3 C# demos, built with a
    real `dotnet build` after the migration: `dodge_the_creeps` and `pong` build; `multiplayer_pong` (5 errors),
    `2.5d` (17) and `android_iap` (31) do not, and every one of those errors is in a file with TO DOs. The scenes of
    those demos were not converted, so none was run.
- **`godot_editor`: the open editor, through an optional addon.** `godotwright editor install` puts a small addon in
  the project that listens on 127.0.0.1 with a new token every start. With it an agent sees the open scenes and
  unsaved changes, the selection, the edited tree and the errors the editor logged (Godot 4.5+), and can save, reload
  a scene it edited, scan, reimport, play, stop and take a screenshot. No code execution through the bridge; see
  `docs/editor-bridge.md`.
- `godot_merge` is checked on 494 real scenes, resources and project files: two different changes merge into a file
  that parses, with every reference resolving.
- **`godot_merge` (and `godotwright merge`): scenes, resources and `project.godot` merged by meaning.** Git merges these
  files line by line. Two branches, or two agents in two worktrees, that each add a node to one scene get a conflict, or
  a clean merge of a file Godot cannot load: both sides gave their new resource the same id, `load_steps` is off, a node
  sits under a parent the other side removed. This is a three-way merge that knows the format: nodes by their path,
  ext_resources by uid or path (whatever id each side gave them), connections by signal, source, target and method, and
  properties one by one. The resource ids of both sides are brought into one numbering and every reference follows;
  a resource one side removed and the other still uses is kept; `load_steps` is recounted. Only a property both sides set
  to different values is a conflict, reported with base, ours and theirs (`--prefer theirs` to take their side). Without
  arguments it finishes the files a merge, rebase or cherry-pick left in conflict (`--write`); `--theirs <branch>`
  previews a merge before you make it; `godotwright merge --install` sets it up as the git merge driver for `*.tscn`,
  `*.tres` and `project.godot`, so `git merge` finishes by itself. No Godot needed.
- **`godot_bisect` (and `godotwright bisect`): which commit broke it.** Reviews the project as it was at each commit, on
  copies from git in a temp folder (the working tree and the repository are not touched), and halves the range to the
  first commit with the problem: a finding of a rule, in a file, with words in its message, or any error the review
  reports. Without `--good` it looks back 1, 2, 4, 8 ... commits by itself. Errors that were already there before the
  range are left out, so an old known error does not hide the new one. The answer names the commit, the findings, the
  files it changed, and says when the finding is in a file the commit did not touch.
- **A path that does not exist is an error, never the project around it** (#197): `fix scripts --write` with a mistyped
  folder used to walk up to the project and change all of it. Every command and tool now answers
  `<path>: no such file or directory`.
- `deps of` and `deps why` refuse a file that is not in the project, with the nearest name, instead of answering
  "loads 0 files" with exit code 0 (#213).
- `rename` refuses a GDScript keyword, a Godot class, a global function or a constant as the new name of something
  used in code (`func func`, `var Node`, `func print`) (#212).
- `migrate`: a RigidBody `mode = MODE_STATIC` becomes `freeze_mode` and `freeze = true` (RigidBody has no `mode` in
  Godot 4), `MODE_RIGID` becomes `freeze = false`, and what cannot be decided gets a TO DO (#195);
  `OS.get_system_time_msecs()` and `OS.set_window_title()` are rewritten to their Godot 4 forms (#185).
- **A mistyped model kind, recipe or archetype, and a mistyped lesson topic, name the nearest match**: `model build chiar` answers `unknown model kind "chiar"; did you mean chair?` and points at the full list (`model kinds`), the same way `godotwright api` already does. A name with nothing close keeps the whole list, and the exit code stays 1. Thanks to @tnalbant! (#217, #222)
- **Review value returns from `-> void` functions** (`api/void-return-value`, error): Godot cannot load a script that returns a value from a void function. Thanks to @dannyward630! (#188, #201)
- Docs: Spanish translation of the README quick start (`docs/translations/README.es.md`). Thanks to @mafujahmedridoy22-commits! (#200, #207)
- `migrate` rewrites `call_func()` and `call_funcv()` to `call()` and `callv()`, and `sort_custom(object, "name")` to the Godot 4 `sort_custom(object.name)`, so a script that calls them no longer keeps Godot 3 code next to the rewritten `funcref()`. A dynamic method name is reported as a TO DO. Thanks to @bfs2021! (#194, #228)
- **A mistyped `--rule` or `--file` is named instead of "Nothing to fix"**: `fix --rule api/infer-varaint` answers `unknown rule "api/infer-varaint"; did you mean api/infer-variant?`, a rule without a mechanical fix says so, and `fix --file` / `migrate --file` with a file that is not in the project answer `res://mian.gd does not exist in the project`. All exit with code 1 and write nothing, also with `--write`, and the MCP tools `godot_fix` and `godot_migrate` give the same errors. Thanks to @tnalbant! (#214, #231)
- **Human-readable CLI output uses the singular for one item**: it says "1 script", "1 scene" and "1 error" instead of "1 scripts", including in the doctor output; JSON, SARIF and JUnit output are unchanged. Thanks to @Golden007-prog! (#215, #235)
- **Example to try `migrate` on:** `examples/godot3-platformer/` is a tiny Godot 3 project (five scripts, no scenes, no assets) with a README that walks through `review` -> `migrate` -> `review` with real output and the lines left for a hand fix; `test/examples.test.ts` migrates every example script and checks it against the expected Godot 4 text, so the README stays true. Thanks to @mafujahmedridoy22-commits! (#199, #223)

## 0.8.0 (lean mode, and three checks for the whole change)

- **Lean mode (`godotwright mcp --lean`, `GODOTWRIGHT_LEAN=1`): two tools instead of 43.** Every tool definition is
  sent to the model on every turn; the full list is about 88,000 characters (about 22,000 tokens), and some clients
  stop at 40 tools. With `--lean` the server offers `godot`, which runs any tool by name
  (`{"tool": "review", "args": {...}}`) and carries a one-line catalogue of every enabled tool, and `godot_help`,
  which gives a tool's parameters, finds a tool by words or lists them all. The tool list becomes about 3,500
  characters (96% less). The tools, results, tool sets and read-only refusals are the same; a call with a wrong,
  missing or unknown argument is answered with the tool's parameters. Dreaming counts calls through `godot` like
  direct ones. Also a setting of the Claude Code plugin.
- **`godot_diff` (and `godotwright diff`): a diff by meaning, and what it breaks.** A text diff of a `.tscn` is mostly
  noise (ids renumbered, sections moved). This compares what the files mean, against git (default `HEAD`; `--ref` and
  `--to` for other commits, `--against` for two files without git): scene nodes added, removed, moved or renamed, each
  changed property with resource ids resolved to paths and a changed sub-resource opened up (`shape.radius: 12 -> 16`),
  groups, children reordered, connections and what the file loads; script functions, signals, variables, constants and
  enums, and the functions whose code changed; settings, input actions and autoloads; shader uniforms. A file whose
  text changed but not its meaning is one line. For everything removed it says what still uses it, marked `!`: a scene
  connection to a function that is gone, an `@export` value still saved in a scene (Godot drops it without an error),
  a material that sets a removed uniform, an input action or autoload code still asks for, callers of a function whose
  argument count changed, files that name a deleted file. Exit code 1 when something is marked.
- **`godot_impact` (and `godotwright impact`): what a change reaches, and what to run.** From the changed files
  (default: what differs from git `HEAD`, new and deleted files included) backwards through the project's file graph
  to every scene that loads them, nearest first with the chain in between; whether the change is global (an autoload
  or what an autoload loads, `project.godot`, a `class_name` many scripts use); the test files and saved scenarios
  that cover it; then the numbered checks for exactly this change.
- **`godot_collisions` (and `godotwright collisions`): physics layers and masks.** Every body, area, ray and TileSet
  physics layer of the project with its layers and mask as numbers, names and bit value (instances and inherited
  scenes resolved), the layers in use per physics world with how many nodes are on them and scan them, and what can
  never work: a mask that scans a layer nothing is on, an area or ray with mask 0, an Area with monitoring off whose
  `body_entered` is connected, a body or area without a collision shape, a CollisionShape without a shape.
  `--between Player Enemy` says for each pair who detects whom, why, and the exact mask value that fixes it (it knows
  `collision_mask = 3` is layers 1 and 2, not layer 3); `--value` and `--layers` convert between bit values and layer
  numbers. 43 MCP tools.
- **Review: `api/connect-called-handler`** (error): catches a call to a local no-value handler passed to `Signal.connect()`; pass the function itself so the signal can call it later. Thanks to @dannyward630! (#192, #202)

## 0.7.0 (an asset library of a thousand models, dreaming, and seven specialist agents)

- **Asset library tested in Godot, and made to look real.** All 1000 assets import, load and instantiate in Godot 4.7
  with normals, materials, UVs and tangents where needed and their feet on the ground (a new integration test,
  `test/integration/library-godot.test.ts`: one asset per family in CI, `LIBRARY_GODOT=all` for every one). Rendered in
  Godot under calibrated light, the assets got a second pass: real-world colours, painted, plastic, fabric, leather,
  brushed and rusted finishes, and fixed silhouettes.
- **`model lint`: `model/albedo`** (info): a base colour real surfaces do not have, a non-metal brighter than snow or
  darker than charcoal, or a dark "metal" that renders as a black mirror; a textured material is judged by the mean of
  its colour map.
- **Ellipsoids with fractures (`"cuts": 0-24`)**: seeded planes slice caps off a (lumpy) ellipsoid, so rocks and broken
  stone get flat faces with sharp edges while the rest stays smooth.
- **Brick and stone textures keep their colour:** the mortar now follows the colour of the wall, a little lighter, instead
  of a fixed light grey that made dark brick and stone look up to 1.8 times as light as their colour.
- **Better bark, and granite.** The `bark` texture is now tall plates separated by dark fissures (it looked like a giraffe
  coat), and the new `granite` texture is a grey ground with dense light and dark mineral flecks.
- **Seven new texture patterns for finishes:** `grain` (solid timber without plank joints), `fabric` (woven), `leather` (grain), `painted` (orange peel), `plastic`
  (moulded), `brushed` (metal streaks) and `rust`, for any material in a spec (`"texture": "fabric"`).

- **Asset library: a thousand base recipes (`godotwright model library`, MCP `godot_model_library`).** Over a thousand
  ready-made model specs in seven categories (furniture, street, storage, nature, buildings, vehicles, props), made by
  families of variants that differ in style, part layout and finish. Every asset has parameters, builds a clean `.glb`
  and passes the model lint and its archetype check at its defaults and at the ends of its ranges (tested). Search in
  English or Dutch, build by id (`model build furniture/dining-chair-oak-ladder`), or print the spec (`--spec`) as the
  start of your own model. `model brief` names the library assets of a thing; the catalogue is in `LIBRARY.md`
  (`npm run build:library`). New archetypes for the library: stool, chest of drawers, lamp, planter, pallet, gas
  cylinder, storage rack, cable reel, chest, jerrycan, traffic cone, market stall, terminal, rock, bollard, bike rack,
  road barrier, storage tank, tree stump, mushroom, cart, shed and gazebo. 40 MCP tools.

- **Dreaming: learn from past sessions (`godotwright dream`, MCP `godot_dream`).** Between sessions Godotwright looks
  back at the local learning file, the project's write journal and, only with `--transcripts`, the project's Claude
  Code and Codex session transcripts, and proposes, each with its evidence and a reason: draft lessons for Godot errors
  that keep coming back with no rule or lesson, "use X, not Y" project hints for API names the agent keeps guessing,
  lessons to retire, rewrite or merge, lessons about writes that were undone again and again, rules this project keeps
  marking as false alarms (a suggestion only), and verdicts that contradict each other. Deterministic: no model, no
  network, nothing leaves the machine, and only anonymous facts are kept from transcripts. `--apply <numbers|ids|all>`
  keeps lessons through the scrubber, and hints, a dated report and a short "Godotwright lessons for agents" note only
  on this machine (the project's untracked `.godot/godotwright/dreams/`, or Godotwright's state folder when git tracks
  `.godot/`), never in a file of the repository, all through the journal, so `godotwright undo` takes it back (lessons
  in the learning file included). The session-start hook shows that note to the agent and says when a dream is due
  (24 hours and 5 sessions by default; `godotwright.json` `"dream": {"auto": "suggest" | "apply" | "off", "minHours",
  "minSessions"}`); `"apply"` acts only after a one-time `godotwright dream --auto-apply yes` on that machine. Nothing
  from dreaming goes into the opt-in report. The Claude Code
  plugin adds the `godot-dreamer` subagent and the `/godotwright:dream` skill. 39 MCP tools.
- **Seven specialist subagents in the Claude Code plugin:** next to the reviewer and the debugger, now a migrator, a
  model builder, a performance tuner, a shader specialist and a test engineer, each with its own tools and checks.
- **332 lessons from real Godot 4 projects** ship in `data/lessons.json` (282 in 0.6.0), with new ones on rendering
  under clouds and fog, moving decks and decals, vehicle physics, streaming worlds and runtime glTF vertex colours.
- **A refreshed project site** and visual identity, a page for the asset library, and links to the sister tools in
  the README (#173).
- **`godotwright undo` keeps a short log of undone writes** (tool and file kinds only) for the dream, and puts back
  lessons a journalled write changed in the learning file.

- **`godotwright migrate`: Godot 3 network keywords become `@rpc`.** `remote`, `remotesync`, `puppet`, `puppetsync`,
  `sync` and `slave` on `func` and `var` are rewritten to the matching `@rpc(...)` annotation; `master` and
  `mastersync` keep a TODO with the Godot 4 way (#127).
- **`godotwright migrate`: `setget` becomes Godot 4 property syntax** (`var hp = 10: set = set_hp, get = get_hp`), with
  types, comments and `@export` kept, and a note that setters now also run inside the script (#129).
- **Install page: opencode**, with opencode's own `mcp` config format (#130).
- **Recipe `traffic-light`:** a three-aspect signal with separately named red, amber and green lenses (#136).
- **Archetypes for indoor and street furniture:** bed, sofa, bookcase, cupboard, bench, waste bin, mailbox, fire
  hydrant and bus stop, with English and Dutch aliases. The Dutch `bank` matches both sofa and bench on purpose (#137).
- **Review: no `performance/print-per-frame` for debug-only prints.** A `print()` under `if OS.is_debug_build():`,
  `if debug:` or another `if` that tests a debug flag is no longer reported (#148).
- **`godotwright migrate`: moved members keep their call arguments.** `OS.get_datetime(true)` becomes
  `Time.get_datetime_dict_from_system(true)` instead of `...()(true)`. A property such as `OS.window_fullscreen`,
  whose Godot 4 form needs an argument, is left for a TODO instead of becoming code that does not parse (#153).
- **`godotwright migrate`: JSON, `ColorN` and `polar2cartesian`.** `to_json(v)` becomes `JSON.stringify(v, "", false)`,
  `parse_json(s)` becomes `JSON.parse_string(s)`, `ColorN(...)` becomes `Color(...)` and `polar2cartesian(r, a)` becomes
  `Vector2.from_angle(a) * r`; `cartesian2polar` gets a TODO (#157).
- **`godotwright migrate`: more export hints.** `FILE, GLOBAL` and `DIR, GLOBAL` become `@export_global_file` and
  `@export_global_dir`, String enums become `@export_enum`, and a one-number range becomes `@export_range(0, n)` (#154).
- **Docs and the `godot_migrate` description** now say that `setget` and network keywords are rewritten (#156).
- **`review --sarif`: paths relative to the repository root.** With the project in a subfolder
  (`godotwright review game --sarif`), findings now point at `game/player.gd`, so code scanning can place them (#164).
- **Archetypes for parks and playgrounds:** fountain, statue, swing and slide, with English and Dutch aliases; the swing
  seat hinges from the crossbeam (#165).
- **`godotwright migrate`: `update()` becomes `queue_redraw()`** in scripts that extend a CanvasItem; a script with a
  path base gets a TODO instead (#166).
- **Review: `api/export-without-type`.** `@export var speed` with no type and no default value, which Godot 4 does not
  load, is now an error with the fix (#169).
- **`godotwright migrate`: Godot 3 `JSON.print()` and `JSON.parse(s).result`.** `JSON.print(x[, indent[, sort]])` becomes
  `JSON.stringify(...)` with Godot 3's `sort_keys = false` default kept, and `JSON.parse(s).result` becomes
  `JSON.parse_string(s)`; a `JSON.parse(s)` without `.result` gets a TODO (#161, #167).
- **`godotwright migrate`: no more `DirAccess.new()`.** `Directory.new()` is no longer renamed to the abstract
  `DirAccess.new()`; `File.new()` and `Directory.new()` get a TODO naming `FileAccess.open(path, mode)` and
  `DirAccess.open(path)`, and review suggests the same (#158, #168).
- **Review: `api/node-only-member`.** `@onready` or a node export (`@export var target: Node3D`) in a class that does not
  inherit Node, such as a Resource, is now an error with the fix (#140, #170).
- **Review: `api/redefines-native-member`.** A variable, constant or signal that the native base class already has
  (Godot 4: `Member "..." redefined`) is now an error with the fix (#138, #171).
- **GitHub workflow annotations.** `godotwright review --github` and `godotwright ci --annotations <file>` show findings
  and Godot diagnostics on the changed lines of a pull request, without code scanning; the GitHub Action has an
  `annotations` input, on by default (#151, #155).

### Thanks

- @ANO3457 for #127, #129, #130, #136, #137, #156, #157, #165, #166, #167, #168, #169, #170 and #171.
- @Aaqibhafeezkhan for GitHub workflow annotations in review, CI and the Action (#155).
- @bfs2021 for the debug-guarded print fix (#148), the moved-member arguments in migrate (#153), the export hints (#154) and the SARIF
  repository paths (#164).
- In 0.6.0: @Vamsi-2581 for the duplicate `funcref` fix (#83) and @bfs2021 for the Packed-type hint on Godot 3 Pool
  arrays (#91).

## 0.6.0 (shader review, the real build, scene integrity, regression proof, upgrades, and a smaller tool list)

From a survey of about forty Godot AI tools and their issue trackers (November 2026): what users keep asking for,
built headless and checked against Godot 4.7.2.

- **`godot_shader` (and `godotwright shader`).** A static review of every `.gdshader`, `.gdshaderinc` and Shader stored
  in a scene, against Godot 4.7's own shader tables (bundled from the 4.7.2 source): Godot 3 names, `SCREEN_TEXTURE` and
  friends, built-ins in the wrong shader type or function, read-only built-ins written, unknown render modes, missing
  includes, colour uniforms without `source_color`, and performance hints. Then a headless compile by real Godot (no
  GPU, no display): 0.5.0 said headless Godot never compiles shaders, but `Shader.get_rid()` runs Godot's full shader
  compiler on the dummy renderer, and on spatial, canvas_item, particles, sky and fog shaders, includes and shaders
  stored in scenes it finds every language error at the same line as drawing them does, in a fraction of the time.
  `gpu: true` (`--gpu`) adds 0.5.0's GPU pass for what only the driver rejects (a uniform block that is too big, a
  sampler array indexed by a variable); `godotwright shaders`, `check --shaders` and `godot_check` `shaders: true` are
  that pass and work as before. `godot_check` now compiles every `.gdshader` headless on every run, and an error both
  passes find is reported once. `godot_migrate` and `godot_fix` rename the Godot 3 names and add the texture uniforms.
- **`godot_export_run` (and `godotwright export run|patch|pck|smoke`).** A real headless export (`--export-pack` needs
  no templates), a PCK reader in TypeScript (formats 2 to 4, packs inside executables, encrypted directories detected),
  every file the game loads checked against the pack with the chain that loads it, editor-only and test code shipped
  flagged, a smoke run of the exported game with runtime errors and call chains, and patch packs that list exactly what
  they carry. `godotwright ci --export-preset` adds it to the receipt.
- **Scene and resource integrity.** New review rules for duplicate, invalid and unknown uids, uids that name another
  file than their path, missing or duplicate resource ids, section order, unused resources, and edits inside an
  instanced scene that Godot drops on the next editor save. `godot_fix` repairs uids across files (Godot's own uid
  format and cache), and `godot_scene_edit` refuses an edit Godot would drop unless you make the instance editable.
- **`godot_scenario`.** Keep a passing `godot_play` run as a regression test (it runs once more first), list and run
  them; `until` and signal claims in scenarios; `--junit` on `ci`, `test` and `scenario`, and in the GitHub Action.
- **More from screenshot baselines.** 0.5.0's `baseline` ("auto" or a .png path), `threshold`, `tolerance` and
  `update_baseline` work as before; a compare now also lists up to five areas of change and how far one moved, where in
  the picture they are and a brightness shift, and warns about blank pictures (black, transparent, one colour).
  `baseline` may also be a name (`hud`): `.godotwright/baselines/hud.png` with its scene, size, views, frames and
  limits in `hud.json`, so later calls need only the name (`baseline_dir`, `--baseline-dir` for another folder).
  Scenarios take screenshots on chosen frames and compare them; `godotwright ci` has a visual step for every named
  baseline and scenario screenshot, and the Action uploads the diffs. One PNG reader and writer (16-bit, palette and
  transparency) and one compare for all of them; diffs stay red.
- **`godot_leaks` (and `godotwright leaks`).** Load, run and free a scene in cycles and report what grows per cycle:
  orphan nodes by class, script and scene with the code that makes them, nodes in the tree, resources; an error over a
  budget. `check` names the leaked classes at exit.
- **Upgrades between Godot 4 releases.** The 4.6 removals and the 4.7 behaviour changes as review rules and fixes
  (packed-array element writes, image units, defaults that changed), `from`/`target` on the review, and
  `compare_godot` on `godot_check`: the same check with a second Godot binary, only what differs.
- **`godot_resource_edit` (and `godotwright resource`).** Edit `.tres` resources (properties, sub_resources, uids kept)
  and import settings (audio loop, texture compression, glTF per-animation and per-mesh options, importer switch),
  checked against the importer's real option names, then reimported headless and verified.
- **A smaller tool list.** `--tools` / `GODOTWRIGHT_TOOLS` with the sets core, edit, run, game, export and model
  (`core` is 13 tools and about a third of the tool list), and `--read-only`. The instructions name only enabled tools.
- **Structured results.** `godot_review`, `godot_check`, `godot_doctor` and `godot_test` return `structuredContent`
  with an output schema next to the same text.
- **Progress and cancel.** Long Godot runs send progress (phase, import percentage, files loaded, frames played) and
  stop Godot and everything it started (xvfb-run and Xvfb included) when the call is cancelled, as a timeout does.
- **Protected paths.** `"protect"` in `godotwright.json`: no Godotwright write may touch those folders, and the Claude
  Code plugin's new `PreToolUse` hook denies Claude's own edits there. Plugin settings for the project, Godot binary,
  protected paths, tool sets and read-only.
- **Linear text readers.** Finding resource references in scenes, reading Godot's RID type names at exit, the
  packed-write fix and the shader paths now use scanners or regular expressions that cannot backtrack: a long or
  broken file stays fast (found by CodeQL).
- 38 MCP tools (with 0.5.0's `godot_code`).

## 0.5.0 (Godot's own code intelligence, real shader compilation, visual tests)

- **`godot_code` (and `godotwright code`): Godot's own view of a script.** Diagnostics, hover, definition and
  completion from Godot 4.7's GDScript language server, which runs headless as an editor and stays warm for 10
  minutes per project. It reports warnings at the project's own levels, the inferred type of a variable, where a name
  is defined and what can follow a dot, also for unsaved code. It restarts by itself when a class_name, project.godot
  or a file that needs an import changes, waits for calls queued on a server it replaces, and keeps Godot's debug
  adapter off port 6006 so it does not block an editor you open.
- **Real shader compilation: `godotwright shaders`, `check --shaders`, `godot_check` `shaders: true`.** Headless Godot
  never compiles shaders, so this draws every spatial, canvas_item, particles and sky shader on the Compatibility
  renderer (xvfb-run on Linux without a display) and parses fog shaders; errors come back at the line in the
  .gdshader, .gdshaderinc or the .tres/.tscn that embeds it, every includer of a broken include is named, and Godot 3
  built-ins, hints and render modes get their Godot 4 form. After a timeout, shaders that were never drawn are
  reported as not compiled, and nothing is left running.
- **Visual tests: screenshot baselines and diffs.** `godot_screenshot` takes `baseline` ("auto" or a .png path),
  `threshold` and `update_baseline`; `godotwright screenshot` takes `--baseline [file]`, `--threshold`, `--tolerance`
  and `--update-baseline`. The first picture becomes the baseline in `.godotwright/baselines/` (Godot does not import
  it, so it can be committed); later ones are compared pixel by pixel: unchanged is one line of text (no image
  tokens), a change gives the percent, the box of the largest change, the mean shift and a diff picture with changed
  pixels in red, as an error result (exit code 1 in the CLI). A change below the threshold is still named.
- **Deterministic screenshots:** Godot renders with `--fixed-fps 60` and fixed seeds for random numbers and particles,
  so repeated renders of the official demos are pixel identical. The render script compiles even when a project turns
  GDScript warnings into errors.
- **Godot runs that time out stop everything they started**, also under xvfb-run (Xvfb and its temp folder included).

## 0.4.0 (a game that stays up, a doctor, undo, and what the build and the project really hold)

- **`godot_doctor` (and `godotwright doctor`): what is wrong, in which order to fix it, and why.** One call runs the
  review and, when Godot is installed, loads every script and scene with Godot; it groups the findings by cause
  (twenty findings from one missing file are one problem), puts the most urgent first, and gives each its place, the
  lesson that explains it, the fix, and whether `godot_fix` or `godot_migrate` can do it. `symptom` adds the lessons
  for what you see going wrong. It ends with numbered next steps.
- **`godot_fix` (and `godotwright fix`): mechanical fixes for review findings**, each labelled `safe` (only removes the
  problem) or `check` (read it): a freed check put first, `get_meta()` with `has_meta()`, a lone ternary as if/else,
  text encoded twice decoded, `emit_signal()` as `signal.emit()`, a MultiMesh format moved before `instance_count`,
  `Timer.start()` moved after `add_child()`, `weakref()` typed `WeakRef`, Variant inference typed, and (check) an
  `await` added to a coroutine call. It shows the changes first, writes with `write`, and reviews the changed files
  again so the result says what is left.
- **Runtime errors come with their GDScript call chain.** `godot_check`, `godot_play`, `godot_test` and screenshots
  keep the backtrace Godot prints with a runtime error and show the callers under it; an error that repeats every
  frame is one line with its count (`(x120)`).
- **A game session that stays up: `godot_session` and `godot_game`** (and `godotwright session` / `godotwright game`).
  The scene loads once, headless and paused at frame 0, and keeps running between calls: look at the live tree, read
  and set values, call methods, evaluate Godot Expressions, record signals, and step frames with the same frame-exact
  input as `godot_play`, stopping early when a condition holds. Every answer lists the errors the game printed since
  the last call, with their call chain. Time only moves on a step, so it stays deterministic; a world that takes a
  minute to load loads once. No editor and no add-on: a temporary script in `.godot/godotwright/` on a loopback port
  with a token; the game quits by itself after 15 idle minutes. The window gets the size the project sets (headless it
  would be 64x64), so Controls lay out as players see them. Three questions agents get wrong without a picture:
  - `layout`: every 3D object's global position, size and lowest point, and whether it rests on, floats above or is
    buried in what is below it, plus scale mistakes (a mesh at 100x);
  - `ray`: what a physics ray hits, where, with which normal (3D or 2D);
  - `ui`: the visible controls at one or more window sizes, with clipped labels, panels off-screen, overlapping buttons
    and tiny targets.

  And `reload` loads the scripts you edited into the running game: every node keeps its values and runs the new code
  from the next step, new variables get their starting values, a script that extends a changed one is compiled again
  after it, and a script that does not compile is left as it was (the old code keeps running, the error names the
  line). Try a fix in seconds on a world that took a minute to load.
- **`godot_deps` (and `godotwright deps`): the project as a graph of files.** From where the game starts (main
  scene, autoloads, every `res://` path in `project.godot`, export include filters, the shipped file list in
  `godotwright.json`, add-ons, tests, editor scripts) through `ext_resource`, `preload`, `load`, `class_name`, folders
  and file names the code builds paths from, `.gltf` buffers, textures next to models, CSV translations and import
  settings. `unused` lists what nothing reaches, biggest first (whole folders as one line); `why` gives the chain from
  the game to a file before you delete it; `of` says what a scene loads with it and what it can load later; `cycles`
  finds scenes that load each other through `ext_resource`, which Godot 4.7 cannot load and reports as
  "referenced non-existent resource" for a file that is there. Checked on 139 Godot demo projects: none of the 163
  files it calls unused there is loaded by anything the game runs (screenshots, source `.blend` files, editor-only
  scenes, leftovers).
- **`godot_undo` (and `godotwright undo`): every write can be taken back.** Scene and project edits, renames (with
  their file moves), migrations, fixes and model builds keep the files as they were in `.godot/godotwright/journal/`
  (the last 40 writes), and say so in their result. Undo puts back the newest writes first; a file changed after the
  write stops the undo there, so later edits by hand are never lost silently (`force` to undo anyway).
- **`godot_export` (and `godotwright export`): "works in the editor, broken in the build", found before anyone exports.**
  It compares the export presets with what the scripts and scenes load: files that `exclude_filter` leaves out
  although they are preloaded (Godot leaves them out even when something needs them), plain data files that Godot
  exports only when `include_filter` names them, and paths built at run time under an excluded folder; plus whether
  export templates are installed. Checked against what a real Godot 4.7.2 export puts in the pack: JSON and imported
  CSV go in by themselves; text, binary, GeoJSON, cfg, XML and YAML do not.
- **`godot_perf` (and `godotwright perf`): measure a scene the way a player feels it.** Headless frame-time p50, p95,
  p99 and max against a budget, the physics step apart from the rest, the slowest frames with what changed on them
  (thousands of nodes made in one frame, a heavy physics step, script work), node and orphan counts, the change since
  the last run of the same scene, and the lessons that fit the numbers. An error result when p95 is over budget or more
  than 10% worse than last time.
- **`godot_play` answers "did it happen, and when" in one call:** `until` stops at the first frame a condition holds,
  `signals` records when signals fire with their arguments, `summary` gives one line per watched value (start, end,
  min, max, first change) instead of a table, and `expect` checks claims and makes the run fail when one does not hold.
- **New review rule `structure/connection-arguments` (error):** a signal connection saved in a scene whose method
  cannot take what the signal passes (counting `binds`, `unbinds` and the source object flag). Godot fails on every
  emit with "Method expected 1 argument(s), but called with 0"; the review now says so before the game runs. Quiet on
  the 139 official demos and every project of a large open world.
- **Reviews are 3.5 times faster on large projects, and the edit hook about 20 times faster.** On a game with 800
  scripts a full review took 12.6 s and now takes 3.6 s; the findings are byte for byte the same on 163 projects (the
  139 official demos and every project of a large open world).
  - Godot API lookups are indexed and kept per class instead of scanned each time.
  - Finding scripts that nothing refers to reads the code once instead of once per script.
  - Each check looks up the classes of one script through an index instead of walking all scripts.
  - A long-running MCP server parses only the files that changed since the last call.
  - New review option `focus`: the whole project is read so types resolve, but only the named files are checked. The
    edit and stop hooks use it: 0.6-1.4 s on that game instead of 12.6 s.
- **Fewer false alarms from the new rules**, found by running them over every overlay of the project the lessons came
  from:
  - `quality/standalone-ternary` reads the statement after a match pattern or an `if x:` on the same line, so
    `"key": return a if c else b` is no longer reported (a match branch that only calls `a() if c else b()` still is).
  - `quality/time-modulo-window` only looks at the conditions of `if`, `elif` and `while`, and leaves `% 2` alone: a
    blink value that is true half the time is meant to be.
  - `api/multimesh-format-after-count` knows that a MultiMesh made anew (once per pass of a loop) starts at
    `instance_count` 0.
  - `api/viewport-world-borrowed` is an info: the borrowed world works while the node is in the root viewport.

## 0.3.0 (agents in the loop, lessons from a large open world, prettier models)

- **Godotwright in the agent's loop: hooks.** New command `godotwright hook <event>` reads a Claude Code hook's JSON on
  stdin and prints hook JSON; it prints nothing when it has nothing to add, never fails the agent, and
  `GODOTWRIGHT_HOOKS=0` turns it off.
  - `post-edit`: after an edit of a `.gd`, `.tscn`, `.tres`, `.gdshader` or `project.godot` file, that file is reviewed;
    its errors go back to the agent at once (with the lessons behind them), warnings as a note, and "the errors are
    fixed" once they are.
  - `post-bash`: when a command's output holds Godot errors (`SCRIPT ERROR`, `Parse Error`, ...), the lessons that
    explain them are added.
  - `stop`: before the agent stops, review errors still open in Godot files changed in this session are named once.
  - `session-start`: a session in a Godot project starts with its name, Godot version, renderer, scripts, scenes,
    main scene, autoloads, and whether Godot is installed for the tools that run it.
- **Claude Code plugin, much better for agents.**
  - The four hooks above, wired through `hooks/run.mjs`, which starts the same godotwright version as the plugin's MCP
    server and stays silent when that version is too old to know them.
  - Six new skills Claude uses on its own: `debug` (from a Godot error or wrong behaviour to cause, fix and proof),
    `perf` (stutter, load times, fps, memory, measured before and after), `vehicles` (aircraft, ships, trains, moving
    platforms and decks), `world` (terrain, streaming, levels of detail, networks), `model` (3D models) and `patch`
    (changes to a shipped game with preflight, receipts and rollback).
  - Two subagents: `godot-reviewer` (a verified review of a change, with Godot when installed) and `godot-debugger`
    (the root cause of an error or wrong behaviour, proven with a headless run).
  - A test checks that every skill and agent names only MCP tools the server has.
- **195 new lessons from a large open-world project** (272 in all): physics on moving decks and platforms, physics
  interpolation of assemblies, cockpits and head-up displays, SubViewport screens, streaming and visibility ranges,
  terrain, water and tunnels, frame-time measurement (Performance monitors, probe nodes, percentiles and noise), worker
  threads and loading, runtime resource packs and their UIDs, procedural models and their checks, audio, UI and input,
  headless tests and test budgets, and patches to a shipped game. Every one passes the scrubber; lessons are linked to
  the rules and archetypes they are about.
- **New review rules from those lessons.** None reports an error on the official demo projects.
  - `api/coroutine-without-await` (error): the result of a function that awaits used without `await`; Godot stops
    with "is a coroutine, so it must be called with "await"".
  - `api/timer-start-outside-tree` (warning): `Timer.new()` started before `add_child()`; it never fires.
  - `api/multimesh-format-after-count` (warning): `use_custom_data`, `use_colors` or `transform_format` set after
    `instance_count`; the change is ignored.
  - `api/viewport-world-borrowed` (warning): `world_3d = node.get_viewport().world_3d`, which is null when that
    viewport shows its parent's world; use `find_world_3d()`.
  - `api/debug-only-monitor` (info): orphan-node and static-memory monitors read without `OS.is_debug_build()`; they
    are 0 in a release export.
  - `performance/subviewport-always` (info): a SubViewport set to `UPDATE_ALWAYS` and never switched back.
  - `quality/time-modulo-window` (warning): `int(t * k) % n == 0` as a periodic trigger in `_process`; it stays true
    for a whole window of frames.
  - `quality/standalone-ternary` (warning): a ternary on its own line.
  - `quality/find-children-unowned` (warning): `find_children()` for a type the script itself creates and adds;
    those nodes have no owner and are skipped unless `owned` is false.
  - `quality/worker-task-not-waited` (warning): `WorkerThreadPool` tasks that the script never waits for.
- **Fewer false alarms on real code.** The review ran over every script of that project and every overlay laid over
  it.
  - A broken `preload()` constant used as a type is reported once (the broken path), not again at every use.
  - A script that extends a base that does not resolve no longer gets errors for names that may come from that base.
  - `extends` of a script that only the shipped game holds (listed as `.gd.remap` in `baseFiles`) is not an error.
  - Statements joined with `;` are read one by one, so `var a := f(); var b := g()` declares both locals.
  - A constant that aliases an inner class of another script (`const B = Kit.Box`) works as a type.
- **21 new archetypes** for `model identify`, with English and Dutch names, parts, sizes with their source, and
  pitfalls: tiltrotor, tandem-rotor helicopter, fixed-wing drone, bomber, cruise ship, warship, superyacht, ro-ro ferry,
  aircraft carrier, submarine, helideck, offshore platform, underground station, bascule bridge, overhead power line,
  tunnel, runway, navigation buoy, high-speed train, rack railway car and fire engine. Names such as "fregat",
  "veerboot" and "chinook" now find the specific kind.

- **Every ready-made model rebuilt, better and prettier.** All 53 recipes got truer proportions, far more detail where
  the eye looks, real materials and textures (wood grain along each board, brick, slate, stone, gravel), bevelled edges
  and see-through glass with interiors behind it. Every recipe keeps its parameters, the parts its archetype needs and
  their pivots, and stays 100/100 in `model lint` at every parameter extreme. Most now have 3,000 to 19,000 triangles
  (from a few hundred), for example:
  - **Vehicles:** a car with doors, hood and trunk on hinges, an interior and alloy wheels; a cab-over truck; a city bus
    with seats behind its windows; a tractor with lugged tyres; a motorcycle, a bicycle with laced spokes, a tank with
    track belts and a two-cab railcar with bogies.
  - **Aircraft and space:** a helicopter with a glass cockpit and seats, an airliner with turbofans and winglets, a light
    aircraft, a fighter with a bubble canopy, a drone, a rocket, a satellite, a spaceship and a jet engine on its stand.
  - **Boats and machines:** a container ship, a centre-console boat, a sailboat with a cabin and rigging, a clinker
    rowing boat, an inline piston engine whose pistons, crankshaft and flywheel still move, and a wind turbine.
  - **Buildings:** a barn, a glass office tower, a stone church with a spire, a brick windmill with a stage, an apartment
    block, a castle with a moat and drawbridge, and a grandstand.
  - **Roads and props:** a bridge with girders and piers, a road with kerbs, gutters and pavements (new parameter
    `sidewalk`, so the default road is now 11 m wide), railway track with real rail profiles, a street lamp, fences,
    a power pylon, a crash barrier, a race kerb, a crate, a drum, a chair, a table, a campfire and a shipping container.
  - **Plants and creatures:** trees with branching limbs and lumpy crowns, a conifer, a palm, a bush, grass, a flower, a
    humanoid with a face, hands and clothes, a horse and a dragon with wings and claws.
- **Fresh renders of every model in the gallery** (`docs/models.html`, the overview in the README and on the site): all
  59 kinds and the terrain variants. Terrain tiles are pictured from a little higher, so the camera does not look under
  the open border of a tile. `scripts/render-gallery.mjs` takes `--out`, `--view` (front, back, side, top) and `--set`
  for previews.
- Tests get 15 s each instead of 5 s: one build and lint of the detailed models takes up to about 3 s.
- **Lessons from real projects, and Godotwright learns new ones.** `data/lessons.json` holds 77 lessons from large
  Godot 4 projects (helicopters and ships on moving decks, open worlds tens of kilometres wide, runtime-loaded models,
  shaders, headless tests): symptom, cause in Godot terms, fix, how to test, and the rule that checks it. They are
  anonymous: no code, names or paths, and a test runs every lesson through the scrubber that local lessons go through.
  - New MCP tool `godot_lessons` (and `godotwright lessons`): find lessons by words, by a Godot message, by a rule or
    a topic; `gaps: true` (and `godotwright learn gaps`) lists the Godot errors seen here that no rule predicted and no
    lesson explains yet, most frequent first: what to teach Godotwright next.
  - New MCP tool `godot_lesson_add` (and `godotwright lessons add`): keep a lesson learned in this project, with the
    Godot message it explains. Names of the project (its title, classes, nodes, files, groups, actions), paths, links,
    e-mail addresses, dates, codes, keys and source code are replaced first; a lesson that is mostly names is refused.
    Local lessons never leave the machine; `godotwright lessons export` prints them as entries to propose.
  - `godot_check` (and `godotwright check`) prints the lesson under a Godot error it explains; `godot_review` names the
    lesson behind its findings; `godot_model_brief` lists lessons from real builds of that kind of thing.
  - `godot_feedback` takes a `lesson` id: lessons that helped rank higher, and one marked wrong more often than it
    helped (at least 3 times) is no longer offered unasked.
- **Rules learn from false alarms.** A rule whose findings were marked wrong 5 times on this machine, and wrong at least
  three times as often as right, is reported one level lower. Over all installs that share, the same happens after 30
  false alarms from at least 3 installs, unless this machine said the rule was right.
- **Sharing (opt-in) also counts which built-in lessons helped**: lesson ids with three counts, never the text of a
  lesson and never a local lesson. The collector checks the ids and aggregates them like rules (at least 3 installs).
- **New review rules from those lessons.** On the 139 official demo projects they report no errors; the three
  warnings there are real cases (JSON parsed straight into a typed Dictionary, a glTF loaded at runtime without
  mipmaps).
  - `api/infer-variant` now also catches `:=` from a Variant: a loop variable over a literal or untyped array, an
    untyped parameter, or an element of an untyped Array or Dictionary. Godot 4.7 stops with "Cannot infer the type";
    a real project hit it three times.
  - `api/duplicate-declaration` (error): the same function, variable, constant or signal twice in a class, as a merge
    or a patch leaves it.
  - `api/freed-check-order` (warning): `x is T and is_instance_valid(x)`; the type test on a freed object is the error.
  - `api/get-meta-null-default` (warning): `get_meta(name, null)` prints an error when the entry is missing.
  - `api/parse-into-typed` (warning): `JSON.parse_string()` or `str_to_var()` straight into a typed Array or
    Dictionary stops the function on a missing or broken input.
  - `api/image-load-res` (warning): `Image.load_from_file("res://...png")` fails in an exported game.
  - `performance/runtime-gltf-mipmaps` (warning): a glTF turned into a scene at runtime without
    `generate_mipmaps()`: textures shimmer and take several times the video memory.
  - `performance/small-light-cube-shadow` (info): a small omni light with a cube shadow costs six shadow passes.
  - `quality/mojibake` (warning): text encoded twice ("CafÃ©").
  - `quality/interpolation-reset-every-tick` (warning): `reset_physics_interpolation()` on every tick makes a node jitter.
  - `quality/platform-layers-not-restored` (warning): `platform_floor_layers = 0` that is never set back.
  - `api/override-signature` (error): an override with fewer parameters than the function it overrides (in a script
    it extends, or an engine virtual such as `_process`), or extra ones without a default. Godot stops with "The
    function signature doesn't match the parent"; a base class that gains a parameter does this to every override.
  - `performance/get-image-in-loop` (warning): `get_image()` inside a loop reads a texture back from the GPU on every
    pass. Screenshots and test runners (SceneTree and EditorScript scripts) are left alone.
  - `quality/tree-test-reads-too-early` (warning): a SceneTree test script that reads global transforms in
    `_initialize()` before the scene it added is inside the tree.
  - `quality/shader-reads-own-depth` (warning): a `.gdshader` that reads the depth texture while it writes depth in
    the alpha prepass, so depth-based foam or fog shows everywhere.
  - `api/duplicate-declaration` and `api/override-signature` are errors Godot itself reports, so `check` confirms or
    contradicts them like the other API rules, and learning downgrades them if Godot keeps contradicting them.
  - Checked on all 20 Godot projects of the large project the lessons came from and on the 139 official demos: these
    four report nothing there.
- **New model rules:** `model/opaque-glass` (a light-coloured glass, canopy or window material that light cannot pass;
  dark solid glass, as on a house without rooms, is left alone) and
  `model/renamed-on-import` (a node name with `. : @ / " %` or a `.001` suffix, which Godot changes).
- **Claude Code plugin:** a fourth skill, `/godotwright:learn`, teaches Godotwright what the session learned; the
  `godot` skill uses the lessons when the server has them.
- **Prettier, better 3D models.** Every ready-made kind was rebuilt with more detail, truer proportions and real
  materials, and the gallery was rendered again (`scripts/render-gallery.mjs`):
  - **Textures.** Brick, roof tiles, slate, wood, bark, leaves, grass, stone, concrete, asphalt, plaster, sand and water
    get a seamless colour map and normal map at their real size, made by Godotwright (no files, no network) and stored
    in the `.glb` as PNG, repeated per metre with `KHR_texture_transform`. A custom material can use any pattern in its
    own colour: `"texture": "wood"`.
  - **More presets:** `stone`, `glass_tinted`, `steel`, `chrome`, `aluminium`, `brass`, `plastic`, `plastic_white`,
    `canvas`, `light`, `light_red`, `light_amber` (lamps that glow), `grass`, `soil`, `sand`, `water`.
  - **New in the spec:** `bevel` on boxes and cylinders (rounded edges that catch the light), `lumps` and `seed` on
    ellipsoids (tree crowns, bushes, rocks), and the `tube` shape along a path (frames, rails, pipes, branches).
  - **Terrain** is coloured per vertex: grass in lusher and drier patches, sand at the water, bare earth and rock on
    steep slopes, snow on high mountains. Lakes, rivers and the sea get rippling water.
  - **House:** brick or rendered walls, windows with frames, glazing bars and sills, slate or tile roofs, gutters and
    downpipes, a panelled door with a knob.
  - Roof tiles and other patterns on a sloping face run along the slope.
  - `model build --no-textures` (MCP `textures: false`) keeps plain colours and small files.
  - Tangents follow glTF's normal-map convention (+Y towards the top of the image), so normal maps light the same
    in Godot and other viewers.
- `model lint` reports UVs outside 0..1 only on a texture that does not repeat.
- **Road furniture recipes:** `traffic-sign` (a round sign on a 76 mm pole, plate size and height as parameters),
  `guard-rail` (posts every 2 m, spacers and a corrugated beam, segments that tile) and `delineator` (a roadside post
  with a reflector), each with its archetype (`infrastructure.traffic-sign`, `infrastructure.guard-rail`,
  `infrastructure.delineator`) and English and Dutch names (verkeersbord, vangrail, reflectorpaal).
  A road guard rail (vangrail, geleiderail, w-beam) is `infrastructure.guard-rail`; a motorsport barrier (crash barrier,
  Armco, catch fence) stays `infrastructure.crash-barrier`.
- **[LESSONS-ROADS.md](LESSONS-ROADS.md):** lessons from building a road network with Godotwright: connectivity per pair
  of places, repairs that pass the final check, clearances over roads, water and electrified rail, terrain under the
  road, and MultiMesh for roadside objects.
- **New review rule `quality/json-parse-unchecked`:** warns when the result of `JSON.parse_string()` is used before it
  is checked, used directly (`JSON.parse_string(t)["n"]`), or stored in another typed variable. It is null when the
  text is not valid JSON, so a damaged data file stops the script with an error. A typed `Dictionary` or `Array`
  stays with `api/parse-into-typed`, so each line is reported once.
- **Canal locks and harbour basins** in `model identify` and the archetype library (English and Dutch names, parts,
  sizes with their source), and new pitfalls for rivers, canals and hand-built water surfaces: coarse heightmaps,
  several terrain grids, embankments and cuts, and triangle winding.
- `LESSONS.md`: lessons from building an inland waterway network.
- **Clearer MCP tool descriptions.** Each of the 22 tools now says when to use it and which tool to use instead,
  what its parameters change, what it returns, when it returns an error, and what it writes. The tool list costs
  about 2,500 more tokens.
- `godot_api_search` is marked read-only: it records nothing.
- `godot_feedback` returns an error when local learning is off, instead of saying the finding is hidden.

## 0.2.0 (install in one step everywhere, collision for terrain)

- **Install in one step everywhere.** A Claude Code plugin (`/plugin install godotwright --marketplace
  laaielichter/Godotwright`) with the MCP server and three skills: `/godotwright:review` reviews the project and
  fixes what it finds, `/godotwright:port` ports Godot 3 code to Godot 4, and a Godot workflow Claude follows on its
  own. A Claude Desktop bundle (`godotwright.mcpb`, attached to every release) with a setting for the project folder.
  A Gemini CLI extension (`gemini extensions install https://github.com/laaielichter/Godotwright`). One-click buttons
  for Cursor and VS Code and setups for Codex, Windsurf and Zed on the new
  [install page](https://laaielichter.github.io/Godotwright/install.html).
- `godotwright mcp` reads the default project from `GODOTWRIGHT_PROJECT` when `--project` is not given.
- **Collision for terrain tiles:** `model build terrain --collision heightmap` (and `collision: "heightmap"` in
  `godot_model_build`) writes `<name>.heightmap.tres`, a `HeightMapShape3D` of the tile's own grid, and inside a Godot
  project `<name>.tscn`: the tile with a `StaticBody3D`, ready to place. Faster than a trimesh and the same ground: tested
  in Godot 4.7.2 with GodotPhysics3D and Jolt, rays land within half a millimetre of the mesh. A scene you changed is kept.
- **A real demo** in the README and on the site: 35 seconds of real output, a Godot 3 script reviewed at 74/100,
  migrated, and at 100/100 after the one fix left by hand.
- `funcref()` is reported once (as Godot 3 syntax), not also as an unknown function.
- **Site and README:** the site lists all 22 MCP tools with a CLI example each; Lighthouse accessibility is 100 on every
  page (darker green and amber in the light theme for contrast); the Godot 3 to 4 page has share previews and structured
  data; the README starts with the quickstart and the one-line Claude Code install.
- **Security:** CodeQL scans the code and the workflows on every change and weekly; Dependabot proposes npm and
  GitHub Actions updates weekly; every action in the workflows and in the receipt action is pinned to a commit, and
  checkouts no longer keep git credentials. `SECURITY.md` says how releases are made and checked.

- **Review rule `api/physics-change-in-callback`** (warning): in a `body_entered`/`area_entered` (or exited) handler,
  adding a physics object with `add_child()`, or setting `monitoring`, `monitorable` or `disabled` directly, makes Godot
  print "Can't change this state while flushing queries" and the change is wrong; use `add_child.call_deferred()` and
  `set_deferred()`. Nodes without physics are left alone. Checked against Godot 4.7.2.
- **Review rule `api/bind-swaps-arguments`** (error): `tween_method(material.set_shader_parameter.bind("amount"), ...)`
  calls `set_shader_parameter(value, "amount")`, because `bind()` adds its arguments after the caller's. Also for `set`,
  `set_deferred`, `set_indexed`, `set_meta` and `set_instance_shader_parameter`.

Both rules were found by the benchmark's harder tasks: a small model made each mistake once, and the review did not see it.

- **Review rule `api/open-compressed-gzip`** (error): `FileAccess.open_compressed()` on a plain `.gz` file returns null,
  because it only reads Godot's own compressed format. The fix is `get_file_as_bytes(path).decompress_dynamic(-1,
  FileAccess.COMPRESSION_GZIP)`.
- **Review rule `quality/visibility-margin-hysteresis`** (warning): `visibility_range_*_margin` without
  `visibility_range_fade_mode` is hysteresis, so at a LOD boundary both levels can stay hidden (holes in terrain).
- **Three ready-made kinds:** `grandstand`, `crash-barrier` and `race-kerb`, with the archetypes `building.grandstand`,
  `infrastructure.crash-barrier` and `infrastructure.kerb` (56 kinds now). All three lint 100/100.
- **LESSONS.md:** ten lessons from rebuilding a real race circuit and its town from open elevation and topography data.

The two rules and three kinds come from that build, where each mistake happened once.

- **Review knows what older Godot 4 releases had.** For a member Godot 4.7 removed, the finding now says when ("It was
  removed after Godot 4.0"), so an agent upgrading a project sees it is an upgrade, not a typo. Eight old names Godot 4.7
  still accepts for old projects (such as `NavigationAgent2D.time_horizon` and `TileMap.cell_quadrant_size`) are now an
  info that names the current one, instead of a warning that they do not exist. The list (`data/api-removed.json`) was
  built from Godot 4.0 to 4.5 and checked entry by entry in Godot 4.7.2.

## 0.1.0 (work on your project without the editor, and 3D models)

Until now Godotwright read a project and told the agent what was wrong. Now an agent can also **change** a project
(rename, settings, input map, autoloads, scenes), **run** it (unit tests, a scene with input, screenshots) and **look**
at what it made, all checked against Godot 4.7 and without the editor. It also builds, views and checks 3D models.

### Change a project safely

- **`scene add|remove|set|connect|disconnect|script`** (MCP `godot_scene_edit`): change a `.tscn` without the editor.
  Node classes, properties (with enums by name and resources as `res://` files) and signals are checked against
  Godot 4.7 and the node's script; a connection warns when the method is missing or takes other arguments and gives the
  `func` line to add; removing a node takes its children, connections and the resources only it used; a script that
  extends another node type is refused. Only the lines of that change are touched, plus a new `ext_resource` (with its
  uid) and `load_steps`.

- **`project set|unset`, `project input add|remove`, `project autoload add|remove`** (MCP `godot_project_edit`): change
  project.godot without the editor. Settings are checked against the Godot 4.7 reference (name, type, `res://` files),
  input events are written in the Godot 4 format from short names (`Key:Ctrl+S`, `Mouse:Left`, `JoyButton:A`,
  `JoyAxis:left_y-`), and autoloads must be a Node script or a scene whose name clashes with no class. Only the lines of
  that entry change; dry run first, review errors before and after.

- **`rename`** (MCP `godot_rename`): rename a function, signal, variable, class, autoload, input action, group or node
  everywhere, or move a `res://` file with its `.uid` and `.import` files and every reference. Dry run first, refuses a
  name that is taken, and reports the review errors before and after.

- **`usages`** (MCP `godot_usages`): find every place a function, signal, variable, class, autoload, input action, group,
  node or `res://` path / `uid://` is used, offline and without the editor: GDScript code (not comments), names Godot looks
  up in strings (connect, emit_signal, actions, groups, get_node, load), scene connections, node names and groups, project
  settings. A resource also says whether the file exists.

- **`migrate`** (CLI and MCP tool `godot_migrate`): rewrites Godot 3 GDScript to Godot 4 where that is mechanical
  (annotations, renamed classes, functions, properties and constants, `yield` to `await`, `connect`/`emit_signal`/`funcref`
  to signals and callables, moved members) with a dry run first, and lists what still needs a hand.

### Run it and see it

- **`screenshot`** (MCP `godot_screenshot`, which returns the image): render a scene, or a `.glb`/`.gltf` model, to a
  PNG with Godot's Compatibility renderer, which also runs on software OpenGL; on Linux without a display it uses
  `xvfb-run`. A model (or a 3D scene without a camera) gets a camera that fits it exactly, a light and ambient light, in
  the views `front` (from +Z, where models face), `back`, `side`, `top` and `iso`; several make a grid. It also says,
  per view, how much of the picture is drawn and where, so an empty or off-screen picture shows even to a model that
  cannot read images.

- **`play`** (MCP `godot_play`): run a scene headless for a number of physics frames, play an input timeline into it
  (`10 press jump; 30 release jump; 40 hold right 20; 50 tap Key:Space`; actions, keys, mouse and joypad buttons and
  axes), and print a table of the values you watch (`Player.position`, `Player.velocity.y`, `Player.is_on_floor()`)
  per frame, with errors and prints. The game sees each input on exactly that physics frame
  (`is_action_just_pressed()` included), and runs are deterministic (fixed frame rate). Warns about actions that are not
  in the input map and watched nodes that are not in the scene.

- **`test`** (MCP `godot_test`): run a project's GUT or GdUnit4 tests in Godot headless and read their JUnit report,
  so the result is one line of totals and one line per failing test (`res://file:line  test  message`), plus script
  errors from the run. Finds the framework in `res://addons`, uses `.gutconfig.json` when there is one, else
  `res://test` and `res://tests`; `--dir` and (GUT) `--filter` narrow it. Exit code 1 when a test fails. Tested in CI
  against GUT 9.7.1 and GdUnit4 6.2.2 on Godot 4.7.2.

- **`check --scene <res-path>`** and the run's output: `check --run` (MCP `godot_check` with `run_frames` or `scene`)
  now returns what the game printed, engine noise removed, so an agent can read its own `print()` calls back.

- **`ci`**: one receipt for a pull request. It runs the review, the Godot check, the project's GUT or GdUnit4 tests and its scenarios, prints a markdown table (the failing lines with file:line below it) and exits 1 when a step fails. `--no-godot-checks` runs only the review.

- **Scenarios** (`.godotwright/scenarios/*.json`, `godotwright scenario`): play an input timeline into a scene and check what the game did, for example `"Hero.position.x >= 100 @ 25"`. The proof that a change works, written once and run on every pull request.

- **GitHub Action** (`uses: laaielichter/godotwright@v0.1.0`) that runs `godotwright ci` on a pull request: it puts the table in the job summary and, if asked, in a pull request comment, and fails the job when a step fails.

### Review

- **Review rule `api/impossible-type-test`**: `x is T` or `x as T` where the static type of `x` can never be a `T` (two
  classes where neither inherits from the other, a class against a built-in type, or `is` between two different
  built-in types). Godot stops with a parse error on these; every case in the tests was checked against Godot 4.7.2,
  and `as` between built-in types (a conversion, like `float as int`) is left alone. Found while writing `screenshot`.

- **Review rule `quality/time-scale-not-restored`** (warning): a script that changes `Engine.time_scale` and never sets it
  back to 1.0 leaves the whole game slow. From `LESSONS.md` in the repository, lessons from one large build, each marked with
  whether Godotwright checks it.

- **`review --sarif`**: the review as SARIF 2.1.0 for GitHub code scanning, so findings show inline on pull requests.

- **`review --only-new`** (MCP `only_new`): after the first review, only the findings that are new since the last one in
  full, the rest as one short line each, and how many are fixed; made for agents in a fix loop.

### 3D models

- **`building.watchtower`** archetype; `spaceship fighter` and `sci-fi fighter` now mean the spaceship; `model view` draws
  all views at one scale. Found in a second run of the small-model test, written up in `docs/cheap-models.md`.

- **`model brief`** points to the option of a kind that makes the thing: a lake is `terrain --set lakeRadius=60`,
  a river `--set riverWidth=6`, an island `--set relief=island`, a mountain `--set relief=mountains`, with the
  parameters to tune it.

- **`model build --collision convex|trimesh`** (MCP `collision`): names the meshes with Godot's import hints (`-convcol`,
  `-col`), so Godot creates collision shapes when it imports the `.glb`; node names in the scene stay plain.

- **Model tools** (CLI and MCP): `model inspect` and `model lint` for `.glb`/`.gltf` (flipped faces, open edges, normals, UVs,
  tangents, textures, node names, budgets, with a score), `model contract` (pin node names, size and triangle budget,
  or start one from what a thing usually is with `--archetype`), `model identify` and `model archetypes` (what a thing
  is: parts, pivots, typical size with its source and confidence, variants, what to anticipate; English and Dutch),
  `model spec` and `model build` (a JSON tree of named parts to a clean `.glb`, deterministic), `model kinds`,
  `model recipes` (also `model recipes <kind>` to print a recipe's spec), `model view` (front, side and top views as text, a table of the parts, parts that do not touch), and `model brief` (one page for small models before they build: the kind to start from, parts, size, rules, mistakes, the order of tools and a short spec cheat sheet; MCP tool `godot_model_brief`).

- **53 ready-made, parametric kinds**: house, car, truck, bus, motorcycle, bicycle, tractor, tank, train, airliner, light
  aircraft, fighter, helicopter, drone, ship, boat, sailboat, piston and jet engine, wind turbine, barn, tower, church,
  windmill, apartment, bridge, road, railway track, street lamp, fence, power pylon, trees, palm, bush, grass, flower,
  crate, barrel, chair, table, shipping container, campfire, rowing boat, rocket, satellite, castle, humanoid, horse, dragon,
  spaceship, and open-world
  terrain and sea.

- **Terrain** with plains, hills, mountains or an island, tiles that continue each other exactly, an optional lake and an
  optional river that always runs downhill, and a water plane at sea level.

- **80 archetypes**, including an open-world family (terrain, mountain, island, coast, sea, lake, river, biome, settlement),
  fortifications, creatures (quadruped, humanoid, dragon), spacecraft (rocket, spaceship, satellite), a rowing boat and a
  campfire, and a check of a model against its archetype: missing parts, pivots, wheel axes, size (unit mistakes), direction.

- **`model lint --archetype` says what it compared**: required parts found, nodes that matched no part, and whether the size was
  checked; for a guess or an unknown thing it says that only the general rules ran, so a high score is not read as more than it is.

- **A check for parts that do not touch the rest** of a model (a ladder away from its tree, a wheel without an axle).

- MCP tools `godot_model_identify`, `godot_model_spec`, `godot_model_build`, `godot_model_lint`, `godot_model_inspect`
  and `godot_model_view`, with the workflow in the server instructions.

- Spec language: shapes (box, cylinder, ellipsoid, lathe, loft, extrude, roof), expressions, mirror, repeat in rows and
  rings, parameters with ranges, emissive materials.

- A gallery of the models: https://laaielichter.github.io/Godotwright/models.html

### Made for small models

- **Fixes from watching small models work.** Twelve Haiku agents did six everyday Godot tasks with Godotwright; their
  logs showed five things that got in their way, now fixed:
  - `check` skips `res://addons/` by default (third-party code; the GUT addon's own scene raised an error that was not
    the project's). `--include-addons` loads it anyway.
  - `check --run` and `--scene` run at a fixed frame rate (the project's physics rate), so N frames are N/60 s of game
    time and a 2 s timer fires within 120+ frames. The output says how much game time the frames were.
  - `review` no longer calls unit test scripts (GUT, GdUnit4) unused: the test runner loads them.
  - `review` counts only the project's own scenes, and `review a.gd b.gd` shows only the findings of those files (the
    scores stay for the whole project).
  - `play --watch Score.points` finds an autoload by name.

- `docs/cheap-models.md`: a test of small, cheap models building 3D models, and what it led to.

### Changed

- Three more archetypes: `building.gatehouse` (hinged gate, sliding portcullis), `creature.bird` and `creature.fish`.
- `api` brief descriptions end at a sentence, and name a project setting the cut-off text pointed to (`Engine.max_fps` now says `ProjectSettings.display/window/vsync/vsync_mode`).
- The description and keywords mention 3D models.

## 0.0.2

- Find Godot in the usual install folders, Steam and Downloads.
- Godot 4 window property migration hints, from a community contribution.
- Published to npm with provenance and listed in the official MCP Registry.

## Before 0.0.2

- Offline Godot 4.7 API lookup and search, project map, headless checks, AAA review with scores, MCP server with
  cheap and premium profiles, local learning, a benchmark of 168 agent runs.
