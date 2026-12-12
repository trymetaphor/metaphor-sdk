// Working out, for each agent, what setup would change, without changing anything.

import { stat } from "node:fs/promises";
import { isAbsolute, join, win32 } from "node:path";
import { parse } from "jsonc-parser";
import {
  AGENTS,
  type AgentId,
  CLAUDE_CODE_REMOVE_ARGS,
  CODEX_LOGOUT_ARGS,
  CODEX_REMOVE_ARGS,
  claudeCodeAddArgs,
  codexAddArgs,
  commandLine,
  cursorEntry,
  geminiEntry,
  opencodeEntry,
  SERVER_NAME,
  vscodeEntry,
  windsurfEntry,
} from "./agents.ts";
import type { Host } from "./host.ts";
import { hasPath, isReadable, planEntry, planRemoval } from "./json-edit.ts";
import { readSettings } from "./settings-file.ts";
import { codexServer } from "./toml.ts";
import { which } from "./which.ts";

export interface Step {
  /** The command's name, as a person would type it. */
  readonly program: string;
  /** Where it was found on PATH; this is what runs. */
  readonly path: string;
  readonly args: readonly string[];
}

export type Change =
  | { readonly agent: AgentId; readonly kind: "same"; readonly reason: string }
  | {
      readonly agent: AgentId;
      readonly kind: "run";
      /** False on Windows, where setup prints the commands for the person to run. */
      readonly runnable: boolean;
      readonly steps: readonly Step[];
      readonly notes: readonly string[];
    }
  | {
      readonly agent: AgentId;
      readonly kind: "file";
      readonly path: string;
      readonly before: string | undefined;
      readonly after: string;
    }
  | {
      readonly agent: AgentId;
      readonly kind: "manual";
      readonly reason: string;
      readonly snippet: string;
    };

/** Claude Code's own record of its servers can be large; it is only read. */
const CLAUDE_JSON_LIMIT = 16 * 1024 * 1024;

/** Where an agent's settings file is, or why setup can't tell. */
type Place = { readonly path: string } | { readonly reason: string };

/** The server's key in every agent's file that keeps servers under `mcpServers`. */
const MCP_SERVERS = ["mcpServers", SERVER_NAME] as const;

const NOT_THERE = "the server isn't there";

/** The agents installed on this machine. */
export async function detectAgents(host: Host): Promise<AgentId[]> {
  const found: AgentId[] = [];
  for (const agent of AGENTS) if (await isInstalled(agent, host)) found.push(agent);
  return found;
}

async function isInstalled(agent: AgentId, host: Host): Promise<boolean> {
  switch (agent) {
    case "claude-code":
      return (await which("claude", host)) !== undefined;
    case "codex":
      return (await which("codex", host)) !== undefined;
    case "cursor":
      return (
        (await isFolder(join(host.home, ".cursor"))) ||
        (await which("cursor", host)) !== undefined ||
        (await which("cursor-agent", host)) !== undefined
      );
    case "opencode":
      return (
        (await which("opencode", host)) !== undefined ||
        (await isFolder(opencodeFolder(host) ?? ""))
      );
    case "vscode":
      return (
        (await which("code", host)) !== undefined ||
        (await which("code-insiders", host)) !== undefined ||
        (await anyFolder(vscodeFolders(host)))
      );
    case "windsurf":
      return (
        (await which("windsurf", host)) !== undefined ||
        (await isFolder(join(host.home, ".codeium", "windsurf")))
      );
    case "gemini": {
      // Not the .gemini folder alone: Google's other tools keep their files there too.
      const place = geminiFile(host);
      return (
        (await which("gemini", host)) !== undefined ||
        ("path" in place && (await isFile(place.path)))
      );
    }
  }
}

export async function planAgent(agent: AgentId, address: string, host: Host): Promise<Change> {
  switch (agent) {
    case "claude-code":
      return planClaudeCode(address, host);
    case "codex":
      return planCodex(address, host);
    case "cursor":
      return planFile(agent, cursorFile(host), MCP_SERVERS, cursorEntry(address));
    case "opencode":
      return planOpenCode(address, host);
    case "vscode":
      return planFile(agent, copilotFile(host), MCP_SERVERS, vscodeEntry(address));
    case "windsurf":
      return planFile(agent, windsurfFile(host), MCP_SERVERS, windsurfEntry(address));
    case "gemini":
      return planFile(agent, geminiFile(host), MCP_SERVERS, geminiEntry(address));
  }
}

