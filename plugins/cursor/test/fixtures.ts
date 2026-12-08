// Synthetic hook inputs, made by hand in the shapes Cursor's hooks documentation describes
// (https://docs.grok.com/build/agents-window/hooks, read 2026-12-08) and cursor-agent 2026.10.01
// sends.
//
// None of this came from a real session. The IDs, paths and text are made up, and no input
// carries an email address: the plugin never reads one.

export const SESSION = "6f1c2b9a-3d4e-4f5a-8b7c-9d0e1f2a3b4c";
export const TURN = "a7b8c9d0-e1f2-4a3b-8c4d-5e6f7a8b9c0d";
export const FOLDER = "/home/someone/code/example";

/** Glues parts together at run time, so no whole token-like string sits in the source. */
export const j = (...parts: string[]): string => parts.join("");

function common(event: string): Record<string, unknown> {
  return {
    conversation_id: SESSION,
    generation_id: TURN,
    hook_event_name: event,
    cursor_version: "2026.10.01",
    workspace_roots: [FOLDER],
    transcript_path: null,
  };
}

export function sessionStart(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...common("sessionStart"),
    is_background_agent: false,
    composer_mode: "agent",
    ...overrides,
  };
}

export function beforeSubmitPrompt(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    ...common("beforeSubmitPrompt"),
    prompt: "Rename the parse helper to readConfig.",
    attachments: [],
    ...overrides,
  };
}

export function afterAgentResponse(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    ...common("afterAgentResponse"),
    text: "Renamed it in three files.",
    input_tokens: 1200,
    output_tokens: 80,
    ...overrides,
  };
}

export function stop(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { ...common("stop"), status: "completed", loop_count: 0, ...overrides };
}

export function subagentStop(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...common("subagentStop"),
    subagent_id: "sub-1",
    subagent_type: "explore",
    status: "completed",
    ...overrides,
  };
}

export function sessionEnd(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...common("sessionEnd"),
    reason: "completed",
    duration_ms: 1000,
    is_background_agent: false,
    final_status: "completed",
    ...overrides,
  };
}
