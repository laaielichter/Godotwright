/** Markdown and compact text for the project API docs (`godotwright docs`, `godot_docs`). */
import type { ClassDoc, DocText, DocsReport, MemberDoc } from "./docs.js";

const percent = (documented: number, total: number): string => (total === 0 ? "-" : `${Math.round((100 * documented) / total)}%`);

const hasDescription = (doc: DocText): boolean => doc.text !== "" || doc.deprecated !== undefined || doc.experimental !== undefined || Boolean(doc.tutorials?.length);

/** The tags of a doc comment as Markdown lines: deprecated, experimental, tutorials. */
function tagLines(doc: DocText): string[] {
  const out: string[] = [];
  if (doc.deprecated !== undefined) out.push(`**Deprecated**${doc.deprecated === true ? "" : `: ${doc.deprecated}`}`);
  if (doc.experimental !== undefined) out.push(`**Experimental**${doc.experimental === true ? "" : `: ${doc.experimental}`}`);
  for (const t of doc.tutorials ?? []) out.push(`Tutorial: [${t.title ?? t.url}](${t.url})`);
  return out;
}

/** A doc comment as one block of Markdown. */
function docBlock(doc: DocText): string {
  return [doc.text, ...tagLines(doc)].filter(Boolean).join("\n\n");
}

/** A doc comment on one line, for list items. */
function docInline(doc: DocText): string {
  return [doc.text.replace(/\s*\n+\s*/g, " "), ...tagLines(doc)].filter(Boolean).join(" ");
}

function listItem(m: MemberDoc): string {
  const doc = docInline(m.doc);
  return `- \`${m.signature}\`${doc ? `: ${doc}` : ""}`;
}

function section(title: string, level: string, members: MemberDoc[], out: string[]): void {
  if (!members.length) return;
  out.push("", `${level} ${title}`, "");
  for (const m of members) {
    if (m.kind === "function" || m.kind === "enum") {
      out.push(`${level}# ${m.name}`, "", `\`${m.signature}\``);
      const doc = docBlock(m.doc);
      if (doc) out.push("", doc);
      if (m.kind === "enum") {
        const documented = (m.values ?? []).filter((v) => v.doc);
        if (documented.length) {
          out.push("");
          for (const v of m.values ?? []) out.push(`- \`${v.name}${v.value !== undefined ? ` = ${v.value}` : ""}\`${v.doc ? `: ${v.doc.replace(/\s*\n+\s*/g, " ")}` : ""}`);
        }
      }
      out.push("");
    } else out.push(listItem(m));
  }
  while (out.at(-1) === "") out.pop();
}

/** Only the members without a doc comment (inner classes too). */
export function onlyUndocumented(c: ClassDoc): ClassDoc {
  const keep = (list: MemberDoc[]) => list.filter((m) => !m.documented);
  return { ...c, signals: keep(c.signals), enums: keep(c.enums), constants: keep(c.constants), variables: keep(c.variables), functions: keep(c.functions), inner: c.inner.map(onlyUndocumented) };
}

/** The full reference of one class as Markdown; `level` is the heading the class gets. */
export function formatClassMarkdown(c: ClassDoc, level = "#"): string {
  const out: string[] = [`${level} ${c.name}`];
  const inner = c.name.includes(".");
  const facts = [...(inner ? [] : [`\`${c.path}\``]), ...(c.extends ? [`extends \`${c.extends}\``] : []), ...(c.tool ? ["@tool"] : []), ...(c.abstract ? ["@abstract"] : [])];
  if (facts.length) out.push("", facts.join(", "));
  const doc = docBlock(c.doc);
  if (doc) out.push("", doc);
  section("Signals", `${level}#`, c.signals, out);
  section("Enums", `${level}#`, c.enums, out);
  section("Constants", `${level}#`, c.constants, out);
  section("Properties", `${level}#`, c.variables, out);
  section("Methods", `${level}#`, c.functions, out);
  for (const inner of c.inner) out.push("", formatClassMarkdown(inner, `${level}#`).trimEnd());
  while (out.at(-1) === "") out.pop();
  return `${out.join("\n")}\n`;
}

