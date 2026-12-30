// A refresh token is spent once. The server rotates refresh tokens and takes a second spend of
// one as theft, so it revokes the whole grant. Two senders could both reach a refresh with the
// same token: the lock is taken over from a sender that stalls past LOCK_STALE_MS, and one that
// wakes goes on. So the spend itself is claimed, apart from the lock.

import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Fetch } from "../src/http.ts";
import { signIn } from "../src/oauth.ts";
import { claimSpend, renew, SPEND_STALE_MS } from "../src/sender.ts";
import { type Grant, GrantStore } from "../src/token-store.ts";
import { browser, type FakeServer, fakeServer } from "./fake-server.ts";

let root: string;
let dataDir: string;
let server: FakeServer;
let store: GrantStore;
let clock: number;
const now = () => clock;

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "spend-claim-")));
  dataDir = join(root, "data");
  mkdirSync(dataDir, { mode: 0o700 });
  server = await fakeServer();
  clock = Date.UTC(2026, 11, 3);
  store = new GrantStore(dataDir, { system: undefined });
});

afterEach(async () => {
  await server.close();
  rmSync(root, { recursive: true, force: true });
});

async function signedIn(): Promise<Grant> {
  const grant = await signIn({ origin: server.origin, open: browser(), now });
  await store.write(grant);
  return grant;
}

const refreshes = () => server.requests.filter((r) => r === "POST /auth/oauth2/token").length;

/** The claims in the data directory. */
const claims = () => readdirSync(dataDir).filter((name) => name.startsWith("refresh-"));

/** A pid no process has: one that ran and exited. */
function deadPid(): number {
  const { pid } = spawnSync(process.execPath, ["-e", ""]);
  if (pid === undefined) throw new Error("no pid");
  return pid;
}

/** Turns every claim into one left by a sender that has since died, touched at `at`. */
function leftByDead(at = clock): void {
  const pid = deadPid();
  for (const name of claims()) {
    const path = join(dataDir, name);
    writeFileSync(path, JSON.stringify({ id: "crashed", pid }));
    utimesSync(path, new Date(at), new Date(at));
  }
}

/** Sets every claim back to `at`. */
function touchedAt(at: number): void {
  for (const name of claims()) utimesSync(join(dataDir, name), new Date(at), new Date(at));
}

describe("claimSpend", () => {
  const kept = async () => true;

  it("lets one sender at a time spend a token, and a different token apart", async () => {
    expect(await claimSpend(dataDir, "token-a", clock, kept)).toBeDefined();
    expect(await claimSpend(dataDir, "token-a", clock, kept)).toBeUndefined();
    expect(await claimSpend(dataDir, "token-b", clock, kept)).toBeDefined();
  });

  it("lets the token be spent again once released, as after a spend that may not have gone out", async () => {
    const claim = await claimSpend(dataDir, "token-a", clock, kept);
    claim?.release();
    expect(await claimSpend(dataDir, "token-a", clock, kept)).toBeDefined();
  });

  it("names its claim by a hash, never the token", async () => {
    await claimSpend(dataDir, "token-a", clock, kept);
    expect(claims().join()).not.toContain("token-a");
  });

  it("holds against a sender that spent the token, kept the new grant and exited", async () => {
    await claimSpend(dataDir, "token-a", clock, kept);
    leftByDead();
    expect(await claimSpend(dataDir, "token-a", clock, async () => false)).toBeUndefined();
  });

  it("is taken over from a dead sender while the kept grant still holds the token", async () => {
    await claimSpend(dataDir, "token-a", clock, kept);
    leftByDead();
    expect(await claimSpend(dataDir, "token-a", clock, kept)).toBeDefined();
  });

  it("holds against a live sender for SPEND_STALE_MS, then gives way", async () => {
    let asked = 0;
    const counted = async () => {
      asked += 1;
      return true;
    };
    await claimSpend(dataDir, "token-a", clock, kept);
    expect(await claimSpend(dataDir, "token-a", clock + SPEND_STALE_MS, counted)).toBeUndefined();
    // A live pid may be one reused by another process, so age alone ends the claim.
    // A second past it: the claim is stamped when it was made, a few ms after `clock`.
    expect(
      await claimSpend(dataDir, "token-a", clock + SPEND_STALE_MS + 1000, counted),
    ).toBeDefined();
    expect(asked).toBe(0);
  });

  it("prunes every claim older than a day, so a run of rotations leaves no trail", async () => {
    const day = 24 * 60 * 60 * 1000;
    for (let n = 0; n < 30; n += 1) {
      await claimSpend(dataDir, `token-${n}`, clock + n * 3 * day, kept);
    }
    expect(claims()).toHaveLength(1);
  });

  it("gives way to a claim stamped over SPEND_STALE_MS ahead, as by a clock set wrong", async () => {
    await claimSpend(dataDir, "token-a", clock + 365 * 24 * 60 * 60 * 1000, kept);
    expect(await claimSpend(dataDir, "token-a", clock, kept)).toBeDefined();
  });

  it("releases only its own claim, never one made since under the same name", async () => {
    const day = 24 * 60 * 60 * 1000;
    const stalled = await claimSpend(dataDir, "token-a", clock, kept);
    // The stalled sender's claim is pruned a day on, and the same name is claimed again.
    expect(await claimSpend(dataDir, "token-b", clock + 2 * day, kept)).toBeDefined();
    const fresh = await claimSpend(dataDir, "token-a", clock + 2 * day, kept);
    expect(fresh).toBeDefined();
    stalled?.release();
    expect(await claimSpend(dataDir, "token-a", clock + 2 * day, kept)).toBeUndefined();
  });
});

