// The recall hooks' counts of their own runs (src/hook-stats.ts), run as the hooks run them: what
// the machine keeps, that only a recall made anyway carries them, that they never hold text, that
// they can never block or fail a prompt, and that every off, sign-out and forget clears them.
//
// The prompt hook waits for no recall (stage-6-launch D713): each prompt's recall goes out from
// its background hook, so a prompt here runs both hooks, as Claude Code does.

import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  HOOK_STATS_HEADER,
  type HookRun,
  hookStatsOf,
  MAX_HOOK_RUNS,
} from "@metaphorlabs/contract/hooks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type BackgroundResult, runBackground } from "../src/background.ts";
import { runControls } from "../src/controls.ts";
import { CLAUDE_CODE, GrantStore, type SessionId, useHost } from "../src/core.ts";
import {
  MAX_LOG_BYTES,
  MAX_RUNS_BYTES,
  RUNS_FILE,
  recordHookRun,
  runsIn,
  STALE_SENDING_MS,
  takeHookStats,
} from "../src/hook-stats.ts";
import type { PromptId } from "../src/payload.ts";
import { RECALL_CACHE_DIR, recallOn, recallWith, setRecall } from "../src/recall.ts";
import {
  clearRecallContent,
  grantIdOf,
  HOOKS_DIR,
  noteSaysWhy,
  useGrantId,
} from "../src/recall-cache.ts";
import { claimLate, noteTurn } from "../src/recall-late.ts";
import { type RunOptions, runHook } from "../src/run.ts";
import { PLUGIN_VERSION } from "../src/version.ts";
import { ATTENDED } from "./fixtures.ts";
import {
  exampleGrant,
  keptBrief,
  keptCarry,
  NOW,
  recallAnswer,
  SESSION,
} from "./recall-fixtures.ts";

// Every hook gets its own fetch and a loopback origin. The network guard every plugin test loads
// (network-guard.setup.ts) fails any test that tries to leave this machine.
const ORIGIN = "http://127.0.0.1:9";

const S = SESSION as SessionId;
const QUESTION = "Which test runner does the billing repo use?";
const LINE = "- The billing repo runs its tests with pnpm test [from m2]";
const TURN = "0b6f3c1e-9a52-4d0e-8f3a-2c7d5e1b9a40";

interface Asked {
  readonly url: string;
  readonly stats: string | null;
}

let root: string;
let dataDir: string;
let folder: string;
let store: GrantStore;
let asked: Asked[];
let answer: () => Response | "throw";
let background: BackgroundResult;

beforeEach(async () => {
  useHost(CLAUDE_CODE);
  root = realpathSync(mkdtempSync(join(tmpdir(), "plugin-hook-stats-")));
  dataDir = join(root, "data");
  folder = join(root, "code", "example");
  mkdirSync(folder, { recursive: true });
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  setRecall(dataDir, true);
  store = new GrantStore(dataDir, { system: undefined, slot: "recall" });
  await store.write(exampleGrant({ origin: ORIGIN }));
  // Signed in with `recall allow`, which notes the sign-in the cache serves.
  useGrantId(dataDir, grantIdOf(exampleGrant({ origin: ORIGIN })));
  writeFileSync(join(dataDir, "recall-signed-in"), "", { mode: 0o600 });
  asked = [];
  background = {};
  answer = () => recallAnswer(LINE);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const env = (): Record<string, string> => ({ ...ATTENDED, CLAUDE_PLUGIN_DATA: dataDir });

const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  asked.push({ url, stats: new Headers(init?.headers).get(HOOK_STATS_HEADER) });
  const got = answer();
  if (got === "throw") throw new TypeError("fetch failed");
  return got;
}) as typeof fetch;

function options(part: Partial<RunOptions> = {}): RunOptions {
  return {
    home: root,
    now: NOW,
    clock: () => performance.now(),
    startedAt: performance.now(),
    fetch: fakeFetch,
    recallStore: store,
    origin: ORIGIN,
    startRefresh: () => {},
    ...part,
  };
}