/** The members of a class that have no doc comment, as compact text. */
export function formatUndocumented(report: DocsReport, limit = 50, offset = 0): string {
  const rows = report.classes.filter((c) => c.coverage.undocumented.length || !hasDescription(c.doc));
  const out: string[] = [`undocumented public API: ${report.coverage.total - report.coverage.documented} of ${report.coverage.total} members in ${rows.length} of ${report.classes.length} scripts (${report.coverage.percent}% documented)`];
  for (const c of rows.slice(offset, offset + limit)) {
    out.push(`${c.path}${c.className ? ` (${c.className})` : ""}: ${[...(hasDescription(c.doc) ? [] : ["no description"]), ...c.coverage.undocumented].join(", ")}`);
  }
  if (rows.length > offset + limit) out.push(`+${rows.length - offset - limit} more (offset ${offset + limit})`);
  if (!rows.length) out.push("Every public member has a doc comment.");
  return `${out.join("\n")}\n`;
}

/** The project as a Markdown table: one row per script with member counts and doc coverage. */
export function formatIndexMarkdown(report: DocsReport, options: { limit?: number; offset?: number; links?: Map<string, string> } = {}): string {
  const offset = options.offset ?? 0;
  const limit = options.limit ?? report.classes.length;
  const shown = report.classes.slice(offset, offset + limit);
  const out: string[] = [
    `# ${report.project}: API reference`,
    "",
    `${report.classes.length} ${report.classes.length === 1 ? "script" : "scripts"}, ${report.coverage.documented} of ${report.coverage.total} public members documented (${report.coverage.percent}%), ${report.coverage.describedClasses} with a description.`,
    "",
    "| Class | File | Extends | Signals | Properties | Methods | Other | Documented |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const c of shown) {
    const link = options.links?.get(c.path);
    out.push(
      `| ${link ? `[${c.name}](${link})` : c.name} | \`${c.path}\` | ${c.extends ?? ""} | ${c.signals.length} | ${c.variables.length} | ${c.functions.length} | ${c.enums.length + c.constants.length + c.inner.length} | ${c.coverage.documented}/${c.coverage.total} (${percent(c.coverage.documented, c.coverage.total)}) |`,
    );
  }
  if (report.classes.length > offset + limit) out.push("", `+${report.classes.length - offset - limit} more (offset ${offset + limit})`);
  if (report.csharp) out.push("", `${report.csharp} C# ${report.csharp === 1 ? "script is" : "scripts are"} not covered (their docs are XML comments).`);
  return `${out.join("\n")}\n`;
}

/** Everything in one Markdown document: the table, then every class. */
export function formatCombinedMarkdown(report: DocsReport): string {
  return [formatIndexMarkdown(report).trimEnd(), ...report.classes.map((c) => formatClassMarkdown(c, "##").trimEnd())].join("\n\n") + "\n";
}

/** File names for one Markdown file per class: the class name, or the path when two scripts share a name. */
export function classFiles(report: DocsReport): Map<string, string> {
  const count = new Map<string, number>();
  const safe = (name: string) => name.replace(/[^\p{L}\p{N}_.-]+/gu, "_");
  for (const c of report.classes) count.set(safe(c.name).toLowerCase(), (count.get(safe(c.name).toLowerCase()) ?? 0) + 1);
  const out = new Map<string, string>();
  for (const c of report.classes) {
    const name = safe(c.name);
    const unique = count.get(name.toLowerCase()) === 1 && name.toLowerCase() !== "index";
    out.set(c.path, `${unique ? name : safe(c.path.replace(/^res:\/\//, "").replace(/\.gd$/, "").replace(/\//g, "."))}.md`);
  }
  return out;
}
