/** What can be wrong with a save file, made from a good one: cut off, emptied, garbled, or missing what an older version did not write. */

export interface Damage {
  /** "empty", "cut in half", "without \"level\"" */
  name: string;
  /** undefined: the file is not there. */
  bytes?: Buffer;
  /** What a player can have: a crash while saving, a full disk, an older version of the game, an edited file. */
  why: string;
}

const MAX_KEYS = 12;

export function damages(bytes: Buffer): Damage[] {
  const out: Damage[] = [
    { name: "missing", why: "a first start, or a deleted file" },
    { name: "empty", bytes: Buffer.alloc(0), why: "the game stopped while it opened the file to write" },
    { name: "cut in half", bytes: bytes.subarray(0, Math.floor(bytes.length / 2)), why: "the game stopped while it was writing" },
    { name: "garbled", bytes: garble(bytes), why: "a damaged disk or a failed sync" },
  ];
  const text = bytes.toString("utf8");
  if (Buffer.from(text, "utf8").equals(bytes)) out.push(...(jsonDamages(text) ?? configDamages(text) ?? []));
  // Cutting a file of a byte or two gives the empty one again.
  return out.filter((d, i) => !d.bytes || (!d.bytes.equals(bytes) && out.findIndex((o) => o.bytes?.equals(d.bytes!)) === i));
}

/** The same bytes every time: each one mixed with a fixed run of numbers. */
function garble(bytes: Buffer): Buffer {
  const out = Buffer.from(bytes.length ? bytes : Buffer.from("garbled"));
  let state = 0x2f6e2b1;
  for (let i = 0; i < out.length; i++) {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    out[i] = out[i]! ^ ((state >>> 16) & 0xff);
  }
  return out;
}

const OLDER = "a save of an older version, from before the game wrote it";
const EDITED = "an edited file, or a version that stored something else there";

function jsonDamages(text: string): Damage[] | undefined {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return undefined;
  }
  const json = (value: unknown) => Buffer.from(JSON.stringify(value));
  if (typeof data !== "object" || data === null) return [];
  if (Array.isArray(data)) return [{ name: "an empty list", bytes: json([]), why: OLDER }];
  const out: Damage[] = [{ name: "a list instead of an object", bytes: json([]), why: EDITED }];
  for (const key of Object.keys(data).slice(0, MAX_KEYS)) {
    const { [key]: value, ...rest } = data as Record<string, unknown>;
    out.push({ name: `without "${key}"`, bytes: json(rest), why: OLDER });
    out.push({ name: `"${key}" is null`, bytes: json({ ...rest, [key]: null }), why: EDITED });
    out.push({ name: typeof value === "string" ? `"${key}" is a number` : `"${key}" is a text`, bytes: json({ ...rest, [key]: typeof value === "string" ? 0 : "x" }), why: EDITED });
  }
  return out;
}

/** Godot's ConfigFile: [section] and key=value. */
function configDamages(text: string): Damage[] | undefined {
  const lines = text.split("\n");
  if (!lines.some((l) => /^\[[^\]]+\]\s*$/.test(l))) return undefined;
  const out: Damage[] = [];
  let section = "";
  lines.forEach((line, i) => {
    section = /^\[([^\]]+)\]/.exec(line)?.[1] ?? section;
    const key = /^([\w/.-]+)\s*=/.exec(line)?.[1];
    // A value over several lines is left alone: half of it would be a parse error, which "cut in half" covers.
    if (!key || out.length >= MAX_KEYS || !(i + 1 >= lines.length || lines[i + 1] === "" || /^([\w/.-]+\s*=|\[)/.test(lines[i + 1]!))) return;
    out.push({ name: `without ${section}/${key}`, bytes: Buffer.from(lines.filter((_, j) => j !== i).join("\n")), why: OLDER });
  });
  return out;
}
