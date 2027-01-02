// Cleaning a captured text before it is spooled (docs/auto-capture-design.md, section 1).
//
// 1. Strip what Claude Code or a hook put around the person's words: reminders, messages from
//    other sessions with the line Claude Code puts before them, teammates, channels and
//    webhooks, command output, notices from background tasks, and `<<name>>` sentinels such as
//    `<<autonomous-loop>>`. A block is removed whole, outermost first, so a block nested in
//    another of its kind can't leak its tail. An unclosed block is cut to the end of the text,
//    so a wrapper can't leak by losing its close.
// 2. A slash command keeps only the line that was typed, such as `/review 412`. It is read after
//    step 1, so a command wrapper inside a reminder is never taken for the person's command.
// 3. A prompt that still starts with a tag a person doesn't usually type, or with a `<<`
//    sentinel, is skipped whole. Claude Code adds wrappers in new releases; an unknown one is
//    skipped, never kept.
// 4. A prompt loses the `[Image #N]` placeholders Claude Code puts where an image was pasted. The
//    image never reaches a hook, so a placeholder says nothing.
// 5. A text that is mostly secret is dropped. What is left is masked with the developer rules.
// 6. A text with nothing left to say is skipped, and a long one is cut to the server's limit.
//
// The marker lines Claude Code puts around pasted text are dropped at step 2, and each step after
// it follows where the pasted parts went (pasted.ts), so they fit the text that is sent.
//
// The tags were taken from what Claude Code 2.1.335 emits (its binary) and its hooks reference
// (https://code.claude.com/docs/en/hooks.md). Every step runs in time linear in the text's
// length: each scan moves forward only.

import type { PastedPart } from "@metaphorlabs/contract/capture";
import { mostlySecret, redactDeveloper, redactLines, SECRET_MARK } from "@metaphorlabs/secrets";
import type { Role } from "./keys.ts";
import {
  type Marked,
  pastedPartsOf,
  rewriteMarked,
  sliceMarked,
  takePasteMarkers,
  trimMarked,
} from "./pasted.ts";
import { OTHERS_TAGS } from "./payload.ts";

/** The longest text the server keeps for one turn, in characters (code points). */
export const MAX_TURN_TEXT = 32_000;

/**
 * Blocks removed whole, with what they hold, from prompts and replies alike: this chat's own work, and
 * what others sent. A prompt that holds one of OTHERS_TAGS isn't kept, nor is its reply (capture.ts).
 */
const INJECTED: ReadonlySet<string> = new Set([
  ...OTHERS_TAGS,
  "system-reminder",
  "system_reminder",
  "system-note",
  "local-command-stdout",
  "local-command-stderr",
  "local-command-caveat",
  "user-prompt-submit-hook",
  "task-notification",
  "bash-input",
  "bash-stdout",
  "bash-stderr",
  "teammate-message",
  "agent-message",
  "skill-watcher-idle-wake",
  "persisted-output",
  "truncated-output",
  "interrupted-output",
  "repl-output",
  "new-diagnostics",
  "ide_selection",
  "ide_opened_file",
  "mcp-resource",
  "mcp-server-note",
  "guidance-loaded",
]);

/** Claude Code's wrapper around a slash command, read for the typed line and then removed. */
const COMMAND_TAGS: ReadonlySet<string> = new Set([
  "command-name",
  "command-message",
  "command-args",
]);

/** Tags a person types at the start of a prompt, such as pasted HTML or XML. */
const TYPED_TAGS: ReadonlySet<string> = new Set([
  "!--",
  "!doctype",
  "?xml",
  "a",
  "body",
  "button",
  "code",
  "div",
  "form",
  "h1",
  "h2",
  "h3",
  "head",
  "html",
  "img",
  "input",
  "li",
  "p",
  "pre",
  "script",
  "section",
  "span",
  "style",
  "svg",
  "table",
  "template",
  "ul",
]);

/** The longest tag name read; a longer run of name characters is not a tag. */
const MAX_TAG_NAME = 64;

export type Cleaned =
  | {
      readonly kind: "keep";
      readonly text: string;
      readonly truncated: boolean;
      /** The parts of `text` that marker lines said were pasted. Unset when none did. */
      readonly pasted?: readonly PastedPart[];
    }
  | { readonly kind: "secret" }
  | { readonly kind: "injected" }
  | { readonly kind: "empty" };

interface Tag {
  /** The tag's name, lowercase. */
  readonly name: string;
  readonly close: boolean;
  readonly selfClosing: boolean;
  /** The index just past the tag's `>`, or -1 when the text has no `>` after it. */
  readonly end: number;
}

/**
 * Reads tags at increasing positions of one text. The search for each tag's `>` is shared, so
 * reading every tag of a text is linear in its length.
 */
class TagReader {
  private readonly text: string;
  /** Where the last `>` search ended: -2 before the first, -1 when there is none left. */
  private gt = -2;

  constructor(text: string) {
    this.text = text;
  }

