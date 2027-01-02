// One sign-in for the memory tools, recall and capture, then each turned on or off as the person
// left it on the page. Only their yes on that page turns anything on. A sign-in that fails, or that
// the server can't serve yet, turns nothing on.
//
// Setup runs this, and so do `capture allow` and `recall allow`: a sign-in of their own
// beside another could be another person's.

import { disconnectCapture } from "./account.ts";
import type { SignedIn } from "./agent-setup.ts";
import { sayUnconfirmed } from "./aside.ts";
import { refreshBrief } from "./brief.ts";
import { turnOff } from "./capture.ts";
import {
  captureHeldText,
  heldText,
  type OneSignIn,
  recallOffText,
  startNewChat,
  turnCaptureOn,
  unreadableText,
} from "./command.ts";
import {
  CaptureError,
  type Fetch,
  type GrantStore,
  PRODUCTION_ORIGIN,
  recallSignedIn,
  type SessionId,
  type SignInOptions,
  type Slot,
  signedIn,
} from "./core.ts";
import type { Off } from "./grant-locks.ts";
import { agentSetup, host } from "./host.ts";
import type { Notice } from "./notice.ts";
import { connectAll, type Grants, SignedOutError } from "./one-allow.ts";
import { readControls } from "./policy.ts";
import { recallOn, type StartRefresh, setRecall } from "./recall.ts";
import { ALLOW_BRIEF_MS, endRecall } from "./recall-command.ts";
import { withoutNothingChanged } from "./refused.ts";
import { sendBeforeReplaced } from "./sender.ts";
import { captureOn } from "./session-context.ts";
import { noteSetUp, noteSignedIn } from "./setup-line.ts";
import { joinChat, markedBy, mayUseSignIn, mayUseTools, toolsServeAll } from "./signed-in-since.ts";
import { waitingHere } from "./spool.ts";
import { toolsSignedIn } from "./token-store.ts";
import { markTold, toldLine } from "./told.ts";
import { ownTools, toolsOwner } from "./tools-owner.ts";

/** How long it waits for the browser: under the two minutes Claude Code gives a skill's command. */
export const SET_UP_TIMEOUT_MS = 100_000;

export interface SetUpContext {
  readonly dataDir: string;
  readonly session: SessionId | undefined;
  readonly storeOf: (slot: Slot) => GrantStore;
  /** False for `allow` where setup isn't offered: its page signs in recall and capture alone. */
  readonly tools?: false;
  /** The commands its answers name: the one to run again, and those that turn a use on. */
  readonly again: { readonly setUp: string; readonly recall: string; readonly capture: string };
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly origin?: string;
  readonly fetch?: Fetch;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly open?: SignInOptions["open"];
  readonly listen?: SignInOptions["listen"];
  readonly startRefresh?: StartRefresh;
  /** Takes the notice the answer holds, when a person may read it. */
  readonly onNotice?: (notice: Notice) => void;
}

/**
 * The one sign-in, as the controls for `use` go through it, such as `/metaphor:capture recall`.
 * `offered` says whether setup is offered here.
 */
export function signInOnce(
  context: Omit<SetUpContext, "again" | "tools">,
  use: string,
  offered: boolean,
): OneSignIn {
  const { dataDir, session, env = process.env } = context;
  const command = `${use} allow`;
  // Also where setup has run though it isn't offered now: it signed the memory tools in too.
  // A mark that can't be read doesn't say, so the memory tools' own note does: left out, their
  // sign-in would stay live with nothing here to use it.
  const page = markedBy(dataDir);
  const setup = offered || page === "setup" || (page === "unreadable" && toolsSignedIn(dataDir));
  return {
    setup,
    change: setup ? agentSetup().command : `${use} off, then ${command}`,
    // Asked as it is said: another setup may end while the command runs.
    get leftOut() {
      return session !== undefined && !mayUseSignIn(dataDir, session, env);
    },
    noChat: session === undefined,
    get recalls() {
      return recallOn(dataDir) && recallSignedIn(dataDir);
    },
    join: (under) => session !== undefined && joinChat(dataDir, session, under),
    signIn: () =>
      setUp({
        ...context,
        ...(setup ? {} : { tools: false }),
        again: {
          setUp: command,
          recall: `${host().command} recall allow`,
          capture: `${host().command} allow`,
        },
      }),
  };
}

