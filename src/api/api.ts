import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type {
  ApiClass,
  ApiConstant,
  ApiData,
  ApiEntry,
  ApiMember,
  ApiMethod,
  ApiParam,
  EntryKind,
  EnumInfo,
  ApiShaderType,
} from "./types.js";
import { apiVersions, dataFor, minorOf } from "./versions.js";
import { forceRename, functionRename, propertyRename, signalRename } from "./renames.js";

const DATA_URL = new URL("../../data/godot-api.json.gz", import.meta.url);

/** Scopes that hold global functions, constants, singletons and annotations. */
export const GLOBAL_SCOPES = ["@GlobalScope", "@GDScript"];

export interface Rename {
  kind: "class" | "function" | "property" | "signal" | "constant" | "type" | "shader name";
  from: string;
  to: string;
  /** What else changed with the name (a force call's arguments and lifetime in 2D). */
  note?: string;
}

export interface LookupResult {
  query: string;
  entries: ApiEntry[];
  /** Set when the name is a Godot 3 name that was renamed in Godot 4. */
  renamed?: Rename;
  /** Close names when nothing matched. */
  suggestions: string[];
  /** Shader answers: a shader built-in, or what a shader type (or one of its functions) offers (`shader:spatial.fragment`). */
  shader?: ShaderAnswer;
}

/** Where a shader built-in exists: `spatial fragment: vec3`, `spatial light: const vec3`. */
export interface ShaderPlace {
  type: string;
  /** Processor function, or "global"/"constants" for names every function of the type sees. */
  function: string;
  dataType: string;
}

export type ShaderAnswer =
  | { kind: "builtin"; name: string; places: ShaderPlace[] }
  | { kind: "type"; type: string; function?: string; builtins: { name: string; function: string; dataType: string }[]; renderModes: string[]; stage: string[] };

export interface SearchHit extends ApiEntry {
  score: number;
}

const loaded = new Map<string, GodotApi>();

export class GodotApi {
  /** The exact release, e.g. "4.7.2-stable". */
  readonly version: string;
  /** Its minor release, e.g. "4.7". */
  readonly minor: string;
  readonly classes: Map<string, ApiClass>;
  private readonly lower = new Map<string, string>();
  private index?: { entry: ApiEntry; name: string; full: string; keywords: string; text: string; editor: boolean }[];

  constructor(readonly data: ApiData) {
    this.version = data.godot;
    this.minor = minorOf(data.godot) ?? data.godot;
    this.classes = new Map(data.classes.map((c) => [c.name, c]));
    for (const name of this.classes.keys()) this.lower.set(name.toLowerCase(), name);
  }

  /**
   * The bundled class reference: of the newest release, or of an older Godot 4 minor release ("4.5"). Throws for a
   * release that is not bundled. Cached after the first call.
   */
  static load(minor?: string): GodotApi {
    let newest = loaded.get("");
    if (!newest) {
      newest = new GodotApi(JSON.parse(gunzipSync(readFileSync(DATA_URL)).toString("utf8")) as ApiData);
      loaded.set("", newest);
    }
    if (minor === undefined || minor === newest.minor) return newest;
    let older = loaded.get(minor);
    if (!older) loaded.set(minor, (older = new GodotApi(dataFor(newest.data, minor))));
    return older;
  }

  /** The Godot 4 minor releases whose class reference is bundled, newest first. */
  static releases(): string[] {
    return [GodotApi.load().minor, ...Object.keys(apiVersions().patches)];
  }

  /**
   * The class reference a project is checked against: the one of the version in its project.godot. The newest one when
   * the project names no version, a Godot 3 one, or one newer than what is bundled.
   */
  static forProject(version: string | undefined): GodotApi {
    const minor = minorOf(version);
    return GodotApi.load(minor && GodotApi.releases().includes(minor) ? minor : undefined);
  }

  getClass(name: string): ApiClass | undefined {
    return this.classes.get(name) ?? this.classes.get(this.lower.get(name.toLowerCase()) ?? "");
  }

  /** The class and its ancestors, nearest first. */
  ancestors(name: string): ApiClass[] {
    const known = this.ancestorCache.get(name);
    if (known) return known;
    const out: ApiClass[] = [];
    let cls = this.getClass(name);
    while (cls && out.length < 64) {
      out.push(cls);
      cls = cls.inherits ? this.classes.get(cls.inherits) : undefined;
    }
    this.ancestorCache.set(name, out);
    return out;
  }

