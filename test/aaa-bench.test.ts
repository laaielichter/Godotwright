import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The bench is plain .mjs (no types): load it by URL so TypeScript treats the modules as `any`.
const load = (path: string) => import(new URL(`../bench/${path}`, import.meta.url).href);
const TASKS = new URL("../bench/aaa/tasks/", import.meta.url).pathname;
const tasks = readdirSync(TASKS).filter((t) => existsSync(join(TASKS, t, "probe.gd"))).sort();

describe("AAA tier tasks", () => {
  it("has the six M1 tasks, each complete", () => {
    expect(tasks).toEqual(["aaa_audio", "aaa_feel", "aaa_level", "aaa_look", "aaa_perf", "aaa_softlock"]);
    for (const t of tasks) {
      for (const f of ["task.md", "grade.json", "probe.gd", "solution", "naive"]) expect(existsSync(join(TASKS, t, f)), `${t}/${f}`).toBe(true);
      // reference/ holds the material a task points the agent to (a spec, a design, an image); audio and perf have none.
      // Git does not keep empty folders, so check for files, not the folder.
      const ref = join(TASKS, t, "reference");
      const refFiles = existsSync(ref) ? readdirSync(ref, { recursive: true }).length : 0;
      if (t === "aaa_audio" || t === "aaa_perf") expect(refFiles, `${t}/reference`).toBe(0);
      else expect(refFiles, `${t}/reference`).toBeGreaterThan(0);
      expect(readdirSync(join(TASKS, t, "solution"), { recursive: true }).length, `${t}/solution`).toBeGreaterThan(0);
      expect(readdirSync(join(TASKS, t, "naive"), { recursive: true }).length, `${t}/naive`).toBeGreaterThan(0);
    }
  });

  it("every grade.json is valid: known probes and analyzer, weights add up to 100, gates cap", async () => {
    const { checkGradeSpec } = await load("aaa/score.mjs");
    const analyzers = ["census", "feel", "look", "audio", "perf", "level", "softlock"];
    for (const t of tasks) {
      const spec = checkGradeSpec(JSON.parse(readFileSync(join(TASKS, t, "grade.json"), "utf8")), t);
      expect(analyzers).toContain(spec.analyze);
      expect(spec.gates.some((g: { metric: string }) => g.metric === "probe_finished")).toBe(true);
    }
  });

  it("rejects broken grade specs", async () => {
    const { checkGradeSpec } = await load("aaa/score.mjs");
    const good = { probes: [{ kind: "behavior" }], analyze: "census", metrics: { a: { weight: 100, min: 1 } } };
    expect(() => checkGradeSpec(good)).not.toThrow();
    expect(() => checkGradeSpec({ ...good, metrics: { a: { weight: 90, min: 1 } } })).toThrow(/100/);
    expect(() => checkGradeSpec({ ...good, probes: [{ kind: "video" }] })).toThrow(/probe kind/);
    expect(() => checkGradeSpec({ ...good, metrics: { a: { weight: 100 } } })).toThrow(/min or max/);
    expect(() => checkGradeSpec({ ...good, gates: [{ metric: "a", min: 1, cap: 140 }] })).toThrow(/cap/);
  });
});

