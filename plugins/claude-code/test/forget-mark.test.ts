// A forget or an erase stops everything that began before it, whatever the machine's clock says
// and whichever hook writes its mark last, and stops nothing that began after it. Every request
// must go to localhost (localOnly); each test checks who was asked.

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resultOf, toolAnswerOf } from "@metaphorlabs/mcp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { refreshBrief } from "../src/brief.ts";
import { runCommand } from "../src/command.ts";
import { runControls } from "../src/controls.ts";
import { CLAUDE_CODE, type Grant, GrantStore, type SessionId, useHost } from "../src/core.ts";
import { turnKey } from "../src/keys.ts";
import { record } from "../src/ledger.ts";
import type { PromptId } from "../src/payload.ts";
import { RECALL_CACHE_DIR, recallWith, setRecall } from "../src/recall.ts";
import {
  BRIEF_DIR,
  clearRecallContent,
  FORGOT_FILE,
  grantIdOf,
  noteFirstGrantId,
  noteForget,
  readBrief,
  takeCarry,
  useGrantId,
} from "../src/recall-cache.ts";
import { runRecallCommand } from "../src/recall-command.ts";
import { promptRecall } from "../src/recall-hook.ts";
import { claimLate, clearedAround, eraseChecks, forgotten, runLate } from "../src/recall-late.ts";
import { runHook } from "../src/run.ts";
import { browser, fakeServer } from "./fake-server.ts";
import { ATTENDED } from "./fixtures.ts";
import { exampleGrant, mcpErased } from "./recall-fixtures.ts";

/** `next` runs once, just after a carry file is deleted. */
const taken = vi.hoisted(() => ({ next: undefined as (() => void) | undefined }));
/** `next` runs once, just after the file `at` names is written, or opened to be. */
const noted = vi.hoisted(() => ({
  at: /^$/,
  next: undefined as (() => void) | undefined,
  run: (path: unknown): void => {
    if (!noted.at.test(String(path))) return;
    const { next } = noted;
    noted.next = undefined;
    next?.();
  },
}));
/** `next` runs once, just after readBrief has read the kept brief and its mark. */
const read = vi.hoisted(() => ({ next: undefined as (() => void) | undefined }));
vi.mock("../src/recall-cache.ts", async (original) => {
  const actual = await original<typeof import("../src/recall-cache.ts")>();
  return {
    ...actual,
    readBrief: (...args: Parameters<typeof actual.readBrief>) => {
      const brief = actual.readBrief(...args);
      const { next } = read;
      read.next = undefined;
      next?.();
      return brief;
    },
  };
});
vi.mock("node:fs", async (original) => {
  const actual = await original<typeof import("node:fs")>();
  return {
    ...actual,
    renameSync: (...args: Parameters<typeof actual.renameSync>) => {
      actual.renameSync(...args);
      noted.run(args[1]);
    },
    openSync: (...args: Parameters<typeof actual.openSync>) => {
      const fd = actual.openSync(...args);
      noted.run(args[0]);
      return fd;
    },
    unlinkSync: (...args: Parameters<typeof actual.unlinkSync>) => {
      actual.unlinkSync(...args);
      if (!/[/\\]carry[/\\][^/\\]+\.json$/.test(String(args[0]))) return;
      const { next } = taken;
      taken.next = undefined;
      next?.();
    },
  };
});

const ORIGIN = "http://127.0.0.1:9";
const CARRIED = "- Carried line: Initech closes in March";
const FRESH = "Fresh line: the Initech board meets Friday";
const BRIEF = "- Brief line: acquire Initech";
const SESSION = "5f0c1b2a-4d5e-4f60-8a7b-9c8d7e6f5a4b" as SessionId;
const OTHER = "6a1d2c3b-5e6f-4071-9b8c-0d9e8f7a6b5c" as SessionId;
const TURN = "10000000-0000-4000-8000-000000000001" as PromptId;
const DAY = 24 * 60 * 60 * 1000;
let root: string;
let dataDir: string;
let folder: string;
let store: GrantStore;
let grant: Grant;
let hosts: string[];
let answered: (path: string) => Promise<Response> | Response;
const realFetch = globalThis.fetch;

