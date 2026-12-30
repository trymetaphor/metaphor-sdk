// Forgetting one session's captured turns: what `/metaphor:capture forget-session` runs
// (docs/auto-capture-design.md, section 4).
//
// The session ledger (ledger.ts) lists the keys of every turn the session spooled. Under the
// sender lock, so no send has a turn out, the turns still waiting are deleted here, and every key
// is sent to POST /capture/forget, MAX_FORGET_KEYS a request. The server forgets only captured
// turns, and only in the person's own space: a key it never kept forgets nothing. A capture
// grant may forget after capture is off, so the person can still forget what was kept before.
//
// A key leaves the ledger only once the server has answered 202 for it. A forget stopped by a
// limit, a lost connection or a sign-in keeps the rest for the next forget-session. The answer
// names, as `dropped`, the turns the server had kept but not yet saved: it took them back, so
// they are never saved and never said to have failed. A server from before says none.

import { mkdirSync } from "node:fs";
import type { Fetch } from "./http.ts";
import { request } from "./http.ts";
import { forgotten, type KeptSession, ledgerBegan, recentKeys, takeKeys } from "./ledger.ts";
import { originOf, PRODUCTION_ORIGIN, revoke } from "./oauth.ts";
import type { SessionId } from "./payload.ts";
import { readControls } from "./policy.ts";
import { retryAfterOf } from "./send.ts";
import { keepLate, type NoteBefore, readGrant, renew, renewWhileOn, takeLock } from "./sender.ts";
import { signInMark } from "./signed-in-since.ts";
import { dropKeys } from "./spool.ts";
import { type Grant, type GrantStore, SHORT_KEEP_WAITS_MS } from "./token-store.ts";

/** Where the server forgets captured turns, under the MCP host. */
export const FORGET_PATH = "/capture/forget";
/** The most keys one forget names (packages/shared/src/mcp-gate.ts, MAX_CAPTURE_FORGET_KEYS). */
export const MAX_FORGET_KEYS = 50;

/** The most keys an off takes back: 40 requests. */
export const MAX_DROP_KEYS = 2000;
/**
 * How far back an off looks for turns still waiting. A turn waits at most KEY_FAILED_DAYS (7,
 * open/contract) while the business's model key fails, and a day is added for clocks that differ.
 */
export const DROP_MAX_AGE_MS = 8 * 24 * 60 * 60 * 1000;
/**
 * How long an off spends taking turns back, lock wait included, before it signs out. The skill's
 * command has two minutes in all: past this, a request (REQUEST_TIMEOUT_MS) and the revoke still
 * fit, so a slow server never keeps the sign-in alive.
 */
export const DROP_BUDGET_MS = 45_000;

/** How long a forget-session waits for a send under way to finish. */
const LOCK_WAIT_MS = 10_000;
const LOCK_POLL_MS = 250;
/** Refresh an access token this long before it ends. */
const EXPIRY_MARGIN_MS = 60 * 1000;

/** Why a forget-session stopped before every key was forgotten. */
export type ForgetStop =
  /** A send held the lock for longer than LOCK_WAIT_MS. */
  | "busy"
  /** No grant for this host, or the server no longer takes it. */
  | "signed-out"
  /** Setup signed in while this ran: the keys left are of the sign-in it ended. */
  | "replaced"
  /** Where the grant is kept can't be read just now: a locked keychain. */
  | "unreadable"
  /** The server's limits on forgets: try again after `retryAfterMs`. */
  | "limited"
  /** The server or the network failed: try again soon. */
  | "unavailable"
  /** Any other refusal. */
  | "refused";

export interface ForgetResult {
  /** Keys the server answered for, less those it took back and those deleted here unsent. */
  readonly forgotten: number;
  /** Keys the server had kept but not yet saved, and took back: they are never saved. */
  readonly taken: number;
  /** Turns deleted here before they were sent. */
  readonly dropped: number;
  /**
   * The session's ledger was begun before the sign-in kept now, where nothing says whose it is of:
   * the keys may be another account's, which this sign-in can't forget.
   */
  readonly earlier?: true;
  /** Keys left for the next forget-session. */
  readonly left: number;
  readonly stop?: ForgetStop;
  readonly retryAfterMs?: number;
}

