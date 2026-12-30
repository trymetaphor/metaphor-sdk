// A `user-erased` answer clears what the cache kept for the erased person, however it arrives:
// to a late recall, to a brief fetch with no sign-in noted, or to another process while this one
// still fetches. Every request must go to localhost (guarded); each test checks who was asked.

import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { refreshBrief } from "../src/brief.ts";
import { CLAUDE_CODE, GrantStore, type SessionId, useHost } from "../src/core.ts";
import { RECALL_CACHE_DIR, setRecall } from "../src/recall.ts";
import {
  currentGrantId,
  GRANT_ID_FILE,
  grantIdOf,
  putBrief,
  readBrief,
  takeCarry,
  useGrantId,
} from "../src/recall-cache.ts";
import { claimLate, runLate } from "../src/recall-late.ts";
import { exampleGrant, heldMark, keptCarry, mcpErased, NOW, SESSION } from "./recall-fixtures.ts";

const ORIGIN = "http://127.0.0.1:9";
const LINE = "- (due 2026-12-21) Dana needs to renew the TLS certificate by Monday";
const S = SESSION as SessionId;
let root: string;
let dataDir: string;
let store: GrantStore;
let hosts: string[];
let handler: (path: string) => Promise<Response> | Response;

const guarded = (async (input: string | URL | Request) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  hosts.push(url.hostname);
  if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
    throw new Error(`A test asked ${url.hostname}: only localhost may be reached`);
  }
  return await handler(url.pathname);
}) as typeof fetch;

/** /recall/brief's answer for an erased person (apps/api/src/brief-answer.ts). */
const ERASED = (): Response => Response.json({ error: { code: "user-erased" } }, { status: 409 });
const base = () => ({
  dataDir,
  env: { CLAUDE_PLUGIN_DATA: dataDir },
  now: NOW,
  store,
  origin: ORIGIN,
  fetch: guarded,
  startRefresh: () => {},
});
const gid = (): string => grantIdOf(exampleGrant({ origin: ORIGIN }));

beforeEach(async () => {
  useHost(CLAUDE_CODE);
  hosts = [];
  root = realpathSync(mkdtempSync(join(tmpdir(), "plugin-erase-cache-")));
  dataDir = join(root, "data");
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  setRecall(dataDir, true);
  store = new GrantStore(dataDir, { system: undefined, slot: "recall" });
  await store.write(exampleGrant({ origin: ORIGIN }));
  useGrantId(dataDir, gid());
});

afterEach(() => {
  expect(hosts.length).toBeGreaterThan(0);
  expect(hosts.every((h) => h === "127.0.0.1")).toBe(true);
  rmSync(root, { recursive: true, force: true });
});

for (const [shape, answered] of [
  ["with its code", () => mcpErased()],
  ["from a server before the code", () => mcpErased(true)],
] as const) {
  it(`a late recall answered user-erased by /mcp ${shape} clears the brief and the carried lines`, async () => {
    expect(putBrief(dataDir, gid(), [LINE], NOW, heldMark(dataDir))).toBe(true);
    expect(keptCarry(dataDir, S, gid(), [LINE], NOW)).toBe(true);
    const token = claimLate(dataDir, S);
    expect(token).toBeDefined();
    const paths: string[] = [];
    handler = (path) => {
      paths.push(path);
      return answered();
    };
    const outcome = await runLate(
      { session: S, question: "What is due?", token: token ?? "" },
      { ...base(), clock: () => NOW, allowed: () => true, checkMs: 10 },
    );
    expect(paths).toEqual(["/mcp"]);
    expect(outcome).toBe("failed");
    expect(readBrief(dataDir, NOW + 1)).toBeUndefined();
    expect(takeCarry(dataDir, S, NOW + 1)).toEqual([]);
    // The sign-in stays noted, so the next brief fetched is kept.
    expect(currentGrantId(dataDir)).toBe(gid());
  });
}

it("a late recall answered user-erased stops the other sessions' late recalls", async () => {
  const other = "7b2e3d4c-6f70-4182-8a9b-1c0d9e8f7a6b" as SessionId;
  const theirs = claimLate(dataDir, other);
  const token = claimLate(dataDir, S);
  expect(theirs).toBeDefined();
  handler = () => mcpErased();
  await runLate(
    { session: S, question: "What is due?", token: token ?? "" },
    { ...base(), clock: () => NOW, allowed: () => true, checkMs: 10 },
  );
  const asked = hosts.length;
  // Its token went with the erase, so it stops before it asks.
  expect(
    await runLate(
      { session: other, question: "What else is due?", token: theirs ?? "" },
      { ...base(), clock: () => NOW, allowed: () => true, checkMs: 10 },
    ),
  ).toBe("replaced");
  expect(hosts.length).toBe(asked);
});

it("a brief fetch in flight when another fetch is answered user-erased keeps nothing", async () => {
  let release = (): void => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let asked = 0;
  handler = async () => {
    asked += 1;
    if (asked === 1) {
      await gate;
      return Response.json({ lines: [LINE] });
    }
    return ERASED();
  };
  const first = refreshBrief({ ...base(), maxMs: 5000 });
  while (asked === 0) await new Promise((resolve) => setTimeout(resolve, 5));
  expect(await refreshBrief({ ...base(), now: NOW + 10, maxMs: 5000 })).toBe("failed");
  release();
  expect(await first).toBe("failed");
  expect(readBrief(dataDir, NOW + 100)).toBeUndefined();
});

it("an erase with no sign-in noted clears the carried lines", async () => {
  expect(keptCarry(dataDir, S, gid(), [LINE], NOW)).toBe(true);
  // As a release before left it: signed in, nothing noted.
  rmSync(join(dataDir, RECALL_CACHE_DIR, GRANT_ID_FILE));
  expect(currentGrantId(dataDir)).toBeUndefined();
  handler = () => ERASED();
  expect(await refreshBrief({ ...base(), maxMs: 5000 })).toBe("failed");
  // A later fetch notes the sign-in again: the carry must not come back with it.
  handler = () => Response.json({ lines: [] });
  expect(await refreshBrief({ ...base(), now: NOW + 10, maxMs: 5000 })).toBe("none");
  expect(currentGrantId(dataDir)).toBe(gid());
  expect(takeCarry(dataDir, S, NOW + 1000)).toEqual([]);
});
