// One Allow, three grants (src/one-allow.ts): the page is asked for once, each grant holds only
// its own scope, and the three are kept together or not at all.

import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { connectCapture, disconnectCapture } from "../src/account.ts";
import { setCapture } from "../src/capture.ts";
import { TOOLS_LOCK } from "../src/grant-locks.ts";
import { CLAUDE_CODE, useHost } from "../src/host.ts";
import { CAPTURE_NAMESPACE, isTurnKey, uuidV5 } from "../src/keys.ts";
import { ALL_SCOPE, connectAll, type Grants, keepAll, signInAll } from "../src/one-allow.ts";
import { readControls, signedIn } from "../src/policy.ts";
import { RECALL_LOCK, recallOn } from "../src/recall.ts";
import { currentGrantId, grantIdOf, readBrief } from "../src/recall-cache.ts";
import { runRecallCommand } from "../src/recall-command.ts";
import { LOCK_FILE, runSender, takeLock } from "../src/sender.ts";
import { signInMark } from "../src/signed-in-since.ts";
import { COUNTS_FILE, type SpooledTurn, spool, spooled } from "../src/spool.ts";
import {
  type Backend,
  type Grant,
  GrantStore,
  recallSignedIn,
  type Slot,
} from "../src/token-store.ts";
import { browser, type FakeServer, fakeServer } from "./fake-server.ts";
import { keptBrief } from "./recall-fixtures.ts";

const SLOTS: readonly Slot[] = ["tools", "recall", "capture"];

let root: string;
let dataDir: string;
let server: FakeServer;

beforeEach(async () => {
  useHost(CLAUDE_CODE);
  root = realpathSync(mkdtempSync(join(tmpdir(), "plugin-one-allow-")));
  dataDir = join(root, "data");
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  server = await fakeServer();
});

afterEach(async () => {
  await server.close();
  rmSync(root, { recursive: true, force: true });
});

/** A keychain in memory for each slot, which can refuse a write or a read. */
function keychains() {
  const kept = new Map<Slot, string>();
  const refuseWrite = new Set<Slot>();
  const locked = new Set<Slot>();
  const backend = (slot: Slot): Backend => ({
    kind: "keychain",
    async read() {
      if (locked.has(slot)) return { status: "unreadable" };
      const record = kept.get(slot);
      return record === undefined ? { status: "missing" } : { status: "kept", record };
    },
    async write(record) {
      if (refuseWrite.has(slot)) return false;
      kept.set(slot, record);
      return true;
    },
    async remove() {
      kept.delete(slot);
    },
  });
  const storeOf = (slot: Slot) => new GrantStore(dataDir, { system: backend(slot), slot });
  const read = async (): Promise<Partial<Record<Slot, string>>> => {
    const found: Partial<Record<Slot, string>> = {};
    for (const slot of SLOTS) {
      const grant = await storeOf(slot).read(Date.now());
      if (grant !== undefined) found[slot] = grant.refreshToken;
    }
    return found;
  };
  return { kept, refuseWrite, locked, storeOf, read };
}

/** `real` with some of its methods replaced. */
const standIn = (real: GrantStore, part: Partial<GrantStore>): GrantStore =>
  Object.assign(Object.create(GrantStore.prototype) as GrantStore, {
    dataDir: real.dataDir,
    slot: real.slot,
    entryFor: (id: string) => real.entryFor(id),
    read: (now: number) => real.read(now),
    readAll: (now: number) => real.readAll(now),
    write: (grant: Grant, held?: () => boolean, before?: Parameters<GrantStore["write"]>[2]) =>
      real.write(grant, held, before),
    remove: (held?: () => boolean) => real.remove(held),
    removeSurely: (now: number, held?: () => boolean) => real.removeSurely(now, held),
    removeEnded: (grant: Grant) => real.removeEnded(grant),
    ended: () => real.ended(),
    markEnded: () => real.markEnded(),
    unmarkEnded: () => real.unmarkEnded(),
    ...part,
  });

const options = () => ({ origin: server.origin, open: browser() });
const scopeOf = (grant: Grant | undefined): string | undefined =>
  grant === undefined ? undefined : server.scopes.get(grant.refreshToken);
const refreshTokens = (): string[] => server.issued.map((pair) => pair.refreshToken);

