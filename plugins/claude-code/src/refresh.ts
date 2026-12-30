// Renews recall's sign-in, in a detached process of its own (each plugin's refresh-main.ts), so a prompt never
// waits on it.
//
// The server rotates refresh tokens: each refresh spends the old one. So the refresh runs where
// nothing can cut it off part way, under recall's own lock, and the new grant is kept the moment
// it comes back. A second refresher that starts while one runs finds the lock held and ends; one
// that starts just after finds a grant far from its end and ends too. A grant is renewed early
// only when the server refused its access token.
//
// `recall off` may give up waiting for the lock while a refresh is on its way, and a new sign-in
// may replace the grant meanwhile. So once the new grant comes back, the refresher checks again:
// a grant nobody wants any more is revoked, never kept or left live on the server.
//
// A refresher that stalls past the lock's stale time loses the lock and may wake mid-refresh, so
// the spend is claimed as well (claimSpend): two refreshers never spend one token.

import {
  claimSpend,
  type Fetch,
  type Grant,
  type GrantStore,
  type Lock,
  RECALL_SCOPE,
  refresh,
  revoke,
  takeLock,
} from "./core.ts";
import {
  clearRefused,
  RECALL_LOCK,
  REFRESH_MARGIN_MS,
  recallOn,
  recallTurnedOff,
  wasRefused,
} from "./recall.ts";
import { clearRecallContent } from "./recall-cache.ts";
import { dropLate } from "./recall-late.ts";
import { holdSpend } from "./sender.ts";
import { GrantReplacedError, keepRenewal } from "./token-store.ts";

export type RefreshOutcome =
  | "busy"
  | "off"
  | "none"
  | "fresh"
  | "refreshed"
  | "replaced"
  | "signed-out"
  | "retry";

export interface RefreshOptions {
  readonly dataDir: string;
  readonly store: GrantStore;
  readonly fetch?: Fetch;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
}

/** Renews the kept recall grant once. A server's answer never makes it throw. */
export async function refreshRecall(options: RefreshOptions): Promise<RefreshOutcome> {
  const { dataDir, store } = options;
  const now = options.now ?? Date.now;
  const fetchFn = options.fetch ?? fetch;
  const lock = takeLock(dataDir, now(), RECALL_LOCK);
  if (lock === undefined) return "busy";
  try {
    if (!recallOn(dataDir)) return "off";
    // Read before what is kept, so a sign-in made at any time after shows as another client.
    const noted = store.notedFor();
    const ended = store.ended();
    const kept = await store.read(now());
    if (kept === undefined) {
      await store.removeSpent(now(), lock.held);
      return "none";
    }
    const refused = wasRefused(dataDir, kept.accessToken);
    if (!refused && kept.accessExpiresAt - now() >= REFRESH_MARGIN_MS) return "fresh";
    // The scope is checked here as recall's, not capture's: a grant that lost `memory` is
    // signed out, never used.
    const spend = await claimSpend(dataDir, kept.refreshToken, now(), async () => {
      try {
        return (await store.read(now()))?.refreshToken === kept.refreshToken;
      } catch {
        // Unreadable just now: not known to still hold the token, so the claim stands.
        return false;
      }
    });
    if (spend === undefined) return "busy";
    const result = await refresh(fetchFn, kept, now(), RECALL_SCOPE);
    // A refresh that may not have reached the server, or that kept the token, spent nothing.
    if (
      result.kind === "retry" ||
      (result.kind === "refreshed" && result.grant.refreshToken === kept.refreshToken)
    ) {
      spend.release();
    }
    switch (result.kind) {
      case "refreshed":
        clearRefused(dataDir);
        holdSpend(spend);
        return await keep(options, lock, { noted, ended }, kept, result.grant, fetchFn, now);
      case "signed-out":
        clearRefused(dataDir);
        // Setup may have signed in since, and what is kept is then its own.
        if (!lock.held()) return "replaced";
        // First: a process that dies before the grant is gone still leaves the person told.
        store.markLost();
        if (!(await store.remove(lock.held))) return "replaced";
        // The lines fetched under the ended sign-in go with it, and the recalls still asking.
        clearRecallContent(dataDir);
        dropLate(dataDir);
        return "signed-out";
      case "retry":
        return "retry";
    }
  } finally {
    lock.release();
  }
}

/** Keeps `next`, the grant `kept` was renewed to, unless it is no longer wanted. */
async function keep(
  options: RefreshOptions,
  lock: Lock,
  before: { readonly noted: string | undefined; readonly ended: boolean },
  kept: Grant,
  next: Grant,
  fetchFn: Fetch,
  now: () => number,
): Promise<RefreshOutcome> {
  const { dataDir, store } = options;
  let current: Grant | undefined = kept;
  try {
    current = await store.read(now());
  } catch {
    // Not readable now: the write below finds out whether the keychain is there.
  }
  // The server gives one token's two renewals the same new one for a moment, so another run's,
  // such as one in a second data folder, may already be kept: it is this sign-in's own.
  if (current?.refreshToken !== kept.refreshToken && current?.refreshToken !== next.refreshToken) {
    // Signed in afresh, or signed out, while the refresh was on its way: that is the grant now.
    await revoke(fetchFn, next);
    return "replaced";
  }
  if (recallTurnedOff(dataDir)) {
    await revoke(fetchFn, next);
    await store.remove(lock.held);
    return "off";
  }
  try {
    await keepRenewal(store, next, lock.held, before, options.sleep);
  } catch (error) {
    if (error instanceof GrantReplacedError) {
      await revoke(fetchFn, next);
      return "replaced";
    }
    // Not kept, and the old refresh token is spent: end the new grant rather than leave it live,
    // and the person is told to sign in again.
    await revoke(fetchFn, next);
    if (!lock.held()) return "replaced";
    store.markLost();
    if (!(await store.remove(lock.held))) return "replaced";
    clearRecallContent(dataDir);
    dropLate(dataDir);
    return "signed-out";
  }
  if (recallTurnedOff(dataDir)) {
    // Turned off as it was kept: `recall off` may have read the store just before.
    await revoke(fetchFn, next);
    if (!(await store.remove(lock.held))) await store.removeEnded(next);
    return "off";
  }
  return "refreshed";
}
