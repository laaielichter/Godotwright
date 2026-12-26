/**
 * The Godot API as each Godot 4 release had it.
 *
 * data/godot-api.json.gz holds the newest release in full. data/api-versions.json.gz holds, for every older minor
 * release, what differs from the one after it (made by scripts/build-api-versions.mjs from the class reference at
 * Godot's release tags). Applying those differences backwards gives the class reference of an older release: its
 * classes, parents, members, signatures and defaults, with the newest descriptions. So a project on Godot 4.7 is
 * checked against 4.7, and a class that came in 4.8 does not exist for it.
 */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { ApiClass, ApiData, ApiMethod } from "./types.js";

/** The lists of a class whose entries differ between releases. */
export const MEMBER_LISTS = ["constructors", "methods", "operators", "annotations", "members", "signals", "constants", "themeItems"] as const;
export type MemberList = (typeof MEMBER_LISTS)[number];
type Item = { name: string; description?: string };

export interface ListPatch {
  /** Keys (see itemKey) of entries the older release did not have. */
  remove?: string[];
  /** Entries as the older release had them: gone since, or with another signature or default. */
  put?: Item[];
}

export type ClassPatch = Partial<Record<MemberList, ListPatch>> & {
  /** The parent class in the older release (null: none). */
  inherits?: string | null;
};

export interface VersionPatch {
  /** The exact release the older reference comes from, e.g. "4.6.3-stable". */
  godot: string;
  commit: string;
  removeClasses?: string[];
  addClasses?: ApiClass[];
  classes?: Record<string, ClassPatch>;
  /** The whole shader table, when it is not the one of the release after it (it is small). */
  shaders?: ApiData["shaders"];
}

export interface ApiVersions {
  /** The release the first difference is against; must be the one of godot-api.json.gz. */
  newest: string;
  /** By minor release ("4.7"), newest first: how to get it from the release after it. */
  patches: Record<string, VersionPatch>;
}

/** Overloads (constructors, operators) are told apart by their parameter types. */
export function itemKey(list: MemberList, item: Item): string {
  if (list !== "constructors" && list !== "operators") return item.name;
  return `${item.name}(${((item as ApiMethod).params ?? []).map((p) => p.type).join(",")})`;
}

/**
 * What is no difference: the texts, and the core/editor mark that the reference only has since Godot 4.7. Those are
 * always the newest.
 */
const TEXT = new Set(["apiType", "description", "keywords", "brief", "tutorials", "deprecated", "experimental"]);

export function structure(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(structure);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([k]) => !TEXT.has(k))
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => [k, structure(v)]),
  );
}

const same = (a: unknown, b: unknown) => JSON.stringify(structure(a)) === JSON.stringify(structure(b));
const items = (cls: ApiClass, list: MemberList): Item[] => (cls[list] ?? []) as Item[];

/** The difference that turns `newer` into `older`. */
export function diffClasses(newer: ApiClass[], older: ApiClass[]): Omit<VersionPatch, "godot" | "commit"> {
  const now = new Map(newer.map((c) => [c.name, c]));
  const then = new Map(older.map((c) => [c.name, c]));
  const patch: Omit<VersionPatch, "godot" | "commit"> = {};
  const removed = newer.filter((c) => !then.has(c.name)).map((c) => c.name);
  if (removed.length) patch.removeClasses = removed;
  const added = older.filter((c) => !now.has(c.name));
  if (added.length) patch.addClasses = added;
  const classes: Record<string, ClassPatch> = {};
  for (const old of older) {
    const cls = now.get(old.name);
    if (!cls) continue;
    const change: ClassPatch = {};
    if (cls.inherits !== old.inherits) change.inherits = old.inherits ?? null;
    for (const list of MEMBER_LISTS) {
      const current = new Map(items(cls, list).map((i) => [itemKey(list, i), i]));
      const previous = new Map(items(old, list).map((i) => [itemKey(list, i), i]));
      const remove = [...current.keys()].filter((k) => !previous.has(k));
      const put = [...previous].filter(([k, i]) => !current.has(k) || !same(current.get(k), i)).map(([k, i]) => (current.has(k) ? withoutTexts(i) : i));
      if (remove.length || put.length) change[list] = { ...(remove.length ? { remove } : {}), ...(put.length ? { put } : {}) };
    }
    if (Object.keys(change).length) classes[old.name] = change;
  }
  if (Object.keys(classes).length) patch.classes = classes;
  return patch;
}

