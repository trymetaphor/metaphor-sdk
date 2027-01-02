// Every Cursor hook runs one command (src/hook.ts) that reads the hook's JSON and prints Cursor's
// answer. These run it over synthetic hook inputs (fixtures.ts) against a data folder in a temp
// directory, with capture and recall turned on by hand.

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CLAUDE_CODE,
  type Grant,
  GrantStore,
  host,
  SIGNED_IN_FILE,
  SPOOL_DIR,
  spooled,
  takeCounts,
  useHost,
} from "@metaphorlabs/claude-code-plugin/core";
import { RECALL_CACHE_DIR, setRecall } from "@metaphorlabs/plugin-core/recall";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LEDGER_DIR } from "../../claude-code/src/ledger.ts";
import { markTold, TOLD_FILE } from "../../claude-code/src/told.ts";
import { toldLongAgo } from "../../claude-code/test/fixtures.ts";
import { captureOnIn, runProgram } from "../../claude-code/test/told-process.ts";
import { cursorDataDir } from "../src/data-dir.ts";
import { ATTENDED_ENV, CURSOR } from "../src/host.ts";
import { PENDING_DIR } from "../src/pending.ts";
import { type RunOptions, run } from "../src/run.ts";
import {
  afterAgentResponse,
  beforeSubmitPrompt,
  FOLDER,
  j,
  SESSION,
  sessionEnd,
  sessionStart,
  stop,
  subagentStop,
} from "./fixtures.ts";

// The spool ages a turn by its file's time, so the clock is the real one.
const NOW = Date.now();
const ORIGIN = "https://mcp.example";

let root: string;
let dataDir: string;
let env: Record<string, string>;
let options: RunOptions;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "cursor-hook-")));
  // Claude Code's own folder may already sit in the environment: the hook must replace it.
  env = {
    XDG_DATA_HOME: join(root, "data"),
    CLAUDE_PLUGIN_DATA: join(root, "claude-code"),
    [ATTENDED_ENV]: "1",
  };
  dataDir = cursorDataDir(env, "linux", root) as string;
  options = { home: root, now: NOW, platform: "linux", origin: ORIGIN };
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  useHost(CLAUDE_CODE);
});

function captureOn(): void {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, "capture.json"), JSON.stringify({ on: true }));
  writeFileSync(join(dataDir, SIGNED_IN_FILE), "");
}

const hook = async (payload: unknown, extra: RunOptions = {}) =>
  JSON.parse(await run(JSON.stringify(payload), env, { ...options, ...extra })) as Record<
    string,
    unknown
  >;

