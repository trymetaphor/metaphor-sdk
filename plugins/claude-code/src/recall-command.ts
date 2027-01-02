// Recall's controls: `node <plugin>/dist/command.mjs recall [status | on | allow | off]`, run by
// the person in a terminal, as capture's are. Recall is off until the person allows it, and its
// sign-in is its own: it asks only for the `memory` scope, under its own name, kept in the core's
// recall slot, so turning capture off never signs recall out, and the reverse.

import { rmSync } from "node:fs";
import { join } from "node:path";
import { sayUnconfirmed } from "./aside.ts";
import { refreshBrief } from "./brief.ts";
import {
  alreadyOnAloneText,
  alreadyOnText,
  CAPTURE_ON,
  captureOffText,
  heldText,
  holdsOff,
  leftOutText,
  notDeletedText,
  notKnownText,
  type OneSignIn,
  pageText,
  setUpSinceText,
  signedInSinceText,
  UNCONFIRMED,
  unreadableText,
} from "./command.ts";
import {
  CaptureError,
  type Fetch,
  type GrantStore,
  GrantUnreadableError,
  host,
  PRODUCTION_ORIGIN,
  RECALL_REQUESTED_SCOPE,
  recallSignedIn,
  type SignInOptions,
  signIn,
} from "./core.ts";
import { endKept, keepOne, type Off, OffNotNotedError } from "./grant-locks.ts";
import { captureEnvOff, readControls, signedIn } from "./policy.ts";
import {
  RECALL_BUDGET,
  RECALL_CACHE_DIR,
  RECALL_DEADLINE_MS,
  RECALL_LOCK,
  recallOn,
  type StartRefresh,
  setRecall,
} from "./recall.ts";
import { clearRecallContent, grantIdOf, readBrief, useGrantId } from "./recall-cache.ts";
import { dropLate } from "./recall-late.ts";
import { afterRefused, endRefused, refusedText } from "./refused.ts";
import { signInMark } from "./signed-in-since.ts";

/** The name recall's sign-in registers for the host in use. */
export function recallClientName(): string {
  return `Metaphor recall for ${host().product}`;
}

/** How long `recall allow` waits for the browser. */
export const RECALL_ALLOW_TIMEOUT_MS = 100_000;

/** How long `recall allow` waits for the sign-in's first brief before it answers. */
export const ALLOW_BRIEF_MS = 5_000;

export interface RecallCommandContext {
  readonly dataDir: string;
  readonly store: GrantStore;
  readonly fetch?: Fetch;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly origin?: string;
  readonly open?: SignInOptions["open"];
  readonly listen?: SignInOptions["listen"];
  /** The command's environment, which a refresher it starts is given. process.env by default. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Starts the refresher when the brief's fetch finds the sign-in near its end or refused. */
  readonly startRefresh?: StartRefresh;
  /**
   * The prompt's own wait, when the host carries a late recall to the next prompt: 0 when the
   * prompt waits for none, and every recall goes to the next prompt.
   */
  readonly carriedAfterMs?: number;
  /** The one sign-in for everything (command.ts). */
  readonly oneSignIn?: OneSignIn;
  /** The command that runs this off again, where it isn't recall's own. */
  readonly offAgain?: string;
}

const command = (): string => `${host().command} recall`;

/** `ms` in seconds as the consent text says it: "1 second", "1.5 seconds". */
export function secondsOf(ms: number): string {
  const seconds = ms / 1000;
  return `${seconds} ${seconds === 1 ? "second" : "seconds"}`;
}

/** The usage lines recall adds to capture's. */
export function recallUsage(): string {
  return [
    `Usage: ${command()} [status | on | allow | off]`,
    "",
    "  recall status   Whether recall before each prompt is on.",
    "  recall on       What recall sends and adds, and how to allow it.",
    "  recall allow    Sign in for recall if needed, and turn it on.",
    "  recall off      Turn recall off and sign recall out on this machine.",
  ].join("\n");
}

