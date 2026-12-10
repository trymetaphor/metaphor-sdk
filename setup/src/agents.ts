// How each agent adds Metaphor's MCP server, as plain data. The console's setup prompt builds
// its commands and settings from these too, so the two never disagree. Nothing here touches
// the file system, so the console can import it in the browser.

/** The name each agent knows Metaphor's server by. */
export const SERVER_NAME = "metaphor";

/** The agents setup adds Metaphor to itself, in the order it lists them. */
export const AGENTS = ["claude-code", "codex", "cursor", "opencode"] as const;

export type AgentId = (typeof AGENTS)[number];

export const AGENT_NAMES: Readonly<Record<AgentId, string>> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  cursor: "Cursor",
  opencode: "OpenCode",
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

/** Cursor's entry under `mcpServers` in `~/.cursor/mcp.json`. It signs in with OAuth, so no key. */
export function cursorEntry(address: string): { readonly url: string } {
  return { url: address };
}

/** OpenCode's entry under `mcp` in its settings. */
export function opencodeEntry(address: string): { readonly type: "remote"; readonly url: string } {
  return { type: "remote", url: address };
}

/** How the person signs in once the server is added. Each ends with a full stop. */
export const SIGN_IN: Readonly<Record<AgentId, string>> = {
  "claude-code": `In Claude Code, run /mcp and choose ${SERVER_NAME}, or run \`claude mcp login ${SERVER_NAME}\`.`,
  codex: `Codex signs in as it adds the server. If it didn't, run \`codex mcp login ${SERVER_NAME}\`.`,
  cursor: `In Cursor, sign in when it asks. It lists ${SERVER_NAME} on its Customize page.`,
  opencode: `Run \`opencode mcp auth ${SERVER_NAME}\`.`,
};

/** A command as a person would type it in a POSIX shell. */
export function commandLine(program: string, args: readonly string[]): string {
  return [program, ...args].map(quoted).join(" ");
}

function quoted(word: string): string {
  return /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;
}
