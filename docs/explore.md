# Explore: let a monkey play the game

`godotwright explore` (MCP: `godot_explore`) finds the bugs no scripted test thought of. A seeded monkey plays the
game in Godot headless: at random moments it presses the input actions your scripts read and clicks the buttons that
are on screen, through scene changes. Each different failure comes back once, with the frame, the scene and the
smallest input that still makes it happen.

A `godot_play` run or a scenario checks the path you wrote down. An agent that writes both the code and the test
checks its own idea of the game twice. `explore` presses what you did not think of, and it is repeatable: the same
seeds give the same runs, so a failure found once can be played again, shrunk, fixed and kept as a test.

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
   replay: godot_explore op replay, input "13 click /root/Menu/Start; 67 tap dash; 121 tap dash", frames 123, seed 1
   kept as .godotwright/explore/error-hero-gd-28-b5ce1206.json

2. claim Hero.position.y < 1000 broke: Hero.position.y was 1011.64075
   seeds 1, 4; first on frame 315 of seed 1 in res://level.tscn
   smallest input that does it (7 steps, the monkey took 26): 13 click /root/Menu/Start; 57 hold right 33; 67 tap dash; 194 tap dash; 225 tap dash; 242 tap dash; 246 tap dash
   replay: godot_explore op replay, input "13 click /root/Menu/Start; 57 hold right 33; 67 tap dash; 194 tap dash; 225 tap dash; 242 tap dash; 246 tap dash", frames 311, seed 1
   kept as .godotwright/explore/claim-hero-position-y-1000-302e3845.json

Next: fix the first one, then play its input again (op replay) until it runs clean; the kept repros stay as tests (op replay with no input runs them all).
```

This is the output for `test/fixtures/explore`, a menu and a level with two bugs put there on purpose (the second
dash uses a node the first one freed; nothing stops the hero at the end of the floor), run with Godot 4.7.2.
`--max-runs 150` leaves room to shrink both; with the default budget of 80 runs the second one stops at 12 steps and
says the run budget ended before it was smallest.

## What it does

1. **Plans from the files.** The inputs are the Input Map actions a script reads (`Input.is_action_pressed("jump")`,
   `get_axis`, `get_vector`, `event.is_action_pressed`, also in C#), actions a scene or resource names (a button's
   shortcut), actions whose name the code builds (`"move_left" + suffix` gives `move_left_p1`), built-in `ui_*`
   actions a script reads, and keys read directly (`Input.is_key_pressed(KEY_F1)`). An action nothing names is not
   pressed. When no file names any action, every action of the Input Map is tried.
2. **Plays.** One Godot run per seed, `frames` physics frames each (default 4 seeds of 600 frames). Every 2 to 20
   frames the monkey draws: tap an input for one frame, hold it for 5 to 45 frames, or click a button that is visible,
   enabled and on screen. Actions are sent as `InputEventAction`, so `_input()` and `_unhandled_input()` see them as
   well as `Input.is_action_pressed()`. A click is a real left mouse press and release in the middle of the button, so
   a button under a popup is not pressed. Godot's own random numbers are seeded with the run's seed, and the frame
   rate is fixed, as in `godot_play`. Each run has a new, empty `user://` of its own (see below).
3. **Watches.** A script error (with its call chain), a crash (Godot stopped without the game calling `quit()`), a
   hang (a frame that never ends within the timeout), and every `always` claim, checked on every frame.
4. **Shrinks.** For each different failure the recorded steps are played again without the monkey. Then subsets are
   played (delta debugging) until no step can be left out, and each hold is tried as a one-frame tap. The result is the
   smallest input, and a run only as long as the failure needs.

A button or input that makes the game quit (`get_tree().quit()`) ends that run. It is left alone from then on, the
seed is played again, and the report names it. A game that quits is not a failure, and what went wrong before the quit
still counts. When the game quits on the same frame or earlier without that input, it quits by itself (a timer, the
end of a demo): the input is not to blame and is pressed again.

