// A kept grant from another sign-in than setup's. GrantStore never gives one out, so nothing is sent
// with it. The use it is for is then off, whatever its own file says.

import { takeEndingLock } from "./grant-locks.ts";
import type { Fetch } from "./http.ts";
import { revoke } from "./oauth.ts";
import type { GrantStore } from "./token-store.ts";

/**
 * What became of such a grant: whether the server confirmed that it ended it. `spent` is one past
 * its 90 days, which had ended by itself, or a record too damaged to use.
 */
export type Ended = "confirmed" | "unconfirmed" | "spent";

/**
 * Turns the use off when what `store` keeps is such a grant, or one that is spent, and ends the
 * grant, so no command says the use is on. Undefined when there was none, or when what is kept may be
 * another's by now. `name` is the use's lock. Setup holds it from its mark until its own grants are
 * kept, so its sign-in is never taken for one of these: the lock is looked at after each wait.
 */
export async function endRefused(
  dataDir: string,
  store: GrantStore,
  name: string,
  turnOff: () => void,
  options: {
    readonly fetch?: Fetch;
    readonly now?: () => number;
    readonly sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<Ended | undefined> {
  const now = options.now ?? Date.now;
  if (!(await store.refused(now())) && !(await store.spent(now()))) return undefined;
  const locks = await takeEndingLock(dataDir, name, options);
  // Setup is keeping a sign-in, which replaces this one.
  if (locks === undefined) return undefined;
  try {
    // Off as it is deleted: with no sign-in noted here, no hook would start the sender, which would
    // have turned it off.
    if (await store.spent(now())) {
      if (!locks.held()) return undefined;
      turnOff();
      await store.removeSpent(now(), locks.held);
      return locks.held() ? "spent" : undefined;
    }
    if (!(await store.refused(now()))) return undefined;
    const { grants } = await store.readAll(now());
    if (!locks.held()) return undefined;
    turnOff();
    let ended: Ended = "confirmed";
    for (const grant of grants) {
      if (!(await revoke(options.fetch ?? fetch, grant))) ended = "unconfirmed";
    }
    return (await store.remove(locks.held)) ? ended : undefined;
  } finally {
    locks.release();
  }
}

const UNCONFIRMED =
  "Metaphor couldn't confirm it ended that sign-in. Whoever made it can end it with Disconnect, in the console's Agents & MCP page.";

/** The same after a new sign-in, which it mustn't be taken for. */
const OLD_UNCONFIRMED =
  "Metaphor couldn't confirm the old sign-in ended. Whoever made it can end it in the console, under Agents & MCP.";

/** Why a use is off once endRefused turned it off, and what turns it on again. */
export function refusedText(ended: Ended, allow: string): string {
  const again = `Run ${allow} to sign in again.`;
  switch (ended) {
    case "spent":
      return `The sign-in it had can no longer be used. ${again}`;
    case "confirmed":
      return `The sign-in it had was not from this computer's last setup, so it was ended. ${again}`;
    case "unconfirmed":
      return `The sign-in it had was not from this computer's last setup. ${UNCONFIRMED} ${again}`;
  }
}

/** What a failure says of what is as it was, left out once something was turned off. */
const NOTHING_CHANGED = /, so nothing has changed(?: here)?(?=\.)| Nothing has changed\./;

export const withoutNothingChanged = (text: string): string => text.replace(NOTHING_CHANGED, "");

/**
 * What an `allow` that ran after endRefused says: its own answer, `text`, and what endRefused did.
 * One that signed in says only what the person may still have to do. `signedIn` is whether it did,
 * and `stands` where the use stands now.
 */
export function afterRefused(
  text: string,
  ended: Ended,
  part: { readonly signedIn: boolean; readonly stands: string; readonly allow: string },
): string {
  if (!part.signedIn) {
    return `${withoutNothingChanged(text)}\n${part.stands} ${refusedText(ended, part.allow)}`;
  }
  return ended === "unconfirmed" ? `${text}\n${part.stands} ${OLD_UNCONFIRMED}` : text;
}
