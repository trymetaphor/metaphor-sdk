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
// - `forget-session [id]`: forgets this session's captured turns, or the named session's.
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
import { dataDirOf, setCapture } from "./capture.ts";
import { type ForgetResult, forgetSession } from "./forget.ts";
import { host } from "./host.ts";
import { CaptureError, type Fetch } from "./http.ts";
import { countKeys } from "./ledger.ts";
import type { listenLoopback, Opener } from "./loopback.ts";
import { claimNotice, type Notice } from "./notice.ts";
import { originOf, PRODUCTION_ORIGIN } from "./oauth.ts";
import { type SessionId, sessionIdOf } from "./payload.ts";
import { CONFIG_FILE, OFF_FILE, readControls, signedIn } from "./policy.ts";
import { heldKeys } from "./send.ts";
import { readGrant, readState, SERVER_OFF_FILE } from "./sender.ts";
import { deleteSpool, MAX_SPOOL_AGE_MS, SPOOL_DIR, spooled } from "./spool.ts";
import type { GrantStore } from "./token-store.ts";
import { markTold, readTold, toldLine } from "./told.ts";
import { MAX_TYPED_CHARS } from "./typed.ts";

/**
 * How long `allow` waits for the browser. The skill's command has two minutes in all, and one
 * that runs out aborts the skill with nothing said.
 */
export const ALLOW_TIMEOUT_MS = 100_000;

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
  /** Called as forget-session goes, each time the server has forgotten a batch. */
  readonly onForgot?: () => void;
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
    "  forget-session  Forget what this session captured.",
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

function serverOff(dataDir: string): boolean {
  return existsSync(join(dataDir, SERVER_OFF_FILE));
}

/** The line someone with capture on hasn't been told yet. */
function untold(context: CommandContext): string[] {
  if (context.onNotice === undefined || !signedIn(context.dataDir)) return [];
  if (!readControls(context.dataDir).on) return [];
  const notice = claimNotice(context.dataDir);
  if (notice === undefined) return [];
  context.onNotice(notice);
  return [notice.line];
}

