// A sign-in a release before left un-noted (0.1.5's `recall allow` noted none, and its forget
// cleared the note) is noted by the first brief fetch or late recall whose store read names it,
// so its lines are kept again with no new `recall allow`. The note is linked into place whole and
// only when none is noted (noteFirstGrantId), so it never takes the cache from a sign-in noted
// first, and one noted after clears it. linkSync is wrapped below so another process's
// `recall allow` can land at each step. Every request must go to localhost (localOnly).

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BRIEF_OUTCOMES_FIELD, BRIEF_OUTCOMES_SET } from "@metaphorlabs/contract/hooks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hook = vi.hoisted(() => ({ beforeLink: undefined as (() => void) | undefined }));
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    linkSync: (...args: Parameters<typeof actual.linkSync>) => {
      const run = hook.beforeLink;
      hook.beforeLink = undefined;
      run?.();
      return actual.linkSync(...args);
    },
  };
});

import { runBackground } from "../src/background.ts";
import { refreshBrief } from "../src/brief.ts";
import { CLAUDE_CODE, type Grant, GrantStore, type SessionId, useHost } from "../src/core.ts";
import { RECALL_CACHE_DIR, setRecall } from "../src/recall.ts";
import {
  clearRecallContent,
  currentGrantId,
  GRANT_ID_FILE,
  grantIdOf,
  noteFirstGrantId,
  putBrief,
  readBrief,
  takeCarry,
  useGrantId,
} from "../src/recall-cache.ts";
import { claimLate, dropLate, forgotten, runLate } from "../src/recall-late.ts";
import { runHook } from "../src/run.ts";
import { ATTENDED } from "./fixtures.ts";
import { exampleGrant, heldMark, NOW, recallAnswer, SESSION } from "./recall-fixtures.ts";

const LINE_A = "- Account A note: ship on Friday";
const LINE_B = "- Account B note: renew the TLS certificate";
const OTHER_SESSION = "5f0c1b2a-4d5e-4f60-8a7b-9c8d7e6f5a4b";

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

/** localOnly, with recall's own route answered in-process. */
const recalling = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.pathname === "/mcp") {
    hosts.push(url.hostname);
    if (url.hostname !== "127.0.0.1") throw new Error(`A test asked ${url.hostname}`);
    return recallAnswer(LINE_A);
  }
  return localOnly(input, init);
}) as typeof fetch;

beforeEach(async () => {
  useHost(CLAUDE_CODE);
  root = realpathSync(mkdtempSync(join(tmpdir(), "plugin-first-note-")));
  dataDir = join(root, "data");
  folder = join(root, "code", "a");
  mkdirSync(folder, { recursive: true });
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  setRecall(dataDir, true);
  writeFileSync(join(dataDir, "recall-sign-in"), "", { mode: 0o600 });
  hosts.length = 0;
  server = createServer((req, res) => {
    const auth = String(req.headers.authorization ?? "");
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          lines: [auth.endsWith("at-B") ? LINE_B : LINE_A],
          [BRIEF_OUTCOMES_FIELD]: BRIEF_OUTCOMES_SET,
        }),
      );
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  store = new GrantStore(dataDir, { system: undefined, slot: "recall" });
});

afterEach(async () => {
  hook.beforeLink = undefined;
  await new Promise<void>((done) => server.close(() => done()));
  rmSync(root, { recursive: true, force: true });
  expect(hosts.every((h) => h === "127.0.0.1")).toBe(true);
});

const env = (): Record<string, string> => ({ ...ATTENDED, CLAUDE_PLUGIN_DATA: dataDir });
const grants = () => ({
  a: exampleGrant({ origin, clientId: "client-A", grantedAt: NOW - 60_000, accessToken: "at-A" }),
  b: exampleGrant({ origin, clientId: "client-B", grantedAt: NOW - 1000, accessToken: "at-B" }),
});
const input = (session: string) =>
  JSON.stringify({
    session_id: session,
    cwd: folder,
    hook_event_name: "SessionStart",
    source: "startup",
  });

/** A session's start: the SessionStart hook, then the background hook beside it. */
async function sessionStarts(at: number, session: string, from: GrantStore = store) {
  const out = await runHook(input(session), env(), {
    home: root,
    now: at,
    fetch: localOnly,
    recallStore: from,
    origin,
  });
  const background = await runBackground(input(session), env(), {
    home: root,
    clock: () => at,
    fetch: localOnly,
    store: from,
    origin,
  });
  return { shown: out ?? "", background };
}

/** What `recall allow` does once B is signed in: the store, a clear, then B noted. */
async function bAllows(b: Grant): Promise<void> {
  await store.write(b);
  clearRecallContent(dataDir);
  dropLate(dataDir);
  useGrantId(dataDir, grantIdOf(b));
}

