// How one file becomes memories: the source IDs it is written under, the header lines that say
// which file it is and who wrote it, and its parts when it is longer than one memory holds.
//
// A source ID must hold no content or personal data, and a path such as customers/ana-lopez.md
// holds a name, so an ID is a hash of the path. The path itself goes in the memory's first line,
// where content belongs.

import { createHash } from "node:crypto";

/** The most a memory holds, in UTF-16 code units, as the API counts them. */
export const CONTENT_MAX = 32_000;

/** The longest path a header names. */
const PATH_MAX = 1024;
/** The most authors a header names, then a count of the rest. */
const AUTHORS_MAX = 10;
/** The longest author's name a header keeps. */
const NAME_MAX = 80;
/** The longest title a part after the first repeats. */
const TITLE_MAX = 500;

/**
 * Characters that would end a header line or change how it reads: controls, and the format
 * characters that reorder or hide text (bidirectional overrides and isolates, zero-width marks).
 */
const UNSAFE = /[\p{Cc}\p{Cf}\u2028\u2029]/gu;

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** A file's source ID: `p-` and 32 hex digits of SHA-256 of its path, with `#n` for part n. */
export function baseIdOf(path: string, part = 1): string {
  const base = `p-${sha256(path).slice(0, 32)}`;
  return part === 1 ? base : `${base}#${part}`;
}

