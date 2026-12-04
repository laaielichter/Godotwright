/** Tokens of one GDScript statement, with positions into the statement text. */
export interface Token {
  t: string;
  i: number;
}

const TOKEN =
  /\$"[^"]*"|\$(?:[A-Za-z_]\w*|\.\.)(?:\/(?:[A-Za-z_]\w*|\.\.))*|%"[^"]*"|%[A-Za-z_]\w*(?:\/[A-Za-z_]\w*)*|[A-Za-z_]\w*|\d+(?:\.\d*)?(?:[eE][-+]?\d+)?|"[^"]*"|'[^']*'|->|:=|==|!=|<=|>=|&&|\|\||\*\*|<<|>>|\S/g;

/**
 * Splits blanked code (see LogicalLine.code) into tokens. A `%` directly after a
 * value is the modulo operator, not a %UniqueName node reference.
 */
export function tokenize(code: string): Token[] {
  const out: Token[] = [];
  for (const m of code.matchAll(TOKEN)) {
    let t = m[0];
    const i = m.index;
    if (t.startsWith("%") && t.length > 1) {
      const prev = out[out.length - 1];
      const endsValue = prev !== undefined && /^([A-Za-z_\d]|\)|\]|"|')/.test(prev.t.slice(-1)) && (!KEYWORDS.has(prev.t) || VALUE_KEYWORDS.has(prev.t));
      if (endsValue) {
        out.push({ t: "%", i });
        const rest = code.slice(i + 1, i + t.length);
        for (const r of rest.matchAll(TOKEN)) out.push({ t: r[0], i: i + 1 + r.index });
        continue;
      }
    }
    out.push({ t, i });
  }
  return out;
}

/** The closing index of every bracket of a token list, made once per list (see closeIndex). */
const matches = new WeakMap<Token[], { length: number; close: Int32Array }>();

/**
 * Index of the token that closes the bracket at `open`, or the last index. The pairs of a token list are found once,
 * in one pass with a stack, so a long line of nested calls costs no more than a short one per lookup.
 */
export function closeIndex(tokens: Token[], open: number): number {
  const first = tokens[open]?.t;
  if (first !== "(" && first !== "[" && first !== "{") return scanClose(tokens, open);
  let known = matches.get(tokens);
  if (!known || known.length !== tokens.length) {
    const close = new Int32Array(tokens.length).fill(tokens.length - 1);
    const stack: number[] = [];
    for (let j = 0; j < tokens.length; j++) {
      const t = tokens[j]!.t;
      if (t === "(" || t === "[" || t === "{") stack.push(j);
      else if ((t === ")" || t === "]" || t === "}") && stack.length) close[stack.pop()!] = j;
    }
    known = { length: tokens.length, close };
    matches.set(tokens, known);
  }
  return known.close[open]!;
}

/** closeIndex from a token that is not a bracket: the plain walk. */
function scanClose(tokens: Token[], open: number): number {
  let depth = 0;
  for (let j = open; j < tokens.length; j++) {
    const t = tokens[j]!.t;
    if (t === "(" || t === "[" || t === "{") depth++;
    else if (t === ")" || t === "]" || t === "}") {
      depth--;
      if (depth === 0) return j;
    }
  }
  return tokens.length - 1;
}

export const isIdent = (t: string | undefined): t is string => t !== undefined && /^[A-Za-z_]\w*$/.test(t);

export const KEYWORDS = new Set([
  "if", "elif", "else", "for", "while", "match", "when", "break", "continue", "pass", "return",
  "class", "class_name", "extends", "is", "in", "as", "self", "super", "signal", "func", "static",
  "const", "enum", "var", "breakpoint", "preload", "await", "yield", "and", "or", "not", "true",
  "false", "null", "void", "PI", "TAU", "INF", "NAN", "set", "get", "assert",
]);

/** Keywords that are values, so a `%` right after them is still the modulo operator. */
const VALUE_KEYWORDS = new Set(["self", "super", "true", "false", "null", "PI", "TAU", "INF", "NAN"]);
