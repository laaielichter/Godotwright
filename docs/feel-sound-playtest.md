# Feel, sound and playtest

Three tools that say how the game plays and sounds, in numbers an agent can act on: `godot_feel`, `godot_sound` and
`godot_playtest` (the `playfeel` tool set). `godot_feel` and `godot_playtest` need Godot 4.7 and run headless;
`godot_sound` needs Godot only to measure `.ogg` files with `render`.

## godot_feel: how a character controller feels

```sh
godotwright feel                                  # the actor is found from the main scene
godotwright feel --actor res://player.tscn --genre precision-platformer --tile 16
godotwright feel --probe coyote --probe buffer    # only these
godotwright feel --display                        # also frame pacing and GPU time, on a screen
godotwright feel --save jump                      # keep the jump as a regression scenario
```

The actor's scene is put in an arena Godotwright writes (and removes again) in `.godot/godotwright/feel/`: a floor
with a ledge on the right, and a lower floor below it. Godot plays it headless at a fixed frame rate with one input
sweep per cycle (run, turn, full jump, tapped jump, walk off the ledge, attack), and prints the actor's position,
velocity, floor contact and the camera on every frame. A second run presses jump 1 to 12 frames after leaving the
ledge and 1 to 12 frames before landing. Every number except pacing is the same on every run and every machine.

| Metric | What it is |
| --- | --- |
| `latency_frames` | frames from the press to the first movement |
| `accel_frames`, `stop_frames`, `turn_frames` | frames to 90% of top speed, to a stop, to full speed the other way |
| `top_speed` | units per second |
| `jump_latency_frames` | frames from the jump press to leaving the floor |
| `apex`, `apex_tiles` | jump height in units and in tiles (`tile`) |
| `time_to_apex`, `airtime` | seconds |
| `gravity_ratio` | fall gravity over rise gravity (heavier falls feel better: about 1.5 to 2.5) |
| `apex_hang` | frames near the top |
| `jump_cut_ratio` | a tapped jump's height over a held one (variable jump height) |
| `coyote_frames` | how late after leaving a ledge a jump still works |
| `buffer_frames` | how early before landing a jump press is kept |
| `camera_lag_frames`, `camera_jerk` | how far the camera trails and how much it jerks |
| `hitstop_ms` | how long the game slows or pauses on a hit (`actions.hit`) |
| `frame_ms_p50`, `frame_ms_p95`, `frame_jitter_ms`, `late_frames_pct`, `doubled_frames`, `gpu_ms_p95` | with `display`: frame pacing and GPU time on a screen (never a failure) |

Coyote and buffer are counted as the AAA bench grades them: a press counts when the actor leaves the floor upwards
within 3 frames of it at 30% of its launch speed or more.

Each number is judged against a genre (`precision-platformer`, `platformer` (default), `action`, `fps`, `topdown`,
`racing`) or the project's own targets in `.godotwright/feel.json`:

```json
{ "genre": "precision-platformer", "tile": 16, "actor": "res://player.tscn",
  "actions": { "jump": "jump" },
  "targets": { "coyote_frames": [5, 8], "gravity_ratio": { "min": 1.6 } } }
```

A metric outside its target fails the call (exit code 1) with a hint that names the value to change, for example for
`coyote_frames`: "count the frames since the actor was last on the floor and allow a jump while that count is within
the window". Every frame of every sweep is written to `.godot/godotwright/feel/curves.csv`.

`save` plays the jump in the real level (`scene`) and keeps it as a scenario (`.godotwright/scenarios/<name>.json`)
that claims the apex height within 2% and the landing, so `godotwright ci` catches a change to the jump.

Tested with Godot 4.7.2 on the fixture `test/fixtures/feel-platformer` (a CharacterBody2D with coyote 6 and buffer 4):
the tool measures coyote 6, buffer 4, time to apex 0.3 s and gravity ratio 1.8 exactly. 3D actors (CharacterBody3D)
use a 3D arena; `display` and hit-stop have not been checked on a real GPU yet.

## godot_sound: missing, broken and unbalanced sound