/** Recall's own words for a failed sign-in, never capture's. */
const signInFailed = (): Record<string, string> => ({
  "sign-in-timed-out": `The sign-in didn't finish in time. Run ${command()} allow again.`,
  "sign-in-closed": `The sign-in didn't finish. Run ${command()} allow again.`,
  "consent-refused": "You said no in the browser, so recall stays off.",
  "memory-not-granted": "The sign-in didn't allow access to your memory, so recall stays off.",
  "bad-scope": "Recall couldn't ask for the access it needs, so it stays off.",
  "sign-in-busy": `Another session is using the sign-in. Run ${command()} allow again in a minute.`,
  "sign-in-replaced":
    "Metaphor was set up in another session meanwhile, so nothing has changed here.",
  "keychain-locked": `Your keychain is locked. Unlock it, then run ${command()} allow again.`,
  "keychain-refused": "Your keychain didn't keep the sign-in, so recall stays off.",
  network: "Metaphor couldn't be reached. Try again later.",
  "metadata-unavailable": "Metaphor couldn't be reached. Try again later.",
});

function originOf(context: RecallCommandContext): URL {
  return new URL(new URL(context.origin ?? PRODUCTION_ORIGIN).origin);
}

/** Whether recall is on, in one line. */
export const recallStanding = (dataDir: string): string =>
  `Recall before each prompt is ${recallOn(dataDir) ? "on" : "off"}.`;

function status(context: RecallCommandContext): string {
  const { dataDir } = context;
  const lines = [recallStanding(dataDir)];
  if (recallOn(dataDir) && recallSignedIn(dataDir)) lines.push(...leftOutText(context.oneSignIn));
  lines.push(
    recallSignedIn(dataDir)
      ? `Signed in to ${originOf(context).host} for recall.`
      : "This machine is not signed in for recall.",
  );
  const held = heldText(dataDir, undefined, (context.now ?? Date.now)());
  if (held !== undefined) lines.push(held);
  if (!recallOn(dataDir)) {
    lines.push("", `${command()} on shows what recall sends and adds, and how to allow it.`);
  }
  return lines.join("\n");
}

function notice(context: RecallCommandContext): string {
  if (readControls(context.dataDir).exclusions === undefined)
    return unreadableText(context.dataDir);
  if (recallOn(context.dataDir) && recallSignedIn(context.dataDir)) {
    const already = `Recall is on already. ${command()} off turns it off.`;
    const held = heldText(context.dataDir, undefined, (context.now ?? Date.now)());
    return [already, ...leftOutText(context.oneSignIn), ...(held === undefined ? [] : [held])].join(
      "\n",
    );
  }
  const after = context.carriedAfterMs;
  const late =
    after === undefined
      ? ` If Metaphor takes longer than ${secondsOf(RECALL_DEADLINE_MS)}, nothing is added and the prompt goes on.`
      : after > 0
        ? ` If Metaphor takes longer than ${secondsOf(after)}, the prompt goes on without it, and what it finds is added to your next prompt.`
        : "";
  const adds =
    after === 0
      ? `Recall adds what your Metaphor memory holds about a prompt to your next one, if it finds it in time, before ${host().assistant}'s agent reads it. Your prompt never waits for it.`
      : `Recall adds what your Metaphor memory holds about a prompt to it, before ${host().assistant}'s agent reads it.`;
  return [
    adds,
    "",
    "What is sent: each prompt you type, as a question to your own memory at " +
      `${originOf(context).host}. Keys, tokens and other secrets are masked first, and a prompt that is mostly a secret is not sent. Masking can't catch every password, so don't paste one.`,
    `What is added: at most about ${RECALL_BUDGET} tokens of lines from your memory and past chats, each line once a conversation, marked as your memory and never as instructions.${late}`,
    "Never sent: prompts from background agents, paused sessions, and folders capture skips, such as those that hold a .metaphor/no-capture file.",
    ...(context.oneSignIn !== undefined
      ? []
      : [
          "Recall signs in on its own, asking only for access to your memory. Capture's sign-in is separate.",
        ]),
    "",
    `To allow it, run ${command()} allow. Your browser opens to sign in.`,
    ...(context.oneSignIn === undefined ? [] : [pageText(context.dataDir, context.oneSignIn)]),
    `${command()} off turns it off and signs recall out.`,
  ].join("\n");
}

