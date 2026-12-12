// What `/metaphor:capture` does with its words: capture's controls, or recall's after `recall`.
// command-main.ts is the program around it; this part is kept apart so tests can run it.

import { runCommand } from "./command.ts";
import type { Fetch, GrantStore, SessionId } from "./core.ts";
import { runRecallCommand } from "./recall-command.ts";
import { forgotten, PROMPT_BUDGET_MS } from "./recall-hook.ts";

/** Capture's controls that sign out or forget, after which no cached memory line is kept. */
const CLEARING: ReadonlySet<string> = new Set(["off", "forget-session"]);

export interface ControlsContext {
  readonly dataDir: string;
  readonly session: SessionId | undefined;
  /** Capture's sign-in. */
  readonly store: GrantStore;
  /** Recall's sign-in. */
  readonly recallStore: GrantStore;
  /** The clock; Date.now unless given. */
  readonly now?: () => number;
  readonly fetch?: Fetch;
}

/** Runs the controls `words` name and says what they did. May throw; the caller answers it. */
export async function runControls(
  words: readonly string[],
  context: ControlsContext,
): Promise<string> {
  const { dataDir } = context;
  const [verb = "", ...rest] = words.filter((word) => word.length > 0);
  const named = verb.toLowerCase();
  if (named === "recall") {
    return await runRecallCommand(rest, {
      dataDir,
      store: context.recallStore,
      carriedAfterMs: PROMPT_BUDGET_MS,
      ...(context.now === undefined ? {} : { now: context.now }),
      ...(context.fetch === undefined ? {} : { fetch: context.fetch }),
    });
  }
  // First, so a forget that fails part way still leaves nothing cached that it meant to remove.
  if (CLEARING.has(named)) forgotten(dataDir, (context.now ?? Date.now)());
  return await runCommand([...words], {
    dataDir,
    session: context.session,
    store: context.store,
    ...(context.now === undefined ? {} : { now: context.now }),
    ...(context.fetch === undefined ? {} : { fetch: context.fetch }),
  });
}
