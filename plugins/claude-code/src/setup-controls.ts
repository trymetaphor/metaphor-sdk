// What `/metaphor:setup` prints for its program's arguments (setup-main.ts), kept apart so tests
// can run it. The person's words come from the hook that kept them (typed.ts), as capture's do.

import { mayBeRead } from "./attended.ts";
import {
  argsOf,
  failedText,
  noDataText,
  standing,
  tooLong,
  tooLongText,
  unreadText,
} from "./command.ts";
import { GrantStore, type Slot } from "./core.ts";
import type { Notice } from "./notice.ts";
import { recallStanding } from "./recall-command.ts";
import { notKnown, runSetupCommand, type SetupContext } from "./setup-command.ts";
import { NOT_OFFERED, setupOffered } from "./setup-line.ts";
import { dropTyped, takeTyped } from "./typed.ts";

type Part = Pick<SetupContext, "origin" | "fetch" | "open" | "listen" | "now" | "sleep">;

/**
 * An unexpected error prints a fixed line, never its message, which could hold a path. `part`
 * stands in for this machine's network, browser and clock in tests.
 */
export async function setupOutput(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  onNotice?: (notice: Notice) => void,
  storeOf: (dataDir: string, slot: Slot) => GrantStore = (dataDir, slot) =>
    new GrantStore(dataDir, { slot }),
  part: Part = {},
): Promise<string> {
  const { dataDir, session, typed, words } = argsOf(argv, env);
  if (!setupOffered()) {
    // The hook keeps none of its words here. One from before an update may have.
    if (dataDir !== undefined && session !== undefined) dropTyped(dataDir, session);
    return NOT_OFFERED;
  }
  if (dataDir === undefined) return noDataText();
  // With no words, setup opens the sign-in page. Words given in the wrong place are dropped by
  // argsOf, so an `off` among them must not end up there.
  if (!typed && !argv.includes("--")) return notKnown();
  const stands = (): string => `${standing(dataDir)} ${recallStanding(dataDir)}`;
  try {
    let request = words;
    if (typed) {
      const now = (part.now ?? Date.now)();
      const kept =
        session === undefined ? { kind: "missing" as const } : takeTyped(dataDir, session, now);
      if (kept.kind === "missing") return unreadText(stands());
      if (kept.kind === "too-long") return tooLongText(stands());
      request = kept.words;
    }
    if (tooLong(request)) return tooLongText(stands());
    return await runSetupCommand(request, {
      ...part,
      dataDir,
      session,
      storeOf: (slot) => storeOf(dataDir, slot),
      env,
      ...(onNotice === undefined || !mayBeRead(env) ? {} : { onNotice }),
    });
  } catch (error) {
    return failedText(dataDir, recallStanding(dataDir), error);
  }
}