/** Runs `stdin` through the background hook, as Claude Code does beside the hook. */
async function inBackground(stdin: string): Promise<void> {
  background = await runBackground(stdin, env(), {
    home: root,
    clock: () => NOW,
    fetch: fakeFetch,
    store,
    origin: ORIGIN,
    wait: { waitMs: 200, pollMs: 5 },
  });
}

/** A prompt: the prompt hook's answer, after its background hook ran the recall it named. */
async function prompt(
  text = QUESTION,
  part: Partial<RunOptions> = {},
): Promise<string | undefined> {
  const stdin = JSON.stringify({
    session_id: SESSION,
    cwd: folder,
    hook_event_name: "UserPromptSubmit",
    prompt: text,
    prompt_id: TURN,
  });
  const out = await runHook(stdin, env(), options(part));
  await inBackground(stdin);
  return out;
}

const start = () =>
  runHook(
    JSON.stringify({
      session_id: SESSION,
      cwd: folder,
      hook_event_name: "SessionStart",
      source: "startup",
    }),
    env(),
    options(),
  );

const hooks = (...parts: string[]) => join(dataDir, RECALL_CACHE_DIR, HOOKS_DIR, ...parts);
const log = (): string =>
  existsSync(hooks(RUNS_FILE)) ? readFileSync(hooks(RUNS_FILE), "utf8") : "";
const runs = (): HookRun[] => runsIn(log()).runs;

/** The context a hook's printed JSON adds. */
function added(out: string | undefined): string {
  const json: unknown = JSON.parse(out ?? "{}");
  return String(Reflect.get(Reflect.get(Object(json), "hookSpecificOutput"), "additionalContext"));
}

/** What the last request's header said. */
const lastSent = () => hookStatsOf(asked.at(-1)?.stats ?? undefined);

describe("what a hook counts", () => {
  it("a prompt's recall: its outcome, time, lines and characters", async () => {
    const gid = grantIdOf(exampleGrant({ origin: ORIGIN }));
    useGrantId(dataDir, gid);
    keptCarry(dataDir, S, gid, [LINE], NOW);
    // Counted where nothing takes the log, to read it here.
    const out = await runHook(
      JSON.stringify({
        session_id: SESSION,
        cwd: folder,
        hook_event_name: "UserPromptSubmit",
        prompt: QUESTION,
        prompt_id: TURN,
      }),
      env(),
      options(),
    );
    expect(out).toContain(LINE);
    const [run, ...rest] = runs();
    expect(rest).toEqual([]);
    expect(run).toMatchObject({ hook: "prompt", outcome: "late", lines: 1 });
    expect(run?.ms).toBeGreaterThanOrEqual(0);
    // Every character the hook added, as code points.
    expect(run?.chars).toBe(Array.from(added(out)).length);
  });

  it("a session's start, with no brief cached: `uncached`, sent only to a server that reads it", async () => {
    await start();
    expect(runs()).toMatchObject([{ hook: "session-start", outcome: "uncached", lines: 0 }]);
    const before = takeHookStats(dataDir, "claude-code", PLUGIN_VERSION);
    expect(hookStatsOf(before)?.runs).toMatchObject([{ outcome: "nothing" }]);
    noteSaysWhy(dataDir, true);
    await start();
    const after = takeHookStats(dataDir, "claude-code", PLUGIN_VERSION);
    expect(hookStatsOf(after)?.runs).toMatchObject([{ outcome: "uncached" }]);
  });

  it("a session's start that added brief lines from the cache", async () => {
    const gid = grantIdOf(exampleGrant({ origin: ORIGIN }));
    expect(keptBrief(dataDir, gid, [LINE], NOW - 1000)).toBe(true);
    const out = await start();
    expect(runs()).toEqual([
      {
        hook: "session-start",
        outcome: "cached",
        ms: expect.any(Number),
        lines: 1,
        chars: Array.from(added(out)).length,
      },
    ]);
  });

  it("a session's start that drops brief lines that are only image placeholders", async () => {
    const gid = grantIdOf(exampleGrant({ origin: ORIGIN }));
    const brief = ["- (due 2026-12-20) [Image #4]", "- [Image #5]", LINE];
    expect(keptBrief(dataDir, gid, brief, NOW - 1000)).toBe(true);
    const out = await start();
    expect(added(out)).toContain(LINE);
    expect(added(out)).not.toContain("due 2026-12-20");
    expect(added(out)).not.toMatch(/^-$/m);
    expect(runs()).toMatchObject([{ hook: "session-start", outcome: "cached", lines: 1 }]);
  });

  it("small talk and a question asked before, with nothing sent", async () => {
    await prompt();
    await prompt("thanks!");
    await prompt();
    expect(asked).toHaveLength(1);
    // The first prompt's run went out with its own recall.
    expect(lastSent()?.runs.map((run) => run.outcome)).toEqual(["late"]);
    expect(runs().map((run) => run.outcome)).toEqual(["skipped", "asked-before"]);
  });

  it("a recall handed to the background hook, which waits for none", async () => {
    answer = () => "throw";
    await prompt();
    expect(background.late).toBe("failed");
    expect(lastSent()?.runs.map((run) => run.outcome)).toEqual(["late"]);
  });

  it("nothing while recall is off, and sends nothing", async () => {
    setRecall(dataDir, false);
    await prompt();
    await start();
    expect(asked).toEqual([]);
    expect(existsSync(hooks())).toBe(false);
  });

  it("nothing for a subagent's prompt", async () => {
    await runHook(
      JSON.stringify({
        session_id: SESSION,
        cwd: folder,
        hook_event_name: "UserPromptSubmit",
        prompt: QUESTION,
        agent_id: "a1",
      }),
      env(),
      options(),
    );
    expect(log()).toBe("");
  });
});

