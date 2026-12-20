// A brief fetch under sign-in A that lands after sign-in B's `recall allow` (Reviewer H, #1163):
// it never takes the cache back to A, so B's session never shows A's lines, and its late clears
// never take the brief B's allow kept. putBrief keeps a brief only for the sign-in the cache
// serves, and only `recall allow` notes one. Steps of another process land between two of the
// fetch's steps through the mock below. Every request must go to localhost (localOnly).

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const hook = vi.hoisted(() => ({ beforePut: undefined as (() => void) | undefined }));
vi.mock("../src/recall-cache.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/recall-cache.ts")>();
  return {
    ...actual,
    putBrief: (...args: Parameters<typeof actual.putBrief>) => {
      // Another process's steps landing between servesOrNone and putBrief's own gid check.
      const run = hook.beforePut;
      hook.beforePut = undefined;
      run?.();
      return actual.putBrief(...args);
    },
  };
});

import { refreshBrief } from "../src/brief.ts";
import { CLAUDE_CODE, type Grant, GrantStore, useHost } from "../src/core.ts";
import { setRecall } from "../src/recall.ts";
import {
  briefFailedAt,
  clearRecallContent,
  currentGrantId,
  grantIdOf,
  readBrief,
  useGrantId,
} from "../src/recall-cache.ts";
import { forgotten } from "../src/recall-hook.ts";
import { dropLate } from "../src/recall-late.ts";
import { runHook } from "../src/run.ts";
import { ATTENDED } from "./fixtures.ts";
import { exampleGrant, NOW, SESSION } from "./recall-fixtures.ts";

const LINE_A = "- Account A secret plan: acquire Initech";
const LINE_B = "- Account B note: renew the TLS certificate";

let root: string;
let dataDir: string;
let folder: string;
let store: GrantStore;
let server: Server;
let origin: string;
const hosts: string[] = [];
/** Whether the server refuses sign-in A's brief, as an api that is down does. */
let refuseA = false;

const localOnly = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  hosts.push(url.hostname);
  if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
    throw new Error(`A test asked ${url.hostname}: only localhost may be reached`);
  }
  return fetch(url, init);
}) as typeof fetch;