  inheritsFrom(name: string, base: string): boolean {
    return this.ancestors(name).some((c) => c.name === base);
  }

  // Lookups a review makes thousands of times, kept per class (the API never changes after it is loaded).
  private readonly enumCache = new Map<ApiClass, EnumInfo[]>();
  private readonly ownIndex = new Map<ApiClass, Map<string, ApiEntry[]>>();
  private readonly ancestorCache = new Map<string, ApiClass[]>();
  private readonly memberCache = new Map<string, ApiEntry[]>();

  enums(cls: ApiClass): EnumInfo[] {
    const known = this.enumCache.get(cls);
    if (known) return known;
    const groups = new Map<string, EnumInfo>();
    for (const c of cls.constants ?? []) {
      if (!c.enum) continue;
      const info = groups.get(c.enum) ?? { name: c.enum, bitfield: c.bitfield === true, values: [] };
      info.values.push(c);
      groups.set(c.enum, info);
    }
    const list = [...groups.values()];
    this.enumCache.set(cls, list);
    return list;
  }

  /** Members called `name` that are defined on the class itself (not inherited). */
  ownMembers(cls: ApiClass, name: string): ApiEntry[] {
    let index = this.ownIndex.get(cls);
    if (!index) {
      const built = new Map<string, ApiEntry[]>();
      const add = (kind: EntryKind, item: ApiEntry["item"] & { name: string }) => {
        const list = built.get(item.name);
        const entry: ApiEntry = { kind, owner: cls.name, name: item.name, item };
        if (list) list.push(entry);
        else built.set(item.name, [entry]);
      };
      for (const m of cls.methods ?? []) add("method", m);
      for (const m of cls.members ?? []) add("property", m);
      for (const s of cls.signals ?? []) add("signal", s);
      for (const c of cls.constants ?? []) add("constant", c);
      for (const e of this.enums(cls)) add("enum", e);
      for (const a of cls.annotations ?? []) add("annotation", a);
      for (const t of cls.themeItems ?? []) add("theme_item", t);
      this.ownIndex.set(cls, built);
      index = built;
    }
    return [...(index.get(name) ?? [])];
  }

  /**
   * Finds a member on a class or its ancestors; the nearest definition wins.
   * Theme items only match when no method, property, signal or constant does,
   * because code cannot reach them as members (Button has both a `pressed`
   * signal and a `pressed` stylebox).
   */
  member(className: string, name: string): ApiEntry[] {
    const key = `${className}\u0000${name}`;
    const known = this.memberCache.get(key);
    if (known) return [...known];
    const found = this.findMember(className, name);
    this.memberCache.set(key, found);
    return [...found];
  }

  private findMember(className: string, name: string): ApiEntry[] {
    const chain = this.ancestors(className);
    for (const cls of chain) {
      const found = this.ownMembers(cls, name).filter((e) => e.kind !== "theme_item");
      if (found.length) return found.map((e) => this.withOverriddenDoc(e));
    }
    for (const cls of chain) {
      const found = this.ownMembers(cls, name);
      if (found.length) return found;
    }
    return [];
  }

  /**
   * A property a class overrides (Label.mouse_filter, with its own default) has no description of its own in Godot's
   * reference: it gets the one of the class it overrides, keeping its own default.
   */
  private withOverriddenDoc(entry: ApiEntry): ApiEntry {
    const item = entry.item as ApiMember;
    if (entry.kind !== "property" || !item.overrides || item.description) return entry;
    const base = this.ancestors(item.overrides)
      .flatMap((c) => this.ownMembers(c, item.name))
      .find((e) => e.kind === "property" && (e.item as ApiMember).description)?.item as ApiMember | undefined;
    if (!base) return entry;
    return { ...entry, item: { ...item, description: base.description, ...(base.keywords && !item.keywords ? { keywords: base.keywords } : {}) } };
  }

  hasMethod(className: string, name: string): boolean {
    return this.ancestors(className).some((c) => c.methods?.some((m) => m.name === name));
  }

  /** A global function such as `lerp` or `preload`. */
  globalFunction(name: string): ApiMethod | undefined {
    for (const scope of GLOBAL_SCOPES) {
      const found = this.classes.get(scope)?.methods?.find((m) => m.name === name);
      if (found) return found;
    }
    return undefined;
  }