const localOnly = (async (input: string | URL | Request) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  hosts.push(url.hostname);
  if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
    throw new Error(`A test asked ${url.hostname}: only localhost may be reached`);
  }
  return await answered(url.pathname);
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
const cache = (...parts: string[]): string => join(dataDir, RECALL_CACHE_DIR, ...parts);

const prompt = (
  now: number,
  session: SessionId = SESSION,
  text = "What is the Initech plan?",
  turn?: PromptId,
) =>
  promptRecall(
    { session, turn, cwd: folder, text },
    {
      dataDir,
      env: env(),
      home: root,
      now,
      fetch: localOnly,
      store,
      origin: ORIGIN,
      startedAt: performance.now(),
      deadlineMs: 4000,
    },
  );
/** The PostToolUse hook of Metaphor's forget tool in another session, begun at `now`. */
const forgetHook = (now: number) =>
  runHook(
    JSON.stringify({
      session_id: OTHER,
      cwd: folder,
      hook_event_name: "PostToolUse",
      tool_name: "mcp__plugin_metaphor_metaphor__forget",
    }),
    env(),
    { home: root, now, fetch: localOnly, recallStore: store, origin: ORIGIN },
  );
const sessionStart = async (now: number): Promise<string> =>
  (await runHook(
    JSON.stringify({
      session_id: "7b2e3d4c-6f70-4182-8a9b-1c0d9e8f7a6b",
      cwd: folder,
      hook_event_name: "SessionStart",
      source: "startup",
    }),
    env(),
    { home: root, now, fetch: localOnly, recallStore: store, origin: ORIGIN },
  )) ?? "";
const fetchBrief = (now: number) =>
  refreshBrief({
    dataDir,
    env: env(),
    now,
    store,
    origin: ORIGIN,
    fetch: localOnly,
    startRefresh: () => {},
    maxMs: 5000,
  });
/** Leaves CARRIED for SESSION's next prompt, as its late recall does. */
async function carry(): Promise<void> {
  answered = () => recalled(CARRIED.slice(2));
  const token = claimLate(dataDir, SESSION) ?? "";
  expect(
    await runLate(
      { session: SESSION, question: "What closes in March?", token },
      {
        dataDir,
        env: env(),
        now: Date.now(),
        store,
        origin: ORIGIN,
        fetch: localOnly,
        startRefresh: () => {},
        allowed: () => true,
      },
    ),
  ).toBe("kept");
}

beforeEach(async () => {
  globalThis.fetch = localOnly;
  useHost(CLAUDE_CODE);
  hosts = [];
  root = realpathSync(mkdtempSync(join(tmpdir(), "plugin-forget-mark-")));
  dataDir = join(root, "data");
  folder = join(root, "code", "a");
  mkdirSync(folder, { recursive: true });
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  setRecall(dataDir, true);
  writeFileSync(join(dataDir, "recall-sign-in"), "", { mode: 0o600 });
  store = new GrantStore(dataDir, { system: undefined, slot: "recall" });
  grant = exampleGrant({
    origin: ORIGIN,
    accessExpiresAt: Date.now() + 30 * DAY,
    grantedAt: Date.now() - 60_000,
  });
  await store.write(grant);
  useGrantId(dataDir, grantIdOf(grant));
});

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
  expect(hosts.length).toBeGreaterThan(0);
  expect(hosts.every((host) => host === "127.0.0.1" || host === "localhost")).toBe(true);
});

