import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { feel, findActor, pickActions } from "../src/feel/feel.js";
import { FeelConfigError, GENRE_TARGETS, GENRES, loadFeelConfig, METRICS, targetsFor, verdictOf } from "../src/feel/targets.js";
import { readOnlyRefusal, TOOLSETS } from "../src/mcp/toolsets.js";
import { renderInstructions } from "../src/mcp/instructions.js";
import type { PlayOptions, PlayReport } from "../src/play/play.js";
import { formatPlaytest } from "../src/playtest/format.js";
import { parseGoal, playtest, PlaytestError, surveyGrid } from "../src/playtest/playtest.js";
import { reviewProject } from "../src/review/review.js";
import { oggInfo, OggError } from "../src/sound/ogg.js";
import { scanSound } from "../src/sound/scan.js";
import { formatSound, generateSound, judge, kindOf, measureSounds, measureSamples, sound, SoundError } from "../src/sound/sound.js";
import { generate, presetParams, PRESETS, synthesize } from "../src/sound/synth.js";
import { encodeWav, parseWav } from "../src/sound/wav.js";
import { wireSound, WireError } from "../src/sound/wire.js";
import { FIXTURES, makeProject, tempFolder } from "./helpers.js";

const copy = (name: string): string => {
  const dir = tempFolder(`gw-${name}-`);
  cpSync(join(FIXTURES, name), dir, { recursive: true });
  return dir;
};

describe("feel targets and config", () => {
  it("has a target table for every genre, with known metrics only", () => {
    for (const g of GENRES) {
      expect(Object.keys(GENRE_TARGETS[g]).length).toBeGreaterThan(0);
      for (const m of Object.keys(GENRE_TARGETS[g])) expect(METRICS[m], `${g}: ${m}`).toBeDefined();
    }
  });

  it("judges a value against a range with open ends", () => {
    expect(verdictOf(5, [3, 8])).toBe("ok");
    expect(verdictOf(2, [3, 8])).toBe("low");
    expect(verdictOf(9, [null, 8])).toBe("high");
    expect(verdictOf(100, [3, null])).toBe("ok");
    expect(verdictOf(1, undefined)).toBe("info");
  });

  it("reads .godotwright/feel.json and puts its targets over the genre's", () => {
    const root = makeProject({ ".godotwright/feel.json": JSON.stringify({ genre: "precision-platformer", tile: 16, targets: { coyote_frames: [4, null], apex: { min: 40, max: 80 } } }) });
    const c = loadFeelConfig(root);
    expect(c.genre).toBe("precision-platformer");
    expect(c.tile).toBe(16);
    expect(c.targets).toEqual({ coyote_frames: [4, null], apex: [40, 80] });
    expect(targetsFor("precision-platformer", c.targets)["coyote_frames"]).toEqual([4, null]);
    expect(loadFeelConfig(makeProject({}))).toEqual({ targets: {} });
  });

  it("refuses a config with an unknown metric, a bad range or a bad genre", () => {
    expect(() => loadFeelConfig(makeProject({ ".godotwright/feel.json": '{"targets":{"floatiness":[1,2]}}' }))).toThrow(FeelConfigError);
    expect(() => loadFeelConfig(makeProject({ ".godotwright/feel.json": '{"targets":{"apex":[1]}}' }))).toThrow(/\[min, max\]/);
    expect(() => loadFeelConfig(makeProject({ ".godotwright/feel.json": '{"genre":"racing-sim"}' }))).toThrow(/genre must be one of/);
    expect(() => loadFeelConfig(makeProject({ ".godotwright/feel.json": "{" }))).toThrow(/not valid JSON/);
  });
});

describe("feel without Godot", () => {
  const root = join(FIXTURES, "feel-platformer");

  it("finds the actor scene from the main scene and the actions its script reads", () => {
    const actor = findActor(root);
    expect(actor.scene).toBe("res://player.tscn");
    expect(actor.type).toBe("CharacterBody2D");
    expect(actor.dimension).toBe("2d");
    expect(pickActions(root, {}, actor.script)).toMatchObject({ left: "move_left", right: "move_right", jump: "jump" });
  });

  it("plays the arena through the given runner and says so when the actor printed nothing", async () => {
    const dir = copy("feel-platformer");
    const calls: PlayOptions[] = [];
    const play = async (_path: string, o: PlayOptions): Promise<PlayReport> => {
      calls.push(o);
      return { scene: o.scene ?? "", frames: o.frames ?? 0, finished: true, samples: [], signals: [], diagnostics: [], probe: [] } as unknown as PlayReport;
    };
    await expect(feel(dir, { play, probes: ["move", "jump"] })).rejects.toThrow(/printed no samples/);
    expect(calls[0]!.scene).toBe("res://.godot/godotwright/feel/arena.tscn");
    expect(calls[0]!.cycles?.timelines?.length).toBeGreaterThan(1);
    expect(calls[0]!.probe).toEqual({ node: "Actor" });
    // The arena is removed after the run.
    expect(existsSync(join(dir, ".godot/godotwright/feel/arena.tscn"))).toBe(false);
  });
});

