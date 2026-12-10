// Reading the address of Metaphor's server out of Codex's config.toml. Setup never writes this
// file: `codex mcp add` does. So a reader that finds the plain shape `codex mcp add` writes is
// enough, and anything else under that name is reported as there but unread.

export type CodexServer =
  | { readonly kind: "none" }
  | { readonly kind: "url"; readonly url: string }
  | { readonly kind: "other" };

const HEADER = /^\s*\[\s*([^[\]]+?)\s*\]\s*(?:#.*)?$/;
/** Any other line that opens a table, such as an array of tables (`[[hooks]]`). */
const OTHER_TABLE = /^\s*\[/;
const URL_LINE = /^\s*url\s*=\s*(?:"([^"\\]*)"|'([^']*)')\s*(?:#.*)?$/;
const KEY = /^\s*("?)metaphor\1\s*[.=]/;
const DOTTED = /^\s*mcp_servers\s*\.\s*("?)metaphor\1\s*[.=]/;

export function codexServer(text: string): CodexServer {
  let table: string[] = [];
  let found = false;
  let url: string | undefined;
  for (const line of withoutLongValues(text).split(/\r?\n/)) {
    const header = HEADER.exec(line);
    if (header?.[1] !== undefined) {
      table = segments(header[1]);
      if (table[0] === "mcp_servers" && table[1] === "metaphor") found = true;
      continue;
    }
    // A table this reader doesn't follow ends the server's, so a later url isn't read as its.
    // A nested array's line starting with "[" ends it too, which can only make setup add the
    // server again, never skip it.
    if (OTHER_TABLE.test(line)) {
      table = ["?"];
      continue;
    }
    if (table.length === 2 && table[0] === "mcp_servers" && table[1] === "metaphor") {
      const match = URL_LINE.exec(line);
      if (match !== null) url = match[1] ?? match[2];
    } else if (table.length === 1 && table[0] === "mcp_servers" && KEY.test(line)) {
      found = true;
    } else if (table.length === 0 && DOTTED.test(line)) {
      found = true;
    }
  }
  if (url !== undefined) return { kind: "url", url };
  return found ? { kind: "other" } : { kind: "none" };
}

/** A table name's dotted parts, with quotes taken off. */
function segments(name: string): string[] {
  return name.split(".").map((part) => part.trim().replace(/^(["'])(.*)\1$/, "$2"));
}

/**
 * The text with every value that can span lines blanked: the inside of a multi-line string and
 * the whole of an array, keeping their line breaks. So a line inside one is never read as a
 * header or a url. Single-line strings and comments are kept, and walked over so a quote, a
 * bracket or a hash inside them is not taken for the start of something else.
 */
function withoutLongValues(text: string): string {
  let out = "";
  let index = 0;
  let depth = 0;
  let lineStart = true;
  while (index < text.length) {
    const char = text[index] ?? "";
    const long = text.startsWith('"""', index) ? '"""' : text.startsWith("'''", index) ? "'''" : "";
    let end: number;
    if (long !== "") end = closing(text, index + 3, long) + 3;
    else if (char === '"' || char === "'") end = lineEnd(text, index + 1, char);
    else if (char === "#") end = lineEndOf(text, index);
    else if (char === "[" && depth === 0 && lineStart) end = lineEndOf(text, index);
    else end = index + 1;
    const part = text.slice(index, Math.min(end, text.length));
    if (char === "[" && !(depth === 0 && lineStart)) depth += 1;
    const blank = depth > 0 || long !== "";
    if (char === "]" && depth > 0) depth -= 1;
    out += blank && part.length > 1 ? keepLong(part, long) : blank && char !== "\n" ? " " : part;
    if (char === "\n") lineStart = true;
    else if (!/\s/.test(char)) lineStart = false;
    index = Math.max(end, index + 1);
  }
  return out;
}

/** A multi-line string with its quotes kept and its inside blanked, or anything else blanked. */
function keepLong(part: string, long: string): string {
  const blanked = (inner: string) => inner.replace(/[^\r\n]/g, " ");
  if (long === "") return blanked(part);
  return `${long}${blanked(part.slice(3, -3))}${part.length >= 6 ? long : ""}`;
}

/** Where the line holding `from` ends, at its newline or the text's end. */
function lineEndOf(text: string, from: number): number {
  const end = text.indexOf("\n", from);
  return end === -1 ? text.length : end;
}

/** Where a multi-line string that opened before `from` closes, or the text's end. */
function closing(text: string, from: number, quote: string): number {
  let index = from;
  while (index < text.length) {
    if (quote === '"""' && text[index] === "\\") index += 2;
    else if (text.startsWith(quote, index)) {
      // A closing quote may be followed by one or two more quotes that belong to the string.
      while (text[index + quote.length] === quote[0] && index + quote.length < text.length)
        index += 1;
      return index;
    } else index += 1;
  }
  return text.length;
}

/** The index just past a single-line string that opened before `from`, or its line's end. */
function lineEnd(text: string, from: number, quote: string): number {
  let index = from;
  while (index < text.length && text[index] !== "\n") {
    if (quote === '"' && text[index] === "\\") index += 2;
    else if (text[index] === quote) return index + 1;
    else index += 1;
  }
  return index;
}
