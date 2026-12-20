// Counts of the recall hooks' own runs, kept on the machine until the next recall carries them
// to Metaphor in its HOOK_STATS_HEADER (docs/metering.md#hook-telemetry). A run is a hook's name,
// what it came to, how long it took, and how many lines and characters it added: fixed names
// and numbers, never the prompt, a memory, a path or an ID.
//
//   recall-cache/hooks/runs.log         one run a line: `<hook> <outcome> <ms> <lines> <chars>`
//   recall-cache/hooks/<hex>.sending    a log taken aside by the recall carrying it
//
// The folder sits in recall's cache, so turning recall off, signing out and forgetting remove
// it (recall-cache.ts clearRecallContent). Runs are counted only while recall is on.
//
// A recall takes the log aside just before it goes out and deletes it once read, so each run
// rides with at most one recall, and a recall that fails loses the runs it carried. No request
// is ever made to send them. Nothing here may block or fail a hook: every error is swallowed and
// costs only the counts.

import { randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  renameSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import type { CaptureClient } from "@metaphorlabs/contract/capture";
import { type HookRun, hookRunOf, hookStatsHeader } from "@metaphorlabs/contract/hooks";
import { RECALL_CACHE_DIR } from "./recall.ts";
import { HOOKS_DIR, hooksDir, readCacheText, removeCached, saysWhy } from "./recall-cache.ts";

export const RUNS_FILE = "runs.log";
const SENDING = ".sending";

/**
 * The log stops taking runs here: about 200 of the longest. Past it, each run adds only the
 * line DROPPED, so the next recall can say how many were lost.
 */
export const MAX_RUNS_BYTES = 10 * 1024;

/** The log takes nothing more past this, below the most a cache file may hold (16 KB). */
export const MAX_LOG_BYTES = 15 * 1024;

/** The line that counts one run the log had no room for. */
const DROPPED = "d";

/**
 * A log taken aside is read and deleted within milliseconds. One older than this was left by a
 * hook that died in between, and is removed unsent.
 */
export const STALE_SENDING_MS = 60_000;

/** O_NONBLOCK, so a FIFO put where the log should be fails at once instead of hanging a hook. */
const NONBLOCK = constants.O_NONBLOCK ?? 0;

/** The line of `run`, or undefined if it isn't a run. */
function lineOf(run: HookRun): string | undefined {
  const checked = hookRunOf([run.hook, run.outcome, run.ms, run.lines, run.chars]);
  if (checked === undefined) return undefined;
  return `${checked.hook} ${checked.outcome} ${checked.ms} ${checked.lines} ${checked.chars}\n`;
}

/** A count as a run holds it: a whole number of milliseconds or characters. */
export function wholeOf(value: number): number {
  return Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

/** Adds `run` to the log. Never throws: a run that can't be written is lost. */
export function recordHookRun(
  dataDir: string,
  run: HookRun,
  platform: NodeJS.Platform = process.platform,
): void {
  try {
    const line = lineOf(run);
    if (line === undefined) return;
    const dir = hooksDir(dataDir, platform);
    if (dir === undefined) return;
    // O_NOFOLLOW refuses a log that is a link, which could append somewhere else. One write of
    // one short line with O_APPEND lands whole, beside another hook's.
    const fd = openSync(
      join(dir, RUNS_FILE),
      constants.O_WRONLY |
        constants.O_APPEND |
        constants.O_CREAT |
        NONBLOCK |
        (constants.O_NOFOLLOW ?? 0),
      0o600,
    );
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size >= MAX_LOG_BYTES) return;
      writeSync(fd, stat.size >= MAX_RUNS_BYTES ? `${DROPPED}\n` : line);
    } finally {
      closeSync(fd);
    }
  } catch {
    // The run is not counted; the hook goes on.
  }
}

/** The runs and the dropped count in a log's text. A line of any other shape is dropped. */
export function runsIn(text: string): { runs: HookRun[]; dropped: number } {
  const runs: HookRun[] = [];
  let dropped = 0;
  for (const line of text.split("\n")) {
    if (line === "") continue;
    const [hook, outcome, ms, lines, chars, ...rest] = line.split(" ");
    const number = (field: string | undefined): number | undefined =>
      field !== undefined && /^\d{1,7}$/.test(field) ? Number(field) : undefined;
    const run =
      rest.length === 0
        ? hookRunOf([hook, outcome, number(ms), number(lines), number(chars)])
        : undefined;
    if (run === undefined) dropped += 1;
    else runs.push(run);
  }
  return { runs, dropped };
}

/**
 * Takes the log aside and returns the header that carries it, or undefined when there is
 * nothing to send. The log is gone once this returns, sent or not. Never throws.
 */
export function takeHookStats(
  dataDir: string,
  client: CaptureClient,
  version: string,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  try {
    // Only a log that is there is taken: checking for it makes and repairs no folder, so a turn
    // with nothing to send leaves the cache as it found it.
    try {
      lstatSync(join(dataDir, RECALL_CACHE_DIR, HOOKS_DIR, RUNS_FILE));
    } catch {
      return undefined;
    }
    const dir = hooksDir(dataDir, platform);
    if (dir === undefined) return undefined;
    dropStale(dir);
    // A name of its own, so two prompts' recalls never take the same log.
    const taken = join(dir, `${randomBytes(6).toString("hex")}${SENDING}`);
    try {
      renameSync(join(dir, RUNS_FILE), taken);
    } catch {
      // No log, or one that can't be moved: nothing to send.
      return undefined;
    }
    const text = readCacheText(taken, platform);
    removeCached(taken);
    if (text === undefined) return undefined;
    const { runs, dropped } = runsIn(text);
    // Decided as the header goes, not as the run was logged: the server may have changed since.
    const says = saysWhy(dataDir, platform);
    const sent = says ? runs : runs.map(toldNothing);
    return hookStatsHeader({ client, version, dropped, runs: sent });
  } catch {
    return undefined;
  }
}

/**
 * A run as a server from before `empty` and `uncached` reads it: either one is `nothing`, which
 * it has always read, where it would otherwise count the run as dropped. Only a server whose last
 * brief said it reads them (saysWhy, brief.ts) is sent them.
 */
function toldNothing(run: HookRun): HookRun {
  return run.outcome === "empty" || run.outcome === "uncached"
    ? { ...run, outcome: "nothing" }
    : run;
}

/** Removes logs taken aside by hooks that died before sending them. Never throws. */
function dropStale(dir: string): void {
  try {
    const now = Date.now();
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(SENDING)) continue;
      const path = join(dir, name);
      try {
        // The rename that took a log aside set its ctime, so this is how long it has waited.
        if (now - lstatSync(path).ctimeMs > STALE_SENDING_MS) removeCached(path);
      } catch {
        // Gone already, taken by the recall that set it aside.
      }
    }
  } catch {
    // Left for the next recall.
  }
}