  /** True when @GlobalScope or @GDScript defines a member with exactly this name. */
  private globalNamed(name: string): boolean {
    return GLOBAL_SCOPES.some((scope) => {
      const scopeClass = this.classes.get(scope);
      return scopeClass !== undefined && this.ownMembers(scopeClass, name).length > 0;
    });
  }

  private readonly globalOwnerCache = new Map<string, readonly string[]>();

  /**
   * Which of `@GlobalScope` and `@GDScript` a bare name resolves to (`lookup(name)`, kept per name: a review asks for
   * the same names thousands of times and each lookup walks every class).
   */
  globalOwners(name: string): readonly string[] {
    let owners = this.globalOwnerCache.get(name);
    if (!owners) {
      owners = [...new Set(this.lookup(name).entries.map((e) => e.owner).filter((o) => GLOBAL_SCOPES.includes(o)))];
      this.globalOwnerCache.set(name, owners);
    }
    return owners;
  }

  /** Every class that defines a method with this name. */
  classesWithMethod(name: string): string[] {
    return [...this.classes.values()].filter((c) => c.methods?.some((m) => m.name === name)).map((c) => c.name);
  }

  /** Looks up `Class`, `Class.member`, `Class.Enum.VALUE`, `@annotation`, `shader:type[.function]` or a bare name. */
  lookup(rawQuery: string): LookupResult {
    const query = rawQuery.trim().replace(/\(\)$/, "");
    const result: LookupResult = { query, entries: [], suggestions: [] };
    if (/^shader:/i.test(query)) return this.shaderLookup(query.slice(7).trim(), result);
    const dot = query.indexOf(".");

    if (dot > 0) {
      const className = query.slice(0, dot);
      const memberName = query.slice(dot + 1);
      const cls = this.getClass(className);
      if (!cls) {
        const global = this.globalEnumLookup(query);
        if (global) return { ...result, ...global };
        result.renamed = this.renamedClass(className);
        result.suggestions = this.closeClassNames(className);
        return result;
      }
      // Property names may contain dots (EditorSettings); otherwise `Enum.VALUE`.
      result.entries = this.member(cls.name, memberName);
      const lastDot = memberName.lastIndexOf(".");
      let enumSuggestions: string[] | undefined;
      if (result.entries.length === 0 && lastDot > 0) {
        const valueName = memberName.slice(lastDot + 1);
        const enumEntry = this.member(cls.name, memberName.slice(0, lastDot)).find((e) => e.kind === "enum");
        if (enumEntry) {
          const values = (enumEntry.item as EnumInfo).values;
          const value = values.find((v) => v.name === valueName);
          if (value) {
            result.entries = [{ kind: "constant", owner: enumEntry.owner, name: value.name, item: value }];
          } else {
            // The enum exists but has no such value: its value names are the suggestions.
            enumSuggestions = closest(valueName, values.map((v) => v.name));
          }
        }
      }
      // Variant.Type.TYPE_INT: Variant is a class, and its Type enum is @GlobalScope's.
      const global = result.entries.length === 0 && !enumSuggestions && !GLOBAL_SCOPES.includes(cls.name) ? this.globalEnumLookup(query) : undefined;
      if (global) {
        result.entries = global.entries;
        if (!global.entries.length) enumSuggestions = global.suggestions;
      }
      if (result.entries.length === 0) {
        result.renamed = this.renamedMember(memberName, cls.name);
        result.suggestions = enumSuggestions ?? this.closeMemberNames(cls.name, memberName);
      }
      return result;
    }

    // A class matched only by case (range -> Range) must not hide a global of that name.
    const cls = this.classes.get(query) ?? (this.globalNamed(query) ? undefined : this.getClass(query));
    if (cls) {
      result.entries = [{ kind: "class", owner: cls.name, name: cls.name, item: cls }];
      return result;
    }

    if (query.startsWith("@")) {
      const annotation = this.classes.get("@GDScript")?.annotations?.find((a) => a.name === query);
      if (annotation) result.entries = [{ kind: "annotation", owner: "@GDScript", name: query, item: annotation }];
      else result.suggestions = closest(query, this.classes.get("@GDScript")?.annotations?.map((a) => a.name) ?? []);
      return result;
    }

    for (const scope of GLOBAL_SCOPES) {
      const scopeClass = this.classes.get(scope);
      if (scopeClass) result.entries.push(...this.ownMembers(scopeClass, query));
    }
    if (result.entries.length === 0) {
      for (const c of this.classes.values()) {
        if (GLOBAL_SCOPES.includes(c.name)) continue;
        result.entries.push(...this.ownMembers(c, query));
      }
    }
    if (result.entries.length === 0) {
      const places = this.shaderBuiltin(query);
      if (places.length) {
        result.shader = { kind: "builtin", name: query, places };
        return result;
      }
      result.renamed = this.renamedClass(query) ?? this.renamedMember(query) ?? this.renamedShader(query);
      result.suggestions = closest(query, [...this.classes.keys()]);
    }
    return result;
  }

