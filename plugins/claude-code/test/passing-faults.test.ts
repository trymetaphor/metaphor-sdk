// Faults that pass: a wrong clock, a keychain locked for a moment, and a server's page that isn't an
// answer. None may sign the person out, or lose a turn that waits.

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { forgetSession } from "../src/forget.ts";
import { CAPTURE_NAMESPACE, isTurnKey, uuidV5 } from "../src/keys.ts";
import { record } from "../src/ledger.ts";
import { signIn } from "../src/oauth.ts";
import { sessionIdOf } from "../src/payload.ts";
import { readControls } from "../src/policy.ts";
import { setRecall } from "../src/recall.ts";
import { refreshRecall } from "../src/refresh.ts";
import { MAX_RUN_MS, runSender, STATE_FILE } from "../src/sender.ts";
import { SPOOL_DIR, spool, spooled } from "../src/spool.ts";
import {
  type Backend,
  CAPTURE_LOST_FILE,
  type Grant,
  GrantStore,
  MAX_GRANT_AGE_MS,
  RECALL_LOST_FILE,
} from "../src/token-store.ts";
import { renewTools } from "../src/tools.ts";
import { browser, type FakeServer, fakeServer } from "./fake-server.ts";

const DAY = 24 * 60 * 60 * 1000;

let root: string;
let dataDir: string;
let server: FakeServer;
let store: GrantStore;
let clock: number;

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "passing-faults-")));
  dataDir = join(root, "data");
  mkdirSync(dataDir, { mode: 0o700 });
  server = await fakeServer();
  store = new GrantStore(dataDir, { system: undefined });
  clock = Date.now();
  writeFileSync(join(dataDir, "capture.json"), JSON.stringify({ on: true }));
});

afterEach(async () => {
  await server.close();
  rmSync(root, { recursive: true, force: true });
});

async function login(): Promise<Grant> {
  const grant = await signIn({ origin: server.origin, open: browser(), now: () => clock });
  await store.write(grant);
  return grant;
}

/** Spools `count` turns. */
function fill(count: number, from = 0): void {
  for (let n = from; n < from + count; n += 1) {
    const key = uuidV5(CAPTURE_NAMESPACE, `turn ${n}`);
    if (!isTurnKey(key)) throw new Error("not a key");
    spool(dataDir, { key, role: "user", text: `turn ${n}`, at: Date.now() });
  }
  dateTurns();
}

/** Dates what waits by the test's clock, so none of it is too old to keep. */
function dateTurns(): void {
  for (const { key } of spooled(dataDir)) {
    utimesSync(join(dataDir, SPOOL_DIR, `${key}.json`), clock / 1000, clock / 1000);
  }
}

const send = (fetchFn: typeof fetch = fetch) =>
  runSender({
    origin: server.origin,
    dataDir,
    store,
    home: root,
    fetch: fetchFn,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    random: () => 0.5,
  });

/** Answers `/capture` with `answer`, and the rest as the server does. */
const capturing =
  (answer: () => Response): typeof fetch =>
  async (input, init) =>
    String(input).endsWith("/capture") ? answer() : fetch(input, init);

/** A keychain that a test can lock. */
function keychain() {
  let record: string | undefined;
  const chain = { locked: false };
  const system: Backend = {
    kind: "keychain",
    read: async () => {
      if (chain.locked) return { status: "unreadable" };
      return record === undefined ? { status: "missing" } : { status: "kept", record };
    },
    write: async (next) => {
      if (!chain.locked) record = next;
      return !chain.locked;
    },
    remove: async () => {
      if (!chain.locked) record = undefined;
    },
  };
  return Object.assign(chain, { system });
}

describe("an answer to /capture that says nothing of the turns", () => {
  it.each([
    ["a 404, as during a deploy", () => new Response("Not Found", { status: 404 })],
    ["a proxy's own 400", () => new Response("<h1>Bad Request</h1>", { status: 400 })],
    ["a 421", () => new Response("", { status: 421 })],
    [
      "a 409 the plugin doesn't know",
      () => Response.json({ error: { code: "no-business" } }, { status: 409 }),
    ],
  ])("keeps every turn: %s", async (_, answer) => {
    await login();
    fill(25);
    expect(await send(capturing(answer))).toBe("stopped");
    expect(spooled(dataDir)).toHaveLength(25);
    clock += 60 * 60 * 1000;
    expect(await send()).toBe("sent");
    expect(server.kept.size).toBe(25);
  });
});

