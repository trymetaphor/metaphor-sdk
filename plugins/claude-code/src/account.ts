// Signing in to capture and signing out of it: what `/metaphor:capture on` and `off` call
// (slice 6 adds the commands). Neither runs on its own: only the person's command starts them.

import { rmSync } from "node:fs";
import { join } from "node:path";
import { turnOff } from "./capture.ts";
import { type DropResult, dropWaiting } from "./forget.ts";
import { CaptureError, type Fetch } from "./http.ts";
import { deleteLedgers } from "./ledger.ts";
import { REQUESTED_SCOPE, revoke, type SignInOptions, signIn } from "./oauth.ts";
import { SERVER_OFF_FILE, STATE_FILE } from "./sender.ts";
import { deleteSpool } from "./spool.ts";
import {
  type Backend,
  type Grant,
  GrantNotKeptError,
  GrantStore,
  GrantUnreadableError,
} from "./token-store.ts";

/**
 * Signs the person in through their browser and keeps the grant. Returns where it is kept;
 * `file` means the machine has no keychain, and `warn` has told the person so once.
 *
 * Refuses, before the browser opens, while the kept grant can't be read (a locked keychain):
 * the old grant couldn't be revoked, and would stay live on the server with no one holding it.
 * Otherwise the old grant is revoked, best effort, once the new one is granted. A new grant the
 * keychain won't keep is revoked too, so no grant is left live that nothing here holds.
 */
export async function connectCapture(
  dataDir: string,
  options: Omit<SignInOptions, "scope" | "clientName"> & {
    store?: GrantStore;
    warn?: (message: string) => void;
  } = {},
): Promise<Backend["kind"]> {
  const store =
    options.store ?? new GrantStore(dataDir, options.warn ? { warn: options.warn } : {});
  const now = options.now ?? Date.now;
  const fetchFn = options.fetch ?? fetch;
  let old: Grant | undefined;
  try {
    old = await store.read(now());
  } catch (error) {
    if (error instanceof GrantUnreadableError) throw new CaptureError("keychain-locked");
    throw error;
  }
  // Capture's sign-in asks for capture, under capture's name, whatever a caller passed: a grant
  // kept in capture's slot must be capture's (recall keeps its own, in token-store's recall slot).
  const { scope: _scope, clientName: _clientName, ...asked }: SignInOptions = options;
  const grant = await signIn({ ...asked, scope: REQUESTED_SCOPE });
  if (old !== undefined && old.refreshToken !== grant.refreshToken) await revoke(fetchFn, old);
  try {
    return await store.write(grant);
  } catch (error) {
    await revoke(fetchFn, grant);
    if (error instanceof GrantNotKeptError) throw new CaptureError("keychain-refused");
    throw error;
  }
}

/**
 * Turns capture off: the controls say off, the turns sent but not yet saved are taken back
 * (`dropWaiting`) while the grant still works, every grant found is revoked on the server when it
 * can be reached and deleted here whether or not, then the spool, counts, backoff, session
 * ledgers and the server's off are deleted. The grant goes before the files, so a file that can't
 * be deleted never leaves it behind. `confirmed` is true only when there was a grant and the
 * server confirmed revoking every one found, with nowhere left unread; `waiting` says what was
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
): Promise<{ confirmed: boolean; waiting: DropResult }> {
  // A controls file that can't be written still leaves the grant revoked and what waits deleted;
  // the error is thrown after, so the person is told capture may still read as on.
  let notOff: { error: unknown } | undefined;
  try {
    turnOff(dataDir);
  } catch (error) {
    notOff = { error };
  }
  const store = options.store ?? new GrantStore(dataDir);
  let confirmed = false;
  let waiting: DropResult = { taken: 0, incomplete: true };
  // Grants a renew made during the drop: a keychain that refused one leaves it known only here.
  const renewed: Grant[] = [];
  try {
    try {
      waiting = await dropWaiting({
        dataDir,
        store,
        onRenewed: (grant) => renewed.push(grant),
        ...(options.fetch ? { fetch: options.fetch } : {}),
        ...(options.now ? { now: options.now } : {}),
        ...(options.sleep ? { sleep: options.sleep } : {}),
      });
    } catch {
      // A ledger or the grant could not be read: the off goes on, and says so.
    }
    try {
      const all = await store.readAll((options.now ?? Date.now)());
      confirmed = !all.unreadable && all.grants.length > 0;
      const tokens = new Set(all.grants.map((grant) => grant.refreshToken));
      const grants = [...all.grants, ...renewed.filter((grant) => !tokens.has(grant.refreshToken))];
      for (const grant of grants) {
        if (!(await revoke(options.fetch ?? fetch, grant))) confirmed = false;
      }
    } finally {
      await store.remove();
    }
  } finally {
    rmSync(join(dataDir, STATE_FILE), { force: true });
    rmSync(join(dataDir, SERVER_OFF_FILE), { force: true });
    deleteLedgers(dataDir);
    // Again, signed out now: a hook may have spooled a turn while the grant was being revoked.
    deleteSpool(dataDir);
  }
  if (notOff !== undefined) throw notOff.error;
  return { confirmed, waiting };
}
