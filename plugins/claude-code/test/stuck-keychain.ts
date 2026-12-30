// A keychain an off can't delete from: locked, or its delete runs out of time and changes nothing.

import { type Backend, GrantStore, type Slot } from "../src/token-store.ts";
import { exampleGrant } from "./recall-fixtures.ts";

export const STUCK = ["locked", "timing out"] as const;

/** A store holding a sign-in for `origin`, whose keychain is stuck as `fault` says from then on. */
export async function stuckStore(
  dataDir: string,
  slot: Slot,
  fault: (typeof STUCK)[number],
  origin: string,
): Promise<GrantStore> {
  let record: string | undefined;
  let stuck = false;
  const system: Backend = {
    kind: "keychain",
    read: async () => {
      if (stuck && fault === "locked") return { status: "unreadable" };
      return record === undefined ? { status: "missing" } : { status: "kept", record };
    },
    write: async (next) => {
      record = next;
      return true;
    },
    remove: async () => {
      if (!stuck) record = undefined;
    },
  };
  const store = new GrantStore(dataDir, { slot, system });
  await store.write(
    exampleGrant({
      origin,
      tokenEndpoint: `${origin}/auth/oauth2/token`,
      revocationEndpoint: `${origin}/auth/oauth2/revoke`,
      grantedAt: Date.now(),
      accessExpiresAt: Date.now() + 3_600_000,
    }),
  );
  stuck = true;
  return store;
}