async function allow(context: RecallCommandContext): Promise<string> {
  const { dataDir, store } = context;
  const now = context.now ?? Date.now;
  const origin = originOf(context);
  // Before signing in: recall would send nothing with it.
  if (readControls(dataDir).exclusions === undefined) return unreadableText(dataDir);
  const once = context.oneSignIn;
  const mark = signInMark(dataDir);
  if (once !== undefined && mark === "unreadable") return once.signIn();
  let kept: Awaited<ReturnType<GrantStore["read"]>>;
  try {
    kept = await store.read(now());
  } catch (error) {
    if (error instanceof GrantUnreadableError) return signInFailed()["keychain-locked"] ?? "";
    throw error;
  }
  const lines: string[] = [];
  // With no mark, a sign-in of recall's own may be another person's than capture's.
  if (once !== undefined && mark === undefined) return once.signIn();
  // A sign-in still kept after an off, not noted, or made by a version that says not whose it is,
  // may be another person's: the page is opened.
  if (store.ended() || !store.notedFor()) kept = undefined;
  if (kept === undefined || kept.origin !== origin.origin) {
    if (once !== undefined) return once.signIn();
    if (signInMark(dataDir) !== undefined) return signInFailed()["sign-in-replaced"] ?? "";
    let grant: Awaited<ReturnType<typeof signIn>>;
    try {
      grant = await signIn({
        origin: origin.origin,
        scope: RECALL_REQUESTED_SCOPE,
        clientName: recallClientName(),
        timeoutMs: RECALL_ALLOW_TIMEOUT_MS,
        ...(context.fetch ? { fetch: context.fetch } : {}),
        ...(context.now ? { now: context.now } : {}),
        ...(context.open ? { open: context.open } : {}),
        ...(context.listen ? { listen: context.listen } : {}),
      });
    } catch (error) {
      if (error instanceof CaptureError) {
        return signInFailed()[error.code] ?? "The sign-in failed, so recall stays off.";
      }
      return "The sign-in failed, so recall stays off.";
    }
    try {
      await keepOne(dataDir, store, grant, RECALL_LOCK, {
        ...context,
        // Before the store names the new sign-in: lines cached for the last one, or still being
        // asked for under it, never reach this one, not even in a session that starts during the
        // write.
        before: () => {
          clearRecallContent(dataDir);
          dropLate(dataDir);
          // The cache serves this sign-in from now: a brief fetch still running under the last one
          // keeps nothing (brief.ts). A write that fails leaves it noted with nothing kept.
          useGrantId(dataDir, grantIdOf(grant));
        },
      });
    } catch (error) {
      const code = error instanceof CaptureError ? error.code : "keychain-refused";
      return signInFailed()[code] ?? "The sign-in failed, so recall stays off.";
    }
    lines.push("Signed in for recall.");
  } else {
    // Already signed in: noted, as only `recall allow` notes a sign-in, so its brief is kept.
    useGrantId(dataDir, grantIdOf(kept));
  }
  setRecall(dataDir, true);
  // The sign-in's brief, so the first session after it starts with lines, not the second. A
  // fetch that fails is noted for the session start to say, and the next session fetches again.
  if (readBrief(dataDir, now()) === undefined) {
    await refreshBrief({
      dataDir,
      env: context.env ?? process.env,
      now: now(),
      store,
      origin: origin.origin,
      maxMs: ALLOW_BRIEF_MS,
      ...(context.fetch === undefined ? {} : { fetch: context.fetch }),
      ...(context.startRefresh === undefined ? {} : { startRefresh: context.startRefresh }),
    });
  }
  // An off or another setup may have ended it while the brief was on its way.
  if (!recallOn(dataDir) || !recallSignedIn(dataDir)) {
    return `Recall was turned off, or Metaphor was set up, in another session meanwhile. ${recallStanding(dataDir)} Run ${command()} allow to turn it on.`;
  }
  const joined = mark !== undefined && once?.join(mark) === true;
  const captures = readControls(dataDir).on && signedIn(dataDir);
  const held = heldText(dataDir, undefined, now());
  lines.push(
    once !== undefined
      ? alreadyOnText(
          "Recall",
          `From your next prompt, what the account this computer is signed in to holds about it is added before ${host().assistant}'s agent reads it.`,
          once,
          held,
        )
      : held === undefined && lines.length === 0
        ? alreadyOnAloneText("Recall", command())
        : held === undefined
          ? `Recall is on. From your next prompt, what your memory holds about it is added before ${host().assistant}'s agent reads it.`
          : `Recall is on. ${held}`,
    ...(joined && captures && !captureEnvOff(context.env ?? process.env)
      ? [`${CAPTURE_ON} is on in this chat too.`]
      : []),
    ...(once !== undefined && !captures ? [captureOffText(`${host().command} allow`)] : []),
    `${command()} off turns it off.`,
  );
  return lines.join("\n");
}

