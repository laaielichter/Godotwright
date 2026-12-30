import { IDENT, splitAnnotations, splitStatements, statementSpans, type FunctionInfo, type LogicalLine } from "../../godot/gdscript.js";
import { uncollapsed } from "../long-lines.js";
import { finding, type Finding } from "../rules.js";
import type { ClassModel, ProjectModel } from "../model.js";
import { bodyOf } from "./performance.js";
import { opensMultilineLambda, withoutInlineLambdaBodies } from "./pitfalls.js";

/**
 * More runtime pitfalls from real projects (data/lessons.json names the lesson behind each): things Godot accepts when
 * it loads the script, and that fail, do nothing or cost a lot only while the game runs.
 */

const TICK_CALLBACKS = new Set(["_physics_process", "_process"]);
/** Statements that start with a keyword are not expression statements. */
const KEYWORD_START = /^(?:if|elif|else|for|while|match|return|var|const|func|static|signal|class|class_name|extends|enum|await|pass|break|continue|assert|@)/;
const DEBUG_ONLY_MONITORS = ["OBJECT_ORPHAN_NODE_COUNT", "MEMORY_STATIC", "MEMORY_STATIC_MAX"];
/** The start of a lambda, also a named one: `func(`, `func name(`. */
const LAMBDA = /\bfunc\b(?:\s+[A-Za-z_]\w*)?\s*\(/;
const FUNCTION_HEADER = new RegExp(String.raw`^(?:static\s+)?func\s+${IDENT}\s*\(`, "u");
const ACCESSOR_HEADER = new RegExp(String.raw`^(?:get(?:\s*\(\s*\))?|set\s*\(\s*${IDENT}\s*\))$`, "u");
const TYPED_FOR = new RegExp(String.raw`^for\s+${IDENT}\s*:`, "u");
const MATCH_HEADER = /^match(?!\p{XID_Continue}).+:$/u;
const POSTFIX_STEP = new RegExp(String.raw`^(${IDENT}(?:\s*\.\s*${IDENT})*)\s*(\+\+|--)$`, "u");
const ELSE_IF = /^else\s+if(?!\p{XID_Continue})/u;
const TERNARY_KEYWORD = /(?<!\p{XID_Continue})(?:if|else)(?!\p{XID_Continue})/u;
const MAX_TERNARY_SOURCE_LENGTH = 200;
const ASSIGNED_KEY = new RegExp(String.raw`^(${IDENT})\s*=(?!=)`, "u");

/** Only a whole literal before `:` or a name before `=` is known. A name before `:` is an expression. */
function dictionaryKey(line: LogicalLine, start: number): string | undefined {
  const rest = line.code.slice(start);
  const name = ASSIGNED_KEY.exec(rest);
  if (name) return JSON.stringify(name[1]);
  // The outline blanks string contents, so even escaped quotes and commas in the key are safe to skip.
  const quoted = /^&?("""|'''|"|') *\1(?=\s*:)/.exec(rest);
  if (quoted) {
    const width = quoted[1]!.length;
    const from = start + (rest.startsWith("&") ? 1 : 0) + width;
    return JSON.stringify(line.text.slice(from, start + quoted[0].length - width));
  }
  return /^(?:-?\d+(?:\.\d+)?|true|false|null)(?=\s*:)/.exec(rest)?.[0];
}

function checkDictionaryKeys(line: LogicalLine, path: string, out: Finding[]): void {
  if (!line.code.includes("{") || /^enum\b/.test(line.code)) return;
  // Each dictionary owns its keys. Commas in calls and arrays do not start entries in the surrounding dictionary.
  const stack: (Map<string, number> | undefined)[] = [];
  let nextLineStart = 0;
  for (const match of line.code.matchAll(/[()[\]{},]\s*/g)) {
    const ch = match[0][0];
    if (ch === "{") stack.push(new Map());
    else if (ch === "(" || ch === "[") stack.push(undefined);
    else if (ch !== ",") {
      stack.pop();
      continue;
    }
    const keys = stack.at(-1);
    if (!keys) continue;
    const start = match.index + match[0].length;
    const key = dictionaryKey(line, start);
    if (key === undefined) continue;
    const starts = line.lineStarts;
    while ((starts?.[nextLineStart]?.offset ?? Infinity) <= start) nextLineStart++;
    const here = starts?.[nextLineStart - 1]?.line ?? line.line;
    const first = keys.get(key);
    if (first === undefined) keys.set(key, here);
    else out.push(finding("api/duplicate-dictionary-key", path, here, `Key ${key} was already used in this dictionary on line ${first}.`));
  }
}

/** Index of the `=` in the first assignment token in bracket-masked code, or -1. */
function assignmentAt(top: string): number {
  // Consume complete operators, so `<<=` and `>>=` are not mistaken for comparisons.
  for (const op of top.matchAll(/[=!<>]=|((?:<<|>>|\*\*|[-+*/%&|^:])?=)/g)) {
    if (op[1]) return op.index + op[0].length - 1;
  }
  return -1;
}

function ternarySuggestion(code: string, text: string, question: number): string {
  const generic = "a if condition else b";
  if (text.length > MAX_TERNARY_SOURCE_LENGTH || code.indexOf("?", question + 1) >= 0) return generic;
  const top = topLevel(code);
  const assignment = assignmentAt(top);
  if (assignment > question) return generic;
  // A whole expression, optionally after an assignment or return. Leave nested and ambiguous cases generic.
  const start = assignment >= 0 ? assignment + 1 : (/^return(?!\p{XID_Continue})\s*/u.exec(code)?.[0].length ?? 0);
  const expression = top.slice(start);
  if (top[question] !== "?" || !/^[^?:,;]+\?[^?:,;]+:[^?:,;]+$/.test(expression)) return generic;
  // Reordering an unparenthesized GDScript conditional can change how its branches group.
  if (TERNARY_KEYWORD.test(expression)) return generic;
  const colon = start + expression.indexOf(":");
  const condition = text.slice(start, question).trim();
  const yes = text.slice(question + 1, colon).trim();
  const no = text.slice(colon + 1).trim();
  return condition && yes && no ? `${yes} if ${condition} else ${no}` : generic;
}

function checkOtherLanguageSyntax(lines: LogicalLine[], path: string): Finding[] {
  const out: Finding[] = [];
  const reported = new Set<number>();
  let nextLineStart = 0;
  const report = (logical: LogicalLine, offset: number, message: string) => {
    // Candidates arrive in source order, so each physical line boundary is visited once.
    const starts = logical.lineStarts;
    while ((starts?.[nextLineStart]?.offset ?? Infinity) <= offset) nextLineStart++;
    const line = starts?.[nextLineStart - 1]?.line ?? logical.line;
    if (reported.has(line)) return;
    reported.add(line);
    out.push(finding("api/other-language-syntax", path, line, message));
  };

  const parents: LogicalLine[] = [];
  let previous: LogicalLine | undefined;
  // Compaction can hide a question mark inside an array or erase the contents of a ternary operand.
  for (const { line, start, end } of statementSpans(lines.map(uncollapsed))) {
    const first = line !== previous;
    if (first) {
      nextLineStart = 0;
      if (previous && previous.indent < line.indent) parents.push(previous);
      while ((parents.at(-1)?.indent ?? -1) >= line.indent) parents.pop();
      previous = line;
    }
    const code = line.code.slice(start, end);
    const elseIf = ELSE_IF.exec(code);
    if (elseIf) {
      const tail = line.text.slice(start + elseIf[0].length, end).trimStart();
      const replacement = !tail || tail.startsWith(":") ? "elif condition:" : `elif ${tail}`;
      report(line, start, `GDScript has no "else if". Write: ${replacement}`);
    }
    const firstQuestion = code.indexOf("?");
    if (firstQuestion >= 0) {
      const replacement = ternarySuggestion(code, line.text.slice(start, end), firstQuestion);
      for (let question = firstQuestion; question >= 0; question = code.indexOf("?", question + 1)) {
        report(line, start + question, `GDScript has no "a ? b : c". Write: ${replacement}`);
      }
    }
    // A postfix step ends the statement and comes after any finding in its header.
    if (!code.endsWith("++") && !code.endsWith("--")) continue;
    // Only a direct child of a match header can start with a pattern and an optional guard.
    const parent = parents.at(-1)?.code ?? "";
    let matchArm = first && MATCH_HEADER.test(parent.startsWith("@") ? splitAnnotations(parent).rest : parent);
    let body = code;
    while (body.includes(":")) {
      const rest = afterHeader(body, { matchArm });
      if (rest === body) break;
      body = rest;
      matchArm = false;
    }
    const postfix = POSTFIX_STEP.exec(body);
    if (postfix) {
      const targetStart = end - body.length;
      const target = line.text.slice(targetStart, targetStart + postfix[1]!.length);
      const op = postfix[2]!;
      report(line, end - op.length, `GDScript has no ${op} operator. Write: ${target} ${op[0]}= 1`);
    }
  }
  return out;
}

/**
 * Functions of a class (and the classes it extends) whose own body awaits, anywhere in it: Godot treats them as
 * coroutines. An `await` inside a lambda makes the lambda a coroutine, not the function around it.
 */
function coroutines(pm: ProjectModel, model: ClassModel): Set<string> {
  const out = new Set<string>();
  const seen = new Set<string>();
  for (const m of pm.chain(model)) {
    const lines = pm.data.scripts.get(m.path)?.logicalLines ?? [];
    for (const fn of m.outline.functions) {
      if (seen.has(fn.name)) continue;
      seen.add(fn.name);
      if (awaits(bodyOf(lines, fn))) out.add(fn.name);
    }
  }
  return out;
}

/** True when a body awaits outside its lambdas: the lines of a lambda over several lines and inline lambda bodies are left out. */
function awaits(body: LogicalLine[]): boolean {
  const lambdaIndents: number[] = [];
  for (const l of body) {
    while (lambdaIndents.length > 0 && l.indent <= lambdaIndents[lambdaIndents.length - 1]!) lambdaIndents.pop();
    const inLambda = lambdaIndents.length > 0;
    if (opensMultilineLambda(l.code)) lambdaIndents.push(l.indent);
    if (inLambda) continue;
    if (/(?:^|[^\w.])await\b/.test(withoutInlineLambdaBodies(l.code))) return true;
  }
  return false;
}

function functionsOf(pm: ProjectModel, path: string): FunctionInfo[] {
  return pm.modelsOf(path).flatMap((m) => m.outline.functions);
}

export function checkScriptRuntime(pm: ProjectModel, path: string): Finding[] {
  const script = pm.data.scripts.get(path);
  const source = pm.data.sources.get(path) ?? "";
  if (!script) return [];
  const lines = script.logicalLines;
  const out = checkOtherLanguageSyntax(lines, path);
  for (const line of lines) checkDictionaryKeys(uncollapsed(line), path, out);
  const functions = functionsOf(pm, path);

  // A coroutine whose result is used without await: Godot stops with an error when it loads the script.
  // A call without a receiver runs a function of the class it is written in, so each class is checked on its own.
  for (const model of pm.modelsOf(path)) {
    const co = coroutines(pm, model);
    if (!co.size) continue;
    const names = [...co].join("|");
    const call = new RegExp(`(?<![\\w.]|\\.\\s)(?:self\\s*\\.\\s*)?\\b(${names})\\s*\\(`, "g");
    for (const fn of model.outline.functions) {
      for (const st of splitStatements(bodyOf(lines, fn))) {
        if (!st.code.includes("(")) continue;
        for (const m of st.code.matchAll(call)) {
          const before = st.code.slice(0, m.index);
          if (/\bawait\s*(?:self\s*\.\s*)?$/.test(before)) continue;
          // A call that is the whole statement (also after `if x:`, after `;` or in a one-line lambda) may drop its result.
          if (/^\s*$/.test(before) || /[:;]\s*$/.test(before)) continue;
          if (/\bfunc\b(?:\s+[A-Za-z_]\w*)?\s*\([^)]*\)\s*(?:->\s*\w+\s*)?:\s*$/.test(before)) continue;
          // A lambda over several lines is joined into one line here, so where its statements start is unknown.
          if (st.endLine > st.line && LAMBDA.test(before)) continue;
          out.push(
            finding(
              "api/coroutine-without-await",
              path,
              st.line,
              `${m[1]}() awaits, so it is a coroutine; its result is used here without await. Godot stops with "Function "${m[1]}()" is a coroutine, so it must be called with "await"". Write \`await ${m[1]}(...)\` (and the caller becomes a coroutine too).`,
            ),
          );
        }
      }
    }
  }

  for (const fn of functions) {
    const body = splitStatements(bodyOf(lines, fn));

    // Timer.new() started before it is in the tree: start() fails and the timer never fires.
    const timers = new Map<string, number>();
    const added = new Set<string>();
    for (const st of body) {
      const made = /^(?:var\s+)?([A-Za-z_]\w*)\s*(?::\s*Timer\s*)?:?=\s*Timer\s*\.\s*new\s*\(\s*\)/.exec(st.code);
      if (made) {
        timers.set(made[1]!, st.line);
        added.delete(made[1]!);
        continue;
      }
      for (const m of st.code.matchAll(/\badd_child\s*\(\s*([A-Za-z_]\w*)/g)) added.add(m[1]!);
      for (const m of st.code.matchAll(/(?<![\w.])([A-Za-z_]\w*)\s*\.\s*start\s*\(/g)) {
        if (timers.has(m[1]!) && !added.has(m[1]!)) {
          out.push(
            finding(
              "api/timer-start-outside-tree",
              path,
              st.line,
              `${m[1]}.start() runs before ${m[1]} is added to the tree, so it fails ("Unable to start the timer because it's not inside the scene tree") and the timer never fires. Call add_child(${m[1]}) first, or set autostart = true before adding it.`,
            ),
          );
          timers.delete(m[1]!);
        }
      }
    }

    // MultiMesh format changed after instance_count: the change is ignored.
    const counted = new Map<string, number>();
    for (const st of body) {
      // A MultiMesh made anew (often once per loop pass) starts with instance_count 0.
      const fresh = /^(?:var\s+)?([A-Za-z_][\w.]*)\s*(?::\s*\w+\s*)?:?=(?!=)\s*MultiMesh\s*\.\s*new\s*\(/.exec(st.code.trim());
      if (fresh) {
        counted.delete(fresh[1]!);
        continue;
      }
      const count = /(?<![\w.])([A-Za-z_][\w.]*)\s*\.\s*(?:instance_count\s*=(?!=)\s*(.+)|set_instance_count\s*\((.+)\))\s*$/.exec(st.code);
      if (count) {
        const value = (count[2] ?? count[3] ?? "").trim();
        if (/^0+$/.test(value)) counted.delete(count[1]!);
        else counted.set(count[1]!, st.line);
        continue;
      }
      const format = /(?<![\w.])([A-Za-z_][\w.]*)\s*\.\s*(?:(use_custom_data|use_colors|transform_format)\s*=(?!=)|set_(use_custom_data|use_colors|transform_format)\s*\()/.exec(st.code);
      if (format && counted.has(format[1]!)) {
        const prop = format[2] ?? format[3]!;
        out.push(
          finding(
            "api/multimesh-format-after-count",
            path,
            st.line,
            `${format[1]}.${prop} is set after instance_count (line ${counted.get(format[1]!)}); a MultiMesh only takes a new format while instance_count is 0, so this does nothing and the instances get no ${prop === "transform_format" ? "new format" : prop === "use_colors" ? "colours" : "custom data"}. Set it before instance_count.`,
          ),
        );
      }
    }

    if (TICK_CALLBACKS.has(fn.name)) {
      // `int(t * k) % n == 0` is true for a whole window of frames, not once per period.
      for (const st of body) {
        // Only as the condition that triggers work; `int(t * 6) % 2 == 0` as a value is a blink, true half the time on purpose.
        if (!/^(?:if|elif|while)\b/.test(st.code.trim())) continue;
        const m = /\bint\s*\(([^()]*(?:\([^()]*\)[^()]*)*)\)\s*%\s*([\w.]+)\s*==\s*0\b/.exec(st.code);
        if (!m || m[2] === "2" || !/[*/]/.test(m[1]!) || /frame/i.test(m[1]!)) continue;
        if (!/\b(?:time|elapsed|clock|age|t|_t|seconds?|secs|now|timer)\b|get_ticks_(?:msec|usec)|get_unix_time/i.test(m[1]!)) continue;
        out.push(
          finding(
            "quality/time-modulo-window",
            path,
            st.line,
            `int(${m[1]!.trim()}) % ... == 0 is true for every frame while the value stays the same, so the work below runs many frames in a row, not once per period. Keep the next due time instead: \`if now >= next_at: next_at += period\`.`,
          ),
        );
      }
    }

    checkUnplacedInstances(pm, path, body, out);
    checkCellCount(path, body, out);

    // A ternary on its own: the value is thrown away, and with void calls Godot does not load the script.
    for (const st of body) {
      if (!/\sif\s/.test(st.code) || !/\selse\s/.test(st.code)) continue;
      const code = afterHeader(st.code.trim());
      if (!code || KEYWORD_START.test(code) || /:\s*$/.test(code)) continue;
      const top = topLevel(code);
      if (assignmentAt(top) >= 0 || !/\S\s+if\s+\S.*\s+else\s+\S/.test(top) || LAMBDA.test(code)) continue;
      out.push(
        finding(
          "quality/standalone-ternary",
          path,
          st.line,
          "This line is only a ternary (`a if c else b`): its value is thrown away, and when both sides are calls to void functions Godot does not load the script. Write an if/else statement.",
        ),
      );
    }
  }

  // world_3d of the viewport a node is in: null when that viewport uses its parent's world.
  for (const st of splitStatements(lines)) {
    // Only 3D: every viewport has a World2D of its own, but world_3d is null on one that uses its parent's world.
    const m = /(?:^|\.\s*)(world_3d)\s*=(?!=)\s*(.*\bget_viewport\s*\(\s*\))\s*\.\s*(world_3d)\s*$/.exec(st.code.trim());
    if (!m) continue;
    out.push(
      finding(
        "api/viewport-world-borrowed",
        path,
        st.line,
        `${m[2]!.trim()}.${m[3]} is only set when that viewport has a world of its own; a viewport that shows its parent's world returns null here, and this one renders an empty world. Use ${m[2]!.trim()}.find_world_3d() instead.`,
      ),
    );
  }

  // find_children() for a type this script makes and adds: nodes added with add_child() have no owner and are skipped.
  if (/\badd_child\s*\(/.test(source)) {
    const made = new Set([...source.matchAll(/\b([A-Z]\w*)\s*\.\s*new\s*\(/g)].map((m) => m[1]!));
    const call = lines.find((l) => {
      for (const m of l.code.matchAll(/\bfind_children\s*\(/g)) {
        const open = l.code.indexOf("(", m.index);
        const args = splitArgs(l.text.slice(open + 1, closing(l.code, open)));
        const type = /^&?"(\w+)"$/.exec(args[1] ?? "")?.[1];
        if (args.length < 4 && type && made.has(type)) return true;
      }
      return false;
    });
    if (call) {
      out.push(
        finding(
          "quality/find-children-unowned",
          path,
          call.line,
          "find_children() only looks at nodes with an owner unless `owned` is false, and the nodes of this type that this script makes and adds with add_child() have none: they are skipped without a word. Pass owned = false (the last argument), or keep references to the nodes you make.",
        ),
      );
    }
  }

  // WorkerThreadPool tasks that nobody waits for.
  const task = lines.find((l) => /\bWorkerThreadPool\s*\.\s*add_(?:group_)?task\s*\(/.test(l.code));
  if (task && !/\bwait_for_(?:group_)?task_completion\s*\(/.test(source)) {
    out.push(
      finding(
        "quality/worker-task-not-waited",
        path,
        task.line,
        "WorkerThreadPool tasks must each be waited for (wait_for_task_completion() or wait_for_group_task_completion()); this script never waits, so a task can still run after its node is freed, and its resources are not cleaned up. Keep the id and wait for it, at the latest in _exit_tree().",
      ),
    );
  }

  // A SubViewport switched to UPDATE_ALWAYS and never switched back renders every frame, seen or not.
  // Test runners, capture tools and editor scripts render on purpose.
  const top = pm.modelsOf(path).find((m) => !m.owner);
  const tooling = script.tool || /\/(?:tests?|qa)\//.test(path) || (top !== undefined && ["SceneTree", "EditorScript"].includes(pm.nativeOf(top)));
  const always = tooling ? undefined : lines.find((l) => /\brender_target_update_mode\s*=(?!=)\s*(?:SubViewport\s*\.\s*)?(?:UPDATE_ALWAYS|4)\s*$/.test(l.code));
  if (always && !/\bUPDATE_(?:DISABLED|ONCE|WHEN_VISIBLE|WHEN_PARENT_VISIBLE)\b|render_target_update_mode\s*=(?!=)\s*[0-3]\b/.test(source)) {
    out.push(
      finding(
        "performance/subviewport-always",
        path,
        always.line,
        "This SubViewport is set to UPDATE_ALWAYS and never switched back, so it renders a whole extra view every frame, also when nothing on screen shows it. Switch it to UPDATE_DISABLED when its screen is hidden or out of view, or use UPDATE_WHEN_VISIBLE.",
      ),
    );
  }

  // Monitors that read 0 in a release export.
  for (const ll of lines) {
    const m = new RegExp(`\\bget_monitor\\s*\\(\\s*Performance\\s*\\.\\s*(${DEBUG_ONLY_MONITORS.join("|")})\\b`).exec(ll.code);
    if (!m || /\bis_debug_build\s*\(/.test(source)) continue;
    out.push(
      finding(
        "api/debug-only-monitor",
        path,
        ll.line,
        `Performance.${m[1]} is only counted in debug builds and reads 0 in a release export, so a log from players looks healthy when it is not. Guard it with OS.is_debug_build(), or report it as unknown there.`,
      ),
    );
    break;
  }
  return out;
}

/**
 * A MultiMesh made and shown in one function that gives the instances colours or custom data, but no transforms. Up to
 * Godot 4.7 the RenderingDevice renderers create its buffer without clearing it (`storage_buffer_create(size)` in
 * mesh_storage.cpp; 4.8 passes zeros), so the instances are drawn wherever the old video memory puts them.
 */
function checkUnplacedInstances(pm: ProjectModel, path: string, body: LogicalLine[], out: Finding[]): void {
  const version = /^(\d+)\.(\d+)/.exec(pm.data.map.project.godotVersion ?? "");
  if (version && (Number(version[1]) > 4 || (version[1] === "4" && Number(version[2]) >= 8))) return;
  for (const st of body) {
    const name = /^(?:var\s+)?([A-Za-z_]\w*)\s*(?::\s*\w+\s*)?:?=(?!=)\s*MultiMesh\s*\.\s*new\s*\(/.exec(st.code.trim())?.[1];
    if (!name) continue;
    const all = body.map((l) => l.code).join("\n");
    const has = (pattern: string) => new RegExp(`(?<![\\w.])${name}\\s*\\.\\s*${pattern}`).test(all);
    const counted = body.find((l) => new RegExp(`(?<![\\w.])${name}\\s*\\.\\s*instance_count\\s*=(?!=)(?!\\s*0+\\s*$)`).test(l.code));
    if (!counted || !has("set_instance_(?:custom_data|color)\\s*\\(")) continue;
    if (has("(?:set_instance_transform(?:_2d)?\\s*\\(|(?:buffer|transform_array|transform_2d_array|visible_instance_count)\\s*=)")) continue;
    // Handed to a function or returned: placed there, as far as this check knows.
    if (new RegExp(`\\breturn\\b[^\\n]*(?<![\\w.])${name}\\b|(?<!append|push_back)\\(\\s*(?:[^()\\n]*,\\s*)?${name}\\s*[,)]`).test(all)) continue;
    out.push(
      finding(
        "api/multimesh-unplaced-instances",
        path,
        counted.line,
        `${name} gets an instance_count and colours or custom data here, but no transforms. Before Godot 4.8 the Forward+ and Mobile renderers do not clear a new MultiMesh buffer, so until every transform is set the instances are drawn at random places and sizes. Set the transforms here, assign a zero-filled buffer, or keep visible_instance_count at 0 until they are set.`,
      ),
    );
  }
}

/**
 * `if (x1 - x0 + 1) * (z1 - z0 + 1) > LIMIT` before a loop over the cells, with bounds that come from floats. floori()
 * and int() give the smallest int64 for a huge, infinite or NaN value; the subtraction then wraps around to a negative
 * number, the limit lets it through and the loop runs 2^63 times.
 */
function checkCellCount(path: string, body: LogicalLine[], out: Finding[]): void {
  const side = "\\(\\s*([A-Za-z_]\\w*)\\s*-\\s*([A-Za-z_]\\w*)\\s*(?:\\+\\s*1\\s*)?\\)";
  const product = new RegExp(`${side}\\s*\\*\\s*${side}`);
  for (let i = 0; i < body.length; i++) {
    const m = product.exec(body[i]!.code);
    if (!m) continue;
    const before = body.slice(0, i);
    const rest = body.slice(i + 1);
    const after = body[i]!.code.slice(m.index + m[0].length);
    const kept = /^var\s+([A-Za-z_]\w*)/.exec(body[i]!.code)?.[1];
    if (!/^\s*[<>]/.test(after) && !(kept && rest.some((l) => new RegExp(`^(?:if|elif|while)\\b.*\\b${kept}\\s*[<>]`).test(l.code)))) continue;
    const bounds = m.slice(1, 5) as string[];
    const converted = bounds.filter((b) => before.some((l) => new RegExp(`(?:^|\\bvar\\s+)${b}\\s*(?::\\s*int\\s*)?:?=(?!=)\\s*(?:floori|ceili|roundi|int)\\s*\\(`).test(l.code)));
    if (converted.length === 0) continue;
    const loop = rest.find((l) => /^for\b.*\brange\s*\(/.test(l.code) && converted.some((b) => new RegExp(`\\b${b}\\b`).test(l.code)));
    if (!loop) continue;
    // Checked or limited on the way: is_finite(), a clamp, a comparison with absf(), or an early return on a check.
    if (before.some((l) => /\bis_(?:finite|nan|inf)\s*\(|\b(?:clamp[fi]?|min[fi]?|max[fi]?|absf?|wrap[fi]?|posmod|fposmod)\s*\(|^if\s+(?:not\b|!)\s*[\w.]+\s*\(/.test(l.code))) continue;
    out.push(
      finding(
        "quality/cell-count-overflow",
        path,
        body[i]!.line,
        `This limit on the number of cells does not stop a huge or invalid box: floori() and int() turn a value outside the int64 range, INF and NAN into the smallest int64, "${m[1]} - ${m[2]}" wraps around to a negative number that is under the limit, and the loop on line ${loop.line} runs until the game is killed. Check the floats first (is_finite() and a maximum size), or clamp them to the grid.`,
      ),
    );
    break;
  }
}

/**
 * The statement after a header on the same line: the body of a match branch (`"key": body`), of `if x: body` or of
 * `else: body`. With indentation context, recognize match arms at their actual nesting level and accept function
 * and property accessor headers. Without that context, only recognize simple match patterns.
 * A line without a header comes back as it is.
 */
function afterHeader(code: string, inline?: { matchArm: boolean }): string {
  const statement = inline && code.startsWith("@") ? splitAnnotations(code).rest : code;
  const top = topLevel(statement);
  const start = TYPED_FOR.exec(top)?.[0].length ?? 0;
  for (let i = start; i < top.length; i++) {
    if (top[i] !== ":" || top[i + 1] === "=") continue;
    const head = statement.slice(0, i).trim();
    const block = /^(?:if|elif|else|for|while|match)(?!\p{XID_Continue})/u.test(head);
    const pattern = inline?.matchArm ?? /^(?:&?"[^"]*"|'[^']*'|-?[\d.]+|[A-Za-z_][\w.]*|_)(?:\s*,\s*(?:&?"[^"]*"|'[^']*'|-?[\d.]+|[A-Za-z_][\w.]*))*$/.test(head);
    if (block || pattern || (inline && (FUNCTION_HEADER.test(head) || ACCESSOR_HEADER.test(head)))) {
      return statement.slice(i + 1).trim();
    }
    return code;
  }
  return code;
}

/** The text outside any brackets, with bracketed parts blanked: `print(a if b else c)` has no top-level ternary. */
function topLevel(code: string): string {
  let depth = 0;
  let out = "";
  for (let i = 0; i < code.length; i++) {
    const c = code[i]!;
    if ("([{".includes(c)) depth++;
    out += depth > 0 ? " " : c;
    if (")]}".includes(c)) depth = Math.max(0, depth - 1);
  }
  return out;
}

/** Index of the parenthesis that closes the one at `open`, or the end of the text. */
function closing(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")" && --depth === 0) return i;
  }
  return text.length;
}

/** Top-level arguments of a call's argument text. */
function splitArgs(text: string): string[] {
  if (!text.trim()) return [];
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth--;
    else if (c === "," && depth === 0) {
      out.push(text.slice(start, i));
      start = i + 1;
    }
  }
  out.push(text.slice(start));
  return out.map((a) => a.trim()).filter(Boolean);
}

