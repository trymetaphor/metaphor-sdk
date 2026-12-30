// The brief a session starts with, end to end on this machine (stage-6-launch,
// recall-on-device-first): `recall allow` fetches the sign-in's brief, every project shows it,
// and a session start that adds none says why in the hook counts, to a server that reads it.
// The hooks run against a server on 127.0.0.1 that answers POST /recall/brief as apps/api does.
// Every request must go to localhost: the guard below fails the test on any other host, so no
// run can reach production.

import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BRIEF_OUTCOMES_FIELD,
  BRIEF_OUTCOMES_SET,
  hookStatsOf,
} from "@metaphorlabs/contract/hooks";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runBackground } from "../src/background.ts";
import { BRIEF_CHARS, BRIEF_NOTE, BRIEF_PATH, refreshBrief } from "../src/brief.ts";
import { CLAUDE_CODE, GrantStore, type SessionId, useHost } from "../src/core.ts";
import { takeHookStats } from "../src/hook-stats.ts";
import { pick, RECALL_CACHE_DIR, setRecall } from "../src/recall.ts";
import {
  BRIEF_DIR,
  currentGrantId,
  grantIdOf,
  readBrief,
  saysWhy,
  takeCarry,
  useGrantId,
} from "../src/recall-cache.ts";
import { ALLOW_BRIEF_MS, runRecallCommand } from "../src/recall-command.ts";
import { runHook } from "../src/run.ts";
import { ATTENDED } from "./fixtures.ts";
import { exampleGrant, keptCarry, NOW, SESSION } from "./recall-fixtures.ts";

const LINE = "- (due 2026-12-21) Dana needs to renew the TLS certificate by Monday";
const OTHER_SESSION = "5f0c1b2a-4d5e-4f60-8a7b-9c8d7e6f5a4b";
const MINUTE = 60_000;

let root: string;
let dataDir: string;
let folders: { a: string; b: string };
let store: GrantStore;
let server: Server;
let origin: string;
let reply: { status: number; body: unknown };
let asked: string[];

/** fetch, refusing any host but localhost: a request anywhere else fails the test. */
const localOnly = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
    throw new Error(`A test asked ${url.hostname}: only localhost may be reached`);
  }
  return fetch(url, init);
}) as typeof fetch;

/** A brief as this release's api answers it, which reads why a start added nothing. */
const brief = (lines: readonly string[]) => ({
  lines,
  [BRIEF_OUTCOMES_FIELD]: BRIEF_OUTCOMES_SET,
});

