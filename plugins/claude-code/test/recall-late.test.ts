// Late recall (src/recall-late.ts): a prompt's recall that missed the hook's deadline, finished in
// the background hook for the next prompt. One per session, the newest; it keeps nothing once
// replaced, turned off or overtaken by a forget, and a starting space can't keep it running.

import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runBackground } from "../src/background.ts";
import { CONFIG_FILE, GrantStore, type SessionId } from "../src/core.ts";
import type { PromptId } from "../src/payload.ts";
import { RECALL_CACHE_DIR, RECALL_CONFIG_FILE, setRecall } from "../src/recall.ts";
import {
  CARRY_DIR,
  grantIdOf,
  LATE_DIR,
  noteForget,
  takeCarry,
  useGrantId,
} from "../src/recall-cache.ts";
import { PROMPT_BUDGET_MS } from "../src/recall-hook.ts";
import {
  awaitVerdict,
  claimLate,
  dropLate,
  forgotten,
  type LateContext,
  type LateRequest,
  noteTurn,
  runLate,
  TURN_SUFFIX,
  verdictOf,
} from "../src/recall-late.ts";
import { ATTENDED } from "./fixtures.ts";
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
const LINE = "- Ana prefers short answers (2026-11-02) [from m1]";
const QUESTION = "Which test runner does the billing repo use?";

let root: string;
let dataDir: string;
let store: GrantStore;
let sent: Sent[];
let refreshes: number;
let time: number;

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "plugin-recall-late-")));
  dataDir = join(root, "data");
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  setRecall(dataDir, true);
  store = new GrantStore(dataDir, { system: undefined, slot: "recall" });
  await store.write(exampleGrant());
  // Signed in with `recall allow`, which notes the sign-in the cache serves.
  useGrantId(dataDir, grantIdOf(exampleGrant()));
  sent = [];
  refreshes = 0;
  time = NOW;
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function context(answer: Parameters<typeof fakeFetch>[1], part: Partial<LateContext> = {}) {
  return {
    dataDir,
    env: { CLAUDE_PLUGIN_DATA: dataDir },
    now: NOW,
    fetch: fakeFetch(sent, answer),
    store,
    origin: ORIGIN,
    startRefresh: () => {
      refreshes += 1;
    },
    clock: () => time,
    allowed: () => true,
    checkMs: 10,
    ...part,
  } satisfies LateContext;
}

function claim(): LateRequest {
  const token = claimLate(dataDir, S);
  if (token === undefined) throw new Error("no token");
  return { session: S, question: QUESTION, token };
}

/** Counts the reads of `from`'s sign-in, and runs `then` at each. */
function readsOf(from: GrantStore, then: () => void = () => {}): () => number {
  let count = 0;
  const read = from.read.bind(from);
  from.read = async (now) => {
    count += 1;
    then();
    return read(now);
  };
  return () => count;
}

const tokenFile = (): string => join(dataDir, RECALL_CACHE_DIR, LATE_DIR, SESSION);
const carryFile = (): string => join(dataDir, RECALL_CACHE_DIR, CARRY_DIR, `${SESSION}.json`);

describe("finishing a late recall", () => {
  it("keeps the answer for the session's next prompt, and gives up its token", async () => {
    const request = claim();
    expect(
      await runLate(
        request,
        context(() => recallAnswer(LINE)),
      ),
    ).toBe("kept");
    expect(JSON.parse(sent[0]?.body ?? "{}").params.arguments.question).toBe(QUESTION);
    expect(existsSync(tokenFile())).toBe(false);
    expect(takeCarry(dataDir, S, NOW + 1000)).toEqual([LINE]);
  });

  it("keeps nothing when nothing bears on the question", async () => {
    const outcome = await runLate(
      claim(),
      context(() => recallAnswer("No memory matches.")),
    );
    expect(outcome).toBe("nothing");
    expect(existsSync(carryFile())).toBe(false);
  });

  it("keeps nothing from a dead network, a refusal or a failure", async () => {
    for (const answer of [
      () => "throw" as const,
      () => new Response("", { status: 500 }),
      () => Response.json({ result: { isError: true } }),
      () => new Response("not json", { status: 200 }),
    ]) {
      expect(await runLate(claim(), context(answer))).toBe("failed");
    }
    expect(
      await runLate(
        claim(),
        context(() => new Response("", { status: 401 })),
      ),
    ).toBe("failed");
    expect(refreshes).toBe(1);
    expect(existsSync(carryFile())).toBe(false);
  });

  it("gives up on a space that is starting after its time, and keeps nothing", async () => {
    const started = performance.now();
    const outcome = await runLate(
      claim(),
      context(() => "hang", { maxMs: 150 }),
    );
    expect(outcome).toBe("failed");
    expect(performance.now() - started).toBeLessThan(2000);
    expect(existsSync(carryFile())).toBe(false);
    expect(existsSync(tokenFile())).toBe(false);
  });
});

