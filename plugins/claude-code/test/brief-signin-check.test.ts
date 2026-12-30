// A check of who is signed in that the store can't answer, in time or at all, is not a sign-in
// change: it never removes the sign-in the cache serves, so that person's briefs are kept again.
// And a late recall under an earlier sign-in never takes the cache from a newer one, so the
// brief that sign-in's `recall allow` kept stays. Every request goes through `localOnly`, which
// throws for any host but localhost; the fake answers in-process, so nothing leaves this machine.

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { refreshBrief } from "../src/brief.ts";
import { CLAUDE_CODE, type Grant, GrantStore, type SessionId, useHost } from "../src/core.ts";
import { setRecall } from "../src/recall.ts";
import {
  clearRecallContent,
  currentGrantId,
  grantIdOf,
  readBrief,
  useGrantId,
} from "../src/recall-cache.ts";
import { claimLate, dropLate, runLate } from "../src/recall-late.ts";
import { exampleGrant, NOW, recallAnswer, SESSION } from "./recall-fixtures.ts";

const ORIGIN = "http://127.0.0.1:9";
const LINE_A = "- Account A secret plan: acquire Initech";
const LINE_B = "- Account B note: renew the TLS certificate";

let root: string;
let dataDir: string;
let store: GrantStore;
const hosts: string[] = [];

const localOnly = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  hosts.push(url.hostname);
  if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
    throw new Error(`A test asked ${url.hostname}: only localhost may be reached`);
  }
  const auth = new Headers(init?.headers).get("authorization") ?? "";
  const b = auth.endsWith("at-B");
  if (url.pathname === "/recall/brief") return Response.json({ lines: [b ? LINE_B : LINE_A] });
  if (url.pathname === "/mcp") return recallAnswer(b ? LINE_B : LINE_A);
  return new Response("", { status: 404 });
}) as typeof fetch;

beforeEach(() => {
  useHost(CLAUDE_CODE);
  root = realpathSync(mkdtempSync(join(tmpdir(), "plugin-break-signin-")));
  dataDir = join(root, "data");
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  setRecall(dataDir, true);
  writeFileSync(join(dataDir, "recall-sign-in"), "", { mode: 0o600 });
  store = new GrantStore(dataDir, { system: undefined, slot: "recall" });
  hosts.length = 0;
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  expect(hosts.every((h) => h === "127.0.0.1")).toBe(true);
});

const env = (): Record<string, string> => ({ CLAUDE_PLUGIN_DATA: dataDir });
const grants = () => ({
  a: exampleGrant({
    origin: ORIGIN,
    clientId: "client-A",
    grantedAt: NOW - 60_000,
    accessToken: "at-A",
  }),
  b: exampleGrant({
    origin: ORIGIN,
    clientId: "client-B",
    grantedAt: NOW - 1000,
    accessToken: "at-B",
  }),
});
const brief = (s: GrantStore, at: number, maxMs?: number) =>
  refreshBrief({
    dataDir,
    env: env(),
    now: at,
    store: s,
    origin: ORIGIN,
    fetch: localOnly,
    startRefresh: () => {},
    ...(maxMs === undefined ? {} : { maxMs }),
  });

it("keeps the sign-in, and its briefs, when the last store read outlasts the cap", async () => {
  const { a } = grants();
  await store.write(a);
  useGrantId(dataDir, grantIdOf(a)); // `recall allow`
  let reads = 0;
  const slow = {
    read: async (at: number): Promise<Grant | undefined> => {
      reads += 1;
      // The final stillSignedIn read outlasts the cap (recall allow's is 5 s; 200 ms here).
      if (reads === 3) await new Promise((r) => setTimeout(r, 400));
      return store.read(at);
    },
  } as unknown as GrantStore;
  expect(await brief(slow, NOW, 200)).toBe("kept");
  // A is still signed in; later background refreshes all read the store fine.
  const later: string[] = [];
  for (let i = 1; i <= 3; i += 1) later.push(await brief(store, NOW + i * 600_000));
  expect(later).toEqual(["kept", "kept", "kept"]);
});