  /** The tag starting at `at`, which holds `<`, or undefined when none starts there. */
  at(at: number): Tag | undefined {
    const text = this.text;
    let i = at + 1;
    const close = text[i] === "/";
    if (close) i += 1;
    const start = i;
    while (
      i < text.length &&
      i - start <= MAX_TAG_NAME &&
      /[A-Za-z0-9_:.!?-]/.test(text[i] ?? "")
    ) {
      i += 1;
    }
    if (i === start || i - start > MAX_TAG_NAME || !/[A-Za-z!?]/.test(text[start] ?? "")) {
      return undefined;
    }
    const next = text[i];
    if (next !== undefined && next !== ">" && next !== "/" && !/\s/.test(next)) return undefined;
    if (this.gt !== -1 && this.gt < i) this.gt = text.indexOf(">", i);
    const end = this.gt === -1 ? -1 : this.gt + 1;
    return {
      name: text.slice(start, i).toLowerCase(),
      close,
      selfClosing: end !== -1 && text[end - 2] === "/",
      end,
    };
  }
}

/**
 * `text` without any block whose tag is in `names`. Blocks are removed outermost first: inside
 * one, a nested block of the same name must close before the outer one does. A stray close tag
 * is removed, and an unclosed block runs to the end of the text.
 */
function stripBlocks(text: string, names: ReadonlySet<string>): string {
  const tags = new TagReader(text);
  let out = "";
  let from = 0;
  let open: { name: string; depth: number } | undefined;
  for (let at = text.indexOf("<"); at !== -1; at = text.indexOf("<", at + 1)) {
    const tag = tags.at(at);
    if (tag === undefined || !names.has(tag.name)) continue;
    if (open === undefined) {
      out += text.slice(from, at);
      if (tag.end === -1) return out;
      from = tag.end;
      if (!tag.close && !tag.selfClosing) open = { name: tag.name, depth: 1 };
    } else if (tag.name === open.name) {
      if (tag.end === -1) return out;
      if (tag.selfClosing) continue;
      open.depth += tag.close ? -1 : 1;
      if (open.depth === 0) {
        open = undefined;
        from = tag.end;
      }
    }
  }
  return open === undefined ? out + text.slice(from) : out;
}

/**
 * The line Claude Code 2.1.353 puts before a message from another session: "Another Claude
 * session sent a message:", then the `<cross-session-message>` block. It is removed only where
 * that block follows it, so a person who types the sentence keeps it.
 */
const PEER_LEAD =
  /(^|\n)[ \t]*Another Claude session sent a message:[ \t]*(?:\r?\n[ \t]*)?(?=<cross-session-message[\s>/])/g;

/** `text` without the line that introduces a message from another session (PEER_LEAD). */
function stripPeerLead(text: string): string {
  return text.replace(PEER_LEAD, "$1");
}

/** `text` without `<<name>>` sentinels, which Claude Code sends as prompts of its own. */
function stripSentinels(text: string): string {
  return text.replace(/<<[A-Za-z][A-Za-z0-9_-]{0,63}>>/g, "");
}

/** The inner text of the first `<name>` block, or undefined. */
function blockText(text: string, name: string): string | undefined {
  const tags = new TagReader(text);
  for (let at = text.indexOf(`<${name}`); at !== -1; at = text.indexOf(`<${name}`, at + 1)) {
    const tag = tags.at(at);
    if (tag === undefined || tag.name !== name || tag.close || tag.end === -1) continue;
    const end = text.indexOf(`</${name}>`, tag.end);
    return end === -1 ? undefined : text.slice(tag.end, end);
  }
  return undefined;
}

