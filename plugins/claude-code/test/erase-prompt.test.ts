// A prompt's recall answered user-erased by /mcp clears what the cache kept for the erased person,
// so a session start after it shows none of their lines. Every request must go to localhost
// (localOnly); each test checks who was asked.

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resultOf, toolAnswerOf } from "@metaphorlabs/mcp";
import { afterEach, beforeEach, expect, it } from "vitest";
import { refreshBrief } from "../src/brief.ts";
import { CLAUDE_CODE, GrantStore, type SessionId, useHost } from "../src/core.ts";
import { setRecall } from "../src/recall.ts";
import { currentGrantId, grantIdOf, putBrief, readBrief, useGrantId } from "../src/recall-cache.ts";
import { promptRecall } from "../src/recall-hook.ts";
import { erased } from "../src/recall-late.ts";
import { runHook } from "../src/run.ts";
import { ATTENDED } from "./fixtures.ts";
import { exampleGrant, heldMark, keptCarry, mcpErased } from "./recall-fixtures.ts";

const ORIGIN = "http://127.0.0.1:9";
const LINE = "- Erased person's plan: acquire Initech";
const CARRIED = "- Erased person's carried line: Initech closes in March";
const SESSION = "5f0c1b2a-4d5e-4f60-8a7b-9c8d7e6f5a4b" as SessionId;
const QUESTION = "What is the plan for Initech and who owns the acquisition?";
let root: string;
let dataDir: string;
let folder: string;
let store: GrantStore;
let gid: string;
let hosts: string[];
let paths: string[];
let answered: (path: string) => Promise<Response> | Response;

const localOnly = (async (input: string | URL | Request) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  hosts.push(url.hostname);
  paths.push(url.pathname);
  if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
    throw new Error(`A test asked ${url.hostname}: only localhost may be reached`);
  }
  return await answered(url.pathname);
}) as typeof fetch;

beforeEach(async () => {
  useHost(CLAUDE_CODE);
  hosts = [];
  paths = [];
  root = realpathSync(mkdtempSync(join(tmpdir(), "plugin-erase-prompt-")));
  dataDir = join(root, "data");
  folder = join(root, "code", "a");
  mkdirSync(folder, { recursive: true });
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  setRecall(dataDir, true);
  writeFileSync(join(dataDir, "recall-signed-in"), "", { mode: 0o600 });
  store = new GrantStore(dataDir, { system: undefined, slot: "recall" });
  const grant = exampleGrant({
    origin: ORIGIN,
    accessExpiresAt: Date.now() + 3_600_000,
    grantedAt: Date.now() - 60_000,
  });
  await store.write(grant);
  gid = grantIdOf(grant);
  useGrantId(dataDir, gid);
  expect(putBrief(dataDir, gid, [LINE], Date.now(), heldMark(dataDir))).toBe(true);
  expect(keptCarry(dataDir, SESSION, gid, [CARRIED], Date.now())).toBe(true);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  expect(hosts.length).toBeGreaterThan(0);
  expect(hosts.every((h) => h === "127.0.0.1")).toBe(true);
});

const env = (): Record<string, string> => ({ ...ATTENDED, CLAUDE_PLUGIN_DATA: dataDir });

for (const [shape, old] of [
  ["with its code", false],
  ["from a server before the code", true],
] as const) {
  it(`a prompt's recall answered user-erased by /mcp ${shape} leaves a session start none of the erased lines`, async () => {
    answered = () => mcpErased(old);
    const prompt = await promptRecall(
      { session: SESSION, turn: undefined, cwd: folder, text: QUESTION },
      {
        dataDir,
        env: env(),
        home: root,
        now: Date.now(),
        fetch: localOnly,
        store,
        origin: ORIGIN,
        startedAt: performance.now(),
        deadlineMs: 2000,
      },
    );
    expect(paths).toEqual(["/mcp"]);
    // The lines carried in were kept under the erased sign-in: none are added.
    expect(prompt).toEqual({ block: undefined, outcome: "failed", lines: 0 });
    expect(readBrief(dataDir, Date.now())).toBeUndefined();
    // The sign-in stays noted, so the next brief fetched is kept.
    expect(currentGrantId(dataDir)).toBe(gid);

    // A minute on, the brief is not yet due a fetch: the session start reads the cache alone.
    answered = () => Response.json({ lines: [] });
    const start = await runHook(
      JSON.stringify({
        session_id: "6a1d2c3b-5e6f-4071-9b8c-0d9e8f7a6b5c",
        cwd: folder,
        hook_event_name: "SessionStart",
        source: "startup",
      }),
      env(),
      {
        home: root,
        now: Date.now() + 60_000,
        fetch: localOnly,
        recallStore: store,
        origin: ORIGIN,
      },
    );
    expect(start ?? "").not.toContain(LINE);
    expect(start ?? "").not.toContain(CARRIED);
  });
}

it("a brief fetch begun after the prompt's hook started, before its erased answer, keeps nothing", async () => {
  const hookStart = Date.now() - 10_000;
  let release = (): void => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  answered = async (path) => {
    if (path === "/mcp") return mcpErased();
    // Read before the erase: the erased person's line.
    await gate;
    return Response.json({ lines: [LINE] });
  };
  // Another process's fetch, 5 s after the prompt's hook started.
  const fetching = refreshBrief({
    dataDir,
    env: env(),
    now: hookStart + 5_000,
    store,
    origin: ORIGIN,
    fetch: localOnly,
    startRefresh: () => {},
    maxMs: 5000,
  });
  while (!paths.includes("/recall/brief")) await new Promise((resolve) => setTimeout(resolve, 5));
  await promptRecall(
    { session: SESSION, turn: undefined, cwd: folder, text: QUESTION },
    {
      dataDir,
      env: env(),
      home: root,
      now: hookStart,
      fetch: localOnly,
      store,
      origin: ORIGIN,
      startedAt: performance.now(),
      deadlineMs: 2000,
    },
  );
  release();
  expect(await fetching).toBe("failed");
  expect(readBrief(dataDir, Date.now())).toBeUndefined();
});

it("a prompt whose recall another session's erase overtakes adds neither carried nor recalled lines", async () => {
  const FRESH = "- Erased person's fresh line: the Initech board meets Friday";
  answered = () => {
    // Another session's prompt was answered user-erased while this one's recall was on its way.
    erased(dataDir, gid);
    return Response.json({
      jsonrpc: "2.0",
      id: 1,
      result: toolAnswerOf(
        resultOf("recall", 200, {
          items: [{ text: FRESH.slice(2), heading: null, occurred_at: null, memory_ids: [] }],
        }),
      ),
    });
  };
  const prompt = await promptRecall(
    { session: SESSION, turn: undefined, cwd: folder, text: QUESTION },
    {
      dataDir,
      env: env(),
      home: root,
      now: Date.now(),
      fetch: localOnly,
      store,
      origin: ORIGIN,
      startedAt: performance.now(),
      deadlineMs: 2000,
    },
  );
  expect(paths).toEqual(["/mcp"]);
  expect(prompt.block).toBeUndefined();
  expect(prompt.lines).toBe(0);
});
