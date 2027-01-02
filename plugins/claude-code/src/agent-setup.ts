// What setup is on one agent: the command, where it is offered, and the words that name the agent's
// own commands and windows. Each host whose plugin has setup carries one (host.ts). A host without
// one has no setup, and nothing it prints may speak of it.

import { setupOffered } from "./setup-offered.ts";

/** How a new sign-in stands as setup ends. */
export interface SignedIn {
  /** Whether the memory tools are signed in. */
  readonly tools: boolean;
  /** Whether the window setup ran in may use them. */
  readonly here: boolean;
  /** Whether windows open before it may use them too, as their start can't be told. */
  readonly everywhere: boolean;
}

export interface AgentSetup {
  /** What the person types to run it. */
  readonly command: string;
  /** Whether it is offered on this system. */
  readonly offered: (platform?: NodeJS.Platform) => boolean;
  /** How to start using the sign-in: said on the line of what is on, and on the next. */
  readonly startUsing: (now: SignedIn) => { readonly same: string; readonly next: string };
  /** What to do about a sign-in of the agent's own for the tools, which setup can't end. */
  readonly endOld: string;
  /** Said by an off where the tools may be using that one. */
  readonly oldMayServe: string;
  /**
   * Whether the agent's own sign-in may serve the tools until setup runs, whatever this computer
   * holds. Unset, the data folder's files say (tools-owner.ts).
   */
  readonly oldAlways?: true;
}

/** Brings the tools' connection up to date in a session already open. */
export const RECONNECT_COMMAND = "/mcp reconnect plugin:metaphor:metaphor";
/** Ends a sign-in Claude Code itself made from `/mcp`, before setup. */
export const LOGOUT_COMMAND = "claude mcp logout plugin:metaphor:metaphor";
/** A new sign-in is for the window it was made in and those started after it. */
export const RESTART_OTHERS =
  "Restart any other Claude Code window that is open. Until then it recalls and saves nothing.";
/** The same where the memory tools can't tell which windows started after setup. */
export const RESTART_OTHERS_FIRST =
  "Restart any other Claude Code window before anyone uses it. Until then its memory tools use this sign-in.";
/** Said where Claude Code may hold a sign-in of its own, which setup neither uses nor can end. */
export const OLD_TOOLS_SIGN_IN = `If anyone signed in through /mcp on this computer before, end that sign-in too: run ${LOGOUT_COMMAND} in a terminal.`;
/** Said by `off` where the memory tools may use a sign-in Claude Code made from `/mcp`. */
export const CLAUDES_SIGN_IN = `The memory tools may still be signed in through /mcp. To sign them out, run ${LOGOUT_COMMAND} in a terminal.`;

export const CLAUDE_CODE_SETUP: AgentSetup = {
  command: "/metaphor:setup",
  offered: setupOffered,
  startUsing: ({ tools, here, everywhere }) => ({
    same: !tools
      ? ""
      : here
        ? ` To use the memory tools in this session, run ${RECONNECT_COMMAND}.`
        : " To use the memory tools in this window, restart Claude Code.",
    next: everywhere ? RESTART_OTHERS_FIRST : RESTART_OTHERS,
  }),
  endOld: OLD_TOOLS_SIGN_IN,
  oldMayServe: CLAUDES_SIGN_IN,
};
