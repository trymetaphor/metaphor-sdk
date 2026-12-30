// `recall allow` as sign-in B, while sign-in A's brief and carried lines sit in the cache. A
// session that starts, or a prompt that runs, while allow writes B to the store must not get
// A's lines. Every request must go to localhost.

import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { refreshBrief } from "../src/brief.ts";
import { CLAUDE_CODE, type Grant, GrantStore, type SessionId, useHost } from "../src/core.ts";
import { setRecall } from "../src/recall.ts";
import {
  currentGrantId,
  grantIdOf,
  readBrief,
  takeCarry,
  useGrantId,
} from "../src/recall-cache.ts";
import { runRecallCommand } from "../src/recall-command.ts";
import { refreshRecall } from "../src/refresh.ts";
import { runHook } from "../src/run.ts";
import { browser, type FakeServer, fakeServer } from "./fake-server.ts";
import { ATTENDED } from "./fixtures.ts";
import { exampleGrant, keptBrief, keptCarry, SESSION } from "./recall-fixtures.ts";

const LINE_A = "- Account A secret plan: acquire Initech";
const OTHER = "5f0c1b2a-4d5e-4f60-8a7b-9c8d7e6f5a4b";

let root: string;
let dataDir: string;
let folder: string;
let serverA: FakeServer;
let serverB: FakeServer;
const hosts: string[] = [];
const realFetch = globalThis.fetch;

beforeEach(async () => {
  useHost(CLAUDE_CODE);
  hosts.length = 0;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    hosts.push(url.hostname);
    if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
      throw new Error(`asked ${url.hostname}: only localhost may be reached`);
    }
    return realFetch(input, init);
  }) as typeof fetch;
  root = realpathSync(mkdtempSync(join(tmpdir(), "adv-allow-")));
  dataDir = join(root, "data");
  folder = join(root, "code", "a");
  mkdirSync(folder, { recursive: true });
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  serverA = await fakeServer();
  serverB = await fakeServer();
  setRecall(dataDir, true);
});

afterEach(async () => {
  globalThis.fetch = realFetch;
  await serverA.close();
  await serverB.close();
  rmSync(root, { recursive: true, force: true });
  expect(hosts.length).toBeGreaterThan(0);
  expect(hosts.every((h) => h === "127.0.0.1" || h === "localhost")).toBe(true);
});

const env = (): Record<string, string> => ({ ...ATTENDED, CLAUDE_PLUGIN_DATA: dataDir });

it("a session starting during `recall allow`'s store write never shows A's brief or carry", async () => {
  const store = new GrantStore(dataDir, { system: undefined, slot: "recall" });
  const now = Date.now();
  const a = exampleGrant({
    origin: serverA.origin,
    clientId: "client-A",
    tokenEndpoint: `${serverA.origin}/auth/oauth2/token`,
    revocationEndpoint: `${serverA.origin}/auth/oauth2/revoke`,
    accessExpiresAt: now + 3_600_000,
    grantedAt: now - 60_000,
  });
  await store.write(a);
  expect(keptBrief(dataDir, grantIdOf(a), [LINE_A], now)).toBe(true);
  expect(keptCarry(dataDir, OTHER as SessionId, grantIdOf(a), [LINE_A], now)).toBe(true);

  // The store as a keychain whose write takes a moment: B is kept (and the signed-in marker
  // with it) before allow goes on. Another process's SessionStart and prompt run then.
  let shown = "";
  let carried: string[] = [];
  let storeHeld: Grant | undefined;
  const racing = {
    read: (at: number) => store.read(at),
    readAll: (at: number) => store.readAll(at),
    refused: (at: number) => store.refused(at),
    spent: (at: number) => store.spent(at),
    remove: () => store.remove(),
    ended: () => store.ended(),
    notedFor: () => store.notedFor(),
    unmarkEnded: () => store.unmarkEnded(),
    get kind() {
      return store.kind;
    },
    write: async (grant: Grant) => {
      const kind = await store.write(grant);
      storeHeld = await store.read(Date.now());
      shown =
        (await runHook(
          JSON.stringify({
            session_id: SESSION,
            cwd: folder,
            hook_event_name: "SessionStart",
            source: "startup",
          }),
          env(),
          { home: root, now: Date.now(), recallStore: store, origin: serverB.origin },
        )) ?? "";
      carried = takeCarry(dataDir, OTHER as SessionId, Date.now());
      return kind;
    },
  } as unknown as GrantStore;

  await runRecallCommand(["allow"], {
    dataDir,
    store: racing,
    origin: serverB.origin,
    open: browser(),
    startRefresh: () => {},
  });
  expect(storeHeld?.origin).toBe(serverB.origin);
  expect(currentGrantId(dataDir)).toBe(grantIdOf((await store.read(Date.now())) as Grant));
  // Intent: A's lines never appear in a session whose sign-in is B.
  expect(shown).not.toContain(LINE_A);
  expect(carried).not.toContain(LINE_A);
});

