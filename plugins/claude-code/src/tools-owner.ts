// Whose sign-in the memory tools use: the plugin's own, kept by setup, or the one Claude Code made
// from `/mcp`.
//
// An Authorization header from the headers helper stands in for Claude Code's own sign-in (seen on
// 2.1.358). So for a person who signed in through `/mcp` before setup existed, the helper must send
// none, or an update would take their tools away. For everyone else it always sends one, even signed
// out: Claude Code then shows no "needs authentication · run /mcp" of its own, which would lead a
// new person to the tools alone, and the plugin's line about setup is the only one they see.
//
// The answer is kept the first time it is asked. Setup makes it the plugin's.

import { lstatSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { host } from "./host.ts";
import { CONFIG_FILE, OLDER_SIGNED_IN_FILE } from "./policy.ts";
import { RECALL_CONFIG_FILE } from "./recall.ts";
import { writeAtomic } from "./spool.ts";
import { OLDER_RECALL_SIGNED_IN_FILE, TOOLS_SIGNED_IN_FILE } from "./token-store.ts";

export const OWNER_FILE = "tools-owner";

/** `plugin` once setup may sign the tools in, `claude` where the agent's own sign-in may serve. */
export type ToolsOwner = "plugin" | "claude";

/** What a release from before setup leaves in the data folder once the person used it. */
const USED_BEFORE = [
  CONFIG_FILE,
  OLDER_SIGNED_IN_FILE,
  RECALL_CONFIG_FILE,
  OLDER_RECALL_SIGNED_IN_FILE,
];

const VERSION = /^\d+\.\d+\.\d+/;

const present = (path: string): boolean => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

/**
 * Whether another version of the plugin is installed beside `pluginRoot`. Claude Code keeps each
 * in a folder named by its version, and the last one for some days after an update.
 */
function updated(pluginRoot: string): boolean {
  const own = basename(pluginRoot);
  if (!VERSION.test(own)) return false;
  try {
    return readdirSync(dirname(pluginRoot)).some((name) => VERSION.test(name) && name !== own);
  } catch {
    // Not known to be new, so Claude Code's own sign-in is left to serve.
    return true;
  }
}

function kept(dataDir: string): ToolsOwner | undefined {
  try {
    const text = readFileSync(join(dataDir, OWNER_FILE), "utf8").trim();
    return text === "plugin" || text === "claude" ? text : undefined;
  } catch {
    return undefined;
  }
}

/** Whether setup has made the tools' sign-in the plugin's. Decides and writes nothing. */
export const toolsOwned = (dataDir: string): boolean => kept(dataDir) === "plugin";

/** Notes that the tools' sign-in is the plugin's, as setup does before it keeps one. */
export function ownTools(dataDir: string): void {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  writeAtomic(join(dataDir, OWNER_FILE), "plugin\n");
}

/** Whose sign-in the tools use, deciding and noting it the first time. Never throws. */
export function toolsOwner(dataDir: string, pluginRoot: string): ToolsOwner {
  const noted = kept(dataDir);
  if (noted !== undefined) return noted;
  if (present(join(dataDir, TOOLS_SIGNED_IN_FILE))) return "plugin";
  if (host().setup?.oldAlways) return "claude";
  const used = USED_BEFORE.some((name) => present(join(dataDir, name)));
  const owner = used || updated(pluginRoot) ? "claude" : "plugin";
  try {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    writeAtomic(join(dataDir, OWNER_FILE), `${owner}\n`);
  } catch {
    // Not kept: decided again the next time, from the same files.
  }
  return owner;
}
