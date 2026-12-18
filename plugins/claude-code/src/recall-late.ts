// Late recall: a prompt's recall that missed the hook's deadline goes on in the prompt's
// background hook (background.ts), and what it brings back is added to the session's next prompt
// (recall-cache.ts, carry).
//
// Claude Code runs two hooks for each prompt, side by side, and gives both the same input. The
// prompt hook answers within its budget. The background hook is `async`, so no prompt waits on it.
// Before it exits, the prompt hook leaves its word on the prompt in late/<session>.turn: the
// prompt's turn ID, then the late recall's token, or "-" when none is needed. The background hook
// waits up to VERDICT_WAIT_MS for the word on its own turn, and goes on only with a token. A prompt
// hook killed before it wrote one leaves the background hook nothing to do, and it exits.
//
// The question comes from the background hook's own input, so no prompt text is written to disk.
// Each session has one late recall at a time: the prompt hook writes a new token in late/<session>
// before it names it, so the newest late prompt's token is the one there, and an older recall that
// sees the token change stops at once and keeps nothing. Each runs for LATE_MAX_MS at most, long
// enough for a space that is starting (about 2.5 minutes cold) to answer.

import { randomBytes } from "node:crypto";
import { join } from "node:path";
import type { SessionId } from "./core.ts";
import type { PromptId } from "./payload.ts";
import { PROMPT_BUDGET_MS, VERDICT_ROOM_MS } from "./prompt-wait.ts";
import { type AskContext, ask, RECALL_CACHE_DIR, recallOn, stillSignedIn } from "./recall.ts";
import {
  clearRecallContent,
  dropCarry,
  forgotSince,
  grantIdOf,
  LATE_DIR,
  lateDir,
  putCarry,
  readCacheText,
  removeCached,
  useGrantId,
  writeCacheText,
} from "./recall-cache.ts";

/** The longest a late recall runs. */
export const LATE_MAX_MS = 3 * 60 * 1000;
/** How often a late recall checks it is still the session's newest. */
export const LATE_CHECK_MS = 200;
/**
 * How long the background hook waits for the prompt hook's word on its turn: the prompt hook's
 * budget, and room for a loaded machine.
 */
export const VERDICT_WAIT_MS = PROMPT_BUDGET_MS + VERDICT_ROOM_MS;
/** How often the background hook looks for that word. */
export const VERDICT_POLL_MS = 20;

const SESSION = /^[A-Za-z0-9_-]{1,128}$/;
const TOKEN = /^[0-9a-f]{32}$/;
const TURN = /^[A-Za-z0-9_-]{1,128}$/;
/** The suffix of the file holding the prompt hook's word on a session's last prompt. */
export const TURN_SUFFIX = ".turn";

/** What a late recall needs: its session, its question and its token in late/<session>. */
export interface LateRequest {
  readonly session: SessionId;
  readonly question: string;
  /** This recall's token in late/<session>: random, and no part of the question. */
  readonly token: string;
}

/**
 * The prompt hook's word on its turn: `token` names the late recall to run, and undefined says
 * none is needed. `refresh` asks the background hook to renew recall's sign-in.
 */
export interface Verdict {
  readonly token: string | undefined;
  readonly refresh: boolean;
}

/** A new late recall token: 32 random hex digits, also its recall's Idempotency-Key. */
export function newLateToken(): string {
  return randomBytes(16).toString("hex");
}

/**
 * Makes `token` the session's newest late recall, so any older one stops. Undefined when the
 * folder can't be used or the token is not one. The token is not named for any turn until
 * noteTurn writes it.
 */
export function claimLate(
  dataDir: string,
  session: SessionId,
  token: string = newLateToken(),
): string | undefined {
  if (!SESSION.test(session) || !TOKEN.test(token)) return undefined;
  const dir = lateDir(dataDir);
  if (dir === undefined) return undefined;
  return writeCacheText(dir, session, token, false) ? token : undefined;
}

/**
 * Stops the session's late recall and drops its verdict, or every session's without `session`.
 * With its claim gone a late recall keeps nothing. Not part of clearRecallContent: a late recall
 * clears the cache itself when its grant changes (useGrantId), and would end its own claim.
 */
export function dropLate(dataDir: string, session?: SessionId): void {
  const dir = join(dataDir, RECALL_CACHE_DIR, LATE_DIR);
  if (session === undefined) {
    removeCached(dir);
    return;
  }
  removeCached(join(dir, session));
  removeCached(join(dir, `${session}${TURN_SUFFIX}`));
}

/** Leaves the prompt hook's word on `turn` for its background hook. False when it couldn't. */
export function noteTurn(
  dataDir: string,
  session: SessionId,
  turn: PromptId,
  verdict: Verdict,
): boolean {
  if (!SESSION.test(session) || !TURN.test(turn)) return false;
  if (verdict.token !== undefined && !TOKEN.test(verdict.token)) return false;
  const dir = lateDir(dataDir);
  if (dir === undefined) return false;
  const text = `${turn} ${verdict.token ?? "-"} ${verdict.refresh ? "refresh" : "-"}`;
  return writeCacheText(dir, `${session}${TURN_SUFFIX}`, text, false);
}

