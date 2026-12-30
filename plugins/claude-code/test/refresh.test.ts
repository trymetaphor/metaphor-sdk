// The detached refresher (src/refresh.ts): it renews recall's grant once, under recall's own lock,
// and keeps the new grant the moment it comes back, since the old refresh token is then spent. A
// new grant nobody wants any more, because recall was turned off or signed in afresh meanwhile,
// is ended on the server rather than kept or left live.

import { existsSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionId } from "../src/core.ts";
import { claimSpend, type Grant, GrantStore, takeLock } from "../src/core.ts";
import { keepOne } from "../src/grant-locks.ts";
import type { PromptId } from "../src/payload.ts";
import {
  markRefused,
  RECALL_CACHE_DIR,
  RECALL_CONFIG_FILE,
  RECALL_LOCK,
  setRecall,
} from "../src/recall.ts";
import { BRIEF_DIR, grantIdOf, LATE_DIR } from "../src/recall-cache.ts";
import { claimLate, noteTurn } from "../src/recall-late.ts";
import { refreshRecall } from "../src/refresh.ts";
import { LOCK_STALE_MS } from "../src/sender.ts";
import { RECALL_SIGNED_IN_FILE } from "../src/token-store.ts";
import { j, keptBrief, SESSION } from "./recall-fixtures.ts";

const NOW = 1_800_000_000_000;
const ORIGIN = "https://mcp.example";
const GID = grantIdOf({ origin: ORIGIN, clientId: "client-1", grantedAt: 1 });

let dataDir: string;
let store: GrantStore;
let asked: number;
let revoked: string[];
const SCOPE = "memory offline_access";
const HOUR = 60 * 60 * 1000;

beforeEach(async () => {
  dataDir = realpathSync(mkdtempSync(join(tmpdir(), "plugin-refresh-")));
  store = new GrantStore(dataDir, { system: undefined, slot: "recall" });
  await store.write(grant());
  setRecall(dataDir, true);
  asked = 0;
  revoked = [];
});

afterEach(() => {
  rmSync(dataDir, { recursive: true, force: true });
});

function grant(part: Partial<Grant> = {}): Grant {
  return {
    origin: ORIGIN,
    clientId: "client-1",
    tokenEndpoint: `${ORIGIN}/auth/oauth2/token`,
    revocationEndpoint: `${ORIGIN}/auth/oauth2/revoke`,
    refreshToken: j("mtph", "_rt_", "old"),
    accessToken: j("mtph", "_at_", "old"),
    accessExpiresAt: NOW + 60_000,
    grantedAt: NOW - 60 * 60 * 1000,
    ...part,
  };
}

/**
 * A token endpoint that answers every refresh with `scope`, or with `status`, after `meanwhile`
 * runs; its revocation endpoint keeps each token it is sent.
 */
function tokens(scope: string, status = 200, meanwhile?: () => Promise<void>): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).endsWith("/revoke")) {
      revoked.push(new URLSearchParams(String(init?.body)).get("token") ?? "");
      return new Response("", { status: 200 });
    }
    asked += 1;
    await meanwhile?.();
    if (status !== 200) return Response.json({ error: "invalid_grant" }, { status });
    return Response.json({
      access_token: j("mtph", "_at_", "new"),
      refresh_token: j("mtph", "_rt_", "new"),
      token_type: "Bearer",
      expires_in: 3600,
      scope,
    });
  }) as typeof fetch;
}

/** A late recall under way for a session: its claim and its turn's verdict. */
function lateUnderWay(): void {
  const token = claimLate(dataDir, SESSION as SessionId);
  noteTurn(dataDir, SESSION as SessionId, "10000000-0000-4000-8000-000000000001" as PromptId, {
    token,
    refresh: false,
  });
  expect(existsSync(join(dataDir, RECALL_CACHE_DIR, LATE_DIR, SESSION))).toBe(true);
}

const lateGone = (): boolean => !existsSync(join(dataDir, RECALL_CACHE_DIR, LATE_DIR));

const run = (fetchFn: typeof fetch, now = NOW) =>
  refreshRecall({ dataDir, store, fetch: fetchFn, now: () => now });

