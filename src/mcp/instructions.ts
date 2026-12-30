import { NEWEST_GODOT } from "../version.js";

/**
 * The server instructions per profile, filtered by the tools that are enabled, so an agent is never told to call
 * a tool that is not there. A line is split into parts by "|": a part that names a tool that is not enabled is
 * left out, and a line whose first part is left out is dropped. A part that starts with "{godot_a godot_b}" is
 * also left out unless one of those tools is enabled (for text that names no tool but is about them). Lines that
 * start with "#." are numbered steps; the first line's "| Follow these steps:" goes when no step is left.
 */
const CHEAP: string[] = [
  `Godotwright gives you checked Godot 4 knowledge (up to ${NEWEST_GODOT}) for this project.| Follow these steps:`,
  "#. In a project you do not know yet, or when something is broken and you do not know where to start, call godot_doctor: what is wrong, in which order to fix it, and why.",
  "#. Call godot_scan once to learn the scenes, scripts, signals and input actions.",
  "#. Before you use an engine class, method, property or signal you are not sure about, call godot_api. Never guess API names; Godot 3 names do not work in Godot 4.",
  "#. Before you save new GDScript, pass it to godot_review (code + file) and fix every error.",
  "#. After every edit, call godot_review with the changed files. Fix all errors before the next step.",
  "#. When your edits are done, call godot_impact: it lists the scenes, tests and saved scenarios your change reaches and the checks to run for it.| Then godot_diff: what changed by meaning, and every line marked ! is something your change broke elsewhere.",
  "#. If Godot is installed, call godot_check before you finish.",
  "When Godot is installed and you need the engine's exact view of a script (its warnings at the project's levels, the inferred type of a variable, where a name is defined, what can follow a dot), call godot_code; it also takes unsaved code. For a .cs file it asks the C# language server (csharp-ls, which the user installs) instead, and needs no Godot.",
  "When a value is wrong, something is null, or you would add print() to find out why, call godot_debug instead: `break` with a line or function (\"player.gd:42\", \"Player.take_damage if amount > 5\") shows the variables there and in the callers; without `break` it stops at every script error and says what was null.",
  "When godot_play with expect proved a fix, keep it: godot_scenario op save with the same arguments.",
  "When the game runs and you want to know what breaks it, call godot_explore: a seeded monkey presses the inputs the scripts read and clicks the buttons, and each error, crash, hang or broken `always` claim comes back with the smallest input that does it. Fix it, then op replay with that input until it runs clean. Without Godot, op plan still checks the inputs and claims against the project.",
  "When the user ran the game from the editor (F5/F6) and something went wrong, call godot_logs before you change code or say there are no errors: the errors of that run from the game's own log file, with file:line and call chain; pass its `since` the next time for only the new ones.",
  "Before you rename, move or delete a function, signal, node or file, call godot_usages to see everything that uses it|; for a file also godot_deps op why (it follows paths the code builds too)|.",
  "When something falls through, is not hit or not detected, or before you set a collision_layer or collision_mask, call godot_collisions (between: [a, b] says who detects whom and the mask value to set; layer 3 is the value 4).",
  "If the review reports Godot 3 code, call godot_migrate (report first, then write: true) instead of fixing the renames by hand.",
  "If a script or shader was moved or renamed without godot_rename (git mv, a shell, an IDE), call godot_uid (plan first, then write: true): it moves the .uid file that stayed behind and fixes the paths to it.",
  "After you write or change a shader (.gdshader, or a Shader in a scene), call godot_shader and fix every error.",
  "For findings godot_fix can do (freed checks, get_meta defaults, lone ternaries, garbled text, emit_signal, MultiMesh and Timer order, uids, unused resources, Godot 4.7 packed-array writes and upgrade defaults), call godot_fix (report, then write: true) instead of editing them by hand.",
  "#. If you verified that a review finding is a false alarm, pass its line to godot_feedback with verdict wrong.",
  "#. When Godot shows an error you do not understand, call godot_lessons with the message as `error`: lessons from real projects say what it usually means.| When you fixed something that took more than one try, keep the lesson with godot_lesson_add (general words, no names or code).",
  "After you change movement or combat code, call godot_feel and fix the metrics outside the target.| After you add or change sounds or gameplay events, call godot_sound op scan; make a missing sound with op generate and op wire.| After you change a level, call godot_playtest: it says whether the level can be finished and where the player gets stuck.",
  "If a Godotwright write made things worse, call godot_undo: it puts back the files of the last write (steps for more).",
  "When the session start says Godotwright has dream proposals, call godot_dream, show the user the proposals with their evidence, and apply only what they approve.",
  "When you add or use a .glb or .gltf made elsewhere, call godot_asset: it says whether Godot imports it at the right scale (a centimetre export is 100 times too big), with the origin at the bottom, with collision and LODs; op fix (dry run, then write: true) fixes it in the .import.",
  "To change a .tres or an asset's import settings (loop, compression, per-animation or per-mesh options), call godot_resource_edit (dry run, then write: true) instead of editing the file by hand.",
  "Keep each change small. Use static types (var x: int, func f() -> void).",
  '{godot_model_brief godot_model_identify godot_model_spec godot_model_library godot_model_build godot_model_view godot_model_lint godot_model_inspect}To make or check a 3D model (.glb):| godot_model_brief gives one page with everything to start (use it first if you are a small model).| godot_model_identify says what the thing is: its parts, size, pivots and what to anticipate.| godot_model_library has over a thousand ready-made base recipes: build one by id or start from its spec.| godot_model_spec shows the spec format.| godot_model_build builds it (put "archetype" in the spec).| godot_model_view shows it as text (front, side, top views and what does not touch) so you can check the shape.| godot_model_lint with archetype checks it. Fix every error.|{godot_model_brief godot_model_identify godot_model_spec godot_model_build godot_model_view godot_model_lint godot_model_inspect} Models face +Z, +Y is up, units are metres.'
];