/**
 * What taking Metaphor's server out of an agent would change. It undoes what planAgent adds,
 * the entry named metaphor, and touches nothing else.
 */
export async function planRemove(agent: AgentId, host: Host): Promise<Change> {
  switch (agent) {
    case "claude-code":
      return removeClaudeCode(host);
    case "codex":
      return removeCodex(host);
    case "cursor":
      return removeFile(agent, cursorFile(host), MCP_SERVERS);
    case "opencode":
      return removeOpenCode(host);
    case "vscode":
      return removeFile(agent, copilotFile(host), MCP_SERVERS);
    case "windsurf":
      return removeFile(agent, windsurfFile(host), MCP_SERVERS);
    case "gemini":
      return removeFile(agent, geminiFile(host), MCP_SERVERS);
  }
}

async function planClaudeCode(address: string, host: Host): Promise<Change> {
  const agent = "claude-code";
  const add = claudeCodeAddArgs(address);
  const path = await which("claude", host);
  if (path === undefined) {
    return {
      agent,
      kind: "manual",
      reason: "claude isn't on your PATH",
      snippet: commandLine("claude", add),
    };
  }
  const state = await claudeCodeState(host);
  // The plugin brings the server itself, as plugin:metaphor:metaphor. A second entry would
  // show Metaphor twice in /mcp and ask the person to sign in twice.
  if (state.plugin) {
    return {
      agent,
      kind: "same",
      reason: "Metaphor's Claude Code plugin already brings the server",
    };
  }
  const present = state.entry;
  const entry = record(present);
  if (
    entry !== undefined &&
    entry.url === address &&
    (entry.type === "http" || entry.type === "streamable-http")
  ) {
    return { agent, kind: "same", reason: "Already added" };
  }
  const program = "claude";
  return {
    agent,
    kind: "run",
    runnable: host.platform !== "win32",
    steps: [
      ...(present === undefined ? [] : [{ program, path, args: CLAUDE_CODE_REMOVE_ARGS }]),
      { program, path, args: add },
    ],
    notes: [],
  };
}

async function removeClaudeCode(host: Host): Promise<Change> {
  const agent = "claude-code";
  const snippet = commandLine("claude", CLAUDE_CODE_REMOVE_ARGS);
  const state = await claudeCodeState(host);
  // `claude mcp remove` fails on a name it doesn't have, so setup runs it only for an entry it
  // has seen.
  if (state.unread !== undefined) return { agent, kind: "manual", reason: state.unread, snippet };
  if (state.entry === undefined) {
    return {
      agent,
      kind: "same",
      reason: state.plugin
        ? "Metaphor's Claude Code plugin brings the server, so remove the plugin in /plugin"
        : NOT_THERE,
    };
  }
  const path = await which("claude", host);
  if (path === undefined) {
    return { agent, kind: "manual", reason: "claude isn't on your PATH", snippet };
  }
  return {
    agent,
    kind: "run",
    runnable: host.platform !== "win32",
    steps: [{ program: "claude", path, args: CLAUDE_CODE_REMOVE_ARGS }],
    notes: state.plugin
      ? ["Metaphor's Claude Code plugin still brings the server. Remove it in /plugin."]
      : [],
  };
}

interface ClaudeCodeState {
  /** Whether Metaphor's Claude Code plugin is on. */
  readonly plugin: boolean;
  /** The user-scope entry under the name, whatever its shape. */
  readonly entry: unknown;
  /** Why setup couldn't read Claude Code's record of its servers, when it couldn't. */
  readonly unread: string | undefined;
}

async function claudeCodeState(host: Host): Promise<ClaudeCodeState> {
  const config = folderOf(host, "CLAUDE_CONFIG_DIR");
  const settings = await readJson(join(config ?? join(host.home, ".claude"), "settings.json"));
  const plugins = record(record(settings)?.enabledPlugins);
  const plugin = plugins !== undefined && Object.entries(plugins).some(isMetaphorPlugin);
  const places = [
    ...(config === undefined ? [] : [join(config, ".claude.json")]),
    join(host.home, ".claude.json"),
  ];
  // Any value under the name, whatever its shape, makes `claude mcp add` refuse the name.
  for (const place of places) {
    const read = await readSettings(place, CLAUDE_JSON_LIMIT);
    if (read.kind === "missing") continue;
    if (read.kind === "unreadable") {
      return { plugin, entry: undefined, unread: `${read.path}: ${read.reason}` };
    }
    if (!isReadable(read.text)) {
      return { plugin, entry: undefined, unread: `${read.path} isn't valid JSON` };
    }
    const entry = record(record(parse(read.text))?.mcpServers)?.[SERVER_NAME];
    return { plugin, entry, unread: undefined };
  }
  return { plugin, entry: undefined, unread: undefined };
}

