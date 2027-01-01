// What `/metaphor:capture` does with its words: capture's controls, or recall's after `recall`.
// command-main.ts is the program around it; this part is kept apart so tests can run it.

import { mayBeRead } from "./attended.ts";
import {
  argsOf,
  failedText,
  noDataText,
  offTargets,
  runCommand,
  runOff,
  standing,
  tooLong,
  tooLongText,
  turnCaptureOff,
  unreadText,
} from "./command.ts";
import { type Fetch, GrantStore, host, type SessionId, type Slot } from "./core.ts";
import type { Notice } from "./notice.ts";
import { PROMPT_DEADLINE_MS } from "./prompt-wait.ts";
import { recallOn } from "./recall.ts";
import { recallStanding, runRecallCommand } from "./recall-command.ts";
import { clearedAround, forgotten } from "./recall-late.ts";
import { type SetUpContext, setUp } from "./set-up.ts";
import { setupOffered } from "./setup-line.ts";
import { joinChat, markedBy, mayUseSignIn } from "./signed-in-since.ts";
import { recallSignedIn, toolsSignedIn } from "./token-store.ts";
import { takeTyped } from "./typed.ts";

export interface ControlsContext {
  readonly dataDir: string;
  readonly session: SessionId | undefined;
  /** Capture's sign-in. */
  readonly store: GrantStore;
  /** Recall's sign-in. */
  readonly recallStore: GrantStore;
  /** Takes the notice the answer holds. Unset when no one may read the answer (command.ts). */
  readonly onNotice?: (notice: Notice) => void;
  /** The clock; Date.now unless given. */
  readonly now?: () => number;
  readonly fetch?: Fetch;
  /** Where each of the three sign-ins is kept, for the one sign-in (set-up.ts). */
  readonly storeOf?: (slot: Slot) => GrantStore;
  /** The command's environment, which names the Claude Code it ran in. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly origin?: string;
  readonly open?: SetUpContext["open"];
  /** Overrides whether setup is offered here. Where it isn't, `allow` leaves the memory tools out. */
  readonly setupOffered?: boolean;
}

/** Runs the controls `words` name and says what they did. May throw; the caller answers it. */
export async function runControls(
  words: readonly string[],
  context: ControlsContext,
): Promise<string> {
  const { dataDir } = context;
  const typed = words.filter((word) => word.length > 0);
  if (tooLong(typed)) return tooLongText(`${standing(dataDir)} ${recallStanding(dataDir)}`);
  const [verb = "", ...rest] = typed;
  const named = verb.toLowerCase();
  const { storeOf, origin, open } = context;
  const once = (use: string) => {
    if (storeOf === undefined) return {};
    const command = `${use} allow`;
    // Also where setup has run though it isn't offered now: it signed the memory tools in too.
    // A mark that can't be read doesn't say, so the memory tools' own note does: left out, their
    // sign-in would stay live with nothing here to use it.
    const page = markedBy(dataDir);
    const setup =
      (context.setupOffered ?? setupOffered()) ||
      page === "setup" ||
      (page === "unreadable" && toolsSignedIn(dataDir));
    return {
      oneSignIn: {
        setup,
        change: setup ? "/metaphor:setup" : `${use} off, then ${command}`,
        // Asked as it is said: another setup may end while the command runs.
        get leftOut() {
          return (
            context.session !== undefined &&
            !mayUseSignIn(dataDir, context.session, context.env ?? process.env)
          );
        },
        get recalls() {
          return recallOn(dataDir) && recallSignedIn(dataDir);
        },
        join: (under: string) =>
          context.session !== undefined && joinChat(dataDir, context.session, under),
        signIn: () =>
          setUp({
            dataDir,
            session: context.session,
            storeOf,
            ...(setup ? {} : { tools: false }),
            again: {
              setUp: command,
              recall: `${host().command} recall allow`,
              capture: `${host().command} allow`,
            },
            ...(context.env === undefined ? {} : { env: context.env }),
            ...(origin === undefined ? {} : { origin }),
            ...(open === undefined ? {} : { open }),
            ...(context.onNotice === undefined ? {} : { onNotice: context.onNotice }),
            ...(context.now === undefined ? {} : { now: context.now }),
            ...(context.fetch === undefined ? {} : { fetch: context.fetch }),
          }),
      },
    };
  };
  const recall = (recallWords: readonly string[]) =>
    runRecallCommand(recallWords, {
      dataDir,
      store: context.recallStore,
      ...once(`${host().command} recall`),
      ...(origin === undefined ? {} : { origin }),
      ...(open === undefined ? {} : { open }),
      carriedAfterMs: PROMPT_DEADLINE_MS,
      ...(context.env === undefined ? {} : { env: context.env }),
      ...(context.now === undefined ? {} : { now: context.now }),
      ...(context.fetch === undefined ? {} : { fetch: context.fetch }),
    });
  const capture = (captureWords: readonly string[]) => {
    // No cached memory line is kept after a sign-out. First, so one that fails part way still
    // leaves nothing cached that it meant to remove.
    if (captureWords[0] === "off") forgotten(dataDir);
    const commandContext = {
      dataDir,
      session: context.session,
      store: context.store,
      env: context.env ?? process.env,
      ...once(host().command),
      ...(origin === undefined ? {} : { origin }),
      ...(open === undefined ? {} : { open }),
      ...(context.onNotice === undefined ? {} : { onNotice: context.onNotice }),
      ...(context.now === undefined ? {} : { now: context.now }),
      ...(context.fetch === undefined ? {} : { fetch: context.fetch }),
    };
    if (captureWords[0] === "off") return turnCaptureOff(commandContext);
    return named === "forget-session"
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
        capture: () => capture(["off"]),
        recall: { off: () => recall(["off"]), on: () => recallOn(dataDir) },
      },
      dataDir,
    );
  }
  if (named === "recall") return await recall(rest);
  return await capture(typed);
}

const keychainStore = (dataDir: string, slot: Slot): GrantStore =>
  new GrantStore(dataDir, { slot });

/**
 * What `/metaphor:capture` prints for `argv`, the arguments of SKILL.md's command line. With
 * `--typed`, the person's words are the ones the hook kept for this session (typed.ts); a person
 * in a terminal gives them after `--`. An unexpected error prints a fixed line, never its
 * message, which could hold a path.
 */
export async function commandOutput(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  /** Builds the store for `dataDir`'s capture or recall sign-in. The keychain's by default. */
  storeOf: (dataDir: string, slot: Slot) => GrantStore = keychainStore,
  now: () => number = Date.now,
  /** Takes the notice the answer holds, when a person may read it. */
  onNotice?: (notice: Notice) => void,
): Promise<string> {
  const { dataDir, session, typed, words } = argsOf(argv, env);
  if (dataDir === undefined) return noDataText();
  try {
    let request = words;
    if (typed) {
      const kept =
        session === undefined ? { kind: "missing" as const } : takeTyped(dataDir, session, now());
      const stands = `${standing(dataDir)} ${recallStanding(dataDir)}`;
      if (kept.kind === "missing") return unreadText(stands);
      if (kept.kind === "too-long") return tooLongText(stands);
      request = kept.words;
    }
    return await runControls(request, {
      dataDir,
      session,
      store: storeOf(dataDir, "capture"),
      recallStore: storeOf(dataDir, "recall"),
      storeOf: (slot) => storeOf(dataDir, slot),
      env,
      ...(onNotice === undefined || !mayBeRead(env) ? {} : { onNotice }),
      now,
    });
  } catch {
    return failedText(dataDir, recallStanding(dataDir));
  }
}
