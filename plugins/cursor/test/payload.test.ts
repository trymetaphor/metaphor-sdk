import { describe, expect, it } from "vitest";
import { cursorInputOf } from "../src/payload.ts";
import {
  afterAgentResponse,
  beforeSubmitPrompt,
  FOLDER,
  SESSION,
  sessionEnd,
  sessionStart,
  stop,
  subagentStop,
  TURN,
} from "./fixtures.ts";

describe("Cursor's hook inputs", () => {
  it("reads a prompt with its turn and the first workspace folder", () => {
    expect(cursorInputOf(beforeSubmitPrompt())).toEqual({
      kind: "prompt",
      session: SESSION,
      turn: TURN,
      cwd: FOLDER,
      text: "Rename the parse helper to readConfig.",
    });
  });

  it("reads a reply and how its turn stopped", () => {
    expect(cursorInputOf(afterAgentResponse())).toEqual({
      kind: "response",
      session: SESSION,
      turn: TURN,
      cwd: FOLDER,
      text: "Renamed it in three files.",
    });
    expect(cursorInputOf(stop())).toMatchObject({ kind: "stop", status: "completed" });
    expect(cursorInputOf(stop({ status: "aborted" }))).toMatchObject({ status: "aborted" });
    expect(cursorInputOf(stop({ status: "something-new" }))).toMatchObject({ status: "other" });
  });

  it("reads which session started and whether it is a background agent", () => {
    const started = { kind: "session-start", background: false, session: SESSION };
    expect(cursorInputOf(sessionStart())).toEqual(started);
    expect(cursorInputOf(sessionStart({ is_background_agent: true }))).toEqual({
      ...started,
      background: true,
    });
    // The docs' example has only `session_id`. A start with no ID that can be read still counts.
    const { conversation_id: _, ...unnamed } = sessionStart();
    expect(cursorInputOf({ ...unnamed, session_id: SESSION })).toEqual(started);
    expect(cursorInputOf({ ...unnamed, session_id: "../x" })).toEqual({
      ...started,
      session: undefined,
    });
  });

  it("reads a session's end and a subagent's stop", () => {
    expect(cursorInputOf(sessionEnd())).toEqual({ kind: "session-end", session: SESSION });
    expect(cursorInputOf(subagentStop())).toEqual({ kind: "subagent-stop" });
  });

  it("ignores fields it doesn't read, such as one a later Cursor adds", () => {
    expect(cursorInputOf(beforeSubmitPrompt({ composer_mode: "ask", new_field: 1 }))).toMatchObject(
      {
        kind: "prompt",
      },
    );
  });

  it("leaves the folder unknown where Cursor names none, or a relative one", () => {
    expect(cursorInputOf(beforeSubmitPrompt({ workspace_roots: [] }))).toMatchObject({
      cwd: undefined,
    });
    expect(cursorInputOf(beforeSubmitPrompt({ workspace_roots: ["code"] }))).toMatchObject({
      cwd: undefined,
    });
  });

  it("calls an input unreadable when a field it reads is missing or the wrong type", () => {
    for (const raw of [
      null,
      [],
      "text",
      { hook_event_name: "beforeShellExecution", conversation_id: SESSION },
      beforeSubmitPrompt({ conversation_id: undefined }),
      beforeSubmitPrompt({ conversation_id: "../etc" }),
      beforeSubmitPrompt({ generation_id: "" }),
      beforeSubmitPrompt({ prompt: 3 }),
      afterAgentResponse({ text: null }),
      stop({ status: 1 }),
      // So a change in what Cursor sends is counted, never taken as a folder or a person.
      sessionStart({ is_background_agent: undefined }),
      sessionStart({ is_background_agent: "no" }),
      beforeSubmitPrompt({ workspace_roots: undefined }),
      beforeSubmitPrompt({ workspace_roots: "nope" }),
      beforeSubmitPrompt({ workspace_roots: [1] }),
      afterAgentResponse({ workspace_roots: { 0: "/x" } }),
      stop({ workspace_roots: [null] }),
    ]) {
      expect(cursorInputOf(raw)).toBe("unreadable");
    }
  });

  it("never reads a field through a getter", () => {
    const raw = beforeSubmitPrompt();
    Object.defineProperty(raw, "prompt", {
      get: () => {
        throw new Error("read");
      },
      enumerable: true,
    });
    expect(cursorInputOf(raw)).toBe("unreadable");
  });

  it("ignores a reply too long to be a turn, and the text of such a prompt", () => {
    // Its text isn't kept, but the reply to it may be.
    expect(cursorInputOf(beforeSubmitPrompt({ prompt: "x".repeat(1_000_001) }))).toMatchObject({
      kind: "prompt",
      text: "",
    });
    expect(cursorInputOf(afterAgentResponse({ text: "x".repeat(1_000_001) }))).toBe("ignore");
  });
});

// Grok Build's Agents Window is the host Cursor's hooks page now describes
// (https://docs.grok.com/build/agents-window/hooks, read 2026-12-08): its inputs are Cursor's, and
// `cursor_version` is "Grok Build application version". So this plugin is that window's plugin, and
// reads its inputs as its own. Grok Build's Terminal UI is another hook system, with camelCase
// fields (`hookEventName`, `sessionId`) and its own event names, and Claude Code's hooks, which
// Grok Build imports by default, use Claude Code's names. Neither must pass for Cursor's.
describe("Grok Build's hook inputs", () => {
  it("reads an Agents Window input as Cursor's, whatever version it names", () => {
    expect(cursorInputOf(beforeSubmitPrompt({ cursor_version: "1.7.2" }))).toMatchObject({
      kind: "prompt",
      session: SESSION,
      turn: TURN,
    });
  });

  it("leaves the Terminal UI's inputs and Claude Code's unread", () => {
    for (const raw of [
      {
        hookEventName: "UserPromptSubmit",
        sessionId: SESSION,
        cwd: FOLDER,
        workspaceRoot: FOLDER,
        prompt: "Rename the parse helper to readConfig.",
      },
      { hookEventName: "Stop", sessionId: SESSION, cwd: FOLDER, workspaceRoot: FOLDER },
      { hookEventName: "SessionStart", sessionId: SESSION, cwd: FOLDER },
      {
        hook_event_name: "UserPromptSubmit",
        session_id: SESSION,
        cwd: FOLDER,
        prompt: "Rename the parse helper to readConfig.",
      },
      { hook_event_name: "Stop", session_id: SESSION, cwd: FOLDER, stop_hook_active: false },
      { hook_event_name: "SessionStart", session_id: SESSION, source: "startup" },
      // Cursor's fields under the Terminal UI's name for the event: read by name, never guessed.
      { ...beforeSubmitPrompt(), hook_event_name: undefined, hookEventName: "beforeSubmitPrompt" },
    ]) {
      expect(cursorInputOf(raw)).toBe("unreadable");
    }
  });
});
