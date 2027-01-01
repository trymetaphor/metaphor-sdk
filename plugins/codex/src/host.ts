// Codex, as the capture core names it: the client the server counts turns under, the agent in
// the User-Agent, the name its OAuth client registers, and its keychain entry, kept apart from
// Claude Code's so signing out of one leaves the other signed in.

import type { Host } from "@metaphorlabs/claude-code-plugin/core";

export const CODEX: Host = {
  client: "codex",
  agent: "codex",
  oauthClientName: "Metaphor capture for Codex",
  keychainAccount: "codex",
  assistant: "Codex",
  product: "Codex",
  // Codex has no command a person alone can run, so the controls run in a terminal.
  command: "node <plugin>/dist/command.mjs --data <plugin data folder>",
  newChat: "Start a new chat",
  // Codex gives a hook no sign of a person at the terminal: `codex exec`, which runs with no one
  // there, hands hooks the same fields and environment as an interactive session
  // (codex-rs/exec/src/lib.rs at 902eb4c0). Until a logged hook input shows a way to tell them
  // apart, every Codex turn counts as possibly unattended, and is skipped as headless.
  attended: () => false,
};
