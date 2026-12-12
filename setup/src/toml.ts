// Reading the address of Metaphor's server out of Codex's config.toml. Setup never writes this
// file: `codex mcp add` does. The reader follows every way TOML can name the server (a table,
// dotted keys, an inline table) because `--remove` relies on it to find the entry and to know
// whether Codex holds a sign-in for it. Anything else under that name is there but unread.

export type CodexServer =
  | { readonly kind: "none" }
  | { readonly kind: "url"; readonly url: string }
  | { readonly kind: "other" };

/** A value as this reader sees it: a string, a table, or something it doesn't follow. */
type Value = string | Table | typeof OTHER;
type Table = Map<string, Value>;
const OTHER = Symbol("other");
const SERVER = ["mcp_servers", "metaphor"];

/** Any line that opens a table, `[name]`, or an array of tables, `[[name]]`. */
const HEADER = /^\s*\[/;

export function codexServer(text: string): CodexServer {
  let table: readonly string[] = [];
  let found = false;
  let url: string | undefined;
  for (const line of withoutLongValues(text).split(/\r?\n/)) {
    const reader = new LineReader(line);
    if (HEADER.test(line)) {
      const array = /^\s*\[\[/.test(line);
      reader.expect("[");
      if (array) reader.expect("[");
      const name = reader.key();
      // Only a plain table with nothing after it but a comment is followed. Any other header
      // ends the server's table, so a later url isn't read as its. A nested array's line
      // starting with "[" ends it too, which can only make setup add the server again.
      table = !array && name !== undefined && reader.expect("]") && reader.rest() ? name : ["?"];
      // A header naming the server or a table inside it means Codex holds something under the
      // name, even when the header is an array of tables or has junk after it. Reporting
      // nothing there would have `--remove` leave it.
      if (name !== undefined && startsWith(name, SERVER)) found = true;
      continue;
    }
    const pair = reader.pair();
    if (pair === undefined) continue;
    const server = at(nest([...table, ...pair.key], pair.value), SERVER);
    if (server === undefined) continue;
    found = true;
    const value = server instanceof Map ? server.get("url") : undefined;
    if (typeof value === "string") url = value;
  }
  if (url !== undefined) return { kind: "url", url };
  return found ? { kind: "other" } : { kind: "none" };
}

function startsWith(path: readonly string[], prefix: readonly string[]): boolean {
  return prefix.every((part, index) => path[index] === part);
}

/** The value at `path` inside the value, if every step is a table that has it. */
function at(value: Value, path: readonly string[]): Value | undefined {
  let current: Value | undefined = value;
  for (const part of path) current = current instanceof Map ? current.get(part) : undefined;
  return current;
}

function nest(path: readonly string[], value: Value): Value {
  return path.reduceRight<Value>((inner, part) => new Map([[part, inner]]), value);
}

/** A table with `value` set at a dotted key, merging into tables the key already made. */
function set(table: Table, key: readonly string[], value: Value): void {
  const [first, ...rest] = key;
  if (first === undefined) return;
  if (rest.length === 0) {
    table.set(first, value);
    return;
  }
  const inner = table.get(first);
  const next = inner instanceof Map ? inner : new Map<string, Value>();
  table.set(first, next);
  set(next, rest, value);
}

const BARE = /[A-Za-z0-9_-]/;

/**
 * Reads one line's key and value. Strings with escapes are left unread, as is any value that
 * isn't a string or an inline table, so a url is only ever taken from a plain string.
 */
class LineReader {
  private at = 0;
  private readonly line: string;

  constructor(line: string) {
    this.line = line;
  }

  /** The line as `key = value`, with only a comment after it, or undefined. */
  pair(): { key: string[]; value: Value } | undefined {
    const key = this.key();
    if (key === undefined || !this.expect("=")) return undefined;
    const value = this.value();
    return value !== undefined && this.rest() ? { key, value } : undefined;
  }

  /** A dotted key's parts, with quotes taken off. */
  key(): string[] | undefined {
    const parts: string[] = [];
    for (;;) {
      this.space();
      const part = this.part();
      if (part === undefined) return undefined;
      parts.push(part);
      this.space();
      if (this.line[this.at] !== ".") return parts;
      this.at += 1;
    }
  }

  expect(char: string): boolean {
    this.space();
    if (this.line[this.at] !== char) return false;
    this.at += 1;
    return true;
  }

  /** Whether nothing but spaces and a comment is left. */
  rest(): boolean {
    this.space();
    return this.at >= this.line.length || this.line[this.at] === "#";
  }

  private part(): string | undefined {
    const char = this.line[this.at];
    if (char === '"' || char === "'") {
      const value = this.string();
      return typeof value === "string" ? value : undefined;
    }
    const start = this.at;
    while (BARE.test(this.line[this.at] ?? "")) this.at += 1;
    return this.at > start ? this.line.slice(start, this.at) : undefined;
  }

  private value(): Value | undefined {
    this.space();
    const char = this.line[this.at];
    if (char === '"' || char === "'") return this.string();
    if (char === "{") return this.table();
    // An array was blanked to spaces, so a value can be empty. Anything else runs to the next
    // separator.
    while (this.at < this.line.length && !/[,}#\s]/.test(this.line[this.at] ?? "")) this.at += 1;
    return OTHER;
  }

  private string(): string | typeof OTHER | undefined {
    const quote = this.line[this.at] ?? "";
    if (this.line.startsWith(quote.repeat(3), this.at)) {
      const close = this.line.indexOf(quote.repeat(3), this.at + 3);
      if (close === -1) return undefined;
      this.at = close + 3;
      return OTHER;
    }
    let escaped = false;
    for (let index = this.at + 1; index < this.line.length; index += 1) {
      const char = this.line[index];
      if (quote === '"' && char === "\\") {
        escaped = true;
        index += 1;
      } else if (char === quote) {
        const inside = this.line.slice(this.at + 1, index);
        this.at = index + 1;
        return escaped ? OTHER : inside;
      }
    }
    return undefined;
  }

  private table(): Table | undefined {
    this.at += 1;
    const table: Table = new Map();
    if (this.expect("}")) return table;
    for (;;) {
      const key = this.key();
      if (key === undefined || !this.expect("=")) return undefined;
      const value = this.value();
      if (value === undefined) return undefined;
      set(table, key, value);
      if (this.expect("}")) return table;
      if (!this.expect(",")) return undefined;
    }
  }

  private space(): void {
    while (this.line[this.at] === " " || this.line[this.at] === "\t") this.at += 1;
  }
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