describe("one late recall a session, the newest", () => {
  it("does nothing once a newer prompt has taken the session", async () => {
    const older = claim();
    claim();
    expect(
      await runLate(
        older,
        context(() => recallAnswer(LINE)),
      ),
    ).toBe("replaced");
    expect(sent).toHaveLength(0);
  });

  it("stops asking as soon as a newer prompt takes the session", async () => {
    const older = claim();
    let newer: LateRequest | undefined;
    const outcome = await runLate(
      older,
      context(() => {
        newer = claim();
        return "hang";
      }),
    );
    expect(outcome).toBe("replaced");
    expect(existsSync(carryFile())).toBe(false);
    // The newer recall's token is left for it.
    expect(newer).toBeDefined();
    expect(existsSync(tokenFile())).toBe(true);
  });

  it("drops what it kept when a newer prompt took the session as it answered", async () => {
    const older = claim();
    const outcome = await runLate(
      older,
      context(() => {
        claim();
        return recallAnswer(LINE);
      }),
    );
    expect(outcome).toBe("replaced");
    expect(existsSync(carryFile())).toBe(false);
  });
});

describe("what stops a late recall keeping lines", () => {
  it("keeps nothing once recall is turned off while it asks", async () => {
    const outcome = await runLate(
      claim(),
      context(() => {
        setRecall(dataDir, false);
        return recallAnswer(LINE);
      }),
    );
    // Turning off removes the cache, the token with it, so the recall stops as replaced.
    expect(["off", "replaced"]).toContain(outcome);
    expect(existsSync(join(dataDir, RECALL_CACHE_DIR, CARRY_DIR))).toBe(false);
  });

  it("keeps nothing when recall reads off before the cache is removed", async () => {
    const outcome = await runLate(
      claim(),
      context(() => {
        // The moment between the setting's write and the cache's removal (setRecall).
        writeFileSync(join(dataDir, RECALL_CONFIG_FILE), `${JSON.stringify({ on: false })}\n`);
        return recallAnswer(LINE);
      }),
    );
    expect(outcome).toBe("off");
    expect(existsSync(carryFile())).toBe(false);
  });

  it("keeps nothing once the person forgets something while it asks", async () => {
    const outcome = await runLate(
      claim(),
      context(() => {
        time += 50;
        forgotten(dataDir);
        return recallAnswer(LINE);
      }),
    );
    expect(outcome).toBe("replaced");
    expect(existsSync(carryFile())).toBe(false);
  });

  it("keeps nothing after a forget noted while it asks, even with its token kept", async () => {
    const outcome = await runLate(
      claim(),
      context(() => {
        time += 50;
        noteForget(dataDir);
        return recallAnswer(LINE);
      }),
    );
    expect(outcome).toBe("replaced");
    expect(existsSync(carryFile())).toBe(false);
  });

  it("still keeps lines after a forget from before it started", async () => {
    noteForget(dataDir);
    expect(
      await runLate(
        claim(),
        context(() => recallAnswer(LINE)),
      ),
    ).toBe("kept");
  });
});

describe("the prompt hook's word on a turn", () => {
  const TURN = "0b6f3c1e-9a52-4d0e-8f3a-2c7d5e1b9a40" as PromptId;
  const OTHER = "7d1e0c2a-3b4f-4e5d-9a8b-1c2d3e4f5a6b" as PromptId;
  const TOKEN = "a".repeat(32);
  const quick = { waitMs: 200, pollMs: 10 };

  it("reads back what was noted, for its own turn only", () => {
    expect(verdictOf(`${TURN} ${TOKEN} refresh`, TURN)).toEqual({ token: TOKEN, refresh: true });
    expect(verdictOf(`${TURN} - -`, TURN)).toEqual({ token: undefined, refresh: false });
    expect(verdictOf(`${TURN} ${TOKEN} -`, OTHER)).toBeUndefined();
  });

  it("refuses anything else", () => {
    for (const text of [
      "",
      `${TURN}`,
      `${TURN} short -`,
      `${TURN} ${"Z".repeat(32)} -`,
      `${TURN} - yes`,
      `${TURN} - - more`,
    ]) {
      expect(verdictOf(text, TURN)).toBeUndefined();
    }
  });

  it("writes nothing for a session or turn that is not an ID", () => {
    expect(noteTurn(dataDir, "../x" as SessionId, TURN, { token: undefined, refresh: false })).toBe(
      false,
    );
    expect(noteTurn(dataDir, S, "a b" as PromptId, { token: undefined, refresh: false })).toBe(
      false,
    );
    expect(existsSync(join(dataDir, RECALL_CACHE_DIR, LATE_DIR))).toBe(false);
  });

  it("waits for a verdict written after it started", async () => {
    setTimeout(() => noteTurn(dataDir, S, TURN, { token: TOKEN, refresh: false }), 40);
    expect(await awaitVerdict(dataDir, S, TURN, quick)).toEqual({ token: TOKEN, refresh: false });
  });

  it("by default, waits for a word the prompt hook gives as its budget runs out", async () => {
    // No override: this is the wait the background hook runs with.
    const dir = dataDir;
    const word = setTimeout(
      () => noteTurn(dir, S, TURN, { token: TOKEN, refresh: false }),
      PROMPT_BUDGET_MS + 40,
    );
    try {
      expect(await awaitVerdict(dir, S, TURN)).toEqual({ token: TOKEN, refresh: false });
    } finally {
      clearTimeout(word);
    }
  });

  it("gives up by its cap when the prompt hook died without a word", async () => {
    const started = performance.now();
    expect(await awaitVerdict(dataDir, S, TURN, quick)).toBeUndefined();
    const took = performance.now() - started;
    expect(took).toBeGreaterThanOrEqual(190);
    expect(took).toBeLessThan(200 + 500);
  });

  it("ignores a verdict left by an earlier turn", async () => {
    noteTurn(dataDir, S, OTHER, { token: TOKEN, refresh: true });
    expect(await awaitVerdict(dataDir, S, TURN, quick)).toBeUndefined();
  });

  it("ignores a verdict file that is a link or open to others", async () => {
    noteTurn(dataDir, S, TURN, { token: TOKEN, refresh: false });
    const path = join(dataDir, RECALL_CACHE_DIR, LATE_DIR, `${SESSION}${TURN_SUFFIX}`);
    if (process.platform === "win32") return; // Windows has no POSIX mode bits to check.
    const { chmodSync } = await import("node:fs");
    chmodSync(path, 0o644);
    expect(await awaitVerdict(dataDir, S, TURN, quick)).toBeUndefined();
  });
});

