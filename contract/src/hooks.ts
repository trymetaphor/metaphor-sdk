// What a plugin and the server agree on about the counts the plugin keeps on its own hooks
// (docs/metering.md#hook-telemetry). The plugin builds the HOOK_STATS_HEADER of its next recall
// from these, and the server reads that header with them, so the two can't drift apart.
//
// Every field is a fixed name or a whole number. Nothing in a run can carry text the person
// wrote, a memory, a path or an ID. The counts feed telemetry alone, so the server reads them
// leniently: a run outside these rules is counted as dropped, and a header it can't read is
// ignored. Neither ever turns the recall away.
//
// This file imports only ./capture.ts, which imports nothing, so a plugin can bundle both
// without the rest of the contract.

import { type CaptureClient, captureClientOf, captureVersionOf } from "./capture.ts";

/**
 * The header of a recall's POST /mcp that carries the counts. A plugin sends it only on a recall
 * it was making anyway, never on a request of its own.
 */
export const HOOK_STATS_HEADER = "metaphor-hook-stats";

/**
 * The hooks a run may name: `session-start` adds the project's brief as a session starts, and
 * `prompt` recalls before a prompt.
 */
export const HOOK_NAMES = ["session-start", "prompt"] as const;
export type HookName = (typeof HOOK_NAMES)[number];

/**
 * What a run came to. A prompt's recall is `answered`, `late` (it ran out of its time),
 * `failed`, `skipped` (small talk, never asked) or `asked-before` (asked earlier in the session,
 * not asked again). A session's start is `cached` when it added brief lines from the machine's
 * cache. When it added none, it says why: `empty` (the server's last brief had no lines),
 * `uncached` (no brief was kept yet), `failed` (the last fetch of one failed) or `nothing` (a
 * plugin from before these, or lines all added earlier in the session).
 *
 * The server reads an outcome it doesn't know as a dropped run, so a new one is added here, and
 * deployed, before any plugin sends it.
 */
export const HOOK_OUTCOMES = [
  "answered",
  "late",
  "failed",
  "skipped",
  "asked-before",
  "cached",
  "nothing",
  "empty",
  "uncached",
] as const;
export type HookOutcome = (typeof HOOK_OUTCOMES)[number];

/**
 * The field of a session brief's answer (POST /recall/brief) by which the server says it reads
 * the session-start outcomes `empty` and `uncached`, and its value. A plugin sends them only to a
 * server whose brief said so: one from before them counts each as a dropped run.
 */
export const BRIEF_OUTCOMES_FIELD = "hook_outcomes";
export const BRIEF_OUTCOMES_SET = 2;

/**
 * The longest header a plugin sends, in bytes. Cloudflare's limit on a request's headers is
 * shared with the bearer token and the idempotency key, and a refused request would cost the
 * recall. The server ignores a longer header.
 */
export const MAX_HOOK_STATS_BYTES = 8192;

/**
 * The most runs one header carries. The rest are counted as dropped. Each is one point the
 * server writes in the same request, and a Worker may write at most 250.
 */
export const MAX_HOOK_RUNS = 100;

/** The most a run's time, lines, characters, or a header's dropped count may say. */
export const MAX_HOOK_COUNT = 1_000_000;

/** One run of a hook. */
export interface HookRun {
  readonly hook: HookName;
  readonly outcome: HookOutcome;
  /** The hook's time in milliseconds, from its process's start to its answer. */
  readonly ms: number;
  /** The memory lines it added. */
  readonly lines: number;
  /** The characters it added in all, in Unicode code points. */
  readonly chars: number;
}

/** What one header says. */
export interface HookStats {
  readonly client: CaptureClient | "unknown";
  readonly version: string;
  /** Runs the plugin kept no room for, or that the header had no room for. */
  readonly dropped: number;
  readonly runs: readonly HookRun[];
}

/** `value` if it is a whole number from 0 to MAX_HOOK_COUNT. */
function countOf(value: unknown): number | undefined {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= MAX_HOOK_COUNT
    ? value
    : undefined;
}