describe("sfx synthesizer", () => {
  it("gives the same bytes for the same preset and seed, and other bytes for another seed", () => {
    const hash = (b: Buffer) => createHash("sha256").update(b).digest("hex");
    for (const preset of PRESETS) {
      const a = generate({ preset, seed: 7 });
      expect(hash(a.wav), preset).toBe(hash(generate({ preset, seed: 7 }).wav));
      expect(hash(a.wav), preset).not.toBe(hash(generate({ preset, seed: 8 }).wav));
      expect(a.truePeak, preset).toBeCloseTo(-3, 1);
      expect(a.seconds, preset).toBeGreaterThan(0.02);
      expect(a.seconds, preset).toBeLessThan(1.5);
    }
  });

  it("writes 44.1 kHz 16-bit mono WAV that the WAV reader reads back", () => {
    const g = generate({ preset: "pickup", seed: 2 });
    const w = parseWav(g.wav);
    expect(w.sampleRate).toBe(44100);
    expect(w.bits).toBe(16);
    expect(w.channels).toHaveLength(1);
    expect(w.channels[0]!.length).toBe(g.samples.length);
  });

  it("stops a falling pitch at minFreq and fades the end", () => {
    const p = { ...presetParams("shoot", 1), minFreq: 400, sustain: 0.5, decay: 0.5 };
    const x = synthesize(p, 1);
    expect(x.length).toBeLessThan(44100);
    expect(Math.abs(x[x.length - 1]!)).toBeLessThan(0.01);
  });

  it("takes parameter overrides and a peak target, never above -0.5 dBTP", () => {
    const g = generate({ preset: "blip", params: { freq: 880, wave: "sine" }, peakDb: 0 });
    expect(g.params.freq).toBe(880);
    expect(g.truePeak).toBeCloseTo(-0.5, 1);
  });
});

describe("ogg headers", () => {
  const page = (granule: bigint, body: Buffer) => {
    const head = Buffer.alloc(27 + 1);
    head.write("OggS", 0, "latin1");
    head.writeBigInt64LE(granule, 6);
    head[26] = 1;
    head[27] = body.length;
    return Buffer.concat([head, body]);
  };

  it("reads Vorbis channels, rate, bitrate and length from the last granule", () => {
    const id = Buffer.alloc(30);
    id[0] = 1;
    id.write("vorbis", 1, "latin1");
    id[11] = 2;
    id.writeUInt32LE(44100, 12);
    id.writeInt32LE(128000, 20);
    const info = oggInfo(Buffer.concat([page(0n, id), page(88200n, Buffer.alloc(10))]));
    expect(info).toEqual({ codec: "vorbis", channels: 2, sampleRate: 44100, seconds: 2, bitrate: 128000 });
  });

  it("reads Opus at 48 kHz minus the pre-skip", () => {
    const id = Buffer.alloc(19);
    id.write("OpusHead", 0, "latin1");
    id[8] = 1;
    id[9] = 1;
    id.writeUInt16LE(312, 10);
    const info = oggInfo(Buffer.concat([page(0n, id), page(48312n, Buffer.alloc(10))]));
    expect(info.codec).toBe("opus");
    expect(info.seconds).toBe(1);
  });

  it("refuses what is not Ogg Vorbis or Opus", () => {
    expect(() => oggInfo(Buffer.from("RIFF0000WAVEfmt                    "))).toThrow(OggError);
    const flac = Buffer.alloc(19);
    flac.write("\x7fFLAC", 0, "latin1");
    expect(() => oggInfo(page(0n, flac))).toThrow(/neither Vorbis nor Opus/);
  });
});