/** An entry that still exists keeps the newest texts, so the older release's are not stored. */
function withoutTexts(item: Item): Item {
  return Object.fromEntries(Object.entries(item).filter(([k]) => !TEXT.has(k))) as unknown as Item;
}

function texts(item: object): object {
  return Object.fromEntries(Object.entries(item).filter(([k]) => TEXT.has(k)));
}

/** The classes of the older release. Never changes `newer`: classes and entries without a difference are shared. */
export function applyPatch(newer: ApiClass[], patch: Omit<VersionPatch, "godot" | "commit">): ApiClass[] {
  const gone = new Set(patch.removeClasses ?? []);
  const out: ApiClass[] = [];
  for (const cls of newer) {
    if (gone.has(cls.name)) continue;
    const change = patch.classes && Object.hasOwn(patch.classes, cls.name) ? patch.classes[cls.name]! : undefined;
    if (!change) {
      out.push(cls);
      continue;
    }
    const older: ApiClass = { ...cls };
    if (change.inherits === null) delete older.inherits;
    else if (change.inherits !== undefined) older.inherits = change.inherits;
    for (const list of MEMBER_LISTS) {
      const edit = change[list];
      if (!edit) continue;
      const remove = new Set(edit.remove ?? []);
      const put = new Map((edit.put ?? []).map((i) => [itemKey(list, i), i]));
      const result: Item[] = [];
      for (const item of items(cls, list)) {
        const key = itemKey(list, item);
        if (remove.has(key)) continue;
        const replacement = put.get(key);
        put.delete(key);
        result.push(replacement ? ({ ...replacement, ...texts(item) } as Item) : item);
      }
      result.push(...put.values());
      if (result.length) (older as unknown as Record<string, unknown>)[list] = result;
      else delete older[list];
    }
    out.push(older);
  }
  out.push(...(patch.addClasses ?? []));
  return out;
}

const DATA_URL = new URL("../../data/api-versions.json.gz", import.meta.url);
let cached: ApiVersions | undefined;

export function apiVersions(): ApiVersions {
  return (cached ??= JSON.parse(gunzipSync(readFileSync(DATA_URL)).toString("utf8")) as ApiVersions);
}

/** "4.7.2-stable", "v4.7" or "4.7" to "4.7"; undefined for anything that is not a Godot 4 version. */
export function minorOf(version: string | undefined): string | undefined {
  const m = /^v?4\.(\d+)/.exec(version?.trim() ?? "");
  return m ? `4.${m[1]}` : undefined;
}

/** The class reference of an older minor release, from the newest one. */
export function dataFor(newest: ApiData, minor: string, versions: ApiVersions = apiVersions()): ApiData {
  if (versions.newest !== newest.godot) {
    throw new Error(`data/api-versions.json.gz is made against Godot ${versions.newest}, but the class reference is ${newest.godot}: rebuild it (npm run build:api-versions)`);
  }
  let classes = newest.classes;
  let shaders = newest.shaders;
  for (const [version, patch] of Object.entries(versions.patches)) {
    classes = applyPatch(classes, patch);
    shaders = patch.shaders ?? shaders;
    if (version === minor) return { ...newest, godot: patch.godot, commit: patch.commit, classes, ...(shaders ? { shaders } : {}) };
  }
  throw new Error(`no class reference for Godot ${minor} (known: ${[minorOf(newest.godot), ...Object.keys(versions.patches)].join(", ")})`);
}
