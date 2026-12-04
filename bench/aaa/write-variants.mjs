#!/usr/bin/env node
/** Writes the generated solution and naive files into bench/aaa/tasks (see courier/variants.mjs). */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { variantFiles } from "./courier/variants.mjs";

const TASKS = join(dirname(fileURLToPath(import.meta.url)), "tasks");
for (const [path, text] of Object.entries(variantFiles())) {
  mkdirSync(dirname(join(TASKS, path)), { recursive: true });
  writeFileSync(join(TASKS, path), text);
  console.log(`wrote tasks/${path}`);
}
