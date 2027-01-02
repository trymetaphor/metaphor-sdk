// One Allow for everything the plugin does: one client, one consent page, and a grant each for the
// memory tools, recall and capture, so any one can be turned off, or signed out, and leave the
// others as they are.
//
// 1. Register one client, for all of ALL_SCOPE.
// 2. Open the browser at one authorize request for all of it. The page names the three, and the
//    person may leave recall or capture off. Its code is never swapped: a grant that holds
//    everything is what the three are there to avoid.
// 3. Send the same browser tab back to the server once for each grant, with `prompt=none`. The
//    server answers at once from the yes it keeps: a code, or `consent_required` for one the
//    person left off.
// 4. Swap the codes, end every grant kept before, and keep the new ones together or not at all.
//
// Where setup isn't offered, `allow` goes through the same page with `tools: false`. The page still
// asks for everything, since the server shows recall only beside the other two, but no grant for the
// memory tools is asked for after, and one kept here is left alone.
//
// Nothing here turns recall or capture on: set-up.ts does, as the person left the page.

import { join } from "node:path";
import { endAside, noteUnended, type PutAside, putAside } from "./aside.ts";
import {
  ALL_LOCKS,
  type GrantLocks,
  LocksLostError,
  probe,
  takeGrantLocks,
} from "./grant-locks.ts";
import { host } from "./host.ts";
import { CaptureError, type Fetch } from "./http.ts";
import { deleteLedgers } from "./ledger.ts";
import {
  type Callback,
  type Listener,
  listenLoopback,
  type Onward,
  openBrowser,
} from "./loopback.ts";
import {
  answerIn,
  authorizeUrl,
  CAPTURE_SCOPE,
  discover,
  exchange,
  newState,
  originOf,
  PRODUCTION_ORIGIN,
  pkcePair,
  RECALL_REQUESTED_SCOPE,
  REQUESTED_SCOPE,
  register,
  resourceOf,
  revoke,
  SIGN_IN_TIMEOUT_MS,
  type SignInOptions,
  saidNo,
} from "./oauth.ts";
import { clearRecallContent, grantIdOf, recallContentGone, useGrantId } from "./recall-cache.ts";
import { dropLate } from "./recall-late.ts";
import {
  CHATS_DIR,
  markSignIn,
  noteNotKept,
  type SetupBy,
  signInMark,
  tiesFolder,
} from "./signed-in-since.ts";
import { deleteSpool, forgetDropped, waitingHere } from "./spool.ts";
import { type Grant, GrantReplacedError, GrantStore, type Slot } from "./token-store.ts";
import { forgetTold } from "./told.ts";

/** Everything the page asks for at once. */
export const ALL_SCOPE = "memory recall capture offline_access";

/** The grants asked for after the yes, in order: what each asks for, and the scope it must hold. */
const GRANTS: readonly {
  readonly slot: Slot;
  readonly scope: string;
  readonly required: string;
}[] = [
  { slot: "tools", scope: RECALL_REQUESTED_SCOPE, required: "memory" },
  { slot: "recall", scope: "memory recall offline_access", required: "recall" },
  { slot: "capture", scope: REQUESTED_SCOPE, required: CAPTURE_SCOPE },
];

/** The order the old grants go in: what sends the most first. */
const REMOVED: readonly Slot[] = ["capture", "recall", "tools"];

/** Which uses are signed in for: all three, or with `tools: false` recall and capture alone. */
export interface Uses {
  readonly tools?: false;
}

const wantedOf = ({ tools }: Uses): typeof GRANTS =>
  GRANTS.filter(({ slot }) => tools !== false || slot !== "tools");

/** Whether a swap that failed is known to have left no sign-in at the server. */
const noneGiven = (error: unknown): boolean =>
  error instanceof CaptureError && /^exchange-|-not-granted$/.test(error.code) && !error.maybeLive;

/**
 * What the person allowed. The memory tools come with every yes where they were asked for; the
 * others may be left off.
 */
export interface Grants {
  readonly tools?: Grant;
  readonly recall?: Grant;
  readonly capture?: Grant;
}

/** One authorize request: its address, and what its answer is checked and swapped with. */
interface Asked {
  readonly url: URL;
  readonly state: string;
  readonly verifier: string;
}

/**
 * What is told of each new grant, so one that is neither kept nor ended can be ended later
 * (aside.ts).
 */