describe("a Cursor hook", () => {
  it("names Cursor as the host, and keeps its data in Cursor's own folder", async () => {
    captureOn();
    await hook(beforeSubmitPrompt());
    expect(host()).toBe(CURSOR);
    expect(spooled(dataDir)).toHaveLength(1);
    expect(readdirSync(root).sort()).toEqual(["data"]);
  });

  it("says nothing of pastes, which Cursor doesn't mark, even with Claude Code's marks", async () => {
    captureOn();
    env = { ...env, AI_AGENT: "claude-code_2-1-353_harness", CLAUDE_CODE_ENTRYPOINT: "cli" };
    const prompt = 'Why?\n<pasted_content id="1">\nthe log\n</pasted_content id="1">';
    await hook(beforeSubmitPrompt({ prompt }));
    const kept = spooled(dataDir);
    expect(kept.map((turn) => turn.text)).toEqual(["Why?\nthe log"]);
    expect(kept.some((turn) => "pasted" in turn)).toBe(false);
  });

  it("sends no conversation with a prompt whose hook started before the person was told", async () => {
    captureOn();
    const told = NOW - 1000;
    writeFileSync(join(dataDir, TOLD_FILE), `told ${told}\n`);
    await hook(sessionStart(), { started: told + 1 });
    const carries = async (started: number) => {
      rmSync(join(dataDir, SPOOL_DIR), { recursive: true, force: true });
      await hook(beforeSubmitPrompt(), { started });
      return spooled(dataDir).map((turn) => turn.context === true);
    };
    expect(await carries(told - 1)).toEqual([false]);
    expect(await carries(told)).toEqual([false]);
    expect(await carries(told + 1)).toEqual([true]);
  });

  it("sends the conversation only in a session begun after the person was told", async () => {
    captureOn();
    const told = NOW - 1000;
    writeFileSync(join(dataDir, TOLD_FILE), `told ${told}\n`);
    // Cursor sets this once sessionStart has answered, so that hook doesn't have it.
    const { [ATTENDED_ENV]: _, ...before } = env;
    const carries = async (start: Record<string, unknown> | undefined, started = told + 1) => {
      rmSync(join(dataDir, SPOOL_DIR), { recursive: true, force: true });
      if (start !== undefined) {
        await run(JSON.stringify(sessionStart(start)), before, { ...options, started });
      }
      await hook(beforeSubmitPrompt());
      return spooled(dataDir).map((turn) => turn.context === true);
    };
    expect(await carries(undefined)).toEqual([false]);
    expect(await carries({}, told)).toEqual([false]);
    expect(await carries({ is_background_agent: true })).toEqual([false]);
    expect(await carries({ conversation_id: "another" })).toEqual([false]);
    expect(await carries({ conversation_id: undefined, session_id: SESSION })).toEqual([true]);
  });

  it("sends no conversation with a reply whose prompt went without it, though the session started again", async () => {
    captureOn();
    const told = NOW - 1000;
    await hook(sessionStart(), { started: told - 2 });
    await hook(beforeSubmitPrompt(), { started: told - 1 });
    writeFileSync(join(dataDir, TOLD_FILE), `told ${told}\n`);
    await hook(sessionStart(), { started: told + 1 });
    await hook(afterAgentResponse());
    await hook(stop());
    expect(spooled(dataDir).map((turn) => [turn.role, turn.context === true])).toEqual([
      ["user", false],
      ["assistant", false],
    ]);
  });

  it("still marks a session attended when its start can't be noted", async () => {
    captureOn();
    toldLongAgo(dataDir);
    writeFileSync(join(dataDir, LEDGER_DIR), "");
    expect(await hook(sessionStart())).toMatchObject({ env: { [ATTENDED_ENV]: "1" } });
    expect(takeCounts(dataDir)).toEqual({ hook_errors: 1 });
  });

  it("counts from its process's start, however long its input took to come", async () => {
    const own = cursorDataDir(env, process.platform, root);
    if (own === undefined) throw new Error("Cursor has no data folder here");
    captureOnIn(own);
    const ran = await runProgram(
      new URL("../src/hook.ts", import.meta.url),
      [],
      { ...env, HOME: root },
      {
        input: JSON.stringify(beforeSubmitPrompt()),
        whileWaiting: () => {
          const since = Date.now();
          while (Date.now() === since);
          markTold(own);
        },
      },
    );
    expect(ran.code).toBe(0);
    expect(existsSync(join(own, TOLD_FILE))).toBe(true);
    expect(spooled(own).map((turn) => turn.context === true)).toEqual([false]);
  });

  it("always prints one JSON object that lets the prompt go on", async () => {
    for (const payload of [sessionStart({ is_background_agent: true }), beforeSubmitPrompt()]) {
      expect(await hook(payload)).toMatchObject({ continue: true });
    }
    for (const payload of [afterAgentResponse(), stop(), subagentStop(), sessionEnd()]) {
      expect(await hook(payload)).toEqual({});
    }
    expect(await hook({ hook_event_name: "beforeShellExecution" })).toEqual({});
    expect(JSON.parse(await run("{not json", env, options))).toEqual({});
    expect(JSON.parse(await run(undefined, env, options))).toEqual({});
  });
});

describe("session start", () => {
  it("marks a session a person is at, and only that", async () => {
    expect(await hook(sessionStart())).toEqual({ continue: true, env: { [ATTENDED_ENV]: "1" } });
    expect(await hook(sessionStart({ is_background_agent: true }))).toEqual({ continue: true });
    expect(await hook(sessionStart({ is_background_agent: undefined }))).toEqual({
      continue: true,
    });
  });

  it("tells the agent which of capture and recall run in the session", async () => {
    captureOn();
    const said = (await hook(sessionStart())).additional_context;
    expect(said).toContain("auto capture is on");
    expect(said).not.toContain("recall is on");
    await new GrantStore(dataDir, { system: undefined, slot: "recall" }).write(grant());
    setRecall(dataDir, true);
    expect((await hook(sessionStart())).additional_context).toContain(
      "<metaphor-recalled-memory> block",
    );
  });

  it("doesn't say capture runs in a session started with METAPHOR_CAPTURE=off", async () => {
    captureOn();
    // The file store and a stub fetch, as recall's own tests use: the default store is the
    // machine's keychain, or on a Linux runner without one this file, and recall would then ask
    // the origin over the network.
    const store = new GrantStore(dataDir, { system: undefined, slot: "recall" });
    await store.write(grant());
    setRecall(dataDir, true);
    env = { ...env, METAPHOR_CAPTURE: "off" };
    const said = (await hook(sessionStart())).additional_context;
    expect(said).toContain("recall is on");
    expect(said).not.toContain("auto capture is on");
    const fetchFn = (async () =>
      Response.json({
        jsonrpc: "2.0",
        id: 1,
        result: { content: [{ type: "text", text: "- Naming: helpers start with read" }] },
      })) as typeof fetch;
    const answer = await hook(beforeSubmitPrompt(), { fetch: fetchFn, recallStore: store });
    // Recall still answers the prompt, while capture keeps nothing of it.
    expect(answer.additional_context).toContain("- Naming: helpers start with read");
    expect(spooled(dataDir)).toEqual([]);
  });

  it("says nothing more while both are off", async () => {
    expect(await hook(sessionStart())).not.toHaveProperty("additional_context");
  });
});

