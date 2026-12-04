import { type Dirent, existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseResourceText, type ResourceFile } from "../godot/scene.js";

/** Folders Godot never treats as project content: hidden ones (.godot, .git, a Python venv) and node_modules. */
function isSkippedDir(name: string): boolean {
  return name.startsWith(".") || name === "node_modules";
}

/**
 * Finds the directory holding project.godot, starting at `start` and walking up.
 * Returns undefined when there is none.
 */
export function findProjectRoot(start: string): string | undefined {
  let dir = resolve(start);
  if (existsSync(dir) && statSync(dir).isFile()) dir = dirname(dir);
  for (;;) {
    if (existsSync(join(dir, "project.godot"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/**
 * Lists project files as `res://` paths, sorted, skipping ignored directories (hidden ones, node_modules, those with a
 * .gdignore and nested projects, folders with their own project.godot). Folder links are followed
 * (Godot does too), each real folder once, so a link loop ends. Real folders are walked first and links
 * after, so a folder inside the project keeps its own path whatever its links are called. A folder that
 * cannot be read is left out and passed to `onError`, so one locked folder does not stop the rest.
 */
export function listProjectFiles(root: string, onError?: (folder: string, error: unknown) => void): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const links: string[] = [];
  const walk = (dir: string) => {
    let entries: Dirent[];
    try {
      const real = realpathSync(dir);
      if (seen.has(real)) return;
      seen.add(real);
      entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
    } catch (error) {
      onError?.(toResPath(root, dir), error);
      return;
    }
    // Godot's editor skips a folder with a .gdignore, and a folder that holds another project.godot: that is a project
    // of its own (EditorFileSystem::_should_skip_directory), so its files are not imported, exported or found by path.
    if (dir !== root && entries.some((e) => (e.name === ".gdignore" || e.name === "project.godot") && e.isFile())) return;
    for (const entry of entries) {
      const full = join(dir, entry.name);
      let isDir = entry.isDirectory();
      let isFile = entry.isFile();
      if (entry.isSymbolicLink()) {
        try {
          const st = statSync(full);
          isDir = st.isDirectory();
          isFile = st.isFile();
        } catch {
          continue; // broken link
        }
        if (isDir) {
          if (!isSkippedDir(entry.name)) links.push(full);
          continue;
        }
      }
      if (isDir) {
        if (!isSkippedDir(entry.name)) walk(full);
      } else if (isFile) {
        out.push(toResPath(root, full));
      }
    }
  };
  walk(root);
  for (let i = 0; i < links.length; i++) walk(links[i]!);
  return out.sort();
}

/** The file part of a path to a sub-resource or built-in script (`res://a.tscn::Script_1` gives `res://a.tscn`). */
export function withoutSubResource(path: string): string {
  const cut = path.indexOf("::");
  return cut < 0 ? path : path.slice(0, cut);
}

export function toResPath(root: string, file: string): string {
  return `res://${relative(root, file).split(sep).join("/")}`;
}

export function fromResPath(root: string, resPath: string): string {
  return join(root, ...resPath.replace(/^res:\/\//, "").split("/"));
}

/**
 * The `res://` path of the file that `resPath` names under `dir` (a project or base root), with folder
 * links resolved, or undefined when no such file is inside `dir`. A path that leaves `dir` through `..`
 * is refused without touching the disk, and a folder link that leads out of `dir` does not count.
 */
export function realResPath(dir: string, resPath: string): string | undefined {
  const path = fromResPath(dir, resPath);
  if (!isInside(dir, path)) return undefined;
  try {
    const realDir = realpathSync(dir);
    const real = realpathSync(path);
    return isInside(realDir, real) ? toResPath(realDir, real) : undefined;
  } catch {
    return undefined;
  }
}

/** Whether `path` is `dir` or below it (by path only; links are not followed). */
export function isInside(dir: string, path: string): boolean {
  const rel = relative(dir, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/**
 * Where a write to `path` would really land when that is outside `dir`: a folder or file on the way is a symbolic link
 * that leaves the project (`res://shared/x.gd` with `shared -> ../other`). Undefined when the write stays inside `dir`.
 * The part of the path that does not exist yet is taken as written; a link whose target is gone counts as outside.
 */
export function leavesProject(dir: string, path: string): string | undefined {
  let realDir: string;
  try {
    realDir = realpathSync(dir);
  } catch {
    return undefined;
  }
  const rest: string[] = [];
  let at = path;
  for (;;) {
    try {
      const real = join(realpathSync(at), ...rest);
      return isInside(realDir, real) ? undefined : real;
    } catch {
      let dangling = false;
      try {
        dangling = lstatSync(at).isSymbolicLink();
      } catch {
        // Not there at all: look at its folder.
      }
      if (dangling) return at;
    }
    const parent = dirname(at);
    if (parent === at) return undefined;
    rest.unshift(basename(at));
    at = parent;
  }
}

/** Resolves a path relative to the directory of `from` (both `res://`). */
export function resolveResPath(from: string, path: string): string {
  if (path.startsWith("res://") || path.startsWith("uid://")) return path;
  const parts = from.replace(/^res:\/\//, "").split("/");
  parts.pop();
  for (const part of path.split("/")) {
    if (part === "..") parts.pop();
    else if (part !== "." && part !== "") parts.push(part);
  }
  return `res://${parts.join("/")}`;
}

/**
 * The res:// path a run-time load of `path` opens (load(), ResourceLoader.load(), load_threaded_request(),
 * change_scene_to_file()): ResourceLoader::_validate_local_path (core/io/resource_loader.cpp, 4.5 to master) makes a
 * path without a scheme `"res://" + path`, simplified, never relative to the script; only preload() and extends are.
 * Undefined for a `..` that climbs out of res://, which finds no file.
 */
export function resolveLoadPath(path: string): string | undefined {
  if (path.startsWith("uid://")) return path;
  const rest = path.startsWith("res://") ? path.slice("res://".length) : path;
  const parts: string[] = [];
  for (const part of rest.replaceAll("\\", "/").split("/")) {
    if (part === "..") {
      if (!parts.length) return undefined;
      parts.pop();
    } else if (part !== "." && part !== "") parts.push(part);
  }
  return `res://${parts.join("/")}`;
}

/** The file named by a written ext_resource path, relative to its owner if it has no scheme. */
export function resolveExtResourcePath(owner: string, path: string): string | undefined {
  if (path.startsWith("res://")) return resolveLoadPath(path);
  // Godot treats a leading separator or :/ and :\ as absolute on every platform.
  if (!path || /^[\\/]|:[\\/]/.test(path)) return undefined;
  return resolveLoadPath(owner.slice(0, owner.lastIndexOf("/") + 1) + path);
}

/**
 * A parsed scene or resource as Godot loads it from `resPath`: an ext_resource path without a scheme
 * ("f35b_flight.gd", "../shared/x.tres") is relative to the file's folder (resource_format_text.cpp joins it to
 * `local_path.get_base_dir()`). Project paths use Godot's normalized separators. `pathAsWritten` keeps the original
 * relative path for callers that need its spelling. The parse cache keeps the file as written.
 */
export function withLoadPaths(file: ResourceFile, resPath: string): ResourceFile {
  const extResources = file.extResources.map((e) => {
    if (!e.path) return e;
    const path = resolveExtResourcePath(resPath, e.path);
    if (!path || path === e.path) return e;
    return e.path.startsWith("res://") ? { ...e, path } : { ...e, path, pathAsWritten: e.path };
  });
  return extResources.some((e, i) => e !== file.extResources[i]) ? { ...file, extResources } : file;
}

/** A project's .tscn or .tres read and parsed as Godot loads it (relative ext_resource paths made res://). */
export function readResourceAt(root: string, resPath: string): ResourceFile {
  return withLoadPaths(parseResourceText(readFileSync(fromResPath(root, resPath), "utf8")), resPath);
}

export function extension(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
}

export const ASSET_KINDS: Record<string, string> = {
  png: "texture",
  jpg: "texture",
  jpeg: "texture",
  webp: "texture",
  svg: "texture",
  tga: "texture",
  bmp: "texture",
  exr: "texture",
  hdr: "texture",
  ktx: "texture",
  ktx2: "texture",
  dds: "texture",
  wav: "audio",
  ogg: "audio",
  mp3: "audio",
  glb: "model",
  gltf: "model",
  fbx: "model",
  blend: "model",
  obj: "model",
  dae: "model",
  ttf: "font",
  otf: "font",
  woff: "font",
  woff2: "font",
  fnt: "font",
  ogv: "video",
  json: "data",
  csv: "data",
  txt: "data",
};
