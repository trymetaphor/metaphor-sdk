// The brief a session starts with: a few lines the server picks from the person's memory, kept
// in the recall cache (recall-cache.ts) so SessionStart adds them at once, with no network wait.
// The session's background hook (background.ts) fetches a newer one for the next session.
//
// The server chooses the lines; the plugin only asks and keeps the answer. Until the server has
// the route, it answers 404, which is kept as an empty brief and said to no one.

import { GrantStore, PRODUCTION_ORIGIN, request } from "./core.ts";
import {
  type AskContext,
  bounded,
  markRefused,
  recallOn,
  startRefresh,
  stillSignedIn,
  usableGrant,
  within,
} from "./recall.ts";
import { clearRecallContent, forgotSince, grantIdOf, putBrief } from "./recall-cache.ts";
import { dropLate } from "./recall-late.ts";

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

export type BriefOutcome = "kept" | "none" | "off" | "failed";

export interface BriefContext extends AskContext {
  /** Overrides BRIEF_MAX_MS, for tests. */
  readonly maxMs?: number;
}

/**
 * Fetches the brief for `project` and keeps it, while recall is on. A 404 is kept as an empty
 * brief. Never throws.
 */
export async function refreshBrief(project: string, context: BriefContext): Promise<BriefOutcome> {
  const { dataDir } = context;
  try {
    if (!recallOn(dataDir)) return "off";
    const startedAt = context.now;
    const origin = new URL(context.origin ?? PRODUCTION_ORIGIN).origin;
    const store = context.store ?? new GrantStore(dataDir, { slot: "recall" });
    const deadline = AbortSignal.timeout(context.maxMs ?? BRIEF_MAX_MS);
    const grant = await usableGrant(context, store, origin, deadline);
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
    if (answer === undefined) return "failed";
    if (answer.status === 401) {
      try {
        markRefused(dataDir, grant.accessToken);
      } catch {
        // Unmarked, the refresher renews it once it nears its end instead.
      }
      (context.startRefresh ?? startRefresh)(dataDir, context.env);
      return "failed";
    }
    let lines: string[] | undefined;
    if (answer.status === 404) lines = [];
    else if (answer.status === 200) lines = briefLinesOf(answer.json);
    if (lines === undefined) return "failed";
    if (!recallOn(dataDir)) return "off";
    // Signed out, or signed in as someone else, while the fetch was on its way.
    if (!(await stillSignedIn(context, grant))) return "failed";
    const kept = putBrief(dataDir, grantIdOf(grant), project, lines, context.now);
    // Recall turned off while the brief was kept: what was just written goes with the rest.
    if (!recallOn(dataDir)) {
      clearRecallContent(dataDir);
      dropLate(dataDir);
      return "off";
    }
    // The person forgot something since the fetch began: the brief may hold it.
    if (forgotSince(dataDir, startedAt)) {
      clearRecallContent(dataDir);
      dropLate(dataDir);
      return "failed";
    }
    // The sign-in changed as the brief was kept: it belongs to the account that asked.
    if (!(await stillSignedIn(context, grant))) {
      clearRecallContent(dataDir);
      dropLate(dataDir);
      return "failed";
    }
    if (!kept) return "failed";
    return lines.length === 0 ? "none" : "kept";
  } catch {
    return "failed";
  }
}