describe("a wrong clock", () => {
  it("set back leaves no wait longer than the longest one set", async () => {
    await login();
    const right = clock;
    clock += 30 * DAY;
    writeFileSync(join(dataDir, STATE_FILE), JSON.stringify({ failures: 1, notBefore: clock }));
    clock = right;
    fill(3);
    expect(await send()).toBe("sent");
    expect(server.kept.size).toBe(3);
  });

  it("set back during a run ends it, and the next one sends", async () => {
    await login();
    fill(1);
    const right = clock;
    clock += DAY;
    const outcome = await runSender({
      origin: server.origin,
      dataDir,
      store,
      home: root,
      fetch: capturing(() => new Response("", { status: 503 })),
      now: () => clock,
      sleep: async () => {
        clock = right;
      },
      random: () => 0.5,
    });
    expect(outcome).toBe("out-of-time");
    clock += MAX_RUN_MS;
    expect(await send()).toBe("sent");
    expect(server.kept.size).toBe(1);
  });

  it("past the sign-in's 90 days asks the server before it signs out", async () => {
    await login();
    const right = clock;
    fill(3);
    clock += MAX_GRANT_AGE_MS + DAY;
    dateTurns();
    expect(await send()).toBe("sent");
    clock = right;
    expect(readControls(dataDir).on).toBe(true);
    expect(await store.read(clock)).toBeDefined();
    expect(server.kept.size).toBe(3);
  });

  it("isn't blamed for a sign-in the server says is over", async () => {
    await login();
    fill(3);
    clock += MAX_GRANT_AGE_MS + DAY;
    dateTurns();
    server.refuseRefresh = true;
    expect(await send()).toBe("signed-out");
    expect(readControls(dataDir).on).toBe(false);
    expect(spooled(dataDir)).toEqual([]);
  });
});

