import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename } from "node:path";
import { outlineScript, type FunctionInfo, type ScriptOutline } from "../godot/gdscript.js";
import { PlayError } from "../play/play.js";
import { fromResPath, listProjectFiles, realResPath, toResPath } from "../project/files.js";

/**
 * Breakpoints as an agent writes them, turned into the lines Godot stops at:
 * "player.gd:42", "player.gd:take_damage", "Player.take_damage", each with an optional `if <condition>` and
 * `log <expressions>`. Reads only the scripts, so a mistake is known before Godot starts.
 */
export interface Breakpoint {
  /** As it was written. */
  spec: string;
  file: string;
  line: number;
  /** The code on that line. */
  code: string;
  func: string;
  condition?: string;
  /** Write these down on every hit and go on, instead of reporting the stop. */
  log?: string[];
  /** Why the line is another than the one asked for. */
  note?: string;
}

/** The scripts of a project, read once. */
export class Scripts {
  private readonly files: string[];
  private readonly read = new Map<string, { lines: string[]; outline: ScriptOutline }>();

  constructor(private readonly root: string) {
    this.files = listProjectFiles(root).filter((f) => /\.(?:gd|cs)$/.test(f));
  }

  get hasCSharp(): boolean {
    return this.files.some((f) => f.endsWith(".cs"));
  }

  /** Only project scripts, never generated glue or arbitrary paths from the debug symbols. */
  csharpFile(path: string): string | undefined {
    if (!path.endsWith(".cs")) return undefined;
    for (const root of [this.root, realpathSync(this.root)]) {
      const file = toResPath(root, path);
      if (this.files.includes(file) && realResPath(this.root, file)) return file;
    }
    return undefined;
  }

  get gd(): string[] {
    return this.files.filter((f) => f.endsWith(".gd"));
  }

  get(file: string): { lines: string[]; outline: ScriptOutline } | undefined {
    const known = this.read.get(file);
    if (known) return known;
    const path = fromResPath(this.root, file);
    if (!file.endsWith(".gd") || !existsSync(path)) return undefined;
    const source = readFileSync(path, "utf8").replace(/^\ufeff/, "");
    const script = { lines: source.split(/\r\n?|\n/), outline: outlineScript(source) };
    this.read.set(file, script);
    return script;
  }

  /** "player.gd", "actors/player.gd" or "res://actors/player.gd" as the one script it names. */
  find(name: string): string {
    const plain = name.replace(/^res:\/\//, "").replace(/^\.?[\\/]+/, "").replaceAll("\\", "/");
    const found = this.files.filter((f) => f === `res://${plain}`);
    if (!found.length && !name.startsWith("res://")) found.push(...this.files.filter((f) => f.endsWith(`/${plain}`)));
    if (found.length > 1) throw new PlayError(`${name} is ${found.length} scripts: ${found.slice(0, 5).join(", ")}. Give the res:// path`);
    if (!found.length) {
      const near = this.files.filter((f) => basename(f).toLowerCase() === basename(plain).toLowerCase())[0];
      throw new PlayError(`${name} is not a script of this project${near ? `; there is ${near}` : ""}`);
    }
    if (found[0]!.endsWith(".cs")) throw new PlayError(`${found[0]} is C#: only uncaught exceptions stop there. Set breakpoints in GDScript`);
    return found[0]!;
  }

  functions(file: string): { owner?: string; fn: FunctionInfo }[] {
    const outline = this.get(file)?.outline;
    if (!outline) return [];
    const inner = (classes: ScriptOutline["innerClasses"], prefix: string): { owner?: string; fn: FunctionInfo }[] =>
      classes.flatMap((c) => [...c.functions.map((fn) => ({ owner: `${prefix}${c.name}`, fn })), ...inner(c.innerClasses, `${prefix}${c.name}.`)]);
    return [...outline.functions.map((fn) => ({ fn })), ...inner(outline.innerClasses, "")];
  }

  functionAt(file: string, line: number): FunctionInfo | undefined {
    return this.functions(file).find(({ fn }) => fn.line <= line && line <= fn.endLine)?.fn;
  }

  /** The property whose get or set holds this line. */
  accessorAt(file: string, line: number): FunctionInfo | undefined {
    const lines = this.get(file)?.outline.logicalLines ?? [];
    const at = lines.findLastIndex((l) => l.line <= line);
    if (at < 0 || lines[at]!.indent === 0) return undefined;
    const from = lines.slice(0, at).findLastIndex((l) => l.indent === 0);
    const name = /^(?:@\w+(?:\([^)]*\))?\s+)*(?:static\s+)?var\s+(\w+)/.exec(lines[from]?.code ?? "")?.[1];
    if (!name) return undefined;
    const next = lines.findIndex((l, i) => i > from && l.indent === 0);
    const last = lines[(next < 0 ? lines.length : next) - 1]!;
    return { name: `${name} (get/set)`, params: [], static: false, annotations: [], line: lines[from]!.line, endLine: last.endLine, indent: 0 };
  }

