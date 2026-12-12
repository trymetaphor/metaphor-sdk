// How each agent adds Metaphor's MCP server, as plain data. The console's setup prompt builds
// its commands and settings from these too, so the two never disagree. Nothing here touches
// the file system, so the console can import it in the browser.

/** The name each agent knows Metaphor's server by. */
export const SERVER_NAME = "metaphor";

/** The agents setup adds Metaphor to itself, in the order it lists them. */
export const AGENTS = [
  "claude-code",
  "codex",
  "cursor",
  "opencode",
  "vscode",
  "windsurf",
  "gemini",
] as const;

export type AgentId = (typeof AGENTS)[number];

export const AGENT_NAMES: Readonly<Record<AgentId, string>> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  cursor: "Cursor",
  opencode: "OpenCode",
  vscode: "VS Code",
  windsurf: "Windsurf",
  gemini: "Gemini CLI",
};

/** Adds the server for the person in every project, over HTTP: `claude mcp add`. */
export function claudeCodeAddArgs(address: string): readonly string[] {
  return ["mcp", "add", "--transport", "http", "--scope", "user", SERVER_NAME, address];
}

/** Removes the person's own entry, so one at another address can be replaced. */
export const CLAUDE_CODE_REMOVE_ARGS: readonly string[] = [
  "mcp",
  "remove",
  "--scope",
  "user",
  SERVER_NAME,
];

/** Adds the server by its address: `codex mcp add`. Codex signs in straight after. */
export function codexAddArgs(address: string): readonly string[] {
  return ["mcp", "add", SERVER_NAME, "--url", address];
}

/** Removes the server from Codex's own config. It leaves Codex's sign-in, so logout runs first. */
export const CODEX_REMOVE_ARGS: readonly string[] = ["mcp", "remove", SERVER_NAME];

/** Deletes the sign-in Codex keeps for the server. It needs the server still configured. */
export const CODEX_LOGOUT_ARGS: readonly string[] = ["mcp", "logout", SERVER_NAME];

/** Cursor's entry under `mcpServers` in `~/.cursor/mcp.json`. It signs in with OAuth, so no key. */
export function cursorEntry(address: string): { readonly url: string } {
  return { url: address };
}

/** OpenCode's entry under `mcp` in its settings. */
export function opencodeEntry(address: string): { readonly type: "remote"; readonly url: string } {
  return { type: "remote", url: address };
}

/**
 * VS Code's entry under `mcpServers` in Copilot's own `~/.copilot/mcp-config.json`, which VS
 * Code's Copilot harness and Copilot CLI both read. VS Code's profile `mcp.json` belongs to the
 * Local harness, which VS Code removes in February 2027.
 */
export function vscodeEntry(address: string): {
  readonly type: "http";
  readonly url: string;
  readonly tools: readonly string[];
} {
  return { type: "http", url: address, tools: ["*"] };
}

/** Windsurf's entry under `mcpServers` in Cascade's `mcp_config.json`. */
export function windsurfEntry(address: string): { readonly serverUrl: string } {
  return { serverUrl: address };
}

/** Gemini CLI's entry under `mcpServers`. `httpUrl` is streamable HTTP; `url` alone means SSE. */
export function geminiEntry(address: string): { readonly httpUrl: string } {
  return { httpUrl: address };
}

/** Every string an entry above holds but the address, so a diff can show them unmasked. */
export const ENTRY_WORDS: readonly string[] = ["remote", "http", "*"];

/** How the person signs in once the server is added. Each ends with a full stop. */
export const SIGN_IN: Readonly<Record<AgentId, string>> = {
  "claude-code": `In Claude Code, run /mcp and choose ${SERVER_NAME}, or run \`claude mcp login ${SERVER_NAME}\`.`,
  codex: `Codex signs in as it adds the server. If it didn't, run \`codex mcp login ${SERVER_NAME}\`.`,
  cursor: `In Cursor, sign in when it asks. It lists ${SERVER_NAME} on its Customize page.`,
  opencode: `Run \`opencode mcp auth ${SERVER_NAME}\`.`,
  vscode: `In VS Code's chat, using the Copilot harness, sign in when it asks, or choose Authenticate in ${SERVER_NAME}'s server actions.`,
  windsurf: `In Windsurf, press refresh in Cascade's MCP settings and sign in when it asks.`,
  gemini: `In Gemini CLI, run \`/mcp auth ${SERVER_NAME}\`.`,
};

/** A command as a person would type it in a POSIX shell. */
export function commandLine(program: string, args: readonly string[]): string {
  return [program, ...args].map(quoted).join(" ");
}

function quoted(word: string): string {
  return /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;
}