describe("godot_sound scan", () => {
  it("finds the jump, damage and pickup with no sound, and not the shoot that plays one", () => {
    const s = scanSound(join(FIXTURES, "sfx-silent"));
    const silent = s.issues.filter((i) => i.rule === "sound/silent-event");
    expect(silent.map((i) => i.message.split(" ")[0]).sort()).toEqual(["damage", "jump", "pickup"]);
    expect(s.events.find((e) => e.event === "shoot")?.sound).toBe(true);
    expect(s.players).toEqual([{ scene: "res://hero.tscn", node: "ShootSound", type: "AudioStreamPlayer", stream: "res://shoot.wav", bus: "Master", autoplay: false }]);
    expect(formatSound({ op: "scan", scan: s })).toContain("SILENT damage in take_damage()");
  });

  it("counts a sound named after the event later in the function (a buffered jump)", () => {
    const root = makeProject({
      "project.godot": "config_version=5\n",
      "hero.gd": 'extends CharacterBody2D\n\nvar buffer: int = 0\n\n\nfunc _physics_process(_delta: float) -> void:\n\tif Input.is_action_just_pressed("jump"):\n\t\tbuffer = 5\n\tif buffer > 0 and is_on_floor():\n\t\tvelocity.y = -300.0\n\t\t$JumpSound.play()\n',
    });
    expect(scanSound(root).events).toEqual([expect.objectContaining({ event: "jump", sound: true })]);
  });

  it("flags players nothing plays and everything on Master", () => {
    const nodes = ["A", "B", "C"].map((n) => `[node name="${n}" type="AudioStreamPlayer" parent="."]\nstream = ExtResource("1")\n`).join("\n");
    const root = makeProject({ "project.godot": "config_version=5\n", "s.wav": "", "main.tscn": `[gd_scene format=3]\n\n[ext_resource type="AudioStream" path="res://s.wav" id="1"]\n\n[node name="Main" type="Node"]\n\n${nodes}` });
    const rules = scanSound(root).issues.map((i) => i.rule);
    expect(rules.filter((r) => r === "sound/never-played")).toHaveLength(3);
    expect(rules).toContain("sound/all-on-master");
  });
});

describe("sound review rules", () => {
  const review = (files: Record<string, string>) => reviewProject(makeProject({ "project.godot": "config_version=5\n", ...files })).findings.map((f) => `${f.rule} ${f.file}:${f.line ?? 0}`);

  it("flags a player without a stream, unless code sets one", () => {
    const scene = '[gd_scene format=3]\n\n[node name="Main" type="Node"]\n\n[node name="Beep" type="AudioStreamPlayer" parent="."]\n';
    expect(review({ "main.tscn": scene })).toContain("structure/audio-player-no-stream res://main.tscn:5");
    expect(review({ "main.tscn": scene, "a.gd": "extends Node\n\n\nfunc _ready() -> void:\n\t$Beep.stream = load(\"res://b.wav\")\n" }).some((f) => f.startsWith("structure/audio-player-no-stream"))).toBe(false);
  });

  it("flags play() at the top of _process on an audio player, not on an animation", () => {
    const code = "extends Node\n\n@onready var sfx: AudioStreamPlayer = $Sfx\n@onready var anim: AnimatedSprite2D = $Anim\n\n\nfunc _process(_delta: float) -> void:\n\tsfx.play()\n\tanim.play()\n\tif Input.is_action_just_pressed(\"ui_accept\"):\n\t\tsfx.play()\n";
    expect(review({ "a.gd": code }).filter((f) => f.startsWith("performance/audio-play-every-frame"))).toEqual(["performance/audio-play-every-frame res://a.gd:8"]);
  });

  it("notes a 3D player with attenuation disabled", () => {
    const scene = '[gd_scene format=3]\n\n[node name="Main" type="Node3D"]\n\n[node name="Hum" type="AudioStreamPlayer3D" parent="."]\nattenuation_model = 3\n';
    expect(review({ "main.tscn": scene, "a.gd": "extends Node\n\n\nfunc _ready() -> void:\n\t$Hum.stream = null\n" })).toContain("structure/audio-3d-no-attenuation res://main.tscn:5");
  });
});

