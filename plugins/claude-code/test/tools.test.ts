// The memory tools' token (src/tools.ts) and the header made from it (src/headers.ts): a grant near
// its end is renewed once, by the detached renewer, and a token is printed only while it is live.

import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { asideLeft } from "../src/aside.ts";
import { claimSpend, type Grant, GrantStore, takeLock } from "../src/core.ts";
import { TOOLS_LOCK } from "../src/grant-locks.ts";
import { SIGNED_OUT_TOKEN, toolsHeaders } from "../src/headers.ts";
import { CLAUDE_CODE, useHost } from "../src/host.ts";
import { markSignIn, SINCE_FILE } from "../src/signed-in-since.ts";
import type { Backend } from "../src/token-store.ts";
import { REFUSED_ENV, refusedIn, renewTools, toolsToken } from "../src/tools.ts";
import { OWNER_FILE, ownTools, toolsOwner } from "../src/tools-owner.ts";
import { j } from "./recall-fixtures.ts";

const NOW = 1_800_000_000_000;
const ORIGIN = "https://mcp.example";
const OLD = j("mtph", "_rt_", "old");
const NEW = j("mtph", "_rt_", "new");
const OLD_ACCESS = j("mtph", "_at_", "old");
const NEW_ACCESS = j("mtph", "_at_", "new");
const HOUR = 60 * 60 * 1000;

let root: string;
let dataDir: string;
let pluginRoot: string;
let store: GrantStore;
let asked: number;
let revoked: string[];

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "plugin-tools-")));
  dataDir = join(root, "data");
  pluginRoot = join(root, "plugins", "0.3.0");
  mkdirSync(dataDir, { mode: 0o700 });
  mkdirSync(pluginRoot, { recursive: true });
  store = new GrantStore(dataDir, { system: undefined, slot: "tools" });
  asked = 0;
  revoked = [];
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function grant(part: Partial<Grant> = {}): Grant {
  return {
    origin: ORIGIN,
    clientId: "client-1",
    tokenEndpoint: `${ORIGIN}/auth/oauth2/token`,
    revocationEndpoint: `${ORIGIN}/auth/oauth2/revoke`,
    refreshToken: OLD,
    accessToken: OLD_ACCESS,
    accessExpiresAt: NOW + 60_000,
    grantedAt: NOW - HOUR,
    ...part,
  };
}

/** Answers every refresh with `scope`, or `status`, after `meanwhile`; notes each revoked token. */
function tokens(
  scope = "memory offline_access",
  status = 200,
  meanwhile?: () => Promise<unknown>,
): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).endsWith("/revoke")) {
      revoked.push(new URLSearchParams(String(init?.body)).get("token") ?? "");
      return new Response("", { status: 200 });
    }
    asked += 1;
    await meanwhile?.();
    if (status !== 200) return Response.json({ error: "invalid_grant" }, { status });
    return Response.json({
      access_token: NEW_ACCESS,
      refresh_token: NEW,
      token_type: "Bearer",
      expires_in: 3600,
      scope,
    });
  }) as typeof fetch;
}

const renew = (fetchFn: typeof fetch, from = store) =>
  renewTools({ dataDir, store: from, fetch: fetchFn, now: () => NOW, sleep: async () => {} });

const heldToken = async (): Promise<string | undefined> => (await store.read(NOW))?.refreshToken;

