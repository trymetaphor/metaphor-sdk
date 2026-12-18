// Recall in Claude Code's hooks (src/run.ts, src/recall-hook.ts), run as the hook runs them: the
// JSON it prints, what it adds and when, that it never waits on the network past its deadline,
// and that every sign-out, forget and end clears what it cached.

import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BRIEF_NOTE } from "../src/brief.ts";
import { runControls } from "../src/controls.ts";
import { CLAUDE_CODE, GrantStore, type SessionId, useHost } from "../src/core.ts";
import { host } from "../src/host.ts";
import type { PromptId } from "../src/payload.ts";
import { readRemotes } from "../src/policy.ts";
import { CARRIED_NOTE, PROMPT_NOTE, RECALL_CACHE_DIR, setRecall } from "../src/recall.ts";
import {
  BRIEF_DIR,
  CARRY_DIR,
  forgotSince,
  grantIdOf,
  LATE_DIR,
  projectIdOf,
  putBrief,
  putCarry,
  useGrantId,
} from "../src/recall-cache.ts";
import { PROMPT_BUDGET_MS, PROMPT_DEADLINE_MS, RESERVE_MS } from "../src/recall-hook.ts";
import { claimLate, noteTurn, TURN_SUFFIX, VERDICT_WAIT_MS } from "../src/recall-late.ts";
import { type RunOptions, runHook } from "../src/run.ts";
import { ATTENDED, gitRepo } from "./fixtures.ts";
import {
  exampleGrant,
  fakeFetch,
  NOW,
  ORIGIN,
  recallAnswer,
  SESSION,
  type Sent,
} from "./recall-fixtures.ts";

const S = SESSION as SessionId;
const GID = grantIdOf(exampleGrant());
const ONE = "- Ana prefers short answers (2026-11-02) [from m1]";
const TWO = "- The billing repo runs its tests with pnpm test [from m2]";
const THREE = "- The team chose Postgres for the ledger [from m3]";
const QUESTION = "Which test runner does the billing repo use?";
const TURN = "0b6f3c1e-9a52-4d0e-8f3a-2c7d5e1b9a40";

let root: string;
let dataDir: string;
let folder: string;
let store: GrantStore;
let sent: Sent[];
let refreshes: number;
let answer: Parameters<typeof fakeFetch>[1];

