// The brief a session starts with: a few lines the server picks from the person's memory, kept
// in the recall cache (recall-cache.ts) so SessionStart adds them at once, with no network wait.
// The session's background hook (background.ts) fetches a newer one for the next session.
//
// The server chooses the lines; the plugin only asks and keeps the answer. Until the server has
// the route, it answers 404, which is kept as an empty brief and said to no one.
//
// The server gives one brief for a sign-in, so it is kept for the sign-in, not for a project:
// every folder a session starts in shows it. `recall allow` fetches one as it signs in
// (recall-command.ts), so even the first session after it starts with lines. A fetch that fails
// is noted, so a session start that added nothing can say why (recall-hook.ts).

import { BRIEF_OUTCOMES_FIELD, BRIEF_OUTCOMES_SET } from "@metaphorlabs/contract/hooks";
import { type Grant, GrantStore, PRODUCTION_ORIGIN, request } from "./core.ts";
import {
  type AskContext,
  bounded,
  erasedOf,
  markRefused,
  recallOn,
  signInNow,
  startRefresh,
  usableGrant,
  within,
} from "./recall.ts";
import {
  clearRecallContent,
  currentGrantId,
  type ForgetMark,
  forgetMark,
  forgotSince,
  grantIdOf,
  noteBriefFailed,
  noteFirstGrantId,
  noteSaysWhy,
  putBrief,
} from "./recall-cache.ts";
import { dropLate, erased } from "./recall-late.ts";

export { erasedOf };

/** Where the server serves the brief, on the MCP host. */
export const BRIEF_PATH = "/recall/brief";
/** The longest a brief fetch runs. */
export const BRIEF_MAX_MS = 60_000;
/** A brief fetched more recently than this is not fetched again when a session starts. */
export const BRIEF_FRESH_MS = 5 * 60 * 1000;
/** The most characters of brief a session starts with, its block's tags and note included. */
export const BRIEF_CHARS = 800;
/** What the brief's block says of where its lines came from. */
export const BRIEF_NOTE = "Recalled from the person's Metaphor memory when this session started.";

/** The memory lines of a brief answer, or undefined when it is not one. */
export function briefLinesOf(json: unknown): string[] | undefined {
  if (typeof json !== "object" || json === null || Array.isArray(json)) return undefined;
  const lines: unknown = Reflect.get(json, "lines");
  if (!Array.isArray(lines)) return undefined;
  const kept: string[] = [];
  for (const line of lines) {
    if (typeof line !== "string") return undefined;
    if (line.startsWith("- ")) kept.push(line);
  }
  return kept;
}

/** Whether the cache serves `grant`'s sign-in: only then is anything kept or cleared for it. */
function serves(dataDir: string, grant: Grant): boolean {
  return currentGrantId(dataDir) === grantIdOf(grant);
}

/** Whether a brief answer says its server reads the `empty` and `uncached` outcomes. */
export function saysWhyOf(json: unknown): boolean {
  if (typeof json !== "object" || json === null || Array.isArray(json)) return false;
  const set: unknown = Reflect.get(json, BRIEF_OUTCOMES_FIELD);
  return typeof set === "number" && Number.isSafeInteger(set) && set >= BRIEF_OUTCOMES_SET;
}

export type BriefOutcome = "kept" | "none" | "off" | "failed";

export interface BriefContext extends AskContext {
  /** Overrides BRIEF_MAX_MS, for tests. */
  readonly maxMs?: number;
}

/**
 * Fetches the sign-in's brief and keeps it, while recall is on. A 404 is kept as an empty brief.
 * A fetch that fails (no usable sign-in, no answer in time, a refusal or an answer that is not a
 * brief) is noted while recall is on (noteBriefFailed). Never throws.
 */
