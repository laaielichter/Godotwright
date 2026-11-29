import type { GodotApi } from "../api/api.js";
import { FORCE_RENAMES, functionRename, propertyRename, renamedNames, signalRename } from "../api/renames.js";
import { allClasses, maskCSharp, outlineCSharp, snakeToPascal, type CsClass } from "../godot/csharp.js";
import { CSHARP_CLASS_NAMES } from "./csharp-names.js";
import type { Change, Leftover, ScriptMigration } from "./migrate.js";
import { TREE_SIGNALS_GONE } from "./renames.js";

/**
 * Godot 3 C# to Godot 4 C#, where the change is mechanical and certain; what is not is listed as a TO DO with its
 * line, as for GDScript. It works on the text, with strings and comments masked (src/godot/csharp.ts), and needs no
 * compiler. The class, method, property and signal renames come from Godot's own 3-to-4 table (the same one the
 * GDScript migration uses, bundled from editor/project_upgrade/renames_map_3_to_4.cpp), with the snake_case names
 * turned into the C# names of both versions.
 */

/** What the migration of one file must know of the rest of the project. */
export interface CSharpMigrationContext {
  /** Classes the project declares: a Godot 3 class name that is also the project's is left alone. */
  classes: Set<string>;
  /** Methods the project declares, for the same reason. */
  methods: Set<string>;
  /** Lower-case members the project declares (`x`, `position`): then `.x` may be the project's, and is not rewritten. */
  lowerMembers: Set<string>;
  /** [Signal] names by declaring class, without EventHandler. */
  signals: Map<string, Set<string>>;
  /** Base class by class. */
  bases: Map<string, string>;
  /** The declared type of each member, by class: `spatialPosition` of Transform25D is a Vector3. */
  memberTypes: Map<string, Map<string, string>>;
}

export function csharpMigrationContext(sources: Iterable<string>): CSharpMigrationContext {
  const ctx: CSharpMigrationContext = { classes: new Set(), methods: new Set(), lowerMembers: new Set(), signals: new Map(), bases: new Map(), memberTypes: new Map() };
  for (const source of sources) {
    let classes: CsClass[];
    try {
      classes = allClasses(outlineCSharp(source));
    } catch {
      continue;
    }
    for (const c of classes) {
      ctx.classes.add(c.name);
      if (c.base) ctx.bases.set(c.name, c.base.replace(/<[\s\S]*$/, "").replace(/^.*\./, ""));
      for (const m of c.methods) ctx.methods.add(m.name);
      for (const m of c.members) if (/^[a-z]/.test(m.name)) ctx.lowerMembers.add(m.name);
      const types = ctx.memberTypes.get(c.name) ?? new Map<string, string>();
      for (const m of [...c.members, ...c.exports]) types.set(m.name, m.type.replace(/<[\s\S]*$/, "").replace(/^.*\./, "").replace(/\?$/, ""));
      ctx.memberTypes.set(c.name, types);
      if (c.signals.length) ctx.signals.set(c.name, new Set([...(ctx.signals.get(c.name) ?? []), ...c.signals.map((s) => s.name)]));
    }
  }
  return ctx;
}

/** The Godot 3 C# name of an engine member: `deg2rad` was Deg2Rad, `is_network_server` IsNetworkServer. */
export function godot3CSharpName(snake: string): string {
  const lead = /^_*/.exec(snake)![0];
  return (
    lead +
    snake
      .slice(lead.length)
      .split("_")
      .filter(Boolean)
      .map((part) => part[0]!.toUpperCase() + part.slice(1).replace(/(\d)([a-z])/g, (_m, d: string, c: string) => d + c.toUpperCase()))
      .join("")
  );
}

/** Members of OS, Engine and JSON that moved, one to one. The value is the whole replacement for `Class.Member`; `call` keeps the argument list. */
const MOVED: Record<string, { to: string; call: boolean }> = {
  "OS.GetTicksMsec": { to: "Time.GetTicksMsec", call: true },
  "OS.GetTicksUsec": { to: "Time.GetTicksUsec", call: true },
  "OS.GetDatetime": { to: "Time.GetDatetimeDictFromSystem", call: true },
  "OS.GetDate": { to: "Time.GetDateDictFromSystem", call: true },
  "OS.GetTime": { to: "Time.GetTimeDictFromSystem", call: true },
  "OS.GetScreenSize": { to: "DisplayServer.ScreenGetSize", call: true },
  "OS.SetWindowTitle": { to: "DisplayServer.WindowSetTitle", call: true },
  "OS.GetClipboard": { to: "DisplayServer.ClipboardGet", call: true },
  "OS.SetClipboard": { to: "DisplayServer.ClipboardSet", call: true },
  "OS.HasTouchscreenUiHint": { to: "DisplayServer.IsTouchscreenAvailable", call: true },
  "OS.GetScreenCount": { to: "DisplayServer.GetScreenCount", call: true },
  "OS.GetScreenDpi": { to: "DisplayServer.ScreenGetDpi", call: true },
  "Engine.EditorHint": { to: "Engine.IsEditorHint()", call: false },
};

/** Members that moved without a one-to-one form: named in a TO DO. */
const MOVED_TODO: Record<string, string> = {
  "OS.WindowFullscreen": "DisplayServer.WindowSetMode(DisplayServer.WindowMode.Fullscreen) / WindowGetMode()",
  "OS.WindowSize": "DisplayServer.WindowGetSize() / WindowSetSize(), or GetWindow().Size",
  "OS.WindowPosition": "GetWindow().Position",
  "OS.WindowBorderless": "GetWindow().Borderless",
  "OS.WindowMaximized": "DisplayServer.WindowSetMode(DisplayServer.WindowMode.Maximized)",
  "OS.WindowMinimized": "DisplayServer.WindowSetMode(DisplayServer.WindowMode.Minimized)",
  "OS.WindowResizable": "GetWindow().Unresizable (the meaning is reversed)",
  "OS.VsyncEnabled": "DisplayServer.WindowSetVsyncMode()",
  "OS.GetUnixTime": "Time.GetUnixTimeFromSystem(), which returns a double (it was a ulong)",
  "OS.GetSystemTimeMsecs": "(ulong)(Time.GetUnixTimeFromSystem() * 1000)",
  "OS.GetWindowSafeArea": "DisplayServer.GetDisplaySafeArea()",
  "OS.KeepScreenOn": "DisplayServer.ScreenSetKeepOn()",
  "JSON.Parse": "Json.ParseString(text) (null on error), or new Json().Parse(text) with Data and GetErrorMessage()",
  // What is left after jsonPrint(): JSON.Print not called here (a method group), or a call it could not read.
  "JSON.Print": 'Json.Stringify(data, "", false): it sorts the keys unless sortKeys is false, and JSON.Print did not',
};

/** RPC attributes, as the GDScript migration maps the keywords. */
const RPC_ATTRIBUTES: Record<string, string | undefined> = {
  Remote: "Rpc(MultiplayerApi.RpcMode.AnyPeer)",
  RemoteSync: "Rpc(MultiplayerApi.RpcMode.AnyPeer, CallLocal = true)",
  Sync: "Rpc(MultiplayerApi.RpcMode.AnyPeer, CallLocal = true)",
  Puppet: "Rpc",
  Slave: "Rpc",
  PuppetSync: "Rpc(CallLocal = true)",
  Master: undefined,
  MasterSync: undefined,
};

/** SceneTree members and signals that live on the MultiplayerApi in Godot 4 (`Multiplayer` on a Node). */
const TREE_MULTIPLAYER: Record<string, string> = {
  IsNetworkServer: "IsServer",
  GetNetworkUniqueId: "GetUniqueId",
  GetRpcSenderId: "GetRemoteSenderId",
  GetNetworkConnectedPeers: "GetPeers",
  HasNetworkPeer: "HasMultiplayerPeer",
  NetworkPeer: "MultiplayerPeer",
};
const TREE_SIGNALS: Record<string, string> = {
  network_peer_connected: "peer_connected",
  network_peer_disconnected: "peer_disconnected",
  connected_to_server: "connected_to_server",
  connection_failed: "connection_failed",
  server_disconnected: "server_disconnected",
};

/** C# modifiers that stand before the type of a declaration. */
const DECLARATION_MODIFIERS = new Set(["public", "private", "protected", "internal", "static", "virtual", "override", "abstract", "sealed", "async", "new", "readonly", "unsafe", "extern", "partial", "volatile", "required"]);

/**
 * What the attribute section that ends at `end` (after its `]`) is on: a method, a field or property, or undefined when
 * the text does not say. Further attribute sections, modifiers, the type (generic, array, nullable, tuple) and the name
 * are read up to what tells them apart: `(` right after the name is a method; `;`, `=`, `,`, `{` or `=>` a field or property.
 */
