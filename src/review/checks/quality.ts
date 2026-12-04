import type { LogicalLine } from "../../godot/gdscript.js";
import { ignoreComments } from "../control.js";
import { finding, type Finding } from "../rules.js";
import type { ClassModel, ProjectModel } from "../model.js";
import { bodyOf } from "./performance.js";

export interface TypingStats {
  typed: number;
  total: number;
}

const LONG_FUNCTION = 60;
const LONG_FILE = 600;
const DEEP_NESTING = 5;

// GDScript names are Unicode: `größe` is snake_case and `Ünïcode` PascalCase. Letters without case (CJK) fit every style.
const SNAKE = /^_{0,2}[\p{Ll}\p{Lo}\p{Lm}][\p{Ll}\p{Lo}\p{Lm}\p{M}\p{Nd}_]*$/u;
const PASCAL = /^[\p{Lu}\p{Lt}\p{Lo}][\p{L}\p{M}\p{Nd}]*$/u;
const CONSTANT = /^_?[\p{Lu}\p{Lt}\p{Lo}][\p{Lu}\p{Lt}\p{Lo}\p{M}\p{Nd}_]*$/u;

/**
 * Static typing coverage and code-quality rules for one script.
 * Declarations count as typed when they have a type or use `:=`.
 */
export function checkScriptQuality(pm: ProjectModel, path: string): { findings: Finding[]; typing: TypingStats } {
  const script = pm.data.scripts.get(path);
  const source = pm.data.sources.get(path) ?? "";
  const out: Finding[] = [];
  const typing: TypingStats = { typed: 0, total: 0 };
  if (!script) return { findings: out, typing };

  const untyped: { line: number; what: string }[] = [];
  const count = (ok: boolean, line: number, what: string) => {
    typing.total++;
    if (ok) typing.typed++;
    else untyped.push({ line, what });
  };

  for (const model of pm.modelsOf(path)) {
    const o = model.outline;
    for (const v of o.variables) count(Boolean(v.type) || v.inferred, v.line, `var ${v.name}`);
    for (const fn of o.functions) {
      for (const p of [...fn.params, ...(fn.rest ? [fn.rest] : [])]) count(Boolean(p.type) || p.inferred, fn.line, `parameter ${p.name} of ${fn.name}()`);
      count(Boolean(fn.returnType) || fn.name === "_init", fn.line, `return type of ${fn.name}()`);
      const body = bodyOf(script.logicalLines, fn);
      body.forEach((ll, i) => {
        const local = /^var\s+([A-Za-z_]\w*)\s*(:\s*[^=]+?)?\s*(:?=)?/.exec(ll.code);
        // `var x when ...:` under a `match` is a pattern that binds x, and a binding cannot have a type.
        if (!local || matchPattern(body, i)) return;
        count(Boolean(local[2]?.replace(":", "").trim()) || local[3] === ":=", ll.line, `var ${local[1]}`);
      });

      if (body.length > LONG_FUNCTION) {
        out.push(finding("quality/long-function", path, fn.line, `${fn.name}() has ${body.length} statements; aim for under ${LONG_FUNCTION}.`));
      }
      const base = fn.indent;
      const unit = indentUnit(body.map((l) => l.indent - base));
      const deepest = body.reduce((max, l) => Math.max(max, Math.round((l.indent - base) / unit)), 0);
      if (deepest > DEEP_NESTING) {
        const line = body.find((l) => Math.round((l.indent - base) / unit) === deepest)!.line;
        out.push(finding("quality/deep-nesting", path, line, `${fn.name}() nests ${deepest} levels deep.`));
      }
      if (!SNAKE.test(fn.name)) out.push(finding("quality/naming", path, fn.line, `Function "${fn.name}" should be snake_case.`));
    }
    for (const s of o.signals) if (!SNAKE.test(s.name)) out.push(finding("quality/naming", path, s.line, `Signal "${s.name}" should be snake_case.`));
    for (const c of o.constants) {
      if (!CONSTANT.test(c.name) && !PASCAL.test(c.name)) out.push(finding("quality/naming", path, c.line, `Constant "${c.name}" should be CONSTANT_CASE.`));
    }
    for (const v of o.variables) if (!SNAKE.test(v.name)) out.push(finding("quality/naming", path, v.line, `Variable "${v.name}" should be snake_case.`));
    if (o.className && !PASCAL.test(o.className)) out.push(finding("quality/naming", path, 1, `class_name "${o.className}" should be PascalCase.`));
  }

  // One finding for the whole script, at its first untyped declaration. A godotwright-ignore comment covers only the
  // declarations on its statement: those go into a finding of their own, at a line the comment covers, which the
  // review then counts as ignored; the rest are still reported.
  const ignores = ignoreComments(source).filter((c) => c.rules.includes("quality/untyped"));
  const covered = (line: number) => ignores.some((c) => c.from <= line && line <= c.to);
  const kept = untyped.filter((u) => !covered(u.line));
  const ignored = untyped.filter((u) => covered(u.line));
  for (const group of [kept, ignored]) {
    if (!group.length) continue;
    const examples = group.slice(0, 3).map((u) => `${u.what} (line ${u.line})`).join(", ");
    out.push(finding("quality/untyped", path, group[0]!.line, `${group.length} of ${typing.total} declarations have no static type, e.g. ${examples}.`));
  }
  if (script.lineCount > LONG_FILE) {
    out.push(finding("quality/long-file", path, undefined, `${script.lineCount} lines; consider splitting this script.`));
  }

  for (const ll of script.logicalLines) {
    for (const m of ll.text.matchAll(/(^|[^.\w])emit_signal\s*\(\s*&?"(\w+)"/g)) {
      // `name.emit()` only works for a signal this class declares or inherits; for anything else the advice would not compile.
      const model = pm.scopeAt(path, ll.line)?.model;
      if (!model || pm.memberOf({ kind: "script", model, meta: false }, m[2]!)?.kind !== "signal") continue;
      out.push(finding("quality/string-signal", path, ll.line, `emit_signal("${m[2]}") can be ${m[2]}.emit().`));
    }
    // A method given as Callable(self, "name") only needs the connect advice when it is passed to connect().
    if (/\bconnect\s*\(\s*&?"\w+"\s*,/.test(ll.text) || /\bconnect\s*\(\s*Callable\s*\(\s*self\s*,\s*&?"/.test(ll.text)) {
      out.push(finding("quality/string-signal", path, ll.line, "Connect with the signal object and a method reference: my_signal.connect(_on_event)."));
    }
    const up = /(?:get_node(?:_or_null)?\s*\(\s*&?\^?"|\$")((?:\.\.\/){2,}[^"]*)"/.exec(ll.text);
    if (up) out.push(finding("quality/fragile-path", path, ll.line, `Node path "${up[1]}" climbs ${up[1]!.split("../").length - 1} levels up the tree.`));
  }

  // Slow motion that is never undone leaves the whole game slow, also after the node that started it is gone.
  const slowed: number[] = [];
  let restored = false;
  // Variables that keep the value from before the change (`_saved = Engine.time_scale`): putting one back restores it.
  const saved = new Set<string>();
  for (const ll of script.logicalLines) {
    const keep = /^(?:var\s+)?([A-Za-z_]\w*)\s*(?::\s*\w+\s*)?:?=\s*Engine\s*\.\s*time_scale\s*$/.exec(ll.code);
    if (keep) saved.add(keep[1]!);
  }
  for (const ll of script.logicalLines) {
    for (const m of ll.code.matchAll(/\bEngine\s*\.\s*time_scale\s*(=|\+=|-=|\*=|\/=)(?!=)\s*([^;]*)/g)) {
      if (m[1] === "=" && (/^1(\.0*)?\s*$/.test(m[2]!) || saved.has(m[2]!.trim()))) restored = true;
      else slowed.push(ll.line);
    }
    // A tween back to normal speed: tween_property(Engine, "time_scale", 1.0, duration).
    if (/\btween_property\s*\(\s*Engine\s*,/.test(ll.code) && /\btween_property\s*\(\s*Engine\s*,\s*[&^]?["']time_scale["']\s*,\s*1(?:\.0*)?\s*[,)]/.test(ll.text)) restored = true;
  }
  if (slowed.length && !restored) {
    out.push(
      finding(
        "quality/time-scale-not-restored",
        path,
        slowed[0],
        "Engine.time_scale is changed here but never set back to 1.0 in this script, so the whole game stays slow (or fast); restore it when the effect ends and in _exit_tree().",
      ),
    );
  }

  // JSON.parse_string() returns null for text that is not valid JSON (a damaged or half-written file); using the
  // result as a Dictionary or Array without a check then stops the script with an error.
  for (const model of pm.modelsOf(path)) {
    for (const fn of model.outline.functions) {
      const body = bodyOf(script.logicalLines, fn);
      body.forEach((ll, i) => {
        if (!/\bJSON\s*\.\s*parse_string\s*\(/.test(ll.code)) return;
        if (/\bJSON\s*\.\s*parse_string\s*\([^()]*(?:\([^()]*\)[^()]*)*\)\s*(?:\.|\[)/.test(ll.code)) {
          out.push(finding("quality/json-parse-unchecked", path, ll.line, "The result of JSON.parse_string() is used directly, but it is null when the text is not valid JSON; store it, check it with `is Dictionary` (or `is Array`), then use it."));
          return;
        }
        const decl = /^(?:var\s+)?([A-Za-z_]\w*)\s*(?::\s*([A-Za-z_][\w.]*)\s*)?:?=\s*JSON\s*\.\s*parse_string\s*\(/.exec(ll.code);
        if (!decl) return;
        const [, name, type] = decl;
        // A typed Array or Dictionary declared here is api/parse-into-typed; report it once.
        if (type && /^(?:Array|Dictionary)\b/.test(type) && /^var\b/.test(ll.code)) return;
        if (type && type !== "Variant") {
          out.push(finding("quality/json-parse-unchecked", path, ll.line, `JSON.parse_string() returns null when the text is not valid JSON, and null cannot be stored in a ${type}; keep "${name}" as Variant and check it with \`is ${type}\` first.`));
          return;
        }
        const n = name!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const guard = new RegExp(`\\b${n}\\s+is\\b|\\b${n}\\s*[!=]=\\s*null\\b|\\bnull\\s*[!=]=\\s*${n}\\b|\\btypeof\\s*\\(\\s*${n}\\s*\\)|\\b(?:if|elif|while|and|or|not|assert\\s*\\()\\s*(?:not\\s+)?${n}\\b`);
        const use = new RegExp(`\\b${n}\\s*(?:\\.|\\[)|\\bin\\s+${n}\\b`);
        for (const later of body.slice(i + 1)) {
          if (guard.test(later.code)) return;
          if (new RegExp(`^(?:var\\s+)?${n}\\s*(?::[^=]*)?=(?!=)`).test(later.code)) return;
          if (use.test(later.code)) {
            out.push(finding("quality/json-parse-unchecked", path, ll.line, `"${name}" comes from JSON.parse_string() and is used on line ${later.line} without a check; it is null when the text is not valid JSON, so check it with \`is Dictionary\` (or \`is Array\`) first.`));
            return;
          }
        }
      });
    }
  }

  // FileAccess.open_compressed() reads Godot's own compressed format (with its own header), not a plain .gz file:
  // on a file made by gzip it returns null. Flag it when the path in the call is a ".gz" string.
  for (const ll of script.logicalLines) {
    const call = /\bopen_compressed\s*\(([^)]*)\)/.exec(ll.text);
    if (call && /\bopen_compressed\s*\(/.test(ll.code) && /\.gz["']/.test(call[1]!) && !/\bWRITE\b/.test(call[1]!)) {
      out.push(
        finding(
          "api/open-compressed-gzip",
          path,
          ll.line,
          "open_compressed() only reads files Godot wrote with open_compressed(); a plain .gz file opens as null. Use FileAccess.get_file_as_bytes(path).decompress_dynamic(-1, FileAccess.COMPRESSION_GZIP).",
        ),
      );
    }
  }

  // Visibility-range margins without a fade mode are hysteresis: an instance only switches once it is past the
  // threshold by the margin, so at a LOD boundary both levels can stay hidden (a hole in terrain or a crowd).
  let margin = 0;
  let fade = false;
  for (const ll of script.logicalLines) {
    const m = /\bvisibility_range_(?:begin|end)_margin\s*=(?!=)\s*([^\s#]+)/.exec(ll.code);
    if (m && !/^0(\.0*)?$/.test(m[1]!) && !margin) margin = ll.line;
    if (/\bvisibility_range_fade_mode\b/.test(ll.code)) fade = true;
  }
  if (margin && !fade) {
    out.push(
      finding(
        "quality/visibility-margin-hysteresis",
        path,
        margin,
        "Without visibility_range_fade_mode the margin is hysteresis: a level only switches once the camera is past the threshold by the margin, so at a LOD boundary both levels can stay hidden. Set a fade mode, or use margin 0.",
      ),
    );
  }

  for (const { line, text } of commentsOf(source)) {
    const todo = /^#.*\b(TODO|FIXME|HACK|XXX)\b:?\s*(.*)$/.exec(text);
    if (todo) out.push(finding("quality/todo", path, line, `${todo[1]}: ${todo[2]!.trim().slice(0, 80) || "(no text)"}`));
  }

  return { findings: out, typing };
}

/** Signals declared in the project (also in inner classes) but never emitted anywhere. */
export function checkUnusedSignals(pm: ProjectModel): Finding[] {
  const code = [...pm.data.sources.values()].join("\n");
  const out: Finding[] = [];
  // Scripts that emit a signal whose name is a variable (a relay such as `emit_signal(signal_name, ...)`): they may emit
  // any signal of their class, as unknown-group backs off for add_to_group() with a variable.
  const relays = new Set<string>();
  for (const [path, script] of pm.data.scripts) {
    const relay = /(?:^|[^.\w])emit_signal\s*(?:\.\s*(?:call_deferred|call|bind)\s*)?\(\s*(?!&?["')])\S|(?:^|[^.\w])call(?:_deferred)?\s*\(\s*&?["']emit_signal["']\s*,\s*(?!&?["'])\S/;
    // The same for a name built from a literal: `emit_signal("state_" + name)`, `emit_signal("p%d_died" % id)`.
    const computed = /(?:^|[^.\w])emit_signal\s*(?:\.\s*(?:call_deferred|call|bind)\s*)?\(\s*&?"[^"\n]*"\s*[^\s,)]/;
    if (script.logicalLines.some((ll) => relay.test(ll.text) || computed.test(ll.text))) relays.add(path);
  }
  // The classes such a script is or extends: their signals may be emitted by it.
  const relayed = new Set<ClassModel>();
  for (const c of pm.allModels()) if (relays.has(c.path)) for (const m of pm.chain(c)) relayed.add(m);
  for (const model of pm.allModels()) {
    if (model.path.startsWith("res://addons/")) continue;
    if (relayed.has(model)) continue;
    for (const s of model.outline.signals) {
      const name = s.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      // Also deferred or bound: emit_signal.call_deferred("name"), call_deferred("emit_signal", "name"), emit_signal.bind("name").
      const emitted =
        new RegExp(`\\b${name}\\s*\\.\\s*emit\\s*\\(`).test(code) ||
        new RegExp(`emit_signal\\s*(?:\\.\\s*(?:call_deferred|call|bind)\\s*)?\\(\\s*&?"${name}"`).test(code) ||
        new RegExp(`\\bcall(?:_deferred)?\\s*\\(\\s*&?["']emit_signal["']\\s*,\\s*&?["']${name}["']`).test(code) ||
        new RegExp(`\\b${name}\\s*\\.\\s*emit\\b`).test(code);
      if (!emitted) out.push(finding("quality/unused-signal", model.path, s.line, `Signal "${s.name}" is declared but never emitted.`));
    }
  }
  return out;
}

/** Each comment with its 1-based line; a `#` inside a string literal does not start one. */
function commentsOf(source: string): { line: number; text: string }[] {
  const out: { line: number; text: string }[] = [];
  let line = 1;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!;
    if (ch === "\n") {
      line++;
    } else if (ch === '"' || ch === "'") {
      const quote = source.startsWith(ch.repeat(3), i) ? ch.repeat(3) : ch;
      let j = i + quote.length;
      for (; j < source.length && !source.startsWith(quote, j); j++) {
        if (source[j] === "\\") {
          if (source[j + 1] === "\n") line++;
          j++;
        } else if (source[j] === "\n") {
          // A plain string ends at its line when it never closes; a triple-quoted one runs on.
          if (quote.length === 1) break;
          line++;
        }
      }
      const closed = source.startsWith(quote, j);
      i = closed ? j + quote.length - 1 : j - 1;
    } else if (ch === "#") {
      const end = source.indexOf("\n", i);
      const stop = end < 0 ? source.length : end;
      out.push({ line, text: source.slice(i, stop).replace(/\r$/, "") });
      i = stop - 1;
    }
  }
  return out;
}

/** True when body[i] is a pattern of a `match` (its block is the match statement), not a statement. */
function matchPattern(body: LogicalLine[], i: number): boolean {
  const indent = body[i]!.indent;
  for (let k = i - 1; k >= 0; k--) {
    if (body[k]!.indent < indent) return /^match\b/.test(body[k]!.code);
  }
  return false;
}

function indentUnit(widths: number[]): number {
  const positive = widths.filter((w) => w > 0);
  return positive.length ? Math.min(...positive) : 4;
}