describe("what a recall carries", () => {
  it("the runs since the last recall, on the next recall made anyway, then never again", async () => {
    await start();
    await prompt();
    // The background hook's recall carried the session's start and the prompt's own run, which
    // the prompt hook counted before it named the recall.
    expect(lastSent()).toEqual({
      client: "claude-code",
      version: PLUGIN_VERSION,
      dropped: 0,
      runs: [
        expect.objectContaining({ hook: "session-start", outcome: "nothing" }),
        expect.objectContaining({ hook: "prompt", outcome: "late" }),
      ],
    });
    await prompt("thanks!");
    await prompt("And which one does the ledger use?");
    expect(asked).toHaveLength(2);
    expect(lastSent()?.runs.map((run) => run.outcome)).toEqual(["skipped", "late"]);
    expect(log()).toBe("");
  });

  it("nothing when there is nothing to carry", async () => {
    const token = claimLate(dataDir, S);
    if (token === undefined) throw new Error("no token");
    noteTurn(dataDir, S, TURN as PromptId, { token, refresh: false });
    await inBackground(
      JSON.stringify({
        session_id: SESSION,
        cwd: folder,
        hook_event_name: "UserPromptSubmit",
        prompt: QUESTION,
        prompt_id: TURN,
      }),
    );
    expect(background.late).toBe("kept");
    expect(asked).toEqual([{ url: `${ORIGIN}/mcp`, stats: null }]);
  });

  it("nothing on a turn whose recall never goes out", async () => {
    await start();
    await prompt("thanks!");
    expect(asked).toEqual([]);
    // Still on the machine for the next recall.
    expect(runs()).toHaveLength(2);
  });

  it("nothing when signed out: the counts stay for no one and nothing is sent", async () => {
    await store.remove();
    await start();
    await prompt();
    expect(asked).toEqual([]);
  });

  it("runs once at most: a recall that fails loses what it carried", async () => {
    await start();
    answer = () => "throw";
    await prompt();
    expect(asked[0]?.stats).not.toBeNull();
    answer = () => recallAnswer(LINE);
    await prompt("And which one does the ledger use?");
    // Only the second prompt's own run: the session's start and the first prompt's went with the
    // recall that failed.
    expect(lastSent()?.runs.map((run) => [run.hook, run.outcome])).toEqual([["prompt", "late"]]);
  });

  it("each run once when two recalls take the log at the same time", () => {
    for (let at = 0; at < 10; at += 1) {
      recordHookRun(dataDir, { hook: "prompt", outcome: "skipped", ms: at, lines: 0, chars: 0 });
    }
    const first = takeHookStats(dataDir, "claude-code", PLUGIN_VERSION);
    const second = takeHookStats(dataDir, "claude-code", PLUGIN_VERSION);
    expect(hookStatsOf(first)?.runs).toHaveLength(10);
    expect(second).toBeUndefined();
    expect(readdirSync(hooks())).toEqual([]);
  });

  it("the newest MAX_HOOK_RUNS runs, with the rest and those past the log's room as dropped", () => {
    let written = 0;
    while ((statSync(hooks(RUNS_FILE), { throwIfNoEntry: false })?.size ?? 0) < MAX_RUNS_BYTES) {
      recordHookRun(dataDir, {
        hook: "session-start",
        outcome: "asked-before",
        ms: written,
        lines: 0,
        chars: 0,
      });
      written += 1;
    }
    for (let extra = 0; extra < 5; extra += 1) {
      recordHookRun(dataDir, { hook: "prompt", outcome: "late", ms: 1, lines: 0, chars: 0 });
    }
    const sent = hookStatsOf(takeHookStats(dataDir, "claude-code", PLUGIN_VERSION));
    expect(sent?.runs).toHaveLength(MAX_HOOK_RUNS);
    expect(sent?.runs.at(-1)?.ms).toBe(written - 1);
    expect(sent?.dropped).toBe(written - MAX_HOOK_RUNS + 5);
  });

  it("a log that stops growing once full", () => {
    const record = () =>
      recordHookRun(dataDir, { hook: "prompt", outcome: "late", ms: 1, lines: 0, chars: 0 });
    const size = () => statSync(hooks(RUNS_FILE)).size;
    record();
    // Filled to a few bytes short here, as filling it a run at a time takes thousands of writes.
    const almost = MAX_LOG_BYTES - 10;
    appendFileSync(hooks(RUNS_FILE), "d\n".repeat(MAX_LOG_BYTES).slice(0, almost - size()));
    record();
    expect(size()).toBeGreaterThan(almost);
    for (let at = 0; at < 50; at += 1) record();
    const full = size();
    expect(full).toBeLessThanOrEqual(MAX_LOG_BYTES);
    record();
    expect(size()).toBe(full);
    expect(statSync(hooks(RUNS_FILE)).mode & 0o777).toBe(0o600);
    expect(statSync(hooks()).mode & 0o777).toBe(0o700);
  });
});