function attributeTarget(code: string, end: number): "method" | "member" | undefined {
  const token = /@?[A-Za-z_]\w*|=>|\S/g;
  token.lastIndex = end;
  /** Skips the brackets that open at the token just read, returning false when they never close. */
  const skip = (open: string, close: string): boolean => {
    let depth = 1;
    for (let t = token.exec(code); t; t = token.exec(code)) {
      if (t[0] === open) depth++;
      else if (t[0] === close && --depth === 0) return true;
      else if (t[0] === ";" || t[0] === "{" || t[0] === "}") return false;
    }
    return false;
  };
  // Whether the token before is a name (the declared one, or a type), not a modifier.
  let named = false;
  let names = 0;
  for (let t = token.exec(code); t; t = token.exec(code)) {
    const s = t[0];
    if (/^@?[A-Za-z_]/.test(s)) {
      if (/^(class|struct|interface|enum|record|delegate|event|operator|implicit|explicit|this)$/.test(s)) return undefined;
      named = !DECLARATION_MODIFIERS.has(s);
      if (named) names++;
      continue;
    }
    if (s === "[") {
      // Another attribute section before the declaration, or an array type after the type's name.
      if (!skip("[", "]")) return undefined;
      continue;
    }
    if (s === "<") {
      if (!named || !skip("<", ">")) return undefined;
      continue;
    }
    if (s === "(") {
      // A method's parameters follow its name; a tuple type follows the modifiers.
      if (named && names >= 2) return "method";
      if (named || !skip("(", ")")) return undefined;
      named = true;
      names++;
      continue;
    }
    if (s === "?" || s === "." || s === "*") continue;
    if ((s === ";" || s === "=" || s === "," || s === "{" || s === "=>") && named && names >= 2) return "member";
    return undefined;
  }
  return undefined;
}

/** Godot 3's force calls by their Godot 4 name in 2D and in 3D: FORCE_RENAMES of src/api/renames.ts, in C# names. */
const FORCES = Object.fromEntries(
  Object.entries(FORCE_RENAMES).map(([name, f]) => [snakeToPascal(name), { ...f, two: snakeToPascal(f.two), three: snakeToPascal(f.three) }]),
);

/** The number of line breaks in `text`. */
const newlines = (text: string) => text.split("\n").length - 1;

/** A position argument that is certainly a zero vector: then a Godot 3 (position, impulse) pair can lose it. */
const ZERO_VECTOR = /^(?:Vector[23]\s*\.\s*Zero|new\s+Vector[23]\s*\(\s*(?:0(?:\.0*)?[fdm]?\s*,\s*0(?:\.0*)?[fdm]?\s*(?:,\s*0(?:\.0*)?[fdm]?\s*)?)?\)|default(?:\s*\(\s*Vector[23]\s*\))?)$/;

/** Renamed methods that Godot's table lists only for C# (its csharp_function_renames, which the bundled data does not carry). */
const EXTRA_FUNCTIONS: Record<string, string> = { GetPositionInParent: "GetIndex" };

/** Godot 3 names the rename table changes for GDScript but that the C# API of Godot 4 still has (GD.RandRange). */
const KEPT_IN_CSHARP = new Set(["RandRange"]);

/**
 * Members renamed on one class only, where the same name is still right on others, so the table cannot be applied by
 * name. Rewritten where the receiver is a variable this file declares with that type; else named in a TO DO.
 */
const TYPED_RENAMES: Record<string, Record<string, string>> = {
  PathFollow2D: { Offset: "Progress", UnitOffset: "ProgressRatio" },
  PathFollow3D: { Offset: "Progress", UnitOffset: "ProgressRatio" },
  AnimatedSprite2D: { Frames: "SpriteFrames" },
  AnimatedSprite3D: { Frames: "SpriteFrames" },
};

/** Members that are gone from one class, with what to write instead. */
const TYPED_TODO: Record<string, Record<string, string>> = {
  AnimatedSprite2D: { Playing: "AnimatedSprite2D.Playing is gone in Godot 4: IsPlaying() reads it, Play() and Stop() set it" },
  AnimatedSprite3D: { Playing: "AnimatedSprite3D.Playing is gone in Godot 4: IsPlaying() reads it, Play() and Stop() set it" },
  ENetMultiplayerPeer: { CompressionMode: "ENetMultiplayerPeer.CompressionMode is gone in Godot 4: after CreateServer or CreateClient, call peer.Host.Compress(ENetConnection.CompressionMode.RangeCoder)" },
};

/** Fields of Godot's structs, lower-case in Godot 3 and PascalCase in Godot 4. */
const STRUCT_FIELDS = ["x", "y", "z", "w", "r", "g", "b", "a", "origin", "basis", "position", "size", "end", "normal"];

const GODOT_STRUCTS = new Set(["Vector2", "Vector3", "Vector4", "Vector2I", "Vector3I", "Vector4I", "Color", "Rect2", "Rect2I", "Transform2D", "Transform3D", "Transform", "Basis", "Quaternion", "Quat", "Plane", "Aabb", "AABB", "Projection"]);

/** [Export] hints that changed. */
const HINTS: Record<string, string> = {
  Layers2dRender: "Layers2DRender",
  Layers2dPhysics: "Layers2DPhysics",
  Layers3dRender: "Layers3DRender",
  Layers3dPhysics: "Layers3DPhysics",
};

