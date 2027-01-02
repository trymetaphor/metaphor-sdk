// The locks a sign-in is kept under. Each kept grant is renewed under a lock of its own. Setup takes
// all three, so nothing else keeps a grant while it swaps them. A sign-in for one use takes that
// use's lock, which setup holds too.
//
// A lock not touched for LOCK_STALE_MS may be taken over, as from a process that stalled. So the
// holder calls `check` before each change it makes, and stops once a lock isn't its own.

import { randomBytes } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { endAside, noteUnended } from "./aside.ts";
import { CaptureError, type Fetch } from "./http.ts";
import { revoke } from "./oauth.ts";
import { signedIn } from "./policy.ts";
import { LOCK_FILE, type Lock, lockTakenAt, takeLock } from "./sender.ts";
import { markedAt, signInMark } from "./signed-in-since.ts";
import {
  type Grant,
  GrantReplacedError,
  type GrantStore,
  recallSignedIn,
  TOOLS_LOCK,
} from "./token-store.ts";

/** Recall's own lock: one refresh at a time, and none while `recall off` signs out. */
export const RECALL_LOCK = "recall.lock";
export { TOOLS_LOCK };

/** Every lock a kept grant is renewed under, in the one order they are taken. */
export const ALL_LOCKS: readonly string[] = [TOOLS_LOCK, RECALL_LOCK, LOCK_FILE];

/**
 * Whether capture or recall is signed in, or a page's sign-in is being kept: its mark is written before
 * its grants, and a chat begun between the two is that sign-in's. The memory tools' lock says so while
 * its holder runs and has marked a sign-in. A renewal holds that lock too and marks none.
 */
export function signInKept(dataDir: string): boolean {
  if (signedIn(dataDir) || recallSignedIn(dataDir)) return true;
  const taken = lockTakenAt(dataDir, TOOLS_LOCK);
  const marked = markedAt(dataDir);
  return taken !== undefined && marked !== undefined && marked >= taken;
}

/** How long a sign-in waits for a renewal that is under way. */
export const KEEP_WAIT_MS = 20_000;
const KEEP_POLL_MS = 100;

/** A lock was lost part way: another process may have signed in since. */
export class LocksLostError extends Error {
  constructor() {
    super("The sign-in's locks were taken over.");
    this.name = "LocksLostError";
  }
}

export interface GrantLocks {
  /** Whether every lock is still held. Keeps them from going stale. */
  held(): boolean;
  /** Throws LocksLostError unless `held`. */
  check(): void;
  release(): void;
}