const failedTexts = (command: string): Readonly<Record<string, string>> => ({
  "sign-in-timed-out": `The sign-in didn't finish in time. Run ${command} again.`,
  "sign-in-closed": `The sign-in didn't finish. Run ${command} again.`,
  "sign-in-busy": `Another session is using the sign-in. Run ${command} again in a minute.`,
  "sign-in-replaced":
    "Metaphor was set up in another session meanwhile, so nothing has changed here.",
  "consent-refused": "You said no in the browser, so nothing has changed.",
  "scope-not-served": "Metaphor can't set this up just now. Nothing has changed. Try again later.",
  "keychain-locked": `Your keychain is locked. Unlock it, then run ${command} again.`,
  "keychain-refused": "Your keychain didn't keep the sign-in, so nothing has changed.",
  "signed-out": `Your last sign-in was ended, but your keychain didn't keep the new one. You are signed out. Run ${command} again.`,
  "unsent-not-deleted": `Some messages typed before this sign-in couldn't be deleted, so nothing has changed. Run ${command} again.`,
  "recalled-not-deleted": `Some recalled lines from the last sign-in couldn't be deleted, so nothing has changed. Run ${command} again.`,
  "chats-not-writable": `Metaphor couldn't write to its folder on this computer, so nothing has changed. Run ${command} again.`,
  network: "Metaphor couldn't be reached. Nothing has changed. Try again later.",
  "metadata-unavailable": "Metaphor couldn't be reached. Nothing has changed. Try again later.",
});

const FAILED_OTHERWISE = "The sign-in failed, so nothing has changed.";

/** How the new sign-in stands in the window setup ran in, and in others. */
const signedInNow = ({ dataDir, env }: SetUpContext, tools: boolean): SignedIn => ({
  tools,
  here: tools && mayUseTools(dataDir, env ?? process.env),
  everywhere: toolsServeAll(dataDir),
});

/** What `allow` says of the chats open since before it, which its sign-in isn't for. */
export const OTHER_CHATS =
  "Any other chat that is open recalls and saves nothing. Type /clear there, or start a new chat.";

/** Said when turns typed under the last sign-in couldn't be sent before it ended, or weren't to be. */
export const UNSENT_DELETED = "Messages still waiting here were deleted. They won't be sent again.";

/** Said when nothing setup kept is still there as it ends. */
const endedElsewhere = (command: string): string =>
  `Metaphor was turned off or set up in another session meanwhile, so this sign-in has ended. Run ${command} to sign in again.`;

const SLOTS: readonly Slot[] = ["tools", "recall", "capture"];
const USE: Readonly<Record<Slot, string>> = {
  tools: "the memory tools",
  recall: "auto recall",
  capture: "auto capture",
};

/** Says which old sign-ins may still be live on the server, and who can end them. */
const unconfirmedText = (slots: readonly Slot[]): string[] =>
  slots.length === 0
    ? []
    : [
        `Metaphor couldn't confirm it ended the last sign-in for ${listed(slots.map((slot) => USE[slot]))}. It is deleted here. Whoever made it can end it with Disconnect, in the console's Agents & MCP page.`,
      ];

