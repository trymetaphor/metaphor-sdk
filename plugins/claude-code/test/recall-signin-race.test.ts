// Lines asked for under one sign-in, or for one prompt, never reach another: the races between
// the prompt hook, the background hook, the refresher and `recall allow`.

import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { runBackground } from "../src/background.ts";
import { BRIEF_PATH, refreshBrief } from "../src/brief.ts";
import { CLAUDE_CODE, GrantStore, type SessionId, useHost } from "../src/core.ts";
import type { PromptId } from "../src/payload.ts";
import { RECALL_CACHE_DIR, setRecall } from "../src/recall.ts";
import { currentGrantId, grantIdOf, LATE_DIR, readBrief, useGrantId } from "../src/recall-cache.ts";
import { runRecallCommand } from "../src/recall-command.ts";
import { promptRecall, sessionStart } from "../src/recall-hook.ts";
import { claimLate, noteTurn, runLate } from "../src/recall-late.ts";
import { refreshRecall } from "../src/refresh.ts";
import { browser, type FakeServer, fakeServer } from "./fake-server.ts";
import { ATTENDED } from "./fixtures.ts";
import { exampleGrant, keptBrief, recallAnswer, SESSION } from "./recall-fixtures.ts";

const S = SESSION as SessionId;
const QUESTION = "Which test runner does the billing repo use?";
const LINE_A = "- Account A secret plan: acquire Initech [from m9]";
const NOTHING = "Nothing remembered bears on that.";

let root: string;
let dataDir: string;
let folder: string;
let store: GrantStore;
let server: FakeServer;

beforeEach(async () => {
  useHost(CLAUDE_CODE);
  root = realpathSync(mkdtempSync(join(tmpdir(), "adv-race-")));
  dataDir = join(root, "data");
  folder = join(root, "code", "example");
  mkdirSync(folder, { recursive: true });
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  server = await fakeServer();
  setRecall(dataDir, true);
  store = new GrantStore(dataDir, { system: undefined, slot: "recall" });
  // Account A's sign-in: usable, but inside the refresh margin, so a refresher renews it.
  await store.write(
    exampleGrant({
      origin: server.origin,
      tokenEndpoint: `${server.origin}/auth/oauth2/token`,
      revocationEndpoint: `${server.origin}/auth/oauth2/revoke`,
      accessExpiresAt: Date.now() + 5 * 60 * 1000,
      grantedAt: Date.now() - 60 * 60 * 1000,
    }),
  );
});

afterEach(async () => {
  await server.close();
  rmSync(root, { recursive: true, force: true });
});

const env = (): Record<string, string> => ({
  ...ATTENDED,
  CLAUDE_PLUGIN_DATA: dataDir,
});