```sh
godotwright sound scan                                     # no Godot
godotwright sound measure --file res://audio               # .wav loudness, peaks, lead-in
godotwright sound measure --file res://music/theme.ogg --render
godotwright sound generate --preset jump --seed 3          # dry run
godotwright sound generate --preset jump --seed 3 --write  # res://audio/sfx/jump_3.wav
godotwright sound wire --scene res://player.tscn --name JumpSound --stream res://audio/sfx/jump_3.wav \
  --function _physics_process --after 'is_action_just_pressed("jump")' --write
```

**scan** reads the files. From the review: a player without a stream that no code gives one, `play()` at the top of
`_process` or `_physics_process` (the sound restarts every frame), a 3D player with attenuation disabled, unknown and
unused buses. Then what can only be guessed from names, so it is not in the review: gameplay events whose code plays no
sound (a `jump` or `shoot` input, functions named like `take_damage`, `die`, `explode` or `land`, and an
`_on_*_entered` handler that frees a coin or pickup), players nothing plays, and everything on Master. A sound counts
when the event's block (or a function it calls, or a signal it emits that a sounding method is connected to) plays one,
or when a player named after the event is played in the same function.

**measure** reads each WAV: integrated loudness (LUFS; a sound shorter than 400 ms is measured in one block), true
peak, clipping and the silence before it starts. A game sound effect should peak under -1 dBTP, not clip and start
within 20 ms; sounds of one kind (from the file name: `jump`, `coin` as `pickup`, `hurt` as `hit`...) should be within
3 LU of each other. An `.ogg` gives its codec, rate, channels, length and bitrate from its headers; with `render` Godot
plays it through Movie Maker so its loudness can be measured too (needs a screen or xvfb).

**generate** makes a sound effect with a small sfxr-style synthesizer: presets `jump`, `shoot`, `hit`, `pickup`,
`explosion`, `powerup`, `blip`, `land` and `step`, each drawn from a seed, with `params` to override any value
(`freq`, `slide`, `sustain`, `decay`, `wave`...). It is normalized to -3 dBTP (`peak`) and written as 44.1 kHz 16-bit
mono WAV. The same preset and seed give the same bytes on every machine. A dry run unless `write`; the file goes
through the journal, so `godot_undo` takes it back.

**wire** adds an `AudioStreamPlayer` (or 2D, 3D) with the stream under a node of a scene, and a `$Name.play()` line in a
function of that node's script: at the start of the function, or after the first line containing `after` (inside the
block it opens). A dry run unless `write`; both files are journaled.

## godot_playtest: can the level be finished?

```sh
godotwright playtest --scene res://levels/level1.tscn
godotwright playtest --goal reach:Exit --goal collect:coins
godotwright playtest --op plan                     # no Godot
godotwright playtest --op replay --input "<the run's recorded timeline>"
godotwright playtest --save level1 --shrink        # keep the run as a scenario
```

For 2D platformer levels. Godot loads the level and prints it as data a few frames in, after the level built itself in
`_ready`: every TileMapLayer cell with collision (solid or one-way), static bodies with rectangle shapes, hazards,
springs and moving platforms (by group or name), the player and the goals. Godotwright makes a grid of it, measures the
player's jump with `godot_feel` (or takes `reach`), and finds the way to each goal. Then Godot plays the level again
while a pilot drives the player along that way with the real input actions: left and right toward each point, jump for
a jump. The report says:

- **completable** and in how many frames, or **not completable**: which goal cannot be reached, the nearest place the
  player can get to, and a map (`+` reachable, `x` trap);
- where the player got **stuck** (no progress after three run-ups);
- **soft locks**: places the player can get into but never out of toward the goal, such as a pit too deep to jump out of;
- **resets**: a jump of more than four cells in one frame, a death or respawn.

Goals: `reach:<node>`, `reach:group:<group>`, `collect:<group>` (every node of the group), `signal:<Node>.<signal>`
and `until:<condition>` as `godot_play` takes it. Without goals: a node in group `goal`, or named Goal, Exit, Finish
or Flag. The pilot's input is recorded; `replay` plays it again, and `save` keeps it as a scenario that claims the
player's position at the end (`shrink` first drops the presses that do not matter).

3D levels are checked by navigation only: with a NavigationRegion3D, whether a navigation path from the player reaches
each goal; without one the result is `unsupported`.

Tested with Godot 4.7.2 on `test/fixtures/playtest-maze`: a maze that is finished in about 225 frames, a sealed room
that is reported unreachable, a goal on a wall too high to jump, and a pit reported as a soft lock.
