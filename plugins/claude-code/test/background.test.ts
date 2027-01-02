// The background hooks (src/background.ts): what each does beside the event's own hook, that its
// waits are bounded, and that it does nothing the prompt hook didn't name.

import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type BackgroundOptions, runBackground } from "../src/background.ts";
import { BRIEF_PATH } from "../src/brief.ts";
import { CLAUDE_CODE, GrantStore, type SessionId, useHost } from "../src/core.ts";
import type { PromptId } from "../src/payload.ts";
import { RECALL_CACHE_DIR, setRecall } from "../src/recall.ts";
import {
  BRIEF_DIR,
  CARRY_DIR,
  FORGOT_FILE,
  GRANT_ID_FILE,
  grantIdOf,
  LATE_DIR,
  takeCarry,
  useGrantId,
} from "../src/recall-cache.ts";
import { promptRecall } from "../src/recall-hook.ts";
import { claimLate, noteTurn } from "../src/recall-late.ts";
import {
  OLDER_RECALL_SIGNED_IN_FILE,
  RECALL_GRANT_FILE,
  RECALL_SIGNED_IN_FILE,
} from "../src/token-store.ts";
import { ATTENDED } from "./fixtures.ts";
import { exampleGrant, keptBrief, NOW, ORIGIN, recallAnswer, SESSION } from "./recall-fixtures.ts";

const S = SESSION as SessionId;
const TURN = "0b6f3c1e-9a52-4d0e-8f3a-2c7d5e1b9a40" as PromptId;
const OTHER = "7d1e0c2a-3b4f-4e5d-9a8b-1c2d3e4f5a6b" as PromptId;
const QUESTION = "Which test runner does the billing repo use?";
const LINE = "- The billing repo runs its tests with pnpm test [from m2]";
const QUICK = { waitMs: 200, pollMs: 10 };

/** One request the fake server saw, with the headers it came with. */
interface Seen {
  readonly url: string;
  readonly headers: Headers;
}

let root: string;
let dataDir: string;
let folder: string;
let store: GrantStore;
let seen: Seen[];
let answer: (url: string) => Response | "hang";

beforeEach(async () => {
  useHost(CLAUDE_CODE);
  root = realpathSync(mkdtempSync(join(tmpdir(), "plugin-background-")));
  dataDir = join(root, "data");
  folder = join(root, "code", "example");
  mkdirSync(folder, { recursive: true });
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  setRecall(dataDir, true);
  store = new GrantStore(dataDir, { system: undefined, slot: "recall" });
  await store.write(exampleGrant());
  // Signed in with `recall allow`, which notes the sign-in the cache serves.
  useGrantId(dataDir, grantIdOf(exampleGrant()));
  seen = [];
  answer = () => recallAnswer(LINE);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const env = (): Record<string, string> => ({ ...ATTENDED, CLAUDE_PLUGIN_DATA: dataDir });

const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  seen.push({ url, headers: new Headers(init?.headers) });
  const got = answer(url);
  if (got !== "hang") return got;
  return await new Promise<Response>((_, reject) => {
    const signal = init?.signal;
    const stop = () => reject(signal?.reason ?? new Error("aborted"));
    if (signal?.aborted) stop();
    else signal?.addEventListener("abort", stop, { once: true });
  });
}) as typeof fetch;

function options(part: Partial<BackgroundOptions> = {}): BackgroundOptions {
  return {
    home: root,
    clock: () => NOW,
    fetch: fetchFn,
    store,
    origin: ORIGIN,
    wait: QUICK,
    lateCheckMs: 10,
    ...part,
  };
}

const promptInput = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    session_id: SESSION,
    prompt_id: TURN,
    cwd: folder,
    hook_event_name: "UserPromptSubmit",
    prompt: QUESTION,
    ...extra,
  });

const startInput = () =>
  JSON.stringify({
    session_id: SESSION,
    cwd: folder,
    hook_event_name: "SessionStart",
    source: "startup",
  });

