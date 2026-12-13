// Recall in Claude Code's hooks: what a session starts with, what a prompt gets, and what is
// cleared when a session ends or the person forgets something.
//
// Nothing here waits on the network past PROMPT_DEADLINE_MS, or answers past PROMPT_BUDGET_MS,
// and nothing here starts a process. SessionStart reads only local files: the brief comes from
// the cache, and the session's background hook fetches a newer one for the next session
// (background.ts). A prompt's recall counts its deadline from the process's start, so Node's boot
// and capture's work count too. A recall that misses it adds nothing now: the prompt's background
// hook asks again where no prompt waits, and what it brings back is added to the next prompt
// (recall-late.ts).
//
// The person sees none of it. What a hook adds goes in Claude Code's additionalContext, which the
// interface doesn't show as a message, and no hook prints anything else.

import { join } from "node:path";
import type { HookName, HookOutcome } from "@metaphorlabs/contract/hooks";
import { BRIEF_CHARS, BRIEF_NOTE } from "./brief.ts";
import type { Fetch, GrantStore, SessionId } from "./core.ts";
import { recordHookRun, takeHookStats, wholeOf } from "./hook-stats.ts";
import { host } from "./host.ts";
import type { PromptId, SessionSource } from "./payload.ts";
import {
  addedBefore,
  blockOf,
  dropCache,
  marked,
  noteAdded,
  pick,
  RECALL_CACHE_DIR,
  type RecallResult,
  recallAllowed,
  recallOn,
  recallWith,
  type StartRefresh,
  type Trace,
} from "./recall.ts";
import {
  clearRecallContent,
  dropCarry,
  LATE_DIR,
  noteForget,
  projectIdOf,
  readBrief,
  removeCached,
  takeCarry,
} from "./recall-cache.ts";
import { claimLate, dropLate, newLateToken, noteTurn } from "./recall-late.ts";
import { sessionContextOf } from "./session-context.ts";
import { isSmallTalk } from "./small-talk.ts";
import { PLUGIN_VERSION } from "./version.ts";

type Env = Readonly<Record<string, string | undefined>>;

/** The most time the prompt hook may take, from its process's start to its answer. */
export const PROMPT_BUDGET_MS = 300;

/**
 * What the hook keeps of its budget once recall stops waiting: for writing the cache and its word
 * to the background hook (recall-late.ts), and for its answer. Nothing it does then waits on the
 * network or another process.
 */
export const RESERVE_MS = 60;

/** When a prompt's recall stops waiting, from the hook process's start. */
export const PROMPT_DEADLINE_MS = PROMPT_BUDGET_MS - RESERVE_MS;

export interface HookContext {
  readonly dataDir: string;
  /** The hook's environment, with CLAUDE_PLUGIN_DATA naming dataDir. */
  readonly env: Env;
  readonly home: string;
  readonly now: number;
  /** A monotonic clock in milliseconds; performance.now, which counts from the process's start. */
  readonly clock?: () => number;
  /** When the hook process started, by `clock`: 0 for performance.now. */
  readonly startedAt?: number;
  /** Overrides PROMPT_DEADLINE_MS. */
  readonly deadlineMs?: number;
  readonly fetch?: Fetch;
  readonly store?: GrantStore;
  readonly origin?: string;
  readonly startRefresh?: StartRefresh;
  readonly trace?: Trace;
}

/**
 * What a session starts with: which of capture and recall run in it, and the cached brief. Undefined
 * when recall may not run here. Reads local files only.
 */
export function sessionStart(
  input: {
    readonly session: SessionId;
    readonly cwd: string | undefined;
    readonly source: SessionSource;
  },
  context: HookContext,
): string | undefined {
  const { dataDir, now } = context;
  // After a clear or a compaction the model no longer holds the lines added before, so they may
  // be added again.
  if (input.source === "clear" || input.source === "compact") dropCache(dataDir, input.session);
  if (!recallAllowed(context, input.session, input.cwd) || input.cwd === undefined) {
    return undefined;
  }
  const brief = readBrief(dataDir, projectIdOf(input.cwd), now);
  const parts: string[] = [];
  const said = sessionContextOf(dataDir);
  if (said !== undefined) parts.push(said);
  let lines = 0;
  if (brief !== undefined && brief.lines.length > 0) {
    const picked = pick(brief.lines, addedBefore(dataDir, input.session), BRIEF_CHARS, BRIEF_NOTE);
    if (picked.lines.length > 0) {
      noteAdded(dataDir, input.session, picked.hashes);
      parts.push(blockOf(picked.lines, BRIEF_NOTE));
      lines = picked.lines.length;
    }
  }
  const text = parts.length === 0 ? undefined : parts.join("\n\n");
  countRun(context, "session-start", lines > 0 ? "cached" : "nothing", lines, text);
  return text;
}

