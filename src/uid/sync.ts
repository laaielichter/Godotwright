import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, utimesSync } from "node:fs";
import { posix } from "node:path";
import { GodotApi } from "../api/api.js";
import { godotUidCache } from "../fix/uids.js";
import type { ScriptOutline } from "../godot/gdscript.js";
import type { ResourceFile } from "../godot/scene.js";
import { isCall, type Variant } from "../godot/variant.js";
import { JournalWriter } from "../journal/journal.js";
import { extension, fromResPath } from "../project/files.js";
import { changedFiles, fileAt, inGit } from "../project/git.js";
import { assertWritable } from "../project/protect.js";
import { loadProject, projectRootOf, type ProjectData } from "../scan/scan.js";
import { isUidText, seededUid, UID_FILE_EXTENSIONS } from "../scene/uid.js";

/**
 * `godotwright uid sync` / `godot_uid`: keeps the `.uid` files of Godot 4.4+ next to the files they belong to. A script
 * or shader moved outside the editor (git mv, an IDE, an agent) leaves its `.uid` behind; Godot then gives the moved file
 * a new uid on its next scan (4.4: random; 4.5+: made from the project name, the new path and the file's MD5, checked in
 * ResourceUID::create_id_for_path), and nothing says so until a reference by the old uid fails to load. This finds each `.uid`
 * whose file is gone, pairs it with the file that moved (git renames first, then a case-only rename, then the references,
 * then the same content as the committed file, then the same name if the file declares what its references use), moves
 * it there, and points the `ext_resource` paths and quoted `res://` paths that name the old place at the new one, uid
 * kept. A moved file the editor already gave a new uid that nothing uses gets the old one back. Files without a `.uid` get
 * the uid their references use, or a new one so every machine has the same. Two candidates that both fit, or one that
 * only has the name, are never guessed: they are listed to check by hand. Uid clashes and references to uids no file has
 * are reported.
 */

/** How a `.uid` file left behind was paired with the file it belongs to, strongest first. */
export type UidEvidence = "git rename" | "case-only rename" | "references" | "same content" | "same name";
const STRENGTH: Record<UidEvidence, number> = { "git rename": 5, "case-only rename": 4, references: 3, "same content": 2, "same name": 1 };

export interface UidMove {
  /** The `.uid` file left behind (res://). */
  from: string;
  /** Where it goes: next to `source` (res://). */
  to: string;
  uid: string;
  /** The file it belongs to, at its new path. */
  source: string;
  how: UidEvidence;
  /** The source already had a `.uid` with this uid, which nothing uses: it is replaced. */
  replaces?: string;
}

export interface UidPathEdit {
  file: string;
  /** 1-based line. */
  line: number;
  /** The path as written before and after (an ext_resource may write it relative to its file). */
  from: string;
  to: string;
  kind: "ext_resource" | "text";
}

export interface UidStamp {
  /** The new `.uid` file (res://). */
  file: string;
  uid: string;
  /** The uid references to the file already use (it lost its .uid), not a new one. */
  restored: boolean;
  /** References that use it, for a restored uid. */
  refs: number;
}

export interface UidDelete {
  file: string;
  uid: string;
  why: string;
}

export interface UidByHand {
  /** The `.uid` file or source in question. */
  file: string;
  uid?: string;
  candidates: string[];
  why: string;
}

export interface UidClash {
  uid: string;
  files: string[];
}

export interface UidUnowned {
  file: string;
  line: number;
  uid: string;
  why: string;
}

export interface UidSyncReport {
  project: string;
  /** The project uses .uid files (Godot 4.4 or later, or .uid files are there). */
  uidFiles: boolean;
  /** Git renames and committed versions were used to pair moved files. */
  git: boolean;
  moves: UidMove[];
  paths: UidPathEdit[];
  stamps: UidStamp[];
  deletes: UidDelete[];
  byHand: UidByHand[];
  clashes: UidClash[];
  unowned: UidUnowned[];
  notes: string[];
  /** Nothing to change and nothing to report. */
  inSync: boolean;
  written: boolean;
  journal?: number;
}

export interface UidSyncOptions {
  /** Apply the plan through the journal (default: only plan it). */
  write?: boolean;
  /** Use git renames and the committed versions to pair moved files (default: when the project is in git). */
  git?: boolean;
  /** Also give scripts and shaders in res://addons/ without a .uid one (they are never left out of the pairing). */
  includeAddons?: boolean;
}

/** Text files whose quoted `res://` paths and `"uid://..."` strings count as references. */
const TEXT_FILES = new Set(["gd", "cs", "gdshader", "gdshaderinc", "tscn", "tres", "godot", "cfg"]);

interface Text {
  lines: string[];
  eol: string;
  original: string[];
}

interface Orphan {
  /** The .uid file. */
  file: string;
  /** The file it was next to, which is gone. */
  owner: string;
  uid: string;
}

interface ExtRef {
  file: string;
  line: number;
  id: string;
  type: string;
  uid?: string;
  path?: string;
  /** The path as written when it is relative to the file. */
  written?: string;
}

interface Pick {
  source: string;
  how: UidEvidence;
  replaces?: string;
}

const sha1 = (data: string | Uint8Array) => createHash("sha1").update(data).digest("hex");
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const baseName = (file: string) => file.slice(file.lastIndexOf("/") + 1);
const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
const MOVE_BY_HAND = "move the .uid file next to the file it belongs to (or delete it), then run again";

