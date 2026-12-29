#!/usr/bin/env node
import { createProgram } from "./program.js";

// `godotwright ... | head` closes the pipe early: that is the reader's choice, not a crash with a stack trace.
for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE") throw error;
    process.exit();
  });
}

try {
  await createProgram().parseAsync(process.argv);
} catch (error) {
  process.stderr.write(`error: ${error instanceof Error ? error.message : String(error)}\n`);
  if (!process.exitCode) process.exitCode = 1;
}