describe("godot_sound measure, generate and wire", () => {
  it("names the kind of a sound from its file name", () => {
    expect(kindOf("res://sfx/coin_01.wav", 0.2)).toBe("pickup");
    expect(kindOf("res://sfx/player_jump.wav", 0.2)).toBe("jump");
    expect(kindOf("res://music/level1.ogg", 90)).toBe("music");
    expect(kindOf("res://misc/thing.wav", 0.5)).toBe("sfx");
  });

  it("measures a sound shorter than 400 ms in one block", () => {
    const x = Float32Array.from({ length: 4410 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 1000 * i) / 44100));
    const l = measureSamples([x], 44100);
    expect(Number.isFinite(l.integrated)).toBe(true);
  });

  it("judges clipping, a hot peak, lead-in silence and silence", () => {
    expect(judge("jump", { integrated: -12, truePeak: 0.3, samplePeak: 0, clipRuns: 2, leadingSilenceMs: 80 })).toEqual([
      "clipped: 2 runs at full scale",
      "true peak 0.3 dBTP is above -1: it can clip when mixed or encoded",
      "80 ms of silence before it starts: the sound comes late (trim it)",
    ]);
    expect(judge("music", { integrated: -14, truePeak: -2, samplePeak: -2, clipRuns: 0, leadingSilenceMs: 500 })).toEqual([]);
    expect(judge("sfx", { integrated: -Infinity, truePeak: -Infinity, samplePeak: -Infinity, clipRuns: 0, leadingSilenceMs: 0 })[0]).toMatch(/^silent/);
  });

  it("measures the project's WAV files and finds a pair of one kind too far apart", async () => {
    const root = makeProject({ "project.godot": "config_version=5\n" });
    mkdirSync(join(root, "sfx"));
    const quiet = generate({ preset: "jump", seed: 1, peakDb: -20 });
    writeFileSync(join(root, "sfx/jump_a.wav"), quiet.wav);
    writeFileSync(join(root, "sfx/jump_b.wav"), generate({ preset: "jump", seed: 1 }).wav);
    const lead = new Float32Array(44100 * 0.3);
    lead.set(generate({ preset: "hit", seed: 1 }).samples.slice(0, 44100 * 0.2), 4410);
    writeFileSync(join(root, "sfx/hit.wav"), encodeWav([lead], 44100, 16));
    const m = await measureSounds(root);
    expect(m.sounds.map((s) => s.file)).toEqual(["res://sfx/hit.wav", "res://sfx/jump_a.wav", "res://sfx/jump_b.wav"]);
    expect(m.sounds[0]!.problems.join()).toMatch(/100 ms of silence/);
    expect(m.spread).toEqual([expect.objectContaining({ kind: "jump", files: ["res://sfx/jump_a.wav", "res://sfx/jump_b.wav"] })]);
    expect(formatSound({ op: "measure", measure: m })).toContain("spread: the jump sounds are");
    const only = await measureSounds(root, { files: ["res://sfx/hit.wav"] });
    expect(only.sounds).toHaveLength(1);
  });

  it("generates as a dry run, writes through the journal, and refuses to overwrite", () => {
    const root = makeProject({ "project.godot": "config_version=5\n" });
    const dry = generateSound(root, { preset: "pickup", seed: 4 });
    expect(dry).toMatchObject({ file: "res://audio/sfx/pickup_4.wav", written: false });
    expect(existsSync(join(root, "audio/sfx/pickup_4.wav"))).toBe(false);
    const wet = generateSound(root, { preset: "pickup", seed: 4, write: true });
    expect(wet.written).toBe(true);
    expect(wet.journal).toBeGreaterThan(0);
    expect(readFileSync(join(root, "audio/sfx/pickup_4.wav")).equals(generate({ preset: "pickup", seed: 4 }).wav)).toBe(true);
    expect(() => generateSound(root, { preset: "pickup", seed: 4, write: true })).toThrow(/overwrite/);
    expect(() => generateSound(root, { preset: "pickup", out: "res://../x.wav" })).toThrow(SoundError);
    expect(() => generateSound(root, {})).toThrow(/preset/);
  });

  it("wires a player into a scene and a play() line into its script, dry run first", async () => {
    const dir = copy("feel-platformer");
    generateSound(dir, { preset: "jump", seed: 1, write: true });
    const plan = wireSound(dir, { scene: "res://player.tscn", name: "JumpSound", stream: "res://audio/sfx/jump_1.wav", function: "_physics_process", after: 'is_action_just_pressed("jump")' });
    expect(plan.written).toBe(false);
    expect(plan.script).toMatchObject({ file: "res://player.gd", text: "$JumpSound.play()" });
    expect(readFileSync(join(dir, "player.gd"), "utf8")).not.toContain("$JumpSound");
    const r = await sound(dir, { op: "wire", write: true, wire: { scene: "res://player.tscn", name: "JumpSound", stream: "res://audio/sfx/jump_1.wav", function: "_physics_process", after: 'is_action_just_pressed("jump")' } });
    expect(r.op === "wire" && r.wire.written).toBe(true);
    const code = readFileSync(join(dir, "player.gd"), "utf8").split("\n");
    const at = code.findIndex((l) => l.includes('is_action_just_pressed("jump")'));
    expect(code[at + 1]).toBe("\t\t$JumpSound.play()");
    expect(readFileSync(join(dir, "player.tscn"), "utf8")).toMatch(/\[node name="JumpSound" type="AudioStreamPlayer" parent="\."\]\nstream = ExtResource\("[^"]+"\)/);
    expect(scanSound(dir).events.find((e) => e.event === "jump")?.sound).toBe(true);
    expect(reviewProject(dir).findings.filter((f) => f.severity === "error")).toEqual([]);
  });

  it("refuses to wire a missing stream, function or line", () => {
    const dir = copy("feel-platformer");
    expect(() => wireSound(dir, { scene: "res://player.tscn", name: "S", stream: "res://none.wav" })).toThrow(/does not exist/);
    generateSound(dir, { preset: "jump", seed: 1, write: true });
    const s = "res://audio/sfx/jump_1.wav";
    expect(() => wireSound(dir, { scene: "res://player.tscn", name: "S", stream: s, function: "fly" })).toThrow(WireError);
    expect(() => wireSound(dir, { scene: "res://player.tscn", name: "S", stream: s, function: "_physics_process", after: "nothing like this" })).toThrow(/no line/);
    expect(() => wireSound(dir, { scene: "res://player.tscn", name: "a/b", stream: s })).toThrow(/not a node name/);
  });
});

