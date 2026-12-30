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
import { record, recordStart, recordTold, startedAt, wasTold } from "./ledger.ts";
import type { HookInput, SessionId } from "./payload.ts";
import { CONFIG_FILE, decide, OFF_FILE, readControls, type Skip, signedIn } from "./policy.ts";
import { startSend } from "./send.ts";
import { mayUseSignIn, signInMark } from "./signed-in-since.ts";
import { isSmallTalk } from "./small-talk.ts";
import { type Count, count, deleteSpool, spool, writeAtomic } from "./spool.ts";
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

/** Runs one hook. Throws only on a file error, which the entry point counts. */
export function handle(input: HookInput, at: Context): Handled {
  const { env, home, now } = at;
  const dataDir = dataDirOf(env);
  // Nowhere to read the controls from, so capture is off.
  if (dataDir === undefined) return "done";
  const controls = readControls(dataDir);
  // Signed out is off too: a turn spooled with no grant would go to whoever signs in next.
  if (!controls.on || !signedIn(dataDir)) {
    // Removes the spool and every count, including counts left with no spool beside them.
    if (existsSync(dataDir)) deleteSpool(dataDir);
    return "done";
  }
  // Read once, before the check: a turn checked under one sign-in never names a later one.
  const mark = signInMark(dataDir);
  // Another person may have signed in since this session began: nothing from it is theirs.
  if ("session" in input && !mayUseSignIn(dataDir, input.session, env)) return "done";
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
      const verdict = decide(input, controls, env, home, now);
      if (!verdict.capture) {
        if (verdict.skip !== "off") count(dataDir, SKIP_COUNT[verdict.skip]);
        return "done";
      }
      if (input.turn === undefined) {
        count(dataDir, "skipped_no_turn");
        return "done";
      }
      const role = input.kind === "prompt" ? "user" : "assistant";
      const key = turnKey(input.session, input.turn, role);
      const cleaned = clean(input.text, role);
      if (cleaned.kind === "secret") count(dataDir, "skipped_secret");
      if (cleaned.kind === "injected") count(dataDir, "skipped_injected");
      if (cleaned.kind === "empty") count(dataDir, "skipped_empty");
      if (cleaned.kind !== "keep") return "done";
      const prompt = turnKey(input.session, input.turn, "user");
      const context = mayCarryContext(dataDir, input.session, prompt, role, at);
      // "ok" or "thanks" holds no fact to keep. Its reply is still spooled, and is sent alone,
      // since only a spooled prompt holds its reply back (send.ts heldKeys).
      if (role === "user" && isSmallTalk(cleaned.text)) {
        count(dataDir, "skipped_small_talk");
        return "small-talk";
      }
      if (cleaned.truncated) count(dataDir, "truncated");
      spool(dataDir, {
        key,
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
      });
      // After the spool, so a key is in the ledger only once its turn could be sent.
      record(dataDir, input.session, key, mark);
      if (input.kind === "reply") startSend(dataDir);
      return "kept";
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
