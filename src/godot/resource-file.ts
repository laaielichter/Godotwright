import { parseValue, Reader, type Variant } from "./variant.js";

interface TextSpan {
  start: number;
  end: number;
}

/**
 * One `[tag attr=value ...]` section of a ConfigFile-style file, with the
 * `key = value` properties that follow it.
 */
export interface Section {
  tag: string;
  attrs: Record<string, Variant>;
  props: Record<string, Variant>;
  /** 1-based line of the section header (0 for properties before any header). */
  line: number;
  /** 1-based line of each property. */
  propLines: Record<string, number>;
  /** Offsets in the original text, including any trailing inline comment. */
  extResourceHeader?: TextSpan & { path?: TextSpan & { line: number } };
}

/**
 * Parses project.godot, .tscn, .tres, .import, .cfg and similar files.
 * Properties that appear before the first header land in a section with tag "".
 * Text resource headers allow token comments. ConfigFile section names can contain semicolons.
 */
export function parseResourceFile(text: string, format: "config" | "resource" = "config"): Section[] {
  const r = new Reader(text);
  if (r.peek() === "\uFEFF") r.next();
  const sections: Section[] = [];
  let current: Section = { tag: "", attrs: {}, props: {}, line: 0, propLines: {} };

  for (;;) {
    r.skipSpace();
    if (r.done) break;
    const ch = r.peek();

    if (ch === ";" || ch === "#") {
      r.skipToLineEnd();
      continue;
    }

    if (ch === "[") {
      if (current.tag !== "" || Object.keys(current.props).length > 0) sections.push(current);
      current = parseHeader(r, format === "resource");
      continue;
    }

    const line = r.line;
    const key = ch === '"' ? r.readString() : readBareKey(r);
    r.skipSpace(false);
    r.expect("=");
    current.props[key] = parseValue(r);
    current.propLines[key] = line;
  }

  if (current.tag !== "" || Object.keys(current.props).length > 0) sections.push(current);
  return sections;
}

function parseHeader(r: Reader, resourceText: boolean): Section {
  const start = r.pos;
  const line = r.line;
  r.expect("[");
  skipHeaderSpace(r, resourceText);
  const tag = readBareKey(r, "]", resourceText);
  const extResource = resourceText && tag === "ext_resource";
  const attrs: Record<string, Variant> = {};
  let path: NonNullable<Section["extResourceHeader"]>["path"];
  for (;;) {
    skipHeaderSpace(r, extResource);
    if (r.peek() === "]") {
      r.next();
      const section: Section = { tag, attrs, props: {}, line, propLines: {} };
      if (extResource) {
        r.skipSpace(false);
        if (r.peek() === ";") r.skipToLineEnd();
        section.extResourceHeader = { start, end: r.pos, path };
      }
      return section;
    }
    const key = r.readIdent();
    skipHeaderSpace(r, extResource);
    r.expect("=");
    skipHeaderSpace(r, extResource);
    const valueStart = r.pos;
    const valueLine = r.line;
    attrs[key] = parseValue(r);
    if (extResource && key === "path") {
      const quote = r.src[valueStart] === "&" ? valueStart + 1 : valueStart;
      path = r.src[quote] === '"' ? { start: quote, end: r.pos, line: valueLine } : undefined;
    }
  }
}

function skipHeaderSpace(r: Reader, allowComments: boolean): void {
  r.skipSpace();
  while (allowComments && r.peek() === ";") {
    r.skipToLineEnd();
    r.skipSpace();
  }
}

/** Reads a property key such as `config/name` or `tracks/0/path`. */
function readBareKey(r: Reader, stop = "=", extResourceComment = false): string {
  let out = "";
  while (!r.done) {
    const ch = r.peek();
    if (ch === stop || ch === "=" || ch === " " || ch === "\t" || ch === "\r" || ch === "\n") break;
    if (extResourceComment && ch === ";" && out === "ext_resource") break;
    out += r.next();
  }
  if (out === "") r.fail("expected a key");
  return out;
}
