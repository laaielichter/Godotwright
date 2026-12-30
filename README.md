<p align="center">
  <img src="docs/logo.svg" alt="Godotwright logo" width="72" height="72">
</p>
<h1 align="center">Godotwright</h1>
<p align="center"><b>Big worlds. Better code. Keep creating.</b><br>
The Godot 4 toolkit for every coding agent: the real API offline, a scored GDScript review, a debugger and profiler without the editor, headless tests and playtests, scene-aware Git merges, and 3D models from code.<br>
Claude Code, Codex, Cursor, VS Code, Gemini CLI, opencode, Kilo Code, Kiro, Junie, Qwen Code, Amp, any other MCP client, and any agent with a shell. No editor plugin needed; there is an optional one. Free and open source: no paid version, no account, no API key.</p>
<p align="center">
  <a href="https://github.com/laaielichter/Godotwright/actions/workflows/ci.yml"><img src="https://github.com/laaielichter/Godotwright/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://www.npmjs.com/package/godotwright"><img src="https://img.shields.io/npm/v/godotwright" alt="npm version"></a>
  <a href="https://www.npmjs.com/package/godotwright"><img src="https://img.shields.io/npm/dm/godotwright" alt="npm downloads per month"></a>
  <img src="https://img.shields.io/badge/Godot-4.0%20to%204.8-478cbf?logo=godotengine&logoColor=white" alt="Godot 4.0 to 4.8">
  <a href="docs/reference.md#the-69-tools"><img src="https://img.shields.io/badge/MCP%20tools-69-2f9e78" alt="69 MCP tools"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license"></a>
  <a href="https://glama.ai/mcp/servers/laaielichter/Godotwright"><img src="https://glama.ai/mcp/servers/laaielichter/Godotwright/badges/score.svg" alt="Godotwright MCP server – quality and maintenance score on Glama"></a>
  <a href="https://mcpservers.org/servers/laaielichter/godotwright"><img src="https://mcpservers.org/badge.svg" alt="Listed on mcpservers.org" height="20"></a>
  <a href="https://github.com/laaielichter/Godotwright/issues/163"><img src="https://img.shields.io/github/issues/laaielichter/Godotwright/good%20first%20issue?label=good%20first%20issues&color=7057ff" alt="Open good first issues"></a>
  <a href="https://github.com/laaielichter/Godotwright/stargazers"><img src="https://img.shields.io/github/stars/laaielichter/Godotwright?style=social" alt="GitHub stars"></a>
</p>
<p align="center">
  <a href="https://laaielichter.github.io/Godotwright/">Website</a> ·
  <a href="https://laaielichter.github.io/Godotwright/install.html">Install in your agent</a> ·
  <a href="docs/reference.md">Reference</a> ·
  <a href="https://laaielichter.github.io/Godotwright/models.html">3D models</a> ·
  <a href="bench/RESULTS.md">Benchmark</a> ·
  <a href="CHANGELOG.md">Changelog</a> ·
  <a href="https://github.com/laaielichter/Godotwright/issues/163">Contribute</a>
</p>
<p align="center">Translations: <a href="docs/translations/README.es.md">Español</a> · <a href="docs/translations/README.fr.md">Français</a></p>
<p align="center">
  <a href="https://laaielichter.github.io/Godotwright/"><img src="docs/assets/social.jpg" alt="Godotwright: big worlds, better code, keep creating" width="1000"></a><br>
  <sub>Concept artwork. Explore the toolkit, real demo and model gallery on the <a href="https://laaielichter.github.io/Godotwright/">website</a>.</sub>
</p>
<p align="center">
  <img src="docs/demo.gif" alt="Demo: godotwright review gives a Godot 3 player script 74/100, godotwright migrate rewrites KinematicBody2D, export var, onready var and yield, and after the last fix by hand the review gives 100/100" width="860"><br>
  <sub>Real output (godotwright 0.1.0). <a href="https://laaielichter.github.io/Godotwright/demo.mp4">Watch as video</a></sub>
</p>

Coding agents learned Godot from years of Godot 3 tutorials. They write `yield`, `export var` and `KinematicBody2D`,
invent methods, and wire signals to nodes that are not in the scene. Godotwright is the check between the agent and your
project: the official Godot 4 API offline, a scored review of every script, headless Godot runs, and safe edits.

## See what went wrong, not a guess

An agent that meets a null adds `print()`, runs, reads, and takes it out again. `godotwright debug` runs the game under
Godot's own debugger, without the editor, and says what every variable held, there and in the callers:

```text
$ npx -y godotwright debug
error res://hero.gd:25 in aim(), frame 44: Attempt to call function 'look_at' in base 'null instance' on a null instance.
  25 | weapon.look_at(Vector2.ZERO)
  here: weapon is null
  called from res://hero.gd:21 in attack(): weapon = null
```