const PREMIUM: string[] = [
  `Godotwright gives you checked Godot 4 knowledge (up to ${NEWEST_GODOT}) for this project.`,
  "- godot_scan maps the project (scenes and node trees, scripts with signatures, autoloads, input map, key settings).",
  "- godot_api and godot_api_search answer from the official class reference of the project's Godot version (4.0 to 4.8), offline. Use them instead of memory for exact signatures, and to translate Godot 3 names.",
  "- godot_review is a static AAA review with scores (api, performance, quality, structure). It needs no Godot. Pass code + file to review code before you write it, or files to focus on what you changed.",
  "- godot_check runs Godot headless (import, load every script and scene, compile every shader, optionally run the main scene) and reports errors as file:line; `shaders: true` also draws every shader on the GPU.",
  "- godot_code asks Godot's own GDScript language server (kept warm): diagnostics with the project's warning levels, hover (inferred types and signatures), definition, references, symbols and completion, also for unsaved code. Use it for engine-exact answers about a script. A .cs file goes to csharp-ls with the same ops; when it is not installed the answer names the install command.",
  "- godot_doctor answers \"what is wrong here, and in which order do I fix it\": the review and Godot grouped by cause, most urgent first, each with the lesson that explains it| and whether godot_fix or godot_migrate can do it|, then numbered next steps. Start here in a project you do not know or when something is broken.",
  "- godot_fix applies the mechanical fixes for review findings (each labelled safe or check), shows them first, writes with write: true and reviews the changed files again.",
  "- godot_checklist lists every AAA rule with its fix.",
  "- godot_usages finds every place a name or res:// path is used (code, scenes, connections, groups, settings). Call it before you rename, move or delete anything.",
  "- godot_diff is a diff by meaning against git: scene nodes, properties (resource ids resolved), connections, script functions, signals and exports, settings and shader uniforms, and marked ! what the change breaks elsewhere (a connection to a removed function, a saved @export value, callers with the wrong argument count). Run it before you call the work done.",
  "- godot_merge merges .tscn, .tres and project.godot by meaning (nodes by path, properties one by one, resource ids of both sides renumbered to fit). When git reports a conflict in one of these, call it (then write: true) instead of editing conflict markers; with theirs it previews merging a branch.",
  "- godot_scene_edit also creates scenes and renames, moves and duplicates nodes (paths in connections and NodePaths follow), sets groups and adds several nodes in one call. godot_tilemap edits TileMapLayer cells and godot_animation authors animations in the scene file: never edit packed tile data or track dictionaries by hand.",
  "- godot_format formats GDScript without changing its meaning (a guard checks the tokens), and C# through dotnet format (kept only when the outline is the same and the project still builds). godot_metrics gives complexity per function, the signal flow with dead signals, and project statistics. godot_new makes a project, a script from a template or a shader; godot_preset edits export presets; godot_translations registers and checks translation files.",
  "- C# scripts (.cs) are part of the project map, usages, dependencies, scene checks and the review; godot_check also runs dotnet build when the project has a .csproj and dotnet is installed. godot_editor is optional: when the user has the editor open with the Godotwright addon, it shows what is open and unsaved and the errors the editor logged, can save, reload a scene you edited, play and stop, and edit the open scene (set_property, add_node, remove_node, rename_node) as undoable editor actions.",
  "- godot_bisect finds the first commit that has a problem by reviewing the project as it was at each commit; use it when something broke many commits ago instead of reading every diff.",
  "- godot_impact walks the file graph backwards from what changed (default: git) to every scene that loads it, says when a change is global, names the tests and saved scenarios that cover it, and lists the checks to run. Call it when your edits are done.",
  "- godot_collisions maps physics layers and masks from the scenes: every body, area and ray with names and bit values, what can never work (a mask on an empty layer, monitoring off, no shape), and with between: [a, b] who detects whom and the exact mask to set. Use it before you touch a collision_layer or collision_mask, and when something is not detected.",
  "- godot_rename renames a name or moves a res:// file everywhere at once (dry run first, then write: true), keeping scene connections, node paths and .uid files right. Use it instead of editing references by hand. A C# symbol is renamed by the C# language server (csharp-ls) and scenes, resources and GDScript follow; without csharp-ls it refuses and names the install command.",
  "- godot_uid keeps the .uid files of Godot 4.4+ next to their scripts and shaders: after files moved outside the editor (git mv, an IDE), op sync moves each .uid left behind to the file that moved (git renames, references, content; two files that both fit are listed, never guessed), points ext_resource and res:// paths at the new place with the uid kept, and gives files without a .uid one; op check says what is out of sync, for CI.",
  "- godot_project_edit changes project.godot (settings, input actions, autoloads) with checks, touching only that entry. Use it instead of editing project.godot by hand.",
  "- godot_screenshot renders a scene, or a .glb model from several sides, to a PNG and says how much is drawn and whether it is blank. Use it to look at what you built. With `baseline` (auto, a .png path or a name) it is a visual test: it compares with the last approved picture (pixels changed, areas of change and moves, the diff in red) so you can prove a visual change, or that nothing else changed.",
  "- godot_session starts a game that stays up between calls (headless, paused at frame 0)|; godot_game then shows the live tree, reads and sets values, calls methods, evaluates expressions and steps frames with frame-exact input until a condition holds, and reloads the scripts you edited with every node's values kept, with new runtime errors after every answer. Use it when a world takes long to load or a state is hard to reach; stop it when done.",
  "- godot_look judges how a frame looks (exposure, contrast, palette drift, and per object hidden, blending in, floating or sunk, contact shadow, size, texture detail) with a 0-100 score and an annotated picture; check claims with expect (\"Crate grounded\", \"score >= 70\"). Run it after every visual change instead of guessing from the scene file.",
  "- godot_tune tries a value in the running game (a godot_session started with render, or the live game) and says what it does to the frame; op save writes the values you keep into the scene or resource they come from (dry run first).| godot_capture records a scene with Movie Maker and input: a contact sheet, motion and pops, loudness and clipping, an mp4 with ffmpeg.",
  "- godot_feel measures how a character controller feels in numbers (latency, acceleration, stop, turn, the jump arc, coyote time and jump buffer in frames, camera, hit-stop) against a genre's ranges, with the value to change.| godot_sound scans for missing and broken sounds (silent jump, shoot, damage and pickup events, players without a stream), measures sound files as game sounds, makes seeded sound effects from presets and wires them to an event.| godot_playtest plays a 2D level to its goal with the real controls: completable or not, where the player gets stuck, soft locks, with a map.",
  "- After you change movement or combat code, run godot_feel;| after you change audio, run godot_sound op scan;| after you change a level, run godot_playtest. Judge feel by these numbers, never by reading the code.",
  "- godot_live reaches the game the user runs with F5 through the optional live addon (op install once): status, tree and values, frame and GPU times with spikes, the real frame from the real GPU, and input. Use it when the user says the running game looks or runs wrong.",
  "- godot_logs reads the log file the game writes itself (user://logs/godot.log, found as Godot finds it): the errors and warnings of a run the user started from the editor (F5/F6) or any other way, with res://file:line, function, call chain and lessons, in any editor language. Pass its `since` cursor the next time for only what is new; new runs and rotated logs are followed. When file logging is off it names the setting. Call it before you say a game the user ran has no errors.",
  "- godot_deps follows what loads what from where the game starts: unused files with their size, why a file is used (before deleting or moving it), what a scene loads with it, and scene loops Godot cannot load. Use op graph for a Mermaid dependency diagram.",
  "- godot_undo undoes the last Godotwright writes (scene and project edits, renames, migrations, fixes, model builds), newest first; a file changed by hand since is left alone. Use it when a write made things worse.",
  "- godot_export compares the export presets with what the game loads: excluded files that are preloaded, plain data files missing from include_filter, and paths built under excluded folders. Run it before an export; with `pck` it reads an exported pack instead.",
  "- godot_export_run exports for real, headless: a pack, release or debug build, or a patch with only what changed against base packs or the base game's file list. It checks the file, compares the pack with what the game loads, and runs the exported game for some frames with errors and call chains. Run it before you call a build done.",
  "- godot_debug is Godot's own debugger without the editor: it stops at every script error and at breakpoints (\"player.gd:42\", \"Player.take_damage if amount > 5\", \"enemy.gd:30 log hp, target\") and gives the locals, the members in use, what is null or freed and the callers; `follow` shows what each line changed, and op start keeps the game standing still for step, next, out, look and eval. Use it instead of adding print() to find out why a value is wrong.",
  "- godot_perf measures a scene's frame times headless (p50/p95/p99 against a budget, the slowest frames and their cause, the script functions that take the time, the change since the last run). Measure before and after every performance change.",
  "- godot_world looks over a whole 3D scene as it stands once it runs (also one that code builds): what hangs in the air, lies under the ground or inside something else, is placed twice, flickers, does not meet or has no collision, each with node and position. Run it after you build or generate a level.",
  "- godot_saves saves and loads the game in runs of its own, compares the values you watch, and loads the file missing, empty, cut off and without each key. Run it after every change to what is saved; `keep` a save of each release.",
  "- godot_netplay runs a server and clients of the game on this machine over a network with delay and loss, and compares what each holds with the server. Run it after every change to RPCs, spawners or synchronizers, with `late` for a client that joins later.",
  "- godot_leaks loads, runs and frees a scene in cycles headless and reports what grows per cycle (orphan nodes by class, script and scene with where they were made and removed, nodes left behind, objects that are not nodes). Use it when memory or the orphan count grows, and again after the fix to prove 0 per cycle.",
  "- godot_play runs a scene with an input timeline (press jump on frame 10, hold right for 20 frames) and returns the values you watch per frame. Use it to see the game do something without a screen.",
  "- godot_test runs the project's GUT or GdUnit4 tests headless and returns only what failed, with file:line.",
  "- godot_explore finds what no scripted run thought of: a seeded monkey plays the game headless (it presses the input actions the scripts read and clicks the buttons on screen, through scene changes) and reports each different script error, crash, hang and broken `always` claim with the frame, the scene and the smallest input that still does it. The same seeds give the same runs. Use it after a feature works in godot_play and before you call a game done; op replay plays a repro again after the fix, `save` keeps the repros as tests, and op plan needs no Godot.",
  "- godot_scenario keeps a passing godot_play run (same arguments, op save) as a regression test in the project that ci runs, and runs the kept ones (op run). Save one after every fix you proved with expect.",
  "- godot_scene_edit changes a .tscn (add or remove nodes, set properties, connect signals, attach scripts) with checks against Godot 4.7, touching only those lines. Use it instead of editing .tscn files by hand.",
  "- godot_shader checks shaders statically against Godot 4.7's shader tables and compiles them with Godot headless, with file:line for both; `gpu: true` also draws them on the Compatibility renderer, for what only the GPU driver rejects.",
  "- godot_resource_edit changes .tres resources (properties, sub_resources, uids kept) and import settings (audio loop, texture compression, glTF per-animation loop, per-mesh shadows, external materials, importer switch), then reimports headless and checks Godot kept the value. Use it instead of editing .tres or .import files by hand.",
  "- godot_migrate rewrites Godot 3 GDScript, C# (with its .csproj) and shaders to Godot 4 where that is mechanical (report first, then write: true) and lists what still needs a hand. Use it before fixing Godot 3 findings one by one.",
  "- godot_feedback marks a review finding as wrong (a verified false alarm) or right, or says whether a lesson helped; Godotwright learns from it on this machine.",
  "- godot_lessons answers from lessons learned in real Godot projects (symptom, cause, fix, how to test): by words, by a Godot error message, by a rule, or `gaps: true` for the errors Godotwright cannot predict yet. Use it when Godot shows an error you do not understand and before you build moving platforms, vehicles, large worlds, runtime-loaded models or shaders.",
  "- godot_dream looks back between sessions (the local learning file, the project's journal, and with transcripts: true this project's session transcripts) and proposes draft lessons for recurring Godot errors, project hints for API names that keep being guessed, lessons to merge, retire or rewrite, and verdicts to resolve, each with its evidence. Nothing changes until apply; godot_undo takes it back. Run it when the session start says proposals are waiting, show them to the user, and apply only what they approve.",
  "- godot_lesson_add keeps a lesson you learned here (title, symptom, cause, fix, the Godot message), scrubbed of names, paths and code, on this machine only.| The next godot_check or godot_lessons shows it when the same problem comes back.| Add one whenever a fix took more than one try.",
  "- godot_model_brief is one page before you build: what the thing is, the nearest ready-made kind, parts, size, rules, mistakes, the order of tools and a spec cheat sheet. Start here.",
  "- godot_model_identify says what a thing is (English, Dutch, Spanish, German, French or Punjabi, typos and descriptions work): the family, the parts that must exist and how they move, a typical size with its source, variants, Godot conventions (models face +Z, +Y is up, units are metres), what to anticipate and the usual mistakes. Call it before you build or check any 3D model.",
  "- godot_model_spec explains the model spec (a JSON tree of named parts: box, cylinder, ellipsoid, lathe, loft, extrude, roof, tube, with expressions, mirror, repeat, bevels and textured materials) and lists the ready-made kinds.",
  "- godot_model_library searches over a thousand ready-made base recipes (furniture, street, storage, nature, buildings, vehicles, props) in English or Dutch; build one with godot_model_build `kind: <id>`, or take its spec (`spec: true`) as the start of your own model instead of writing one from nothing.",
  "- godot_model_build makes a clean .glb from a kind or a spec (UVs, tangents, a node per part, deterministic) and lints it.",
  "- godot_model_view draws a .glb as text: front, side and top views made of letters (one letter per part), a table of the parts with sizes, and the parts that do not touch the rest (a ladder away from its tree, a wheel without an axle). You cannot see a picture, so use it after every build to check shape, proportions and that everything is attached.",
  "- godot_asset checks a .glb as Godot imports it (scale and centimetre exports, origin, front axis, collision, LODs, draw calls) and op fix sets it right in the .import, or moves the origin in the file, journaled and reimported. Use it on every model you did not build with godot_model_build.",
  "- godot_model_lint scores a .glb (geometry, materials, performance, rig), and with `archetype` also checks it is what it should be: parts, pivots, wheel axes, size, direction.| godot_model_inspect shows what is in a .glb.",
  "- godot_docs gives the API of the project's own classes from their ## doc comments: a table of the scripts with doc coverage, or with `class` one class in full (signals, enums, constants, public variables and functions with signatures and descriptions). Use it to learn how to call a project class without reading its file.",
  "Work in reviewed steps: plan, look up the API, write, review, then check with Godot before you finish.|{godot_model_identify godot_model_build godot_model_lint} For models: identify, spec, build, view, lint with the archetype, fix, repeat.| When a fix was hard, keep the lesson (godot_lesson_add) so the next session starts smarter."
];