interface Aside {
  /** The server is asked for it next. A kill from here on, or a lost answer, may leave it live. */
  readonly asking: (slot: Slot, clientId: string) => void;
  readonly got: (slot: Slot, grant: Grant) => Promise<void>;
  /** The server gave none. */
  readonly refused: (slot: Slot) => Promise<void>;
  /** The grant is kept for good, or the server has confirmed that it ended it. */
  readonly settled: (grant: Grant) => Promise<void>;
}

/**
 * Signs the person in through one page and returns a grant for each thing they allowed. Throws a
 * CaptureError when they say no, the time runs out or the server refuses: `scope-not-served` is a
 * server from before the recall scope. Every grant got before a failure is revoked.
 */
export async function signInAll(
  options: Omit<SignInOptions, "scope"> & Uses & { readonly aside?: Aside } = {},
): Promise<Grants> {
  const wanted = wantedOf(options);
  const fetchFn = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const origin = originOf(options.origin ?? PRODUCTION_ORIGIN);
  const metadata = await discover(fetchFn, origin);
  const codes = new Map<Slot, { readonly code: string; readonly verifier: string }>();

  const ask = (clientId: string, redirectUri: string, scope: string, prompt?: "none"): Asked => {
    const { verifier, challenge } = pkcePair();
    const state = newState();
    const url = authorizeUrl(metadata, {
      clientId,
      redirectUri,
      state,
      challenge,
      resource: resourceOf(origin),
      scope,
      ...(prompt === undefined ? {} : { prompt }),
    });
    return { url, state, verifier };
  };

  // The page first, then each grant. Each request has a state and a PKCE pair of its own, and only
  // the one under way is listened for, so one's answer can't be taken for another's.
  let current: Asked | undefined;
  let askNext: (scope: string) => Asked = () => {
    throw new CaptureError("callback");
  };
  let answered = 0;
  const accept = ({ query }: Callback): string | Onward | undefined => {
    if (current === undefined) return undefined;
    const answer = answerIn(query, {
      state: current.state,
      issuer: metadata.issuer,
      issRequired: metadata.issParameter,
    });
    if (answer === undefined) return undefined;
    // The page's own answer is the first, and is for no one grant.
    const grant = answered === 0 ? undefined : wanted[answered - 1];
    if ("error" in answer) {
      if (!saidNo(answer.error)) throw new CaptureError("scope-not-served");
      const leftOff = answer.error === "consent_required" && grant !== undefined;
      // Recall and capture may be left off. A yes without the memory tools is no yes.
      if (!leftOff || grant.slot === "tools") throw new CaptureError("consent-refused");
    } else if (grant !== undefined) {
      codes.set(grant.slot, { code: answer.code, verifier: current.verifier });
    }
    const next = wanted[answered];
    answered += 1;
    if (next === undefined) return "done";
    current = askNext(next.scope);
    return { next: current.url };
  };

  const clientName = options.clientName ?? host().product;
  const listener: Listener = await (options.listen ?? listenLoopback)({
    timeoutMs: options.timeoutMs ?? SIGN_IN_TIMEOUT_MS,
    accept,
    done: "Signed in to Metaphor. You can close this tab.",
  });
  const { redirectUri } = listener;
  let clientId: string;
  try {
    clientId = await register(fetchFn, metadata, redirectUri, ALL_SCOPE, clientName);
    askNext = (scope) => ask(clientId, redirectUri, scope, "none");
    current = ask(clientId, redirectUri, ALL_SCOPE);
    options.onUrl?.(current.url.href);
    await (options.open ?? openBrowser)(current.url);
    await listener.code;
  } finally {
    listener.close();
  }

  const got = new Map<Slot, Grant>();
  try {
    for (const { slot, required } of wanted) {
      const found = codes.get(slot);
      if (found === undefined) continue;
      options.aside?.asking(slot, clientId);
      let grant: Grant;
      try {
        grant = await exchange(fetchFn, origin, metadata, {
          clientId,
          ...found,
          redirectUri,
          now: now(),
          required,
        });
      } catch (error) {
        if (noneGiven(error)) await options.aside?.refused(slot);
        throw error;
      }
      got.set(slot, grant);
      await options.aside?.got(slot, grant);
    }
    const tools = got.get("tools");
    const recall = got.get("recall");
    const capture = got.get("capture");
    if (tools === undefined && options.tools !== false) throw new CaptureError("no-code");
    // Both left off: a yes to nothing here, so it changes nothing, as a no does.
    if (got.size === 0) throw new CaptureError("consent-refused");
    return {
      ...(tools === undefined ? {} : { tools }),
      ...(recall === undefined ? {} : { recall }),
      ...(capture === undefined ? {} : { capture }),
    };
  } catch (error) {
    await revokeEach(fetchFn, [...got.values()], options.aside);
    throw error;
  }
}