## Your saves are safe

The monkey clicks every button it sees, "Delete save" and "Reset settings" included. So every Godot run of
`explore` and of `--replay` gets a new, empty data folder in the system's temp folder, deleted after the run: the
game's `user://` (saves, settings, its log) is inside it. Godot finds that folder from `XDG_DATA_HOME` on Linux,
`APPDATA` on Windows and `HOME` on macOS (`~/Library/Application Support`), so only those are changed, for the game's
run alone. What is isolated is `user://`; `res://` is the project itself, and an absolute path the game writes to is
not redirected. The import step before the first run is the editor's work and uses the normal folders. A game that
needs a save to start finds none: give it one from code, or a scene that makes it.

## Claims that must always hold

Errors are only part of what goes wrong. Say what must be true on every frame, in the form `godot_play` uses for
`expect`, without a frame:

```sh
godotwright explore --always "Player.health >= 0" --always "Player.position.y < 2000" --always "Score.points >= 0"
```

A claim counts only on frames where its node exists and has the member (another scene, not spawned yet, or a node of
that path in the next scene that is of another kind). The first frame it breaks on is a failure like any other,
shrunk the same way. An error in the start scene's `_ready` counts as frame 0.

## Without Godot: the plan

```text
$ godotwright explore --plan --always "Hero.dashs >= 0"
explore plan for res://menu.tscn
presses 4 inputs:
  left  (read at res://hero.gd:18)
  right  (read at res://hero.gd:18)
  jump  (read at res://hero.gd:16)
  dash  (read at res://hero.gd:19)
clicks the buttons on screen: 2 in the start scene, 2 in all scenes
  Start (Button "Start")
  Quit (Button "Quit")
not pressed: screenshot (no script, scene or resource names it)
must hold on every frame: Hero.dashs >= 0
problem: "Hero.dashs >= 0": Hero in res://level.tscn (CharacterBody2D, res://hero.gd) has no property or method dashs; did you mean DASH, dashes?
```

`--plan` (op `plan`) reads only the files. It shows what would be pressed and why, and reports before anything runs:

- an action a script reads that the Input Map does not have (that code never runs);
- an `always` claim on a member the node's class and script do not have, with the nearest names;
- an `--action` that is not an action or a key.

A claim on a node no scene has is a note, not a problem: code may make the node.

## Play a failure again, and keep it

- `godotwright explore --replay --input "13 click /root/Menu/Start; 67 tap dash; 121 tap dash" --frames 123 --seed 1`
  (op `replay` with `input`) plays one timeline exactly as the exploring run did. Clean means fixed.
- `--save` (`save: true`) keeps each failure in `.godotwright/explore/<name>.json`: the scene, the input, the frames,
  the seed, the claims and what it failed with. The name ends in a short hash of the failure, so two different
  failures never share a file and the same failure found again updates its own. `godot_undo` takes a save back.
  Commit the files.
- `godotwright explore --replay` (op `replay`) plays every kept repro, or those whose name matches. It exits with 1
  while one still fails, so it works as a CI step. After the fix the repro stays as a test: it fails again when the
  problem comes back.
- `godotwright explore --list` (op `list`) shows the kept repros. No Godot needed. Only regular files are read (no
  links, devices or pipes), each up to 1 MB with an input of up to 64,000 characters, at most 500; the list names what
  it passed over. A folder `.godotwright/explore` that leads out of the project is refused.
- `explore --replay ./mygame` plays every kept repro of that project (a folder is the project, not a repro name).
  Over MCP, `input` or `name` without `op` means op `replay`; with op `run`, `plan` or `list` they are refused.

## The click step

