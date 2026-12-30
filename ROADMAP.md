# Godotwright Roadmap

Godotwright is an AAA-focused coding toolkit and agent for **Godot 4**.
It works with any coding agent (Claude, Codex and others) and any LLM, cheap or premium.
The goal: agents build better Godot games with Godotwright than without it, aiming for the quality bar of an established studio.

- **License:** MIT
- **Target engine:** Godot 4, checked against the version of each project (4.0 to 4.8); tested in 4.7.2 and 4.8
- **Stack:** Node.js + TypeScript
- **Distribution:** npm package + official MCP Registry

## Design: two layers

**Layer 1: toolkit for any agent.**
An MCP server plus a CLI. Agents load their project data into it and get Godot knowledge,
real checks (headless Godot runs, script tests, screenshots) and a fixed AAA checklist.

**Layer 2: Godotwright's own agent.**
Built on top of layer 1. It can call any LLM provider.
Cheap models get small, well-scoped tasks and stricter checks.
Premium models handle the big design decisions.

We build layer 1 first, because it makes every existing agent better right away.

## Layer 1 steps

Each step is small and has a clear "done" check.

1. **Skeleton.** Project setup, `AGENTS.md`, tests, CI.
   *Done when:* `godotwright --help` works and tests pass.
2. **Project scan.** Agents load their project in. Godotwright builds a compact map:
   scenes, nodes, scripts, signals, autoloads and key project settings.
   Short output for cheap models, detailed output for premium models.
   *Done when:* the scan of a test project gives a correct map.
3. **Real checks.** Run Godot headless to find errors in scripts and scenes.
   *Done when:* a broken script is reported with file and line number.
4. **API knowledge.** The official Godot 4.7 class reference, searchable offline,
   so models stop inventing functions that do not exist.
   *Done when:* every looked-up class, method and signal matches Godot 4.7.
5. **AAA review.** Fixed rules for performance, code quality and project structure,
   with a score per category.
   *Done when:* a report with scores is produced for a test project.
6. **MCP server.** Everything above exposed as tools, with model-tier profiles
   (cheap vs. premium).
   *Done when:* it works in both Claude Code and Codex.
7. **Benchmark.** A fixed set of Godot tasks, run with and without Godotwright.
   *Done when:* we have before/after numbers.

## Learning

Godotwright gets better with every use, without collecting anything personal.

8. **Local learning.** Remember per machine which rules real Godot confirms or
   contradicts, which findings were false alarms, and what failed API lookups meant.
   *Done when:* tests show reviews and lookups improve from earlier use, and nothing
   leaves the machine.
9. **Opt-in sharing.** Users who say yes send anonymous counters (no code, names or
   paths), and can see exactly what would be sent first.
   *Done when:* tests prove a report holds nothing from the project, and nothing is
   sent without a yes.
10. **Collector.** A small server that accepts reports and aggregates them, keeping
    only what at least 3 installs reported.
11. **Shared knowledge.** Aggregated results ship with each release, so every user
    benefits.

## 3D models

12. **Model inspect and lint.** Read `.glb` and `.gltf` without Godot and review them with
    the same scores and exit codes as `review`: flipped faces, open edges, normals, UVs,
    tangents, textures, node names and budgets.
    *Done when:* every rule has a test with a good and a bad model.
13. **Model contract.** A small file that lists the node names, sizes and triangle budget a
    model must keep, so renamed nodes or drifting sizes are caught.
    *Done when:* a renamed node or a model that grows past its tolerance is reported.
14. **Model builder.** A small mesh kit (boxes, extrusions, roofs, surfaces of revolution, UVs,
    tangents, deterministic GLB writer) and `model build <kind>`, starting with `house`.
    *Done when:* every kind passes `model lint` without errors and loads in Godot.
15. **Model spec.** A JSON description of any model as a tree of parts, with expressions, mirror and
    repeat, so an agent can build things Godotwright has no ready-made kind for.
    *Done when:* a 30-line car spec builds a clean model.
16. **Object knowledge.** An archetype library (what a thing is, its parts, sizes, variants, pivots) with
    `model identify` and `model archetypes`.
    *Done when:* "tractor", "helikopter", "windmill", "boot" and nonsense each get a sensible, tested answer.
