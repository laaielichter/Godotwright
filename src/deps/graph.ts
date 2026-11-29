import { posix } from "node:path";
import { buildGraph, DepsFileError, knownFile, LOAD_TIME_KINDS, sceneCyclesFrom, type DepsGraph, type EdgeKind } from "./deps.js";

const DRAWABLE = /\.(tscn|scn|tres|res|gd|cs|gdshader|gdshaderinc)$/i;
const LATER_KINDS: readonly EdgeKind[] = ["load", "folder", "file name"];
const MAX_NODES = 150;
const MAX_LINKS = 500;

interface GraphOptions {
  depth?: number;
  later?: boolean;
}

export function depsGraph(path: string, file?: string, options: GraphOptions = {}): string {
  const g = buildGraph(path);
  let start = g.mainScene;
  if (file !== undefined) {
    const target = file.startsWith("uid://")
      ? g.uids.get(file)
      : posix.normalize(file.replace(/^(res:\/\/)?\/*/, ""));
    if (target === undefined) throw new DepsFileError(`${file} does not resolve to a project file`);
    start = knownFile(g, target);
  }
  if (!start || !g.exists(start)) throw new DepsFileError("No usable main scene in the project. Specify a file to start the graph.");
  return formatDepsGraph(g, start, options);
}

/** Mermaid decodes these entities after interpreting the flowchart and its label markup. */
function escapeLabel(label: string): string {
  return label.replace(/["#&<>[\]{}()|%*_;`\\\x00-\x1f\x7f-\x9f\u2028\u2029]/g, (char) => {
    switch (char) {
      case '"': return "#quot;";
      case "\n": return "#92;n";
      case "\r": return "#92;r";
      case "\t": return "#92;t";
    }
    const code = char.charCodeAt(0);
    if (code < 32 || (code >= 127 && code <= 159) || code === 0x2028 || code === 0x2029) {
      return `#92;u${code.toString(16).padStart(4, "0")}`;
    }
    return `#${code};`;
  });
}

interface Node {
  file: string;
  depth: number;
  missing: boolean;
  otherFiles: number;
}

interface Link {
  from: number;
  to: number;
  kind: EdgeKind;
}

export function formatDepsGraph(
  g: Pick<DepsGraph, "edgesOf" | "exists" | "missing">,
  start: string,
  { depth = 3, later = false }: GraphOptions = {},
): string {
  const kinds = later ? [...LOAD_TIME_KINDS, ...LATER_KINDS] : LOAD_TIME_KINDS;
  const rank = new Map(kinds.map((kind, i) => [kind, i]));
  const nodes: Node[] = [{ file: start, depth: 0, missing: false, otherFiles: 0 }];
  const ids = new Map([[start, 0]]);
  const discoveryLinks: Link[] = [];
  const extraLinks: Link[] = [];
  let extraCount = 0;
  for (let from = 0; from < nodes.length; from++) {
    const source = nodes[from]!;
    const retained = from < MAX_NODES;
    if (source.missing || (source.depth === depth && (!retained || depth === 0))) continue;

    // Read outgoing edges before the missing references, which the graph records lazily.
    const existing = g.edgesOf(source.file);
    const edges = existing.concat(g.missing.get(source.file) ?? [])
      .filter((edge) => rank.has(edge.kind))
      .sort((a, b) => Number(LATER_KINDS.includes(a.kind)) - Number(LATER_KINDS.includes(b.kind))
        || (a.to < b.to ? -1 : a.to > b.to ? 1 : 0)
        || rank.get(a.kind)! - rank.get(b.kind)!);
    const media = new Set<string>();
    for (const [i, edge] of edges.entries()) {
      const previous = edges[i - 1];
      if (previous?.to === edge.to && previous.kind === edge.kind) continue;
      const missing = !g.exists(edge.to);
      let to = ids.get(edge.to);
      const discovery = to === undefined;
      if (to === undefined) {
        // At the depth limit, only links back to already discovered nodes can be drawn.
        if (source.depth === depth) continue;
        if (!missing && !DRAWABLE.test(edge.to)) {
          if (retained) media.add(edge.to);
          continue;
        }
        to = nodes.length;
        ids.set(edge.to, to);
        nodes.push({ file: edge.to, depth: source.depth + 1, missing, otherFiles: 0 });
      }
      // Discover through omitted nodes so the file count still covers the full depth.
      if (!retained || to >= MAX_NODES) continue;
      if (discovery) discoveryLinks.push({ from, to, kind: edge.kind });
      else {
        extraCount++;
        if (extraLinks.length < MAX_LINKS) extraLinks.push({ from, to, kind: edge.kind });
      }
    }
    source.otherFiles = media.size;
  }

  const shown = nodes.slice(0, MAX_NODES);
  const loops = new Set(sceneCyclesFrom(g, shown.filter((node) => !node.missing).map((node) => node.file)).flat());
  const lines = ["```mermaid", "flowchart LR"];
  const missingIds: string[] = [];
  const loopIds: string[] = [];
  for (const [i, node] of shown.entries()) {
    const suffix = node.missing ? " (missing)" : node.otherFiles ? ` +${node.otherFiles} ${node.otherFiles === 1 ? "file" : "files"}` : "";
    lines.push(`  n${i}["${escapeLabel(node.file)}${suffix}"]`);
    if (node.missing) missingIds.push(`n${i}`);
    if (loops.has(node.file)) loopIds.push(`n${i}`);
  }
  // Keep every visible node connected, even when the cross-links fill the link budget.
  for (const { from, to, kind } of discoveryLinks.concat(extraLinks.slice(0, MAX_LINKS - discoveryLinks.length))) {
    const arrow = LATER_KINDS.includes(kind) ? `-. ${kind} .->` : kind === "ext_resource" ? "-->" : `-->|${kind}|`;
    lines.push(`  n${from} ${arrow} n${to}`);
  }
  if (missingIds.length) lines.push("  classDef missing stroke:#d33,stroke-dasharray: 5 5", `  class ${missingIds.join(",")} missing`);
  if (loopIds.length) lines.push("  classDef loop stroke:#a60,stroke-width:3px", `  class ${loopIds.join(",")} loop`);

  const omittedFiles = nodes.length - shown.length;
  const omittedLinks = Math.max(0, extraCount + discoveryLinks.length - MAX_LINKS);
  const notes: string[] = [];
  if (omittedFiles) notes.push(`${omittedFiles} ${omittedFiles === 1 ? "file" : "files"} left out (${MAX_NODES}-node limit).`);
  if (omittedLinks) notes.push(`${omittedLinks} ${omittedLinks === 1 ? "link" : "links"} left out (${MAX_LINKS}-link limit).`);
  lines.push(...notes.map((note) => `  %% ${note}`), "```");
  if (notes.length) lines.push("", ...notes);
  return `${lines.join("\n")}\n`;
}
