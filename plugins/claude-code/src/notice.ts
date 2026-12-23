// Telling a person who already had capture on what it now also sends (told.ts), once: from the
// hook of a prompt they typed in Claude Code's terminal, or in the answer of the command.
//
// Claude Code shows a hook's `systemMessage` to the person and doesn't give it to the agent (seen
// on 2.1.348 and 2.1.353). The VS Code panel was not run, so nothing is printed there.
//
// The mark is written only after the line is out, under a lock, so sessions that start together
// print it once. A process killed in between leaves no mark, and the line is printed again.

import { takeLock } from "./sender.ts";
import { canTell, markTold, readTold, toldLine } from "./told.ts";

const NOTICE_LOCK = "capture-context-told.lock";

export interface Notice {
  readonly line: string;
  /** Called once the line is out, or failed to go out. */
  readonly done: (shown: boolean) => void;
}

/** The line to print now, or undefined when they were told, or another process is telling them. */
export function claimNotice(dataDir: string): Notice | undefined {
  if (readTold(dataDir)) return undefined;
  const lock = takeLock(dataDir, Date.now(), NOTICE_LOCK);
  if (lock === undefined) return undefined;
  // Another process may have told them, or turned capture off, since this one looked.
  if (readTold(dataDir) || !canTell(dataDir)) {
    lock.release();
    return undefined;
  }
  return {
    line: toldLine(),
    done(shown) {
      try {
        if (shown) markTold(dataDir);
      } finally {
        lock.release();
      }
    },
  };
}
