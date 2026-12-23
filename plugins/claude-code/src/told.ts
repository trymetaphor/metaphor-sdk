// Whether the person has been told that capture sends which conversation a message belongs to and
// where in it text was pasted. What they sent before that goes without those fields, but for the
// cases at the end.
//
// The mark is one file in the data folder, written once the line has been printed (notice.ts), and
// holds when that was. Turning capture off deletes it. One that is missing or can't be read means
// not told, so turns go without the fields.
//
// An agent may hold a prompt long before its hook runs, and nothing the hook is given says since
// when. So a prompt's own time is never guessed at:
//
// - In Claude Code the fields start the next time the person starts it after seeing the line
//   (Host.agentStarted). What is typed into a process comes after its start, so a clear, a compaction
//   or a resume inside it changes nothing. A session sent to the background is a new process that
//   takes the queue along, but no one is at it, so none of its turns are kept (attended.ts).
// - In the other agents they start with the next session: the session and the hook must both have
//   started after the line. A new session or a resumed one is a start. A clear, a compaction or a
//   fork isn't, since a queue can outlive it.
//
// A start that isn't known means no fields. A reply follows its prompt: the same process answers in
// Claude Code, and elsewhere the ledger notes which prompts could carry them. A prompt can still be
// older than the start, and nothing the hook is given shows it: one handed to the agent as it
// started, one Claude Code sends again on a schedule, one sent before the clock was set back, or,
// outside Claude Code, one sent before the session's own hook ran (docs/auto-capture-design.md).
//
// The times are this machine's clock. Set back, it leaves a mark dated ahead, which counts as none:
// the person is told again as if for the first time, and the new mark carries the right time. A
// start later than now can't be trusted either, and counts as before the line. So a clock change
// never keeps the line or the fields back for good.

import { lstatSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { host } from "./host.ts";
import { readControls, signedIn } from "./policy.ts";
import { writeAtomic } from "./spool.ts";

export const TOLD_FILE = "capture-context-told";
const MARK = /^told (\d{1,16})\n$/;

/**
 * What the person is told, once: what capture now also sends, and when that begins. With `begun`,
 * for someone told before, it leaves out when.
 */
export function toldLine(begun = false): string {
  const { marksPastes, command } = host();
  const pastes = marksPastes === undefined ? "" : " and where in it you pasted text";
  const begins = begun ? "" : beginning();
  return `Metaphor capture now also sends which conversation a message belongs to${pastes}${begins}. ${command} off turns capture off.`;
}

/**
 * When it begins. Each start counts by itself: a Claude Code opened after the line sends the fields
 * while one from before it is still open. Codex counts a session that is resumed too (its
 * payload.ts). Nothing on Windows, where no one can say when Claude Code started.
 */
function beginning(): string {
  const { agentStarted, client, product } = host();
  if (agentStarted === undefined) {
    const start = client === "codex" ? "start or resume" : "start";
    return `, from the next session you ${start} in ${product}`;
  }
  return process.platform === "win32" ? "" : `, from the next time you start ${product}`;
}

/** When the person was told, or undefined with no mark that can be read, or one dated ahead. */
function toldAt(dataDir: string): number | undefined {
  try {
    const path = join(dataDir, TOLD_FILE);
    if (!lstatSync(path).isFile()) return undefined;
    const at = MARK.exec(readFileSync(path, "utf8"))?.[1];
    return at === undefined || Number(at) > Date.now() ? undefined : Number(at);
  } catch {
    return undefined;
  }
}

/** Whether the person has been told. */
export function readTold(dataDir: string): boolean {
  return toldAt(dataDir) !== undefined;
}

/** Whether they had been told before `started`, in milliseconds. False when it isn't known. */
export function toldBefore(dataDir: string, started: number | undefined): boolean {
  const at = toldAt(dataDir);
  return at !== undefined && started !== undefined && at < started && started <= Date.now();
}

/** When this process started, by the clock the mark is dated with: a hook's own start. */
export function processStarted(): number {
  return Math.floor(performance.timeOrigin);
}

/**
 * Marks the person as told. A mark that can't be written leaves them untold.
 * Capture is read after the write, so an off that ran before or during it leaves no mark: an off
 * says so before it deletes the mark (capture.ts, turnOff).
 */
export function markTold(dataDir: string): void {
  try {
    writeAtomic(join(dataDir, TOLD_FILE), `told ${Date.now()}\n`);
  } catch {
    // Told again next time.
  }
  if (!canTell(dataDir)) forgetTold(dataDir);
}

/** Whether capture is on and signed in, so there is something to tell. */
export function canTell(dataDir: string): boolean {
  return readControls(dataDir).on && signedIn(dataDir);
}

/** Deletes the mark, so turning capture on again tells the person again. */
export function forgetTold(dataDir: string): void {
  try {
    rmSync(join(dataDir, TOLD_FILE), { force: true });
  } catch {
    // `allow`, the way back on, says the line whether or not there is a mark.
  }
}
