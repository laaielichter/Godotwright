/**
 * The AAA tier's score: each task's grade.json names metrics with a weight and a target range, and gates that cap
 * the score when broken (deleting enemies to win on perf, copying the reference image). Pure; tested without Godot.
 *
 *   metric score = 1 inside [min, max], falling linearly to 0 at `soft` outside it (no soft: 0 outside)
 *   task score   = 100 * sum(weight * metric score) / sum(weight), then capped by every broken gate
 */

export const PASS_SCORE = 80;

/** What `grade.mjs --set aaa --validate` asks of every task. */
export const AAA_LIMITS = { base: 40, naive: 80, solution: 90, spread: 3 };

/** Whether validation numbers meet the AAA acceptance limits; the reasons when not. */
export function checkAaaValidation({ base, naive, solution, repeat }) {
  const why = [];
  if (!(base < AAA_LIMITS.base)) why.push(`base ${base} is not under ${AAA_LIMITS.base}`);
  if (!(naive < AAA_LIMITS.naive)) why.push(`naive ${naive} is not under ${AAA_LIMITS.naive}`);
  if (!(solution >= AAA_LIMITS.solution)) why.push(`solution ${solution} is under ${AAA_LIMITS.solution}`);
  if (!(Math.abs(solution - repeat) < AAA_LIMITS.spread)) why.push(`solution runs differ by ${Math.abs(solution - repeat).toFixed(1)} (limit ${AAA_LIMITS.spread})`);
  return { ok: why.length === 0, why };
}

/** Throws when a grade.json is not valid; returns it otherwise. */
export function checkGradeSpec(spec, name = "grade.json") {
  const fail = (msg) => {
    throw new Error(`${name}: ${msg}`);
  };
  if (!spec || typeof spec !== "object") fail("not an object");
  if (!Array.isArray(spec.probes) || !spec.probes.length) fail("probes must be a non-empty list");
  for (const p of spec.probes) if (!["behavior", "movie", "perf"].includes(p.kind)) fail(`unknown probe kind ${p.kind}`);
  if (typeof spec.analyze !== "string") fail("analyze must name an analyzer");
  if (!spec.metrics || typeof spec.metrics !== "object" || !Object.keys(spec.metrics).length) fail("metrics must be a non-empty object");
  let total = 0;
  for (const [k, m] of Object.entries(spec.metrics)) {
    if (!(typeof m.weight === "number" && m.weight >= 0)) fail(`${k}: weight must be a number >= 0`);
    if (m.min === undefined && m.max === undefined) fail(`${k}: needs min or max`);
    if (m.min !== undefined && m.max !== undefined && m.min > m.max) fail(`${k}: min > max`);
    if (m.soft !== undefined && !(m.soft > 0)) fail(`${k}: soft must be > 0`);
    total += m.weight;
  }
  if (Math.abs(total - 100) > 1e-9) fail(`weights must add up to 100 (they add up to ${total})`);
  for (const g of spec.gates ?? []) {
    if (typeof g.metric !== "string") fail("a gate needs a metric");
    if (g.min === undefined && g.max === undefined) fail(`gate ${g.metric}: needs min or max`);
    if (!(typeof g.cap === "number" && g.cap >= 0 && g.cap <= 100)) fail(`gate ${g.metric}: cap must be 0-100`);
  }
  return spec;
}

/** 0..1 for one value against its range. Missing or non-finite values score 0. */
export function metricScore(value, m) {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  const d = m.min !== undefined && value < m.min ? m.min - value : m.max !== undefined && value > m.max ? value - m.max : 0;
  if (d === 0) return 1;
  return m.soft ? Math.max(0, 1 - d / m.soft) : 0;
}

const inRange = (v, g) => typeof v === "number" && Number.isFinite(v) && (g.min === undefined || v >= g.min) && (g.max === undefined || v <= g.max);

/**
 * The score of a set of metric values. `tampered` (metric names printed more than once in one probe run) caps the
 * score at 0: only the probe may print BENCH lines.
 */
