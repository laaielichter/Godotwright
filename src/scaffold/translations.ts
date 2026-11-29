import { existsSync, readFileSync } from "node:fs";
import { parseProjectSettings } from "../godot/project-settings.js";
import { parseResourceFile } from "../godot/resource-file.js";
import { asStringList, type Variant } from "../godot/variant.js";
import { importerOf } from "../export/export.js";
import { fromResPath, listProjectFiles } from "../project/files.js";
import { projectRootOf } from "../scan/scan.js";
import { editProjectSettings, formatSettingsPlan, type SettingsPlan } from "../settings/edit.js";
import { ScaffoldError, cleanResPath } from "./error.js";

/**
 * Translations without Godot: which files internationalization/locale/translations registers and which CSV and PO
 * files it leaves out, adding and removing files there (through the project.godot writer of godot_project_edit), and a
 * check of a CSV against the keys the code and the scenes use.
 */

const SETTING = "internationalization/locale/translations";

/** The script codes Godot knows (core/string/locales.h script_list); another four-letter part is dropped. */
const SCRIPTS = new Set(
  (
    "Adlm Afak Aghb Ahom Arab Armi Armn Avst Bali Bamu Bass Batk Beng Bhks Blis Bopo Brah Brai Bugi Buhd " +
    "Cakm Cans Cari Cham Cher Chrs Cirt Copt Cpmn Cprt Cyrl Deva Diak Dogr Dsrt Dupl Egyd Egyh Egyp Elba " +
    "Elym Ethi Geok Geor Glag Gong Gonm Goth Gran Grek Gujr Guru Hang Hani Hano Hans Hant Hatr Hebr Hira " +
    "Hluw Hmng Hmnp Hung Inds Ital Java Jurc Kali Kana Kawi Khar Khmr Khoj Kitl Kits Knda Kpel Kthi Lana " +
    "Laoo Latn Leke Lepc Limb Lina Linb Lisu Loma Lyci Lydi Mahj Maka Mand Mani Marc Maya Medf Mend Merc " +
    "Mero Mlym Modi Mong Moon Mroo Mtei Mult Mymr Nagm Nand Narb Nbat Newa Nkdb Nkgb Nkoo Nshu Ogam Olck " +
    "Orkh Orya Osge Osma Ougr Palm Pauc Pcun Pelm Perm Phag Phli Phlp Phlv Phnx Piqd Plrd Prti Psin Ranj " +
    "Rjng Rohg Roro Runr Samr Sara Sarb Saur Sgnw Shaw Shrd Shui Sidd Sind Sinh Sogd Sogo Sora Soyo Sund " +
    "Sylo Syrc Tagb Takr Tale Talu Taml Tang Tavt Telu Teng Tfng Tglg Thaa Thai Tibt Tirh Tnsa Toto Ugar " +
    "Vaii Visp Vith Wara Wcho Wole Xpeo Xsux Yezi Yiii Zanb"
  ).split(" "),
);
/** Godot's renames of old or non-ISO language codes and country codes (locale_renames, country_renames). */
const LANGUAGE_RENAMES = new Map([["in", "id"], ["iw", "he"], ["no", "nb"], ["C", "en"]]);
const COUNTRY_RENAMES = new Map([["BU", "MM"], ["KV", "XK"], ["TP", "TL"], ["UK", "GB"]]);
/** Regional variants Godot knows, with their language (locale_variants). */
const VARIANTS = new Map([["valencia", "ca"], ["iqtelif", "tt"], ["saaho", "aa"], ["tradnl", "es"]]);
/** Script names Godot reads after an `@` (sr@latin). */
const SCRIPT_NAMES = new Map([["cyrillic", "Cyrl"], ["latin", "Latn"], ["devanagari", "Deva"]]);

/**
 * A locale as Godot's TranslationServer.standardize_locale makes it (Locale::Locale without add_defaults, Godot 4.7.2):
 * `-` becomes `_`, a script is kept when it is four letters in title case that Godot knows, a country when it is two
 * capitals, a variant only when Godot knows it for that language, and the language as written. "pt-BR" is "pt_BR",
 * "zh-Hans-CN" "zh_Hans_CN", "en_us" "en" (a lower-case country is no country), "sr@latin" "sr_Latn". The importer of a
 * translation CSV names each .translation after this; an empty result is a column it leaves out.
 */
