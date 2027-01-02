// Prints what a command answers. The person counts as told what capture now also sends (told.ts)
// only once the text holding that line is out, so an answer whose reader is gone tells no one. So it
// is with a sign-in that may still be live (aside.ts).

import type { Writable } from "node:stream";
import { asideTold } from "./aside.ts";
import { exitCodeOf } from "./command.ts";
import type { Notice } from "./notice.ts";

/** Prints what `answer` says to `out`, settles the notices it handed over, and gives the exit code. */
export async function printAnswer(
  answer: (onNotice: (notice: Notice) => void) => Promise<string>,
  out: Writable = process.stdout,
): Promise<0 | 1> {
  const notices: Notice[] = [];
  const text = await answer((notice) => notices.push(notice));
  const wrote = await new Promise<boolean>((resolve) => {
    // With no listener, a failed write ends the process before the notices are settled.
    out.on("error", () => resolve(false));
    out.write(`${text}\n`, (error) => resolve(error === undefined || error === null));
  });
  // The text may be a failure's instead: the command threw after it had claimed the notice.
  for (const { line, done } of notices) done(wrote && text.includes(line));
  if (wrote) await asideTold();
  return wrote ? exitCodeOf(text) : 1;
}
