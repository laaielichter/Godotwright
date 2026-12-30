# Godotwright reference

Everything Godotwright does, in detail. For a quick start, see the [README](../README.md); for one-click
installs, the [install page](https://laaielichter.github.io/Godotwright/install.html).

- [Commands](#commands)
- [The whole change: diff, impact, collisions](#the-whole-change-diff-impact-collisions)
- [Merge scenes by meaning](#merge-scenes-by-meaning)
- [Which commit broke it: bisect](#which-commit-broke-it-bisect)
- [Rename and move](#rename-and-move)
- [Scene structure](#scene-structure)
- [Format GDScript](#format-gdscript)
- [Metrics: complexity, signal flow, statistics](#metrics-complexity-signal-flow-statistics)
- [TileMap cells](#tilemap-cells)
- [Animations](#animations)
- [New projects, scripts and shaders](#new-projects-scripts-and-shaders)
- [Export presets and translations](#export-presets-and-translations)
- [C# projects](#c-projects)
- [The open editor (optional addon)](#the-open-editor-optional-addon)
- [The errors of a game the user ran (F5/F6)](#the-errors-of-a-game-the-user-ran-f5f6)
- [Look, tune, capture and the live game](#look-tune-capture-and-the-live-game)
- [Feel, sound and playtest](#feel-sound-and-playtest)
- [Assets and the auto-loop](#assets-and-the-auto-loop)
- [Test save files](#test-save-files)
- [Test multiplayer over a bad network](#test-multiplayer-over-a-bad-network)
- [Port Godot 3 scripts to Godot 4](#port-godot-3-scripts-to-godot-4)
- [Shaders](#shaders)
- [Null flow and return paths](#null-flow-and-return-paths)
- [Keep .uid files in sync](#keep-uid-files-in-sync)
- [Review in GitHub Actions](#review-in-github-actions)
- [Export, check and run a build](#export-check-and-run-a-build)
- [Scenarios and JUnit reports](#scenarios-and-junit-reports)
- [Explore: let a monkey play the game](#explore-let-a-monkey-play-the-game)
- [Mods and patches over a game](#mods-and-patches-over-a-game)
- [Install in your coding agent (MCP)](#install-in-your-coding-agent-mcp)
- [API docs from doc comments](#api-docs-from-doc-comments)
- [UI and export-target rules](#ui-and-export-target-rules)
- [More of the project, reviewed from its files](#more-of-the-project-reviewed-from-its-files)
- [MCP prompts](#mcp-prompts)
- [Answer size, unknown arguments and failed writes](#answer-size-unknown-arguments-and-failed-writes)
- [Tool sets and read-only mode](#tool-sets-and-read-only-mode)
- [Lean mode](#lean-mode-two-tools-instead-of-69)
- [Structured results](#structured-results)
- [Progress and cancel](#progress-and-cancel)
- [Protected paths](#protected-paths)
- [Learning](#learning)

## Commands

```sh
godotwright scan [path]               # compact project map, cheap to read
godotwright scan [path] --detail full # node trees, signatures, line numbers
godotwright scan [path] --json        # the full map as JSON
godotwright check [path]              # run Godot headless, report errors as file:line
godotwright check [path] --run        # also run the main scene for 120 frames and show what it printed
godotwright check --scene res://scenes/Test.tscn   # run one scene instead: put print() in the code and read it back here
godotwright test [path]               # run the GUT or GdUnit4 tests headless; prints only what failed, with file:line
godotwright play --input "10 tap jump; 20 hold right 30" --watch Player.position   # play input into a scene, see the values per frame
godotwright ci                                     # one receipt: review, check, tests, scenarios and screenshot baselines (markdown, exit 1 on a failure)
godotwright ci --junit godotwright.xml             # the same, plus JUnit XML for a CI test tab (tests, scenarios, review, check)
godotwright ci --annotations annotations.txt      # GitHub Actions annotations for review findings and Godot diagnostics
godotwright scenario --save jump --input "10 tap jump" --expect "Hero.velocity.y == -400 @ 10"   # run once, keep it as a test when it passes
godotwright scenario --list                        # the kept scenarios and their claims; `scenario` alone runs them all
godotwright explore --always "Player.health >= 0"   # a seeded monkey plays the game: each error, crash, hang or broken claim with the smallest input that does it
godotwright explore --plan                         # what it would press and check, from the files (no Godot); --replay plays kept repros again
godotwright doctor --symptom "falls through the floor"   # what is wrong and in which order to fix it: review and Godot grouped by cause, with lessons
godotwright fix --write               # apply the mechanical fixes for review findings (--check for the ones that need a look)
godotwright fix --stamp-uids --write  # also give scenes, resources, scripts and shaders without a uid one, as Godot makes them
godotwright debug --break "Player.take_damage if amount > 5"   # stop there and at every script error: locals, members, callers, no print() needed
godotwright debug --break "enemy.gd:30 log hp, target" --follow 20   # write values down on every hit; run 20 lines one by one
godotwright perf --scene res://level.tscn   # frame times p50/p95/p99 against a budget, the slowest frames and their cause, the functions that take the time, vs the last run
godotwright leaks --scene res://chunk.tscn   # load, run and free a scene 5 times: what grows per cycle, by class, script and scene, and where it is made
godotwright saves --save "Saver.save_game()" --load "Saver.load_game()" --watch State.coins   # save, load, compare, then the damaged file
godotwright netplay --host "Net.host({port})" --join 'Net.join("127.0.0.1", {port})' --latency 100 --loss 5   # server and clients over a bad network
godotwright session start             # load the main scene once, headless and paused; it stays up between commands
godotwright logs                      # the errors of the game the user ran from the editor (F5/F6), from its own log file
godotwright game step 120 --input "10 tap jump" --watch Hero.position --until "Hero.is_on_floor() == true"   # play frames in the running game
godotwright game reload               # put the scripts you edited into the running game; every node keeps its values
godotwright game ui --size 1280x720 --size 720x1280   # clipped labels, off-screen panels, overlapping buttons per window size
godotwright export                    # what the build will miss: excluded preloads, data files missing from include_filter
godotwright export run --preset Linux # export headless, check the pack against what the game loads, run it for 120 frames
godotwright export patch --preset Linux --against base.pck   # a patch with only what changed, checked and run over the base
godotwright export pck game.pck       # what a .pck (or a game .exe) holds, against the project; no Godot needed
godotwright deps unused [--json]      # files nothing the game starts with reaches, biggest first
godotwright deps why <file> [--json]  # why the game reaches a file, or why it looks unused
godotwright deps of <file> [--json]   # what a file loads, including missing dependencies
godotwright deps cycles [--json]      # scene and resource loops; exits 1 when any are found
godotwright deps graph [file] [--depth <n>] [--later]   # Mermaid flowchart from a file or the main scene
godotwright diff                      # what changed by meaning against git HEAD, and what it breaks elsewhere (`--ref main`, `--against old.tscn`)
godotwright impact                    # the scenes, tests and scenarios a change reaches, and the checks to run (or name the files)
godotwright collisions                # physics layers and masks; `--between Player Enemy` says who detects whom and the mask to set
godotwright merge --install           # git merges *.tscn, *.tres and project.godot by meaning from now on, in this clone
godotwright merge --theirs feature    # preview what merging a branch does to the Godot files; `merge --write` finishes a merge git stopped on
godotwright bisect                    # which commit broke it: the first commit where the review reports a new error (--rule, --file, --text, --good)
godotwright format --check            # GDScript and C# formatting for CI: lists the files that would change, exit 1 when there are any (--diff, --write)
godotwright metrics complexity        # cyclomatic complexity per function with a grade; `metrics signals` (--mermaid), `metrics stats`
godotwright tilemap read level.tscn Ground   # the cells of a TileMapLayer as a text map; set, fill, erase, clear with --write
godotwright animation read hero.tscn  # the animations of an AnimationPlayer; create, add-track, set-key, set with --write
godotwright new project my-game --kind 3d    # a new project for the installed Godot (--for 4.7 or 4.8); `new script res://player.gd --template character_2d`, `new shader`
godotwright preset add linux --export-path build/game.x86_64 --write   # export presets without the editor: list, add, set, remove
godotwright translations check res://text.csv   # a CSV against the tr() keys the code uses; list, add, remove
godotwright editor install            # optional: the addon for the open editor; then `editor status`, `editor play`, `editor errors`
godotwright code diagnostics res://player.gd   # Godot's own language server: warnings at the project's levels (also hover, definition, references, symbols, completion; --code for unsaved text; a .cs file goes to csharp-ls)
godotwright shaders                   # the GPU pass: draw every shader (Compatibility renderer) for driver errors; errors at the line in the .gdshader
godotwright screenshot --scene res://hud.tscn --baseline   # visual test: compares with .godotwright/baselines/, exit 1 when it changed
godotwright undo                      # take back the last Godotwright write (--steps n, --list)
godotwright dream                     # look back between sessions: proposals for lessons, hints, merges, with evidence (--transcripts, --apply 1,3)
godotwright screenshot --model car.glb --view front,side,top,iso   # a PNG of a model from four sides (or of a scene); says how much is drawn
godotwright screenshot --scene res://hud.tscn --baseline hud   # a named baseline: .godotwright/baselines/hud.png with its settings in hud.json
godotwright api Node2D.look_at        # the API of your project's Godot version, offline (--target 4.5 for another)
godotwright api changes:4.7..4.8     # what differs between two releases; changes:4.7..4.8:Image for one class
godotwright api --search "is on floor"
godotwright review [path]             # AAA review with a score per category
godotwright docs --class Player       # API docs from ## doc comments: one class in full, or a table with doc coverage (--undocumented, --out docs/api)
godotwright usages take_damage       # every place a name or res:// path is used: code, scenes, connections, groups, settings
godotwright rename take_damage apply_damage --write   # rename everywhere (code, scenes, connections, node paths); dry run without --write
godotwright rename res://a.tscn res://scenes/a.tscn --write   # move a file with its .uid and .import, and every reference
godotwright uid sync --write          # after a git mv or an IDE move: the .uid left behind goes next to its file, paths follow (uid kept)
godotwright uid check                 # exit 1 when a .uid is left behind, a script has none, or a uid clashes (CI, pre-commit)
godotwright rename HealthChanged HpChanged --write    # a C# [Signal]: the C# code by csharp-ls, then scenes and GDScript (--file Player.cs when two classes declare the name)
godotwright project set display/window/size/viewport_width 1920 --write   # change a setting; name and type checked against your Godot version
godotwright project input add jump --key Space --joy-button A --write   # input map without hand-editing Object(InputEventKey,...)
godotwright project autoload add Game res://game.gd --write   # checks the file is a Node and the name is free
godotwright scene add main.tscn . Music AudioStreamPlayer --write   # add a node (or an instance: res://enemy.tscn); only that line changes
godotwright scene set main.tscn Timer wait_time 0.5 --write   # property name and type checked; enums by name, resources as res:// files
godotwright scene connect main.tscn Timer timeout . _on_timer_timeout   # warns when the method is missing or takes other arguments
godotwright scene editable main.tscn Enemy --write   # [editable path="Enemy"]: this scene may change the instance's children (--off removes it)
godotwright scene create levels/cave.tscn Node2D Cave --write   # a new scene with a fresh uid; never overwrites a file
godotwright scene rename main.tscn Player Hero --write   # children, connections, [editable] entries and NodePaths follow
godotwright scene move main.tscn Gun Player --index 0 --write   # another parent, or another place among its siblings (--after)
godotwright scene duplicate main.tscn Floor Ceiling --write   # a copy with its children; shares the sub-resources, as the editor does
godotwright scene groups main.tscn Enemy enemies targets --write   # the whole list, or --add and --remove
godotwright scene add-many main.tscn nodes.json --write   # several nodes at once, all or nothing
godotwright resource set mat.tres roughness 0.8 --write   # .tres: property name and type checked, uids kept, only that line changes
godotwright resource set level.tres data "[0, 1, 255]"   # byte arrays as a plain list or base64:..., written as PackedByteArray
godotwright resource add-sub theme.tres StyleBoxFlat --id hover   # then: resource set theme.tres bg_color "Color(0, 1, 0, 1)" --sub hover
godotwright resource diff car.glb      # import options changed from the importer's defaults, and per-animation/mesh/node options
godotwright resource set music.ogg loop true --write   # import option checked against the importer; reimported headless and verified
godotwright resource set beep.wav edit/loop_mode Forward --write   # enum options by name
godotwright resource set car.glb settings/loop_mode Linear --sub animations/drive --write   # per-animation loop
godotwright resource set car.glb generate/shadow_meshes Disable --sub meshes/car_body --write   # per-mesh (named <scene>_<mesh>)
godotwright resource importer anims.glb animation_library --write   # import a .glb as an AnimationLibrary, uid kept
godotwright migrate --write         # port Godot 3 scripts (GDScript and C#) and shaders to Godot 4 where that is mechanical; lists what is left
godotwright shader                  # review every shader against Godot's shader tables and compile it headless; file:line
godotwright api shader:spatial.fragment   # the built-ins of a shader type and function; `api ALBEDO` says where one exists
godotwright review --sarif > review.sarif   # for GitHub code scanning: findings inline on pull requests
godotwright review --github                # GitHub Actions annotations, no code-scanning permission needed
godotwright review --only-new       # in a fix loop: only what changed since the last review, the rest as one line each
godotwright review --rule api/infer-variant --severity error   # show only some findings (repeatable, also --category); scores stay the whole project's
godotwright review --from 4.5 --target 4.6   # moving between 4.x releases: what breaks on the way (without --target: checked against the project's own release)
godotwright check --compare-godot ~/Godot_v4.8-beta2   # the same check with a second Godot on a copy: only new and gone errors
godotwright review [path] --detail full --min-score 90
godotwright model car.glb             # what is in a 3D model: nodes, triangles, textures, size
godotwright model lint car.glb        # model review with a score per category
godotwright model contract car.glb    # write a model.contract.json: node names, size, budget
godotwright model contract --archetype car   # the same, from what a car usually is (no model yet)
godotwright model lint car.glb --archetype car   # also check it is what it should be
godotwright model lint car.glb --contract model.contract.json
godotwright model brief "a tractor"    # one page before you build: kind to start from, parts, size, rules, order of work (for small models)
godotwright model identify "a tractor" # what it is: parts, size, variants, what to anticipate
godotwright model archetypes          # the family tree of things Godotwright knows
godotwright model kinds               # what `model build` can make, with parameters
godotwright model view car.glb       # see a model as text: front, side and top views, the parts, what does not touch
godotwright model recipes             # the ready-made recipes and the archetype each one is checked against
godotwright model recipes tractor     # print one recipe as a spec to edit
godotwright model build house -o house.glb --set floors=3 --set roof=hip
godotwright model build house -o house.glb --collision trimesh   # Godot adds collision shapes on import (-col / -convcol names)
godotwright model build tree -o tree.glb --no-textures   # plain colours instead of texture maps: smaller, or for your own materials
godotwright model build terrain -o world/tile.glb --collision heightmap   # terrain: a HeightMapShape3D and a ready tile scene
godotwright learn                     # what Godotwright learned on this machine
godotwright learn gaps                # Godot errors it cannot predict yet: what to teach it next
godotwright lessons moving ship deck  # lessons from real projects: symptom, cause, fix, how to test
godotwright lessons --error "<Godot message>"   # the lessons that explain an error
godotwright lessons add --title "..." --fix "..."  # keep a lesson learned here (scrubbed, never sent)
```

`scan` reads `project.godot`, scenes, resources and scripts without starting Godot.
It lists scenes with their node trees, scripts with signals, functions and exports,
autoloads, input actions and key settings, and warns about broken references
(missing files, a missing main scene or autoload, bad `preload()` paths).

`check` needs Godot 4 (tested with 4.7 and 4.8): `--godot <path>`, `$GODOT`, `godot` on your PATH, or a Godot 4 download
it finds by itself (Program Files, Steam, Scoop, Downloads, Desktop). It imports
the project, loads and instantiates every script and scene, and can run the main scene.
Each problem comes back once, as `res://path/file.gd:12: error: ...`.
The exit code is 1 when there are errors.

`api` answers from the official class reference of your project's Godot version (4.0 to 4.8), bundled offline
(1078 classes). It accepts `Class`, `Class.member`, `Class.Enum.VALUE`, a global enum or its value as GDScript
writes it (`Key.KEY_A`, `Error.OK`, `Variant.Type.TYPE_INT`), `@annotation` or a global function, follows
inheritance, and explains Godot 3 names (`KinematicBody2D` is `CharacterBody2D` in Godot 4). A property a class
overrides (`Label.mouse_filter`) shows its own default with the description of the property it overrides. See
[data/README.md](../data/README.md).

`review` needs no Godot install. It scores four categories from 0 to 100 and lists
each finding as `res://file.gd:12: error [rule] message`:

| Category | What it checks |
| --- | --- |
| api | Godot 3 code, unknown classes, functions, members and signals (also when named in a string: `call("x")`, `set_deferred("x", v)`, `connect("x", f)`), wrong argument counts, literals of the wrong kind in engine calls, input actions missing from the Input Map |
| performance | node lookups, `load()`, prints and physics calls in per-frame callbacks, empty callbacks, shadow-casting lights |
| quality | static typing coverage, long or deeply nested functions, signals never emitted, string-based signals, naming, TODOs |
| structure | broken references, scene connections to missing methods or signals, `$Node` paths missing from the scene, unknown groups, file naming |

See the [review rule reference](rules.md) for every rule ID, its default severity and how to fix it.

The checks follow Godot's own rules (inheritance, scripts on more specific nodes,
inherited scenes, built-in scripts, duck typing with `has_method()` and `has_node()`), and are tuned
on the official demo projects so they report real problems, not noise.
The exit code is 1 when there are errors, or when the score is below `--min-score`.

Some api checks in more detail:

- A member named in a string literal (`timer.call("strat")`, `set("wait_tmie", 2.0)`, `set_deferred()`, `get()`,
  `call_deferred()`, `connect("timeoutt", f)`) is checked like the member written as code when the receiver's type
  is known, with the same "Did you mean" (`api/unsafe-member`, `api/unknown-member`, `api/unknown-function`,
  `api/unknown-signal`); a Godot 3 signal name gets its Godot 4 name. These are warnings, except a signal on a receiver
  whose type is exact, because Godot fails only when the line runs. Quiet for untyped receivers, names built at run
  time, paths such as `"position:x"`, classes with `_get()`/`_set()`/`_get_property_list()`, names a class below the
  type has, `has_method()` duck typing, names an older Godot 4 had, and C# projects.
- `api/wrong-argument-type` (error): a literal of a kind GDScript can never convert, passed to an engine method on a
  receiver of known type (`ResourceSaver.save("user://x.tres", res)`, `OS.execute("ls", [], true, out)`,
  `thread.start(self, "_work")`). The message names the parameter and its type from the class reference, and the
  Godot 3 form where the call changed. Ints for floats, Strings for StringName or NodePath and array literals are
  fine.
- A Godot 3 property or constant name written bare (`rect_position = ...`, `var s := rect_min_size`, `hint_tooltip`,
  `BUTTON_LEFT`) is `api/unknown-member` with its Godot 4 name, when the class has that name; a local, member, loop,
  match or lambda variable of that name, an unknown base and a class with `_get()` stay quiet.
- `api/zero-impulse` (warning): `apply_impulse(Vector3.ZERO, impulse)` is Godot 3's (position, impulse) order; in Godot
  4 the impulse comes first, so the call applies none. The message gives `apply_impulse(impulse)`.

Values that can be null and typed functions that do not return on every path have their own rules: see
[Null flow and return paths](#null-flow-and-return-paths).

`--include-addons` (MCP: `include_addons`) also reviews `res://addons/`. A file named there (`review addons/x/y.gd` or
`review res://addons/x/y.gd`, MCP `files`, or `code` + `file`) is always reviewed, and only that file joins the review:
its findings count in the scores, the counts and the exit code like the project's own, the rest of `res://addons/`
stays out, and `--only-new` keeps the memory of the other files, so the next review without it does not report its
findings as fixed. `review` takes `res://` paths of the project around the directory named (or the working
directory) as well as file system paths. A folder with its own `project.godot` is a
project of its own, as Godot's editor treats it ("Detected another project.godot ... The folder will be ignored"):
review it by its own path.

`--rule <id>`, `--category <name>` and `--severity <level>` (each repeatable; MCP: `rules`, `categories`, `severities`)
narrow the findings shown, like naming files does, in the text, `--json`, `--sarif` and `--github` output alike. They
combine with each other, with file names and with `--only-new` (all must match). The scores, the counts and the exit
code stay those of the whole project, and one line says what is shown; over MCP `ok`, `errors` and `warnings` stay
those of the whole project (or of the files named), and the line adds how many errors and warnings that is, so a
filtered list without errors is no all-clear. An unknown rule is an error with a "did you
mean"; an unknown category or severity lists the choices. Naming a rule also lists its infos in brief output, and
`--only-new` with a filter still remembers the whole project, so a review without one afterwards does not report the
rest as new.

A finding the team keeps on purpose is ignored in the code or in `godotwright.json`, so the decision lives in git:

```gdscript
func _process(_delta: float) -> void:
	icon.texture = load(icon_path) # godotwright-ignore: performance/load-per-frame
	# godotwright-ignore: performance/print-per-frame, performance/node-lookup-per-frame -- debug overlay
	print($Label.text)
```

```json
{ "review": { "rules": { "quality/naming": "off", "performance/node-lookup-per-frame": "info" } } }
```

At the end of a line the comment ignores those rules on that statement (for a statement over several lines, put it on
the first line, the one the finding names); on a line of its own it covers the next line of code. Text after `--` is
the reason. It works in `.gd` files and built-in scripts; the same text inside a string ignores nothing. In
`godotwright.json`, each rule is `off`, `error`, `warning` or `info` for the whole project. Ignored findings leave the
findings list, the scores and the exit code of every caller (review, fix, doctor, the hooks, `ci`), but are never
silent: the text says how many were ignored and how, `--json` has an `ignored` entry (counts and the findings),
`godot_review`'s structured result an `ignored` count, and SARIF keeps them as results with `suppressions` (`inSource`
for a comment, `external` for `godotwright.json`). An unknown rule id in a comment is reported at its line
(`quality/ignore-comment`); an unknown rule, level or key in `godotwright.json` stops the review with a message that
names it.

`model` reads a `.glb` or `.gltf` file without Godot. `model` alone shows the node tree,
triangle count, materials, textures (with an estimate of texture memory), size and lowest
point. `model lint` scores four categories from 0 to 100:

| Category | What it checks |
| --- | --- |
| geometry | triangles facing against their own normals (pink backfaces, wrong light), open edges on single-sided surfaces, edges shared by more than two triangles, triangles without area, negative scale, models that are almost but not quite left-right symmetric |
| materials | missing normals, UVs or tangents, UVs outside 0..1, very large or non-power-of-two textures, base colours real surfaces do not have (`model/albedo`, an info: a non-metal brighter than snow or darker than charcoal, or a dark "metal" that renders as a black mirror; a textured material is judged by the mean of its colour map) |
| performance | triangle budget (`--max-triangles`), texture memory budget (`--max-texture-mb`), many materials |
| rig | sibling nodes with the same name, unnamed nodes, a model that does not sit on y = 0, an empty file |

Findings are grouped per node, and their severity follows how much of the surface is
affected, so one stray triangle is an info and a flipped panel is an error.
A **model contract** (`model.contract.json`) pins what a model must keep, so a renamed node or a
hull that grows 3 cm wider is caught. `model contract` writes one from the model as it is now;
review it, add a `source` to each size, and keep it next to the model. `model contract --archetype car`
starts instead from what a thing usually is (its single parts by name, the middle of the typical size, a triangle
budget), for a model that does not exist yet. With `--contract`, `model lint`
reports `contract-missing-node`, `contract-order`, `contract-extra-node`, `contract-size`,
`contract-ground` and `contract-triangles`. Sizes default to a 1% tolerance, or set `tolerance` in metres.
The exit code is 1 when there are errors, or when the score is below `--min-score`.

`model build` makes a model from code, with no Blender or other tool: a clean `.glb` with UVs and
tangents, named parts with sensible pivots, standing on y = 0, and the same bytes every time for the
same parameters. Materials look like what they are: brick, roof tiles, slate, wood, bark, leaves, grass, stone,
concrete, asphalt, sand and water get a seamless colour map and normal map at their real size, made by Godotwright
itself and stored in the `.glb`; glass, chrome, steel, paint, plastic and lamps that glow are plain PBR materials. The result goes straight through `model lint`, and `--contract-out` writes a
`model.contract.json` for it. `model kinds` lists the kinds with their parameters, ranges and defaults;
set them with `--set name=value` or `--spec file.json`. These are clean, parametric base models, built
to be refined, not hand-sculpted art. Kinds today: `house`, the open-world kinds `terrain` (a heightmap tile from seeded
noise whose neighbours continue it exactly, with an optional lake and an optional river carved into it) and `sea` (a subdivided water plane at y = 0 with a floor), plus recipes, which are ready-made specs in
`data/recipes/`: `car`, `tractor`, `helicopter`, `airliner`, `ship`, `tree`, `conifer`, `wind-turbine`, `shipping-container`, `truck`, `bus`, `motorcycle`, `bicycle`, `train`, `tank`, `light-aircraft`, `fighter`, `drone`, `boat`, `sailboat`, `piston-engine`, `jet-engine`, `barn`, `tower`, `church`, `windmill`, `apartment`, `bridge`, `road`, `railway-track`, `street-lamp`, `traffic-sign`, `guard-rail`, `delineator`, `fence`, `power-pylon`, `palm`, `bush`, `grass`, `flower`, `crate`, `barrel`, `chair`, `table`, `campfire`, `castle`, `crash-barrier`, `dragon`, `grandstand`, `horse`, `humanoid`, `race-kerb`, `rocket`, `rowing-boat`, `satellite`, `spaceship`, `bench`, `traffic-light`, `door`, `ladder`, `well` and `tent`. Every recipe names its archetype, so `model build` checks
it as it builds, and every recipe is tested to stay clean at the lowest and highest value of each parameter.
A spec node can place a recipe: `{ "name": "Barrel_{i}", "recipe": "barrel", "set": { "height": "0.8 + $i * 0.05" }, "repeat": { "count": 4, "step": [0.7, 0, 0] } }`
makes the node a group at its `at`/`rotate` with the recipe's root inside (and any `children` next to it); `set` takes the
recipe's parameters, worked out in the spec's scope (`$i`, the spec's parameters) and checked against the recipe's ranges.
Each placed recipe keeps its own colours: a material whose name the scene already has with other values is renamed
`<kind>_<name>` (`truck_trim_black`), and the same material is written once.

Small, cheap models can work blind: see [docs/cheap-models.md](cheap-models.md) for a test and what `model view` and the
floating-part check do about it.

`model identify` says **what a thing is** before you build it, from its name in English, Dutch, Spanish, German, French or Punjabi (typos,
plurals and Dutch compounds like "vrachtauto" included) or from a description ("something with wheels and
an engine"). It answers with the family it belongs to, the parts a model of it needs (and which move, about
which axis, with the pivot where), a typical size range with its source and a confidence class, the variants
(a car can be a sedan, a hatchback, a pickup), the Godot conventions (+Y up, the front faces +Z), what to
anticipate (collision, LODs, lights) and the usual mistakes. A word that means two things (the Dutch
"windmolen") is reported as ambiguous, and something it does not know gets the nearest family, marked
generic, instead of a made-up answer. The library is data in `data/archetypes/` and grows with pull requests.
It also knows the pieces an **open world** is made of: terrain tiles, mountains, islands, coasts, seas, lakes, rivers,
biomes and settlements, with their own rules (tiles that share border heights, y = 0 as sea level, collision from
the same heights, levels of detail, instanced scatter, a floating origin for very large worlds).

`model lint --archetype <what>` (or `"archetype": "vehicle.wheeled.car"` in a spec, or any built-in kind)
holds a model against what `identify` says that thing is, as a fifth category, `archetype`, worth a fifth
of the score:

| Rule | What it catches |
| --- | --- |
| `archetype/missing-part` | a car without wheels, a helicopter without a rotor (parts are recognised by node name in English or Dutch) |
| `archetype/part-count` | two wheels on a car, five on a bicycle |
| `archetype/pivot` | a wheel not turning about its hub, a door not pivoting on its hinge line, a turret not on its base |
| `archetype/wheel-axis` | a wheel lying the wrong way |
| `archetype/size` | a model about 10 times too big or small, which is nearly always a unit mistake (it only flags a difference of more than 3 times, since the ranges are typical, not exact) |
| `archetype/orientation` | a car that points sideways instead of along z |
| `archetype/optional-part` | the usual parts that are not there (info) |

Anything else is built from a **model spec**: a JSON tree of named parts (box, cylinder, ellipsoid,
lathe, loft, extrude, roof, tube) with `at`, `rotate`, `mirror`, `repeat`, variables and arithmetic
expressions (`"$width / 2 - 0.1"`, never executed as code). Boxes and cylinders can have rounded edges (`bevel`),
ellipsoids an organic, lumpy outline (`lumps`) and flat fractures with sharp edges (`cuts`, for broken stone), a tube follows a path (frames, rails, pipes, branches), and a material
of your own can use any of the texture patterns in its own colour (`"texture": "wood"`): brick, roof_tile, roof_slate, wood, bark,
concrete, asphalt, plaster, leaf, grass, stone, sand, water, ground, granite, and for finishes grain (solid timber without plank joints), fabric, leather, painted, plastic, brushed and rust. `model spec` explains the format and prints a
small car as an example; `model build --spec car.json --set width=1.9` builds it. Every moving part is
its own node with its pivot at its origin (a wheel at its hub), and a spec that goes wrong gets a message
with its path (`nodes[0].children[2].size[1]: unknown variable $x`).

## Dependency reports as JSON

- `deps unused --json` reports unreachable files and their sizes.
- `deps why <file> --json` returns `file`, `used` and `chain`. The chain starts at the requested file and walks back to the root. A dependency step has `file`, `by` (the referring file), `kind` and, when known, `line`. The last step has `file`, `kind: "root"` and `reason`. For an unused file, `used` is false and `chain` is empty.
- `deps of <file> --json` returns `file`, `files`, `bytes`, `byType`, `missing` and `later`. Unlike the text display, the list is not capped at 40 files.
- `deps cycles --json` returns a `cycles` array. A nonempty result is valid JSON on stdout and still exits with code 1; no cycles exits with code 0.

Invalid project paths and unknown files stay plain text on stderr and exit with code 1.

## Dependency diagrams

`deps graph` prints a fenced Mermaid flowchart you can save as Markdown (`godotwright deps graph > docs/scenes.md`).
It starts at the main scene by default and also accepts a `res://` path, project-relative path or scan-known `uid://`.
`--depth` defaults to 3, with 0 showing only the start. Scenes, scripts, resources and shaders get nodes.
Other existing dependencies, such as textures or models, count once per direct loader as `+N files` and end that branch.
`--later` adds dotted, labelled links for runtime loads, folders and file names.
Missing files and scene or resource loops are marked in the diagram and still exit with code 0.
The diagram shows up to 150 nodes and 500 links and reports any omissions. Mermaid hosts can also limit diagram text length,
which may affect diagrams containing unusually long paths. With the nondefault Mermaid setting `htmlLabels: false`,
some punctuation may appear as entity text. The `godot_deps` tool's `graph` op takes the same `file`, `depth` and `later` options.

## The whole change: diff, impact, collisions

Three checks without Godot, for the moment an agent thinks it is done.

```sh
godotwright diff                              # the files on disk against HEAD
godotwright diff --ref main                   # against another commit; --to compares two commits
godotwright diff res://player/ --json         # only a folder, as JSON
godotwright diff res://b.tscn --against res://a.tscn   # two files, no git needed
```

`diff` compares what the files mean. In a scene or resource: nodes added, removed, moved or renamed, each changed
property with resource ids resolved to paths (a changed sub-resource is opened up: `shape.radius: 12 -> 16`), groups,
children reordered, connections and what the file loads. In a script: functions, signals, variables, constants and
enums, and the functions whose code changed. Also `project.godot` (settings, input actions, autoloads), shader uniforms
and `.import` options. A file that changed only in ids, order or formatting is one line. Lines marked `!` are what the
change breaks elsewhere: a scene connection to a function that is gone, an `@export` value still saved in a scene, a
material that sets a removed uniform, an input action or autoload code still asks for, callers of a function whose
argument count changed, files that name a deleted file. The exit code is 1 when there is one.

```sh
godotwright impact                            # everything that differs from git HEAD
godotwright impact res://player/gun.gd        # or the files you name
```

`impact` walks the project's file graph backwards from the changed files to every scene that loads them (nearest
first, with the chain in between; a scene that only loads the file later with `load()` is marked), says when a change
is global (an autoload, something an autoload loads, `project.godot`, a `class_name` many scripts use), names the
test files and saved scenarios that cover it, and ends with the checks to run for this change. It follows
`extends "res://base.gd"` to the base script, and goes through models: a changed texture next to a `.glb`, or a
material or import script its import settings name, reaches the scenes that instance the model.

```sh
godotwright collisions                        # every physics node, the layers in use, and what can never work
godotwright collisions --between Player Enemy # who detects whom, why, and the mask value that fixes it
godotwright collisions --layers 1 3           # = value 5;  --value 5 = layers 1, 3
```

`collisions` reads bodies, areas, rays and TileSet physics layers from the scenes, with layer names from
`project.godot`. It reports a mask that scans a layer nothing is on, an area or ray with mask 0, an Area with
monitoring off whose `body_entered` is connected, a body or area without a collision shape and a CollisionShape
without a shape. Where code sets layers or makes shapes, it lists those lines and leaves the matching checks out.
A CSG shape counts only when Godot gives it a collision: with `use_collision` on (it is off by default) and as the root
of its CSG tree; `--between` says why one collides with nothing. Where code sets `use_collision`, CSG shapes count.

## Merge scenes by meaning

Git merges `.tscn`, `.tres` and `project.godot` line by line. Two branches, or two agents in two worktrees, that each
add a node to one scene get a conflict, or a clean merge of a file Godot cannot load: both sides gave their new
resource the same id, `load_steps` is off, a node sits under a parent the other side removed. `godotwright merge`
(MCP: `godot_merge`) is a three-way merge that knows the format. No Godot needed.

```sh
godotwright merge --install            # set it up as the git merge driver in this clone; commit .gitattributes
godotwright merge --theirs feature     # preview a merge before you make it
godotwright merge                      # the files a merge, rebase or cherry-pick left in conflict (dry run)
godotwright merge --write              # write them; --prefer theirs makes conflicts take their side
godotwright merge base.tscn ours.tscn theirs.tscn --out merged.tscn   # three files, no git needed
```

| Option | What it does |
| --- | --- |
| `[files...]` | three files (base ours theirs), or `res://` files to limit a merge in progress to |
| `--path <dir>` | project directory (default: the current one) |
| `--theirs <commit>` | preview what merging this branch or commit into HEAD does to the Godot files |
| `--prefer <side>` | the side a conflict takes: `ours` (default) or `theirs` |
| `--write` | write the merged files into the working tree (a merge in progress) |
| `--out <file>` | with three files: write the result here instead of printing it |
| `--driver`, `--name <path>` | with three files: act as a git merge driver (write into the second file, exit 1 on a conflict); `--name` is the real file name (git's `%P`) |
| `--install` | set this up as the git merge driver for `*.tscn`, `*.tres` and `project.godot` |
| `--command <cmd>` | with `--install`: how git starts Godotwright (default: `npx -y godotwright`) |
| `--json` | print the result as JSON |

What is merged: nodes by their path, ext_resources by uid or path (whatever id each side gave them), connections by
signal, source, target and method, and properties one by one. The resource ids of both sides are brought into one
numbering and every reference follows; a resource one side removed and the other still uses is kept; `load_steps` is
recounted, never a conflict. When both sides saved a scene in Godot 4.6 or later, every node has a `unique_id` on each
side: ours is kept, and their new nodes follow it. Only a property both sides set to different values is a conflict,
reported with base, ours and theirs:

```text
$ godotwright merge --theirs feature
Merging feature into HEAD (common ancestor 4000410c1a): 1 Godot file changed on both sides.
res://scenes/main.tscn: merged with 1 conflict (1 change from their side)
  CONFLICT node SpawnTimer: wait_time (ours kept)
    base:   2.0
    ours:   3.0
    theirs: 0.5
  + node Music
1 conflict to settle. Run git merge, then this again without theirs (and with write) to finish it.
```

The exit code is 1 while a conflict is left. After `--write`, review the files and mark them resolved with `git add`.
`--write` goes through the journal, so `godotwright undo` puts the files back as git left them, and it refuses a
protected file ([Protected paths](#protected-paths)); `--install` with a protected `.gitattributes` changes neither it
nor git's config.

`--install` writes three lines to `.gitattributes` (`*.tscn merge=godotwright`, `*.tres merge=godotwright`,
`project.godot merge=godotwright`; commit that file) and the driver to this clone's git config:

```text
$ godotwright merge --install
git now merges *.tscn, *.tres and project.godot with Godotwright in this clone.
  driver: npx -y godotwright merge --driver %O %A %B --name %P
Every other clone runs "godotwright merge --install" once.
```

Git config is not part of a clone, so every clone runs it once. A clone without the driver merges as git always did.
The default driver command starts the published npm package: it needs a godotwright release that has `merge`. With a
build from source, pass `--command "node /path/to/Godotwright/dist/cli.js"`.

Checked on 494 real scenes, resources and project files: two different changes merge into a file that parses, with
every reference resolving, 0 problems. The merged files were read back by Godotwright; they have not been loaded in
Godot yet.

## Which commit broke it: bisect

`godotwright bisect` (MCP: `godot_bisect`) reviews the project as it was at each commit, on copies from git in a temp
folder, and halves the range to the first commit with the problem. The working tree and the repository are not
touched. No Godot needed.

```sh
godotwright bisect                               # the first commit with a new review error, looking back from HEAD
godotwright bisect --good v1.2 --bad HEAD        # in a known range
godotwright bisect --rule api/unknown-member     # a finding of one rule
godotwright bisect --file res://player.gd --text "take_damage"   # in one file, with words in its message
```

| Option | What it does |
| --- | --- |
| `--path <dir>` | project directory (default: the current one) |
| `--bad <commit>` | a commit that has the problem (default: `HEAD`) |
| `--good <commit>` | a commit known to be without it (default: search backwards in growing steps: 1, 2, 4, 8 ... commits) |
| `--rule <id>` | the problem is a finding of this review rule |
| `--file <res-path>` | the problem is a finding in this file |
| `--text <words>` | the problem is a finding whose message holds this text |
| `--max <commits>` | how far back to look when no good commit is given (default: 200) |
| `--include-addons` | also review `res://addons/` |
| `--base <dir>`, `--base-files <file>` | as for `review`: a mod over a game |
| `--json` | print the result as JSON |

Without `--rule`, `--file` or `--text` the problem is "any error the review reports". Errors that were already there
before the range are left out, so an old known error does not hide the new one. Uncommitted changes are not part of
the search.

```text
$ godotwright bisect
First commit with the problem (an error the review reports): 9dd6715 (2026-11-25, t) "add extra"
Last commit without it: dd1cbb7 (2026-11-25, t) "merge"
2 commits in the range, 3 reviewed.

What is wrong at 9dd6715:
  res://scripts/extra.gd:4 [api/unknown-member] Method "get_ticks_msec()" does not exist on OS in Godot 4.7. In Godot 4 use Time.get_ticks_msec().

Files that commit changed (1):
  A res://scripts/extra.gd   <- has the finding

Next: godot_diff with ref dd1cbb7 and to 9dd6715 (CLI: godotwright diff --ref dd1cbb7 --to 9dd6715) shows what that commit changed by meaning.
```

It says so when the finding is in a file the commit did not touch. It finds what the review finds: a problem only
Godot reports at run time is not something `bisect` can search for.

## Rename and move

```sh
godotwright rename take_damage apply_damage           # the plan: every file and line it would change
godotwright rename Guard Sentry --write               # a node name, in every scene and path that reaches it
godotwright rename res://player.gd res://actors/player.gd --write   # a file with its .uid and .import, and every reference
```

`rename` (MCP: `godot_rename`) renames a function, signal, variable, class_name, autoload, input action, group or node
everywhere, or moves a `res://` file. It shows the plan first, writes all or nothing with `--write` (MCP:
`write: true`), and `godotwright undo` takes it back. What follows a rename:

- **A node:** its name in `[node]` headers, `parent=`, `[editable path=]`, connections and NodePath values
  (`remote_path = NodePath("../Guard")`), also in other scenes that reach it through an instance (`from="Player/Gun"`).
  Animation tracks and other NodePaths stored in resources that name it are listed as CHECK BY HAND. A node of an
  addon's scene keeps its name and its paths. A node named after its class (`Sprite2D`, `Timer`) is renamed without
  touching the class in code (`var sprite: Sprite2D = $Sprite2D`).
- **An `@export var`:** the values scenes and resources saved for it (`stats = ExtResource(...)` in a scene,
  `damage = 1` in a `.tres`, also for scripts that extend it, and its `node_paths=` entry). Without them Godot drops
  the saved values on load.
- **An input action, a group, a class_name:** `InputEventAction` shortcuts, project.godot's `[global_group]`, and the
  `script_class=` header of the class's `.tres` files.
- **Strings in code** change only where Godot looks the name up: for code `call("attack")`, `connect`, `emit_signal`,
  `set`, `get`, `has_method(&"attack")`, `Callable(...)` and the like (not `dict.get("speed", 1.0)`, a Dictionary's);
  for an input action `Input`, `InputMap` and `InputEvent` calls and `.action =`; for a group the group calls of `Node`
  and `SceneTree`; for a node `get_node`, `has_node`, `find_child`, `NodePath(...)`, `^"..."` and paths
  (`"Player/Gun"`, `"%Gun"`). Other strings equal to the name (`anim.play("attack")`, `print("attack")`,
  `{"attack": 3}`, `is_class("Timer")`) are listed as CHECK BY HAND. A rename of a name never changes a `res://` path.
- **Godot's members stay Godot's:** a use on a receiver whose type is a Godot class with a member of that name
  (`anim.play("run")` on an `AnimationPlayer`, `$Audio.play()`, a bare `play()` in a script that extends
  `AudioStreamPlayer`) is not renamed and is listed; one on an untyped receiver that a Godot class could answer is
  renamed and listed.
- **Refused** when the new name is taken: by a definition, an autoload or an input action, and for a node by a sibling
  (also one an instanced or inheriting scene adds under the same parent). With `--write`, every file is checked
  against `protect` first, so a protected one leaves the project as it was.
- **A file:** its `.uid` and `.import` move with it, and every reference follows: `ext_resource` paths (a relative
  path stays relative and points at the new place, also when the scene itself moves: `path="flight.gd"` becomes
  `"../scripts/flight.gd"`, #248), `res://` strings in code and settings, GDScript's relative `preload("x")` and
  `extends "x"` (from the script's folder) and `load("x")` (from `res://`), and `res://` paths saved as strings
  (`@export_file` values). A new path outside the project (`res://../x.gd`) is refused, so no file leaves the project
  where `godotwright undo` cannot bring it back. A file of any size can be moved back by `undo`: a move is recorded
  as a move, and undone after a check that the file is unchanged.

A name declared in C# goes through the C# language server first; see [C# projects](#c-projects). A file already moved
outside the editor (`git mv`, an IDE) is a job for [`uid sync`](#keep-uid-files-in-sync).

## Scene structure

`godotwright scene` (MCP: `godot_scene_edit`) also changes the structure of a `.tscn`. Like the other scene edits,
each one is a dry run until `--write`, touches only the lines of that change and can be undone with `godotwright undo`.

| Command | MCP `op` | What it does |
| --- | --- | --- |
| `scene create <scene> <type> [name]` | `create_scene` | a new scene with a root node and a fresh uid (`--script` attaches one); never overwrites a file |
| `scene rename <scene> <node> <name>` | `rename_node` | renames a node; its children, connections, `[editable]` entries and NodePath values follow. Scripts that name the old path are listed, not changed |
| `scene move <scene> <node> [parent]` | `move_node` | moves a node with its children under another parent, or to another place among its siblings (`--index`, `--after`) |
| `scene duplicate <scene> <node> <name>` | `duplicate_node` | copies a node with its children; the copy shares the original's sub-resources, as Duplicate in the editor does |
| `scene groups <scene> <node> [groups...]` | `set_groups` | sets the whole list (`--none` for no groups), or `--add` and `--remove` |
| `scene add-many <scene> <nodes>` | `add_nodes` | several nodes at once, all or nothing: a JSON list (or a `.json` file) of `{"parent", "name", "type" or "instance", "props", "script"}`, in order, so a later node can be the child of an earlier one |

```text
$ godotwright scene move scenes/main.tscn SpawnTimer Floor
scene move SpawnTimer under Floor (dry run: add --write to apply)
res://scenes/main.tscn
    17  - [node name="SpawnTimer" type="Timer" parent="."]
        - wait_time = 0.5
        - autostart = true
        -
    27  + [node name="SpawnTimer" type="Timer" parent="Floor"]
        + wait_time = 0.5
        + autostart = true
        +
    32  - [connection signal="timeout" from="SpawnTimer" to="." method="_on_spawn_timer_timeout"]
        + [connection signal="timeout" from="Floor/SpawnTimer" to="." method="_on_spawn_timer_timeout"]
warning: no script names "SpawnTimer" in a way Godotwright can see; paths built in code are not found, so check with godot_usages SpawnTimer when in doubt
```

Run on 433 real scenes: 3,956 steps, 0 failures (each result parses and its references resolve). The results have not
been loaded in Godot yet.

`scene set` on an exported node (`@export var target: Node2D`, or an `Array[Node2D]`) takes a node path from the node
(`../Floor`) and writes it with `node_paths=` in the node's header, as the editor does, so Godot assigns it on load;
`null` clears a single node, and `null` or `[]` empties an Array of nodes (`targets = []`, an Array is never null);
`add_nodes` sets a script's exports after it attaches the script. `add_node` refuses a name the parent already has
through its instanced scene, a copy or rename never leaves two nodes with one `%unique` name, and renaming or moving a
SubViewport updates the `ViewportTexture` that shows it (its `viewport_path`). After a rename, move or remove, the
scripts that name the node are listed, also on a line that names its class too (`var s: Sprite2D = $Sprite2D`).

## Format GDScript

`godotwright format` (MCP: `godot_format`) formats GDScript the way the official style guide writes it: tabs, spaces
around operators and after commas, two blank lines around functions. It changes whitespace only. Lines are never
joined or wrapped, and strings, comments and node paths stay byte for byte. A guard compares the tokens before and
after: when they differ, the file is left alone. A file that is not valid GDScript is skipped with the reason.

```sh
godotwright format                    # what would change in every .gd file of the project; nothing is written
godotwright format --diff scripts/    # a unified diff of every change
godotwright format --write            # write the formatted files
godotwright format --check            # for CI: write nothing, exit 1 when a file would change
```

| Option | What it does |
| --- | --- |
| `[files...]` | scripts or folders to format (default: every `.gd` file of the project) |
| `--path <dir>` | project directory, or any path inside it |
| `--check` | write nothing; list the files that would change and exit with 1 when there are any |
| `--diff` | print a unified diff of every change |
| `--write` | write the formatted files |
| `--include-addons` | also format `res://addons/` |
| `--json` | print the result as JSON |

```text
$ godotwright format --diff scripts/extra.gd
format: would format 1 of 1 script
  res://scripts/extra.gd (1 line)

--- a/scripts/extra.gd
+++ b/scripts/extra.gd
@@ -1,5 +1,6 @@
 extends Node2D
 
+
 func _ready() -> void:
 	var t = OS.get_ticks_msec()
 	print(t)
Next: nothing was written; write: true (--write) formats them, diff: true (--diff) shows the changes first.
```

Run on 12,472 real scripts: 11,365 changed, 0 guard refusals, 0 not stable on a second run, 28 skipped (patch files
and files with conflict markers or broken brackets). The formatted scripts have not been loaded in Godot yet; the
token guard is what says the code is the same.

## Metrics: complexity, signal flow, statistics

`godotwright metrics` (MCP: `godot_metrics`, `op` `complexity`, `signals` or `stats`) gives numbers about the project
from its files.

```sh
godotwright metrics complexity --threshold 10   # every function with a grade; the ones above the threshold first
godotwright metrics signals --mermaid           # the signal flow as a mermaid flowchart
godotwright metrics stats                       # scripts, scenes, lines, typed-ness, the heaviest scenes
```

All three take `[path]`, `--limit <n>` (how many entries each list shows), `--addons` (also count `res://addons/`),
`--base`, `--base-files` and `--json`. `complexity` adds `--threshold <n>` (default 10), `signals` adds `--mermaid`.

- **complexity**: cyclomatic complexity per GDScript function (1 + `if`, `elif`, `for`, `while`, `and`, `or`, ternary
  `if`, `match` arms), a grade (A 1-5, B 6-10, C 11-20, D 21-30, E 31-40, F 41+), its lines and nesting depth.
- **signals**: every signal, who emits it and who connects to it, and three lists of what is a bug: declared but
  never emitted, emitted but never connected, connected to a method that does not exist.
- **stats**: scripts, scenes, resources, shaders and assets by kind, lines of GDScript (code, comment, blank),
  typed-ness, the biggest scripts and the heaviest scenes.

```text
$ godotwright metrics signals
signals: 3 declared, 2 built-in in use, 3 emits, 4 connections; 0 never emitted, 1 never connected, 0 missing methods
emitted but nobody listens (no connection, no await):
  res://scripts/player.gd:6  health_changed
signals (emit = who sends it, -> = who receives it):
  score_changed(new_score: int)  res://autoload/game_state.gd:4
    emit res://autoload/game_state.gd:9
    -> hud.set_score()  [code res://scripts/main.gd:11, from GameState]
  died  res://scripts/player.gd:5
    emit res://scripts/player.gd:52
    -> res://scripts/main.gd._on_player_died()  [scene res://scenes/main.tscn:27, from Player]
```

## TileMap cells

`godotwright tilemap` (MCP: `godot_tilemap`) reads and changes the cells of a TileMapLayer in a `.tscn`, without
Godot. Sources and atlas coordinates are checked against the TileSet, and nothing is written without `--write`.

```sh
godotwright tilemap read level.tscn Ground                    # used rect, tiles in use, a text map, the cells
godotwright tilemap set level.tscn Ground 0,0=0:1,0 1,0=0:1,0 --write   # cells as x,y=source:atlas_x,atlas_y[:alternative]
godotwright tilemap fill level.tscn Ground 0,0,10,2 0:1,0 --write       # a rect: x,y,width,height
godotwright tilemap erase level.tscn Ground --rect 0,0,4,1 --write      # or cells: 2,0 3,0
godotwright tilemap clear level.tscn Ground --write
```

Each subcommand takes `--write`, `--json` and `--project <path>` (for a `res://` scene path). Put `--` before
positions that start with a minus.

```text
$ godotwright tilemap read level.tscn Ground
tilemap res://level.tscn Ground: 8 cells, used rect (0, -1) 6x2, numbers, format 0
tile_set res://tiles.tres: source 0 (atlas): 0,0 1,0
tiles:
  # source 0 atlas 0,0  x6
  A source 0 atlas 1,0  x2
map (top left is 0, -1; . is empty):
  ..A..A
  ######
```

A tile the TileSet does not have is refused: `source 0 of res://tiles.tres has no tile at atlas 7,7; nearest: 1,0 0,0`.
Tested on fixtures; the written scenes have not been loaded in Godot yet.

## Animations

`godotwright animation` (MCP: `godot_animation`) reads and writes the animations of an AnimationPlayer in a `.tscn`
(or an AnimationLibrary or Animation `.tres`), without Godot. Track paths and properties are checked against the
scene and the project's Godot version, and nothing is written without `--write`.

```sh
godotwright animation read hero.tscn
godotwright animation create hero.tscn run --length 0.5 --loop linear --write
godotwright animation add-track hero.tscn run Sprite2D:position --keys '[{"time":0,"value":"Vector2(0, 0)"},{"time":0.5,"value":"Vector2(40, 0)"}]' --write
godotwright animation set-key hero.tscn run 0 0.25 'Vector2(20, -8)' --write
godotwright animation set hero.tscn run --length 1.0 --loop pingpong --write
```

| Subcommand | What it does |
| --- | --- |
| `read <file>` | the animations with their length, loop mode, tracks and keys |
| `create <file> <name>` | a new animation in the player's library (made when the player has none): `--length`, `--loop none\|linear\|pingpong`, `--step` |
| `add-track <file> <animation> <path>` | a value or method track: `--keys <json>`, `--type value\|method`, `--interp nearest\|linear\|cubic`, `--update continuous\|discrete\|capture` |
| `set-key <file> <animation> <track> <time> <value>` | set the key at a time (a new key when there is none) |
| `remove-key`, `remove-track`, `remove` | remove a key, a track (the tracks after it move up one number) or an animation |
| `set <file> <animation>` | the length, loop mode or step |

All take `--player <node>` (not needed when the scene has one AnimationPlayer), `--library <name>`, `--project <path>`,
`--json` and `--write`.

```text
$ godotwright animation read hero.tscn
animation res://hero.tscn AnimationPlayer (paths from .): 1 animation
run  length 0.5  loop linear  1 track
  0 value Sprite2D:position linear continuous  0: Vector2(0, 0)  0.25: Vector2(20, -8)  0.5: Vector2(40, 0)
```

A track to a node that is not there is refused with the nearest name. Tested on fixtures; the written animations
have not been played in Godot yet.

## New projects, scripts and shaders

`godotwright new` (MCP: `godot_new`, `op` `project`, `script` or `shader`) makes new files without Godot.

```sh
godotwright new project my-game --kind 3d --merge-driver --mcp
godotwright new script res://player/player.gd --template character_2d
godotwright new script res://player/Player.cs --template character_3d    # a file that ends in .cs gets the C# form
godotwright new shader res://fx/tint.gdshader --kind canvas_item --dry-run
```

| Command | Options |
| --- | --- |
| `new project <dir>` | `--name`, `--kind 2d\|3d\|ui` (the main scene's root; default `2d`), `--renderer forward_plus\|mobile\|gl_compatibility`, `--merge-driver` (the `merge=godotwright` lines in `.gitattributes`), `--mcp` (a `.mcp.json` that starts the MCP server), `--dotnet` (a C# project: also `<Name>.csproj` and `<Name>.sln`), `--force` (a folder that is not empty; files that are there are never overwritten), `--json` |
| `new script <file> [path]` | `--template` (GDScript: `node`, `character_2d`, `character_3d`, `area_trigger`, `state_machine`, `autoload`, `resource`, `ui_control`, `test_gut`, `test_gdunit4`; C#: `node`, `character_2d`, `character_3d`, `area_trigger`, `autoload`, `resource`, `ui_control`), `--class-name`, `--base <class>` (node template), `--dimension 2d\|3d` (area_trigger), `--dry-run`, `--json` |
| `new shader <file> [path]` | `--kind canvas_item\|spatial\|particles\|sky\|fog`, `--dry-run`, `--json` |

A new project holds `project.godot` (with the settings the project manager of your Godot, 4.7 or 4.8, writes; CI compares it with what the engine saves: the window stretches,
mode `canvas_items` and aspect `expand`; Jolt Physics; Direct3D 12 on Windows), `main.tscn` with `main.gd`,
`icon.svg`, Godot's `.editorconfig` (UTF-8), `.gitignore` and `.gitattributes`. The GDScript templates are typed and
clean in `godotwright review`:

```text
$ godotwright new script res://enemy/enemy.gd --template character_2d --dry-run
new script res://enemy/enemy.gd (character_2d) (dry run: nothing written): extends CharacterBody2D
input actions it reads: move_left, move_right, jump

extends CharacterBody2D

@export var speed: float = 300.0
@export var jump_velocity: float = -400.0
...
```

The C# templates and the generated `.csproj` and `.sln` build with 0 errors and 0 warnings (dotnet 8.0.134, Godot.NET.Sdk 4.7.2).
The `.csproj` is byte for byte what Godot 4.7.2's own generator writes: `Godot.NET.Sdk/4.7.2`, `net8.0` with Godot's
`net9.0` line for Android, and a `RootNamespace` only when the name is not one, by Godot's rules ("Space Game" is
`SpaceGame`).

## Export presets and translations

`godotwright preset` (MCP: `godot_preset`) edits `export_presets.cfg` without the editor; nothing is written without
`--write`.

```sh
godotwright preset list
godotwright preset add "Windows Desktop" --export-path build/game.exe --exclude "tests/*" --write
godotwright preset set Linux --set export_path=build/game.x86_64 --option binary_format/embed_pck=true --write
godotwright preset remove Linux --write      # the presets after it move down one number, as Godot needs them
```

`preset add <platform>` takes Windows Desktop, Linux, macOS, Web, Android or iOS, and `--name`, `--export-path`,
`--runnable` / `--no-runnable`, `--export-filter all_resources|scenes|resources|exclude|customized`, `--include`,
`--exclude` and `--option key=value` (repeatable). Only the keys given are written: Godot fills in the platform's
other options with their defaults when it loads the file.

```text
$ godotwright preset list
export presets: 1 in res://export_presets.cfg
  0 "Linux" Linux runnable filter=all_resources path=build/game.x86_64 options=0
```

`godotwright translations` (MCP: `godot_translations`) registers translation files and checks a CSV against the
project.

```sh
godotwright translations list                       # registered files, and CSV and PO files that are not
godotwright translations add res://text.csv --write # a CSV adds one .translation per locale, a .po or .translation itself
godotwright translations remove res://text.csv --write   # out of the setting; the file itself stays
godotwright translations check res://text.csv       # keys tr() or scenes use that it lacks, keys nothing uses, empty cells
```

```text
$ godotwright translations check res://text.csv
translations check res://text.csv: 2 keys, locales en, nl: 0 missing, 2 unused, 1 empty cell
  unused: HELLO, BYE
  empty in nl: BYE
note: unused means: no script string and no scene or resource text is exactly that key; keys kept in JSON or other data files are not seen
```

The `.translation` files of a CSV are named as Godot's importer names them, after the locale standardized the way
Godot's TranslationServer does it: a header `pt-BR` gives `text.pt_BR.translation`, `zh-CN` gives `text.zh_CN`, and
`en_us` gives `text.en` (a country in lower case is no country to Godot). `?context` and `?plural` columns in any
case, and `?pluralrule` rows, are read as Godot reads them.

## C# projects

A Godot 4 .NET project is read from its files, like a GDScript one.

- **`scan`** (`godot_scan`): C# scripts are in the project map with their classes (partial classes and base classes
  resolved), `[Export]` properties, `[Signal]` delegates, methods and what they load.
- **`usages`, `deps` and the scene edits**: C# files count. A scene connection to a C# method is checked.
- **`review`** (`godot_review`): four rules for what Godot only reports at build time or never.

  | Rule | Severity | What it finds |
  | --- | --- | --- |
  | `api/csharp-not-partial` | error | a script class that is not `partial` (Godot 4's source generators add to every class that derives from a Godot class) |
  | `api/csharp-class-name` | error | a class name that differs from the file name (`Player.cs` holds class `Player`) |
  | `api/csharp-signal-name` | error | a `[Signal]` delegate whose name does not end with `EventHandler` |
  | `api/csharp-callback` | warning | an engine callback Godot never calls, because it is not an override with its C# name and parameters (`public override void _Ready()`) |

- **`check`** (`godot_check`): when the project has a `.csproj` and `dotnet` is on PATH, it runs `dotnet build` and
  reports the compiler's errors and warnings by file and line. Without `dotnet` it says the C# code was not built
  (install the .NET SDK 8 or later); the review still checks the C# files.
- **`new`** (`godot_new`): C# script templates, and `new project --dotnet`.

- **`code`** (`godot_code`): a `.cs` file is answered by the C# language server
  [csharp-ls](https://github.com/razzmatazz/csharp-language-server) (MIT), with the same ops as GDScript:
  `diagnostics` (the compiler's own, with its codes, also for unsaved code), `hover`, `definition`, `references`,
  `symbols` and `completion`. It needs no Godot and no editor. You install it yourself; Godotwright never does:

  ```sh
  dotnet tool install --global csharp-ls                    # the newest, for the newest .NET SDK
  dotnet tool install --global csharp-ls --version 0.16.0   # with the .NET 8 SDK
  ```

  Without it the answer names the command for your .NET SDK, and every other tool keeps working. The project must
  have been built or restored once (`godotwright check` does that). One server per project stays warm in the MCP
  server, with the same idle stop as the GDScript one; C# files changed on disk are told to it before every call, and
  a changed `.csproj`, `.sln` or restore starts it again. It knows the names Godot's source generators make
  (`SignalName.X`). Ran with csharp-ls 0.16.0 on dotnet 8.0.134 and Godot.NET.Sdk 4.7.0; newer csharp-ls releases
  need .NET 9 or later and were not run. `csharp-ls` is found in `$CSHARP_LS`, on PATH, then in `~/.dotnet/tools`.

- **`rename`** (`godot_rename`): a name declared in C# (a class, method, property, field or `[Signal]` delegate, named
  with or without `EventHandler`) is renamed in this order, shown first and written with `--write`, all or nothing,
  through the journal (`godotwright undo`):
  1. the C# code, by the language server's own rename. Never as text: without csharp-ls the rename is refused with
     the install command, and nothing changes;
  2. the names Godot's source generators make for it (`SignalName.X`, `EmitSignalX`, the signal's event,
     `MethodName.X`, `PropertyName.X`). These are found by the compiler: the renamed code is given to the server, and
     where it now reports that the old name does not exist, the new one is written;
  3. scenes and resources: a `[connection]` to the method, a `[connection]` of the signal, and the exported property
     stored on a node or resource. Only where the script is that class, a class that inherits from it, or an instance
     of a scene with it; another class with a member of the same name is left alone;
  4. GDScript that uses the member. Godot keeps the names of a C# script's own members as they are written
     (`node.TakeDamage()`, `node.HealthChanged.connect(...)`; snake_case is only for the engine's API), so the same
     name is renamed there. When GDScript declares that name itself, its uses are listed to check by hand instead;
  5. for a script class: the file (a C# script class has the name of its file), its `.uid` file and every path to it.

  A C# string that holds the old name (`Call("TakeDamage")`) is listed as CHECK BY HAND. When the compiler would
  report an error after the rename (the new name is taken in another part of the class), the plan shows it as
  `WOULD NOT COMPILE` and a write is refused. A method with overloads and an override of an engine callback are
  refused. Ran against csharp-ls 0.16.0: a signal, a method, a property and a script class renamed in a generated
  project, `dotnet build` clean after each, the scene still running in the .NET build of Godot 4.7.2, and undo
  bringing everything back. Not tested: nested classes, generic classes, and a project with several `.csproj` files.

- **`format`** (`godot_format`): `.cs` files are formatted by `dotnet format` on the project's `.sln` or `.csproj`,
  restricted to the requested files (`--include`), with the project's own `.editorconfig`. Without one, `dotnet
  format` indents with four spaces where Godot's templates use tabs; every new project gets Godot's `.editorconfig`,
  and with `--dotnet` it also sets `indent_style = tab` for `*.cs`, so the templates are clean as they are. Without
  `--write` (and with `--check`) it runs `dotnet format --verify-no-changes` and lists the files and how many lines
  would change. With `--write` the promise of the GDScript formatter holds, that the meaning cannot change: the
  outline of every changed file (classes, members, signals, methods, the calls that name nodes, files, signals and
  actions, and every string literal) must be the same as before, and when the project has a `.csproj` it is built; a
  file whose outline differs, or that the build reports an error in, is put back and reported as skipped with the
  reason. When the project does not build anyway, nothing is kept, because the build could not check it. Writes go
  through the journal. Without `dotnet` the C# files are skipped with that reason and GDScript is formatted as before;
  without a project file only whitespace is formatted (`dotnet format whitespace --folder`). One run takes about 8 s
  on a small project. Ran with dotnet 8.0.134 on a generated project; not run on a large project, or with an
  `.editorconfig` that turns on style rules.

- **`migrate`** (`godot_migrate`): Godot 3 C# is rewritten for Godot 4 where the change is mechanical and certain, and
  the rest is listed as a TO DO with its line, as for GDScript. It needs no compiler. What it rewrites: script classes
  (and the classes around them) become `partial`; `[Signal] delegate void Hit()` becomes `HitEventHandler`, and
  `nameof(Hit)` and `EmitSignal("Hit")` become `SignalName.Hit` where the signal is declared in the class or a base
  class of the project; `Connect("s", target, nameof(M))` (also with `"M"`, `Disconnect` and `IsConnected`) gets `new
  Callable(target, nameof(M))`; `Godot.Object` is `GodotObject`; classes, methods and properties from Godot's own
  rename table, in their C# names of both versions (`Spatial` to `Node3D`, `Instance()` to `Instantiate()`,
  `Mathf.Deg2Rad` to `DegToRad`, `HTTPRequest` to `HttpRequest`); `_Process(float delta)` takes a `double` and the
  body keeps computing with `(float)delta`; `velocity.x` is `velocity.X`; `OS.GetTicksMsec()`, `Engine.EditorHint` and
  the like move where the move is one to one, and `JSON.Print(x)` is `Json.Stringify(x, "", false)` (Godot 4 sorts the
  keys unless told not to); `PropertyHint.ExpRange`, `[Remote]` and `[Puppet]` on a method,
  `GetTree().IsNetworkServer()`, the `network_peer_connected` signals (also in `ToSignal(GetTree(), ...)`) and
  `idle_frame` (now `process_frame`) get their Godot 4 form; `follow.Offset` is `Progress` where `follow` is declared
  as a `PathFollow2D` in the file. The `.csproj` gets `Godot.NET.Sdk/4.7.2`, `net8.0` and `EnableDynamicLoading`.
  `AddForce(offset, force)` of a 2D body is `AddConstantForce(force, offset)` and of a 3D one `ApplyForce` where the
  file says which body it is, and `ApplyImpulse(Vector2.Zero, j)` is `ApplyImpulse(j)` (any other pair gets a TO DO).
  `MoveAndCollide(m, true, true, false)` loses the two flags Godot 4 dropped and keeps test-only, and Godot 3's
  `Texture` as a type is `Texture2D`. A receiver's type is read from the file: a declaration, `GetNode<T>`, a cast,
  `new`, `value` in a property's setter (the property's type) and member chains (`t.spatialPosition.x` through the
  project's own classes). A name the project declares itself is left alone. TO DOs cover what cannot be decided from
  the text: `MoveAndSlide` with arguments, `[Master]`, `RpcUnreliable` and `Rset`, an RPC attribute on a field or
  property (Godot 4's `[Rpc]` is for methods only), the SceneTree signals `screen_resized`, `files_dropped` and
  `global_menu_action`, `OS.WindowSize` and its relatives, `new File()`, a `.x` whose type is not known while the
  project has an `x` of its own, and the `Variant` that Godot's untyped `Dictionary` and `Array` now hold.

  Then the migrated C# is built on a temp copy of the project's C# (the project gets no `obj/`, and nothing is written
  without `write`), and every compiler error left is a TO DO on its line (`does not build in Godot 4 yet: ...`), with
  a closing line `C#: trial build of the migrated code: ...`. Without the .NET SDK that line says it was not built.

  Tested on the five official Godot 3 C# demos (`mono/` on the 3.x branch of godot-demo-projects, 29 files), migrated
  with `--include-addons` and built with dotnet 8.0.134 against Godot.NET.Sdk 4.7.2:

  | Demo | After `migrate --write` | TO DOs |
  | --- | --- | --- |
  | `dodge_the_creeps` | builds | 0 |
  | `pong` | builds | 0 |
  | `multiplayer_pong` | 5 errors, each a TO DO (`CompressionMode`, `RpcUnreliable`) | 8 |
  | `2.5d` | 1 error, a TO DO: `MoveAndSlide(velocity)` | 33 |
  | `android_iap` | 31 errors, each a TO DO (the `Variant` in Godot's collections: 27 are the cases of `switch` statements) | 40 |

  "Builds" means the C# compiles against Godot 4's API; the scenes and `project.godot` of these demos are still Godot
  3 files (Godot's `--convert-3to4` does those), so none of them was run. `test/integration/migrate-csharp.test.ts`
  builds a migrated sample, and the demos when `GODOT3_MONO_DEMOS` points at that folder. The rules are quiet
on the official `mono/` demos and two public C# projects (about 650 files). The build ran for real: a generated
project with every C# template builds clean with dotnet 8.0.134 and Godot.NET.Sdk 4.7.2, and a scene with a C# script
ran in the .NET build of Godot 4.7.2. The check builds with `--no-incremental` (an up-to-date build would report no
warnings) and in English, and restores NuGet packages only when the project was never restored.

## The open editor (optional addon)

Godotwright works on files and on headless Godot runs, with no editor plugin. `godotwright editor` (MCP:
`godot_editor`) is the optional part that reaches the open editor, through a small addon that listens on 127.0.0.1
with a new token every start.

```sh
godotwright editor install            # copy the addon to res://addons/godotwright_bridge/ and enable it (journaled)
godotwright editor status             # is the addon running, and what the editor has open
godotwright editor errors             # errors and warnings the editor logged (Godot 4.5+)
godotwright editor reload_scene       # show a scene you edited on disk in the editor
godotwright editor play               # run the game from the editor; `editor stop`
godotwright editor uninstall
```

| Kind | Ops |
| --- | --- |
| look | `status`, `selection`, `tree` (the edited scene as the editor has it, unsaved changes included), `inspect`, `errors`, `is_scanning` |
| act | `open_scene`, `select`, `edit_node`, `save_scene`, `save_all`, `reload_scene`, `close_scene`, `filesystem_scan`, `reimport`, `play`, `stop`, `screenshot` |
| edit the open scene | `set_property` (`{path, property, value}`; value as Variant text: `"Vector2(1, 2)"`), `add_node` (`{parent?, type? or scene?, name?, properties?}`), `remove_node` (`{path}`), `rename_node` (`{path, name}`): each one undo step in the editor, named in the answer; the scene stays unsaved until `save_scene` |

`editor install` takes `--no-enable` (only copy the files; enable the plugin yourself in Project Settings > Plugins)
and `--json`. Every op takes `--args <json>` (its arguments, for example `editor open_scene --args '{"path": "res://main.tscn"}'`),
`--json` and `--timeout <seconds>`. There is no code execution through the bridge. Scenes that are not open are edited
in the files (`godot_scene_edit`), and `reload_scene` shows the result. A read-only server allows only the looking
ops. Without the addon:

```text
$ godotwright editor status
addon: not installed (godotwright editor install)
editor: the editor is not running or the addon is not enabled: install it with `godotwright editor install` and enable it in Project Settings > Plugins
```

The addon runs in a headless Godot 4.7.2 editor in an integration test (the looking ops, open, close, reload,
reimport, the edit ops and save_scene); `play`, `stop` and `screenshot` ran in an editor with a window (Linux). Not
proven yet: Windows and macOS. Every engine method it calls is also looked up in the bundled
class reference by a test. How it talks, every op and the manual test: [editor-bridge.md](editor-bridge.md).

## Look, tune, capture and the live game

```sh
godotwright look [path] [--scene res://x.tscn] [--target scene|session|live] [--expect "<claim>"]... [--node <glob>]...
                 [--renderer compat|project] [--update-baseline] [--no-shadows] [--json]
godotwright session start --render [--renderer compat|project]
godotwright capture [path] [--scene ...] [--fps 30] [--seconds 3] [--input "<timeline>"] [--no-video] [--json]
godotwright live install|uninstall [path]
godotwright live status|inspect|perf|shot|input [path] [--instance <pid>] [--json]
```

MCP: `godot_look`, `godot_tune`, `godot_capture` (the `look` set) and `godot_live` (the `live` set). `godot_look`
judges a frame with an ID pass, silhouettes and a render without shadows, and returns a 0-100 score, verdicts per
object and an annotated picture; `godot_tune` tries values in a session that draws or in the live game and saves the
ones you keep; `godot_capture` records with Movie Maker (contact sheet, pops, loudness, an mp4 with ffmpeg);
`godot_live` reaches the game the user runs with F5 through an optional addon. Everything, with what is tested and
what is not, is in [look-and-live.md](look-and-live.md).

## Feel, sound and playtest

```sh
godotwright feel [path] [--actor <scene-or-node>] [--scene ...] [--genre <genre>] [--probe <probe>]... [--tile <n>]
                 [--left/--right/--jump/--hit <action>] [--display] [--save <name>] [--json]
godotwright sound scan|measure|generate|wire [path] [--file <res>]... [--render] [--preset <p>] [--seed <n>]
                 [--param name=value]... [--out <res>] [--scene ... --name ... --stream ... --function ... --after ...] [--write] [--json]
godotwright playtest [path] [--op run|plan|replay] [--scene ...] [--goal <goal>]... [--reach up,across] [--input ...]
                 [--save <name>] [--shrink] [--json]
```

MCP: `godot_feel`, `godot_sound` and `godot_playtest` (the `playfeel` set). `godot_feel` puts the actor in an arena and
measures latency, acceleration, the jump arc, coyote time and jump buffer in frames, the camera and hit-stop against a
genre's ranges or `.godotwright/feel.json`; `godot_sound` finds silent gameplay events and broken players, measures
sound files as game sounds, generates seeded sound effects and wires them to an event; `godot_playtest` plays a 2D
level to its goals with the real controls and reports completable, stuck spots and soft locks with a map. Exit code 1
when a metric is off target, a sound problem is found or a level cannot be finished. Everything, with what is tested,
is in [feel-sound-playtest.md](feel-sound-playtest.md).

## Assets and the auto-loop

```sh
godotwright asset check <file.glb> [--archetype <text>] [--contract <file>] [--lod-triangles <n>] [--max-surfaces <n>] [--json]
godotwright asset fix <file.glb> [--rule <id>]... [--write] [--no-reimport] [same options as check]
godotwright check [path] --look        # after the check, render the scene once and add godot_look's score
```

MCP: `godot_asset` (in the `model` set). `op check` (no Godot) finds a model Godot will import at the wrong scale
(`asset/scale`, a centimetre export is 100 times too big), with the origin off the bottom centre (`asset/pivot`), facing
+Z or -Z (`asset/forward-axis`, info), without collision (`asset/no-collision`, info), with LOD generation off on a heavy
mesh (`asset/no-lod`) and with many surfaces or duplicate materials (`asset/draw-calls`). `op fix` writes the `.import`
(`nodes/root_scale`, `meshes/generate_lods`, `generate/physics` per mesh node) and moves the origin in the glTF JSON,
keeping the binary chunk byte for byte: a dry run unless `write: true`, journaled, then reimported. Exit code 1 on
errors or warnings.

The auto-loop: with the hooks, an edit of a `.gd`, `.tscn`, `.tres` or `.gdshader` file while the game runs with the
live addon freezes the game before the edit and, after it, reloads the script (or names the restart a scene needs),
lets the game run and sends back what changed: new errors (they block), the pixels that changed and where, p95 frame
time, draw calls, video memory and nodes. Silent when nothing changed; 3 s budget; fails open. A running
`godot_session` stands in without pixels. Off with `"live": {"loop": "off"}` in `godotwright.json` or
`GODOTWRIGHT_LIVE=0`. Rules, thresholds and what was tested: [assets-and-loop.md](assets-and-loop.md).

## The errors of a game the user ran (F5/F6)

```sh
godotwright logs                      # the newest run: errors and warnings with file:line, call chain and lessons
godotwright logs --since <cursor>     # only what was logged after the cursor the last call printed
godotwright logs --wait 30            # wait up to 30 s for the first error; --follow keeps printing them
godotwright logs --where              # where user:// and the log are, and the settings that decide it
```

`logs` (MCP: `godot_logs`) reads the log file the game writes itself, so it sees what Debugger > Errors shows without
the editor's UI, the addon or the editor's language. A game started from the editor is its own process; Godot logs to
`debug/file_logging/log_path` (default `user://logs/godot.log`) when `debug/file_logging/enable_file_logging` is on,
which its `.pc` override makes the default on Windows, macOS and Linux. The editor itself writes no such log.

- user:// is worked out as Godot does it: `application/config/name` cleaned as `OS::get_safe_dir_name` cleans it
  (`: * ? " < > | / \` become `-`, trailing periods go), or `use_custom_user_dir` with `custom_user_dir_name`, under
  `%APPDATA%` (Windows), `~/Library/Application Support` (macOS) or `$XDG_DATA_HOME`, else `~/.local/share` (Linux),
  in `Godot/app_userdata/` (`godot/` on Linux). Feature overrides (`name.windows`), `override.cfg` and a `--log-file` in
  `editor/run/main_run_args` count. On Linux, when no log is there, the sandbox of a Flathub editor
  (`org.godotengine.Godot` or `org.godotengine.GodotSharp`) is looked in too: Flatpak sets `XDG_DATA_HOME` to
  `~/.var/app/<app id>/data` for it, and the game it starts writes `~/.var/app/<app id>/data/godot/app_userdata/<name>`
  (`--where` says so). `--user-dir` (MCP: `user_dir`) names the folder when the game runs elsewhere.
- Each run empties the log; with `max_log_files` above 1 Godot first copies it to `godot<date>T<hh.mm.ss>.log`. The
  cursor (`since`) holds the byte offset, a fingerprint of the bytes before it and the newest copy it knew, so the next
  call returns the rest of that run from its copy and then every newer run. Godotwright's own Godot runs (`check`,
  `play`, `session`, `test`, `perf`, `leaks`, `screenshot`, scenarios, export smoke runs) never write this log: they pass
  Godot `--log-file` with a temp file of their own (removed after the run), so they cannot rotate out the user's runs.
  Runs of older Godotwright versions in the log (their marker lines) are skipped.
- `godot_editor play` takes a cursor just before the game starts and returns it: until that game writes, the log is the
  run before it and is ignored. Pass it the `user_dir` you pass `godot_logs`, so the cursor is taken at that log; a
  cursor taken where there was no log at all still leaves out the runs written before it.
- A GDScript runtime error stops a game started from the editor in the debugger. Godot 4.5 and later print it, then
  break, so the error is in the log while the game waits. Godot 4.4 and older print it only when no debugger takes it
  (`modules/gdscript/gdscript_vm.cpp`), and a game started from the editor always has one (the editor passes
  `--remote-debug`), so that error is only in Debugger > Stack Trace, never in the log; engine errors, `push_error()` and `push_warning()` are logged on every version. When the
  run's first line (or else `application/config/features`) says Godot before 4.5 and the log has no such error, the
  answer says so (`--json`: `godot`, `script_errors_in_debugger_only` and a note) and points to the debugger,
  `godot_play` and `godot_session`, which report it.
- Each entry is `res://file:line`, the severity, the message, the function and the GDScript call chain (Godot 4.5 and
  later print it), with the lessons for the message, as `godot_session` errors have them. Only complete lines are read:
  an error block the game is still writing waits for the next call.
- When file logging is off for this project, the answer says so and names the setting to turn on
  (`debug/file_logging/enable_file_logging.pc`); it never says "no errors" for a log it could not read.

| Option | What it does |
| --- | --- |
| `--since <cursor>` (MCP: `since`) | only what the game logged after the cursor the last answer printed (`next: --since ...`) |
| `--wait <seconds>` (MCP: `wait_seconds`, up to 120) | wait this long for the first error or warning (default: read once) |
| `--follow`, `--duration <seconds>` | keep reading and print new errors as the game logs them, until Ctrl+C or for that long (CLI only); before the game's first run it waits for the log |
| `--user-dir <dir>` (MCP: `user_dir`) | the folder user:// is, when the game runs as another user, in WSL, in a container or in a Flatpak (a Flathub editor's sandbox is found by itself on Linux) |
| `--where` (MCP: `where`) | also print where user:// and the log are, and the settings that decide it |
| `--limit <n>` (MCP: `limit`) | errors and warnings to list (CLI default 40; MCP 20 on the cheap tier, 60 on premium) |
| `--json` | print the result as JSON |

The exit code is 1 when the game logged errors or the log cannot be read (MCP: an error result when it cannot be
read).

## Find leaks

```sh
godotwright leaks --scene res://chunk.tscn                  # 5 cycles of 60 frames: load, run, free; exit code 1 when anything grows
godotwright leaks --scene res://world.tscn --keep --input "10 press load_chunk; 40 press unload_chunk"   # keep the scene, replay input per cycle
godotwright leaks --cycles 10 --budget-objects 2 --json     # a budget per cycle for CI, JSON for scripts
```

`leaks` (MCP: `godot_leaks`) runs a scene headless in cycles. By default every cycle loads the scene, runs it for
`--cycle-frames` frames and frees it; one frame later, when queued frees have run, it snapshots the live objects.
`--keep` keeps the scene running and snapshots every `--cycle-frames` frames instead. The input timeline (`--input`, as
`play` takes it) replays inside every cycle, so a game that streams chunks on input can be cycled too. The first
`--warmup` cycles (default 1) are not counted: caches and first-time loads fill them.

For the counted cycles it reports the growth per cycle (a least-squares slope, counted as a leak only when it grows in at
least half of the cycles and never drops):

- **orphan nodes** (`Node.get_orphan_node_ids()`, children counted with their top node), grouped by class, script and
  scene, with the parent they were removed from, the code that makes them (`MeshInstance3D.new()`, a class_name or
  preload alias, `instantiate()` of a scene, an exported `PackedScene` property, a scene that instances it) and the
  `remove_child()` that dropped them;
- **nodes left in the tree** after the scene was freed (added to the root or an autoload), with where they hang;
- **objects that are not nodes** (objects minus nodes): Godot is run with `--verbose`, so at exit it names the classes
  still alive (`Object x5`) and the resources still in use, with the code that makes them; growth that is not on that
  list was freed only at exit, so a static var, autoload or cache holds it, and the growing containers are named;
- loaded resources, static memory, and the change since the last run of the same scene with the same mode, cycle length and input (`.godot/godotwright/leaks/`).

The verdict is `LEAKING` (exit code 1, an error result over MCP) when objects or orphan nodes grow more than the budget
per cycle (`--budget-objects`, `--budget-orphans`, default 0). With `--keep`, nodes that pile up in the tree are shown
but not counted, since spawning can be the design. Each kind of leak names its lesson. Not visible to it: objects
GDScript cannot list one by one (they show only as counts and at exit by class), and the call stack that made a node
(Godot does not record it; the creation sites come from the project's code). A site proven by its `remove_child()`
or found in the scene's own scripts is shown as `made at`; a class matched elsewhere in the project, or one of several
`remove_child()` calls, is shown as `maybe made at` / `maybe removed at`.

`check` names leaks too: when the run step ends with `ObjectDB instances were leaked at exit` or `resources still in use`,
it runs once more with `--verbose` and lists the classes (`MeshInstance3D x1, Object x1`) or resource paths.

## Debug: breakpoints, stepping and variables

```sh
godotwright debug --input "10 hold right 60"                    # stops at every script error, with what the variables held
godotwright debug --break "player.gd:42" --break "Player.take_damage if amount > 5" --eval "hp * 2"
godotwright debug --break "enemy.gd:30 log hp, target.position"  # writes the values down on every hit and goes on
godotwright debug --break "Player.jump" --follow 20 --into       # 20 lines one by one, with what each line changed
godotwright debug --break "Player.jump" --interactive            # a prompt for people: step, next, print, continue
```

`debug` (MCP: `godot_debug`) runs a scene headless under the debugger that is built into Godot: no editor, no change to
the code, no `print()` to take out again. At a stop it gives the line, the locals, the members and engine properties that
function uses, and the callers. At a script error it also names what on that line is null or a freed object, and what the
callers held. This is real output of `test/fixtures/debug`:

```text
error res://hero.gd:25 in aim(), frame 44: Attempt to call function 'look_at' in base 'null instance' on a null instance.
  25 | weapon.look_at(Vector2.ZERO)
  here: weapon is null
  locals: weapon = null
  called from res://hero.gd:21 in attack(): weapon = null
  called from res://main.gd:19 in _physics_process(): _delta = 0.0166667

line by line (5 lines):
res://hero.gd take_damage()
  11 | var blocked: int = armor["body"]   => blocked = 2
  13 | var left := amount - blocked   => left = 1
  14 | hp -= maxi(left, 0)   => hp = 9
```

- **A place** is a line (`player.gd:42`), a function in a file (`player.gd:take_damage`) or of a class
  (`Player.take_damage`). A line without a statement moves to the next one, and says so. A wrong place is an error before
  Godot starts.
- **`if <condition>`** counts only the hits where it is true; **`log <a, b>`** writes values down (40 rows) instead of
  reporting the stop. `--hits` changes how many: 3 stops per breakpoint by default.
- **Standing still between calls.** Over MCP, op `start` stops at the first breakpoint and waits. Then `step`, `next`,
  `out`, `continue`, `pause`, `look` (`level: 1` is the caller), `eval`, `break`, `clear` and `stop`. One game per
  project; it ends after 10 minutes without a call, and with the server. Headless frames go by as fast as they can, so
  a game without a stop reaches its last frame (36,000 by default) soon.
- **C# exceptions.** Use the .NET build of Godot and run `dotnet build` in the project so the Debug assembly and
  symbols match the source. Install [netcoredbg](https://github.com/Samsung/netcoredbg/releases) and put its folder
  on `PATH`. When the project contains C# scripts, `debug` attaches before loading the scene. An exception that
  escapes the game's C# code shows the source line, locals and callers. In an interactive session, use `look`,
  `eval` with a local name, or `continue`. Breakpoints and stepping are GDScript only.
- **Limits.** GDScript conditions, expressions and engine properties need Godot 4.4 or
  newer; in 4.3 it gives the locals and the script's own members. Expressions know locals, members and engine singletons,
  not class names, enums or assignments. Tested in Godot 4.3, 4.4.1, 4.7.2 and 4.8 on Linux.

Exit code 1 when the game had a script error.

## Which function takes the time

```sh
godotwright perf --scene res://level.tscn                 # adds the functions by itself when something is slow
godotwright perf --scene res://level.tscn --functions     # always; --no-functions never
```

When a scene is over its budget, slower than last time or has slow frames, `perf` (MCP: `godot_perf`) runs it a second
time with Godot's own script profiler and names the GDScript functions: time in the function itself and with what it
calls, calls per frame, its share, and its worst frame, with `file:line`. A slow frame names the function behind it.

```text
script functions, ms per frame (1.249 ms of script in 120 frames, measured with the profiler on, which slows calls down):
   83%  1.034 own, 1.034 with calls, 5 calls, worst 1.109 on frame 129  Swarm.find_nearest  res://swarm.gd:17
   17%  0.214 own, 0.214 with calls, 0.026 calls, worst 8.453 on frame 159  Swarm.rebuild  res://swarm.gd:24
```

The frame times in the report come from the first run, without the profiler. Time inside the engine (physics, navigation,
rendering) belongs to no script function; when no script is slow it says so.

## Look over a whole 3D world

```sh
godotwright world                                   # the main scene
godotwright world --scene res://levels/town.tscn --frames 300   # a world that code builds over time
godotwright world --ignore "*cloud*" --rule world/floating --json
```

`world` (MCP: `godot_world`) runs the scene, reads every visible mesh where it really is, and looks for what is placed
wrong. MeshInstance3D, MultiMeshInstance3D (each copy), GridMap and CSG are read, so it does not matter whether the editor
or a script built the world. Exit code 1 when there are warnings.

| Rule | What it finds |
| --- | --- |
| `world/duplicate` | the same mesh twice in exactly the same place |
| `world/z-fighting` | at least 5 dm2 of faces of two objects in one plane, looking the same way (info when they are 0.3 to 2 mm apart) |
| `world/floating` | an object, or a group of parts that touch each other, that touches nothing else and hangs more than 8 cm above what is below it (info above 3 m, and for pickups in an Area3D or parts a script moves) |
| `world/buried` | wholly under the ground, with nothing below it: a tunnel or a cellar has a floor |
| `world/hidden-inside` | wholly inside a closed body whose faces look outward |
| `world/seam` | the borders of two ground tiles (20 m or more) run along each other at another height |
| `world/no-collision` | something as large as a person without a collider anywhere on its surface, in a scene with a body that moves (not for names such as grass, water or decal) |
| `world/navigation` | with a NavigationRegion3D: what a NavigationAgent3D moves that stands where no path leads (or none leads back), or beside the mesh; as info, an Area3D on such a part and the parts themselves. Paths are Godot's own, so NavigationLink3D and region edges count |
| `world/far-from-origin` | objects more than 8192 m from the origin, with how coarse a 32-bit position is there |

What repeats (`Coin1`, `Coin12`, the copies of a MultiMesh) is one line with a count. Levels of detail that share a place,
transparent surfaces, moving bodies and what hangs on a camera are left out where they would be false alarms, and clouds,
sky, stars and birds may float.

How it works: Godot writes the triangles of each mesh and the place of each object, and Godotwright does the geometry on
real triangles with a bounding volume tree. Whether two things touch is decided with the smaller one as a box, so
something close beside a leaning object can count as touching: it misses such a case rather than reporting a wrong one.
Skinned meshes, terrain that is drawn by a shader or an extension, particles and 2D worlds are not read. At most 50,000
objects and 500,000 triangles per mesh; what is left out is said. Godot knows the copies of a MultiMesh only with a window,
so a scene that has them runs a second time in one (Xvfb on Linux).

Run on the official 3D demos (Godot 4.7.2 and 4.8): no finding in the kinematic character, voxel (400 frames), waypoints,
rigid body character and truck town levels; the coins of the platformer as one info; tree clusters that really overlap
in the visibility range demo (50,000 objects). The occlusion culling demo (17,419 objects) takes 12 seconds on two cores.

## Test save files

```sh
godotwright saves --save "SaveManager.save_game()" --load "SaveManager.load_game()" --watch GameState.coins --watch Player.position
godotwright saves --input "1 hold move_right 40" --save "60 click Menu/Save" --watch Player.position   # the game loads by itself
godotwright saves --save "SaveManager.save_game()" --keep 1.2.0     # every later run loads this save too
```

`saves` (MCP: `godot_saves`) runs the game with an empty `user://` folder of its own, so the saves on your machine are not
touched, and

1. plays the `--input`, saves, and reads the `--watch` values;
2. loads that save in a new run and compares the values. One that is the same in a new game without a save is marked
   `unproven`: change it before you save;
3. loads the file as players end up with it: missing, empty, cut in half (the game stopped while writing), garbled, and
   for JSON and ConfigFile without each key (a save of an older version) and, for JSON, with `null` or another type in it. Other formats
   (`store_var`, `.tres`) are damaged as bytes;
4. loads the saves kept with `--keep` in `.godotwright/saves/<version>/`. Commit that folder: it is how a new version of
   the game keeps reading old saves. A kept save is never replaced.

`--save` and `--load` take a call on an autoload or a node (`Autoload.method(values)`, plain values only) or an input
timeline as `play` takes it. Reported are script errors, each once with the files that cause it, crashes, runs that hang
and values that differ. What the game reports itself with `push_error()` counts as handled. It cannot see a value that
came back wrong from a damaged file without an error. Exit code 1 when there are problems.

Run on the official demos (Godot 4.8): the serialization demo loads its own files correctly, and neither its JSON nor its
ConfigFile loader checks for a damaged file; the input mapping and voxel demos give a script
error at the start when theirs is damaged.

## Test multiplayer over a bad network

```sh
godotwright netplay --host "Net.host({port})" --join 'Net.join("127.0.0.1", {port})' --watch Score.points \
  --latency 100 --jitter 30 --loss 5 --late --step "client1 90 hold right 30" --step "server 120 Score.add()"
godotwright netplay --host "5 click Menu/Host" --join "5 click Menu/Join" --step "client2 150 leave"
```

`netplay` (MCP: `godot_netplay`) starts a server and `--clients` (default 2, at most 7) as headless Godot processes on this
machine, in real time, each with its own `user://`. When all are ready, one clock starts: the server hosts on frame 5, the
clients join on frame 40, and `--late` lets the last one join halfway. 60 frames are one second.

- **The network.** `{port}` in `--host` and `--join` is filled in: the clients get a port of Godotwright's own, which passes
  everything on to the server with `--latency` (one way), `--jitter` and `--loss`. ENet (UDP) and WebSocket (TCP, without
  loss) both work. A game with a fixed port runs without `{port}`, on a perfect network; give your host function a
  `port` argument with a default to test the rest. The same `--seed` draws the same losses, but the processes run in
  real time, so two runs are not the same to the packet.
- **The steps.** `<server|client1|clients|all> <frame> <what>`: a call, an input as in a timeline, `leave` (closes the
  connection as a player who quits) or `cut 60` (nothing gets through for 60 frames; without a number until the end).
- **What is compared.** At the end every connected client must hold what the server holds: the `--watch` values, the nodes
  under each MultiplayerSpawner and the properties of each MultiplayerSynchronizer with public visibility. A value that is
  still changing in the last half second is left out and named.

Reported are clients that never connect or are dropped, a client that left and is still listed, script and engine errors
per instance, and each difference. Not tested: WebRTC and Steam, games that run their own `MultiplayerAPI` per branch,
and NAT or a real internet connection. Exit code 1 when there are problems.

Run on the official demos (Godot 4.8): pong, bomber and the WebSocket demo have no finding on a perfect network. Bomber,
given a `port` argument, with 100 ms and 5% loss and a client that leaves, reports the server receiving updates for a node it does
not have, and `player.gd` asking for the authority after the connection is gone.

## Edit resources and import settings

`godotwright resource` (MCP: `godot_resource_edit`) edits text resources and import settings without the editor.
Nothing is written without `--write` (`write: true`); the dry run shows the changed lines. Several changes go in one
call with `resource apply <file> '<JSON list>'` (MCP: the `ops` list), so there is one write and one reimport.

- **`.tres`** (and the sub_resources of a `.tscn`): `set`, `unset`, `add-sub`, `remove-sub`, `get`. Property names
  and types come from the reference of the project's Godot version and the script's exports; enums by name, resources as `res://` files
  (an `ext_resource` with its uid is added) or `SubResource("id")`, packed arrays as a plain list (`[0, 1, 255]`) or,
  for bytes, `base64:...`. Only the changed lines are touched: the uid lines are never rewritten. A sub_resource is
  moved before the first one that uses it (Godot cannot load a forward reference), an `ext_resource` the edit left
  unused is removed, and a sub_resource still in use cannot be removed. Writes report the review errors before and
  after. An open editor keeps its cached copy, so reload the resource there.
- **Import settings**: give the asset (`beep.wav`) or its `.import`. `get` (one option: type, default and choices),
  `diff` (what differs from the defaults), `set`, `unset` (back to the default). Option names are checked against
  what Godot already wrote for the asset and the importer's class reference, because Godot drops unknown options
  without a word. Per-sub-resource options of the scene importer go through `--sub` (`sub`): `animations/<name>`
  (`settings/loop_mode`, `save_to_file/*`, slices), `meshes/<scene>_<mesh>` (`generate/shadow_meshes`,
  `generate/lightmap_uv`, `generate/lods`), `materials/<name>` (`use_external/enabled`, `use_external/path`) and
  `nodes/PATH:<node>` (`mesh_instance/cast_shadow`, `generate/physics`, ...). `<scene>` is the glTF scene's name, or the
  file name when the scene has none or its name starts with "Scene"; `.`, `:`, `@`, `/`, `"` and `%` become `_`. Node
  paths start at the glTF root nodes (below the single root only for a file written with `GODOT_single_root`).
  Animation and material names are checked against the glTF; a mesh or node name that is not found only warns.
  `importer` switches between `scene` and `animation_library`, `texture` and `image`, or to `keep`, keeping the uid.
- **Verified reimport**: after a `.import` write Godotwright runs `godot --headless --import` and reads the result
  back: `changed` (Godot kept every value and the imported output changed, by its `dest_md5`; it also changes for a
  per-item option Godot ignores, so it does not prove the option took effect), `same` (kept, but the
  output is identical), `dropped` (Godot did not keep a value) or `failed`, with the import errors for that asset.
  `--no-reimport` skips it; without Godot the file is written and the result says it was not reimported.
  `resource reimport <asset>` only runs the import. The journal entry is stored after the import, so `godotwright
  undo` still works after Godot rewrote the `.import`; undo restores the settings, and the next import rebuilds the
  output.

## Port Godot 3 scripts to Godot 4

```sh
godotwright migrate                 # shows every change it would make, and what still needs a hand
godotwright migrate --write         # applies them
godotwright review                  # what is still wrong, with line numbers
```

`migrate` rewrites the mechanical part of a port. `export`, `onready` and `tool` become annotations, using
`@export_range`, `@export_enum`, `@export_file`, `@export_flags`, `@export_color_no_alpha`, `@export_exp_easing`, typed
arrays, and the script's or project's own enums and classes as types where the hint is clear; `@tool` and the `@icon`
of `class_name X, "icon"` go to the top of the script, before `extends` and `class_name`. Network keywords on functions
become `@rpc(...)` annotations. `.f()` and `func _init(a).(b):` become `super.f()` and `super(b)`. Simple `setget`
becomes Godot 4 property syntax (`set = ...`, `get = ...`). Renamed classes, functions, properties and constants get
their Godot 4 names, but only when Godot 4 no longer has that kind of member under the old name and the name is not the
project's own; a name the project also declares, used on another object, gets a TO DO. `yield(x, "sig")` becomes
`await x.sig`, and `yield(f(), "completed")` becomes `await f()` (`await get_node("X").completed` when the call is an
engine method: it waited for that node's own signal). `connect("sig", target, "method", [binds])` becomes
`sig.connect(target.method.bind(...))`, and `emit_signal` and `funcref` become signals and callables. The SceneTree's
networking (`get_tree().is_network_server()`, `network_peer`, `network_peer_connected`) moves to `multiplayer`.
`update()` becomes `queue_redraw()` in CanvasItem scripts, also through the project's own base classes.
One or more consecutive `$Tween.interpolate_property(...)` calls followed by `$Tween.start()` become a local
`create_tween()` and `tween_property(...)` calls. Tracks that share a start run together with `set_parallel()`.
The initial value, transition, easing and delay become `.from()`, `.set_trans()`, `.set_ease()` and `.set_delay()`.
Mixed or incomplete groups, `interpolate_method()`, `stop_all()` and waits or connections on the old Tween signals
stay in place with a TO DO showing the Godot 4 form.
`apply_impulse(Vector3.ZERO, j)` becomes `apply_impulse(j)`, and a 2D `add_force(offset, force)` becomes
`add_constant_force(force, offset)` (Godot 3's 2D forces stayed until removed; `apply_force` lasts one physics step),
with `add_central_force`, `add_torque` and the server forms likewise; in 3D they are the `apply_` forms (C# too).
In GDScript, `space.intersect_ray(from, to, [self], 1)` becomes
`space.intersect_ray(PhysicsRayQueryParameters2D.create(from, to, 1, [get_rid()]))` in 2D and uses
`PhysicsRayQueryParameters3D` in 3D. An omitted mask keeps Godot 3's default. If the dimension or the RIDs in
the exclude list are unclear, or the call sets collision flags, `migrate` leaves a TO DO.
`rect_rotation` becomes `rotation_degrees` (it was in degrees; `rotation` is in radians), in C#, `godot_api` and the
review too.
Members that moved (`OS.get_ticks_msec()`) move to their new class. Strings, comments and node paths are left alone.
What it cannot do safely it lists with the line number: a `setget` it cannot convert, `move_and_slide(velocity)`,
`master`/`mastersync`, network variables, `rset()` and `rpc_unreliable()`, `yield()` without arguments, a `yield()` or
`connect()` that goes on over more lines, `apply_impulse()` with a position that is not zero (the argument order
changed), a force on a body it cannot tell is 2D or 3D, the SceneTree signals Godot 4 does not have (`screen_resized`,
`files_dropped`), `update()` in scripts whose base it cannot follow, and export hints it does not know. Line numbers
are those of the migrated code (the file as `--write` leaves it). Scenes and project
settings are not touched; Godot's own `--convert-3to4` does those. Commit first; a second run makes no further
changes. A single file (`migrate scripts/old.gd --write`) is written through the journal too, so `godotwright undo`
takes it back.

`migrate` also ports `.gdshader` and `.gdshaderinc` files: the names in Godot's own shader rename table (`hint_albedo` and
`hint_color` to `source_color`, `hint_black_albedo` to `source_color, hint_default_black`, `WORLD_MATRIX` to
`MODEL_MATRIX`, `CAMERA_MATRIX` to `INV_VIEW_MATRIX`, `INV_CAMERA_MATRIX` to `VIEW_MATRIX`, `NORMALMAP` to `NORMAL_MAP`,
`TRANSMISSION` to `BACKLIGHT`, `ALPHA_SCISSOR` to `ALPHA_SCISSOR_THRESHOLD`, `hint_aniso` to `hint_anisotropy`,
`depth_draw_alpha_prepass` to `depth_prepass_alpha`, ...), also inside `#define` lines, the render mode
`depth_test_disable` (now `depth_test_disabled`), and `SCREEN_TEXTURE`,
`DEPTH_TEXTURE` and `NORMAL_ROUGHNESS_TEXTURE` get the sampler uniform Godot's own error suggests
(`uniform sampler2D SCREEN_TEXTURE : hint_screen_texture, filter_linear_mipmap;`). It lists `CLEARCOAT_GLOSS` (now
`CLEARCOAT_ROUGHNESS`, which is 1.0 - gloss), the Godot 3 `canvas_item` built-ins Godot 4 does not have (`LIGHT_VEC`,
`SHADOW_VEC`, `LIGHT_HEIGHT`, `LIGHT_UV`, `SHADOW_COLOR`, now `SHADOW_MODULATE`, `PROJECTION_MATRIX`, now
`SCREEN_MATRIX` and `CANVAS_MATRIX`, and `MODULATE`, already in `COLOR`), the render modes it dropped
(`async_visible`, `async_hidden`, `specular_blinn`, `specular_phong`, `diffuse_oren_nayar`), a particle shader's
`vertex()` (now `start()` and `process()`) and `COLOR` written in a spatial `fragment()` as work by hand, each with
what to write instead. Shaders stored inside scenes are not rewritten.

### Cheaper fix loops: only what changed

```sh
godotwright review --only-new
```

Every review remembers its findings in Godotwright's state folder (`$GODOTWRIGHT_HOME`, else the usual place for your
system), in a file named by a hash of the project folder: a review writes nothing into the project. `--no-remember`
(and a `--read-only` MCP server) skips that too. With
`--only-new` (MCP: `only_new: true`) the next review prints the findings that are new since then in full, the ones you
already saw as one short line each (`file:line [rule]`), and how many are fixed. A finding keeps its identity when its
line moves. An agent fixing a long list reads the list once instead of after every edit.

## Shaders

```sh
godotwright shader                          # every shader: static review, then a headless compile when Godot is found
godotwright shader --file res://fx/water.gdshader   # one shader (an include also compiles the shaders that use it)
godotwright shader --no-compile             # static review only, no Godot needed
godotwright shader --compile --json         # CI: fail when Godot is missing, JSON out, exit 1 on an error
godotwright shader --gpu                    # also draw them on the GPU (Compatibility renderer, xvfb-run on Linux)
```

`shader` (MCP: `godot_shader`) checks every `.gdshader`, every `.gdshaderinc` and every Shader resource stored in a scene
or resource (reported as `res://level.tscn::Shader_id:line`, with the line in the scene file) in two ways:

1. **A static review against Godot's own tables.** The built-ins of each shader type and processor function, which
   of them are read-only, the stage functions and the render modes come from `servers/rendering/shader_types.cpp` of the
   4.7.2 source, bundled in the API data; an integration test compiles every entry with Godot 4.7.2. The findings are
   ordinary review rules, so `godot_review`, its score, SARIF, the CI receipt, the post-edit hook and `godot_feedback`
   see them too:

   | Rule | What it finds |
   | --- | --- |
   | `api/shader-renamed` | Godot 3 names from Godot's rename table (`hint_color`, `WORLD_MATRIX`, `NORMALMAP`, `depth_draw_alpha_prepass`, ...), `CLEARCOAT_GLOSS`, `EXTRA_MATRIX`, and a particle shader's `vertex()` |
   | `api/shader-removed-builtin` | `SCREEN_TEXTURE`, `DEPTH_TEXTURE` and `NORMAL_ROUGHNESS_TEXTURE`, which are sampler uniforms with a hint now |
   | `api/shader-builtin-misplaced` | A built-in of another shader type (`ALBEDO` in a `canvas_item` shader), another processor function (`COLOR` in a spatial `light()`), or a processor built-in used in your own function (`UV` in a helper); `discard` in `vertex()`; stage functions such as `texture_sdf()` where Godot does not offer them |
   | `api/shader-read-only-builtin` | A read-only built-in written, such as `COLOR` in a spatial `fragment()` (write `ALBEDO`) or `VERTEX` in `fragment()`; `COLOR` in `vertex()` is fine |
   | `api/shader-render-mode` | A render or stencil mode the shader type does not have, with the nearest names |
   | `api/shader-type` | A missing or misspelled `shader_type` |
   | `structure/shader-missing-include` | An `#include` whose file does not exist (Godot only says `Unknown character #35: '#'`) |
   | `quality/shader-color-no-source-color` | A colour uniform (`vec3`/`vec4` named like a colour, or written straight into `ALBEDO`, `EMISSION`, `COLOR` or `FOG`) or albedo texture without `source_color` in a 3D, sky, fog or particle shader; Forward+ and Mobile then use the sRGB value as linear. Quiet on the Compatibility renderer, which does not convert |
   | `performance/shader-discard` | `discard` in an opaque spatial shader: Godot can no longer use its shared depth-only material for the mesh's depth prepass and shadows (info) |
   | `performance/shader-screen-read` | A spatial shader that reads the screen, depth or normal-roughness texture: it draws in the transparent pass and, without `depth_prepass_alpha`, has no depth prepass and casts no shadow; Godot copies the screen or depth buffer for it (info) |
   | `performance/shader-texture-in-loop` | Texture reads in a loop with more than 16 reads per pixel, or an open-ended count (info) |
   | `quality/shader-reads-own-depth` | A shader that reads the depth texture while it writes depth in the alpha prepass |

   Names a shader declares itself (uniforms, locals, structs, `#define`s, and those of the files it includes) are never
   taken for built-ins, and when an include is missing the built-in rules stay quiet rather than guess.

2. **A headless compile by real Godot.** Under `--headless` Godot's dummy renderer still runs the full shader compiler,
   but only when a shader is used: `load()` alone does not compile it, `get_rid()` does. So no display, GPU, `xvfb` or
   rendered frame is needed, and it runs in CI. Unsaved code (`code` + `file`) and Shaders stored in scenes are compiled
   from their code with their own path, so relative `#include`s resolve as in the game. Godot's errors come back as
   `res://file:line: error [godot] message`: the line Godot names (`at: (null) (:4)`), or the line in the include. Godot's
   code echo and the follow-up `Shader compilation failed.` are left out, a two-line message is kept whole, and a Godot
   error on a line the review already reports is shown once. `compile: false` (CLI `--no-compile`) skips this step; without
   Godot it is skipped with a note unless `--compile` requires it.

3. **With `--gpu` (MCP: `gpu: true`), the GPU pass.** Headless, no GPU driver ever sees the code, so what only a driver
   rejects is not found there: a uniform block bigger than the GPU allows (`uniform float big[200000]`), a sampler array
   indexed by a variable, a GLSL compile or link error. The GPU pass (the same as `godotwright shaders`) draws every
   shader on the Compatibility renderer for a few frames, xvfb-run on Linux without a display, and adds those as
   `[gpu]` lines; the language errors it finds again at the same line are shown once. It draws the files on disk, not
   unsaved code, and parses fog shaders only (they need Forward+). On a test project with broken spatial, canvas_item,
   particles, sky and fog shaders, a broken include and a broken shader in a scene, the headless compile found every
   language error at the same line as the GPU pass in under a second; the GPU pass took about 6 s and added the two
   driver errors.

`godot_check` compiles every `.gdshader` headless too, also those no scene uses, and reports them as
`res://file.gdshader:line`; `shaders: true` (CLI `check --shaders`) adds the GPU pass over the whole project, and an
error both find is reported once.
`godot_fix` renames the Godot 3 names and adds the missing texture uniforms (both `safe`). `godot_api` answers shader
questions: `ALBEDO` gives every shader type and function that has it and whether it can be written there,
`shader:canvas_item.fragment` lists a function's built-ins (`shader:spatial` adds the render modes), and `hint_albedo`
gives its Godot 4 name.

## Scene and resource integrity

Agents copy scenes, invent uids and hand-write `.tscn` files. Godot then loads the wrong file, warns on every load,
fails to load a scene, or drops an edit the next time someone saves in the editor. `godotwright review` (and the
post-edit hook) finds these from the files alone, in milliseconds; `godotwright fix` repairs the ones that can be
repaired mechanically, through the undo journal. Each rule was reproduced with Godot 4.7.2.

| Rule | What Godot does | Fix |
| --- | --- | --- |
| `structure/duplicate-uid` | Two files claim one uid (a copied `.tscn`, or a script or asset copied with its `.uid` or `.import` file): "UID duplicate detected" on every import, and a reference by uid can load the other file | `safe`: the file most references name with that uid keeps it (a base project's file always does); the others get a new uid, and references that name them by path follow. When references name the uid alone (`run/main_scene`, `preload("uid://...")`), the file Godot loads for it now (its `.godot/uid_cache.bin`) keeps it, so they keep loading the same file; with no cache that choice is `check` |
| `structure/invalid-uid` | A header, `.uid` or `.import` uid that is not `uid://` plus lowercase letters and digits is ignored: the file has no uid | `safe`: a new valid uid |
| `structure/unknown-uid` | An `ext_resource` uid no file has: "invalid UID ... using text path instead" on every load | `safe`: the uid of the file the path names, or no `uid=`; a script, shader, scene or resource that lost its uid (a `.uid` file not committed) gets back the uid its references use |
| `structure/uid-path-mismatch` | The uid names another file than the path: Godot silently loads the uid's file | `check`: the uid of the path's file |
| `structure/orphan-uid` | A `.uid` file whose file is gone (deleted, or moved outside the editor): Godot reads a `.uid` only next to its file, so its uid belongs to no file, references by it find nothing (with no path to fall back on, a `structure/broken-reference`), and the moved file gets a new uid | `godotwright uid sync` (MCP: `godot_uid`): moves the `.uid` next to the file that moved and points the references there, or deletes it when nothing uses it |
| `structure/missing-resource-id` | `ExtResource("x")` or `SubResource("x")` with no section of that id, or a sub_resource used above its definition: "Parse Error", the file does not load | by hand; the message lists the ids that exist |
| `structure/duplicate-resource-id` | Two ext_resources or sub_resources with one id: Godot keeps one (the last ext_resource, the first sub_resource) | by hand |
| `structure/section-order` | An ext_resource after a sub_resource or node, or a sub_resource after a node or `[resource]`: "Parse Error" | by hand |
| `structure/unused-resource` (info) | A section nothing uses: still loaded with the file | `safe`: removed |
| `structure/locked-instance-edit` | An override of a node inside an instanced scene, a node added below one, or a connection to one, without `[editable path=...]` for every instance on the way: applied on load, dropped on the next editor save | `check`: adds `[editable path=...]` |
| `structure/orphan-override` | An inherited scene or an editable instance overrides a node the base no longer has (renamed, moved or removed there, or renamed by a model reimport), or adds a node under one: Godot drops the override with only a warning ("was modified from inside an instance, but it has vanished"), and moves an added node to the root as `Parent#Name`. Bases are read through every inherited and instanced `.tscn`, and the node names inside `.glb` and `.gltf` models (from their glTF JSON). When the section's `unique_id` still finds the node (scenes saved by Godot 4.6 and later), it is an info: Godot recovers it and warns on every load until the scene is re-saved | by hand; the message names the node it most likely became (a type with the overridden properties, the closest name) |
| `structure/unset-export` | An `@export` Object, Node, Resource or NodePath variable (or C# `[Export]`) that no scene on the way sets (the node's own scene, its base scenes, every scene that instances or inherits it), no code assigns, and the script uses without a check: null when the node runs, so that line stops with a null error. Reported on the scene node, with the script line | by hand: assign it in the scene, or check it first |

```sh
godotwright review                      # the findings, with file:line
godotwright fix                         # dry run: every change, labelled safe or check, with a count (0 means nothing was done)
godotwright fix --check --write         # apply them; godotwright undo takes them back
godotwright fix --stamp-uids --write    # also give every scene, resource, script and shader without a uid a new one
```

New uids are made the way Godot's `ResourceUID.create_id()` and `id_to_text()` make them (a random 63-bit id in base 34,
digits `a`-`y` and `0`-`8`), and Godot registers them as written. When a uid in a `.uid` or `.import` file changes, the
file it belongs to is touched so that Godot's file cache reads it again. `godotwright check` (MCP: `godot_check`) tags
Godot's own uid warnings with the rule that predicts them (`[structure/duplicate-uid]`, `[structure/unknown-uid]`).
`godotwright scene` (MCP: `godot_scene_edit`) refuses to set a property on, add a node under or connect to a node inside an
instance that is not editable, unless you pass `--make-editable` (MCP: `make_editable`); `scene editable` (MCP: op
`set_editable`) adds or removes the entry by itself. Files in a base project or only in a `.pck` list are context: their
uids count, their own problems are not reported.

## Null flow and return paths

GDScript has no nullable types, and Godot refuses a script whose typed function can end without a value. The review
reads both from the code alone, and reports only what it is sure of.

| Rule | What it reports |
| --- | --- |
| `null/node-lookup` | `get_node_or_null()`, `find_child()`, `find_parent()`, `get_first_node_in_group()` or `gui_get_focus_owner()` whose result is used (`n.position`, `n.show()`, `n[0]`) in straight-line code of the same block, with no check first. Quiet when the scenes that use the script have the node (a literal path or name) |
| `null/freed-object` | The same for `instance_from_id()` and `WeakRef.get_ref()`, which return null once the object is freed |
| `null/dictionary-get` | `Dictionary.get(key)` without a default, on a value typed `Dictionary` |
| `null/failed-cast` | `param as Class` of a function parameter that can be of another class (`body as Player` in a signal handler), with no `is` test before |
| `null/failed-load` | `load()` of a path made at run time (`"res://levels/level_%d.tscn" % n`, `"res://a/" + name + ".tscn"`) that no file of the project, or of the shipped game (`--base-files`), can match. A path without a scheme is `res://` + the path, as `ResourceLoader` resolves it (never the script's folder; only `preload()` is); quiet for a path that starts with a variable (`SAVE_DIR + "save.tres"`), `user://` and file system paths |
| `api/missing-return` (error) | A function declared `-> Type` (not `void` or `Variant`) whose body has no `return` at all, ends in an `if` chain without `else`, or ends in a `for` loop: "Not all code paths return a value", and the script does not load. Quiet for `while`, `match`, `await`, `assert(false)`, `breakpoint` and stubs that only report an error |

Any other mention of the value before the use ends the tracking: `if n:`, `if n == null: return`,
`is_instance_valid(n)`, `assert(n)`, `n and n.foo`, `n.foo if n else ...`, a new value, or passing it on. So does a use
in a nested block, where a check of its own may sit.

## Keep .uid files in sync

Since Godot 4.4 every script, C# script, shader, shader include and `.gdextension` file has a `.uid` file next to it.
Move one outside the editor (`git mv`, a shell, VS Code, Rider, an agent) and the `.uid` stays behind: Godot gives the
moved file a new uid on its next scan (in 4.5 and later one made from the project name, the file's path and its
content, so a checkout with other line endings gets another one), and nothing says so until a reference by the old uid
fails to load. `godotwright uid sync` (MCP: `godot_uid`, op `sync`) repairs that from the files, without Godot:

- Each `.uid` whose file is gone is paired with the file that moved, strongest evidence first: a git rename (staged;
  or, for a file no longer in HEAD, its newest rename in the last 300 commits, followed through later renames), a
  case-only rename (`Player.gd` to `player.gd`), references that already name the uid with the new path, the same
  content as the file had at the last commit (a move and rename with a plain `mv`), and the same name when the file
  declares what its references use (the properties set on the nodes, the methods connected, the shader parameters of
  the materials). Two files that both fit, or a file that only has the name, are never guessed: they are listed as
  `by hand`. A moved file the editor already gave a new `.uid` (its next scan does) gets the old uid back when nothing
  uses the new one. On macOS and Windows, which ignore case, a `.uid` is never written over one whose name differs
  only in case.
- The `.uid` moves next to its file, `ext_resource` paths to the old place follow (the uid is kept; a path written
  relative to the scene stays relative), and so do quoted `res://` paths in code and settings (`preload`, autoloads).
  A scene moved outside the editor keeps its uid in its header: paths that name its old place follow it too.
- A script or shader without a `.uid` gets the uid its references use (it lost its `.uid`), or a new one, so every
  machine has the same. A `.uid` whose file is gone and that nothing uses is deleted; one that something still uses is
  listed. Where git ignores `*.uid`, files without one are not counted.
- Uid clashes (two files with one uid) and references to uids no file has are reported; `godotwright fix` repairs
  the clashes and the `ext_resource` uids (`structure/duplicate-uid`, `structure/unknown-uid`). A `"uid://..."` string
  no file has (a `preload`, a setting) is listed with its line.

```sh
godotwright uid sync            # the plan: move, path, new, restore, delete, by hand, clash, unowned
godotwright uid sync --write    # apply it through the journal; godotwright undo takes it back
godotwright uid check           # write nothing; exit 1 when anything is out of sync
```

| Option | What it does |
| --- | --- |
| `--write` (MCP: `write: true`) | `sync` only: apply the plan through the undo journal (default: show it) |
| `--check`, or `uid check` (MCP: op `check`) | write nothing; say `in sync` or `out of sync` with the same lines, exit 1 when out of sync |
| `--no-git` (MCP: `git: false`) | do not ask git for renames and committed versions (default: ask when the project is in git) |
| `--include-addons` (MCP: `include_addons`) | also give scripts and shaders in `res://addons/` without a `.uid` one |
| `--detail <level>` | `brief` (capped lists, the default) or `full` |
| `--json` | print the result as JSON |

The review reports each `.uid` left behind as `structure/orphan-uid` (see
[Scene and resource integrity](#scene-and-resource-integrity)): Godot reads a `.uid` only next to its file, so that
uid belongs to no file, and a reference by it with no path to fall back on is reported as broken.

To stop a commit that leaves a `.uid` behind, add a git pre-commit hook (`.git/hooks/pre-commit`, executable):

```sh
#!/bin/sh
npx -y godotwright uid check || {
  echo "uid files are out of sync: run 'npx godotwright uid sync --write', then git add the .uid files" >&2
  exit 1
}
```

In CI, `npx -y godotwright uid check` fails the job the same way. To fold the `.uid` files under their scripts in VS Code,
set `"explorer.fileNesting.enabled": true` and `"explorer.fileNesting.patterns": { "*.gd": "${capture}.gd.uid",
"*.gdshader": "${capture}.gdshader.uid", "*.cs": "${capture}.cs.uid" }`. For a move you have not made yet, use
`godotwright rename res://old.gd res://new.gd --write` (MCP: `godot_rename`): it moves the file with its `.uid`.

## Visual regression: screenshot baselines

`godotwright screenshot --baseline` (MCP: `godot_screenshot` with `baseline`) renders the scene or model and compares
it with the last approved picture. `baseline` is one of:

- nothing (CLI) or `"auto"` (MCP): `.godotwright/baselines/<scene or model>-<hash>@<size>_<views>.png`, named after
  what was rendered, its size and views;
- a `.png` path inside the project (or the model's folder);
- a name (`hud`): `.godotwright/baselines/hud.png` and a `hud.json` next to it with how it was taken (scene or model,
  views, size, frames, threshold and tolerance when given, Godot version, graphics driver). Later runs reuse those
  settings, so `--baseline hud` alone compares like for like; `godotwright ci` compares every named baseline.

The first run saves the picture as the baseline; commit it (Godot does not import `.godotwright/`). Later runs compare
pixel by pixel and say what changed in text:

```text
baseline hud CHANGED: 0.94% of pixels changed (544 px; threshold 0.5%, tolerance 3); largest change at (112, 64) size 64x32, mean shift 88.4
  areas: (117,70)-(170,95) 544 px moved (12,0)
  where: centre 8.5%
  baseline: /game/.godotwright/baselines/hud.png
  new: /game/.godot/godotwright/diff/hud.actual.png
  diff: /game/.godot/godotwright/diff/hud-diff.png (changed pixels in red)
Next: look at the diff; if the change is intended, run again with --update-baseline; if not, fix it and screenshot again.
```

- A pixel counts as changed when its colour moves by more than `--tolerance` (0 to 255, luma-weighted, default 3).
  The picture counts as changed when more than `--threshold` percent of the pixels changed (default 0.5); a change
  within the threshold is still named, with its diff. A named baseline keeps a threshold and tolerance you give it.
- Areas of change are listed biggest first, with `moved (dx,dy)` when a shift of up to 16 px explains one both ways
  (something moved, not removed). A brightness shift of 3 levels or more is named (`darker`, `brighter`).
- A blank picture is named on every screenshot, baseline or not: black, white, fully transparent, the background colour
  only, or one colour over at least 99.9% of the picture.
- The diff picture is the baseline faded to grey with the changed pixels in red, in `.godot/godotwright/` (Godot does
  not import it and version control usually ignores it).
- `--update-baseline` (MCP: `update_baseline: true`) replaces the baseline; `--baseline-dir` keeps named baselines
  elsewhere (over MCP `baseline_dir` must be inside the project). A change beyond the threshold, or a size that differs,
  gives exit code 1 (MCP: an error result with the diff and the new picture); unchanged returns text only.
- Runs are deterministic: a fixed frame rate (`--fixed-fps 60`), fixed random seeds (also for particles), the
  Compatibility renderer and a fixed window size. Two runs on one machine give the same bytes. Another GPU driver or Mesa
  version can shade edges a few levels differently, so make baselines on the machine (or CI image) that compares them; a
  changed compare of a named baseline says when the driver differs. Compatibility does not draw Forward+-only effects
  (SDFGI, volumetric fog), so those are not covered.

### Screenshots in scenarios

A scenario can take pictures during its input run and compare each with its baseline:

```json
{
  "input": "0 hold right 20",
  "frames": 40,
  "expect": ["Hero.position.x >= 60 @ 30"],
  "screenshots": ["walk-start @ 0", { "name": "walk-end", "frame": 30, "tolerance": 8, "threshold": 1 }],
  "size": "640x360"
}
```

The picture of frame N is taken after that frame's physics and process step has been drawn, the same frame the
expectations read. Missing baselines are made on the first run; `godotwright scenario --update` replaces them. A run
with screenshots draws with the Compatibility renderer (xvfb-run on Linux without a display) instead of `--headless`.

### In the CI receipt

`godotwright ci` adds a `visual` step: every baseline made with `godotwright screenshot` is rendered again and compared
(baselines kept elsewhere with `--baseline-dir` need the same `--baseline-dir` on `ci`, or the Action's `baseline-dir` input),
and the screenshot steps of the scenarios are listed with it (the `scenarios` step judges only what the game did). In CI
a missing baseline fails instead of being made, since a baseline made on the runner would be thrown away. The GitHub
Action installs xvfb when it is missing and uploads `.godot/godotwright/diff/*.png` (diffs and new captures) as the
`godotwright-visual-diff` artifact.

## Upgrading between Godot 4 releases

```sh
godotwright review                          # a project saved by 4.6 or older also gets what changes on the way to 4.8, as warnings
godotwright review --from 4.6               # the same after the project was re-saved in 4.7 (the saved version is then 4.7)
godotwright review --from 4.5 --target 4.6  # only the changes up to 4.6
godotwright api InputEvent.device           # each member shows what changed in 4.6, 4.7 and 4.8, and gone names say when they went
godotwright check --compare-godot /path/to/godot-4.8-beta   # or set GODOT_NEXT and pass --compare-godot alone
```

`data/api-changes.json` holds the changes from the official 4.6, 4.7 and 4.8 upgrade guides that matter to GDScript and
scenes, each checked by running the same project in the release before and after the change (4.6.2, 4.7.2, 4.8; or, for rendering, marked as taken from the
guide). Review turns them into rules (MCP: `godot_review` with `from` and `target`):

| Rule | Since | When |
| --- | --- | --- |
| `api/packed-element-write` | 4.7 | `line.points[0] = v`, `poly.polygon[i] += v`, `points[0].x = v`: the element write to an engine property is lost (error) |
| `quality/packed-setter-skipped` | 4.7 | the same on a script variable with a setter: the array changes but `set()` no longer runs |
| `api/override-missing-return` | 4.7 | an override without a return type (also of `_get`, `_set`, `_get_configuration_warnings`) that never returns a value: the script no longer loads |
| `api/image-unit-bool` | 4.7 | `true`/`false` as `width_unit`/`height_unit` of `RichTextLabel.add_image()`/`update_image()`: a parse error, although the guide calls it compatible |
| `api/input-device-zero` | 4.7 | `.device == 0` on a key or mouse event (they are 16 and 32 now); on a plain `InputEvent` only as an upgrade note |
| `api/upgrade-world-boundary-jolt` | 4.7 | a `WorldBoundaryShape3D` with `d != 0` under Jolt: the sign flipped |
| `api/upgrade-area-mask` | 4.7 | a 2D/3D audio player at the default `area_mask` while an area uses `audio_bus_override` (default 1 -> 0) |
| `api/upgrade-mesh-skeleton` | 4.6 | a `MeshInstance3D` under a `Skeleton3D` without a `skeleton` line (default `..` -> empty) |
| `api/extends-own-inner-class` | 4.8 | `extends Base` with `class Base` in the same file: "Could not find base class" (error) |
| `api/image-compress-profile` | 4.8 | an `Image.ASTC_FORMAT_*` as the third argument of `Image.compress()`: a parse error |
| `api/removed-world-callback` | 4.8 | `_enter_world()` or `_exit_world()` on a `Node3D`: no longer called, without a message |
| `api/can-instantiate-script-class` | 4.8 | `ClassDB.can_instantiate("MyClass")` for a script's `class_name`: always false now |
| `api/fullscreen-shortcut-twice` | 4.8 | an input action on Alt+Enter in a project with its own fullscreen toggle: the engine toggles on that key too |
| `quality/upgrade-note` | 4.6, 4.7, 4.8 | glow and volumetric fog that will look different (4.6), soft bodies under Jolt (4.7), the .NET 10 SDK for C# (4.8) |

A rule applies from the release in the table on: to a project on that release or with it as `--target`. The `upgrade` ones
appear only while the project moves: from the version in `config/features` (or `--from`) up to `--target`. After the
project is saved in 4.7 its version reads 4.7, so pass `--from` to keep seeing them. Without `--target`, a project on 4.7
or 4.8 stays where it is, and one on an older release gets the notes up to 4.8. What works in the project's own release
and breaks in a later one is then a warning that says so, never an error. Gone members say since when (`removed after
Godot 4.6`), from `data/api-removed.json`.

### Which Godot the tools need

| Godot | What works |
| --- | --- |
| 4.7 and 4.8 | everything; the whole integration suite runs in both on every change |
| 4.5 and 4.6 | the runners read nothing newer than 4.3, but the suite does not run here |
| 4.3 and 4.4 | the tools that run a game: `play`, `debug` (conditions and expressions from 4.4), `saves`, `netplay`, `world`, `session`, `screenshot`, `look`, `capture`, `perf` and `check`; their integration tests run in 4.3 and 4.4.1 on every change. Not `leaks` (4.5) |
| 4.0 to 4.2 | what reads files: `api`, `review`, `new`, the scene and resource tools |

What an older engine does not give: before 4.5 an error of the engine itself (not of a script) has no script line and no
call stack. Before 4.4 a project that sets a GDScript warning to Error can stop the scripts Godotwright runs, because
`@warning_ignore_start` does not exist there; `play` says so. The live link follows the release in `config/features`.

### The API of your Godot version

`godotwright api`, the review and the editing tools use the class reference of the version in `project.godot`
(`config/features`), from 4.0 to 4.8: classes, parents, members, signatures and defaults as they were then, with the newest
texts. A project without a version, or on a newer one than is bundled, gets the newest. So these are errors, with the
release that brought the name:

- a class, member, global function, constant or annotation that came later (`Trail3D` on 4.7), and an argument a later
  release added (`reset_bone_pose(1, true)` on 4.7: "Godot 4.8 takes 2; Godot 4.7 does not");
- `api/needs-newer-godot`: GDScript the version cannot read (static variables 4.1; typed loop variables, raw strings and
  `when` 4.2; `is not` 4.3; typed dictionaries 4.4; `@abstract` and rest parameters 4.5), each with the older way to write
  it, and nodes and resources in scenes the version cannot make. A property it would drop is a warning;
- `api/unknown-annotation`: an annotation no release has.

The data was compared with the engines themselves: for 4.0.4, 4.1.4, 4.2.2, 4.3, 4.4.1, 4.5.2, 4.6.3, 4.7.2 and 4.8 every
method, argument count, parent class and signal in the engine's own `--dump-extension-api` is the same as in the bundled
reference (4.0 and 4.1 list about ten internal classes more; where the 4.0 class reference had argument defaults wrong, the engine's are used), and the GDScript versions
were measured by compiling `test/fixtures/language` in each. CI repeats both for 4.7.2 and 4.8. Shaders are checked
against the built-ins, render modes, stencil modes and shader types of the project's release too (`stencil_mode` and
`depth_test_inverted` need 4.5, `texture_blit` 4.7), measured with `test/fixtures/shader-versions`. What it does not cover:
the values of enums and theme items are not compared with the engines.

`godot_check` says so when the Godot that ran is not the project's version: a newer one passes what the project's own
engine would refuse.

`godotwright fix` (MCP: `godot_fix`) does the mechanical part, with `--from` as above: a packed element write becomes
copy, write, assign back (`safe` on an engine property, `check` on a script setter, which now runs again), a bool image
unit becomes `IMAGE_UNIT_PERCENT`/`IMAGE_UNIT_PIXEL`, and `area_mask = 1` or `skeleton = NodePath("..")` is added to the
node (the value before the upgrade). The Jolt plane is left to you: flipping `d` twice would undo it.

For a release review has no rules for yet (a 4.9 beta), `--compare-godot <binary>` (MCP: `godot_check` with
`compare_godot`, or `next` for `$GODOT_NEXT`) runs the same check with both binaries and prints only what differs:
`new in 4.8.beta2` and `gone in 4.8.beta2`, matched by file, line and message (numbers left out). The second binary runs
on a temporary copy of the project without `.godot/` and `.git/`, so a newer engine never re-imports or rewrites your
files; the copy is removed afterwards. The exit code is 1 only for new errors, so it fits a CI job that tries the next
release.

## Review in GitHub Actions

Save this as `.github/workflows/godot-review.yml` in your game repository. It
reviews the project on every push and pull request, failing if there are errors
or the overall score is below 80. The static review needs only Node.js 22.12+
(Node 24 below), not a Godot install, model or API key.

```yaml
name: Review Godot project
on: [push, pull_request]
permissions:
  contents: read
jobs:
  review:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
      - uses: actions/setup-node@v5
        with:
          node-version: 24
      - run: npx --yes github:laaielichter/godotwright#0dd9ce885df21fafefc09f8ddd6e92745d5ae303 review . --min-score 80
```

The toolkit is pinned to a revision; update that revision deliberately when you
want a newer version. For a game in a subdirectory, set `working-directory` on
the review step to the folder containing `project.godot`.

To see the findings inline on pull requests, upload the review as SARIF to GitHub
code scanning (this needs `security-events: write` and the repository's code
scanning enabled):

```yaml
permissions:
  contents: read
  security-events: write
jobs:
  review:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
      - uses: actions/setup-node@v5
        with:
          node-version: 24
      - run: npx --yes godotwright review . --sarif > godotwright.sarif || true
      - uses: github/codeql-action/upload-sarif@v4
        with:
          sarif_file: godotwright.sarif
```

Run this from the repository root and point `review` at the project folder
(for example `review game --sarif`): SARIF paths are relative to the repository
root, so code scanning can place the findings on the right files.

`--rule`, `--category` and `--severity` narrow the SARIF results and the `--github` annotations too (for example
`review game --sarif --severity error`); the gate (`--min-score`, errors) stays the whole project's. Findings ignored
with `# godotwright-ignore:` or `godotwright.json` `"review"` are written as suppressed results.

## Export, check and run a build

"Works in the editor, broken in the build" is found before anyone ships. `godotwright export` (MCP `godot_export`)
checks the presets without exporting. `godotwright export run` (MCP `godot_export_run`) exports for real, headless,
and checks the result instead of trusting it:

```sh
godotwright export run --preset Linux                    # --export-pack: needs no export templates
godotwright export run --preset Linux --mode release     # --export-release: needs the templates of this exact Godot version
godotwright export run --preset 0 --frames 0 --json      # by number, no smoke run, JSON for scripts
```

1. **Before Godot runs:** the preset must exist (a missing one lists the presets there are), `export_presets.cfg` must
   not start with a byte order mark (Godot 4.7.2 then reads no presets at all and says "Invalid export preset name"),
   and a release or debug build needs export templates for the exact version (`4.7.2.stable`); a pack needs none.
2. **The export:** `--import`, then `--export-pack`, `--export-release` or `--export-debug` into
   `.godot/godotwright/export/<preset>/` (the preset's own `export_path` is left alone; `--out` picks another file and
   its folder is made). Godot's exit code is used, and its multi-line errors are kept whole. The file must also be there
   and big enough: Godot can fail and still leave a file behind, which is reported as not to ship.
3. **The contents:** the pack is read without Godot (PCK format 2 to 4; format 4 is what 4.7.2 writes; a pack inside
   an executable is found from its end; an encrypted directory is detected and its file count shown). Every file the
   game loads from where it starts (main scene, autoloads, settings, then `ext_resource`, `preload` and `load` with a
   literal path) must be in it, after mapping exported names back (`x.gdc` and `x.gd.remap` to `x.gd`,
   `x.png.import` to `x.png`); a missing one is an error with the chain that loads it and the preset's reason (an
   `exclude_filter`, or a plain file that `include_filter` does not name). Editor-only scripts (extending an `Editor*`
   class, which export templates do not have) and test code shipped are warnings, one per folder, with the
   `exclude_filter` to add. The static audit's predictions for the preset are checked against the real pack.
4. **The smoke run:** the exported game runs headless for `--frames` (default 120) at the project's physics rate, in an
   empty folder so no project files mix in: the exported binary itself when it runs on this machine, else Godot with
   `--main-pack` (which also opens an executable with the pack inside). Runtime errors come with their call chain, as in
   `godotwright check`, and what the game printed is shown.

The exit code is 1 on any error, so it works as a CI step. In CI, the pack mode needs only the Godot binary:
`godotwright ci --export-preset Linux` adds an export row to the receipt (pack, contents, smoke run), and the GitHub
Action takes it as the input `export-preset`.

`godotwright export pck game.pck` (MCP: `godot_export` with `pck`) reads a pack you already have and compares it with
the project, and `godotwright export smoke game.pck` runs one.

### Patches

`godotwright export patch` (MCP: `godot_export_run` with mode `patch`) makes a patch .pck with only what changed, and
lists every file it carries (`~` changed, `+` new, `-` removed):

```sh
godotwright export patch --preset Linux --against base.pck            # Godot's --export-patch, checked
godotwright export patch --preset Linux --manifest pck-manifest.json  # no base .pck here: cut from a full export
```

- **Against base packs** (`--against`, in load order, or the preset's `patches`): Godot's own `--export-patch`. The
  patch is then checked against a fresh full export of the project: no file in it may be the same as in the base, and
  every file that changed (or is new) must be in it; a file the base has and the project lost should be removed.
  Nothing changed is not an error: no patch is written.
- **Against a list of the base game's files** (`--manifest`, or `baseFiles` in `godotwright.json`), for a mod over a
  shipped game whose multi-gigabyte .pck is not here: JSON with `resource`, `md5` and `bytes` per file (a .pck
  manifest), a list of paths, or one path per line. Godotwright exports the full pack and keeps the files whose md5
  differs from the list or that are new. With paths only, a listed file cannot be told apart from an unchanged copy, and
  the report says so.
- **The smoke run** writes one pack that holds the base with the patch over it (a later file replaces an earlier one, a
  removal takes it out, as Godot loads them) and runs that with `--main-pack`. With only a list, it runs the project's
  full export and says so; a patch with delta-encoded files (`patch_delta_encoding`) is not run.

## Scenarios and JUnit reports

A scenario is a regression test kept in the project, in `.godotwright/scenarios/<name>.json`. It is a `godot_play`
run written down: a scene, an input timeline and claims about what the game did. `godotwright ci` runs every
scenario headless and deterministically, with no editor.

```json
{
  "name": "jump",
  "input": "10 tap jump",
  "frames": 90,
  "signals": ["Hero.jumped", "Hero.landed"],
  "expect": ["Hero.velocity.y == -400 @ 10", "Hero.jumped == 1 @ 10", "Hero.landed == 1", "Hero.is_on_floor() == true"]
}
```

- `expect`: at least one claim, `<Node.property> <==|!=|>=|<=|>|<> <value> [@ frame]`. Without a frame, the claim
  is checked on the last frame. A claim on a recorded signal (`"Hero.landed >= 1 @ 60"`) counts how often the signal
  fired up to that frame. A text value (a Label's `text`, a node's `name`) is compared as its text, with or without
  quotes: `HUD/Label.text == "HP 2"` and `HUD/Label.text == HP 2` both hold when the label shows HP 2, and the value
  exactly as Godot prints it (`&"Hero"`) still matches. Numbers compare as numbers, also when a text holds one; other
  values as Godot writes them (`Vector2(1, 2)`). `until` compares the same way.
- Optional: `scene` (default: the main scene), `watch` (more values to sample), `frames` (default 120, or one past
  the last frame a claim names), `until` (stop at the first frame a condition holds; the scenario fails when it never
  does), and `signals` (the signals to record). Files written before `until` and `signals` existed still work.

To keep a proof, an agent calls `godot_scenario` with op `save` and the same arguments as the `godot_play` run.
On the command line, use `godotwright scenario --save <name>` with `--scene`, `--input`, `--watch`, `--frames`,
`--until`, `--signal` and `--expect`. Godotwright runs the scenario once more and writes the file only when every
claim holds, so a scenario that never passed cannot get into the project. An existing file is only replaced with
`overwrite` (`--overwrite`), and `godot_undo` takes a save back. op `list` (`--list`) shows the scenarios and their
claims. op `run` (no flag) runs all of them, or the one you name (else every name that contains it). A passing
scenario takes one line. A failing one shows every failing claim with the value the game had and the frame.

**JUnit XML.** `godotwright ci --junit <file>`, `godotwright test --junit <file>` and
`godotwright scenario --junit <file>` also write the results as JUnit XML, the test report format of GitLab
(`artifacts:reports:junit`), Jenkins, Azure DevOps and the JUnit report actions on GitHub. The printed output does
not change. In the file:

- Each scenario is a suite with one test case per claim. A game error or a run that stopped early is an `<error>`
  case named `run`.
- GUT and GdUnit4 suites are kept exactly as the framework wrote them. A test run that left no report (a crash or a
  timeout) is an `<error>` case, so it cannot pass silently.
- `ci` adds `review` and `check` as test cases of the suite `godotwright`.

The GitHub Action takes `junit: godotwright.xml` and passes the path on as the output `junit`:

```yaml
      - uses: laaielichter/godotwright@<version>
        id: godotwright
        with:
          junit: godotwright.xml
      - uses: actions/upload-artifact@v4
        if: always()
        with:
          name: godot-tests
          path: ${{ steps.godotwright.outputs.junit }}
```

## Explore: let a monkey play the game

```sh
godotwright explore                                   # 4 seeds of 600 frames from the main scene; exit 1 when something fails
godotwright explore --always "Player.health >= 0" --save   # a claim for every frame; keep each repro in .godotwright/explore/
godotwright explore --plan                            # no Godot: what would be pressed and why, and what is wrong already
godotwright explore --replay                          # play the kept repros again; exit 1 while one still fails
godotwright explore --replay --input "13 click /root/Menu/Start; 67 tap dash; 121 tap dash" --frames 123 --seed 1
```

`explore` (MCP: `godot_explore`, new in 0.12.0) lets a seeded monkey play the game headless, to find what a scripted
`play` run or scenario did not think of. At random moments it presses the input actions the scripts read (also those
a scene names or the code builds, and keys read directly) and clicks the buttons that are on screen, through scene
changes. It watches for script errors, crashes, hangs and the `always` claims, and reports each different failure
once (here `explore --always "Hero.position.y < 1000" --max-runs 150 --save` on `test/fixtures/explore`, the first
of two):

```text
explore res://menu.tscn: 4 seeds (1-4) x 600 frames, 121 Godot runs, 35.8 s: 2 problems
pressed: left x40, right x44, jump x43, dash x43
clicked: /root/Menu/Start
scenes reached: res://menu.tscn, res://level.tscn

1. error res://hero.gd:28: Cannot call method 'queue_free' on a null value.
   called from res://hero.gd:20 _physics_process()
   seeds 1, 2, 3, 4; first on frame 121 of seed 1 in res://level.tscn
   smallest input that does it (3 steps, the monkey took 9): 13 click /root/Menu/Start; 67 tap dash; 121 tap dash
   replay: godot_explore op replay, input "13 click /root/Menu/Start; 67 tap dash; 121 tap dash", frames 123, seed 1
   kept as .godotwright/explore/error-hero-gd-28-b5ce1206.json
```

- **Repeatable.** The same seeds give the same runs: the monkey has its own seeded random numbers, Godot's are seeded
  with the run's seed, and the frame rate is fixed as in `play`.
- **Shrunk.** Each failure's recorded steps are played again without the monkey, then in subsets (delta debugging)
  until no step can be left out; holds become one-frame taps where that still does it. `--max-runs` (default 80, or
  twice the seeds when that is more) caps the Godot runs; when it ends first, the report says the input is not the smallest. A hang is played again once and
  not shrunk.
- **`--always`** (`always`): claims that must hold on every frame, written as `play --expect` without a frame. A
  claim counts only on frames where its node exists and has the member.
- **`--plan`** (op `plan`) needs no Godot: the inputs with the place that reads each, the buttons of the start scene,
  actions the code reads that the Input Map lacks, and claims that name a member the node's class and script do not
  have.
- **`--save`** (`save: true`) keeps each repro in `.godotwright/explore/<name>.json`; `--replay` (op `replay`) plays
  them again and fails while one still fails, so a fixed bug stays fixed. `--list` (op `list`) shows them.
- A button or input that makes the game quit is left alone from then on and named in the report (unless the game
  quits as early without it: then it quit by itself).
- **Saves are safe.** Every run of the game gets a new, empty `user://` in the temp folder, deleted afterwards
  (`XDG_DATA_HOME`, `APPDATA` or, on macOS, `HOME` point there for that run), so the monkey cannot delete or change
  the game's real saves and settings.
- A press or click target with a space, `;` or `"` is written in double quotes: `5 press "move left"`.
- Timelines of `play`, `scenario` and `explore` take `<frame> click <NodePath>`: a left click in the middle of that
  Control, released on the next frame.

Not covered: typing, dragging, sliders, aiming with the mouse and clicks on things that are not buttons. A clean
report is no proof. Every option, the file format and the limits: [docs/explore.md](explore.md).

## Mods and patches over a game

A mod or patch often uses scripts, scenes and models that live in the game, not in
the mod's folder. Point Godotwright at the game so they count as present:

```sh
godotwright review mod/ --base game/                       # the game's source folder
godotwright review mod/ --base-files game/pck-manifest.json # files the shipped .pck holds
```

or put it in `godotwright.json` in the mod's root (paths relative to that root):

```json
{ "base": ["../game"], "baseFiles": ["../manifests/pck-files.json"] }
```

The game's classes, autoloads, input map and scenes are then known, the mod's own
files win where both have the same path, and only the mod's files are reviewed.
A file list is text with one path per line, or JSON (strings, or objects with a
`path`, `resource` or `file` key); exported names such as `x.glb.import` and
`x.gdc` map back to their source.

## Install in your coding agent (MCP)

One command for every agent, from the project folder (from version 0.19.0):

```sh
npx -y godotwright setup            # which agents are used here, and what it would add
npx -y godotwright setup --write    # add the server to the file each of them reads
npx -y godotwright setup --agent codex --agent cursor --tier cheap --lean --write
npx -y godotwright setup --remove --write
```

`setup` finds the agents by their files in the project and in your home folder and by their program on `PATH`. It writes
only files in the project, next to what is in them, and `godotwright undo` takes it back.

| Agent (`--agent`) | File |
| --- | --- |
| Claude Code, Copilot CLI (`claude`) | `.mcp.json` |
| Cursor (`cursor`) | `.cursor/mcp.json` |
| VS Code (`vscode`) | `.vscode/mcp.json` |
| Codex (`codex`) | `.codex/config.toml` |
| Gemini CLI (`gemini`) | `.gemini/settings.json` |
| opencode (`opencode`) | `opencode.json` |
| Kilo Code (`kilo`) | `kilo.json` |
| Kiro (`kiro`) | `.kiro/settings/mcp.json` |
| Junie (`junie`) | `.junie/mcp/mcp.json` |
| Qwen Code (`qwen`) | `.qwen/settings.json` |
| Factory Droid (`droid`) | `.factory/mcp.json` |
| Amp (`amp`) | `.amp/settings.json` |
| Roo Code (`roo`) | `.roo/mcp.json` |
| Google Antigravity (`antigravity`) | `.agents/mcp_config.json` |
| any agent with a shell that reads `AGENTS.md` (`agents-md`) | `AGENTS.md`: the commands to use, between two markers |
| Windsurf, Cline, Zed, LM Studio (`windsurf`, `cline`, `zed`, `lmstudio`) | they read their own folder only: it prints the lines and the file |

A file with comments is left as it is, and you get the lines to add. The paths come from each agent's documentation
(December 2026); CI starts Claude Code and Codex with the server, the others were not run.

Or one step for each client by hand. Every setup and one-click button is on the [install page](https://laaielichter.github.io/Godotwright/install.html).

| Client | How |
| --- | --- |
| **Claude Code** | Plugin with the MCP server, hooks, eleven skills and eight subagents: `/plugin install godotwright --marketplace laaielichter/Godotwright` |
| **Claude Desktop** | Download [`godotwright.mcpb`](https://github.com/laaielichter/Godotwright/releases/latest/download/godotwright.mcpb) and open it (from release 0.2.0) |
| **Cursor** | [Add to Cursor](https://laaielichter.github.io/Godotwright/install.html#cursor) (one click) |
| **VS Code** (Copilot) | [Install in VS Code](https://laaielichter.github.io/Godotwright/install.html#vscode) (one click) |
| **Codex** | `codex mcp add godotwright -- npx -y godotwright mcp --tier premium` |
| **Gemini CLI** | `gemini extensions install https://github.com/laaielichter/Godotwright` |
| **Windsurf, Zed, others** | [JSON for your client](https://laaielichter.github.io/Godotwright/install.html#other) |

The Claude Code plugin puts Godotwright in Claude's loop, so it does not depend on Claude remembering a tool:

- **Hooks:** every Godot file Claude edits is reviewed right after the edit and its errors go straight back to
  Claude; Godot errors in a command's output come with the lessons that explain them; before Claude stops, review
  errors left in files it changed are named once; and a session in a Godot project starts with a few lines about it.
  While a game runs with the live addon, the edit hooks also follow each edit into it (the
  [auto-loop](#assets-and-the-auto-loop)): what the edit changed on screen, in frame time and in errors comes back too.
  `GODOTWRIGHT_HOOKS=0` turns them off. Any agent can use them: `godotwright hook <event>` reads Claude Code's hook
  JSON on stdin (`pre-edit`, `post-edit`, `post-bash`, `stop`, `session-start`). `pre-edit` refuses edits into
  [protected paths](#protected-paths).
- **Settings (`userConfig`):** the Godot project, the Godot program, protected paths, tool sets and read-only, all
  optional. They reach the server as `GODOTWRIGHT_PROJECT`, `GODOT`,
  `GODOTWRIGHT_PROTECT`, `GODOTWRIGHT_TOOLS` and `GODOTWRIGHT_READ_ONLY`, and the hooks as
  `CLAUDE_PLUGIN_OPTION_<KEY>`.
- **Skills Claude uses on its own:** the Godot workflow, and `debug`, `perf`, `vehicles`, `world`, `model` and `patch`
  (changes to a shipped game with preflight, receipts and rollback).
- **Skills you start:** `/godotwright:review` (review the project and fix what it finds), `/godotwright:port` (port
  Godot 3 code to Godot 4), `/godotwright:learn` (teach Godotwright what the session learned) and `/godotwright:dream`
  (look back at past sessions and apply the proposals you approve).
- **Eight subagents:** `godot-reviewer` (verified review), `godot-debugger` (root cause), `godot-migrator` (Godot 3 to 4),
  `godot-performance` (measurements), `godot-shader-specialist` (shaders and materials), `godot-model-builder` (3D assets),
  `godot-test-engineer` (unit, gameplay and visual regressions) and `godot-dreamer` (turns what past sessions learned
  into lessons, applying only what you approve). Delegate a focused task; edits require an
  implementation request. Missing engine and renderer checks are reported, not counted as passes.
On Claude Code older than 2.1.275, run `/plugin marketplace add laaielichter/Godotwright` and then
`/plugin install godotwright@godotwright`. Only the MCP server, without the skills:

```sh
claude mcp add godotwright -- npx -y godotwright mcp --tier premium
```

Codex can also read it from `~/.codex/config.toml`:

```toml
[mcp_servers.godotwright]
command = "npx"
args = ["-y", "godotwright", "mcp", "--tier", "premium"]
startup_timeout_sec = 30 # the first npx run downloads the package
```

Run the agent from the Godot project folder, or pass `--project <path>` (or set `GODOTWRIGHT_PROJECT`).
Pick a profile with `--tier`. The names are about the size of your model, not about money: both are free, and there is
no paid version of Godotwright.

- `premium`: full detail, all findings with fixes. Use it with large models.
- `cheap` (the default): short output, and server instructions that walk a small model
  through checked steps (scan, look up, review before saving, review after each edit).

CI connects both Claude Code and Codex to the server on every pull request.

### The 69 tools

| Tool | What it does |
| --- | --- |
| `godot_doctor` | Start here when something is broken: the review and Godot grouped by cause, most urgent first, each with its lesson and fix, then numbered next steps |
| `godot_scan` | Map the project: scenes and node trees, scripts, signals, autoloads, input map |
| `godot_api` | Exact lookup as the project's Godot version (4.0 to 4.8) has it: signatures, inheritance, since when, Godot 3 names; `changes:4.7..4.8` |
| `godot_api_search` | Search the class reference of the project's Godot version |
| `godot_review` | AAA review with scores; also reviews unsaved code (`code` + `file`), or only what changed (`only_new`); `rules`, `categories` and `severities` narrow the list, not the scores; findings kept on purpose (`# godotwright-ignore:`, `godotwright.json`) are counted in `ignored`; `from`/`target` for upgrades between 4.x releases; `include_addons` adds `res://addons/` (a file named there is always reviewed) |
| `godot_checklist` | Every AAA rule with its fix |
| `godot_feedback` | Mark a review finding as wrong or right, or say whether a lesson helped, so Godotwright learns from it |
| `godot_lessons` | Lessons from real Godot projects (symptom, cause, fix, test) by words, Godot error, rule or topic; `gaps` lists what it cannot predict yet |
| `godot_lesson_add` | Keep a lesson learned here, scrubbed of names, paths and code; it comes back when the same error does |
| `godot_dream` | Look back between sessions (learning file, journal, optionally session transcripts) and propose draft lessons, project hints, merges, retirements and fixes for contradictions, each with its evidence; nothing changes until `apply` |
| `godot_usages` | Every place a name or `res://` path is used: code, scenes, connections, groups, settings |
| `godot_diff` | A diff by meaning against git: scene nodes added, removed, moved or renamed, properties with resource ids resolved, connections, script functions, signals and exports, settings and shader uniforms; marks what the change breaks elsewhere (a connection to a removed function, a saved `@export` value, callers with the wrong argument count) |
| `godot_impact` | What a change reaches: every scene that loads the changed files (default: what differs from git), whether it is global (autoload, `project.godot`), the tests and saved scenarios that cover it, and the checks to run |
| `godot_merge` | A three-way merge of `.tscn`, `.tres` and `project.godot` by meaning: nodes by path, properties one by one, resource ids of both sides renumbered so they fit, `load_steps` recounted; only a property both sides changed differently is a conflict. Finishes a merge git stopped on, or previews merging a branch; `godotwright merge --install` makes git use it by itself |
| `godot_bisect` | Which commit broke it: reviews the project as it was at each commit (copies from git, the working tree is not touched) and halves the range to the first commit with the problem, with the findings and the files that commit changed |
| `godot_format` | Formats GDScript to the official style guide without changing what it means: a guard compares the tokens before and after, and a file that is not valid GDScript is skipped with the reason. C# files go through `dotnet format` and are kept only when their outline is the same and the project still builds |
| `godot_uid` | Keep `.uid` files (Godot 4.4+) next to their files after a move outside the editor: each `.uid` left behind is paired with the file that moved (git renames, references, content, a name that fits; never a guess between two) and moved there, paths follow with the uid kept, files without a `.uid` get one; uid clashes and uids no file has are reported. Op `check` for CI |
| `godot_metrics` | Cyclomatic complexity per function with a grade; the signal flow (who emits, who connects, signals never emitted or never connected, connections to a missing method; also as mermaid); project statistics and the heaviest scenes |
| `godot_tilemap` | The cells of a TileMapLayer, read from and written to the scene file: a map with a legend, set, fill, erase, clear, checked against the TileSet |
| `godot_animation` | The animations of an AnimationPlayer in the scene file: read tracks and keyframes, create an animation, add value and method tracks, set keys, length and loop mode |
| `godot_new` | A new project (2D, 3D or UI), a typed script from a template that passes the review, or a shader |
| `godot_preset` | Export presets without the editor: list, add, change, remove (renumbered as Godot needs) |
| `godot_translations` | Register translation files, and check a CSV against the `tr()` keys the code uses |
| `godot_editor` | Optional: see and drive the open editor through a small addon (localhost, token): open scenes and unsaved state, selection, the edited tree, logged errors, save, reload, play, stop, screenshot. See [editor-bridge.md](editor-bridge.md) |
| `godot_collisions` | Physics layers and masks from the scenes: every body, area and ray by name and bit value, who detects whom between two of them with the exact mask to set, and what can never work (a mask on an empty layer, monitoring off, no shape) |
| `godot_rename` | Rename a name or move a file everywhere at once, keeping connections, node paths and `.uid` files right. A C# class, method, property or `[Signal]` is renamed by the C# language server, and scenes, resources and GDScript follow |
| `godot_project_edit` | Change settings, input actions and autoloads in `project.godot`, touching only that entry |
| `godot_scene_edit` | Make a scene, add (one or many), remove, rename, move and duplicate nodes, set properties and groups, connect signals, attach scripts and make instances editable in a `.tscn`; paths follow a rename or move; refuses a change Godot would drop on the next editor save |
| `godot_resource_edit` | Edit a `.tres` (properties, sub_resources, uids kept) and import settings (`.import` options, per-animation, mesh, material and node options, importer switch); a written `.import` is reimported headless and checked |
| `godot_migrate` | Rewrite Godot 3 GDScript, C# and shaders to Godot 4 where that is mechanical, and list what is left |
| `godot_shader` | Review every shader against Godot's shader tables and compile it with Godot headless; `gpu: true` also draws it for GPU driver errors; errors as `file:line` |
| `godot_code` | Godot's own GDScript language server, kept warm: diagnostics at the project's warning levels, hover (inferred types and signatures), definition, references, symbols and completion, also for unsaved code. A `.cs` file is answered by the C# language server `csharp-ls` (you install it) with the same ops |
| `godot_deps` | The project as a graph of files from where the game starts: unused files with their size (paths the code builds count), why a file is used, what a scene loads with it, scene loops Godot cannot load, and `graph` for a Mermaid dependency diagram |
| `godot_undo` | Undo the last Godotwright writes (edits, renames with their moves, migrations, fixes, model builds), newest first; a file changed by hand since is left alone |
| `godot_fix` | Apply the mechanical fixes for review findings, each labelled `safe` or `check`, uid repairs across files included; shows them first, then reviews the changed files again |
| `godot_check` | Run Godot headless (load every script and scene, compile every shader) and report errors as `file:line`, runtime errors with their call chain; `shaders: true` also draws every shader; `compare_godot` diffs against a second Godot |
| `godot_test` | Run GUT or GdUnit4 tests headless; only what failed, with `file:line` |
| `godot_play` | Run a scene with an input timeline and return the values you watch per frame; `until` a condition, `signals` with their frame, `summary` per value, `expect` claims |
| `godot_debug` | Godot's own debugger without the editor: stops at every script error and at your breakpoints ("player.gd:42", "Player.take_damage if amount > 5"), with the locals, the members the function uses, what is null or freed and the callers; writes values down on every hit, follows lines and shows what each changed, or keeps the game standing still so you can step and ask |
| `godot_export` | Before an export: files the presets leave out although the game loads them, plain data files missing from `include_filter`, paths built under excluded folders; with `pck`, what an exported pack holds |
| `godot_export_run` | Export headless (pack, release, debug or patch), check the file and the pack's contents against what the game loads, then run the build for some frames with runtime errors and call chains |
| `godot_scenario` | Keep a passing `godot_play` run as a regression test in the project (`save` runs it once more first), `list` them, `run` one or all with every failing claim, its value and frame |
| `godot_explore` | Find what no scripted run thought of: a seeded monkey plays the game headless (it presses the input actions the scripts read and clicks the buttons on screen, through scene changes) and reports each script error, crash, hang and broken `always` claim with the frame, the scene and the smallest input that still does it; the same seeds give the same runs; `plan` needs no Godot, `replay` plays kept repros again |
| `godot_session` | Load a scene once and keep the game running between calls, headless and paused, until you stop it |
| `godot_game` | Look at and drive that running game: live tree, get and set values, call, eval, step frames with input until a condition holds, 3D layout (floating, buried, scale), rays, UI issues per window size, hot reload of edited scripts (state kept), new errors with their call chain |
| `godot_logs` | The errors of a game the user ran from the editor (F5/F6), read from the log file the game writes (`user://logs/godot.log`, found as Godot finds it): `file:line`, call chain and lessons, in any editor language; a `since` cursor returns only what is new and follows new runs and log rotation. GDScript runtime errors of editor runs reach the log from Godot 4.5 on; for older Godot the answer says to look in the debugger |
| `godot_look` | Judge how a scene looks, like an art director: exposure, contrast, palette drift, and per object hidden, blends in, floating or sunk, contact shadow, believable size, texture detail; an ID pass, silhouettes and a shadowless render say which pixel is which object; a 0-100 score, an annotated PNG and `expect` claims (`"Crate grounded"`, `"score >= 70"`). Renders the scene, a session started with `render`, or the live game |
| `godot_tune` | Try a value in the running game (a session, or the live game) and see what it does to the frame, then save the values you keep into the scene or resource they come from (dry run first, journaled); values set by code, animations or imported models are refused with the reason |
| `godot_capture` | Record a scene with Movie Maker at a fixed frame rate with an input timeline: a contact sheet, motion and pops, sound loudness (LUFS), true peak and clipping, and an mp4 with sound when ffmpeg is installed |
| `godot_feel` | Measure how a character controller feels in an arena, headless and frame-exact: input latency, acceleration, stop and turn, top speed, the jump arc (apex, time to apex, airtime, gravity ratio, hang, variable height), coyote time and jump buffer in frames, camera lag and jerk, hit-stop; judged against a genre or `.godotwright/feel.json` with the value to change; `display` adds frame pacing and GPU time; `save` keeps the jump as a scenario |
| `godot_sound` | The sound pass: `scan` (silent jump, shoot, damage, death and pickup events, players without a stream or played every frame, unknown buses, players nothing plays), `measure` (loudness, true peak, clipping, lead-in silence, kinds more than 3 LU apart; `.ogg` through Godot with `render`), `generate` (a seeded sound effect from nine presets, byte-identical per seed), `wire` (a player in the scene and a `play()` line in the script, journaled) |
| `godot_playtest` | Play a 2D level to its goals with the real controls: completable and in how many frames, unreachable goals with the nearest reachable place and a map, stuck spots, soft locks, respawns; `replay` and `save` the recorded input; 3D levels by navigation path |
| `godot_live` | The game the user runs with F5, through an optional addon (localhost, token, never in a release export): status, tree, values, layout, monitors, frame and GPU times with spikes, the real frame from the real GPU, input timelines |
| `godot_perf` | Measure a scene's frame times: p50/p95/p99 against a budget, the slowest frames and what changed on them, the GDScript functions that take the time, the change since the last run |
| `godot_world` | Look over a whole 3D world as it stands once the scene runs, also one that code builds: what hangs in the air, lies under the ground or inside something else, is placed twice, flickers, does not meet or has no collision, each with node and position |
| `godot_saves` | Test the game's save files: save in a user:// of its own, load in a new run, compare the watched values, then load the file missing, empty, cut off, garbled and without each key; saves kept from earlier versions are loaded again |
| `godot_netplay` | Test a multiplayer game with itself: a server and clients on this machine over a network with delay, jitter and loss, each with its steps (a late join, a leave, a broken connection), and what every client holds compared with the server |
| `godot_leaks` | Load, run and free a scene in cycles and report what grows per cycle: orphan nodes by class, script and scene with where they were made and removed, nodes left behind, objects that are not nodes, what Godot held at exit; fails over a budget |
| `godot_screenshot` | Render a scene or a `.glb` to a PNG and say how much is drawn and whether it is blank; with `baseline`, a visual test: unchanged as text only, or the percent changed, the areas of change and moves, and a diff picture |
| `godot_model_brief` | One page before you build, for small models: the kind to start from, parts, size, rules and the order of tools |
| `godot_model_identify` | What a thing is: parts, pivots, typical size with its source, variants (English, Dutch, Spanish, German, French or Punjabi) |
| `godot_model_spec` | The model spec format, an example and the ready-made kinds |
| `godot_model_library` | Search over a thousand ready-made base recipes (furniture, street, storage, nature, buildings, vehicles, props) in English or Dutch; build one by id or take its spec as the start of your own |
| `godot_model_build` | Build a clean `.glb` from a kind or a spec (inside the project), and lint it |
| `godot_model_lint` | Score a `.glb`; with `archetype` also check it is what it should be |
| `godot_model_view` | See a `.glb` as text: front, side and top views, parts with sizes, parts that do not touch |
| `godot_model_inspect` | What is in a `.glb`: nodes, triangles, textures, size |
| `godot_asset` | A `.glb` as Godot imports it: scale (centimetre exports), origin, front axis, collision, LODs, draw calls; `op fix` writes the `.import` or moves the origin in the file (dry run, journaled, reimported) |
| `godot_docs` | API docs of the project's own classes from their `##` doc comments: a table of the scripts with doc coverage, or one class in full (signals, enums, constants, public variables and functions with signatures and descriptions as Markdown); `undocumented` lists the gaps |

## API docs from doc comments

`godotwright docs` (MCP: `godot_docs`) reads the project's GDScript files, without Godot, and gives the API of each
script: `class_name`, `extends`, the script description, and every signal, enum (with its values), constant, public
variable (type and default) and public function (signature, return type, `static`) with the `##` doc comment directly
above it, or at the end of its line for variables, constants, signals and enum values. Names that start with `_` are
private. BBCode becomes Markdown (`[param x]`, `[member y]`, `[method z]`, `[code]`, `[codeblock]`, `[b]`, `[url]`), and
`@tutorial`, `@deprecated` and `@experimental` are kept. `res://addons/` is left out unless `--include-addons` is given
or the path points into it. C# scripts are not covered.

```sh
godotwright docs                      # a table: every script with member counts and how much is documented
godotwright docs --class Player       # one class in full (a class_name, a res:// path or a file name)
godotwright docs --undocumented       # only the gaps, per script
godotwright docs --format json        # everything as JSON
godotwright docs --out docs/api       # one Markdown file per class and index.md (docs.json with --format json)
godotwright docs --out API.md         # one combined document
```

Nothing is written without `--out`. Files go through the journal, so `godotwright undo` removes the ones inside the
project, and a protected path is refused.

The review rule `quality/undocumented-public-api` (info) reports a `class_name` script whose public functions have no
doc comment, one finding per script. It is opt-in: it runs only when `godotwright.json` gives it a level,
`{"review": {"rules": {"quality/undocumented-public-api": "info"}}}`.

## UI and export-target rules

Read from the scenes alone (`structure/ui-*`); a node whose type the scene does not state (an instance) is never judged:

- `structure/ui-mouse-blocker` (warning): a full-rect `Control`, `ColorRect`, `TextureRect` or `Panel` that still
  takes the mouse and is a later sibling of a branch with buttons, so it gets their clicks.
- `structure/ui-focus-neighbor-missing` (warning): a `focus_neighbor_*`, `focus_next` or `focus_previous` path that
  names no node.
- `structure/ui-small-touch-target` (info): on a project with an Android or iOS preset (or a handheld orientation), a
  button with a fixed size under 44 x 44 pixels.
- `structure/ui-no-initial-focus` (info): a screen with two or more focusable buttons where no script calls
  `grab_focus()`, in a project whose Input Map binds a joypad.
- `structure/ui-low-contrast` (info): a font colour on a Label or flat Button against the flat colour of the ColorRect
  or Panel behind it with a WCAG contrast ratio under 3, with the ratio.

Read from `export_presets.cfg`; without a preset for a platform nothing about it is reported:

- `structure/web-unsupported-api` (warning, a Web preset): `OS.execute`, `OS.create_process`,
  `OS.get_executable_path`, `Thread.new()` when the preset has thread support off, `FileAccess` and `DirAccess` on a
  literal disk path, and a GDExtension without a `web.*` library. Scripts that check the platform themselves
  (`OS.has_feature`, `OS.get_name`) and editor scripts are left alone.
- `structure/mobile-unsupported-api` (info, an Android or iOS preset): `OS.execute`, `OS.create_process`,
  `DisplayServer.window_set_size` and `window_set_position`.
- `structure/mobile-renderer` (info): `rendering/renderer/rendering_method.mobile` set to `forward_plus`. Godot's own
  default for that override is `mobile`, so a project that does not set it is fine.
- `structure/export-feature-tag-unknown` (info): `OS.has_feature("x")` with a literal that is neither a built-in
  feature tag nor in a preset's `custom_features`.
- `structure/export-filter-excludes-used` (warning): a file a script or scene loads that a preset's `exclude_filter`
  drops, or a plain file read with `FileAccess.open("res://...")` that no `include_filter` names. Filters match as in
  Godot: `*` also crosses `/`, patterns are separated by commas.

## More of the project, reviewed from its files

Since 0.11.0 the review reads more than the scripts. None of this needs Godot, and each rule is in the
[rule reference](rules.md) with its default severity and its fix.

- **Dead code**: `quality/unused-private-function` (a `_function` no script of its class or subclasses calls, no scene
  connects to and no string names), `quality/unused-parameter` (never read in the body; the fix is the `_` prefix),
  `quality/unused-local-variable`, `quality/unused-private-variable` and `quality/unreachable-code` (statements after
  an unconditional `return`, `break` or `continue`; a warning). Names are resolved as `godotwright usages` does: code
  tokens, the strings Godot looks names up in (`call("name")`, `Callable(self, "name")`, `has_method`, tween and
  animation tracks), scene connections and C# code. Engine callbacks, overrides, signal handlers, callbacks passed as
  a value, names built at run time (`"_on_" + state`), classes with an unknown base and `@warning_ignore` stay quiet.
  Public functions are never reported. Every message says how sure the check is.
- **Duplicate code**: `quality/duplicate-code` reports repeated runs of 60 tokens or more over 6 lines or more in the
  project's own scripts (not `addons/` or tests): one finding per group at its first copy, naming the others, for the
  20 largest groups. Copies that differ only in their strings and numbers are matched too.
- **Cognitive complexity**: `quality/high-cognitive-complexity` is an info from 15 and a warning from 30, and names
  the three statements that add most, with their lines. Nesting weighs more the deeper it goes; an early `return`
  counts nothing, and a `match` counts once however many arms it has.
- **Style**: `quality/else-after-return`, `quality/duplicated-load` (the same `res://` path in two `load()` or
  `preload()` calls of a script), `quality/line-too-long` (over 120 columns with a tab as 4; not for a long string, a
  URL or a load path), `quality/class-member-order` (the first member out of the style guide's order),
  `quality/comparison-with-boolean` and `quality/expression-not-assigned` (`a == b` on its own line; a warning).
- **Advisory rules take no points**: `quality/line-too-long`, `quality/class-member-order`, `quality/duplicate-code`,
  `quality/high-cognitive-complexity` and the four `quality/unused-*` rules are listed as infos
  (`review --severity info`, `--rule`, `--json`, SARIF) and do not lower the scores. `godotwright.json` can turn each
  off.
- **Input Map** (`project.godot` `[input]`): `structure/unused-input-action` (an action no script, scene, resource or
  data file names), `structure/duplicate-input-binding` (one key, mouse button, joypad button or axis direction on two
  gameplay actions; one finding per pair), `structure/input-no-gamepad` (keyboard-only actions in a project that binds
  a joypad elsewhere) and `structure/input-action-no-events` (an action with no events that nothing binds or presses
  at run time). Names the code builds with `+`, `%` or `format()` keep the rule quiet.
- **Audio buses** (`default_bus_layout.tres`, or the file `audio/buses/default_bus_layout` names):
  `structure/unknown-audio-bus` for an AudioStreamPlayer (also 2D and 3D) in a scene, `AudioServer.get_bus_index("X")`
  or `player.bus = "X"` with a bus the layout does not have, with the nearest bus name; Godot plays such a sound on
  Master without a word. `structure/unused-audio-bus` for a bus no player, script or other bus uses. Both stay quiet
  when the game adds or renames buses itself.
- **Animation tracks**: for the animations an AnimationPlayer holds in its scene, `structure/animation-missing-node`
  (a track whose node does not resolve from the player's `root_node`; `%Unique` names, instanced and inherited scenes
  are followed) and `structure/animation-unknown-property` (a value or bezier track on a property that reads as a typo
  of one the node has). Godot skips such a track at run time.
- **Addons and GDExtension**: `structure/plugin-missing` (enabled in `editor_plugins/enabled`, not in the project),
  `structure/plugin-cfg-invalid`, `structure/plugin-not-enabled`, `structure/gdextension-library-missing` (a warning
  when no Windows, Linux or macOS library is there, otherwise an info with the platforms that miss) and
  `structure/gdextension-compat` (`compatibility_minimum` above the project's Godot version).
- **Multiplayer**: `api/rpc-without-annotation` (`rpc("name")`, `rpc_id(peer, "name")`, `name.rpc()` or
  `name.rpc_id()` on a function without `@rpc`, which Godot refuses at run time), `api/rpc-any-peer-unchecked` (an
  `@rpc("any_peer")` function that never reads `multiplayer.get_remote_sender_id()` or checks
  `multiplayer.is_server()`) and `structure/synchronizer-missing-property` (a MultiplayerSynchronizer whose
  replication config names a node that does not resolve from its `root_path`).
- **Scripts that cannot be parsed**: a binary file named `.gd`, a truncated script, one with merge markers or a
  bracket that never closes is `structure/parse-error` (error) at the line, instead of a clean score. Everything else
  about syntax stays with `godot_check`.

A review writes nothing into the project: the memory `--only-new` compares with is in Godotwright's state folder
(`$GODOTWRIGHT_HOME`), and `review --no-remember` or a `--read-only` MCP server keeps none.

## MCP prompts

The server also offers prompts (in most clients a slash command), each a short numbered workflow with two optional
arguments (`path`, `goal`): `fix-failing-check`, `review-and-fix`, `safe-rename`, `new-feature`, `port-godot3`,
`performance-pass` and `playtest`. A prompt names only tools that are enabled: with `--tools` or `--read-only` a step whose tool is
missing is left out, and a prompt that cannot work without it is not offered.

## Answer size, unknown arguments and failed writes

- **Long answers are cut, and say so.** An MCP answer over 60,000 characters (`GODOTWRIGHT_MAX_ANSWER`) is cut at a
  line. Its last line gives the lines and characters shown and in total and how to get the rest, and
  `_meta["godotwright/truncated"]` holds the same numbers. `godot_scan` and `godot_usages` take `offset` for the next
  part; the other tools name the argument that narrows the call.
- **Unknown arguments are errors.** A misspelt argument is not dropped: the error names it, the nearest real argument
  and the full list, and nothing runs.
- **The server answers while it reviews.** `godot_review` works in slices and lets other requests in between; a
  `notifications/cancelled` stops it.
- **A write that fails midway is rolled back.** When the disk refuses a file of a rename, fix, format, migration or
  merge, the journal puts every file the call wrote back as it was, removes the files and folders it made and says
  "Nothing was changed". If a file cannot be put back either, the entry is stored so `undo` can.
- **Writes stay inside the project.** A path that passes through a symbolic link to a place outside the project is
  refused with the reason. A link that stays inside the project works as before.

## Tool sets and read-only mode

Every tool definition goes into the agent's context on every turn. All 69 cost about 157,000 characters (about
39,300 tokens); the `core` set about 24,900 (about 6,200 tokens). Load only what the work needs, or run lean (below):

```sh
godotwright mcp --tools core            # or GODOTWRIGHT_TOOLS=core
godotwright mcp --tools core,run,godot_session,godot_game
godotwright mcp --read-only             # or GODOTWRIGHT_READ_ONLY=1
godotwright mcp --lean                  # two tools instead of all: see Lean mode
```

| Set | Tools | Size of the tool list |
| --- | --- | --- |
| `core` | scan, api, api_search, review, check, code, doctor, fix, usages, lessons, feedback, undo, checklist | 13 tools, ~25,000 characters |
| `edit` | rename, scene_edit, project_edit, resource_edit, migrate, shader, lesson_add, dream, format, uid, tilemap, animation, new, preset, translations | 15 tools, ~38,000 |
| `verify` | diff, impact, merge, bisect, collisions, metrics, docs | 7 tools, ~13,700 |
| `run` | test, play, debug, scenario, explore, perf, leaks, world, saves, netplay, screenshot | 11 tools, ~30,900 |
| `game` | session, game, editor, logs | 4 tools, ~10,100 |
| `look` | look, tune, capture | 3 tools, ~6,800 |
| `live` | live | 1 tool, ~3,000 |
| `playfeel` | feel, sound, playtest | 3 tools, ~9,300 |
| `export` | export, export_run, deps | 3 tools, ~5,900 |
| `model` | model_brief, model_identify, model_spec, model_library, model_build, model_view, model_lint, model_inspect, asset | 9 tools, ~14,500 |
| `all` (default) | everything | 69 tools, ~157,000 |

Sizes are the length of the JSON of the tool list as the server sends it (`tools/list`), measured on this version;
tokens are counted as characters divided by four.

Sets and single tool names mix (`core,godot_play`; the `godot_` prefix may be left out). An unknown name stops the
server with the valid names. The server instructions name only the tools that are enabled, so a small model is never
told to call a tool that is not there. The default stays `all` on both tiers, so nothing changes for existing setups.

`--read-only` means "does not change the project's files":

- left out: `godot_undo`, `godot_model_build` and `godot_export_run`, which always write;
- kept, but `write: true` is refused, so they show their dry run: `godot_fix`, `godot_rename`, `godot_scene_edit`,
  `godot_project_edit`, `godot_resource_edit`, `godot_migrate`, `godot_merge`, `godot_format`, `godot_uid`,
  `godot_tilemap`, `godot_animation`, `godot_preset`, `godot_translations`, `godot_asset`;
- refused: `godot_debug` with a function call in an expression (a call can change anything; names of variables and members are fine), `godot_scenario` op `save`, `godot_explore` with `save`, `godot_game` ops `set`, `call` and `eval`, `godot_tune` ops `set` and `reset` and `write: true`, `godot_look` with `update_baseline`, `godot_live` ops `install`, `uninstall` and `input`, `godot_feel` and `godot_playtest` with `save`, `godot_saves` with `keep`, `godot_sound` with `write: true`, `godot_dream` with `apply`,
  `godot_screenshot` with `model`, `baseline` or `update_baseline` (they write the picture into the project),
  `godot_new` (a new project always; a script or shader unless `write: false`), and every `godot_editor` op except `status`, `selection`, `inspect`, `tree`, `is_scanning`, `errors` and `ops`.
  `godot_scenario` op `run` still runs, but reports a missing screenshot baseline as missing (as `godotwright ci`
  does) instead of saving it;
- kept as they are: the review, API and lessons tools and `godot_logs` (they write only counters to the local
  learning file in your home folder, which `GODOTWRIGHT_LEARN=0` turns off), and the tools that run Godot.

Read-only does not make an untrusted project safe: `godot_check`, `godot_test`, `godot_play`, `godot_debug`, `godot_explore`, `godot_perf`,
`godot_leaks`, `godot_world`, `godot_saves`, `godot_netplay`, `godot_screenshot`, `godot_session` and `godot_doctor` (when Godot is installed) run the project's own
scripts, and Godot rewrites its cache in `.godot/`. For a project you do not trust, also leave out the sets that run
Godot (`--tools core` still has `godot_check` and `godot_doctor`; pass `godot: false` to the doctor) or do not install
Godot where the agent runs.

## Lean mode: two tools instead of 69

```sh
godotwright mcp --lean                  # or GODOTWRIGHT_LEAN=1
godotwright mcp --lean --tools core,verify --read-only
```

A full tool list is paid on every turn, whether a tool is called or not, and some clients stop at 40 tools. With
`--lean` the server offers two:

- **`godot`** runs any tool by name: `{"tool": "review", "args": {"files": ["res://player.gd"]}}` (the name with or
  without `godot_`). Its description names every enabled tool by set, and stays under 1,024 characters, the limit some
  clients set; `godot_help` without arguments adds one line on what each is for.
- **`godot_help`** gives a tool's description and parameters (`{"tool": "review"}`), finds a tool by words
  (`{"query": "collision layers"}`), or lists them all.

| | Tools in the list | Size of the tool list |
| --- | ---: | --- |
| full (default) | 69 | ~157,000 characters (~39,300 tokens) |
| `--tools core` | 13 | ~25,000 (~6,200 tokens) |
| `--lean` | 2 | ~2,300 (~580 tokens): 98% less |
| `--lean --tools core` | 2 | ~1,700 |

The tools, their checks, results (structured results included), tool sets and read-only refusals are the same. A call
with a wrong, missing or unknown argument is answered with what is wrong and the tool's parameters, so one bad call
corrects itself; unknown arguments are an error here (the full server drops them), because the model has not seen the
parameters. The server instructions say how to call, and keep naming the tools as `godot_...`.

What you give up: the model reads a tool's parameters with one extra call the first time it uses it, and a client
that asks for permission per tool sees one tool, `godot`, for everything (use `--read-only` or `--tools` to limit
what it can do). Use it with clients that have a tool limit, with small context windows, and next to other MCP
servers. Clients that load tool definitions on demand by themselves gain less.

## Structured results

`godot_review`, `godot_check`, `godot_doctor`, `godot_test` and `godot_explore` declare an `outputSchema` and return
`structuredContent` next to the same text as before (clients that read only the text see no change). One compact shape:

```json
{
  "ok": false, "errors": 1, "warnings": 3, "truncated": 0,
  "findings": [
    { "file": "res://player.gd", "line": 4, "severity": "error", "rule": "api/wrong-arguments", "message": "..." }
  ]
}
```

Each finding has `severity` and `message`, and when known `file` (`res://`), `line`, `rule`, `source` (where it was
found: script, scene, import, run, review, godot, test) and `count` (how often Godot printed it, or how many places a
doctor problem has). `findings` is capped like the text (15 on the cheap tier, 200 on premium) and `truncated` says how
many were left out. Per tool:

- `godot_review`: `project`, `overall`, `categories` (score per category) and `ignored` (findings of the whole project
  left out by godotwright-ignore comments and rules off in `godotwright.json`); the findings are those the text lists
  (same `files`, `rules`, `categories` and `severities`; infos left out on the cheap tier with brief detail). `ok`,
  `errors` and `warnings` count the files named, or the whole project, whatever `rules`, `categories` and `severities`
  show. With `only_new` the text shows the delta and the JSON the current findings.
- `godot_check`: `godotVersion`, `scripts`, `scenes`, `shaders`, `frames` (when it ran the game). With `compare_godot`
  the findings are only what the second Godot reports.
- `godot_doctor`: `godot` (ran, not installed, skipped, failed), `overall`, `next` (the numbered steps); each problem is
  one finding at its first place. It is never an error result.
- `godot_test`: `framework`, `tests`, `passed`, `failed`, `skipped`; failing tests come first with rule `test/failure`
  or `test/error`, then what Godot printed.
- `godot_explore`: `op`, `scene`, `inputs` (what the monkey presses); each different failure is one finding with rule
  `explore/error`, `explore/claim`, `explore/crash` or `explore/hang`, and `repros` holds, in the same order, the
  `input`, `frames` and `seed` that play it again, `minimal` and `saved`. op `plan` lists `problems`.

An error result (`isError`) still carries `structuredContent` when the tool got that far (a check with errors, failing
tests, a review of a file that is not in the project). MCP clients skip the schema check on error results; the schema
holds there too. When Godot is missing there is only the text.

## Progress and cancel

Every tool call runs Godot inside a run context. When the client sends a `progressToken`, Godotwright sends
`notifications/progress` for each Godot run: the phase when it starts (`import: started`, `load: started`,
`play: started`, `export: started`, `shader compile: started`, `session: loading res://main.tscn`) and, at most about
once a second, what Godot reports: import steps with their percentage, `load: 60/212 files` for a check, and
`play: frame 120/600` for play, perf, leaks and scenarios. `progress` counts up by one; there is no `total`.
SDK clients that pass `resetTimeoutOnProgress` keep a long `godot_check` or `godot_test` alive this way.

When the client cancels the call (`notifications/cancelled`), Godotwright stops the Godot process and every process it
started (its process group on Linux and macOS, `taskkill /T` on Windows), waits for it to exit, and does not start the
next step of that call. `godot_session` op `start` stops the game it was starting. Godot processes still running when
the server exits are stopped too. The CLI is unchanged: there Godot stays in the terminal's process group, so Ctrl+C
reaches it.

## Protected paths

Some folders must stay byte-identical: an installed game, a base project a mod is laid over. Name them in a
`godotwright.json` under `"protect"`:

```json
{ "protect": ["installed-code", "baseline-authoring"] }
```

Entries start at the folder of that `godotwright.json`; `res://...` means the same (the folder is the project), and
`../baseline-authoring` works from a project's own file. Godotwright reads the `protect` lists of every
`godotwright.json` in and above the folder written to, in and above the folder the agent runs in and the server's
default project, and in the direct subfolders of the folder the agent runs in, so the list can live outside what it
protects (changing a file inside a protected folder to add it would break the byte-equality it guards).
`GODOTWRIGHT_PROTECT` (paths separated by commas or the OS path separator; relative to the working folder) and the
Claude Code plugin's "Protected paths" setting add more.

What is refused:

- **Godotwright's own writes**, in every client (the CLI too): `godot_scene_edit`, `godot_project_edit`,
  `godot_resource_edit`, `godot_fix`, `godot_migrate`, `godot_rename` (both ends of a move), `godot_model_build`
  (`out` and `contract_out`), `godot_export_run` (`out`), `godot_screenshot` (a model's picture, `out`, and a baseline
  it would make or update; comparing one still works), `godot_scenario` op `save` and new baselines of its screenshot
  steps, and `godot_undo` (checked for every file before any is put back). The tool returns an error that names the path and the `godotwright.json` that protects
  it; dry runs still work. A call that touches several files stops at the first protected one; what it wrote before
  stays in the journal, so `godot_undo` can revert it.
- **Claude Code's own edits**, with the plugin: a `PreToolUse` hook on `Write`, `Edit`, `MultiEdit` and
  `NotebookEdit` denies the call with the reason (`permissionDecision: "deny"`). It looks only when a `protect` list
  or setting is in reach, so other edits cost nothing extra.
- **The list itself**: a `godotwright.json` that holds a non-empty `protect` list is guarded the same way, so an agent
  cannot edit the list away before its next write; change it by hand. A symlink is followed to its target, also when
  the target does not exist yet.

Not covered: **Bash commands are not parsed** (`cp`, `sed -i`, `>` or `git checkout` into a protected folder go
through), and neither are other MCP servers. Claude Code's own permission rules (`"deny": ["Edit(./installed-code/**)"]`
in `.claude/settings.json`) can add a second line of defence. Godot's cache folder `.godot/`
inside a protected project is not protected: `godot_check` and the other tools that run Godot update it, as Godot
itself does when it opens the project. Like every hook, the hook fails open: when Godotwright cannot run or the input
is not what it expects, it allows the edit and says nothing.

## Learning

Godotwright learns from every use, on your machine:

- **Rules Godot keeps contradicting.** After each `check`, it compares the review with
  what real Godot reported. When an error rule is contradicted 3 times here and never
  confirmed, its findings become warnings, marked as hints.
- **False alarms.** `godotwright learn feedback wrong "<finding line>"` (or the
  `godot_feedback` MCP tool) hides that finding in later reviews.
  This is a vote that the rule was wrong, kept on this machine only. A finding the team keeps on purpose belongs in
  the project instead: a `# godotwright-ignore: rule-id` comment or `godotwright.json` `"review"` (see the review
  section), which every machine, the hooks and CI read, and which is never feedback.
- **API lookups.** When a lookup finds nothing and the next one does, the next failed
  lookup of the same name says what it usually means.
- **Rules that cry wolf.** A rule whose findings were marked wrong 5 times here, and wrong at least three times as
  often as right, is reported one level lower (an error becomes a warning, a warning an info). One local "right"
  keeps it where it was, whatever other installs said.
- **Lessons.** `godot_lessons` (or `godotwright lessons`) answers from lessons learned in real projects: what went
  wrong, why in Godot terms, the fix and how to test it. `godot_check` prints the lesson under a Godot error it
  explains, and `godot_review` names the lesson behind a finding. Say whether a lesson helped (`godot_feedback` with
  `lesson`): lessons that help rank higher, ones marked wrong more often than right stop showing up unasked.
- **Lessons you teach it.** When a fix took more than one try, keep it with `godot_lesson_add` (or
  `godotwright lessons add`), with the Godot message it explains. Names of the project, paths, links, e-mail
  addresses, codes, keys and source code are replaced before it is stored; a lesson that is mostly names is refused.
  The next time Godot prints that message, the check shows your fix.
- **What to teach next.** `godotwright learn gaps` (or `godot_lessons` with `gaps: true`) lists the Godot errors the
  review did not predict and no lesson explains yet, most frequent first. A gap that many installs share is the next
  review rule.

Nothing leaves your machine unless you say yes. The learning file (`godotwright learn` shows where) holds
counters, rule names, API names and message templates without names or paths; findings
marked as wrong are stored as hashes; lessons you add are stored scrubbed and are never sent.

```sh
godotwright learn          # status: what was learned, where the file is
godotwright learn off      # stop learning (or set GODOTWRIGHT_LEARN=0)
godotwright learn on
godotwright learn reset    # forget everything
godotwright learn preview  # the exact report sharing would send
godotwright learn share on # opt in: send anonymous counts once a day
```

Sharing helps every user: what many installs learn ships with later releases.
It is off by default, sends no code, file names, paths or project names, and
respects `DO_NOT_TRACK`. See [PRIVACY.md](../PRIVACY.md).
Set `GODOTWRIGHT_HOME` to keep the file somewhere else.

Godotwright also learns for free from public projects: every week the Learn
workflow reviews the official Godot demos, and the same demos written for Godot 3,
checks them with real Godot, and records which rules Godot confirmed or
contradicted. That, plus what opted-in installs share, ships in `data/learned.json`:
API hints for common typos, and rules Godot keeps contradicting.
What your own machine saw wins: one confirmation by Godot keeps a rule an error.

Lessons from real builds also become rules. `data/lessons.json` holds 377 anonymised lessons from large Godot 4
projects (helicopters and ships landing on moving decks, open worlds tens of kilometres wide, cockpits and head-up
displays, streaming and levels of detail, VFX and shaders, runtime-loaded models, audio, UI, installers for shipped
games, headless test rigs and frame-time measurement): no code, no names, no paths, and a test runs every one through
the same scrubber that local lessons go through. The ones a review can catch are rules, such as `api/infer-variant`
on loop variables over untyped arrays, `api/override-signature`, `api/void-return-value`,
`api/freed-check-order`, `api/parse-into-typed`,
`api/duplicate-declaration`, `api/coroutine-without-await`, `api/timer-start-outside-tree`,
`api/multimesh-format-after-count`, `api/multimesh-unplaced-instances`, `quality/cell-count-overflow`,
`performance/runtime-gltf-mipmaps`, `performance/subviewport-always`,
`quality/shader-reads-own-depth`, `quality/time-modulo-window`, `quality/worker-task-not-waited` and
`model/opaque-glass`.
[LESSONS.md](../LESSONS.md) tells the story behind them, and [LESSONS-ROADS.md](../LESSONS-ROADS.md) does the same for
a road network generator (links, bridges, viaducts over rail and motorways, roundabouts, guard rails). Lessons you keep locally can be proposed for everyone:
`godotwright lessons export` prints them as entries for `data/lessons.json`; nothing is sent.

For maintainers, `godotwright collector serve` accepts reports (checked again,
stored without IP addresses), and `godotwright collector aggregate <dir> --out
data/learned.json` sums them, keeping only what at least 3 installs reported.
`godotwright collector projects <dirs...>` learns from public projects.

## Dreaming: learn from past sessions

`godotwright dream [path]` (MCP: `godot_dream`) looks back at what Godotwright learned and did in a project, between
sessions, and proposes what to keep. It is deterministic (no model, no network) and changes nothing until you apply.

It reads:

- the local learning file: Godot errors the review did not predict (`missedByReview`), failed API lookups and what came
  next, lesson counts (shown, helped, wrong), local lessons, rule counts, and findings marked wrong or right;
- the project's journal (`.godot/godotwright/journal/`): which writes were undone, by tool and file kind (only those;
  the journal keeps no names for this);
- with `--transcripts` (MCP `transcripts: true`) only: this project's Claude Code transcripts
  (`~/.claude/projects/<project folder>/*.jsonl`, also for the repository root above the project; `$CLAUDE_CONFIG_DIR`
  moves it) and Codex transcripts (`~/.codex/sessions`, matched by the folder they ran in; `$CODEX_HOME` moves it).
  The newest 40 changed within `--since` are read, each from its last 4 MB. Kept from them: calls to Godotwright tools by
  name, Godot errors in tool output as message templates (no names, paths or numbers; a template with anything personal
  left is dropped), and failed `godot_api` lookups that are a Godot class with a near-miss member, with what was looked
  up next. Their text, code, names and paths never reach the output, the report or a lesson.

Proposals, numbered, each with an id (stable between runs), its evidence counts and a reason:

| Kind | When | Apply |
| --- | --- | --- |
| draft lesson | a Godot error seen at least twice (review misses plus transcripts) that no rule predicts and no lesson explains | keeps a local lesson tagged `draft` with the symptom and message; cause and fix are left to write |
| project hint | an API name looked up at least twice that does not exist, with what was found next | adds "use X, not Y" to the project's hints and the lessons for agents |
| lesson from undone writes | writes by the same tool to the same kind of file undone at least twice | keeps a draft lesson about it |
| merge lessons | two local lessons with the same Godot message or nearly the same title | adds the messages, tags and rules of one to the other and removes it |
| retire lesson | a local lesson marked wrong at least twice and more often than it helped | removes it |
| rewrite lesson | a bundled lesson marked wrong here, or a local one shown 10 times with no verdict | a suggestion |
| finish draft | a draft lesson that has been shown twice and still has no fix | a suggestion |
| resolve | findings marked wrong and later right or confirmed by Godot (or the other way round); a rule Godot confirmed whose findings were marked wrong | the newest verdict of each finding wins; the rule one is a suggestion |
| noisy rule | a rule this project marked as a false alarm at least 3 times and at least twice as often as right | a suggestion (findings are not hidden by it) |

```sh
godotwright dream                       # proposals (--detail brief for one line each, --json)
godotwright dream --transcripts --since 7d
godotwright dream --apply 1,3           # numbers or ids; --apply all
godotwright dream --auto-apply yes        # once, on this machine: let "auto": "apply" act from the session-start hook
godotwright undo                        # takes the last apply back, lessons in the learning file included
```

An apply writes, through the journal, only on this machine and never into a file of the repository: lessons into the
learning file (through the local-lessons API, so the scrubber applies, and recorded in the journal entry so
`godotwright undo` puts them back; a lesson rewritten since is left alone), and into the dream folder `state.json` (the
hints, and the proposals applied or seen: a suggestion comes back once its evidence doubles), a dated report
`<date>-<time>.md` and `lessons-for-agents.md`. The dream folder is `.godot/godotwright/dreams/` in the project when git
ignores `.godot/` (Godot's own `.gitignore` does) or the project is in no repository; when git would track `.godot/`, it
is a folder in Godotwright's state folder named by a hash of the project folder, and the journal entry of the apply is
kept there too (`godotwright undo` still finds it).

`lessons-for-agents.md` holds the top five recurring mistakes with their fix and up to eight project hints; drafts stay
out of it. Only bundled lessons and local lessons learned in this project go in: a local lesson carries a hash of the
project folder it was kept in (`godot_lesson_add`, `lessons add` and dream applies set it), and one from another
project, or kept before this existed, never does. A line that the scrubber would still change (it looks like code or a
name) is left out. An apply that only marks suggestions as seen does not write it. The session-start hook adds it to the
agent's context, on this machine only. The learning file counts Godot errors for the whole machine, so a draft lesson
says where its evidence came from.

When it is due: the session-start hook counts sessions per project (a resumed session once) in Godotwright's state
folder (`dreams.json`, next to the learning file). Once at least `minHours` passed and `minSessions` sessions started
since the last dream (any `godotwright dream` or `godot_dream` run), it adds one line: "Godotwright has N dream
proposals: run godot_dream". It reads no transcripts. Settings in `godotwright.json` (in the project or a folder above
it):

```json
{ "dream": { "auto": "suggest", "minHours": 24, "minSessions": 5 } }
```

`"auto"`: `"suggest"` (default) only says so; `"apply"` applies the draft lessons, lessons from undone writes and
project hints by itself (never a removal, merge or verdict change) and says what it did, but only once the person has
allowed it on this machine with `godotwright dream --auto-apply yes` (`--auto-apply no` takes that back; an agent
cannot give it through `godot_dream`); until then it only suggests; `"off"` stays quiet. Nothing from dreaming is added
to the opt-in anonymous report.
`GODOTWRIGHT_LEARN=0` stops the counting.
