// The sender's run loop: the detached process the Stop and SessionEnd hooks start
// (docs/auto-capture-design.md, section 2). It sends the spool, a batch at a time, then exits.
//
// - One at a time, under a lock file in the data directory (see takeLock). The token is
//   refreshed only while the lock is held, since two refreshes of one refresh token make the
//   server revoke the whole grant. The spend is claimed as well (claimSpend), since a sender
//   that stalls past LOCK_STALE_MS loses the lock and may wake mid-refresh.
// - No request unless capture is on, not paused, and signed in. Capture off deletes the spool,
//   with no request at all. The grant stays: only the person's off command revokes it, and it
//   can still forget turns kept before (forget.ts).
// - A network failure, a 408, a 5xx or an answer that covers none of the turns sent waits with
//   exponential backoff and full jitter, capped at MAX_BACKOFF_MS. A 429 or 503 with Retry-After
//   waits as long as it says, up to an hour. The wait is kept in `send-state.json`, so a sender
//   started before it is over exits without a request. A wait that fits in what is left of
//   MAX_RUN_MS is slept in this run. No run makes more than MAX_REQUESTS_PER_RUN requests.
// - 400 `invalid-request` to turns that say their conversation or pasted parts may only mean a
//   server from before those fields, such as one rolled back. The rest of the run goes without
//   them, the refused batch first, so nothing is lost. The next run says them again.
// - 401 refreshes the token once and sends again. A second 401 stops the run and keeps the turns
//   and the sign-in, even for tokens just issued: it refuses the access token, and says nothing of
//   the grant. If the grant is gone, the next refresh says so.
// - 403 `capture-off` turns capture off: the controls say off, the spool is deleted, and a
//   marker says the server turned it off (SERVER_OFF_FILE). The grant stays, so the person can
//   still forget the session's turns; the server lets a capture-off grant forget and nothing else.
// - A refresh the server refuses because the grant is gone (oauth.ts, saysGone) turns capture off
//   and deletes the grant, and nothing else a server answers does. No token, no capture: turns spooled while signed out would go to whoever signs in next.
// - A grant that is kept but can't be read just now (a locked keychain) backs off and changes
//   nothing: only a place that surely holds no grant means signed out.
//
// It logs only event names and numbers. The Log type takes nothing else, so a token, a key or
// a turn's text can't reach it.

import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  linkSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { turnOff } from "./capture.ts";
import type { Fetch } from "./http.ts";
import { pruneLedgers } from "./ledger.ts";
import { originOf, PRODUCTION_ORIGIN, refresh, revoke } from "./oauth.ts";
import { type Exclusions, isOff, readControls, turnedOff } from "./policy.ts";
import { running } from "./running.ts";
import { flush, heldKeys, httpSender, MAX_RETRY_AFTER_MS, type SendAnswer } from "./send.ts";
import { signInMark, signInOf } from "./signed-in-since.ts";
import {
  deleteSpool,
  dropOthers,
  enforceCaps,
  spooled,
  waitingHere,
  writeAtomic,
} from "./spool.ts";
import {
  type Grant,
  GrantReplacedError,
  type GrantStore,
  GrantUnreadableError,
  keepRenewal,
  mayKeepLater,
} from "./token-store.ts";

export const LOCK_FILE = "send.lock";
export const STATE_FILE = "send-state.json";
/** Present once the server answered capture-off: the person's setting or the owner's off. */
export const SERVER_OFF_FILE = "server-off";

/** The longest one sender runs. Turns left over go with the next. */
export const MAX_RUN_MS = 2 * 60 * 1000;
/** A lock not touched for this long was left by a sender that died. */
export const LOCK_STALE_MS = MAX_RUN_MS + 60 * 1000;
/** The most requests to /capture in one run. A full spool takes 50 batches. */
export const MAX_REQUESTS_PER_RUN = 60;
/** The shortest wait before a retry, and the longest backoff. */
export const BASE_BACKOFF_MS = 2_000;
export const MAX_BACKOFF_MS = 15 * 60 * 1000;
/** Refresh an access token this long before it ends. */
const EXPIRY_MARGIN_MS = 60 * 1000;

/** Event names and counts. Nothing else can be logged. */
export type Log = (event: string, counts?: Readonly<Record<string, number>>) => void;

export type RunOutcome =
  | "locked"
  | "off"
  | "paused"
  | "waiting"
  | "signed-out"
  | "sent"
  | "capture-off"
  | "unauthorized"
  | "stopped"
  | "capped"
  | "out-of-time"
  | "unreadable";

export interface RunOptions {
  readonly dataDir: string;
  readonly store: GrantStore;
  readonly fetch?: Fetch;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly random?: () => number;
  readonly log?: Log;
  /** The MCP host this plugin is set up for. Turns go there and nowhere else. */
  readonly origin?: string;
  /** The person's home folder, which their lists are read against. */
  readonly home?: string;
  /** The longest the run may last, MAX_RUN_MS unless given. */
  readonly limitMs?: number;
  /** Set to try at once, whatever wait an earlier run left. */
  readonly passWait?: boolean;
}