/**
 * Counts one run of a recall hook in the machine's log (hook-stats.ts): its time from the hook
 * process's start, and the lines and characters it added. Recall is checked again here: it may
 * have been turned off while the hook waited on the network.
 */
function countRun(
  context: HookContext,
  hook: HookName,
  outcome: HookOutcome,
  lines: number,
  text: string | undefined,
): void {
  if (!recallOn(context.dataDir)) return;
  const clock = context.clock ?? (() => performance.now());
  recordHookRun(context.dataDir, {
    hook,
    outcome,
    ms: wholeOf(clock() - (context.startedAt ?? 0)),
    lines,
    // Code points, as the contract counts a memory's characters.
    chars: text === undefined ? 0 : Array.from(text).length,
  });
}

/**
 * Recalls for a prompt within PROMPT_DEADLINE_MS of the process's start, with the lines a late
 * recall carried from the prompt before. Before it returns, it leaves its word on `turn` for the
 * prompt's background hook: the late recall to run, if any, and whether recall's sign-in needs
 * renewing. A prompt with no turn ID gets no late recall. Never throws.
 */
export async function promptRecall(
  prompt: {
    readonly session: SessionId;
    readonly turn: PromptId | undefined;
    readonly cwd: string | undefined;
    readonly text: string;
  },
  context: HookContext,
): Promise<RecallResult> {
  const { dataDir, env, now } = context;
  const { turn } = prompt;
  // One key for the prompt's recall and the late recall that may finish it.
  const key = turn === undefined ? undefined : newLateToken();
  let token: string | undefined;
  let refresh = false;
  // A newer prompt ends the session's late recall: its lines were for an older prompt. Released
  // before the carry is taken, so lines it kept before now still reach this prompt.
  releaseLate(dataDir, prompt.session);
  const carried = takeCarry(dataDir, prompt.session, now);
  marked(context.trace, "carried");
  const result = await recallWith(prompt, {
    dataDir,
    env,
    home: context.home,
    now,
    clock: context.clock ?? (() => performance.now()),
    startedAt: context.startedAt ?? 0,
    deadlineMs: context.deadlineMs ?? PROMPT_DEADLINE_MS,
    carried,
    skip: isSmallTalk,
    onLate: () => {
      if (key === undefined) return false;
      token = claimLate(dataDir, prompt.session, key);
      return token !== undefined;
    },
    ...(key === undefined ? {} : { requestKey: key }),
    hookStats: () => takeHookStats(dataDir, host().client, PLUGIN_VERSION),
    // With a turn ID, the background hook renews the sign-in; without one, the refresher starts.
    ...(turn !== undefined
      ? {
          startRefresh: () => {
            refresh = true;
          },
        }
      : context.startRefresh === undefined
        ? {}
        : { startRefresh: context.startRefresh }),
    ...(context.fetch === undefined ? {} : { fetch: context.fetch }),
    ...(context.store === undefined ? {} : { store: context.store }),
    ...(context.origin === undefined ? {} : { origin: context.origin }),
    ...(context.trace === undefined ? {} : { trace: context.trace }),
  });
  if (result.outcome !== "off") {
    countRun(context, "prompt", result.outcome, result.lines, result.block);
    marked(context.trace, "counted");
  }
  if (turn !== undefined && result.outcome !== "off") {
    try {
      noteTurn(dataDir, prompt.session, turn, { token, refresh });
    } catch {
      // Unsaid, the background hook waits its bound and exits; the question may be asked again.
    }
    marked(context.trace, "noted");
  }
  return result;
}

/** Stops the session's late recall: with its token gone it keeps nothing. */
function releaseLate(dataDir: string, session: SessionId): void {
  removeCached(join(dataDir, RECALL_CACHE_DIR, LATE_DIR, session));
}

/** Clears what a session kept when it ends: its added lines, carried lines and late recall. */
export function endSession(dataDir: string, session: SessionId): void {
  dropLate(dataDir, session);
  dropCarry(dataDir, session);
  dropCache(dataDir, session);
}

/**
 * Clears every cached memory line after the person forgot something, and stops every late recall
 * and brief fetch under way, so nothing forgotten is added again from the cache.
 */
export function forgotten(dataDir: string, now: number): void {
  noteForget(dataDir, now);
  dropLate(dataDir);
  clearRecallContent(dataDir);
}
