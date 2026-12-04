# Look, tune, capture and the live game

Four tools that let an agent see what the player sees. They need Godot 4.7 and a screen: a display, or `xvfb-run` on
Linux (`sudo apt-get install xvfb libgl1-mesa-dri`).

## godot_look: judge a frame

```sh
godotwright look --expect "Crate grounded" --expect "score >= 70"
godotwright look --target session      # a session started with: godotwright session start --render
godotwright look --target live         # the game you run with F5 (live addon)
```

Godot renders the scene once, then renders it again in passes the eye cannot see:

- an **ID pass**: every object in a flat colour of its own, so each pixel of the frame belongs to an object;
- **silhouettes**: the objects alone, so the part of an object that something else covers is known (and by what);
- a **render without shadows**, so the difference under each object is its contact shadow.

From these it judges the frame (exposure, crushed blacks, clipped whites; a sun without shadows; SSAO, SSIL or SDFGI
in a renderer that does not draw them) and each object: hidden (90% or more), blends in (low luma and colour contrast
against the ring of pixels around it), floats above or sinks into what is under it, has no contact shadow, has a size
far from what its name says (a `Tree` of 10 cm is a unit mistake), has far less or more texture detail than the rest,
or changed colour against the palette baseline (`--update-baseline`, `.godotwright/look/`). The score (0-100) weighs
visibility 25, exposure 20, contrast 15, scale 15, palette 10, shadows 10 and texel density 5. The annotated PNG
numbers each object and frames it in red (error), orange (warning) or green.

Claims (`expect`) fail the call when they do not hold: `score >= 70`, `frame not dark`, `frame not bright`,
`<object> visible >= 5%`, `<object> hidden <= 20%`, `<object> contrast >= 0.2`, `<object> real size`,
`<object> not floating` or `grounded`, `<object> on screen`, `<object> not visible`, `<object> has contact shadow`.

`renderer: compat` (the default) works with a software GPU. `renderer: project` uses the project's own renderer
(Forward+ on a real GPU), which draws SSAO, SDFGI and the real tonemap.

## godot_tune: try a value, keep the good ones

```text
godot_tune {target: "session", op: "set", node: "sun", prop: "light_energy", value: 0.6}
godot_tune {target: "session", op: "set", node: "environment", prop: "environment:tonemap_exposure", value: 1.2}
godot_tune {op: "save"}                # dry run: what would be written where
godot_tune {op: "save", write: true}   # journaled; godot_undo takes it back
```

`node` is a node path from the scene root, or `camera`, `environment` or `sun`. `prop` walks into resources with `:`
(`surface_material_override/0:albedo_color`). The answer says what the value was, what it is now, where a save would
write it, and how the frame changed (mean luma, contrast, saturation, the share of pixels that changed) when the target
draws (a session started with `render: true`, or the live game).

A save writes each value into the file it comes from: the scene of the node, or the `.tres` or the sub-resource in the
`.tscn` of a resource. It refuses, with the reason, a value an animation keys, a value the node's script assigns when
the game runs, an object made in code, a resource imported from a model (it would be lost on the next import) and a
binary `.res`.

## godot_capture: frames, motion and sound

```sh
godotwright capture --seconds 3 --input "10 press jump; 20 release jump"
```

Movie Maker records at a fixed frame rate, so a run is the same every time. The answer has a contact sheet, the share
of pixels that move from frame to frame, pops (a frame where 35% or more of the picture changes at once), and the
sound of the recording: integrated loudness (LUFS), true peak, clipping runs, or silence. With ffmpeg installed it
also makes `capture.mp4` with the sound; without it, it prints the ffmpeg command.

## godot_live: the game you run with F5

```sh
godotwright live install       # once: copies res://addons/godotwright_live/, enables it, adds its autoload
# press F5 in the editor
godotwright live status
godotwright live perf --seconds 5
godotwright live shot
godotwright live input --timeline "0 press jump; 10 release jump" --then screenshot
```

The addon's autoload (`boot.gd`) starts a small server in the game when the game runs from the editor with the
debugger, or in a debug build started with `--godotwright-live` after `--`. It never starts in a release export, and
`GODOTWRIGHT_LIVE=0` keeps it off. The server listens on 127.0.0.1 on a free port and writes the port and a random
token to `.godot/godotwright/live/<pid>.json` (readable by your user only; `user://godotwright_live/` when the project
folder cannot be written). The file goes when the game quits; a file left by a game that crashed is skipped.

Ops: `status` (scene, renderer, GPU, fps), `inspect` (`tree`, `get` with `watch`, `layout`, `ray`, `monitors`),
`perf` (frame, process, physics and GPU time and draw calls over the last seconds: p50, p95, p99, max, frames over
budget, and spikes with what was high in them; `wait` measures the next seconds), `screenshot` (the real frame, from
the game's own renderer on the real GPU), and `input` (a timeline from the next frame; `then: screenshot` or `perf`).
`godot_tune` and `godot_look` take `target: live` too. `call` runs only the methods listed in the project setting
`godotwright/live/callable`; there is no `eval`. With several games running (a multiplayer test), `instance` picks one
by process id.

When the game stops at a breakpoint or a script error in the editor's debugger, it does not answer; the call then
says where it stopped (from the game's log).

## What is tested, and what is not

Tested in CI and locally with Godot 4.7.2 on Linux, with the Compatibility renderer on Mesa llvmpipe under xvfb:
look verdicts on a fixture scene (floating crate, tiny tree, gem behind a wall, a grounded box with its contact
shadow, a dark environment), tune set, list, reset, dry and real save and undo, capture with input, pops and sound,
and the live link in a game started with `--godotwright-live` (status, tree, values, monitors, perf, screenshot, tune
and look through it, a request without the token getting no answer).

Not tested yet: a game started with F5 from a real editor, Forward+ and Mobile on a real GPU (`renderer: project`),
HDR output, Windows and macOS.