/**
 * The wait before retry number `failures` (1 for the first): exponential from BASE_BACKOFF_MS,
 * capped at MAX_BACKOFF_MS, with full jitter so many machines don't retry in step.
 */
export function backoffMs(failures: number, random: () => number = Math.random): number {
  const exponent = Math.min(Math.max(failures - 1, 0), 30);
  const ceiling = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** exponent);
  // Never under the base, so bad luck in the jitter can't make a run hammer the server.
  return Math.max(BASE_BACKOFF_MS, Math.floor(random() * ceiling));
}

/** The wait after a failed send: Retry-After when the server gave one, else the backoff. */
export function retryWait(
  failures: number,
  retryAfterMs: number | undefined,
  random: () => number = Math.random,
): number {
  if (retryAfterMs === undefined) return backoffMs(failures, random);
  return Math.max(retryAfterMs, BASE_BACKOFF_MS);
}

interface SendState {
  readonly failures: number;
  /** No request before this, in milliseconds since the epoch. */
  readonly notBefore: number;
}

const FRESH: SendState = { failures: 0, notBefore: 0 };

export function readState(dataDir: string): SendState {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(join(dataDir, STATE_FILE), "utf8"));
  } catch {
    return FRESH;
  }
  if (typeof raw !== "object" || raw === null) return FRESH;
  const failures: unknown = Reflect.get(raw, "failures");
  const notBefore: unknown = Reflect.get(raw, "notBefore");
  if (typeof failures !== "number" || !Number.isSafeInteger(failures) || failures < 0) {
    return FRESH;
  }
  if (typeof notBefore !== "number" || !Number.isFinite(notBefore)) return FRESH;
  return { failures, notBefore };
}

function writeState(dataDir: string, state: SendState): void {
  writeAtomic(join(dataDir, STATE_FILE), JSON.stringify(state));
}

// --- The lock ---------------------------------------------------------------------------------

/** A held sender lock. */
export interface Lock {
  /** Whether the lock file is still this sender's. Checked before every request. */
  held(): boolean;
  /** Marks the lock as in use at `now`, so no one takes it over as stale. */
  touch(now: number): void;
  release(): void;
}

/** A lock file as read through one open file: its text, inode and last touch. */
interface LockFile {
  text: string;
  ino: number;
  touched: number;
}

/** Reads the lock file at `path`, or undefined when there is none (or it is a link). */
function readLock(path: string): LockFile | undefined {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    return undefined;
  }
  try {
    const stats = fstatSync(fd);
    const text = stats.isFile() ? readFileSync(fd, "utf8") : "";
    return { text, ino: stats.ino, touched: stats.mtimeMs };
  } finally {
    closeSync(fd);
  }
}

/**
 * Makes a file at `path` holding `text`, or returns false when one is there already. The text
 * is written to a file of this sender's own first and then linked into place, so no one ever
 * reads the lock half written.
 */
function makeWith(path: string, text: string, id: string): boolean {
  const own = `${path}.${id}`;
  try {
    writeFileSync(own, text, { mode: 0o600, flag: "wx" });
    linkSync(own, path);
    return true;
  } catch {
    return false;
  } finally {
    rmSync(own, { force: true });
  }
}

/** Whether the process that wrote `file` has exited. Text it did not write never says so. */
function died(file: LockFile): boolean {
  let pid: unknown;
  try {
    const raw: unknown = JSON.parse(file.text);
    pid = typeof raw === "object" && raw !== null ? Reflect.get(raw, "pid") : undefined;
  } catch {
    return false;
  }
  // Text that names no process says nothing.
  return typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0 && !running(pid);
}

/**
 * Whether `lock` was left by a dead sender: untouched for too long, or its process gone. Age
 * alone is enough, since an exited sender's pid may be running another process by now.
 */
function stale(lock: LockFile, now: number): boolean {
  return now - lock.touched > LOCK_STALE_MS || died(lock);
}

/**
 * A takeover guard older than this was left by a sender that died while holding it, which
 * takes a crash in the few microseconds the guard is held. One whose process is gone goes at
 * once.
 */
const GUARD_STALE_MS = 10_000;

/**
 * Removes the stale lock `seen` from `path`, one sender at a time: under a guard file made
 * like the lock, it moves the lock aside only if it is still the same file, and puts back a
 * lock that changed in the meantime. Returns false when another sender is taking it over.
 */
function removeStale(path: string, seen: LockFile, id: string, record: string): boolean {
  const guard = `${path}.takeover`;
  const left = readLock(guard);
  if (left !== undefined && (Date.now() - left.touched > GUARD_STALE_MS || died(left))) {
    drop(guard);
  }
  if (!makeWith(guard, record, `${id}.guard`)) return false;
  const aside = `${path}.${id}.aside`;
  try {
    const current = readLock(path);
    if (current === undefined) return true;
    if (current.ino !== seen.ino || current.text !== seen.text) return false;
    renameSync(path, aside);
    // Its owner releases it only under the guard, so this is `seen`, unless an older release's
    // owner woke and released it, and a lock was made since.
    if (readLock(aside)?.ino === seen.ino) return true;
    try {
      // A hard link puts it back only if no lock has been made since, never over one.
      linkSync(aside, path);
    } catch {
      // A new lock was made in the gap; the owner of the moved one sees it lost.
    }
    return false;
  } catch {
    return false;
  } finally {
    drop(aside);
    removeOwn(guard, record);
  }
}