describe("a prompt in flight adds nothing, carried or recalled", () => {
  it("after a forget in the moment its carried lines were taken", async () => {
    await carry();
    // Another process's forget hook, landing as this one deletes the lines it has read.
    taken.next = () => {
      noteForget(dataDir);
    };
    answered = () => recalled(FRESH);
    expect(await prompt(Date.now())).toMatchObject({ block: undefined, lines: 0 });
    expect(taken.next).toBeUndefined();
  });

  it("after a forget by a hook that began before the prompt did", async () => {
    await carry();
    const now = Date.now();
    answered = async () => {
      await forgetHook(now - 5);
      return recalled(FRESH);
    };
    expect(await prompt(now)).toMatchObject({ block: undefined, lines: 0 });
  });

  it("after an erase whose mark an earlier hook's forget then overwrites", async () => {
    await carry();
    const now = Date.now();
    let asks = 0;
    answered = async () => {
      asks += 1;
      if (asks > 1) return mcpErased();
      await prompt(now + 1, OTHER, "Who owns the Initech plan?");
      await forgetHook(now - 5);
      return recalled(FRESH);
    };
    expect(await prompt(now)).toMatchObject({ block: undefined, lines: 0 });
    expect(asks).toBe(2);
  });

  it("after a forget made once the clock was set back", async () => {
    await carry();
    const now = Date.now();
    answered = async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(now - DAY);
      await forgetHook(Date.now());
      return recalled(FRESH);
    };
    expect(await prompt(now)).toMatchObject({ block: undefined, lines: 0 });
  });
});

describe("a change in the moment before a hook answers", () => {
  const CONVERSATION = /[/\\]recall-cache[/\\][0-9a-f-]{36}\.json$/;
  const COUNTS = /[/\\]hooks[/\\]runs\.log$/;
  const WORD = /[/\\]late[/\\][0-9a-f-]{36}\.turn$/;
  const during = (at: RegExp, act: () => void): void => {
    noted.at = at;
    noted.next = act;
  };

  for (const [what, act] of [
    ["a forget", () => forgotten(dataDir)],
    ["a recall off", () => setRecall(dataDir, false)],
    ["another sign-in", () => useGrantId(dataDir, "b".repeat(32))],
  ] as const) {
    for (const [when, at] of [
      ["its lines are noted", CONVERSATION],
      ["its run is counted", COUNTS],
    ] as const) {
      it(`${what} as ${when} leaves a session start no brief`, async () => {
        answered = () => Response.json({ lines: [BRIEF] });
        expect(await fetchBrief(Date.now())).toBe("kept");
        during(at, act);
        const said = await sessionStart(Date.now());
        expect(noted.next).toBeUndefined();
        expect(said).toContain("Metaphor");
        expect(said).not.toContain(BRIEF);
      });
    }

    for (const [when, at] of [
      ["its lines are noted", CONVERSATION],
      ["its run is counted", COUNTS],
      ["its word is left for the background hook", WORD],
    ] as const) {
      it(`${what} as ${when} leaves a prompt no lines`, async () => {
        await carry();
        answered = () => recalled(FRESH);
        during(at, act);
        const added = await prompt(Date.now(), SESSION, undefined, TURN);
        expect(noted.next).toBeUndefined();
        expect(added).toMatchObject({ block: undefined, lines: 0 });
      });
    }
  }

  it("a forget as its lines are noted leaves a prompt none on Cursor and OpenCode", async () => {
    answered = () => recalled(FRESH);
    during(CONVERSATION, () => forgotten(dataDir));
    const added = await recallWith(
      { session: SESSION, cwd: folder, text: "What is the Initech plan?" },
      {
        dataDir,
        env: env(),
        home: root,
        now: Date.now(),
        fetch: localOnly,
        store,
        origin: ORIGIN,
        deadlineMs: 4000,
        startRefresh: () => {},
        ...eraseChecks(dataDir),
      },
    );
    expect(noted.next).toBeUndefined();
    expect(added).toMatchObject({ block: undefined, lines: 0 });
  });

  it("a forget just after a session start read the brief leaves it none", async () => {
    answered = () => Response.json({ lines: [BRIEF] });
    expect(await fetchBrief(Date.now())).toBe("kept");
    read.next = () => noteForget(dataDir);
    expect(await sessionStart(Date.now())).not.toContain(BRIEF);
    expect(read.next).toBeUndefined();
  });

  it("its own sign-in first noted then leaves a prompt its lines", async () => {
    clearRecallContent(dataDir);
    answered = () => recalled(FRESH);
    during(WORD, () => expect(noteFirstGrantId(dataDir, grantIdOf(grant))).toBe(true));
    const added = await prompt(Date.now(), SESSION, undefined, TURN);
    expect(noted.next).toBeUndefined();
    expect(added.block).toContain(FRESH);
  });
});

