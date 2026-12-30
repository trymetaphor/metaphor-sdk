// A prompt in flight while `recall allow` signs in as someone else, or `recall off` signs out,
// adds nothing the last sign-in recalled or carried. Every request must go to localhost.

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resultOf, toolAnswerOf } from "@metaphorlabs/mcp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CLAUDE_CODE, GrantStore, type SessionId, useHost } from "../src/core.ts";
import { type RecallResult, recallWith, setRecall } from "../src/recall.ts";
import {
  clearRecallContent,
  currentGrantId,
  grantIdOf,
  noteFirstGrantId,
  useGrantId,
} from "../src/recall-cache.ts";
import { runRecallCommand } from "../src/recall-command.ts";
import { promptRecall } from "../src/recall-hook.ts";
import { claimLate, eraseChecks, runLate } from "../src/recall-late.ts";
import { browser, type FakeServer, fakeServer } from "./fake-server.ts";
import { ATTENDED } from "./fixtures.ts";
import { exampleGrant } from "./recall-fixtures.ts";

const CARRIED = "A's carried line: Initech closes in March";
const FRESH = "A's fresh line: the Initech board meets Friday";
const SESSION = "5f0c1b2a-4d5e-4f60-8a7b-9c8d7e6f5a4b" as SessionId;
let root: string;
let dataDir: string;
let folder: string;
let server: FakeServer;
let store: GrantStore;
let gidA: string;
let hosts: string[];
let onAsk: () => Promise<Response> | Response;
const realFetch = globalThis.fetch;

/** /mcp and the brief are answered here; the sign-in's own requests go to the fake server. */
const localOnly = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  hosts.push(url.hostname);
  if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
    throw new Error(`A test asked ${url.hostname}: only localhost may be reached`);
  }
  if (url.pathname === "/mcp") return await onAsk();
  if (url.pathname === "/recall/brief") return Response.json({ lines: [] });
  return await realFetch(input, init);
}) as typeof fetch;

const recalled = (text: string): Response =>
  Response.json({
    jsonrpc: "2.0",
    id: 1,
    result: toolAnswerOf(
      resultOf("recall", 200, {
        items: [{ text, heading: null, occurred_at: null, memory_ids: [] }],
      }),
    ),
  });
const env = (): Record<string, string> => ({ ...ATTENDED, CLAUDE_PLUGIN_DATA: dataDir });
const command = (verb: "allow" | "off", origin: string) =>
  runRecallCommand([verb], {
    dataDir,
    store,
    origin,
    fetch: localOnly,
    open: browser(),
    startRefresh: () => {},
  });
const prompt = () =>
  promptRecall(
    { session: SESSION, turn: undefined, cwd: folder, text: "What is the Initech plan?" },
    {
      dataDir,
      env: env(),
      home: root,
      now: Date.now(),
      fetch: localOnly,
      store,
      origin: "http://127.0.0.1:9",
      startedAt: performance.now(),
      deadlineMs: 5000,
    },
  );

beforeEach(async () => {
  globalThis.fetch = localOnly;
  useHost(CLAUDE_CODE);
  hosts = [];
  root = realpathSync(mkdtempSync(join(tmpdir(), "plugin-switch-")));
  dataDir = join(root, "data");
  folder = join(root, "code", "a");
  mkdirSync(folder, { recursive: true });
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  setRecall(dataDir, true);
  writeFileSync(join(dataDir, "recall-sign-in"), "", { mode: 0o600 });
  server = await fakeServer();
  store = new GrantStore(dataDir, { system: undefined, slot: "recall" });
  const grantA = exampleGrant({
    origin: "http://127.0.0.1:9",
    accessExpiresAt: Date.now() + 3_600_000,
    grantedAt: Date.now() - 60_000,
  });
  await store.write(grantA);
  gidA = grantIdOf(grantA);
  useGrantId(dataDir, gidA);
  onAsk = () => recalled(CARRIED);
  const token = claimLate(dataDir, SESSION) ?? "";
  expect(
    await runLate(
      { session: SESSION, question: "What closes in March?", token },
      {
        dataDir,
        env: env(),
        now: Date.now(),
        store,
        origin: "http://127.0.0.1:9",
        fetch: localOnly,
        startRefresh: () => {},
        allowed: () => true,
      },
    ),
  ).toBe("kept");
});

afterEach(async () => {
  globalThis.fetch = realFetch;
  await server.close();
  rmSync(root, { recursive: true, force: true });
  expect(hosts.length).toBeGreaterThan(0);
  expect(hosts.every((host) => host === "127.0.0.1" || host === "localhost")).toBe(true);
});

it("adds both kinds of line while the sign-in stays", async () => {
  onAsk = () => recalled(FRESH);
  const { block } = await prompt();
  expect(block).toContain(CARRIED);
  expect(block).toContain(FRESH);
});