/** The base ID of the file a source ID is for, whichever of its parts or versions it names. */
export const fileOf = (id: string): string => id.replace(/[#@].*$/s, "");

/**
 * The source IDs of a file's parts: each part's base ID, `@` and 16 hex digits of a hash of its
 * content and its folder's tag. A later try adds `.` and its number: the API leaves a forgotten
 * memory forgotten when the same content is sent again under its ID, so a file that changes back
 * to what it once held needs a new one.
 */
export function idsOf(path: string, contentHash: string, count: number, attempt = 0): string[] {
  const suffix = `@${contentHash.slice(0, 16)}${attempt > 0 ? `.${attempt}` : ""}`;
  return Array.from({ length: count }, (_, n) => `${baseIdOf(path, n + 1)}${suffix}`);
}

/** The try a source ID was made on for this content, or -1 when it is no ID of it. */
export function attemptOf(id: string, contentHash: string): number {
  const at = id.indexOf("@");
  if (at < 0) return -1;
  const suffix = id.slice(at + 1);
  const hash = contentHash.slice(0, 16);
  if (suffix === hash) return 0;
  const match = /^([0-9a-f]{16})\.([1-9][0-9]{0,5})$/.exec(suffix);
  return match?.[1] === hash ? Number(match[2]) : -1;
}

/** Why a path can't be named in a header line, or null when it can. */
export function pathRefusal(path: string): string | null {
  if (path.length > PATH_MAX) return "a path over 1,024 characters";
  if (new RegExp(UNSAFE.source, "u").test(path)) return "a path with a control character";
  return null;
}

/**
 * The header line naming a file's authors, or null with none to name. Names only, never an
 * email: a name that is or holds one is left out. Each name is made one plain line.
 */
export function authorsLine(names: readonly string[]): string | null {
  const kept: string[] = [];
  const seen = new Set<string>();
  for (const raw of names) {
    const name = raw
      .replace(/[\n\r\t]/g, " ")
      .replace(UNSAFE, "")
      .replace(/\s+/g, " ")
      .trim();
    // An `@` may be an email in any form, so a name with one is left out whole.
    if (name === "" || name.includes("@")) continue;
    let cut = name.slice(0, NAME_MAX);
    if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
    const key = cut.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(cut);
  }
  if (kept.length === 0) return null;
  const named = kept.slice(0, AUTHORS_MAX).join(", ");
  const more = kept.length - AUTHORS_MAX;
  return `Written by ${named}${more > 0 ? ` and ${more} more` : ""}`;
}

export interface FileText {
  /** The file's path inside the folder, with `/` between its parts. */
  path: string;
  text: string;
  /** Its authors' names, newest first. */
  authors: readonly string[];
}

/**
 * The memories a file is written as: one, or for a file longer than a memory holds, parts split
 * at its headings. Each starts with its header lines; a part after the first repeats the file's
 * title, so it reads alone. A file of white space alone is written as none.
 */
export function memoriesOf({ path, text, authors }: FileText): string[] {
  return partsOf(path, text, authorsLine(authors));
}

/**
 * The memories a file is written as, given the authors' line as written. An export rebuilds a
 * split file and checks the rebuilt text splits into the very parts it was given.
 */
export function partsOf(path: string, text: string, byLine: string | null): string[] {
  const refusal = pathRefusal(path);
  if (refusal !== null) throw new RangeError(`memoriesOf was given ${refusal}.`);
  if (!/[^\s\u0085]/u.test(text)) return [];
  const header = (part: string) => `File: ${path}${part}\n${byLine ? `${byLine}\n` : ""}\n`;

  const whole = header("") + text;
  if (whole.length <= CONTENT_MAX) return [whole];

  const title = titleOf(text);
  // A title too long to repeat in every part is left to the first.
  const lead = title === null || title.length > TITLE_MAX ? "" : `${title}\n\n`;
  // The widest header any part could have, so every part fits whatever its number.
  const room = CONTENT_MAX - header(" (part 99999 of 99999)").length - lead.length;
  const pieces = pack(sectionsOf(text), room);
  return pieces.map((piece, n) => {
    const head = header(` (part ${n + 1} of ${pieces.length})`);
    return n === 0 ? head + piece : head + lead + piece;
  });
}

/** The file's first top-level heading line, outside code blocks, or null. */
function titleOf(text: string): string | null {
  for (const line of linesOutsideCode(text)) {
    if (line.heading && /^# \S/.test(line.text)) return line.text.trimEnd();
  }
  return null;
}

interface Line {
  text: string;
  heading: boolean;
}

/** The text's lines, each with its line break, marking headings outside fenced code. */
function linesOutsideCode(text: string): Line[] {
  const lines: Line[] = [];
  let fence: string | null = null;
  for (const raw of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    const opener = /^ {0,3}(`{3,}|~{3,})/.exec(raw);
    if (fence === null && opener?.[1]) {
      fence = opener[1];
      lines.push({ text: raw, heading: false });
      continue;
    }
    if (fence !== null) {
      if (new RegExp(`^ {0,3}${fence[0]}{${fence.length},}\\s*$`).test(raw)) fence = null;
      lines.push({ text: raw, heading: false });
      continue;
    }
    lines.push({ text: raw, heading: /^ {0,3}#{1,6}(\s|$)/.test(raw) });
  }
  return lines;
}

/** The text cut before each heading, so each section starts at one. */
function sectionsOf(text: string): string[] {
  const sections: string[] = [];
  let current = "";
  for (const line of linesOutsideCode(text)) {
    if (line.heading && current !== "") {
      sections.push(current);
      current = "";
    }
    current += line.text;
  }
  if (current !== "") sections.push(current);
  return sections;
}

/**
 * Sections packed in order into pieces of at most `room`, starting a new piece at a section
 * where the next would not fit. A section longer than `room` is cut at line breaks, and a line
 * longer than that between characters. Joined, the pieces are the text again.
 */
function pack(sections: readonly string[], room: number): string[] {
  const pieces: string[] = [];
  let current = "";
  const add = (chunk: string) => {
    if (current.length + chunk.length > room && current !== "") {
      pieces.push(current);
      current = "";
    }
    current += chunk;
  };
  for (const section of sections) {
    if (section.length <= room) {
      add(section);
      continue;
    }
    for (const line of section.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
      if (line.length <= room) {
        add(line);
        continue;
      }
      for (const cut of cutAt(line, room)) add(cut);
    }
  }
  if (current !== "") pieces.push(current);
  return pieces;
}

/** A line cut into runs of at most `room` code units, never between a surrogate pair. */
function cutAt(line: string, room: number): string[] {
  const cuts: string[] = [];
  let current = "";
  for (const char of line) {
    if (current.length + char.length > room) {
      cuts.push(current);
      current = "";
    }
    current += char;
  }
  if (current !== "") cuts.push(current);
  return cuts;
}

/** What a memory's header lines say, and the text after them. */
export interface Header {
  path: string;
  /** Which part this is, from 1, and of how many. A file kept whole is part 1 of 1. */
  part: number;
  parts: number;
  /** The `Written by` line as written, or null with none. */
  byLine: string | null;
  /** The file's text after the header, with the title a part after the first repeats. */
  body: string;
}

const HEADER =
  /^File: ([^\n]+?)(?: \(part ([1-9][0-9]{0,4}) of ([1-9][0-9]{0,4})\))?\n(?:(Written by [^\n]*)\n)?\n/;

/** The header lines `memoriesOf` writes at the top of a memory, or null when it has none. */
export function headerOf(content: string): Header | null {
  const match = HEADER.exec(content);
  if (!match?.[1]) return null;
  const part = match[2] === undefined ? 1 : Number(match[2]);
  const parts = match[3] === undefined ? 1 : Number(match[3]);
  if (part > parts || (match[2] !== undefined && parts < 2)) return null;
  return {
    path: match[1],
    part,
    parts,
    byLine: match[4] ?? null,
    body: content.slice(match[0].length),
  };
}