/** A gate the test opens by hand. */
function gate(): { wait: Promise<void>; open: () => void } {
  let open = (): void => {};
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

/** Signs recall out the way the refresher does when the server refuses the refresh token. */
async function refresherSignsOut(): Promise<void> {
  server.refuseRefresh = true;
  await refreshRecall({ dataDir, store });
  server.refuseRefresh = false;
}

/** `recall allow` as a different account (the fake server issues a new client and grant). */
async function signInAsB(): Promise<void> {
  await runRecallCommand(["allow"], {
    dataDir,
    store,
    origin: server.origin,
    open: browser(),
  });
}

it("keeps no late lines when the refresher signs recall out while the recall is on its way", async () => {
  const token = claimLate(dataDir, S);
  if (token === undefined) throw new Error("no token");
  const asked = gate();
  const answer = gate();
  const lateFetch = (async () => {
    asked.open();
    await answer.wait;
    return recallAnswer(LINE_A);
  }) as unknown as typeof fetch;
  const running = runLate(
    { session: S, question: QUESTION, token },
    {
      dataDir,
      env: env(),
      now: Date.now(),
      fetch: lateFetch,
      store,
      origin: server.origin,
      startRefresh: () => {},
      allowed: () => true,
      checkMs: 10,
    },
  );
  await asked.wait;
  await refresherSignsOut();
  answer.open();
  const outcome = await running;

  await signInAsB();

  // B's next prompt: B's own recall finds nothing.
  const next = await promptRecall(
    {
      session: S,
      turn: "11111111-2222-4333-8444-555555555555" as PromptId,
      cwd: folder,
      text: "What next?",
    },
    {
      dataDir,
      env: env(),
      home: root,
      now: Date.now(),
      fetch: (async () => recallAnswer(NOTHING)) as unknown as typeof fetch,
      store,
      origin: server.origin,
      startedAt: performance.now(),
    },
  );
  expect(outcome).not.toBe("kept");
  expect(next.block ?? "").not.toContain("Initech");
});

it("keeps no brief when the refresher signs recall out while the fetch is on its way", async () => {
  const asked = gate();
  const answer = gate();
  const briefFetch = (async (input: string | URL | Request) => {
    if (new URL(String(input)).pathname !== BRIEF_PATH) return new Response("", { status: 404 });
    asked.open();
    await answer.wait;
    return Response.json({ lines: [LINE_A] });
  }) as unknown as typeof fetch;
  const running = refreshBrief({
    dataDir,
    env: env(),
    now: Date.now(),
    fetch: briefFetch,
    store,
    origin: server.origin,
    startRefresh: () => {},
  });
  await asked.wait;
  await refresherSignsOut();
  answer.open();
  expect(await running).toBe("failed");

  await signInAsB();
  const start = sessionStart(
    {
      session: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee" as SessionId,
      cwd: folder,
      source: "startup",
    },
    { dataDir, env: env(), home: root, now: Date.now() },
  );
  expect(start ?? "").not.toContain("Initech");
});

it("drops a late recall's lines once a newer prompt was answered", async () => {
  const T1 = "10000000-0000-4000-8000-000000000001" as PromptId;
  const T2 = "10000000-0000-4000-8000-000000000002" as PromptId;
  const T3 = "10000000-0000-4000-8000-000000000003" as PromptId;
  const LINE_1 = "- The billing repo runs its tests with vitest [from m2]";
  let mode: "hang" | "gate" | "nothing" = "hang";
  const answer = gate();
  const asked = gate();
  const fetchFn = (async (_input: string | URL | Request, init?: RequestInit) => {
    const m = mode;
    if (m === "nothing") return recallAnswer(NOTHING);
    if (m === "gate") {
      asked.open();
      await answer.wait;
      return recallAnswer(LINE_1);
    }
    return await new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    });
  }) as unknown as typeof fetch;
  // A fresh grant, so nothing asks for a refresh.
  await store.write(
    exampleGrant({
      origin: server.origin,
      accessExpiresAt: Date.now() + 3600_000,
    }),
  );
  const ctx = () => ({
    dataDir,
    env: env(),
    home: root,
    now: Date.now(),
    fetch: fetchFn,
    store,
    origin: server.origin,
    startedAt: performance.now(),
    deadlineMs: 50,
  });
  const input = (turn: PromptId, prompt: string) =>
    JSON.stringify({
      session_id: SESSION,
      prompt_id: turn,
      cwd: folder,
      hook_event_name: "UserPromptSubmit",
      prompt,
    });
  const bgOpts = {
    home: root,
    store,
    origin: server.origin,
    fetch: fetchFn,
    wait: { waitMs: 500, pollMs: 5 },
    lateCheckMs: 10,
  };

  // Prompt 1: its recall runs late; its background hook re-asks.
  const p1 = await promptRecall({ session: S, turn: T1, cwd: folder, text: QUESTION }, ctx());
  expect(p1.outcome).toBe("late");
  mode = "gate";
  const bg1 = runBackground(input(T1, QUESTION), env(), bgOpts);
  await asked.wait;
  // Prompt 2: answered on time, nothing to add.
  mode = "nothing";
  const p2 = await promptRecall(
    { session: S, turn: T2, cwd: folder, text: "Rename the deploy job" },
    ctx(),
  );
  expect(p2.outcome).toBe("answered");
  await runBackground(input(T2, "Rename the deploy job"), env(), bgOpts);
  // Prompt 1's late answer arrives now.
  answer.open();
  expect(await bg1).toMatchObject({ late: "replaced" });
  // Prompt 3.
  const p3 = await promptRecall(
    { session: S, turn: T3, cwd: folder, text: "Draft the release note" },
    ctx(),
  );
  expect(p3.block ?? "").not.toContain("vitest");
});