function status(context: CommandContext, origin: URL): string {
  const { dataDir } = context;
  const { on } = readControls(dataDir);
  const lines = [standing(dataDir)];
  const held = heldText(dataDir, context.session, (context.now ?? Date.now)());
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
  lines.push(...untold(context));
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

function notice(context: CommandContext, origin: URL): string {
  const { on, exclusions } = readControls(context.dataDir);
  if (exclusions === undefined) return unreadableText(context.dataDir);
  if (on && signedIn(context.dataDir)) {
    const already = `Automatic capture is on already. ${host().command} status says what waits to be sent.`;
    const held = heldText(context.dataDir, context.session, (context.now ?? Date.now)());
    return [already, ...(held === undefined ? [] : [held]), ...untold(context)].join("\n");
  }
  return [
    `Automatic capture keeps what you and ${host().assistant} say in your Metaphor memory, so your other agents can recall it.`,
    "",
    `What is sent: each message you type, and ${host().assistant}'s last reply of each turn. Keys, tokens and other secrets are masked first, and a message that is mostly a secret is not sent. Masking can't catch every password, so don't paste one.`,
    `With each: an ID that ties one conversation's turns together, made from the session's${host().marksPastes === undefined ? "" : ", and where in a message text was pasted, when it can be told"}.`,
    `Where: your own space in Metaphor, at ${origin.host}. It is kept until you forget it.`,
    "Never sent: tool calls and their output, files, subagents, sessions with no one at the keyboard, and folders that hold a .metaphor/no-capture file.",
    "",
    `${host().command} off turns it off, deletes anything waiting here and signs this machine out.`,
    `${host().command} forget-session forgets what a session captured.`,
    "",
    `To allow it, run ${host().command} allow. Your browser opens to sign in.`,
  ].join("\n");
}

/**
 * Turns the controls on, keeping the pause and lists, and clears the server's off. False when the
 * file can't be read as controls, so it was left as it is.
 */
function turnOn(dataDir: string): boolean {
  if (!readControls(dataDir).on && !setCapture(dataDir, true)) return false;
  rmSync(join(dataDir, OFF_FILE), { force: true });
  rmSync(join(dataDir, SERVER_OFF_FILE), { force: true });
  return true;
}

const signInFailed = (): Record<string, string> => ({
  "sign-in-timed-out": `The sign-in didn't finish in time. Run ${host().command} allow again.`,
  "sign-in-closed": `The sign-in didn't finish. Run ${host().command} allow again.`,
  "consent-refused": "You said no in the browser, so capture stays off.",
  "capture-not-granted": "The sign-in didn't allow capture, so it stays off.",
  "keychain-locked": `Your keychain is locked. Unlock it, then run ${host().command} allow again.`,
  "keychain-refused": "Your keychain didn't keep the sign-in, so capture stays off.",
  network: "Metaphor couldn't be reached. Try again later.",
  "metadata-unavailable": "Metaphor couldn't be reached. Try again later.",
});

async function allow(context: CommandContext, origin: URL): Promise<string> {
  const { dataDir, store } = context;
  const now = context.now ?? Date.now;
  // Before signing in: a sign-in would be left with capture that can't be turned on.
  if (readControls(dataDir).exclusions === undefined) return unreadableText(dataDir);
  const wasOff = serverOff(dataDir);
  const kept = await readGrant(store, now());
  if (kept === "unreadable") {
    return `Your keychain is locked. Unlock it, then run ${host().command} allow again.`;
  }
  // Turns left from before an off, or spooled while signed out, never go to a new sign-in: one
  // that failed part way can leave the controls on. A spool that can't be deleted throws, before
  // any sign-in, and capture stays off.
  if (!readControls(dataDir).on || kept === undefined || kept.origin !== origin.origin) {
    deleteSpool(dataDir);
  }
  const lines: string[] = [];
  const sameSignIn = kept !== undefined && kept.origin === origin.origin;
  if (!sameSignIn) {
    try {
      await connectCapture(dataDir, {
        store,
        origin: origin.origin,
        timeoutMs: ALLOW_TIMEOUT_MS,
        ...(context.fetch ? { fetch: context.fetch } : {}),
        ...(context.now ? { now: context.now } : {}),
        ...(context.open ? { open: context.open } : {}),
        ...(context.listen ? { listen: context.listen } : {}),
      });
    } catch (error) {
      if (error instanceof CaptureError) {
        return (
          signInFailed()[error.code] ?? `The sign-in failed (${error.code}), so capture stays off.`
        );
      }
      return "The sign-in failed, so capture stays off.";
    }
    lines.push(`Signed in, kept ${WHERE[store.kind]}.`);
  }
  if (!turnOn(dataDir)) return [...lines, unreadableText(dataDir)].join("\n");
  const held = heldText(dataDir, context.session, now());
  lines.push(
    held === undefined
      ? `Automatic capture is on. What you type and ${host().assistant}'s replies are kept in your Metaphor memory from your next message.`
      : `Automatic capture is on. ${held}`,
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

/**
 * Turns capture off and says what that did, with nothing about recall or how to turn it back on:
 * a host with recall calls it from its own runOff, which says those.
 */
export async function turnCaptureOff(context: CommandContext): Promise<string> {
  return off(context);
}

async function off(context: CommandContext): Promise<string> {
  const hadGrant = signedIn(context.dataDir);
  const { confirmed, waiting } = await disconnectCapture(context.dataDir, {
    store: context.store,
    ...(context.fetch ? { fetch: context.fetch } : {}),
    ...(context.now ? { now: context.now } : {}),
    ...(context.sleep ? { sleep: context.sleep } : {}),
  });
  const lines = [
    "Automatic capture is off. Nothing waiting here was sent, and this machine is signed out.",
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
  if (hadGrant && !confirmed) {
    lines.push(
      "Metaphor couldn't confirm it ended the sign-in. It is deleted here; you can end it in the console's Agents & MCP page.",
    );
  }
  lines.push("What was kept before stays in your memory. You can forget it in the console.");
  return lines.join("\n");
}

function forgetText(result: ForgetResult): string {
  const { forgotten, taken, dropped, left } = result;
  const lines: string[] = [];
  if (forgotten === 0 && taken === 0 && left === 0 && result.stop === undefined) {
    return dropped > 0
      ? `Deleted ${turns(dropped)} of this session that had not been sent.`
      : "This session has no captured turns to forget.";
  }
  if (forgotten > 0) lines.push(`Forgot ${turns(forgotten)} this session captured.`);
  if (taken > 0) {
    lines.push(
      `${turns(taken)} ${taken === 1 ? "was" : "were"} still waiting to be saved, and never will be.`,
    );
  }
  if (dropped > 0) lines.push(`${turns(dropped)} had not been sent yet, and were deleted here.`);
  const rest = `${turns(left)} ${left === 1 ? "is" : "are"} left to forget`;
  switch (result.stop) {
    case undefined:
      break;
    case "busy":
      lines.push("Capture is sending just now. Try again in a minute.");
      break;
    case "signed-out":
      lines.push(
        `${rest}, but this machine isn't signed in. Run ${host().command} allow, then try again, or forget them in the console.`,
      );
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

async function forget(context: CommandContext, origin: URL, named: string | undefined) {
  const session = named === undefined ? context.session : sessionIdOf(named);
  if (session === undefined) {
    return named === undefined
      ? `No session to forget: run this inside a ${host().product} session.`
      : "That is not a session ID.";
  }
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
  return forgetText(result);
}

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
  if (errors.length > 0) throw errors[0];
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
        ? `Automatic capture is still on: ${command} off turns it off.`
        : "Automatic capture is off.",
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

const NOT_KNOWN = "Metaphor doesn't know that command, so nothing changed.";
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

/** The answer to words no command has: that nothing changed, where it `stands`, and the usage. */
export const notKnownText = (stands: string, usage: string): string =>
  `${NOT_KNOWN} ${stands}\n\n${usage}`;

/** Whether capture is on, in one line. */
export const standing = (dataDir: string): string =>
  `Automatic capture is ${readControls(dataDir).on ? "on" : "off"}.`;

/**
 * The answer to an unexpected error: where capture stands now, and recall as `recall` says it
 * where the host has it. Never the error's own words, which could hold a path.
 */
export const failedText = (dataDir: string, recall?: string): string =>
  [FAILED, standing(dataDir), recall, `Run ${host().command} status to see more.`]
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
  switch (verb.toLowerCase()) {
    case "status":
      if (rest.length > 0) break;
      return status(context, origin);
    case "on":
      if (rest.length > 0) break;
      return notice(context, origin);
    case "allow":
      if (rest.length > 0) break;
      return allow(context, origin);
    case "forget-session":
      if (rest.length > 1) break;
      return forget(context, origin, rest[0]);
  }
  return notKnownText(standing(context.dataDir), usageOf(host().command));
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
