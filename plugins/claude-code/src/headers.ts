// What the plugin's headers helper prints for the memory tools' connection: the Authorization
// header Claude Code sends to the MCP host, as JSON, or an empty object.
//
// The token goes to Claude Code on stdout and nowhere else. An error prints nothing about itself.

import { mayUseTools } from "./signed-in-since.ts";
import { type TokenOptions, toolsToken } from "./tools.ts";
import { toolsOwner } from "./tools-owner.ts";

/**
 * Sent while the plugin is signed out, so Claude Code doesn't offer a sign-in of its own
 * (tools-owner.ts). It is no token: the server refuses it as it does any it never issued.
 */
export const SIGNED_OUT_TOKEN = "signed-out";

export interface HeadersContext extends TokenOptions {
  readonly dataDir: string;
  readonly pluginRoot: string;
  /** Whether nobody can say which agent asks, though the system says what runs. None is let in. */
  readonly unclear?: boolean;
  /** The environment that names the agent asking, by CLAUDE_PID. */
  readonly env: Readonly<Record<string, string | undefined>>;
}

/** The headers to print. Never throws. */
export async function toolsHeaders(context: HeadersContext): Promise<Record<string, string>> {
  let token: string | undefined;
  try {
    // Not for a session someone else left open before this sign-in: what the agent saves there is
    // the last person's.
    const may = (): boolean =>
      context.unclear !== true && mayUseTools(context.dataDir, context.env);
    if (may()) token = await toolsToken(context);
    // Again: setup marks a sign-in before it keeps the grant, so one made meanwhile is caught here.
    if (!may()) token = undefined;
  } catch {
    // A locked keychain, or a fault: no token to give, and a later connection asks again.
  }
  if (token !== undefined) return { Authorization: `Bearer ${token}` };
  if (toolsOwner(context.dataDir, context.pluginRoot) === "claude") return {};
  return { Authorization: `Bearer ${SIGNED_OUT_TOKEN}` };
}