describe("the refresher", () => {
  it("keeps the new grant at once", async () => {
    expect(await run(tokens(SCOPE))).toBe("refreshed");
    const kept = await store.read(NOW);
    expect(kept?.refreshToken).toBe(j("mtph", "_rt_", "new"));
    expect(kept?.accessToken).toBe(j("mtph", "_at_", "new"));
  });

  it("signs recall out where the grant lost its memory scope, or was refused", async () => {
    keptBrief(dataDir, GID, ["- Ana prefers short answers"], NOW);
    lateUnderWay();
    expect(await run(tokens("capture offline_access"))).toBe("signed-out");
    expect(await store.read(NOW)).toBeUndefined();
    // The lines fetched under the ended sign-in go with it, and the late recalls still asking.
    expect(existsSync(join(dataDir, RECALL_CACHE_DIR, BRIEF_DIR))).toBe(false);
    expect(lateGone()).toBe(true);
    // A sign-in again brings a token of its own; the spent one stays claimed.
    await store.write(grant({ refreshToken: j("mtph", "_rt_", "again") }));
    expect(await run(tokens("", 400))).toBe("signed-out");
    expect(await store.read(NOW)).toBeUndefined();
  });

  it("keeps the grant and tries later where the server is down", async () => {
    expect(await run(tokens("", 503))).toBe("retry");
    expect((await store.read(NOW))?.refreshToken).toBe(j("mtph", "_rt_", "old"));
  });

  it("ends at once while another refresher holds the lock, and asks nothing", async () => {
    const held = takeLock(dataDir, NOW, RECALL_LOCK);
    expect(await run(tokens(SCOPE))).toBe("busy");
    held?.release();
    expect(asked).toBe(0);
  });

  it("ends while another refresher is spending the token, though it holds the lock", async () => {
    // One that stalled past the lock's stale time lost the lock, and may still be spending.
    const spending = await claimSpend(dataDir, grant().refreshToken, NOW, async () => true);
    expect(await run(tokens(SCOPE))).toBe("busy");
    expect(asked).toBe(0);
    spending?.release();
    expect(await run(tokens(SCOPE))).toBe("refreshed");
  });

  it("refreshes again after a refresh that failed, since nothing was spent", async () => {
    expect(await run(tokens("", 503))).toBe("retry");
    expect(await run(tokens(SCOPE))).toBe("refreshed");
    expect(asked).toBe(2);
  });

  it("leaves a grant far from its end alone, and a missing one too", async () => {
    await store.write(grant({ accessExpiresAt: NOW + HOUR }));
    expect(await run(tokens(SCOPE))).toBe("fresh");
    await store.remove();
    expect(await run(tokens(SCOPE))).toBe("none");
    expect(asked).toBe(0);
  });

  it("renews a grant far from its end whose token the server refused", async () => {
    await store.write(grant({ accessExpiresAt: NOW + HOUR }));
    markRefused(dataDir, grant().accessToken);
    expect(await run(tokens(SCOPE))).toBe("refreshed");
    expect(asked).toBe(1);
  });

  it("renews once when a second refresher starts for the grant the first renewed", async () => {
    expect(await run(tokens(SCOPE))).toBe("refreshed");
    expect(await run(tokens(SCOPE))).toBe("fresh");
    await store.write(
      grant({ accessExpiresAt: NOW + HOUR, refreshToken: j("mtph", "_rt_", "again") }),
    );
    markRefused(dataDir, grant().accessToken);
    expect(await run(tokens(SCOPE))).toBe("refreshed");
    expect(await run(tokens(SCOPE))).toBe("fresh");
    expect(asked).toBe(2);
  });

  it("asks nothing while recall is off", async () => {
    setRecall(dataDir, false);
    expect(await run(tokens(SCOPE))).toBe("off");
    expect(asked).toBe(0);
  });

  it("ends the new grant, and keeps none, when recall is turned off while it refreshes", async () => {
    const outcome = await run(tokens(SCOPE, 200, async () => setRecall(dataDir, false)));
    expect(outcome).toBe("off");
    expect(revoked).toEqual([j("mtph", "_rt_", "new")]);
    expect(await store.read(NOW)).toBeUndefined();
  });

  it("ends the new grant when recall is turned off as it is kept", async () => {
    const racing = {
      notedFor: () => store.notedFor(),
      markLost: () => store.markLost(),
      ended: () => store.ended(),
      read: (now: number) => store.read(now),
      remove: () => store.remove(),
      write: async (next: Grant) => {
        const kept = await store.write(next);
        setRecall(dataDir, false);
        return kept;
      },
    } as unknown as GrantStore;
    const outcome = await refreshRecall({
      dataDir,
      store: racing,
      fetch: tokens(SCOPE),
      now: () => NOW,
    });
    expect(outcome).toBe("off");
    expect(revoked).toEqual([j("mtph", "_rt_", "new")]);
    expect(await store.read(NOW)).toBeUndefined();
  });

  it("ends the new grant, and leaves the new sign-in, when one replaced the old meanwhile", async () => {
    const signedIn = grant({ refreshToken: j("mtph", "_rt_", "signed-in") });
    const outcome = await run(tokens(SCOPE, 200, async () => void (await store.write(signedIn))));
    expect(outcome).toBe("replaced");
    expect(revoked).toEqual([j("mtph", "_rt_", "new")]);
    expect((await store.read(NOW))?.refreshToken).toBe(signedIn.refreshToken);
  });

  it("ends the new grant when the keychain won't keep it, rather than leave it live", async () => {
    const refusing = {
      notedFor: () => store.notedFor(),
      markLost: () => store.markLost(),
      ended: () => store.ended(),
      read: (now: number) => store.read(now),
      remove: () => store.remove(),
      write: async () => {
        throw new Error("not kept");
      },
    } as unknown as GrantStore;
    keptBrief(dataDir, GID, ["- Ana prefers short answers"], NOW);
    lateUnderWay();
    const outcome = await refreshRecall({
      dataDir,
      store: refusing,
      fetch: tokens(SCOPE),
      now: () => NOW,
    });
    expect(outcome).toBe("signed-out");
    expect(existsSync(join(dataDir, RECALL_CACHE_DIR, BRIEF_DIR))).toBe(false);
    expect(lateGone()).toBe(true);
    expect(revoked).toEqual([j("mtph", "_rt_", "new")]);
    expect(await store.read(NOW)).toBeUndefined();
  });

  it.each([
    ["half written, as it refreshes", false, "{"],
    ["gone, as it refreshes", false, undefined],
    ["half written, as the grant is kept", true, "{"],
    ["gone, as the grant is kept", true, undefined],
  ])("keeps the new grant when recall's file is %s", async (_, asKept, text) => {
    const path = join(dataDir, RECALL_CONFIG_FILE);
    const spoil = async (): Promise<void> => {
      if (text === undefined) rmSync(path);
      else writeFileSync(path, text);
    };
    const spoiling = {
      notedFor: () => store.notedFor(),
      markLost: () => store.markLost(),
      ended: () => store.ended(),
      read: (now: number) => store.read(now),
      remove: (held?: () => boolean) => store.remove(held),
      write: async (next: Grant) => {
        const kept = await store.write(next);
        if (asKept) await spoil();
        return kept;
      },
    } as unknown as GrantStore;
    const outcome = await refreshRecall({
      dataDir,
      store: spoiling,
      fetch: tokens(SCOPE, 200, asKept ? undefined : spoil),
      now: () => NOW,
    });
    expect([outcome, revoked]).toEqual(["refreshed", []]);
    expect((await store.read(NOW))?.refreshToken).toBe(j("mtph", "_rt_", "new"));
  });

  it.each([
    ["recall was turned off as it refreshed", "off"],
    ["the keychain wouldn't keep the new grant", "replaced"],
    ["recall was turned off as the grant was kept", "off"],
  ])("leaves the next person's sign-in alone, asleep past its lock: %s", async (why, says) => {
    const bens = grant({ clientId: "client-2", refreshToken: j("mtph", "_rt_", "bens") });
    const answers = tokens(SCOPE, 200, async () => {
      if (why.endsWith("as it refreshed")) setRecall(dataDir, false);
    });
    let slept = false;
    // Ben signs in with `recall allow` as this ends the grant it may not keep.
    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      if (!slept && String(input).endsWith("/revoke")) {
        slept = true;
        const old = new Date(NOW - LOCK_STALE_MS - 1000);
        utimesSync(join(dataDir, RECALL_LOCK), old, old);
        await keepOne(dataDir, store, bens, RECALL_LOCK, { now: () => NOW, fetch: answers });
      }
      return answers(input, init);
    }) as typeof fetch;
    const adas = {
      notedFor: () => store.notedFor(),
      markLost: () => store.markLost(),
      ended: () => store.ended(),
      read: (now: number) => store.read(now),
      remove: (held?: () => boolean) => store.remove(held),
      removeEnded: (ended: Grant) => store.removeEnded(ended),
      write: async (next: Grant) => {
        if (says === "replaced") throw new Error("not kept");
        const kept = await store.write(next);
        setRecall(dataDir, false);
        return kept;
      },
    } as unknown as GrantStore;
    const outcome = await refreshRecall({
      dataDir,
      store: adas,
      fetch: fetchFn,
      now: () => NOW,
    });
    expect([outcome, slept]).toEqual([says, true]);
    expect((await store.read(NOW))?.refreshToken).toBe(bens.refreshToken);
    expect(existsSync(join(dataDir, RECALL_SIGNED_IN_FILE))).toBe(true);
    expect(revoked).not.toContain(bens.refreshToken);
  });

  it("releases its lock whatever happens", async () => {
    const failing = (async () => {
      throw new Error("offline");
    }) as typeof fetch;
    await run(failing);
    const lock = takeLock(dataDir, NOW, RECALL_LOCK);
    expect(lock).toBeDefined();
    lock?.release();
  });
});