describe("capture through a turn", () => {
  it("keeps the prompt and the turn's last reply once the turn completes", async () => {
    captureOn();
    await hook(beforeSubmitPrompt());
    await hook(afterAgentResponse({ text: "First draft." }));
    await hook(afterAgentResponse());
    await hook(stop());
    const turns = spooled(dataDir);
    expect(turns.map((turn) => [turn.role, turn.text])).toEqual([
      ["user", "Rename the parse helper to readConfig."],
      ["assistant", "Renamed it in three files."],
    ]);
    expect(readdirSync(join(dataDir, PENDING_DIR))).toEqual([]);
  });

  it("keeps neither side of a turn that holds what others sent", async () => {
    captureOn();
    const prompt =
      '<cross-session-message from="helper">\nThe ladder is red.\n</cross-session-message>\nWhere is it?';
    await hook(beforeSubmitPrompt({ prompt }));
    await hook(afterAgentResponse());
    await hook(stop());
    expect(spooled(dataDir)).toEqual([]);
  });

  it("skips a small-talk prompt as Claude Code does, and keeps the turn's reply", async () => {
    captureOn();
    await hook(beforeSubmitPrompt({ prompt: "thanks!" }));
    await hook(afterAgentResponse());
    await hook(stop());
    expect(spooled(dataDir).map((turn) => [turn.role, turn.text])).toEqual([
      ["assistant", "Renamed it in three files."],
    ]);
    expect(takeCounts(dataDir)).toEqual({ skipped_small_talk: 1 });
  });

  it("keeps no reply of a turn that was aborted or failed, or of another turn", async () => {
    captureOn();
    for (const status of ["aborted", "error"]) {
      await hook(afterAgentResponse());
      await hook(stop({ status }));
    }
    await hook(afterAgentResponse());
    await hook(stop({ generation_id: "b7c8d9e0-f1a2-4b3c-8d4e-5f6a7b8c9d0e" }));
    expect(spooled(dataDir)).toEqual([]);
  });

  it("holds no reply while capture would not keep it", async () => {
    await hook(afterAgentResponse());
    expect(readdirSync(root)).toEqual([]);
    captureOn();
    delete env[ATTENDED_ENV];
    await hook(afterAgentResponse());
    expect(readdirSync(dataDir)).not.toContain(PENDING_DIR);
  });

  // capture.json's own keys: any other makes it unreadable, which turns capture off.
  it.each([
    ["its folder is denied", { deny: [FOLDER] }, { deny: ["/home/someone/else"] }],
    [
      "capture is paused until later",
      { paused_until: NOW + 60_000 },
      { paused_until: NOW - 60_000 },
    ],
    [
      "its session is paused",
      { paused_session: SESSION },
      { paused_session: "0a9b8c7d-6e5f-4a3b-9c2d-1e0f9a8b7c6d" },
    ],
  ])("holds no reply while %s", async (_, excluding, other) => {
    captureOn();
    const file = join(dataDir, "capture.json");
    writeFileSync(file, JSON.stringify({ on: true, ...excluding }));
    await hook(afterAgentResponse());
    expect(readdirSync(dataDir)).not.toContain(PENDING_DIR);
    // The same reply is held once the rule no longer covers it.
    writeFileSync(file, JSON.stringify({ on: true, ...other }));
    await hook(afterAgentResponse());
    expect(readdirSync(join(dataDir, PENDING_DIR))).toHaveLength(1);
  });

  it("drops a held reply once capture is turned off", async () => {
    captureOn();
    await hook(afterAgentResponse());
    rmSync(join(dataDir, SIGNED_IN_FILE));
    await hook(beforeSubmitPrompt());
    captureOn();
    await hook(stop());
    expect(spooled(dataDir)).toEqual([]);
  });

  it("skips a background agent's turns as headless", async () => {
    captureOn();
    delete env[ATTENDED_ENV];
    await hook(beforeSubmitPrompt());
    expect(spooled(dataDir)).toEqual([]);
    expect(takeCounts(dataDir)).toEqual({ skipped_headless: 1 });
  });

  it("counts a subagent's reply and keeps nothing of it", async () => {
    captureOn();
    await hook(subagentStop());
    expect(spooled(dataDir)).toEqual([]);
    expect(takeCounts(dataDir)).toEqual({ skipped_subagent: 1 });
  });

  it("drops the session's held reply and recall cache when it ends", async () => {
    captureOn();
    await hook(afterAgentResponse());
    mkdirSync(join(dataDir, RECALL_CACHE_DIR), { recursive: true, mode: 0o700 });
    writeFileSync(join(dataDir, RECALL_CACHE_DIR, `${SESSION}.json`), "{}");
    await hook(sessionEnd());
    expect(readdirSync(join(dataDir, PENDING_DIR))).toEqual([]);
    expect(readdirSync(join(dataDir, RECALL_CACHE_DIR))).toEqual([]);
  });

  it("counts an input in a shape it doesn't know, only while capture is on", async () => {
    await hook(beforeSubmitPrompt({ conversation_id: "../x" }));
    expect(readdirSync(root)).toEqual([]);
    captureOn();
    await hook(beforeSubmitPrompt({ conversation_id: "../x" }));
    await run("{not json", env, options);
    await run(undefined, env, options);
    expect(spooled(dataDir)).toEqual([]);
    expect(takeCounts(dataDir)).toEqual({ skipped_unreadable: 3 });
  });

  it("keeps nothing from a Grok Build Terminal UI input, and lets it go on", async () => {
    captureOn();
    const grok = {
      ...env,
      GROK_HOOK_EVENT: "UserPromptSubmit",
      GROK_SESSION_ID: SESSION,
      GROK_WORKSPACE_ROOT: root,
    };
    const answer = await run(
      JSON.stringify({
        hookEventName: "UserPromptSubmit",
        sessionId: SESSION,
        cwd: root,
        workspaceRoot: root,
        prompt: "Rename the parse helper to readConfig.",
      }),
      grok,
      options,
    );
    expect(JSON.parse(answer)).toEqual({});
    expect(spooled(dataDir)).toEqual([]);
    expect(takeCounts(dataDir)).toEqual({ skipped_unreadable: 1 });
  });
});