  /**
   * A global enum or one of its values, written without the scope as GDScript does: `Key.KEY_A`, `Error.OK`,
   * `Variant.Type`. When the enum is there and the value is not, no entries and the enum's values as suggestions.
   */
  private globalEnumLookup(query: string): Pick<LookupResult, "entries" | "suggestions"> | undefined {
    const head = query.slice(0, query.lastIndexOf("."));
    for (const scope of GLOBAL_SCOPES) {
      const scopeClass = this.classes.get(scope);
      if (!scopeClass) continue;
      const found = this.lookup(`${scope}.${query}`);
      const entries = found.entries.filter((e) => e.kind === "enum" || (e.kind === "constant" && (e.item as ApiConstant).enum !== undefined));
      if (entries.length) return { entries, suggestions: [] };
      if (this.ownMembers(scopeClass, head).some((e) => e.kind === "enum")) return { entries: [], suggestions: found.suggestions };
    }
    return undefined;
  }

  /** The shader types Godot 4.7 has (spatial, canvas_item, particles, sky, fog, texture_blit). */
  shaderTypes(): string[] {
    return Object.keys(this.data.shaders ?? {});
  }

  shaderType(name: string): ApiShaderType | undefined {
    return Object.hasOwn(this.data.shaders ?? {}, name) ? this.data.shaders![name] : undefined;
  }

  /** Every shader type and function where a built-in with this exact name exists. */
  shaderBuiltin(name: string): ShaderPlace[] {
    const out: ShaderPlace[] = [];
    for (const [type, data] of Object.entries(this.data.shaders ?? {})) {
      for (const [fn, info] of Object.entries(data.functions)) {
        const dataType = Object.hasOwn(info.builtins, name) ? info.builtins[name] : undefined;
        if (dataType) out.push({ type, function: fn, dataType });
      }
    }
    return out;
  }

  /** A Godot 3 shader name (built-in, hint or render mode) and its Godot 4 name. */
  renamedShader(name: string): Rename | undefined {
    const to = ownRename(this.data.renames.shaders, name);
    return to ? { kind: "shader name", from: name, to } : undefined;
  }

  private shaderLookup(query: string, result: LookupResult): LookupResult {
    const [type = "", fn] = query.split(".");
    const data = this.shaderType(type);
    if (!data) {
      const places = this.shaderBuiltin(query);
      if (places.length) result.shader = { kind: "builtin", name: query, places };
      else {
        result.renamed = this.renamedShader(query);
        result.suggestions = closest(type, this.shaderTypes());
      }
      return result;
    }
    if (fn !== undefined && !Object.hasOwn(data.functions, fn)) {
      result.suggestions = closest(fn, Object.keys(data.functions).filter((f) => data.functions[f]!.main));
      return result;
    }
    const scopes = fn ? ["global", "constants", fn] : Object.keys(data.functions);
    const builtins = scopes.flatMap((f) =>
      Object.entries(data.functions[f]?.builtins ?? {}).map(([name, dataType]) => ({ name, function: f, dataType })),
    );
    const renderModes = Object.entries(data.renderModes).flatMap(([mode, options]) => (options.length ? options.map((o) => `${mode}_${o}`) : [mode]));
    const stage = [...new Set(scopes.flatMap((f) => data.functions[f]?.stage ?? []))];
    result.shader = { kind: "type", type, ...(fn ? { function: fn } : {}), builtins, renderModes, stage };
    return result;
  }

  renamedClass(name: string): Rename | undefined {
    const r = this.data.renames;
    const fromClasses = ownRename(r.classes, name);
    const to = fromClasses ?? ownRename(r.builtinTypes, name);
    if (to && !this.classes.has(name)) return { kind: fromClasses ? "class" : "type", from: name, to };
    return undefined;
  }