// --- Claims ----------------------------------------------------------------------------------
//
// A claim says one sender is doing something no other may do at the same time: taking over one
// stale lock, or spending one refresh token. Claims to one thing are numbered files, `<base>.<n>`,
// each made with exclusive create, and a new one takes the number past every one seen. So no
// claimant ever removes another's claim: of two that read the same claims, one makes the number
// and the other finds it made. A claim judged dead is passed over, and only its own maker
// removes a claim, once it has checked the file still holds its own record. Claims a day old are
// pruned; a number pruned may be made again, and the check keeps a maker that slept through the
// day from removing the claim made since under its number.

/** A claim's file name: its base, a dot and its number. Temporary files end in an id instead. */
const CLAIM_NAME = /^(.+)\.(\d{1,9})$/;

/** Claims made longer ago than this are pruned: far past every rule that keeps one live. */
const CLAIM_KEPT_MS = 24 * 60 * 60 * 1000;

/** The names in `dir`, or none when it can't be read. */
function namesIn(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** How far behind the clock a claim's stamp may land, as when its maker stalls in between. */
const STAMP_SLACK_MS = 10_000;

/** The highest number a claim takes, so its name still matches CLAIM_NAME. */
const LAST_CLAIM = 999_999_999;

/** The claims to `base` among `names`, each by the name it has, which is the one read. */
function claimsTo(names: readonly string[], base: string): { name: string; number: number }[] {
  const found: { name: string; number: number }[] = [];
  for (const name of names) {
    const match = CLAIM_NAME.exec(name);
    if (match?.[1] === base) found.push({ name, number: Number(match[2]) });
  }
  return found;
}

/** Removes `path` if it can: a file another left is no reason to stop. */
function drop(path: string): void {
  try {
    rmSync(path, { force: true });
  } catch {
    // A directory, or a file it may not remove: passed over, and judged as any other.
  }
}

/**
 * Removes claims under `prefix` touched over CLAIM_KEPT_MS from `now`, either way. Every rule
 * that keeps a claim live ends far sooner, so only dead claims go. A claim spent tokens leave
 * behind goes too, so the claims never pile up.
 */
function pruneClaims(dir: string, prefix: string, now: number): void {
  for (const name of namesIn(dir)) {
    if (!name.startsWith(prefix) || !CLAIM_NAME.test(name)) continue;
    const path = join(dir, name);
    const file = readLock(path);
    if (file === undefined || Math.abs(now - file.touched) <= CLAIM_KEPT_MS) continue;
    if (outOfDate(file, now)) drop(path);
  }
}

/** Removes the claim at `path` while it still holds `record`, the one its maker wrote. */
function removeOwn(path: string, record: string): void {
  if (readLock(path)?.text === record) rmSync(path, { force: true });
}

/**
 * Makes a claim to `base` in `dir`, holding `record` and touched at `now`, unless a live claim
 * to it is there; `dead` says which claims are not live. A claimant that finds another live
 * claim once its own is made withdraws: that happens only when one claimant judged another's
 * claim dead while its maker still ran, and then neither goes on. Returns the claim's path.
 */
function claim(
  dir: string,
  base: string,
  record: string,
  id: string,
  stamp: () => number,
  dead: (file: LockFile, name: string) => boolean,
): string | undefined {
  const liveBeside = (mine: string): boolean => {
    for (const { name } of claimsTo(namesIn(dir), base)) {
      if (name === mine) continue;
      const file = readLock(join(dir, name));
      if (file !== undefined && !dead(file, name)) return true;
    }
    return false;
  };
  let mine = 0;
  for (const { name, number } of claimsTo(namesIn(dir), base)) {
    const file = readLock(join(dir, name));
    if (file !== undefined && !dead(file, name)) return undefined;
    mine = Math.max(mine, number + 1);
  }
  // Past the last number a claim would go unseen: wait for pruning to clear the way.
  if (mine > LAST_CLAIM) return undefined;
  const name = `${base}.${mine}`;
  const path = join(dir, name);
  if (!makeWith(path, record, id)) return undefined;
  try {
    const at = stamp();
    utimesSync(path, new Date(at), new Date(at));
    // A stall between reading the clock and stamping leaves the claim born old: withdraw.
    if (stamp() - at <= STAMP_SLACK_MS && !liveBeside(name)) return path;
  } catch {
    // Not known to be the one claim: withdraw.
  }
  removeOwn(path, record);
  return undefined;
}

/** A spend claim gives way after this long, live pid or not: the pid may be another process's. */
export const SPEND_STALE_MS = 60 * 60 * 1000;

/**
 * The same for a claim whose maker runs and holds the new grant until the keychain takes it. It may
 * have slept with the Mac over a weekend, and the token spent again would end that grant.
 */
const HOLDER_STALE_MS = 3 * 24 * 60 * 60 * 1000;

/** Whether `file` was left by a maker that still holds the grant it renewed (SpendClaim.hold). */
function holds(file: LockFile): boolean {
  try {
    const raw: unknown = JSON.parse(file.text);
    return typeof raw === "object" && raw !== null && Reflect.get(raw, "holds") === true;
  } catch {
    return false;
  }
}

/** Whether a spend claim is too old to count. Either way: one stamped far ahead had a wrong clock. */
const outOfDate = (file: LockFile, now: number): boolean =>
  Math.abs(now - file.touched) > (holds(file) && !died(file) ? HOLDER_STALE_MS : SPEND_STALE_MS);

/** A claim to spend one refresh token. */
export interface SpendClaim {
  /** Says the token is spent and this process holds the new grant, yet to be kept. */
  hold(): void;
  /** Gives the claim up, for a spend that may not have reached the server or rotated nothing. */
  release(): void;
}

/**
 * Claims the spend of refresh token `token`, or returns undefined while another sender holds the
 * claim. A claim stays once the token is spent, so a sender that read the grant before the spend
 * can't spend it again after the spender exits. It gives way after SPEND_STALE_MS, or as soon as
 * its maker has died while the kept grant still holds the token (`kept` reads it again): a sender
 * that died before its spend left the token unspent, and one that spent it but lost the answer
 * left a grant the server has ended, which a second spend costs nothing more. The claim's name
 * holds a hash of the token, never the token.
 */
export async function claimSpend(
  dataDir: string,
  token: string,
  now: number,
  kept: () => Promise<boolean>,
): Promise<SpendClaim | undefined> {
  const entered = Date.now();
  const base = `refresh-${createHash("sha256").update(token).digest("hex").slice(0, 32)}`;
  pruneClaims(dataDir, "refresh-", now);
  const aged = (file: LockFile) => outOfDate(file, now);
  const orphans = new Set<string>();
  for (const { name } of claimsTo(namesIn(dataDir), base)) {
    const file = readLock(join(dataDir, name));
    if (file === undefined || aged(file)) continue;
    if (!died(file)) return undefined;
    orphans.add(name);
  }
  if (orphans.size > 0 && !(await kept())) return undefined;
  const id = randomBytes(16).toString("hex");
  let record = JSON.stringify({ id, pid: process.pid });
  const path = claim(
    dataDir,
    base,
    record,
    id,
    // Stamped when made, not when this began: a claim made after a stall is not born old.
    () => now + Date.now() - entered,
    (file, name) => aged(file) || (orphans.has(name) && died(file)),
  );
  if (path === undefined) return undefined;
  return {
    hold() {
      const mine = readLock(path);
      if (mine?.text !== record) return;
      const holding = JSON.stringify({ id, pid: process.pid, holds: true });
      writeAtomic(path, holding);
      record = holding;
      utimesSync(path, new Date(mine.touched), new Date(mine.touched));
    },
    release: () => removeOwn(path, record),
  };
}

/** A lock's name: one plain file name in the data directory, never a path. */
const LOCK_NAME = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,64}$/;