function isMetaphorPlugin([key, on]: [string, unknown]): boolean {
  return key.startsWith(`${SERVER_NAME}@`) && on === true;
}

async function planCodex(address: string, host: Host): Promise<Change> {
  const agent = "codex";
  const args = codexAddArgs(address);
  const path = await which("codex", host);
  if (path === undefined) {
    return {
      agent,
      kind: "manual",
      reason: "codex isn't on your PATH",
      snippet: commandLine("codex", args),
    };
  }
  const config = join(folderOf(host, "CODEX_HOME") ?? join(host.home, ".codex"), "config.toml");
  const read = await readSettings(config);
  const server = read.kind === "file" ? codexServer(read.text) : { kind: "none" as const };
  if (server.kind === "url" && server.url === address) {
    return { agent, kind: "same", reason: "Already added" };
  }
  return {
    agent,
    kind: "run",
    runnable: host.platform !== "win32",
    steps: [{ program: "codex", path, args }],
    notes: [
      ...(server.kind === "none" ? [] : [`This replaces the ${SERVER_NAME} server Codex has now.`]),
      "Codex then opens your browser to sign in.",
    ],
  };
}

async function removeCodex(host: Host): Promise<Change> {
  const agent = "codex";
  const config = join(folderOf(host, "CODEX_HOME") ?? join(host.home, ".codex"), "config.toml");
  const read = await readSettings(config);
  if (read.kind === "missing") return { agent, kind: "same", reason: NOT_THERE };
  // `codex mcp remove` does nothing to a name it doesn't have, so a file setup can't read is
  // left to it.
  const server = read.kind === "file" ? codexServer(read.text) : { kind: "other" as const };
  if (server.kind === "none") return { agent, kind: "same", reason: NOT_THERE };
  const program = "codex";
  // Remove leaves the sign-in Codex stored for the server. Logout deletes it, but only finds
  // the server while it is configured, and only an HTTP one, so it goes first and only for a url.
  const signedIn = server.kind === "url";
  const steps = [...(signedIn ? [CODEX_LOGOUT_ARGS] : []), CODEX_REMOVE_ARGS];
  const path = await which("codex", host);
  if (path === undefined) {
    return {
      agent,
      kind: "manual",
      reason: "codex isn't on your PATH",
      snippet: steps.map((args) => commandLine("codex", args)).join("\n"),
    };
  }
  return {
    agent,
    kind: "run",
    runnable: host.platform !== "win32",
    steps: steps.map((args) => ({ program, path, args })),
    notes: signedIn ? ["This also deletes the sign-in Codex keeps for the server."] : [],
  };
}

/**
 * OpenCode's global files, in the order it merges them, the last winning. 1.x reads config.json
 * first; 2 reads only the other two (packages/core/src/config/discovery.ts). The merge is deep,
 * so an old entry left in any of them keeps its headers under the new address.
 */
const OPENCODE_FILES = ["config.json", "opencode.json", "opencode.jsonc"] as const;

/**
 * OpenCode 2 keeps servers under mcp.servers and still reads 1's entries straight under mcp,
 * merging the two. Setup writes 1's shape, which both read, and replaces whichever is there.
 */
const OPENCODE_PLACES = [
  ["mcp", SERVER_NAME],
  ["mcp", "servers", SERVER_NAME],
] as const;

