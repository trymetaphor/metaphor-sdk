// `/metaphor:capture`, the person's controls for automatic capture (docs/auto-capture-design.md,
// section 4). skills/capture/SKILL.md runs the built program, `dist/command-main.mjs`, before the
// model sees anything, and shows what it prints. Only the person can run it: the skill sets
// `disable-model-invocation`, so Claude can't turn capture on.
//
// - `status`, or nothing: whether capture is on, who is signed in and what waits to be sent.
// - `on`: what capture sends and where, and how to allow it. It changes nothing.
// - `allow`: signs in through the browser, if no one is, and turns capture on.
// - `off`: turns capture off, revokes and deletes the sign-in, and deletes the spool and the
//   session ledger.
// - `forget-session [id or code]`: forgets this session's captured turns, or the named session's. In
//   a terminal, which is in no session, it lists the sessions with turns to forget, each with a code.
//
// It reads only these fixed words, so nothing the person types reaches a path or a request. The
// person's words never pass through a shell: Claude Code hands them to a hook (typed.ts), and the
// skill's command line holds none. It prints plain text. Words it doesn't know, and a failure,
// exit 1: Claude Code 2.1.351 then shows the person the text itself, under a line that says it
// failed.

import { existsSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { connectCapture, disconnectCapture } from "./account.ts";
import { sayUnconfirmed } from "./aside.ts";
import { dataDirOf, setCapture, turnOff } from "./capture.ts";
import { type ForgetResult, forgetSession } from "./forget.ts";
import { type Left, maybeLive, OffNotNotedError } from "./grant-locks.ts";
import { host } from "./host.ts";
import { CaptureError, type Fetch } from "./http.ts";
import {
  countKeys,
  dropAsked,
  type HeldTurn,
  isSessionCode,
  type KeptSession,
  markForgotten,
  sameSession,
  sessionsToForget,
} from "./ledger.ts";
import type { listenLoopback, Opener } from "./loopback.ts";
import { claimDropped, claimNotice, droppedLine, type Notice } from "./notice.ts";
import { originOf, PRODUCTION_ORIGIN } from "./oauth.ts";
import { type SessionId, sessionIdOf } from "./payload.ts";
import {
  CAPTURE_ENV,
  CONFIG_FILE,
  captureEnvOff,
  OFF_FILE,
  readControls,
  signedIn,
} from "./policy.ts";
import { afterRefused, type Ended, endRefused, refusedText } from "./refused.ts";
import { heldKeys } from "./send.ts";
import { LOCK_FILE, readGrant, readState, SERVER_OFF_FILE } from "./sender.ts";
import { markedBy, signInMark } from "./signed-in-since.ts";
import { deleteSpool, forgetDropped, MAX_SPOOL_AGE_MS, SPOOL_DIR, spooled } from "./spool.ts";
import { type GrantStore, GrantUnreadableError } from "./token-store.ts";
import { markTold, readTold, toldLine } from "./told.ts";
import { MAX_TYPED_CHARS } from "./typed.ts";

/**
 * How long `allow` waits for the browser. The skill's command has two minutes in all, and one
 * that runs out aborts the skill with nothing said.
 */
export const ALLOW_TIMEOUT_MS = 100_000;

/** One sign-in for everything a page gives (set-up.ts). */
export interface OneSignIn {
  /** Signs in, and says what is on. */
  readonly signIn: () => Promise<string>;
  /** Whether it is setup's page, memory tools included, and not `allow`'s, for recall and capture. */
  readonly setup: boolean;
  /** What to run to sign in to another account. */
  readonly change: string;
  /** Whether the session the command runs in began before the sign-in kept now, and so is left out. */
  readonly leftOut: boolean;
  /** Whether nobody can say which chat asks, as in a terminal: an older one stays quiet. */
  readonly noChat: boolean;
  /**
   * Lets a chat with no sign-in noted use the one marked `under`, as the person runs `allow` in it.
   * Returns whether it did.
   */
  readonly join: (under: string) => boolean;
  /** Whether recall is on and signed in now. */
  readonly recalls: boolean;
}

export interface CommandContext {
  readonly dataDir: string;
  /** The session the command was run in. */
  readonly session: SessionId | undefined;
  readonly store: GrantStore;
  readonly fetch?: Fetch;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly origin?: string;
  /** The person's home folder, which their lists are read against. */
  readonly home?: string;
  readonly open?: Opener;
  readonly listen?: typeof listenLoopback;
  /**
   * Takes the notice the answer holds, to say later whether it went out (print.ts). Unset when no
   * one may read the answer, as in `claude -p`: the person isn't told by it.
   */
  readonly onNotice?: (notice: Notice) => void;
  /** The one sign-in `allow` goes through (set-up.ts). Unset on a host with no setup. */
  readonly oneSignIn?: OneSignIn;
  /** The command that runs this off again, where it isn't capture's own. */
  readonly offAgain?: string;
  /** Called as forget-session goes, each time the server has forgotten a batch. */
  readonly onForgot?: () => void;
  /** What the host itself still holds, as Cursor's plugin holds a reply until its turn ends. */
  readonly held?: {
    readonly list: () => readonly HeldTurn[];
    /** Deletes the turns of the session `is` answers true for, and returns how many there were. */
    readonly drop: (is: (session: SessionId) => boolean) => number;
  };
  /** The command's environment, which METAPHOR_CAPTURE is read from. */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/** The usage line for a host's command. */
export function usageOf(command: string): string {
  return [
    `Usage: ${command} [status | on | allow | off | forget-session]`,
    "",
    "  status          Whether capture is on, and what waits to be sent.",
    "  on              What capture sends, and how to allow it.",
    "  allow           Sign in if needed, and turn capture on.",
    "  off             Turn capture off, sign this machine out and delete what waits here.",
    "  forget-session  Forget what this session captured. In a terminal, lists the sessions to pick from.",
  ].join("\n");
}

/** Claude Code's usage, as the plugin's own command prints it. */
export const USAGE = usageOf("/metaphor:capture");

const WHERE: Record<GrantStore["kind"], string> = {
  keychain: "in the macOS keychain",
  "secret-service": "in your system keychain",
  file: "in a file only you can read, as this machine has no keychain",
};

const serverOffText = (): string =>
  `Metaphor turned capture off: you turned it off in the console, or your business's owner turned it off for everyone. Turn it on in the console's Agents & MCP page, then run ${host().command} allow.`;

const turns = (n: number) => `${n} ${n === 1 ? "turn" : "turns"}`;

/** Says the controls file can't be read, where it is and how to reset it; never what it holds. */
export const unreadableText = (dataDir: string): string =>
  `Metaphor can't read ${join(dataDir, CONFIG_FILE)}, so capture stays off and recall sends nothing. Fix the file, or delete it to reset: that also removes your pause and lists. Then try again.`;

/**
 * What the person's controls hold back now, as a command says it, or undefined when nothing
 * does. With no session, as in a terminal, a session's pause is said of that session.
 */
export function heldText(
  dataDir: string,
  session: SessionId | undefined,
  now: number,
): string | undefined {
  const { exclusions } = readControls(dataDir);
  if (exclusions === undefined) return unreadableText(dataDir);
  const { pausedUntil, pausedSession } = exclusions;
  if (pausedUntil !== undefined && now < pausedUntil) {
    return `Paused until ${new Date(pausedUntil).toISOString()}: nothing is captured or recalled until then.`;
  }
  if (pausedSession !== undefined && (session === undefined || session === pausedSession)) {
    return `${session === undefined ? "One session" : "This session"} is paused: nothing from it is captured or recalled.`;
  }
  return undefined;
}

/**
 * What keeps the person's turns out of capture though it is on: their pause, and METAPHOR_CAPTURE.
 * A command run inside a session has the session's environment. One run in a terminal has the
 * terminal's, which only an agent started from there shares, and says so.
 */
export function captureHeldText(
  context: Pick<CommandContext, "dataDir" | "session" | "env">,
  now: number,
): string | undefined {
  const lines = [heldText(context.dataDir, context.session, now)];
  if (captureEnvOff(context.env ?? {})) {
    lines.push(
      context.session === undefined
        ? `${CAPTURE_ENV}=off is set here: ${host().product} captures nothing when it is started with that.`
        : `${CAPTURE_ENV}=off is set, so nothing from this session is captured.`,
    );
  }
  const said = lines.filter((line) => line !== undefined);
  return said.length === 0 ? undefined : said.join(" ");
}

function serverOff(dataDir: string): boolean {
  return existsSync(join(dataDir, SERVER_OFF_FILE));
}

/** Said by an off whose sign-in may still be kept here, and what to do about it. */
export function notDeletedText(left: Exclude<Left, "replaced" | "another">, again: string): string {
  switch (left) {
    case "locked":
      return `Your keychain is locked, so the sign-in couldn't be deleted. Unlock it, then run ${again} again.`;
    case "busy":
      return `Another session is using the sign-in, so it couldn't be deleted. Run ${again} again in a minute.`;
    case "unknown":
      return `Your keychain couldn't be opened, so Metaphor can't tell whether a sign-in is still kept in it. If it is locked, unlock it, then run ${again} again.`;
  }
}

/** Said by an off that can't tell whether the server ended the sign-in. */
export const UNCONFIRMED =
  "Metaphor couldn't confirm the sign-in ended. End it in the console, under Agents & MCP.";

/**
 * Said by an off once setup has signed in since it began, which it leaves alone. `on` is whether that
 * setup left the use on, and `stands` says so.
 */
export const setUpSinceText = (on: boolean, stands: string, again: string): string =>
  `Metaphor was set up in another session meanwhile. ${stands}${on ? ` To turn it off, run ${again} again.` : ""}`;

/** Said by an off once `allow` has signed in since it began, which it leaves alone. */
export const signedInSinceText = (
  use: "capture" | "recall",
  on: boolean,
  stands: string,
  again: string,
): string =>
  on
    ? `Someone signed in here while this ran, so ${use} is still on. Run ${again} again.`
    : `Someone signed in here while this ran. ${stands}`;

/** Why a chat is quiet, where each is tied to one sign-in. A fork of one begun since may be quiet too. */
export const LEFT_OUT_CHAT = "This chat isn't linked to your sign-in. Start a new chat.";

/** Said where a command can't tell which chat it runs in, as in a terminal. */
export const startNewChat = (): string => `${host().newChat} to use it.`;

/** Said when a use is on, but not in the window the command runs in. */
export const leftOutText = (once: OneSignIn | undefined): string[] =>
  once?.leftOut === true
    ? [
        once.setup
          ? "Not in this window, which was open before the last sign-in. Restart it to use the account this computer is signed in to."
          : LEFT_OUT_CHAT,
      ]
    : [];

/** The line someone with capture on hasn't been told yet. */
function untold(context: CommandContext): string[] {
  if (context.onNotice === undefined || !signedIn(context.dataDir)) return [];
  if (!readControls(context.dataDir).on) return [];
  const notice = claimNotice(context.dataDir);
  if (notice === undefined) return [];
  context.onNotice(notice);
  return [notice.line];
}

/** What was deleted here unsent. Cleared once said to a person; said again to anyone else. */
function droppedLines(context: CommandContext): string[] {
  const notice = context.onNotice === undefined ? undefined : claimDropped(context.dataDir);
  if (notice !== undefined) context.onNotice?.(notice);
  const line = notice?.line ?? droppedLine(context.dataDir);
  return line === undefined ? [] : [line];
}

function status(context: CommandContext, origin: URL): string {
  const { dataDir } = context;
  const { on } = readControls(dataDir);
  const lines = [standing(dataDir)];
  // Recall alone can be the use that is quiet here, and this is where a person asks.
  const recalls = context.oneSignIn?.setup === false && context.oneSignIn.recalls;
  if ((on && signedIn(dataDir)) || recalls) lines.push(...leftOutText(context.oneSignIn));
  const held = captureHeldText(context, (context.now ?? Date.now)());
  if (held !== undefined) lines.push(held);
  lines.push(
    signedIn(dataDir)
      ? `Signed in to ${origin.host}, kept ${WHERE[context.store.kind]}.`
      : "This machine is not signed in to capture.",
  );
  // Only reads: spooled() would make the spool folder.
  const spool = existsSync(join(dataDir, SPOOL_DIR)) ? spooled(dataDir) : [];
  const now = (context.now ?? Date.now)();
  const { exclusions } = readControls(dataDir);
  const kept = heldKeys(spool, exclusions, context.home ?? homedir(), now).size;
  if (spool.length > kept) lines.push(`${turns(spool.length - kept)} waiting to be sent.`);
  if (kept > 0) {
    lines.push(
      `${turns(kept)} held back by your pause or lists: not sent while those keep ${kept === 1 ? "it" : "them"} out, and deleted after ${MAX_SPOOL_AGE_MS / 86_400_000} days.`,
    );
  }
  lines.push(...droppedLines(context), ...untold(context));
  const failures = readState(dataDir).failures;
  if (failures > 0) lines.push(`The last ${failures} tries to send failed. Capture tries again.`);
  if (serverOff(dataDir)) lines.push(serverOffText());
  if (context.session !== undefined) {
    const left = countKeys(dataDir, context.session);
    if (left > 0) {
      lines.push(
        `This session captured ${turns(left)}. ${host().command} forget-session forgets them.`,
      );
    }
  }
  if (!on && !serverOff(dataDir)) {
    lines.push("", `${host().command} on shows what capture sends, and how to allow it.`);
  }
  return lines.join("\n");
}

/** What `on` says of the page a machine that was set up signs in through. */
export const SAME_PAGE =
  "This computer was set up with one sign-in, so its page asks about everything again: the memory tools, auto recall and auto capture. You choose recall and capture on the page. The sign-in kept here now ends when you allow it.";
/** The same where setup hasn't run yet. */
export const FIRST_PAGE =
  "One page signs you in for everything: the memory tools, auto recall and auto capture. You choose recall and capture on the page. Any sign-in kept here now ends when you allow it.";

/** The same where setup isn't offered: what `allow` signs in. */
export const ALLOW_PAGE =
  "One page turns on auto recall and auto capture. You choose each one. Your sign-in for the memory tools stays as it is. Any older sign-in kept here for recall or capture ends when you allow it.";

export const pageText = (dataDir: string, once: OneSignIn): string =>
  !once.setup ? ALLOW_PAGE : markedBy(dataDir) === "none" ? FIRST_PAGE : SAME_PAGE;

/** What `allow` says of `use`, already signed in, where each use signs in on its own. */
export const alreadyOnAloneText = (use: string, command: string): string =>
  `${use} is on, for the account already signed in here. To change it, run ${command} off, then ${command} allow.`;

/**
 * What `allow` says of `use`, already signed in, where any account may be the one kept: whoever
 * runs it may not be the person who signed in. `goes` says what happens from their next message.
 */
export function alreadyOnText(
  use: string,
  goes: string,
  once: OneSignIn,
  held: string | undefined,
): string {
  const on = `${use} is on for the account this computer is signed in to`;
  const change = `To change the account, run ${once.change}.`;
  if (once.noChat && !once.setup) {
    return `${on}. ${held ?? startNewChat()} ${change}`;
  }
  if (once.leftOut && !once.setup) {
    return `${on}. ${LEFT_OUT_CHAT}${held === undefined ? "" : ` ${held}`} ${change}`;
  }
  if (once.leftOut) {
    return `${on}, but not in this window, which was open before that sign-in. Restart it to use that account, or run ${once.change} to sign in to another.${held === undefined ? "" : ` ${held}`}`;
  }
  return held === undefined ? `${use} is on. ${goes} ${change}` : `${on}. ${held} ${change}`;
}

/** What capture is called where the plugin says it is on: the name the page gives it. */
export const CAPTURE_ON = "Auto capture (Beta)";

/** Said beside a sign-in that is on for one use, of the other. */
export const recallOffText = (command: string): string =>
  `Auto recall is off. Run ${command} to turn it on.`;
export const captureOffText = (command: string): string =>
  `Auto capture is off. Run ${command} to turn it on.`;

/** What `allow` does from here: opens a page, or uses the sign-in still kept, as after Metaphor's own off. */
function allowText({ dataDir, store, oneSignIn: once }: CommandContext): string[] {
  const { command } = host();
  const mark = once === undefined ? undefined : signInMark(dataDir);
  // As `allow` asks it: one still kept after an off that was cut short may be another person's.
  const usable = !store.ended() && Boolean(store.notedFor());
  if (once !== undefined && usable && mark !== undefined && mark !== "unreadable") {
    return [
      `To turn it on again, run ${command} allow. It uses the account this computer is signed in to.`,
    ];
  }
  return [
    `To allow it, run ${command} allow. Your browser opens to sign in.`,
    ...(once === undefined ? [] : [pageText(dataDir, once)]),
  ];
}

function notice(context: CommandContext, origin: URL): string {
  const { on, exclusions } = readControls(context.dataDir);
  if (exclusions === undefined) return unreadableText(context.dataDir);
  if (on && signedIn(context.dataDir)) {
    const already = `${CAPTURE_ON} is on already. ${host().command} status says what waits to be sent.`;
    const held = captureHeldText(context, (context.now ?? Date.now)());
    return [
      already,
      ...leftOutText(context.oneSignIn),
      ...(held === undefined ? [] : [held]),
      ...untold(context),
    ].join("\n");
  }
  return [
    `Auto capture saves what you and ${host().assistant} say, so your other agents can find it.`,
    "",
    `What is sent: each message you type, and ${host().assistant}'s last reply of each turn. Keys, tokens and other secrets are masked first, and a message that is mostly a secret is not sent. Masking can't catch every password, so don't paste one.`,
    `With each: an ID that ties one conversation's turns together, made from the session's${host().marksPastes === undefined ? "" : ", and where in a message text was pasted, when it can be told"}.`,
    `Where: your own space in Metaphor, at ${origin.host}. It is kept until you forget it.`,
    "Never sent: tool calls and their output, files, subagents, sessions with no one at the keyboard, and folders that hold a .metaphor/no-capture file.",
    "",
    `${host().command} off turns it off, deletes anything waiting here and signs this machine out.`,
    `${host().command} forget-session forgets what a session captured.`,
    "",
    ...allowText(context),
  ].join("\n");
}

/**
 * Turns the controls on, keeping the pause and lists, and clears the server's off. False when the
 * file can't be read as controls, so it was left as it is.
 */
export function turnCaptureOn(dataDir: string): boolean {
  if (!readControls(dataDir).on && !setCapture(dataDir, true)) return false;
  rmSync(join(dataDir, OFF_FILE), { force: true });
  rmSync(join(dataDir, SERVER_OFF_FILE), { force: true });
  return true;
}

const signInFailed = (): Record<string, string> => ({
  "sign-in-timed-out": `The sign-in didn't finish in time. Run ${host().command} allow again.`,
  "sign-in-closed": `The sign-in didn't finish. Run ${host().command} allow again.`,
  "consent-refused": "You said no in the browser, so capture stays off.",
  "sign-in-replaced":
    "Metaphor was set up in another session meanwhile, so nothing has changed here.",
  "capture-not-granted": "The sign-in didn't allow capture, so it stays off.",
  "sign-in-busy": `Another session is using the sign-in. Run ${host().command} allow again in a minute.`,
  "keychain-locked": `Your keychain is locked. Unlock it, then run ${host().command} allow again.`,
  "keychain-refused": "Your keychain didn't keep the sign-in, so capture stays off.",
  network: "Metaphor couldn't be reached. Try again later.",
  "metadata-unavailable": "Metaphor couldn't be reached. Try again later.",
});

function allowFailed(error: unknown): string {
  if (error instanceof GrantUnreadableError) return signInFailed()["keychain-locked"] ?? "";
  if (!(error instanceof CaptureError)) return "The sign-in failed, so capture stays off.";
  return signInFailed()[error.code] ?? `The sign-in failed (${error.code}), so capture stays off.`;
}

async function allow(context: CommandContext, origin: URL): Promise<string> {
  const { dataDir, store } = context;
  const now = context.now ?? Date.now;
  // Before signing in: a sign-in would be left with capture that can't be turned on.
  if (readControls(dataDir).exclusions === undefined) return unreadableText(dataDir);
  const wasOff = serverOff(dataDir);
  let kept = await readGrant(store, now());
  // A sign-in still kept after an off, not noted, or made by a version that says not whose it is,
  // may be another person's: the page is opened.
  if (kept !== "unreadable" && (store.ended() || !store.notedFor())) kept = undefined;
  // The sign-in found usable below: another one made since is not what the person asked for here.
  let under: string | undefined;
  if (context.oneSignIn !== undefined) {
    // Also when the mark can't be read: only a new sign-in replaces it.
    // With no mark, too: each use then has a sign-in of its own, and they may be two people's.
    const mark = signInMark(dataDir);
    const usable = kept !== undefined && kept !== "unreadable" && kept.origin === origin.origin;
    if (mark === "unreadable" || (kept !== "unreadable" && (!usable || mark === undefined))) {
      return context.oneSignIn.signIn();
    }
    under = mark;
  }
  if (kept === "unreadable") {
    return `Your keychain is locked. Unlock it, then run ${host().command} allow again.`;
  }
  // Turns left from before an off, or spooled while signed out, never go to a new sign-in: one
  // that failed part way can leave the controls on. A spool that can't be deleted throws, before
  // any sign-in, and capture stays off.
  if (!readControls(dataDir).on || kept === undefined || kept.origin !== origin.origin) {
    deleteSpool(dataDir);
    // A reply still being written answers a prompt of the sign-in before this one.
    dropAsked(dataDir);
  }
  const lines: string[] = [];
  const sameSignIn = kept !== undefined && kept.origin === origin.origin;
  if (!sameSignIn) {
    // Whoever signs in now may not be the person whose turns those were.
    forgetDropped(dataDir);
    try {
      await connectCapture(dataDir, {
        store,
        origin: origin.origin,
        timeoutMs: ALLOW_TIMEOUT_MS,
        ...(context.fetch ? { fetch: context.fetch } : {}),
        ...(context.now ? { now: context.now } : {}),
        ...(context.sleep ? { sleep: context.sleep } : {}),
        ...(context.open ? { open: context.open } : {}),
        ...(context.listen ? { listen: context.listen } : {}),
      });
    } catch (error) {
      return allowFailed(error);
    }
    lines.push(`Signed in, kept ${WHERE[store.kind]}.`);
  }
  if (!turnCaptureOn(dataDir)) return [...lines, unreadableText(dataDir)].join("\n");
  const joined = under !== undefined && context.oneSignIn?.join(under) === true;
  const held = captureHeldText(context, now());
  const once = context.oneSignIn;
  if (once !== undefined) {
    const goes = `What you type and ${host().assistant}'s replies go to the account this computer is signed in to, from your next message.`;
    lines.push(alreadyOnText(CAPTURE_ON, goes, once, held));
    if (joined && once.recalls) {
      lines.push("Auto recall is on in this chat too.");
    }
    if (!once.recalls) lines.push(recallOffText(`${host().command} recall allow`));
  } else
    lines.push(
      held === undefined && sameSignIn
        ? alreadyOnAloneText(CAPTURE_ON, host().command)
        : held === undefined
          ? `${CAPTURE_ON} is on. What you type and ${host().assistant}'s replies are saved in Metaphor from your next message.`
          : `${CAPTURE_ON} is on. ${held}`,
    );
  if (wasOff) {
    lines.push(
      "Metaphor had turned capture off. If it is still off in the console's Agents & MCP page, turn it on there, or nothing is kept.",
    );
  }
  // Every allow says it, whoever signed in before. Under the same sign-in an earlier mark stands:
  // a later one would hold the fields back until the person starts the agent again (told.ts).
  const stands = (): boolean => sameSignIn && readTold(dataDir);
  const line = toldLine(stands());
  context.onNotice?.({
    line,
    done(shown) {
      if (shown && !stands()) markTold(dataDir);
    },
  });
  lines.push(line);
  return lines.join("\n");
}

/** `allow`, once endRefused has run: what it did is said too. */
async function allowAfter(
  ended: Ended | undefined,
  allowing: string,
  context: CommandContext,
  origin: URL,
): Promise<string> {
  const text = await allow(context, origin);
  if (ended === undefined) return text;
  const { dataDir } = context;
  const on = readControls(dataDir).on && signedIn(dataDir);
  return afterRefused(text, ended, { signedIn: on, stands: standing(dataDir), allow: allowing });
}

/**
 * Turns capture off and says what that did, with nothing about recall or how to turn it back on:
 * a host with recall calls it from its own runOff, which says those.
 */
export async function turnCaptureOff(context: CommandContext): Promise<string> {
  return off(context);
}

async function off(context: CommandContext): Promise<string> {
  const { confirmed, left, waiting } = await disconnectCapture(context.dataDir, {
    store: context.store,
    ...(context.fetch ? { fetch: context.fetch } : {}),
    ...(context.now ? { now: context.now } : {}),
    ...(context.sleep ? { sleep: context.sleep } : {}),
  });
  const again = context.offAgain ?? `${host().command} off`;
  if (left === "replaced") {
    const { dataDir } = context;
    return setUpSinceText(readControls(dataDir).on, standing(dataDir), again);
  }
  if (left === "another") {
    const { dataDir } = context;
    return signedInSinceText("capture", readControls(dataDir).on, standing(dataDir), again);
  }
  const lines = [
    left === undefined
      ? "Auto capture is off. Nothing waiting here was sent, and this machine is signed out."
      : `Auto capture is off. Nothing waiting here was sent. ${notDeletedText(left, again)}`,
  ];
  if (readControls(context.dataDir).exclusions === undefined) {
    lines.push(
      `${join(context.dataDir, CONFIG_FILE)} can't be read, so it was left as it is. It may still say on; nothing is captured while this machine is signed out. Fix the file, or delete it to reset: that also removes your pause and lists.`,
    );
  }
  if (waiting.taken > 0) {
    lines.push(
      `${turns(waiting.taken)} ${waiting.taken === 1 ? "was" : "were"} still waiting to be saved, and never will be.`,
    );
  }
  if (waiting.incomplete) {
    lines.push(
      "Some turns sent before the off may still be saved. Once they are, you can forget them in the console.",
    );
  }
  if (left === undefined && !confirmed) {
    sayUnconfirmed(context.store);
    lines.push(UNCONFIRMED);
  }
  lines.push("What was saved before stays in Metaphor. You can forget it in the console.");
  return lines.join("\n");
}

function forgetText(
  result: ForgetResult,
  setUp: boolean,
  elsewhere: string,
  which: "This" | "That",
): string {
  const session = `${which.toLowerCase()} session`;
  const { forgotten, taken, dropped, left } = result;
  const lines: string[] = [];
  if (forgotten === 0 && taken === 0 && left === 0 && result.stop === undefined) {
    return dropped > 0
      ? `Deleted ${turns(dropped)} of ${session} that had not been sent.`
      : setUp
        ? `${which} session has no captured turns to forget under the sign-in kept here now. ${elsewhere}`
        : `${which} session has no captured turns to forget.`;
  }
  if (forgotten > 0) lines.push(`Forgot ${turns(forgotten)} ${session} captured.`);
  if (taken > 0) {
    lines.push(
      `${turns(taken)} ${taken === 1 ? "was" : "were"} still waiting to be saved, and never will be.`,
    );
  }
  if (dropped > 0)
    lines.push(
      `${turns(dropped)} had not been sent yet, and ${dropped === 1 ? "was" : "were"} deleted here.`,
    );
  if (result.earlier === true && forgotten > 0) lines.push(FORGET_EARLIER);
  const rest = `${turns(left)} ${left === 1 ? "is" : "are"} left to forget`;
  switch (result.stop) {
    case undefined:
      break;
    case "busy":
      lines.push("Capture is sending just now. Try again in a minute.");
      break;
    case "signed-out":
      lines.push(
        // A new sign-in can't forget them from here: setup deletes their keys.
        setUp
          ? `${rest}, but this machine isn't signed in. Whoever captured them can do that with Forget captured, in the console's Agents & MCP page.`
          : `${rest}, but this machine isn't signed in. Run ${host().command} allow, then try again, or forget them in the console.`,
      );
      break;
    case "replaced":
      lines.push(`Metaphor was set up again while this ran. ${elsewhere}`);
      break;
    case "unreadable":
      lines.push(`${rest}. Your keychain is locked: unlock it, then try again.`);
      break;
    case "limited": {
      const minutes = Math.max(1, Math.ceil((result.retryAfterMs ?? 60_000) / 60_000));
      lines.push(
        `${rest}. Your space has made as many forgets as it may for now: try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`,
      );
      break;
    }
    case "unavailable":
      lines.push(`${rest}. Metaphor couldn't be reached: try again later.`);
      break;
    case "refused":
      lines.push(`${rest}. Metaphor refused the forget: forget them in the console.`);
      break;
  }
  return lines.join("\n");
}

/** The session a person named: by its code from pickText, or by its ID. */
function namedSession(
  context: CommandContext,
  named: string,
): SessionId | KeptSession | "no-such-code" | undefined {
  if (!isSessionCode(named)) return sessionIdOf(named);
  const matches = sessionsToForget(context.dataDir, context.held?.list()).filter(({ hash }) =>
    hash.startsWith(named.toLowerCase()),
  );
  // An agent's own ID may look like a code.
  const id = sessionIdOf(named);
  if (matches.length === 0 && id !== undefined && countKeys(context.dataDir, id) > 0) return id;
  // Two hashes that start alike are never expected, and neither may be forgotten for the other.
  return matches.length === 1 ? matches[0] : "no-such-code";
}

/**
 * The sessions with turns to forget, for a person in a terminal: no agent tells a terminal which
 * session is theirs, so they pick. The latest is last, beside the line that says what to run.
 */
function pickText({ dataDir, held }: CommandContext): string {
  const sessions = sessionsToForget(dataDir, held?.list());
  if (sessions.length === 0) {
    return signInMark(dataDir) === undefined
      ? "No session here has captured turns to forget."
      : `No session here has captured turns to forget under the sign-in kept here now. ${forgetElsewhere(dataDir)}`;
  }
  const when = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
  return [
    "Which session? The one used last is at the bottom.",
    "",
    ...sessions.map(({ code, turns: n, at }) => `  ${code}  ${when.format(at)}, ${turns(n)}`),
    "",
    `To forget one, run ${host().command} forget-session with its code.`,
  ].join("\n");
}

async function forget(context: CommandContext, origin: URL, named: string | undefined) {
  const session = named === undefined ? context.session : namedSession(context, named);
  if (session === undefined) {
    return named === undefined ? pickText(context) : "That is not a session ID.";
  }
  if (session === "no-such-code") {
    return `No session here has the code ${named}. ${host().command} forget-session lists them.`;
  }
  // First: a turn still running there would have its reply kept after the forget.
  if (context.session === undefined || !sameSession(context.session, session)) {
    markForgotten(context.dataDir, session);
  }
  const held = context.held?.drop((id) => sameSession(id, session)) ?? 0;
  const result = await forgetSession({
    dataDir: context.dataDir,
    session,
    store: context.store,
    origin: origin.origin,
    ...(context.fetch ? { fetch: context.fetch } : {}),
    ...(context.now ? { now: context.now } : {}),
    ...(context.sleep ? { sleep: context.sleep } : {}),
    ...(context.onForgot ? { onForgot: context.onForgot } : {}),
  });
  return forgetText(
    { ...result, dropped: result.dropped + held },
    signInMark(context.dataDir) !== undefined,
    forgetElsewhere(context.dataDir),
    named === undefined ? "This" : "That",
  );
}

/**
 * Said once a page has signed someone in: nothing here can forget what went out under a sign-in it
 * ended, or from a window or a chat open since before it.
 */
const forgetElsewhere = (dataDir: string): string =>
  `What went out under another sign-in, or from a ${markedBy(dataDir) === "allow" ? "chat begun before the last sign-in" : "window open since before the last setup"}, can't be forgotten from here. The account it went to can do that with Forget captured, in the console's Agents & MCP page.`;

/** Said where a host has no setup, so nothing here says which account an older sign-in was. */
export const FORGET_EARLIER =
  "This session began before the last sign-in here. If that was another account, what went to it is still there: that account can forget it in the console's Agents & MCP page.";

/** Whether `words` are too long for the controls to read, counted in characters (code points). */
export function tooLong(words: readonly string[]): boolean {
  let length = -1;
  for (const word of words) {
    length += 1;
    for (const _ of word) {
      length += 1;
      if (length > MAX_TYPED_CHARS) return true;
    }
  }
  return false;
}

/** `word` without hyphens at either end, in time linear in its length. */
function trimHyphens(word: string): string {
  let start = 0;
  let end = word.length;
  while (start < end && word[start] === "-") start += 1;
  while (end > start && word[end - 1] === "-") end -= 1;
  return word.slice(start, end);
}

/**
 * The words in `words`, in lower case, cut at spaces and punctuation: `"turn it off."` holds
 * `turn`, `it` and `off`, and `don't` holds `don` and `t`. A hyphen inside a word keeps it
 * whole, so `off-topic` is one word.
 */
function wordsIn(words: readonly string[]): string[] {
  return words
    .flatMap((word) =>
      word
        .normalize("NFKC")
        .toLowerCase()
        // Marks and invisible format characters never split or hide a word: `of\u200bf`, a
        // combining accent, and the `i` with a dot that lower-casing `İ` gives all read plainly.
        .normalize("NFKD")
        .replace(/[\p{M}\p{Cf}]/gu, "")
        .split(/[^\p{L}\p{N}-]+/u),
    )
    .map(trimHyphens)
    .filter((word) => word.length > 0);
}

/**
 * The words that ask to stop, in their plain forms. `start`, `enable` and the like are never
 * read as on: `on` and `allow` are exact commands.
 */
const OFF_WORDS: ReadonlySet<string> = new Set([
  "off",
  "turnoff",
  "turn-off",
  "switch-off",
  "shut-off",
  "stop",
  "stops",
  "stopped",
  "stopping",
  "disable",
  "disables",
  "disabled",
  "disabling",
  "pause",
  "pauses",
  "paused",
  "pausing",
  "optout",
  "opt-out",
  "opted-out",
]);

/** `opt out` in each form: `opts out`, `opted out`, `opt me out`, `opting-out`. */
const OPT: ReadonlySet<string> = new Set(["opt", "opts", "opted", "opting"]);

/** How many words may come between `opt` and `out`, as in `opt this session out`. */
const OPT_GAP = 3;

/** The parts of a word joined by hyphens: `capture-off` holds `capture` and `off`. */
const partsOf = (word: string): string[] => word.split("-").filter((part) => part.length > 0);

/**
 * Whether `word` is an off. A hyphenated word is one when a part of it is: `capture-off`,
 * `turn-off-recall`, `disable-capture`, `opting-out`. An `off` that starts the word, as in
 * `off-topic` or `off-line`, is not.
 */
function isOffWord(word: string): boolean {
  if (OFF_WORDS.has(word)) return true;
  const parts = partsOf(word);
  if (parts.length < 2) return false;
  return parts.some(
    (part, at) =>
      (OFF_WORDS.has(part) && (part !== "off" || at > 0)) ||
      (part === "out" && at > 0 && OPT.has(parts[at - 1] ?? "")),
  );
}

/** Whether `all`, words as wordsIn gives them, ask to stop. */
function asksOff(all: readonly string[]): boolean {
  return all.some(
    (word, at) =>
      isOffWord(word) || (OPT.has(word) && all.slice(at + 1, at + 2 + OPT_GAP).includes("out")),
  );
}

/** `recall` in each form: `recalls`, `recalled`, `recalling`. */
const isRecall = (word: string): boolean => /^recall(?:s|ed|ing)?$/.test(word);

/** Whether `word`, or a part of it, names recall: `recalling`, `auto-recall`, `recall-off`. */
const namesRecall = (word: string): boolean => partsOf(word).some(isRecall);

/** Words that name every control at once. */
const EVERYTHING: ReadonlySet<string> = new Set([
  "all",
  "everything",
  "both",
  "anything",
  "metaphor",
  "memory",
]);

/**
 * Words that say nothing about what to turn off. A request made only of these, an off and
 * recall is recall's own off; any other word could mean capture too. `opt out` is not among
 * them: a person opts out of capture as much as of recall, so beside recall it turns off both.
 */
const FILLER: ReadonlySet<string> = new Set([
  "turn",
  "turns",
  "turned",
  "turning",
  "switch",
  "switched",
  "switching",
  "shut",
  "set",
  "is",
  "please",
  "pls",
  "now",
  "just",
  "only",
  "the",
  "my",
]);

/** The offs that may be recall's own: every off but the opt-outs. */
const RECALL_OFF_WORDS: ReadonlySet<string> = new Set(
  [...OFF_WORDS].filter((word) => !word.startsWith("opt")),
);

/** Whether `words` ask to stop: `off`, `OFF.`, `"off now"`, `stop`, `opt out`, not `offline`. */
export function holdsOff(words: readonly string[]): boolean {
  return asksOff(wordsIn(words));
}

/** What a request to stop turns off. */
export interface OffTargets {
  readonly capture: boolean;
  readonly recall: boolean;
  /** The words named recall, whether or not the host has it. */
  readonly recallNamed: boolean;
  /** The words were the command itself, `off` or `recall off`, and nothing more. */
  readonly plain: boolean;
  /** The words asked to pause. There is no timed pause yet, so a pause is an off. */
  readonly pause?: boolean;
}

/** `pause` in each form, read as an off until a timed pause is built. */
const PAUSE: ReadonlySet<string> = new Set(["pause", "pauses", "paused", "pausing"]);

/**
 * What `words` ask to turn off, or undefined when they ask for no off. An off anywhere stops
 * something, even in a question: being off by mistake shows and takes one command to undo,
 * while being on by mistake sends the person's words against their wish. So when the words
 * could mean more, more goes off. Recall goes off when they name it or everything. Capture
 * goes off unless the words are recall's own off and nothing else, as in `turn recall off`.
 * `hasRecall` false is a host with no recall, where every off is capture's.
 */
export function offTargets(words: readonly string[], hasRecall = true): OffTargets | undefined {
  const all = wordsIn(words);
  if (!asksOff(all)) return undefined;
  const recallNamed = all.some(namesRecall);
  const everything = all.some((word) => partsOf(word).some((part) => EVERYTHING.has(part)));
  // Recall's own off: every part of every word is recall, an off or a word that names nothing.
  // `automatic` is not one of those: capture is "automatic capture".
  const recallOnly =
    recallNamed &&
    !everything &&
    all.every((word) =>
      partsOf(word).every(
        (part) => isRecall(part) || RECALL_OFF_WORDS.has(part) || FILLER.has(part),
      ),
    );
  const typed = words
    .filter((word) => word.length > 0)
    .join(" ")
    .toLowerCase();
  return {
    recall: hasRecall && (recallNamed || everything),
    capture: !hasRecall || !recallOnly,
    recallNamed,
    plain: typed === "off" || (hasRecall && typed === "recall off"),
    pause: all.some((word) => PAUSE.has(word)),
  };
}

/** The offs a host can run. */
export interface Offs {
  readonly capture: () => Promise<string>;
  /** Recall's off and whether recall is on, where the host has recall. */
  readonly recall?: { readonly off: () => Promise<string>; readonly on: () => boolean };
}

/**
 * Runs each off `targets` names, recall's first, and says what each did, what is still on and how
 * to turn each back on, and, when more than the command was typed, what was read. Each runs
 * even when the other throws; the first error is thrown after both, for the caller to answer.
 * Something always goes off: capture's, when recall's can't run here.
 */
export async function runOff(targets: OffTargets, offs: Offs, dataDir: string): Promise<string> {
  const recall = targets.recall ? offs.recall : undefined;
  const capture = targets.capture || recall === undefined;
  const said: string[] = [];
  const errors: unknown[] = [];
  for (const run of [recall?.off, capture ? offs.capture : undefined]) {
    if (run === undefined) continue;
    try {
      said.push(await run());
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length > 0) {
    // One whose sign-in may still be live first: the answer says so. An off that worked may have said
    // it too, and its answer isn't shown.
    const live = errors.find(maybeLive);
    if (live !== undefined) throw live;
    const unsure = said.some((text) => text.includes(UNCONFIRMED));
    throw unsure ? new OffNotNotedError(errors[0], false) : errors[0];
  }
  const command = host().command;
  const turned = [capture ? "capture" : undefined, recall ? "recall" : undefined].filter(
    (name) => name !== undefined,
  );
  const lines: string[] = [];
  if (!targets.plain) {
    lines.push(`Metaphor read an off in what you typed, so it turned off ${turned.join(" and ")}.`);
  }
  if (targets.pause === true) {
    lines.push(
      capture
        ? "Capture is off, not paused: there is no timed pause yet, so what was waiting here is deleted."
        : "Recall is off, not paused: there is no timed pause yet.",
    );
  }
  lines.push(...said);
  if (!capture) {
    lines.push(
      readControls(dataDir).on
        ? `${CAPTURE_ON} is still on: ${command} off turns it off.`
        : "Auto capture is off.",
    );
  }
  if (offs.recall !== undefined && recall === undefined) {
    lines.push(
      offs.recall.on()
        ? `Recall before each prompt is still on: ${command} recall off turns it off.`
        : "Recall before each prompt is off.",
    );
  }
  if (offs.recall === undefined && targets.recallNamed) {
    lines.push(`${host().product} has no recall to turn off.`);
  }
  if (capture) lines.push(`To turn capture back on, run ${command} allow.`);
  if (recall) lines.push(`To turn recall back on, run ${command} recall allow.`);
  return lines.join("\n");
}

const NOT_KNOWN = "Metaphor doesn't know that command";
const FAILED = "Metaphor failed before it finished.";
const NO_DATA = "Metaphor couldn't find its data folder, so nothing changed.";
const TOO_LONG = `Metaphor reads at most ${MAX_TYPED_CHARS} characters, so nothing changed.`;
const UNREAD = "Metaphor couldn't read what you typed, so nothing changed.";

/** The answer to words too long to read: that nothing changed, and where it `stands`. */
export const tooLongText = (stands: string): string =>
  `${TOO_LONG} ${stands} Type the command again, shorter.`;

/** The answer when the words typed never reached the program: nothing changed, where it `stands`. */
export const unreadText = (stands: string): string =>
  `${UNREAD} ${stands} Type the command again. To turn capture off now, use Agents & MCP in the Metaphor console.`;

/** The answer when there is no data folder to work in. */
export const noDataText = (): string => NO_DATA;

/**
 * The answer to words no command has: that nothing changed, where it `stands`, and the usage. Or
 * `turnedOff`, why the use was turned off as the command ran, whatever its words (refused.ts).
 */
export const notKnownText = (stands: string, usage: string, turnedOff?: string): string =>
  turnedOff === undefined
    ? `${NOT_KNOWN}, so nothing changed. ${stands}\n\n${usage}`
    : `${NOT_KNOWN}. ${stands} ${turnedOff}\n\n${usage}`;

/** Whether capture is on, in one line. */
export const standing = (dataDir: string): string =>
  readControls(dataDir).on ? `${CAPTURE_ON} is on.` : "Auto capture is off.";

/**
 * The answer to an unexpected `error`: where capture stands now, and recall as `recall` says it
 * where the host has it, and whether a sign-in may still be live. Never the error's own words, which
 * could hold a path.
 */
export const failedText = (dataDir: string, recall?: string, error?: unknown): string =>
  [
    FAILED,
    standing(dataDir),
    recall,
    ...(maybeLive(error) ? [UNCONFIRMED] : []),
    `Run ${host().command} status to see more.`,
  ]
    .filter((part) => part !== undefined)
    .join(" ");

/** The exit code for what a command printed: 1 for words it doesn't know or an unexpected error. */
export const exitCodeOf = (text: string): 0 | 1 =>
  [NOT_KNOWN, FAILED, NO_DATA, TOO_LONG, UNREAD].some((start) => text.startsWith(start)) ? 1 : 0;

/**
 * What the command prints for `args`, the words the person typed after it. An off is capture's
 * here: a host with recall reads recall's words before it calls this.
 */
export async function runCommand(
  args: readonly string[],
  context: CommandContext,
): Promise<string> {
  const origin = originOf(context.origin ?? PRODUCTION_ORIGIN);
  const words = args.filter((word) => word.length > 0);
  if (tooLong(words)) return tooLongText(standing(context.dataDir));
  const [verb = "status", ...rest] = words;
  const targets = offTargets(words, false);
  if (targets !== undefined) {
    return runOff(targets, { capture: () => off(context) }, context.dataDir);
  }
  const ended = await endRefused(
    context.dataDir,
    context.store,
    LOCK_FILE,
    () => turnOff(context.dataDir),
    context,
  );
  const allowing = `${host().command} allow`;
  const refused = ended === undefined ? undefined : refusedText(ended, allowing);
  const why = refused === undefined ? "" : `\n${refused}`;
  switch (verb.toLowerCase()) {
    case "status":
      if (rest.length > 0) break;
      return `${status(context, origin)}${why}`;
    case "on":
      if (rest.length > 0) break;
      return `${notice(context, origin)}${why}`;
    case "allow":
      if (rest.length > 0) break;
      return allowAfter(ended, allowing, context, origin);
    case "forget-session": {
      if (rest.length > 1) break;
      const said = await forget(context, origin, rest[0]);
      return refused === undefined ? said : `${said}\n${standing(context.dataDir)} ${refused}`;
    }
  }
  return notKnownText(standing(context.dataDir), usageOf(host().command), refused);
}

/**
 * Reads `--data`, `--session` and `--typed` from the command line, and the person's words after
 * `--`. `--typed` says the words are the ones a hook kept (typed.ts), and none follow.
 */
export function argsOf(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): {
  dataDir: string | undefined;
  session: SessionId | undefined;
  typed: boolean;
  words: string[];
} {
  let data: string | undefined;
  let session: string | undefined;
  let typed = false;
  let i = 0;
  for (; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") {
      i += 1;
      break;
    }
    if (arg === "--data") data = argv[++i];
    else if (arg === "--session") session = argv[++i];
    else if (arg === "--typed") typed = true;
  }
  // Claude Code names the data folder in the skill's text; a hook's environment is the fallback.
  const fromArg = data === undefined ? undefined : dataDirOf({ CLAUDE_PLUGIN_DATA: data });
  return {
    dataDir: fromArg ?? dataDirOf(env),
    session: sessionIdOf(session),
    typed,
    words: typed ? [] : argv.slice(i),
  };
}