  code(file: string, line: number): string {
    if (file.endsWith(".cs") && this.files.includes(file) && realResPath(this.root, file)) {
      return readFileSync(fromResPath(this.root, file), "utf8").split(/\r\n?|\n/)[line - 1]?.trim() ?? "";
    }
    return this.get(file)?.lines[line - 1]?.trim() ?? "";
  }
}

/** Splits "<place> if <condition> log <expressions>"; the words count only outside quotes and brackets. */
export function splitSpec(spec: string): { place: string; condition?: string; log?: string[] } {
  const words = [...topLevelWords(spec)];
  const log = words.find((w) => w.word === "log");
  const cond = words.find((w) => w.word === "if" && (!log || w.at < log.at));
  const place = spec.slice(0, cond?.at ?? log?.at ?? spec.length).trim();
  const condition = cond ? spec.slice(cond.at + 2, log?.at ?? spec.length).trim() : undefined;
  const list = log ? splitList(spec.slice(log.at + 3)) : undefined;
  if (!place) throw new PlayError(`cannot read the breakpoint "${spec}": start with a place, e.g. "player.gd:42" or "Player.take_damage"`);
  if (condition === "") throw new PlayError(`cannot read the breakpoint "${spec}": there is no condition after "if"`);
  if (list && !list.length) throw new PlayError(`cannot read the breakpoint "${spec}": there is nothing to write down after "log"`);
  return { place, ...(condition ? { condition } : {}), ...(list ? { log: list } : {}) };
}

function* scan(text: string): Generator<{ at: number; char: string }> {
  let depth = 0;
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (quote) {
      if (char === "\\") i++;
      else if (char === quote) quote = "";
      continue;
    }
    if (char === '"' || char === "'") quote = char;
    else if ("([{".includes(char)) depth++;
    else if (")]}".includes(char)) depth--;
    else if (depth === 0) yield { at: i, char };
  }
}

function* topLevelWords(text: string): Generator<{ word: string; at: number }> {
  const plain = new Set([...scan(text)].map((c) => c.at));
  for (const m of text.matchAll(/(?<=\s)(?:if|log)(?=\s|$)/g)) if (plain.has(m.index)) yield { word: m[0], at: m.index };
}

/** "hp, velocity.x, max(a, b)" as three expressions. */
export function splitList(text: string): string[] {
  const out: string[] = [];
  let from = 0;
  for (const { at, char } of scan(text)) {
    if (char !== ",") continue;
    out.push(text.slice(from, at));
    from = at + 1;
  }
  out.push(text.slice(from));
  return out.map((s) => s.trim()).filter(Boolean);
}

