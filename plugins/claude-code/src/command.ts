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
// skill puts the person's words in single quotes; only the person can run it, and they could run
// the same shell themselves. It prints plain text and always exits 0: a failed command would
// abort the whole skill.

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
import { originOf, PRODUCTION_ORIGIN } from "./oauth.ts";
import { type SessionId, sessionIdOf } from "./payload.ts";
import { CONFIG_FILE, readControls, signedIn } from "./policy.ts";
import { heldKeys } from "./send.ts";
import { readGrant, readState, SERVER_OFF_FILE } from "./sender.ts";
import { MAX_SPOOL_AGE_MS, SPOOL_DIR, spooled } from "./spool.ts";
import type { GrantStore } from "./token-store.ts";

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

function status(context: CommandContext, origin: URL): string {
  const { dataDir } = context;
  const { on } = readControls(dataDir);
  const lines = [`Automatic capture is ${on ? "on" : "off"}.`];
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
    return held === undefined ? already : `${already}\n${held}`;
  }
  return [
    `Automatic capture keeps what you and ${host().assistant} say in your Metaphor memory, so your other agents can recall it.`,
    "",
    `What is sent: each message you type, and ${host().assistant}'s last reply of each turn. Keys, tokens and other secrets are masked first, and a message that is mostly a secret is not sent.`,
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
  const lines: string[] = [];
  if (kept === undefined || kept.origin !== origin.origin) {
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
  lines.push(`${host().command} off turns it off.`);
  return lines.join("\n");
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
  });
  return forgetText(result);
}

/** What the command prints for `args`, the words the person typed after it. */
export async function runCommand(
  args: readonly string[],
  context: CommandContext,
): Promise<string> {
  const origin = originOf(context.origin ?? PRODUCTION_ORIGIN);
  const words = args.filter((word) => word.length > 0);
  const [verb = "status", ...rest] = words;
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
    case "off":
      if (rest.length > 0) break;
      return off(context);
    case "forget-session":
      if (rest.length > 1) break;
      return forget(context, origin, rest[0]);
  }
  return usageOf(host().command);
}

/** Reads `--data`, `--session` and the person's words after `--` from the command line. */
export function argsOf(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): { dataDir: string | undefined; session: SessionId | undefined; words: string[] } {
  let data: string | undefined;
  let session: string | undefined;
  let i = 0;
  for (; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") {
      i += 1;
      break;
    }
    if (arg === "--data") data = argv[++i];
    else if (arg === "--session") session = argv[++i];
  }
  // Claude Code names the data folder in the skill's text; a hook's environment is the fallback.
  const fromArg = data === undefined ? undefined : dataDirOf({ CLAUDE_PLUGIN_DATA: data });
  return {
    dataDir: fromArg ?? dataDirOf(env),
    session: sessionIdOf(session),
    words: argv.slice(i),
  };
}