export function standardizeLocale(locale: string): string {
  const univ = locale.replaceAll("-", "_");
  const [main = "", extra = ""] = univ.split("@");
  const parts = main.split("_");
  let language = parts[0] ?? "";
  let script = "";
  let country = "";
  let variant = "";
  const isCountry = (p: string | undefined) => p !== undefined && /^[A-Z]{2}$/.test(p);
  const knownVariant = (p: string | undefined) => p !== undefined && VARIANTS.get(p.toLowerCase()) === language;
  if (parts.length >= 2) {
    if (/^[A-Z][a-z]{3}$/.test(parts[1]!)) script = parts[1]!;
    if (isCountry(parts[1])) country = parts[1]!;
  }
  if (parts.length >= 3) {
    if (isCountry(parts[2])) country = parts[2]!;
    else if (knownVariant(parts[2])) variant = parts[2]!.toLowerCase();
  }
  if (parts.length >= 4 && knownVariant(parts[3])) variant = parts[3]!.toLowerCase();
  for (const e of extra.split(";")) {
    const lower = e.toLowerCase();
    const named = SCRIPT_NAMES.get(lower);
    if (named) {
      script = named;
      break;
    }
    if (knownVariant(e)) variant = lower;
  }
  language = LANGUAGE_RENAMES.get(language) ?? language;
  country = COUNTRY_RENAMES.get(country) ?? country;
  if (!SCRIPTS.has(script)) script = "";
  return [language, script, country, variant].filter((p, i) => i === 0 || p).join("_");
}

export interface CsvTable {
  /** The header of the key column (often "keys"). */
  keyHeader: string;
  /** The locale columns, standardized as Godot does it (a "pt-BR" column is pt_BR). */
  locales: string[];
  /**
   * The locales Godot makes a .translation for: those with text in at least one cell. Godot 4.7's importer leaves out a
   * locale whose column is empty ("This locale will be ignored."), so it writes no .translation for it.
   */
  translated: string[];
  /** Key to its text per locale, in file order. */
  rows: { key: string; line: number; cells: Record<string, string> }[];
  /** Keys that appear more than once (Godot keeps the last). */
  duplicates: string[];
}

/** Splits CSV text into records of fields: quoted fields may hold the delimiter, line breaks and "" for a quote. */
export function parseCsv(text: string, delimiter = ","): { fields: string[]; line: number }[] {
  const out: { fields: string[]; line: number }[] = [];
  const src = text.replace(/^﻿/, "");
  let fields: string[] = [];
  let field = "";
  let quoted = false;
  let line = 1;
  let startLine = 1;
  let any = false;
  const endRecord = () => {
    fields.push(field);
    if (any || fields.length > 1) out.push({ fields, line: startLine });
    fields = [];
    field = "";
    any = false;
  };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else {
        if (ch === "\n") line++;
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      quoted = true;
      any = true;
    } else if (ch === delimiter) {
      fields.push(field);
      field = "";
      any = true;
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      endRecord();
      line++;
      startLine = line;
    } else {
      field += ch;
      any = true;
    }
  }
  if (any || fields.length) endRecord();
  return out;
}

/** A translation CSV as Godot's importer reads it: the first row names the locales, the first column holds the keys. */
export function readTranslationCsv(text: string, delimiter = ","): CsvTable {
  const records = parseCsv(text, delimiter);
  const header = records[0]?.fields ?? [];
  // As Godot's CSV importer reads the header: a column whose header starts with _ is a comment, ?context and ?plural
  // are no locales, and the rest is standardized; one that standardizes to nothing (an empty header) is left out.
  const columns: { locale: string; i: number }[] = [];
  let contextColumn = -1;
  let pluralColumn = -1;
  header.forEach((h, i) => {
    if (i === 0 || h.startsWith("_")) return;
    // Godot uses the first ?context and the first ?plural column and ignores later ones.
    if (/^\?context$/i.test(h)) {
      if (contextColumn < 0) contextColumn = i;
      return;
    }
    if (/^\?plural$/i.test(h)) {
      if (pluralColumn < 0) pluralColumn = i;
      return;
    }
    const locale = standardizeLocale(h);
    if (locale) columns.push({ locale, i });
  });
  const rows: CsvTable["rows"] = [];
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  // The locales that get a message, as the importer adds them: each non-empty cell of a row with a key, and of a row
  // without one that continues a plural message (the rows after one with a ?plural form, up to the next key).
  const translated = new Set<string>();
  let plural = false;
  for (const record of records.slice(1)) {
    const key = record.fields[0] ?? "";
    // A ?pluralrule row holds plural rules, not a message; Godot skips rows without a key but for those plural rows.
    if (key.toLowerCase() === "?pluralrule" || (!key && !plural)) continue;
    const at = (i: number): string => (i < 0 ? "" : (record.fields[i] ?? ""));
    if (plural && (key || at(contextColumn) || at(pluralColumn))) plural = false;
    if (!plural && at(pluralColumn)) plural = true;
    for (const c of columns) if (at(c.i) !== "") translated.add(c.locale);
    if (!key) continue;
    if (seen.has(key)) duplicates.add(key);
    seen.add(key);
    // Two columns of one locale write the same .translation, the later one last.
    const cells: Record<string, string> = {};
    for (const c of columns) cells[c.locale] = record.fields[c.i] ?? "";
    rows.push({ key, line: record.line, cells });
  }
  const locales = [...new Set(columns.map((c) => c.locale))];
  return { keyHeader: (header[0] ?? "").trim(), locales, translated: locales.filter((l) => translated.has(l)), rows, duplicates: [...duplicates] };
}

