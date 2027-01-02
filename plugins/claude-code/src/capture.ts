// What each hook does with its input (docs/auto-capture-design.md, sections 1 to 3).
//
// - UserPromptSubmit: clean the prompt and spool it, unless it is small talk. Never the network.
// - Stop: clean the final reply, spool it under the same turn, and start a send.
// - SubagentStop: count the skip; a subagent's reply is never captured.
// - A session's start, for an agent that needs it: note when, once the person was told what capture
//   sends (told.ts). Claude Code's hooks don't pass it on.
// - SessionEnd: start a send.
// - Any hook another agent ran (payload.ts, otherAgentRan): count it as unreadable. Its turn is
//   not Claude Code's, so it is never spooled, and it starts no send.
//
// Capture off, or no one signed in, means nothing is written at all, not even a count, and any
// spool left from when it was on is deleted. The session ledger (ledger.ts) stays, so the
// person can still forget a session's turns; only their own off deletes it.

import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { clean } from "./clean.ts";
import { host } from "./host.ts";
import { type TurnKey, turnKey } from "./keys.ts";
import {
  beganEarlier,
  claimKey,
  clearForgotten,
  keysOf,
  pruneLedgers,
  record,
  recordAsked,
  recordEarlier,
  recordStart,
  recordTold,
  startedAt,
  wasAsked,
  wasForgotten,
  wasTold,
} from "./ledger.ts";

import type { HookInput, SessionId } from "./payload.ts";
import {
  CONFIG_FILE,
  decide,
  isOff,
  OFF_FILE,
  readControls,
  type Skip,
  signedIn,
} from "./policy.ts";
import { startSend } from "./send.ts";
import { mayUseSignIn, signedInBefore, signInMark } from "./signed-in-since.ts";
import { isSmallTalk } from "./small-talk.ts";
import {
  type Count,
  count,
  deleteSpool,
  enforceCaps,
  type SpooledTurn,
  spool,
  spooled,
  spoolPrompt,
  writeAtomic,
} from "./spool.ts";
import { forgetTold, readTold, toldBefore } from "./told.ts";

export interface Context {
  /** Claude Code's environment for the hook. */
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly home: string;
  readonly now: number;
  /** When the hook started, in whole milliseconds, for the session rule (told.ts). Unset, `now`. */
  readonly started?: number;
  /**
   * When the prompt's session started, from an agent that says so itself. Unset, the session's
   * ledger says, from its SessionStart hook.
   */
  readonly sessionStarted?: number;
}

/** The plugin's data directory, which Claude Code names in CLAUDE_PLUGIN_DATA. */
export function dataDirOf(env: Readonly<Record<string, string | undefined>>): string | undefined {
  const dir = env.CLAUDE_PLUGIN_DATA;
  return dir !== undefined && dir.length > 0 && isAbsolute(dir) ? dir : undefined;
}

const SKIP_COUNT: Record<Exclude<Skip, "off">, Count> = {
  headless: "skipped_headless",
  subagent: "skipped_subagent",
  paused: "skipped_paused",
  denied: "skipped_denied",
};

/**
 * What became of a hook's turn: `kept` for one that was spooled, `small-talk` for a prompt skipped
 * as small talk, whose reply is still kept, else `done`. A host that waits for a reply only when its prompt was spooled
 * (OpenCode) reads it, so the reply to "ok" is kept there too.
 */
export type Handled = "done" | "kept" | "small-talk";

/** Whether a turn whose hook runs now may carry its conversation and pasted parts (told.ts). */
function mayCarryContext(
  dataDir: string,
  session: SessionId,
  prompt: TurnKey,
  role: "user" | "assistant",
  at: Context,
): boolean {
  // First, so nothing is asked of the system until then.
  if (!readTold(dataDir)) return false;
  const { agentStarted } = host();
  if (agentStarted !== undefined) return toldBefore(dataDir, agentStarted(at.env));
  if (!toldBefore(dataDir, at.started ?? at.now)) return false;
  // The session may have started again since the prompt, so a reply goes by what its prompt noted.
  if (role === "assistant") return wasTold(dataDir, session, prompt);
  return (
    toldBefore(dataDir, at.sessionStarted ?? startedAt(dataDir, session)) &&
    recordTold(dataDir, session, prompt)
  );
}

/** Notes a prompt for its reply. A note that can't be written costs no prompt. */
function noteAsked(
  dataDir: string,
  session: SessionId,
  key: TurnKey,
  mark: string | undefined,
): void {
  try {
    recordAsked(dataDir, session, key, mark);
  } catch {
    // Its reply is then kept only while the prompt waits to be sent. A kept prompt's own line in
    // the ledger fails the same way next, and the entry point counts that.
  }
}

