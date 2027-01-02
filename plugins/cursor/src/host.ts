// Cursor, as the capture core names it: the client the server counts turns under, the agent in
// the User-Agent, the name its OAuth client registers, and its keychain entry, kept apart from
// Claude Code's and Codex's so signing out of one leaves the others signed in.

import type { Host } from "@metaphorlabs/claude-code-plugin/core";
import { startedAhead } from "@metaphorlabs/claude-code-plugin/setup";
import { cursorSetup, cursorStarted } from "./setup.ts";

/** The name Cursor's recall sign-in registers, which the consent page and the console show. */
export const RECALL_CLIENT_NAME = "Metaphor recall for Cursor";

/** Set in a session's environment by the sessionStart hook when a person is at it. */
export const ATTENDED_ENV = "METAPHOR_CURSOR_ATTENDED";

export const CURSOR: Host = {
  client: "cursor",
  agent: "cursor",
  oauthClientName: "Metaphor capture for Cursor",
  keychainAccount: "cursor",
  assistant: "Cursor",
  product: "Cursor",
  // A Cursor command is a prompt the agent acts on, so the agent could run it unasked. The
  // controls run in a terminal, where only the person types.
  command: "node <plugin>/dist/command.mjs",
  newChat: "Start a new chat",
  // Cursor's sessionStart says whether a session is a background agent, and its hook may set the
  // session's environment (hooks.ts). The hook sets ATTENDED_ENV only when Cursor says the
  // session is not a background agent, so a run Cursor said nothing about is unattended.
  attended: (env) => env[ATTENDED_ENV] === "1",
  // Cursor's windows and chats share one app, and its hooks can't tell who is at which.
  onlyStartedSince: cursorStarted,
  startedAhead: (now) => startedAhead(now),
  setup: cursorSetup,
};