export interface ForgetOptions {
  readonly dataDir: string;
  /** The session, or its ledger's hash where only that is known, as in a terminal. */
  readonly session: SessionId | KeptSession;
  readonly store: GrantStore;
  readonly fetch?: Fetch;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly origin?: string;
  /** Called each time the server has forgotten a batch, before the next is sent. */
  readonly onForgot?: () => void;
}

type Answer =
  | { kind: "forgotten"; taken: ReadonlySet<string> }
  | { kind: "unauthorized" }
  | { kind: "limited"; retryAfterMs: number | undefined }
  | { kind: "unavailable"; retryAfterMs: number | undefined }
  | { kind: "refused" };

async function forgetBatch(
  fetchFn: Fetch,
  origin: string,
  accessToken: string,
  keys: readonly string[],
  now: number,
): Promise<Answer> {
  let answer: Awaited<ReturnType<typeof request>>;
  try {
    answer = await request(fetchFn, new URL(FORGET_PATH, origin), {
      method: "POST",
      headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
      body: JSON.stringify({ keys }),
    });
  } catch {
    return { kind: "unavailable", retryAfterMs: undefined };
  }
  const retryAfterMs = retryAfterOf(answer.headers.get("retry-after"), now);
  if (answer.status === 202) return { kind: "forgotten", taken: takenOf(answer.json, keys) };
  if (answer.status === 401) return { kind: "unauthorized" };
  if (answer.status === 429) return { kind: "limited", retryAfterMs };
  if (answer.status === 408 || answer.status >= 500) return { kind: "unavailable", retryAfterMs };
  return { kind: "refused" };
}

/**
 * Those of `keys` the answer `json` names as taken back before they were saved. Only keys
 * this batch sent count, each once, so an answer can never say more were taken than were sent.
 */
function takenOf(json: unknown, keys: readonly string[]): ReadonlySet<string> {
  if (typeof json !== "object" || json === null) return new Set();
  const dropped: unknown = Reflect.get(json, "dropped");
  if (!Array.isArray(dropped)) return new Set();
  const sent = new Set(keys);
  return new Set(dropped.filter((key): key is string => typeof key === "string" && sent.has(key)));
}

export interface DropResult {
  /** Turns the server had kept but not yet saved, and took back: they are never saved. */
  readonly taken: number;
  /**
   * Whether turns sent before the off may still be saved: a send held the lock past its wait,
   * more keys were spooled than an off sends, no grant was left to send with, or the server did
   * not take back every batch (a release from before drops refuses them).
   */
  readonly incomplete: boolean;
}

/**
 * Takes back the turns this machine sent that the server has kept but not yet saved, as capture
 * is turned off (docs/auto-capture-design.md, section 4). The keys come from every session's
 * ledger written in the last DROP_MAX_AGE_MS, newest first, at most MAX_DROP_KEYS, and go to POST
 * /capture/forget with `waiting_only`, MAX_FORGET_KEYS a request. The server takes back only what
 * still waits: nothing written is forgotten, and no forget is made, so what was kept before the
 * off stays. A key it never kept, or already wrote, takes nothing.
 *
 * It runs once capture is off, so nothing new is spooled, and under the sender lock, so no send
 * has a turn out: a turn sent before it is kept on the server by the time it asks. A send that
 * holds the lock past LOCK_WAIT_MS is not waited for, and the drop goes ahead. It sends no request
 * past DROP_BUDGET_MS, so the off always reaches its revoke. The ledgers are left as they are. A server's answer never makes it throw, and a failure stops at the batch it reached.
 */
