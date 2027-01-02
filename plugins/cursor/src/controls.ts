// The controls for Cursor: `node <plugin>/dist/command.mjs [status | on | allow | off |
// forget-session | recall …]`, run by the person in a terminal. A Cursor command or skill is a
// prompt the agent acts on, so the agent could run it unasked; a terminal is where only the
// person types. It prints what the controls say, and exits 1 for
// words it doesn't know or an unexpected error. An unexpected error prints a
// fixed line, never its message, which could hold a path.
//
// Where setup is offered, `setup` and `setup off` too (setup.ts). `setup off` works wherever setup has
// run, offered or not: nothing else ends the memory tools' sign-in.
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
  type Slot,
  standing,
  tooLong,
  tooLongText,
  turnCaptureOff,
  usageOf,
  useHost,
} from "@metaphorlabs/claude-code-plugin/core";
import {
  asideLeft,
  runSetupCommand,
  type SetupContext,
  signInMark,
  signInOnce,
} from "@metaphorlabs/claude-code-plugin/setup";
import { wordsLast } from "@metaphorlabs/plugin-core/args";
import { recallOn } from "@metaphorlabs/plugin-core/recall";
import {
  recallStanding,
  recallUsage,
  runRecallCommand,
} from "@metaphorlabs/plugin-core/recall-command";
import { clearedAround } from "@metaphorlabs/plugin-core/recall-late";
import { captureOn } from "@metaphorlabs/plugin-core/session-context";
import { cursorDataDir, withCursorData } from "./data-dir.ts";
import { CURSOR } from "./host.ts";
import { dropAll, dropReplies, heldReplies } from "./pending.ts";
import { cursorSetup, setUpHere } from "./setup.ts";

type Env = Readonly<Record<string, string | undefined>>;

/** What a test may set in place of this machine's: its home, platform and keychain. */
export interface ControlsOptions {
  readonly home?: string;
  readonly platform?: NodeJS.Platform;
  /** Builds the store for one of `dataDir`'s sign-ins. The keychain's by default. */
  readonly storeOf?: (dataDir: string, slot: Slot) => GrantStore;
  /** Overrides whether setup is offered here. Where it is, `allow` signs the memory tools in too. */
  readonly setupOffered?: boolean;
  /** Stands in for this machine's network, browser and clock. */
  readonly part?: Pick<SetupContext, "origin" | "fetch" | "now" | "sleep"> & {
    readonly open?: NonNullable<SetupContext["open"]>;
  };
  /** Takes the notice the answer holds, to say later whether it went out (printAnswer). */
  readonly onNotice?: (notice: Notice) => void;
}

const keychainStore = (dataDir: string, slot: Slot): GrantStore =>
  new GrantStore(dataDir, { slot });

/** Said by an off of recall or capture alone, once setup has signed the memory tools in. */
const TOOLS_STILL_ON = `The memory tools are still signed in: ${cursorSetup.command} off signs them out.`;

/** The same, where one that was stopped left no note of what it did. */
const TOOLS_MAY_BE_ON = `The memory tools may still be signed in: ${cursorSetup.command} off signs them out.`;

/** The usage, with setup's lines where it is offered. */
function usage(offered: boolean): string {
  const setup = [
    `Usage: ${cursorSetup.command} [off]`,
    "",
    "  setup       Sign in and choose what to turn on.",
    "  setup off   Turn everything off and sign out.",
  ].join("\n");
  return [...(offered ? [setup] : []), usageOf(CURSOR.command), recallUsage()].join("\n\n");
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
  useHost(CURSOR);
  const { dataDir, session, words } = argsOf(
    wordsLast(argv),
    withCursorData(env, cursorDataDir(env, platform, home)),
  );
  if (dataDir === undefined) return noDataText();
  const markBefore = signInMark(dataDir);
  const typed = words.filter((word) => word.length > 0);
  const targets = tooLong(typed) ? undefined : offTargets(typed);
  /** What an off of recall or capture says of the memory tools, whatever became of it. */
  const toolsToo = async (): Promise<string[]> => {
    const store = storeOf(dataDir, "tools");
    if (store.notedFor() !== undefined) return [TOOLS_STILL_ON];
    // A setup or an off that was stopped may have left one that isn't noted.
    const kept = await store.readAll((options.part?.now ?? Date.now)());
    const may = kept.grants.length > 0 || (kept.unreadable && setUpHere(dataDir));
    return may || asideLeft(store) ? [TOOLS_MAY_BE_ON] : [];
  };
  try {
    if (tooLong(typed)) return tooLongText(`${standing(dataDir)} ${recallStanding(dataDir)}`);
    const [verb, ...rest] = typed;
    const offered = options.setupOffered ?? cursorSetup.offered(platform);
    const { part = {} } = options;
    const setup: SetupContext = {
      ...part,
      dataDir,
      // A terminal's command runs in no session, and no session may use a sign-in for being setup's.
      session: undefined,
      storeOf: (slot) => storeOf(dataDir, slot),
      env,
      ...(options.onNotice === undefined ? {} : { onNotice: options.onNotice }),
    };
    const isSetup = verb?.toLowerCase() === "setup";
    const endsSetup = async (): Promise<boolean> =>
      offTargets(rest) !== undefined && (setUpHere(dataDir) || (await toolsToo()).length > 0);
    if (isSetup && (offered || (await endsSetup()))) {
      const off = rest.length > 0;
      try {
        return await runSetupCommand(rest, setup);
      } finally {
        // As capture's own off does below.
        if (off && !captureOn(dataDir)) dropAll(dataDir);
      }
    }
    // One page for both uses: a sign-in of one use's own could be another person's than the other's.
    const once = (use: string) => ({ ...part, oneSignIn: signInOnce(setup, use, offered) });
    const recall = (recallWords: readonly string[]) =>
      runRecallCommand(recallWords, {
        dataDir,
        store: storeOf(dataDir, "recall"),
        ...once(`${CURSOR.command} recall`),
      });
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
        ...once(CURSOR.command),
        ...(options.onNotice === undefined ? {} : { onNotice: options.onNotice }),
      };
      // What recall holds here, or is still asking for, may be what the command forgets.
      return verb?.toLowerCase() === "forget-session"
        ? clearedAround(dataDir, (onForgot) =>
            runCommand(captureWords, { ...commandContext, onForgot }),
          )
        : runCommand(captureWords, commandContext);
    };
    if (targets !== undefined) {
      const said = await runOff(
        targets,
        {
          recall: { off: () => recall(["off"]), on: () => recallOn(dataDir) },
          capture: async () => {
            try {
              return await turnCaptureOff({
                ...part,
                dataDir,
                session,
                store: storeOf(dataDir, "capture"),
              });
            } finally {
              // Off deletes what waits here, and a reply held for its turn's end waits here too,
              // even when the sign-out failed.
              dropAll(dataDir);
            }
          },
        },
        dataDir,
      );
      return [said, ...(await toolsToo())].join("\n");
    }
    if (verb?.toLowerCase() === "recall") return await recall(rest);
    if (verb?.toLowerCase() === "help") return usage(offered);
    return await capture(typed);
  } catch (error) {
    const failed = failedText(dataDir, recallStanding(dataDir), error);
    if (targets === undefined) return failed;
    return [failed, ...(await toolsToo().catch(() => [TOOLS_MAY_BE_ON]))].join("\n");
  } finally {
    // What waits was typed under the last sign-in.
    if (signInMark(dataDir) !== markBefore) dropAll(dataDir);
  }
}
