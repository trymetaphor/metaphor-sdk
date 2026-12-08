// The agent this build of the capture core serves.
//
// The core is written once and serves more than one agent: Claude Code here, and Codex through
// open/plugins/codex. Each agent's entry points (hook, sender, command) name their host with
// `useHost` before doing anything else. A process that names none is Claude Code's, so this
// plugin's own entries and tests need no change.
//
// The host sets what an agent's captures are known by, and how a run with no person at it is
// told apart. Everything else, from cleaning to sending, is the same for every agent.

import type { CaptureClient } from "@metaphoriclabs/contract/capture";
import { attended } from "./attended.ts";

export interface Host {
  /** The client named in each capture's telemetry, from the list the server takes. */
  readonly client: CaptureClient;
  /** The agent's name in User-Agent, after `metaphor-`. Letters, digits and `-` only. */
  readonly agent: string;
  /** The name the plugin registers as an OAuth client, shown on the consent page. */
  readonly oauthClientName: string;
  /** The keychain item's account, so each agent's grant is kept apart. */
  readonly keychainAccount: string;
  /** The agent as a sentence names it: "what you and Claude say". */
  readonly assistant: string;
  /** The product a session runs in: "run this inside a Claude Code session". */
  readonly product: string;
  /** What the person types to run capture's controls, named in what the plugin prints. */
  readonly command: string;
  /** Whether a person is at this run. Unknown is false: a turn is captured only when it holds. */
  readonly attended: (env: Readonly<Record<string, string | undefined>>) => boolean;
  /**
   * The remotes of the repo at `root`, normalized, or undefined when they aren't known, which
   * denies the turn. Unset, git is run for them, synchronously: a host whose hooks run inside the
   * agent's own process reads them ahead of time instead (readRemotes).
   */
  readonly remotes?: (root: string) => readonly string[] | undefined;
}

export const CLAUDE_CODE: Host = {
  client: "claude-code",
  agent: "claude-code",
  oauthClientName: "Metaphor capture for Claude Code",
  keychainAccount: "claude-code",
  assistant: "Claude",
  product: "Claude Code",
  command: "/metaphor:capture",
  attended,
};

let current: Host = CLAUDE_CODE;

/** The host this process serves. */
export function host(): Host {
  return current;
}

/** Names the host for the rest of this process. Entry points call it first. */
export function useHost(next: Host): void {
  current = next;
}
