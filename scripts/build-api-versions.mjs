/**
 * Builds data/api-versions.json.gz: for every older Godot 4 minor release, what its class reference has different from
 * the release after it (see src/api/versions.ts).
 *
 * Usage: npm run build:api-versions -- <dir>
 * <dir> holds one folder per release with that release's Godot source (only the class reference and the shader tables are read), named by its
 * version: 4.0.4, 4.1.4, ... 4.7.2 and the release of data/godot-api.json.gz. Only that is needed, for example:
 *   git clone --filter=blob:none --no-checkout https://github.com/godotengine/godot src && cd src
 *   git archive 4.7.2-stable doc/classes modules platform servers/rendering/shader_types.cpp | tar x -C ../4.7.2
 * A `commit` file in a folder, when there is one, names the commit of the tag. An `extension_api.json` in it (what that
 * release's binary writes with --headless --dump-extension-api) corrects the reference where it is wrong about which
 * arguments may be left out: Godot 4.0's is, for the DisplayServer.global_menu_* methods.
 *
 * Every release is put back together from the differences and compared with its own reference before anything is
 * written, so the file is exact or not there.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { applyPatch, diffClasses, minorOf, structure } from "../dist/api/versions.js";
import { compareVersions } from "../dist/api/removed.js";
import { readClasses, readShaderTypes } from "./build-api.ts";

const dir = process.argv[2];
if (!dir) {
  console.error("usage: npm run build:api-versions -- <dir with one Godot source folder per release>");
  process.exit(2);
}
const newest = JSON.parse(gunzipSync(readFileSync(new URL("../data/godot-api.json.gz", import.meta.url))).toString("utf8"));
const releases = readdirSync(dir)
  .filter((name) => /^4\.\d+(\.\d+)?$/.test(name))
  .sort(compareVersions)
  .reverse();
if (`${releases[0]}-stable` !== newest.godot) throw new Error(`the newest folder is ${releases[0]}, but data/godot-api.json.gz is ${newest.godot}`);

/** Classes by name and entries by key, so only what is in them is compared, not the order. */
const canonical = (classes) =>
  JSON.stringify(
    [...classes]
      .sort((a, b) => (a.name < b.name ? -1 : 1))
      .map((c) =>
        Object.fromEntries(
          Object.entries(structure(c)).map(([k, v]) => [k, Array.isArray(v) ? v.map((i) => JSON.stringify(i)).sort() : v]),
        ),
      ),
  );

if (canonical(readClasses(join(dir, releases[0]), releases[0])) !== canonical(newest.classes)) {
  throw new Error(`${releases[0]} in ${dir} is not the class reference in data/godot-api.json.gz`);
}
/** The reference with the argument defaults the engine itself reports. */
function correct(classes, release) {
  const file = join(dir, release, "extension_api.json");
  if (!existsSync(file)) return classes;
  const engine = new Map(JSON.parse(readFileSync(file, "utf8")).classes.map((c) => [c.name, c]));
  const fixed = [];
  for (const cls of classes) {
    for (const method of cls.methods ?? []) {
      const args = engine.get(cls.name)?.methods?.find((m) => m.name === method.name)?.arguments;
      if (!args || args.length !== (method.params ?? []).length) continue;
      const wrong = args.some((a, i) => (a.default_value === undefined) !== (method.params[i].default === undefined));
      if (!wrong) continue;
      fixed.push(`${cls.name}.${method.name}`);
      args.forEach((a, i) => {
        if (a.default_value === undefined) delete method.params[i].default;
        else method.params[i].default ??= a.default_value;
      });
    }
  }
  if (fixed.length) console.log(`${release}: argument defaults taken from the engine for ${fixed.join(", ")}`);
  return classes;
}

const patches = {};
let classes = newest.classes;
let shaders = JSON.stringify(newest.shaders);
if (JSON.stringify(readShaderTypes(join(dir, releases[0]))) !== shaders) throw new Error(`the shader tables of ${releases[0]} in ${dir} are not those in data/godot-api.json.gz`);
for (const release of releases.slice(1)) {
  const minor = minorOf(release);
  if (patches[minor] || minor === minorOf(newest.godot)) throw new Error(`more than one folder for Godot ${minor}`);
  const own = correct(readClasses(join(dir, release), release), release);
  const commitFile = join(dir, release, "commit");
  const patch = diffClasses(classes, own);
  classes = applyPatch(classes, patch);
  if (canonical(classes) !== canonical(own)) throw new Error(`Godot ${release} cannot be put back together from its differences`);
  const table = readShaderTypes(join(dir, release));
  if (!Object.keys(table).length) throw new Error(`no shader tables for ${release}: servers/rendering/shader_types.cpp is missing`);
  const changed = JSON.stringify(table) !== shaders;
  shaders = JSON.stringify(table);
  patches[minor] = { godot: `${release}-stable`, commit: existsSync(commitFile) ? readFileSync(commitFile, "utf8").trim() : "", ...patch, ...(changed ? { shaders: table } : {}) };
  console.log(`${release}: ${own.length} classes; ${patch.removeClasses?.length ?? 0} came after it, ${patch.addClasses?.length ?? 0} went, ${Object.keys(patch.classes ?? {}).length} changed`);
}
const json = JSON.stringify({ newest: newest.godot, patches });
const packed = gzipSync(json, { level: 9 });
writeFileSync(new URL("../data/api-versions.json.gz", import.meta.url), packed);
console.log(`${(json.length / 1e6).toFixed(2)} MB JSON, ${(packed.length / 1024).toFixed(0)} KB in data/api-versions.json.gz`);
