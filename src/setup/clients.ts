/**
 * Where each coding agent reads its MCP servers from, and how it writes one down. Project files only are written by
 * `godotwright setup`; for an agent that reads them from the user's folder alone, it says what to add where.
 * Each `file` was checked against the agent's own documentation (December 2026).
 */

export interface Launch {
  command: string;
  args: string[];
}

export interface AgentClient {
  id: string;
  name: string;
  /** The file in the project, or (`user`) in the user's folder. */
  file: string;
  user?: true;
  format: "json" | "toml" | "markdown";
  /** json: the key that holds the servers, and the entry for one. */
  key?: string;
  entry?: (launch: Launch) => Record<string, unknown>;
  /** What in the project or in the user's folder shows that this agent is used here. */
  project: string[];
  home: string[];
  /** The program it is started with. */
  bin?: string;
  /** What the user still has to do. */
  after?: string;
}

const plain = (l: Launch): Record<string, unknown> => ({ command: l.command, args: l.args });
const stdio = (l: Launch): Record<string, unknown> => ({ type: "stdio", ...plain(l) });
const local = (l: Launch): Record<string, unknown> => ({ type: "local", command: [l.command, ...l.args], enabled: true });

export const CLIENTS: readonly AgentClient[] = [
  { id: "claude", name: "Claude Code (also read by Copilot CLI)", file: ".mcp.json", format: "json", key: "mcpServers", entry: plain, project: [".claude", "CLAUDE.md", ".mcp.json"], home: [".claude", ".copilot"], bin: "claude", after: "approve the server when Claude Code asks; the plugin has hooks, skills and subagents too: /plugin install godotwright --marketplace laaielichter/Godotwright" },
  { id: "cursor", name: "Cursor", file: ".cursor/mcp.json", format: "json", key: "mcpServers", entry: plain, project: [".cursor", ".cursorrules"], home: [".cursor"], bin: "cursor" },
  { id: "vscode", name: "VS Code (Copilot)", file: ".vscode/mcp.json", format: "json", key: "servers", entry: stdio, project: [".vscode", ".github/copilot-instructions.md"], home: [".vscode"], bin: "code", after: "press Start above the server in .vscode/mcp.json" },
  { id: "codex", name: "Codex", file: ".codex/config.toml", format: "toml", project: [".codex"], home: [".codex"], bin: "codex", after: "Codex reads this file only in a project you trust" },
  { id: "gemini", name: "Gemini CLI", file: ".gemini/settings.json", format: "json", key: "mcpServers", entry: plain, project: [".gemini", "GEMINI.md"], home: [".gemini"], bin: "gemini" },
  { id: "opencode", name: "opencode", file: "opencode.json", format: "json", key: "mcp", entry: local, project: [".opencode", "opencode.json", "opencode.jsonc"], home: [".config/opencode"], bin: "opencode" },
  { id: "kilo", name: "Kilo Code", file: "kilo.json", format: "json", key: "mcp", entry: local, project: [".kilo", ".kilocode", "kilo.json", "kilo.jsonc"], home: [".config/kilo", ".kilocode"], bin: "kilo" },
  { id: "kiro", name: "Kiro", file: ".kiro/settings/mcp.json", format: "json", key: "mcpServers", entry: plain, project: [".kiro"], home: [".kiro"], bin: "kiro" },
  { id: "junie", name: "Junie (JetBrains)", file: ".junie/mcp/mcp.json", format: "json", key: "mcpServers", entry: plain, project: [".junie"], home: [".junie"], bin: "junie" },
  { id: "qwen", name: "Qwen Code", file: ".qwen/settings.json", format: "json", key: "mcpServers", entry: plain, project: [".qwen", "QWEN.md"], home: [".qwen"], bin: "qwen" },
  { id: "droid", name: "Factory Droid", file: ".factory/mcp.json", format: "json", key: "mcpServers", entry: plain, project: [".factory"], home: [".factory"], bin: "droid" },
  { id: "amp", name: "Amp", file: ".amp/settings.json", format: "json", key: "amp.mcpServers", entry: plain, project: [".amp"], home: [".config/amp"], bin: "amp" },
  { id: "roo", name: "Roo Code", file: ".roo/mcp.json", format: "json", key: "mcpServers", entry: plain, project: [".roo", ".roomodes"], home: [".roo"] },
  { id: "antigravity", name: "Google Antigravity", file: ".agents/mcp_config.json", format: "json", key: "mcpServers", entry: plain, project: [".agents/mcp_config.json", ".antigravity"], home: [".gemini/antigravity", ".gemini/antigravity-cli"], bin: "antigravity", after: "Antigravity reads this file only in a workspace you trust" },
  { id: "agents-md", name: "any agent that reads AGENTS.md and has a shell", file: "AGENTS.md", format: "markdown", project: [], home: [] },
  { id: "windsurf", name: "Windsurf", file: ".codeium/windsurf/mcp_config.json", user: true, format: "json", key: "mcpServers", entry: plain, project: [".windsurf", ".windsurfrules"], home: [".codeium/windsurf"], bin: "windsurf" },
  { id: "cline", name: "Cline", file: ".cline/data/settings/cline_mcp_settings.json", user: true, format: "json", key: "mcpServers", entry: plain, project: [".clinerules"], home: [".cline"], bin: "cline" },
  { id: "zed", name: "Zed", file: ".config/zed/settings.json", user: true, format: "json", key: "context_servers", entry: (l) => ({ source: "custom", ...plain(l), env: {} }), project: [".zed"], home: [".config/zed"], bin: "zed" },
  { id: "lmstudio", name: "LM Studio (local models)", file: ".lmstudio/mcp.json", user: true, format: "json", key: "mcpServers", entry: plain, project: [], home: [".lmstudio"], bin: "lms" },
];