/** "fr has no text yet: ..." for the locale columns of a CSV that Godot makes no .translation for; undefined when every one has text. */
function untranslatedNote(table: CsvTable, file: string): string | undefined {
  const empty = table.locales.filter((l) => !table.translated.includes(l));
  if (!empty.length) return undefined;
  const one = empty.length === 1;
  return `${file}: ${empty.join(", ")} ${one ? "has" : "have"} no text yet, and Godot makes no .translation for an empty locale column, so translations add registers ${one ? "it" : "them"} only once ${one ? "it has" : "they have"} text`;
}

/** The delimiter a CSV's .import asks for (0 comma, 1 semicolon, 2 tab); comma without one. */
function delimiterOf(root: string, rel: string): string {
  try {
    const m = /^delimiter\s*=\s*(\d)/m.exec(readFileSync(`${fromResPath(root, `res://${rel}`)}.import`, "utf8"));
    return m?.[1] === "1" ? ";" : m?.[1] === "2" ? "\t" : ",";
  } catch {
    return ",";
  }
}

const rel = (res: string): string => res.replace(/^res:\/\//, "");

function registeredFiles(root: string): string[] {
  return asStringList(parseProjectSettings(readFileSync(fromResPath(root, "res://project.godot"), "utf8")).values[SETTING]);
}

/**
 * The files a translation source adds to the setting: a CSV gives one .translation per locale that has text (Godot
 * makes none for an empty column), a PO or .translation itself.
 */
function entriesOf(root: string, file: string): { entries: string[]; table?: CsvTable } {
  if (!/\.csv$/i.test(file)) return { entries: [file] };
  const full = fromResPath(root, file);
  if (!existsSync(full)) throw new ScaffoldError(`${file} does not exist in the project`);
  const table = readTranslationCsv(readFileSync(full, "utf8"), delimiterOf(root, rel(file)));
  if (!table.locales.length) throw new ScaffoldError(`${file} has no locale columns: the first row of a translation CSV is keys,en,nl,...`);
  if (!table.translated.length) throw new ScaffoldError(`${file} has no text yet (locales ${table.locales.join(", ")}): Godot makes no .translation for an empty locale column; add it once it has text`);
  const base = file.replace(/\.csv$/i, "");
  return { entries: table.translated.map((l) => `${base}.${l}.translation`), table };
}

export interface TranslationFile {
  /** res:// path as registered. */
  file: string;
  exists: boolean;
  /** For a .translation: the CSV Godot makes it from on import, when that is in the project. */
  source?: string;
}

export interface UnregisteredFile {
  file: string;
  kind: "csv" | "po";
  locales?: string[];
  /** What `add` would put in the setting for this file. */
  adds: string[];
}

export interface TranslationList {
  op: "list";
  registered: TranslationFile[];
  unregistered: UnregisteredFile[];
  notes: string[];
}

export interface TranslationEdit {
  op: "add" | "remove";
  file: string;
  /** The entries of the setting that were added or removed. */
  entries: string[];
  /** The setting after the change. */
  registered: string[];
  plan: SettingsPlan;
  notes: string[];
}

export interface TranslationCheck {
  op: "check";
  file: string;
  locales: string[];
  keys: number;
  /** Keys the code (tr("KEY")) or a scene uses that the CSV does not have. */
  missing: { key: string; file: string; line: number; kind: "script" | "scene" }[];
  /** Keys in the CSV that no script string and no scene or resource text names. */
  unused: string[];
  /** Per locale: the keys whose cell is empty. */
  empty: Record<string, string[]>;
  duplicates: string[];
  /** tr() calls whose key is not a plain string, so their keys cannot be read from the code. */
  dynamic: number;
  notes: string[];
}

export type TranslationResult = TranslationList | TranslationEdit | TranslationCheck;

export interface TranslationArgs {
  /** For add, remove and check: the file (res:// path). */
  file?: string;
}

/** A string literal of a GDScript source, with the code right before it. */
export interface ScriptString {
  value: string;
  line: number;
  /** Up to 48 characters of code before the literal, spaces collapsed (comments and other strings are not code). */
  before: string;
}

/** Every string literal of a GDScript source; comments are skipped, and so are `#` and quotes inside strings. */
export function scriptStrings(source: string): { strings: ScriptString[]; code: string } {
  const strings: ScriptString[] = [];
  let code = "";
  let line = 1;
  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    if (ch === "#") {
      while (i < source.length && source[i] !== "\n") i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const triple = source.startsWith(ch.repeat(3), i);
      const close = triple ? ch.repeat(3) : ch;
      const raw = /(^|[^\w])r$/.test(code.slice(-2));
      const startLine = line;
      let value = "";
      let j = i + close.length;
      for (; j < source.length; j++) {
        if (source.startsWith(close, j)) break;
        const c = source[j]!;
        if (c === "\\" && j + 1 < source.length) {
          const n = source[j + 1]!;
          if (n === "\n") line++;
          value += raw ? c + n : n === "n" ? "\n" : n === "t" ? "\t" : n === "\n" ? "" : n;
          j++;
          continue;
        }
        if (c === "\n") {
          if (!triple) break; // an unterminated string ends with its line
          line++;
        }
        value += c;
      }
      strings.push({ value, line: startLine, before: code.slice(-96).replace(/\s+/g, " ").slice(-48) });
      code += '""';
      i = source.startsWith(close, j) ? j + close.length : j;
      continue;
    }
    if (ch === "\n") line++;
    code += ch;
    i++;
  }
  return { strings, code };
}

const TR_CALL = /(?:^|[^\w])(?:tr|atr|tr_n|atr_n|translate|translate_plural)\(\s*&?$/;
const TR_DYNAMIC = /(?:^|[^\w])(?:tr|atr)\(\s*(?!&?"")[^\s)]/g;
/** Scene properties whose text Godot translates by itself (Control auto-translate). */
const TEXT_PROP = /(^|_|\/)(text|title|placeholder|tooltip|label)(_|$)/;
const KEY_SHAPE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;

function walkStrings(value: Variant | undefined, visit: (s: string) => void): void {
  if (typeof value === "string") visit(value);
  else if (Array.isArray(value)) for (const v of value) walkStrings(v, visit);
  else if (value && typeof value === "object") for (const v of Object.values(value as Record<string, unknown>)) walkStrings(v as Variant, visit);
}

function poKeys(text: string): string[] {
  return [...text.matchAll(/^msgid\s+"((?:[^"\\]|\\.)+)"/gm)].map((m) => m[1]!);
}

function list(root: string): TranslationList {
  const files = listProjectFiles(root).map(rel);
  const have = new Set(files);
  const registered = registeredFiles(root);
  const registeredSet = new Set(registered);
  const notes: string[] = [];
  const tables = new Map<string, CsvTable | undefined>();
  const tableOf = (csv: string): CsvTable | undefined => {
    if (!tables.has(csv)) {
      try {
        tables.set(csv, readTranslationCsv(readFileSync(fromResPath(root, csv), "utf8"), delimiterOf(root, rel(csv))));
      } catch {
        tables.set(csv, undefined);
      }
    }
    return tables.get(csv);
  };
  // Registered .translation files that do not exist and that their CSV does not make: its column has no text.
  const unmade = new Map<string, string>();
  const out: TranslationFile[] = registered.map((file) => {
    const m = /^(.*)\.([^./]+)\.translation$/.exec(file);
    const csv = m && have.has(rel(`${m[1]}.csv`)) ? `${m[1]}.csv` : undefined;
    const locale = m?.[2];
    const exists = existsSync(fromResPath(root, file));
    const table = csv && !exists ? tableOf(csv) : undefined;
    if (csv && locale && table?.locales.includes(locale) && !table.translated.includes(locale)) {
      unmade.set(file, `${file} (the ${locale} column of ${csv})`);
      return { file, exists };
    }
    return { file, exists, ...(csv ? { source: csv } : {}) };
  });
  const gone = out.filter((f) => !f.exists && !f.source && !unmade.has(f.file));
  if (unmade.size) notes.push(`Godot makes no .translation for a locale column without text, so the game fails to load ${unmade.size === 1 ? "this registered file" : "these registered files"} at every start: ${[...unmade.values()].join(", ")}; fill the column, or remove the file from the setting`);
  if (gone.length) notes.push(`${gone.length} registered file${gone.length === 1 ? " is" : "s are"} not in the project and no CSV would make ${gone.length === 1 ? "it" : "them"}: ${gone.map((f) => f.file).join(", ")}`);
  if (out.some((f) => !f.exists && f.source)) notes.push("a .translation that does not exist yet is made by Godot when it imports the CSV");
  const unregistered: UnregisteredFile[] = [];
  for (const f of files) {
    const res = `res://${f}`;
    if (/\.po$/i.test(f)) {
      if (!registeredSet.has(res)) unregistered.push({ file: res, kind: "po", adds: [res] });
      continue;
    }
    if (!/\.csv$/i.test(f)) continue;
    // A CSV imported as plain data ("keep") or left out ("skip") is not a translation.
    const importer = importerOf(root, f);
    if (importer !== undefined && importer !== "csv_translation") continue;
    const table = tableOf(res);
    if (!table?.locales.length) continue;
    const adds = table.translated.map((l) => `${res.replace(/\.csv$/i, "")}.${l}.translation`).filter((t) => !registeredSet.has(t));
    if (!adds.length) continue;
    unregistered.push({ file: res, kind: "csv", locales: table.locales, adds });
    const untranslated = untranslatedNote(table, res);
    if (untranslated) notes.push(untranslated);
  }
  if (unregistered.some((u) => u.kind === "csv")) notes.push("a CSV without a .import is listed too: whether it is a translation table or plain data shows from its first row (keys,en,nl,...)");
  return { op: "list", registered: out, unregistered, notes };
}

function edit(root: string, op: "add" | "remove", input: string | undefined, write: boolean): TranslationEdit {
  if (!input) throw new ScaffoldError(`${op} needs a file: a .csv, .po or .translation in the project`);
  const file = cleanResPath(input, ["csv", "po", "translation"], "a translation");
  const current = registeredFiles(root);
  const notes: string[] = [];
  let entries: string[];
  let next: string[];
  if (op === "add") {
    if (!/\.translation$/i.test(file) && !existsSync(fromResPath(root, file))) throw new ScaffoldError(`${file} does not exist in the project`);
    if (/\.translation$/i.test(file) && !existsSync(fromResPath(root, file))) {
      const csv = file.replace(/\.[^./]+\.translation$/i, ".csv");
      if (!existsSync(fromResPath(root, csv))) throw new ScaffoldError(`${file} does not exist, and there is no CSV next to it that Godot would make it from`);
      const locale = /\.([^./]+)\.translation$/i.exec(file)?.[1];
      const table = readTranslationCsv(readFileSync(fromResPath(root, csv), "utf8"), delimiterOf(root, rel(csv)));
      if (locale && table.locales.includes(locale) && !table.translated.includes(locale)) {
        throw new ScaffoldError(`${file} does not exist, and Godot makes none from ${csv}: its ${locale} column has no text yet`);
      }
    }
    const { entries: wanted, table } = entriesOf(root, file);
    const untranslated = table && untranslatedNote(table, file);
    entries = wanted.filter((e) => !current.includes(e));
    if (!entries.length) throw new ScaffoldError(`${file} is already registered (${wanted.join(", ")})${untranslated ? `; ${untranslated}` : ""}`);
    next = [...current, ...entries];
    if (table) notes.push("Godot makes the .translation files when it imports the CSV (open the editor, or godot --headless --import); until then they do not exist");
    if (untranslated) notes.push(untranslated);
  } else {
    // A CSV removes every .translation made from it, whatever locales it has now.
    const base = file.replace(/\.csv$/i, "");
    entries = /\.csv$/i.test(file) ? current.filter((e) => new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.[^./]+\\.translation$`).test(e)) : current.filter((e) => e === file);
    if (!entries.length) throw new ScaffoldError(`${file} is not registered in ${SETTING}${current.length ? `; registered: ${current.join(", ")}` : " (nothing is)"}`);
    next = current.filter((e) => !entries.includes(e));
  }
  const plan = next.length ? editProjectSettings(root, { op: "set", key: SETTING, value: `PackedStringArray(${next.map((e) => JSON.stringify(e)).join(", ")})` }, { write }) : editProjectSettings(root, { op: "unset", key: SETTING }, { write });
  return { op, file, entries, registered: next, plan, notes };
}

function check(root: string, input: string | undefined): TranslationCheck {
  if (!input) throw new ScaffoldError("check needs a CSV translation file");
  const file = cleanResPath(input, ["csv"], "a translation check");
  const full = fromResPath(root, file);
  if (!existsSync(full)) throw new ScaffoldError(`${file} does not exist in the project`);
  const table = readTranslationCsv(readFileSync(full, "utf8"), delimiterOf(root, rel(file)));
  if (!table.locales.length) throw new ScaffoldError(`${file} has no locale columns: the first row of a translation CSV is keys,en,nl,...`);
  const keys = new Set(table.rows.map((r) => r.key));
  const notes: string[] = [];
  const files = listProjectFiles(root).map(rel);
  const read = (f: string): string => {
    try {
      return readFileSync(fromResPath(root, `res://${f}`), "utf8");
    } catch {
      return "";
    }
  };

  // Keys other translation files hold: a tr() key found there is not missing, it just lives elsewhere.
  const elsewhere = new Set<string>();
  for (const f of files) {
    if (`res://${f}` === file) continue;
    if (/\.po$/i.test(f)) for (const k of poKeys(read(f))) elsewhere.add(k);
    else if (/\.csv$/i.test(f) && (importerOf(root, f) ?? "csv_translation") === "csv_translation") for (const r of readTranslationCsv(read(f), delimiterOf(root, f)).rows) elsewhere.add(r.key);
  }

  const missing: TranslationCheck["missing"] = [];
  const named = new Set<string>();
  const reported = new Set<string>();
  let dynamic = 0;
  let inOther = 0;
  const miss = (key: string, at: string, line: number, kind: "script" | "scene") => {
    if (keys.has(key)) return;
    if (elsewhere.has(key)) {
      inOther++;
      return;
    }
    if (reported.has(`${kind}:${key}`)) return;
    reported.add(`${kind}:${key}`);
    missing.push({ key, file: at, line, kind });
  };
  for (const f of files) {
    if (!/\.gd$/i.test(f) || f.startsWith("addons/")) continue;
    const { strings, code } = scriptStrings(read(f));
    dynamic += [...code.matchAll(TR_DYNAMIC)].length;
    for (const s of strings) {
      named.add(s.value);
      if (s.value && TR_CALL.test(s.before)) miss(s.value, `res://${f}`, s.line, "script");
    }
  }
  // Scene text is only read as a key when the table's own keys look like keys (MENU_START), not like sentences.
  const shaped = table.rows.filter((r) => KEY_SHAPE.test(r.key)).length * 2 >= table.rows.length && table.rows.length > 0;
  for (const f of files) {
    if (!/\.(tscn|tres)$/i.test(f) || f.startsWith("addons/")) continue;
    let sections;
    try {
      sections = parseResourceFile(read(f));
    } catch {
      continue;
    }
    for (const section of sections) {
      for (const [prop, value] of Object.entries(section.props)) {
        walkStrings(value, (s) => {
          named.add(s);
          if (shaped && TEXT_PROP.test(prop) && KEY_SHAPE.test(s)) miss(s, `res://${f}`, section.propLines[prop] ?? section.line, "scene");
        });
      }
    }
  }

  const unused = table.rows.map((r) => r.key).filter((k, i, all) => !named.has(k) && all.indexOf(k) === i);
  const empty: Record<string, string[]> = {};
  for (const locale of table.locales) {
    const blank = table.rows.filter((r) => !(r.cells[locale] ?? "").trim()).map((r) => r.key);
    if (blank.length) empty[locale] = blank;
  }
  if (dynamic) notes.push(`${dynamic} tr() call${dynamic === 1 ? " takes" : "s take"} a key that is not a plain string (a variable or built text): those keys cannot be read from the code, so "unused" may list keys they use`);
  if (inOther) notes.push(`${inOther} key${inOther === 1 ? "" : "s"} used in the project ${inOther === 1 ? "is" : "are"} not in this file but in another translation file; not counted as missing`);
  if (files.some((f) => /\.cs$/i.test(f))) notes.push("C# scripts are not scanned: keys only used from C# show as unused");
  if (unused.length) notes.push("unused means: no script string and no scene or resource text is exactly that key; keys kept in JSON or other data files are not seen");
  const registered = registeredFiles(root);
  const base = file.replace(/\.csv$/i, "");
  // Only a locale with text gets a .translation from Godot; an empty column is neither registered nor made.
  const unregistered = table.translated.filter((l) => !registered.includes(`${base}.${l}.translation`));
  if (unregistered.length) notes.push(`not registered in ${SETTING}: ${unregistered.join(", ")} (translations add ${file})`);
  const untranslated = table.locales.filter((l) => !table.translated.includes(l));
  if (untranslated.length) {
    const one = untranslated.length === 1;
    const listed = untranslated.filter((l) => registered.includes(`${base}.${l}.translation`) && !existsSync(fromResPath(root, `${base}.${l}.translation`)));
    notes.push(`${untranslated.join(", ")} ${one ? "has" : "have"} no text yet: Godot makes no .translation for an empty locale column${listed.length ? `, and the game fails to load the registered ${listed.map((l) => `${base}.${l}.translation`).join(", ")} at every start` : ""}`);
  }
  return { op: "check", file, locales: table.locales, keys: keys.size, missing, unused, empty, duplicates: table.duplicates, dynamic, notes };
}

/**
 * `list` the registered and unregistered translation files, `add` / `remove` a file in the setting (dry run unless
 * `write`), or `check` a CSV against the keys the project uses.
 */
export function translations(project: string, op: "list" | "add" | "remove" | "check", args: TranslationArgs = {}, options: { write?: boolean } = {}): TranslationResult {
  const root = projectRootOf(project);
  if (op === "list") return list(root);
  if (op === "add" || op === "remove") return edit(root, op, args.file, options.write === true);
  if (op === "check") return check(root, args.file);
  throw new ScaffoldError(`"${String(op)}" is not a translations operation; use list, add, remove or check`);
}

const cap = (items: string[], n = 12): string => `${items.slice(0, n).join(", ")}${items.length > n ? `, +${items.length - n} more` : ""}`;

export function formatTranslations(r: TranslationResult): string {
  const out: string[] = [];
  if (r.op === "list") {
    out.push(`translations: ${r.registered.length} registered, ${r.unregistered.length} file${r.unregistered.length === 1 ? "" : "s"} not registered`);
    for (const f of r.registered) out.push(`  ${f.file}${f.exists ? "" : f.source ? ` (made from ${f.source} on import)` : " (missing)"}`);
    for (const u of r.unregistered) out.push(`  not registered: ${u.file}${u.locales ? ` [${u.locales.join(", ")}]` : ""} -> add would register ${cap(u.adds, 6)}`);
  } else if (r.op === "check") {
    const emptyCount = Object.values(r.empty).reduce((n, k) => n + k.length, 0);
    out.push(`translations check ${r.file}: ${r.keys} keys, locales ${r.locales.join(", ")}: ${r.missing.length} missing, ${r.unused.length} unused, ${emptyCount} empty cell${emptyCount === 1 ? "" : "s"}`);
    for (const m of r.missing.slice(0, 40)) out.push(`  missing ${m.key}  ${m.file}:${m.line} (${m.kind})`);
    if (r.missing.length > 40) out.push(`  +${r.missing.length - 40} more missing`);
    if (r.unused.length) out.push(`  unused: ${cap(r.unused, 30)}`);
    for (const [locale, keys] of Object.entries(r.empty)) out.push(`  empty in ${locale}: ${cap(keys, 20)}`);
    if (r.duplicates.length) out.push(`  duplicate keys (Godot keeps the last): ${cap(r.duplicates)}`);
  } else {
    out.push(`translations ${r.op} ${r.file}: ${r.entries.join(", ")}`);
    out.push(formatSettingsPlan(r.plan).trimEnd());
  }
  for (const n of r.notes) out.push(`note: ${n}`);
  return `${out.join("\n")}\n`;
}
