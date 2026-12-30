// Makes recalled lines fit the room a block has. A long line is cut short, never left out while a
// shorter one after it goes in: it may be the newer of two, and the agent would then hold only the
// older one. The end it is cut at shows as "…", so the agent can recall the rest.

/** A memory's ID (MemoryId in open/contract): 32 hex digits. */
const ID = "[0-9a-f]{32}";
/**
 * The source `resultOf` puts last on a recall line: " [from <space>: <ids>]", " [from <space>]"
 * or " [from <ids>]", the spaces being TEAM_SPACES in open/mcp/src/index.ts. A line whose own
 * words end in a bracket of another shape keeps it. Nothing after " [from" can start another
 * match, so a search reads each character a bounded number of times.
 */
export const RECALL_SOURCE = new RegExp(
  ` \\[from (?:(?:personal|project|team)(?:: ${ID}(?:, ${ID})*)?|${ID}(?:, ${ID})*)\\]$`,
);
/** The time `resultOf` puts before the source: " (<occurred_at>)", as `toISOString` writes it. */
export const RECALL_TIME = /^ \(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z\)$/;
export const RECALL_TIME_LENGTH = " (2026-12-19T06:46:00.000Z)".length;

/** The least a line is cut to. With less room for each than this, the last lines go instead. */
export const SHORTEST_LINE = 200;

const MORE = "…";

/** The time and the source at the end of `line`, or "" for a line that has neither. */
function tailOf(line: string): string {
  const source = RECALL_SOURCE.exec(line)?.[0] ?? "";
  const before = line.slice(0, line.length - source.length);
  const time = before.slice(-RECALL_TIME_LENGTH);
  return RECALL_TIME.test(time) ? time + source : source;
}

/**
 * `line` in at most `limit` characters. Its time and source stay, as they say which of two lines is
 * newer, unless they would leave less than half of it for the words.
 */
export function cutLine(line: string, limit: number): string {
  if (line.length <= limit) return line;
  const whole = tailOf(line);
  const tail = whole.length <= limit / 2 ? whole : "";
  const words = line
    .slice(0, limit - MORE.length - tail.length)
    // Half of a character that takes two.
    .replace(/[\ud800-\udbff]$/, "")
    .trimEnd();
  return `${words}${MORE}${tail}`;
}

/**
 * The most characters each of `lengths` may have for them all to fit in `room`, a line break after
 * each included. Infinity when they fit as they are.
 */
function limitFor(lengths: readonly number[], room: number): number {
  let left = room - lengths.length;
  const shortFirst = [...lengths].sort((a, b) => a - b);
  for (const [index, length] of shortFirst.entries()) {
    const share = Math.floor(left / (shortFirst.length - index));
    if (length > share) return share;
    left -= length;
  }
  return Number.POSITIVE_INFINITY;
}

/**
 * As many of `lines`, from the first, as fit in `room` characters with a line break each. The long
 * ones are cut to one length, and no line is cut under SHORTEST_LINE.
 */
export function fitLines(lines: readonly string[], room: number): string[] {
  for (let count = lines.length; count > 0; count -= 1) {
    const first = lines.slice(0, count);
    const limit = limitFor(
      first.map((line) => line.length),
      room,
    );
    if (limit >= SHORTEST_LINE) return first.map((line) => cutLine(line, limit));
  }
  return [];
}
