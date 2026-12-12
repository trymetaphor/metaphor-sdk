// Adding one entry to a person's JSON or JSONC settings file while keeping everything else in
// it: their other servers, comments, key order, indentation and line ends.

import {
  createScanner,
  findNodeAtLocation,
  type Node,
  type ParseError,
  parseTree,
} from "jsonc-parser";

export type EntryPlan =
  | { readonly kind: "same" }
  | { readonly kind: "write"; readonly after: string }
  | { readonly kind: "unreadable"; readonly reason: string };

/** The file with `entry` at `path`. `before` is undefined for a file that doesn't exist yet. */
export function planEntry(
  before: string | undefined,
  path: readonly string[],
  entry: unknown,
): EntryPlan {
  if (before === undefined || before.trim() === "") {
    return { kind: "write", after: `${JSON.stringify(nest(path, entry), null, 2)}\n` };
  }
  const tree = readTree(before);
  if ("reason" in tree) return { kind: "unreadable", reason: tree.reason };
  const root = tree.root;
  let node: Node | undefined = root;
  for (const key of path) {
    if (node.type !== "object") {
      return {
        kind: "unreadable",
        reason: `it holds something other than an object where ${key} goes`,
      };
    }
    const matches: Node[] = (node.children ?? []).filter(
      (property) => property.children?.[0]?.value === key,
    );
    // Agents read a repeated key differently, so setup can't tell which one counts.
    if (matches.length > 1) return { kind: "unreadable", reason: `it has ${key} more than once` };
    node = matches[0]?.children?.[1];
    if (node === undefined) break;
  }
  if (node !== undefined && same(valueAt(node), entry)) return { kind: "same" };
  const style = { eol: eolOf(before), unit: indentOf(before) };
  const after = withEntry(before, root, path, entry, style);
  // Read the result back, so a file this edit misjudged is never written.
  const check = readTree(after);
  const written = "reason" in check ? undefined : findNodeAtLocation(check.root, [...path]);
  if (written === undefined || !same(valueAt(written), entry)) {
    return { kind: "unreadable", reason: "setup couldn't place the entry in it" };
  }
  return { kind: "write", after };
}

/**
 * The file without whatever is at `path`, and nothing else changed. `same` when there is nothing
 * there, or no file at all.
 */
export function planRemoval(before: string | undefined, path: readonly string[]): EntryPlan {
  if (before === undefined || before.trim() === "") return { kind: "same" };
  const tree = readTree(before);
  if ("reason" in tree) return { kind: "unreadable", reason: tree.reason };
  const root = tree.root;
  let node: Node = root;
  let found: { object: Node; property: Node } | undefined;
  for (const key of path) {
    // Nothing that isn't an object can hold the entry, so there is nothing to remove.
    if (node.type !== "object") return { kind: "same" };
    const matches: Node[] = (node.children ?? []).filter(
      (child) => child.children?.[0]?.value === key,
    );
    if (matches.length > 1) return { kind: "unreadable", reason: `it has ${key} more than once` };
    const property = matches[0];
    const value = property?.children?.[1];
    if (property === undefined || value === undefined) return { kind: "same" };
    found = { object: node, property };
    node = value;
  }
  if (found === undefined) return { kind: "same" };
  const { text: after, start, end } = withoutProperty(before, found.object, found.property);
  // Read the result back: it must be the file as it was, less the one entry, or it isn't written.
  const check = readTree(after);
  const expected = valueAt(root);
  const parent = path
    .slice(0, -1)
    .reduce<unknown>((value, key) => (isObject(value) ? value[key] : undefined), expected);
  if (isObject(parent)) delete parent[path.at(-1) ?? ""];
  // Every comment outside the stretch cut out must come through unchanged.
  const kept = comments(before).filter(
    (at) => at.offset < start || at.offset + at.text.length > end,
  );
  // Some agents parse comments but not a trailing comma, so the cut must not leave one.
  if (
    "reason" in check ||
    !same(valueAt(check.root), expected) ||
    !same(
      comments(after).map((at) => at.text),
      kept.map((at) => at.text),
    ) ||
    (!hasTrailingComma(before) && hasTrailingComma(after))
  ) {
    return { kind: "unreadable", reason: "setup couldn't take the entry out of it cleanly" };
  }
  return { kind: "write", after };
}

/**
 * The text less one property and the comma that separates it, cut by offset so that every
 * other byte, comment and line stays as it was, and the stretch of the old text it cut out.
 * jsonc-parser's own edit would reformat the property before it.
 */
