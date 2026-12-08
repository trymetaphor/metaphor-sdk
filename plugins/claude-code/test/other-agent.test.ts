// Grok Build, and Cursor, load Claude Code plugins and run their hooks by default, with
// Claude's hook names mapped to theirs. This plugin captures Claude Code only: its captures are
// labelled client "claude-code". So a hook another agent runs sends nothing, and is counted.
//
// The payloads follow Grok's docs, read on 8 December 2026:
// - Terminal UI, https://docs.grok.com/build/features/hooks: stdin has hookEventName, sessionId,
//   cwd and workspaceRoot; every hook process gets GROK_HOOK_EVENT, GROK_HOOK_NAME,
//   GROK_SESSION_ID and GROK_WORKSPACE_ROOT. When stdin is Claude Code's shape, its session_id
//   is taken to be Grok's session, the one GROK_SESSION_ID names.
// - Agents Window, https://docs.grok.com/build/agents-window/hooks: Cursor's format, where
//   every event carries cursor_version, conversation_id and generation_id.
// Neither says what stdin a Claude Code hook gets once its name is mapped, so each is also tried
// with Claude Code's own payload: the skip can't depend on the payload failing to parse.

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SIGNED_IN_FILE } from "../src/policy.ts";
import { run } from "../src/run.ts";
import { spooled, takeCounts } from "../src/spool.ts";
import { ATTENDED, gitRepo, promptPayload, SESSION, stopPayload } from "./fixtures.ts";

let root: string;
let dataDir: string;
let repo: string;
let env: Record<string, string>;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "other-agent-")));
  dataDir = join(root, "data");
  repo = gitRepo(join(root, "repo"), "git@git.example.com:acme/app");
  env = { CLAUDE_PLUGIN_DATA: dataDir, ...ATTENDED };
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function turnOn(): void {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, "capture.json"), JSON.stringify({ on: true }));
  writeFileSync(join(dataDir, SIGNED_IN_FILE), "");
}

const hook = (payload: object, withEnv: Record<string, string>) =>
  run(JSON.stringify(payload), withEnv);

/** What the terminal UI gives every hook process. */
const grokEnv = (event: string) => ({
  ...env,
  GROK_HOOK_EVENT: event,
  GROK_HOOK_NAME: "metaphor",
  GROK_SESSION_ID: SESSION,
  GROK_WORKSPACE_ROOT: repo,
});

/** The Agents Window's common fields, from its hooks reference. */
const cursorCommon = () => ({
  conversation_id: SESSION,
  generation_id: "0a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3d",
  model: "grok-4",
  cursor_version: "1.7.2",
  workspace_roots: [repo],
  user_email: null,
  transcript_path: null,
});

describe("a Claude Code hook another agent runs", () => {
  it("sends nothing from Grok's terminal UI, in its own payload, and counts each hook", () => {
    turnOn();
    const common = { sessionId: SESSION, cwd: repo, workspaceRoot: repo };
    hook(
      { ...common, hookEventName: "UserPromptSubmit", prompt: "Deploy on Fridays." },
      grokEnv("UserPromptSubmit"),
    );
    hook({ ...common, hookEventName: "Stop" }, grokEnv("Stop"));
    expect(spooled(dataDir)).toEqual([]);
    expect(takeCounts(dataDir)).toEqual({ skipped_unreadable: 2 });
  });

  it("sends nothing from Grok's terminal UI even when the payload is Claude Code's", () => {
    turnOn();
    hook(promptPayload("Deploy on Fridays.", { cwd: repo }), grokEnv("UserPromptSubmit"));
    hook(stopPayload("Noted.", { cwd: repo }), grokEnv("Stop"));
    expect(spooled(dataDir)).toEqual([]);
    expect(takeCounts(dataDir)).toEqual({ skipped_unreadable: 2 });
  });

  it("captures Claude Code started from Grok, which inherits Grok's variables", () => {
    turnOn();
    const inherited = { ...grokEnv("SessionStart"), GROK_SESSION_ID: "grok-parent-session" };
    hook(promptPayload("Deploy on Fridays.", { cwd: repo }), inherited);
    hook(stopPayload("Noted.", { cwd: repo }), inherited);
    expect(spooled(dataDir).map((t) => t.text)).toEqual(["Deploy on Fridays.", "Noted."]);
    expect(takeCounts(dataDir)).toEqual({});
  });

  it("sends nothing from the Agents Window, in Cursor's payload, and counts each hook", () => {
    turnOn();
    hook(
      { ...cursorCommon(), hook_event_name: "beforeSubmitPrompt", prompt: "Deploy on Fridays." },
      env,
    );
    hook({ ...cursorCommon(), hook_event_name: "afterAgentResponse", text: "Noted." }, env);
    hook({ ...cursorCommon(), hook_event_name: "stop", status: "completed", loop_count: 0 }, env);
    expect(spooled(dataDir)).toEqual([]);
    expect(takeCounts(dataDir)).toEqual({ skipped_unreadable: 3 });
  });

  it("sends nothing from the Agents Window even when the payload is Claude Code's", () => {
    turnOn();
    hook(promptPayload("Deploy on Fridays.", { cwd: repo, cursor_version: "1.7.2" }), env);
    hook(stopPayload("Noted.", { cwd: repo, conversation_id: SESSION }), env);
    expect(spooled(dataDir)).toEqual([]);
    expect(takeCounts(dataDir)).toEqual({ skipped_unreadable: 2 });
  });

  it("writes nothing at all while capture is off", () => {
    hook(promptPayload("Deploy on Fridays.", { cwd: repo }), grokEnv("UserPromptSubmit"));
    hook({ ...cursorCommon(), hook_event_name: "beforeSubmitPrompt", prompt: "x" }, env);
    expect(spooled(dataDir)).toEqual([]);
    expect(takeCounts(dataDir)).toEqual({});
  });

  it("still captures Claude Code itself", () => {
    turnOn();
    hook(promptPayload("Deploy on Fridays.", { cwd: repo }), env);
    expect(spooled(dataDir).map((t) => t.text)).toEqual(["Deploy on Fridays."]);
    expect(takeCounts(dataDir)).toEqual({});
  });
});
