/**
 * The size limit of one tool answer. A scan of a project with 1,500 scripts is 1.8 MB of text, more than any agent can
 * take in and more than most clients accept; an answer over the limit is cut at a line, and its last line says how
 * much there is and how to get the rest: `offset` on the tools that page, a narrower call on the others.
 */

/** Characters of text in one answer (about 15,000 tokens). `GODOTWRIGHT_MAX_ANSWER` changes it. */
export const MAX_ANSWER_CHARS = 60_000;

/** Tools whose answer is a pure read of the project, so the same call with `offset` gives the next part. */
export const PAGED_TOOLS: ReadonlySet<string> = new Set(["godot_scan", "godot_usages"]);

/** How to ask for less, per tool. */
const NARROW: Record<string, string> = {
  godot_scan: "`path` (a folder or one file) or `detail: \"brief\"`",
  godot_usages: "`path` (a folder or one file)",
  godot_review: "`files`, `rules`, `categories` or `severities`",
  godot_rename: "the answer after `write: true` is short; godot_usages lists the uses by page",
  godot_format: "`files`",
  godot_fix: "`files` or `rules`",
  godot_diff: "`files`",
  godot_deps: "`file`",
};

export interface Truncation {
  /** Lines of the whole answer. */
  totalLines: number;
  totalChars: number;
  /** The first line shown (0-based) and how many. */
  offset: number;
  shownLines: number;
  /** The `offset` of the next part; absent on the last part. */
  nextOffset?: number;
}

interface Answer {
  content?: { type: string; text?: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
  _meta?: Record<string, unknown>;
}

export function answerLimit(env: NodeJS.ProcessEnv = process.env): number {
  const set = Number(env.GODOTWRIGHT_MAX_ANSWER);
  return Number.isInteger(set) && set >= 1000 ? set : MAX_ANSWER_CHARS;
}

/**
 * The part of `text` from line `offset` that fits in `limit` characters, cut at a line end. Undefined when the whole
 * text fits and no offset was asked. A single line longer than the limit is cut inside the line.
 */
export function capText(text: string, limit: number, offset = 0): { text: string; truncation: Truncation } | undefined {
  if (text.length <= limit && offset === 0) return undefined;
  const lines = text.split("\n");
  const start = Math.min(Math.max(0, offset), lines.length);
  let size = 0;
  let end = start;
  while (end < lines.length && size + lines[end]!.length + 1 <= limit) size += lines[end++]!.length + 1;
  let shown = lines.slice(start, end).join("\n");
  if (end === start && start < lines.length) {
    shown = lines[start]!.slice(0, limit);
    end = start + 1;
  }
  return {
    text: shown,
    truncation: { totalLines: lines.length, totalChars: text.length, offset: start, shownLines: end - start, ...(end < lines.length ? { nextOffset: end } : {}) },
  };
}

/**
 * A tool answer within the limit: its text cut at a line, a last line that says what was left out and how to get it,
 * and `_meta["godotwright/truncated"]` with the totals. An answer that fits comes back as it is.
 */
export function capAnswer<T>(tool: string, answer: T, options: { offset?: number; limit?: number } = {}): T {
  const limit = options.limit ?? answerLimit();
  const a = capStructured(answer as Answer, limit);
  if (!a || typeof a !== "object" || !Array.isArray(a.content)) return a as T;
  const texts = a.content.filter((c) => c.type === "text" && typeof c.text === "string");
  if (texts.length === 0) return a as T;
  const whole = texts.map((c) => c.text!).join("\n");
  const cut = capText(whole, limit, PAGED_TOOLS.has(tool) ? (options.offset ?? 0) : 0);
  if (!cut) return a as T;
  const t = cut.truncation;
  const range = `lines ${t.offset + 1}-${t.offset + t.shownLines} of ${t.totalLines} (${cut.text.length} of ${t.totalChars} characters)`;
  const narrow = NARROW[tool] ? ` or narrow the call with ${NARROW[tool]}` : " Narrow the call (a file, a folder, fewer rules, `detail: \"brief\"`) for an answer that fits";
  let note: string;
  if (t.nextOffset === undefined) note = `[${range}: the last part]`;
  else if (PAGED_TOOLS.has(tool)) note = `[truncated: ${range}. Call again with \`offset: ${t.nextOffset}\` for the next part,${narrow}.]`;
  else note = `[truncated: ${range}.${NARROW[tool] ? ` Narrow the call with ${NARROW[tool]}.` : `${narrow}.`}]`;
  const others = a.content.filter((c) => !texts.includes(c));
  return {
    ...a,
    content: [{ type: "text", text: `${cut.text}\n${note}` }, ...others],
    _meta: { ...(a._meta ?? {}), "godotwright/truncated": { truncated: t.nextOffset !== undefined, ...t } },
  } as T;
}

/** Longest string kept in a structured answer that is over the limit. */
const MAX_FIELD = 500;

/**
 * The structured part of an answer held to the same limit as its text: long strings are cut to {@link MAX_FIELD}
 * characters, then the biggest list is halved until the JSON fits. `_meta["godotwright/structured-truncated"]` says
 * so, with the size before. An answer that fits comes back as it is.
 */
export function capStructured(a: Answer, limit: number): Answer {
  if (!a || typeof a !== "object" || !a.structuredContent || typeof a.structuredContent !== "object") return a;
  const before = JSON.stringify(a.structuredContent).length;
  if (before <= limit) return a;
  const cutStrings = (v: unknown): unknown => {
    if (typeof v === "string") return v.length > MAX_FIELD ? `${v.slice(0, MAX_FIELD)}...` : v;
    if (Array.isArray(v)) return v.map(cutStrings);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, cutStrings(x)]));
    return v;
  };
  const value = cutStrings(a.structuredContent) as Record<string, unknown>;
  const lists = (v: unknown, out: unknown[][] = []): unknown[][] => {
    if (Array.isArray(v)) {
      if (v.length > 1) out.push(v);
      for (const x of v) lists(x, out);
    } else if (v && typeof v === "object") for (const x of Object.values(v)) lists(x, out);
    return out;
  };
  let size = JSON.stringify(value).length;
  while (size > limit) {
    const all = lists(value);
    if (!all.length) break;
    const biggest = all.reduce((m, l) => (JSON.stringify(l).length > JSON.stringify(m).length ? l : m));
    biggest.length = Math.ceil(biggest.length / 2);
    size = JSON.stringify(value).length;
  }
  return { ...a, structuredContent: value, _meta: { ...(a._meta ?? {}), "godotwright/structured-truncated": { totalChars: before, shownChars: size } } };
}