it("a line a forget kept from one prompt is added to the next", async () => {
  answered = () => {
    forgotten(dataDir);
    return recalled(FRESH);
  };
  expect((await prompt(Date.now())).block).toBeUndefined();
  answered = () => recalled(FRESH);
  expect((await prompt(Date.now())).block).toContain(FRESH);
});

it("a brief kept before forget-session's first batch is not shown while the next one waits", async () => {
  for (let i = 0; i < 60; i += 1) {
    const turn = `10000000-0000-4000-8000-${String(i).padStart(12, "0")}` as PromptId;
    record(dataDir, SESSION, turnKey(SESSION, turn, "user"), undefined);
  }
  const capture = new GrantStore(dataDir, { system: undefined });
  await capture.write(grant);
  let batches = 0;
  let shown = "";
  answered = async (path) => {
    if (path === "/recall/brief") return Response.json({ lines: [BRIEF] });
    batches += 1;
    if (batches === 1) expect(await fetchBrief(Date.now())).toBe("kept");
    else shown = await sessionStart(Date.now());
    return Response.json({}, { status: 202 });
  };
  await clearedAround(dataDir, (onForgot) =>
    runCommand(["forget-session", SESSION], {
      dataDir,
      session: SESSION,
      store: capture,
      origin: ORIGIN,
      fetch: localOnly,
      onForgot,
    }),
  );
  expect(batches).toBe(2);
  expect(shown).toContain("Metaphor");
  expect(shown).not.toContain(BRIEF);
});

it("a brief fetch in flight keeps nothing after a forget made once the clock was set back", async () => {
  const now = Date.now();
  answered = async () => {
    await forgetHook(now - DAY);
    return Response.json({ lines: [BRIEF] });
  };
  expect(await fetchBrief(now)).toBe("failed");
  expect(await sessionStart(now + 1000)).not.toContain(BRIEF);
});

describe("a forget noted while the clock ran ahead stops nothing begun after it", () => {
  async function forgetAhead(): Promise<number> {
    const now = Date.now();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now + DAY);
    await forgetHook(Date.now());
    vi.useRealTimers();
    return now;
  }

  it("a brief, and a session start shows it", async () => {
    const now = await forgetAhead();
    answered = () => Response.json({ lines: [BRIEF] });
    expect(await fetchBrief(now)).toBe("kept");
    expect(await sessionStart(now + 1000)).toContain(BRIEF);
  });

  it("a late recall, a prompt's carried lines and its own", async () => {
    const now = await forgetAhead();
    await carry();
    answered = () => recalled(FRESH);
    const added = await prompt(now + 1000);
    expect(added.block).toContain(CARRIED);
    expect(added.block).toContain(FRESH);
  });

  it("a new sign-in's brief, fetched by its recall allow", async () => {
    await forgetAhead();
    const server = await fakeServer();
    // The browser's and the sign-in's requests go to the fake server; the brief is answered here.
    const served = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      hosts.push(url.hostname);
      if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
        throw new Error(`A test asked ${url.hostname}: only localhost may be reached`);
      }
      if (url.pathname === "/recall/brief") return Response.json({ lines: [BRIEF] });
      return await realFetch(input, init);
    }) as typeof fetch;
    globalThis.fetch = served;
    try {
      const said = await runRecallCommand(["allow"], {
        dataDir,
        store,
        origin: server.origin,
        open: browser(),
        startRefresh: () => {},
        fetch: served,
      });
      expect(said).toContain("Recall is on");
    } finally {
      await server.close();
    }
    expect(readBrief(dataDir, Date.now())?.lines).toEqual([BRIEF]);
  });
});

