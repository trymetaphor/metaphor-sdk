// `/metaphor:setup`: one sign-in for the memory tools, recall and capture (set-up.ts).
// `/metaphor:setup off` turns everything off again.

import { holdsOff, notDeletedText, turnCaptureOff, UNCONFIRMED } from "./command.ts";
import { endKept, TOOLS_LOCK } from "./grant-locks.ts";
import { runRecallCommand } from "./recall-command.ts";
import { LOGOUT_COMMAND, OLD_TOOLS_SIGN_IN, type SetUpContext, setUp } from "./set-up.ts";
import { noteSignedOut } from "./setup-line.ts";
import { signInMark } from "./signed-in-since.ts";
import { toolsOwner } from "./tools-owner.ts";

export const SETUP_COMMAND = "/metaphor:setup";

const OFF_AGAIN = `${SETUP_COMMAND} off`;

export type SetupContext = Omit<SetUpContext, "again">;

const recallOff = (context: SetupContext): Promise<string> =>
  runRecallCommand(["off"], {
    dataDir: context.dataDir,
    store: context.storeOf("recall"),
    offAgain: OFF_AGAIN,
    ...(context.fetch === undefined ? {} : { fetch: context.fetch }),
    ...(context.now === undefined ? {} : { now: context.now }),
    ...(context.sleep === undefined ? {} : { sleep: context.sleep }),
  });

const captureOff = (context: SetupContext): Promise<string> =>
  turnCaptureOff({
    dataDir: context.dataDir,
    session: context.session,
    store: context.storeOf("capture"),
    offAgain: OFF_AGAIN,
    ...(context.fetch === undefined ? {} : { fetch: context.fetch }),
    ...(context.now === undefined ? {} : { now: context.now }),
    ...(context.sleep === undefined ? {} : { sleep: context.sleep }),
  });

/** Said by `off` where the memory tools may use a sign-in Claude Code made from `/mcp`. */
export const CLAUDES_SIGN_IN = `The memory tools may still be signed in through /mcp. To sign them out, run ${LOGOUT_COMMAND} in a terminal.`;

/** Signs the memory tools out, and says so. `claudes`: Claude Code's own sign-in may serve them. */
async function toolsOff(context: SetupContext, claudes: boolean): Promise<string[]> {
  const { dataDir } = context;
  // The person's own off is no news to them, so no session says they are signed out.
  let notNoted: { error: unknown } | undefined;
  try {
    noteSignedOut(dataDir);
  } catch (error) {
    notNoted = { error };
  }
  const mark = signInMark(dataDir);
  const store = context.storeOf("tools");
  const { confirmed, left } = await endKept(dataDir, store, TOOLS_LOCK, mark, context);
  // Said once the sign-in is ended: nothing that can't be written stops an off.
  if (notNoted !== undefined) throw notNoted.error;
  if (left === "replaced") {
    return [
      `Metaphor was set up in another session meanwhile, and its memory tools are signed in. To sign them out, run ${OFF_AGAIN} again.`,
    ];
  }
  if (left === "another") {
    return [
      `Someone signed in here while this ran, so the memory tools are still on. Run ${OFF_AGAIN} again.`,
    ];
  }
  if (left === "unknown") {
    return [
      `The memory tools may still be signed in. ${notDeletedText(left, OFF_AGAIN)}`,
      ...(claudes ? [CLAUDES_SIGN_IN] : []),
    ];
  }
  if (left !== undefined) {
    return [`The memory tools are still signed in. ${notDeletedText(left, OFF_AGAIN)}`];
  }
  // Setup can't end that one, only the person.
  if (claudes) return [CLAUDES_SIGN_IN];
  return [
    "The memory tools are signed out.",
    ...(confirmed ? [] : [UNCONFIRMED]),
    OLD_TOOLS_SIGN_IN,
  ];
}

/** Turns everything off, each whatever became of the others, and says what is left to do by hand. */
async function off(context: SetupContext): Promise<string> {
  // Before the offs, whose files would look like a use from before setup.
  const claudes = toolsOwner(context.dataDir, context.env?.CLAUDE_PLUGIN_ROOT ?? "") === "claude";
  const [recall, capture, tools] = await Promise.allSettled([
    recallOff(context),
    captureOff(context),
    toolsOff(context, claudes),
  ]);
  const lines = [recall, capture].map((done, at) =>
    done.status === "fulfilled"
      ? done.value
      : `${at === 0 ? "Recall" : "Capture"} may still be on. Run ${OFF_AGAIN} again.`,
  );
  if (tools.status === "rejected") {
    lines.push(`The memory tools may still be signed in. Run ${OFF_AGAIN} again.`);
  } else {
    lines.push(...tools.value);
  }
  return lines.join("\n");
}

/** What a request setup doesn't know is answered with. */
export const notKnown = (): string =>
  [
    "Nothing has changed.",
    "",
    `Usage: ${SETUP_COMMAND} [off]`,
    "",
    `  ${SETUP_COMMAND}       Sign in and choose what to turn on.`,
    `  ${SETUP_COMMAND} off   Turn everything off and sign out.`,
  ].join("\n");

/** What `/metaphor:setup` prints for `words`. Words it doesn't know change nothing. */
export async function runSetupCommand(
  words: readonly string[],
  context: SetupContext,
): Promise<string> {
  const typed = words.filter((word) => word.length > 0);
  if (typed.length === 0) {
    const again = { setUp: SETUP_COMMAND, recall: SETUP_COMMAND, capture: SETUP_COMMAND };
    return setUp({ ...context, again });
  }
  // As the capture command reads it: an off is an off however it is put.
  if (holdsOff(typed)) return off(context);
  return notKnown();
}
