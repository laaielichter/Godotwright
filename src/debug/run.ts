import { apiOfProject } from "../api/project-api.js";
import { findGodot } from "../check/godot.js";
import { currentRun, withRun } from "../check/progress.js";
import { isAtLeast, versionOf } from "../check/runner-file.js";
import { playScene, PlayError, type PlayOptions, type PlayReport } from "../play/play.js";
import type { Breakpoint, Scripts } from "./breakpoints.js";
import { CSharpLink, netcoredbg } from "./csharp.js";
import { DebugLink, DebugLinkError, type FrameProfile, type StackEntry, type StackVariable, type StopEvent } from "./link.js";
import { objectIds, valueText, type GodotValue } from "./variant.js";

/** One run of the game under Godot's own debugger, and what can be asked of it while it stands still. */

/** Expressions in a stopped game: RemoteDebugger answers "evaluate" since Godot 4.4. */
const EVALUATE_SINCE = 4;
/** Our own runner script and its helpers: a stop in there is not the game's. */
const OWN = "res://.godot/godotwright/";

export interface Shown {
  name: string;
  value: string;
}

export interface Asked {
  expr: string;
  value?: string;
  /** Why there is no value. */
  error?: string;
}

export interface Caller extends StackEntry {
  locals?: Shown[];
}

export interface DebugStop {
  kind: "breakpoint" | "step" | "error";
  file: string;
  line: number;
  func: string;
  code: string;
  /** The frame of the run, counted as the input timeline counts. */
  frame?: number;
  error?: string;
  /** What on this line is null or freed, at an error. */
  suspects?: Shown[];
  locals: Shown[];
  /** Members of the script and its engine class that this function uses. */
  members: Shown[];
  asked: Asked[];
  callers: Caller[];
}