/** Notes a prompt that no sign-in kept now may have, for its reply. */
function noteEarlier(dataDir: string, input: HookInput, now: number): void {
  if (input.kind !== "prompt" || input.turn === undefined) return;
  // Elsewhere each message has a turn of its own, so no reply answers this one and a kept one.
  if (host().promptsShareTurn !== true) return;
  // First: a new note renews the file its chat's older ones are in.
  pruneLedgers(dataDir, now);
  try {
    recordEarlier(dataDir, input.session, turnKey(input.session, input.turn, "user"));
  } catch {
    // Its reply could then be kept only if someone signs in from this chat while the turn runs, and
    // sends a message into it: their own note of that message would fail the same way.
  }
}

/** Whether the prompt `key`, typed under `mark`, still waits to be sent. */
const waits = (dataDir: string, key: TurnKey, mark: string | undefined): boolean =>
  spooled(dataDir).some((turn) => turn.key === key && turn.under === mark);

/** Runs one hook. Throws only on a file error, which the entry point counts. */
export function handle(input: HookInput, at: Context): Handled {
  const { env, home, now } = at;
  const dataDir = dataDirOf(env);
  // Nowhere to read the controls from, so capture is off.
  if (dataDir === undefined) return "done";
  const controls = readControls(dataDir);
  // Signed out is off too: a turn spooled with no grant would go to whoever signs in next.
  if (!controls.on || !signedIn(dataDir)) {
    if (!existsSync(dataDir)) return "done";
    // Removes the spool and every count, including counts left with no spool beside them.
    if (isOff(dataDir, controls) || !signedIn(dataDir)) deleteSpool(dataDir);
    // Kept, but no longer than any turn is.
    else enforceCaps(dataDir, now);
    // No send runs while capture is off, and what an off left here has its time too.
    pruneLedgers(dataDir, now);
    // Whoever signs in while its turn runs may send a message into it. Nothing is noted for someone who
    // never signed in here.
    if (signedInBefore(dataDir)) noteEarlier(dataDir, input, now);
    return "done";
  }
  // Read once, before the check: a turn checked under one sign-in never names a later one.
  const mark = signInMark(dataDir);
  // Another person may have signed in since this session began: nothing from it is theirs.
  if ("session" in input && !mayUseSignIn(dataDir, input.session, env, at.sessionStarted)) {
    noteEarlier(dataDir, input, now);
    return "done";
  }
  switch (input.kind) {
    case "subagent-reply":
      count(dataDir, "skipped_subagent");
      return "done";
    case "other-agent":
      count(dataDir, "skipped_unreadable");
      return "done";
    case "session-start": {
      const started = at.started ?? now;
      // A start before the line never counts, so it is not noted.
      if (host().attended(env) && toldBefore(dataDir, started)) {
        recordStart(dataDir, input.session, started);
      }
      return "done";
    }
    case "session-end":
      startSend(dataDir);
      return "done";
    case "prompt":
    case "reply": {
      {
        // Its turn was running when the session was forgotten, and may repeat what that took.
        if (input.kind === "reply" && wasForgotten(dataDir, input.session)) return "done";
        const verdict = decide(input, controls, env, home, now);
        if (!verdict.capture) {
          if (verdict.skip !== "off") count(dataDir, SKIP_COUNT[verdict.skip]);
          // The one reply may answer it beside a message that is kept. A subagent's prompt isn't in it.
          if (verdict.skip === "paused" || verdict.skip === "denied")
            noteEarlier(dataDir, input, now);
          return "done";
        }
        if (input.turn === undefined) {
          count(dataDir, "skipped_no_turn");
          return "done";
        }
        const role = input.kind === "prompt" ? "user" : "assistant";
        const { session, turn } = input;
        const asked = turnKey(session, turn, "user");
        // A message sent while the agent replies may share its turn (host.ts, promptsShareTurn).
        const running = role === "user" && wasAsked(dataDir, session, asked, mark);
        if (input.kind === "prompt") {
          // Nothing of a prompt that holds what others sent is kept, nor its turn's reply. One that
          // starts with another unknown tag keeps its reply: it may be code the person pasted.
          if (input.fromOthers === true) {
            noteEarlier(dataDir, input, now);
            count(dataDir, "skipped_injected");
            return "done";
          }
          noteAsked(dataDir, session, asked, mark);
        }
        // Its prompt was typed under another sign-in, or while capture was off: the reply may repeat
        // what another person said.
        else if (!wasAsked(dataDir, session, asked, mark) && !waits(dataDir, asked, mark))
          return "done";
        // Another person's message was sent into the turn since: one reply answers both.
        else if (beganEarlier(dataDir, session, asked, mark)) return "done";
        const cleaned = clean(input.text, role);
        // Only words a person typed start a turn. The agent's own notices come while one still runs, and
        // are "injected" or, with their block cut out, "empty".
        if (role === "user" && !running && (cleaned.kind === "keep" || cleaned.kind === "secret")) {
          clearForgotten(dataDir, session);
        }
        if (cleaned.kind === "secret") count(dataDir, "skipped_secret");
        if (cleaned.kind === "injected") count(dataDir, "skipped_injected");
        if (cleaned.kind === "empty") count(dataDir, "skipped_empty");
        if (cleaned.kind !== "keep") return "done";
        const context = mayCarryContext(dataDir, input.session, asked, role, at);
        // "ok" or "thanks" holds no fact to keep. Its reply is still spooled, and is sent alone,
        // since only a spooled prompt holds its reply back (send.ts heldKeys).
        if (role === "user" && isSmallTalk(cleaned.text)) {
          count(dataDir, "skipped_small_talk");
          return "small-talk";
        }
        if (cleaned.truncated) count(dataDir, "truncated");
        const kept: SpooledTurn = {
          key: turnKey(session, turn, role),
          role,
          text: cleaned.text,
          ...(context ? { context } : {}),
          // Kept with the turn while it waits, as places in its text, and deleted with it. An empty
          // list says the agent marks pastes and marked none here, no list that it can't be told.
          ...(context &&
          role === "user" &&
          host().marksPastes?.(env, cleaned.text, input.text) === true
            ? { pasted: cleaned.pasted ?? [] }
            : {}),
          at: now,
          ...(mark === undefined ? {} : { under: mark }),
          session: input.session,
          turn: input.turn,
          // Set: decide skips a turn with no folder.
          ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
        };
        let { key } = kept;
        if (role === "user" && host().promptsShareTurn === true) {
          key = spoolPrompt(
            dataDir,
            kept,
            (nth) => turnKey(session, turn, role, nth),
            (free, words) => claimKey(dataDir, session, free, words, mark),
            keysOf(dataDir, session, mark),
          );
        } else spool(dataDir, kept);
        // After the spool, so a key is in the ledger only once its turn could be sent.
        record(dataDir, input.session, key, mark);
        if (input.kind === "reply") startSend(dataDir);
        return "kept";
      }
    }
  }
}