describe("renew and the spend claim", () => {
  const HELD = { held: () => true };

  it("spends nothing once the lock is lost, and leaves the token to the next sender", async () => {
    const grant = await signedIn();
    const before = refreshes();
    const lost = { held: () => false };
    expect(await renew(fetch, store, grant, clock, server.origin, dataDir, lost)).toBe("retry");
    expect([refreshes() - before, claims()]).toEqual([0, []]);
    expect(await renew(fetch, store, grant, clock, server.origin, dataDir, HELD)).toMatchObject({
      fresh: true,
    });
  });

  it("spends a token once while another sender is spending it", async () => {
    const grant = await signedIn();
    const before = refreshes();
    let letGo: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      letGo = resolve;
    });
    const held: Fetch = async (input, init) => {
      await gate;
      return fetch(input, init);
    };
    const first = renew(held, store, grant, clock, server.origin, dataDir, HELD);
    // The first has claimed the spend and is waiting on the server.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await renew(fetch, store, grant, clock, server.origin, dataDir, HELD)).toBe("retry");
    letGo();
    expect(await first).toMatchObject({ fresh: true });
    expect(refreshes() - before).toBe(1);
  });

  it("refreshes after a sender that crashed before it spent", async () => {
    const grant = await signedIn();
    await claimSpend(dataDir, grant.refreshToken, clock, async () => true);
    leftByDead();
    const before = refreshes();
    expect(await renew(fetch, store, grant, clock, server.origin, dataDir, HELD)).toMatchObject({
      fresh: true,
    });
    expect(refreshes() - before).toBe(1);
  });

  it("is signed out after a sender that spent the token and lost the answer, as a retry would be", async () => {
    const grant = await signedIn();
    await claimSpend(dataDir, grant.refreshToken, clock, async () => true);
    // The crashed sender's refresh reached the server; its answer never came back.
    await fetch(grant.tokenEndpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: grant.refreshToken,
        client_id: grant.clientId,
      }).toString(),
    });
    leftByDead();
    const before = refreshes();
    expect(await renew(fetch, store, grant, clock, server.origin, dataDir, HELD)).toBe(
      "signed-out",
    );
    expect(refreshes() - before).toBe(1);
  });

  it("waits out a live sender's claim, sending nothing", async () => {
    const grant = await signedIn();
    await claimSpend(dataDir, grant.refreshToken, clock, async () => true);
    const before = refreshes();
    expect(await renew(fetch, store, grant, clock, server.origin, dataDir, HELD)).toBe("retry");
    touchedAt(clock - SPEND_STALE_MS - 1);
    expect(await renew(fetch, store, grant, clock, server.origin, dataDir, HELD)).toMatchObject({
      fresh: true,
    });
    expect(refreshes() - before).toBe(1);
  });

  it("lets the token be spent again after a refresh that failed", async () => {
    const grant = await signedIn();
    let failed = false;
    const failOnce: Fetch = async (input, init) => {
      if (!failed) {
        failed = true;
        return new Response("", { status: 503 });
      }
      return fetch(input, init);
    };
    expect(await renew(failOnce, store, grant, clock, server.origin, dataDir, HELD)).toBe("retry");
    expect(await renew(failOnce, store, grant, clock, server.origin, dataDir, HELD)).toMatchObject({
      fresh: true,
    });
  });

  it("lets the token be spent again when the server kept it, rotating nothing", async () => {
    const grant = await signedIn();
    const keeps: Fetch = async (input, init) => {
      const answer = await fetch(input, init);
      const body = (await answer.json()) as Record<string, unknown>;
      delete body.refresh_token;
      return new Response(JSON.stringify(body), {
        status: answer.status,
        headers: { "content-type": "application/json", "cache-control": "no-store" },
      });
    };
    const once = await renew(keeps, store, grant, clock, server.origin, dataDir, HELD);
    expect(once).toMatchObject({ fresh: true, grant: { refreshToken: grant.refreshToken } });
    expect(claims()).toEqual([]);
  });
});