describe("renewing the tools' grant", () => {
  it("keeps the new grant when the old one is near its end, and only then", async () => {
    expect(await renew(tokens())).toBe("none");
    await store.write(grant({ accessExpiresAt: NOW + HOUR }));
    expect(await renew(tokens())).toBe("fresh");
    expect(asked).toBe(0);
    await store.write(grant());
    expect(await renew(tokens())).toBe("refreshed");
    expect(await heldToken()).toBe(NEW);
  });

  it("asks nothing while another renewal holds the lock or is spending the token", async () => {
    await store.write(grant());
    const lock = takeLock(dataDir, NOW, TOOLS_LOCK);
    expect(await renew(tokens())).toBe("busy");
    lock?.release();
    const spending = await claimSpend(dataDir, OLD, NOW, async () => true);
    expect(await renew(tokens())).toBe("busy");
    expect(asked).toBe(0);
    spending?.release();
    expect(await renew(tokens())).toBe("refreshed");
  });

  it("renews a grant the keychain kept after the data folder went", async () => {
    let record: string | undefined = JSON.stringify(grant());
    const backend: Backend = {
      kind: "keychain",
      read: async () => (record === undefined ? { status: "missing" } : { status: "kept", record }),
      async write(next) {
        record = next;
        return true;
      },
      async remove() {
        record = undefined;
      },
    };
    rmSync(dataDir, { recursive: true });
    const chain = new GrantStore(dataDir, { system: backend, slot: "tools" });
    expect(await renew(tokens(), chain)).toBe("refreshed");
    expect((await chain.read(NOW))?.refreshToken).toBe(NEW);
  });

  it("keeps the grant when the server is down, and renews it the next time", async () => {
    await store.write(grant());
    expect(await renew(tokens("", 503))).toBe("retry");
    expect(await heldToken()).toBe(OLD);
    expect(await renew(tokens())).toBe("refreshed");
  });

  it("signs the tools out when the server refuses the grant or gives one without memory", async () => {
    await store.write(grant());
    expect(await renew(tokens("", 400))).toBe("signed-out");
    expect(await heldToken()).toBeUndefined();
    await store.write(grant({ refreshToken: j("mtph", "_rt_", "again") }));
    expect(await renew(tokens("capture offline_access"))).toBe("signed-out");
    expect(await heldToken()).toBeUndefined();
  });

  it("ends the new grant when the person signed out meanwhile", async () => {
    await store.write(grant());
    expect(await renew(tokens(undefined, 200, () => store.remove()))).toBe("replaced");
    expect(await heldToken()).toBeUndefined();
    expect(revoked).toEqual([NEW]);
  });

  it("leaves a newer sign-in alone when the old one is refused", async () => {
    await store.write(grant());
    const newer = grant({ refreshToken: j("mtph", "_rt_", "newer") });
    expect(await renew(tokens("", 400, async () => void (await store.write(newer))))).toBe(
      "replaced",
    );
    expect(await heldToken()).toBe(newer.refreshToken);
  });

  describe("when setup signs someone else in meanwhile", () => {
    const theirs = grant({ clientId: "client-2", refreshToken: j("mtph", "_rt_", "theirs") });
    /** Setup's end, past the lock the renewal held: its mark, then its grant. */
    const setUp = async (): Promise<void> => {
      rmSync(join(dataDir, TOOLS_LOCK), { force: true });
      markSignIn(dataDir, NOW, theirs.clientId, {});
      await store.write(theirs);
    };

    it.each([200, 400])("leaves theirs alone, and ends its own: %s", async (status) => {
      await store.write(grant());
      expect(await renew(tokens(undefined, status, setUp))).toBe("replaced");
      expect(await heldToken()).toBe(theirs.refreshToken);
      expect(revoked).toEqual(status === 200 ? [NEW] : []);
    });

    it("leaves theirs alone when setup ends just before the new grant is kept", async () => {
      await store.write(grant());
      const slow = new GrantStore(dataDir, { system: undefined, slot: "tools" });
      const read = slow.read.bind(slow);
      slow.read = async (now) => {
        const found = await read(now);
        // The renewal's last look: the server has answered.
        if (asked === 1) await setUp();
        return found;
      };
      expect(await renew(tokens(), slow)).toBe("replaced");
      expect(await heldToken()).toBe(theirs.refreshToken);
      expect(revoked).toEqual([NEW]);
    });

    it("leaves theirs alone where nobody set up, and the lock is lost", async () => {
      await store.write(grant());
      const slow = new GrantStore(dataDir, { system: undefined, slot: "tools" });
      const read = slow.read.bind(slow);
      slow.read = async (now) => {
        const found = await read(now);
        if (asked === 1) {
          rmSync(join(dataDir, TOOLS_LOCK), { force: true });
          await store.write(theirs);
        }
        return found;
      };
      expect(await renew(tokens(), slow)).toBe("replaced");
      expect(await heldToken()).toBe(theirs.refreshToken);
    });
  });

  it("keeps the new grant once a keychain locked for a moment opens", async () => {
    let record: string | undefined;
    let refusals = 0;
    const backend: Backend = {
      kind: "keychain",
      read: async () => (record === undefined ? { status: "missing" } : { status: "kept", record }),
      write: async (next) => {
        if (refusals > 0) {
          refusals -= 1;
          return false;
        }
        record = next;
        return true;
      },
      remove: async () => {
        record = undefined;
      },
    };
    const chain = new GrantStore(dataDir, { system: backend, slot: "tools" });
    await chain.write(grant());
    refusals = 2;
    expect(await renew(tokens(), chain)).toBe("refreshed");
    expect(revoked).toEqual([]);
    expect(record).toContain(NEW);
  });

  it("ends a new grant the keychain won't keep", async () => {
    let record: string | undefined;
    let refuse = false;
    const backend: Backend = {
      kind: "keychain",
      async read() {
        return record === undefined ? { status: "missing" } : { status: "kept", record };
      },
      async write(next) {
        if (refuse) return false;
        record = next;
        return true;
      },
      async remove() {
        record = undefined;
      },
    };
    const chain = new GrantStore(dataDir, { system: backend, slot: "tools" });
    await chain.write(grant());
    refuse = true;
    expect(await renew(tokens(), chain)).toBe("signed-out");
    expect(revoked).toEqual([NEW]);
    expect(record).toBeUndefined();
  });
});

