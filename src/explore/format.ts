import type { ExploreReport, Failure, Finding, ReplayResult, SavedRepro } from "./explore.js";

const where = (f: Pick<Failure, "file" | "line">): string => (f.file ? `${f.file}${f.line ? `:${f.line}` : ""}: ` : "");

function findingLines(f: Finding, index: number): string[] {
  const out = [`${index}. ${f.kind} ${where(f)}${f.message}`];
  const callers = (f.stack ?? []).filter((s, i) => i > 0 || s.file !== f.file || s.line !== f.line);
  for (const s of callers.slice(0, 4)) out.push(`   called from ${s.file}:${s.line} ${s.function}()`);
  out.push(`   seed${f.seeds.length === 1 ? "" : "s"} ${f.seeds.slice(0, 12).join(", ")}${f.seeds.length > 12 ? `, +${f.seeds.length - 12}` : ""}${f.frame !== undefined ? `; first on frame ${f.frame} of seed ${f.repro.seed}` : ""}${f.scene ? ` in ${f.scene}` : ""}`);
  const r = f.repro;
  const replay = `   replay: godot_explore op replay, input ${JSON.stringify(r.input)}, frames ${r.frames}, seed ${r.seed}`;
  if (!r.played) out.push(`   not played again (shrink is off, or the run budget was used up); the monkey's ${r.steps} step${r.steps === 1 ? "" : "s"} up to there: ${r.input || "(no input)"}`, replay);
  else if (!r.reproduced) out.push(`   playing the recorded steps again did not fail the same way, so the game does not repeat (time, threads, randomize()): explore seed ${r.seed} again to see it`);
  else {
    const what = r.minimal ? "smallest input that does it" : f.kind === "hang" ? "input that does it (a hang is not shrunk: every try costs a whole timeout)" : "input that does it (the run budget ended before it was smallest)";
    out.push(`   ${what} (${r.steps} step${r.steps === 1 ? "" : "s"}, the monkey took ${r.stepsBefore}): ${r.input || "(no input at all: it fails by itself)"}`, replay);
  }
  if (f.saved) out.push(`   kept as ${f.saved}`);
  return out;
}

/** The exploration as text: what was tried, each different failure with the smallest input that does it, what to do next. */
export function formatExplore(r: ExploreReport): string {
  const total = r.findings.length + r.moreFindings;
  const out = [`explore ${r.scene}: ${r.seeds.length} seed${r.seeds.length === 1 ? "" : "s"} (${r.seeds[0] ?? "-"}${r.seeds.length > 1 ? `-${r.seeds.at(-1)}` : ""}) x ${r.frames} frames, ${r.godotRuns} Godot runs, ${r.seconds} s: ${total ? `${total} problem${total === 1 ? "" : "s"}` : "no problem found"}`];
  const pressed = Object.entries(r.coverage.presses);
  const never = pressed.filter(([, n]) => n === 0).map(([name]) => name);
  out.push(`pressed: ${pressed.filter(([, n]) => n > 0).map(([name, n]) => `${name} x${n}`).join(", ") || "nothing"}${never.length ? `; never drawn: ${never.join(", ")}` : ""}`);
  if (r.coverage.buttons.length) out.push(`clicked: ${r.coverage.buttons.slice(0, 12).join(", ")}${r.coverage.buttons.length > 12 ? `, +${r.coverage.buttons.length - 12} more` : ""}`);
  out.push(`scenes reached: ${r.coverage.scenes.join(", ")}`);
  if (r.avoided.length) out.push(`left alone after it quit the game: ${r.avoided.join(", ")}`);
  const quit = r.runs.filter((x) => x.quitFrame !== undefined);
  if (quit.length) out.push(`the game quit by itself in ${quit.length} run${quit.length === 1 ? "" : "s"} (seed ${quit.map((x) => `${x.seed} on frame ${x.quitFrame}`).join(", ")})`);
  for (const u of r.plan.unmapped.slice(0, 10)) out.push(`problem: ${u.file}:${u.line} reads the action "${u.action}", which is not in the Input Map: that code never runs`);
  for (const n of r.plan.notes) out.push(`note: ${n}`);
  for (const w of r.warnings.slice(0, 10)) out.push(`warning: ${w}`);
  r.findings.forEach((f, i) => out.push("", ...findingLines(f, i + 1)));
  if (r.moreFindings) out.push("", `+${r.moreFindings} more different failure${r.moreFindings === 1 ? "" : "s"} not shrunk (max_findings)`);
  out.push("");
  if (total)
    out.push(
      `Next: fix the first one, then play its input again (op replay) until it runs clean${r.findings.some((f) => f.saved) ? "; the kept repros stay as tests (op replay with no input runs them all)" : "; pass save to keep each repro in the project as a test"}.`,
    );
  else if (!pressed.some(([, n]) => n > 0) && !r.coverage.buttons.length) out.push("Nothing was pressed or clicked, so this proves little: pass actions to name what to press.");
  else out.push("No error, crash, hang or broken claim in these runs. That is no proof there is none: more seeds or frames reach more, and `always` claims catch what is wrong without an error.");
  return `${out.join("\n")}\n`;
}

/** Replayed repros: one line each when clean, the failures when not. */
export function formatReplay(results: ReplayResult[]): string {
  const failed = results.filter((r) => !r.ok).length;
  const out = [`explore replay: ${results.length - failed} of ${results.length} clean${failed ? `, ${failed} STILL FAIL` : ""}`];
  for (const r of results) {
    out.push(`${r.ok ? "clean" : "FAILS"} ${r.name}: ${r.scene}, ${r.frames} frames, seed ${r.seed}, input ${r.input || "(none)"}`);
    for (const f of r.failures.slice(0, 8)) {
      out.push(`  ${f.kind} ${where(f)}${f.message}${f.frame !== undefined ? ` (frame ${f.frame})` : ""}`);
      const callers = (f.stack ?? []).filter((s, i) => i > 0 || s.file !== f.file || s.line !== f.line);
      for (const s of callers.slice(0, 4)) out.push(`    called from ${s.file}:${s.line} ${s.function}()`);
    }
    if (r.failures.length > 8) out.push(`  +${r.failures.length - 8} more`);
    if (r.ok && r.found?.message) out.push(`  was: ${r.found.kind} ${where(r.found)}${r.found.message}`);
    if (r.quitFrame !== undefined) out.push(`  the game quit by itself on frame ${r.quitFrame}`);
  }
  return `${out.join("\n")}\n`;
}

/** The kept repros, one line each, then the files that were passed over. */
export function formatRepros(repros: SavedRepro[], skipped: string[] = []): string {
  const out = repros.length
    ? repros.map((r) => `${r.name}: ${r.found.kind} ${where(r.found)}${r.found.message}; ${r.scene}, ${r.frames} frames, seed ${r.seed}, input ${r.input || "(none)"}`)
    : ["no repros kept in .godotwright/explore (godot_explore with save keeps them)"];
  for (const s of skipped.slice(0, 20)) out.push(`skipped ${s}`);
  if (skipped.length > 20) out.push(`skipped +${skipped.length - 20} more`);
  return `${out.join("\n")}\n`;
}
