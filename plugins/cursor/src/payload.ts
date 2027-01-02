// What Cursor hands a hook on stdin, read as untrusted input.
//
// Cursor publishes its hook inputs in prose (https://docs.grok.com/build/agents-window/hooks, read
// 2026-12-08) and adds fields from release to release, so a field this plugin does not read is
// ignored. A field it does read must be there in the right type, or the input is "unreadable":
// counted, and nothing is sent (run.ts).
//
// - Every event carries `conversation_id`, the session, and `hook_event_name`.
// - beforeSubmitPrompt carries `prompt` and `generation_id`, the turn.
// - afterAgentResponse carries the reply's `text` for a `generation_id`. stop then says how that
//   turn ended: `completed`, `aborted` or `error`.
// - sessionStart runs when a conversation is created. It carries `is_background_agent`, and the
//   conversation's ID as `session_id` too.
// - `workspace_roots` names the folders open; the first is the turn's folder. A hook does not run
//   there (stop runs in the workspace, the others in the plugin's folder), so the process's own
//   folder is never read.
//
// - workspaceOpen carries nothing this plugin reads.
//
// `user_email`, `transcript_path`, `attachments`, the agent's thoughts and every tool's input and
// output are never read.

import { isAbsolute } from "node:path";
import {
  MAX_HOOK_TEXT,
  type PromptId,
  promptIdOf,
  promptOf,
  type SessionId,
  sessionIdOf,
} from "@metaphorlabs/claude-code-plugin/core";

export type StopStatus = "completed" | "aborted" | "error" | "other";

export type CursorEvent =
  | {
      readonly kind: "session-start";
      readonly background: boolean;
      /** Undefined when Cursor names none that can be read. */
      readonly session: SessionId | undefined;
    }
  | {
      readonly kind: "prompt";
      readonly session: SessionId;
      readonly turn: PromptId;
      readonly cwd: string | undefined;
      readonly text: string;
      readonly fromOthers?: boolean;
    }
  | {
      readonly kind: "response";
      readonly session: SessionId;
      readonly turn: PromptId;
      readonly cwd: string | undefined;
      readonly text: string;
    }
  | {
      readonly kind: "stop";
      readonly session: SessionId;
      readonly turn: PromptId;
      readonly cwd: string | undefined;
      readonly status: StopStatus;
    }
  | { readonly kind: "subagent-stop" }
  | { readonly kind: "session-end"; readonly session: SessionId }
  | { readonly kind: "workspace-open" };

/** What a hook input is: an event to act on, one to leave alone, or a shape we don't know. */
export type CursorInput = CursorEvent | "ignore" | "unreadable";

/** The hook events hooks/hooks.json runs this plugin for. */
export const EVENTS = [
  "sessionStart",
  "beforeSubmitPrompt",
  "afterAgentResponse",
  "stop",
  "subagentStop",
  "sessionEnd",
] as const;

const KNOWN_EVENTS: ReadonlySet<string> = new Set(EVENTS);

/** An own data field of `raw`, never a getter or an inherited one. */
function field(raw: object, name: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(raw, name);
  return descriptor !== undefined && "value" in descriptor ? descriptor.value : undefined;
}

/**
 * The first workspace folder, when it is an absolute path; undefined when Cursor names none or a
 * relative one; "unreadable" when the list or its first entry is the wrong type.
 */
function folderOf(raw: object): string | undefined | "unreadable" {
  const roots = field(raw, "workspace_roots");
  if (!Array.isArray(roots)) return "unreadable";
  if (roots.length === 0) return undefined;
  const first: unknown = roots[0];
  if (typeof first !== "string") return "unreadable";
  return first.length > 0 && isAbsolute(first) ? first : undefined;
}

function statusOf(value: unknown): StopStatus | undefined {
  if (typeof value !== "string") return undefined;
  return value === "completed" || value === "aborted" || value === "error" ? value : "other";
}

/** What the plugin does with the hook input `raw`. Never throws on JSON.parse's output. */
export function cursorInputOf(raw: unknown): CursorInput {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return "unreadable";
  const event = field(raw, "hook_event_name");
  if (event === "subagentStop") return { kind: "subagent-stop" };
  if (event === "workspaceOpen") return { kind: "workspace-open" };
  if (event === "sessionStart") {
    const background = field(raw, "is_background_agent");
    if (typeof background !== "boolean") return "unreadable";
    // The two are one ID; the docs' example of this event shows only the second.
    const session = sessionIdOf(field(raw, "conversation_id") ?? field(raw, "session_id"));
    return { kind: "session-start", background, session };
  }
  if (typeof event !== "string" || !KNOWN_EVENTS.has(event)) {
    return "unreadable";
  }
  const session = sessionIdOf(field(raw, "conversation_id"));
  if (session === undefined) return "unreadable";
  if (event === "sessionEnd") return { kind: "session-end", session };
  const turn = promptIdOf(field(raw, "generation_id"));
  if (turn === undefined) return "unreadable";
  const cwd = folderOf(raw);
  if (cwd === "unreadable") return "unreadable";
  switch (event) {
    case "beforeSubmitPrompt": {
      const prompt = field(raw, "prompt");
      if (typeof prompt !== "string") return "unreadable";
      return { kind: "prompt", session, turn, cwd, ...promptOf(prompt) };
    }
    case "afterAgentResponse": {
      const text = field(raw, "text");
      if (typeof text !== "string") return "unreadable";
      if (text.length > MAX_HOOK_TEXT) return "ignore";
      return { kind: "response", session, turn, cwd, text };
    }
    case "stop": {
      const status = statusOf(field(raw, "status"));
      if (status === undefined) return "unreadable";
      return { kind: "stop", session, turn, cwd, status };
    }
    default:
      return "unreadable";
  }
}