describe("no text from the person", () => {
  it("in the log or the header, whatever was typed or recalled", async () => {
    const typed = "canary-7731-private";
    answer = () => recallAnswer(`- ${typed} is the project code [from m9]`);
    for (const text of [
      `${typed} what is the project code?`,
      `${typed}\n0 0 0 prompt answered`,
      `prompt answered 1 2 3 ${typed}`,
      "😀".repeat(50),
    ]) {
      await prompt(text);
    }
    await prompt("And which one does the ledger use?");
    for (const line of log().split("\n").filter(Boolean)) {
      expect(line).toMatch(/^(session-start|prompt) [a-z-]+ \d+ \d+ \d+$/);
    }
    for (const { stats } of asked) {
      expect(stats ?? "").not.toContain(typed);
      expect(stats ?? "").not.toContain(SESSION);
      expect(stats ?? "").not.toContain(TURN);
      expect(stats ?? "").not.toContain(root);
      expect(stats ?? "").toMatch(/^[\x20-\x7e]*$/);
    }
  });

  it("refuses a run that isn't one rather than writing it", () => {
    // A caller that slipped text into a run: never written.
    const run: HookRun = { hook: "prompt", outcome: "answered", ms: 1, lines: 1, chars: 1 };
    recordHookRun(dataDir, Object.assign({}, run, { outcome: "my prompt" }));
    recordHookRun(dataDir, Object.assign({}, run, { ms: -1 }));
    recordHookRun(dataDir, Object.assign({}, run, { chars: Number.NaN }));
    expect(log()).toBe("");
  });

  it("reads a line it didn't write as dropped, never as a run", () => {
    expect(runsIn("prompt answered 1 2 3\nmy prompt text\nprompt answered 1 2 3 4\nd\n")).toEqual({
      runs: [{ hook: "prompt", outcome: "answered", ms: 1, lines: 2, chars: 3 }],
      dropped: 3,
    });
  });
});

