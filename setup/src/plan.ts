// Working out, for each agent, what setup would change, without changing anything.

import { stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { parse } from "jsonc-parser";
import {
  AGENTS,
  type AgentId,
  CLAUDE_CODE_REMOVE_ARGS,
  claudeCodeAddArgs,
  codexAddArgs,
  commandLine,
  cursorEntry,
  opencodeEntry,
  SERVER_NAME,
} from "./agents.ts";
import type { Host } from "./host.ts";
import { hasPath, isReadable, planEntry } from "./json-edit.ts";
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
  }
}

export async function planAgent(agent: AgentId, address: string, host: Host): Promise<Change> {
  switch (agent) {
    case "claude-code":
      return planClaudeCode(address, host);
    case "codex":
      return planCodex(address, host);
    case "cursor":
      return planFile(
        agent,
        join(host.home, ".cursor", "mcp.json"),
        ["mcpServers", SERVER_NAME],
        cursorEntry(address),
      );
    case "opencode":
      return planOpenCode(address, host);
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
  const config = folderOf(host, "CLAUDE_CONFIG_DIR");
  // The plugin brings the server itself, as plugin:metaphor:metaphor. A second entry would
  // show Metaphor twice in /mcp and ask the person to sign in twice.
  const settings = await readJson(join(config ?? join(host.home, ".claude"), "settings.json"));
  const plugins = record(record(settings)?.enabledPlugins);
  if (plugins !== undefined && Object.entries(plugins).some(isMetaphorPlugin)) {
    return {
      agent,
      kind: "same",
      reason: "Metaphor's Claude Code plugin already brings the server",
    };
  }
  const places = [
    ...(config === undefined ? [] : [join(config, ".claude.json")]),
    join(host.home, ".claude.json"),
  ];
  // Any value under the name, whatever its shape, makes `claude mcp add` refuse the name.
  let present: unknown;
  for (const place of places) {
    const read = await readSettings(place, CLAUDE_JSON_LIMIT);
    if (read.kind === "missing") continue;
    if (read.kind === "file") present = record(record(parse(read.text))?.mcpServers)?.[SERVER_NAME];
    break;
  }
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

async function planFile(
  agent: AgentId,
  path: string,
  at: readonly string[],
  entry: unknown,
): Promise<Change> {
  const snippet = JSON.stringify({ [at[0] ?? ""]: { [SERVER_NAME]: entry } }, null, 2);
  const read = await readSettings(path);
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
  const xdg = folderOf(host, "XDG_CONFIG_HOME");
  if (xdg !== undefined && !isAbsolute(xdg)) return undefined;
  return join(xdg ?? join(host.home, ".config"), "opencode");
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
