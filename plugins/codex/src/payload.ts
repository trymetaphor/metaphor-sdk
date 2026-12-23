// What Codex hands a hook on stdin, read as untrusted input and held to the shape Codex
// publishes: openai/codex at 902eb4c08d10aea938a829d06a0ceeb065aea952,
// codex-rs/hooks/schema/generated/<event>.command.input.schema.json.
//
// - Every schema sets additionalProperties to false and lists its required fields. An input with
//   a field missing, a field of the wrong type, or a field the schema does not name is
//   "unreadable": Codex has changed its shape, so this plugin sends nothing rather than guess,
//   and counts it (run.ts).
// - UserPromptSubmit carries `prompt` and `turn_id`, and `agent_id` and `agent_type` when it
//   fires inside a subagent. A subagent's turn is never captured.
// - Stop carries `last_assistant_message`, which may be null, and the `turn_id` of the turn it
//   ends, which pairs a reply with its prompt.
// - SubagentStop is a subagent finishing; SessionEnd ends the session.
// - SessionStart's `source` says whether the session is new or resumed. Codex keeps a prompt queued
//   while it is busy, and runs its hook once its turn starts (codex-rs/core/src/hook_runtime.rs,
//   inspect_pending_input), so a prompt's session start matters (told.ts in the core).
//
// `transcript_path` is never read.

import {
  type HookInput,
  MAX_HOOK_TEXT,
  promptIdOf,
  sessionIdOf,
} from "@metaphorlabs/claude-code-plugin/core";

/** What a hook input is to capture: a turn to handle, nothing to do, or a shape we don't know. */
export type CodexInput = HookInput | "ignore" | "unreadable";

type Kind = "string" | "nullable-string" | "boolean" | "permission-mode";

const PERMISSION_MODES = new Set([
  "default",
  "acceptEdits",
  "plan",
  "dontAsk",
  "bypassPermissions",
]);

const COMMON = {
  session_id: "string",
  transcript_path: "nullable-string",
  cwd: "string",
  hook_event_name: "string",
} as const satisfies Record<string, Kind>;

const TURN = {
  ...COMMON,
  turn_id: "string",
  model: "string",
  permission_mode: "permission-mode",
} as const satisfies Record<string, Kind>;

interface Shape {
  readonly required: Readonly<Record<string, Kind>>;
  readonly optional: Readonly<Record<string, Kind>>;
}

/** The published shape of each event, by hook_event_name. */
const SHAPES: Readonly<Record<string, Shape>> = {
  SessionStart: {
    required: { ...COMMON, model: "string", permission_mode: "permission-mode", source: "string" },
    optional: {},
  },
  UserPromptSubmit: {
    required: { ...TURN, prompt: "string" },
    optional: { agent_id: "string", agent_type: "string" },
  },
  Stop: {
    required: { ...TURN, stop_hook_active: "boolean", last_assistant_message: "nullable-string" },
    optional: {},
  },
  SubagentStop: {
    required: {
      ...TURN,
      stop_hook_active: "boolean",
      last_assistant_message: "nullable-string",
      agent_id: "string",
      agent_type: "string",
      agent_transcript_path: "nullable-string",
    },
    optional: {},
  },
  SessionEnd: { required: { ...COMMON, reason: "string" }, optional: {} },
};

function fits(value: unknown, kind: Kind): boolean {
  switch (kind) {
    case "string":
      return typeof value === "string";
    case "nullable-string":
      return value === null || typeof value === "string";
    case "boolean":
      return typeof value === "boolean";
    case "permission-mode":
      return typeof value === "string" && PERMISSION_MODES.has(value);
  }
}

/** The own fields of `raw` when it matches `shape` exactly, or undefined. */
function matching(raw: object, shape: Shape): Readonly<Record<string, unknown>> | undefined {
  const fields: Record<string, unknown> = {};
  for (const name of Reflect.ownKeys(raw)) {
    if (typeof name !== "string") return undefined;
    const kind = shape.required[name] ?? shape.optional[name];
    const descriptor = Object.getOwnPropertyDescriptor(raw, name);
    if (kind === undefined || descriptor === undefined || !("value" in descriptor))
      return undefined;
    if (!fits(descriptor.value, kind)) return undefined;
    fields[name] = descriptor.value;
  }
  for (const name of Object.keys(shape.required)) {
    if (!Object.hasOwn(fields, name)) return undefined;
  }
  return fields;
}

/** What capture does with the hook input `raw`. Never throws on JSON.parse's output. */
export function codexInputOf(raw: unknown): CodexInput {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return "unreadable";
  const event = Object.getOwnPropertyDescriptor(raw, "hook_event_name")?.value;
  if (typeof event !== "string" || !Object.hasOwn(SHAPES, event)) return "unreadable";
  const shape = SHAPES[event];
  const fields = shape === undefined ? undefined : matching(raw, shape);
  if (fields === undefined) return "unreadable";
  const session = sessionIdOf(fields.session_id);
  if (session === undefined) return "unreadable";
  if (event === "SessionStart") {
    return fields.source === "startup" || fields.source === "resume"
      ? { kind: "session-start", session }
      : "ignore";
  }
  if (event === "SessionEnd") return { kind: "session-end", session };
  if (event === "SubagentStop") return { kind: "subagent-reply" };
  const turn = promptIdOf(fields.turn_id);
  if (turn === undefined) return "unreadable";
  const cwd = typeof fields.cwd === "string" && fields.cwd.length > 0 ? fields.cwd : undefined;
  if (event === "UserPromptSubmit") {
    const prompt = fields.prompt;
    if (typeof prompt !== "string" || prompt.length > MAX_HOOK_TEXT) return "ignore";
    const subagent = fields.agent_id !== undefined || fields.agent_type !== undefined;
    return { kind: "prompt", session, turn, cwd, subagent, text: prompt };
  }
  const reply = fields.last_assistant_message;
  if (typeof reply !== "string" || reply.length > MAX_HOOK_TEXT) return "ignore";
  return { kind: "reply", session, turn, cwd, subagent: false, text: reply };
}