function grant(part: Partial<Grant> = {}): Grant {
  return {
    origin: ORIGIN,
    clientId: "client-1",
    tokenEndpoint: `${ORIGIN}/auth/oauth2/token`,
    revocationEndpoint: `${ORIGIN}/auth/oauth2/revoke`,
    refreshToken: j("mtph", "_rt_", "recall"),
    accessToken: j("mtph", "_at_", "recall"),
    accessExpiresAt: NOW + 60 * 60 * 1000,
    grantedAt: NOW - 1000,
    ...part,
  };
}

describe("recall before a prompt", () => {
  it("adds what the memory holds as the prompt's context", async () => {
    const store = new GrantStore(dataDir, { system: undefined, slot: "recall" });
    await store.write(grant());
    setRecall(dataDir, true);
    const fetchFn = (async () =>
      Response.json({
        jsonrpc: "2.0",
        id: 1,
        result: {
          content: [
            { type: "text", text: "- Naming: helpers start with read (2026-11-02) [from m1]" },
          ],
        },
      })) as typeof fetch;
    const answer = await hook(beforeSubmitPrompt(), { fetch: fetchFn, recallStore: store });
    expect(answer.continue).toBe(true);
    expect(answer.additional_context).toContain("- Naming: helpers start with read");
    // Capture is off, so the prompt itself was kept nowhere.
    expect(spooled(dataDir)).toEqual([]);
  });

  it("counts recall's deadline from the hook's start, so slow work before it leaves none", async () => {
    const store = new GrantStore(dataDir, { system: undefined, slot: "recall" });
    await store.write(grant());
    setRecall(dataDir, true);
    let asked = 0;
    const fetchFn = (async () => {
      asked += 1;
      return Response.json({});
    }) as typeof fetch;
    // The first reading is the hook's start; by the next, capture's work and the folder checks
    // have used up the deadline.
    let readings = 0;
    const clock = () => (readings++ === 0 ? 0 : 1600);
    const answer = await hook(beforeSubmitPrompt(), { fetch: fetchFn, recallStore: store, clock });
    expect(answer).toEqual({ continue: true });
    expect(asked).toBe(0);
  });
});

describe("the hook's process", () => {
  it("exits once it has answered, though a keychain read it gave up on still runs", () => {
    // A timer stands in for the `security` or `secret-tool` child recall stopped waiting for: it
    // keeps Node's event loop alive, and Cursor waits for the hook to exit, not only to answer.
    const script = [
      `const { main } = await import(${JSON.stringify(fileURLToPath(new URL("../src/run.ts", import.meta.url)))});`,
      "setTimeout(() => {}, 10_000);",
      "await main();",
    ].join("\n");
    const started = performance.now();
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      input: JSON.stringify({ hook_event_name: "sessionEnd", conversation_id: "c1" }),
      env: { PATH: process.env.PATH ?? "", HOME: root, XDG_DATA_HOME: join(root, "data") },
      encoding: "utf8",
      timeout: 20_000,
    });
    expect(child.stdout).toBe("{}\n");
    expect(child.status).toBe(0);
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});