beforeEach(async () => {
  useHost(CLAUDE_CODE);
  root = realpathSync(mkdtempSync(join(tmpdir(), "plugin-brief-start-")));
  dataDir = join(root, "data");
  folders = { a: join(root, "code", "a"), b: join(root, "code", "b") };
  mkdirSync(folders.a, { recursive: true });
  mkdirSync(folders.b, { recursive: true });
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  setRecall(dataDir, true);
  writeFileSync(join(dataDir, "recall-sign-in"), "", { mode: 0o600 });
  asked = [];
  reply = { status: 200, body: brief([LINE]) };
  server = createServer((req, res) => {
    asked.push(req.url ?? "");
    req.resume();
    req.on("end", () => {
      const ours = req.url === BRIEF_PATH;
      res.writeHead(ours ? reply.status : 404, { "content-type": "application/json" });
      res.end(JSON.stringify(ours ? reply.body : {}));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  store = new GrantStore(dataDir, { system: undefined, slot: "recall" });
  await store.write(exampleGrant({ origin }));
  // Signed in with `recall allow`, which notes the sign-in the cache serves.
  useGrantId(dataDir, grantIdOf(exampleGrant({ origin })));
});

afterEach(async () => {
  await new Promise<void>((done) => server.close(() => done()));
  rmSync(root, { recursive: true, force: true });
});

const env = (): Record<string, string> => ({ ...ATTENDED, CLAUDE_PLUGIN_DATA: dataDir });
const input = (cwd: string, session = SESSION): string =>
  JSON.stringify({ session_id: session, cwd, hook_event_name: "SessionStart", source: "startup" });

/** One session's start in `cwd`: the SessionStart hook, then the background hook beside it. */
async function sessionStarts(
  at: number,
  cwd = folders.a,
  session = SESSION,
): Promise<{ added: boolean; background: unknown }> {
  const out = await runHook(input(cwd, session), env(), {
    home: root,
    now: at,
    fetch: localOnly,
    recallStore: store,
    origin,
  });
  const background = await runBackground(input(cwd, session), env(), {
    home: root,
    clock: () => at,
    fetch: localOnly,
    store,
    origin,
  });
  return { added: (out ?? "").includes(LINE), background };
}

/** `recall allow` as the person runs it, signed in already, reading `from` for the sign-in. */
const allowing = (from: GrantStore) => ({
  dataDir,
  store: from,
  origin,
  fetch: localOnly,
  now: () => NOW,
  startRefresh: () => {},
});

/**
 * The session-start outcomes the next recall would send, oldest first: the hook log, taken as a
 * recall takes it. Taking it empties the log.
 */
const outcomes = (): string[] =>
  (hookStatsOf(takeHookStats(dataDir, "claude-code", "0.0.0"))?.runs ?? []).map(
    (run) => `${run.hook} ${run.outcome}`,
  );

describe("the brief a session starts with", () => {
  it("is fetched by `recall allow`, so the first session after it starts with it", async () => {
    const said = await runRecallCommand(["allow"], {
      dataDir,
      store,
      origin,
      fetch: localOnly,
      now: () => NOW,
      startRefresh: () => {},
    });
    expect(said).toContain(
      "Recall is on, for the account already signed in here. To change it, run /metaphor:capture recall off, then /metaphor:capture recall allow.",
    );
    expect(asked).toEqual([BRIEF_PATH]);
    expect((await sessionStarts(NOW + MINUTE)).added).toBe(true);
    expect(outcomes()).toEqual(["session-start cached"]);
  });

  it("is the sign-in's, so a project never opened before starts with it", async () => {
    const first = await sessionStarts(NOW, folders.a);
    expect(first.background).toEqual({ brief: "kept" });
    const other = await sessionStarts(NOW + MINUTE, folders.b, OTHER_SESSION);
    expect(other.added).toBe(true);
    // Fresh for every project alike: the second start fetches nothing.
    expect(other.background).toEqual({ brief: "fresh" });
    expect(asked).toEqual([BRIEF_PATH]);
  });
});

describe("a session start that adds nothing says why", () => {
  it("says `empty` when the server's brief had no lines", async () => {
    reply = { status: 200, body: brief([]) };
    expect((await sessionStarts(NOW)).background).toEqual({ brief: "none" });
    await sessionStarts(NOW + 10 * MINUTE);
    expect(outcomes().at(-1)).toBe("session-start empty");
  });

  it("says `failed` when the last fetch failed, and `cached` once one is kept", async () => {
    reply = { status: 200, body: brief([LINE]) };
    await sessionStarts(NOW);
    reply = { status: 503, body: { error: { code: "unavailable" } } };
    // The brief kept still shows while it is in date, whatever a later fetch came to.
    expect((await sessionStarts(NOW + 10 * MINUTE)).background).toEqual({ brief: "failed" });
    expect((await sessionStarts(NOW + 20 * MINUTE)).added).toBe(true);
    expect(outcomes().at(-1)).toBe("session-start cached");
  });

  it("says `failed` when no brief was ever kept and the fetch failed", async () => {
    reply = { status: 503, body: { error: { code: "unavailable" } } };
    await sessionStarts(NOW);
    await sessionStarts(NOW + MINUTE);
    expect(outcomes()).toEqual(["session-start nothing", "session-start failed"]);
  });

  it("says `empty`, not `failed`, once a brief is kept after a failed fetch", async () => {
    reply = { status: 200, body: brief([]) };
    await sessionStarts(NOW);
    reply = { status: 503, body: {} };
    await sessionStarts(NOW + 10 * MINUTE);
    reply = { status: 200, body: brief([]) };
    await sessionStarts(NOW + 20 * MINUTE);
    await sessionStarts(NOW + 21 * MINUTE);
    expect(outcomes().slice(-2)).toEqual(["session-start failed", "session-start empty"]);
  });

  it("says `uncached` when the brief kept has aged out", async () => {
    reply = { status: 200, body: brief([]) };
    await sessionStarts(NOW);
    // Past the brief's 7 days, and the server answers no more.
    reply = { status: 503, body: {} };
    server.closeAllConnections();
    const { BRIEF_TTL_MS } = await import("../src/recall-cache.ts");
    const later = NOW + BRIEF_TTL_MS + MINUTE;
    await runHook(input(folders.a), env(), {
      home: root,
      now: later,
      fetch: localOnly,
      recallStore: store,
      origin,
    });
    expect(outcomes().at(-1)).toBe("session-start uncached");
  });

  it("says only `nothing` or `failed` to a server from before `empty` and `uncached`", async () => {
    // This release's api before the field: a brief with no word on the outcomes it reads.
    reply = { status: 200, body: { lines: [] } };
    await sessionStarts(NOW);
    await sessionStarts(NOW + 10 * MINUTE);
    expect(outcomes().at(-1)).toBe("session-start nothing");
    reply = { status: 503, body: {} };
    await sessionStarts(NOW + 20 * MINUTE);
    await sessionStarts(NOW + 21 * MINUTE);
    expect(outcomes().at(-1)).toBe("session-start failed");
  });

  it("forgets what a server said once it says it no longer reads them", async () => {
    reply = { status: 200, body: brief([]) };
    await sessionStarts(NOW);
    reply = { status: 200, body: { lines: [] } };
    await sessionStarts(NOW + 10 * MINUTE);
    await sessionStarts(NOW + 11 * MINUTE);
    expect(outcomes().at(-1)).toBe("session-start nothing");
  });

  it("tells a server that stopped saying it reads them `nothing`, for runs logged before", async () => {
    reply = { status: 200, body: brief([]) };
    await sessionStarts(NOW);
    await sessionStarts(NOW + MINUTE);
    // A rollback: the api now answers as a release from before `hook_outcomes`.
    reply = { status: 200, body: { lines: [] } };
    await sessionStarts(NOW + 10 * MINUTE);
    // Each start's run is sent as `nothing`, those logged as `empty` before the rollback too.
    expect(outcomes()).toEqual([
      "session-start nothing",
      "session-start nothing",
      "session-start nothing",
    ]);
  });

  it("says `nothing` when every line was added earlier in the session", async () => {
    await sessionStarts(NOW);
    const hook = (source: string) =>
      runHook(JSON.stringify({ ...JSON.parse(input(folders.a)), source }), env(), {
        home: root,
        now: NOW + MINUTE,
        fetch: localOnly,
        recallStore: store,
        origin,
      });
    expect(await hook("startup")).toContain(LINE);
    expect((await hook("resume")) ?? "").not.toContain(LINE);
    expect(outcomes().slice(-2)).toEqual(["session-start cached", "session-start nothing"]);
  });
});

describe("what a brief answer changes", () => {
  it("removes the brief a release before kept per project once the sign-in's is kept", async () => {
    const old = join(dataDir, RECALL_CACHE_DIR, BRIEF_DIR, grantIdOf(exampleGrant({ origin })));
    mkdirSync(old, { recursive: true, mode: 0o700 });
    writeFileSync(join(old, "project.json"), JSON.stringify({ at: NOW, lines: [LINE] }), {
      mode: 0o600,
    });
    expect((await sessionStarts(NOW)).background).toEqual({ brief: "kept" });
    expect(existsSync(old)).toBe(false);
  });

  it("drops every line kept once the server says the person was erased, and keeps the next", async () => {
    expect((await sessionStarts(NOW)).background).toEqual({ brief: "kept" });
    const gid = grantIdOf(exampleGrant({ origin }));
    keptCarry(dataDir, OTHER_SESSION as SessionId, gid, [LINE], NOW);
    reply = {
      status: 409,
      body: { error: { code: "user-erased", message: "The user was erased" } },
    };
    expect((await sessionStarts(NOW + 10 * MINUTE)).background).toEqual({ brief: "failed" });
    // Not shown again for the rest of the brief's week, in any project or session.
    expect(readBrief(dataDir, NOW + 10 * MINUTE)).toBeUndefined();
    expect(takeCarry(dataDir, OTHER_SESSION as SessionId, NOW + 10 * MINUTE)).toEqual([]);
    expect((await sessionStarts(NOW + 11 * MINUTE, folders.b, OTHER_SESSION)).added).toBe(false);
    // The sign-in stays noted, so the brief fetched after is kept.
    expect(currentGrantId(dataDir)).toBe(gid);
    reply = { status: 200, body: brief([LINE]) };
    expect((await sessionStarts(NOW + 20 * MINUTE)).background).toEqual({ brief: "kept" });
  });

  it("is kept again after a forget, which drops the lines but not the sign-in", async () => {
    await sessionStarts(NOW);
    await runHook(
      JSON.stringify({
        session_id: SESSION,
        cwd: folders.a,
        hook_event_name: "PostToolUse",
        tool_name: "mcp__plugin_metaphor_metaphor__forget",
        tool_input: { id: "m1" },
      }),
      env(),
      { home: root, now: NOW + MINUTE, fetch: localOnly, recallStore: store, origin },
    );
    expect(readBrief(dataDir, NOW + MINUTE)).toBeUndefined();
    expect((await sessionStarts(NOW + 2 * MINUTE, folders.b, OTHER_SESSION)).background).toEqual({
      brief: "kept",
    });
    expect(readBrief(dataDir, NOW + 2 * MINUTE)?.lines).toEqual([LINE]);
  });

  it("moves the cache to the sign-in kept when `recall allow` runs, from one noted before", async () => {
    // The cache serves a sign-in that is no longer the store's: only `recall allow` moves it.
    const stale = grantIdOf(exampleGrant({ origin, clientId: "client-before" }));
    useGrantId(dataDir, stale);
    expect((await sessionStarts(NOW)).background).toEqual({ brief: "failed" });
    expect(currentGrantId(dataDir)).toBe(stale);
    expect(await runRecallCommand(["allow"], allowing(store))).toContain(
      "Recall is on, for the account already signed in here.",
    );
    expect(currentGrantId(dataDir)).toBe(grantIdOf(exampleGrant({ origin })));
    expect(readBrief(dataDir, NOW)?.lines).toEqual([LINE]);
  });

  it("ends the note that the server reads why on a brief without it, kept or not", async () => {
    await sessionStarts(NOW);
    expect(saysWhy(dataDir)).toBe(true);
    reply = { status: 200, body: { lines: [LINE] } };
    // Signed out as the answer came: nothing is kept, but the server has said it doesn't read them.
    let reads = 0;
    const signingOut = {
      read: async (at: number) => {
        reads += 1;
        return reads === 1 ? store.read(at) : undefined;
      },
    } as unknown as GrantStore;
    const done = await refreshBrief({
      dataDir,
      env: env(),
      now: NOW + 10 * MINUTE,
      store: signingOut,
      origin,
      fetch: localOnly,
      startRefresh: () => {},
    });
    expect(done).toBe("failed");
    expect(saysWhy(dataDir)).toBe(false);
  });

  it("`recall allow`'s fetch gives up within its cap against a server that never answers", async () => {
    server.removeAllListeners("request");
    server.on("request", () => {});
    const began = Date.now();
    const said = await runRecallCommand(["allow"], allowing(store));
    const took = Date.now() - began;
    expect(said).toContain("Recall is on, for the account already signed in here.");
    expect(took).toBeGreaterThan(ALLOW_BRIEF_MS - 500);
    expect(took).toBeLessThan(ALLOW_BRIEF_MS + 1500);
    server.closeAllConnections();
  }, 15_000);

  it("`recall allow`'s fetch gives up within its cap when the store reads slowly after", async () => {
    let reads = 0;
    const slow = Object.create(store) as GrantStore;
    slow.refused = (at: number) => store.refused(at);
    slow.spent = (at: number) => store.spent(at);
    slow.ended = () => store.ended();
    slow.notedFor = () => store.notedFor();
    slow.unmarkEnded = () => store.unmarkEnded();
    slow.read = (at: number) => {
      reads += 1;
      // The reads after the answer: a keychain under 10 s, past the cap.
      return reads >= 3
        ? new Promise((resolve) => setTimeout(() => resolve(store.read(at)), 9_000))
        : store.read(at);
    };
    const began = Date.now();
    const said = await runRecallCommand(["allow"], allowing(slow));
    expect(said).toContain("Recall is on, for the account already signed in here.");
    expect(Date.now() - began).toBeLessThan(ALLOW_BRIEF_MS + 1500);
    expect(reads).toBeGreaterThanOrEqual(3);
  }, 30_000);
});

describe("picking the lines a block holds", () => {
  it("cuts a line too long for the room short, and keeps a shorter one after it", () => {
    const long = `- ${"Plan the migration. ".repeat(60).trim()}`;
    const short = "- Short saved fact.";
    expect(pick([long, short], [], BRIEF_CHARS, BRIEF_NOTE, "brief").lines).toEqual([
      expect.stringMatching(/^- Plan the migration\. .*…$/),
      short,
    ]);
  });
});
