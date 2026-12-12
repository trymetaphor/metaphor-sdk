// The change setup shows before it writes a file. The file is the person's own and may hold a
// key in another server's headers, so every string value but Metaphor's own is shown as "…",
// every comment is shown without its words, and no control character reaches the terminal.

import { visit } from "jsonc-parser";

const CONTEXT = 2;
const MASK = '"…"';

/** A unified diff of `before` and `after`, one hunk, with masked lines. */
export function showDiff(
  before: string | undefined,
  after: string,
  keep: readonly string[],
): string[] {
  const old = before === undefined ? [] : linesOf(before);
  const now = linesOf(after);
  const oldShown = before === undefined ? [] : linesOf(masked(before, keep));
  const nowShown = linesOf(masked(after, keep));
  let start = 0;
  while (start < old.length && start < now.length && old[start] === now[start]) start += 1;
  let end = 0;
  while (
    end < old.length - start &&
    end < now.length - start &&
    old[old.length - 1 - end] === now[now.length - 1 - end]
  ) {
    end += 1;
  }
  if (start === old.length && start === now.length) return [];
  const from = Math.max(0, start - CONTEXT);
  const oldTo = Math.min(old.length, old.length - end + CONTEXT);
  const nowTo = Math.min(now.length, now.length - end + CONTEXT);
  const lines = [`@@ -${range(from, oldTo - from)} +${range(from, nowTo - from)} @@`];
  for (let i = from; i < start; i += 1) lines.push(` ${clean(nowShown[i])}`);
  for (let i = start; i < old.length - end; i += 1) lines.push(`-${clean(oldShown[i])}`);
  for (let i = start; i < now.length - end; i += 1) lines.push(`+${clean(nowShown[i])}`);
  for (let i = now.length - end; i < nowTo; i += 1) lines.push(` ${clean(nowShown[i])}`);
  return lines;
}

function range(from: number, count: number): string {
  return count === 0 ? `${from},0` : `${from + 1},${count}`;
}

function linesOf(text: string): string[] {
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/** The text with every string value outside `keep`, and every comment, masked. Keeps line count. */
function masked(text: string, keep: readonly string[]): string {
  const spans: { from: number; to: number; with: string }[] = [];
  let broken = false;
  visit(
    text,
    {
      // Past an error the parser stops reporting values and comments, so none could be masked.
      onError() {
        broken = true;
      },
      onLiteralValue(value: unknown, offset: number, length: number) {
        if (typeof value === "string" && !keep.includes(value)) {
          spans.push({ from: offset, to: offset + length, with: MASK });
        }
      },
      onComment(offset: number, length: number) {
        const raw = text.slice(offset, offset + length);
        const line = raw.startsWith("//");
        spans.push({ from: offset, to: offset + length, with: line ? "// …" : maskComment(raw) });
      },
    },
    { allowTrailingComma: true, disallowComments: false },
  );
  if (broken) return text.replace(/[^\s]+(?:[^\S\r\n]+[^\s]+)*/g, "…");
  let out = "";
  let at = 0;
  for (const span of spans.sort((a, b) => a.from - b.from)) {
    if (span.from < at) continue;
    out += text.slice(at, span.from) + span.with;
    at = span.to;
  }
  return out + text.slice(at);
}

function maskComment(raw: string): string {
  const parts = raw.split(/(\r?\n)/);
  const last = parts.length - 1;
  return parts
    .map((part, index) => {
      if (index % 2 === 1) return part;
      if (index === 0 && index === last) return "/* … */";
      if (index === 0) return "/* …";
      return index === last ? "… */" : "…";
    })
    .join("");
}

/** Text with every control character and bidirectional mark dropped, keeping line breaks. */
export function printable(text: string): string {
  return text.split("\n").map(clean).join("\n");
}

/** Drops control characters and bidirectional marks, which could redraw the terminal. */
function clean(line: string | undefined): string {
  return [...(line ?? "")].filter((character) => !hidden(character.codePointAt(0) ?? 0)).join("");
}

function hidden(code: number): boolean {
  return (
    code < 0x20 ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x061c ||
    code === 0x200e ||
    code === 0x200f ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069)
  );
}