const signIn = (): void => writeFileSync(join(dataDir, "recall-sign-in"), "", { mode: 0o600 });

/** The prompt hook's word, as it leaves it when its recall ran late. */
function lateVerdict(turn: PromptId = TURN): string {
  const token = claimLate(dataDir, S);
  if (token === undefined) throw new Error("no token");
  noteTurn(dataDir, S, turn, { token, refresh: false });
  return token;
}

describe("on a prompt", () => {
  beforeEach(signIn);

  it("finishes the late recall the prompt hook named, for the next prompt", async () => {
    const token = lateVerdict();
    const got = await runBackground(promptInput(), env(), options());
    expect(got).toEqual({ verdict: "late", late: "kept" });
    expect(takeCarry(dataDir, S, NOW + 1000)).toEqual([LINE]);
    // The late recall carries its token as the request's key, and nothing of the question.
    expect(seen[0]?.headers.get("idempotency-key")).toBe(token);
  });

  it("does nothing more when the prompt hook's recall needed no help", async () => {
    noteTurn(dataDir, S, TURN, { token: undefined, refresh: false });
    expect(await runBackground(promptInput(), env(), options())).toEqual({ verdict: "done" });
    expect(seen).toEqual([]);
  });

  it("exits by its bound, asking nothing, when the prompt hook died without a word", async () => {
    const started = performance.now();
    expect(await runBackground(promptInput(), env(), options())).toEqual({ verdict: "none" });
    expect(performance.now() - started).toBeLessThan(200 + 500);
    expect(seen).toEqual([]);
  });

  it("waits for a verdict written after it started, before the claim existed", async () => {
    expect(existsSync(join(dataDir, RECALL_CACHE_DIR, LATE_DIR, SESSION))).toBe(false);
    setTimeout(() => lateVerdict(), 50);
    const got = await runBackground(promptInput(), env(), options());
    expect(got).toEqual({ verdict: "late", late: "kept" });
  });

  it("ignores a verdict left for an earlier turn", async () => {
    lateVerdict(OTHER);
    expect(await runBackground(promptInput(), env(), options())).toEqual({ verdict: "none" });
    expect(seen).toEqual([]);
  });

  it("stops, keeping nothing, once a newer prompt claims the session", async () => {
    lateVerdict();
    answer = () => "hang";
    const running = runBackground(promptInput(), env(), options());
    setTimeout(() => claimLate(dataDir, S), 50);
    expect(await running).toEqual({ verdict: "late", late: "replaced" });
    expect(existsSync(join(dataDir, RECALL_CACHE_DIR, CARRY_DIR, `${SESSION}.json`))).toBe(false);
  });

  it("renews the sign-in when the prompt hook asked", async () => {
    noteTurn(dataDir, S, TURN, { token: undefined, refresh: true });
    const got = await runBackground(promptInput(), env(), options());
    expect(got.verdict).toBe("done");
    expect(got.refreshed).toBeDefined();
  });

  it("does nothing, and waits for nothing, while recall is off or signed out", async () => {
    lateVerdict();
    setRecall(dataDir, false);
    const started = performance.now();
    expect(await runBackground(promptInput(), env(), options({ wait: { waitMs: 5000 } }))).toEqual(
      {},
    );
    rmSync(join(dataDir, "recall-sign-in"));
    setRecall(dataDir, true);
    expect(await runBackground(promptInput(), env(), options({ wait: { waitMs: 5000 } }))).toEqual(
      {},
    );
    expect(performance.now() - started).toBeLessThan(1000);
    expect(seen).toEqual([]);
  });

  it("does nothing for a subagent's prompt, a prompt with no turn ID, or another agent's", async () => {
    lateVerdict();
    for (const input of [
      promptInput({ agent_id: "sub-1", agent_type: "Explore" }),
      promptInput({ prompt_id: undefined }),
      "not json",
      "",
    ]) {
      expect(await runBackground(input, env(), options())).toEqual({});
    }
    expect(await runBackground(promptInput(), {}, options())).toEqual({});
    expect(seen).toEqual([]);
  });

  it("finishes what the prompt hook started, sending the same key on both recalls", async () => {
    answer = () => "hang";
    const sync = await promptRecall(
      { session: S, turn: TURN, cwd: folder, text: QUESTION },
      {
        dataDir,
        env: env(),
        home: root,
        now: NOW,
        fetch: fetchFn,
        store,
        origin: ORIGIN,
        startedAt: performance.now(),
        deadlineMs: 100,
      },
    );
    expect(sync.outcome).toBe("late");
    answer = () => recallAnswer(LINE);
    expect(await runBackground(promptInput(), env(), options())).toEqual({
      verdict: "late",
      late: "kept",
    });
    expect(seen).toHaveLength(2);
    const [first, second] = seen.map((each) => each.headers.get("idempotency-key"));
    expect(first).toMatch(/^[0-9a-f]{32}$/);
    expect(second).toBe(first);
  });
});