it("never lets an earlier sign-in's late recall take the cache, or the brief, from a newer one", async () => {
  const { a, b } = grants();
  await store.write(a);
  useGrantId(dataDir, grantIdOf(a));
  const S = SESSION as SessionId;
  const token = claimLate(dataDir, S);
  if (token === undefined) throw new Error("no token");
  let reads = 0;
  let bOutcome = "";
  const racing = {
    read: async (at: number): Promise<Grant | undefined> => {
      reads += 1;
      if (reads === 2) {
        // stillSignedIn's keychain read is in flight: B's `recall allow` runs to the end.
        await store.write(b);
        clearRecallContent(dataDir);
        dropLate(dataDir);
        useGrantId(dataDir, grantIdOf(b));
        bOutcome = await brief(store, NOW + 100, 5000);
        return a; // A's read, late
      }
      return store.read(at);
    },
  } as unknown as GrantStore;
  const late = await runLate(
    { session: S, question: "What is the plan?", token },
    {
      dataDir,
      env: env(),
      now: NOW,
      fetch: localOnly,
      store: racing,
      origin: ORIGIN,
      startRefresh: () => {},
      clock: () => NOW,
      allowed: () => true,
      checkMs: 10_000,
    },
  );
  expect(late).toBe("replaced");
  expect(bOutcome).toBe("kept");
  expect(currentGrantId(dataDir)).toBe(grantIdOf(b));
  expect(readBrief(dataDir, NOW + 1000)?.lines).toEqual([LINE_B]);
  // B stays signed in; its background refreshes every session after.
  const later: string[] = [];
  for (let i = 1; i <= 3; i += 1) later.push(await brief(store, NOW + i * 600_000));
  expect(later).toEqual(["kept", "kept", "kept"]);
});

it("keeps the sign-in, and its briefs, when a late recall's last store read fails", async () => {
  const { a } = grants();
  await store.write(a);
  useGrantId(dataDir, grantIdOf(a));
  const S = SESSION as SessionId;
  const token = claimLate(dataDir, S);
  if (token === undefined) throw new Error("no token");
  let reads = 0;
  const flaky = {
    read: async (at: number): Promise<Grant | undefined> => {
      reads += 1;
      // The final stillSignedIn: the keychain is locked for a moment.
      if (reads === 3) throw new Error("keychain locked");
      return store.read(at);
    },
  } as unknown as GrantStore;
  const late = await runLate(
    { session: S, question: "What is the plan?", token },
    {
      dataDir,
      env: env(),
      now: NOW,
      fetch: localOnly,
      store: flaky,
      origin: ORIGIN,
      startRefresh: () => {},
      clock: () => NOW,
      allowed: () => true,
      checkMs: 10_000,
    },
  );
  expect(late).toBe("kept");
  const later: string[] = [];
  for (let i = 1; i <= 3; i += 1) later.push(await brief(store, NOW + i * 600_000));
  expect(later).toEqual(["kept", "kept", "kept"]);
});

it("never clears the brief a newer sign-in kept when an earlier one's late recall ends", async () => {
  const { a, b } = grants();
  await store.write(a);
  useGrantId(dataDir, grantIdOf(a));
  const S = SESSION as SessionId;
  const token = claimLate(dataDir, S);
  if (token === undefined) throw new Error("No claim");
  let reads = 0;
  let bOutcome = "";
  const racing = {
    read: async (at: number): Promise<Grant | undefined> => {
      reads += 1;
      if (reads === 3) {
        // A's lines are kept; its last store read is in flight as B's `recall allow` runs.
        await store.write(b);
        clearRecallContent(dataDir);
        useGrantId(dataDir, grantIdOf(b));
        bOutcome = await brief(store, NOW + 100, 5000);
      }
      return store.read(at);
    },
  } as unknown as GrantStore;
  const late = await runLate(
    { session: S, question: "What is the plan?", token },
    {
      dataDir,
      env: env(),
      now: NOW,
      fetch: localOnly,
      store: racing,
      origin: ORIGIN,
      startRefresh: () => {},
      clock: () => NOW,
      allowed: () => true,
      checkMs: 10_000,
    },
  );
  expect(reads).toBeGreaterThanOrEqual(3);
  expect(late).toBe("replaced");
  expect(bOutcome).toBe("kept");
  expect(currentGrantId(dataDir)).toBe(grantIdOf(b));
  expect(readBrief(dataDir, NOW + 1000)?.lines).toEqual([LINE_B]);
});