async function revokeEach(
  fetchFn: Fetch,
  grants: readonly Grant[],
  aside: Aside | undefined,
): Promise<void> {
  await Promise.all(
    grants.map(async (grant) => {
      if (await revoke(fetchFn, grant)) await aside?.settled(grant);
    }),
  );
}

export interface KeepOptions extends Uses {
  readonly fetch?: Fetch;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  /** Told once when the machine has no keychain, so the grants are kept in files. */
  readonly warn?: (message: string) => void;
  /** The session setup runs in, the one open session that may use the new sign-in. */
  readonly by?: SetupBy;
  /** Runs once the last sign-in can't be used any more, before a new grant is kept. */
  readonly onMarked?: () => void;
  /** Runs when turns still waiting to be sent were deleted. */
  readonly onUnsent?: () => void;
  /**
   * Runs once every new grant is kept, with the locks still held: an off, or another setup, comes
   * wholly before it or wholly after.
   */
  readonly onKept?: () => void;
  /** Overrides where each grant is kept, for tests. */
  readonly storeOf?: (slot: Slot) => GrantStore;
  readonly aside?: Aside;
}

/** Where each grant is kept. The first asked for warns: its warning speaks for them all. */
function storesOf(dataDir: string, options: KeepOptions): (slot: Slot) => GrantStore {
  const { storeOf, warn } = options;
  const first = wantedOf(options)[0]?.slot;
  return (
    storeOf ??
    ((slot) =>
      new GrantStore(dataDir, {
        slot,
        ...(slot === first && warn !== undefined ? { warn } : {}),
      }))
  );
}

interface Fresh {
  readonly slot: Slot;
  readonly grant: Grant;
  readonly store: GrantStore;
}

/**
 * Keeps every grant in `grants`, in place of every grant kept before, for whichever use: they may be
 * another person's. With `tools: false`, the memory tools' is left alone. The old ones are all revoked and removed before the first new one is kept, so
 * a process that dies at any point leaves grants of one sign-in, or none.
 *
 * Returns the uses whose old sign-in the server didn't confirm it ended, as when it can't be
 * reached: gone from here, and live there until whoever made it disconnects it, or it runs out.
 * The tokens aren't kept to try again: what is kept here belongs to one person.
 *
 * A failure revokes the new grants. One before the old are taken out changes nothing but the turns
 * not sent yet, which may be deleted. After that the machine is signed out, as SignedOutError says.
 * One that stalled while another process signed in leaves what is kept alone, and fails as
 * `sign-in-replaced`.
 */
export async function keepAll(
  dataDir: string,
  grants: Grants,
  options: KeepOptions = {},
): Promise<readonly Slot[]> {
  const storeOf = storesOf(dataDir, options);
  const fresh: Fresh[] = GRANTS.flatMap(({ slot }) => {
    const grant = grants[slot];
    return grant === undefined ? [] : [{ slot, grant, store: storeOf(slot) }];
  });
  try {
    return await swapAll(dataDir, fresh, storeOf, options);
  } catch (error) {
    await revokeEach(
      options.fetch ?? fetch,
      fresh.map(({ grant }) => grant),
      options.aside,
    );
    // One that was kept before the failure would pass for a sign-in that works.
    for (const { grant, store } of fresh) await store.removeEnded(grant);
    throw error;
  }
}