beforeEach(async () => {
  useHost(CLAUDE_CODE);
  root = realpathSync(mkdtempSync(join(tmpdir(), "plugin-recall-hook-")));
  dataDir = join(root, "data");
  folder = join(root, "code", "example");
  mkdirSync(folder, { recursive: true });
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  setRecall(dataDir, true);
  store = new GrantStore(dataDir, { system: undefined, slot: "recall" });
  await store.write(exampleGrant());
  sent = [];
  refreshes = 0;
  answer = () => recallAnswer(TWO);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const env = (): Record<string, string> => ({ ...ATTENDED, CLAUDE_PLUGIN_DATA: dataDir });

/** The hook as Claude Code runs it, with the clock started at the hook's start. */
function options(part: Partial<RunOptions> = {}): RunOptions {
  const started = performance.now();
  return {
    home: root,
    now: NOW,
    clock: () => performance.now(),
    startedAt: started,
    fetch: fakeFetch(sent, (url, body) => answer(url, body)),
    recallStore: store,
    origin: ORIGIN,
    startRefresh: () => {
      refreshes += 1;
    },
    ...part,
  };
}

const run = (payload: Record<string, unknown>, part: Partial<RunOptions> = {}) =>
  runHook(JSON.stringify(payload), env(), options(part));

const start = (source = "startup", extra: Record<string, unknown> = {}) =>
  run({ session_id: SESSION, cwd: folder, hook_event_name: "SessionStart", source, ...extra });

const prompt = (
  text = QUESTION,
  extra: Record<string, unknown> = {},
  part: Partial<RunOptions> = {},
) =>
  run(
    {
      session_id: SESSION,
      cwd: folder,
      hook_event_name: "UserPromptSubmit",
      prompt: text,
      prompt_id: TURN,
      ...extra,
    },
    part,
  );

/** The prompt hook's word on the session's last turn, for the background hook, if any. */
function verdict(): string | undefined {
  const path = cache(LATE_DIR, `${SESSION}${TURN_SUFFIX}`);
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

/** Whether the prompt hook named a late recall for the background hook. */
const named = (): boolean => /^\S+ [0-9a-f]{32} /.test(verdict() ?? "");

/** The context a hook's printed JSON adds, checking it is that and nothing more. */
function added(out: string | undefined, event: string): string {
  expect(out).toBeDefined();
  const json: unknown = JSON.parse(out ?? "");
  expect(json).toEqual({
    hookSpecificOutput: { hookEventName: event, additionalContext: expect.any(String) },
  });
  return String(Reflect.get(Reflect.get(Object(json), "hookSpecificOutput"), "additionalContext"));
}

const cache = (...parts: string[]): string => join(dataDir, RECALL_CACHE_DIR, ...parts);

describe("SessionStart", () => {
  it("prints nothing when recall is off, so capture alone works as before", async () => {
    setRecall(dataDir, false);
    expect(await start()).toBeUndefined();
  });

  it("prints nothing when no person is at the session", async () => {
    const out = await runHook(
      JSON.stringify({ session_id: SESSION, cwd: folder, hook_event_name: "SessionStart" }),
      { CLAUDE_PLUGIN_DATA: dataDir },
      options(),
    );
    expect(out).toBeUndefined();
  });

  it("says recall is on, and asks the network nothing", async () => {
    const text = added(await start(), "SessionStart");
    expect(text).toContain("Metaphor recall is on");
    expect(text).not.toContain(BRIEF_NOTE);
    expect(sent).toHaveLength(0);
  });

  it("adds the cached brief at once, with no network wait", async () => {
    putBrief(dataDir, GID, projectIdOf(folder), [ONE], NOW - 1000);
    const text = added(await start(), "SessionStart");
    expect(text).toContain(BRIEF_NOTE);
    expect(text).toContain(ONE);
    expect(sent).toHaveLength(0);
  });

  it("never adds a brief line twice in a session, but again after a clear or compaction", async () => {
    putBrief(dataDir, GID, projectIdOf(folder), [ONE], NOW - 1000);
    expect(added(await start(), "SessionStart")).toContain(ONE);
    expect(added(await start("resume"), "SessionStart")).not.toContain(ONE);
    expect(added(await start("clear"), "SessionStart")).toContain(ONE);
    expect(added(await start("compact"), "SessionStart")).toContain(ONE);
  });

  it("adds no brief from another sign-in", async () => {
    putBrief(dataDir, GID, projectIdOf(folder), [ONE], NOW - 1000);
    useGrantId(dataDir, grantIdOf(exampleGrant({ grantedAt: 5 })));
    expect(added(await start(), "SessionStart")).not.toContain(ONE);
  });
});

describe("UserPromptSubmit", () => {
  it("adds what recall found as hidden context, and prints nothing else", async () => {
    const out = vi.spyOn(process.stdout, "write");
    const err = vi.spyOn(process.stderr, "write");
    const text = added(await prompt(), "UserPromptSubmit");
    expect(text).toContain(PROMPT_NOTE);
    expect(text).toContain(TWO);
    expect(out).not.toHaveBeenCalled();
    expect(err).not.toHaveBeenCalled();
  });

  it("asks nothing for small talk", async () => {
    expect(await prompt("thanks!")).toBeUndefined();
    expect(sent).toHaveLength(0);
  });

  it("asks nothing for a subagent's prompt, or for another agent running the hook", async () => {
    expect(await prompt(QUESTION, { agent_id: "a1" })).toBeUndefined();
    expect(await prompt(QUESTION, { cursor_version: "2.0" })).toBeUndefined();
    const grok = await runHook(
      JSON.stringify({
        session_id: SESSION,
        cwd: folder,
        hook_event_name: "UserPromptSubmit",
        prompt: QUESTION,
      }),
      { ...env(), GROK_SESSION_ID: SESSION },
      options(),
    );
    expect(grok).toBeUndefined();
    expect(sent).toHaveLength(0);
  });

  it("never adds a line twice in a session, from the brief, a carry or a recall", async () => {
    putBrief(dataDir, GID, projectIdOf(folder), [ONE], NOW - 1000);
    await start();
    answer = () => recallAnswer([ONE, TWO].join("\n"));
    const text = added(await prompt(), "UserPromptSubmit");
    expect(text).toContain(TWO);
    expect(text).not.toContain(ONE);
    putCarry(dataDir, S, GID, [TWO, THREE], NOW);
    answer = () => recallAnswer(ONE);
    const next = added(await prompt("And the ledger database?"), "UserPromptSubmit");
    expect(next).toContain(THREE);
    expect(next).not.toContain(TWO);
    expect(next).not.toContain(ONE);
  });

  it("adds lines a late recall carried, once, on the next prompt", async () => {
    useGrantId(dataDir, GID);
    putCarry(dataDir, S, GID, [THREE], NOW);
    const text = added(await prompt(), "UserPromptSubmit");
    expect(text).toContain(CARRIED_NOTE);
    expect(text).toContain(THREE);
    expect(existsSync(cache(CARRY_DIR, `${SESSION}.json`))).toBe(false);
  });

  it("adds carried lines for small talk too, without asking", async () => {
    useGrantId(dataDir, GID);
    putCarry(dataDir, S, GID, [THREE], NOW);
    expect(added(await prompt("ok"), "UserPromptSubmit")).toContain(THREE);
    expect(sent).toHaveLength(0);
  });
});

/** The UserPromptSubmit hook Claude Code waits for, as hooks.json declares it. */
function promptHookTimeoutMs(): number {
  const json: unknown = JSON.parse(
    readFileSync(new URL("../hooks/hooks.json", import.meta.url), "utf8"),
  );
  const groups: unknown = Reflect.get(Reflect.get(Object(json), "hooks"), "UserPromptSubmit");
  if (!Array.isArray(groups)) throw new Error("hooks.json has no UserPromptSubmit hooks");
  const waited = groups
    .flatMap((group: unknown) => {
      const list: unknown = Reflect.get(Object(group), "hooks");
      return Array.isArray(list) ? list : [];
    })
    .filter((hook: unknown) => Reflect.get(Object(hook), "async") !== true);
  expect(waited).toHaveLength(1);
  const seconds: unknown = Reflect.get(Object(waited[0]), "timeout");
  if (typeof seconds !== "number") throw new Error("the prompt hook has no timeout");
  return seconds * 1000;
}

/**
 * A fetch that answers `ms` after the hook's start, by the hook's own clock, unless the request
 * is aborted first.
 */
function answersAt(ms: number, startedAt: number): typeof fetch {
  const inner = fakeFetch(sent, (url, body) => answer(url, body));
  return (async (input: string | URL | Request, init?: RequestInit) => {
    await new Promise<void>((resolve, reject) => {
      const signal = init?.signal;
      const timer = setTimeout(resolve, Math.max(0, startedAt + ms - performance.now()));
      const stop = () => {
        clearTimeout(timer);
        reject(signal?.reason ?? new Error("aborted"));
      };
      if (signal?.aborted) stop();
      else signal?.addEventListener("abort", stop, { once: true });
    });
    return await inner(input, init);
  }) as typeof fetch;
}

describe("the deadline", () => {
  it("waits about a second for recall, with a reserve inside the budget for the writes after it", () => {
    // stage-6-launch D553: about 1 s, until server recall is fast enough to lower it (D554).
    expect(PROMPT_DEADLINE_MS).toBe(1000);
    expect(PROMPT_DEADLINE_MS + RESERVE_MS).toBe(PROMPT_BUDGET_MS);
  });

  it("answers well inside the timeout Claude Code kills the prompt hook at", () => {
    // Room for Node's start and a loaded machine, as the late test below allows, at least twice.
    expect(PROMPT_BUDGET_MS + 2 * 700).toBeLessThan(promptHookTimeoutMs());
  });

  it("keeps the background hook waiting past the prompt hook's answer", () => {
    expect(VERDICT_WAIT_MS).toBeGreaterThanOrEqual(PROMPT_BUDGET_MS + 700);
  });

  it("adds a recall that answers at 700 ms to the prompt it was asked for", async () => {
    const started = performance.now();
    const out = await prompt(QUESTION, {}, { startedAt: started, fetch: answersAt(700, started) });
    expect(added(out, "UserPromptSubmit")).toContain(TWO);
    expect(named()).toBe(false);
    expect(verdict()).toBe(`${TURN} - -`);
  });

  it("hands a recall that answers at 1,200 ms to the next prompt, within the timeout", async () => {
    const started = performance.now();
    const out = await prompt(QUESTION, {}, { startedAt: started, fetch: answersAt(1200, started) });
    const took = performance.now() - started;
    expect(out).toBeUndefined();
    expect(named()).toBe(true);
    expect(took).toBeLessThan(PROMPT_BUDGET_MS + 700);
    expect(took).toBeLessThan(promptHookTimeoutMs());
  });

  it("adds nothing when recall is late, names a late recall, and returns in time", async () => {
    answer = () => "hang";
    const started = performance.now();
    expect(await prompt()).toBeUndefined();
    const took = performance.now() - started;
    expect(named()).toBe(true);
    // The budget, with room for a loaded machine.
    expect(took).toBeLessThan(PROMPT_BUDGET_MS + 700);
  });

  it("names a question once: the same question later asks nothing", async () => {
    answer = () => "hang";
    await prompt();
    expect(named()).toBe(true);
    await prompt();
    expect(named()).toBe(false);
    expect(verdict()).toMatch(/^\S+ - -$/);
  });

  it("keeps the claim and the verdict owner-only, with no word of the prompt in them", async () => {
    answer = () => "hang";
    await prompt();
    for (const path of [cache(LATE_DIR, SESSION), cache(LATE_DIR, `${SESSION}${TURN_SUFFIX}`)]) {
      const text = readFileSync(path, "utf8");
      expect(text).not.toMatch(/test|runner|billing/i);
      if (process.platform !== "win32") expect(statSync(path).mode & 0o077).toBe(0);
    }
  });

  it("names no late recall without a turn ID, and writes no verdict", async () => {
    answer = () => "hang";
    await prompt(QUESTION, { prompt_id: undefined });
    expect(verdict()).toBeUndefined();
    expect(existsSync(cache(LATE_DIR, SESSION))).toBe(false);
  });

  it("asks nothing once the hook's own start used the deadline up", async () => {
    const out = await prompt(QUESTION, {}, { startedAt: performance.now() - PROMPT_DEADLINE_MS });
    expect(out).toBeUndefined();
    expect(sent).toHaveLength(0);
    expect(named()).toBe(true);
  });

  it("never fails or blocks a prompt on a dead network, a refusal or a bad answer", async () => {
    const answers: Parameters<typeof fakeFetch>[1][] = [
      () => "throw",
      () => new Response("", { status: 401 }),
      () => new Response("", { status: 500 }),
      () => new Response("<html>", { status: 200 }),
      () => Response.json({ result: { content: "x" } }),
    ];
    for (const [i, each] of answers.entries()) {
      answer = each;
      const started = performance.now();
      // Without a turn ID, so the hook starts the sign-in's renewal itself, as before.
      expect(await prompt(`${QUESTION} ${i}`, { prompt_id: undefined })).toBeUndefined();
      expect(performance.now() - started).toBeLessThan(PROMPT_DEADLINE_MS + 700);
    }
    expect(refreshes).toBe(1);
    expect(verdict()).toBeUndefined();
  });

  it("leaves the sign-in's renewal to the background hook when the turn has an ID", async () => {
    answer = () => new Response("", { status: 401 });
    expect(await prompt()).toBeUndefined();
    expect(refreshes).toBe(0);
    expect(verdict()).toBe(`${TURN} - refresh`);
  });

  it("never fails a prompt on a cache it can't use", async () => {
    mkdirSync(cache(), { recursive: true, mode: 0o700 });
    rmSync(cache(), { recursive: true });
    // A file where the cache's folder should be.
    const { writeFileSync } = await import("node:fs");
    writeFileSync(cache(), "x");
    expect(await prompt()).toBeUndefined();
  });
});

describe("clearing what recall cached", () => {
  async function fill(): Promise<void> {
    putBrief(dataDir, GID, projectIdOf(folder), [ONE], NOW - 1000);
    putCarry(dataDir, S, GID, [TWO], NOW);
    claimLate(dataDir, S);
    noteTurn(dataDir, S, TURN as PromptId, { token: undefined, refresh: false });
  }

  const nothingKept = (): void => {
    expect(existsSync(cache(BRIEF_DIR))).toBe(false);
    expect(existsSync(cache(CARRY_DIR))).toBe(false);
    expect(existsSync(cache(LATE_DIR, SESSION))).toBe(false);
    expect(verdict()).toBeUndefined();
  };

  it("on Metaphor's forget tool, and notes the forget for work under way", async () => {
    await fill();
    const out = await run({
      session_id: SESSION,
      cwd: folder,
      hook_event_name: "PostToolUse",
      tool_name: "mcp__plugin_metaphor_metaphor__forget",
      tool_input: { id: "m1" },
    });
    expect(out).toBeUndefined();
    nothingKept();
    expect(forgotSince(dataDir, NOW)).toBe(true);
  });

  it("not on another tool", async () => {
    await fill();
    await run({
      session_id: SESSION,
      hook_event_name: "PostToolUse",
      tool_name: "mcp__other__forget",
    });
    expect(existsSync(cache(BRIEF_DIR))).toBe(true);
  });

  it("when the session ends: its carry, its late recall and its added lines", async () => {
    await fill();
    await prompt();
    expect(existsSync(cache(`${SESSION}.json`))).toBe(true);
    await run({ session_id: SESSION, hook_event_name: "SessionEnd", reason: "exit" });
    expect(existsSync(cache(CARRY_DIR, `${SESSION}.json`))).toBe(false);
    expect(existsSync(cache(LATE_DIR, SESSION))).toBe(false);
    expect(verdict()).toBeUndefined();
    expect(existsSync(cache(`${SESSION}.json`))).toBe(false);
  });

  it("says, before recall is allowed, that a late recall comes with the next prompt", async () => {
    setRecall(dataDir, false);
    const text = await runControls(["recall", "on"], controls());
    // D111's approved words, with the wait D553 set: the sentence quotes the wait, not the budget.
    expect(PROMPT_DEADLINE_MS).toBe(1000);
    expect(text).toContain(
      "If Metaphor takes longer than 1 second, the prompt goes on without it, and what it finds is added to your next prompt.",
    );
    expect(text).toContain("added to your next prompt");
  });

  it("when recall is turned off", async () => {
    await fill();
    expect(await runControls(["recall", "off"], controls())).toContain("off");
    expect(existsSync(cache())).toBe(false);
  });

  it("when capture is turned off, or a session's capture is forgotten", async () => {
    for (const words of [["off"], ["forget-session"], ["forget-session", SESSION]]) {
      await fill();
      await runControls(words, controls());
      nothingKept();
    }
  });

  function controls() {
    return {
      dataDir,
      session: S,
      store: new GrantStore(dataDir, { system: undefined }),
      recallStore: store,
      now: () => NOW,
      fetch: fakeFetch(sent, () => new Response("", { status: 503 })),
    };
  }
});

describe("what the hook reads", () => {
  it("prints nothing for input that is not a hook's", async () => {
    for (const stdin of [undefined, "", "not json", "[]", "null", JSON.stringify({ x: 1 })]) {
      expect(await runHook(stdin, env(), options())).toBeUndefined();
    }
  });
});

describe("reading a repo's remotes", () => {
  const path = process.env.PATH;
  let log: string;

  afterEach(() => {
    process.env.PATH = path;
  });

  /** Makes `folder` a repo, names a remote in the deny list, and puts `script` first as git. */
  function withGit(script: (realGit: string) => string): void {
    gitRepo(folder, "git@git.example.com:Acme/App.git");
    writeFileSync(
      join(dataDir, "capture.json"),
      JSON.stringify({ on: true, deny: ["git.example.com/other"], allow: [] }),
    );
    const realGit = execFileSync("/usr/bin/env", ["which", "git"], { encoding: "utf8" }).trim();
    const bin = join(root, "bin");
    mkdirSync(bin, { recursive: true });
    log = join(root, "git.log");
    writeFileSync(join(bin, "git"), script(realGit));
    chmodSync(join(bin, "git"), 0o755);
    process.env.PATH = `${bin}:${path ?? ""}`;
  }

  const runs = (): number =>
    existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).length : 0;

  it.skipIf(process.platform === "win32")(
    "never holds a prompt past its budget on a git that hangs, and puts the host back",
    async () => {
      withGit(() => "#!/bin/sh\nexec sleep 30\n");
      const before = host();
      // A short deadline of its own keeps the bound under git's own kill at 1,500 ms
      // (GIT_TIMEOUT_MS), so a hook that waited for that kill instead of its deadline fails here.
      const deadlineMs = 200;
      const started = performance.now();
      expect(await prompt(QUESTION, {}, { startedAt: started, deadlineMs })).toBeUndefined();
      expect(performance.now() - started).toBeLessThan(deadlineMs + RESERVE_MS + 700);
      // Remotes not read in time deny the turn: nothing was asked.
      expect(sent).toHaveLength(0);
      expect(host()).toBe(before);
    },
  );

  it.skipIf(process.platform === "win32")(
    "reads the remotes once for capture and recall together",
    async () => {
      withGit((realGit) => `#!/bin/sh\necho run >> "${log}"\nexec "${realGit}" "$@"\n`);
      // The first run of a new script can wait on the system's check of it, past git's own
      // timeout, so it runs once before anything is counted.
      execFileSync(join(root, "bin", "git"), ["--version"], { timeout: 30_000 });
      rmSync(log);
      await readRemotes(folder, AbortSignal.timeout(5000));
      const once = runs();
      expect(once).toBeGreaterThan(0);
      rmSync(log);
      const text = added(await prompt(), "UserPromptSubmit");
      expect(text).toContain(TWO);
      expect(runs()).toBe(once);
    },
  );
});
