// A synthetic host and values for recall's tests. None of it came from a real session: the IDs,
// paths and text are made up.

import { resultOf, toolAnswerOf } from "@metaphorlabs/mcp";
import type { Grant, Host, SessionId } from "../src/core.ts";
import {
  type ForgetMark,
  forgetMark,
  putBrief,
  putCarry,
  useGrantId,
} from "../src/recall-cache.ts";

export const SESSION = "6f1c2b9a-3d4e-4f5a-8b7c-9d0e1f2a3b4c";

/** Set in a session's environment when a person is at it, as Cursor's sessionStart hook does. */
export const ATTENDED_ENV = "METAPHOR_EXAMPLE_ATTENDED";

/** A host like the ones the core serves: no data folder of its own, attended only when told so. */
export const EXAMPLE_HOST: Host = {
  client: "cursor",
  agent: "example",
  oauthClientName: "Metaphor capture for Example",
  keychainAccount: "example",
  assistant: "Example",
  product: "Example",
  command: "node <plugin>/dist/command.mjs",
  newChat: "Start a new chat",
  attended: (env) => env[ATTENDED_ENV] === "1",
};

/** Glues parts together at run time, so no whole token-like string sits in the source. */
export const j = (...parts: string[]): string => parts.join("");

export const NOW = 1_800_000_000_000;
export const ORIGIN = "https://mcp.example";
const HOUR = 60 * 60 * 1000;

/** A recall sign-in to `ORIGIN`, good for an hour after NOW. */
export function exampleGrant(part: Partial<Grant> = {}): Grant {
  return {
    origin: ORIGIN,
    clientId: "client-1",
    tokenEndpoint: `${ORIGIN}/auth/oauth2/token`,
    revocationEndpoint: `${ORIGIN}/auth/oauth2/revoke`,
    refreshToken: j("mtph", "_rt_", "recall"),
    accessToken: j("mtph", "_at_", "recall"),
    accessExpiresAt: NOW + HOUR,
    grantedAt: NOW - 1000,
    ...part,
  };
}

/** One request a fake server saw. */
export interface Sent {
  readonly url: string;
  readonly body: string;
}

/** The answer the MCP server's recall tool gives with `text`. */
export const recallAnswer = (text: string): Response =>
  Response.json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text }] } });

/**
 * A fetch that hands each request to `answer` and notes it in `sent`. An answer of "hang" waits
 * until the request is aborted, as a starting space or a dead network does.
 */
export function fakeFetch(
  sent: Sent[],
  answer: (url: string, body: string) => Response | "hang" | "throw",
): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = typeof init?.body === "string" ? init.body : "";
    sent.push({ url, body });
    const got = answer(url, body);
    if (got === "throw") throw new TypeError("fetch failed");
    if (got === "hang") {
      return await new Promise<Response>((_, reject) => {
        const signal = init?.signal;
        const stop = () => reject(signal?.reason ?? new Error("aborted"));
        if (signal?.aborted) stop();
        else signal?.addEventListener("abort", stop, { once: true });
      });
    }
    return got;
  }) as typeof fetch;
}

/** The mark a fetch that asks now holds (forgetMark). */
export function heldMark(dataDir: string): ForgetMark {
  const mark = forgetMark(dataDir);
  if (mark === undefined) throw new Error("No forget mark could be made");
  return mark;
}

/**
 * Keeps `lines` as the brief for `gid`, noting the sign-in first as `recall allow` does: a brief
 * is kept only for the sign-in the cache serves (putBrief).
 */
export function keptBrief(
  dataDir: string,
  gid: string,
  lines: readonly string[],
  now: number,
): boolean {
  useGrantId(dataDir, gid);
  return putBrief(dataDir, gid, lines, now, heldMark(dataDir));
}

/** Keeps `lines` as a late recall that asked just now does. */
export function keptCarry(
  dataDir: string,
  session: SessionId,
  gid: string,
  lines: readonly string[],
  now: number,
): boolean {
  return putCarry(dataDir, session, gid, lines, now, heldMark(dataDir));
}

/** api's own 409 for a person erased while the request ran (apps/api/src/caller.ts). */
export const API_ERASED = {
  error: {
    code: "user-erased",
    message: "The user was erased after this request was let in. Nothing was done",
  },
};

/**
 * /mcp's answer to a recall for an erased person, built as apps/mcp-core builds it: a JSON-RPC
 * result, sent with 200, with the code under _meta (mcp-core's tests hold the two the same).
 * `old` leaves the code out, as a server from before it sends.
 */
export function mcpErased(old = false): Response {
  const { _meta, ...plain } = toolAnswerOf(resultOf("recall", 409, API_ERASED));
  if (_meta === undefined) throw new Error("resultOf gave user-erased no code");
  return Response.json({ jsonrpc: "2.0", id: 1, result: old ? plain : { ...plain, _meta } });
}