/** Swaps the sign-ins under every renewal's lock, so none can keep a grant of the old one meanwhile. */
async function swapAll(
  dataDir: string,
  fresh: readonly Fresh[],
  storeOf: (slot: Slot) => GrantStore,
  options: KeepOptions,
): Promise<readonly Slot[]> {
  const now = options.now ?? Date.now;
  const client = fresh[0]?.grant.clientId;
  if (client === undefined) throw new CaptureError("no-code");
  const locks = await takeGrantLocks(dataDir, ALL_LOCKS, options);
  if (locks === undefined) throw new CaptureError("sign-in-busy");
  const removed = REMOVED.filter((slot) => options.tools !== false || slot !== "tools");
  let mine: string | undefined;
  let hadOld = false;
  let unconfirmed: readonly Slot[] = [];
  try {
    const old: { readonly slot: Slot; readonly grant: Grant }[] = [];
    for (const slot of removed) {
      const kept = await storeOf(slot).readAll(now());
      if (kept.unreadable) throw new CaptureError("keychain-locked");
      old.push(...kept.grants.map((grant) => ({ slot, grant })));
    }
    hadOld = old.length > 0;
    locks.check();
    // What can stop the sign-in comes first, so that one that stops has deleted no turn, and none of
    // the keys a forget needs: lines another program holds open, and a chat's note that can't be
    // written. The lines go before the mark, so that a process that dies just after it leaves none of
    // the last person's for this one.
    clearRecallContent(dataDir);
    if (!recallContentGone(dataDir)) throw new CaptureError("recalled-not-deleted");
    if (options.tools === false) checkTies(dataDir);
    locks.check();
    // Typed under the last sign-in, so they never go to this one.
    if (dropUnsent(dataDir)) options.onUnsent?.();
    locks.check();
    // From here no grant of the last sign-in is used, and no session of it captures or recalls.
    markSignIn(
      dataDir,
      now(),
      client,
      options.by ?? {},
      options.tools === false ? "allow" : undefined,
      hadOld,
    );
    mine = signInMark(dataDir);
    // Again: a hook of the last sign-in may have kept some just before the mark.
    clearRecallContent(dataDir);
    dropLate(dataDir);
    // Whoever signs in now may not be the person who was told what capture sends.
    forgetTold(dataDir);
    options.onMarked?.();
    // Revoked first: one removed first would stay live, with nothing here to end it by, if the
    // process died between the two.
    const confirmed = await Promise.all(
      old.map(async ({ slot, grant }) => {
        const ended = await revoke(options.fetch ?? fetch, grant);
        // Said by the next setup or off, where this one is killed before it says so.
        if (!ended) noteUnended(storeOf(slot), grant.clientId, now());
        return ended;
      }),
    );
    unconfirmed = GRANTS.map(({ slot }) => slot).filter((slot) =>
      old.some((each, at) => each.slot === slot && confirmed[at] !== true),
    );
    try {
      for (const slot of removed) {
        await removeFor(storeOf(slot), now(), locks);
      }
      for (const { slot, grant, store } of fresh) {
        locks.check();
        // Before the store names the new sign-in, as `recall allow` does.
        if (slot === "recall") useGrantId(dataDir, grantIdOf(grant));
        locks.check();
        await store.write(grant, locks.held);
        // Again: it may have stalled inside the write.
        locks.check();
        store.unmarkEnded();
      }
      options.onKept?.();
      return unconfirmed;
    } catch (error) {
      // Setup has signed in since, or may have.
      if (error instanceof GrantReplacedError) throw new LocksLostError();
      if (error instanceof LocksLostError) throw error;
      let gone = true;
      for (const { store } of fresh) {
        locks.check();
        try {
          await store.remove(locks.held);
        } catch {
          // The caller revokes it next, so what stays opens nothing.
          gone = false;
        }
      }
      clearRecallContent(dataDir);
      locks.check();
      if (gone && mine !== undefined) {
        try {
          noteNotKept(dataDir, mine);
        } catch {
          // As on a full disk: the next sign-in then isn't the first, which only keeps old chats quiet.
        }
      }
      throw hadOld ? new SignedOutError(unconfirmed) : new CaptureError("keychain-refused");
    }
  } catch (error) {
    if (!(error instanceof LocksLostError)) throw error;
    // Another process may have signed in since, so what is kept is left alone. The caller ends and
    // deletes this sign-in's own grants.
    if (mine === undefined || signInMark(dataDir) !== mine) {
      throw new CaptureError("sign-in-replaced");
    }
    throw hadOld ? new SignedOutError(unconfirmed) : new CaptureError("sign-in-busy");
  } finally {
    locks.release();
  }
}

/**
 * Removes what `store` holds, while the locks are held. Throws unless it is known to be gone: a locked
 * keychain says nothing.
 */
async function removeFor(store: GrantStore, now: number, locks: GrantLocks): Promise<void> {
  if (!(await store.removeSurely(now, locks.held))) throw new CaptureError("keychain-refused");
}

