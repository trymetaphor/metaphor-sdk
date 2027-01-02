// The memory tools' sign-in, as the MCP connection uses it. Setup keeps the grant (one-allow.ts),
// and Claude Code asks for its token through the plugin's headers helper (headers-main.ts) each
// time it connects, and again when the server refuses one in an open session (seen on 2.1.358).
//
// The server rotates refresh tokens, and Claude Code cuts the helper off after about 10 seconds. So
// the helper never renews the grant itself: it starts a detached renewer, which nothing cuts off
// part way, and waits for the new token to be kept.

import { mkdirSync } from "node:fs";
import { noteUnended } from "./aside.ts";
import {
  claimSpend,
  type Fetch,
  type Grant,
  type GrantStore,
  RECALL_SCOPE,
  refresh,
  revoke,
  takeLock,
} from "./core.ts";
import { TOOLS_LOCK } from "./grant-locks.ts";
import { EXPIRY_MARGIN_MS, REFRESH_MARGIN_MS } from "./recall.ts";
import { holdSpend, type Lock } from "./sender.ts";
import { GrantReplacedError, keepRenewal } from "./token-store.ts";

/** The scope the memory tools' grant must hold: the one the MCP host asks of every tool call. */
const TOOLS_SCOPE = RECALL_SCOPE;

export type ToolsRenewal =
  | "busy"
  | "none"
  | "fresh"
  | "refreshed"
  | "replaced"
  | "signed-out"
  | "retry";

export interface ToolsOptions {
  readonly dataDir: string;
  readonly store: GrantStore;
  readonly fetch?: Fetch;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  /** When the token the server refused ends, by this computer's clock: that one is renewed too. */
  readonly refused?: number;
}

/**
 * Renews the kept tools grant once, when it is near its end or was refused. A server's answer never
 * makes it throw.
 */
export async function renewTools(options: ToolsOptions): Promise<ToolsRenewal> {
  const { dataDir, store } = options;
  const now = options.now ?? Date.now;
  const fetchFn = options.fetch ?? fetch;
  // The lock is a file in it, and a keychain can outlast it.
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const lock = takeLock(dataDir, now(), TOOLS_LOCK);
  if (lock === undefined) return "busy";
  try {
    // Read before what is kept, so a sign-in made at any time after shows as another client.
    const noted = store.notedFor();
    const kept = await store.read(now());
    // Turned off, and still kept here: it is used and renewed no more.
    if (store.ended()) return "none";
    if (kept === undefined) {
      await store.removeSpent(now(), lock.held);
      return "none";
    }
    if (
      kept.accessExpiresAt !== options.refused &&
      kept.accessExpiresAt - now() >= REFRESH_MARGIN_MS
    ) {
      return "fresh";
    }
    const holds = async (): Promise<boolean> => {
      try {
        return (await store.read(now()))?.refreshToken === kept.refreshToken;
      } catch {
        // Unreadable just now: not known to still hold the token.
        return false;
      }
    };
    const spend = await claimSpend(dataDir, kept.refreshToken, now(), holds);
    if (spend === undefined) return "busy";
    const result = await refresh(fetchFn, kept, now(), TOOLS_SCOPE);
    // A refresh that may not have reached the server, or that kept the token, spent nothing.
    if (
      result.kind === "retry" ||
      (result.kind === "refreshed" && result.grant.refreshToken === kept.refreshToken)
    ) {
      spend.release();
    }
    if (result.kind === "retry") return "retry";
    if (result.kind === "signed-out") {
      // Setup may have replaced it meanwhile: only the grant the server refused goes.
      if (!(await holds())) return "replaced";
      return (await store.remove(lock.held)) ? "signed-out" : "replaced";
    }
    holdSpend(spend);
    return await keepRenewed(
      store,
      lock,
      { noted, ended: false },
      kept,
      result.grant,
      fetchFn,
      now,
      options.sleep,
    );
  } finally {
    lock.release();
  }
}

/** Keeps `next`, unless `kept` was replaced or signed out while it was on its way. */
async function keepRenewed(
  store: GrantStore,
  lock: Lock,
  before: { readonly noted: string | undefined; readonly ended: boolean },
  kept: Grant,
  next: Grant,
  fetchFn: Fetch,
  now: () => number,
  sleep?: (ms: number) => Promise<void>,
): Promise<ToolsRenewal> {
  // One that may still be live is said by the next off.
  const end = async (): Promise<void> => {
    if (!(await revoke(fetchFn, next))) noteUnended(store, next.clientId, now());
  };
  let current: Grant | undefined = kept;
  try {
    current = await store.read(now());
  } catch {
    // Not readable now: the write below finds out whether the keychain is there.
  }
  // Another run's renewal of the same token, given the same new one, is this sign-in's own.
  if (current?.refreshToken !== kept.refreshToken && current?.refreshToken !== next.refreshToken) {
    await end();
    return "replaced";
  }
  try {
    await keepRenewal(store, next, lock.held, before, sleep);
    return "refreshed";
  } catch (error) {
    // Not kept, and the old refresh token is spent: end the new grant rather than leave it live.
    await end();
    // Setup signed in since: what is kept is then its own.
    if (error instanceof GrantReplacedError) return "replaced";
    return (await store.remove(lock.held)) ? "signed-out" : "replaced";
  }
}

/** Names, in the renewer's environment, when the token the server refused ends. No secret. */
export const REFUSED_ENV = "METAPHOR_REFUSED_UNTIL";

/** What REFUSED_ENV says in `env`, if it is a time. */
export function refusedIn(env: Readonly<Record<string, string | undefined>>): number | undefined {
  const at = env[REFUSED_ENV] ?? "";
  return /^\d{1,15}$/.test(at) ? Number(at) : undefined;
}

/** How long the helper waits for the renewer: inside Claude Code's 10 seconds, with room to print. */
export const TOKEN_WAIT_MS = 7_000;
const TOKEN_POLL_MS = 150;

export interface TokenOptions {
  readonly store: GrantStore;
  /**
   * Starts the detached renewer (tools-refresh-main.ts), with when a token the server refused ends
   * (ToolsOptions.refused).
   */
  readonly startRenewal: (refused?: number) => void;
  /** The token the server just refused: only another one will do. */
  readonly refused?: string | undefined;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly waitMs?: number;
}

/**
 * The tools' access token, or undefined when there is none to use. One near its end is renewed
 * first; if the renewal isn't kept in time, the old one is given while it still has life in it.
 * Throws GrantUnreadableError when the keychain can't say.
 */
export async function toolsToken(options: TokenOptions): Promise<string | undefined> {
  const now = options.now ?? Date.now;
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const started = now();
  let grant = await options.store.read(started);
  if (options.store.ended()) return undefined;
  if (grant === undefined) {
    // The renewer deletes one past its days, under the lock.
    if (await options.store.spent(started)) options.startRenewal();
    return undefined;
  }
  const { refused } = options;
  const again = refused !== undefined && grant.accessToken === refused;
  if (!again && grant.accessExpiresAt - now() >= REFRESH_MARGIN_MS) return grant.accessToken;
  if (again) options.startRenewal(grant.accessExpiresAt);
  else options.startRenewal();
  const before = grant.accessToken;
  while (now() - started < (options.waitMs ?? TOKEN_WAIT_MS)) {
    await sleep(TOKEN_POLL_MS);
    grant = await options.store.read(now());
    if (grant === undefined) return undefined;
    if (grant.accessToken !== before) break;
  }
  if (grant.accessToken === refused) return undefined;
  return grant.accessExpiresAt > now() + EXPIRY_MARGIN_MS ? grant.accessToken : undefined;
}
