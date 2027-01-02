// The controls for OpenCode: `node <plugin>/dist/command.mjs [status | on | allow | off |
// forget-session | recall …]`, run by the person in a terminal. An OpenCode command or skill is a
// prompt the agent acts on, so the agent could run it unasked; a terminal is where only the person
// types. It prints what the controls say, and exits 1 for
// words it doesn't know or an unexpected error. An unexpected error prints a fixed
// line, never its message, which could hold a path.
//
// The folder is the one the plugin uses inside OpenCode (pluginDataDir), unless `--data` names
// another.

import { homedir } from "node:os";
import {
  argsOf,
  failedText,
  GrantStore,
  type Notice,
  noDataText,
  offTargets,
  runCommand,
  runOff,
  type Slot,
  standing,
  tooLong,
  tooLongText,
  turnCaptureOff,
  usageOf,
  useHost,
} from "@metaphorlabs/claude-code-plugin/core";
import { wordsLast } from "@metaphorlabs/plugin-core/args";
import { pluginDataDir } from "@metaphorlabs/plugin-core/data-dir";
import { recallOn } from "@metaphorlabs/plugin-core/recall";
import {
  recallStanding,
  recallUsage,
  runRecallCommand,
} from "@metaphorlabs/plugin-core/recall-command";
import { clearedAround } from "@metaphorlabs/plugin-core/recall-late";
import { OPENCODE } from "./host.ts";

type Env = Readonly<Record<string, string | undefined>>;

/** What a test may set in place of this machine's: its home, platform and keychain. */
export interface ControlsOptions {
  readonly home?: string;
  readonly platform?: NodeJS.Platform;
  /** Builds the store for `dataDir`'s capture or recall sign-in. The keychain's by default. */
  readonly storeOf?: (dataDir: string, slot: Slot) => GrantStore;
  /** Takes the notice the answer holds, to say later whether it went out (printAnswer). */
  readonly onNotice?: (notice: Notice) => void;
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
  if (dataDir === undefined) return noDataText();
  try {
    const typed = words.filter((word) => word.length > 0);
    if (tooLong(typed)) return tooLongText(`${standing(dataDir)} ${recallStanding(dataDir)}`);
    const [verb, ...rest] = typed;
    const recall = (recallWords: readonly string[]) =>
      runRecallCommand(recallWords, { dataDir, store: storeOf(dataDir, "recall") });
    const capture = (captureWords: readonly string[]) => {
      const commandContext = {
        dataDir,
        session,
        store: storeOf(dataDir, "capture"),
        env,
        ...(options.onNotice === undefined ? {} : { onNotice: options.onNotice }),
      };
      // What recall holds here, or is still asking for, may be what the command forgets.
      return verb?.toLowerCase() === "forget-session"
        ? clearedAround(dataDir, (onForgot) =>
            runCommand(captureWords, { ...commandContext, onForgot }),
          )
        : runCommand(captureWords, commandContext);
    };
    const targets = offTargets(typed);
    if (targets !== undefined) {
      return await runOff(
        targets,
        {
          recall: { off: () => recall(["off"]), on: () => recallOn(dataDir) },
          capture: () => turnCaptureOff({ dataDir, session, store: storeOf(dataDir, "capture") }),
        },
        dataDir,
      );
    }
    if (verb?.toLowerCase() === "recall") return await recall(rest);
    if (verb?.toLowerCase() === "help") return `${usageOf(OPENCODE.command)}\n\n${recallUsage()}`;
    return await capture(typed);
  } catch (error) {
    return failedText(dataDir, recallStanding(dataDir), error);
  }
}