/** `toolsToken` on a clock that each sleep moves on, with `renewal` run on its first sleep. */
async function token(renewal?: () => Promise<unknown>): Promise<{ got?: string; started: number }> {
  let clock = NOW;
  let started = 0;
  let slept = 0;
  const got = await toolsToken({
    store,
    now: () => clock,
    startRenewal: () => {
      started += 1;
    },
    sleep: async (ms) => {
      clock += ms;
      slept += 1;
      if (slept === 1) await renewal?.();
    },
  });
  return { ...(got === undefined ? {} : { got }), started };
}

describe("a token the server refused before its end", () => {
  const until = NOW + HOUR;
  const again = (refused?: number) =>
    renewTools({
      dataDir,
      store,
      fetch: tokens(),
      now: () => NOW,
      ...(refused === undefined ? {} : { refused }),
    });

  it("is renewed, and no other", async () => {
    await store.write(grant({ accessExpiresAt: until }));
    expect([await again(), await again(until - 1), asked]).toEqual(["fresh", "fresh", 0]);
    expect([await again(until), asked, await heldToken()]).toEqual(["refreshed", 1, NEW]);
  });

  it("is named to the renewer by a time alone", () => {
    expect(refusedIn({ [REFUSED_ENV]: String(until) })).toBe(until);
    for (const each of [undefined, "", "-1", "1e3", "x", "1".repeat(16)]) {
      expect(refusedIn({ [REFUSED_ENV]: each })).toBeUndefined();
    }
  });
});

it("a renewed sign-in that is lost, and that the server may still hold, is noted", async () => {
  await store.write(grant());
  const down = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).endsWith("/revoke")) throw new TypeError("fetch failed");
    return tokens("memory offline_access", 200, () => store.remove())(input, init);
  }) as typeof fetch;
  expect(await renew(down)).toBe("replaced");
  expect(asideLeft(store)).toBe(true);
});

describe("the token given to Claude Code", () => {
  it("is the kept one while it has long to live, with no renewal", async () => {
    await store.write(grant({ accessExpiresAt: NOW + HOUR }));
    expect(await token()).toEqual({ got: OLD_ACCESS, started: 0 });
  });

  it("is the new one once the renewer has kept it", async () => {
    await store.write(grant());
    const renewal = async () => {
      expect(await renew(tokens())).toBe("refreshed");
    };
    expect(await token(renewal)).toEqual({ got: NEW_ACCESS, started: 1 });
  });

  it("is the old one while it still works, when the renewal comes to nothing", async () => {
    await store.write(grant());
    expect(await token()).toEqual({ got: OLD_ACCESS, started: 1 });
  });

  it("is none once expired, signed out, or signed out while it waits", async () => {
    expect(await token()).toEqual({ started: 0 });
    await store.write(grant({ accessExpiresAt: NOW - 1 }));
    expect(await token()).toEqual({ started: 1 });
    await store.write(grant());
    expect(await token(() => store.remove())).toEqual({ started: 1 });
  });
});

const headers = (from: GrantStore = store, env: Record<string, string> = {}) =>
  toolsHeaders({
    dataDir,
    pluginRoot,
    store: from,
    env,
    now: () => NOW,
    sleep: async () => {},
    waitMs: 0,
    startRenewal: () => {},
  });