export async function refreshBrief(context: BriefContext): Promise<BriefOutcome> {
  const { dataDir } = context;
  // Read before the ask: a forget since then drops what it brings back.
  let mark: ForgetMark | undefined;
  // Every wait, the store's reads included, ends by the cap: `recall allow` waits on this.
  const deadline = AbortSignal.timeout(context.maxMs ?? BRIEF_MAX_MS);
  const now = (grant: Grant) => signInNow(context, grant, deadline);
  // What this fetch kept is cleared only while the cache still serves its sign-in: a newer
  // sign-in's lines are never this fetch's to clear.
  /**
   * The fetch under `grant` failed: noted, so a session start that added nothing can say why.
   * Only while that sign-in is still the one the cache serves and nothing was forgotten since the
   * fetch began: a note outlives neither a sign-out nor a forget.
   */
  const failed = async (grant: Grant): Promise<BriefOutcome> => {
    try {
      if (
        recallOn(dataDir) &&
        !forgotSince(dataDir, mark) &&
        serves(dataDir, grant) &&
        // A read the cap cut short still notes: the cache serves the sign-in, and a new one
        // notes itself (`recall allow`), a sign-out clears it, so the note can't be another's.
        (await now(grant)) !== "other" &&
        serves(dataDir, grant)
      ) {
        noteBriefFailed(dataDir, context.now);
      }
    } catch {
      // Unnoted, the next session start says `uncached` or `nothing` in place of `failed`.
    }
    return "failed";
  };
  try {
    if (!recallOn(dataDir)) return "off";
    mark = forgetMark(dataDir);
    if (mark === undefined) return "failed";
    const origin = new URL(context.origin ?? PRODUCTION_ORIGIN).origin;
    const store = context.store ?? new GrantStore(dataDir, { slot: "recall" });
    const grant = await usableGrant(context, store, origin, deadline);
    // No sign-in to fetch under: nothing to note, as after a sign-out.
    if (grant === undefined) return "failed";
    const answer = await within(
      request(bounded(context.fetch ?? fetch, deadline), new URL(BRIEF_PATH, origin), {
        method: "POST",
        headers: {
          authorization: `Bearer ${grant.accessToken}`,
          "content-type": "application/json",
        },
        body: "{}",
      }),
      deadline,
    );
    if (answer === undefined) return await failed(grant);
    if (answer.status === 401) {
      try {
        markRefused(dataDir, grant.accessToken);
      } catch {
        // Unmarked, the refresher renews it once it nears its end instead.
      }
      (context.startRefresh ?? startRefresh)(dataDir, context.env);
      return await failed(grant);
    }
    // The person was erased: nothing kept for them is shown again, not for the brief's week.
    if (erasedOf(answer.json)) {
      erased(dataDir, grantIdOf(grant));
      return "failed";
    }
    let lines: string[] | undefined;
    if (answer.status === 404) lines = [];
    else if (answer.status === 200) lines = briefLinesOf(answer.json);
    if (lines === undefined) return await failed(grant);
    const says = answer.status === 200 && saysWhyOf(answer.json);
    // A brief that doesn't say its server reads why a start added nothing ends the note at once,
    // kept or not: that server, a rollback's say, counts them as dropped.
    if (!says && serves(dataDir, grant)) noteSaysWhy(dataDir, false);
    if (!recallOn(dataDir)) return "off";
    // Signed out, or signed in as someone else, while the fetch was on its way.
    if ((await now(grant)) !== "same") return "failed";
    // Kept only for the sign-in the cache serves (putBrief): a fetch under an earlier sign-in,
    // whose store read came back late, never takes the cache from a newer one. One left un-noted
    // by a release before is noted now, as the store has just named it.
    noteFirstGrantId(dataDir, grantIdOf(grant));
    const kept = putBrief(dataDir, grantIdOf(grant), lines, context.now, mark);
    if (kept) noteSaysWhy(dataDir, says);
    // Recall turned off while the brief was kept: what was just written goes with the rest.
    if (!recallOn(dataDir)) {
      clearRecallContent(dataDir);
      dropLate(dataDir);
      return "off";
    }
    // The person forgot something since the fetch began: the brief may hold it.
    if (forgotSince(dataDir, mark)) {
      if (serves(dataDir, grant)) {
        clearRecallContent(dataDir, true);
        dropLate(dataDir);
      }
      return "failed";
    }
    // The sign-in changed as the brief was kept: it belongs to the account that asked. Only a
    // store that says so clears it: a read the cap cut short leaves the sign-in and its brief,
    // which a new sign-in's `recall allow` or a sign-out clears itself.
    if ((await now(grant)) === "other") {
      if (serves(dataDir, grant)) {
        clearRecallContent(dataDir);
        dropLate(dataDir);
      }
      return "failed";
    }
    if (!kept) return "failed";
    return lines.length === 0 ? "none" : "kept";
  } catch {
    return "failed";
  }
}