/** The last sign-in was ended, and the new one wasn't kept. */
export class SignedOutError extends CaptureError {
  /** The uses whose old sign-in the server didn't confirm it ended. */
  readonly unconfirmed: readonly Slot[];
  constructor(unconfirmed: readonly Slot[]) {
    super("signed-out");
    this.unconfirmed = unconfirmed;
  }
}

/**
 * Deletes the turns not sent yet and the keys of those sent, or says they are still there. The
 * sign-in that could forget the sent ones is ended next, so nothing here could use their keys.
 * Returns whether any turn was waiting.
 */
function dropUnsent(dataDir: string): boolean {
  try {
    const waiting = waitingHere(dataDir);
    deleteSpool(dataDir);
    forgetDropped(dataDir);
    deleteLedgers(dataDir);
    return waiting;
  } catch {
    throw new CaptureError("unsent-not-deleted");
  }
}

/** Throws unless the mark, and a chat's tie to it, can be written. A damaged folder of ties is mended then. */
function checkTies(dataDir: string): void {
  try {
    probe(dataDir);
    if (tiesFolder(dataDir) === "folder") probe(join(dataDir, CHATS_DIR));
  } catch {
    throw new CaptureError("chats-not-writable");
  }
}

/**
 * Signs the person in for everything with one page, and keeps what they allowed. Refuses before
 * the browser opens while a kept grant can't be read, as from a locked keychain: it couldn't be
 * put back or revoked. Returns what was allowed, for the caller to turn on or off, and what keepAll
 * returns.
 *
 * `beforeKeep` runs once the person has answered, while the last sign-in is still kept: turning
 * capture off then can still take back what it sent and the server hasn't saved. When it throws,
 * the new grants are revoked and the last sign-in stays.
 */
export async function connectAll(
  dataDir: string,
  options: Omit<SignInOptions, "scope"> &
    KeepOptions & { readonly beforeKeep?: (grants: Grants) => Promise<void> } = {},
): Promise<Grants & { readonly unconfirmed: readonly Slot[] }> {
  const now = options.now ?? Date.now;
  const storeOf = storesOf(dataDir, options);
  for (const { slot } of wantedOf(options)) {
    if ((await storeOf(slot).readAll(now())).unreadable) throw new CaptureError("keychain-locked");
  }
  // Best effort: what a setup that is gone left live. One the server doesn't confirm waits.
  for (const { slot } of GRANTS) await endAside(storeOf(slot), now(), options);
  const waiting = new Map<Slot, PutAside>();
  const slots = new Map<Grant, Slot>();
  const settle = async (slot: Slot | undefined): Promise<void> => {
    if (slot === undefined) return;
    await waiting.get(slot)?.settled();
    waiting.delete(slot);
  };
  const aside: Aside = {
    asking: (slot, clientId) => {
      waiting.set(slot, putAside(storeOf(slot), clientId, now()));
    },
    got: async (slot, grant) => {
      slots.set(grant, slot);
      await waiting.get(slot)?.got(grant);
    },
    refused: settle,
    settled: (grant) => settle(slots.get(grant)),
  };
  try {
    const grants = await signInAll({ ...options, aside });
    const unconfirmed = await keepAnswered(dataDir, grants, { ...options, aside });
    for (const slot of [...waiting.keys()]) await settle(slot);
    // Asked again now that there is an answer to say it in: a setup that fails leaves it for the next.
    const lost: Slot[] = [];
    for (const { slot } of GRANTS) {
      if (!(await endAside(storeOf(slot), now(), { ...options, last: true }))) lost.push(slot);
    }
    return { ...grants, unconfirmed: [...new Set([...unconfirmed, ...lost])] };
  } catch (error) {
    for (const each of waiting.values()) each.left();
    throw error;
  }
}

/** Runs `beforeKeep`, then keeps `grants`. */
async function keepAnswered(
  dataDir: string,
  grants: Grants,
  options: KeepOptions & { readonly beforeKeep?: (grants: Grants) => Promise<void> },
): Promise<readonly Slot[]> {
  try {
    await options.beforeKeep?.(grants);
  } catch (error) {
    await revokeEach(
      options.fetch ?? fetch,
      [grants.tools, grants.recall, grants.capture].filter((grant) => grant !== undefined),
      options.aside,
    );
    throw error;
  }
  return keepAll(dataDir, grants, options);
}