describe("a keychain locked as a renewed sign-in is kept", () => {
  it.each(["during the run", "just after the last send"])(
    "keeps it once it opens %s",
    async (when) => {
      const chain = keychain();
      store = new GrantStore(dataDir, { system: chain.system });
      const grant = await login();
      await store.write({ ...grant, accessExpiresAt: clock + 1 });
      fill(1);
      const outcome = await runSender({
        origin: server.origin,
        dataDir,
        store,
        home: root,
        now: () => clock,
        sleep: async () => {
          chain.locked = false;
        },
        fetch: async (input, init) => {
          const answer = await fetch(input, init);
          if (String(input).endsWith("/token")) chain.locked = true;
          if (String(input).endsWith("/capture") && when === "during the run") chain.locked = false;
          return answer;
        },
      });
      expect(outcome).toBe("sent");
      clock += 2 * 60 * 60 * 1000;
      fill(1, 1);
      expect(await send()).toBe("sent");
      expect(readControls(dataDir).on).toBe(true);
      expect(server.kept.size).toBe(2);
    },
  );

  it("ends it when the person turned capture off meanwhile", async () => {
    const chain = keychain();
    store = new GrantStore(dataDir, { system: chain.system });
    const grant = await login();
    await store.write({ ...grant, accessExpiresAt: clock + 1 });
    fill(1);
    await send(async (input, init) => {
      const answer = await fetch(input, init);
      if (String(input).endsWith("/token")) chain.locked = true;
      if (String(input).endsWith("/capture")) {
        chain.locked = false;
        store.markEnded();
      }
      return answer;
    });
    expect(server.revoked).toHaveLength(1);
    expect((await store.read(clock))?.refreshToken).toBe(grant.refreshToken);
  });

  it("keeps recall signed in", async () => {
    const chain = keychain();
    const recall = new GrantStore(dataDir, { system: chain.system, slot: "recall" });
    const scope = "memory offline_access";
    const grant = await signIn({ origin: server.origin, open: browser(), scope });
    await recall.write({ ...grant, accessExpiresAt: clock + 1 });
    setRecall(dataDir, true);
    const outcome = await refreshRecall({
      dataDir,
      store: recall,
      sleep: async () => {
        chain.locked = false;
      },
      fetch: async (input, init) => {
        const answer = await fetch(input, init);
        if (String(input).endsWith("/token")) chain.locked = true;
        return answer;
      },
    });
    expect([outcome, recall.noted(), server.revoked]).toEqual(["refreshed", true, []]);
  });

  it.each([
    ["four minutes", 4 * 60_000, "refreshed"],
    ["longer than it waits", Number.POSITIVE_INFINITY, "signed-out"],
  ])("after %s of a Mac waking up locked", async (_, lockedFor, says) => {
    const chain = keychain();
    const recall = new GrantStore(dataDir, { system: chain.system, slot: "recall" });
    const scope = "memory offline_access";
    const grant = await signIn({ origin: server.origin, open: browser(), scope });
    await recall.write({ ...grant, accessExpiresAt: clock + 1 });
    setRecall(dataDir, true);
    let waited = 0;
    const outcome = await refreshRecall({
      dataDir,
      store: recall,
      sleep: async (ms) => {
        waited += ms;
        if (waited >= lockedFor) chain.locked = false;
      },
      fetch: async (input, init) => {
        const answer = await fetch(input, init);
        if (String(input).endsWith("/token")) chain.locked = true;
        return answer;
      },
    });
    expect([outcome, recall.noted()]).toEqual([says, says === "refreshed"]);
    expect(waited).toBeLessThan(6 * 60_000);
    // Ended on the server too, and the next session's start says so.
    expect(server.revoked).toHaveLength(says === "refreshed" ? 0 : 1);
    expect(existsSync(join(dataDir, RECALL_LOST_FILE))).toBe(says === "signed-out");
  });

  it("notes that capture's sign-in ended, so a session's start can say so", async () => {
    await store.write({ ...(await login()), accessExpiresAt: clock + 1 });
    fill(1);
    const gone = async (input: string | URL | Request, init?: RequestInit): Promise<Response> =>
      String(input).endsWith("/token")
        ? Response.json({ error: "invalid_grant" }, { status: 400 })
        : fetch(input, init);
    expect(await send(gone)).toBe("signed-out");
    expect(existsSync(join(dataDir, CAPTURE_LOST_FILE))).toBe(true);
  });

  /** Locks the keychain as the token's answer comes back. */
  const lockingAtToken =
    (chain: { locked: boolean }): typeof fetch =>
    async (input, init) => {
      const answer = await fetch(input, init);
      if (String(input).endsWith("/token")) chain.locked = true;
      return answer;
    };
  const live = (): string[] =>
    server.issued
      .map((each) => each.refreshToken)
      .filter((token) => !server.spent.includes(token) && !server.revoked.includes(token));
  /** A sign-in for `slot`, over a keychain, about to need renewing. */
  async function signedIn(slot: "capture" | "recall" | "tools") {
    const chain = keychain();
    const slotStore = new GrantStore(dataDir, { system: chain.system, slot });
    const scope = slot === "capture" ? {} : { scope: "memory offline_access" };
    const grant = await signIn({ origin: server.origin, open: browser(), ...scope });
    await slotStore.write({ ...grant, accessExpiresAt: clock + 1 });
    if (slot === "recall") setRecall(dataDir, true);
    return { chain, slotStore };
  }
  const passing = async (ms: number): Promise<void> => {
    clock += ms;
  };

  it.each(["recall", "tools"] as const)(
    "keeps %s signed in when the Mac slept two days and another renewer wakes first",
    async (slot) => {
      const { chain, slotStore } = await signedIn(slot);
      const renewer = slot === "recall" ? refreshRecall : renewTools;
      const at = { dataDir, store: slotStore, now: () => clock };
      let second: string | undefined;
      await renewer({
        ...at,
        fetch: lockingAtToken(chain),
        sleep: async () => {
          if (second !== undefined) return;
          clock += 2 * DAY;
          chain.locked = false;
          second = await renewer(at);
        },
      });
      expect([second, slotStore.noted(), live()]).toEqual([
        "busy",
        true,
        [(await slotStore.read(clock))?.refreshToken],
      ]);
    },
  );

  it("keeps capture on, and the turn typed since, when another send wakes first", async () => {
    const { chain, slotStore } = await signedIn("capture");
    store = slotStore;
    fill(1);
    let second: string | undefined;
    await runSender({
      origin: server.origin,
      dataDir,
      store,
      home: root,
      now: () => clock,
      fetch: lockingAtToken(chain),
      sleep: async () => {
        if (second !== undefined) return;
        clock += 2 * 60 * 60 * 1000;
        chain.locked = false;
        fill(1, 1);
        second = await send();
      },
    });
    expect([readControls(dataDir).on, spooled(dataDir).length]).toEqual([true, 1]);
    expect(live()).toEqual([(await store.read(clock))?.refreshToken]);
  });

  it("isn't said to have ended recall by itself when the person turned recall off", async () => {
    const { chain, slotStore } = await signedIn("recall");
    await refreshRecall({
      dataDir,
      store: slotStore,
      fetch: lockingAtToken(chain),
      sleep: async () => {
        setRecall(dataDir, false);
        slotStore.markEnded();
      },
    });
    expect(existsSync(join(dataDir, RECALL_LOST_FILE))).toBe(false);
  });

  it("leaves no grant live that nobody holds, when it never opens", async () => {
    const { chain, slotStore } = await signedIn("capture");
    store = slotStore;
    fill(1);
    await send(lockingAtToken(chain));
    expect(live()).toEqual([]);
  });

  it.each([
    [10_000, true],
    [Number.POSITIVE_INFINITY, false],
  ])("through a forget, which waits less: locked for %i ms", async (lockedFor, stays) => {
    const { chain, slotStore } = await signedIn("capture");
    const session = sessionIdOf("0f8fad5b-d9cb-469f-a165-70867728950e");
    const key = uuidV5(CAPTURE_NAMESPACE, "a turn");
    if (session === undefined || !isTurnKey(key)) throw new Error("not an ID");
    record(dataDir, session, key, undefined);
    let waited = 0;
    await forgetSession({
      dataDir,
      session,
      store: slotStore,
      origin: server.origin,
      now: () => clock,
      fetch: lockingAtToken(chain),
      sleep: async (ms) => {
        await passing(ms);
        waited += ms;
        if (waited >= lockedFor) chain.locked = false;
      },
    });
    expect(waited).toBeLessThanOrEqual(30_000);
    expect(live()).toHaveLength(stays ? 1 : 0);
    if (stays) expect(live()).toEqual([(await slotStore.read(clock))?.refreshToken]);
  });

  it("keeps the renewed grant when the same run is refused again", async () => {
    const chain = keychain();
    store = new GrantStore(dataDir, { system: chain.system });
    await login();
    fill(45);
    let captures = 0;
    await send(async (input, init) => {
      if (String(input).endsWith("/capture")) {
        captures += 1;
        if (captures === 3) chain.locked = false;
        if (captures === 1 || captures === 3) {
          return Response.json({ error: { code: "unauthenticated" } }, { status: 401 });
        }
      }
      // Locked after the first renewal only.
      return (captures < 3 ? lockingAtToken(chain) : fetch)(input, init);
    });
    expect(captures).toBeGreaterThan(3);
    expect(live()).toEqual([(await store.read(clock))?.refreshToken]);
  });
});

