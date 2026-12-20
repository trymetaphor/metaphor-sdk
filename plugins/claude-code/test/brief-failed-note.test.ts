// A brief fetch that started before a forget or a sign-out, and fails after it, leaves no note
// that it failed: the note outlives neither.
// Every request must go to localhost (localOnly); the refresher is stubbed.

import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { refreshBrief } from "../src/brief.ts";
import { CLAUDE_CODE, GrantStore, useHost } from "../src/core.ts";
import { RECALL_CACHE_DIR, setRecall } from "../src/recall.ts";
import {
  BRIEF_DIR,
  BRIEF_FAILED_FILE,
  clearRecallContent,
  grantIdOf,
  useGrantId,
} from "../src/recall-cache.ts";
import { forgotten } from "../src/recall-hook.ts";
import { ATTENDED } from "./fixtures.ts";
import { exampleGrant, NOW } from "./recall-fixtures.ts";

const ORIGIN = "http://127.0.0.1:9";
let root: string;
let dataDir: string;
let store: GrantStore;
const hosts: string[] = [];

beforeEach(async () => {
  useHost(CLAUDE_CODE);
  root = realpathSync(mkdtempSync(join(tmpdir(), "plugin-brief-failed-")));
  dataDir = join(root, "data");
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  setRecall(dataDir, true);
  writeFileSync(join(dataDir, "recall-signed-in"), "", { mode: 0o600 });
  store = new GrantStore(dataDir, { system: undefined, slot: "recall" });
  await store.write(exampleGrant({ origin: ORIGIN }));
  // Noted, as `recall allow` notes it: without the note no failure is ever noted, and the tests
  // below would pass whatever the forget and sign-out checks did.
  useGrantId(dataDir, grantIdOf(exampleGrant({ origin: ORIGIN })));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  expect(hosts.every((h) => h === "127.0.0.1")).toBe(true);
});

/** A local-only fetch whose answer (a 500) waits for `go`, after `during` has run. */
function slowFailing(during: () => Promise<void> | void): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    hosts.push(url.hostname);
    if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
      throw new Error(`A test asked ${url.hostname}: only localhost may be reached`);
    }
    await during();
    return new Response("{}", { status: 500 });
  }) as typeof fetch;
}

const failedNote = (): string => join(dataDir, RECALL_CACHE_DIR, BRIEF_DIR, BRIEF_FAILED_FILE);

it("notes a failed fetch when nothing changed as it ran", async () => {
  await refreshBrief({
    dataDir,
    env: { ...ATTENDED },
    now: NOW,
    store,
    origin: ORIGIN,
    startRefresh: () => {},
    fetch: slowFailing(() => {}),
  });
  expect(existsSync(failedNote())).toBe(true);
});

it("keeps no failed note once the person forgets", async () => {
  await refreshBrief({
    dataDir,
    env: { ...ATTENDED },
    now: NOW,
    store,
    origin: ORIGIN,
    startRefresh: () => {},
    fetch: slowFailing(() => forgotten(dataDir, NOW + 100)),
  });
  expect(existsSync(failedNote())).toBe(false);
});

it("keeps no failed note once recall is signed out", async () => {
  await refreshBrief({
    dataDir,
    env: { ...ATTENDED },
    now: NOW,
    store,
    origin: ORIGIN,
    startRefresh: () => {},
    // What the refresher does when the server refuses the refresh token (refresh.ts "signed-out").
    fetch: slowFailing(async () => {
      await store.remove();
      clearRecallContent(dataDir);
    }),
  });
  expect(existsSync(failedNote())).toBe(false);
});