/** The locks `names`, or undefined when one is still held after KEEP_WAIT_MS. */
export async function takeGrantLocks(
  dataDir: string,
  names: readonly string[],
  options: {
    readonly now?: () => number;
    readonly sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<GrantLocks | undefined> {
  const now = options.now ?? Date.now;
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const taken: Lock[] = [];
  const release = (): void => {
    for (const held of taken) held.release();
  };
  // A first sign-in may come before anything else made the folder, and the locks are files in it.
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const started = now();
  for (const name of names) {
    let lock = takeLock(dataDir, now(), name);
    while (lock === undefined && now() - started < KEEP_WAIT_MS) {
      await sleep(KEEP_POLL_MS);
      lock = takeLock(dataDir, now(), name);
    }
    if (lock === undefined) {
      release();
      return undefined;
    }
    taken.push(lock);
  }
  return locksOf(taken, now);
}

const locksOf = (taken: readonly Lock[], now: () => number): GrantLocks => {
  const held = (): boolean => {
    for (const lock of taken) lock.touch(now());
    return taken.every((lock) => lock.held());
  };
  return {
    held,
    check() {
      if (!held()) throw new LocksLostError();
    },
    release() {
      for (const lock of taken) lock.release();
    },
  };
};

/**
 * A lock to end what is kept for one use under: the use's own, `name`, or the tools'. A send or a
 * refresh may outlast the wait for the first. The tools' then does: setup takes it first, so none is
 * running, or can start, while this holds it. Undefined while neither can be had, as when setup is
 * keeping a sign-in.
 */
export async function takeEndingLock(
  dataDir: string,
  name: string,
  options: {
    readonly now?: () => number;
    readonly sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<GrantLocks | undefined> {
  const locks = await takeGrantLocks(dataDir, [name], options);
  if (locks !== undefined) return locks;
  const now = options.now ?? Date.now;
  const lock = takeLock(dataDir, now(), TOOLS_LOCK);
  return lock === undefined ? undefined : locksOf([lock], now);
}

/**
 * An off that ended and deleted what it could, and then couldn't write that down. It has the cause's
 * message, and says whether the server confirmed that the sign-in ended, so the person is told.
 */
export class OffNotNotedError extends Error {
  readonly confirmed: boolean;
  constructor(cause: unknown, confirmed: boolean) {
    super(cause instanceof Error ? cause.message : "The off couldn't be noted.", { cause });
    this.name = "OffNotNotedError";
    this.confirmed = confirmed;
  }
}

/** Whether `error` is of an off whose sign-in may still be live at the server. */
export const maybeLive = (error: unknown): boolean =>
  error instanceof OffNotNotedError && !error.confirmed;

/** Writes and removes a file: throws where nothing can be written, as on a full disk. */
export function probe(folder: string): void {
  const path = join(folder, `.${randomBytes(8).toString("hex")}.probe`);
  try {
    writeFileSync(path, "x", { flag: "wx", mode: 0o600 });
  } finally {
    rmSync(path, { force: true });
  }
}

/**
 * Why an off left what is kept: the keychain is locked, or can't say whether anything is kept, or
 * other processes held the locks all along, or setup has signed in since the off began, and what is
 * kept is that sign-in's, or where setup never ran, `allow` has, and it is "another" sign-in.
 */
export type Left = "locked" | "unknown" | "busy" | "replaced" | "another";

export interface Off {
  /**
   * Whether the server confirmed that it ended every grant found, with nowhere left unread, and the
   * one the note names was among them.
   */
  readonly confirmed: boolean;
  readonly left?: Left;
}

/**
 * Revokes and deletes what `store` keeps, under the use's lock `name`, or the tools' (see
 * takeEndingLock). With neither, where setup has run, it touches nothing kept: that could be a grant
 * setup has kept just now. `mark` is setup's mark as the off began: under another one, what is kept isn't what the person
 * turned off. Setup can't mark a sign-in while a lock is held here, so the mark is looked at once,
 * and the lock again after each wait. `also` are grants to revoke that were never kept. `last` runs
 * once what is kept is the off's to end.
 */
export async function endKept(
  dataDir: string,
  store: GrantStore,
  name: string,
  mark: string | undefined,
  options: {
    readonly fetch?: Fetch;
    readonly now?: () => number;
    readonly sleep?: (ms: number) => Promise<void>;
    readonly also?: readonly Grant[];
    readonly last?: () => void;
    /** The note as the off began, where it waited before this. */
    readonly began?: { readonly noted: string | undefined };
  } = {},
): Promise<Off> {
  const now = options.now ?? Date.now;
  const noted = options.began === undefined ? store.notedFor() : options.began.noted;
  // An off is never worse than the released one, which needs nothing written here to end a sign-in:
  // what can't be written is said once the sign-in is ended and deleted.
  let failed: { error: unknown } | undefined;
  const after = (run: () => void): void => {
    try {
      run();
    } catch (error) {
      failed ??= { error };
    }
  };
  let locks: GrantLocks | undefined;
  try {
    locks = await takeEndingLock(dataDir, name, options);
  } catch (error) {
    failed = { error };
  }
  // A folder that can't be written gives no lock either, and then nobody else holds one that
  // counts: it is done with none, as the released off does it.
  let unlocked = false;
  if (locks === undefined) {
    after(() => probe(dataDir));
    unlocked = failed !== undefined;
  }
  // Where setup never ran, a lock held or lost doesn't stop an off, as it doesn't the released one:
  // only setup makes a sign-in an off has to step around. A mark that can't be read is one.
  const never = mark === undefined;
  const check = (): void => {
    if (!never) locks?.check();
  };
  // With no mark to show a second sign-in, the note does: it names another client by now. An empty
  // one is the released version's, which names none.
  const another = (): string | undefined => {
    if (!never) return undefined;
    const current = store.notedFor();
    return current === "" || current === noted ? undefined : current;
  };
  // What became of what is kept, when it isn't this off's to end. Asked right before each step.
  const notMine = (): "replaced" | "another" | undefined =>
    replaced() ? "replaced" : another() === undefined ? undefined : "another";
  let confirmed = true;
  let found = false;
  const replaced = (): boolean => signInMark(dataDir) !== mark;
  const revokeAll = async (grants: readonly Grant[]): Promise<void> => {
    for (const grant of grants) {
      found = true;
      if (await revoke(options.fetch ?? fetch, grant)) continue;
      confirmed = false;
      noteUnended(store, grant.clientId, now());
    }
  };
  try {
    // Before the note goes: it says which of them was kept in the end.
    const asideEnded = await endAside(store, now(), { ...options, last: true });
    if (!asideEnded) confirmed = false;
    if (notMine() === undefined) {
      after(() => store.markEnded());
      after(() => store.unnote(noted));
    }
    await revokeAll(options.also ?? []);
    if (replaced()) return { confirmed, left: "replaced" };
    if (locks === undefined && !unlocked && !never) {
      after(() => options.last?.());
      if (failed !== undefined) throw new OffNotNotedError(failed.error, false);
      return { confirmed: false, left: "busy" };
    }
    // One an earlier version made here too: an off leaves nothing signed in.
    const all = await store.readAll(now(), "older too");
    check();
    // The sign-in the note names may be live at the server though it isn't kept here: a keychain
    // command can outlast its program, and land over it.
    const clients = [...(options.also ?? []), ...all.grants].map((grant) => grant.clientId);
    const lost = noted !== undefined && noted !== "" && ![...clients, ...all.past].includes(noted);
    if (all.unreadable || lost || store.unclear()) confirmed = false;
    if (replaced()) return { confirmed, left: "replaced" };
    // Another sign-in's grants are left live: what this one began with is ended all the same.
    const other = another();
    const done = new Set((options.also ?? []).map((grant) => grant.refreshToken));
    await revokeAll(
      all.grants.filter((grant) => !done.has(grant.refreshToken) && grant.clientId !== other),
    );
    const signedIn = found || noted !== undefined;
    let gone = false;
    try {
      gone = await store.removeSurely(
        now(),
        () => notMine() === undefined && (never || (locks?.held() ?? true)),
        "older too",
      );
    } catch (error) {
      failed ??= { error };
    }
    check();
    const since = notMine();
    if (since !== undefined) return { confirmed, left: since };
    after(() => options.last?.());
    if (failed !== undefined) throw new OffNotNotedError(failed.error, confirmed);
    if (gone) return { confirmed };
    return { confirmed, left: signedIn ? "locked" : "unknown" };
  } catch (error) {
    if (!(error instanceof LocksLostError)) throw error;
    return { confirmed, left: notMine() ?? "busy" };
  } finally {
    locks?.release();
  }
}

/**
 * Keeps `grant`, from a sign-in for one use, in place of what `store` holds, under that use's lock
 * `name`. `before` runs just ahead of the write. Fails as `sign-in-replaced`, and leaves what is
 * kept alone, once setup has run here: its sign-in is for every use, and the two may be two
 * people's. Whatever the failure, `grant` is revoked.
 */
export async function keepOne(
  dataDir: string,
  store: GrantStore,
  grant: Grant,
  name: string,
  options: {
    readonly fetch?: Fetch;
    readonly now?: () => number;
    readonly sleep?: (ms: number) => Promise<void>;
    readonly before?: () => void;
  } = {},
): ReturnType<GrantStore["write"]> {
  const now = options.now ?? Date.now;
  const fetchFn = options.fetch ?? fetch;
  let locks: GrantLocks | undefined;
  let tried = false;
  try {
    locks = await takeGrantLocks(dataDir, [name], options);
    if (locks === undefined) throw new CaptureError("sign-in-busy");
    const free = (): void => {
      if (signInMark(dataDir) !== undefined) throw new GrantReplacedError();
    };
    free();
    const old = await store.readAll(now());
    if (old.unreadable) throw new CaptureError("keychain-locked");
    locks.check();
    await Promise.all(old.grants.map((each) => revoke(fetchFn, each)));
    locks.check();
    free();
    options.before?.();
    locks.check();
    tried = true;
    const kept = await store.write(grant, locks.held);
    // Again: it may have stalled inside the write, and setup signed in meanwhile.
    locks.check();
    free();
    store.unmarkEnded();
    return kept;
  } catch (error) {
    await revoke(fetchFn, grant);
    // Even one the keychain said it didn't keep: the answer may have been lost, not the write.
    const takenOut = tried && (await store.removeEnded(grant));
    if (error instanceof LocksLostError || error instanceof GrantReplacedError) {
      // With nobody signed in now, the answer can't be that nothing changed.
      const nobody = takenOut || (error instanceof GrantReplacedError && error.overwrote);
      throw new CaptureError(nobody ? "sign-in-busy" : "sign-in-replaced");
    }
    throw error;
  } finally {
    locks?.release();
  }
}
