import { GodotApi } from "./api.js";
import { compareVersions, removedNote, removedClass, removedMember } from "./removed.js";
import type { ApiMethod } from "./types.js";

/** True when this release has the class, or the class (or a parent, or for "" the global scope) has the member. */
function has(api: GodotApi, className: string, member: string | undefined, fits?: (m: ApiMethod) => boolean): boolean {
  if (className === "") return api.globalOwners(member!).length > 0 && (!fits || methods(api, "@GlobalScope", member!).concat(methods(api, "@GDScript", member!)).some(fits));
  if (member === undefined) return api.classes.has(className);
  if (fits) return methods(api, className, member).some(fits);
  return api.member(className, member).some((e) => e.kind !== "theme_item");
}

const methods = (api: GodotApi, className: string, name: string): ApiMethod[] =>
  api.member(className, name).flatMap((e) => (e.kind === "method" ? [e.item as ApiMethod] : []));

/**
 * The Godot 4 release that brought a class or a member and since which every release has it; undefined when Godot 4.0
 * already had it, or when the newest bundled release does not have it.
 */
export function introducedIn(className: string, member?: string, fits?: (m: ApiMethod) => boolean): string | undefined {
  let since: string | undefined;
  for (const release of GodotApi.releases()) {
    if (!has(GodotApi.load(release), className, member, fits)) return since;
    since = release;
  }
  return undefined;
}

/** The first release after `api`'s that has a class or member `api`'s own release does not have. */
export function comesIn(api: GodotApi, className: string, member?: string, fits?: (m: ApiMethod) => boolean): string | undefined {
  return GodotApi.releases()
    .filter((r) => compareVersions(r, api.minor) > 0)
    .reverse()
    .find((r) => has(GodotApi.load(r), className, member, fits));
}

/** " New in Godot 4.8: Godot 4.7 does not have it.", or "". */
export function newerNote(api: GodotApi, className: string, member?: string): string {
  const release = comesIn(api, className, member);
  return release ? ` New in Godot ${release}: Godot ${api.minor} does not have it.` : "";
}

/** The sentence a review adds after "does not exist": which release brought it, or which was the last to have it. */
export function versionNote(api: GodotApi, className: string, member?: string): string {
  return newerNote(api, className, member) || removedNote(member === undefined ? removedClass(className) : removedMember(api, className, member));
}

/** The first release after `api`'s for which `test` holds. */
function laterRelease(api: GodotApi, test: (later: GodotApi) => boolean): string | undefined {
  return GodotApi.releases()
    .filter((r) => compareVersions(r, api.minor) > 0)
    .reverse()
    .find((r) => test(GodotApi.load(r)));
}

/** The later release that has this shader built-in (or stage function) in one of these functions of a shader type. */
export function shaderNameComesIn(api: GodotApi, type: string, functions: string[], name: string): string | undefined {
  return laterRelease(api, (later) => functions.some((f) => later.shaderType(type)?.functions[f]?.builtins[name] !== undefined));
}

/** The later release that has this render mode or stencil mode for a shader type. */
export function shaderModeComesIn(api: GodotApi, type: string, list: "renderModes" | "stencilModes", mode: string): string | undefined {
  return laterRelease(api, (later) => Object.entries(later.shaderType(type)?.[list] ?? {}).some(([m, options]) => (options.length ? options.some((o) => `${m}_${o}` === mode) : m === mode)));
}

/** The later release that has this shader type. */
export function shaderTypeComesIn(api: GodotApi, type: string): string | undefined {
  return laterRelease(api, (later) => later.shaderType(type) !== undefined);
}