/** A command name as Claude Code writes one: a slash, then letters, digits and `:._-`. */
const COMMAND_NAME = /^\/?[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/;

/** The person's own words, and whether they are a slash command, which is sent as one line. */
type Own = Marked & { readonly command?: true };

/** A slash command with `rewrite` done to its arguments alone. They are trimmed after it. */
function withArguments(command: Marked, rewrite: (part: string) => string): Marked {
  // A name holds no space, so the first one ends it. The name was never pasted.
  const lead = command.text.indexOf(" ") + 1;
  const args = trimMarked(rewriteMarked(sliceMarked(command, lead, command.text.length), rewrite));
  return {
    text: command.text.slice(0, lead) + args.text,
    pasted: args.pasted.map(({ from, to }) => ({ from: from + lead, to: to + lead })),
  };
}

/** A slash command on one line, as it is sent. */
const oneLine = (command: Marked): Marked =>
  withArguments(command, (part) => part.replace(/\s+/g, " "));

/**
 * A slash command on one line, with its secrets masked. Those known only by the line they stand on,
 * such as a YAML value under its key, are masked before the lines are joined, and the rest after,
 * once a name and its value, or a token and its end, are on one line.
 */
const maskedCommand = (command: Marked): Marked =>
  rewriteMarked(oneLine(withArguments(command, redactLines)), redactDeveloper);

/**
 * What a person typed as a slash command, rebuilt from Claude Code's command wrapper in
 * `text`, which injected blocks were already stripped from `prompt` to give. Undefined when there is no wrapper,
 * and "bad" when the wrapper doesn't hold a command name.
 */
function typedCommand(text: string, prompt: string): Own | "bad" | undefined {
  const raw = blockText(text, "command-name");
  if (raw === undefined) return undefined;
  const name = raw.trim();
  if (!COMMAND_NAME.test(name)) return "bad";
  const command = name.startsWith("/") ? name : `/${name}`;
  const args = trimMarked(
    takePasteMarkers(stripBlocks(blockText(text, "command-args") ?? "", COMMAND_TAGS), prompt),
  );
  if (args.text.length === 0) return { text: command, pasted: [] };
  const lead = `${command} `;
  return {
    text: `${lead}${args.text}`,
    pasted: args.pasted.map(({ from, to }) => ({
      from: from + lead.length,
      to: to + lead.length,
    })),
    command: true,
  };
}

/**
 * `text` with every injected block and sentinel removed and a slash command cut to its typed
 * line. Undefined when what is left is not the person's words.
 */
export function stripInjected(text: string): string | undefined {
  const own = stripInjectedMarked(text);
  return (own?.command ? oneLine(own) : own)?.text;
}

/** stripInjected, with which parts of what is left were pasted. */
function stripInjectedMarked(text: string): Own | undefined {
  const stripped = stripSentinels(stripBlocks(stripPeerLead(text), INJECTED));
  const command = typedCommand(stripped, text);
  if (command === "bad") return undefined;
  if (command !== undefined) return command;
  return trimMarked(takePasteMarkers(stripBlocks(stripped, COMMAND_TAGS), text));
}

/**
 * Whether a prompt starts with something a person doesn't type: a `<<` sentinel or a tag not
 * in TYPED_TAGS. Claude Code wraps the turns it makes itself in such tags.
 */
export function wrapped(text: string): boolean {
  const start = text.trimStart();
  if (start.startsWith("<<")) return true;
  if (!start.startsWith("<")) return false;
  const tag = new TagReader(start).at(0);
  return tag !== undefined && !TYPED_TAGS.has(tag.name);
}

/**
 * `text` cut to MAX_TURN_TEXT characters, at the last paragraph break before the limit when
 * there is one. Characters are code points, as the server counts them.
 */
export function truncate(text: string): { text: string; truncated: boolean } {
  const points = Array.from(text);
  if (points.length <= MAX_TURN_TEXT) return { text, truncated: false };
  const head = points.slice(0, MAX_TURN_TEXT).join("");
  const breakAt = head.lastIndexOf("\n\n");
  return { text: (breakAt > 0 ? head.slice(0, breakAt) : head).trimEnd(), truncated: true };
}

/**
 * A run of Claude Code's placeholders for a pasted image, "[Image #2]", each with one space after
 * it, so the words either side stay one space apart. Each starts with a fixed `[` and nothing in
 * one can start the next, so the scan is linear.
 */
const IMAGE_PLACEHOLDERS = /(?:\[Image #\d{1,9}\][ \t]?)+/g;

/**
 * `text` without Claude Code's image placeholders (IMAGE_PLACEHOLDERS). A run with a word against
 * each side leaves one space, so "see[Image #1]here" reads "see here", not "seehere".
 */
export function stripImagePlaceholders(text: string): string {
  return text.replace(IMAGE_PLACEHOLDERS, (run: string, at: number) => {
    const before = text[at - 1];
    const after = text[at + run.length];
    return before === undefined || after === undefined || /\s/.test(before) || /\s/.test(after)
      ? ""
      : " ";
  });
}

/** Whether `text` says nothing: no letter or digit in any script. */
function trivial(text: string): boolean {
  return !/[\p{L}\p{N}]/u.test(text);
}

/** Cleans one side of a turn: what to spool, or why it is skipped. */
export function clean(text: string, role: Role = "user"): Cleaned {
  const injectedOut = stripInjectedMarked(text);
  if (injectedOut === undefined) return { kind: "injected" };
  // A reply that names an image placeholder is Claude's own words about it, and stays.
  const own =
    role === "user" ? trimMarked(rewriteMarked(injectedOut, stripImagePlaceholders)) : injectedOut;
  const stripped = own.text;
  // Known blocks are gone from `stripped`, so a tag still at its start is an unknown wrapper.
  if (role === "user" && (text.trimStart().startsWith("<<") || wrapped(stripped))) {
    return { kind: "injected" };
  }
  const { command } = injectedOut;
  if (mostlySecret(stripped) || (command && mostlySecret(oneLine(own).text))) {
    return { kind: "secret" };
  }
  const marked = trimMarked(command ? maskedCommand(own) : rewriteMarked(own, redactDeveloper));
  const masked = marked.text;
  if (trivial(masked.replaceAll(SECRET_MARK, ""))) return { kind: "empty" };
  const cut = truncate(masked);
  // A cut text is the start of `masked`, so the parts are cut at the same place.
  const pasted = pastedPartsOf(sliceMarked(marked, 0, cut.text.length));
  return {
    kind: "keep",
    text: cut.text,
    truncated: cut.truncated,
    ...(role === "user" && pasted.length > 0 ? { pasted } : {}),
  };
}