/**
 * Takes the sender lock, or returns undefined when a live sender holds it. The lock is a file
 * holding a random id, this process's pid and when it was taken. One not touched for LOCK_STALE_MS,
 * or whose process has exited, is taken over through removeStale, by the one taker that claims it:
 * the claim is to that lock file alone, named by its inode and text, which holds a random id. `name`
 * takes a lock of another name in the same way, such as one another agent's plugin refreshes its
 * recall grant under.
 *
 * The lock stays one file of that name. A sender of a release before claims sees only that
 * file, and such a sender runs for as long as a session started before an update stays open.
 */
export function takeLock(dataDir: string, now: number, name: string = LOCK_FILE): Lock | undefined {
  if (!LOCK_NAME.test(name)) throw new Error("A lock name is one plain file name.");
  const entered = Date.now();
  const path = join(dataDir, name);
  const id = randomBytes(16).toString("hex");
  const record = JSON.stringify({ id, pid: process.pid, at: now });
  const lock: Lock = {
    held: () => readLock(path)?.text === record,
    touch(at) {
      if (!lock.held()) return;
      try {
        utimesSync(path, new Date(at), new Date(at));
      } catch (error) {
        // Taken over, and released, since the check: `held` says so from here.
        if (!(error instanceof Error) || Reflect.get(error, "code") !== "ENOENT") throw error;
      }
    },
    release() {
      // Only our own, a lock taken over as stale being another sender's now, and only under the
      // takeover guard: a taker in it has checked the lock is the one it judged stale, and moves
      // it aside next. While one holds the guard, the lock is left for it to remove.
      if (!lock.held()) return;
      const guard = `${path}.takeover`;
      const left = readLock(guard);
      if (left !== undefined && died(left)) drop(guard);
      if (!makeWith(guard, record, `${id}.guard`)) return;
      try {
        if (lock.held()) rmSync(path, { force: true });
      } finally {
        removeOwn(guard, record);
      }
    },
  };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (makeWith(path, record, id)) {
      lock.touch(now);
      return lock.held() ? lock : undefined;
    }
    const seen = readLock(path);
    if (seen === undefined) continue;
    if (!stale(seen, now)) return undefined;
    const prefix = `${name}.takeover-`;
    pruneClaims(dataDir, prefix, now);
    const key = createHash("sha256").update(`${seen.ino}\n${seen.text}`).digest("hex");
    const claimed = claim(
      dataDir,
      `${prefix}${key.slice(0, 32)}`,
      record,
      id,
      // Stamped when made, not when this began: a claim made after a stall is not born old.
      () => now + Date.now() - entered,
      (file) => stale(file, now),
    );
    if (claimed === undefined) return undefined;
    try {
      if (!removeStale(path, seen, id, record)) return undefined;
    } finally {
      removeOwn(claimed, record);
    }
  }
  return undefined;
}