describe("the person's pause and lists, read again", () => {
  it("asks nothing once recall may no longer run in the session", async () => {
    const request = claim();
    const answer = context(() => recallAnswer(LINE), { allowed: () => false });
    expect(await runLate(request, answer)).toBe("off");
    expect(sent).toEqual([]);
    expect(existsSync(carryFile())).toBe(false);
  });

  it("keeps nothing when the person pauses while the recall is on its way", async () => {
    let allowed = true;
    const answer = context(
      () => {
        allowed = false;
        return recallAnswer(LINE);
      },
      { allowed: () => allowed },
    );
    expect(await runLate(claim(), answer)).toBe("off");
    expect(sent).toHaveLength(1);
    expect(existsSync(carryFile())).toBe(false);
  });

  it("reads no sign-in once recall may no longer run in the session", async () => {
    const reads = readsOf(store);
    const answer = context(() => recallAnswer(LINE), { allowed: () => false });
    expect(await runLate(claim(), answer)).toBe("off");
    expect(reads()).toBe(0);
  });

  it("asks nothing when someone else signs in as the sign-in is read", async () => {
    // Their sign-in drops every late recall, and lets this chat in.
    const reads = readsOf(store, () => dropLate(dataDir));
    // Before the timer could tell.
    const answer = context(() => recallAnswer(LINE), { checkMs: 60_000 });
    expect(await runLate(claim(), answer)).toBe("replaced");
    expect(reads()).toBe(1);
    expect(sent).toEqual([]);
  });

  it("asks nothing when the person pauses as the sign-in is read", async () => {
    let allowed = true;
    const reads = readsOf(store, () => {
      allowed = false;
    });
    const answer = context(() => recallAnswer(LINE), { allowed: () => allowed });
    expect(await runLate(claim(), answer)).toBe("off");
    expect(reads()).toBe(1);
    expect(sent).toEqual([]);
  });

  it("writes nothing when the person pauses while the recall is on its way", async () => {
    let allowed = true;
    const reads = readsOf(store);
    const answer = context(
      () => {
        allowed = false;
        return recallAnswer(LINE);
      },
      { allowed: () => allowed },
    );
    expect(await runLate(claim(), answer)).toBe("off");
    // Stopped at the answer: the sign-in is read again only for lines about to be written.
    expect(reads()).toBe(1);
  });

  it("takes back what it kept when the person pauses as it was kept", async () => {
    // Allowed until the lines are on disk.
    const answer = context(() => recallAnswer(LINE), { allowed: () => !existsSync(carryFile()) });
    expect(await runLate(claim(), answer)).toBe("off");
    expect(existsSync(carryFile())).toBe(false);
  });

  it("reads them from the controls file in the background hook", async () => {
    const folder = join(root, "code");
    mkdirSync(folder);
    const turn = "11111111-2222-4333-8444-555555555555" as PromptId;
    const input = JSON.stringify({
      hook_event_name: "UserPromptSubmit",
      session_id: SESSION,
      prompt_id: turn,
      cwd: folder,
      prompt: QUESTION,
      transcript_path: join(root, "none.jsonl"),
    });
    const run = async () => {
      const token = claimLate(dataDir, S);
      expect(noteTurn(dataDir, S, turn, { token, refresh: false })).toBe(true);
      return runBackground(
        input,
        { ...ATTENDED, CLAUDE_PLUGIN_DATA: dataDir },
        {
          store,
          origin: ORIGIN,
          home: root,
          clock: () => time,
          fetch: fakeFetch(sent, () => recallAnswer(LINE)),
        },
      );
    };
    expect(await run()).toMatchObject({ late: "kept" });
    expect(sent).toHaveLength(1);
    writeFileSync(join(dataDir, CONFIG_FILE), JSON.stringify({ paused_session: SESSION }));
    expect(await run()).toMatchObject({ late: "off" });
    expect(sent).toHaveLength(1);
  });
});