describe("the headers", () => {
  const placeholder = { Authorization: `Bearer ${SIGNED_OUT_TOKEN}` };

  it("carry the token once setup has marked its sign-in, and none before", async () => {
    await store.write(grant({ accessExpiresAt: NOW + HOUR }));
    // The keychain can outlast the data folder, and the mark with it: whose this is nobody can say.
    expect(await headers()).toEqual(placeholder);
    markSignIn(dataDir, NOW, "client-1", {});
    expect(await headers()).toEqual({ Authorization: `Bearer ${OLD_ACCESS}` });
  });

  it("hold the place of a sign-in on a new install, so only setup is offered", async () => {
    expect(await headers()).toEqual(placeholder);
  });

  it("leave a sign-in made through /mcp to serve after an update", async () => {
    mkdirSync(join(root, "plugins", "0.2.0"));
    expect(await headers()).toEqual({});
    // Kept: Claude Code deletes the old version's folder some days later.
    rmSync(join(root, "plugins", "0.2.0"), { recursive: true });
    expect(await headers()).toEqual({});
    // Setup makes the sign-in the plugin's.
    ownTools(dataDir);
    expect(await headers()).toEqual(placeholder);
  });

  describe("after a setup", () => {
    const STARTS: Record<string, number> = { 1: NOW - HOUR, 2: NOW - HOUR, 3: NOW + 1 };
    const token = { Authorization: `Bearer ${OLD_ACCESS}` };

    beforeEach(async () => {
      useHost({ ...CLAUDE_CODE, agentStarted: (env) => STARTS[env.CLAUDE_PID ?? ""] });
      ownTools(dataDir);
      await store.write(grant({ accessExpiresAt: NOW + HOUR }));
    });
    afterEach(() => useHost(CLAUDE_CODE));

    it("carry no token to a window that was open before it", async () => {
      markSignIn(dataDir, NOW, "client-1", { env: { CLAUDE_PID: "1" } });
      expect(await headers(store, { CLAUDE_PID: "2" })).toEqual(placeholder);
      // The window setup ran in, and one started since.
      expect(await headers(store, { CLAUDE_PID: "1" })).toEqual(token);
      expect(await headers(store, { CLAUDE_PID: "3" })).toEqual(token);
      // One whose start can't be read just now.
      expect(await headers(store, { CLAUDE_PID: "9" })).toEqual(placeholder);
    });

    it("carry no token when setup ends as a window open before it asks", async () => {
      const slow = new GrantStore(dataDir, { system: undefined, slot: "tools" });
      const read = slow.read.bind(slow);
      slow.read = async (now) => {
        markSignIn(dataDir, NOW, "client-1", { env: { CLAUDE_PID: "1" } });
        return read(now);
      };
      expect(await headers(slow, { CLAUDE_PID: "2" })).toEqual(placeholder);
    });

    it("ask nothing of the keychain for a window left out", async () => {
      markSignIn(dataDir, NOW, "client-1", { env: { CLAUDE_PID: "1" } });
      let reads = 0;
      const counted = new GrantStore(dataDir, { system: undefined, slot: "tools" });
      const read = counted.read.bind(counted);
      counted.read = async (now) => {
        reads += 1;
        return read(now);
      };
      expect(await headers(counted, { CLAUDE_PID: "2" })).toEqual(placeholder);
      expect(reads).toBe(0);
      expect(await headers(counted, { CLAUDE_PID: "1" })).toEqual(token);
      expect(reads).toBe(1);
    });

    it("carry the token to all where setup couldn't say when its own agent started", async () => {
      markSignIn(dataDir, NOW, "client-1", { env: { CLAUDE_PID: "9" } });
      expect(await headers(store, { CLAUDE_PID: "9" })).toEqual(token);
    });

    it("carry no token where nobody can say which agent asks, even then", async () => {
      markSignIn(dataDir, NOW, "client-1", { env: { CLAUDE_PID: "9" } });
      const context = { dataDir, pluginRoot, store, now: () => NOW, startRenewal: () => {} };
      expect(await toolsHeaders({ ...context, env: {}, unclear: true })).toEqual(placeholder);
      expect(await toolsHeaders({ ...context, env: {} })).toEqual(token);
    });

    it("carry no token when the mark can't be read", async () => {
      writeFileSync(join(dataDir, SINCE_FILE), "{");
      expect(await headers(store, { CLAUDE_PID: "3" })).toEqual(placeholder);
    });
  });

  it("say nothing of a keychain that can't be read", async () => {
    const locked: Backend = {
      kind: "keychain",
      read: async () => ({ status: "unreadable" }),
      write: async () => false,
      remove: async () => {},
    };
    expect(await headers(new GrantStore(dataDir, { system: locked, slot: "tools" }))).toEqual(
      placeholder,
    );
  });
});

describe("whose sign-in the tools use", () => {
  it.each(["capture.json", "signed-in", "recall.json", "recall-signed-in"])(
    "is Claude Code's where %s shows the plugin was used before",
    (name) => {
      writeFileSync(join(dataDir, name), "");
      expect(toolsOwner(dataDir, pluginRoot)).toBe("claude");
      expect(existsSync(join(dataDir, OWNER_FILE))).toBe(true);
    },
  );

  it("is the plugin's on a new install, and stays so after a later update", () => {
    expect(toolsOwner(dataDir, pluginRoot)).toBe("plugin");
    mkdirSync(join(root, "plugins", "0.4.0"));
    expect(toolsOwner(dataDir, join(root, "plugins", "0.4.0"))).toBe("plugin");
  });

  it("is Claude Code's when the folder of versions can't be read", () => {
    expect(toolsOwner(dataDir, join(root, "gone", "0.3.0"))).toBe("claude");
  });
});