async function planOpenCode(address: string, host: Host): Promise<Change> {
  const agent = "opencode";
  const entry = opencodeEntry(address);
  const snippet = JSON.stringify({ mcp: { [SERVER_NAME]: entry } }, null, 2);
  const manual = (reason: string): Change => ({ agent, kind: "manual", reason, snippet });
  const folder = opencodeFolder(host);
  if (folder === undefined) {
    return manual(
      "XDG_CONFIG_HOME is a relative path, so setup can't tell which folder OpenCode reads",
    );
  }
  const files = await Promise.all(
    OPENCODE_FILES.map(async (name) => ({ name, read: await readSettings(join(folder, name)) })),
  );
  const holding: string[] = [];
  for (const { name, read } of files) {
    if (read.kind === "unreadable") return manual(`${name} ${read.reason.replace(/^it /, "")}`);
    // OpenCode merges every one of these files, so one setup can't read may hold an old entry.
    if (read.kind === "file" && !isReadable(read.text)) return manual(`${name} isn't valid JSON`);
    if (read.kind === "file" && OPENCODE_PLACES.some((at) => hasPath(read.text, at))) {
      holding.push(name);
    }
  }
  if (holding.includes("config.json") || holding.length > 1) {
    const names = holding.join(" and ");
    return manual(
      holding.length === 1
        ? `in ${folder}, ${names} holds an old ${SERVER_NAME} server that OpenCode merges into the new one, so remove it first`
        : `in ${folder}, ${names} each hold a ${SERVER_NAME} server, which OpenCode merges into one, so remove all but one first`,
    );
  }
  // The file that holds the entry, or else the one OpenCode's own `mcp add --global` picks.
  const target =
    files.find(({ name }) => holding.includes(name)) ??
    files.find(({ name, read }) => name !== "config.json" && read.kind === "file");
  const path = target?.read.path ?? join(folder, "opencode.json");
  const before = target?.read.kind === "file" ? target.read.text : undefined;
  const present = OPENCODE_PLACES.filter((at) => before !== undefined && hasPath(before, at));
  let after = before;
  for (const at of present.length > 0 ? present : [OPENCODE_PLACES[0]]) {
    const plan = planEntry(after, at, entry);
    if (plan.kind === "unreadable") return manual(plan.reason);
    if (plan.kind === "write") after = plan.after;
  }
  if (after === undefined || after === before) {
    return { agent, kind: "same", reason: "Already added" };
  }
  return { agent, kind: "file", path, before, after };
}

async function removeOpenCode(host: Host): Promise<Change> {
  const agent = "opencode";
  const manual = (reason: string): Change => ({
    agent,
    kind: "manual",
    reason,
    snippet: `Take "${SERVER_NAME}" out of "mcp" in OpenCode's settings.`,
  });
  const folder = opencodeFolder(host);
  if (folder === undefined) {
    return manual(
      "XDG_CONFIG_HOME is a relative path, so setup can't tell which folder OpenCode reads",
    );
  }
  const holding: { name: string; path: string; text: string }[] = [];
  for (const name of OPENCODE_FILES) {
    const read = await readSettings(join(folder, name));
    if (read.kind === "missing") continue;
    if (read.kind === "unreadable") return manual(`${name} ${read.reason.replace(/^it /, "")}`);
    if (!isReadable(read.text)) return manual(`${name} isn't valid JSON`);
    if (OPENCODE_PLACES.some((at) => hasPath(read.text, at))) {
      holding.push({ name, path: read.path, text: read.text });
    }
  }
  const [only, ...others] = holding;
  if (only === undefined) return { agent, kind: "same", reason: NOT_THERE };
  // Setup never leaves more than one, so more than one was put there by hand.
  if (others.length > 0) {
    const names = holding.map(({ name }) => name).join(" and ");
    return manual(`in ${folder}, ${names} each hold a ${SERVER_NAME} server`);
  }
  let after = only.text;
  for (const at of OPENCODE_PLACES) {
    const plan = planRemoval(after, at);
    if (plan.kind === "unreadable") return manual(plan.reason);
    if (plan.kind === "write") after = plan.after;
  }
  return { agent, kind: "file", path: only.path, before: only.text, after };
}

async function removeFile(agent: AgentId, place: Place, at: readonly string[]): Promise<Change> {
  const snippet = `Take "${SERVER_NAME}" out of "${at[0] ?? ""}" in ${"path" in place ? place.path : "its settings"}.`;
  if ("reason" in place) return { agent, kind: "manual", reason: place.reason, snippet };
  const read = await readSettings(place.path);
  if (read.kind === "missing") return { agent, kind: "same", reason: NOT_THERE };
  if (read.kind === "unreadable") return { agent, kind: "manual", reason: read.reason, snippet };
  const plan = planRemoval(read.text, at);
  switch (plan.kind) {
    case "same":
      return { agent, kind: "same", reason: NOT_THERE };
    case "unreadable":
      return { agent, kind: "manual", reason: plan.reason, snippet };
    case "write":
      return { agent, kind: "file", path: read.path, before: read.text, after: plan.after };
  }
}

async function planFile(
  agent: AgentId,
  place: Place,
  at: readonly string[],
  entry: unknown,
): Promise<Change> {
  const snippet = JSON.stringify({ [at[0] ?? ""]: { [SERVER_NAME]: entry } }, null, 2);
  if ("reason" in place) return { agent, kind: "manual", reason: place.reason, snippet };
  const read = await readSettings(place.path);
  if (read.kind === "unreadable") return { agent, kind: "manual", reason: read.reason, snippet };
  const before = read.kind === "file" ? read.text : undefined;
  const plan = planEntry(before, at, entry);
  switch (plan.kind) {
    case "same":
      return { agent, kind: "same", reason: "Already added" };
    case "unreadable":
      return { agent, kind: "manual", reason: plan.reason, snippet };
    case "write":
      return { agent, kind: "file", path: read.path, before, after: plan.after };
  }
}