describe("never blocks or fails a prompt", () => {
  it("with a log that is a link, a folder, or open to others", async () => {
    const elsewhere = join(root, "elsewhere.log");
    writeFileSync(elsewhere, "");
    const breakers: Array<() => void> = [
      () => {
        mkdirSync(hooks(), { recursive: true, mode: 0o700 });
        symlinkSync(elsewhere, hooks(RUNS_FILE));
      },
      () => mkdirSync(hooks(RUNS_FILE), { recursive: true, mode: 0o700 }),
      () => {
        mkdirSync(hooks(), { recursive: true, mode: 0o777 });
      },
      () => {
        mkdirSync(join(dataDir, RECALL_CACHE_DIR), { recursive: true, mode: 0o700 });
        writeFileSync(hooks(), "not a folder");
      },
    ];
    for (const [at, breakIt] of breakers.entries()) {
      rmSync(hooks(), { recursive: true, force: true });
      breakIt();
      // A new line each time, since a line is added once a session.
      const line = `- The ledger runs on Postgres ${at} [from m${at}]`;
      answer = () => recallAnswer(line);
      const out = await prompt(`${QUESTION} ${at}`);
      // This prompt's line is kept for the next one; the last one's may come with it.
      expect(out ?? "").not.toContain(line);
      expect(background.late).toBe("kept");
      expect(readFileSync(elsewhere, "utf8")).toBe("");
    }
  });

  it("with a log that is a link, when a run is written", () => {
    const elsewhere = join(root, "elsewhere.log");
    writeFileSync(elsewhere, "");
    mkdirSync(hooks(), { recursive: true, mode: 0o700 });
    symlinkSync(elsewhere, hooks(RUNS_FILE));
    expect(() =>
      recordHookRun(dataDir, { hook: "prompt", outcome: "late", ms: 1, lines: 0, chars: 0 }),
    ).not.toThrow();
    expect(readFileSync(elsewhere, "utf8")).toBe("");
  });

  it.skipIf(process.platform === "win32")(
    "with a FIFO where the log should be that something is reading",
    () => {
      mkdirSync(hooks(), { recursive: true, mode: 0o700 });
      expect(spawnSync("mkfifo", [hooks(RUNS_FILE)]).status).toBe(0);
      // With a reader already there, opening it to write succeeds: only the check that it is a
      // file keeps a run from going down the pipe.
      const reader = openSync(hooks(RUNS_FILE), constants.O_RDONLY | constants.O_NONBLOCK);
      try {
        recordHookRun(dataDir, { hook: "prompt", outcome: "late", ms: 1, lines: 0, chars: 0 });
        const got = Buffer.alloc(64);
        let read = 0;
        try {
          read = readSync(reader, got);
        } catch (error) {
          // Nothing written and a writer gone, or never there: either way, nothing to read.
          if (!(error instanceof Error && "code" in error && error.code === "EAGAIN")) throw error;
        }
        expect(read).toBe(0);
      } finally {
        closeSync(reader);
      }
    },
  );

  it("when the counts can't be read or written at all", () => {
    rmSync(join(dataDir, RECALL_CACHE_DIR), { recursive: true, force: true });
    writeFileSync(join(dataDir, RECALL_CACHE_DIR), "not a folder");
    expect(takeHookStats(dataDir, "claude-code", PLUGIN_VERSION)).toBeUndefined();
    expect(() =>
      recordHookRun(dataDir, { hook: "prompt", outcome: "late", ms: 1, lines: 0, chars: 0 }),
    ).not.toThrow();
  });

  it.skipIf(process.platform === "win32")(
    "with a FIFO where the log should be, which would block an open",
    () => {
      for (const mode of ["record", "take"]) {
        rmSync(hooks(), { recursive: true, force: true });
        mkdirSync(hooks(), { recursive: true, mode: 0o700 });
        expect(spawnSync("mkfifo", [hooks(RUNS_FILE)]).status).toBe(0);
        // In a process of its own: a blocked open would hang this one past any test timeout.
        const child = spawnSync(
          process.execPath,
          [join(import.meta.dirname, "hook-stats-child.ts"), mode, dataDir],
          { encoding: "utf8", timeout: 10_000 },
        );
        expect(child.error).toBeUndefined();
        expect(child.stdout).toBe("returned\n");
      }
    },
  );

  it("takes no log by making or repairing the cache's folders", () => {
    rmSync(join(dataDir, RECALL_CACHE_DIR), { recursive: true, force: true });
    expect(takeHookStats(dataDir, "claude-code", PLUGIN_VERSION)).toBeUndefined();
    expect(existsSync(join(dataDir, RECALL_CACHE_DIR))).toBe(false);
    writeFileSync(join(dataDir, RECALL_CACHE_DIR), "not a folder");
    expect(takeHookStats(dataDir, "claude-code", PLUGIN_VERSION)).toBeUndefined();
    // Left for recall's own checks, which turn the prompt's lines away (recall-hook.test.ts).
    expect(readFileSync(join(dataDir, RECALL_CACHE_DIR), "utf8")).toBe("not a folder");
  });

  it("when taking the counts throws", async () => {
    const result = await recallWith(
      { session: S, cwd: folder, text: QUESTION },
      {
        dataDir,
        env: env(),
        home: root,
        now: NOW,
        fetch: fakeFetch,
        store,
        origin: ORIGIN,
        startRefresh: () => {},
        hookStats: () => {
          throw new Error("unreadable");
        },
      },
    );
    expect(result).toMatchObject({ outcome: "answered", lines: 1 });
    expect(asked).toEqual([{ url: `${ORIGIN}/mcp`, stats: null }]);
  });
});

