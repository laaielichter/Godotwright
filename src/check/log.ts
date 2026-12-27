/**
 * Parser for Godot's console output. Turns engine and script errors into
 * diagnostics with a project file and line number where possible.
 */

export type Severity = "error" | "warning";

export interface Diagnostic {
  severity: Severity;
  /** `res://` path of the project file, when known. */
  file?: string;
  line?: number;
  message: string;
  /** Which check produced it: "script", "scene", "shader", "import", "run" or "engine". */
  source: string;
  /** The GDScript call chain Godot printed with a runtime error, most recent call first (project frames only). */
  stack?: StackFrame[];
  /** How many times the same error was printed (a runtime error in _process repeats every frame). */
  count?: number;
  /** The review rule that predicts this message, when one does (so the static finding and Godot's agree). */
  rule?: string;
  /** The game reported it itself (push_error() as older releases print it), it did not fail there. */
  reported?: true;
}

/** Godot messages a review rule predicts statically. */
const RULE_OF: [RegExp, string][] = [
  [/^UID duplicate detected between /, "structure/duplicate-uid"],
  [/ext_resource, invalid UID: /, "structure/unknown-uid"],
];

export interface StackFrame {
  function: string;
  file: string;
  line: number;
}

/** Frames shown under an error: the place itself and the callers above it. */
const STACK_SHOWN = 4;

/** Marker lines printed by the checker script around each file it loads. */
export const MARKER = "GODOTWRIGHT";

const HEADS: [RegExp, Severity, string][] = [
  [/^SHADER ERROR:\s*(.*)$/, "error", "shader"],
  [/^SHADER WARNING:\s*(.*)$/, "warning", "shader"],
  [/^SCRIPT ERROR:\s*(.*)$/, "error", "script"],
  [/^USER ERROR:\s*(.*)$/, "error", "script"],
  [/^ERROR:\s*(.*)$/, "error", "engine"],
  [/^SCRIPT WARNING:\s*(.*)$/, "warning", "script"],
  [/^USER WARNING:\s*(.*)$/, "warning", "script"],
  [/^WARNING:\s*(.*)$/, "warning", "engine"],
];