/** "a", "a and b" or "a, b and c". */
function listed(names: readonly string[]): string {
  if (names.length < 2) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/**
 * Signs the person in through one page, turns recall and capture on or off as they left it, and
 * says what is on. Every sign-in kept here before ends. A no, or a failure, turns nothing on.
 */
export async function setUp(context: SetUpContext): Promise<string> {
  const { dataDir, storeOf, again } = context;
  const now = context.now ?? Date.now;
  // Before signing in: a sign-in would be left with capture and recall that can't run.
  if (readControls(dataDir).exclusions === undefined) return unreadableText(dataDir);
  // Before the sign-in, which makes the tools the plugin's.
  const withTools = context.tools !== false;
  const claudes =
    withTools && toolsOwner(dataDir, context.env?.CLAUDE_PLUGIN_ROOT ?? "") === "claude";
  let fileNotice: string | undefined;
  let grants: Awaited<ReturnType<typeof connectAll>>;
  let allowed: Grants | undefined;
  // What the page left off and is off now, whatever becomes of the sign-in.
  const leftOff: string[] = [];
  // Those of them whose old sign-in the server didn't confirm it ended, or that is still kept here.
  const notEnded: Slot[] = [];
  const notDeleted: Slot[] = [];
  const note = (slot: Slot, { confirmed, left }: Pick<Off, "confirmed" | "left">): void => {
    // One that another setup has replaced since is that setup's to speak of. Where a locked keychain
    // can't say, the failure does.
    if (left === "replaced" || left === "unknown") return;
    if (left !== undefined) notDeleted.push(slot);
    else if (!confirmed) notEnded.push(slot);
  };
  const unconfirmed = (rest: readonly Slot[]): string[] => {
    const slots = SLOTS.filter((slot) => notEnded.includes(slot) || rest.includes(slot));
    for (const slot of slots) sayUnconfirmed(storeOf(slot));
    return unconfirmedText(slots);
  };
  let turningOff = false;
  let unsentDeleted = false;
  try {
    grants = await connectAll(dataDir, {
      storeOf,
      ...(withTools ? {} : { tools: false }),
      by: { session: context.session, env: context.env ?? process.env },
      // The tools are the plugin's from here, whatever stops this next: Claude Code's own sign-in may
      // be the last person's.
      onMarked: () => {
        if (withTools) ownTools(dataDir);
      },
      onUnsent: () => {
        unsentDeleted = true;
      },
      onKept: () => {
        if (allowed?.recall !== undefined) setRecall(dataDir, true);
        // Turned on by another setup since this page was answered.
        else if (recallOn(dataDir)) setRecall(dataDir, false);
        if (allowed?.capture !== undefined) turnCaptureOn(dataDir);
        else if (readControls(dataDir).on) turnOff(dataDir);
      },
      beforeKeep: async (answered) => {
        allowed = answered;
        if (allowed.recall === undefined && (recallOn(dataDir) || recallSignedIn(dataDir))) {
          turningOff = true;
          note("recall", await recallOff(context));
          leftOff.push("Auto recall");
        }
        if (allowed.capture === undefined && (captureOn(dataDir) || signedIn(dataDir))) {
          turningOff = true;
          if (waitingHere(dataDir)) unsentDeleted = true;
          note("capture", await captureOff(context));
          leftOff.push("Auto capture");
        } else if (allowed.capture !== undefined) {
          // They belong to the last sign-in, which ends next.
          unsentDeleted = await sendBeforeReplaced({
            dataDir,
            store: storeOf("capture"),
            ...(context.origin === undefined ? {} : { origin: context.origin }),
            ...(context.fetch === undefined ? {} : { fetch: context.fetch }),
            ...(context.now === undefined ? {} : { now: context.now }),
            ...(context.sleep === undefined ? {} : { sleep: context.sleep }),
          });
        }
      },
      timeoutMs: SET_UP_TIMEOUT_MS,
      warn: (message) => {
        fileNotice = message;
      },
      ...(context.origin === undefined ? {} : { origin: context.origin }),
      ...(context.fetch === undefined ? {} : { fetch: context.fetch }),
      ...(context.now === undefined ? {} : { now: context.now }),
      ...(context.sleep === undefined ? {} : { sleep: context.sleep }),
      ...(context.open === undefined ? {} : { open: context.open }),
      ...(context.listen === undefined ? {} : { listen: context.listen }),
    });
  } catch (error) {
    const failed =
      (error instanceof CaptureError ? failedTexts(again.setUp)[error.code] : undefined) ??
      FAILED_OTHERWISE;
    const lines = [turningOff || unsentDeleted ? withoutNothingChanged(failed) : failed];
    if (unsentDeleted) lines.push(UNSENT_DELETED);
    if (leftOff.length > 0) {
      const are = leftOff.length === 1 ? "is" : "are";
      lines.push(`${listed(leftOff)} ${are} off, as you chose on the page.`);
    }
    if (notDeleted.length > 0) {
      // Each use has an off of its own where setup isn't offered.
      const offs = withTools
        ? [`${agentSetup().command} off`]
        : notDeleted.map((slot) => `${host().command} ${slot === "recall" ? "recall off" : "off"}`);
      lines.push(
        `The last sign-in for ${listed(notDeleted.map((slot) => USE[slot]))} is still kept here. ${listed(offs)} ${offs.length === 1 ? "ends" : "end"} it.`,
      );
    }
    lines.push(...unconfirmed(error instanceof SignedOutError ? error.unconfirmed : []));
    return lines.join("\n");
  }
  if (withTools) noteSetUp(dataDir);
  else noteSignedIn(dataDir);
  // An off typed in another session, or another setup, can end any of them from here on.
  // One client holds them all, and at least one was allowed.
  const clientId = (grants.tools ?? grants.recall ?? grants.capture)?.clientId;
  const holds = async (slot: Slot): Promise<boolean> => {
    try {
      return (await storeOf(slot).read(now()))?.clientId === clientId;
    } catch {
      // The keychain has locked since: what was kept is still there.
      return true;
    }
  };
  if (grants.recall !== undefined && (await holds("recall"))) await fetchBrief(context);

  const toolsHeld = withTools && (await holds("tools"));
  const recallHeld = grants.recall !== undefined && (await holds("recall"));
  const captureHeld = grants.capture !== undefined && (await holds("capture"));
  // Last, and with no wait between them, so the answer says what is on now: an off typed during
  // the reads above has recorded itself by here.
  const tools = toolsHeld && !storeOf("tools").ended();
  const recall = recallHeld && recallOn(dataDir);
  const capture = captureHeld && readControls(dataDir).on;
  if (!tools && !recall && !capture) {
    return [endedElsewhere(again.setUp), ...unconfirmed(grants.unconfirmed)].join("\n");
  }
  const names = [
    ...(tools ? ["memory tools"] : []),
    ...(recall ? ["auto recall"] : []),
    ...(capture ? ["auto capture (Beta)"] : []),
  ];
  const start = withTools
    ? agentSetup().startUsing(signedInNow(context, tools))
    : { same: "", next: context.session === undefined ? startNewChat() : OTHER_CHATS };
  const lines = [`Metaphor is on: ${listed(names)}.${start.same}`];
  lines.push(
    start.next,
    ...unconfirmed(grants.unconfirmed),
    ...(claudes ? [agentSetup().endOld] : []),
  );
  if (withTools && !tools)
    lines.push(`The memory tools are signed out. Run ${again.setUp} to sign in again.`);
  if (unsentDeleted) lines.push(UNSENT_DELETED);
  if (!recall) lines.push(recallOffText(again.recall));
  if (!capture) {
    // Its switch starts off, so the same page answered the same way would leave it off again.
    lines.push(
      `Auto capture is off. To turn it on, run ${again.capture} and use its switch on the page.`,
    );
  }
  const held = capture
    ? captureHeldText({ dataDir, session: context.session, env: context.env ?? process.env }, now())
    : recall
      ? heldText(dataDir, context.session, now())
      : undefined;
  if (held !== undefined) lines.push(held);
  if (capture) {
    // The page says what capture sends; this says the rest, as `allow` does.
    const line = toldLine();
    context.onNotice?.({
      line,
      done(shown) {
        if (shown) markTold(dataDir);
      },
    });
    lines.push(line);
  }
  if (fileNotice !== undefined) lines.push(fileNotice);
  return lines.join("\n");
}

/** Fetches recall's brief, so the first session after setup starts with lines, not the second. */
async function fetchBrief(context: SetUpContext): Promise<void> {
  const { dataDir } = context;
  await refreshBrief({
    dataDir,
    env: context.env ?? process.env,
    now: (context.now ?? Date.now)(),
    store: context.storeOf("recall"),
    origin: context.origin ?? PRODUCTION_ORIGIN,
    maxMs: ALLOW_BRIEF_MS,
    ...(context.fetch === undefined ? {} : { fetch: context.fetch }),
    ...(context.startRefresh === undefined ? {} : { startRefresh: context.startRefresh }),
  });
}

const recallOff = (context: SetUpContext): Promise<Off> =>
  endRecall({ ...context, store: context.storeOf("recall") });

async function captureOff(context: SetUpContext): Promise<Pick<Off, "confirmed" | "left">> {
  const store = context.storeOf("capture");
  const { confirmed, left } = await disconnectCapture(context.dataDir, {
    store,
    ...(context.fetch === undefined ? {} : { fetch: context.fetch }),
    ...(context.now === undefined ? {} : { now: context.now }),
    ...(context.sleep === undefined ? {} : { sleep: context.sleep }),
  });
  return { confirmed, ...(left === undefined ? {} : { left }) };
}
