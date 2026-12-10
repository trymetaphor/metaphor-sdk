// The controls for Cursor: `node <plugin>/dist/command.mjs [status | on | allow | off |
// forget-session | recall …]`, run by the person in a terminal. A Cursor command or skill is a
// prompt the agent acts on, so the agent could run it unasked; a terminal is where only the
// person types. It prints what the controls say and always exits 0. An unexpected error prints a
// fixed line, never its message, which could hold a path.
//
// The folder is Cursor's own (data-dir.ts), the one the hooks use, unless `--data` names another.

import { homedir } from "node:os";
import {
  argsOf,
  GrantStore,
  runCommand,
  usageOf,
  useHost,
} from "@metaphorlabs/claude-code-plugin/core";
import { wordsLast } from "@metaphorlabs/plugin-core/args";
import { recallUsage, runRecallCommand } from "@metaphorlabs/plugin-core/recall-command";
import { cursorDataDir, withCursorData } from "./data-dir.ts";
import { CURSOR } from "./host.ts";
import { dropAll } from "./pending.ts";

type Env = Readonly<Record<string, string | undefined>>;

/** What a test may set in place of this machine's: its home, platform and keychain. */
export interface ControlsOptions {
  readonly home?: string;
  readonly platform?: NodeJS.Platform;
  /** Builds the store for `dataDir`'s capture or recall sign-in. The keychain's by default. */
  readonly storeOf?: (dataDir: string, slot: "capture" | "recall") => GrantStore;
}

const keychainStore = (dataDir: string, slot: "capture" | "recall"): GrantStore =>
  slot === "recall" ? new GrantStore(dataDir, { slot: "recall" }) : new GrantStore(dataDir);

/** What the command prints for `argv`, the words after `command.mjs`. */
export async function commandOutput(
  argv: readonly string[],
  env: Env,
  options: ControlsOptions = {},
): Promise<string> {
  const home = options.home ?? homedir();
  const platform = options.platform ?? process.platform;
  const storeOf = options.storeOf ?? keychainStore;
  useHost(CURSOR);
  const { dataDir, session, words } = argsOf(
    wordsLast(argv),
    withCursorData(env, cursorDataDir(env, platform, home)),
  );
  if (dataDir === undefined) return "Metaphor couldn't find its data folder.";
  try {
    const [verb, ...rest] = words.filter((word) => word.length > 0);
    if (verb?.toLowerCase() === "recall") {
      return await runRecallCommand(rest, {
        dataDir,
        store: storeOf(dataDir, "recall"),
      });
    }
    if (verb?.toLowerCase() === "help") return `${usageOf(CURSOR.command)}\n\n${recallUsage()}`;
    const text = await runCommand(words, { dataDir, session, store: storeOf(dataDir, "capture") });
    // Off deletes what waits here, and a reply held for its turn's end waits here too.
    if (verb?.toLowerCase() === "off" && rest.length === 0) dropAll(dataDir);
    return text;
  } catch {
    return `Metaphor failed. Run ${CURSOR.command} status to see where capture stands.`;
  }
}