/** When the lock `name` was taken, undefined where it is left over (stale), or doesn't say. */
export function lockTakenAt(dataDir: string, name: string): number | undefined {
  const lock = readLock(join(dataDir, name));
  if (lock === undefined || stale(lock, Date.now())) return undefined;
  try {
    const raw: unknown = JSON.parse(lock.text);
    const at: unknown =
      typeof raw === "object" && raw !== null ? Reflect.get(raw, "at") : undefined;
    return typeof at === "number" ? at : undefined;
  } catch {
    return undefined;
  }
}

// --- The run ----------------------------------------------------------------------------------

function paused(exclusions: Exclusions, now: number): boolean {
  return exclusions.pausedUntil !== undefined && exclusions.pausedUntil > now;
}

/**
 * Signed out: the controls say off, and the spool, backoff and grant are deleted. A grant nothing
 * here may use is ended first, or it would stay live with no one holding it: another sign-in than
 * this folder's, or one a setup kept just before it was killed. False, with nothing more changed,
 * once `lock` is lost: what is kept may then be a newer sign-in.
 */
async function captureOff(
  dataDir: string,
  store: GrantStore,
  lock: Lock,
  now: () => number,
  fetchFn: Fetch,
): Promise<boolean> {
  const usable = await readGrant(store, now());
  // One the server refused, or for another host, is only deleted.
  const strays =
    usable === "unreadable"
      ? []
      : (await store.readAll(now())).grants.filter(
          ({ refreshToken }) => refreshToken !== usable?.refreshToken,
        );
  if (!lock.held()) return false;
  for (const stray of strays) await revoke(fetchFn, stray);
  if (!lock.held()) return false;
  turnOff(dataDir);
  rmSync(join(dataDir, STATE_FILE), { force: true });
  // Before the grant goes: a process that dies between the two leaves the person told. A sign-in made
  // since takes the mark away.
  store.markLost();
  return store.remove(lock.held);
}

/** The server said off: the controls say off and the spool and backoff go. The grant stays. */
function serverOff(dataDir: string): void {
  turnOff(dataDir);
  rmSync(join(dataDir, STATE_FILE), { force: true });
  writeAtomic(join(dataDir, SERVER_OFF_FILE), "");
}

/** Marks `spend` as held. The renewed grant is kept even where the mark can't be written. */
export function holdSpend(spend: SpendClaim): void {
  try {
    spend.hold();
  } catch {
    // Unmarked, the claim still holds for SPEND_STALE_MS.
  }
}

/** The kept grant, or `unreadable` when where it is kept can't be read just now. */
export async function readGrant(
  store: GrantStore,
  now: number,
  past?: "past too",
): Promise<Grant | undefined | "unreadable"> {
  try {
    return await store.read(now, past);
  } catch (error) {
    if (error instanceof GrantUnreadableError) return "unreadable";
    throw error;
  }
}

/** The note and the off as they stood before a renewal, for GrantStore.write. */
export interface NoteBefore {
  readonly noted: string | undefined;
  readonly ended: boolean;
}

/**
 * Swaps the grant's refresh token for new tokens, under the lock. The kept grant is read again
 * first, so a newer one (a sign-in since this run began) is used rather than refreshed over.
 * The spend is claimed (claimSpend), so a sender that lost the lock while it stalled can't spend
 * the same token; while another holds the claim this answers "retry". The server rotates refresh
 * tokens, so the new grant is kept the moment it comes back, before it is used and whether or
 * not this run goes on.
 *
 * `held` says whether the caller still holds its lock. It is asked just before the token is spent:
 * with the lock lost, setup may have read already what it is to end, and would leave the new grant
 * live. A caller that takes `onRenewed` ends the new grant itself, so it isn't asked then.
 *
 * What is kept is read once more before the new grant takes its place: this may have stalled past its
 * lock while the request was out, and someone else signed in. The new grant is kept over the one it was
 * renewed from. Over none, or one that can't be read, it is kept only while the lock is held.
 * Otherwise it is ended, and this answers "retry".
 */