describe("when a session starts", () => {
  it("fetches a newer brief when the cached one is old", async () => {
    signIn();
    answer = (url) =>
      new URL(url).pathname === BRIEF_PATH
        ? Response.json({ memories: [] })
        : new Response("", { status: 404 });
    const got = await runBackground(startInput(), env(), options());
    expect(got.brief).toBeDefined();
    expect(got.brief).not.toBe("fresh");
    expect(seen.map((each) => new URL(each.url).pathname)).toEqual([BRIEF_PATH]);
  });

  it("fetches none while the cached brief is fresh", async () => {
    signIn();
    keptBrief(dataDir, grantIdOf(exampleGrant()), [LINE], NOW - 1000);
    expect(await runBackground(startInput(), env(), options())).toEqual({ brief: "fresh" });
    expect(seen).toEqual([]);
  });

  it("deletes the brief an update left behind, once its sign-in isn't used any more", async () => {
    keptBrief(dataDir, grantIdOf(exampleGrant()), [LINE], NOW - 1000);
    const briefs = join(dataDir, RECALL_CACHE_DIR, BRIEF_DIR);
    expect(await runBackground(startInput(), env(), options())).toEqual({ brief: "fresh" });
    // As an update leaves it: the old version's note, which no longer counts.
    rmSync(join(dataDir, RECALL_SIGNED_IN_FILE));
    rmSync(join(dataDir, RECALL_GRANT_FILE));
    writeFileSync(join(dataDir, OLDER_RECALL_SIGNED_IN_FILE), "");
    await runBackground(startInput(), env(), options());
    expect(existsSync(briefs)).toBe(false);
  });

  it("fetches nothing while recall is off, and still prunes", async () => {
    setRecall(dataDir, false);
    const old = join(dataDir, RECALL_CACHE_DIR);
    mkdirSync(old, { recursive: true, mode: 0o700 });
    const stale = join(old, `${"1".repeat(8)}-0000-4000-8000-${"0".repeat(12)}.json`);
    writeFileSync(stale, '{"asked":[],"lines":[]}', { mode: 0o600 });
    const { utimesSync } = await import("node:fs");
    const longAgo = (NOW - 30 * 24 * 60 * 60 * 1000) / 1000;
    utimesSync(stale, longAgo, longAgo);
    // The sign-in and forget notes keep their own times, however old the file.
    const notes = [join(old, GRANT_ID_FILE), join(old, FORGOT_FILE)];
    writeFileSync(notes[0] ?? "", "0".repeat(32), { mode: 0o600 });
    writeFileSync(notes[1] ?? "", String(NOW), { mode: 0o600 });
    for (const note of notes) utimesSync(note, longAgo, longAgo);
    expect(await runBackground(startInput(), env(), options())).toEqual({});
    expect(existsSync(stale)).toBe(false);
    expect(notes.filter((note) => existsSync(note))).toEqual(notes);
    expect(seen).toEqual([]);
  });
});
