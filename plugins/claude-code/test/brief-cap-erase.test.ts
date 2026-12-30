// A brief fetch against its cap and an erase (Claude Code plugin): a fetch that gets no answer
// in time is still noted as failed, a slow store read after a brief is kept removes neither the
// brief nor the sign-in, and a `user-erased` answer stops a late recall in flight from keeping
// lines. A local server on 127.0.0.1 answers; `guarded` fails any request to another host.

import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BRIEF_PATH, refreshBrief } from "../src/brief.ts";
import { CLAUDE_CODE, GrantStore, type SessionId, useHost } from "../src/core.ts";
import { setRecall } from "../src/recall.ts";
import {
  briefFailedAt,
  currentGrantId,
  grantIdOf,
  readBrief,
  takeCarry,
  useGrantId,
} from "../src/recall-cache.ts";
import { claimLate, runLate } from "../src/recall-late.ts";
import { exampleGrant, NOW, recallAnswer, SESSION } from "./recall-fixtures.ts";

const LINE = "- (due 2026-12-21) Dana needs to renew the TLS certificate by Monday";
let root: string, dataDir: string, store: GrantStore, server: Server, origin: string;
let reply: { status: number; body: unknown } | "hang";
let gate: Promise<void>;
let open: () => void;

const guarded = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost")
    throw new Error(`NON-LOCAL ${url.hostname}`);
  if (typeof init?.body === "string" && init.body.includes("tools/call")) {
    await gate;
    return recallAnswer(LINE);
  }
  return fetch(url, init);
}) as typeof fetch;

beforeEach(async () => {
  useHost(CLAUDE_CODE);
  root = realpathSync(mkdtempSync(join(tmpdir(), "plugin-brief-cap-")));
  dataDir = join(root, "data");
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  setRecall(dataDir, true);
  reply = { status: 200, body: { lines: [LINE] } };
  gate = new Promise((r) => {
    open = r;
  });
  server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      if (req.url !== BRIEF_PATH || reply === "hang") return;
      res.writeHead(reply.status, { "content-type": "application/json" });
      res.end(JSON.stringify(reply.body));
    });
  });
  await new Promise<void>((d) => server.listen(0, "127.0.0.1", d));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  store = new GrantStore(dataDir, { system: undefined, slot: "recall" });
  await store.write(exampleGrant({ origin }));
  useGrantId(dataDir, grantIdOf(exampleGrant({ origin })));
});
afterEach(async () => {
  open();
  server.closeAllConnections();
  await new Promise<void>((d) => server.close(() => d()));
  rmSync(root, { recursive: true, force: true });
});
const base = () => ({
  dataDir,
  env: { CLAUDE_PLUGIN_DATA: dataDir },
  now: NOW,
  store,
  origin,
  fetch: guarded,
  startRefresh: () => {},
});
const gid = () => grantIdOf(exampleGrant({ origin }));

describe("a brief fetch, its cap and an erase", () => {
  it("stops a late recall in flight from keeping lines once the person was erased", async () => {
    const token = claimLate(dataDir, SESSION as SessionId);
    if (token === undefined) throw new Error("No claim");
    const late = runLate(
      { session: SESSION as SessionId, question: "q", token },
      { ...base(), clock: () => NOW, allowed: () => true, checkMs: 10 },
    );
    await new Promise((r) => setTimeout(r, 100));
    reply = { status: 409, body: { error: { code: "user-erased" } } };
    expect(await refreshBrief({ ...base(), maxMs: 2000 })).toBe("failed");
    open();
    expect(await late).toBe("replaced");
    const carried = takeCarry(dataDir, SESSION as SessionId, NOW + 1000);
    expect(carried).toEqual([]);
  });

  it("notes a fetch that got no answer in time as failed", async () => {
    reply = "hang";
    expect(await refreshBrief({ ...base(), maxMs: 400 })).toBe("failed");
    expect(briefFailedAt(dataDir, NOW)).toBeDefined();
  }, 10_000);

  it("keeps the brief and the sign-in when the last store read outlasts the cap", async () => {
    let reads = 0;
    const slow = Object.create(store) as GrantStore;
    slow.read = (at: number) => {
      reads += 1;
      return reads >= 3
        ? new Promise((r) => setTimeout(() => r(store.read(at)), 800))
        : store.read(at);
    };
    // Read 3 is the check after the brief is kept: a keychain slower than the cap.
    expect(await refreshBrief({ ...base(), store: slow, maxMs: 500 })).toBe("kept");
    expect(readBrief(dataDir, NOW)?.lines).toEqual([LINE]);
    expect(currentGrantId(dataDir)).toBe(gid());
  }, 10_000);
});