/** The word on `turn` in `text`, or undefined when `text` is about another turn or not a word. */
export function verdictOf(text: string, turn: PromptId): Verdict | undefined {
  const [named, token, refresh, ...rest] = text.trim().split(" ");
  if (rest.length > 0 || named !== turn) return undefined;
  if (token === undefined || (token !== "-" && !TOKEN.test(token))) return undefined;
  if (refresh !== "refresh" && refresh !== "-") return undefined;
  return { token: token === "-" ? undefined : token, refresh: refresh === "refresh" };
}

export interface VerdictWait {
  /** Overrides VERDICT_WAIT_MS and VERDICT_POLL_MS, for tests. */
  readonly waitMs?: number;
  readonly pollMs?: number;
}

/**
 * Waits for the prompt hook's word on `turn`, for VERDICT_WAIT_MS at most. Undefined when none
 * came: the prompt hook didn't run recall, or ended before it could say. Never throws.
 */
export async function awaitVerdict(
  dataDir: string,
  session: SessionId,
  turn: PromptId,
  wait: VerdictWait = {},
): Promise<Verdict | undefined> {
  if (!SESSION.test(session) || !TURN.test(turn)) return undefined;
  const dir = lateDir(dataDir);
  if (dir === undefined) return undefined;
  const path = join(dir, `${session}${TURN_SUFFIX}`);
  const until = performance.now() + (wait.waitMs ?? VERDICT_WAIT_MS);
  const poll = wait.pollMs ?? VERDICT_POLL_MS;
  for (;;) {
    const text = readCacheText(path);
    const verdict = text === undefined ? undefined : verdictOf(text, turn);
    if (verdict !== undefined) return verdict;
    const left = until - performance.now();
    if (left <= 0) return undefined;
    await new Promise((resolve) => setTimeout(resolve, Math.min(poll, left)));
  }
}

export interface LateContext extends AskContext {
  /** Milliseconds since the epoch, as time passes. */
  readonly clock?: () => number;
  /** Overrides LATE_MAX_MS and LATE_CHECK_MS, for tests. */
  readonly maxMs?: number;
  readonly checkMs?: number;
}

export type LateOutcome = "kept" | "nothing" | "replaced" | "off" | "failed";

/**
 * Asks `request.question` and keeps what comes back for the session's next prompt, while it is
 * the session's newest late recall and recall is still on. Never throws.
 */
export async function runLate(request: LateRequest, context: LateContext): Promise<LateOutcome> {
  const { dataDir } = context;
  const clock = context.clock ?? Date.now;
  const startedAt = clock();
  const dir = lateDir(dataDir);
  if (dir === undefined) return "failed";
  const tokenPath = join(dir, request.session);
  const mine = (): boolean => readCacheText(tokenPath)?.trim() === request.token;
  if (!mine()) return "replaced";

  const replaced = new AbortController();
  const late = AbortSignal.timeout(context.maxMs ?? LATE_MAX_MS);
  const timer = setInterval(() => {
    if (!mine()) replaced.abort();
  }, context.checkMs ?? LATE_CHECK_MS);
  try {
    const signal = AbortSignal.any([replaced.signal, late]);
    const got = await ask(
      request.question,
      { ...context, now: clock(), requestKey: request.token },
      signal,
      late,
    );
    if (!mine()) return "replaced";
    if (!recallOn(dataDir)) return "off";
    if (got.kind !== "answered") return "failed";
    if (got.lines.length === 0) return "nothing";
    // Signed out, or signed in as someone else, while the recall was on its way.
    if (!(await stillSignedIn(context, got.grant))) return "replaced";
    const gid = grantIdOf(got.grant);
    if (!useGrantId(dataDir, gid)) return "failed";
    const kept = putCarry(dataDir, request.session, gid, got.lines, clock());
    // Recall turned off while the lines were kept: what was just written goes with the rest.
    if (!recallOn(dataDir)) {
      clearRecallContent(dataDir);
      return "off";
    }
    // The person forgot something, or a newer prompt took over, since this recall asked: the
    // lines may hold what was forgotten, or no longer bear on the next prompt.
    if (forgotSince(dataDir, startedAt)) {
      dropCarry(dataDir, request.session);
      return "replaced";
    }
    if (!mine()) {
      dropCarry(dataDir, request.session);
      return "replaced";
    }
    // The sign-in changed as the lines were kept: they belong to the account that asked.
    if (!(await stillSignedIn(context, got.grant))) {
      clearRecallContent(dataDir);
      return "replaced";
    }
    return kept ? "kept" : "failed";
  } catch {
    return "failed";
  } finally {
    clearInterval(timer);
    if (mine()) removeCached(tokenPath);
  }
}