export async function renew(
  fetchFn: Fetch,
  store: GrantStore,
  grant: Grant,
  now: number,
  origin: string,
  dataDir: string,
  {
    held,
    onRenewed,
  }: {
    readonly held: () => boolean;
    readonly onRenewed?: ((grant: Grant) => void) | undefined;
  },
): Promise<{ grant: Grant; fresh: boolean; unkept?: NoteBefore } | "signed-out" | "retry"> {
  // Read before what is kept, so a sign-in made at any time after shows as another client.
  const noted = store.notedFor();
  const ended = store.ended();
  // One past its days by this clock too: the server says whether it is over.
  const kept = await readGrant(store, now, "past too");
  if (kept === "unreadable") return "retry";
  if (kept === undefined || kept.origin !== origin) return "signed-out";
  // Setup signed in since, maybe as another person: what this run holds was typed under the last one.
  if (kept.clientId !== grant.clientId && signInMark(dataDir) !== undefined) return "retry";
  if (kept.refreshToken !== grant.refreshToken && kept.accessExpiresAt > now + EXPIRY_MARGIN_MS) {
    return { grant: kept, fresh: false };
  }
  const spend = await claimSpend(dataDir, kept.refreshToken, now, async () => {
    const again = await readGrant(store, now, "past too");
    return again !== "unreadable" && again?.refreshToken === kept.refreshToken;
  });
  if (spend === undefined) return "retry";
  if (onRenewed === undefined && !held()) {
    spend.release();
    return "retry";
  }
  const result = await refresh(fetchFn, kept, now);
  // A refresh that may not have reached the server, or that kept the token, spent nothing.
  if (
    result.kind === "retry" ||
    (result.kind === "refreshed" && result.grant.refreshToken === kept.refreshToken)
  ) {
    spend.release();
  }
  switch (result.kind) {
    case "refreshed": {
      // Told before it is kept: the old refresh token is spent, and a write that fails leaves
      // this grant the only one the server still honours.
      onRenewed?.(result.grant);
      holdSpend(spend);
      const current = await readGrant(store, now, "past too");
      // Unreadable just now: the write goes by the note, as it does with the lock lost.
      const mayKeep =
        current === "unreadable" ||
        (current === undefined
          ? held()
          : // The same new token, from a renewal of the same one, is this sign-in's own.
            [kept.refreshToken, result.grant.refreshToken].includes(current.refreshToken));
      if (!mayKeep) {
        await revoke(fetchFn, result.grant);
        return "retry";
      }
      try {
        await store.write(result.grant, held, { noted, ended });
      } catch (error) {
        if (error instanceof GrantReplacedError) {
          await revoke(fetchFn, result.grant);
          return "retry";
        }
        // Locked since the read: the old refresh token is spent, so this run uses the new one, and
        // tries to keep it again before it ends (runSender).
        if (!mayKeepLater(error)) throw error;
        return { grant: result.grant, fresh: true, unkept: { noted, ended } };
      }
      return { grant: result.grant, fresh: true };
    }
    case "signed-out":
      return "signed-out";
    case "retry":
      return "retry";
  }
}

/**
 * As `renew`, for a run that began with capture on and holds `lock`. An off gives up waiting for the
 * lock, so it may have ended what was kept while the new grant was on its way. The new grant is then
 * ended too, and this answers "off". Only an off ends it: a controls file that can't be read stops the
 * run, and leaves the person signed in.
 */
export async function renewWhileOn(
  fetchFn: Fetch,
  store: GrantStore,
  grant: Grant,
  now: number,
  origin: string,
  dataDir: string,
  lock: Lock,
): Promise<Awaited<ReturnType<typeof renew>> | "off"> {
  const renewed = await renew(fetchFn, store, grant, now, origin, dataDir, { held: lock.held });
  if (typeof renewed === "string" || !renewed.fresh || !turnedOff(dataDir)) return renewed;
  await revoke(fetchFn, renewed.grant);
  if (!(await store.remove(lock.held))) await store.removeEnded(renewed.grant);
  return "off";
}

