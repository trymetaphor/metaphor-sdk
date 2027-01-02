// Signing in to capture and signing out of it: what `/metaphor:capture on` and `off` call
// (slice 6 adds the commands). Neither runs on its own: only the person's command starts them.

import { rmSync } from "node:fs";
import { join } from "node:path";
import { turnOff } from "./capture.ts";
import { type DropResult, dropWaiting } from "./forget.ts";
import { endKept, keepOne, type Left, OffNotNotedError } from "./grant-locks.ts";
import { CaptureError, type Fetch } from "./http.ts";
import { deleteLedgers } from "./ledger.ts";
import { REQUESTED_SCOPE, type SignInOptions, signIn } from "./oauth.ts";
import { readControls } from "./policy.ts";
import { LOCK_FILE, SERVER_OFF_FILE, STATE_FILE } from "./sender.ts";
import { signInMark } from "./signed-in-since.ts";
import { deleteSpool, forgetDropped } from "./spool.ts";
import { type Backend, type Grant, GrantNotKeptError, GrantStore } from "./token-store.ts";

/**
 * Signs the person in through their browser and keeps the grant. Returns where it is kept;
 * `file` means the machine has no keychain, and `warn` has told the person so once.
 *
 * Refuses, before the browser opens, while the kept grant can't be read (a locked keychain):
 * the old grant couldn't be revoked, and would stay live on the server with no one holding it.
 * Otherwise the old grant is revoked, best effort, once the new one is granted. A new grant the
 * keychain won't keep is revoked too, so no grant is left live that nothing here holds.
 *
 * Refuses once setup has run on this machine, even while the browser was open: see keepOne.
 */
export async function connectCapture(
  dataDir: string,
  options: Omit<SignInOptions, "scope" | "clientName"> & {
    store?: GrantStore;
    warn?: (message: string) => void;
    sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<Backend["kind"]> {
  const store =
    options.store ?? new GrantStore(dataDir, options.warn ? { warn: options.warn } : {});
  const now = options.now ?? Date.now;
  if (signInMark(dataDir) !== undefined) throw new CaptureError("sign-in-replaced");
  if ((await store.readAll(now())).unreadable) throw new CaptureError("keychain-locked");
  // Capture's sign-in asks for capture, under capture's name, whatever a caller passed: a grant
  // kept in capture's slot must be capture's (recall keeps its own, in token-store's recall slot).
  const { scope: _scope, clientName: _clientName, ...asked }: SignInOptions = options;
  const grant = await signIn({ ...asked, scope: REQUESTED_SCOPE });
  try {
    return await keepOne(dataDir, store, grant, LOCK_FILE, options);
  } catch (error) {
    if (error instanceof GrantNotKeptError) throw new CaptureError("keychain-refused");
    throw error;
  }
}

/**
 * Turns capture off: the controls say off, the turns sent but not yet saved are taken back
 * (`dropWaiting`) while the grant still works, every grant found is revoked on the server when it
 * can be reached and deleted here whether or not, then the spool, counts, backoff, session
 * ledgers and the server's off are deleted. The grant goes before the files, so a file that can't
 * be deleted never leaves it behind. `confirmed` is as endKept gives it; `left` is why the grant
 * is still kept here, if it may be; `waiting` says what was
 * taken back, and whether some turns may still be saved.
 */
export async function disconnectCapture(
  dataDir: string,
  options: {
    store?: GrantStore;
    fetch?: Fetch;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<{ confirmed: boolean; left?: Left; waiting: DropResult }> {
  // A controls file that can't be written still leaves the grant revoked and what waits deleted;
  // the error is thrown after, so the person is told capture may still read as on.
  let notOff: { error: unknown } | undefined;
  try {
    turnOff(dataDir);
  } catch (error) {
    notOff = { error };
  }
  // After the off: a setup that marked its sign-in before this is turned off too, and one after it
  // isn't, as its own turning on comes later still.
  const mark = signInMark(dataDir);
  const store = options.store ?? new GrantStore(dataDir);
  // Beside the mark, before what waits is taken back: a sign-in noted during that is another's.
  const noted = store.notedFor();
  // Before the drop too: an off killed during it has still been asked for.
  try {
    store.markEnded();
  } catch (error) {
    notOff ??= { error };
  }
  let waiting: DropResult = { taken: 0, incomplete: true };
  // Grants a renew made during the drop: a keychain that refused one leaves it known only here.
  const renewed: Grant[] = [];
  try {
    waiting = await dropWaiting({
      dataDir,
      store,
      mark,
      onRenewed: (grant) => renewed.push(grant),
      ...(options.fetch ? { fetch: options.fetch } : {}),
      ...(options.now ? { now: options.now } : {}),
      ...(options.sleep ? { sleep: options.sleep } : {}),
    });
  } catch {
    // A ledger or the grant could not be read: the off goes on, and says so.
  }
  const clear = (): void => {
    rmSync(join(dataDir, STATE_FILE), { force: true });
    rmSync(join(dataDir, SERVER_OFF_FILE), { force: true });
    deleteLedgers(dataDir);
    // Again, signed out now: a hook may have spooled a turn while the grant was being revoked.
    deleteSpool(dataDir);
    forgetDropped(dataDir);
    // A setup that was ending as this began may have turned it on again, for a sign-in now gone.
    if (notOff === undefined && readControls(dataDir).on) turnOff(dataDir);
  };
  const { confirmed, left } = await endKept(dataDir, store, LOCK_FILE, mark, {
    also: renewed,
    began: { noted },
    last: clear,
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.now ? { now: options.now } : {}),
    ...(options.sleep ? { sleep: options.sleep } : {}),
  });
  if (notOff !== undefined) throw new OffNotNotedError(notOff.error, confirmed);
  return { confirmed, waiting, ...(left === undefined ? {} : { left }) };
}