it("A's brief, kept across a sign-out the fetch's store read missed, never reaches B's session during allow", async () => {
  const store = new GrantStore(dataDir, { system: undefined, slot: "recall" });
  const now = Date.now();
  const a = exampleGrant({
    origin: serverA.origin,
    clientId: "client-A",
    tokenEndpoint: `${serverA.origin}/auth/oauth2/token`,
    revocationEndpoint: `${serverA.origin}/auth/oauth2/revoke`,
    accessExpiresAt: now + 5 * 60 * 1000,
    grantedAt: now - 60 * 60 * 1000,
  });
  await store.write(a);
  useGrantId(dataDir, grantIdOf(a));

  // A's background brief fetch. Its second store read (the check before keeping) was taken just
  // before the refresher signed recall out, and comes back after; its last read finds the
  // keychain locked ("unknown").
  let reads = 0;
  const briefStore = {
    read: async (at: number) => {
      reads += 1;
      if (reads === 1) return store.read(at);
      if (reads === 2) {
        const seen = await store.read(at);
        serverA.refuseRefresh = true;
        expect(await refreshRecall({ dataDir, store })).toBe("signed-out");
        serverA.refuseRefresh = false;
        return seen;
      }
      throw new Error("keychain locked");
    },
  } as unknown as GrantStore;
  const briefFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    hosts.push(url.hostname);
    if (url.hostname !== "127.0.0.1") throw new Error(`asked ${url.hostname}`);
    if (url.pathname === "/recall/brief") return Response.json({ lines: [LINE_A] });
    return realFetch(input, init);
  }) as typeof fetch;
  await refreshBrief({
    dataDir,
    env: env(),
    now,
    store: briefStore,
    origin: serverA.origin,
    fetch: briefFetch,
    startRefresh: () => {},
  });
  // The state the window opens on: signed out, yet A noted again and its brief kept.
  expect(await store.read(Date.now())).toBeUndefined();
  expect(currentGrantId(dataDir)).toBe(grantIdOf(a));
  expect(readBrief(dataDir, Date.now())?.lines).toEqual([LINE_A]);

  let shown = "";
  const racing = {
    read: (at: number) => store.read(at),
    readAll: (at: number) => store.readAll(at),
    refused: (at: number) => store.refused(at),
    spent: (at: number) => store.spent(at),
    remove: () => store.remove(),
    ended: () => store.ended(),
    notedFor: () => store.notedFor(),
    unmarkEnded: () => store.unmarkEnded(),
    write: async (grant: Grant) => {
      const kind = await store.write(grant);
      shown =
        (await runHook(
          JSON.stringify({
            session_id: SESSION,
            cwd: folder,
            hook_event_name: "SessionStart",
            source: "startup",
          }),
          env(),
          { home: root, now: Date.now(), recallStore: store, origin: serverA.origin },
        )) ?? "";
      return kind;
    },
  } as unknown as GrantStore;
  await runRecallCommand(["allow"], {
    dataDir,
    store: racing,
    origin: serverA.origin,
    open: browser(),
    startRefresh: () => {},
  });
  const b = (await store.read(Date.now())) as Grant;
  expect(grantIdOf(b)).not.toBe(grantIdOf(a));
  expect(shown).not.toContain(LINE_A);
});
