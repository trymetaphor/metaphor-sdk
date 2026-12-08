// The controls for OpenCode: `node <plugin>/dist/command.mjs [status | on | allow | off |
// forget-session | recall …]`, run by the person in a terminal. An OpenCode command or skill is a
// prompt the agent acts on, so the agent could run it unasked; a terminal is where only the person
// types. It prints what the controls say and always exits 0. An unexpected error prints a fixed
// line, never its message, which could hold a path.
//
// The folder is the one the plugin uses inside OpenCode (pluginDataDir), unless `--data` names
// another.

import { homedir } from "node:os";
import {
  argsOf,
  GrantStore,
  runCommand,
  type Slot,
  usageOf,
  useHost,
} from "@metaphoriclabs/claude-code-plugin/core";
import { wordsLast } from "@metaphoriclabs/cursor-plugin/args";
import { pluginDataDir } from "@metaphoriclabs/cursor-plugin/data-dir";
import { recallUsage, runRecallCommand } from "@metaphoriclabs/cursor-plugin/recall-command";
import { OPENCODE } from "./host.ts";

type Env = Readonly<Record<string, string | undefined>>;

/** What a test may set in place of this machine's: its home, platform and keychain. */
export interface ControlsOptions {
  readonly home?: string;
  readonly platform?: NodeJS.Platform;
  /** Builds the store for `dataDir`'s capture or recall sign-in. The keychain's by default. */
  readonly storeOf?: (dataDir: string, slot: Slot) => GrantStore;
}

const keychainStore = (dataDir: string, slot: Slot): GrantStore =>
  slot === "recall" ? new GrantStore(dataDir, { slot: "recall" }) : new GrantStore(dataDir);

/** `env` with CLAUDE_PLUGIN_DATA set to OpenCode's folder, whatever it held before. */
function withData(env: Env, dataDir: string | undefined): Env {
  const next: Record<string, string | undefined> = { ...env };
  if (dataDir === undefined) delete next.CLAUDE_PLUGIN_DATA;
  else next.CLAUDE_PLUGIN_DATA = dataDir;
  return next;
}

/** What the command prints for `argv`, the words after `command.mjs`. */
export async function commandOutput(
  argv: readonly string[],
  env: Env,
  options: ControlsOptions = {},
): Promise<string> {
  const home = options.home ?? homedir();
  const platform = options.platform ?? process.platform;
  const storeOf = options.storeOf ?? keychainStore;
  useHost(OPENCODE);
  const { dataDir, session, words } = argsOf(
    wordsLast(argv),
    withData(env, pluginDataDir("opencode", env, platform, home)),
  );
  if (dataDir === undefined) return "Metaphor couldn't find its data folder.";
  try {
    const [verb, ...rest] = words.filter((word) => word.length > 0);
    if (verb?.toLowerCase() === "recall") {
      return await runRecallCommand(rest, { dataDir, store: storeOf(dataDir, "recall") });
    }
    if (verb?.toLowerCase() === "help") return `${usageOf(OPENCODE.command)}\n\n${recallUsage()}`;
    return await runCommand(words, { dataDir, session, store: storeOf(dataDir, "capture") });
  } catch {
    return `Metaphor failed. Run ${OPENCODE.command} status to see where capture stands.`;
  }
}
