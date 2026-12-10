// Adding one entry to a person's JSON or JSONC settings file while keeping everything else in
// it: their other servers, comments, key order, indentation and line ends.

import { findNodeAtLocation, type Node, type ParseError, parseTree } from "jsonc-parser";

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
  const root = readTree(before);
  if (root === undefined) return { kind: "unreadable", reason: "it isn't valid JSON" };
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
  const style = { eol: before.includes("\r\n") ? "\r\n" : "\n", unit: indentOf(before) };
  const after = withEntry(before, root, path, entry, style);
  // Read the result back, so a file this edit misjudged is never written.
  const check = readTree(after);
  const written = check === undefined ? undefined : findNodeAtLocation(check, [...path]);
  if (written === undefined || !same(valueAt(written), entry)) {
    return { kind: "unreadable", reason: "setup couldn't place the entry in it" };
  }
  return { kind: "write", after };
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
  const lineEnd = text.slice(anchor).search(/\r?\n/) + anchor;
  const added = splice(text, lineEnd, lineEnd, `${style.eol}${indent}${property}`);
  return comma === undefined ? splice(added, end, end, ",") : added;
}

/** Where the comma after `offset` is, past spaces and comments, if the next token is one. */
function commaAfter(text: string, offset: number): number | undefined {
  let at = offset;
  while (at < text.length) {
    if (/\s/.test(text[at] ?? "")) at += 1;
    else if (text.startsWith("//", at)) {
      const end = text.indexOf("\n", at);
      at = end === -1 ? text.length : end;
    } else if (text.startsWith("/*", at)) {
      const end = text.indexOf("*/", at + 2);
      at = end === -1 ? text.length : end + 2;
    } else return text[at] === "," ? at : undefined;
  }
  return undefined;
}

function serialise(value: unknown, indent: string, style: Style): string {
  return JSON.stringify(value, null, style.unit).replaceAll("\n", `${style.eol}${indent}`);
}

function splice(text: string, from: number, to: number, insert: string): string {
  return text.slice(0, from) + insert + text.slice(to);
}

function lineIndent(text: string, offset: number): string {
  const start = Math.max(text.lastIndexOf("\n", offset - 1) + 1, 0);
  return /^[ \t]*/.exec(text.slice(start))?.[0] ?? "";
}

/** Whether a readable file already has something at `path`. */
/** Whether a settings file's text is one setup can read: empty, or a JSON or JSONC object. */
export function isReadable(text: string): boolean {
  return text.trim() === "" || readTree(text) !== undefined;
}

export function hasPath(text: string, path: readonly string[]): boolean {
  const root = readTree(text);
  return root !== undefined && findNodeAtLocation(root, [...path]) !== undefined;
}

function readTree(text: string): Node | undefined {
  const errors: ParseError[] = [];
  const root = parseTree(text, errors, { allowTrailingComma: true, disallowComments: false });
  return errors.length > 0 || root?.type !== "object" ? undefined : root;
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

/** The file's own indent: a tab, or the smallest run of spaces that starts a line. */
function indentOf(text: string): string {
  let smallest: number | undefined;
  for (const line of text.split(/\r?\n/)) {
    const lead = /^([ \t]+)\S/.exec(line)?.[1];
    if (lead === undefined) continue;
    if (lead.startsWith("\t")) return "\t";
    smallest = Math.min(smallest ?? lead.length, lead.length);
  }
  return " ".repeat(smallest ?? 2);
}