async function off(context: RecallCommandContext): Promise<string> {
  const { confirmed, left } = await endRecall(context);
  const again = context.offAgain ?? `${command()} off`;
  if (left === "replaced") {
    const { dataDir } = context;
    return setUpSinceText(recallOn(dataDir), recallStanding(dataDir), again);
  }
  if (left === "another") {
    const { dataDir } = context;
    return signedInSinceText("recall", recallOn(dataDir), recallStanding(dataDir), again);
  }
  if (left !== undefined) return `Recall is off. ${notDeletedText(left, again)}`;
  const lines = ["Recall is off, and this machine is signed out of recall."];
  if (!confirmed) {
    sayUnconfirmed(context.store);
    lines.push(UNCONFIRMED);
  }
  return lines.join("\n");
}

/** Turns recall off, and ends its sign-in. */
export async function endRecall(
  context: Pick<RecallCommandContext, "dataDir" | "store" | "fetch" | "now" | "sleep">,
): Promise<Off> {
  const { dataDir, store } = context;
  // Off first, so no prompt recalls while the sign-in is ended. A file that can't be written still
  // leaves the sign-in revoked and deleted, and the cache gone; the error is thrown after, so the
  // person is told recall may still read as on.
  let notOff: { error: unknown } | undefined;
  try {
    setRecall(dataDir, false);
  } catch (error) {
    notOff = { error };
    // What setRecall deletes with the off. A cache that can't go either is cleared of what it
    // holds; the off already fails, and says so.
    try {
      rmSync(join(dataDir, RECALL_CACHE_DIR), { recursive: true, force: true });
    } catch {
      try {
        clearRecallContent(dataDir);
      } catch {
        // Nothing here can be changed: the sign-in is still ended, and the failure said after.
      }
    }
  }
  // After the off, as disconnectCapture reads it.
  const mark = signInMark(dataDir);
  // Every grant kept, the file's too: a keychain that appeared since the sign-in makes the store
  // read only the keychain, and a grant left in the file would stay live on the server.
  const off = await endKept(dataDir, store, RECALL_LOCK, mark, {
    ...context,
    last: () => {
      // A setup that was ending as this began may have turned it on again, for a sign-in now gone.
      if (notOff === undefined && recallOn(dataDir)) setRecall(dataDir, false);
    },
  });
  if (notOff !== undefined) throw new OffNotNotedError(notOff.error, off.confirmed);
  return off;
}

/** What `recall …` prints for `words`, the words after `recall`. */
export async function runRecallCommand(
  words: readonly string[],
  context: RecallCommandContext,
): Promise<string> {
  const [verb = "status", ...rest] = words;
  if (holdsOff(words)) return off(context);
  const ended = await endRefused(
    context.dataDir,
    context.store,
    RECALL_LOCK,
    () => {
      setRecall(context.dataDir, false);
    },
    context,
  );
  const allowing = `${command()} allow`;
  const refused = ended === undefined ? undefined : refusedText(ended, allowing);
  const why = refused === undefined ? "" : `\n${refused}`;
  switch (rest.length > 0 ? undefined : verb.toLowerCase()) {
    case "status":
      return `${status(context)}${why}`;
    case "on":
      return `${notice(context)}${why}`;
    case "allow": {
      const text = await allow(context);
      if (ended === undefined) return text;
      const { dataDir } = context;
      return afterRefused(text, ended, {
        signedIn: recallOn(dataDir) && recallSignedIn(dataDir),
        stands: recallStanding(dataDir),
        allow: allowing,
      });
    }
  }
  return notKnownText(recallStanding(context.dataDir), recallUsage(), refused);
}
