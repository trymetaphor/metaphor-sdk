// What a capture plugin and the server agree on about the body of POST {MCP_ORIGIN}/capture
// (docs/auto-capture-design.md, sections 2 and 5). The plugin builds its body from these, and the
// server reads that body with them, so the two can't drift apart. The layout of capture's
// telemetry points is here too, so each Worker that writes one writes the same columns
// (docs/metering.md#capture-telemetry).
//
// The client, the plugin's version and the counts feed telemetry alone. Nothing is kept or keyed
// by them. So each is read leniently: a value outside these rules is written as `unknown` or 0,
// and never turns a capture away. A value that passes is a fixed name or a number, so no text
// from the person can reach telemetry through one.
//
// This file imports nothing, so a plugin can bundle it without the rest of the contract.

/** The most pasted parts a turn may name. A plugin with more joins the nearest ones first. */
export const MAX_PASTED_PARTS = 50;

/**
 * A part of a user turn's `text` that was pasted, not typed: from character `from` up to, not
 * including, `to`. A character is a code point, as the longest turn is counted, and the text is
 * the one the body sends, after the plugin's cleaning.
 */
export interface PastedPart {
  readonly from: number;
  readonly to: number;
}

/**
 * Whether `value` is the pasted parts of a text of `characters` characters: at most
 * MAX_PASTED_PARTS, each holding something, in order, and none over another. An empty list says
 * the client marks pastes and marked none in this turn. It doesn't promise that nothing was
 * pasted: a client can leave a short paste unmarked. A turn with no list comes from a client that
 * doesn't mark pastes, or from a plugin that can't tell.
 */
export function isPastedParts(value: unknown, characters: number): value is PastedPart[] {
  if (!Array.isArray(value) || value.length > MAX_PASTED_PARTS) return false;
  const parts: readonly unknown[] = value;
  let end = 0;
  for (const part of parts) {
    if (typeof part !== "object" || part === null || Object.keys(part).length !== 2) return false;
    const from: unknown = Object.hasOwn(part, "from") ? Reflect.get(part, "from") : undefined;
    const to: unknown = Object.hasOwn(part, "to") ? Reflect.get(part, "to") : undefined;
    if (!isPlace(from) || !isPlace(to) || from < end || to <= from) return false;
    end = to;
  }
  return end <= characters;
}

const isPlace = (value: unknown): value is number => Number.isSafeInteger(value);

/**
 * The most a turn's `age_ms` may say, in milliseconds: 90 days, as long as a capture sign-in lasts.
 * It is far longer than a plugin holds a turn, since an age may count from when the agent started.
 */
export const MAX_CAPTURE_AGE_MS = 90 * 24 * 60 * 60 * 1000;

/**
 * Whether `value` is a turn's `age_ms`: the turn was said at most this long before the request was
 * sent, in whole milliseconds from 0 to MAX_CAPTURE_AGE_MS. It is an age, not a time, so a computer
 * whose clock is wrong does no harm. A plugin that can't tell exactly says the longest it can be, or
 * leaves it out: too short an age makes a turn look newer than it is.
 */
export function isCaptureAge(value: unknown): value is number {
  return isPlace(value) && value >= 0 && value <= MAX_CAPTURE_AGE_MS;
}

/** The clients a capture may name. Any other is written as `unknown`. */
export const CAPTURE_CLIENTS = ["claude-code", "cursor", "codex", "opencode"] as const;
export type CaptureClient = (typeof CAPTURE_CLIENTS)[number];

/**
 * A plugin's version as telemetry writes it: three numbers, then at most an `alpha`, `beta` or
 * `rc` tag with a number. A free pre-release tag such as `1.0.0-myname` is not taken, since it
 * could carry anything.
 */
export const CAPTURE_VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-(?:alpha|beta|rc)(?:\.\d{1,4})?)?$/;

