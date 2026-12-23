// Synthetic hook inputs, made by hand to match the shapes Codex publishes for its hooks:
// openai/codex at 902eb4c08d10aea938a829d06a0ceeb065aea952,
// codex-rs/hooks/schema/generated/<event>.command.input.schema.json, for SessionStart,
// UserPromptSubmit, Stop, SubagentStop and SessionEnd. Every one of those schemas sets additionalProperties to false.
//
// None of this came from a real session. The IDs, paths and text are made up.

export const SESSION = "0193b9e4-5a1f-7c2e-9d3b-4e6f8a1b2c3d";
export const TURN = "0193b9e4-6b20-7d3f-8e4c-5f7a9b2c3d4e";
export const CWD = "/home/someone/code/example";

export function userPromptSubmit(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    session_id: SESSION,
    turn_id: TURN,
    transcript_path: "/home/someone/.codex/sessions/example.jsonl",
    cwd: CWD,
    hook_event_name: "UserPromptSubmit",
    model: "example-model",
    permission_mode: "default",
    prompt: "Rename the parse helper to readConfig.",
    ...overrides,
  };
}

export function stop(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    session_id: SESSION,
    turn_id: TURN,
    transcript_path: null,
    cwd: CWD,
    hook_event_name: "Stop",
    model: "example-model",
    permission_mode: "acceptEdits",
    stop_hook_active: false,
    last_assistant_message: "Renamed it in three files.",
    ...overrides,
  };
}

export function subagentStop(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...stop(),
    hook_event_name: "SubagentStop",
    agent_id: "agent-1",
    agent_type: "explorer",
    agent_transcript_path: null,
    ...overrides,
  };
}

export function sessionEnd(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    session_id: SESSION,
    transcript_path: null,
    cwd: CWD,
    hook_event_name: "SessionEnd",
    reason: "other",
    ...overrides,
  };
}

export function sessionStart(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    session_id: SESSION,
    transcript_path: null,
    cwd: CWD,
    hook_event_name: "SessionStart",
    model: "example-model",
    permission_mode: "default",
    source: "startup",
    ...overrides,
  };
}