describe("a sign-in a release before left un-noted", () => {
  it("is noted by the next session start, which keeps its brief with no `recall allow`", async () => {
    const { a } = grants();
    await store.write(a);
    // 0.1.5: a forget cleared every line and the note, then the session ended and the plugin
    // was upgraded before any brief was fetched again.
    useGrantId(dataDir, grantIdOf(a));
    forgotten(dataDir);
    rmSync(join(dataDir, RECALL_CACHE_DIR, GRANT_ID_FILE), { force: true });
    expect(currentGrantId(dataDir)).toBeUndefined();
    const first = await sessionStarts(NOW, SESSION);
    expect(first.background).toEqual({ brief: "kept" });
    expect(currentGrantId(dataDir)).toBe(grantIdOf(a));
    const next = await sessionStarts(NOW + 1000, OTHER_SESSION);
    expect(next.shown).toContain(LINE_A);
  });

  it("is noted by a late recall whose store names it, which keeps its lines", async () => {
    const { a } = grants();
    await store.write(a);
    const S = SESSION as SessionId;
    const token = claimLate(dataDir, S);
    if (token === undefined) throw new Error("No claim");
    const late = await runLate(
      { session: S, question: "What is the plan?", token },
      {
        dataDir,
        env: env(),
        now: NOW,
        fetch: recalling,
        store,
        origin,
        startRefresh: () => {},
        clock: () => NOW,
        allowed: () => true,
        checkMs: 10_000,
      },
    );
    expect(late).toBe("kept");
    expect(currentGrantId(dataDir)).toBe(grantIdOf(a));
    expect(takeCarry(dataDir, S, NOW + 1000)).toEqual([LINE_A]);
  });

  it("is not noted by a late recall whose store no longer names it", async () => {
    const { a } = grants();
    await store.write(a);
    let reads = 0;
    const signingOut = {
      read: async (at: number) => {
        reads += 1;
        return reads === 1 ? store.read(at) : undefined;
      },
    } as unknown as GrantStore;
    const S = SESSION as SessionId;
    const token = claimLate(dataDir, S);
    if (token === undefined) throw new Error("No claim");
    const late = await runLate(
      { session: S, question: "What is the plan?", token },
      {
        dataDir,
        env: env(),
        now: NOW,
        fetch: recalling,
        store: signingOut,
        origin,
        startRefresh: () => {},
        clock: () => NOW,
        allowed: () => true,
        checkMs: 10_000,
      },
    );
    expect(late).toBe("replaced");
    expect(currentGrantId(dataDir)).toBeUndefined();
  });

  it("is not noted by a fetch whose store no longer names it", async () => {
    const { a } = grants();
    await store.write(a);
    let reads = 0;
    const signingOut = {
      read: async (at: number) => {
        reads += 1;
        return reads === 1 ? store.read(at) : undefined;
      },
    } as unknown as GrantStore;
    expect(
      await refreshBrief({
        dataDir,
        env: env(),
        now: NOW,
        store: signingOut,
        origin,
        fetch: localOnly,
        startRefresh: () => {},
      }),
    ).toBe("failed");
    expect(currentGrantId(dataDir)).toBeUndefined();
    expect(readBrief(dataDir, NOW)).toBeUndefined();
  });
});

describe("noting a sign-in first, against another's `recall allow`", () => {
  it("is cleared by an allow whose clear comes after it", async () => {
    const { a, b } = grants();
    await store.write(a);
    expect(noteFirstGrantId(dataDir, grantIdOf(a))).toBe(true);
    await bAllows(b);
    expect(currentGrantId(dataDir)).toBe(grantIdOf(b));
    expect(putBrief(dataDir, grantIdOf(a), [LINE_A], NOW, heldMark(dataDir))).toBe(false);
    expect(putBrief(dataDir, grantIdOf(b), [LINE_B], NOW, heldMark(dataDir))).toBe(true);
    expect(readBrief(dataDir, NOW)?.lines).toEqual([LINE_B]);
  });

  it("is replaced when it lands between the allow's clear and its note", async () => {
    const { a, b } = grants();
    await store.write(b);
    clearRecallContent(dataDir);
    expect(noteFirstGrantId(dataDir, grantIdOf(a))).toBe(true);
    useGrantId(dataDir, grantIdOf(b));
    expect(currentGrantId(dataDir)).toBe(grantIdOf(b));
    expect(putBrief(dataDir, grantIdOf(a), [LINE_A], NOW, heldMark(dataDir))).toBe(false);
    expect(readBrief(dataDir, NOW)).toBeUndefined();
  });

  it("leaves a note made after its own look and before its link alone (EEXIST)", async () => {
    const { a, b } = grants();
    await store.write(a);
    hook.beforeLink = () => {
      void store.write(b);
      clearRecallContent(dataDir);
      useGrantId(dataDir, grantIdOf(b));
      putBrief(dataDir, grantIdOf(b), [LINE_B], NOW, heldMark(dataDir));
    };
    expect(noteFirstGrantId(dataDir, grantIdOf(a))).toBe(false);
    expect(hook.beforeLink).toBeUndefined();
    expect(currentGrantId(dataDir)).toBe(grantIdOf(b));
    expect(readBrief(dataDir, NOW)?.lines).toEqual([LINE_B]);
    // No temp file is left beside the note.
    expect(
      (await import("node:fs"))
        .readdirSync(join(dataDir, RECALL_CACHE_DIR))
        .filter((name) => name.endsWith(".tmp")),
    ).toEqual([]);
  });

  it("never replaces a sign-in already noted", () => {
    const { a, b } = grants();
    useGrantId(dataDir, grantIdOf(b));
    expect(noteFirstGrantId(dataDir, grantIdOf(a))).toBe(false);
    expect(noteFirstGrantId(dataDir, grantIdOf(b))).toBe(true);
    expect(currentGrantId(dataDir)).toBe(grantIdOf(b));
  });
});