describe("cleared", () => {
  const fill = () =>
    recordHookRun(dataDir, { hook: "prompt", outcome: "late", ms: 1, lines: 0, chars: 0 });

  it("when recall is turned off", async () => {
    fill();
    await runControls(["recall", "off"], {
      dataDir,
      session: S,
      store: new GrantStore(dataDir, { system: undefined }),
      recallStore: store,
      now: () => NOW,
      fetch: fakeFetch,
    });
    expect(existsSync(hooks())).toBe(false);
  });

  it("when recall is turned off while a prompt's recall is out", async () => {
    answer = () => {
      setRecall(dataDir, false);
      clearRecallContent(dataDir);
      return recallAnswer(LINE);
    };
    await prompt();
    expect(recallOn(dataDir)).toBe(false);
    expect(existsSync(hooks())).toBe(false);
  });

  it("of logs taken aside by a hook that died before sending them", () => {
    mkdirSync(hooks(), { recursive: true, mode: 0o700 });
    writeFileSync(hooks("0123456789ab.sending"), "prompt answered 1 1 1\n", { mode: 0o600 });
    recordHookRun(dataDir, { hook: "prompt", outcome: "late", ms: 2, lines: 0, chars: 0 });
    // A fresh one may be another recall's, still being read: it stays.
    takeHookStats(dataDir, "claude-code", PLUGIN_VERSION);
    expect(readdirSync(hooks())).toEqual(["0123456789ab.sending"]);
    recordHookRun(dataDir, { hook: "prompt", outcome: "late", ms: 3, lines: 0, chars: 0 });
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + STALE_SENDING_MS + 1000);
      const sent = takeHookStats(dataDir, "claude-code", PLUGIN_VERSION);
      // Never sent: its runs are lost, as a failed recall's are.
      expect(hookStatsOf(sent)?.runs.map((run) => run.ms)).toEqual([3]);
    } finally {
      vi.useRealTimers();
    }
    expect(readdirSync(hooks())).toEqual([]);
  });

  it("on Metaphor's forget tool", async () => {
    fill();
    await runHook(
      JSON.stringify({
        session_id: SESSION,
        cwd: folder,
        hook_event_name: "PostToolUse",
        tool_name: "mcp__plugin_metaphor_metaphor__forget",
        tool_input: { id: "m1" },
      }),
      env(),
      options(),
    );
    expect(existsSync(hooks())).toBe(false);
  });

  it("when recall signs out or signs in again", () => {
    fill();
    // What the refresher's sign-out and the sign-in both call (refresh.ts, recall-command.ts).
    clearRecallContent(dataDir);
    expect(existsSync(hooks())).toBe(false);
  });
});