16b. **Checks against an archetype** (`model lint --archetype`): a model without wheels, with a wheel
    pivot off the hub, or ten times too big is reported.
    *Done when:* a good car passes and each of those mistakes is reported.
17. **MCP tools for models** (`godot_model_identify`, `_spec`, `_build`, `_lint`, `_inspect`) with the
    workflow in the server instructions. Files are read and written only inside the project.
    *Done when:* an agent can go from a name to a checked `.glb` with these tools alone.
18. **Recipes.** Ready-made specs in `data/recipes/` (car, tractor, helicopter, airliner, ship, trees,
    wind turbine, container, truck, bus, motorcycle, bicycle, train, tank, light aircraft, fighter, drone, boat, sailboat, piston and jet engine, barn, tower, church, windmill, apartment, bridge, road, railway track, street lamp, fence, power pylon, palm, bush, grass, flower, crate, barrel, chair, table, campfire, rowing boat, rocket, satellite, castle, humanoid, horse, dragon, spaceship so far), each checked
    against its archetype and tested at the edges of its parameters.
19. **Recipes for most archetypes.** `model recipes` lists the 41 recipes, and `model contract --archetype` starts a
    contract from an archetype. The `terrain` kind covers mountains, islands and lakes; `house` and `sea` are kinds too.
    Not buildable yet: `aircraft.fixed-wing.airplane` (no recipe or kind), and the knowledge-only open-world archetypes
    coast, river, biome and settlement. Still to do: a contact-sheet render.
20. **Open worlds.** Step 1 (done): the knowledge, as archetypes in `data/archetypes/world.json`: terrain, mountain,
    island, coast, sea, lake, river, biome and settlement, with the rules of world building (tiles that share their
    border heights, y = 0 as sea level, collision from the same heights, levels of detail, instanced scatter, floating
    origin). Step 2 (done): `terrain` (a heightmap tile from seeded noise: plains, hills, mountains or an island; tiles
    with the same seed match on every border, tested) and `sea` (a water plane and a floor); surfaces by nature are
    marked `sheet` in the archetypes, so the open border of a tile is not reported as open edges but a hole is.
    Step 3 (done): a lake: a bowl carved into the terrain from world coordinates (so it can span tiles) and a water
    surface at a level half a metre under the lowest point of its rim.
    Step 4 (done): a river that winds towards +z, with a bed that follows the lowest ground across it and never rises, so
    the water always runs downhill and lies below the ground beside it (tested over many seeds), and a water surface that
    falls smoothly row by row.
    Step 5 (done): collision. `model build terrain --collision heightmap` writes a `HeightMapShape3D` next to the tile and a
    scene with the tile and its `StaticBody3D`; the heights are divided by the grid step and the shape is scaled by it, as
    Godot needs. Tested in Godot 4.7.2 with GodotPhysics3D and Jolt: rays land within half a millimetre of the mesh, on grid
    points and inside cells (both split each cell along the same diagonal as the mesh).
    Next: scatter points for plants and settlements, and checks for streaming budgets.
    Same method as models: archetypes first, then recipes.