const IDENT = /(?<![\w.$%"'])[A-Za-z_]\w*/g;

/** The code of a line without its strings and comment, so words in them are no names. */
const bare = (code: string): string => code.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""').replace(/#.*$/, "");

export class DebugRun {
  /** The frame the runner is on. */
  frame: number | undefined;
  report: PlayReport | undefined;
  private failure: unknown;
  private ended = false;
  private failedAsk = false;
  private wake: (() => void) | undefined;
  private readonly stopRun = new AbortController();
  /** Asked to stand still at the game's next line. */
  private pausing = false;
  private pid?: number;
  private csharp?: CSharpLink;
  /** Settles when Godot has ended. */
  readonly done: Promise<void>;

  private constructor(
    readonly root: string,
    readonly link: DebugLink,
    readonly scripts: Scripts,
    readonly canEvaluate: boolean,
    readonly version: string | undefined,
    options: PlayOptions,
    breakpoints: Breakpoint[],
    detached: boolean,
    private readonly adapter?: string,
  ) {
    link.on("frame", (n: number) => (this.frame = n));
    link.on("stop", () => this.wake?.());
    // A game that outlives the call that started it is not ended by that call's cancel, and reports it no progress.
    const outer = detached ? undefined : currentRun();
    outer?.signal?.addEventListener("abort", () => this.stopRun.abort(), { once: true });
    const lines = [...new Set(breakpoints.map((b) => `${b.file}:${b.line}`))];
    // Godot splits the list at commas, so a path with one in it is sent over the connection.
    const listed = lines.filter((l) => !l.includes(","));
    for (const l of lines.filter((x) => x.includes(","))) link.breakpoint(l.slice(0, l.lastIndexOf(":")), Number(l.slice(l.lastIndexOf(":") + 1)), true);
    const attach = adapter ? (pid: number) => (this.pid = pid) : undefined;
    this.done = withRun({ signal: this.stopRun.signal, ...(outer?.onProgress ? { onProgress: outer.onProgress } : {}) }, () =>
      playScene(root, { ...options, debug: { port: link.port, attach, breakpoints: listed, failedAsk: () => this.failedAsk } }),
    )
      .then(
        (report) => void (this.report = report),
        (error: unknown) => void (this.failure = error),
      )
      .finally(async () => {
        await this.csharp?.close();
        this.ended = true;
        link.close();
        this.wake?.();
      });
  }

  static async start(root: string, scripts: Scripts, options: PlayOptions, breakpoints: Breakpoint[], how: { profile?: boolean; detached?: boolean } = {}): Promise<DebugRun> {
    const adapter = !how.profile && scripts.hasCSharp ? netcoredbg() : undefined;
    const version = await versionOf(findGodot(options.godot));
    if (adapter && version && !version.includes(".mono")) throw new PlayError("C# debugging needs the .NET build of Godot. Point GODOT at it and build the project with dotnet build.");
    const link = await DebugLink.open();
    if (how.profile) link.profiler(true);
    return new DebugRun(root, link, scripts, version !== undefined && isAtLeast(version, EVALUATE_SINCE), version, options, breakpoints, how.detached === true, adapter);
  }

  get running(): boolean {
    return !this.ended;
  }

  /** Ends the game. */
  async stop(): Promise<void> {
    this.stopRun.abort();
    await this.done;
  }

  /** The report of the finished run; throws what stopped it. */
  finished(): PlayReport {
    if (this.report) return this.report;
    if (this.failure instanceof Error) throw this.failure;
    throw new PlayError(this.failure ? String(this.failure) : "the game is still running");
  }

  /** Stops the running game at the next line of its own code; `next` tells where. */
  pause(): void {
    this.pausing = true;
    this.link.pause();
  }

  get inCSharp(): boolean {
    return Boolean(this.csharp?.stopped);
  }

  /** Continue on the connection that stopped the game. */
  async resume(): Promise<void> {
    if (this.csharp?.stopped) await this.csharp.resume();
    else this.link.go("continue");
  }

  /** The next stop in the game's own code, or undefined when the game ended, or when it did not stop in time. */
  async next(timeoutMs?: number): Promise<{ stop: StopEvent; stack: StackEntry[] } | undefined> {
    const until = timeoutMs === undefined ? undefined : Date.now() + timeoutMs;
    for (;;) {
      while (!this.link.stopped && !this.inCSharp && !this.ended) {
        const left = until === undefined ? undefined : until - Date.now();
        if (left !== undefined && left <= 0) return undefined;
        let timer: NodeJS.Timeout | undefined;
        await new Promise<void>((resolve) => {
          this.wake = resolve;
          if (left !== undefined) timer = setTimeout(resolve, left);
        });
        clearTimeout(timer);
        this.wake = undefined;
      }
      if (this.csharp?.stopped && !this.ended) {
        const stack = await this.csharp.stack(this.scripts);
        if (stack.length) return { stop: this.csharp.stopped, stack };
        await this.csharp.resume();
        continue;
      }
      const stop = this.link.stopped;
      if (!stop || this.ended) return undefined;
      let stack: StackEntry[];
      try {
        stack = await this.link.stack();
      } catch (error) {
        if (!(error instanceof DebugLinkError)) throw error;
        if (!this.link.connected) {
          await this.done;
          return undefined;
        }
        this.link.go(this.pausing ? "step" : "continue");
        continue;
      }
      const top = stack[0];
      if (top && !top.file.startsWith(OWN)) {
        this.pausing = false;
        return { stop, stack: stack.filter((s) => !s.file.startsWith(OWN)) };
      }
      // A script that does not parse has no stack: Godot's words name it.
      if (!top && !/^Breakpoint/.test(stop.reason)) return { stop, stack };
      // The runner waits here with the CLR loaded, before even the scene's _Ready can run.
      if (this.adapter && !this.csharp && this.pid && top?.func === "_initialize") {
        this.csharp = new CSharpLink(this.adapter, () => this.wake?.());
        await this.csharp.attach(this.pid);
      }
      // Godot can answer a pause between two scripts (no stack, before 4.4) or in our runner: on to the game's next line.
      this.link.go(this.pausing ? "step" : "continue");
    }
  }

  /** What expressions give in a stack frame, each on its own: a wrong one does not take the others with it. */
  async ask(exprs: readonly string[], level: number, vars?: readonly StackVariable[]): Promise<Asked[]> {
    if (this.csharp?.stopped && exprs.length) {
      const locals = await this.csharp.locals(level);
      return exprs.map((expr) => {
        const found = locals.find((v) => v.name === expr);
        return found ? { expr, value: found.value } : { expr, error: "C# stops give local variables by name only" };
      });
    }
    const out: Asked[] = [];
    for (const expr of exprs) {
      if (!this.canEvaluate) {
        const known = vars?.find((v) => v.name === expr);
        out.push(known ? { expr, value: valueText(known.value) } : { expr, error: `Godot ${this.version?.split(".").slice(0, 2).join(".")} gives only variables by name here; expressions need 4.4 or newer` });
        continue;
      }
      const value = await this.evaluate(expr, level);
      out.push(value ? { expr, value: valueText(value, { objects: await this.names(value, level) }) } : { expr, error: "no value: not an expression Godot can work out here (it knows locals, members and engine singletons; no assignments, class names, enums or lambdas)" });
    }
    return out;
  }

  /** True when the condition holds; a condition that cannot be worked out throws. */
  async holds(condition: string): Promise<boolean> {
    const value = await this.evaluate(condition, 0);
    if (!value) throw new PlayError(`the condition "${condition}" gives no value there: use locals, members and engine singletons, e.g. "hp < 3" or "target == null"`);
    if (value.type === "Nil") return false;
    if (value.type === "Object" && "id" in value) return value.id !== 0n;
    if ("value" in value) return typeof value.value === "string" ? value.value !== "" : Boolean(value.value);
    return true;
  }

  /** Undefined when the expression failed: in a list, null is a value and a failure is no list. */
  private async evaluate(expr: string, level: number): Promise<GodotValue | undefined> {
    const value = await this.link.evaluate(`[${expr}\n]`, level);
    if ("items" in value && value.items.length === 1) return value.items[0]!;
    this.failedAsk = true;
    return undefined;
  }

  /** What the objects in these values are: `Kid (Node2D)`, `<RefCounted>`. */
  private async names(values: GodotValue | GodotValue[], level: number): Promise<Map<bigint, string>> {
    const ids = [...(Array.isArray(values) ? values : [values]).reduce((set, v) => objectIds(v, set), new Set<bigint>())].slice(0, 32);
    const out = new Map<bigint, string>();
    if (!ids.length || !this.canEvaluate) return out;
    const list = await this.link.evaluate(`[${ids.map((id) => `str(instance_from_id(${BigInt.asIntN(64, id)}))`).join(", ")}]`, level);
    if (!("items" in list)) {
      this.failedAsk = true;
      return out;
    }
    list.items.forEach((item, i) => {
      if ("value" in item && typeof item.value === "string") out.set(ids[i]!, objectName(item.value));
    });
    return out;
  }

  /** The values of a stack frame that matter there: its locals, and the members its code uses. */
  async look(entry: StackEntry, level: number): Promise<{ vars: StackVariable[]; locals: Shown[]; members: Shown[] }> {
    if (this.csharp?.stopped) return { vars: [], locals: await this.csharp.locals(level), members: [] };
    const vars = await this.link.variables(level);
    const fn = this.scripts.functionAt(entry.file, entry.line) ?? this.scripts.accessorAt(entry.file, entry.line);
    const lines = this.scripts.get(entry.file)?.lines ?? [];
    const body = fn ? lines.slice(fn.line - 1, fn.endLine).map(bare) : [];
    const used = new Set(body.flatMap((l) => l.match(IDENT) ?? []));
    // A local declared on this line or below has no value yet: Godot shows what is in its slot.
    const here = fn ? entry.line - fn.line : 0;
    const later = new Set(body.slice(here).flatMap((l) => [...l.matchAll(/\bvar\s+(\w+)/g)].map((m) => m[1]!)));
    for (const l of body.slice(0, here)) for (const m of l.matchAll(/\bvar\s+(\w+)/g)) later.delete(m[1]!);
    for (const p of fn?.params ?? []) later.delete(p.name);
    const locals = vars.filter((v) => v.scope === "local" && !later.has(v.name) && !v.name.startsWith("@"));
    const members = vars.filter((v) => v.scope === "member" && v.name !== "self" && used.has(v.name) && !locals.some((l) => l.name === v.name));
    members.push(...(await this.engineValues(entry, vars, level)));
    const all = await this.show([...locals, ...members], level);
    return { vars, locals: all.slice(0, locals.length), members: all.slice(locals.length) };
  }

  /** The engine properties the function uses by their bare name, such as `position`: Godot does not send these by itself. */
  async engineValues(entry: StackEntry, vars: StackVariable[], level: number): Promise<StackVariable[]> {
    if (!this.canEvaluate || !vars.some((v) => v.name === "self")) return [];
    const fn = this.scripts.functionAt(entry.file, entry.line) ?? this.scripts.accessorAt(entry.file, entry.line);
    const lines = fn ? (this.scripts.get(entry.file)?.lines ?? []).slice(fn.line - 1, fn.endLine) : [];
    const names = this.engineMembers(entry.file, new Set(lines.flatMap((l) => bare(l).match(IDENT) ?? [])), vars);
    if (!names.length) return [];
    const list = await this.link.evaluate(`[${names.join(", ")}]`, level);
    if ("items" in list) return list.items.map((value, i) => ({ name: names[i]!, scope: "member", value, object: value.type === "Object" }));
    this.failedAsk = true;
    return [];
  }

  /** Variables as text, with what their objects are. */
  async show(vars: StackVariable[], level: number): Promise<Shown[]> {
    const objects = await this.names(vars.map((v) => v.value), level);
    const gone = await this.freed(vars, level);
    return vars.map((v) => ({ name: v.name, value: gone.has(v.name) ? "<freed object>" : valueText(v.value, { objects }) }));
  }

  /** Godot sends a freed object as object 0, the same as null; its text tells them apart. */
  private async freed(vars: StackVariable[], level: number): Promise<Set<string>> {
    const none = vars.filter((v) => v.object && (v.value.type === "Nil" || (v.value.type === "Object" && "id" in v.value && v.value.id === 0n))).map((v) => v.name);
    if (!none.length || !this.canEvaluate) return new Set();
    const list = await this.link.evaluate(`[${none.map((n) => `str(${n})`).join(", ")}]`, level);
    if (!("items" in list)) {
      this.failedAsk = true;
      return new Set();
    }
    return new Set(none.filter((_, i) => /freed/i.test(String((list.items[i] as { value?: unknown } | undefined)?.value))));
  }

  /** Properties of the engine class that the code uses by their bare name: `velocity`, `position`. */
  private engineMembers(file: string, used: ReadonlySet<string>, vars: StackVariable[]): string[] {
    let base = this.scripts.get(file)?.outline.extends;
    for (let i = 0; base && i < 20; i++) {
      const parent = base;
      const script = /^["']?res:\/\//.test(parent) ? parent.replace(/["']/g, "") : this.scripts.gd.find((f) => this.scripts.get(f)?.outline.className === parent);
      if (!script) break;
      base = this.scripts.get(script)?.outline.extends;
    }
    const api = apiOfProject(this.root);
    const cls = api.getClass(base ?? "RefCounted")?.name;
    if (!cls) return [];
    const own = new Set(vars.map((v) => v.name));
    return [...used].filter((name) => !own.has(name) && api.member(cls, name).some((e) => e.kind === "property")).slice(0, 12);
  }

  async describe(at: { stop: StopEvent; stack: StackEntry[] }, asked: readonly string[] = [], kind?: DebugStop["kind"]): Promise<DebugStop> {
    const top = at.stack[0];
    const error = /^Breakpoint/.test(at.stop.reason) ? undefined : at.stop.reason;
    const what = error ? "error" : (kind ?? "breakpoint");
    const frame = this.frame !== undefined ? { frame: this.frame } : {};
    if (!top) return { kind: what, file: "", line: 0, func: "", code: "", ...frame, ...(error ? { error } : {}), locals: [], members: [], asked: [], callers: [] };
    const { vars, locals, members } = await this.look(top, 0);
    const code = this.scripts.code(top.file, top.line);
    const callers: Caller[] = [];
    for (const [i, entry] of at.stack.slice(1, 8).entries()) {
      // At an error the cause is often one call up: what the callers held says who passed the null.
      const seen = error && i < 2 ? await this.look(entry, i + 1) : undefined;
      callers.push({ ...entry, ...(seen?.locals.length ? { locals: seen.locals } : {}) });
    }
    const names = new Set(bare(code).match(IDENT) ?? []);
    const suspects = error ? [...locals, ...members].filter((v) => names.has(v.name) && /^(?:null|<freed object>)$/.test(v.value)) : [];
    return {
      kind: what,
      file: top.file,
      line: top.line,
      func: top.func,
      code,
      ...frame,
      ...(error ? { error } : {}),
      ...(suspects.length ? { suspects } : {}),
      locals,
      members,
      asked: await this.ask(asked, 0, vars),
      callers,
    };
  }
}

/** Godot writes a node as `Kid:<Node2D#123>` and another object as `<RefCounted#-9223>`: the number says nothing here. */
export function objectName(text: string): string {
  const m = /^(.*):<(\w+)#-?\d+>$/.exec(text);
  if (m) return m[1] ? `${m[1]} (${m[2]})` : `(${m[2]})`;
  return text.replace(/^<(\w+)#-?\d+>$/, "<$1>");
}

export type { FrameProfile };