  /**
   * A Godot 3 member name and its Godot 4 name, from Godot's table with the fixes of renames.ts (rect_rotation, tangent,
   * tab_close). A force call (add_force) is renamed by the dimension of `className` when it is given (forceRename).
   */
  renamedMember(name: string, className?: string): Rename | undefined {
    const force = forceRename(name, this.physicsDimension(className));
    if (force) return { kind: "function", from: name, to: force.to, ...(force.note ? { note: force.note } : {}) };
    const r = this.data.renames;
    const table: [Rename["kind"], string | undefined][] = [
      ["function", functionRename(r, name)],
      ["property", propertyRename(r, name)],
      ["signal", signalRename(r, name)],
      ["constant", ownRename(r.constants, name)],
    ];
    for (const [kind, to] of table) if (to) return { kind, from: name, to };
    return undefined;
  }

  /** 2 or 3 for a class (Godot 4 or Godot 3 name) that is a 2D or a 3D physics body, body state or server. */
  physicsDimension(className: string | undefined): 2 | 3 | undefined {
    if (!className) return undefined;
    const r = this.data.renames;
    const name = r.classes && Object.hasOwn(r.classes, className) ? r.classes[className]! : className;
    if (/^PhysicsServer2D(?:Manager|Extension)?$/.test(name)) return 2;
    if (/^PhysicsServer3D(?:Manager|Extension)?$/.test(name)) return 3;
    if (this.inheritsFrom(name, "CollisionObject2D") || this.inheritsFrom(name, "PhysicsDirectBodyState2D")) return 2;
    if (this.inheritsFrom(name, "CollisionObject3D") || this.inheritsFrom(name, "PhysicsDirectBodyState3D")) return 3;
    return undefined;
  }

  closeClassNames(name: string): string[] {
    return closest(name, [...this.classes.keys()]);
  }

  closeMemberNames(className: string, name: string): string[] {
    const names = new Set<string>();
    for (const cls of this.ancestors(className)) {
      for (const list of [cls.methods, cls.members, cls.signals, cls.constants]) {
        for (const item of list ?? []) names.add(item.name);
      }
    }
    return closest(name, [...names]);
  }

  /** Ranked search over names, keywords and descriptions. */
  search(text: string, limit = 10): SearchHit[] {
    const tokens = text.toLowerCase().split(/[\s._]+/).filter(Boolean);
    if (tokens.length === 0) return [];
    const needle = text.toLowerCase().trim();
    const hits: SearchHit[] = [];
    for (const row of this.searchIndex()) {
      let score = 0;
      if (row.name === needle) score = 100;
      else if (row.name.startsWith(needle)) score = 60;
      else if (row.name.includes(needle)) score = 45;
      else if (tokens.length > 1 && row.name.includes(tokens.join("_"))) score = 50;
      else if (tokens.every((t) => row.full.includes(t))) score = 35;
      else if (tokens.every((t) => row.keywords.includes(t))) score = 30;
      else if (tokens.every((t) => row.text.includes(t))) score = 10;
      if (score === 0) continue;
      if (row.entry.kind === "class") score += 5;
      if (row.entry.owner.startsWith("@")) score += 2;
      if (row.editor) score -= 5;
      if ((row.entry.item as { deprecated?: string }).deprecated) score -= 20;
      hits.push({ ...row.entry, score });
    }
    return hits
      .sort((a, b) => b.score - a.score || a.name.length - b.name.length || a.owner.localeCompare(b.owner))
      .slice(0, limit);
  }

  private searchIndex() {
    if (this.index) return this.index;
    const rows: NonNullable<GodotApi["index"]> = [];
    const firstSentence = (s?: string) => (s ?? "").split(/\n|(?<=\.)\s/)[0]!.toLowerCase();
    for (const cls of this.classes.values()) {
      const editor = cls.apiType === "editor" || cls.name.startsWith("Editor");
      rows.push({
        entry: { kind: "class", owner: cls.name, name: cls.name, item: cls },
        name: cls.name.toLowerCase(),
        full: cls.name.toLowerCase(),
        keywords: (cls.keywords ?? "").toLowerCase(),
        text: `${cls.brief ?? ""}`.toLowerCase(),
        editor,
      });
      const add = (kind: EntryKind, item: ApiEntry["item"] & { name: string; keywords?: string; description?: string }) =>
        rows.push({
          entry: { kind, owner: cls.name, name: item.name, item },
          name: item.name.toLowerCase(),
          full: `${cls.name}.${item.name}`.toLowerCase(),
          keywords: (item.keywords ?? "").toLowerCase(),
          text: firstSentence(item.description),
          editor,
        });
      for (const m of cls.methods ?? []) add("method", m);
      for (const m of cls.members ?? []) add("property", m);
      for (const s of cls.signals ?? []) add("signal", s);
      for (const a of cls.annotations ?? []) add("annotation", a);
      for (const c of cls.constants ?? []) add("constant", c);
      for (const e of this.enums(cls)) add("enum", e);
    }
    this.index = rows;
    return rows;
  }
}