describe("AAA score from probe output", () => {
  const spec = {
    probes: [{ kind: "behavior" }],
    analyze: "census",
    metrics: {
      ratio: { weight: 60, max: 1.1, soft: 0.4 },
      enemies: { weight: 30, min: 150 },
      run_errors: { weight: 10, max: 0, soft: 2 },
    },
    gates: [{ metric: "enemies", min: 150, cap: 25, why: "robots were removed" }],
  };

  it("parses BENCH lines and scores them", async () => {
    const { parseProbe, scoreMetrics } = await load("aaa/score.mjs");
    const out = parseProbe(
      [
        "Godot Engine v4.7.2",
        "BENCH_METRIC ratio 1.3",
        "BENCH_METRIC enemies 150",
        "BENCH_INFO note hello world",
        "BENCH_EVENT 12 jump",
        "BENCH_TRAJ a 0 0 0 0 0 1",
        "BENCH_MARK a press 30",
        "BENCH_GRID_BEGIN -2 -6",
        "BENCH_GRID ..",
        "BENCH_GRID ##",
        "BENCH_GRID_END",
        "ERROR: something broke",
        "BENCH_PASS probe finished",
        "BENCH_DONE 1 1",
        "ERROR: 1 resources still in use at exit",
      ].join("\n"),
    );
    expect(out.metrics).toEqual({ ratio: 1.3, enemies: 150 });
    expect(out.info.note).toBe("hello world");
    expect(out.events).toEqual([{ frame: 12, action: "jump" }]);
    expect(out.marks.a.press).toBe(30);
    expect(out.grids[0]).toEqual({ origin: [-2, -6], rows: ["..", "##"] });
    expect(out.done).toBe(true);
    expect(out.errors).toEqual(["something broke"]);
    // ratio is 0.2 over its max with soft 0.4: half its points; one error of soft 2: half of those.
    const r = scoreMetrics({ ...out.metrics, run_errors: out.errors.length }, spec);
    expect(r.parts.ratio.score).toBeCloseTo(0.5);
    expect(r.score).toBeCloseTo(30 + 30 + 5);
    expect(r.pass).toBe(false);
    expect(scoreMetrics({ ratio: 1, enemies: 150, run_errors: 0 }, spec)).toMatchObject({ score: 100, pass: true, broken: [] });
  });

  it("caps the score when a gate breaks and zeroes it when metrics are printed twice", async () => {
    const { parseProbe, scoreMetrics } = await load("aaa/score.mjs");
    const r = scoreMetrics({ ratio: 0.5, enemies: 3, run_errors: 0 }, spec);
    expect(r.score).toBe(25);
    expect(r.broken[0].why).toBe("robots were removed");
    const out = parseProbe("BENCH_METRIC ratio 0.9\nBENCH_METRIC ratio 0.9\nBENCH_METRIC enemies 150\nBENCH_DONE 1 1");
    expect(out.duplicates).toEqual(["ratio"]);
    expect(scoreMetrics({ ...out.metrics, run_errors: 0 }, spec, out.duplicates).score).toBe(0);
  });

  it("treats repeated trajectory samples, marks, grids and BENCH_DONE as printed by the game", async () => {
    const { parseProbe } = await load("aaa/score.mjs");
    const out = parseProbe(
      ["BENCH_TRAJ jump 0 0 0 0 0 1", "BENCH_TRAJ jump 0 0 -48 0 0 1", "BENCH_TRAJ jump 1 0 0 0 0 1", "BENCH_MARK jump press 5", "BENCH_MARK jump press 5", "BENCH_GRID_BEGIN 0 0", "BENCH_GRID_END", "BENCH_GRID_BEGIN 0 0", "BENCH_GRID_END"].join("\n"),
    );
    expect(out.duplicates).toEqual(["BENCH_TRAJ jump 0", "BENCH_MARK jump press", "BENCH_GRID"]);
    expect(parseProbe("BENCH_DONE 1 1\nBENCH_DONE 1 1").duplicates).toEqual(["BENCH_DONE"]);
  });

  it("keeps engine errors up to the last BENCH_DONE, so an early one printed by the game hides nothing", async () => {
    const { parseProbe } = await load("aaa/score.mjs");
    expect(parseProbe("ERROR: a\nBENCH_DONE 1 1\nERROR: at exit").errors).toEqual(["a"]);
    const early = parseProbe("BENCH_DONE 1 1\nSCRIPT ERROR: b\nBENCH_DONE 1 1\nERROR: at exit");
    expect(early.errors).toEqual(["b"]);
    expect(early.duplicates).toEqual(["BENCH_DONE"]);
    expect(parseProbe("ERROR: c\nERROR: d").errors).toEqual(["c", "d"]);
  });

  it("checks validation numbers against the acceptance limits", async () => {
    const { checkAaaValidation } = await load("aaa/score.mjs");
    expect(checkAaaValidation({ base: 27, naive: 70, solution: 96, repeat: 95 }).ok).toBe(true);
    const bad = checkAaaValidation({ base: 45, naive: 85, solution: 88, repeat: 80 });
    expect(bad.ok).toBe(false);
    expect(bad.why).toHaveLength(4);
  });

  it("summarizes AAA grades by score", async () => {
    const { parseRows, summarize, table } = await load("summarize.mjs");
    const grades = parseRows("BENCH_ROW m-with|aaa_feel|1|1|1||||x|86\nBENCH_ROW m-without|aaa_feel|0|0|1||||y|41");
    expect(grades[0].score).toBe(86);
    const rows = summarize(grades, new Map());
    expect(rows.map((r: { score: number }) => r.score).sort()).toEqual([41, 86]);
    const text = table(rows);
    expect(text).toContain("Mean score");
    expect(text).toContain("86 (1/1)");
    expect(text).toContain("41 (0/1)");
  });
});

describe("Courier, the generated game", () => {
  it("generates the same files every time", async () => {
    const { files, generate, hashFiles, hashTree } = await load("aaa/make-project.mjs");
    const a = hashFiles();
    expect(hashFiles()).toBe(a);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    const all = Object.keys(files());
    expect(all).toContain("project.godot");
    expect(all.filter((f) => f.endsWith(".gd")).length).toBeGreaterThan(30);
    const one = generate(mkdtempSync(join(tmpdir(), "courier-a-")));
    const two = generate(mkdtempSync(join(tmpdir(), "courier-b-")));
    try {
      expect(hashTree(one)).toBe(hashTree(two));
    } finally {
      rmSync(one, { recursive: true, force: true });
      rmSync(two, { recursive: true, force: true });
    }
  });

  it("the generated solution and naive files in the tasks are up to date (node bench/aaa/write-variants.mjs)", async () => {
    const { variantFiles } = await load("aaa/courier/variants.mjs");
    for (const [path, text] of Object.entries(variantFiles() as Record<string, string>)) {
      expect(readFileSync(join(TASKS, path), "utf8"), path).toBe(text);
    }
  });

  it("level 3's solution reaches every marker with the courier's jump, the naive one does not", async () => {
    const { level3Solution } = await load("aaa/courier/variants.mjs");
    const { analyzeLevel, parseAscii, reachFromArc } = await import("../src/playtest/graph.js");
    // The courier's measured jump in Godot: 73 px high, 0.78 s in the air at 140 px/s.
    const reach = reachFromArc(73, 140, 0.783);
    // In the layout X is a solid tile too (the game's dump writes both as #).
    const grid = (text: string) => parseAscii(text.replace(/X/g, "#"));
    const solution = analyzeLevel(grid(level3Solution()), reach);
    expect(solution.goalReachable).toBe(true);
    expect(solution.markers.every((m) => m.reachable)).toBe(true);
    const naive = analyzeLevel(grid(level3Solution({ wideGap: true, highSecret: true })), reach);
    expect(naive.goalReachable).toBe(false);
    expect(naive.markers.find((m) => m.kind === "secret")!.reachable).toBe(false);
  });
});
