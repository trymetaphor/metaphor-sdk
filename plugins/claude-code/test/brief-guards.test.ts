// The guards that keep one sign-in's brief and notes from another's, and a forget's from coming
// back: each test below fails when its guard is taken out.
// Every request must go to localhost (localOnly): no test here may reach production.

import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { refreshBrief } from "../src/brief.ts";
import { CLAUDE_CODE, type Grant, GrantStore, useHost } from "../src/core.ts";
import { RECALL_CACHE_DIR, setRecall } from "../src/recall.ts";
import {
  BRIEF_DIR,
  BRIEF_FAILED_FILE,
  clearRecallContent,
  currentGrantId,
  grantIdOf,
  noteSaysWhy,
  putBrief,
  readBrief,
  saysWhy,
  useGrantId,
} from "../src/recall-cache.ts";
import { forgotten } from "../src/recall-late.ts";
import { ATTENDED } from "./fixtures.ts";
import { exampleGrant, heldMark, NOW } from "./recall-fixtures.ts";

const ORIGIN = "http://127.0.0.1:9";
let root: string;
let dataDir: string;
let store: GrantStore;
const hosts: string[] = [];

beforeEach(() => {
  useHost(CLAUDE_CODE);
  root = realpathSync(mkdtempSync(join(tmpdir(), "plugin-zh-probe-")));
  dataDir = join(root, "data");
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  setRecall(dataDir, true);
  writeFileSync(join(dataDir, "recall-signed-in"), "", { mode: 0o600 });
  store = new GrantStore(dataDir, { system: undefined, slot: "recall" });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  expect(hosts.every((h) => h === "127.0.0.1")).toBe(true);
});

/** A local-only fetch: `answer` runs as the request is in flight and gives the reply. */
function localOnly(answer: () => Promise<Response> | Response): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    hosts.push(url.hostname);
    if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
      throw new Error(`A test asked ${url.hostname}: only localhost may be reached`);
    }
    return await answer();
  }) as typeof fetch;
}

const A = (): Grant =>
  exampleGrant({ origin: ORIGIN, clientId: "client-A", grantedAt: NOW - 60_000 });
const B = (): Grant =>
  exampleGrant({ origin: ORIGIN, clientId: "client-B", grantedAt: NOW - 1000 });
const ctx = { env: { ...ATTENDED }, now: NOW, origin: ORIGIN, startRefresh: () => {} };

it("a failed fetch under the noted sign-in leaves no note once the person forgets", async () => {
  await store.write(A());
  useGrantId(dataDir, grantIdOf(A()));
  await refreshBrief({
    ...ctx,
    dataDir,
    store,
    fetch: localOnly(() => {
      forgotten(dataDir);
      return new Response("{}", { status: 500 });
    }),
  });
  expect(existsSync(join(dataDir, RECALL_CACHE_DIR, BRIEF_DIR, BRIEF_FAILED_FILE))).toBe(false);
});

it("A's late user-erased answer leaves the brief B's recall allow kept", async () => {
  await store.write(A());
  useGrantId(dataDir, grantIdOf(A()));
  await refreshBrief({
    ...ctx,
    dataDir,
    store,
    fetch: localOnly(async () => {
      // B's `recall allow` runs to the end as A's fetch is in flight.
      await store.write(B());
      clearRecallContent(dataDir);
      useGrantId(dataDir, grantIdOf(B()));
      putBrief(dataDir, grantIdOf(B()), ["- B line"], NOW, heldMark(dataDir));
      return Response.json({ error: { code: "user-erased" } }, { status: 410 });
    }),
  });
  expect(currentGrantId(dataDir)).toBe(grantIdOf(B()));
  expect(readBrief(dataDir, NOW)?.lines).toEqual(["- B line"]);
});

it("a store read that can't answer before the keep notes no sign-in and keeps nothing", async () => {
  // A 0.1.5 install: signed in as A, nothing noted.
  await store.write(A());
  let reads = 0;
  const flaky = Object.create(store) as GrantStore;
  flaky.read = async (now: number) => {
    reads += 1;
    // The read before the keep fails (keychain locked); every other read names A.
    if (reads === 2) throw new Error("keychain locked");
    return await store.read(now);
  };
  const outcome = await refreshBrief({
    ...ctx,
    dataDir,
    store: flaky,
    fetch: localOnly(() => Response.json({ lines: ["- A line"], hook_outcomes: 2 })),
  });
  expect(outcome).toBe("failed");
  expect(currentGrantId(dataDir)).toBeUndefined();
  expect(readBrief(dataDir, NOW)).toBeUndefined();
});

it("A's answer without hook_outcomes leaves B's says-why note", async () => {
  await store.write(A());
  useGrantId(dataDir, grantIdOf(A()));
  await refreshBrief({
    ...ctx,
    dataDir,
    store,
    fetch: localOnly(async () => {
      await store.write(B());
      clearRecallContent(dataDir);
      useGrantId(dataDir, grantIdOf(B()));
      noteSaysWhy(dataDir, true);
      return Response.json({ lines: ["- A line"] });
    }),
  });
  expect(saysWhy(dataDir)).toBe(true);
});

it("a forget keeps the sign-in noted and what its server reads", async () => {
  await store.write(A());
  useGrantId(dataDir, grantIdOf(A()));
  noteSaysWhy(dataDir, true);
  forgotten(dataDir);
  expect(currentGrantId(dataDir)).toBe(grantIdOf(A()));
  expect(saysWhy(dataDir)).toBe(true);
});

it("a sign-out removes a note's temp file a crash left behind", () => {
  const cache = join(dataDir, RECALL_CACHE_DIR);
  mkdirSync(cache, { recursive: true, mode: 0o700 });
  const left = join(cache, "grant-id.0123456789ab.tmp");
  writeFileSync(left, grantIdOf(A()), { mode: 0o600 });
  clearRecallContent(dataDir);
  expect(existsSync(left)).toBe(false);
});
