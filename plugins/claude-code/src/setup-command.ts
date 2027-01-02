// Setup, `/metaphor:setup` in Claude Code: one sign-in for the memory tools, recall and capture
// (set-up.ts). With `off`, it turns everything off again.

import { sayUnconfirmed } from "./aside.ts";
import { holdsOff, notDeletedText, turnCaptureOff, UNCONFIRMED } from "./command.ts";
import { endKept, maybeLive, OffNotNotedError, TOOLS_LOCK } from "./grant-locks.ts";
import { agentSetup } from "./host.ts";
import { runRecallCommand } from "./recall-command.ts";
import { type SetUpContext, setUp } from "./set-up.ts";
import { noteSignedOut } from "./setup-line.ts";
import { signInMark } from "./signed-in-since.ts";
import { toolsOwner } from "./tools-owner.ts";

const offAgain = (): string => `${agentSetup().command} off`;

export type SetupContext = Omit<SetUpContext, "again">;

const recallOff = (context: SetupContext): Promise<string> =>
  runRecallCommand(["off"], {
    dataDir: context.dataDir,
    store: context.storeOf("recall"),
    offAgain: offAgain(),
    ...(context.fetch === undefined ? {} : { fetch: context.fetch }),
    ...(context.now === undefined ? {} : { now: context.now }),
    ...(context.sleep === undefined ? {} : { sleep: context.sleep }),
  });

const captureOff = (context: SetupContext): Promise<string> =>
  turnCaptureOff({
    dataDir: context.dataDir,
    session: context.session,
    store: context.storeOf("capture"),
    offAgain: offAgain(),
    ...(context.fetch === undefined ? {} : { fetch: context.fetch }),
    ...(context.now === undefined ? {} : { now: context.now }),
    ...(context.sleep === undefined ? {} : { sleep: context.sleep }),
  });

/** Signs the memory tools out, and says so. `claudes`: the agent's own sign-in may serve them. */
async function toolsOff(context: SetupContext, claudes: boolean): Promise<string[]> {
  const { dataDir } = context;
  const { endOld, oldMayServe } = agentSetup();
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
  if (notNoted !== undefined) throw new OffNotNotedError(notNoted.error, confirmed);
  if (left === "replaced") {
    return [
      `Metaphor was set up in another session meanwhile, and its memory tools are signed in. To sign them out, run ${offAgain()} again.`,
    ];
  }
  if (left === "another") {
    return [
      `Someone signed in here while this ran, so the memory tools are still on. Run ${offAgain()} again.`,
    ];
  }
  if (left === "unknown") {
    return [
      `The memory tools may still be signed in. ${notDeletedText(left, offAgain())}`,
      ...(claudes ? [oldMayServe] : []),
    ];
  }
  if (left !== undefined) {
    return [`The memory tools are still signed in. ${notDeletedText(left, offAgain())}`];
  }
  if (!confirmed) sayUnconfirmed(store);
  const unsure = confirmed ? [] : [UNCONFIRMED];
  // Setup can't end that one, only the person.
  if (claudes) return [oldMayServe, ...unsure];
  return ["The memory tools are signed out.", ...unsure, endOld];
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
  const failed = (error: unknown): string[] => (maybeLive(error) ? [UNCONFIRMED] : []);
  const lines = [recall, capture].flatMap((done, at) =>
    done.status === "fulfilled"
      ? [done.value]
      : [
          `${at === 0 ? "Recall" : "Capture"} may still be on. Run ${offAgain()} again.`,
          ...failed(done.reason),
        ],
  );
  if (tools.status === "rejected") {
    lines.push(
      `The memory tools may still be signed in. Run ${offAgain()} again.`,
      ...failed(tools.reason),
    );
  } else {
    lines.push(...tools.value);
  }
  return lines.join("\n");
}

/** What a request setup doesn't know is answered with. */
export function notKnown(): string {
  const { command } = agentSetup();
  return [
    "Nothing has changed.",
    "",
    `Usage: ${command} [off]`,
    "",
    `  ${command}       Sign in and choose what to turn on.`,
    `  ${command} off   Turn everything off and sign out.`,
  ].join("\n");
}

/** What setup prints for `words`. Words it doesn't know change nothing. */
export async function runSetupCommand(
  words: readonly string[],
  context: SetupContext,
): Promise<string> {
  const typed = words.filter((word) => word.length > 0);
  if (typed.length === 0) {
    const { command } = agentSetup();
    const again = { setUp: command, recall: command, capture: command };
    return setUp({ ...context, again });
  }
  // As the capture command reads it: an off is an off however it is put.
  if (holdsOff(typed)) return off(context);
  return notKnown();
}
