// What Claude Code hands a hook on stdin, read as untrusted input.
//
// Confirmed against the hooks reference, https://code.claude.com/docs/en/hooks.md, on
// 2026-12-03:
//
// - Every event carries `session_id`, `transcript_path`, `cwd` and `hook_event_name`.
//   `prompt_id` is "UUID identifying the user prompt currently being processed ... Absent until
//   the first user input". It is a common field, so Stop carries the prompt_id of the turn it
//   ends, which is how a reply pairs with its prompt.
// - UserPromptSubmit adds `prompt`, the text as typed: a slash command arrives as typed, not
//   expanded (expansions are a separate UserPromptExpansion event). Pasted text arrives expanded,
//   between `<pasted_content id="…">` and `</pasted_content id="…">` lines.
// - UserPromptSubmit also fires on turns the person didn't type: a scheduled task or /loop, a
//   background subagent reporting back, a message from another session. No field tells them
//   apart. Cleaning (clean.ts) strips the wrappers it knows; the rest is a known gap.
// - Stop adds `stop_hook_active` and `last_assistant_message`, "the text content of Claude's
//   final response". Stop runs "when the main Claude Code agent has finished responding".
// - SubagentStop adds `agent_id`, `agent_type` and its own `last_assistant_message`. `agent_id`
//   and `agent_type` also appear on other events fired inside a subagent, or in a session run
//   with `--agent`. Either one present skips the turn, so a `--agent` session is not captured.
// - SessionEnd adds `reason`.
//
// `transcript_path` is never read: the docs call its format internal and changing.
//
// Other agents run Claude Code's hooks too. Grok Build loads Claude Code plugins by default, in
// both its surfaces, and so does Cursor. Their turns are not Claude Code's, so this plugin never
// captures them, whatever their payload looks like (otherAgentRan). Grok's docs, read on
// 2026-12-08:
//
// - Terminal UI, https://docs.grok.com/build/features/hooks: stdin is camelCase
//   (`hookEventName`, `sessionId`), and every hook process gets GROK_SESSION_ID.
// - Agents Window, https://docs.grok.com/build/agents-window/hooks: Cursor's format, whose every
//   event carries `cursor_version` and `conversation_id`.

/** A Claude Code session ID. */
export type SessionId = string & { readonly __brand: "SessionId" };

/** Claude Code's prompt_id: one turn of a session. */
export type PromptId = string & { readonly __brand: "PromptId" };

export type HookInput =
  | {
      readonly kind: "prompt";
      readonly session: SessionId;
      readonly turn: PromptId | undefined;
      readonly cwd: string | undefined;
      readonly subagent: boolean;
      readonly text: string;
      /** Set when it holds words of someone other than the person, also where it is too long to read. */
      readonly fromOthers?: boolean;
    }
  | {
      readonly kind: "reply";
      readonly session: SessionId;
      readonly turn: PromptId | undefined;
      readonly cwd: string | undefined;
      readonly subagent: boolean;
      readonly text: string;
    }
  | { readonly kind: "subagent-reply" }
  | { readonly kind: "other-agent" }
  /** A new session or a resumed one: never a clear, a compaction or a fork (told.ts). */
  | { readonly kind: "session-start"; readonly session: SessionId }
  | { readonly kind: "session-end"; readonly session: SessionId };

/**
 * An ID the plugin keys or names a file by. Claude Code's are UUIDs; anything outside this
 * shape is refused, so an ID can't reach a path or carry text.
 */
const ID = /^[A-Za-z0-9_-]{1,128}$/;

/** The longest text a hook reads. A longer one is not a turn worth keeping whole. */
export const MAX_HOOK_TEXT = 1_000_000;

function field(input: object, name: string): unknown {
  return Object.hasOwn(input, name) ? Reflect.get(input, name) : undefined;
}

function isSessionId(value: unknown): value is SessionId {
  return typeof value === "string" && ID.test(value);
}

/** `value` as a session ID, or undefined when it is not one. */
export function sessionIdOf(value: unknown): SessionId | undefined {
  return isSessionId(value) ? value : undefined;
}

function isPromptId(value: unknown): value is PromptId {
  return typeof value === "string" && ID.test(value);
}

/** `value` as a turn's ID, or undefined when it is not one. */
export function promptIdOf(value: unknown): PromptId | undefined {
  return isPromptId(value) ? value : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length <= MAX_HOOK_TEXT ? value : undefined;
}

/**
 * The tags Claude Code puts around words that are neither the person's nor of this chat's own work, such
 * as a message from another session or a channel. Teammates, subagents and background tasks work for
 * this chat, and have tags of their own (clean.ts).
 */
export const OTHERS_TAGS = [
  "cross-session-message",
  "channel",
  "webhook-payload",
  "non-user-message",
  "coordinator-task",
  "routine-fire-payload",
  "github-trigger-context",
] as const;