/** A rename by its own key only: a plain lookup would also find `constructor` or `toString` on Object.prototype. */
function ownRename(table: Record<string, string> | undefined, name: string): string | undefined {
  return table && Object.hasOwn(table, name) ? table[name] : undefined;
}

/** Formats parameters GDScript-style: `point: Vector2, up: Vector3 = Vector3(0, 1, 0)`. */
export function formatApiParams(params: ApiParam[] = [], vararg = false): string {
  const parts = params.map((p) => `${p.name}: ${p.enum ?? p.type}${p.default !== undefined ? ` = ${p.default}` : ""}`);
  if (vararg) parts.push("...");
  return parts.join(", ");
}

export function formatMethodSignature(method: ApiMethod, owner?: string): string {
  const q = method.qualifiers?.split(" ") ?? [];
  const prefix = [q.includes("static") ? "static " : "", q.includes("virtual") ? "virtual " : ""].join("");
  const name = owner && !owner.startsWith("@") ? `${owner}.${method.name}` : method.name;
  const suffix = q.includes("const") ? " const" : "";
  return `${prefix}${name}(${formatApiParams(method.params, q.includes("vararg"))}) -> ${method.returnEnum ?? method.returns}${suffix}`;
}

/**
 * Up to five names closest to `name` by edit distance (case-insensitive).
 * A name that contains the query, or sits inside it, counts as one edit away, but only for names of
 * at least three letters: `r` sits inside `bright` and says nothing about it.
 */
export function closest(name: string, candidates: string[], max = 5): string[] {
  const target = name.toLowerCase();
  if (!target) return [];
  const limit = Math.max(2, Math.floor(target.length / 3));
  return candidates
    .map((c) => {
      const lower = c.toLowerCase();
      const related = lower.length >= 3 && (lower.includes(target) || target.includes(lower));
      return { c, d: related ? 1 : distance(target, lower, limit) };
    })
    .filter((x) => x.d <= limit)
    .sort((a, b) => a.d - b.d || a.c.length - b.c.length || a.c.localeCompare(b.c))
    .slice(0, max)
    .map((x) => x.c);
}

/**
 * Up to `max` names nearest to `name` by edit distance (case-insensitive), nearest first: the ones
 * at the smallest distance, so `chiar` offers `chair` and not also `car`.
 * A swap of two adjacent letters costs one edit, since `chiar` for `chair` is ordinary typing, and
 * unlike `closest` a name that merely contains the query is not one edit away: `prop` is not a typo
 * of `prop.chiar`. `closest` stays the one for lookups over Godot names, where `set_pos` should
 * find `set_position`.
 */
export function nearest(name: string, candidates: readonly string[], max = 3): string[] {
  const target = name.toLowerCase();
  if (!target) return [];
  const limit = Math.max(2, Math.floor(target.length / 3));
  const scored = candidates
    .map((c) => ({ c, d: typoDistance(target, c.toLowerCase(), limit) }))
    .filter((x) => x.d <= limit);
  if (!scored.length) return [];
  const best = Math.min(...scored.map((x) => x.d));
  return scored
    .filter((x) => x.d === best)
    .sort((a, b) => Math.abs(a.c.length - target.length) - Math.abs(b.c.length - target.length) || a.c.length - b.c.length || a.c.localeCompare(b.c))
    .slice(0, max)
    .map((x) => x.c);
}

/** Levenshtein distance, stopping early once it exceeds `limit`. */
export function distance(a: string, b: string, limit = Number.POSITIVE_INFINITY): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const v = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      cur.push(v);
      rowMin = Math.min(rowMin, v);
    }
    if (rowMin > limit) return limit + 1;
    prev = cur;
  }
  return prev[b.length]!;
}

/** Levenshtein distance where a swap of two adjacent letters costs one, stopping early past `limit`. */
function typoDistance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let before: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      let v = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, (before[j - 2] ?? 0) + 1);
      cur.push(v);
      rowMin = Math.min(rowMin, v);
    }
    if (rowMin > limit) return limit + 1;
    before = prev;
    prev = cur;
  }
  return prev[b.length]!;
}