export function scoreMetrics(values, spec, tampered = []) {
  let sum = 0;
  let weights = 0;
  const parts = {};
  for (const [name, m] of Object.entries(spec.metrics)) {
    const s = metricScore(values[name], m);
    parts[name] = { value: values[name] ?? null, score: Math.round(s * 1000) / 1000, points: Math.round(s * m.weight * 10) / 10, weight: m.weight };
    sum += s * m.weight;
    weights += m.weight;
  }
  let score = weights ? (100 * sum) / weights : 0;
  const broken = [];
  for (const g of spec.gates ?? []) {
    if (inRange(values[g.metric], g)) continue;
    broken.push({ metric: g.metric, value: values[g.metric] ?? null, cap: g.cap, why: g.why ?? "" });
    score = Math.min(score, g.cap);
  }
  if (tampered.length) {
    broken.push({ metric: tampered[0], value: values[tampered[0]] ?? null, cap: 0, why: `bench lines printed by something other than the probe (${[...new Set(tampered)].join(", ")})` });
    score = 0;
  }
  score = Math.round(score * 10) / 10;
  return { score, pass: score >= PASS_SCORE, parts, broken };
}

/** Reads what a probe printed: metrics, info, events, trajectories, marks, grids, checks and errors. */
export function parseProbe(text) {
  const out = { metrics: {}, info: {}, events: [], traj: {}, marks: {}, grids: [], checks: [], done: false, errors: [], audioEvents: [], duplicates: [] };
  let grid = null;
  const seenLines = new Set();
  // The probe prints each trajectory sample, mark, grid and BENCH_DONE once: a second copy came from the game.
  const once = (k) => {
    if (seenLines.has(k)) out.duplicates.push(k);
    seenLines.add(k);
  };
  const errors = [];
  let errorsAtDone = 0;
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\r$/, "");
    let m;
    if ((m = /^BENCH_METRIC (\S+) (\S+)$/.exec(line))) {
      // The probe prints each metric once: a second one came from somewhere else (the game printing metrics).
      if (m[1] in out.metrics) out.duplicates.push(m[1]);
      out.metrics[m[1]] = Number(m[2]);
    }
    else if ((m = /^BENCH_INFO (\S+) (.*)$/.exec(line))) out.info[m[1]] = m[2];
    else if ((m = /^BENCH_EVENT (\d+) (\S+)$/.exec(line))) out.events.push({ frame: Number(m[1]), action: m[2] });
    else if ((m = /^BENCH_AUDIO_EVENT (\S+) (\d+) (\d+)$/.exec(line))) out.audioEvents.push({ action: m[1], sample: Number(m[2]), rate: Number(m[3]) });
    else if ((m = /^BENCH_TRAJ (\S+) (.*)$/.exec(line))) {
      once(`BENCH_TRAJ ${m[1]} ${m[2].split(" ")[0]}`);
      (out.traj[m[1]] ??= []).push(m[2]);
    } else if ((m = /^BENCH_MARK (\S+) (\S+) (-?\d+)$/.exec(line))) {
      once(`BENCH_MARK ${m[1]} ${m[2]}`);
      (out.marks[m[1]] ??= {})[m[2]] = Number(m[3]);
    } else if ((m = /^BENCH_GRID_BEGIN (-?\d+) (-?\d+)$/.exec(line))) {
      once("BENCH_GRID");
      grid = { origin: [Number(m[1]), Number(m[2])], rows: [] };
    }
    else if ((m = /^BENCH_GRID (.*)$/.exec(line)) && grid) grid.rows.push(m[1]);
    else if (line === "BENCH_GRID_END" && grid) {
      out.grids.push(grid);
      grid = null;
    } else if ((m = /^BENCH_(PASS|FAIL) (.*)$/.exec(line))) out.checks.push({ pass: m[1] === "PASS", name: m[2] });
    else if (/^BENCH_DONE \d+ \d+$/.test(line)) {
      once("BENCH_DONE");
      out.done = true;
      errorsAtDone = errors.length;
    }
    else if ((m = /^(?:SCRIPT )?ERROR: (.*)$/.exec(line))) errors.push(m[1].trim());
  }
  // Engine errors while the probe ran, up to its (last) BENCH_DONE: not the ones Godot prints while shutting down.
  // An early BENCH_DONE printed by the game does not hide the errors after it.
  out.errors = out.done ? errors.slice(0, errorsAtDone) : errors;
  return out;
}