export function syncUids(path: string, options: UidSyncOptions = {}): UidSyncReport {
  const root = projectRootOf(path);
  const data = loadProject(root);
  const own = (file: string) => !data.external.has(file) && !file.includes("::");
  const fileSet = new Set(data.files);
  const lower = new Map<string, string>();
  for (const f of data.files) if (!lower.has(f.toLowerCase())) lower.set(f.toLowerCase(), f);
  // A path the listing has only in another case is not there: existsSync says it is on a case-insensitive file system
  // (macOS, Windows), but a case-sensitive checkout (Linux, CI) does not find it, and neither does the scan.
  const exists = (res: string) => fileSet.has(res) || (!lower.has(res.toLowerCase()) && existsSync(fromResPath(root, res)));
  const notes: string[] = [];

  const texts = new Map<string, Text>();
  const textOf = (file: string): Text => {
    let t = texts.get(file);
    if (!t) {
      let source = "";
      try {
        source = readFileSync(fromResPath(root, file), "utf8");
      } catch {
        // Unreadable: no lines, so nothing is changed in it.
      }
      const lines = source.split(/\r?\n/);
      t = { lines, eol: source.includes("\r\n") ? "\r\n" : "\n", original: [...lines] };
      texts.set(file, t);
    }
    return t;
  };

  // Who has each uid now: a header, a .uid file next to its file, or an .import file.
  const owners = new Map<string, string[]>();
  for (const c of data.uidClaims) {
    if (!isUidText(c.uid)) continue;
    const list = owners.get(c.uid) ?? [];
    if (!list.includes(c.file)) list.push(c.file);
    owners.set(c.uid, list);
  }

  // .uid files: next to their file, or left behind.
  const orphans: Orphan[] = [];
  const hasUidFile = new Set<string>();
  const uidIn = new Map<string, string>();
  for (const file of data.files) {
    if (!file.endsWith(".uid")) continue;
    const owner = file.slice(0, -".uid".length);
    const uid = (textOf(file).lines[0] ?? "").trim();
    if (exists(owner)) {
      hasUidFile.add(owner);
      uidIn.set(owner, uid);
    } else if (own(file)) orphans.push({ file, owner, uid });
  }

  const version = /^(\d+)\.(\d+)/.exec(data.map.project.godotVersion ?? "");
  const modern = version ? Number(version[1]) > 4 || (Number(version[1]) === 4 && Number(version[2]) >= 4) : false;
  const uidFiles = modern || hasUidFile.size > 0 || orphans.length > 0;
  // A C# script gets a .uid file from Godot's .NET build; a project without a .csproj is not built with it.
  const csharp = data.files.some((f) => /^res:\/\/[^/]+\.csproj$/i.test(f)) || data.files.some((f) => f.endsWith(".cs.uid"));
  const kinds = new Set(UID_FILE_EXTENSIONS.filter((e) => e !== "cs" || csharp));

  // References: ext_resource lines, and "uid://..." strings in code, scenes, resources and settings.
  const extRefs: ExtRef[] = [];
  for (const [file, parsed] of data.resources) {
    if (!own(file)) continue;
    for (const e of parsed.extResources) extRefs.push({ file, line: e.line, id: e.id, type: e.type, ...(e.uid ? { uid: e.uid } : {}), ...(e.path ? { path: e.path } : {}), ...(e.pathAsWritten ? { written: e.pathAsWritten } : {}) });
  }
  const textFiles = data.files.filter((f) => own(f) && TEXT_FILES.has(extension(f)));
  const textUids: { file: string; line: number; uid: string }[] = [];
  for (const file of textFiles) {
    textOf(file).lines.forEach((line, i) => {
      if (!line.includes("uid://") || /^\[(gd_scene|gd_resource|ext_resource)\b/.test(line)) return;
      for (const m of line.matchAll(/["'](uid:\/\/[a-z0-9]+)["']/g)) textUids.push({ file, line: i + 1, uid: m[1]! });
    });
  }
  for (const r of extRefs) if (r.path?.startsWith("uid://")) textUids.push({ file: r.file, line: r.line, uid: r.path });
  const usesOf = (uid: string): string[] => [
    ...extRefs.filter((r) => r.uid === uid).map((r) => `${r.file}:${r.line}`),
    ...textUids.filter((t) => t.uid === uid).map((t) => `${t.file}:${t.line}`),
  ];
  /** Quoted uses of a res:// path in text (ext_resource lines included), as file:line. */
  const pathUses = (target: string): string[] => {
    const pattern = new RegExp(`["']\\*?${esc(target)}(?=["']|::)`);
    const out = new Set(extRefs.filter((r) => r.path === target).map((r) => `${r.file}:${r.line}`));
    for (const file of textFiles) textOf(file).lines.forEach((l, i) => l.includes(target) && pattern.test(l) && out.add(`${file}:${i + 1}`));
    return [...out];
  };

  // Git: renames in the working tree and in recent history, the files at HEAD, and the committed version of a file.
  const useGit = options.git !== false && inGit(root);
  const view = useGit && orphans.length ? readGitView(root) : undefined;
  const committedHash = (file: string): string | undefined => {
    if (!useGit || (view?.head && !view.head.has(file))) return undefined;
    try {
      const b = fileAt(root, "HEAD", file);
      return b ? contentHash(b) : undefined;
    } catch {
      return undefined;
    }
  };
  const hashes = new Map<string, string>();
  const hashOf = (file: string): string => {
    let h = hashes.get(file);
    if (h === undefined) {
      try {
        h = contentHash(readFileSync(fromResPath(root, file)));
      } catch {
        h = "";
      }
      hashes.set(file, h);
    }
    return h;
  };

  /** New since HEAD: untracked, or added and not committed yet (a file moved with a plain mv is). */
  const fresh = (f: string) => view?.head !== undefined && !view.head.has(f);
  /** Committed and unchanged at its own path: while the file a .uid belonged to is still in HEAD, this one did not move. */
  const unmoved = (f: string) => view?.head !== undefined && view.changedKnown && view.head.has(f) && !view.changed.has(f);
  /**
   * Files of the project that could be the one a .uid belongs to: the same kind, here, and without a .uid, or new since
   * HEAD with a .uid of their own (the editor gives a moved file a new one on its next scan).
   */
  const pool = (ext: string, ownerAtHead: boolean) =>
    data.files.filter((f) => own(f) && extension(f) === ext && !f.endsWith(".uid") && (!hasUidFile.has(f) || fresh(f)) && !(ownerAtHead && unmoved(f)));
  let api: GodotApi | undefined;
  const engine = () => (api ??= GodotApi.load());

  const picks = new Map<string, Pick>();
  const deletes: UidDelete[] = [];
  const byHand: UidByHand[] = [];
  /** Old path to new path, for the references to rewrite (moved files, and files whose uid now lives elsewhere). */
  const movedTo = new Map<string, Set<string>>();
  const addMoved = (from: string, to: string) => movedTo.set(from, new Set([...(movedTo.get(from) ?? []), to]));

  /** The file a .uid left behind belongs to, from the strongest evidence that names exactly one; or why a person must choose. */
  const pair = (o: Orphan): Pick | { hand: UidByHand } | { drop: string; why: string } | undefined => {
    const ext = extension(o.owner);
    const hand = (candidates: string[], why: string) => ({ hand: { file: o.file, uid: o.uid, candidates, why } });
    const uses = () => [...new Set([...usesOf(o.uid), ...pathUses(o.owner)])];
    /** The file the evidence names: it takes this .uid, or (when it has a .uid of its own) the one of the two nothing uses goes. */
    const settle = (to: string, how: UidEvidence): Pick | { hand: UidByHand } | { drop: string; why: string } | undefined => {
      if (!hasUidFile.has(to)) return { source: to, how };
      const theirs = uidIn.get(to) ?? "";
      if (theirs === o.uid) return undefined;
      const said = how === "git rename" ? "git" : how;
      const theirsUsed = isUidText(theirs) ? usesOf(theirs).length : 0;
      if (!usesOf(o.uid).length) return { drop: to, why: `${o.owner} moved to ${to} (${said}), which has its own uid ${theirs}; nothing uses this one` };
      if (!theirsUsed && isUidText(o.uid)) return { source: to, how, replaces: theirs };
      return hand([to], `${o.owner} moved to ${to} (${said}), but ${to}.uid has ${theirs} and both uids are used: keep one uid and point the references at it`);
    };
    // 1. Git says where the file went. A file still in HEAD was moved since the last commit: only a rename between HEAD and
    // the working tree counts (an old rename of the same path in history was of another file). A file gone from HEAD
    // follows its newest rename in history, then the later renames of the new path.
    const atHead = view?.head?.has(o.owner) ?? false;
    const committed = atHead ? o.owner : view ? movedInHistory(view.history, o.owner) : undefined;
    let to = view?.tree.get(o.owner) ?? (committed !== o.owner ? committed : undefined);
    if (to && !atHead && view?.tree.has(to)) to = view.tree.get(to);
    if (to && exists(to) && extension(to) === ext && !to.endsWith(".uid")) return settle(to, "git rename");
    const candidates = pool(ext, atHead);
    // 2. The same path in another case: a case-only rename (Player.gd to player.gd).
    const cased = candidates.filter((f) => f !== o.owner && f.toLowerCase() === o.owner.toLowerCase());
    if (cased.length === 1) return settle(cased[0]!, "case-only rename");
    if (cased.length > 1) return hand(cased, `${cased.join(", ")} differ from ${o.owner} only in case; ${MOVE_BY_HAND}`);
    // 3. References that name this uid with the file's new path.
    const named = [...new Set(extRefs.filter((r) => r.uid === o.uid && r.path && r.path !== o.owner && exists(r.path) && extension(r.path) === ext).map((r) => r.path!))];
    if (named.length === 1) return settle(named[0]!, "references");
    if (named.length > 1) return hand(named, `references name ${o.uid} with ${named.length} different paths (${named.join(", ")}); ${MOVE_BY_HAND}`);
    // Of several that fit, a file the editor has not scanned yet (no .uid) is the one moved since; then the same name.
    const narrow = (list: string[]) => {
      const bare = list.filter((f) => !hasUidFile.has(f));
      return bare.length ? bare : list;
    };
    // 4. The same content as the file had at the last commit (at its path then, when git saw it move earlier).
    const committedContent = committed ? committedHash(committed) : undefined;
    if (committedContent) {
      const matched = candidates.filter((f) => hashOf(f) === committedContent);
      // A new file with a .uid of its own and another name may be a new script made from the same template (Godot's
      // stock templates are byte-identical): content alone does not say it is the file that moved.
      let same = matched.filter((f) => !hasUidFile.has(f) || baseName(f) === baseName(o.owner));
      if (!same.length && matched.length && uses().length) {
        const one = matched.length === 1;
        return hand(matched, `${list(matched)} ${one ? "has" : "have"} the content ${o.owner} had at the last commit, but ${one ? "has" : "each has"} a .uid of its own and another name, so ${one ? "it" : "each"} may be a new file made from the same template; ${MOVE_BY_HAND}`);
      }
      if (same.length > 1) same = narrow(same);
      if (same.length > 1) same = same.filter((f) => baseName(f) === baseName(o.owner));
      if (same.length === 1) return settle(same[0]!, "same content");
      if (same.length > 1) return hand(same, `${same.length} files have the content ${o.owner} had at the last commit (${same.join(", ")}); ${MOVE_BY_HAND}`);
    }
    // 5. The same name, and it declares what the references use. A name alone, with nothing to check, is no evidence.
    const sameName = candidates.filter((f) => baseName(f) === baseName(o.owner));
    if (!sameName.length) return undefined;
    const expected = expectations(data, o.owner, o.uid);
    const fits = new Map(sameName.map((f) => [f, fitOf(data, f, expected, engine)]));
    const fitting = narrow(sameName.filter((f) => !fits.get(f)!.missing.length && fits.get(f)!.declared > 0));
    if (fitting.length === 1) return settle(fitting[0]!, "same name");
    if (fitting.length > 1) return hand(fitting, `${fitting.length} files of that name fit (${fitting.join(", ")}); ${MOVE_BY_HAND}`);
    const unchecked = sameName.filter((f) => !fits.get(f)!.missing.length);
    if (unchecked.length) {
      const used = uses();
      // Nothing uses it either: whichever file it was, nothing breaks; it is deleted as unused below.
      if (!used.length) return undefined;
      return hand(
        unchecked,
        `only the name of ${list(unchecked)} matches, and nothing tells whether ${unchecked.length === 1 ? "it is" : "one of them is"} the file that moved: no scene or resource that uses it sets a property, connects a method or sets a shader parameter ${unchecked.length === 1 ? "it declares" : "one of them declares"} (used by ${list(used)}); ${MOVE_BY_HAND}`,
      );
    }
    return hand(sameName, `${sameName.join(", ")} ${sameName.length === 1 ? "has" : "have"} that name, but not what the references use (${fits.get(sameName[0]!)!.missing.join(", ")}); ${MOVE_BY_HAND}`);
  };

  for (const o of orphans) {
    const found = pair(o);
    // Its uid lives with another file now (a copy with its .uid, or a .uid copied by hand).
    const have = isUidText(o.uid) ? owners.get(o.uid) : undefined;
    if (have?.length) {
      if (found && "how" in found) {
        byHand.push({ file: o.file, uid: o.uid, candidates: [found.source, ...have], why: `${o.owner} moved to ${found.source} (${found.how}), but ${have.join(", ")} has ${o.uid} as well: move the .uid there, then give the copy a new uid (fix rule structure/duplicate-uid)` });
        continue;
      }
      deletes.push({ file: o.file, uid: o.uid, why: `${have.join(", ")} has this uid now; ${o.owner} is gone` });
      if (have.length === 1) addMoved(o.owner, have[0]!);
      continue;
    }
    if (found && "hand" in found) byHand.push(found.hand);
    else if (found && "drop" in found) {
      deletes.push({ file: o.file, uid: o.uid, why: found.why });
      addMoved(o.owner, found.drop);
    } else if (found) picks.set(o.file, found);
    else {
      // Nothing fits: the file was deleted (or git says it moved to a file with its own uid).
      const used = usesOf(o.uid);
      const byPath = pathUses(o.owner);
      if (!used.length && !byPath.length) deletes.push({ file: o.file, uid: o.uid, why: `${o.owner} is gone and nothing uses ${isUidText(o.uid) ? o.uid : "it"}` });
      else {
        const uses = [...new Set([...used, ...byPath])];
        // Files of that name with a .uid of their own: one may be this file, moved, with the new uid the editor gave it.
        const atHead = view?.head?.has(o.owner) ?? false;
        const alike = data.files.filter((f) => own(f) && hasUidFile.has(f) && extension(f) === extension(o.owner) && baseName(f) === baseName(o.owner) && !(atHead && unmoved(f)));
        const maybe = alike.length ? `if ${list(alike)} is that file, moved (it has a .uid of its own), put this .uid in place of its own or point the references at its uid; else ` : "";
        byHand.push({ file: o.file, uid: o.uid, candidates: alike, why: `${o.owner} is gone, but ${plural(uses.length, "reference")} still ${uses.length === 1 ? "uses" : "use"} it (${list(uses)}): ${maybe}restore the file, or change them` });
      }
    }
  }

  // One file for two .uid files, or one uid for two files: the stronger evidence keeps it, the same strength is a
  // choice for a person.
  const contested = (key: (p: Pick, orphan: string) => string, why: (o: string, others: string[], p: Pick) => string) => {
    const groups = new Map<string, string[]>();
    for (const [orphan, p] of picks) groups.set(key(p, orphan), [...(groups.get(key(p, orphan)) ?? []), orphan]);
    for (const list of groups.values()) {
      if (list.length < 2) continue;
      const ranked = [...list].sort((a, b) => STRENGTH[picks.get(b)!.how] - STRENGTH[picks.get(a)!.how]);
      const top = STRENGTH[picks.get(ranked[0]!)!.how];
      const losers = ranked.filter((o) => STRENGTH[picks.get(o)!.how] === top).length > 1 ? ranked : ranked.slice(1);
      for (const o of losers) {
        const p = picks.get(o)!;
        picks.delete(o);
        byHand.push({ file: o, uid: orphans.find((x) => x.file === o)!.uid, candidates: [p.source], why: why(o, list.filter((x) => x !== o), p) });
      }
    }
  };
  contested((p) => p.source, (_o, others, p) => `${p.source} fits, and fits ${others.join(", ")} as well; ${MOVE_BY_HAND}`);
  const uidOf = new Map(orphans.map((o) => [o.file, o.uid]));
  contested((_p, orphan) => uidOf.get(orphan)!, (_o, others, p) => `${others.join(", ")} holds the same uid; moving both would give two files one uid: move this one next to ${p.source} by hand and give one of them a new uid`);

  const moves: UidMove[] = [];
  for (const o of orphans) {
    const p = picks.get(o.file);
    if (!p) continue;
    moves.push({ from: o.file, to: `${p.source}.uid`, uid: o.uid, source: p.source, how: p.how, ...(p.replaces !== undefined ? { replaces: p.replaces } : {}) });
    addMoved(o.owner, p.source);
  }

  // References to the old places: ext_resource paths (uid kept), then quoted res:// paths in text.
  const paths: UidPathEdit[] = [];
  const edit = (file: string, index: number, after: string, from: string, to: string, kind: UidPathEdit["kind"]) => {
    const t = textOf(file);
    if (t.lines[index] === undefined || t.lines[index] === after) return;
    t.lines[index] = after;
    paths.push({ file, line: index + 1, from, to, kind });
  };
  const target = new Map<string, string>();
  for (const [from, set] of movedTo) if (set.size === 1) target.set(from, [...set][0]!);
  const movedUid = new Map(moves.map((m) => [m.uid, m.source]));
  // A .uid a person must decide on: its uid and its old path stay as they are until then.
  const doubtful = new Set(byHand.flatMap((b) => (b.file.endsWith(".uid") ? [b.uid ?? "", b.file.slice(0, -".uid".length)] : [])));
  for (const r of extRefs) {
    if (!r.path || r.path.startsWith("uid://") || doubtful.has(r.path) || (r.uid && doubtful.has(r.uid))) continue;
    // A missing path follows the file its uid names (Godot loads that one): a moved script, or a scene moved outside the
    // editor, which keeps its uid in its header. Without such a uid, it follows the file that moved from there.
    let to: string | undefined;
    if (r.uid && isUidText(r.uid) && !exists(r.path)) {
      const have = owners.get(r.uid);
      to = movedUid.get(r.uid) ?? (have?.length === 1 ? have[0] : undefined);
      if (to && !movedTo.has(r.path)) addMoved(r.path, to);
    }
    to ??= target.get(r.path);
    if (!to || to === r.path) continue;
    const line = textOf(r.file).lines[r.line - 1] ?? "";
    const written = r.written ? pathFor(r.file, to) : to;
    const after = line.replace(/(\bpath=")([^"]*)(")/, (m: string, a: string, p: string, b: string) => (p === (r.written ?? r.path) ? `${a}${written}${b}` : m));
    edit(r.file, r.line - 1, after, r.written ?? r.path, written, "ext_resource");
  }
  for (const [from, set] of movedTo) {
    if (set.size !== 1 || exists(from)) continue;
    const to = [...set][0]!;
    const pattern = new RegExp(`(["'])(\\*?)${esc(from)}(?=["']|::)`, "g");
    for (const file of textFiles) {
      const t = textOf(file);
      t.lines.forEach((l, i) => {
        if (!l.includes(from) || /^\[ext_resource\b/.test(l)) return;
        const after = l.replace(pattern, `$1$2${to}`);
        if (after !== l) edit(file, i, after, from, to, "text");
      });
    }
  }

  // Files without a .uid: the uid their references use (it was lost), or a new one so every machine has the same.
  const stamps: UidStamp[] = [];
  const handled = new Set([...picks.values()].map((p) => p.source));
  const inQuestion = new Set(byHand.flatMap((b) => b.candidates));
  const orphanUids = new Set(orphans.map((o) => o.uid));
  let missingChecked = uidFiles;
  const missing = uidFiles ? data.files.filter((f) => own(f) && kinds.has(extension(f)) && !hasUidFile.has(f) && !handled.has(f) && (options.includeAddons || !f.startsWith("res://addons/"))) : [];
  if (missing.length && useGit && gitIgnores(root, `${missing[0]!}.uid`)) {
    missingChecked = false;
    notes.push(`git ignores ${missing[0]}.uid, so each checkout makes its own uids; files without a .uid are not counted (commit .uid files so references by uid work for everyone)`);
  }
  const taken = new Set<string>([...owners.keys(), ...orphanUids, ...extRefs.flatMap((r) => (r.uid ? [r.uid] : [])), ...textUids.map((t) => t.uid)]);
  if (missingChecked) {
    const wantedBy = new Map<string, Map<string, number>>();
    for (const file of missing) {
      const counts = new Map<string, number>();
      for (const r of extRefs) {
        if (r.path !== file || !r.uid || !isUidText(r.uid) || owners.has(r.uid) || orphanUids.has(r.uid)) continue;
        counts.set(r.uid, (counts.get(r.uid) ?? 0) + 1);
      }
      wantedBy.set(file, counts);
    }
    const claimedBy = new Map<string, string[]>();
    for (const [file, counts] of wantedBy) for (const uid of counts.keys()) claimedBy.set(uid, [...(claimedBy.get(uid) ?? []), file]);
    for (const file of missing) {
      if (inQuestion.has(file)) continue;
      // A .uid whose name differs only in case is that file on a case-insensitive file system: a new one would overwrite it.
      const cased = lower.get(`${file}.uid`.toLowerCase());
      if (cased !== undefined && cased !== `${file}.uid`) {
        const other = cased.slice(0, -".uid".length);
        const why = fileSet.has(other)
          ? `has no .uid, and ${file}.uid would differ from ${cased} only in case: macOS and Windows ignore case, so there it would overwrite the .uid of ${other}; rename one of the two files`
          : `has no .uid, but ${cased} differs from ${file}.uid only in case: macOS and Windows ignore case, so there a new .uid would overwrite it; if it is this file's, rename it to ${baseName(file)}.uid`;
        byHand.push({ file, candidates: [cased], why });
        continue;
      }
      const counts = wantedBy.get(file)!;
      if (counts.size > 1) {
        byHand.push({ file, candidates: [...counts.keys()], why: `has no .uid, and references name it with ${counts.size} different uids (${[...counts.keys()].join(", ")}): pick the one to keep` });
        continue;
      }
      const [uid, n] = [...counts][0] ?? [];
      if (uid && (claimedBy.get(uid)?.length ?? 0) > 1) {
        byHand.push({ file, uid, candidates: claimedBy.get(uid)!, why: `has no .uid, and references give ${uid} to ${claimedBy.get(uid)!.length} files` });
        continue;
      }
      // A new uid from the project's name, the path and the content: the plan shows the uid the write gives.
      const fresh = uid ?? seededUid(`${data.map.project.name ?? ""}\u0000${file}\u0000${hashOf(file)}`, taken);
      taken.add(fresh);
      stamps.push({ file: `${file}.uid`, uid: fresh, restored: uid !== undefined, refs: n ?? 0 });
    }
  }

  // Uid clashes, and references to uids that no file has (after the plan).
  const clashes: UidClash[] = [...owners].filter(([, files]) => files.length > 1).map(([uid, files]) => ({ uid, files: [...files].sort() }));
  const ownedAfter = new Set([...owners.keys(), ...moves.map((m) => m.uid), ...stamps.map((s) => s.uid)]);
  const unowned: UidUnowned[] = [];
  const looseOrphan = new Map(orphans.filter((o) => !picks.has(o.file)).map((o) => [o.uid, o.file]));
  const claimed = new Set(data.uidClaims.map((c) => c.file));
  const readable = (file: string) => uidReadable(data, claimed, file);
  let cache: Map<string, string> | undefined;
  const cachedElsewhere = (uid: string) => {
    cache ??= godotUidCache(root);
    const path = cache.get(uid);
    return path !== undefined && exists(path) && !readable(path);
  };
  const seen = new Set<string>();
  const report = (file: string, line: number, uid: string, why: string) => {
    const key = `${file}:${line}:${uid}`;
    if (seen.has(key)) return;
    seen.add(key);
    unowned.push({ file, line, uid, why });
  };
  for (const r of extRefs) {
    if (!r.uid || !isUidText(r.uid) || ownedAfter.has(r.uid) || r.path?.startsWith("uid://")) continue;
    const to = r.path ? (target.get(r.path) ?? r.path) : undefined;
    if (to && exists(to) && !readable(to)) continue;
    // Where git ignores .uid files, a script without one is how every checkout looks (see the note).
    if (!missingChecked && to && kinds.has(extension(to)) && !hasUidFile.has(to)) continue;
    if (cachedElsewhere(r.uid)) continue;
    const orphan = looseOrphan.get(r.uid);
    if (orphan) report(r.file, r.line, r.uid, `only ${orphan} has it, and its file is gone`);
    else if (to && exists(to)) report(r.file, r.line, r.uid, `no file has it: Godot loads ${to} by its path and warns on every load (fix rule structure/unknown-uid)`);
    else report(r.file, r.line, r.uid, `no file has it and ${to ?? "the path"} is not there: the load fails`);
  }
  for (const t of textUids) {
    if (!isUidText(t.uid) || ownedAfter.has(t.uid) || cachedElsewhere(t.uid)) continue;
    const orphan = looseOrphan.get(t.uid);
    report(t.file, t.line, t.uid, orphan ? `only ${orphan} has it, and its file is gone` : "no file has it: the load fails");
  }

  moves.sort((a, b) => a.from.localeCompare(b.from));
  paths.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  stamps.sort((a, b) => a.file.localeCompare(b.file));
  deletes.sort((a, b) => a.file.localeCompare(b.file));
  byHand.sort((a, b) => a.file.localeCompare(b.file));
  unowned.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  const inSync = !moves.length && !paths.length && !stamps.length && !deletes.length && !byHand.length && !clashes.length && !unowned.length;
  const out: UidSyncReport = { project: root, uidFiles, git: useGit, moves, paths, stamps, deletes, byHand, clashes, unowned, notes, inSync, written: false };
  if (!options.write || (!moves.length && !paths.length && !stamps.length && !deletes.length)) return out;

  // Apply: every file or none is checked against the protected paths first, then written through the journal.
  const full = (res: string) => fromResPath(root, res);
  const changed = [...texts].filter(([, t]) => t.lines.some((l, i) => l !== t.original[i]));
  for (const p of [...changed.map(([f]) => f), ...moves.flatMap((m) => [m.from, m.to]), ...stamps.map((s) => s.file), ...deletes.map((d) => d.file)]) assertWritable(full(p));
  const journal = new JournalWriter(root, "uid sync", `uid sync: ${plural(moves.length, "move")}, ${plural(paths.length, "path")}, ${plural(stamps.length, "new .uid file")}`);
  const remove = (res: string) => {
    journal.remember(full(res));
    rmSync(full(res), { force: true });
  };
  for (const [file, t] of changed) journal.write(full(file), t.lines.join(t.eol));
  for (const m of moves) {
    if (m.replaces !== undefined) {
      // The old .uid goes first: on a case-insensitive file system a name that differs only in case is the same file.
      remove(m.from);
      journal.write(full(m.to), `${m.uid}\n`);
    } else if (m.from.toLowerCase() === m.to.toLowerCase()) {
      // A case-only rename: on a case-insensitive file system the new name is taken by the file itself, so go through a
      // free name (the journal records one move).
      let step = `${m.to}.case`;
      for (let i = 1; existsSync(full(step)); i++) step = `${m.to}.case${i}`;
      journal.move(full(m.from), full(step));
      journal.move(full(step), full(m.to));
    } else journal.move(full(m.from), full(m.to));
  }
  for (const s of stamps) journal.write(full(s.file), `${s.uid}\n`);
  for (const d of deletes) remove(d.file);
  const id = journal.commit();
  // Godot's file cache rereads a .uid file only when the file it belongs to changed.
  const now = new Date();
  for (const res of [...moves.map((m) => m.source), ...stamps.map((s) => s.file.slice(0, -".uid".length))]) {
    try {
      utimesSync(full(res), now, now);
    } catch {
      // Only a hint to the editor; the .uid file is right either way.
    }
  }
  return { ...out, written: true, ...(id ? { journal: id } : {}) };
}

/** A file's content for comparing versions: the bytes with line endings made \n, so a checkout with autocrlf still matches. */
function contentHash(data: Uint8Array): string {
  return sha1(Buffer.from(data).toString("utf8").replace(/\r\n/g, "\n"));
}

/** The path to write in `holder` for `target`, relative to the holder's folder (as the file wrote it). */
function pathFor(holder: string, target: string): string {
  const rel = posix.relative(posix.dirname(holder.replace(/^res:\/\//, "")), target.replace(/^res:\/\//, ""));
  return rel === "" ? posix.basename(target) : rel;
}

/** Whether the uid of a file can be read from the files: a text scene or resource, or a file with a .uid or .import file. */
function uidReadable(data: ProjectData, claimed: Set<string>, file: string): boolean {
  const ext = extension(file);
  if (ext === "tscn" || ext === "tres") return data.resources.has(file);
  return UID_FILE_EXTENSIONS.includes(ext) || claimed.has(file);
}

function list(items: string[], max = 3): string {
  return items.slice(0, max).join(", ") + (items.length > max ? ` and ${items.length - max} more` : "");
}

/** git: a read-only command in the project folder; undefined when it fails. */
function git(root: string, args: string[]): Buffer | undefined {
  try {
    return execFileSync("git", ["-C", root, "-c", "core.quotepath=off", ...args], { stdio: ["ignore", "pipe", "ignore"], timeout: 20_000, maxBuffer: 64 * 1024 * 1024 });
  } catch {
    return undefined;
  }
}

/** One change of a commit, as `git log --name-status` shows it: R (from, path), A, M or D (path). */
interface HistoryChange {
  code: string;
  path: string;
  from?: string;
}

/** What git knows of the project, for pairing: renames since HEAD, the files at HEAD, and the recent history. */
export interface GitView {
  /** Old res:// path to new, between HEAD and the working tree (a git mv, or a move git add saw). */
  tree: Map<string, string>;
  /** The project's files at HEAD; undefined without a commit. */
  head?: Set<string>;
  /** Files that differ from HEAD: modified, added, deleted, renamed (both paths) or untracked. */
  changed: Set<string>;
  /** Whether `changed` could be read. */
  changedKnown: boolean;
  /** The last 300 commits that touched the project, newest first, with their changes. */
  history: HistoryChange[][];
}

export function readGitView(root: string): GitView {
  const tree = new Map<string, string>();
  const changed = new Set<string>();
  let changedKnown = false;
  try {
    for (const c of changedFiles(root, "HEAD")) {
      changed.add(c.file);
      if (c.status === "renamed" && c.from) {
        tree.set(c.from, c.file);
        changed.add(c.from);
      }
    }
    changedKnown = true;
  } catch {
    // No commit yet, or git failed: history may still help.
  }
  // Renames in the index: a `git mv` followed by edits shows as a delete and an add against the working tree, while
  // the index still holds the rename. A rename the working tree shows wins.
  if (changedKnown) {
    const staged = (git(root, ["diff", "--cached", "--name-status", "-z", "-M", "--relative", "HEAD", "--", "."])?.toString("utf8") ?? "").split("\0");
    for (let i = 0; i < staged.length - 1; ) {
      const code = staged[i++]!;
      if (code.startsWith("R") || code.startsWith("C")) {
        const from = staged[i++]!;
        const to = staged[i++]!;
        if (!code.startsWith("R") || /^(\.godot|\.git)\//.test(to) || /^(\.godot|\.git)\//.test(from)) continue;
        const f = `res://${from}`;
        const t = `res://${to}`;
        if (tree.has(f) || !existsSync(fromResPath(root, t))) continue;
        tree.set(f, t);
        changed.add(f);
        changed.add(t);
      } else i++;
    }
  }
  const listing = git(root, ["ls-tree", "-r", "--name-only", "-z", "HEAD", "--", "."]);
  const head = listing ? new Set(listing.toString("utf8").split("\0").filter(Boolean).map((f) => `res://${f}`)) : undefined;
  const history: HistoryChange[][] = [];
  const parts = (git(root, ["log", "-M", "--name-status", "-z", "--format=%x01", "--relative", "-n", "300", "--", "."])?.toString("utf8") ?? "").split("\0");
  let commit: HistoryChange[] | undefined;
  for (let i = 0; i < parts.length; ) {
    const code = parts[i++]!.trim();
    if (!code) continue;
    if (code === "\u0001") {
      history.push((commit = []));
      continue;
    }
    if (code.startsWith("R") || code.startsWith("C")) {
      const from = parts[i++];
      const to = parts[i++];
      if (from && to) commit?.push(code.startsWith("R") ? { code: "R", from: `res://${from}`, path: `res://${to}` } : { code: "A", path: `res://${to}` });
    } else {
      const path = parts[i++];
      if (path) commit?.push({ code: code.slice(0, 1), path: `res://${path}` });
    }
  }
  return { tree, ...(head ? { head } : {}), changed, changedKnown, history };
}

/**
 * Where a file that is gone from HEAD is now, by git history: its newest change must be a rename (a deletion, or a
 * path added again later, is no move), followed through the later renames of the new path. Undefined when it was not moved.
 */
export function movedInHistory(history: HistoryChange[][], file: string): string | undefined {
  let at = -1;
  let to: string | undefined;
  find: for (let i = 0; i < history.length; i++) {
    for (const c of history[i]!) {
      if (c.code === "R" && c.from === file) {
        at = i;
        to = c.path;
        break find;
      }
      if (c.path === file) return undefined;
    }
  }
  for (let i = at - 1; i >= 0 && to !== undefined; i--) {
    for (const c of history[i]!) {
      if (c.code === "R" && c.from === to) {
        to = c.path;
        break;
      }
      if (c.code === "D" && c.path === to) return undefined;
    }
  }
  return to;
}

/** Whether git ignores a project file (a `*.uid` line in .gitignore). */
function gitIgnores(root: string, file: string): boolean {
  try {
    execFileSync("git", ["-C", root, "check-ignore", "-q", "--", file.replace(/^res:\/\//, "")], { stdio: "ignore", timeout: 20_000 });
    return true;
  } catch {
    return false;
  }
}

interface Expected {
  /** Properties set on nodes and resources that use the file, with their class when known. */
  props: { name: string; type?: string }[];
  /** Methods connections call on those nodes, and signals connected from them. */
  methods: { name: string; type?: string }[];
  signals: { name: string; type?: string }[];
  /** Shader parameters set in materials that use the file. */
  uniforms: string[];
}

/** What the scenes and resources that use a file (by its old path or its uid) expect it to declare. */
function expectations(data: ProjectData, path: string, uid: string): Expected {
  const out: Expected = { props: [], methods: [], signals: [], uniforms: [] };
  const usesFile = (v: Variant | undefined, ids: Set<string>) => isCall(v, "ExtResource") && typeof v.args[0] === "string" && ids.has(v.args[0]);
  const addProps = (props: Record<string, Variant>, type: string | undefined) => {
    for (const name of Object.keys(props)) if (name !== "script" && !name.includes("/")) out.props.push({ name, ...(type ? { type } : {}) });
  };
  const addUniforms = (props: Record<string, Variant>) => {
    for (const name of Object.keys(props)) if (name.startsWith("shader_parameter/")) out.uniforms.push(name.slice("shader_parameter/".length));
  };
  for (const [file, parsed] of data.resources) {
    if (data.external.has(file)) continue;
    const ids = new Set(parsed.extResources.filter((e) => e.path === path || (isUidText(uid) && e.uid === uid)).map((e) => e.id));
    if (!ids.size) continue;
    scriptUses(parsed, ids, addProps, out);
    for (const s of parsed.subResources) {
      if (usesFile(s.props["script"], ids)) addProps(s.props, s.type);
      if (usesFile(s.props["shader"], ids)) addUniforms(s.props);
    }
    if (parsed.resource && usesFile(parsed.resource.props["shader"], ids)) addUniforms(parsed.resource.props);
  }
  return out;
}

function scriptUses(parsed: ResourceFile, ids: Set<string>, addProps: (props: Record<string, Variant>, type: string | undefined) => void, out: Expected): void {
  for (const n of parsed.nodes) {
    if (!n.scriptRef || !ids.has(n.scriptRef)) continue;
    addProps(n.props, n.type);
    for (const c of parsed.connections) {
      if (c.to === n.path) out.methods.push({ name: c.method, ...(n.type ? { type: n.type } : {}) });
      if (c.from === n.path) out.signals.push({ name: c.signal, ...(n.type ? { type: n.type } : {}) });
    }
  }
  if (parsed.scriptRef && ids.has(parsed.scriptRef) && parsed.resource) addProps(parsed.resource.props, parsed.resourceType);
}

/** The members a script declares itself and through the project scripts it extends; `native` is the engine class at the end. */
function declarations(data: ProjectData, file: string): { vars: Set<string>; funcs: Set<string>; signals: Set<string>; native?: string; complete: boolean } {
  const out = { vars: new Set<string>(), funcs: new Set<string>(), signals: new Set<string>(), native: undefined as string | undefined, complete: true };
  const byClass = new Map(data.map.scripts.filter((s) => s.className).map((s) => [s.className!, s.path]));
  let at: string | undefined = file;
  for (let depth = 0; at && depth < 10; depth++) {
    const outline: ScriptOutline | undefined = data.scripts.get(at);
    if (!outline) {
      out.complete = false;
      break;
    }
    for (const v of outline.variables) out.vars.add(v.name);
    for (const f of outline.functions) out.funcs.add(f.name);
    for (const s of outline.signals) out.signals.add(s.name);
    const ext = outline.extends?.replace(/^["']/, "").replace(/["']$/, "");
    if (!ext) {
      out.native = "RefCounted";
      break;
    }
    if (ext.startsWith("res://") || /\.gd$/.test(ext)) at = ext.startsWith("res://") ? ext : `res://${posix.join(posix.dirname(at.slice(6)), ext)}`;
    else if (byClass.has(ext)) at = byClass.get(ext);
    else {
      out.native = ext.split(".")[0];
      break;
    }
  }
  return out;
}

/**
 * How a candidate fits what the references expect: the names it lacks (with what it extends, and its engine class), and
 * how many it declares itself. Only a declared name is evidence: an engine member any script of that class has, or a
 * file that cannot be read, says nothing about which file moved.
 */
function fitOf(data: ProjectData, candidate: string, expected: Expected, engine: () => GodotApi): { missing: string[]; declared: number } {
  const missing: string[] = [];
  let declared = 0;
  const ext = extension(candidate);
  if (ext === "gd") {
    if (!data.scripts.has(candidate)) return { missing, declared };
    const d = declarations(data, candidate);
    const engineHas = (type: string | undefined, name: string, kind: "property" | "method" | "signal") => {
      const cls = type ?? d.native;
      if (!cls || !engine().getClass(cls)) return true;
      return engine().member(cls, name).some((e) => e.kind === kind);
    };
    const check = (have: Set<string>, name: string, type: string | undefined, kind: "property" | "method" | "signal") => {
      if (have.has(name)) declared++;
      // A script that extends one this scan cannot read may get the name from there.
      else if (d.complete && !engineHas(type, name, kind)) missing.push(name);
    };
    for (const p of expected.props) check(d.vars, p.name, p.type, "property");
    for (const m of expected.methods) check(d.funcs, m.name, m.type, "method");
    for (const s of expected.signals) check(d.signals, s.name, s.type, "signal");
  } else if (ext === "gdshader" || ext === "gdshaderinc") {
    const source = data.shaders.get(candidate)?.source;
    if (source === undefined) return { missing, declared };
    const uniforms = new Set([...source.matchAll(/\buniform\s+[^;:=]*?\b([A-Za-z_]\w*)\s*(?:\[[^\]]*\]\s*)?(?=[:;=])/g)].map((m) => m[1]!));
    // An #include may declare the rest.
    const complete = !/#include\b/.test(source);
    for (const u of expected.uniforms) {
      if (uniforms.has(u)) declared++;
      else if (complete) missing.push(u);
    }
  }
  return { missing: [...new Set(missing)], declared };
}

/** A git pre-commit hook that stops a commit whose .uid files are out of sync (the docs and `uid --help` show it). */
export const UID_PRE_COMMIT_HOOK = `#!/bin/sh
# .git/hooks/pre-commit (make it executable): stop a commit that leaves a .uid file behind,
# or adds a script or shader without one.
npx -y godotwright uid check || {
  echo "uid files are out of sync: run 'npx godotwright uid sync --write', then git add the .uid files" >&2
  exit 1
}
`;

/** The plan or the result as compact text: a summary line, one line per change or problem, then what to do next. */
export function formatUidSync(r: UidSyncReport, options: { check?: boolean; limit?: number } = {}): string {
  const out: string[] = [];
  const changes = r.moves.length + r.paths.length + r.stamps.length + r.deletes.length;
  const problems = r.byHand.length + r.clashes.length + r.unowned.length;
  const counts = [
    r.moves.length ? plural(r.moves.length, ".uid file", ".uid files") + " to move" : "",
    r.paths.length ? plural(r.paths.length, "path") + " to rewrite" : "",
    r.stamps.length ? plural(r.stamps.length, "new .uid file", "new .uid files") : "",
    r.deletes.length ? plural(r.deletes.length, "stray .uid file", "stray .uid files") + " to delete" : "",
    r.byHand.length ? `${r.byHand.length} to check by hand` : "",
    r.clashes.length ? plural(r.clashes.length, "uid clash", "uid clashes") : "",
    r.unowned.length ? plural(r.unowned.length, "reference") + " to a uid no file has" : "",
  ].filter(Boolean);
  const head = options.check ? "uid check" : "uid sync";
  if (r.inSync) out.push(`${head}: in sync${r.uidFiles ? "" : " (no .uid files: Godot 4.4 and later write them)"}`);
  else if (options.check) out.push(`${head}: out of sync: ${counts.join(", ")}`);
  else out.push(`${head}: ${counts.join(", ")}${r.written ? ` (written${r.journal ? `, journal #${r.journal}: godot_undo reverts it` : ""})` : changes ? " (dry run: pass write to apply)" : ""}`);
  const lines: string[] = [];
  for (const m of r.moves) lines.push(`move ${m.from} -> ${m.to} (${m.uid}; ${m.how}${m.replaces !== undefined ? `; replaces ${m.replaces}, which nothing uses` : ""})`);
  for (const p of r.paths) lines.push(`path ${p.file}:${p.line} ${p.from} -> ${p.to}${p.kind === "ext_resource" ? " (uid kept)" : ""}`);
  for (const s of r.stamps) lines.push(`${s.restored ? "restore" : "new"} ${s.file} ${s.uid}${s.restored ? ` (${plural(s.refs, "reference")} ${s.refs === 1 ? "uses" : "use"} it)` : ""}`);
  for (const d of r.deletes) lines.push(`delete ${d.file} (${d.why})`);
  for (const b of r.byHand) lines.push(`by hand ${b.file}${b.uid ? ` (${b.uid})` : ""}: ${b.why}`);
  for (const c of r.clashes) lines.push(`clash ${c.uid}: ${c.files.join(", ")} (fix rule structure/duplicate-uid gives the copies new uids)`);
  for (const u of r.unowned) lines.push(`unowned ${u.file}:${u.line} ${u.uid}: ${u.why}`);
  const limit = options.limit ?? 40;
  out.push(...lines.slice(0, limit));
  if (lines.length > limit) out.push(`+${lines.length - limit} more (detail full)`);
  for (const n of r.notes) out.push(`note: ${n}`);
  if (options.check) out.push(changes ? "Next: run uid sync to see the plan, then again with write." : problems ? "Next: the lines above need a person or godot_fix; uid sync cannot decide them." : "");
  else if (r.written) out.push("Next: commit the .uid files together with the files they belong to; the editor reads them on its next scan.");
  else if (changes) out.push("Next: read the plan, then run again with write (godot_undo reverts it). Commit .uid files with their scripts and shaders.");
  return `${out.filter(Boolean).join("\n")}\n`;
}
