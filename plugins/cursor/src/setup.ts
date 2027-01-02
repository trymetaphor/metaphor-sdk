// Setup for Cursor: one page and one Allow for the memory tools, recall and capture. The sign-in, its
// three grants and its off are the core's; this holds what is Cursor's own.
//
// Cursor can't take a token from a plugin. So once setup has run, the tools come from a small local
// server (bridge.ts) that reads the grant itself, in a plugin folder of its own: Cursor loads it when
// the workspaceOpen hook names it. mcp.json stays as it is, since it is one file for every system and
// for Cloud Agents.
//
// The server in mcp.json keeps running beside it, and may be signed in as whoever used this computer
// last. So once setup has run, the beforeMCPExecution hook refuses calls to it (hooks/refuse.sh).

import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import {
  type AgentSetup,
  computerStarted,
  markedBy,
  startedAbove,
  toolsOwned,
} from "@metaphorlabs/claude-code-plugin/setup";

type Env = Readonly<Record<string, string | undefined>>;

/**
 * Whether setup is offered at all. It stays off until it has worked in a real Cursor on a Mac and
 * been reviewed. Turning it on also takes SETUP_HOOKS, in hooks/hooks.json.
 */
const READY: boolean = false;

/** The hooks setup needs beside the plugin's own. The first runs dist/hook.mjs, as they all do. */
export const SETUP_HOOKS = {
  workspaceOpen: undefined,
  beforeMCPExecution: '/bin/sh "$CURSOR_PLUGIN_ROOT/hooks/refuse.sh"',
} as const;

export const cursorSetup: AgentSetup = {
  command: "node <plugin>/dist/command.mjs setup",
  offered: (platform = process.platform) => READY && platform === "darwin",
  startUsing: () => ({
    same: "",
    next: "Quit Cursor and open it again. Until then it recalls and saves nothing.",
  }),
  endOld:
    "In Cursor's MCP settings, sign out of the older metaphor server and turn it off. Setup adds its own.",
  oldMayServe:
    "The memory tools may still be signed in through Cursor. To sign them out, open Cursor's MCP settings and sign out of metaphor.",
  // Cursor doesn't say whether its own server is signed in.
  oldAlways: true,
};

/** Cursor's bundle ID (read in 3.36.17). It stays when an app is renamed. */
const CURSOR_ID = "com.todesktop.230313mzl4w4u92";
const BUNDLE_ID = /<key>CFBundleIdentifier<\/key>\s*<string>([^<]*)<\/string>/;
/** Not `Cursor Helper`, which may outlive the app or start again inside an old one. */
const CURSOR_NAME = /\/Cursor(?: (?!Helper)[^/]*)?\.app$/;
/** Cursor's own list is 39 KB. A hook waits for this, so a far longer one isn't read. */
const MAX_LIST_BYTES = 1024 * 1024;

/**
 * Whether `bundle` is Cursor's app: by its ID, or by its name for a copy with an ID of its own, such as
 * `Cursor Nightly.app`. An app that is neither says nothing, so Cursor's start is then unknown.
 */
export function isCursorApp(bundle: string): boolean {
  if (CURSOR_NAME.test(bundle)) return true;
  try {
    const path = join(bundle, "Contents", "Info.plist");
    const { size } = statSync(path);
    if (size > MAX_LIST_BYTES) return false;
    const list = readFileSync(path, "utf8");
    return BUNDLE_ID.exec(list)?.[1] === CURSOR_ID;
  } catch {
    return false;
  }
}

/** `cursor-agent`, Cursor's terminal program, as `ps` names it: by how it was typed, or its Node. */
const CLI = /(?:^|\/)(?:cursor-agent|agent)$|\/cursor-agent\/versions\/[^/]+\/node$/;

/**
 * What is known of when the Cursor that runs this program started. Where the program can't find it,
 * it started after the computer did (`from`), so a restart of the computer always lets it in.
 */
export function cursorStart():
  | { readonly at: number; readonly from: "cursor" | "computer" }
  | undefined {
  const cursor = startedAbove({ app: isCursorApp, cli: CLI });
  if (cursor !== undefined) return { at: cursor, from: "cursor" };
  const computer = computerStarted();
  return computer === undefined ? undefined : { at: computer, from: "computer" };
}

/** The earliest that Cursor can have started, or undefined when nothing says. */
export const cursorStarted = (): number | undefined => cursorStart()?.at;

/** The plugin folder that holds the local server, inside this plugin's own. */
export const LOCAL_TOOLS = "local-tools";

/**
 * Whether setup has run here, so the memory tools are the local server's alone. hooks/refuse.sh asks
 * the same of the same files. `allow` leaves a mark too, and signs in no tools: whoever ran only that
 * keeps the server in mcp.json. A mark that can't be read counts as setup's.
 */
export function setUpHere(dataDir: string): boolean {
  if (toolsOwned(dataDir)) return true;
  const mark = markedBy(dataDir);
  return mark === "setup" || mark === "unreadable";
}

/** The plugin folders to load beside this one: the local server's, once setup has run. */
export function pluginPaths(dataDir: string, env: Env): string[] {
  const root = env.CURSOR_PLUGIN_ROOT;
  if (root === undefined || !isAbsolute(root) || !setUpHere(dataDir)) return [];
  const path = join(root, LOCAL_TOOLS);
  return existsSync(path) ? [path] : [];
}