describe("signing in once for everything", () => {
  it("shows one page, then gets a grant for each thing with only its own scope", async () => {
    let opened = 0;
    const grants = await signInAll({
      origin: server.origin,
      open: async (url) => {
        opened += 1;
        await browser()(url);
      },
    });
    expect(opened).toBe(1);
    expect(scopeOf(grants.tools)).toBe("memory offline_access");
    expect(scopeOf(grants.recall)).toBe("memory recall offline_access");
    expect(scopeOf(grants.capture)).toBe("capture offline_access");
    expect(server.requests.filter((line) => line.endsWith("/register"))).toHaveLength(1);
    expect(server.authorizeUrls.map((url) => url.searchParams.get("prompt"))).toEqual([
      null,
      "none",
      "none",
      "none",
    ]);
    expect(server.authorizeUrls[0]?.searchParams.get("scope")).toBe(ALL_SCOPE);
    // The page's own code is never swapped, so no grant holds everything.
    expect(server.issued).toHaveLength(3);
  });

  it("gives each request its own state and challenge", async () => {
    await signInAll(options());
    for (const name of ["state", "code_challenge"]) {
      const values = server.authorizeUrls.map((url) => url.searchParams.get(name));
      expect(new Set(values).size).toBe(4);
    }
  });

  it("gets no grant for what the person left off", async () => {
    server.leftOff = ["recall"];
    const noRecall = await signInAll(options());
    expect(noRecall.recall).toBeUndefined();
    expect(scopeOf(noRecall.capture)).toBe("capture offline_access");
    server.leftOff = ["recall", "capture"];
    const toolsOnly = await signInAll(options());
    expect(Object.keys(toolsOnly)).toEqual(["tools"]);
  });

  it("gets nothing when the person says no, or leaves the memory tools out", async () => {
    server.sayNo = true;
    await expect(signInAll(options())).rejects.toThrow("consent-refused");
    server.sayNo = false;
    server.leftOff = ["memory"];
    await expect(signInAll(options())).rejects.toThrow("consent-refused");
    expect(server.issued).toEqual([]);
  });

  it("says so when the server is one from before the recall scope", async () => {
    server.beforeRecall = true;
    let opened = false;
    const signingIn = signInAll({
      origin: server.origin,
      open: async () => {
        opened = true;
      },
    });
    await expect(signingIn).rejects.toThrow("scope-not-served");
    expect(opened).toBe(false);
  });

  it("says so when an older server took the registration but refuses the request", async () => {
    const signingIn = signInAll({
      origin: server.origin,
      open: async (url) => {
        server.beforeRecall = true;
        await browser()(url);
      },
    });
    await expect(signingIn).rejects.toThrow("scope-not-served");
    expect(server.issued).toEqual([]);
  });

  it("revokes what it got when a later grant fails", async () => {
    server.refuseSwap = 3;
    await expect(signInAll(options())).rejects.toThrow("exchange-refused");
    expect(server.issued).toHaveLength(2);
    expect(server.revoked.toSorted()).toEqual(refreshTokens().toSorted());
  });

  it("refuses a grant that came back without its scope", async () => {
    server.grantScope = "memory offline_access";
    await expect(signInAll(options())).rejects.toThrow("recall-not-granted");
    // Neither is kept, so both are revoked: the one it had, and the one it refused.
    expect(server.issued).toHaveLength(2);
    expect(server.revoked.toSorted()).toEqual(refreshTokens().toSorted());
  });

  it("takes no answer to an earlier request again", async () => {
    const statuses: number[] = [];
    await signInAll({
      origin: server.origin,
      open: async (url) => {
        const page = await fetch(url, { redirect: "manual" });
        const callback = page.headers.get("location");
        if (callback === null) throw new Error("no callback");
        // The page's answer moves on to the first grant: the same answer again is refused.
        const answer = await fetch(callback, { redirect: "manual" });
        const again = await fetch(callback, { redirect: "manual" });
        statuses.push(answer.status, again.status);
        const next = answer.headers.get("location");
        if (next === null) throw new Error("no next address");
        await fetch(next);
      },
    });
    expect(statuses).toEqual([302, 400]);
  });
});