/** Claude Code's `channel` always names its source. A bare one is a person's own, as in a pasted feed. */
const OTHERS = new RegExp(
  `<(?:channel\\s|(?:${OTHERS_TAGS.filter((tag) => tag !== "channel").join("|")})(?![A-Za-z0-9_:.!?-]))`,
  "i",
);

/** Whether `prompt` holds words in one of OTHERS_TAGS. */
export const holdsOthers = (prompt: string): boolean => OTHERS.test(prompt);

/** A prompt's text, or "" for one too long to read: it isn't kept, but its reply still may be. */
export function promptOf(prompt: string): { readonly text: string; readonly fromOthers?: true } {
  return { text: text(prompt) ?? "", ...(holdsOthers(prompt) ? { fromOthers: true } : {}) };
}

/** Fields of Grok's and Cursor's hook input that Claude Code's never has. */
const OTHER_AGENT_FIELDS = ["cursor_version", "conversation_id", "hookEventName"] as const;

/**
 * Whether another agent, not Claude Code, ran this hook. Checked before the payload is read, so
 * a payload shaped like Claude Code's is still skipped.
 *
 * Grok's terminal UI gives every hook process GROK_SESSION_ID. The environment is inherited, so a
 * Claude Code session started from a Grok shell or hook has it too, under a session of its own.
 * So the variable marks Grok's hook only when it names the payload's own session.
 */
export function otherAgentRan(
  raw: unknown,
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return false;
  if (OTHER_AGENT_FIELDS.some((name) => Object.hasOwn(raw, name))) return true;
  const grokSession = env.GROK_SESSION_ID ?? "";
  return grokSession !== "" && field(raw, "session_id") === grokSession;
}

/** The hook input `raw` holds, or undefined when it is not one this plugin captures from. */
export function hookInputOf(raw: unknown): HookInput | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const event = field(raw, "hook_event_name");
  const session = field(raw, "session_id");
  if (!isSessionId(session)) return undefined;
  const promptId = field(raw, "prompt_id");
  const turn = isPromptId(promptId) ? promptId : undefined;
  const cwdValue = field(raw, "cwd");
  const cwd = typeof cwdValue === "string" && cwdValue.length > 0 ? cwdValue : undefined;
  const subagent = field(raw, "agent_id") !== undefined || field(raw, "agent_type") !== undefined;
  switch (event) {
    case "UserPromptSubmit": {
      const prompt = field(raw, "prompt");
      if (typeof prompt !== "string") return undefined;
      return {
        kind: "prompt",
        session,
        turn,
        cwd,
        subagent,
        ...promptOf(prompt),
      };
    }
    case "Stop": {
      const reply = text(field(raw, "last_assistant_message"));
      return reply === undefined
        ? undefined
        : { kind: "reply", session, turn, cwd, subagent, text: reply };
    }
    case "SubagentStop":
      return { kind: "subagent-reply" };
    case "SessionEnd":
      return { kind: "session-end", session };
    default:
      return undefined;
  }
}

/** How a Claude Code session started, as SessionStart's `source` says; "other" for any new one. */
export type SessionSource = "startup" | "resume" | "clear" | "compact" | "fork" | "other";

const SESSION_SOURCES = ["startup", "resume", "clear", "compact", "fork"] as const;

function isSessionSource(value: unknown): value is SessionSource {
  return SESSION_SOURCES.some((source) => source === value);
}

/**
 * The Metaphor forget tool, as Claude Code names an MCP tool: `mcp__<server>__forget`, where a
 * plugin's server is `plugin_<plugin>_<server>`. The plugin's server is `metaphor`, and a person
 * may connect it under a name of their own that still says metaphor.
 */
export const FORGET_TOOL = /^mcp__[A-Za-z0-9_-]*metaphor[A-Za-z0-9_-]*__forget$/;

/** The hooks recall runs on that capture does not. */
export type RecallHookInput =
  | {
      readonly kind: "session-start";
      readonly session: SessionId;
      readonly cwd: string | undefined;
      readonly source: SessionSource;
    }
  | { readonly kind: "forget-tool"; readonly session: SessionId };

/** The recall hook input `raw` holds, or undefined when it is not one. */
export function recallHookInputOf(raw: unknown): RecallHookInput | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const session = field(raw, "session_id");
  if (!isSessionId(session)) return undefined;
  switch (field(raw, "hook_event_name")) {
    case "SessionStart": {
      const value = field(raw, "source");
      const source = isSessionSource(value) ? value : "other";
      const cwdValue = field(raw, "cwd");
      const cwd = typeof cwdValue === "string" && cwdValue.length > 0 ? cwdValue : undefined;
      return { kind: "session-start", session, cwd, source };
    }
    case "PostToolUse": {
      const tool = field(raw, "tool_name");
      return typeof tool === "string" && FORGET_TOOL.test(tool)
        ? { kind: "forget-tool", session }
        : undefined;
    }
    default:
      return undefined;
  }
}