function withoutProperty(
  text: string,
  object: Node,
  property: Node,
): { text: string; start: number; end: number } {
  const siblings = object.children ?? [];
  const index = siblings.indexOf(property);
  const previous = siblings[index - 1];
  const next = siblings[index + 1];
  let start = property.offset;
  let end = property.offset + property.length;
  // Its own comma, which comes before the next property or is a trailing one.
  const after = commaBetween(text, end, next?.offset ?? object.offset + object.length - 1);
  const before =
    previous === undefined
      ? undefined
      : commaBetween(text, previous.offset + previous.length, start);
  if (after !== undefined) {
    end = after + 1;
    while (/[ \t]/.test(text[end] ?? "")) end += 1;
  }
  // A property on lines of its own goes with those lines. A line ends at LF, CRLF or a lone
  // CR, as it does for jsonc-parser.
  const lineStart =
    Math.max(text.lastIndexOf("\n", start - 1), text.lastIndexOf("\r", start - 1)) + 1;
  const lineBreak = text.slice(end).search(/[\r\n]/);
  if (
    /^[ \t]*$/.test(text.slice(lineStart, start)) &&
    lineBreak !== -1 &&
    /^[ \t]*$/.test(text.slice(end, end + lineBreak))
  ) {
    const lineEnd = end + lineBreak;
    start = lineStart;
    end = lineEnd + (text.startsWith("\r\n", lineEnd) ? 2 : 1);
  }
  const cut = text.slice(0, start) + text.slice(end);
  // The last property: the comma after the one before it would now trail, so it goes too.
  if (after === undefined && before !== undefined) {
    return { text: cut.slice(0, before) + cut.slice(before + 1), start, end };
  }
  return { text: cut, start, end };
}

/**
 * The offset of the comma between two values. Only spaces, comments and commas lie between
 * them, and jsonc-parser's scanner reads comments exactly as its parser does, so a comma inside
 * one is never taken.
 */
function commaBetween(text: string, from: number, to: number): number | undefined {
  const comma = tokens(text.slice(from, to)).find((token) => token.text === ",");
  return comma === undefined ? undefined : from + comma.offset;
}

interface Token {
  readonly offset: number;
  readonly text: string;
}

/** Every token in the text, comments and spaces included, as jsonc-parser's scanner reads it. */
function tokens(text: string): Token[] {
  const scanner = createScanner(text, false);
  const found: Token[] = [];
  for (;;) {
    scanner.scan();
    // The scanner can report a token past the end, as for an unclosed comment, so the text's
    // length ends the loop rather than the token.
    const offset = scanner.getTokenOffset();
    if (offset >= text.length) return found;
    found.push({ offset, text: text.slice(offset, offset + scanner.getTokenLength()) });
  }
}

/**
 * Every comment in a file setup could read. In a valid file each token that starts with a slash
 * is a comment, since a string's token starts with its quote.
 */