describe("keeping the grants together", () => {
  it("keeps each in its own place, and turns nothing on", async () => {
    const chains = keychains();
    const grants = await connectAll(dataDir, { ...options(), storeOf: chains.storeOf });
    expect(await chains.read()).toEqual({
      tools: grants.tools?.refreshToken,
      recall: grants.recall?.refreshToken,
      capture: grants.capture?.refreshToken,
    });
    expect(recallSignedIn(dataDir)).toBe(true);
    expect(signedIn(dataDir)).toBe(true);
    expect(recallOn(dataDir)).toBe(false);
    expect(readControls(dataDir).on).toBe(false);
    expect(server.revoked).toEqual([]);
  });

  it("revokes the grants it replaces, once the new ones are kept", async () => {
    const chains = keychains();
    await connectAll(dataDir, { ...options(), storeOf: chains.storeOf });
    const old = refreshTokens();
    const next = await connectAll(dataDir, { ...options(), storeOf: chains.storeOf });
    expect(server.revoked.toSorted()).toEqual(old.toSorted());
    expect((await chains.read()).tools).toBe(next.tools?.refreshToken);
  });

  it("ends the old grant of a thing the person left off, which may be another person's", async () => {
    const chains = keychains();
    await connectAll(dataDir, { ...options(), storeOf: chains.storeOf });
    const old = refreshTokens();
    server.leftOff = ["capture"];
    await connectAll(dataDir, { ...options(), storeOf: chains.storeOf });
    expect(Object.keys(await chains.read()).toSorted()).toEqual(["recall", "tools"]);
    expect(server.revoked.toSorted()).toEqual(old.toSorted());
  });

  it("ends every old grant before it keeps the first new one", async () => {
    const chains = keychains();
    await connectAll(dataDir, { ...options(), storeOf: chains.storeOf });
    const old = refreshTokens();
    const at: { kept: string[]; revoked: string[] }[] = [];
    const storeOf = (slot: Slot) =>
      standIn(chains.storeOf(slot), {
        write: async (grant: Grant) => {
          at.push({ kept: Object.values(await chains.read()), revoked: [...server.revoked] });
          return chains.storeOf(slot).write(grant);
        },
      });
    await connectAll(dataDir, { ...options(), storeOf });
    expect(at).toHaveLength(3);
    for (const { kept, revoked } of at) {
      for (const each of old) {
        expect(kept).not.toContain(each);
        expect(revoked).toContain(each);
      }
    }
  });

  it.each(SLOTS)("keeps none when the %s grant can't be kept", async (slot) => {
    const chains = keychains();
    chains.refuseWrite.add(slot);
    await expect(connectAll(dataDir, { ...options(), storeOf: chains.storeOf })).rejects.toThrow(
      "keychain-refused",
    );
    expect(await chains.read()).toEqual({});
    expect(recallSignedIn(dataDir)).toBe(false);
    expect(signedIn(dataDir)).toBe(false);
    expect(currentGrantId(dataDir)).toBeUndefined();
    expect(server.revoked.toSorted()).toEqual(refreshTokens().toSorted());
  });

  it("leaves the machine signed out, with nothing live, when a new grant can't be kept", async () => {
    const chains = keychains();
    await connectAll(dataDir, { ...options(), storeOf: chains.storeOf });
    chains.refuseWrite.add("capture");
    await expect(
      connectAll(dataDir, { ...options(), storeOf: chains.storeOf }),
    ).rejects.toMatchObject({ code: "signed-out" });
    expect(await chains.read()).toEqual({});
    expect(server.revoked.toSorted()).toEqual(refreshTokens().toSorted());
  });

  it("keeps no new grant beside an old one that isn't known to be gone", async () => {
    const chains = keychains();
    await connectAll(dataDir, { ...options(), storeOf: chains.storeOf });
    // As macOS does when the keychain locks: the delete fails and says nothing.
    const storeOf = (slot: Slot) =>
      standIn(
        chains.storeOf(slot),
        slot === "tools" ? { remove: async () => true, removeSurely: async () => false } : {},
      );
    await expect(connectAll(dataDir, { ...options(), storeOf })).rejects.toMatchObject({
      code: "signed-out",
    });
    // What is left opens nothing, and isn't given out.
    expect([...chains.kept.keys()]).toEqual(["tools"]);
    expect(await chains.read()).toEqual({});
    expect(server.revoked.toSorted()).toEqual(refreshTokens().toSorted());
  });

  it("changes nothing when the keychain locks while the page is open", async () => {
    const chains = keychains();
    const first = await connectAll(dataDir, { ...options(), storeOf: chains.storeOf });
    const grants = await signInAll(options());
    chains.locked.add("tools");
    await expect(keepAll(dataDir, grants, { storeOf: chains.storeOf })).rejects.toThrow(
      "keychain-locked",
    );
    chains.locked.clear();
    expect(await chains.read()).toEqual({
      tools: first.tools?.refreshToken,
      recall: first.recall?.refreshToken,
      capture: first.capture?.refreshToken,
    });
    expect(server.revoked).not.toContain(first.tools?.refreshToken);
  });

  it("never opens the browser while a kept grant can't be read", async () => {
    const chains = keychains();
    chains.locked.add("recall");
    await expect(connectAll(dataDir, { ...options(), storeOf: chains.storeOf })).rejects.toThrow(
      "keychain-locked",
    );
    expect(server.requests).toEqual([]);
  });

  it("works on a data folder nothing has made yet", async () => {
    dataDir = join(root, "new", "data");
    const chains = keychains();
    await connectAll(dataDir, { ...options(), storeOf: chains.storeOf });
    expect(Object.keys(await chains.read()).toSorted()).toEqual(["capture", "recall", "tools"]);
  });

  describe("beside another command that signs in or out at the same time", () => {
    /** The grants still live on the server that nothing here holds. */
    const orphans = async (chains: ReturnType<typeof keychains>): Promise<string[]> => {
      const kept = Object.values(await chains.read());
      return refreshTokens().filter(
        (each) => !server.revoked.includes(each) && !kept.includes(each),
      );
    };

    it("keeps no grant from a `recall allow` that setup overtook", async () => {
      const chains = keychains();
      let setUp: Grants | undefined;
      const text = await runRecallCommand(["allow"], {
        dataDir,
        store: chains.storeOf("recall"),
        origin: server.origin,
        open: async (url) => {
          setUp = await connectAll(dataDir, { ...options(), storeOf: chains.storeOf });
          await browser()(url);
        },
      });
      expect(text).toContain("nothing has changed here");
      expect(server.issued).toHaveLength(4);
      expect((await chains.read()).recall).toBe(setUp?.recall?.refreshToken);
      expect(await orphans(chains)).toEqual([]);
    });

    it("keeps no grant from capture's own sign-in that setup overtook", async () => {
      const chains = keychains();
      let setUp: Grants | undefined;
      await expect(
        connectCapture(dataDir, {
          origin: server.origin,
          store: chains.storeOf("capture"),
          open: async (url) => {
            setUp = await connectAll(dataDir, { ...options(), storeOf: chains.storeOf });
            await browser()(url);
          },
        }),
      ).rejects.toMatchObject({ code: "sign-in-replaced" });
      expect(server.issued).toHaveLength(4);
      expect((await chains.read()).capture).toBe(setUp?.capture?.refreshToken);
      expect(await orphans(chains)).toEqual([]);
    });

    it("waits for an off that is ending the last sign-in, and leaves nothing live unheld", async () => {
      const chains = keychains();
      await connectAll(dataDir, { ...options(), storeOf: chains.storeOf });
      let next: ReturnType<typeof connectAll> | undefined;
      await disconnectCapture(dataDir, {
        store: chains.storeOf("capture"),
        // As the off revokes the grant it read, a setup has begun.
        fetch: async (input, init) => {
          if (next === undefined && String(input).endsWith("/revoke")) {
            next = connectAll(dataDir, { ...options(), storeOf: chains.storeOf });
          }
          return fetch(input, init);
        },
      });
      const setUp = await next;
      expect((await chains.read()).capture).toBe(setUp?.capture?.refreshToken);
      expect(await orphans(chains)).toEqual([]);
    });
  });

  describe("turns typed under the last sign-in and not sent yet", () => {
    const turn = (n: number, text: string): SpooledTurn => {
      const key = uuidV5(CAPTURE_NAMESPACE, `one allow turn ${n}`);
      if (!isTurnKey(key)) throw new Error("not a key");
      const under = signInMark(dataDir);
      return { key, role: "user", text, at: Date.now(), ...(under === undefined ? {} : { under }) };
    };
    const send = (store: GrantStore) =>
      runSender({
        origin: server.origin,
        dataDir,
        store,
        sleep: async () => {},
        random: () => 0.5,
      });
    const sent = (): string[] => [...server.kept.values()].map(({ text }) => text);

    it("never reach another person who signs in on the same machine", async () => {
      const chains = keychains();
      await connectAll(dataDir, { ...options(), storeOf: chains.storeOf });
      setCapture(dataDir, true);
      // Ada's turns do go to Ada while she is the one signed in.
      spool(dataDir, turn(1, "Ada's first turn"));
      await send(chains.storeOf("capture"));
      expect(sent()).toEqual(["Ada's first turn"]);
      server.kept.clear();

      spool(dataDir, turn(2, "Ada's unsent turn"));
      await connectAll(dataDir, { ...options(), storeOf: chains.storeOf });
      spool(dataDir, turn(3, "Ben's turn"));
      await send(chains.storeOf("capture"));
      expect(sent()).toEqual(["Ben's turn"]);
    });

    it("stop the new sign-in when they can't be deleted, before anything is ended", async () => {
      const chains = keychains();
      const first = await connectAll(dataDir, { ...options(), storeOf: chains.storeOf });
      const grants = await signInAll(options());
      const before = await chains.read();
      const mark = signInMark(dataDir);
      // A folder where the counts file goes is one thing the delete can't remove.
      mkdirSync(join(dataDir, COUNTS_FILE));
      await expect(keepAll(dataDir, grants, { storeOf: chains.storeOf })).rejects.toMatchObject({
        code: "unsent-not-deleted",
      });
      expect(await chains.read()).toEqual(before);
      expect(signInMark(dataDir)).toBe(mark);
      expect(server.revoked).toContain(grants.capture?.refreshToken);
      expect(server.revoked).not.toContain(first.capture?.refreshToken);
    });

    it("go even when the person left capture off", async () => {
      const chains = keychains();
      await connectAll(dataDir, { ...options(), storeOf: chains.storeOf });
      spool(dataDir, turn(5, "Ada's turn"));
      server.leftOff = ["capture"];
      await connectAll(dataDir, { ...options(), storeOf: chains.storeOf });
      expect(spooled(dataDir)).toHaveLength(0);
    });
  });

  it("drops the lines kept for the last sign-in", async () => {
    const chains = keychains();
    const first = await connectAll(dataDir, { ...options(), storeOf: chains.storeOf });
    if (first.recall === undefined) throw new Error("no recall grant");
    keptBrief(dataDir, grantIdOf(first.recall), ["- A line of the last sign-in"], Date.now());
    expect(readBrief(dataDir, Date.now())).toBeDefined();
    const next = await connectAll(dataDir, {
      ...options(),
      storeOf: chains.storeOf,
      now: () => Date.now() + 1000,
    });
    expect(readBrief(dataDir, Date.now())).toBeUndefined();
    if (next.recall === undefined) throw new Error("no recall grant");
    expect(currentGrantId(dataDir)).toBe(grantIdOf(next.recall));
  });

  it.each([TOOLS_LOCK, RECALL_LOCK, LOCK_FILE])(
    "keeps none, and holds no lock, while %s stays held",
    async (name) => {
      const chains = keychains();
      const held = takeLock(dataDir, Date.now(), name);
      if (held === undefined) throw new Error("no lock");
      let time = Date.now();
      const grants = await signInAll(options());
      await expect(
        keepAll(dataDir, grants, {
          storeOf: chains.storeOf,
          now: () => time,
          sleep: async (ms) => {
            time += ms * 50;
          },
        }),
      ).rejects.toThrow("sign-in-busy");
      expect(await chains.read()).toEqual({});
      expect(server.revoked.toSorted()).toEqual(refreshTokens().toSorted());
      held.release();
      for (const each of [TOOLS_LOCK, RECALL_LOCK, LOCK_FILE]) {
        const free = takeLock(dataDir, Date.now(), each);
        expect(free, each).toBeDefined();
        free?.release();
      }
    },
  );
});