Timelines of `godot_play`, `godot_scenario` and `godot_explore` have one more step: `<frame> click <NodePath>`.
The path is a Control, relative to the scene (`HUD/Start`) or absolute (`/root/Menu/Start`); it is pressed with the
left mouse button on that frame and released on the next. A path that names no visible Control is a warning with the
frame. A target with a space, a `;` or a `"` in it is written in double quotes, with JSON escapes:
`5 press "move left"`, `9 click "/root/Menu/Save;Quit"`. The monkey records them that way, so every repro reads back.
A run with a click lays the game out at the size the project sets (`display/window/size/viewport_*`), since a
headless Godot window is 64 x 64 and cannot be resized. A session step (`godot_game` op `step`) does not take clicks.

## Options

| CLI | MCP | What it does |
| --- | --- | --- |
| `--scene res://x.tscn` | `scene` | the scene to start in (default: the main scene) |
| `--seeds 4` | `seeds` | how many runs, each with its own seed (1 to 200) |
| `--seed 1` | `seed` | the first seed; the runs use seed, seed+1, ... |
| `--frames 600` | `frames` | physics frames per run (exploring: 10 to 100000; a replay: 1 to 100000) |
| `--action jump` (repeatable) | `actions` | press exactly these actions or events (`Key:Space`) |
| `--exclude quit` (repeatable) | `exclude` | never press these |
| `--always "A.b >= 0"` (repeatable) | `always` | claims that must hold on every frame |
| `--allow "text"` (repeatable) | `allow` | an error whose message holds this text does not count |
| `--no-clicks` | `clicks: false` | do not click buttons |
| `--no-shrink` | `shrink: false` | report the monkey's own steps up to the failure |
| `--max-findings 3` | `max_findings` | how many different failures to shrink; the rest are counted |
| `--max-runs 80` | `max_runs` | the most Godot runs in all, at least `seeds` (default 80, or twice the seeds when that is more); when it ends, the report says the input is not the smallest |
| `--save` | `save` | keep the repros in `.godotwright/explore/` |
| `--plan`, `--list`, `--replay [name]`, `--input` | `op`, `name`, `input` | see above |
| `--timeout 120` | `timeout_seconds` | timeout of one run; a run over it is a hang |
| `--json` | (structured content) | the whole report as JSON |

A 0 for `--seeds`, `--frames`, `--max-runs` or `--timeout` is refused (it would mean nothing at all), not taken as
the default. Exit code 1 when a failure was found (or a repro still fails), 2 when Godot is not installed.

Over MCP the result also carries `structuredContent`: `ok`, `findings` (one per failure, rule `explore/error`,
`explore/claim`, `explore/crash` or `explore/hang`) and `repros` in the same order (`input`, `frames`, `seed`,
`minimal`, `saved`; `minimal` is false when the input is not the smallest or did not fail again). The lists are capped
like the findings (`truncated` counts what was left out): plan `problems` and `inputs`, and the `repros` of `list`
and `replay`, which also stop before their timelines pass the answer limit.

## What it does not do

- **No proof.** A clean report says these seeds and frames found nothing. More seeds and frames reach more.
- **Buttons only.** The monkey clicks `BaseButton` nodes (Button, CheckBox, TextureButton, ...). It does not type
  text, drag, move sliders, aim with the mouse or click things that are not Controls (`Area2D` picking, your own
  `_input` on mouse buttons). The report says when scripts read the mouse directly.
- **No understanding.** It does not know what the game is for. Without `always` claims it finds errors, crashes and
  hangs, not a score that is wrong or a door that stays shut.
- **Determinism is the game's too.** Godot's random numbers are seeded, the frame rate is fixed. A game that calls
  `randomize()`, reads the clock or waits on threads may not fail the same way twice; the report then says the replay
  did not fail, and the seed is what reproduces it.
- **A hang is not shrunk.** Every try would cost a whole timeout, so it is played again once and reported as it is.
- **Headless.** Nothing is drawn. For pictures use `godot_screenshot` or screenshot steps in a scenario.
- **Run on Linux with Godot 4.7.2.** The integration tests (`test/integration/explore-godot.test.ts`) run there in CI.
  It was also run on three official demo projects (`2d/dodge_the_creeps`, `2d/platformer`, `2d/pong`), which came out
  clean. Windows and macOS use the same code but were not run.
