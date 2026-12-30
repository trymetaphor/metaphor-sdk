// Telling a person who already had capture on what it now also sends (told.ts), once: from the
// hook of a prompt they typed in Claude Code's terminal, or in the answer of the command.
//
// Claude Code shows a hook's `systemMessage` to the person and doesn't give it to the agent (seen
// on 2.1.348 and 2.1.353). The VS Code panel was not run, so nothing is printed there.
//
// The mark is written only after the line is out, under a lock, so sessions that start together
// print it once. A process killed in between leaves no mark, and the line is printed again.
//
// The other line says that captured turns were deleted here unsent (spool.ts). The command says it
// whenever there are any. A prompt's hook says it at most once a day, since a full spool drops one
// with every message.

import { lstatSync } from "node:fs";
import { join } from "node:path";
import { host } from "./host.ts";
import { takeLock } from "./sender.ts";
import {
  clearDropped,
  type Dropped,
  MAX_SPOOL_AGE_MS,
  MAX_SPOOL_BYTES,
  MAX_SPOOL_TURNS,
  readDropped,
  writeAtomic,
} from "./spool.ts";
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

const DROPPED_LOCK = "dropped-told.lock";
/** Written when a prompt's hook has told the person of drops; its time is when. */
export const DROPPED_TOLD_FILE = "dropped-told";
const DROPPED_QUIET_MS = 24 * 60 * 60 * 1000;

const captured = (n: number) => `${n} captured ${n === 1 ? "turn was" : "turns were"}`;

function droppedText({ unsent, refused }: Dropped): string | undefined {
  const lines: string[] = [];
  if (unsent > 0) {
    lines.push(
      `${captured(unsent)} deleted here before Metaphor took ${unsent === 1 ? "it" : "them"}. Turns wait at most ${MAX_SPOOL_AGE_MS / 86_400_000} days, and at most ${MAX_SPOOL_TURNS.toLocaleString("en")} of them or ${MAX_SPOOL_BYTES / (1024 * 1024)} MB.`,
    );
  }
  if (refused > 0) {
    lines.push(
      `${captured(refused)} refused by Metaphor, so ${refused === 1 ? "it isn't" : "they aren't"} saved.`,
    );
  }
  return lines.length === 0 ? undefined : lines.join(" ");
}

/** The line about turns dropped unsent since the person was last told, or undefined with none. */
export const droppedLine = (dataDir: string): string | undefined =>
  droppedText(readDropped(dataDir));

/** droppedLine to be printed now, cleared once it is out. Undefined while another process says it. */
export function claimDropped(dataDir: string): Notice | undefined {
  if (droppedLine(dataDir) === undefined) return undefined;
  const lock = takeLock(dataDir, Date.now(), DROPPED_LOCK);
  if (lock === undefined) return undefined;
  const dropped = readDropped(dataDir);
  const line = droppedText(dropped);
  if (line === undefined) {
    lock.release();
    return undefined;
  }
  return {
    line,
    done(shown) {
      try {
        if (shown) clearDropped(dataDir, dropped);
      } finally {
        lock.release();
      }
    },
  };
}

/** claimDropped for a prompt's hook: at most once in DROPPED_QUIET_MS, and naming the command. */
export function claimDroppedDaily(dataDir: string): Notice | undefined {
  const mark = join(dataDir, DROPPED_TOLD_FILE);
  const told = lstatSync(mark, { throwIfNoEntry: false })?.mtimeMs;
  // A mark dated ahead, by a clock since set back, holds nothing back.
  const since = told === undefined ? Number.NaN : Date.now() - told;
  if (since >= 0 && since < DROPPED_QUIET_MS) return undefined;
  const notice = claimDropped(dataDir);
  if (notice === undefined) return undefined;
  return {
    line: `${notice.line} ${host().command} status says whether sending works now.`,
    done(shown) {
      try {
        if (shown) writeAtomic(mark, "");
      } finally {
        notice.done(shown);
      }
    },
  };
}