21. **Support for small, cheap models.** Step 1 (done): `model view` (three letter views, a parts table) and the
    floating-part check, from a test with six small-model agents ([docs/cheap-models.md](docs/cheap-models.md)). Step 2
    (done): `model brief` (and `godot_model_brief`), one page with the closest ready-made kind, parts, size, rules, mistakes,
    the order of tools and a short spec cheat sheet; `model recipes <kind>` prints a recipe to edit; `model spec --short`.
    Step 3 (done): `lint --archetype` says what it compared (parts found, nodes matched to no part, size checked, or that
    nothing matched), and archetypes for fortifications, creatures, spacecraft, a rowing boat and a campfire.
    Step 4 (done): recipes can be placed inside a spec (`"recipe"` and `"set"` on a node, #149).
    Next: recipes for the new archetypes, then the same six tasks again to measure the difference.

## Learning from real projects

22. **Lessons.** Anonymous lessons from real Godot projects in `data/lessons.json` (symptom, cause, fix, test, the rule
    that checks it), searchable by words, Godot message, rule, topic and archetype (`godot_lessons`,
    `godotwright lessons`), shown under `check` errors, behind `review` findings and in the model brief.
    *Done when:* a Godot message from a real project finds its lesson, and every bundled lesson passes the scrubber
    unchanged.
23. **Self-learning.** Lessons kept on this machine (`godot_lesson_add`), scrubbed of names, paths and code; feedback on
    lessons ranks them; rules marked as false alarms far more often than right drop a level; `learn gaps` lists what
    Godotwright cannot predict yet; opted-in installs share lesson counts (ids only), aggregated with k-anonymity.
    *Done when:* tests show a lesson kept here comes back for the same Godot error, a local lesson never reaches a
    report, and a gap shared by many installs can be read as the next rule.
24. **From gaps to rules.** Turn the gaps many installs share into review rules, and proposed lessons
    (`godotwright lessons export`) into bundled ones, each release. First round done: override signatures, GPU
    read-backs in loops, SceneTree tests that read too early and shaders that read their own depth became rules.
    Second round: coroutines used without `await`, timers started outside the tree, MultiMesh formats set too late,
    borrowed viewport worlds, time-modulo triggers, lone ternaries, `find_children()` that skips unowned nodes, worker
    tasks never waited for, always-rendering SubViewports and debug-only monitors.
25. **Agents in the loop.** Hooks for coding agents (`godotwright hook`, wired in the Claude Code plugin): the review
    after every edit of a Godot file, lessons under Godot errors in command output, a last look at open errors before
    the agent stops, and a short project brief at the start. Task skills (debug, perf, vehicles, world, model, patch)
    and seven subagents (reviewer, debugger, migrator, performance, shader specialist, model builder and test engineer)
    in the plugin.
    *Done when:* an agent that edits a broken script gets the errors back without calling a tool, every hook stays
    silent when it has nothing to add, and no hook can block the agent by failing.

26. **What competitors have, headless.** From a survey of about forty Godot AI tools: runtime errors with their call
    chain, play runs that stop on a condition, record signals, sum values up and check claims, a frame-time profile with
    a baseline, a one-call triage (`godot_doctor`) and mechanical fixes (`godot_fix`), signal connections checked for
    their argument count, and reviews fast enough for every edit on a game with 800 scripts.
    *Done when:* each runs against real Godot 4.7.2 in CI, and the review stays quiet on the official demos.
27. **A game session that stays up.** Start the game once, then query the tree, read and set values, call, evaluate,
    step with input until a condition holds and read new errors across calls (`godot_session`, `godot_game`), through
    a temporary SceneTree script on a loopback port with a token, so nothing in the project changes. Most competitors
    have this through an editor add-on.
    *Done when:* a session steps frame-exact like `godot_play` in CI with real Godot, and stops by itself when idle.

28. **What competitors have, round two.** From a second survey (November 2026) of about forty Godot AI tools, their
    issue trackers and user complaints: shader review and a headless compile, real exports with a PCK reader, smoke
    runs and patches, scene integrity with uid repair, saved scenarios with JUnit, screenshot baselines, leak cycles,
    rules for the 4.6 and 4.7 changes with a two-binary check, resource and import editing, tool sets and read-only,
    structured results, progress and cancel, and protected paths. Ships as 0.6.0, on top of the released 0.5.0
    (`godot_code`, shader drawing, screenshot baselines): one shader compile path (headless, with the GPU pass on
    request) and one baseline implementation, with 0.5.0's options kept.
    *Done when:* each is checked against real Godot 4.7.2 in CI, and the review stays quiet on the official demos.

29. **Dreaming.** Between sessions, look back at the learning file, the journal and (when asked) the session
    transcripts, and propose draft lessons for recurring Godot errors, project hints for guessed API names, lessons to
    merge, retire or rewrite, lessons about undone writes, noisy rules and contradictions, each with its evidence;
    apply through the journal, keep lessons for agents only on this machine (never in the repository), and say at
    session start when a dream is due. Deterministic and local.
    *Done when:* tests cover every proposal kind, no transcript text reaches any output, the due logic, and that an
    apply is undone in full.

30. **The whole change, not the one file.** From watching agents work: they check the file they edited and stop, they
    cannot read a `.tscn` diff, and they get collision layers wrong more than anything else. `godot_diff` compares what
    changed by meaning against git and marks what it breaks elsewhere, `godot_impact` walks the file graph back to
    every scene, test and saved scenario a change reaches and lists the checks to run, and `godot_collisions` maps
    physics layers and masks and says who detects whom.
    *Done when:* a removed function that a scene connection still names, a scene three levels above an edited script,
    and a mask written as a layer number are each reported, with tests, without Godot.

31. **A tool list that costs almost nothing.** The biggest cost of every Godot MCP server, this one included: the
    tool list is paid on every turn (43 tools, about 22,000 tokens; editor servers have up to 170 tools), some clients
    stop at 40 tools, and in the benchmark the strongest models never called a tool. Lean mode offers two tools, one
    that runs any tool by name and one that gives its parameters.
    *Done when:* the lean tool list is at least twenty times smaller, every tool still runs with its own result, and a
    wrong call is answered with the parameters. Next: measure tool use and task results in the benchmark with and
    without lean mode.

36. **What happens outside the tools.** From issues and competitors' trackers: files moved with `git mv` or an IDE
    leave their `.uid` behind, the errors of a game the user starts from the editor (F5/F6) never reach the agent, and
    a finding the team keeps on purpose comes back on every machine, hook and CI run. `godot_uid` (`godotwright uid
    sync`, `uid check`) puts each `.uid` back next to its file and fails CI while one is left behind; `godot_logs`
    (`godotwright logs`) reads the errors from the log file the game writes; `# godotwright-ignore:` comments and
    `godotwright.json` `"review"` keep a finding on purpose in git (#150), and `--rule`, `--category` and `--severity`
    show only part of a review (#220). The review also follows null values to their use, and reports overrides a base
    scene dropped, exports no scene sets and typed functions that do not return on every path (#190).
    *Done when:* a `git mv` of a script is repaired with its references and undone again, the error of a run that
    Godotwright did not start comes back with its `file:line` and call chain, and an ignored finding leaves the scores
    and exit code of every caller while the text, JSON and SARIF still say it was ignored, all with tests.

37. **What nobody scripted.** A play run or a scenario checks the path its author had in mind, and an agent that
    writes the code and the test has the same idea twice. `godot_explore` (`godotwright explore`) plays the game with
    seeded random input (the actions the scripts read, clicks on the buttons on screen) and returns each script error,
    crash, hang or broken `always` claim once, shrunk by delta debugging to the smallest timeline that still does it;
    repros are kept in the project and replayed. Timelines take a `click` step. ([docs/explore.md](docs/explore.md))
    *Done when:* on a fixture with a menu and a level, real Godot in CI finds the planted error behind the Start button
    and the broken claim, the shrunk input fails the same way when played again and runs clean after the fix.
    *Not yet:* typing, dragging, sliders, mouse aiming and clicks on things that are not buttons; a step in
    `godotwright ci`; shrinking a hang.

38. **How the game plays and sounds.** An agent can make the code compile and still ship a floaty jump, a silent hit
    and a level nobody can finish: none of that is in the code as text. `godot_feel` measures a controller in an arena
    (latency, the jump arc, coyote time and jump buffer in frames, camera, hit-stop) against a genre's ranges,
    `godot_sound` finds silent gameplay events and broken players, measures sound files and makes and wires seeded sound
    effects, and `godot_playtest` drives the player to the level's goal with the real controls and reports stuck spots
    and soft locks. ([docs/feel-sound-playtest.md](docs/feel-sound-playtest.md))
    *Done when:* real Godot measures the fixture's coyote 6 and buffer 4 exactly, the silent jump, damage and pickup of a
    fixture are found and a generated sound is wired and loads, and a maze is finished while a sealed room, a high wall
    and a pit are reported, with tests.
    *Not yet:* the AAA bench tasks rerun with these tools; pacing and hit-stop on a real GPU; 3D playtests beyond
    navigation paths.
39. **Models that import right, and the running game in the loop.** A model can be fine as a mesh and still arrive in
    Godot 100 times too big, standing beside its origin, without collision or LODs; and an agent that edits a running
    game never sees what its edit did there. `godot_asset` checks a `.glb` as Godot imports it and fixes it in the
    `.import` (or moves the origin in the file, keeping its binary data); the edit hooks freeze the live game before an
    edit and report what changed after it (errors, pixels and where, frame time, draw calls, memory), without a tool
    call. ([docs/assets-and-loop.md](docs/assets-and-loop.md))
    *Done when:* Godot 4.7.2 keeps a root scale fix and imports a model with a moved origin, and in a running game an
    edited script's colour is reported in the right box while a script that prints errors blocks, with tests.
    *Not yet:* the full AAA round with the hooks on (does tool data reach models that never call a tool?); the loop on a
    real GPU and on Windows and macOS; `godot_asset` on real exported models (Blender, Sketchfab).

40. **The API of the project's own Godot.** With the 4.8 reference bundled, a 4.7 project was told that `Trail3D` exists, and
    with 4.7 bundled every 4.8 project got a warning. The class reference of every release from 4.0 on is bundled as
    differences, and the review, the lookups and the edits use the one of the project. What a later release brought is
    named with that release, what one breaks is a warning until it is the target, and the 4.8 upgrade guide is in the
    rules. ([docs/reference.md](docs/reference.md#the-api-of-your-godot-version))
    *Done when:* the data of each release is the same as its engine's own API dump, the GDScript limits are measured in
    nine engines, and the official demo projects get no new finding.

41. **The whole world, not one view.** `godot_look` judges what one camera sees, and an agent that generates a town cannot
    see that a lamp post hangs 40 cm in the air behind the church. `godot_world` (`godotwright world`) runs the scene,
    reads the real triangles of everything in it and reports what floats, is buried or lost inside something, is placed
    twice, flickers, does not meet or has no collision. ([docs/reference.md](docs/reference.md#look-over-a-whole-3d-world))
    *Done when:* a world built by code with one of each problem gets exactly those findings in Godot 4.7.2 and 4.8, and the
    official 3D demos no false one.
    *Not yet:* a picture of each finding; water that runs through a building.

42. **What breaks at the player's home.** An agent tests a save by loading the one it just wrote, and multiplayer with two
    windows on one machine. `godot_saves` loads the file as a crash, a full disk or an older version leaves it, and the
    saves kept from each release; `godot_netplay` puts delay, loss, a late join and a broken connection between a server
    and its clients and compares what each holds. ([docs/reference.md](docs/reference.md#test-save-files))
    *Done when:* a fragile loader is caught and a sturdy one is not, and the counter a late client never hears of is the
    only difference found, in Godot 4.7.2 and 4.8.
    *Not yet:* values that a damaged file changes without an error; WebRTC; peers with their own `MultiplayerAPI`.

43. **See the values instead of guessing.** An agent that meets a null adds `print()`, runs, reads and removes it again, or
    guesses. `godot_debug` runs the game under Godot's own debugger, headless: every script error comes with what the
    variables held, there and in the callers, and breakpoints with conditions, line by line runs and a game that waits
    between calls do the rest. `godot_perf` names the functions that take the time with the engine's own profiler, and
    `godotwright setup` puts the server in the file of every coding agent in use. ([docs/reference.md](docs/reference.md#debug-breakpoints-stepping-and-variables))
    *Done when:* the fixture's null weapon and freed node are named with their callers in Godot 4.3, 4.4.1, 4.7.2 and 4.8.
    With netcoredbg, uncaught C# exceptions show the source line, locals and callers.
    *Not yet:* C# breakpoints and stepping, the debugger in a game the user runs with F5, `setup` tried in each agent (CI runs Claude Code and Codex).

## After layer 1

- Release on npm and the MCP Registry.
- Layer 2: Godotwright's own agent with model tiers.

## Status

- [x] Name, repository, MIT license
- [x] Design and roadmap
- [x] Step 1: Skeleton
- [x] Step 2: Project scan
- [x] Step 3: Real checks
- [x] Step 4: API knowledge
- [x] Step 5: AAA review
- [x] Step 6: MCP server
- [x] Step 7: Benchmark (see [bench/RESULTS.md](bench/RESULTS.md))
- [x] Step 8: Local learning
- [x] Step 9: Opt-in sharing (sends nothing until a collector is set up)
- [x] Step 10: Collector (reference server; not hosted yet)
- [x] Step 11: Shared knowledge (`data/learned.json`, empty until reports come in)
- [x] Learning from public projects for free (weekly Learn workflow on the official demos)
- [x] Released on npm (`godotwright`)
- [x] Listed in the MCP Registry
- [x] Step 12: Model inspect and lint (`model inspect`, `model lint`)
- [x] Step 13: Model contract (`model.contract.json`)
- [x] Step 14: Model builder (kinds `house`, `terrain`, `sea`; `model build`)
- [x] Step 15: Model spec (`model spec`)
- [x] Step 16: Object knowledge (`model identify`, `model archetypes`)
- [x] Step 16b: Checks against an archetype (`model lint --archetype`)
- [x] Step 17: MCP tools for models (`godot_model_identify`, `_spec`, `_build`, `_lint`, `_inspect`)
- [x] Step 18: Recipes (41 so far, in `data/recipes/`)
- [x] Step 22: Lessons from real projects (`data/lessons.json`, `godot_lessons`)
- [x] Step 23: Self-learning (local lessons, lesson feedback, rules that learn from false alarms, `learn gaps`)
- [ ] Step 24: From gaps to rules, every release (two rounds done)
- [x] Step 25: Agents in the loop (hooks, task skills and subagents in the Claude Code plugin)
- [x] Step 26: What competitors have, headless (doctor, fix, perf, richer play, call chains, connection arguments)
- [x] Step 27: A game session that stays up across calls
- [x] Step 28: What competitors have, round two
- [x] Step 29: Dreaming (`godotwright dream`, `godot_dream`, the `godot-dreamer` subagent)
- [x] Step 30: The whole change (`godot_diff`, `godot_impact`, `godot_collisions`)
- [x] Step 31: Lean mode (`godotwright mcp --lean`)
- [x] Step 32: Work with git (`godot_merge` with a git merge driver, `godot_bisect`)
- [x] Step 34: C# projects (outline, project map, review rules, dotnet build in check, templates) and the optional editor bridge (`godot_editor`)
- [x] Step 35: C# finished: a real `dotnet build` behind the check and the templates, the C# language server (csharp-ls) in `godot_code`, rename of C# symbols, `dotnet format` with a guard, and migration of Godot 3 C#
- [x] Step 33: What competitors have, from the files (scene structure, tilemap cells, animations, formatter, metrics, new projects and scripts, export presets, translations), checked on a real project
- [x] Step 36: Outside the tools: uid sync and check (`godot_uid`, `godotwright uid sync|check`), the errors of a game the user ran (`godot_logs`, `godotwright logs`), review ignores in code and `godotwright.json` (#150) and filters by rule, category and severity (#220), null flow, orphaned overrides, unset exports and missing returns (#190)
- [x] Step 38: How the game plays and sounds (`godot_feel`, `godot_sound`, `godot_playtest`)
- [x] Step 39: Models that import right (`godot_asset`) and the running game in the edit loop (the auto-loop hooks)
- [x] Step 41: The whole world (`godot_world`, `godotwright world`)
- [x] Step 42: Saves and multiplayer (`godot_saves`, `godot_netplay`)
- [x] Step 43: Breakpoints, the function profiler and one setup for every agent (`godot_debug`, `godot_perf`, `godotwright setup`)
- [x] Step 40: The API of the project's own Godot (4.0 to 4.8), and the Godot 4.8 upgrade rules
- [x] Step 37: What nobody scripted (`godot_explore`, `godotwright explore`: a seeded monkey with shrinking, kept repros, the `click` step)
- [x] Step 21, part 4: recipes placed inside a model spec (#149)
- [ ] Step 19: Recipes for most archetypes
  - [ ] Contact-sheet render
  - [ ] Archetypes without a recipe: the airplane, and coast, river, biome and settlement
- [ ] Step 20: Open worlds
  - [x] Open worlds 1: the knowledge (archetypes in `data/archetypes/world.json`)
  - [x] Open worlds 2: `terrain` and `sea`
  - [x] Open worlds 3: a lake
  - [x] Rivers that run downhill
  - [x] Collision data (`HeightMapShape3D` heights) written next to the tile
  - [ ] Scatter points for plants and settlements
  - [ ] Checks for streaming budgets