function comments(text: string): Token[] {
  return tokens(text).filter((token) => token.text.startsWith("/"));
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface Style {
  readonly eol: string;
  readonly unit: string;
}

/**
 * The text with `entry` at `path`, touching only the characters it must: the old value when
 * there is one, or else a comma after the last property and the new property on its own line,
 * at that property's indent. Comments, and the comma a property may already have, stay put.
 */
function withEntry(
  text: string,
  root: Node,
  path: readonly string[],
  entry: unknown,
  style: Style,
): string {
  let object = root;
  let depth = 0;
  for (; depth < path.length; depth += 1) {
    const property = object.children?.find((child) => child.children?.[0]?.value === path[depth]);
    const value = property?.children?.[1];
    if (property === undefined || value === undefined) break;
    if (depth === path.length - 1) {
      const indent = lineIndent(text, property.offset);
      return splice(
        text,
        value.offset,
        value.offset + value.length,
        serialise(entry, indent, style),
      );
    }
    object = value;
  }
  const key = path[depth] ?? "";
  const value = path
    .slice(depth + 1)
    .reduceRight<unknown>((inner, part) => ({ [part]: inner }), entry);
  const close = object.offset + object.length - 1;
  const outer = lineIndent(text, object.offset);
  const last = object.children?.at(-1);
  if (last === undefined) {
    let from = close;
    while (from > object.offset + 1 && /\s/.test(text[from - 1] ?? "")) from -= 1;
    const indent = outer + style.unit;
    const property = `${JSON.stringify(key)}: ${serialise(value, indent, style)}`;
    return splice(text, from, close, `${style.eol}${indent}${property}${style.eol}${outer}`);
  }
  const end = last.offset + last.length;
  const comma = commaAfter(text, end);
  if (!/[\r\n]/.test(text.slice(end, close))) {
    const property = `${JSON.stringify(key)}: ${JSON.stringify(value)}`;
    return comma === undefined
      ? splice(text, end, end, `, ${property}`)
      : splice(text, comma + 1, comma + 1, ` ${property}`);
  }
  const indent = lineIndent(text, last.offset);
  const property = `${JSON.stringify(key)}: ${serialise(value, indent, style)}`;
  const anchor = comma ?? end;
  const lineEnd = text.slice(anchor).search(/[\r\n]/) + anchor;
  const added = splice(text, lineEnd, lineEnd, `${style.eol}${indent}${property}`);
  return comma === undefined ? splice(added, end, end, ",") : added;
}

/** Where the comma after `offset` is, past spaces and comments, if the next token is one. */
function commaAfter(text: string, offset: number): number | undefined {
  const next = tokens(text.slice(offset)).find(
    (token) => token.text.trim() !== "" && !token.text.startsWith("/"),
  );
  return next?.text === "," ? offset + next.offset : undefined;
}

function serialise(value: unknown, indent: string, style: Style): string {
  return JSON.stringify(value, null, style.unit).replaceAll("\n", `${style.eol}${indent}`);
}

function splice(text: string, from: number, to: number, insert: string): string {
  return text.slice(0, from) + insert + text.slice(to);
}

function lineIndent(text: string, offset: number): string {
  const start =
    Math.max(text.lastIndexOf("\n", offset - 1), text.lastIndexOf("\r", offset - 1)) + 1;
  return /^[ \t]*/.exec(text.slice(start))?.[0] ?? "";
}

/** Whether a settings file's text is one setup can read: empty, or a JSON or JSONC object. */
export function isReadable(text: string): boolean {
  return text.trim() === "" || "root" in readTree(text);
}

/** Whether a readable file already has something at `path`. */
export function hasPath(text: string, path: readonly string[]): boolean {
  const tree = readTree(text);
  return "root" in tree && findNodeAtLocation(tree.root, [...path]) !== undefined;
}

/**
 * Deeper than any agent's settings go. Reading and comparing a file recurses once per level, so
 * a limit keeps a deep file from exhausting the stack.
 */
const MAX_DEPTH = 64;

type Tree = { readonly root: Node } | { readonly reason: string };

function readTree(text: string): Tree {
  const unread = { reason: "it isn't valid JSON" };
  if (depthOf(text) > MAX_DEPTH) return { reason: `it nests more than ${MAX_DEPTH} levels deep` };
  const errors: ParseError[] = [];
  const root = parseTree(text, errors, { allowTrailingComma: true, disallowComments: false });
  return errors.length > 0 || root?.type !== "object" ? unread : { root };
}

/** How deep the text's objects and arrays nest, counted without recursion. */
function depthOf(text: string): number {
  let depth = 0;
  let deepest = 0;
  for (const token of tokens(text)) {
    if (token.text === "{" || token.text === "[") {
      depth += 1;
      deepest = Math.max(deepest, depth);
    } else if (token.text === "}" || token.text === "]") depth -= 1;
  }
  return deepest;
}

/** Whether the text has a trailing comma, which strict parsers that allow comments reject. */
function hasTrailingComma(text: string): boolean {
  const errors: ParseError[] = [];
  parseTree(text, errors, { allowTrailingComma: false, disallowComments: false });
  return errors.length > 0;
}

function nest(path: readonly string[], entry: unknown): unknown {
  return path.reduceRight<unknown>((inner, key) => ({ [key]: inner }), entry);
}

function valueAt(node: Node): unknown {
  switch (node.type) {
    case "object":
      return Object.fromEntries(
        (node.children ?? []).map((property) => [
          property.children?.[0]?.value,
          property.children?.[1] === undefined ? undefined : valueAt(property.children[1]),
        ]),
      );
    case "array":
      return (node.children ?? []).map((child) => valueAt(child));
    default:
      return node.value;
  }
}

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const left = Object.entries(a);
  const right = new Map(Object.entries(b));
  return (
    left.length === right.size &&
    left.every(([key, value]) => right.has(key) && same(value, right.get(key)))
  );
}

/**
 * The file's own line end: CRLF if it has one, else LF, else a lone CR. A line ends at any of
 * the three for jsonc-parser, so an added line must end the way the file's lines do.
 */
function eolOf(text: string): string {
  if (text.includes("\r\n")) return "\r\n";
  if (text.includes("\n") || !text.includes("\r")) return "\n";
  return "\r";
}

/** The file's own indent: a tab, or the smallest run of spaces that starts a line. */
function indentOf(text: string): string {
  let smallest: number | undefined;
  for (const line of text.split(/\r\n|\r|\n/)) {
    const lead = /^([ \t]+)\S/.exec(line)?.[1];
    if (lead === undefined) continue;
    if (lead.startsWith("\t")) return "\t";
    smallest = Math.min(smallest ?? lead.length, lead.length);
  }
  return " ".repeat(smallest ?? 2);
}
