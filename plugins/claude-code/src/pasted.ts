// Which parts of a prompt were pasted, followed from Claude Code's marker lines through every step
// of cleaning (clean.ts) to the text that is sent.
//
// Claude Code puts what a person pasted between a `<pasted_content id="…">` line and a
// `</pasted_content id="…">` line (https://code.claude.com/docs/en/hooks.md, read on 2026-12-21).
// It marks only a paste long enough to collapse to a `[Pasted text #N]` placeholder, over 800
// characters or two line breaks (measured on 2.1.353), and in some sessions it marks none.
// paste-marks.ts says when a prompt's list can be sent at all.
//
// Where a place can't be followed exactly, the whole message counts as pasted.

import { MAX_PASTED_PARTS, type PastedPart } from "@metaphorlabs/contract/capture";

/** A text and the parts of it that were pasted, in order and apart, in UTF-16 units. */
export interface Marked {
  readonly text: string;
  readonly pasted: readonly PastedPart[];
}

const MARKER_LINE = /^<(\/?)pasted_content( [^\n>]*)?>\s*$/;

/** The ID a marker line carries. An opener can carry more than its ID, such as a path. */
const markerId = (attributes = ""): string =>
  /^ id="([^"]*)"/.exec(attributes)?.[1] ?? attributes.trim();

/** The marker lines of `text`, in order. */
const markerLines = (text: string): string =>
  text
    .split("\n")
    .filter((line) => MARKER_LINE.test(line))
    .map((line) => line.trimEnd())
    .join("\n");

/**
 * `text` without the marker lines around pasted text, and where that text now is. The pasted text
 * is the person's own and stays. A part ends only at the close with its opener's own id. In a
 * session that marks pastes, Claude Code escapes a marker line that is itself pasted
 * (`<\/pasted_content`, seen on 2.1.353), so an opener or a close out of turn is unexpected: a part
 * with no close runs to the end, and a close with no opener takes in all that is before it. In a
 * session that marks none it escapes none either, so a pasted pair reads as Claude Code's own.
 * outsideMarks finds the pair out unless the paste also copied the two line breaks before it.
 *
 * `text` is what stripping injected blocks left of `prompt`. A tag typed before a paste can pair
 * with one inside it, and the block between them then holds a marker line. With any marker line
 * gone, no part can be placed, so all of `text` is one.
 */
export function takePasteMarkers(text: string, prompt: string): Marked {
  const { text: kept, pasted } = placeParts(text);
  return markerLines(text) === markerLines(prompt)
    ? { text: kept, pasted }
    : { text: kept, pasted: within([{ from: 0, to: Infinity }], 0, kept.length) };
}

/**
 * The parts between marker lines, and whether any marker line is not as Claude Code writes them: it
 * has no pair, or is an opener that doesn't follow two line breaks. Every opener Claude Code wrote
 * in the runs of 2.1.348 to 2.1.353 did, also at the start of a prompt and right after a close.
 */
function placeParts(text: string): Marked & { readonly misplaced: boolean } {
  const pasted: PastedPart[] = [];
  const kept: string[] = [];
  let length = 0;
  let open: { readonly id: string; readonly from: number } | undefined;
  let misplaced = false;
  const end = (from: number, to: number) => {
    if (to > from) pasted.push({ from, to });
  };
  const lines = text.split("\n");
  for (const [at, line] of lines.entries()) {
    const marker = MARKER_LINE.exec(line);
    if (marker === null) {
      kept.push(line);
      length += line.length + 1;
      continue;
    }
    const id = markerId(marker[2]);
    if (marker[1] === "") {
      misplaced ||= open !== undefined || at < 2 || lines[at - 1] !== "";
      open ??= { id, from: length };
    } else if (open === undefined) {
      misplaced = true;
      pasted.length = 0;
      end(0, length);
    } else if (open.id === id) {
      end(open.from, length);
      open = undefined;
    } else {
      misplaced = true;
    }
  }
  if (open !== undefined) {
    misplaced = true;
    end(open.from, length);
  }
  const joined = kept.join("\n");
  return { text: joined, pasted: within(pasted, 0, joined.length), misplaced };
}

/** A tag that names pasted text, however it is written: a marker line this file didn't read. */
const PASTE_TAG = /<[\s\\/]*pasted[\s_-]*content/i;

/** One line break, CRLF counting once. */
const LINE_BREAK = /\r\n|[\n\r\u2028\u2029]/g;

