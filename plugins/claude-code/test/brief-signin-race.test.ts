// A brief fetch under sign-in A, whose store read came back late, never keeps A's brief once
// sign-in B is live: B's session never shows A's lines, and B's own brief stays.
// Every request must go to localhost (localOnly), and the browser and refresher are stubbed.

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BRIEF_OUTCOMES_FIELD, BRIEF_OUTCOMES_SET } from "@metaphorlabs/contract/hooks";
import { afterEach, beforeEach, expect, it } from "vitest";
import { refreshBrief } from "../src/brief.ts";
import { CLAUDE_CODE, type Grant, GrantStore, useHost } from "../src/core.ts";
import { setRecall } from "../src/recall.ts";
import { clearRecallContent, grantIdOf, noteSaysWhy, readBrief } from "../src/recall-cache.ts";
import { runHook } from "../src/run.ts";
import { ATTENDED } from "./fixtures.ts";
import { exampleGrant, keptBrief, NOW, SESSION } from "./recall-fixtures.ts";

const LINE_A = "- Account A secret plan: acquire Initech";
const LINE_B = "- Account B note: renew the TLS certificate";

let root: string;
let dataDir: string;
let folder: string;
let store: GrantStore;
let server: Server;
let origin: string;
const hosts: string[] = [];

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
  root = realpathSync(mkdtempSync(join(tmpdir(), "plugin-brief-race-")));
  dataDir = join(root, "data");
  folder = join(root, "code", "a");
  mkdirSync(folder, { recursive: true });
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  setRecall(dataDir, true);
  writeFileSync(join(dataDir, "recall-signed-in"), "", { mode: 0o600 });
  server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ lines: [LINE_A], [BRIEF_OUTCOMES_FIELD]: BRIEF_OUTCOMES_SET }));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  store = new GrantStore(dataDir, { system: undefined, slot: "recall" });
});

afterEach(async () => {
  await new Promise<void>((done) => server.close(() => done()));
  rmSync(root, { recursive: true, force: true });
  expect(hosts.every((h) => h === "127.0.0.1")).toBe(true);
});

const env = (): Record<string, string> => ({ ...ATTENDED, CLAUDE_PLUGIN_DATA: dataDir });

async function bStarts(at: number, session: string): Promise<string> {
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

it("never shows sign-in A's brief to sign-in B, and leaves B's own brief", async () => {
  const grantA = exampleGrant({ origin, clientId: "client-A", grantedAt: NOW - 60_000 });
  const grantB = exampleGrant({ origin, clientId: "client-B", grantedAt: NOW - 1000 });
  await store.write(grantA);

  let reads = 0;
  let release = (): void => {};
  const gated = new Promise<void>((r) => {
    release = r;
  });
  let duringGate = "";
  // A's background fetch sees A's store; the read in its first stillSignedIn races B's
  // `recall allow`, which finishes (store write, cache clear, B's own brief kept) as it reads A.
  const racing = {
    read: async (): Promise<Grant | undefined> => {
      reads += 1;
      if (reads === 1) return grantA;
      if (reads === 2) {
        await store.write(grantB);
        clearRecallContent(dataDir);
        keptBrief(dataDir, grantIdOf(grantB), [LINE_B], NOW);
        noteSaysWhy(dataDir, true);
        return grantA;
      }
      // The second stillSignedIn: a keychain read that takes a moment. B's session starts then.
      duringGate = await bStarts(NOW + 2000, "5f0c1b2a-4d5e-4f60-8a7b-9c8d7e6f5a4b");
      await gated;
      return store.read(NOW);
    },
  } as unknown as GrantStore;

  const done = refreshBrief({
    dataDir,
    env: env(),
    now: NOW,
    store: racing,
    origin,
    fetch: localOnly,
    startRefresh: () => {},
  });
  await new Promise((r) => setTimeout(r, 200));
  release();
  await done;

  const after = await bStarts(NOW + 3000, SESSION);
  expect(duringGate).not.toContain(LINE_A);
  expect(readBrief(dataDir, NOW + 3000)?.lines).toEqual([LINE_B]);
  expect(after).toContain(LINE_B);
});