/** Sends what is spooled, as one run. A server's answer never makes it throw. */
export async function runSender(options: RunOptions): Promise<RunOutcome> {
  const { dataDir, store } = options;
  const now = options.now ?? Date.now;
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const random = options.random ?? Math.random;
  const log: Log = options.log ?? (() => {});
  const fetchFn = options.fetch ?? fetch;
  const origin = originOf(options.origin ?? PRODUCTION_ORIGIN).origin;

  pruneLedgers(dataDir, now());
  const first = readControls(dataDir);
  if (!first.on) {
    // Off removes what is spooled, with no request. The off command revokes the grant.
    if (isOff(dataDir, first)) deleteSpool(dataDir);
    return "off";
  }

  const lock = takeLock(dataDir, now());
  if (lock === undefined) return "locked";
  const started = now();
  const limitMs = options.limitMs ?? MAX_RUN_MS;
  /** A grant this run renewed that the keychain hasn't taken yet. */
  let unkept: { grant: Grant; before: NoteBefore } | undefined;
  try {
    // One past its days by this clock too: its access token is over by then, so it is renewed first,
    // and the server says whether the sign-in is.
    const kept = await readGrant(store, now(), "past too");
    if (kept === "unreadable") {
      // A locked keychain, say: maybe signed in, so the grant and the controls stay as they are.
      const failures = readState(dataDir).failures + 1;
      writeState(dataDir, { failures, notBefore: now() + backoffMs(failures, random) });
      log("sender.grant_unreadable", { failures });
      return "unreadable";
    }
    // Read after the grant. Setup writes both under this lock, but this run may have stalled past
    // the lock between the two reads, so the grant must be of the client the mark names.
    const signedIn = signInOf(dataDir);
    if (signedIn === "unreadable") return "unreadable";
    const mark = signedIn === "none" ? undefined : signedIn.id;
    let grant = kept;
    if (grant !== undefined && signedIn !== "none" && grant.clientId !== signedIn.client) {
      return "locked";
    }
    if (grant === undefined || grant.origin !== origin) {
      // On with no grant: nothing spooled may go to whoever signs in next. A grant for another
      // host is refused the same way: the turns go only to the host this plugin is set up for.
      return (await captureOff(dataDir, store, lock, now, fetchFn)) ? "signed-out" : "locked";
    }
    // Whether `grant` came from a refresh this run and nothing was sent with it yet.
    let fresh = false;
    let refreshedFor401 = false;
    const backOff = (failures: number, event: string) => {
      writeState(dataDir, { failures, notBefore: now() + backoffMs(failures, random) });
      log(event, { failures });
    };
    // The token kept is spent while the renewed grant isn't kept, so a renewal would go by the old
    // one. Tried once more before each renewal; what still isn't kept waits for the run's end.
    const settled = async (): Promise<boolean> => {
      if (unkept === undefined) return true;
      const late = await keepLate(options, lock, unkept.grant, unkept.before, []);
      if (late === "unkept") return false;
      unkept = undefined;
      return true;
    };
    if (options.passWait === true && readState(dataDir).notBefore > 0) writeState(dataDir, FRESH);
    let sent = 0;
    let requests = 0;
    // Never set back in a run, so a batch is sent again without its context at most once.
    let withContext = true;

    for (;;) {
      const ran = now() - started;
      // Under none: the clock was set back, so nothing says how long this ran.
      if (ran < 0 || ran > limitMs) return "out-of-time";
      if (!lock.held()) return "locked";
      lock.touch(now());
      // Capture can be turned off or paused while a run goes on.
      const controls = readControls(dataDir);
      if (!controls.on) {
        if (isOff(dataDir, controls)) deleteSpool(dataDir);
        return "off";
      }
      if (paused(controls.exclusions, now())) return "paused";
      const state = readState(dataDir);
      const wait = state.notBefore - now();
      // No wait is set longer than half that. One that is longer still was set under a clock since
      // put back, by more than the small steps a clock takes.
      if (wait > 0 && wait <= 2 * MAX_RETRY_AFTER_MS) {
        if (now() - started + wait > limitMs) return "waiting";
        await sleep(wait);
        continue;
      }
      // A held turn ages out here too, not only when a new one is spooled.
      enforceCaps(dataDir, now());
      dropOthers(dataDir, () => signInMark(dataDir));
      if (spooled(dataDir).length === 0) return "sent";
      if (requests >= MAX_REQUESTS_PER_RUN) {
        log("sender.capped", { sent, requests });
        return "capped";
      }

      // One just renewed is sent with even if it is short-lived: renewing again at once would loop.
      if (!fresh && grant.accessExpiresAt - EXPIRY_MARGIN_MS <= now()) {
        if (!(await settled())) {
          backOff(state.failures + 1, "sender.grant_unkept");
          return "unreadable";
        }
        const renewed = await renewWhileOn(fetchFn, store, grant, now(), origin, dataDir, lock);
        if (renewed === "off") {
          // Lost to a setup since: what waits is that sign-in's.
          if (!lock.held()) return "locked";
          deleteSpool(dataDir);
          return "off";
        }
        if (renewed === "signed-out") {
          if (!(await captureOff(dataDir, store, lock, now, fetchFn))) return "locked";
          log("sender.signed_out", { sent });
          return "signed-out";
        }
        if (renewed === "retry") {
          if (!lock.held()) return "locked";
          backOff(state.failures + 1, "sender.refresh_retry");
          continue;
        }
        grant = renewed.grant;
        unkept = renewed.unkept && { grant, before: renewed.unkept };
        fresh = renewed.fresh;
        // The lock and the controls may have changed while the request was out.
        continue;
      }

      const http = httpSender({
        origin,
        accessToken: grant.accessToken,
        fetch: fetchFn,
        now,
      });
      // Read here, after the sign-in was renewed, so what the person excluded while the run
      // waited still holds its turns.
      const { exclusions } = readControls(dataDir);
      let last: SendAnswer | undefined;
      const outcome = await flush(
        dataDir,
        {
          async send(body) {
            requests += 1;
            last = await http.send(body);
            return last;
          },
        },
        (turns) => {
          const held = new Set(heldKeys(turns, exclusions, options.home ?? homedir(), now()));
          // One spooled since dropOthers looked.
          for (const turn of turns) if (turn.under !== mark) held.add(turn.key);
          return held;
        },
        withContext ? grant.clientId : undefined,
      );
      switch (outcome) {
        case "empty":
          return "sent";
        case "context-refused":
          withContext = false;
          // The server read the body, so it took the token: a 401 after this is a new one.
          refreshedFor401 = false;
          fresh = false;
          continue;
        case "answered":
        case "refused":
          sent += 1;
          if (state.failures > 0 || state.notBefore > 0) writeState(dataDir, FRESH);
          refreshedFor401 = false;
          fresh = false;
          continue;
        case "capture-off":
          // Said of this run's sign-in: one made since keeps its own controls and turns.
          if (!lock.held()) return "locked";
          serverOff(dataDir);
          log("sender.capture_off", { sent });
          return "capture-off";
        case "unauthorized": {
          // Lost to a setup since: its sign-in is not the one refused.
          if (!lock.held()) return "locked";
          if (fresh || refreshedFor401) {
            backOff(state.failures + 1, "sender.unauthorized");
            return "unauthorized";
          }
          refreshedFor401 = true;
          if (!(await settled())) {
            backOff(state.failures + 1, "sender.grant_unkept");
            return "unreadable";
          }
          const renewed = await renewWhileOn(fetchFn, store, grant, now(), origin, dataDir, lock);
          if (renewed === "off") {
            if (!lock.held()) return "locked";
            deleteSpool(dataDir);
            return "off";
          }
          if (renewed === "signed-out") {
            if (!(await captureOff(dataDir, store, lock, now, fetchFn))) return "locked";
            log("sender.signed_out", { sent });
            return "signed-out";
          }
          if (renewed === "retry") {
            if (!lock.held()) return "locked";
            backOff(state.failures + 1, "sender.unauthorized");
            return "unauthorized";
          }
          grant = renewed.grant;
          unkept = renewed.unkept && { grant, before: renewed.unkept };
          fresh = renewed.fresh;
          continue;
        }
        case "stop":
          // A 403 that isn't capture-off, say: every hook would ask again at once otherwise.
          backOff(state.failures + 1, "sender.stopped");
          return "stopped";
        case "retry": {
          // Not the first request with these tokens any more. refreshedFor401 stays: nothing says
          // the server took them, and the run stops at the next 401 with every turn kept.
          fresh = false;
          const failures = state.failures + 1;
          const answer: SendAnswer | undefined = last;
          const retryAfterMs = answer?.kind === "retry" ? answer.retryAfterMs : undefined;
          const wait = retryWait(failures, retryAfterMs, random);
          writeState(dataDir, { failures, notBefore: now() + wait });
          log("sender.retry", { failures, waitMs: wait });
          continue;
        }
      }
    }
  } finally {
    try {
      if (unkept !== undefined) {
        const late = await keepLate(options, lock, unkept.grant, unkept.before);
        // Nobody will hold it after this.
        if (late === "unkept") await revoke(fetchFn, unkept.grant);
      }
    } finally {
      lock.release();
    }
  }
}