/**
 * The counts a plugin keeps on the machine and sends with its next capture, for turns it did not
 * send and sends that did not get through:
 *
 * - `skipped_headless`: turns of a run with no person at the keyboard.
 * - `skipped_subagent`: turns of a subagent.
 * - `skipped_denied`: turns in a folder the person told it to leave out.
 * - `skipped_paused`: turns while the person paused capture.
 * - `skipped_secret`: turns that were mostly a credential.
 * - `truncated`: turns cut to the longest a turn may be.
 * - `spool_dropped`: turns dropped from the machine's queue unsent: too old, too many, or refused.
 * - `retries`: sends that did not get through and were tried again.
 * - `skipped_unreadable`: turns whose hook event the plugin could not read as its agent
 *   documents it, a field missing, unknown or of another type, so it sent nothing rather than
 *   guess. It includes hooks another agent ran through the plugin, such as Grok Build running
 *   the Claude Code plugin's hooks.
 * - `skipped_empty`: turns with no words left once cleaned: they held only what the agent itself
 *   added, such as a message from another session or a background task's notice, or nothing.
 * - `skipped_small_talk`: the person's prompts that only acknowledged, agreed or greeted, such as
 *   "ok" or "thanks", which hold no fact to keep. Their replies are still sent.
 */
export const CAPTURE_COUNTS = [
  "skipped_headless",
  "skipped_subagent",
  "skipped_denied",
  "skipped_paused",
  "skipped_secret",
  "truncated",
  "spool_dropped",
  "retries",
  "skipped_unreadable",
  "skipped_empty",
  "skipped_small_talk",
] as const;
export type CaptureCount = (typeof CAPTURE_COUNTS)[number];

/** The most one count may say in one capture. A plugin sends at most this; the server reads more as 0. */
export const MAX_CAPTURE_COUNT = 100_000;

/**
 * The name under which a body's `counts` carries its anchor: the key of one turn in the same body,
 * which the counts ride with. A plugin sends the same counts with the same anchor until a 200 for
 * them reaches it, so a 200 lost on the way back sends them again. The server writes the counts
 * only when the anchor turn is newly kept by this request (`accepted`): sent again, the anchor is
 * `same`, and the counts are not written twice. Counts with no anchor, from a plugin before it,
 * are written as they always were. An older server reads counts name by name and ignores it, so
 * either side may deploy first.
 */
export const CAPTURE_ANCHOR = "anchor";

/** A turn's key: a UUID in lowercase (apps/api/src/capture-source.ts TURN_KEY). */
const ANCHOR_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The anchor a body's `counts` carries, if it holds one of a turn key's shape. */
export function captureAnchorOf(value: unknown): string | undefined {
  const anchor =
    typeof value === "object" && value !== null && Object.hasOwn(value, CAPTURE_ANCHOR)
      ? Reflect.get(value, CAPTURE_ANCHOR)
      : undefined;
  return typeof anchor === "string" && ANCHOR_KEY.test(anchor) ? anchor : undefined;
}

/** `value` if it is a client a capture may name, else `unknown`. */
export function captureClientOf(value: unknown): CaptureClient | "unknown" {
  return CAPTURE_CLIENTS.find((client) => client === value) ?? "unknown";
}

/** `value` if it is a version of CAPTURE_VERSION's shape, else `unknown`. */
export function captureVersionOf(value: unknown): string {
  return typeof value === "string" && CAPTURE_VERSION.test(value) ? value : "unknown";
}

/** `value` if it is a whole number from 0 to MAX_CAPTURE_COUNT, else 0. */
export function captureCountOf(value: unknown): number {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= MAX_CAPTURE_COUNT
    ? value
    : 0;
}

/**
 * Each of CAPTURE_COUNTS read from `value`, a body's `counts`, by captureCountOf. A name `value`
 * doesn't hold is 0, and a name it holds that isn't one of these is ignored.
 */
export function captureCountsOf(value: unknown): Record<CaptureCount, number> {
  const read = (name: CaptureCount): number =>
    captureCountOf(
      typeof value === "object" && value !== null && Object.hasOwn(value, name)
        ? Reflect.get(value, name)
        : undefined,
    );
  return {
    skipped_headless: read("skipped_headless"),
    skipped_subagent: read("skipped_subagent"),
    skipped_denied: read("skipped_denied"),
    skipped_paused: read("skipped_paused"),
    skipped_secret: read("skipped_secret"),
    truncated: read("truncated"),
    spool_dropped: read("spool_dropped"),
    retries: read("retries"),
    skipped_unreadable: read("skipped_unreadable"),
    skipped_empty: read("skipped_empty"),
    skipped_small_talk: read("skipped_small_talk"),
  };
}

