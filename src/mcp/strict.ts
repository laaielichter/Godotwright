import { z } from "zod";
import { closest } from "../api/api.js";

/** What a call with an argument the tool does not have is told: the name, the nearest real one, and all of them. */
export function unknownArguments(tool: string, keys: readonly string[], allowed: readonly string[]): string {
  const named = keys.map((key) => {
    const near = closest(key, [...allowed], 1)[0];
    return `"${key}"${near ? ` (did you mean "${near}"?)` : ""}`;
  });
  const takes = allowed.length ? `${tool} takes: ${allowed.join(", ")}` : `${tool} takes no arguments`;
  return `unknown argument${keys.length === 1 ? "" : "s"} ${named.join(", ")}. Nothing was run. ${takes}.`;
}

/**
 * A tool's parameters as a strict object: an argument the tool does not have (`detial`, `wirte`) is an error that
 * names it, instead of being dropped, which would silently turn `wirte: true` into a dry run. The tool list says so
 * too (`additionalProperties: false`).
 */
export function strictParams(tool: string, shape: Record<string, z.ZodType>): z.ZodType {
  const allowed = Object.keys(shape);
  return z.strictObject(shape, {
    error: (issue) => (issue.code === "unrecognized_keys" ? unknownArguments(tool, (issue as unknown as { keys: string[] }).keys, allowed) : undefined),
  });
}