export function resolveBreakpoint(scripts: Scripts, spec: string): Breakpoint {
  const { place, condition, log } = splitSpec(spec);
  const rest = { ...(condition ? { condition } : {}), ...(log ? { log } : {}) };
  const byLine = /^(.+\.(?:gd|cs)):(\d+)$/.exec(place);
  if (byLine) {
    const file = scripts.find(byLine[1]!);
    return { spec, ...atLine(scripts, file, Number(byLine[2])), ...rest };
  }
  const inFile = /^(.+\.(?:gd|cs)):([\w.]+?)(?:\(\))?$/.exec(place);
  const name = /^((?:\w+\.)*)(\w+)(?:\(\))?$/.exec(place);
  if (!inFile && !name) throw new PlayError(`cannot read the place "${place}": write "player.gd:42", "player.gd:take_damage" or "Player.take_damage"`);
  let hits: { file: string; fn: FunctionInfo }[];
  if (inFile) {
    const file = scripts.find(inFile[1]!);
    const wanted = inFile[2]!;
    const named = scripts.functions(file).filter(({ owner, fn }) => fn.name === wanted || (owner && `${owner}.${fn.name}` === wanted));
    // The script's own function goes before one of an inner class with the same name.
    const own = named.filter(({ owner }) => !owner);
    hits = (own.length ? own : named).map(({ fn }) => ({ file, fn }));
    if (!hits.length) throw new PlayError(`${file} has no function ${wanted}; it has ${scripts.functions(file).map(({ fn }) => fn.name).slice(0, 20).join(", ") || "none"}`);
  } else {
    const owner = name![1]!.replace(/\.$/, "");
    const wanted = name![2]!;
    hits = scripts.gd.flatMap((file) => {
      const cls = scripts.get(file)?.outline.className;
      const stem = basename(file, ".gd");
      return scripts
        .functions(file)
        .filter(({ owner: inner, fn }) => {
          if (fn.name !== wanted) return false;
          if (!owner) return true;
          return inner ? inner === owner || `${cls ?? stem}.${inner}` === owner : cls === owner || stem === owner || stem.replaceAll("_", "").toLowerCase() === owner.toLowerCase();
        })
        .map(({ fn }) => ({ file, fn }));
    });
    if (!hits.length) throw new PlayError(`no script has a function ${place}; write "player.gd:42" for a line`);
  }
  if (hits.length > 1) throw new PlayError(`${place} is ${hits.length} functions: ${hits.slice(0, 6).map((h) => `${h.file}:${h.fn.line}`).join(", ")}. Name one with its file, e.g. "${hits[0]!.file.replace("res://", "")}:${hits[0]!.fn.name}"`);
  const { file, fn } = hits[0]!;
  const { note: _note, ...at } = atLine(scripts, file, fn.line);
  return { spec, ...at, ...rest };
}

/** The first line at or after `line` that Godot can stop at: a statement inside a function. */
function atLine(scripts: Scripts, file: string, line: number): Pick<Breakpoint, "file" | "line" | "code" | "func" | "note"> {
  const script = scripts.get(file)!;
  if (line < 1 || line > script.lines.length) throw new PlayError(`${file} has ${script.lines.length} lines, there is no line ${line}`);
  const fn = scripts.functionAt(file, line) ?? scripts.accessorAt(file, line);
  if (!fn) {
    const near = scripts.functions(file).map(({ fn: f }) => f).sort((a, b) => Math.abs(a.line - line) - Math.abs(b.line - line))[0];
    throw new PlayError(`${file}:${line} is not inside a function, so the game never stops there${near ? `; the nearest function is ${near.name} on line ${near.line}` : ""}`);
  }
  const statements = script.outline.logicalLines.filter((l) => l.line >= fn.line && l.line <= fn.endLine);
  const first = statements[0];
  // The declaration itself is no statement, unless the body is on the same line.
  const oneLine = first !== undefined && first.line === fn.line && /\)\s*(?:->\s*[^:]+)?:\s*\S/.test(first.code);
  const inside = statements.filter((l) => (l.line > (first?.endLine ?? fn.line) || (oneLine && l === first)) && !/^(?:else\s*:|@|(?:get|set\s*\([^)]*\))\s*:)/.test(l.code.trim()));
  // A line in the middle of a long statement belongs to that statement.
  const target = inside.find((l) => l.line <= line && line <= l.endLine) ?? inside.find((l) => l.line >= line);
  if (!target) throw new PlayError(`${file}:${line} has no statement after it in ${fn.name}(), so the game never stops there`);
  const code = scripts.code(file, target.line);
  return { file, line: target.line, code, func: fn.name, ...(target.line !== line ? { note: `line ${line} has no statement of its own` } : {}) };
}