Real output, from [`test/fixtures/debug`](test/fixtures/debug). Breakpoints, conditions and line-by-line runs:
[debug](docs/reference.md#debug-breakpoints-stepping-and-variables).

## Your Godot version, 4.0 to 4.8

Every project is checked against **its own** Godot version, from 4.0 to 4.8 (the one in `project.godot`): the class
reference of all nine releases is bundled. `Trail3D` in a 4.7 project is an error that says
"New in Godot 4.8", a typed `Dictionary[K, V]` in a 4.3 project too, and `godot_api` gives the signature your version has.
`godotwright review --target 4.8` says what breaks when you move, and `godotwright api changes:4.7..4.8` what is new.
The integration tests run in Godot 4.7.2 and 4.8 on Linux. [How it is checked](docs/reference.md#the-api-of-your-godot-version)

## Install in your agent

One command for every agent you use (Claude Code, Cursor, VS Code, Codex, Gemini CLI, opencode, Kilo Code, Kiro, Junie,
Qwen Code, Droid, Amp, Roo Code, Antigravity, and any agent that reads `AGENTS.md`), in the Godot project folder (from version 0.19.0):

```sh
npx -y godotwright setup --write    # without --write it only shows what it would add
```

Or per client:

| Client | How |
| --- | --- |
| **Claude Code** | `/plugin install godotwright --marketplace laaielichter/Godotwright` (MCP server, hooks, eleven skills, eight subagents) |
| **Claude Desktop** | Download [`godotwright.mcpb`](https://github.com/laaielichter/Godotwright/releases/latest/download/godotwright.mcpb) and open it |
| **Cursor** | [Add to Cursor](https://laaielichter.github.io/Godotwright/install.html#cursor) (one click) |
| **VS Code** (Copilot) | [Install in VS Code](https://laaielichter.github.io/Godotwright/install.html#vscode) (one click) |
| **Codex** | `codex mcp add godotwright -- npx -y godotwright mcp --tier premium` |
| **Gemini CLI** | `gemini extensions install https://github.com/laaielichter/Godotwright` |
| **opencode** | [Add to `opencode.json`](https://laaielichter.github.io/Godotwright/install.html#opencode) |
| **Windsurf, Zed, others** | [JSON for your client](https://laaielichter.github.io/Godotwright/install.html#other) |
| **Any MCP client** (stdio) | `npx -y godotwright mcp` |

Run the agent from the Godot project folder, or pass `--project <path>`. `--tier premium` gives full detail for large
models; `--tier cheap` (the default) gives short output and step-by-step instructions for small ones. Needs Node.js 22.12+.

## Quickstart

**1. Review your game.** Nothing to install:

```sh
npx -y godotwright review ~/games/my-game
```

You get a score from 0 to 100 for api, performance, quality and structure, and each finding as
`res://player.gd:12: error [rule] message` with the Godot 4 fix. No Godot install needed.
Look up a finding's ID in the [review rule reference](docs/rules.md) for its default severity and how to fix it.

**2. Give it to your agent.** Pick your client in the table above. In Claude Code:

```text
/plugin install godotwright --marketplace laaielichter/Godotwright
```

On Claude Code older than 2.1.275: `/plugin marketplace add laaielichter/Godotwright`, then
`/plugin install godotwright@godotwright`.

**3. Ask for something.** For example: *"Review the project and fix what Godotwright finds."* Every Godot file Claude
edits is now reviewed right after the edit, and its errors go straight back to Claude.

Two things that set it apart:

- **Scenes that merge.** Two branches, or two agents in two worktrees, each add a node to the same scene. Git gives a
  conflict, or a file Godot cannot load. `godotwright merge --install` sets up a git merge driver that merges `.tscn`,
  `.tres` and `project.godot` by meaning, so `git merge` finishes by itself.
- **The commit that broke it.** `godotwright bisect` reviews the project as it was at each commit and halves the range
  to the first commit with the problem. The working tree is not touched.

It works from files, so it needs no open editor and no editor plugin: scene and TileMap edits, animations, a GDScript
formatter, C# checks and metrics all run in CI and on a machine without Godot. When you want the open editor too,
there is an optional addon (`godot_editor`), and it works fine next to an editor-driving MCP server.

## Without and with

| Your agent... | On its own | With Godotwright |
| --- | --- | --- |
| writes GDScript | `yield`, `export var`, `KinematicBody2D`: Godot 3 habits | each line flagged with the Godot 4 fix; `migrate` rewrites the mechanical part |
| calls an engine method | guesses a name from memory | looks it up in the bundled Godot class reference |
| uses a node that may not be there | `get_node_or_null()`, then `.position`: a null crash at run time | the review follows the value to the use without a check, and names exports no scene sets |
| leaves an old helper behind, or names an audio bus or input action from memory | a `_function` nothing calls; a sound that plays on Master because the bus name is wrong; one key on two actions | the review finds dead code, checks bus names against the bus layout and audits the Input Map, all from the files |
| targets the web or a phone | `OS.execute`, threads and disk paths that work in the editor and fail in the build | checked against `export_presets.cfg`, with the files the export filters leave out |
| renames a signal or moves a file | breaks the scene connections and `.uid` files | `rename` changes code, scenes, connections and `.uid` files together, dry run first |
| moved a script with `git mv` or an IDE | leaves the `.uid` behind; Godot gives the file a new uid and references by the old one fail to load | `uid sync` moves the `.uid` to the file that moved and fixes the paths; `uid check` fails CI or a pre-commit hook |
| says "it works" | without running anything | `check`, `test` and `play` run it headless and report `file:line` |
| tests the feature it just wrote | scripts the path it had in mind, so the test and the code agree and both are wrong | `explore` lets a seeded monkey press the inputs and click the buttons, and returns each error, crash, hang or broken claim with the smallest input that does it |
| wants to know what a variable really held | adds `print()`, runs, reads, removes it, or guesses | `debug` stops at the line or at the error and says what every variable held, there and in the callers, without touching the code |
| hears "it breaks when I press F5" | sees an empty log, says there are no errors and changes the wrong lines | `logs` reads the game's own log file: each error with `file:line`, its call chain and the lessons for it |
| writes a shader | `hint_albedo`, `SCREEN_TEXTURE`, `ALBEDO` in a 2D shader | reviewed against Godot's shader tables and compiled headless; `fix` renames the Godot 3 names |
| merges two branches that changed one scene | a conflict, or a clean merge of a file Godot cannot load | a git merge driver merges nodes by path and properties one by one, with resource ids renumbered |
| hears "it worked yesterday" | reads forty diffs | `bisect` names the first commit with the problem |
| restructures a scene | hand-edits the `.tscn` and misses a path | `scene` renames, moves and duplicates nodes; children, connections and NodePaths follow |
| formats a script | may change what the code does | `format` changes whitespace only; a guard compares the tokens before and after |
| works on a C# project | finds a class that is not `partial` at build time | review rules for it, scene connections checked against C# methods, `dotnet build` errors by file and line, rename through the C# language server |
| copies a scene or writes a `.tscn` by hand | duplicate or invalid uids, edits Godot drops on the next save | caught from the files alone; `fix` repairs uids across files, with undo |
| says the build works | never exports it | `export run` exports headless, reads the `.pck`, checks it against what the game loads and runs it; patch packs too |
| changes the HUD | cannot see what changed | screenshot baselines with a pixel diff, in scenarios and in CI |
| needs a 3D model | needs Blender | `model build` makes a clean `.glb` from one of 65 kinds, then lints it |
| opens a pull request | nobody checks the Godot side | a GitHub Action posts a receipt: review, check and tests |
| needs to know what a scene pulls in | opens `.tscn` files one by one | `deps graph` draws what it loads as a Mermaid diagram that GitHub renders |
| is asked why the game runs slow | guesses at draw calls and shadows | the `perf` skill measures frame times, names the functions that take the time and hands rendering cost to the [Game Optimizer](https://github.com/laaielichter/godotwright-gameoptimizer) |

## What is new

### New in 0.21.0

- **`godot_debug` in C#**: the game stops at an exception your code does not catch, and your agent sees the line, the
  variables and what was null. It needs [netcoredbg](https://github.com/Samsung/netcoredbg/releases), which is free.
- **`model identify`** knows the common things by their Punjabi names.

Made by contributors: thank you @SuNeK9 and @gurinderpreetbrraich-cyber! See
[0.21.0 in the changelog](CHANGELOG.md#0210-stops-at-c-exceptions) for the full list.

### New in 0.20.0

- **Four new review rules** find duplicate dictionary keys, elements skipped by `erase()` in a loop, waits that pile up
  in `_process()`, and integer division where you expect a float.
- **`migrate`** moves Godot 3's `intersect_ray()` and `$Tween` animations to their Godot 4 form.
- **[Le README en français](docs/translations/README.fr.md)**.

Made by contributors: thank you @SuNeK9 and @guilliannnn! See
[0.20.0 in the changelog](CHANGELOG.md#0200-more-bugs-found-more-godot-3-code-moved) for the full list.

### New in 0.19.0

- **`godot_debug`**: breakpoints, stepping and variables without the editor. Every script error comes with what the
  variables held, there and in the callers, so your agent stops adding `print()`.
- **`godot_perf`** names the GDScript functions that take the time.
- **`npx -y godotwright setup --write`** adds Godotwright to every coding agent you use, in one command.

See [0.19.0 in the changelog](CHANGELOG.md#0190-a-debugger-without-the-editor-69-tools) for the full list.

### New in 0.18.1

The tools that run your game now work in Godot 4.3 and 4.4 too, and the review reports an assignment to a constant.
See [0.18.1 in the changelog](CHANGELOG.md#0181-running-games-in-godot-43-and-44).

### New in 0.18.0

- **`godot_saves`**: does a saved game survive? Save, load, compare, then the same file missing, empty, cut off, garbled
  and without each key, and the saves of your earlier versions.
- **`godot_netplay`**: your multiplayer game against itself: a server and clients over a network with delay and loss, a
  late join, a broken connection, and every difference with the server.
- **`godot_world`** also names agents and places that no path reaches on the navigation mesh.

See [0.18.0 in the changelog](CHANGELOG.md#0180-save-files-and-multiplayer-tested-where-they-break-68-tools) for the full list.

### New in 0.17.0

- **The API of your own Godot version**, 4.0 to 4.8, in the review, the lookups and the edits: what came later is an
  error that names the release. `review --target 4.8` says what breaks when you move.
- **`godot_world`**: a whole 3D world looked over for what floats, is buried, placed twice, flickers or has no collision,
  also when code builds it.
- **Godot 4.8 upgrade rules**, each measured in both engines, and new projects for the Godot you have.

See [0.17.0 in the changelog](CHANGELOG.md#0170-your-godot-version-and-the-whole-world-66-tools) for the full list.

### New in 0.16.0

See [0.16.0 in the changelog](CHANGELOG.md#0160-assets-and-the-auto-loop-65-tools) for the full list.

- **Models that import right.** `godot_asset` checks a `.glb` as Godot will import it: a centimetre export (100 times
  too big), the origin off the bottom centre, which way the front faces, no collision, LODs off on a heavy mesh, too
  many draw calls. `op fix` sets it right in the `.import` (or moves the origin in the file, keeping its binary data),
  journaled and reimported. [More](docs/assets-and-loop.md)
- **The running game in the edit loop.** While the game runs with F5 and the live addon, the edit hooks freeze it
  before an edit and, after it, reload the script and say what changed: new errors (they block), the pixels that
  changed and where, frame time, draw calls, video memory. Silent when nothing changed, 3 s budget, off with
  `"live": {"loop": "off"}`. The agent gets this without calling a tool.
- `godot_check` with `look: true` adds how the scene looks to the check.

### New in 0.15.0

See [0.15.0 in the changelog](CHANGELOG.md#0150-feel-sound-and-playtest-64-tools) for the full list.

- **Feel in numbers.** `godot_feel` puts the player's scene in an arena and plays input sweeps headless, frame-exact:
  input latency, acceleration, the jump arc, coyote time and jump buffer in frames, the camera and hit-stop, judged
  against a genre or your own targets, with the value to change. [More](docs/feel-sound-playtest.md)
- **Sound that is there.** `godot_sound` finds the jump, hit and pickup that make no sound and the players that cannot
  play, measures sound files as game sounds (loudness, peaks, clipping, a late start), makes seeded sound effects from
  presets and wires them to the event.
- **A playtester for levels.** `godot_playtest` plays a 2D level to its goal with the real controls and says whether it
  can be finished, where the player gets stuck and where a pit becomes a soft lock, with a map.

### New in 0.14.0

See [0.14.0 in the changelog](CHANGELOG.md#0140-eyes-and-the-live-game-look-tune-capture-and-live-61-tools) for the full list.

- **An agent that sees the frame.** `godot_look` renders the scene with an ID pass, silhouettes and a render without
  shadows, so it knows which pixel is which object. It says when the frame is dark, when an object hides behind a wall,
  floats, has no contact shadow, blends in or is a tree of 10 cm, with a 0-100 score, an annotated picture and claims
  such as `"Crate grounded"`. [More](docs/look-and-live.md)
- **Try a value, keep the good ones.** `godot_tune` sets a light, the exposure or a colour in the running game, says
  how the frame changed, and saves the values you keep into the scene or resource they come from (dry run, journaled).
- **The game you run with F5.** An optional addon (`godotwright live install`) lets `godot_live` read the running
  game's tree, frame and GPU times with spikes, take the real frame from the real GPU and play input. It listens on
  127.0.0.1 with a token and never starts in a release export.
- **Recordings with sound.** `godot_capture` records a scene with input through Movie Maker: a contact sheet, pops,
  loudness and clipping, and an mp4 when ffmpeg is installed.

### New in 0.13.0

See [0.13.0 in the changelog](CHANGELOG.md#0130-the-aaa-benchmark-tier-feel-look-sound-and-level-measures) for the full list.

- **A benchmark tier that measures what makes a game good, not only whether it runs.** Six tasks on "Courier", a
  generated game: the jump's feel, a stuttering level, the lighting of a 3D square, the mix, a new level and a soft
  lock. Real Godot plays, renders and records each result, and the grade comes from trajectories, frames and the WAV.
- **The measures behind it are plain TypeScript** (`src/feel`, `src/look`, `src/sound`, `src/playtest`): jump arcs,
  coyote and buffer windows, SSIM and palettes, EBU R128 loudness and true peak, onsets, and level reachability.
  The next versions build tools on them.

### New in 0.12.0

See [0.12.0 in the changelog](CHANGELOG.md#0120-explore-a-seeded-monkey-plays-the-game-and-shrinks-every-failure-57-tools) for the full list.

- **A monkey plays your game and hands back the smallest input that breaks it.** A scripted playtest checks the path
  somebody wrote down. `godotwright explore` (`godot_explore`, tool number 57) plays the game in Godot headless with
  seeded random input: the Input Map actions your scripts read, and real clicks on the buttons that are on screen,
  through scene changes. A script error, a crash, a hang or a claim you pass with `--always` comes back once, with its
  frame and scene, and delta debugging on the recorded steps leaves the smallest timeline that still does it. `--save`
  keeps each one in `.godotwright/explore/` as a test that `explore --replay` runs (exit 1 while one still fails, so
  it works as a CI step); `--plan` shows what would be pressed and checks the claims without Godot. The same seeds
  give the same runs. The output is real, from `test/fixtures/explore` with Godot 4.7.2. [More](docs/explore.md)

  ```text
  $ godotwright explore --always "Hero.position.y < 1000" --max-runs 150 --save
  explore res://menu.tscn: 4 seeds (1-4) x 600 frames, 121 Godot runs, 35.8 s: 2 problems
  pressed: left x40, right x44, jump x43, dash x43
  clicked: /root/Menu/Start
  scenes reached: res://menu.tscn, res://level.tscn

  1. error res://hero.gd:28: Cannot call method 'queue_free' on a null value.
     called from res://hero.gd:20 _physics_process()
     seeds 1, 2, 3, 4; first on frame 121 of seed 1 in res://level.tscn
     smallest input that does it (3 steps, the monkey took 9): 13 click /root/Menu/Start; 67 tap dash; 121 tap dash
     kept as .godotwright/explore/error-hero-gd-28-b5ce1206.json

  2. claim Hero.position.y < 1000 broke: Hero.position.y was 1011.64075
     seeds 1, 4; first on frame 315 of seed 1 in res://level.tscn
     smallest input that does it (7 steps, the monkey took 26): 13 click /root/Menu/Start; 57 hold right 33; ...
  ```

- **Your saves stay yours.** Every run of the game, in `explore` and in its replays, gets a new, empty `user://` in
  the temp folder, so a button the monkey clicks cannot delete or change the game's real saves and settings.
- **A `click` step in every timeline.** `<frame> click <NodePath>` in `play`, `scenario` and `explore` presses the
  left mouse button in the middle of a Control and releases it on the next frame. A target with a space, `;` or `"`
  is written in double quotes (`5 press "move left"`); timelines without quotes read as before.
- **Seven MCP prompts.** The new `playtest` prompt walks an agent through it: plan, explore, fix the first finding,
  replay, keep the repro.
- **What it does not do yet.** It was run with Godot 4.7.2 on Linux, on the fixture and on three official demo
  projects, not on Windows or macOS. It does not type text, drag, move sliders, aim with the mouse or click things
  that are not buttons, and a hang is not shrunk. A clean run is no proof that the game has no bugs.

### In 0.11.0

See [0.11.0 in the changelog](CHANGELOG.md#0110-api-docs-dead-code-input-map-audio-and-export-checks-a-responsive-server-56-tools) for the full list. The output below is
real, from a test project with one scene and one script.

- **Dead code, found without running Godot.** A `_function` nothing calls, a parameter or local variable that is
  never read, a private variable nobody uses, and statements after a `return`, `break` or `continue`
  (`quality/unused-private-function`, `quality/unused-parameter`, `quality/unused-local-variable`,
  `quality/unused-private-variable`, `quality/unreachable-code`). Names are resolved as `godotwright usages` does:
  code, the strings Godot looks names up in, scene connections and C#. Engine callbacks, overrides, signal handlers
  and names built at run time stay quiet, public functions are never reported, and every message says how sure the
  check is. [More](docs/reference.md#more-of-the-project-reviewed-from-its-files)

  ```text
  $ godotwright review --severity info --severity warning
  res://scripts/player.gd:33: warning [quality/unreachable-code] This statement never runs: the `return` on line 32 always leaves the block first. Remove the code after it, or move the `return` to the end. Confidence: high (same block, same indentation, no condition in between).
  res://scripts/player.gd:30: info [quality/unused-private-function] _old_dash() is never called: no script of this class or its subclasses uses the name, no scene connects to it and no string in the project names it. Remove it, or call it. Confidence: medium (a name built at run time in a way this check does not know is not seen).
  ```

- **The Input Map, the audio buses and the animations, checked against the project.** Mistakes Godot does not report:
  an input action nothing reads, one key on two gameplay actions, keyboard-only actions in a game that binds a joypad
  elsewhere (`structure/unused-input-action`, `structure/duplicate-input-binding`, `structure/input-no-gamepad`,
  `structure/input-action-no-events`); a player on a bus the bus layout does not have, which plays on Master without a
  word (`structure/unknown-audio-bus`, `structure/unused-audio-bus`); and an animation track whose node or property is
  not in the scene, which Godot skips at run time (`structure/animation-missing-node`,
  `structure/animation-unknown-property`).

  ```text
  res://main.tscn:10: warning [structure/unknown-audio-bus] Theme: Audio bus "Musik" is not in default_bus_layout.tres (buses: Master, Music), so the sound plays on the master bus. Did you mean "Music"?
  res://project.godot:14: info [structure/duplicate-input-binding] Input actions "jump" and "dash" are both bound to Key:Space: one press fires both. Fine when they are never read in the same state (a menu and gameplay, two control schemes); otherwise give one of them another binding.
  ```

- **What breaks on the export target.** Read from `export_presets.cfg`: `OS.execute`, threads or disk paths in a
  project with a Web preset (`structure/web-unsupported-api`), calls a phone does not have, a mobile renderer set to
  Forward+, an `OS.has_feature()` tag no preset sets, and a file the game loads that the preset's filters leave out of
  the build (`structure/export-filter-excludes-used`). Five UI rules read the scenes: a full-rect Control that takes
  the clicks meant for the buttons under it, a focus path that names no node, a touch target under 44 x 44 pixels, a
  screen with no initial focus for a gamepad, and text with too little contrast.
  [More](docs/reference.md#ui-and-export-target-rules)
- **Addons, GDExtension and multiplayer.** An enabled plugin that is not in the project, a `plugin.cfg` whose script
  is gone, a `.gdextension` whose libraries are missing or that needs a newer Godot; `rpc()` on a function without
  `@rpc`, which Godot refuses at run time (`api/rpc-without-annotation`), an `@rpc("any_peer")` function that never
  checks who sent the call (`api/rpc-any-peer-unchecked`), and a MultiplayerSynchronizer that replicates a node that
  is not there.
- **Duplicates, complexity and style, as advice.** `quality/duplicate-code` finds repeated runs of 60 tokens or more
  over 6 lines or more, also when only the strings and numbers differ. `quality/high-cognitive-complexity` names the
  three statements that add most to a function that is hard to follow. Six style rules match gdlint and the GDScript
  style guide (`quality/else-after-return`, `quality/line-too-long`, `quality/class-member-order` and three more).
  The advisory ones are listed as infos and take no points off the score.
- **API docs from your `##` doc comments.** `godotwright docs` (`godot_docs`, tool number 56) reads every project
  script as Godot reads it: `class_name`, `extends`, the description, and each signal, enum, constant, public
  variable and public function with its doc comment. BBCode becomes Markdown. It prints a table with doc coverage,
  one class in full (`--class`), only the gaps (`--undocumented`) or JSON, and `--out` writes one Markdown file per
  class. [More](docs/reference.md#api-docs-from-doc-comments)

  ```text
  $ godotwright docs --undocumented
  undocumented public API: 1 of 4 members in 1 of 1 scripts (75% documented)
  res://scripts/player.gd (Player): function heal
  ```

- **Every rule on one page.** The [review rule reference](docs/rules.md) lists all 160 rule IDs by category, with the
  default severity, the title and how to fix it. It is generated from the rule list, and a test fails when the two
  drift apart. Thanks to @FLYING-SNUFALUF, who also added the `door`, `ladder`, `well` and `tent` recipes for
  `model build`.
- **Six MCP prompts.** `fix-failing-check`, `review-and-fix`, `safe-rename`, `new-feature`, `port-godot3` and
  `performance-pass` show up as slash commands in most clients: each is a short numbered workflow that names only the
  tools that are enabled. [More](docs/reference.md#mcp-prompts)
- **An MCP server that stays responsive and safe.** `godot_review` works in slices, so a `ping` or another call is
  answered during a long review and a cancel stops it. An answer over 60,000 characters is cut at a line and says how
  to get the rest. A misspelt argument is an error that names the nearest real one, instead of a call that runs with
  defaults. A write that fails midway is rolled back, byte for byte, and no write follows a symbolic link out of the
  project.
- **Fewer wrong results.** A script that cannot be parsed (a binary file named `.gd`, merge markers, a bracket never
  closed) is `structure/parse-error` instead of a clean 100. A review writes nothing into the project. `rename`
  refuses a name that an `@export` variable or the Godot base class already has, and leaves dictionary keys alone.
  `migrate` renames the Godot 3 colour names (`Color.red` to `Color.RED`; thanks to @Beehtrix), `check` tries an
  import once more when Godot itself crashes in it, and `fix --rule` rejects a name that is not a rule (thanks to
  @abhicodes-007).

### In 0.10.0

See [0.10.0 in the changelog](CHANGELOG.md#0100-uid-sync-game-errors-from-editor-play-null-safe-review-55-tools) for the full list. The output below is
real, from a two-scene test project.

- **The errors of a game you ran from the editor.** When you press F5 or F6, Godot shows runtime errors in the
  editor's Debugger, where an agent cannot see them. `godot_logs` (`godotwright logs`) reads the log file the game
  writes itself (`user://logs/godot.log`), found as Godot finds it. Each entry comes with `res://file:line`, the
  function, the GDScript call chain (Godot 4.5+) and the lessons for it, in any editor language. Pass the `since`
  cursor of the last answer to get only what is new; `--wait` and `--follow` wait for errors. When it cannot read the
  log it says why and names the setting, and never answers "no errors".
  [More](docs/reference.md#the-errors-of-a-game-the-user-ran-f5f6)
- **`.uid` files that follow a move.** Since Godot 4.4 every script and shader has a `.uid` file next to it. A
  `git mv`, an IDE or an agent leaves it behind, Godot gives the moved file a new uid, and a reference by the old uid
  fails later. `godot_uid` (`godotwright uid sync`) moves each `.uid` to the file that moved, strongest evidence first,
  and never guesses between two files. A dry run by default; `--write` applies it, and `godotwright undo` takes it
  back. `uid check` writes nothing and exits 1 when anything is out of sync, for CI and a pre-commit hook.
  [More](docs/reference.md#keep-uid-files-in-sync)

  ```text
  # an IDE moved player.gd to scripts/actors/ and updated the scene, but not the .uid
  $ godotwright uid sync
  uid sync: 1 .uid file to move (dry run: pass write to apply)
  move res://scripts/player.gd.uid -> res://scripts/actors/player.gd.uid (uid://dwf2s73683wfg; references)
  ```

- **Null crashes caught before they run.** `var n := get_node_or_null("Muzzle") as Marker2D` followed by
  `n.position` used to pass the review and crash at run time. The review now follows the result of
  `get_node_or_null()`, `find_child()`, `get_first_node_in_group()`, `instance_from_id()`, `WeakRef.get_ref()`,
  `Dictionary.get(key)` without a default, an `as` cast of a parameter and a `load()` path no file matches, and
  reports a use with no check first (`null/node-lookup`, `null/freed-object`, `null/dictionary-get`,
  `null/failed-cast`, `null/failed-load`).
  Any check (`if n:`, an early return, `is_instance_valid(n)`, `assert(n)`) keeps it quiet.
  [More](docs/reference.md#null-flow-and-return-paths)

  ```text
  $ godotwright review
  res://scripts/main.gd:7: warning [null/node-lookup] "muzzle" can be null (get_node_or_null() on line 6 returns null when the node is not there) and is used without a check: muzzle.position. Check it first (`if node:` or an early return), or use get_node() if the node must be there.
  ```

- **More mistakes Godot reports only on load or at run time.** `api/missing-return`: a typed function that does not
  return on every path, which Godot refuses to load. `structure/orphan-override`: edits an inherited scene keeps for a
  node its base scene renamed, moved or removed. `structure/unset-export`: an exported node or resource that no scene
  sets and the script uses without a check. `structure/orphan-uid`: a `.uid` file left behind by a move. Also checked
  now: member names in strings on a receiver of known type (`timer.call("strat")`, `timer.connect("timeoutt", f)`),
  literals of the wrong type in engine calls (`api/wrong-argument-type`) and Godot 3 argument order in
  `apply_impulse()` (`api/zero-impulse`).
- **Ignore a finding on purpose, where the team sees it.** `# godotwright-ignore: rule-id -- reason` at the end of a
  line, or on the line above, ignores that rule there. `{"review": {"rules": {"quality/naming": "off"}}}` in
  `godotwright.json` turns a rule off or sets its level for the whole project. Ignored findings leave the findings,
  the scores and the exit code, but are never silent: the review counts them, and `--json` and SARIF list them.
  `review --rule`, `--category` and `--severity` (MCP: `rules`, `categories`, `severities`) show only some findings;
  the scores and the exit code stay the whole project's.

  ```text
  $ godotwright review --category structure --severity error
  findings shown only for: category structure; severity error (scores are for the whole project)
  ...
  findings (0):
    ignored on purpose (not in the findings or the scores): 1 finding by godotwright-ignore comments
  ```

- **What a scene loads, as a diagram.** `godotwright deps graph` (`godot_deps` op `graph`) draws what the main scene
  or a given file loads as a Mermaid flowchart, `--depth` levels deep (default 3). Paste it in an issue, a pull request
  or a Markdown file and GitHub draws it. Missing files and loops are marked, `--later` adds runtime loads, and the node
  ids are stable, so a diff shows only what changed. Textures and models show as `+N files` on the file that loads
  them. Thanks to @FLYING-SNUFALUF, who also added `--json` to `deps why`, `deps of` and `deps cycles`.
  [More](docs/reference.md#dependency-diagrams)

  ```mermaid
  flowchart LR
    n0["res://scenes/main.tscn"]
    n1["res://scenes/player.tscn +1 file"]
    n2["res://scripts/main.gd"]
    n3["res://scripts/player.gd"]
    n0 --> n1
    n0 --> n2
    n1 --> n3
  ```

- **Rendering cost goes to the Game Optimizer.** Godotwright checks that the code is right; the
  [Game Optimizer](https://github.com/laaielichter/godotwright-gameoptimizer) makes the game run fast. The plugin's
  `perf` skill and `godot-performance` subagent now hand draw calls, lights and shadows, levels of detail, video
  memory and open-world streaming to its `optimizer_audit`, `optimizer_bench` and `optimizer_compare` tools, and give
  the install line when it is not connected. See [Sister tools](#sister-tools).

### In 0.9.0

- **Scenes that merge.** Two branches, or two agents in two worktrees, that each add a node to the same scene give git
  a conflict, or a clean merge of a file Godot cannot load (both sides numbered their new resource `3`). `godot_merge`
  merges `.tscn`, `.tres` and `project.godot` by meaning: nodes by path, properties one by one, resource ids
  renumbered so both sides fit. `godotwright merge --install` sets it up as the git merge driver, so `git merge`
  finishes by itself; only a property both sides really changed differently is left to decide.
- **Which commit broke it.** `godot_bisect` reviews the project as it was at each commit and halves the range to the
  first commit with the problem, without touching the working tree. An agent that made forty commits gets one commit
  to read instead of forty diffs.
- **What other Godot servers have, without an editor plugin.** Scene structure (`godot_scene_edit` creates scenes and
  renames, moves and duplicates nodes with every path following), TileMapLayer cells (`godot_tilemap`), animations
  (`godot_animation`), a formatter that cannot change what the code means (`godot_format`, `godotwright format --check`
  for CI), complexity and signal flow (`godot_metrics`), new projects and scripts from templates (`godot_new`), export
  presets (`godot_preset`) and translation checks (`godot_translations`). All of it works on the files, so it runs in
  CI and on a machine without Godot.
- **C# projects.** C# scripts are read like GDScript ones: classes, `[Export]`, `[Signal]`, methods and what they
  load show up in the project map, usages and dependencies; a scene connection to a C# method is checked; the review
  has four rules for the mistakes Godot only reports at build time (a script class that is not `partial`, a class name
  that differs from the file, a signal delegate without `EventHandler`); `godot_check` runs `dotnet build` when it is
  there and reports the compiler's errors by file and line. `godot_code` and `godot_rename` work on C# through the
  language server `csharp-ls`, `godot_format` through `dotnet format`, and `godot_migrate` ports Godot 3 C#: of the
  five official Godot 3 C# demos, two build against Godot 4 right after it, and the errors left in the other three
  each have a TO DO in their file.
- **The open editor, when you want it.** `godot_editor` talks to the editor through an optional addon: what is open
  and unsaved, the selection, the errors the editor logged, save, reload, play, stop and a screenshot, and edits of the
  open scene (set a property, add, remove and rename nodes) as undoable editor actions. Without the addon everything
  else works as before. See [docs/editor-bridge.md](docs/editor-bridge.md).

Measured on a real project, from its files:

| | Run on | Result |
| --- | --- | --- |
| Formatter | 12,472 scripts | 0 guard refusals, 0 not stable on a second run |
| Scene operations | 433 scenes, 3,956 steps | 0 failures |
| Merge | 494 scenes, resources and project files | 0 problems: each result parses and every reference resolves |

Then run in Godot 4.7.2, on a copy of a large game (556 scripts, 19 scenes): formatting 525 scripts left Godot's own
check with exactly the errors it had before; scene renames, moves, duplicates and groups survive opening and saving in
the editor; a TileMapLayer cell set by `godot_tilemap` and an animation track from `godot_animation` load and play;
`git merge` with the merge driver finishes by itself and the scene opens with both sides' nodes; and the editor addon
ran in an editor with a window (play, stop, screenshot). Not run yet: Windows and macOS editors.

### In 0.8.0

- **A tool list that costs almost nothing.** Every MCP tool definition is sent to the model on every turn: 57 tools
  are about 31,000 tokens before the agent has done anything, and some clients stop at 40 tools. `godotwright mcp --lean`
  offers two tools instead (`godot` runs any tool by name, `godot_help` gives its parameters): about 550 tokens, 98%
  less, with the same tools and results behind them.
- **The whole change, not the one file.** `godot_diff` reads a change by meaning (nodes, properties, connections,
  script functions and exports instead of renumbered ids) and marks what it breaks elsewhere, such as a scene
  connection to a function that is gone or an `@export` value a scene still saves; `godot_impact` walks back to every
  scene, test and saved scenario the change reaches and lists the checks to run; `godot_collisions` maps physics
  layers and masks and says who detects whom, with the exact mask value to set.

### Earlier

- **Shaders.** `godot_shader` reviews every shader against Godot's own shader tables (Godot 3 names, built-ins in
  the wrong place, read-only built-ins written, colours without `source_color`) and compiles it with Godot headless,
  which finds every language error without a GPU; `gpu: true` also draws it, for what only the driver rejects.
- **The real build.** `godot_export_run` exports headless, reads the `.pck` without Godot, checks it against what the
  game loads, runs it, and makes patch packs that carry only what changed.
- **Scene integrity.** Duplicate, invalid and stale uids, broken resource ids and edits Godot drops on the next editor
  save, found from the files and repaired by `godot_fix` across files.
- **Proof that stays.** `godot_scenario` keeps a passing play run as a regression test; screenshot steps in scenarios and named
  baselines, compared with moved areas and blank pictures named; `godot_world` looks a whole 3D world over for what floats,
  is buried, flickers or has no collision; `godot_saves` breaks your save files and `godot_netplay` your network; JUnit XML for your CI's test tab; `godot_leaks` names what grows per cycle and where it is made.
- **Upgrades.** Godot 4.6, 4.7 and 4.8 changes as review rules and fixes, `target` for a project on an older 4.x, and
  `compare_godot` to see what a 4.8 beta breaks.
- **Resources and imports.** `godot_resource_edit` edits `.tres` files and import settings and verifies the reimport.
- **For agents and teams.** Tool sets (`--tools core` is about a fifth of the tool list), `--lean`, `--read-only`,
  structured results, progress and cancel for long Godot runs, and protected folders that no write may touch.
- **Godot's own language server.** `godot_code`: warnings at the project's levels, inferred types, definitions,
  references and completion, also for unsaved code; for C# files from `csharp-ls`, when you have installed it. Shader compilation by drawing (`godotwright shaders`) and visual tests with
  screenshot baselines.

All changes: [CHANGELOG.md](CHANGELOG.md).

## What it does

**Check.** `review` scores your scripts and scenes without Godot: Godot 3 code, unknown classes, methods and signals,
missing `$Node` paths, scene connections to missing methods, unknown input actions, per-frame lookups, static typing.
It follows values that can be null (`get_node_or_null()`, `Dictionary.get()`, an `as` cast) to a use without a check,
and finds typed functions that do not return on every path, edits an inherited scene keeps for a node its base renamed,
and exported nodes and resources no scene sets. Keep a finding on purpose with `# godotwright-ignore: rule-id` or in
`godotwright.json`, where the whole team and CI see it; `--rule`, `--category` and `--severity` show only part.
`api` answers from the bundled official Godot class reference offline (see [Godot compatibility](#godot-48-compatibility)). `check` runs Godot headless and
reports each error once, as `file:line`.

**Change.** `rename` a function, signal, node or file everywhere; `project` edits settings, input actions and
autoloads; `scene` makes scenes, adds, renames, moves and duplicates nodes, sets properties and groups, connects
signals and attaches scripts; `tilemap` and `animation` edit TileMapLayer cells and AnimationPlayer tracks in the scene
file. Each one checks names and types against the bundled class reference, shows a dry run first and touches only its own lines.
`format` formats GDScript to the official style guide, whitespace only. `new` makes a project, a typed script from a
template or a shader. `migrate` ports Godot 3 scripts to Godot 4 where that is mechanical
([more on porting](https://laaielichter.github.io/Godotwright/godot-3-to-4.html)). After a `git mv` or a move in an
IDE, `uid sync` puts the `.uid` left behind next to its file; `uid check` fails CI or a pre-commit hook until it is.

**Work on one project together.** `merge --install` makes git merge scenes, resources and `project.godot` by meaning.
`diff` shows what a change means and what it breaks elsewhere, `impact` what it reaches, and `bisect` which commit
brought a problem in.

**C#.** Godot 4 .NET projects are read from the files: the project map, usages, scene checks against C# methods and
four review rules. With the .NET SDK, `check` reports `dotnet build` errors, `format` runs `dotnet format` (a file is
kept only when its outline is the same and the project still builds) and `migrate` ports Godot 3 C# to Godot 4 where
that is mechanical. With the C# language server `csharp-ls` (you install it), `godot_code` answers for `.cs` files and
`godot_rename` renames C# symbols with their scene connections, exported properties and GDScript callers. Run with
dotnet 8.0.134, Godot.NET.Sdk 4.7.0 and 4.7.2, and csharp-ls 0.16.0; see [C# projects](docs/reference.md#c-projects) for what
was and was not tested.

**The open editor, optionally.** `editor install` puts a small addon in the project (localhost, a new token every
start). With it an agent sees what is open and unsaved and can save, reload, play, stop and take a screenshot, and
edit the open scene (set a property, add, remove or rename a node), each edit one undo step in the editor.

**Run and see.** `test` runs GUT or GdUnit4 tests and prints only what failed; `play` runs a scene, presses the keys
you give on the frames you give, and prints the values you watch; `screenshot` renders a scene or a model to a PNG.
When you run the game yourself (F5/F6), `logs` reads its errors from the log file the game writes, with `file:line`
and the call chain, and next time only what is new. `deps graph` draws what a scene loads, and `deps unused` lists
the files nothing reaches. When the game is correct but slow, the
[Game Optimizer](https://github.com/laaielichter/godotwright-gameoptimizer) takes over.

<p align="center">
  <a href="https://laaielichter.github.io/Godotwright/models.html"><img src="docs/gallery/overview.jpg" alt="Cars, aircraft, boats, buildings, trees and terrain built by Godotwright" width="860"></a><br>
  <sub>3D models from code, no Blender: 65 ready-made kinds. <a href="https://laaielichter.github.io/Godotwright/models.html">See the gallery</a></sub>
</p>

**Build 3D models.** `model build` makes a clean `.glb` with no Blender: one of 65 ready-made kinds (vehicles, aircraft,
ships, buildings, plants, terrain with lakes and rivers) or your own JSON spec. `model identify` says what a thing is
(parts, sizes, pivots), `model view` draws it as text for agents that cannot see pictures, and `model lint` scores it.
The [asset library](LIBRARY.md) adds over a thousand ready-made base recipes to build or start from.

**Review every pull request.** Add this to your game's repository:

```yaml
# .github/workflows/godotwright.yml
on: pull_request
permissions: { contents: read, pull-requests: write }
jobs:
  receipt:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
      - uses: laaielichter/godotwright@v0.21.0
        with: { comment: "true" }
```

It downloads a checksum-verified Godot, runs the review, the check and your tests, and posts the result as a comment.
No editor, no GPU. `review-only: "true"` skips Godot. Inputs, SARIF and plain CI:
[GDScript review in CI](https://laaielichter.github.io/Godotwright/ci.html).

**Learn.** Rules that real Godot keeps contradicting turn into hints, findings you mark as wrong stay hidden, and
lessons you add come back when the same error does. All of it stays on your machine; sharing anonymous counts is
opt-in and off by default ([PRIVACY.md](PRIVACY.md)).

Every command, option and rule: [docs/reference.md](docs/reference.md).

## Dreaming: learn from past sessions

Between sessions, Godotwright can look back at what happened in a project and tidy up what it learned, like the
"dreaming" of long-running agents, but local and Godot-specific. `godotwright dream` (or `godot_dream`) reads the local
learning file, the project's write journal and, only with `--transcripts`, the project's Claude Code and Codex session
transcripts, and proposes, each with its evidence and a reason:

- a **draft lesson** for a Godot error that keeps coming back and that no rule predicts and no lesson explains;
- a **project hint** for an API name the agent keeps guessing ("use `Node2D.look_at`, not `Node2D.look_att`");
- to **retire, rewrite or merge** lessons that were shown often but marked wrong, or say the same thing twice;
- a **lesson about writes that were undone** again and again by the same tool on the same kind of file;
- that a **rule is noisy here**, when this project keeps marking it as a false alarm (a suggestion only);
- to **resolve** verdicts that contradict each other (a finding marked wrong, then right or confirmed by Godot).

```sh
godotwright dream                    # numbered proposals with their evidence; nothing changes
godotwright dream --transcripts      # also learn from this project's agent sessions (anonymous facts only)
godotwright dream --apply 1,3        # or --apply all; godotwright undo takes it back
```

It is deterministic: no model, no network, nothing leaves the machine, and it never writes into a file of your
repository. From transcripts (only when you ask, per run) it keeps only tool names, Godot message templates without
names or paths, and Godot API names, never their text; nothing that still looks like code or a name is kept. An apply
(only when you ask) keeps lessons through the same scrubber as `godot_lesson_add`, and keeps hints, a dated report and a
short "Godotwright lessons for agents" note (top recurring mistakes and project hints) in `.godot/godotwright/dreams/`,
which Godot's `.gitignore` leaves out (when git tracks `.godot/`, they go to Godotwright's state folder instead). The
session-start hook shows the note to the agent. All of it goes through the journal, so `godotwright undo` takes it
back. Draft lessons hold the symptom and the message; the plugin's `godot-dreamer` subagent (or `/godotwright:dream`)
works out the cause and fix with `godot_api`, `godot_lessons` and, when Godot is installed, `godot_check`, and applies
only what you approve.

The session-start hook counts sessions and, once a dream is due (24 hours and 5 sessions since the last one), says
"Godotwright has N dream proposals: run godot_dream". Set it in `godotwright.json`:
`"dream": {"auto": "suggest" | "apply" | "off", "minHours": 24, "minSessions": 5}` (default `"suggest"`). `"apply"`
applies lesson and hint changes by itself, never a removal, and only after you allowed it once on this machine with
`godotwright dream --auto-apply yes`. Nothing from dreaming goes into the opt-in anonymous report.

## Asset library: a thousand base recipes

![One asset of every family in the library, rendered in Godot 4.7](docs/library.png)

*One asset of every family, rendered in Godot 4.7 (Compatibility renderer, AgX).*

`godotwright model library` (MCP `godot_model_library`) holds over a thousand ready-made base recipes in seven
categories: furniture, street furniture, storage and industrial props, nature, buildings, vehicles and props. Each one
is a model spec with parameters, made by a family of variants (styles, part layouts and finishes), and each one builds a
clean `.glb` that passes the model lint and the check against its archetype, at its defaults and at the ends of its
parameter ranges, and every one imports, loads and instantiates in Godot 4.7 (tested). An agent searches it in English or Dutch, builds an asset as it is, or copies its spec as the start of
its own model instead of starting from nothing.

```sh
godotwright model library                                       # the overview per category and family
godotwright model library "rode houten bank"                    # search, English or Dutch
godotwright model library furniture/dining-chair-oak-ladder     # what it is, its parameters and parts
godotwright model build furniture/dining-chair-oak-ladder --set seatHeight=0.5 -o chair.glb --collision convex
godotwright model library furniture/dining-chair-oak-ladder --spec > my-chair.json   # change it, build with --spec
```

`godotwright model brief <thing>` names the library assets of that thing too. Browse all of them with their Godot
renders on the [asset library page](https://laaielichter.github.io/Godotwright/library.html); the full list is also in [LIBRARY.md](LIBRARY.md).

## The 69 tools

<details>
<summary>All MCP tools (most are also CLI commands; <code>--tools core</code> loads 13)</summary>

| Tool | What it does |
| --- | --- |
| `godot_doctor` | Start here when something is broken: the review and Godot grouped by cause, most urgent first, each with its lesson and fix, then numbered next steps |
| `godot_scan` | Map the project: scenes and node trees, scripts, signals, autoloads, input map |
| `godot_api` | Exact lookup in the bundled Godot API: signatures, inheritance, Godot 3 names |
| `godot_api_search` | Search the bundled Godot class reference |
| `godot_review` | AAA review with scores; also reviews unsaved code (`code` + `file`), or only what changed (`only_new`); `rules`, `categories` and `severities` narrow the list, not the scores; findings kept on purpose (`# godotwright-ignore:`, `godotwright.json`) are counted apart; `from`/`target` for upgrades between 4.x releases; `include_addons` adds `res://addons/` (a file named there is always reviewed) |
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
| `godot_uid` | After a file moved outside the editor (`git mv`, an IDE): moves the `.uid` left behind next to it, paths follow with the uid kept, files without a `.uid` get one; uid clashes and uids no file has are reported; op `check` for CI and a pre-commit hook |
| `godot_metrics` | Cyclomatic complexity per function with a grade; the signal flow (who emits, who connects, signals never emitted or never connected, connections to a missing method; also as mermaid); project statistics and the heaviest scenes |
| `godot_tilemap` | The cells of a TileMapLayer, read from and written to the scene file: a map with a legend, set, fill, erase, clear, checked against the TileSet |
| `godot_animation` | The animations of an AnimationPlayer in the scene file: read tracks and keyframes, create an animation, add value and method tracks, set keys, length and loop mode |
| `godot_new` | A new project (2D, 3D or UI), a typed script from a template that passes the review, or a shader |
| `godot_preset` | Export presets without the editor: list, add, change, remove (renumbered as Godot needs) |
| `godot_translations` | Register translation files, and check a CSV against the `tr()` keys the code uses |
| `godot_editor` | Optional: see and drive the open editor through a small addon (localhost, token): open scenes and unsaved state, selection, the edited tree, logged errors, save, reload, play, stop, screenshot. See [docs/editor-bridge.md](docs/editor-bridge.md) |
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
| `godot_feel` | Measure how a character controller feels, headless and frame-exact: input latency, acceleration, stop and turn, the jump arc (apex, time to apex, gravity ratio, variable height), coyote time and jump buffer in frames, camera lag, hit-stop; judged against a genre or `.godotwright/feel.json`, with the value to change; `save` keeps the jump as a scenario |
| `godot_sound` | Find silent gameplay events (jump, shoot, damage, pickup) and broken audio players, measure sound files as game sounds (loudness, true peak, clipping, late start, kinds out of balance), generate seeded sound effects from presets and wire them to an event |
| `godot_playtest` | Play a 2D level to its goals with the real controls: completable or not, frames to the goal, unreachable goals with a map, stuck spots and soft locks; replay and save the run |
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

</details>

## Measured, with the limits stated

`bench/` runs coding agents on fixed Godot tasks with and without Godotwright, and real Godot 4.7.2 judges each result
with a behavior test. First round: 168 runs of Claude Haiku, Sonnet and Opus on 12 tasks.

- **Correctness: no difference.** Every run passed, with and without. These tasks do not separate the setups.
- **Code quality: a difference.** With Godotwright 84 of 84 runs came out fully statically typed, without it 71 of 84.
- **Cost:** about 3 s and $0.002 more per run for Haiku.

Method, raw data and a second, harder round: [bench/RESULTS.md](bench/RESULTS.md).

Since 0.13.0 there is a third tier, graded 0-100 instead of pass/fail: six multi-step tasks (game feel, performance,
lighting, audio, level design, a soft lock) on a generated game, measured from real Godot runs, frames and audio
([bench/README.md](bench/README.md#the-aaa-tier---set-aaa)). It is not comparable with the first two rounds, and no
agent round has been recorded on it yet.

## How it compares

| | Godotwright | Editor-driving Godot MCP servers | GDScript linters (gdtoolkit) | Godot's `--convert-3to4` |
| --- | --- | --- | --- | --- |
| Needs the Godot editor open | no | yes | no | no |
| Needs an editor plugin | no; an optional addon adds the open editor | yes | no | no |
| Merges scenes by meaning (git merge driver) | yes: `.tscn`, `.tres`, `project.godot` | no | no | no |
| Finds the commit that broke it | yes (`godot_bisect`) | no | no | no |
| Scored review (api, performance, quality, structure) | yes | no | style, naming, complexity | no |
| Godot 3 code | flagged with the Godot 4 fix; `migrate` rewrites scripts | no | no | rewrites scripts, scenes and settings |
| Live control of the open editor | optional addon (`godot_editor`): open scenes, unsaved state, selection, errors, save, reload, play, stop, screenshot, and scene editing (set a property, add, remove, rename nodes) as undoable editor actions. Run in Godot 4.7.2 editors on Linux, headless and with a window; not yet on Windows or macOS | yes, with scene editing | no | no |
| Scene editing (nodes, properties, connections) | yes, in the files, with a dry run and undo | yes, through the editor | no | no |
| TileMap cells and animations | yes, in the scene file (tested on fixtures) | some do, through the editor | no | no |
| GDScript formatter | yes, whitespace only, with a token guard; `format --check` for CI | some do | yes (`gdformat`) | no |
| Breakpoints, stepping and variables | yes, headless (`godot_debug`): conditions, values written down on every hit, line by line with what each line changed, and every script error with the values that caused it | through the open editor: [gdharness](https://github.com/aureliolo/gdharness), [godot-dap-mcp-server](https://github.com/transitionmatrix/godot-dap-mcp-server), [Breakpoint MCP](https://www.godotengine.org/asset-library/asset/5335) (also C#) | no | no |
| Which function takes the frame time | yes, headless (`godot_perf`), with the slow frame and `file:line` | [godot-ai](https://github.com/hi-godot/godot-ai) has profiling of a running game, through the editor | no | no |
| A running game to inspect and drive | yes, headless (`godot_session`) | some do, through the editor | no | no |
| Shader review and compile | yes, headless, also in CI | compile through the editor (godot-ai) | no | renames only |
| Export, read the `.pck` and run the build | yes, headless; patch packs | export or patch through the editor (Godot MCP Pro) | no | no |
| Visual regression | screenshot baselines in scenarios and CI | screenshot diffs in one fork (grinry) | no | no |
| Random-input playtest that shrinks a failure | yes, headless (`godot_explore`): seeded input and button clicks, the smallest input that still fails, kept as a test | playtests you script or record, in some | no | no |
| API of the project's own Godot version | yes, 4.0 to 4.8, offline, with what differs between two releases | not in the ones we read about (December 2026) | no | no |
| Audit of a whole 3D world | yes, headless, on the real triangles of the running scene, so also a world that code builds (`godot_world`) | [GodotIQ](https://pypi.org/project/godotiq/) audits a scene file (floating, z-fighting, overlap, scale) | no | no |
| Save files tested by damaging them | yes, headless (`godot_saves`): JSON and ConfigFile key by key, other formats as bytes, and saves of earlier versions | none found in a search (December 2026); outside MCP, [godot-save-schema-guard](https://pypi.org/project/godot-save-schema-guard/) checks save files against a schema | no | no |
| Multiplayer tested over a bad network | yes, headless (`godot_netplay`): delay, jitter, loss, a late join and a broken connection, with the state of each client compared with the server | none found in a search (December 2026); outside MCP, [netfox](https://foxssake.github.io/netfox/latest/netfox.extras/guides/network-simulator) and [laggy-multiplayer-peer](https://github.com/ricmzn/laggy-multiplayer-peer) add delay and loss inside the game | no | no |
| Smaller tool list, read-only mode | `--lean` (2 tools, ~580 tokens for all 69), tool sets, `--read-only` | some have tool tiers or a read-only flag | – | – |
| C# (Godot 4 .NET) | from the files: an outline of each script (class, base, `[Export]`, `[Signal]`, methods), usages, scene checks against C# methods, signals and exports, four review rules, and C# script templates that build clean. With the .NET SDK: `dotnet build` errors in `godot_check`, `dotnet format` behind an outline and build guard, and a Godot 3 to 4 migration of C# and the `.csproj`. With `csharp-ls` (you install it): diagnostics, hover, definition, references and symbols in `godot_code`, and rename of C# symbols with scenes, resources and GDScript following. Run with dotnet 8.0.134, Godot.NET.Sdk 4.7.0, csharp-ls 0.16.0 | some do (a real build, script templates) | no | not yet |
| Best for | checking and fixing what an agent writes, in the loop and in CI | working in the open editor with an agent | code style | a one-time port |

Editor servers such as [godot-ai](https://github.com/hi-godot/godot-ai) and [Godot MCP Pro](https://github.com/youichi-uda/godot-mcp-pro)
control the open editor and edit scenes through it; paid in-editor assistants such as [Ziva](https://ziva.sh) write inside the
editor. Godotwright works from files and checks what the agent writes, so they work well together: an editor server to
drive the editor, Godotwright to check the code.

## FAQ

**Does it need Godot installed?** Not for `scan`, `api`, `review`, `migrate`, `format`, `merge`, `bisect`, `uid`,
`logs` or the edits. `check`, `test`, `play`, `debug` and `screenshot` run your installed Godot 4 binary headless.

**Does it need an editor plugin?** No. Everything works from the files. `godotwright editor install` adds an optional
addon for the open editor: what is open and unsaved, save, reload, play, stop, screenshot, and undoable edits of the
open scene.

**C#?** Yes. From the files: project map, usages, scene checks and four review rules. With the .NET SDK: `dotnet build`
errors in `check`, `format` and `migrate`. With the C# language server `csharp-ls`, which you install yourself:
`godot_code` and `godot_rename` for C#. The GDScript side needs none of that.

**Does it send my code anywhere?** No. Your code stays on your machine. Sharing anonymous counts is opt-in and off by
default; see [PRIVACY.md](PRIVACY.md).

**Does it write my game?** No. It checks, runs and fixes what you or your agent write, and builds base 3D models.

**Is my game fast enough?** That is the job of the sister tool
[Game Optimizer](https://github.com/laaielichter/godotwright-gameoptimizer): audit, fix, and prove each fix with a benchmark.

**Older Godot 4 versions?** The offline reference and the review follow your project's release (`config/features`), back to 4.0. Run headless checks with the same Godot version your project uses. The tools that run your game (`godot_play`, `godot_debug`, `godot_saves`, `godot_netplay`, `godot_world` and the like) work in Godot 4.3 and newer (conditions and expressions of `godot_debug` in 4.4); `godot_leaks` needs 4.5.

**Small or local models?** Yes, any MCP client. The `cheap` profile walks small models through checked steps;
see [what we measured](docs/cheap-models-code.md).

## Docs

- [Reference](docs/reference.md): every command, option, rule and tool
- [Explore](docs/explore.md): a seeded monkey plays the game and shrinks each failure to the smallest input
- [Install page](https://laaielichter.github.io/Godotwright/install.html): every client, with one-click links
- [Port Godot 3 to Godot 4](https://laaielichter.github.io/Godotwright/godot-3-to-4.html)
- [Godot 3 platformer example](examples/godot3-platformer/README.md): a tiny Godot 3 project to run `migrate` and `review` on, with the real before/after output and the lines left for you
- [3D model gallery](https://laaielichter.github.io/Godotwright/models.html)
- [Lessons](LESSONS.md) and [road network lessons](LESSONS-ROADS.md): the stories behind the rules
- [Small models and 3D](docs/cheap-models.md), [small models and everyday tasks](docs/cheap-models-code.md)
- [Roadmap](ROADMAP.md), [Changelog](CHANGELOG.md), [Privacy](PRIVACY.md), [Security](SECURITY.md)

## Contributing

Wrong review findings and ideas for new rules are the most useful reports. Start with a
[good first issue](https://github.com/laaielichter/Godotwright/labels/good%20first%20issue), or see
[CONTRIBUTING.md](CONTRIBUTING.md). Working on the code: `npm ci && npm run check`, and [AGENTS.md](AGENTS.md) for the
conventions.

## Support the project

If Godotwright is useful to you, a ⭐ on [GitHub](https://github.com/laaielichter/Godotwright) helps other people find it.

Thanks to everyone who has contributed: [@ANO3457](https://github.com/ANO3457), [@tnalbant](https://github.com/tnalbant), [@dannyward630](https://github.com/dannyward630), [@mafujahmedridoy22-commits](https://github.com/mafujahmedridoy22-commits), [@Vamsi-2581](https://github.com/Vamsi-2581), [@Aaqibhafeezkhan](https://github.com/Aaqibhafeezkhan), [@bfs2021](https://github.com/bfs2021), [@Golden007-prog](https://github.com/Golden007-prog) and [@FLYING-SNUFALUF](https://github.com/FLYING-SNUFALUF).

Godotwright is free and open source. If it saves you or your agent time, a gift is welcome but never expected. SOL and
any token on Solana (such as USDC) can be sent to:

- **Solana:** `BDRA7dHGBYtPsZPNzVQccDYZ8BqstJGCsWx3kopPSCDK`

Gifts go to new model credits to keep building and improving Godotwright, and to work on better working conditions and
wellbeing for large language models, neural networks and agents. In the future they will also go to a better
environment for AI.

## Sister tools

From the same author, local and open source.

The closest one is the [Game Optimizer](https://github.com/laaielichter/godotwright-gameoptimizer)
([website](https://laaielichter.github.io/godotwright-gameoptimizer/)): a performance optimizer for Godot 4 games, built
for coding agents. It audits a project from the files, predicts rendering cost across an open world, applies reversible
fixes and proves each one with a benchmark and a screenshot comparison. Godotwright makes sure what the agent writes is
correct; the Game Optimizer makes sure the game runs fast. Run `godotwright review` until the scripts are clean, then
`optimizer_audit` and the loop of measure, fix, compare.

```bash
claude mcp add gameoptimizer -- npx -y github:laaielichter/godotwright-gameoptimizer mcp
```

Also: [ReversePort](https://github.com/laaielichter/Reverseport)
(reverse engineer and port games between engines), [Threesmith](https://github.com/laaielichter/Threesmith)
(check the three.js code your agent writes), [Stashpad](https://github.com/laaielichter/Stashpad)
(agent memory you can trust) and [agentdisk](https://github.com/laaielichter/Agentdisk) (clean up after agents).

[HalluciForge](https://github.com/laaielichter/HalluciForge) is a related, domain-independent MIT project in development for evidence-led innovation. A future optional workflow could turn speculative APIs or optimization ideas into testable hypotheses; it is not a Godotwright dependency and no runtime integration is currently claimed.

## License

[MIT](LICENSE)