for (const [answer, said] of [
  ["answered", () => recalled(FRESH)],
  ["refused", () => new Response("{}", { status: 401 })],
] as const) {
  it(`adds nothing of A's once recall allow switches to B, its recall ${answer}`, async () => {
    onAsk = async () => {
      await command("allow", server.origin);
      return said();
    };
    expect(await prompt()).toMatchObject({ block: undefined, lines: 0 });
    const noted = currentGrantId(dataDir);
    expect(noted).toBeDefined();
    expect(noted).not.toBe(gidA);
  });
}

it("adds nothing once recall is turned off", async () => {
  onAsk = async () => {
    await command("off", server.origin);
    return recalled(FRESH);
  };
  expect(await prompt()).toMatchObject({ block: undefined, lines: 0 });
});

/** As an earlier release left it: signed in, with no sign-in noted and so nothing carried. */
const unnoted = (): void => clearRecallContent(dataDir);

it("still adds its lines when its own sign-in is first noted on its way", async () => {
  unnoted();
  onAsk = () => {
    expect(noteFirstGrantId(dataDir, gidA)).toBe(true);
    return recalled(FRESH);
  };
  expect((await prompt()).block).toContain(FRESH);
});

it("adds nothing of A's when B is the first sign-in noted", async () => {
  unnoted();
  onAsk = async () => {
    await command("allow", server.origin);
    return recalled(FRESH);
  };
  expect(await prompt()).toMatchObject({ block: undefined, lines: 0 });
});

/** As Cursor and OpenCode ask, within the prompt: recallWith with eraseChecks, at `origin`. */
const askedInPrompt = (origin: string, carried: readonly string[] = []) =>
  recallWith(
    { session: SESSION, cwd: folder, text: "What is the Initech plan?" },
    {
      dataDir,
      env: env(),
      home: root,
      now: Date.now(),
      fetch: localOnly,
      store,
      origin,
      deadlineMs: 5000,
      startRefresh: () => {},
      carried,
      ...eraseChecks(dataDir),
    },
  );

describe("a prompt that begins once recall allow noted B, before B is stored", () => {
  /** Runs `recall allow`, with `ask` begun and its recall asked just before B is stored. */
  async function promptInWindow(ask: () => Promise<RecallResult>, open = browser()) {
    let begun: Promise<RecallResult> | undefined;
    const asking = Promise.withResolvers<void>();
    const stored = Promise.withResolvers<void>();
    onAsk = async () => {
      asking.resolve();
      await stored.promise;
      return recalled(FRESH);
    };
    const write = store.write.bind(store);
    store.write = async (grant) => {
      begun = ask();
      await asking.promise;
      const kept = await write(grant);
      stored.resolve();
      return kept;
    };
    await runRecallCommand(["allow"], {
      dataDir,
      store,
      origin: server.origin,
      fetch: localOnly,
      open,
      startRefresh: () => {},
    });
    return await begun;
  }

  for (const [host, ask] of [
    ["Claude Code", prompt],
    ["Cursor and OpenCode", () => askedInPrompt("http://127.0.0.1:9")],
  ] as const) {
    it(`adds nothing of A's (${host})`, async () => {
      expect(await promptInWindow(ask)).toMatchObject({ block: undefined, lines: 0 });
      expect(currentGrantId(dataDir)).not.toBe(gidA);
    });
  }

  it("adds nothing of A's when two recall allow commands overlap", async () => {
    await store.remove();
    const grantA = exampleGrant({
      origin: server.origin,
      accessExpiresAt: Date.now() + 3_600_000,
      grantedAt: Date.now() - 60_000,
    });
    const write = store.write.bind(store);
    const go = browser();
    // A's command finishes while B's waits for the browser.
    const open: typeof go = async (url) => {
      useGrantId(dataDir, grantIdOf(grantA));
      await write(grantA);
      return await go(url);
    };
    const added = await promptInWindow(() => askedInPrompt(server.origin), open);
    expect(added).toMatchObject({ block: undefined, lines: 0 });
    expect(currentGrantId(dataDir)).not.toBe(grantIdOf(grantA));
  });
});

it("adds nothing carried from A when B is stored before the prompt asks", async () => {
  onAsk = () => recalled(FRESH);
  const read = store.read.bind(store);
  let switched = false;
  store.read = async (now) => {
    if (!switched) {
      switched = true;
      await command("allow", server.origin);
    }
    return await read(now);
  };
  // Answered as B, the sign-in noted by then, so only the note at the start tells of A.
  const { block } = await askedInPrompt(server.origin, [`- ${CARRIED}`]);
  expect(switched).toBe(true);
  expect(currentGrantId(dataDir)).not.toBe(gidA);
  expect(block).toBeUndefined();
});

it("counts a sign-in first noted since as a change when no one was asked", () => {
  unnoted();
  const checks = eraseChecks(dataDir);
  expect(checks.overtaken(undefined)).toBe(false);
  useGrantId(dataDir, gidA);
  expect(checks.overtaken(undefined)).toBe(true);
});