describe("a mark that is gone or can't be read", () => {
  for (const [how, spoil] of [
    ["gone", (path: string) => rmSync(path, { force: true })],
    ["not a mark", (path: string) => writeFileSync(path, "garbage", { mode: 0o600 })],
    [
      "a folder",
      (path: string) => {
        rmSync(path, { force: true });
        mkdirSync(join(path, "x"), { recursive: true });
      },
    ],
  ] as const) {
    it(`counts as a forget for what began before (${how}), and is made again for what begins next`, async () => {
      await carry();
      const now = Date.now();
      answered = () => {
        spoil(cache(FORGOT_FILE));
        return recalled(FRESH);
      };
      expect(await prompt(now)).toMatchObject({ block: undefined, lines: 0 });
      answered = () => recalled(FRESH);
      expect((await prompt(now + 1000)).block).toContain(FRESH);
    });

    it(`doesn't stop the next forget from counting (${how})`, async () => {
      await carry();
      const now = Date.now();
      answered = async () => {
        spoil(cache(FORGOT_FILE));
        await forgetHook(now);
        return recalled(FRESH);
      };
      expect(await prompt(now)).toMatchObject({ block: undefined, lines: 0 });
      expect(readdirSync(cache()).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    });
  }
});

describe("lines kept before a forget are never shown, even left on disk", () => {
  it("a brief whose fetch was killed between keeping it and checking for a forget", async () => {
    answered = () => Response.json({ lines: [BRIEF] });
    const now = Date.now();
    expect(await fetchBrief(now)).toBe("kept");
    const path = cache(BRIEF_DIR, `${grantIdOf(grant)}.json`);
    const kept = readFileSync(path, "utf8");
    await forgetHook(now + 10);
    expect(existsSync(path)).toBe(false);
    // The killed fetch's write, landing after the forget cleared the folder.
    mkdirSync(cache(BRIEF_DIR), { mode: 0o700 });
    writeFileSync(path, kept, { mode: 0o600 });
    expect(await sessionStart(now + 1000)).not.toContain(BRIEF);
    expect(existsSync(path)).toBe(false);
  });

  it("lines carried so", async () => {
    await carry();
    const path = cache("carry", `${SESSION}.json`);
    const kept = readFileSync(path, "utf8");
    await forgetHook(Date.now());
    mkdirSync(cache("carry"), { mode: 0o700 });
    writeFileSync(path, kept, { mode: 0o600 });
    expect(takeCarry(dataDir, SESSION, Date.now())).toEqual([]);
  });
});

it("a brief fetched while forget-session waits on the server is cleared once it answers", async () => {
  // The capture sign-in's store, read as the command runs: another session's brief fetch is let
  // in before the server forgets.
  const reading = {
    read: async () => {
      // What was kept before is gone already, should the command stop part way.
      expect(readBrief(dataDir, Date.now())).toBeUndefined();
      expect(await fetchBrief(Date.now())).toBe("kept");
      return undefined;
    },
    readAll: async () => ({ grants: [], unreadable: false }),
    refused: async () => false,
    spent: async () => false,
    remove: async () => {},
  } as unknown as GrantStore;
  answered = () => Response.json({ lines: [BRIEF] });
  expect(await fetchBrief(Date.now())).toBe("kept");
  record(dataDir, SESSION, turnKey(SESSION, TURN, "user"), undefined);
  await runControls(["forget-session", SESSION], {
    dataDir,
    session: SESSION,
    store: reading,
    recallStore: store,
    fetch: localOnly,
  });
  expect(hosts.length).toBe(2);
  expect(readBrief(dataDir, Date.now())).toBeUndefined();
});