export async function dropWaiting(options: {
  readonly dataDir: string;
  readonly store: GrantStore;
  readonly fetch?: Fetch;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  /** Setup's mark as the off began. Under another one, nothing waiting is the off's to take back. */
  readonly mark: string | undefined;
  /** Told of each grant a renew made. The off ends it, even if it was never kept. */
  readonly onRenewed: (grant: Grant) => void;
}): Promise<DropResult> {
  const { dataDir, store, onRenewed } = options;
  const now = options.now ?? Date.now;
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const fetchFn = options.fetch ?? fetch;
  const started = now();

  let lock = takeLock(dataDir, now());
  for (let waited = 0; lock === undefined && waited < LOCK_WAIT_MS; waited += LOCK_POLL_MS) {
    await sleep(LOCK_POLL_MS);
    lock = takeLock(dataDir, now());
  }
  try {
    const under = options.mark;
    const { keys, more } = recentKeys(dataDir, now(), DROP_MAX_AGE_MS, MAX_DROP_KEYS, under);
    if (keys.length === 0) return { taken: 0, incomplete: more };
    // Past the lock's wait, a send may still have a turn out that lands after this drop.
    let incomplete = more || lock === undefined;
    let taken = 0;

    const kept = await readGrant(store, now());
    if (kept === "unreadable" || kept === undefined) return { taken, incomplete: true };
    // Setup may have signed in since the keys were read, and they are not of its sign-in.
    if (signInMark(dataDir) !== under) return { taken, incomplete: true };
    let origin: string;
    try {
      origin = originOf(kept.origin).origin;
    } catch {
      return { taken, incomplete: true };
    }
    let grant = kept;
    let refreshed = false;
    // The off that asked for this ends each new grant itself, so one is made even with no lock.
    const renewal = (): ReturnType<typeof renew> =>
      renew(fetchFn, store, grant, now(), origin, dataDir, {
        held: () => lock?.held() === true,
        onRenewed,
      });
    try {
      for (let done = 0; done < keys.length; ) {
        if (now() - started >= DROP_BUDGET_MS) return { taken, incomplete: true };
        lock?.touch(now());
        if (grant.accessExpiresAt - EXPIRY_MARGIN_MS <= now()) {
          const renewed = await renewal();
          if (typeof renewed === "string") return { taken, incomplete: true };
          grant = renewed.grant;
          refreshed = true;
        }
        const batch = keys.slice(done, done + MAX_FORGET_KEYS);
        const answer = await dropBatch(fetchFn, origin, grant.accessToken, batch);
        if (answer === "unauthorized") {
          // Refreshed once for this batch already: the sign-in is over.
          if (refreshed) return { taken, incomplete: true };
          const renewed = await renewal();
          if (typeof renewed === "string") return { taken, incomplete: true };
          grant = renewed.grant;
          refreshed = true;
          continue;
        }
        if (answer === "failed") {
          incomplete = true;
          break;
        }
        taken += answer;
        done += batch.length;
        refreshed = false;
      }
    } catch {
      // A grant that could not be kept, or a ledger gone mid-way: what was taken still counts.
      return { taken, incomplete: true };
    }
    return { taken, incomplete };
  } finally {
    lock?.release();
  }
}

/** Sends one drop: how many of `keys` were taken back, or why none were. */
async function dropBatch(
  fetchFn: Fetch,
  origin: string,
  accessToken: string,
  keys: readonly string[],
): Promise<number | "unauthorized" | "failed"> {
  let answer: Awaited<ReturnType<typeof request>>;
  try {
    answer = await request(fetchFn, new URL(FORGET_PATH, origin), {
      method: "POST",
      headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
      body: JSON.stringify({ keys, waiting_only: true }),
    });
  } catch {
    return "failed";
  }
  if (answer.status === 200) return takenOf(answer.json, keys).size;
  if (answer.status === 401) return "unauthorized";
  return "failed";
}