/**
 * OpenCode's global folder. A relative XDG_CONFIG_HOME is one the XDG spec says to ignore and
 * OpenCode may not, so setup can't say which folder it reads, and never writes under the folder
 * it runs in.
 */
function opencodeFolder(host: Host): string | undefined {
  const config = configHome(host);
  return config === undefined ? undefined : join(config, "opencode");
}

/** `$XDG_CONFIG_HOME`, or `~/.config`; undefined for a relative one, as for OpenCode. */
function configHome(host: Host): string | undefined {
  const xdg = folderOf(host, "XDG_CONFIG_HOME");
  if (xdg !== undefined && !isAbsolute(xdg)) return undefined;
  return xdg ?? join(host.home, ".config");
}

function cursorFile(host: Host): Place {
  return { path: join(host.home, ".cursor", "mcp.json") };
}

/**
 * Copilot's own servers file, which VS Code's Copilot harness and Copilot CLI both read.
 * COPILOT_HOME moves the folder. VS Code's profile mcp.json belongs to its Local harness, which
 * VS Code removes in February 2027.
 */
function copilotFile(host: Host): Place {
  const folder = folderOf(host, "COPILOT_HOME");
  if (folder !== undefined && !isAbsolute(folder)) {
    return {
      reason: "COPILOT_HOME is a relative path, so setup can't tell which folder VS Code reads",
    };
  }
  return { path: join(folder ?? join(host.home, ".copilot"), "mcp-config.json") };
}

/** VS Code's and VS Code Insiders' own folders, which say VS Code is installed. */
function vscodeFolders(host: Host): string[] {
  const names = ["Code", "Code - Insiders"];
  if (host.platform === "darwin") {
    return names.map((name) => join(host.home, "Library", "Application Support", name));
  }
  const base = host.platform === "win32" ? windowsAppData(host) : configHome(host);
  return base === undefined ? [] : names.map((name) => join(base, name));
}

/**
 * The file Cascade reads, devin/mcp_config.json in the config folder. Windsurf reads its older
 * ~/.codeium/windsurf/mcp_config.json only when the person turns discovery on.
 */
function windsurfFile(host: Host): Place {
  if (host.platform === "win32") {
    const appData = windowsAppData(host);
    if (appData === undefined) {
      return {
        reason: "APPDATA isn't a full path, so setup can't tell which folder Windsurf reads",
      };
    }
    return { path: join(appData, "devin", "mcp_config.json") };
  }
  const config = configHome(host);
  if (config === undefined) {
    return {
      reason: "XDG_CONFIG_HOME is a relative path, so setup can't tell which folder Windsurf reads",
    };
  }
  return { path: join(config, "devin", "mcp_config.json") };
}

/** Gemini CLI's user settings. GEMINI_CLI_HOME stands in for the home folder. */
function geminiFile(host: Host): Place {
  const home = folderOf(host, "GEMINI_CLI_HOME");
  if (home !== undefined && !isAbsolute(home)) {
    return {
      reason:
        "GEMINI_CLI_HOME is a relative path, so setup can't tell which folder Gemini CLI reads",
    };
  }
  return { path: join(home ?? host.home, ".gemini", "settings.json") };
}

function windowsAppData(host: Host): string | undefined {
  const folder = folderOf(host, "APPDATA");
  return folder !== undefined && win32.isAbsolute(folder) ? folder : undefined;
}

async function anyFolder(paths: readonly string[]): Promise<boolean> {
  for (const path of paths) if (await isFolder(path)) return true;
  return false;
}

/** A folder an environment variable names. Empty counts as unset, as it does for the agents. */
function folderOf(host: Host, name: string): string | undefined {
  const value = host.env[name];
  return value === undefined || value === "" ? undefined : value;
}

async function isFolder(path: string): Promise<boolean> {
  return stat(path).then(
    (info) => info.isDirectory(),
    () => false,
  );
}

async function isFile(path: string): Promise<boolean> {
  return stat(path).then(
    (info) => info.isFile(),
    () => false,
  );
}

async function readJson(path: string): Promise<unknown> {
  const read = await readSettings(path);
  return read.kind === "file" ? parse(read.text) : undefined;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
