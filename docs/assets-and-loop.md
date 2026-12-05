# Assets and the auto-loop (0.16.0)

Two things in this release. `godot_asset` checks a `.glb` or `.gltf` the way Godot will import it and fixes what it
finds in the `.import` file. The auto-loop adds the running game to the agent's edit loop: the hooks freeze the game
before an edit, and after it they report what changed, without a tool call.

## godot_asset: a model as Godot imports it

```sh
godotwright asset check models/car.glb --archetype car
godotwright asset fix models/car.glb --archetype car            # dry run: the .import diff
godotwright asset fix models/car.glb --archetype car --write    # writes, reimports, godotwright undo takes it back
godotwright asset fix models/rock.glb --rule asset/no-collision --write
```

Over MCP: `godot_asset {file, op: "check" | "fix", archetype?, contract?, rules?, lod_triangles?, max_surfaces?, write?, reimport?}`
(tool set `model`). The check needs no Godot. A write runs Godot's import when Godot is installed.

| Rule | Severity | What it finds | What `fix` does |
| --- | --- | --- | --- |
| `asset/scale` | warning | The size after the import's `nodes/root_scale`, against an archetype (`car`), a `model.contract.json`, or (without either) what a game object can be. A centimetre export is 100 times too big, a millimetre export 1000 times. | Sets `nodes/root_scale` in the `.import` (0.01 for centimetres). Only for a factor near a power of ten; otherwise it says to rescale where the model was made. |
| `asset/pivot` | warning | The origin is far beside, below or above the bottom centre of the bounding box. | Adds the offset to the translation of every root node in the glTF JSON (or to the last column of a root `matrix`). In a `.glb` only the JSON chunk is rewritten; the binary chunk is copied byte for byte. Refused when an animation moves a root node or a skinned mesh is a root (glTF ignores its transform). |
| `asset/forward-axis` | info | Which way the front faces, from parts named front, nose, headlight, windshield, cockpit (and rear, tail, exhaust). glTF and `Vector3.MODEL_FRONT` use +Z; `look_at()` and `-basis.z` use -Z. | None: it says to pass `use_model_front` to `look_at()` or to turn the model in the scene that instances it. |
| `asset/no-collision` | info | No node named with `-col`, `-colonly`, `-convcol` or `-rigid` (or `nodes/use_name_suffixes` is off), and `generate/physics` is off for every mesh. Skipped for skinned models. | Turns `generate/physics` on for each mesh node (up to 16) in `_subresources`. Each mesh becomes a `StaticBody3D` with the mesh under it, so node paths change: only when you name the rule. |
| `asset/no-lod` | warning | A mesh over `lod_triangles` (default 5000) while `meshes/generate_lods` is off, or the mesh's own `generate/lods` is Disable. | Sets `meshes/generate_lods=true`, or the mesh's `generate/lods` to Enable. |
| `asset/draw-calls` | warning / info | More surfaces than `max_surfaces` (default 32): every instance costs that many draw calls. Materials that are the same under different names (info). | None: merge in the modelling tool. |

`fix` fixes the errors and warnings that have a fix; info fixes (collision) only when named in `rules`. Every key is
checked as `godot_resource_edit` checks it (the scene importer's option names, the node and mesh names Godot gives the
asset), so a typo never lands in the `.import`. A write is one journal entry for the `.import` and the model, and the
result says whether Godot kept each value after the import (`changed`, `same`, `dropped`). In read-only mode
`write: true` is refused.

For the mesh itself (flipped faces, normals, UVs, textures) use `godot_model_lint`; `godot_asset` is about the import.

## The auto-loop

With the Claude Code plugin (or `godotwright hook` set up by hand), every edit of a `.gd`, `.tscn`, `.tres` or
`.gdshader` file is followed into the game that runs:

1. **pre-edit** (after the protect check): if a game with the live addon runs (F5 in the editor), the hook takes the
   last second of frame times and the monitors, freezes the game (`get_tree().paused`; the live node keeps running and
   unfreezes it after 20 s on its own) and keeps a half-size picture.
2. **post-edit** (after the review): if the review found errors the game is only unfrozen. Otherwise:
   - a script is reloaded into the game (`reload`); a script that does not compile blocks with Godot's message;
   - a scene, resource or shader needs a restart: with the editor bridge the hook restarts the game from the editor,
     otherwise it says "restart needed";
   - the game is unfrozen, runs 0.4 s, and the hook compares: new errors in the game's log, the share of pixels that
     changed and where (in game pixels, with a `diff.png` under `.godot/godotwright/live/loop/`), p95 frame time
     (over 20% and 1 ms), draw calls (over 5 and 10%), video memory (over 4 MB), nodes and orphan nodes;
   - after an edit of a scene or resource with lights, an environment or 3D nodes, the look score and the verdicts
     that came or went (`godot_look` on the live game), when there is time left.
3. Only the change goes back to the agent, as at most 12 lines of `additionalContext`, for example:

   ```text
   Live (the running game (pid 14491), after res://box.gd): 0 new errors; 7.81% of pixels changed in (40,30)-(140,90); diff .godot/godotwright/live/loop/box.gd.diff.png
     p95 frame 16.1 -> 22.4 ms (+39%)
     draw calls 212 -> 330 (+118)
   ```

   Nothing changed: nothing is said. New runtime errors return `decision: block` with the messages.

Without a live game, a running `godot_session` is used (headless: reload errors and node counts, no pixels or GPU).
Without either, the hooks do what they did before. Every step has a budget of 3 s in all and fails open: a game that
does not answer, a game stopped in the debugger or a missing picture never stops the agent.

The post-edit hook also runs the sound scan on the edited script or scene and names gameplay events in it that make no
sound (a jump, a hit), once per change of that list.

Turn the loop off with `"live": {"loop": "off"}` in `godotwright.json` (in the project or a folder above it), or with
`GODOTWRIGHT_LIVE=0` (which also keeps the live addon from starting). `GODOTWRIGHT_HOOKS=0` turns off every hook.

## godot_check look

`godot_check` with `look: true` (`godotwright check --look`) renders the scene (or the main scene) once after the
check and adds `godot_look`'s score and problems in a few lines. It needs a display or `xvfb-run`; without one it says
why and the check result stands.

## What was tested

With Godot 4.7.2 on Linux, Compatibility renderer on Mesa llvmpipe under xvfb (`test/integration/asset-loop-godot.test.ts`):
a centimetre export fixed through the `.import` (Godot keeps `root_scale=0.01`, undo puts the file back), an origin
moved in a `.glb` that Godot then imports without errors, LOD generation and collision turned on and kept, a script's
colour edited while the game runs (the hook names the box that changed, to the pixel), and a script that makes the game
print errors every frame (the hook blocks with the message). The rules and the loop's text, thresholds and failure
paths have unit tests with hand-built GLBs and a stand-in game.