beforeEach(async () => {
  useHost(CLAUDE_CODE);
  root = realpathSync(mkdtempSync(join(tmpdir(), "plugin-brief-reclaim-")));
  dataDir = join(root, "data");
  folder = join(root, "code", "a");
  mkdirSync(folder, { recursive: true });
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  setRecall(dataDir, true);
  writeFileSync(join(dataDir, "recall-signed-in"), "", { mode: 0o600 });
  server = createServer((req, res) => {
    const auth = String(req.headers.authorization ?? "");
    req.resume();
    req.on("end", () => {
      if (refuseA && auth.endsWith("at-A")) {
        res.writeHead(503, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { code: "unavailable", message: "Try again" } }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ lines: [auth.endsWith("at-B") ? LINE_B : LINE_A] }));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  store = new GrantStore(dataDir, { system: undefined, slot: "recall" });
});

afterEach(async () => {
  hook.beforePut = undefined;
  refuseA = false;
  await new Promise<void>((done) => server.close(() => done()));
  rmSync(root, { recursive: true, force: true });
  expect(hosts.every((h) => h === "127.0.0.1")).toBe(true);
});

const env = (): Record<string, string> => ({ ...ATTENDED, CLAUDE_PLUGIN_DATA: dataDir });

async function starts(at: number, session: string): Promise<string> {
  const out = await runHook(
    JSON.stringify({
      session_id: session,
      cwd: folder,
      hook_event_name: "SessionStart",
      source: "startup",
    }),
    env(),
    { home: root, now: at, fetch: localOnly, recallStore: store, origin },
  );
  return out ?? "";
}

const grants = () => ({
  a: exampleGrant({ origin, clientId: "client-A", grantedAt: NOW - 60_000, accessToken: "at-A" }),
  b: exampleGrant({ origin, clientId: "client-B", grantedAt: NOW - 1000, accessToken: "at-B" }),
});

it("never takes the cache back to an earlier sign-in, so B's session never shows A's brief", async () => {
  const { a, b } = grants();
  await store.write(a);
  useGrantId(dataDir, grantIdOf(a));

  let reads = 0;
  let during = "";
  let gidDuring: string | undefined;
  const racing = {
    read: async (): Promise<Grant | undefined> => {
      reads += 1;
      if (reads === 1) return a; // usableGrant
      if (reads === 2) {
        // First stillSignedIn: B's allow writes the store as A's read is in flight.
        await store.write(b);
        // B's allow then clears and notes B, landing after A's servesOrNone saw A.
        hook.beforePut = () => {
          clearRecallContent(dataDir);
          dropLate(dataDir);
          useGrantId(dataDir, grantIdOf(b));
        };
        return a;
      }
      // Final stillSignedIn, a keychain read that takes a moment: B's session starts.
      gidDuring = currentGrantId(dataDir);
      during = await starts(NOW + 2000, "5f0c1b2a-4d5e-4f60-8a7b-9c8d7e6f5a4b");
      return store.read(NOW);
    },
  } as unknown as GrantStore;

  const outcome = await refreshBrief({
    dataDir,
    env: env(),
    now: NOW,
    store: racing,
    origin,
    fetch: localOnly,
    startRefresh: () => {},
  });
  expect(outcome).toBe("failed");
  expect(gidDuring).toBe(grantIdOf(b));
  expect(during).not.toContain(LINE_A);
});

it("never clears the brief a newer sign-in's `recall allow` kept", async () => {
  const { a, b } = grants();
  await store.write(a);
  useGrantId(dataDir, grantIdOf(a));

  let reads = 0;
  let bOutcome = "";
  let bBriefBeforeClear: readonly string[] | undefined;
  const racing = {
    read: async (): Promise<Grant | undefined> => {
      reads += 1;
      if (reads <= 2) return store.read(NOW); // A is the sign-in
      // Final stillSignedIn: B's `recall allow` runs to the end as A's read is in flight.
      await store.write(b);
      clearRecallContent(dataDir);
      dropLate(dataDir);
      useGrantId(dataDir, grantIdOf(b));
      bOutcome = await refreshBrief({
        dataDir,
        env: env(),
        now: NOW + 100,
        store,
        origin,
        fetch: localOnly,
        startRefresh: () => {},
        maxMs: 5000,
      });
      bBriefBeforeClear = readBrief(dataDir, NOW + 100)?.lines;
      return store.read(NOW);
    },
  } as unknown as GrantStore;

  const outcome = await refreshBrief({
    dataDir,
    env: env(),
    now: NOW,
    store: racing,
    origin,
    fetch: localOnly,
    startRefresh: () => {},
  });
  const after = await starts(NOW + 3000, SESSION);
  expect(outcome).toBe("failed");
  expect(bOutcome).toBe("kept");
  expect(bBriefBeforeClear).toEqual([LINE_B]);
  expect(readBrief(dataDir, NOW + 3000)?.lines).toEqual([LINE_B]);
  expect(after).toContain(LINE_B);
  expect(after).not.toContain(LINE_A);
});

it("never clears, after a forget, the brief a newer sign-in kept since", async () => {
  const { a, b } = grants();
  await store.write(a);
  useGrantId(dataDir, grantIdOf(a));
  let reads = 0;
  const racing = {
    read: async (): Promise<Grant | undefined> => {
      reads += 1;
      if (reads === 2) {
        // As A's answer comes: the person forgets something, then B's `recall allow` runs to
        // the end and keeps B's brief, fetched after the forget. The store read is A's, late.
        forgotten(dataDir, NOW + 50);
        await store.write(b);
        clearRecallContent(dataDir);
        dropLate(dataDir);
        useGrantId(dataDir, grantIdOf(b));
        const kept = await refreshBrief({
          dataDir,
          env: env(),
          now: NOW + 100,
          store,
          origin,
          fetch: localOnly,
          startRefresh: () => {},
        });
        expect(kept).toBe("kept");
        return a;
      }
      return reads === 1 ? a : store.read(NOW);
    },
  } as unknown as GrantStore;
  const outcome = await refreshBrief({
    dataDir,
    env: env(),
    now: NOW,
    store: racing,
    origin,
    fetch: localOnly,
    startRefresh: () => {},
  });
  expect(outcome).toBe("failed");
  expect(readBrief(dataDir, NOW + 3000)?.lines).toEqual([LINE_B]);
});

it("never notes its failed fetch in the cache a newer sign-in's `recall allow` noted", async () => {
  const { a, b } = grants();
  await store.write(a);
  useGrantId(dataDir, grantIdOf(a));
  refuseA = true;
  let reads = 0;
  const racing = {
    read: async (): Promise<Grant | undefined> => {
      reads += 1;
      if (reads === 2) {
        // As A's refusal comes: B's `recall allow` signs in and notes B. The read is A's, late.
        await store.write(b);
        clearRecallContent(dataDir);
        dropLate(dataDir);
        useGrantId(dataDir, grantIdOf(b));
      }
      return a;
    },
  } as unknown as GrantStore;
  const outcome = await refreshBrief({
    dataDir,
    env: env(),
    now: NOW,
    store: racing,
    origin,
    fetch: localOnly,
    startRefresh: () => {},
  });
  expect(outcome).toBe("failed");
  expect(currentGrantId(dataDir)).toBe(grantIdOf(b));
  // B's first session start says its own fetch's outcome, not A's failure.
  expect(briefFailedAt(dataDir, NOW + 1000)).toBeUndefined();
});