/**
 * What of the raw `prompt` lies outside its marked parts: its length in UTF-16 units, as Claude
 * Code counts a paste, its line breaks, and whether a paste tag is left that can't be taken for
 * Claude Code's own: one in it, or a marker line anywhere that is misplaced. The two breaks
 * Claude Code always adds before an opener are left out (measured on 2.1.353, also after breaks the
 * person typed). The one it adds after a close, when what follows starts with none, can't be told
 * from a typed one, so it counts.
 */
export function outsideMarks(prompt: string): {
  readonly length: number;
  readonly breaks: number;
  readonly tag: boolean;
} {
  const { text, pasted, misplaced } = placeParts(prompt);
  let length = 0;
  let breaks = 0;
  let tag = misplaced;
  let at = 0;
  for (const part of [...pasted, undefined]) {
    let stretch = text.slice(at, part?.from ?? text.length);
    if (part !== undefined) stretch = stretch.replace(/\n\n$/, "");
    length += stretch.length;
    breaks += stretch.match(LINE_BREAK)?.length ?? 0;
    tag ||= PASTE_TAG.test(stretch);
    at = part?.to ?? at;
  }
  return { length, breaks, tag };
}

/** `parts` cut to `from`..`to` and counted from `from`. */
function within(parts: readonly PastedPart[], from: number, to: number): PastedPart[] {
  return parts
    .map((part) => ({
      from: Math.max(part.from, from) - from,
      to: Math.min(part.to, to) - from,
    }))
    .filter((part) => part.to > part.from);
}

/** `marked` cut to `from`..`to`. */
export function sliceMarked(marked: Marked, from: number, to: number): Marked {
  return { text: marked.text.slice(from, to), pasted: within(marked.pasted, from, to) };
}

/** `marked` without the white space at its ends, as `trim` takes it. */
export function trimMarked(marked: Marked): Marked {
  const from = marked.text.length - marked.text.trimStart().length;
  return sliceMarked(marked, from, Math.max(from, marked.text.trimEnd().length));
}

/**
 * `rewrite` run on `marked`, for a rewrite that can only be run, not followed, such as masking
 * secrets. The text is always what `rewrite` makes of the whole. Rewriting it a stretch at a time,
 * cut where a part starts or ends, gives each part's new place, as long as the stretches join to
 * the same text. When they don't, a secret lies across a cut, and all of the text is one part.
 */
export function rewriteMarked(marked: Marked, rewrite: (text: string) => string): Marked {
  const text = rewrite(marked.text);
  if (marked.pasted.length === 0) return { text, pasted: [] };
  if (text === marked.text) return marked;

  const pasted: PastedPart[] = [];
  let joined = "";
  let at = 0;
  for (const part of marked.pasted) {
    joined += rewrite(marked.text.slice(at, part.from));
    const from = joined.length;
    joined += rewrite(marked.text.slice(part.from, part.to));
    if (joined.length > from) pasted.push({ from, to: joined.length });
    at = part.to;
  }
  joined += rewrite(marked.text.slice(at));
  if (joined === text) return { text, pasted };
  return { text, pasted: within([{ from: 0, to: text.length }], 0, text.length) };
}

/**
 * `marked`'s parts as the server reads them: counted in characters (code points), and at most
 * MAX_PASTED_PARTS, the parts with the least between them joined first.
 */
export function pastedPartsOf(marked: Marked): PastedPart[] {
  const parts: PastedPart[] = [];
  let unit = 0;
  let points = 0;
  const pointsAt = (to: number): number => {
    while (unit < to) {
      unit += (marked.text.codePointAt(unit) ?? 0) > 0xffff ? 2 : 1;
      points += 1;
    }
    return points;
  };
  for (const part of marked.pasted) {
    const from = pointsAt(part.from);
    const to = pointsAt(part.to);
    if (to > from) parts.push({ from, to });
  }
  const extra = parts.length - MAX_PASTED_PARTS;
  if (extra <= 0) return parts;
  const gapBefore = (at: number) => (parts[at]?.from ?? 0) - (parts[at - 1]?.to ?? 0);
  const joins = new Set(
    parts
      .map((_, at) => at)
      .slice(1)
      .sort((a, b) => gapBefore(a) - gapBefore(b))
      .slice(0, extra),
  );
  const joined: PastedPart[] = [];
  parts.forEach((part, at) => {
    const before = joins.has(at) ? joined.pop() : undefined;
    joined.push({ from: before?.from ?? part.from, to: part.to });
  });
  return joined;
}