/** `value` as a run, if it is one: a hook, an outcome, then three counts. */
export function hookRunOf(value: unknown): HookRun | undefined {
  if (!Array.isArray(value) || value.length !== 5) return undefined;
  const [named, came, msOf, linesOf, charsOf]: unknown[] = value;
  const hook = HOOK_NAMES.find((known) => known === named);
  const outcome = HOOK_OUTCOMES.find((known) => known === came);
  const ms = countOf(msOf);
  const lines = countOf(linesOf);
  const chars = countOf(charsOf);
  if (hook === undefined || outcome === undefined) return undefined;
  if (ms === undefined || lines === undefined || chars === undefined) return undefined;
  return { hook, outcome, ms, lines, chars };
}

const capped = (count: number): number => Math.min(count, MAX_HOOK_COUNT);

const encoded = (client: string, version: string, dropped: number, runs: readonly HookRun[]) =>
  JSON.stringify({
    c: client,
    v: version,
    d: capped(dropped),
    r: runs.map((run) => [run.hook, run.outcome, run.ms, run.lines, run.chars]),
  });

/**
 * The header value for `stats`, or undefined when it has nothing to say. A run that isn't one
 * is counted as dropped. It holds the newest runs that fit in MAX_HOOK_RUNS and
 * MAX_HOOK_STATS_BYTES, and counts the older ones as dropped. Plain ASCII: every field is a
 * fixed name or a number.
 */
export function hookStatsHeader(stats: {
  readonly client: CaptureClient;
  readonly version: string;
  readonly dropped: number;
  readonly runs: readonly HookRun[];
}): string | undefined {
  const client = captureClientOf(stats.client);
  const version = captureVersionOf(stats.version);
  const valid: HookRun[] = [];
  for (const run of stats.runs) {
    // Checked again, so a count out of range from the machine's file never reaches the header.
    const read = hookRunOf([run.hook, run.outcome, run.ms, run.lines, run.chars]);
    if (read !== undefined) valid.push(read);
  }
  let dropped = (countOf(stats.dropped) ?? 0) + (stats.runs.length - valid.length);
  let kept = valid.slice(-MAX_HOOK_RUNS);
  dropped += valid.length - kept.length;
  let text = encoded(client, version, dropped, kept);
  while (text.length > MAX_HOOK_STATS_BYTES && kept.length > 0) {
    // MAX_HOOK_RUNS of the largest runs come to about 5.6 KB today, so this only holds the cap
    // should a longer name be added. It drops the oldest run left.
    kept = kept.slice(1);
    dropped += 1;
    text = encoded(client, version, dropped, kept);
  }
  if (kept.length === 0 && dropped === 0) return undefined;
  return text;
}

/**
 * What a header says, read leniently: undefined when it is missing, longer than
 * MAX_HOOK_STATS_BYTES or not JSON of the header's shape. A run that isn't one, and every run
 * past MAX_HOOK_RUNS, is counted as dropped. Never throws.
 */
export function hookStatsOf(header: unknown): HookStats | undefined {
  if (typeof header !== "string" || header.length === 0) return undefined;
  if (new TextEncoder().encode(header).length > MAX_HOOK_STATS_BYTES) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(header);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const field = (name: string): unknown =>
    Object.hasOwn(value, name) ? Reflect.get(value, name) : undefined;
  const sent = field("r");
  const list: unknown[] = Array.isArray(sent) ? sent : [];
  const runs: HookRun[] = [];
  let dropped = countOf(field("d")) ?? 0;
  for (const [at, item] of list.entries()) {
    const run = at < MAX_HOOK_RUNS ? hookRunOf(item) : undefined;
    if (run === undefined) dropped += 1;
    else runs.push(run);
  }
  return {
    client: captureClientOf(field("c")),
    version: captureVersionOf(field("v")),
    dropped: capped(dropped),
    runs,
  };
}