const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;
// The file may be empty: a shader compiled from code reports `at: (null) (:4)`, a line in the code being compiled.
const AT = /^at:\s*(\(null\)|.*?)\s*\((.*):(\d+)\)\s*$/;
/** Godot echoes the shader code around an error: `--Main Shader--`, `--res://lib.gdshaderinc--`, `    3 | code`, `E   4-> code`. */
const SHADER_ECHO = /^--(?:Main Shader|res:\/\/.*)--$|^E?\s*\d+\s*(?:\||->)/;
const FRAME = /^\[\d+\]\s*(.*?)\s*\((.+):(\d+)\)\s*$/;
const RES_LINE = /(res:\/\/[^\s'"()]+?):(\d+)\b/;

/**
 * Messages that start or end with a file and line Godot prints without quotes (resource_format_text.cpp:
 * "%s:%d - Parse Error: %s." and "Parse Error: %s. [Resource file %s:%d]"). A path may hold spaces, so it runs up to
 * what Godot prints after it. The whole match is taken out of the message.
 */
const LINE_FORMS = [/^(res:\/\/.+?):(\d+) - /, / ?\[Resource file (res:\/\/.+?):(\d+)\]/];

/** Messages with a path Godot prints without quotes (resource_loader.cpp, resource_format_text.cpp), each up to what follows it. */
const UNQUOTED_PATHS = [
  /^(res:\/\/.+?):\d+ - /g,
  /\[Resource file (res:\/\/.+?):\d+\]/g,
  /Failed loading resource: (res:\/\/.+?)\.(?=\s|$)/g,
  /(?:Resource file not found|No loader found for resource): (res:\/\/.+?) \(expected type/g,
  /referenced non-existent resource at: (res:\/\/.+?)\.?$/g,
];
/** A path in quotes, as most messages print it: everything up to the closing quote. */
const QUOTED_PATH = /(["'])(res:\/\/[^"'\n]*?)\1/g;
/** Any other res:// path: up to a space, a quote or a bracket, without the punctuation after it. */
const BARE_PATH = /res:\/\/[^\s'"()]+[^\s'"().,:;]/g;

/**
 * The res:// paths a Godot message names, in the order it names them. Godot allows spaces in file and folder names
 * and prints many paths without quotes, so the forms it uses are matched first; a path in no known form ends at the
 * first space.
 */
export function mentionedPaths(message: string): string[] {
  const found: { at: number; path: string }[] = [];
  let text = message;
  const take = (re: RegExp, group: number) => {
    for (const m of text.matchAll(re)) {
      const path = m[group]!;
      found.push({ at: m.index + m[0].indexOf(path), path });
    }
    // Blank out what was taken, at the same length, so the later patterns neither see it again nor shift.
    text = text.replace(re, (whole) => " ".repeat(whole.length));
  };
  for (const re of UNQUOTED_PATHS) take(re, 1);
  take(QUOTED_PATH, 2);
  take(BARE_PATH, 0);
  return found.sort((a, b) => a.at - b.at).map((f) => f.path);
}

/** The file and line at the start or end of a message, and the message without them. */
function lineInMessage(message: string): { file: string; line: number; message: string } | undefined {
  for (const re of LINE_FORMS) {
    const m = re.exec(message);
    if (m) return { file: m[1]!, line: Number(m[2]), message: message.replace(m[0], "").trim() };
  }
  const m = RES_LINE.exec(message);
  return m ? { file: m[1]!, line: Number(m[2]), message: message.replace(`${m[0]} - `, "").replace(m[0], "").trim() } : undefined;
}

interface Pending {
  diag: Diagnostic;
  hasProjectLocation: boolean;
}

/**
 * Parses Godot output into diagnostics. `currentFile` markers from the checker
 * attribute engine errors that do not name a project file. Inside a `GODOTWRIGHT_SHADER <path>` marker a shader
 * error's line is a line of that shader; elsewhere (a scene that holds a Shader) it is kept in the message.
 */
export function parseGodotLog(text: string, source = "engine"): Diagnostic[] {
  const out: Diagnostic[] = [];
  let pending: Pending | undefined;
  let current: string | undefined;
  let currentShader = false;
  // "Shader compilation failed." follows every SHADER ERROR (or its include's) and says nothing more.
  let afterShaderError = false;
  const flush = () => {
    if (pending) {
      if (!pending.diag.file && current) pending.diag.file = current;
      const followUp = afterShaderError && pending.diag.message === "Shader compilation failed.";
      if (!followUp) out.push(pending.diag);
      afterShaderError = pending.diag.source === "shader" && pending.diag.severity === "error";
    }
    pending = undefined;
  };

  for (const rawLine of text.replace(ANSI, "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "") continue;

    if (line.startsWith(`${MARKER}_BEGIN `) || line.startsWith(`${MARKER}_SHADER `)) {
      flush();
      currentShader = line.startsWith(`${MARKER}_SHADER `);
      current = line.slice(line.indexOf(" ") + 1).trim();
      continue;
    }
    if (line.startsWith(`${MARKER}_END`)) {
      flush();
      current = undefined;
      currentShader = false;
      continue;
    }
    if (line.startsWith(MARKER)) continue;
    if (SHADER_ECHO.test(line)) {
      flush();
      continue;
    }

    const head = HEADS.find(([re]) => re.test(line));
    if (head) {
      flush();
      const message = head[0].exec(line)![1]!.trim();
      const diag: Diagnostic = { severity: head[1], message, source: head[2] === "script" || head[2] === "shader" ? head[2] : source };
      if (line.startsWith("USER ERROR:")) diag.reported = true;
      const inMessage = lineInMessage(message);
      if (inMessage) {
        diag.file = inMessage.file;
        diag.line = inMessage.line;
        diag.message = inMessage.message || message;
      } else {
        // Inside a checker block the file being loaded is the one to fix.
        const path = mentionedPaths(message)[0];
        if (path && !current) diag.file = path;
      }
      const rule = RULE_OF.find(([re]) => re.test(message))?.[1];
      if (rule) diag.rule = rule;
      pending = { diag, hasProjectLocation: inMessage !== undefined };
      continue;
    }

    if (!pending) continue;
    const frame = FRAME.exec(line);
    if (frame) {
      const file = frame[2]!;
      // Frames in res://.godot/ belong to Godotwright's own runners, not the project.
      if (file.startsWith("res://") && !file.startsWith("res://.godot/")) {
        (pending.diag.stack ??= []).push({ function: frame[1]!, file, line: Number(frame[3]) });
      }
    }
    const location = AT.exec(line) ?? frame;
    if (location && location[2] === "" && pending.diag.source === "shader") {
      if (!pending.hasProjectLocation) {
        if (currentShader) pending.diag.line = Number(location[3]);
        else pending.diag.message += ` (shader line ${location[3]})`;
        pending.hasProjectLocation = true;
      }
      continue;
    }
    if (location) {
      const file = location[2]!;
      // Frames in res://.godot/ belong to Godotwright's own checker, not the project.
      if (file.startsWith("res://") && !file.startsWith("res://.godot/") && !pending.hasProjectLocation) {
        pending.diag.file = file;
        pending.diag.line = Number(location[3]);
        pending.hasProjectLocation = true;
      }
      continue;
    }
    if (/^GDScript backtrace/i.test(line)) continue;
    // A shader error's message can go on over a second line (SCREEN_TEXTURE: "To continue with minimal code changes ...").
    if (pending.diag.source === "shader" && !pending.hasProjectLocation && !pending.diag.stack) {
      pending.diag.message += ` ${line}`;
      continue;
    }
    // Any other line ends the current entry.
    flush();
  }
  flush();
  return dedupe(out);
}

/** One entry per error: a repeat (the same error from the same call chain) is counted, not listed again. */
function dedupe(diags: Diagnostic[]): Diagnostic[] {
  const seen = new Map<string, Diagnostic>();
  const out: Diagnostic[] = [];
  for (const d of diags) {
    const chain = (d.stack ?? []).map((f) => `${f.file}:${f.line}`).join(">");
    const key = `${d.severity}|${d.file ?? ""}|${d.line ?? ""}|${d.message}|${chain}`;
    const first = seen.get(key);
    if (first) {
      first.count = (first.count ?? 1) + 1;
      continue;
    }
    seen.set(key, d);
    out.push(d);
  }
  return out;
}

export function formatDiagnostic(d: Diagnostic): string {
  const where = d.file ? `${d.file}${d.line ? `:${d.line}` : ""}: ` : "";
  const lines = [`${where}${d.severity}: ${d.message}${d.count && d.count > 1 ? ` (x${d.count})` : ""}${d.rule ? ` [${d.rule}]` : ""}`];
  // The call chain says how the code got there: the frames after the place of the error, the callers.
  const callers = (d.stack ?? []).filter((f, i) => i > 0 || f.file !== d.file || f.line !== d.line);
  for (const f of callers.slice(0, STACK_SHOWN)) lines.push(`    called from ${f.file}:${f.line} ${f.function}()`);
  if (callers.length > STACK_SHOWN) lines.push(`    ... ${callers.length - STACK_SHOWN} more frames`);
  return lines.join("\n");
}
