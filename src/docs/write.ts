/** Writes the project API docs to files, through the journal (so godot_undo can put files inside the project back). */
import { extname, join, resolve } from "node:path";
import { JournalWriter } from "../journal/journal.js";
import { projectRootOf } from "../scan/scan.js";
import type { DocsReport } from "./docs.js";
import { classFiles, formatClassMarkdown, formatCombinedMarkdown, formatIndexMarkdown } from "./format.js";

export interface DocsWrite {
  /** Absolute paths of the files written. */
  files: string[];
  /** The journal entry, when files inside the project were written. */
  journal?: number;
}

/**
 * Writes the docs where `out` says, and nowhere else: a path that ends in .md or .json is one combined file; anything
 * else is a folder that gets one Markdown file per class and index.md (or docs.json with format json). A protected
 * path (godotwright.json "protect") is refused.
 */
export function writeDocs(projectPath: string, report: DocsReport, out: string, format: "md" | "json"): DocsWrite {
  const root = projectRootOf(projectPath);
  const target = resolve(out);
  const journal = new JournalWriter(root, "docs", `write API docs (${report.classes.length} ${report.classes.length === 1 ? "class" : "classes"})`);
  const files: string[] = [];
  const write = (file: string, text: string) => {
    journal.write(file, text);
    files.push(file);
  };
  const ext = extname(target).toLowerCase();
  let id: number | undefined;
  try {
    if (format === "json") write(ext === ".json" ? target : join(target, "docs.json"), `${JSON.stringify(report, null, 2)}\n`);
    else if (ext === ".md") write(target, formatCombinedMarkdown(report));
    else {
      const names = classFiles(report);
      write(join(target, "index.md"), formatIndexMarkdown(report, { links: names }));
      for (const c of report.classes) write(join(target, names.get(c.path)!), formatClassMarkdown(c));
    }
  } finally {
    id = journal.commit();
  }
  return { files, ...(id !== undefined ? { journal: id } : {}) };
}
