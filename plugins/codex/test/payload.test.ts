import { describe, expect, it } from "vitest";
import { codexInputOf } from "../src/payload.ts";
import {
  CWD,
  SESSION,
  sessionEnd,
  sessionStart,
  stop,
  subagentStop,
  TURN,
  userPromptSubmit,
} from "./fixtures.ts";

describe("reading a Codex hook input", () => {
  it("reads a prompt, with Codex's turn_id as its turn", () => {
    expect(codexInputOf(userPromptSubmit())).toEqual({
      kind: "prompt",
      session: SESSION,
      turn: TURN,
      cwd: CWD,
      subagent: false,
      text: "Rename the parse helper to readConfig.",
    });
  });

  it("reads a reply from Stop's last_assistant_message", () => {
    expect(codexInputOf(stop())).toEqual({
      kind: "reply",
      session: SESSION,
      turn: TURN,
      cwd: CWD,
      subagent: false,
      text: "Renamed it in three files.",
    });
  });

  it("marks a prompt inside a subagent, so it is never captured", () => {
    const input = codexInputOf(userPromptSubmit({ agent_id: "agent-1", agent_type: "explorer" }));
    expect(input).toMatchObject({ kind: "prompt", subagent: true });
  });

  it("reads SubagentStop as a subagent's reply and SessionEnd as the session's end", () => {
    expect(codexInputOf(subagentStop())).toEqual({ kind: "subagent-reply" });
    expect(codexInputOf(sessionEnd())).toEqual({ kind: "session-end", session: SESSION });
  });

  it("ignores a Stop with no reply", () => {
    expect(codexInputOf(stop({ last_assistant_message: null }))).toBe("ignore");
  });

  it("reads a session's start only when it is new or resumed", () => {
    for (const source of ["startup", "resume"]) {
      expect(codexInputOf(sessionStart({ source }))).toEqual({
        kind: "session-start",
        session: SESSION,
      });
    }
    for (const source of ["clear", "compact", "fork", ""]) {
      expect(codexInputOf(sessionStart({ source }))).toBe("ignore");
    }
  });

  describe("drops anything not in the published shape, and never guesses", () => {
    const cases: [string, unknown][] = [
      ["not an object", "hello"],
      ["null", null],
      ["an array", [userPromptSubmit()]],
      ["no hook_event_name", { ...userPromptSubmit(), hook_event_name: undefined }],
      ["an unknown event", userPromptSubmit({ hook_event_name: "PromptSubmitted" })],
      ["a field the schema does not list", userPromptSubmit({ prompt_id: TURN })],
      ["a missing turn_id", { ...userPromptSubmit(), turn_id: undefined }],
      ["a missing model", { ...stop(), model: undefined }],
      ["a prompt that is not text", userPromptSubmit({ prompt: 42 })],
      ["a transcript_path that is a number", stop({ transcript_path: 7 })],
      ["stop_hook_active that is not a boolean", stop({ stop_hook_active: "false" })],
      ["a permission_mode Codex does not name", userPromptSubmit({ permission_mode: "yolo" })],
      ["a session ID that could reach a path", userPromptSubmit({ session_id: "../x" })],
      ["a turn ID that could reach a path", stop({ turn_id: "a/b" })],
      ["a SubagentStop with no agent_id", { ...subagentStop(), agent_id: undefined }],
      ["a SessionEnd with an extra field", sessionEnd({ turn_id: TURN })],
    ];
    for (const [name, raw] of cases) {
      it(name, () => {
        const parsed =
          typeof raw === "object" && raw !== null && !Array.isArray(raw)
            ? Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== undefined))
            : raw;
        expect(codexInputOf(parsed)).toBe("unreadable");
      });
    }
  });

  it("ignores a turn longer than a hook reads, as Claude Code's does", () => {
    // Its text isn't kept, but the reply to it may be.
    expect(codexInputOf(userPromptSubmit({ prompt: "x".repeat(1_000_001) }))).toMatchObject({
      kind: "prompt",
      text: "",
    });
  });

  it("reads only own fields, not ones on the prototype", () => {
    const raw = Object.create(userPromptSubmit());
    expect(codexInputOf(raw)).toBe("unreadable");
  });
});