describe("godot_playtest without Godot", () => {
  it("parses goals", () => {
    expect(parseGoal("reach:Exit")).toMatchObject({ kind: "reach", target: "Exit" });
    expect(parseGoal("collect:coins")).toMatchObject({ kind: "collect", target: "group:coins" });
    expect(parseGoal("signal:Level.completed")).toMatchObject({ kind: "signal", target: "Level.completed" });
    expect(parseGoal("until:Player.position.x > 300")).toMatchObject({ kind: "until" });
    expect(() => parseGoal("win")).toThrow(PlaytestError);
  });

  it("turns a survey into a grid with room above for jumps", () => {
    const { grid, offset } = surveyGrid({ dim: "2d", actor: { path: "Player", class: "CharacterBody2D", cell: [1, 2] }, cells: [[0, 3, "#"], [1, 3, "#"], [2, 3, "#"], [3, 3, "="]], goals: [[{ path: "Goal", pos: [0, 0], cell: [3, 2] }]] });
    expect(offset).toEqual([-1, -6]);
    expect(grid.rows.at(-1)).toBe(".###=.");
    expect(grid.height).toBe(10);
  });

  it("plans a playtest from the files", async () => {
    const r = await playtest(join(FIXTURES, "playtest-maze"), { op: "plan", scene: "res://maze.tscn" });
    expect(r.verdict).toBe("planned");
    expect(formatPlaytest(r)).toContain("PLANNED");
  });
});

describe("the playfeel tool set", () => {
  it("holds the three tools, refuses their writes when read-only and tells agents when to run them", () => {
    expect(TOOLSETS.playfeel).toEqual(["godot_feel", "godot_sound", "godot_playtest"]);
    expect(readOnlyRefusal("godot_feel", { save: "jump" })).toMatch(/read-only/);
    expect(readOnlyRefusal("godot_feel", {})).toBeUndefined();
    expect(readOnlyRefusal("godot_sound", { op: "generate", write: true })).toMatch(/read-only/);
    expect(readOnlyRefusal("godot_sound", { op: "generate" })).toBeUndefined();
    expect(readOnlyRefusal("godot_playtest", { save: "level1" })).toMatch(/read-only/);
    const all = new Set(Object.values(TOOLSETS).flat());
    for (const tier of ["cheap", "premium"] as const) expect(renderInstructions(tier, all)).toMatch(/godot_feel/);
    expect(renderInstructions("premium", new Set(["godot_scan"]))).not.toMatch(/godot_feel|godot_sound|godot_playtest/);
  });
});