/** Whether the name at [start, end) stands where a type does: a declaration, a base class, a cast, `new`, a type argument, a static member. */
function typePosition(code: string, start: number, end: number): boolean {
  const before = code.slice(Math.max(0, start - 24), start);
  const after = code.slice(end, end + 24);
  if (/^\s+[A-Za-z_@]/.test(after) && !/^\s+(is|as|in|and|or)\b/.test(after)) return true;
  if (/^\s*(\.|\[|\?|>|<)/.test(after)) return true;
  if (/(\bnew|\bis|\bas|:|<|\btypeof\s*\(|\bnameof\s*\(|\bdefault\s*\()\s*$/.test(before)) return true;
  if (/\(\s*$/.test(before) && /^\s*\)\s*[\w(@"]/.test(after)) return true;
  if (/,\s*$/.test(before) && /^\s*>/.test(after)) return true;
  return false;
}

interface Edit {
  start: number;
  end: number;
  text: string;
  rule: string;
}

class CSharpMigrator {
  private source: string;
  private readonly changes: Change[] = [];
  private readonly left: Leftover[] = [];
  /** TO DOs that only hold for Godot 3 code: kept when the file has other Godot 3 code (a change or another TO DO). */
  private readonly maybe: Leftover[] = [];
  private readonly godot4 = new Set<string>();
  /** Signal names of the Godot 4 classes. */
  private readonly godot4Signals = new Set<string>();
  private readonly functions = new Map<string, string>();
  private readonly properties = new Map<string, string>();
  private readonly classes = new Map<string, string>();

  constructor(
    private readonly api: GodotApi,
    source: string,
    private readonly ctx: CSharpMigrationContext,
    private readonly godot3Project = false,
  ) {
    this.source = source;
    for (const cls of api.classes.values()) for (const list of [cls.methods, cls.members, cls.signals, cls.constants]) for (const item of list ?? []) this.godot4.add(item.name);
    for (const cls of api.classes.values()) for (const s of cls.signals ?? []) this.godot4Signals.add(s.name);
    const r = api.data.renames;
    // Through the fixes of src/api/renames.ts: rect_rotation is RotationDegrees, Vector2.Tangent() is Orthogonal().
    for (const from of renamedNames(r, "functions")) {
      const to = functionRename(r, from);
      if (to === undefined) continue;
      const old = godot3CSharpName(from);
      const now = snakeToPascal(to);
      // A name Godot 4 still has (on some class) may be meant as it is.
      if (old !== now && !this.godot4.has(from) && !ctx.methods.has(old) && !KEPT_IN_CSHARP.has(old)) this.functions.set(old, now);
    }
    for (const [old, now] of Object.entries(EXTRA_FUNCTIONS)) if (!ctx.methods.has(old)) this.functions.set(old, now);
    // The table's AddForce -> ApplyForce holds in 3D only: forces() renames them by dimension.
    for (const old of Object.keys(FORCES)) this.functions.delete(old);
    for (const from of renamedNames(r, "properties")) {
      const to = propertyRename(r, from);
      if (to === undefined) continue;
      const old = godot3CSharpName(from);
      const now = snakeToPascal(to);
      if (old !== now && !this.godot4.has(from)) this.properties.set(old, now);
    }
    const csharp = (name: string) => CSHARP_CLASS_NAMES[name] ?? name;
    for (const [from, to] of Object.entries({ ...r.builtinTypes, ...r.classes })) {
      // Pool*Array were plain arrays in C#; only real types are renamed.
      if (/^Pool\w+Array$/.test(from)) continue;
      if (!api.classes.has(from) && !ctx.classes.has(from)) this.classes.set(from, csharp(to));
    }
    // Godot 3 C# used the engine's spelling for classes whose Godot 4 C# name writes the acronym as a word.
    for (const [engine, name] of Object.entries(CSHARP_CLASS_NAMES)) if (!ctx.classes.has(engine) && !this.classes.has(engine)) this.classes.set(engine, name);
  }

  /**
   * The Godot 4 name of a Godot 3 signal named as a string at `offset` (Godot's table with the fixes of
   * src/api/renames.ts), or undefined to keep it: a name Godot 4 still has may be meant as it is, and a new name that no
   * Godot 4 class has as a signal gets a TO DO instead of a string that never connects.
   */
  private signalRenamed(offset: number, name: string): string | undefined {
    if (this.godot4.has(name)) return undefined;
    const to = signalRename(this.api.data.renames, name);
    if (to === undefined || to === name) return undefined;
    if (!this.godot4Signals.has(to)) {
      this.todo(offset, `"${name}" is a Godot 3 signal, and no Godot 4 class has a signal "${to}" (its name in Godot's rename table): check what it is called on this class in Godot 4`);
      return undefined;
    }
    return to;
  }

  private lineOf(offset: number): number {
    let line = 1;
    for (let i = 0; i < offset && i < this.source.length; i++) if (this.source.charCodeAt(i) === 10) line++;
    return line;
  }

  private todo(offset: number, message: string): void {
    const line = this.lineOf(offset);
    if (!this.left.some((l) => l.line === line && l.message === message)) this.left.push({ line, message });
  }

  /** A TO DO that only holds when the file is Godot 3 code: it has other Godot 3 code, or its project is Godot 3's. */
  private todoIfGodot3(offset: number, message: string): void {
    const line = this.lineOf(offset);
    if (!this.maybe.some((l) => l.line === line && l.message === message)) this.maybe.push({ line, message });
  }

  /** Applies edits (offsets in the current source), from the end, and records them; `oneLine` records an edit over lines on one. */
  private apply(edits: Edit[], oneLine = false): void {
    const shown = (text: string) => (oneLine ? text.replace(/\s*\n\s*/g, " ") : text);
    const sorted = edits.filter((e) => this.source.slice(e.start, e.end) !== e.text).sort((a, b) => a.start - b.start);
    const kept: Edit[] = [];
    let last = -1;
    for (const e of sorted) {
      if (e.start < last) continue;
      kept.push(e);
      last = e.end;
    }
    // An edit that adds or removes lines moves the lines earlier passes recorded below it: those are the lines of the
    // migrated file.
    const shifts = kept
      .map((e) => ({ after: this.lineOf(e.end), by: newlines(e.text) - newlines(this.source.slice(e.start, e.end)) }))
      .filter((x) => x.by !== 0);
    const rebase = (line: number) => line + shifts.reduce((sum, x) => (line > x.after ? sum + x.by : sum), 0);
    if (shifts.length) for (const list of [this.changes, this.left, this.maybe]) for (const l of list) l.line = rebase(l.line);
    for (const e of kept) this.changes.push({ line: rebase(this.lineOf(e.start)), rule: e.rule, from: shown(this.source.slice(e.start, e.end)), to: shown(e.text) });
    for (const e of kept.reverse()) this.source = this.source.slice(0, e.start) + e.text + this.source.slice(e.end);
  }

  /** Every match of `re` in the code (strings and comments masked); `fn` gives the replacement, or undefined to keep it. */
  private pass(rule: string, re: RegExp, fn: (m: RegExpExecArray, code: string) => string | undefined): void {
    const code = maskCSharp(this.source).code;
    const edits: Edit[] = [];
    re.lastIndex = 0;
    for (let m = re.exec(code); m; m = re.exec(code)) {
      if (m[0] === "") re.lastIndex++;
      const text = fn(m, code);
      if (text !== undefined) edits.push({ start: m.index, end: m.index + m[0].length, text, rule });
    }
    this.apply(edits);
  }

  /** The arguments of the call whose `(` is at `open`: their offsets in the source, and the offset of the `)`. */
  private args(code: string, open: number): { list: { start: number; end: number }[]; close: number } | undefined {
    const list: { start: number; end: number }[] = [];
    let depth = 0;
    let start = open + 1;
    for (let i = open; i < code.length; i++) {
      const ch = code[i]!;
      if (ch === "(" || ch === "[" || ch === "{") depth++;
      else if (ch === ")" || ch === "]" || ch === "}") {
        depth--;
        if (depth === 0) {
          if (code.slice(start, i).trim() || list.length) list.push({ start, end: i });
          return { list, close: i };
        }
      } else if (ch === "," && depth === 1) {
        list.push({ start, end: i });
        start = i + 1;
      } else if (ch === ";" && depth <= 1) return undefined;
    }
    return undefined;
  }

  migrate(): ScriptMigration {
    const first = maskCSharp(this.source).code;
    // Not a Godot script: nothing here is Godot's API.
    if (!/\busing\s+Godot\b/.test(first) && !/\bGodot\s*\./.test(first)) return { code: this.source, changes: [], left: [] };
    this.partialClasses();
    this.signals();
    this.multiplayer();
    this.treeSignals();
    this.connects();
    this.callbacks();
    this.jsonPrint();
    this.moved();
    this.forces();
    this.attributes();
    this.renames();
    this.typedMembers();
    this.stringNames();
    this.variants();
    this.structFields();
    this.moveAndCollide();
    this.textures();
    this.leftovers();
    if (this.godot3Project || this.changes.length > 0 || this.left.length > 0) for (const l of this.maybe) if (!this.left.some((x) => x.line === l.line && x.message === l.message)) this.left.push(l);
    this.changes.sort((a, b) => a.line - b.line);
    this.left.sort((a, b) => a.line - b.line);
    return { code: this.source, changes: this.changes, left: this.left };
  }

  /** Godot 4's source generators need every class that derives from a Godot class, and the classes around it, to be partial. */
  private partialClasses(): void {
    const outline = outlineCSharp(this.source);
    const code = maskCSharp(this.source).code;
    const edits: Edit[] = [];
    const visit = (c: CsClass, outer: CsClass[]): boolean => {
      let needs = c.kind === "class" && c.base !== undefined && !c.static;
      for (const n of c.nested) if (visit(n, [...outer, c])) needs = true;
      if (needs && !c.partial && (c.kind === "class" || c.kind === "struct")) {
        const at = new RegExp(`\\b${c.kind}\\s+${c.name}\\b`, "g");
        at.lastIndex = c.range.start;
        const m = at.exec(code);
        if (m && m.index <= c.range.end) edits.push({ start: m.index, end: m.index, text: "partial ", rule: "partial" });
      }
      return needs;
    };
    for (const c of outline.classes) visit(c, []);
    // An insertion has no old text to compare: apply by hand.
    for (const e of edits.sort((a, b) => b.start - a.start)) {
      this.changes.push({ line: this.lineOf(e.start), rule: e.rule, from: "class", to: "partial class" });
      this.source = this.source.slice(0, e.start) + e.text + this.source.slice(e.start);
    }
  }

  /** `[Signal] delegate void Hit()` is HitEventHandler, and the signal is named SignalName.Hit. */
  private signals(): void {
    const outline = outlineCSharp(this.source);
    const own = new Set<string>();
    const renamed = new Set<string>();
    const classes = allClasses(outline);
    for (const c of classes) {
      for (const s of c.signals) {
        own.add(s.name);
        if (!s.delegate.endsWith("EventHandler")) renamed.add(s.delegate);
      }
    }
    if (renamed.size) {
      this.pass("signal", /\bdelegate\s+void\s+(\w+)(?=\s*\()/g, (m) => (renamed.has(m[1]!) ? `${m[0]}EventHandler` : undefined));
    }
    // Signals this file's classes inherit from the project's classes.
    const inherited = new Set<string>();
    for (const c of classes) {
      let base = c.base?.replace(/<[\s\S]*$/, "").replace(/^.*\./, "");
      for (let depth = 0; base && depth < 16; depth++) {
        for (const s of this.ctx.signals.get(base) ?? []) inherited.add(s);
        base = this.ctx.bases.get(base);
      }
    }
    const known = (name: string) => own.has(name) || inherited.has(name);
    // nameof(Hit) named the delegate, which is now HitEventHandler.
    this.pass("signal", /\bnameof\s*\(\s*(?:(\w+)\s*\.\s*)?(\w+)\s*\)/g, (m) => {
      const [, owner, name] = m;
      if (owner) return this.ctx.signals.get(owner)?.has(name!) ? `${owner}.SignalName.${name}` : undefined;
      if (known(name!)) return `SignalName.${name}`;
      if ([...this.ctx.signals.values()].some((set) => set.has(name!)) && !this.ctx.methods.has(name!)) {
        this.todo(m.index, `nameof(${name}) names a [Signal] of another class, whose delegate is now ${name}EventHandler: write TheClass.SignalName.${name}`);
      }
      return undefined;
    });
    // EmitSignal("Hit") of a signal declared here.
    const masked = maskCSharp(this.source);
    const edits: Edit[] = [];
    const call = /\b(EmitSignal|ToSignal)\s*\(/g;
    for (let m = call.exec(masked.code); m; m = call.exec(masked.code)) {
      const args = this.args(masked.code, m.index + m[0].length - 1);
      const arg = args?.list[m[1] === "ToSignal" ? 1 : 0];
      if (!arg) continue;
      const text = this.source.slice(arg.start, arg.end).trim();
      const literal = /^"(\w+)"$/.exec(text);
      // ToSignal(x, "Sig") waits for a signal of x, which may be another class: only EmitSignal is this class for sure.
      if (literal && m[1] === "EmitSignal" && known(literal[1]!)) {
        const at = this.source.indexOf(text, arg.start);
        edits.push({ start: at, end: at + text.length, text: `SignalName.${literal[1]}`, rule: "signal" });
      }
    }
    this.apply(edits);
  }

  /** Connect("sig", target, nameof(M)) takes a Callable in Godot 4. */
  private connects(): void {
    const masked = maskCSharp(this.source);
    const code = masked.code;
    const edits: Edit[] = [];
    const call = /\b(Connect|Disconnect|IsConnected)\s*\(/g;
    for (let m = call.exec(code); m; m = call.exec(code)) {
      const open = m.index + m[0].length - 1;
      const args = this.args(code, open);
      if (!args || args.list.length < 3) continue;
      const text = (i: number) => this.source.slice(args.list[i]!.start, args.list[i]!.end).trim();
      const method = text(2);
      // The Godot 3 form: a target object, then the method by name.
      if (!/^(nameof\s*\(|@?"|\$")/.test(method)) continue;
      let extra = "";
      if (m[1] === "Connect" && args.list.length >= 4) {
        const binds = text(3).replace(/\s+/g, "");
        if (!/^(null|new(Godot\.Collections\.)?Array\(\)|new(Godot\.Collections\.)?Array\{\})$/.test(binds)) {
          this.todo(m.index, "Connect with bound arguments: Godot 4 takes a Callable; bind the arguments in a lambda (Callable.From(() => Method(args))) or with new Callable(target, name).Bind(args)");
          continue;
        }
        if (args.list.length >= 5) extra = `, (uint)(${text(4)})`;
      } else if (args.list.length > 3) continue;
      let signal = text(0);
      const named = /^"(\w+)"$/.exec(signal);
      const renamedSignal = named ? this.signalRenamed(m.index, named[1]!) : undefined;
      if (renamedSignal) signal = `"${renamedSignal}"`;
      edits.push({ start: open + 1, end: args.close, text: `${signal}, new Callable(${text(1)}, ${method})${extra}`, rule: "connect" });
    }
    this.apply(edits);
  }

  /** `_Process(float delta)` takes a double in Godot 4; the body keeps computing in float. */
  private callbacks(): void {
    const outline = outlineCSharp(this.source);
    const code = maskCSharp(this.source).code;
    const edits: Edit[] = [];
    for (const c of allClasses(outline)) {
      for (const method of c.methods) {
        if (!method.override || !/^_(Process|PhysicsProcess)$/.test(method.name) || method.params.length !== 1 || method.params[0]!.type === "double") continue;
        const name = method.params[0]!.name;
        // float, or an alias of it (`using real_t = System.Single;`): the body keeps computing in that type.
        const type = method.params[0]!.type;
        if (!/^[A-Za-z_]\w*$/.test(type)) continue;
        const header = new RegExp(`\\b${method.name}\\s*\\(\\s*${type}(\\s+${name}\\s*\\))`, "g");
        const from = this.source.split("\n").slice(0, method.line - 1).join("\n").length;
        header.lastIndex = Math.max(0, from - 1);
        const m = header.exec(code);
        if (!m) continue;
        const at = m.index + m[0].indexOf(type, method.name.length);
        edits.push({ start: at, end: at + type.length, text: "double", rule: "callback" });
        if (!method.body) continue;
        const use = new RegExp(`(?<![\\w.@])${name}(?!\\w)`, "g");
        use.lastIndex = method.body.start;
        for (let u = use.exec(code); u && u.index < method.body.end; u = use.exec(code)) {
          // Already cast, or passed on to the base class, which takes the double.
          const before = code.slice(Math.max(0, u.index - 12), u.index);
          // Assigned to (`delta /= 2`): the variable itself, not its value.
          if (/^\s*(?:[+\-*/%]?=(?!=)|\+\+|--)/.test(code.slice(u.index + name.length)) || /(\+\+|--)\s*$/.test(before)) continue;
          if (/\(\s*\w+\s*\)\s*$/.test(before) || /base\s*\.\s*_\w+\s*\(\s*$/.test(code.slice(Math.max(0, u.index - 40), u.index))) continue;
          edits.push({ start: u.index, end: u.index + name.length, text: `(${type})${name}`, rule: "callback" });
        }
      }
    }
    this.apply(edits);
  }

  /** The networking members of SceneTree are on the MultiplayerApi: `Multiplayer` on a node. */
  private multiplayer(): void {
    this.pass("multiplayer", /\bGetTree\s*\(\s*\)\s*\.\s*(IsNetworkServer|GetNetworkUniqueId|GetRpcSenderId|GetNetworkConnectedPeers|HasNetworkPeer|NetworkPeer)\b/g, (m) => `Multiplayer.${TREE_MULTIPLAYER[m[1]!]}`);
    // GetTree().Connect("network_peer_connected", ...): the signal is the MultiplayerApi's.
    const masked = maskCSharp(this.source);
    const edits: Edit[] = [];
    const call = /\bGetTree\s*\(\s*\)\s*\.\s*(?:Connect|Disconnect|IsConnected)\s*\(\s*(?=")/g;
    for (let m = call.exec(masked.code); m; m = call.exec(masked.code)) {
      const literal = masked.literals.get(m.index + m[0].length);
      const to = literal ? TREE_SIGNALS[literal.value] : undefined;
      if (!literal || to === undefined) continue;
      edits.push({ start: m.index, end: m.index + m[0].indexOf("."), text: "Multiplayer", rule: "multiplayer" });
      edits.push({ start: literal.start, end: literal.end + 1, text: `"${to}"`, rule: "multiplayer" });
    }
    this.apply(edits);
    this.pass("multiplayer", /\bIsNetworkMaster\s*\(/g, () => "IsMultiplayerAuthority(");
    this.pass("multiplayer", /\bSetNetworkMaster\s*\(/g, () => "SetMultiplayerAuthority(");
    this.pass("multiplayer", /\bGetNetworkMaster\s*\(/g, () => "GetMultiplayerAuthority(");
  }

  /**
   * SceneTree signals named as a string, which compile whatever the name: Godot 3's idle_frame is process_frame,
   * ToSignal(GetTree(), "connected_to_server") waits on the MultiplayerApi, and screen_resized, files_dropped and
   * global_menu_action are gone. (GetTree().Connect of the networking signals is multiplayer()'s.)
   */
  private treeSignals(): void {
    const masked = maskCSharp(this.source);
    const edits: Edit[] = [];
    const call = /\bToSignal\s*\(\s*(GetTree\s*\(\s*\))\s*,\s*(?=")|\bGetTree\s*\(\s*\)\s*\.\s*(?:Connect|Disconnect|IsConnected)\s*\(\s*(?=")/g;
    for (let m = call.exec(masked.code); m; m = call.exec(masked.code)) {
      const literal = masked.literals.get(m.index + m[0].length);
      if (!literal) continue;
      const name = literal.value;
      if (name === "idle_frame") {
        edits.push({ start: literal.start, end: literal.end + 1, text: '"process_frame"', rule: "signal" });
      } else if (m[1] && Object.hasOwn(TREE_SIGNALS, name)) {
        const tree = m.index + m[0].indexOf(m[1]);
        edits.push({ start: tree, end: tree + m[1].length, text: "Multiplayer", rule: "multiplayer" });
        edits.push({ start: literal.start, end: literal.end + 1, text: `"${TREE_SIGNALS[name]}"`, rule: "multiplayer" });
      } else if (Object.hasOwn(TREE_SIGNALS_GONE, name)) {
        this.todo(m.index, `SceneTree has no ${name} signal in Godot 4: ${TREE_SIGNALS_GONE[name]!.csharp}`);
      }
    }
    // ToSignal(edit, "text_entered") of another object: the signal renames of Godot's table, as connects() does for Connect.
    for (const m of masked.code.matchAll(/\bToSignal\s*\(/g)) {
      const a = this.args(masked.code, m.index + m[0].length - 1);
      if (!a || a.list.length !== 2 || /^GetTree\s*\(\s*\)$/.test(this.source.slice(a.list[0]!.start, a.list[0]!.end).trim())) continue;
      const at = a.list[1]!.start + (/^\s*/.exec(masked.code.slice(a.list[1]!.start))?.[0].length ?? 0);
      const literal = masked.literals.get(at);
      if (!literal || this.source.slice(literal.end + 1, a.list[1]!.end).trim()) continue;
      const to = this.signalRenamed(m.index, literal.value);
      if (to !== undefined) edits.push({ start: literal.start, end: literal.end + 1, text: `"${to}"`, rule: "signal" });
    }
    this.apply(edits);
  }

  /**
   * JSON.Print(value, indent = "", sortKeys = false) is Json.Stringify(data, indent = "", sortKeys = true,
   * fullPrecision = false) in Godot 4: the call gets sortKeys false, so the key order stays as it was.
   */
  private jsonPrint(): void {
    const code = maskCSharp(this.source).code;
    const edits: Edit[] = [];
    for (const m of code.matchAll(/(?<![\w.])((?:Godot\s*\.\s*)?)JSON\s*\.\s*Print\s*\(/g)) {
      const a = this.args(code, m.index + m[0].length - 1);
      if (!a || !a.list.length) continue;
      const args = a.list.map((x) => this.source.slice(x.start, x.end).trim());
      const named = args.map((x) => /^@?([A-Za-z_]\w*)\s*:(?!:)/.exec(x)?.[1]);
      // Named arguments (Godot 3's were value, indent, sortKeys): sortKeys by name too.
      const extra = named.includes("sortKeys") ? "" : named.some(Boolean) ? ", sortKeys: false" : args.length === 1 ? ', "", false' : args.length === 2 ? ", false" : "";
      // After the last argument as written, before any space or line break ahead of the `)`.
      const lastArg = a.list[a.list.length - 1]!;
      const last = lastArg.start + this.source.slice(lastArg.start, lastArg.end).trimEnd().length;
      const inner = m.index + m[0].length;
      let written = this.source.slice(inner, last);
      // Godot 3's first parameter was `value`; Json.Stringify's is `data` (4.7 JSON.stringify(data, ...)).
      const value = named.indexOf("value");
      if (value >= 0) {
        const at = a.list[value]!.start + (/^\s*/.exec(this.source.slice(a.list[value]!.start))?.[0].length ?? 0) - inner;
        written = `${written.slice(0, at)}${written.slice(at).replace(/^@?value(\s*):/, "data$1:")}`;
      }
      const text = `${m[1]}Json.Stringify(${written}${extra}${this.source.slice(last, a.close)})`;
      edits.push({ start: m.index, end: a.close + 1, text, rule: "moved" });
    }
    // A call over several lines is one change, shown on one line.
    this.apply(edits, true);
  }

  /** Whether a Godot type (by its Godot 3 or Godot 4 name) is 2D or 3D physics: a body, a direct body state or a server. */
  private physicsDimension(type: string | undefined): 2 | 3 | undefined {
    if (!type) return undefined;
    const name = type.replace(/^Godot\s*\.\s*/, "");
    const r = this.api.data.renames;
    const godot4 = r.classes && Object.hasOwn(r.classes, name) ? r.classes[name]! : name;
    if (/^(?:PhysicsServer2D|PhysicsServer2DManager)$/.test(godot4)) return 2;
    if (/^(?:PhysicsServer3D|PhysicsServer3DManager)$/.test(godot4)) return 3;
    if (this.api.inheritsFrom(godot4, "CollisionObject2D") || this.api.inheritsFrom(godot4, "PhysicsDirectBodyState2D")) return 2;
    if (this.api.inheritsFrom(godot4, "CollisionObject3D") || this.api.inheritsFrom(godot4, "PhysicsDirectBodyState3D")) return 3;
    return undefined;
  }

  /** The engine class the class around `offset` derives from, through the project's classes (undefined when unknown). */
  private engineBaseAt(offset: number): string | undefined {
    const around = allClasses(outlineCSharp(this.source))
      .filter((c) => c.range.start <= offset && offset <= c.range.end)
      .sort((a, b) => a.range.end - a.range.start - (b.range.end - b.range.start))[0];
    let base = around?.base?.replace(/<[\s\S]*$/, "").replace(/^.*\./, "");
    for (let depth = 0; base && this.ctx.bases.has(base) && depth < 16; depth++) base = this.ctx.bases.get(base);
    return base;
  }

  /**
   * 2 or 3 where the text says the call is on a 2D or a 3D body, server or body state: the receiver (a server class,
   * GetNode<T>(), a cast, a variable declared here), the class itself for a call without one, or the vectors in the
   * arguments; undefined when nothing says.
   */
  private callDimension(code: string, nameStart: number, args: string[]): 2 | 3 | undefined {
    const before = code.slice(0, nameStart);
    const dot = /\.\s*$/.exec(before);
    let receiver: 2 | 3 | undefined;
    if (!dot || /(?<![\w.])(?:this|base)\s*\.\s*$/.test(before)) receiver = this.physicsDimension(this.engineBaseAt(nameStart));
    else {
      const head = before.slice(0, dot.index).trimEnd();
      const type =
        /(?:^|[^\w.])((?:Godot\s*\.\s*)?[A-Z]\w*)$/.exec(head)?.[1] ??
        /\bGetNode(?:OrNull)?\s*<\s*((?:Godot\s*\.\s*)?[A-Z]\w*)\s*>\s*\([^;]*\)$/.exec(head)?.[1] ??
        /\(\s*\(\s*((?:Godot\s*\.\s*)?[A-Z]\w*)\s*\)[^;]*\)$/.exec(head)?.[1] ??
        /\bas\s+((?:Godot\s*\.\s*)?[A-Z]\w*)\s*\)$/.exec(head)?.[1];
      receiver = this.physicsDimension(type) ?? this.physicsDimension(this.receiverType(code, nameStart));
    }
    if (receiver) return receiver;
    // The vectors of the arguments: written out, or variables declared here with that type.
    const types = args.map((a) => (/^[A-Za-z_]\w*$/.test(a) ? (this.declaredType(code, a) ?? a) : a)).join(" ");
    const two = /\bVector2I?\b/.test(types);
    const three = /\bVector3I?\b/.test(types);
    return two === three ? undefined : two ? 2 : 3;
  }

  /**
   * Godot 3's AddForce(offset, force) of 2D bodies is AddConstantForce(force, position) in Godot 4 (and the 2D
   * AddCentralForce, AddTorque and server forms their AddConstant forms); the 3D ones are the Apply forms with the same
   * arguments. ApplyImpulse(position, impulse) is ApplyImpulse(impulse, position) in Godot 4: a zero position is dropped,
   * any other pair gets a TO DO (the name did not change, so a swap would swap back on a second run). A call whose
   * dimension the text does not tell keeps its Godot 3 name, with a TO DO.
   */
  private forces(): void {
    const code = maskCSharp(this.source).code;
    const edits: Edit[] = [];
    for (const m of code.matchAll(/(?<![\w@])(AddForce|AddCentralForce|AddTorque|BodyAddForce|BodyAddCentralForce|BodyAddTorque|ApplyImpulse|BodyApplyImpulse)(\s*)\(/g)) {
      const name = m[1]!;
      // The project's own method of that name, or its declaration.
      if (this.ctx.methods.has(name) || /\b(?:void|override|virtual|abstract)\s+$/.test(code.slice(Math.max(0, m.index - 16), m.index))) continue;
      const open = m.index + m[0].length - 1;
      const a = this.args(code, open);
      if (!a) continue;
      // Each argument's code without the whitespace and comments around it. The call is edited in these spans only,
      // so the separators, comments and line breaks between the arguments stay where they are.
      const cores = a.list.map((x) => {
        let start = x.start;
        let end = x.end;
        while (start < end && /\s/.test(code[start]!)) start++;
        while (end > start && /\s/.test(code[end - 1]!)) end--;
        return { start, end };
      });
      const args = cores.map((x) => this.source.slice(x.start, x.end));
      const whole = this.source.slice(m.index, a.close + 1).replace(/\s+/g, " ");
      const named = args.filter((x) => /^[A-Za-z_]\w*\s*:(?!:)/.test(x)).length;
      /** The whole call with these edits (offsets in the source) made inside it: one change. */
      const call = (inner: Edit[]): Edit => {
        let text = this.source.slice(m.index, a.close + 1);
        for (const e of [...inner].sort((x, y) => y.start - x.start)) text = text.slice(0, e.start - m.index) + e.text + text.slice(e.end - m.index);
        return { start: m.index, end: a.close + 1, text, rule: "arguments" };
      };
      /** Argument `i` with the comma after it and the spaces up to the next argument, a comment or the line end. */
      const drop = (i: number): Edit => {
        let end = a.list[i]!.end + 1;
        // From the source: the masked code has comments blanked to spaces too.
        while (end < a.close && (this.source[end] === " " || this.source[end] === "\t")) end++;
        return { start: cores[i]!.start, end, text: "", rule: "arguments" };
      };
      /** Godot 3's 2D `offset:` argument is `position:` in Godot 4; named arguments keep their order. */
      const renameOffset = (): Edit[] =>
        cores.flatMap((x, i) => (/^offset\s*:/.test(args[i]!) ? [{ start: x.start, end: x.start + "offset".length, text: "position", rule: "arguments" }] : []));
      if (name === "ApplyImpulse" || name === "BodyApplyImpulse") {
        const at = name === "ApplyImpulse" ? 0 : 1;
        if (args.length !== at + 2) continue;
        const body = at ? "body, " : "";
        if (named === args.length) {
          const renamed = renameOffset();
          if (renamed.length) edits.push(call(renamed));
          continue;
        }
        if (named > 0) {
          this.todoIfGodot3(m.index, `${whole}: ${name}(${body}position, impulse) of Godot 3 is ${name}(${body}impulse, position) in Godot 4, and this call mixes positional and named arguments: check them`);
          continue;
        }
        if (ZERO_VECTOR.test(args[at]!)) {
          edits.push(call([drop(at)]));
          continue;
        }
        // SoftBody3D.ApplyImpulse(pointIndex, impulse) is Godot 4's own.
        if (/^\d+$/.test(args[at]!)) continue;
        this.todoIfGodot3(m.index, `${whole}: ${name}(${body}position, impulse) of Godot 3 is ${name}(${body}impulse, position) in Godot 4: check the order (swap the two if this is the Godot 3 order)`);
        continue;
      }
      const f = FORCES[name]!;
      if (args.length !== f.count) continue;
      const dimension = this.callDimension(code, m.index, args.slice(f.at));
      const body = f.at ? "body, " : "";
      if (dimension === undefined) {
        const two = f.swap ? `${f.two}(${body}force, position) (Godot 3 had (${body}offset, force))` : `${f.two}()`;
        this.todo(m.index, `${whole}: on a 2D body this is ${two} in Godot 4, a force that stays until it is removed as Godot 3's 2D forces did (${f.three}() lasts one physics step); on a 3D body it is ${f.three}()${f.swap ? " with the same arguments" : ""}: the type is not certain from this file, rewrite it by hand`);
        continue;
      }
      const rename: Edit = { start: m.index, end: m.index + name.length, text: dimension === 3 ? f.three : f.two, rule: "rename" };
      if (dimension === 3 || !f.swap) {
        edits.push(rename);
        continue;
      }
      if (named === args.length) {
        edits.push(call([rename, ...renameOffset()]));
        continue;
      }
      if (named > 0) {
        this.todo(m.index, `${whole}: on a 2D body this is ${f.two}(${body}force, position) in Godot 4 (Godot 3 had (${body}offset, force)), and this call mixes positional and named arguments: rewrite it by hand`);
        continue;
      }
      // A zero offset is dropped with its comma; any other trades places with the force, each in the other's span.
      const offset = cores[f.at]!;
      const force = cores[f.at + 1]!;
      const inner: Edit[] = ZERO_VECTOR.test(args[f.at]!)
        ? [drop(f.at)]
        : [
            { start: offset.start, end: offset.end, text: args[f.at + 1]!, rule: "arguments" },
            { start: force.start, end: force.end, text: args[f.at]!, rule: "arguments" },
          ];
      edits.push(call([rename, ...inner]));
    }
    this.apply(edits, true);
  }

  private moved(): void {
    this.pass("moved", /(?<![\w.])(OS|Engine|JSON)\s*\.\s*(\w+)\b(\s*\()?/g, (m) => {
      const key = `${m[1]}.${m[2]}`;
      const to = MOVED[key];
      if (to) return to.call ? `${to.to}${m[3] ?? ""}` : m[3] ? undefined : to.to;
      const todo = MOVED_TODO[key];
      if (todo) this.todo(m.index, `${key} is gone in Godot 4: use ${todo}`);
      return undefined;
    });
  }

  private attributes(): void {
    // An RPC attribute alone in its section ([Remote]) or among others ([Remote, Export]); only the item is rewritten.
    const rpc = /^(?:Godot\s*\.\s*)?(Remote|RemoteSync|Sync|Puppet|Slave|PuppetSync|Master|MasterSync)(?:Attribute)?$/;
    this.pass("rpc", /(?<=(?:^|[;{}\]\n])[ \t]*)\[([^[\]]*)\]/g, (m, code) => {
      const items: { start: number; end: number }[] = [];
      let depth = 0;
      let start = m.index + 1;
      for (let i = start; i < m.index + m[0].length - 1; i++) {
        if (code[i] === "(") depth++;
        else if (code[i] === ")") depth--;
        else if (code[i] === "," && depth === 0) {
          items.push({ start, end: i });
          start = i + 1;
        }
      }
      items.push({ start, end: m.index + m[0].length - 1 });
      const found = items.map((item) => ({ ...item, name: rpc.exec(code.slice(item.start, item.end).trim())?.[1] })).filter((item) => item.name !== undefined);
      if (found.length === 0) return undefined;
      // Godot 3 put these on fields and properties too (for rset); Godot 4's [Rpc] is for methods only.
      const target = attributeTarget(code, m.index + m[0].length);
      // From the source: `code` has the strings of the section's other attributes blanked out.
      const original = this.source.slice(m.index, m.index + m[0].length);
      let text = original;
      for (const item of found.reverse()) {
        const name = item.name!;
        if (target === "member") {
          this.todo(m.index, `[${name}] on a field or property is gone in Godot 4, and [Rpc] is for methods only: synchronise it with a MultiplayerSynchronizer, or by an [Rpc] method that sets it`);
          continue;
        }
        const to = RPC_ATTRIBUTES[name];
        if (to === undefined) this.todo(m.index, `[${name}] is gone in Godot 4: use [Rpc] and check IsMultiplayerAuthority() in the method`);
        else if (target === undefined) this.todo(m.index, `[${name}] is [${to}] in Godot 4 on a method; on a field or property, synchronise it with a MultiplayerSynchronizer instead`);
        if (to === undefined || target === undefined) continue;
        const lead = /^\s*/.exec(code.slice(item.start, item.end))![0].length;
        const from = item.start - m.index + lead;
        text = `${text.slice(0, from)}${to}${text.slice(from + code.slice(item.start, item.end).trim().length)}`;
      }
      return text === original ? undefined : text;
    });
    this.pass("export", /\bPropertyHint\s*\.\s*(Layers2dRender|Layers2dPhysics|Layers3dRender|Layers3dPhysics)\b/g, (m) => `PropertyHint.${HINTS[m[1]!]}`);
    // ExpRange is Range with "exp" in the hint string.
    const masked = maskCSharp(this.source);
    const edits: Edit[] = [];
    const exp = /\bPropertyHint\s*\.\s*ExpRange\s*,\s*(?=")/g;
    for (let m = exp.exec(masked.code); m; m = exp.exec(masked.code)) {
      const literal = masked.literals.get(m.index + m[0].length);
      if (!literal) continue;
      const at = m.index + m[0].indexOf("ExpRange");
      edits.push({ start: at, end: at + "ExpRange".length, text: "Range", rule: "export" });
      edits.push({ start: literal.end, end: literal.end, text: ",exp", rule: "export" });
    }
    // Insertions before the closing quote: apply by hand, from the end.
    for (const e of edits.sort((a, b) => b.start - a.start)) {
      if (e.start !== e.end) this.changes.push({ line: this.lineOf(e.start), rule: e.rule, from: "PropertyHint.ExpRange", to: 'PropertyHint.Range with ",exp"' });
      this.source = this.source.slice(0, e.start) + e.text + this.source.slice(e.end);
    }
    this.pass("export", /\bPropertyHint\s*\.\s*Length\b/g, (m) => {
      this.todo(m.index, "PropertyHint.Length is gone in Godot 4: use PropertyHint.Range");
      return undefined;
    });
  }

  private renames(): void {
    this.pass("class", /\bGodot\s*\.\s*Object\b/g, () => "GodotObject");
    const code = maskCSharp(this.source).code;
    // `Object` is Godot's where only Godot is imported (with System too it was ambiguous, and had to be written out).
    if (/\busing\s+Godot\s*;/.test(code) && !/\busing\s+System\s*;/.test(code)) this.pass("class", /(?<![\w.@])Object\b(?!\s*\.\s*(Equals|ReferenceEquals)\b)/g, () => "GodotObject");
    this.pass("rename", /\.\s*Instance\s*\(\s*\)/g, () => ".Instantiate()");
    this.pass("class", /(?<![\w.@])(?:(Godot\s*\.\s*))?([A-Z]\w*)\b/g, (m, masked) => {
      const name = m[2]!;
      const to = this.classes.get(name);
      if (!to) return undefined;
      // `Area = 3`, `Print(Area)`: a member of that name, not the class. Only where a type can stand.
      return m[1] || typePosition(masked, m.index, m.index + m[0].length) ? `${m[1] ?? ""}${to}` : undefined;
    });
    this.pass("rename", /(?<=\.\s*|(?<![\w.@]))([A-Z_]\w*)(?=\s*(<[^<>()]*>)?\s*\()/g, (m) => this.functions.get(m[1]!));
    this.pass("rename", /(?<=\.\s*)([A-Z]\w*)\b(?!\s*[(<])/g, (m) => this.properties.get(m[1]!));
    // A property of the class itself, written without `this.`: only where it is read or assigned (a type of that name
    // is followed by a name), and not a member this file declares.
    const declared = new Set(allClasses(outlineCSharp(this.source)).flatMap((c) => [...c.members.map((x) => x.name), ...c.methods.map((x) => x.name)]));
    this.pass("rename", /(?<![\w.@])([A-Z]\w*)\b(?=\s*(?:[+\-*/%]?=(?!=)|\.|;|\)|,|[+\-*/]))/g, (m, masked) => {
      const to = this.properties.get(m[1]!);
      if (!to || declared.has(m[1]!) || this.ctx.classes.has(m[1]!)) return undefined;
      // `new Translation()`, `Translation.Something` on the Godot 4 class of that name, a declaration or a type argument.
      if (/(\bnew|<|:|\bas|\bis)\s*$/.test(masked.slice(Math.max(0, m.index - 8), m.index))) return undefined;
      return to;
    });
    this.pass("rename", /(?<![\w.])(KeyList|ButtonList)\s*\./g, (m) => (m[1] === "KeyList" ? "Key." : "MouseButton."));
  }

  /** The type a variable of this file was declared with: `PathFollow2D x`, `x = GetNode<PathFollow2D>(...)`, `x = new PathFollow2D()`. */
  private declaredType(code: string, name: string): string | undefined {
    const n = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // Also a qualified type (Godot.Collections.Dictionary x) and a generic one (Dictionary<string, int> x): the last name counts.
    const typed = new RegExp(`(?<![\\w.])(?:[A-Za-z_]\\w*\\s*\\.\\s*)*([A-Z]\\w*)(?:\\s*<[^;(){}]*>)?\\s+${n}\\s*[=;,)]`).exec(code);
    if (typed) return typed[1];
    const assigned = new RegExp(`(?<![\\w.])${n}\\s*=\\s*(?:\\(\\s*([A-Z]\\w*)\\s*\\)|(?:[\\w.()]*\\.)?GetNode(?:OrNull)?\\s*<\\s*([A-Z]\\w*)\\s*>|new\\s+([A-Z]\\w*)\\b|[^;=]*\\bas\\s+([A-Z]\\w*)\\s*;)`).exec(code);
    return assigned ? (assigned[1] ?? assigned[2] ?? assigned[3] ?? assigned[4]) : undefined;
  }

  /**
   * The type of the value before the `.` that ends at `offset`, where this file says it: a variable or field declared
   * here (declaredType), `value` in a property's setter (the property's type), or a chain `a.b` (the type of member b
   * on the type of a, from the project's own classes).
   */
  private receiverType(code: string, offset: number, depth = 0): string | undefined {
    const before = code.slice(0, offset);
    const dot = /\.\s*$/.exec(before);
    if (!dot || depth > 6) return undefined;
    const head = before.slice(0, dot.index);
    const ident = /([A-Za-z_]\w*)\s*$/.exec(head);
    if (!ident) return undefined;
    const name = ident[1]!;
    const start = head.length - ident[0].length;
    // A chain: a.b.x is the field x of member b of a.
    if (/\.\s*$/.test(head.slice(0, start))) {
      const owner = this.receiverType(code, start, depth + 1);
      return owner ? this.ctx.memberTypes.get(owner)?.get(name) : undefined;
    }
    if (name === "value") {
      // The nearest property header above: `public Vector3 Row0` ... `set { x.x = value.x; }`.
      for (const line of head.split("\n").reverse().slice(0, 40)) {
        const property = /^\s*(?:(?:public|private|protected|internal|static|override|virtual|new)\s+)*([A-Z]\w*)\s+[A-Z]\w*\s*(?:\{|$)/.exec(line);
        if (property) return property[1];
        if (/\(.*\)\s*\{?\s*$/.test(line) && !/\bset\b|\bget\b/.test(line)) break;
      }
      return undefined;
    }
    return this.declaredType(code, name);
  }

  /**
   * MoveAndCollide(motion, infiniteInertia, excludeRaycastShapes, testOnly) in Godot 3 is MoveAndCollide(motion, testOnly)
   * in Godot 4: the two flags that are gone are dropped, and testOnly keeps its value. Only for literal true/false.
   */
  private moveAndCollide(): void {
    const code = maskCSharp(this.source).code;
    const edits: Edit[] = [];
    for (const m of code.matchAll(/(?<![\w])MoveAndCollide\s*\(/g)) {
      const a = this.args(code, m.index + m[0].length - 1);
      if (!a || a.list.length < 2) continue;
      const arg = (i: number) => this.source.slice(a.list[i]!.start, a.list[i]!.end).trim();
      if (!a.list.slice(1).every((_, i) => /^(true|false)$/.test(arg(i + 1)))) continue;
      edits.push({ start: a.list[0]!.start, end: a.close, text: a.list.length >= 4 && arg(3) === "true" ? `${arg(0)}, true` : arg(0), rule: "rename" });
    }
    this.apply(edits);
  }

  /** Godot 3's Texture was the 2D texture: where it is a type (a declaration, a generic argument, a cast) it is Texture2D. */
  private textures(): void {
    if (this.ctx.classes.has("Texture")) return;
    const to = () => "Texture2D";
    this.pass("class", /(?<![\w.])Texture(?=\s+[A-Za-z_@]\w*\s*[;=,)])/g, to);
    this.pass("class", /(?<=<\s*)Texture(?=\s*>)/g, to);
    this.pass("class", /(?<=\(\s*)Texture(?=\s*\)\s*[A-Za-z_(])/g, to);
  }

  /** Members renamed or removed on one class: `follow.Offset` is Progress on a PathFollow2D only. */
  private typedMembers(): void {
    const members = new Set([...Object.values(TYPED_RENAMES), ...Object.values(TYPED_TODO)].flatMap((m) => Object.keys(m)));
    const classes = [...new Set([...Object.keys(TYPED_RENAMES), ...Object.keys(TYPED_TODO)])];
    const code = maskCSharp(this.source).code;
    const mentioned = classes.filter((c) => new RegExp(`\\b${c}\\b`).test(code));
    if (!mentioned.length) return;
    // sprite.Playing = true is sprite.Play(), where the sprite is declared here.
    this.pass("rename", /(?<![\w.])(\w+)(\s*\.\s*)Playing\s*=\s*(true|false)\s*(?=;)/g, (m, masked) => (/^AnimatedSprite[23]D$/.test(this.declaredType(masked, m[1]!) ?? "") ? `${m[1]}${m[2]}${m[3] === "true" ? "Play" : "Stop"}()` : undefined));
    this.pass("rename", new RegExp(`(?<![\\w.])(\\w+)(\\s*\\.\\s*)(${[...members].join("|")})\\b(?!\\s*\\()`, "g"), (m, masked) => {
      const [, receiver, dot, member] = m;
      const type = this.declaredType(masked, receiver!);
      const to = type ? TYPED_RENAMES[type]?.[member!] : undefined;
      if (to) return `${receiver}${dot}${to}`;
      const todo = type ? TYPED_TODO[type]?.[member!] : undefined;
      if (todo) this.todo(m.index, todo);
      else if (!type) {
        // The receiver's type is not declared here: say what it would be on the classes this file uses.
        const maybe = mentioned.flatMap((c) => (TYPED_RENAMES[c]?.[member!] ? [`${c}.${member} is ${TYPED_RENAMES[c]![member!]}`] : TYPED_TODO[c]?.[member!] ? [TYPED_TODO[c]![member!]!] : []));
        if (maybe.length) this.todo(m.index, `${receiver}.${member}: if ${receiver} is one of these, ${maybe.join("; ")}`);
      }
      return undefined;
    });
  }

  /** Godot's untyped Dictionary and Array hold Variant in Godot 4, and so does what Call() returns. */
  private variants(): void {
    const code = maskCSharp(this.source).code;
    const godotCollections = /\busing\s+Godot\s*\.\s*Collections\s*;/.test(code) && !/\busing\s+System\s*\.\s*Collections\s*\.\s*Generic\s*;/.test(code);
    const qualified = /\bGodot\s*\.\s*Collections\s*\.\s*(Dictionary|Array)\b/.test(code);
    if (!godotCollections && !qualified && !/\.\s*Call\s*\(/.test(code)) return;
    // dict.Contains(key) is ContainsKey, where the receiver is declared here as Godot's Dictionary.
    this.pass("rename", /(?<![\w.])(\w+)(\s*\.\s*)Contains(?=\s*\()/g, (m, masked) => {
      const declared = new RegExp(`(?<![\\w.])((?:Godot\\s*\\.\\s*Collections\\s*\\.\\s*)?)Dictionary\\s+${m[1]}\\s*[=;,)]`).exec(masked);
      return declared && (declared[1] || godotCollections) ? `${m[1]}${m[2]}ContainsKey` : undefined;
    });
    const now = maskCSharp(this.source).code;
    const each = (re: RegExp, message: string) => {
      for (let m = re.exec(now); m; m = re.exec(now)) this.todo(m.index, message);
    };
    if (godotCollections || qualified) {
      each(/\bswitch\s*\(\s*\w+\s*\)/g, "if this switches on an element or key of a Godot collection, that is a Variant in Godot 4 and the cases do not compile: cast it first, switch ((string)key)");
      each(/\(\s*(?!string\b|int\b|long\b|float\b|double\b|bool\b|uint\b|ulong\b|short\b|byte\b)[A-Z]\w*\??\s*\)\s*\w+\s*\[/g, "an element of a Godot collection is a Variant in Godot 4: a cast to an enum needs the number first, (TheEnum)(int)element; a Godot object comes out with element.As<T>()");
      each(/\w\s*\[[^\]\n]*\]\s+(?:as|is)\s+[A-Za-z_]/g, "an element of a Godot collection is a Variant in Godot 4: `as` and `is` do not work on it, use element.As<T>() or check element.VariantType");
    }
    each(/\.\s*Call(?:Deferred)?\s*\([^;]*\)\s*as\s+[A-Za-z_]/g, "Call() returns a Variant in Godot 4: `as` does not work on it, use .As<T>() (or .AsBool(), .AsInt32()...)");
  }

  /** Node.Name is a StringName in Godot 4: a string method on it needs ToString() first (which is harmless on a string). */
  private stringNames(): void {
    this.pass("stringname", /(?<![\w@])Name(?=\s*\.\s*(ToLower|ToUpper|Contains|StartsWith|EndsWith|Split|Replace|Substring|Trim|TrimStart|TrimEnd|IndexOf|LastIndexOf|PadLeft|PadRight|Insert|Remove|Length|BeginsWith|Capitalize|IsValidInteger|ToInt|ToFloat)\b)/g, () => "Name.ToString()");
  }

  /** `velocity.x` is `velocity.X` in Godot 4. Left alone (with a TO DO) for a name the project declares itself. */
  private structFields(): void {
    const fields = new RegExp(`(?<=[\\w)\\]>]\\s*\\.\\s*)(${STRUCT_FIELDS.join("|")})\\b(?!\\s*\\()`, "g");
    this.pass("field", fields, (m, code) => {
      const name = m[1]!;
      if (this.ctx.lowerMembers.has(name)) {
        // The project has a member of that name too: only a receiver declared here as a Godot struct is certain.
        const type = this.receiverType(code, m.index);
        if (type && GODOT_STRUCTS.has(type)) return name[0]!.toUpperCase() + name.slice(1);
        this.todo(m.index, `.${name} is .${name[0]!.toUpperCase()}${name.slice(1)} in Godot 4 when this is a Godot struct (Vector2, Vector3, Color, Transform...); the project also has a member "${name}" of its own and the type is not declared in this file, so it was not rewritten`);
        return undefined;
      }
      return name[0]!.toUpperCase() + name.slice(1);
    });
  }

  private leftovers(): void {
    const code = maskCSharp(this.source).code;
    const each = (re: RegExp, message: string | ((m: RegExpExecArray) => string)) => {
      for (let m = re.exec(code); m; m = re.exec(code)) this.todo(m.index, typeof message === "string" ? message : message(m));
    };
    each(/\b(RpcUnreliable|RpcUnreliableId|Rset|RsetId|RsetUnreliable|RsetUnreliableId|RsetConfig|RpcConfig)\s*\(/g, (m) =>
      /^Rset/.test(m[1]!)
        ? `${m[1]}() is gone in Godot 4: properties are synchronised with a MultiplayerSynchronizer, or by an [Rpc] method that sets them`
        : `${m[1]}() is gone in Godot 4: mark the method [Rpc(TransferMode = MultiplayerPeer.TransferModeEnum.Unreliable)] and call Rpc()`,
    );
    each(/\bnew\s+(File|Directory)\s*\(/g, (m) => `new ${m[1]}() is gone in Godot 4: use ${m[1] === "File" ? "FileAccess.Open(path, mode)" : "DirAccess.Open(path)"}`);
    each(/\bGetTree\s*\(\s*\)\s*\.\s*(SetScreenStretch|RefuseNewNetworkConnections|SetAutoAcceptQuit|SetQuitOnGoBack)\b/g, (m) => `SceneTree.${m[1]} is gone in Godot 4: see the Window (GetWindow()) and the project settings`);
    each(/\bJoystickList\s*\./g, "JoystickList is split in Godot 4: JoyButton and JoyAxis");
    each(/(?<![\w])MoveAndSlide\s*\(\s*(?!\))/g, "MoveAndSlide() takes no arguments in Godot 4: set Velocity (and UpDirection) first, call MoveAndSlide(), and read Velocity afterwards");
    each(/(?<![\w])MoveAndSlideWithSnap\s*\(/g, "MoveAndSlideWithSnap() is gone in Godot 4: set Velocity and FloorSnapLength, then call MoveAndSlide()");
    each(/(?<![\w])MoveAndCollide\s*\([^;]*?,\s*(?!true\b|false\b)[^,;)]+,/g, "MoveAndCollide() is (motion, testOnly = false, safeMargin = 0.08f, recoveryAsCollision = false, maxCollisions = 1) in Godot 4: check the arguments");
    // Elements of the untyped collections are Variant now.
    const collection = /\b(?:Godot\s*\.\s*)?Collections\s*\.\s*(Dictionary|Array)\b(?!\s*<)/.exec(code);
    if (collection) {
      this.todo(
        collection.index,
        `Godot.Collections.${collection[1]} holds Variant in Godot 4: \`x as T\`, \`x is T y\` and \`switch\` on an element do not compile (use element.As<T>() or a cast), Dictionary.Contains is ContainsKey, and a C# object that is not a Godot type cannot be stored`,
      );
    }
    each(/\byield\s+return\b|\bGDScriptFunctionState\b/g, "check this coroutine: GDScriptFunctionState is gone in Godot 4 (await ToSignal(...) still works)");
    each(/\bInputEventMouseButton\b[^;]*\.ButtonIndex\s*==\s*\(int\)/g, "ButtonIndex is a MouseButton in Godot 4: compare with MouseButton.Left without the cast");
    each(/\bVisualServer\b|\bPhysics2DServer\b|\bPhysicsServer\b(?!2D|3D)/g, "a server singleton that the rename table did not cover: check its Godot 4 name (RenderingServer, PhysicsServer2D, PhysicsServer3D)");
  }
}

/**
 * Rewrites one C# source from Godot 3 to Godot 4 where that is mechanical, and lists what is left to do by hand.
 * `godot3Project`: the project is still Godot 3's, so a TO DO that only holds for Godot 3 code is given even where nothing
 * else in the file is Godot 3 any more.
 */
export function migrateCSharp(source: string, api: GodotApi, ctx: CSharpMigrationContext = csharpMigrationContext([source]), options: { godot3Project?: boolean } = {}): ScriptMigration {
  return new CSharpMigrator(api, source, ctx, options.godot3Project === true).migrate();
}

/**
 * The project file: the Godot 3 SDK and target framework become the ones a new Godot 4 C# project has (see
 * csprojText in src/scaffold/project.ts). A project file that is not in the SDK style (Godot 3.0 to 3.2.2 wrote the
 * long MSBuild form) is left alone, with a TO DO.
 */
export function migrateCsproj(text: string, sdk: string, framework: string): ScriptMigration {
  const changes: Change[] = [];
  const left: Leftover[] = [];
  const lines = text.split("\n");
  const lineOf = (re: RegExp) => Math.max(1, lines.findIndex((l) => re.test(l)) + 1);
  const sdkMatch = /<Project\s+Sdk="Godot\.NET\.Sdk\/([^"]+)"/.exec(text);
  if (!sdkMatch) {
    if (/<Project\b[^>]*ToolsVersion=|<Reference\s+Include="GodotSharp"/.test(text)) {
      left.push({ line: 1, message: `this project file is in the old MSBuild form of Godot 3.0 to 3.2: replace it with an SDK-style one (<Project Sdk="${sdk}"> with <TargetFramework>${framework}</TargetFramework> and <EnableDynamicLoading>true</EnableDynamicLoading>), which Godot 4 makes with Project > Tools > C# > Create C# solution` });
    }
    return { code: text, changes, left };
  }
  if (Number(/^(\d+)/.exec(sdkMatch[1]!)?.[1]) >= 4) return { code: text, changes, left };
  let code = text;
  const replace = (re: RegExp, to: string, rule: string) => {
    const m = re.exec(code);
    if (!m || m[0] === to) return;
    changes.push({ line: lineOf(re), rule, from: m[0], to });
    code = code.replace(re, to);
  };
  replace(/<Project\s+Sdk="Godot\.NET\.Sdk\/[^"]+"/, `<Project Sdk="${sdk}"`, "sdk");
  if (/<TargetFramework>[^<]*<\/TargetFramework>/.test(code)) replace(/<TargetFramework>[^<]*<\/TargetFramework>/, `<TargetFramework>${framework}</TargetFramework>`, "framework");
  else left.push({ line: 1, message: `add <TargetFramework>${framework}</TargetFramework> to the PropertyGroup` });
  if (!/<EnableDynamicLoading>/.test(code)) {
    const m = /^([ \t]*)<TargetFramework>[^<]*<\/TargetFramework>[ \t]*\r?$/m.exec(code);
    if (m) {
      const eol = m[0].endsWith("\r") ? "\r" : "";
      const added = `${m[1]}<EnableDynamicLoading>true</EnableDynamicLoading>`;
      changes.push({ line: lineOf(/<TargetFramework>/), rule: "framework", from: "", to: added.trim() });
      code = code.replace(m[0], `${m[0].replace(/\r$/, "")}${eol}\n${added}${eol}`);
    }
  }
  // Godot 3 needed these for its own build; the Godot 4 SDK brings what it needs.
  for (const m of text.matchAll(/<PackageReference\s+Include="(Microsoft\.NETFramework\.ReferenceAssemblies|Godot\.NET\.Sdk)"[^>]*\/?>/g)) {
    left.push({ line: text.slice(0, m.index).split("\n").length, message: `remove the reference to ${m[1]}: the Godot 4 SDK does not use it` });
  }
  if (/<LangVersion>/.test(code)) left.push({ line: lineOf(/<LangVersion>/), message: `check <LangVersion>: ${framework} has a newer C# than Godot 3's Mono, and Godot 4's generators need C# 10 or later` });
  return { code, changes, left };
}