/**
 * How long a new sign-in goes on sending the turns of the last one. A request under way then still has
 * its own time (REQUEST_TIMEOUT_MS): cut off, a turn the server kept would be said to be deleted.
 */
export const SEND_FIRST_MS = 10_000;
const SEND_FIRST_POLL_MS = 250;

/**
 * Sends what waits under the sign-in kept now, just before another replaces it. Returns whether turns
 * were deleted unsent: the server had ended the sign-in, or turned capture off. What else couldn't go
 * still waits. An earlier wait to try again is passed over: there is no later run to send these.
 */
export async function sendBeforeReplaced(options: RunOptions): Promise<boolean> {
  const { dataDir } = options;
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  if (!waitingHere(dataDir)) return false;
  for (let waited = 0; ; waited += SEND_FIRST_POLL_MS) {
    const outcome = await runSender({ ...options, limitMs: SEND_FIRST_MS, passWait: true });
    if (outcome === "signed-out" || outcome === "capture-off") return true;
    // Another run is sending them.
    if (outcome !== "locked" || waited >= SEND_FIRST_MS) return false;
    await sleep(SEND_FIRST_POLL_MS);
  }
}

type LateOptions = Pick<RunOptions, "dataDir" | "store" | "fetch" | "sleep">;

/**
 * Keeps `grant`, which a run renewed and couldn't keep at once. Left out, the next run would spend the
 * old refresh token again, and the server would end the sign-in. One turned off or replaced since is
 * ended. "unkept" leaves it to the caller, to use for a while and then end.
 */
export async function keepLate(
  { dataDir, store, fetch: fetchFn = fetch, sleep }: LateOptions,
  lock: Lock,
  grant: Grant,
  before: NoteBefore,
  waits?: readonly number[],
): Promise<"kept" | "ended" | "unkept"> {
  // The server's off leaves the grant, which may still forget.
  if (store.ended() || (turnedOff(dataDir) && !existsSync(join(dataDir, SERVER_OFF_FILE)))) {
    await revoke(fetchFn, grant);
    return "ended";
  }
  try {
    await keepRenewal(store, grant, lock.held, before, sleep, waits);
    return "kept";
  } catch (error) {
    if (error instanceof GrantReplacedError) {
      await revoke(fetchFn, grant);
      return "ended";
    }
    if (!mayKeepLater(error)) throw error;
    return "unkept";
  }
}