/**
 * Writes whether capture is on, keeping the person's pause and lists. Writes nothing and answers
 * false when the file can't be read as controls, since writing over it would drop what they
 * exclude. Such a file already reads as off.
 */
export function setCapture(dataDir: string, on: boolean): boolean {
  const { exclusions } = readControls(dataDir);
  if (exclusions === undefined) return false;
  const { pausedUntil, pausedSession, deny, allow } = exclusions;
  const kept = {
    on,
    ...(pausedUntil === undefined ? {} : { paused_until: pausedUntil }),
    ...(pausedSession === undefined ? {} : { paused_session: pausedSession }),
    ...(deny.length === 0 ? {} : { deny }),
    ...(allow.length === 0 ? {} : { allow }),
  };
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const path = join(dataDir, CONFIG_FILE);
  // A link the person made stays one, so what they change in its target still holds.
  writeAtomic(existsSync(path) ? realpathSync(path) : path, `${JSON.stringify(kept)}\n`);
  return true;
}

/**
 * Turns capture off: the controls say off and the spool and counts are gone. The off command
 * calls disconnectCapture (account.ts), which also revokes the grant and deletes it and the
 * session ledger.
 */
export function turnOff(dataDir: string): void {
  let failed: { error: unknown } | undefined;
  try {
    // First, and apart from the controls file: the off holds even when that can't be written.
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    writeAtomic(join(dataDir, OFF_FILE), "");
  } catch (error) {
    failed = { error };
  }
  try {
    setCapture(dataDir, false);
  } catch (error) {
    failed ??= { error };
  } finally {
    // What waits to be sent goes even when the controls file can't be written.
    try {
      deleteSpool(dataDir);
    } finally {
      // Whatever became of the spool: once capture is on again, the person is told again.
      forgetTold(dataDir);
    }
  }
  if (failed !== undefined) throw failed.error;
}