/** Forgets `session`'s captured turns. A server's answer never makes it throw. */
export async function forgetSession(options: ForgetOptions): Promise<ForgetResult> {
  const { dataDir, session, store } = options;
  const now = options.now ?? Date.now;
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const fetchFn = options.fetch ?? fetch;
  const origin = originOf(options.origin ?? PRODUCTION_ORIGIN).origin;

  // The lock is a file in it, and nothing may have made it yet.
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  let lock = takeLock(dataDir, now());
  for (let waited = 0; lock === undefined && waited < LOCK_WAIT_MS; waited += LOCK_POLL_MS) {
    await sleep(LOCK_POLL_MS);
    lock = takeLock(dataDir, now());
  }
  if (lock === undefined) return { forgotten: 0, taken: 0, dropped: 0, left: 0, stop: "busy" };

  /** A grant this renewed that the keychain didn't take. */
  let unkept: Grant | undefined;
  try {
    const under = signInMark(dataDir);
    const began = ledgerBegan(dataDir, session, under);
    const keys = takeKeys(dataDir, session, under);
    const unsent = dropKeys(dataDir, keys);
    const dropped = unsent.size;
    let mayBeAnothers = false;
    const counted = () => {
      // A turn deleted here may have been sent with its answer lost, so its key goes too. It counts
      // once, as deleted here.
      const sent = keys.slice(0, done).filter((key) => !unsent.has(key));
      const waiting = sent.filter((key) => taken.has(key)).length;
      return {
        forgotten: sent.length - waiting,
        taken: waiting,
        dropped,
        ...(mayBeAnothers ? { earlier: true as const } : {}),
      };
    };
    let done = 0;
    const taken = new Set<string>();
    const stopped = (stop: ForgetStop, retryAfterMs?: number): ForgetResult => ({
      ...counted(),
      left: keys.length - done,
      stop,
      ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    });
    if (keys.length === 0) return { forgotten: 0, taken: 0, dropped, left: 0 };

    const kept = await readGrant(store, now());
    if (kept === "unreadable") return stopped("unreadable");
    if (kept === undefined || kept.origin !== origin) return stopped("signed-out");
    // Read after the grant, so a grant setup kept since the keys were read is never theirs.
    if (signInMark(dataDir) !== under) return stopped("replaced");
    mayBeAnothers = under === undefined && began !== undefined && began < kept.grantedAt;
    let grant = kept;
    let refreshed = false;
    // Capture may be off already, by the server's word, and its grant may still forget. Only an off
    // since then ends the grant.
    const { on } = readControls(dataDir);
    const renewal = (): ReturnType<typeof renewWhileOn> =>
      on
        ? renewWhileOn(fetchFn, store, grant, now(), origin, dataDir, lock)
        : renew(fetchFn, store, grant, now(), origin, dataDir, { held: lock.held });

    const keep = async (before: NoteBefore): Promise<void> => {
      const late = await keepLate(options, lock, grant, before, SHORT_KEEP_WAITS_MS);
      unkept = late === "unkept" ? grant : undefined;
    };

    while (done < keys.length) {
      if (!lock.held()) return stopped("busy");
      lock.touch(now());
      if (grant.accessExpiresAt - EXPIRY_MARGIN_MS <= now()) {
        const renewed = await renewal();
        if (renewed === "signed-out" || renewed === "off") return stopped("signed-out");
        if (renewed === "retry") return stopped(store.ended() ? "signed-out" : "unavailable");
        grant = renewed.grant;
        if (renewed.unkept) await keep(renewed.unkept);
        refreshed = true;
      }
      const batch = keys.slice(done, done + MAX_FORGET_KEYS);
      const answer = await forgetBatch(fetchFn, origin, grant.accessToken, batch, now());
      switch (answer.kind) {
        case "forgotten":
          options.onForgot?.();
          forgotten(dataDir, session, batch, under);
          done += batch.length;
          for (const key of answer.taken) taken.add(key);
          refreshed = false;
          continue;
        case "unauthorized": {
          // Refreshed once for this batch already. Still signed in: a refresh would say if not.
          if (refreshed) return stopped("refused");
          const renewed = await renewal();
          if (renewed === "signed-out" || renewed === "off") return stopped("signed-out");
          if (renewed === "retry") return stopped(store.ended() ? "signed-out" : "unavailable");
          grant = renewed.grant;
          if (renewed.unkept) await keep(renewed.unkept);
          refreshed = true;
          continue;
        }
        case "limited":
          return stopped("limited", answer.retryAfterMs);
        case "unavailable":
          return stopped("unavailable", answer.retryAfterMs);
        case "refused":
          return stopped("refused");
      }
    }
    return { ...counted(), left: 0 };
  } finally {
    try {
      // Nobody will hold it after this.
      if (unkept !== undefined) await revoke(fetchFn, unkept);
    } finally {
      lock.release();
    }
  }
}
