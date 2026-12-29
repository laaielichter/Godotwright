import { accessSync, constants, existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { nearest } from "../api/api.js";
import { JournalWriter } from "../journal/journal.js";
import { fromResPath } from "../project/files.js";
import { OptionError } from "../project/options.js";
import { projectRootOf } from "../scan/scan.js";
import { CLIENTS, type AgentClient, type Launch } from "./clients.js";

/**
 * `godotwright setup`: one command that gives the coding agents of a project the Godotwright tools. It finds which
 * agents are used here and adds the MCP server to the file each one reads, next to what is already in it. Only files
 * in the project are written, through the journal; an agent without a project file gets the lines to paste.
 */
export interface SetupOptions {
  /** Ids of CLIENTS; without it, the agents that are found. */
  agents?: string[];
  all?: boolean;
  tier?: "cheap" | "premium";
  /** Two tools instead of all, for a client with a tool limit or a small model. */
  lean?: boolean;
  tools?: string;
  /** Take the server out again. */
  remove?: boolean;
  write?: boolean;
  home?: string;
  env?: NodeJS.ProcessEnv;
}

export interface SetupStep {
  id: string;
  name: string;
  /** res:// path in the project, or ~/path in the user's folder. */
  file: string;
  /** Why this agent is in the list. */
  found?: string;
  action: "add" | "update" | "remove" | "same" | "by hand";
  /** by hand: what to put in the file. */
  paste?: string;
  /** by hand: why Godotwright does not do it. */
  why?: string;
  after?: string;
}

export interface SetupReport {
  written: boolean;
  removing: boolean;
  launch: string;
  steps: SetupStep[];
}

const SERVER = "godotwright";
const START = "<!-- godotwright:start -->";
const END = "<!-- godotwright:end -->";

const AGENTS_TEXT = `${START}
## Godot: check your work with Godotwright

This is a Godot 4 project. When you have no \`godot_*\` tools, run these from the project folder (Node.js 22.12+):

- \`npx -y godotwright api <Class.member>\`: the exact engine API of this project's Godot version. Look it up, do not guess.
- \`npx -y godotwright review\`: errors in scripts, scenes and shaders with the fix. Run it after every edit; needs no Godot.
- \`npx -y godotwright check\`: loads every script and scene in Godot, headless.
- \`npx -y godotwright play . --input "10 press jump" --watch Player.position\`: plays a scene and prints values per frame.
- \`npx -y godotwright debug . --break "player.gd:42"\`: the variables at a line, and at every script error.
- \`npx -y godotwright usages <name>\` before you rename or delete, \`npx -y godotwright undo\` to take a write back.

\`npx -y godotwright --help\` lists the rest.
${END}`;

export function setupAgents(path: string, options: SetupOptions = {}): SetupReport {
  const root = projectRootOf(path);
  const home = options.home ?? homedir();
  const env = options.env ?? process.env;
  const chosen = choose(root, home, env, options);
  const launch = launchOf(options);
  const steps: SetupStep[] = [];
  const writes: { file: string; text: string }[] = [];
  for (const { client, found } of chosen) {
    const base = { id: client.id, name: client.name, ...(found ? { found } : {}), ...(client.after && !options.remove ? { after: client.after } : {}) };
    if (client.user) {
      // The user's own folder is not the project: say what goes there.
      const here: Launch = { ...launch, args: [...launch.args, "--project", root] };
      steps.push({ ...base, file: `~/${client.file}`, action: "by hand", why: `${client.name} reads this from your own folder only`, paste: options.remove ? `remove "${SERVER}" from "${client.key}"` : pasteOf(client, here) });
      continue;
    }
    const full = join(root, ...client.file.split("/"));
    const before = existsSync(full) ? readFileSync(full, "utf8") : undefined;
    const file = `res://${client.file}`;
    const text = edited(client, before, launch, options.remove === true);
    if (text === undefined) {
      steps.push({ ...base, file, action: "by hand", why: "the file has comments or is not plain JSON, and rewriting it would lose them", paste: options.remove ? `remove "${SERVER}" from "${client.key}"` : pasteOf(client, launch) });
      continue;
    }
    const had = before !== undefined && hasServer(client, before);
    steps.push({ ...base, file, action: text === (before ?? "") ? "same" : options.remove ? "remove" : had ? "update" : "add" });
    if (text !== (before ?? "")) writes.push({ file, text });
  }
  if (options.write && writes.length) {
    const journal = new JournalWriter(root, "setup", `setup: ${writes.map((w) => w.file).join(", ")}`);
    for (const w of writes) journal.write(fromResPath(root, w.file), w.text);
    journal.commit();
  }
  return { written: options.write === true, removing: options.remove === true, launch: [launch.command, ...launch.args].join(" "), steps };
}

function launchOf(o: SetupOptions): Launch {
  return { command: "npx", args: ["-y", "godotwright", "mcp", "--tier", o.tier ?? "premium", ...(o.lean ? ["--lean"] : []), ...(o.tools ? ["--tools", o.tools] : [])] };
}

function choose(root: string, home: string, env: NodeJS.ProcessEnv, options: SetupOptions): { client: AgentClient; found?: string }[] {
  if (options.agents?.length) {
    return options.agents.map((id) => {
      const client = CLIENTS.find((c) => c.id === id.toLowerCase());
      if (!client) {
        const near = nearest(id, CLIENTS.map((c) => c.id), 1)[0];
        throw new OptionError(`"${id}" is not an agent Godotwright knows${near ? `; did you mean ${near}?` : ""} Known: ${CLIENTS.map((c) => c.id).join(", ")}`);
      }
      return { client };
    });
  }
  const all = CLIENTS.map((client) => ({ client, found: whyFound(client, root, home, env) }));
  // Taking it out looks at every project file: the agent may be gone since.
  if (options.remove) return all.filter(({ client }) => !client.user && serverIn(client, root)).map(({ client }) => ({ client }));
  if (options.all) return all.map(({ client, found }) => ({ client, ...(found ? { found } : {}) }));
  return all.flatMap(({ client, found }) => (found ? [{ client, found }] : []));
}

function whyFound(client: AgentClient, root: string, home: string, env: NodeJS.ProcessEnv): string | undefined {
  const inProject = client.project.find((p) => existsSync(join(root, p)));
  if (inProject) return `${inProject} in the project`;
  const inHome = client.home.find((p) => existsSync(join(home, p)));
  if (inHome) return `~/${inHome}`;
  return client.bin && onPath(client.bin, env) ? `${client.bin} on PATH` : undefined;
}

function onPath(name: string, env: NodeJS.ProcessEnv): boolean {
  const windows = process.platform === "win32";
  const names = windows ? [".exe", ".cmd", ""].map((e) => name + e) : [name];
  return (env["PATH"] ?? env["Path"] ?? "").split(delimiter).filter(Boolean).some((dir) =>
    names.some((n) => {
      try {
        accessSync(join(dir, n), windows ? constants.F_OK : constants.X_OK);
        return true;
      } catch {
        return false;
      }
    }),
  );
}

function serverIn(client: AgentClient, root: string): boolean {
  try {
    return hasServer(client, readFileSync(join(root, client.file), "utf8"));
  } catch {
    return false;
  }
}

function hasServer(client: AgentClient, text: string): boolean {
  if (client.format === "markdown") return text.includes(START);
  if (client.format === "toml") return tomlTable(text) !== undefined;
  const servers = parse(text)?.[client.key!];
  // A file with comments: the name is enough to know.
  return parse(text) ? isRecord(servers) && Object.hasOwn(servers, SERVER) : text.includes(`"${SERVER}"`);
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function parse(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text.replace(/^\ufeff/, "") || "{}");
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function pasteOf(client: AgentClient, launch: Launch): string {
  return client.format === "json" ? shortLists(JSON.stringify({ [client.key!]: { [SERVER]: client.entry!(launch) } }, null, 2)) : client.format === "toml" ? tomlText(launch) : AGENTS_TEXT;
}

/** Lists of texts on one line, as people write them. */
const shortLists = (json: string): string => json.replace(/\[\s+("(?:[^"\\]|\\.)*"(?:,\s+"(?:[^"\\]|\\.)*")*)\s+\]/g, (_, items: string) => `[${items.replace(/,\s+/g, ", ")}]`);

/** The file with the server in it (or without it), or undefined when it cannot be changed without losing something. */
function edited(client: AgentClient, before: string | undefined, launch: Launch, remove: boolean): string | undefined {
  const eol = before?.includes("\r\n") ? "\r\n" : "\n";
  const lines = (text: string) => (eol === "\n" ? text : text.replace(/\r?\n/g, eol));
  const old = before ?? "";
  if (client.format === "markdown") {
    const from = old.indexOf(START);
    const to = old.indexOf(END);
    if (from >= 0 && to > from) return lines(remove ? `${old.slice(0, from).trimEnd()}\n${old.slice(to + END.length).replace(/^\s+/, "\n")}`.trimStart() : old.slice(0, from) + AGENTS_TEXT + old.slice(to + END.length));
    return remove ? old : lines(`${old.trimEnd()}${old.trim() ? "\n\n" : ""}${AGENTS_TEXT}\n`);
  }
  if (client.format === "toml") {
    const table = tomlTable(old);
    const text = `${tomlText(launch)}\n`;
    if (table) return lines(remove ? `${old.slice(0, table.from).trimEnd()}\n${old.slice(table.to)}`.trimStart() : old.slice(0, table.from) + text + (table.to < old.length ? "\n" : "") + old.slice(table.to));
    return remove ? old : lines(`${old.trimEnd()}${old.trim() ? "\n\n" : ""}${text}`);
  }
  const data = parse(old);
  if (!data) return undefined;
  const servers = data[client.key!];
  if (servers !== undefined && !isRecord(servers)) return undefined;
  const wanted = client.entry!(launch);
  const current = servers?.[SERVER];
  if (remove) {
    if (current === undefined) return old;
    const { [SERVER]: _gone, ...others } = servers!;
    data[client.key!] = others;
  } else {
    // What the user added to the entry (env, disabled) stays.
    const merged = isRecord(current) ? { ...current, ...wanted } : wanted;
    if (JSON.stringify(merged) === JSON.stringify(current)) return old;
    data[client.key!] = { ...servers, [SERVER]: merged };
  }
  const indent = /^([ \t]+)"/m.exec(old)?.[1] ?? "  ";
  return lines(`${JSON.stringify(data, null, indent)}\n`);
}

function tomlText(launch: Launch): string {
  const q = (s: string) => JSON.stringify(s);
  return `[mcp_servers.${SERVER}]\ncommand = ${q(launch.command)}\nargs = [${launch.args.map(q).join(", ")}]\nstartup_timeout_sec = 30 # the first npx run downloads the package`;
}

/** Where our table stands in the file, up to the next table that is not one of its own (`.env`). */
function tomlTable(text: string): { from: number; to: number } | undefined {
  const own = /^\[mcp_servers\.(?:godotwright|"godotwright")\][^\n]*(?:\n|$)/m.exec(text);
  if (!own) return undefined;
  const after = own.index + own[0].length;
  const next = /^\s*\[/m.exec(text.slice(after));
  return { from: own.index, to: next ? after + next.index + (next[0].length - 1) : text.length };
}

export function formatSetup(r: SetupReport): string {
  if (!r.steps.length) {
    return r.removing
      ? "no agent file in this project has Godotwright\n"
      : `no coding agent found here. Name yours with --agent, or take --all:\n${CLIENTS.map((c) => `  ${c.id.padEnd(12)} ${c.name}`).join("\n")}\n`;
  }
  const changes = r.steps.filter((s) => ["add", "update", "remove"].includes(s.action)).length;
  const out = [r.removing ? "setup: take Godotwright out" : `setup: ${r.launch}`];
  for (const s of r.steps) {
    const verb = s.action === "same" ? (r.removing ? "not there" : "already set") : r.written && s.action !== "by hand" ? { add: "added", update: "updated", remove: "removed" }[s.action] : s.action;
    out.push(`${verb.padEnd(11)} ${s.file}  ${s.name}${s.found ? ` (found: ${s.found})` : ""}`);
    if (s.why) out.push(`  ${s.why}; add this:`, ...s.paste!.split("\n").map((l) => `    ${l}`));
    if (s.after && s.action !== "same") out.push(`  then: ${s.after}`);
  }
  if (changes && !r.written) out.push(`dry run: ${changes} file${changes === 1 ? "" : "s"} would change. Run it again with --write`);
  else if (changes) out.push("restart the agent so it reads its settings; godotwright undo takes this back");
  return `${out.join("\n")}\n`;
}
