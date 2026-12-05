import { dirname, resolve } from "node:path";
import { Command } from "commander";
import { chooseArchetype } from "../archetype/check.js";
import { ArchetypeError } from "../archetype/library.js";
import { ASSET_RULES, checkAsset, fixAsset, formatAssetCheck, formatAssetFix, type AssetCheckOptions } from "../model/asset.js";
import { loadContract } from "../model/contract.js";
import { ModelError } from "../model/gltf.js";
import { ResourceEditError } from "../resource/types.js";
import { ProjectNotFoundError, projectRootOf } from "../scan/scan.js";
import { collect, parseNumber, writeOut } from "./output.js";

interface AssetCliOptions {
  archetype?: string;
  contract?: string;
  lodTriangles?: number;
  maxSurfaces?: number;
  json?: boolean;
}

function checkOptions(o: AssetCliOptions): AssetCheckOptions {
  return {
    ...(o.archetype ? { archetype: chooseArchetype(o.archetype).archetype } : {}),
    ...(o.contract ? { contract: loadContract(o.contract) } : {}),
    ...(o.lodTriangles ? { lodTriangles: o.lodTriangles } : {}),
    ...(o.maxSurfaces ? { maxSurfaces: o.maxSurfaces } : {}),
  };
}

function fail(error: unknown): void {
  if (error instanceof ModelError || error instanceof ArchetypeError || error instanceof ResourceEditError || error instanceof ProjectNotFoundError) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
    return;
  }
  throw error;
}

const shared = (c: Command) =>
  c
    .argument("<file>", "a .glb or .gltf in a Godot project")
    .option("--archetype <text>", "what the model is, e.g. car or helikopter, for the size check")
    .option("--contract <file>", "a model.contract.json for the size check")
    .option("--lod-triangles <n>", "a mesh with more triangles needs LODs (default 5000)", parseNumber)
    .option("--max-surfaces <n>", "more surfaces than this is a draw-call warning (default 32)", parseNumber)
    .option("--json", "print the result as JSON");

export function assetCommand(): Command {
  const asset = new Command("asset").description("check a .glb or .gltf as Godot imports it (scale, pivot, front, collision, LODs, draw calls) and fix it in the .import");

  shared(asset.command("check", { isDefault: true }).description("list scale, pivot, forward-axis, collision, LOD and draw-call problems (no Godot needed)")).action((file: string, o: AssetCliOptions, command: Command) => {
    try {
      const full = resolve(file);
      const c = checkAsset(projectRootOf(dirname(full)), full, checkOptions(o));
      writeOut(command, o.json ? `${JSON.stringify({ ...c, info: { triangles: c.info.triangles, nodes: c.info.nodes.length, materials: c.info.materials.length, bounds: c.info.bounds } }, null, 2)}\n` : formatAssetCheck(c));
      if (c.findings.some((f) => f.severity !== "info")) process.exitCode = 1;
    } catch (error) {
      fail(error);
    }
  });

  shared(asset.command("fix").description("fix what the check found: options in the .import, the origin in the glTF JSON (dry run unless --write; journaled, godotwright undo reverts it)"))
    .option("--rule <id>", `fix only this rule (repeatable): ${ASSET_RULES.join(", ")}`, collect, [])
    .option("--write", "apply the changes and reimport")
    .option("--no-reimport", "write without running Godot's import")
    .action(async (file: string, o: AssetCliOptions & { rule: string[]; write?: boolean; reimport?: boolean }, command: Command) => {
      try {
        const full = resolve(file);
        const r = await fixAsset(projectRootOf(dirname(full)), full, { ...checkOptions(o), ...(o.rule.length ? { rules: o.rule } : {}), ...(o.write ? { write: true } : {}), ...(o.reimport === false ? { reimport: false } : {}) });
        writeOut(command, o.json ? `${JSON.stringify({ fixed: r.fixed, skipped: r.skipped, importHunks: r.importHunks, pivot: r.pivot, warnings: r.warnings, written: r.written, journal: r.journal, reimport: r.reimport }, null, 2)}\n` : formatAssetFix(r));
        if (r.reimport && ["dropped", "failed", "not_reimported"].includes(r.reimport.status)) process.exitCode = 1;
      } catch (error) {
        fail(error);
      }
    });
  return asset;
}
