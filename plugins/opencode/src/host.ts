// OpenCode, as the capture core names it: the client the server counts turns under, the agent in
// the User-Agent, the name its OAuth client registers, and its keychain entry, kept apart from
// Claude Code's, Cursor's and Codex's so signing out of one leaves the others signed in.

import type { Host } from "@metaphorlabs/claude-code-plugin/core";

/** Set in the environment each hook hands the core when a person is at the session. */
export const ATTENDED_ENV = "METAPHOR_OPENCODE_ATTENDED";

export const OPENCODE: Host = {
  client: "opencode",
  agent: "opencode",
  oauthClientName: "Metaphor capture for OpenCode",
  keychainAccount: "opencode",
  assistant: "OpenCode",
  product: "OpenCode",
  // An OpenCode command or skill is a prompt the agent acts on, so the agent could run it unasked.
  // The controls run in a terminal, where only the person types.
  command: "node <plugin>/dist/command.mjs",
  newChat: "Start a new chat",
  // The plugin runs inside OpenCode's server, with no environment of its own per session. Each
  // hook builds one, and sets ATTENDED_ENV only for a session a person opened (attendedSession in
  // core.ts), so a session OpenCode said nothing about is unattended.
  attended: (env) => env[ATTENDED_ENV] === "1",
};
