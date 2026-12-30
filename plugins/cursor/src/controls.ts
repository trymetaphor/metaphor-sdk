// The controls for Cursor: `node <plugin>/dist/command.mjs [status | on | allow | off |
// forget-session | recall …]`, run by the person in a terminal. A Cursor command or skill is a
// prompt the agent acts on, so the agent could run it unasked; a terminal is where only the
// person types. It prints what the controls say, and exits 1 for
// words it doesn't know or an unexpected error. An unexpected error prints a
// fixed line, never its message, which could hold a path.
//
// The folder is Cursor's own (data-dir.ts), the one the hooks use, unless `--data` names another.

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
  type SessionId,
  standing,
  tooLong,
  tooLongText,
  turnCaptureOff,
  usageOf,
  useHost,
} from "@metaphorlabs/claude-code-plugin/core";
import { wordsLast } from "@metaphorlabs/plugin-core/args";
import { recallOn } from "@metaphorlabs/plugin-core/recall";
import {
  recallStanding,
  recallUsage,
  runRecallCommand,
} from "@metaphorlabs/plugin-core/recall-command";
import { clearedAround } from "@metaphorlabs/plugin-core/recall-late";
import { cursorDataDir, withCursorData } from "./data-dir.ts";
import { CURSOR } from "./host.ts";
import { dropAll, dropReplies, heldReplies } from "./pending.ts";

type Env = Readonly<Record<string, string | undefined>>;

/** What a test may set in place of this machine's: its home, platform and keychain. */
export interface ControlsOptions {
  readonly home?: string;
  readonly platform?: NodeJS.Platform;
  /** Builds the store for `dataDir`'s capture or recall sign-in. The keychain's by default. */
  readonly storeOf?: (dataDir: string, slot: "capture" | "recall") => GrantStore;
  /** Takes the notice the answer holds, to say later whether it went out (printAnswer). */
  readonly onNotice?: (notice: Notice) => void;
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
        held: {
          list: () => heldReplies(dataDir),
          drop: (is: (session: SessionId) => boolean) => dropReplies(dataDir, is),
        },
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
          capture: async () => {
            try {
              return await turnCaptureOff({ dataDir, session, store: storeOf(dataDir, "capture") });
            } finally {
              // Off deletes what waits here, and a reply held for its turn's end waits here too,
              // even when the sign-out failed.
              dropAll(dataDir);
            }
          },
        },
        dataDir,
      );
    }
    if (verb?.toLowerCase() === "recall") return await recall(rest);
    if (verb?.toLowerCase() === "help") return `${usageOf(CURSOR.command)}\n\n${recallUsage()}`;
    return await capture(typed);
  } catch {
    return failedText(dataDir, recallStanding(dataDir));
  }
}