describe("a disk that refuses a write for a moment", () => {
  it("ends no sign-in kept in a file", async () => {
    const recall = new GrantStore(dataDir, { system: undefined, slot: "recall" });
    const scope = "memory offline_access";
    const grant = await signIn({ origin: server.origin, open: browser(), scope });
    await recall.write({ ...grant, accessExpiresAt: clock + 1 });
    setRecall(dataDir, true);
    let full = false;
    const write = recall.write.bind(recall);
    recall.write = async (...args) => {
      if (full) throw Object.assign(new Error("no space left"), { code: "ENOSPC" });
      return write(...args);
    };
    const outcome = await refreshRecall({
      dataDir,
      store: recall,
      sleep: async () => {
        full = false;
      },
      fetch: async (input, init) => {
        const answer = await fetch(input, init);
        if (String(input).endsWith("/token")) full = true;
        return answer;
      },
    });
    expect([outcome, server.revoked]).toEqual(["refreshed", []]);
  });
});

describe("a wait the server asked for", () => {
  it("holds when the clock steps back a second", async () => {
    await login();
    fill(1);
    let asks = 0;
    const later = capturing(() => {
      asks += 1;
      return new Response("", { status: 429, headers: { "retry-after": "3600" } });
    });
    await send(later);
    clock -= 1000;
    expect([await send(later), asks]).toEqual(["waiting", 1]);
  });
});