it("clears the last sign-in's cached lines when `recall allow` signs in anew", async () => {
  const kept = await store.read(Date.now());
  if (kept === undefined) throw new Error("no grant");
  keptBrief(dataDir, grantIdOf(kept), [LINE_A], Date.now() - 1000);
  const token = claimLate(dataDir, S);
  noteTurn(dataDir, S, "10000000-0000-4000-8000-000000000009" as PromptId, {
    token,
    refresh: false,
  });
  // A grant for another server, so `allow` signs in afresh.
  await store.write(exampleGrant({ origin: "https://other.example" }));
  await signInAsB();
  // `allow` fetched the new sign-in's own brief; nothing of the last one's is left.
  expect(readBrief(dataDir, Date.now())?.lines ?? []).not.toContain(LINE_A);
  // The late recall asking under the last sign-in is stopped too.
  expect(existsSync(join(dataDir, RECALL_CACHE_DIR, LATE_DIR))).toBe(false);
});

it("keeps no late lines when `recall allow` signs in as someone else while the recall is on its way", async () => {
  await store.write(
    exampleGrant({
      origin: server.origin,
      accessExpiresAt: Date.now() + 3600_000,
    }),
  );
  const token = claimLate(dataDir, S);
  if (token === undefined) throw new Error("no token");
  const asked = gate();
  const answer = gate();
  const lateFetch = (async () => {
    asked.open();
    await answer.wait;
    return recallAnswer(LINE_A);
  }) as unknown as typeof fetch;
  const running = runLate(
    { session: S, question: QUESTION, token },
    {
      dataDir,
      env: env(),
      now: Date.now(),
      fetch: lateFetch,
      store,
      origin: server.origin,
      startRefresh: () => {},
      allowed: () => true,
      checkMs: 10,
    },
  );
  await asked.wait;
  const other = exampleGrant({
    origin: server.origin,
    clientId: "client-b",
    grantedAt: Date.now(),
    accessExpiresAt: Date.now() + 3600_000,
  });
  await store.write(other);
  useGrantId(dataDir, grantIdOf(other));
  answer.open();
  expect(await running).toBe("replaced");
  const next = await promptRecall(
    {
      session: S,
      turn: "11111111-2222-4333-8444-555555555556" as PromptId,
      cwd: folder,
      text: "What next?",
    },
    {
      dataDir,
      env: env(),
      home: root,
      now: Date.now(),
      fetch: (async () => recallAnswer(NOTHING)) as unknown as typeof fetch,
      store,
      origin: server.origin,
      startedAt: performance.now(),
    },
  );
  expect(next.block ?? "").not.toContain("Initech");
});

it("notes the new sign-in as `recall allow` signs in, even when its brief can't be fetched", async () => {
  // A grant for another server, so `allow` signs in afresh.
  await store.write(exampleGrant({ origin: "https://other.example" }));
  const noBrief = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
      throw new Error(`A test asked ${url.hostname}: only localhost may be reached`);
    }
    if (url.pathname === BRIEF_PATH) return new Response("", { status: 503 });
    return fetch(input, init);
  }) as typeof fetch;
  await runRecallCommand(["allow"], {
    dataDir,
    store,
    origin: server.origin,
    open: browser(),
    fetch: noBrief,
    startRefresh: () => {},
  });
  const kept = await store.read(Date.now());
  if (kept === undefined) throw new Error("no grant");
  expect(readBrief(dataDir, Date.now())).toBeUndefined();
  // So a brief fetch still running under the last sign-in finds the cache taken, and keeps
  // nothing (brief.ts), even before this sign-in's own brief is kept.
  expect(currentGrantId(dataDir)).toBe(grantIdOf(kept));
});