/**
 * The version of the point layout below, written as blob1 of every point. A column's meaning
 * never changes within a version. A new column is added at the end; anything else is a new
 * version.
 */
export const CAPTURE_LAYOUT = "1";

/**
 * What each blob holds, in order (blob1 is the first). `tenant` is the business's whole ID, and
 * index1 its first 96 bytes. `space` is the person's space's own random key, never their ID.
 * Both are "" when the request never reached them.
 */
export const CAPTURE_BLOBS = ["layout", "tenant", "space", "client", "version", "outcome"] as const;

/**
 * What each double holds, in order (double1 is the first). `count` is 1 on every point.
 * `turns` is how many the body held, once it was read as a capture; `accepted`, `same` and
 * `conflicts` what became of those answered before the request ended. `sourceTokens` estimates
 * the accepted turns' size as the meter does. The rest are the plugin's own counts
 * (CAPTURE_COUNTS), written only when the capture is `ok`: a plugin sends them again after any
 * other answer, so counting them then would count them twice.
 */
export const CAPTURE_DOUBLES = [
  "count",
  "turns",
  "accepted",
  "same",
  "conflicts",
  "sourceTokens",
  ...CAPTURE_COUNTS,
] as const;

/**
 * How a capture request ended:
 *
 * - `ok`: answered 200, each turn accepted, same or a conflict.
 * - `capture-off`: the token lacks the scope, or the person or the owner turned capture off.
 * - `rate-limited`: the address, the person or the business sent too many.
 * - `inbox-full`: the space is too far behind to take more now.
 * - `allowance-reached`: the business has written what its plan allows this month.
 * - `too-large`: the body, a turn or the number of turns is past its limit.
 * - `invalid`: the body is not a capture (another type, not JSON, too slow to arrive), or the
 *   token is not one.
 * - `unavailable`: a setting, the database, a tenant or a space can't serve it now, or is being
 *   restored.
 * - `error`: anything else, a thrown error included.
 */
export const CAPTURE_OUTCOMES = [
  "ok",
  "capture-off",
  "rate-limited",
  "inbox-full",
  "allowance-reached",
  "too-large",
  "invalid",
  "unavailable",
  "error",
] as const;
export type CaptureOutcome = (typeof CAPTURE_OUTCOMES)[number];

/** One point, as Analytics Engine's writeDataPoint takes it. */
export interface CapturePoint {
  readonly indexes: [string];
  readonly blobs: string[];
  readonly doubles: number[];
}

/**
 * The point for `blobs` and `doubles`, each column in its place. The caller checks each value:
 * this only orders them. index1 is `index`, the tenant's ID cut to Analytics Engine's limit.
 */
export function capturePointOf(
  index: string,
  blobs: Readonly<Record<(typeof CAPTURE_BLOBS)[number], string>>,
  doubles: Readonly<Record<(typeof CAPTURE_DOUBLES)[number], number>>,
): CapturePoint {
  return {
    indexes: [index],
    blobs: CAPTURE_BLOBS.map((column) => blobs[column]),
    doubles: CAPTURE_DOUBLES.map((column) => doubles[column]),
  };
}

/**
 * The point for a capture refused before its token was checked: by its body's size, type or
 * encoding, or a Worker missing its settings. Nothing is known of who sent it, and nothing of
 * the body is read, so the tenant and space are "", the client and version `unknown`, and every
 * count 0.
 */
export function captureEdgePoint(outcome: CaptureOutcome): CapturePoint {
  return capturePointOf(
    "",
    {
      layout: CAPTURE_LAYOUT,
      tenant: "",
      space: "",
      client: "unknown",
      version: "unknown",
      outcome,
    },
    {
      count: 1,
      turns: 0,
      accepted: 0,
      same: 0,
      conflicts: 0,
      sourceTokens: 0,
      ...captureCountsOf(undefined),
    },
  );
}
