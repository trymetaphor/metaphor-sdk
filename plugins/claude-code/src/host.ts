// The agent this build of the capture core serves.
//
// The core is written once and serves more than one agent: Claude Code here, and Codex through
// open/plugins/codex. Each agent's entry points (hook, sender, command) name their host with
// `useHost` before doing anything else. A process that names none is Claude Code's, so this
// plugin's own entries and tests need no change.
//
// The host sets what an agent's captures are known by, and how a run with no person at it is
// told apart. Everything else, from cleaning to sending, is the same for every agent.

import type { CaptureClient } from "@metaphorlabs/contract/capture";
import { agentStartedAt, startedAhead } from "./agent-process.ts";
import { type AgentSetup, CLAUDE_CODE_SETUP } from "./agent-setup.ts";
import { attended } from "./attended.ts";
import { marksPastes } from "./paste-marks.ts";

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
  /** How the person begins another chat, as a sentence starts: "Start a new chat". */
  readonly newChat: string;
  /** Whether a person is at this run. Unknown is false: a turn is captured only when it holds. */
  readonly attended: (env: Readonly<Record<string, string | undefined>>) => boolean;
  /**
   * When the agent's process that runs this hook started, in milliseconds, or undefined when that
   * isn't certain. Set for an agent whose queue ends with its process. Unset, the session's start
   * counts instead (told.ts).
   */
  readonly agentStarted?: (env: Readonly<Record<string, string | undefined>>) => number | undefined;
  /**
   * Set for an agent whose windows and chats share one process, and whose hooks can't tell who is at
   * which: when that process started, or undefined when it isn't certain. Only one that started
   * after setup may then use its sign-in, not even the one setup ran in (signed-in-since.ts).
   */
  readonly onlyStartedSince?: () => number | undefined;
  /**
   * When each process started that started later than `now`, in milliseconds. Setup notes them, so an
   * agent already open stays older than setup though the clock was set back since.
   */
  readonly startedAhead?: (now: number) => readonly number[];
  /** What setup is here. Unset where the plugin has none. */
  readonly setup?: AgentSetup;
  /**
   * Whether the agent marked the long pastes in a prompt: `prompt` is the cleaned text, `raw` the
   * prompt as the agent gave it. When it didn't, or unset, nothing is said of what was pasted, even
   * where a prompt holds Claude Code's marker lines: the agent may not have put them there.
   */
  readonly marksPastes?: (
    env: Readonly<Record<string, string | undefined>>,
    prompt: string,
    raw: string,
  ) => boolean;
  /**
   * Set for an agent that may give two prompts one turn ID, such as a message sent while it
   * replies: each then gets a key of its own (spool.ts, spoolPrompt). Unset, a prompt under a turn
   * ID seen before is the same one sent or edited again, and replaces it.
   */
  readonly promptsShareTurn?: true;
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
  newChat: "Type /clear or start a new chat",
  attended,
  agentStarted: (env) => agentStartedAt(env.CLAUDE_PID),
  startedAhead: (now) => startedAhead(now),
  setup: CLAUDE_CODE_SETUP,
  marksPastes,
  promptsShareTurn: true,
};

let current: Host = CLAUDE_CODE;

/** The host this process serves. */
export function host(): Host {
  return current;
}

/** The host's setup. Only code that runs where there is one may ask. */
export function agentSetup(): AgentSetup {
  const { setup, agent } = current;
  if (setup === undefined) throw new Error(`The plugin for ${agent} has no setup`);
  return setup;
}

/** Names the host for the rest of this process. Entry points call it first. */
export function useHost(next: Host): void {
  current = next;
}