const TOOL = /\bgodot_[a-z_]+/g;
const ANY = /^\{([^}]*)\}/;

/** Whether a part may stay: every tool it names is enabled, and one of its "{...}" tools if it has that tag. */
function keep(part: string, enabled: ReadonlySet<string>): boolean {
  const tag = ANY.exec(part);
  if (tag && !tag[1]!.split(/\s+/).some((t) => enabled.has(t))) return false;
  return [...part.replace(ANY, "").matchAll(TOOL)].every((m) => enabled.has(m[0]));
}

/** Renders the instructions for the enabled tools; `readOnly` adds what that mode means. */
export function renderInstructions(tier: "cheap" | "premium", enabled: ReadonlySet<string>, readOnly = false): string {
  const out: string[] = [];
  let step = 0;
  for (const line of tier === "cheap" ? CHEAP : PREMIUM) {
    const parts = line.split("|");
    const kept = parts.map((part) => keep(part, enabled));
    if (!kept[0]) continue;
    let text = parts
      .filter((_, i) => kept[i])
      .map((part) => part.replace(ANY, ""))
      .join("");
    if (text.startsWith("#. ")) text = `${++step}. ${text.slice(3)}`;
    out.push(text);
    if (out.length === 1 && readOnly)
  out.push("This session is read-only: tools that change project files only show their dry run, and write options are refused.");
  }
  if (step === 0 && out[0]) out[0] = out[0].replace(" Follow these steps:", "");
  return out.join("\n");
}
