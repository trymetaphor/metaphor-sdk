// The session brief (src/brief.ts): fetched in the background, kept per sign-in, a
// 404 kept as an empty brief, and nothing kept once recall is off or the person forgets.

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
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  BRIEF_PATH,
  type BriefContext,
  briefLinesOf,
  refreshBrief,
  saysWhyOf,
} from "../src/brief.ts";
import { type Grant, GrantStore, type SessionId } from "../src/core.ts";
import type { PromptId } from "../src/payload.ts";
import { RECALL_CACHE_DIR, RECALL_CONFIG_FILE, setRecall } from "../src/recall.ts";
import {
  BRIEF_DIR,
  BRIEF_FAILED_FILE,
  briefFailedAt,
  grantIdOf,
  LATE_DIR,
  noteForget,
  readBrief,
  useGrantId,
} from "../src/recall-cache.ts";
import { forgotten } from "../src/recall-hook.ts";
import { claimLate, noteTurn } from "../src/recall-late.ts";
import { exampleGrant, fakeFetch, NOW, ORIGIN, SESSION, type Sent } from "./recall-fixtures.ts";

const LINES = ["- Ana prefers short answers [from m1]", "- The repo uses pnpm [from m2]"];

let root: string;
let dataDir: string;
let store: GrantStore;
let sent: Sent[];
let refreshes: number;

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "plugin-brief-")));
  dataDir = join(root, "data");
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  setRecall(dataDir, true);
  store = new GrantStore(dataDir, { system: undefined, slot: "recall" });
  await store.write(exampleGrant());
  // Signed in with `recall allow`, which notes the sign-in the cache serves.
  useGrantId(dataDir, grantIdOf(exampleGrant()));
  const folder = join(root, "code");
  mkdirSync(folder);
  sent = [];
  refreshes = 0;
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function context(answer: Parameters<typeof fakeFetch>[1], part: Partial<BriefContext> = {}) {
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
    ...part,
  } satisfies BriefContext;
}

const ok = (lines: unknown): Response => Response.json({ lines });

describe("fetching the brief", () => {
  it("asks the brief route as the person, and keeps the lines it gives", async () => {
    expect(await refreshBrief(context(() => ok(LINES)))).toBe("kept");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe(`${ORIGIN}${BRIEF_PATH}`);
    expect(sent[0]?.body).toBe("{}");
    expect(readBrief(dataDir, NOW)).toEqual({ lines: LINES, at: NOW });
  });

  it("sends no folder, path or prompt: the body is `{}`", async () => {
    await refreshBrief(context(() => ok(LINES)));
    expect(sent[0]?.body).toBe("{}");
    expect(sent[0]?.url).not.toContain("code");
  });

  it("keeps a 404 as an empty brief, quietly, until the server has the route", async () => {
    expect(await refreshBrief(context(() => new Response("", { status: 404 })))).toBe("none");
    expect(readBrief(dataDir, NOW)).toEqual({ lines: [], at: NOW });
  });

  it("keeps only the memory lines of an answer", () => {
    expect(briefLinesOf({ lines: ["- one", "two", "- three"] })).toEqual(["- one", "- three"]);
    for (const odd of [null, [], "x", {}, { lines: "- one" }, { lines: [1] }]) {
      expect(briefLinesOf(odd)).toBeUndefined();
    }
  });

  it("keeps nothing from a garbled answer, a failure or a dead network", async () => {
    for (const answer of [
      () => ok("- not a list"),
      () => new Response("not json", { status: 200 }),
      () => new Response("", { status: 500 }),
      () => "throw" as const,
    ]) {
      expect(await refreshBrief(context(answer))).toBe("failed");
    }
    expect(readBrief(dataDir, NOW)).toBeUndefined();
    // Only the note that the fetch failed, for the session start to say.
    expect(readdirSync(join(dataDir, RECALL_CACHE_DIR, BRIEF_DIR))).toEqual([BRIEF_FAILED_FILE]);
    expect(briefFailedAt(dataDir, NOW)).toBe(NOW);
  });

  it("starts the refresher when the server refuses the token", async () => {
    const outcome = await refreshBrief(context(() => new Response("", { status: 401 })));
    expect(outcome).toBe("failed");
    expect(refreshes).toBe(1);
  });

  it("gives up on a space that is starting after its time", async () => {
    const started = performance.now();
    expect(await refreshBrief(context(() => "hang", { maxMs: 150 }))).toBe("failed");
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it("asks nothing while recall is off or signed out", async () => {
    setRecall(dataDir, false);
    expect(await refreshBrief(context(() => ok(LINES)))).toBe("off");
    setRecall(dataDir, true);
    await store.remove();
    expect(await refreshBrief(context(() => ok(LINES)))).toBe("failed");
    expect(sent).toHaveLength(0);
  });
});

describe("what a brief says its server reads", () => {
  it("is the outcomes `empty` and `uncached` only from set 2 on, as a whole number", () => {
    expect(saysWhyOf({ lines: [], hook_outcomes: 2 })).toBe(true);
    expect(saysWhyOf({ lines: [], hook_outcomes: 3 })).toBe(true);
    for (const set of [1, 0, -2, 2.5, "2", null, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(saysWhyOf({ lines: [], hook_outcomes: set }), String(set)).toBe(false);
    }
    for (const json of [{ lines: [] }, null, [2], "2", 2]) {
      expect(saysWhyOf(json), JSON.stringify(json)).toBe(false);
    }
  });
});

describe("what stops a brief being kept", () => {
  it("keeps nothing once recall is turned off while it asks", async () => {
    const outcome = await refreshBrief(
      context(() => {
        writeFileSync(join(dataDir, RECALL_CONFIG_FILE), `${JSON.stringify({ on: false })}\n`);
        return ok(LINES);
      }),
    );
    expect(outcome).toBe("off");
    expect(existsSync(join(dataDir, RECALL_CACHE_DIR, BRIEF_DIR))).toBe(false);
  });

  it("keeps nothing once the person forgets something while it asks", async () => {
    for (const forget of [forgotten, noteForget]) {
      const outcome = await refreshBrief(
        context(() => {
          forget(dataDir, NOW + 10);
          return ok(LINES);
        }),
      );
      expect(outcome).toBe("failed");
      expect(readBrief(dataDir, NOW)).toBeUndefined();
    }
  });

  describe("stops the late recalls under way wherever it clears the brief", () => {
    const lateDirPath = (): string => join(dataDir, RECALL_CACHE_DIR, LATE_DIR);

    beforeEach(() => {
      const session = SESSION as SessionId;
      const token = claimLate(dataDir, session);
      noteTurn(dataDir, session, "10000000-0000-4000-8000-000000000001" as PromptId, {
        token,
        refresh: false,
      });
      expect(existsSync(lateDirPath())).toBe(true);
    });

    /** The store, with `onRead` run on its `n`th read: recall reads it once to ask, then once before and once after keeping. */
    function storeThat(
      n: number,
      onRead: () => Promise<Grant | undefined> | undefined,
    ): GrantStore {
      let reads = 0;
      return {
        read: async (now: number) => {
          reads += 1;
          const replaced = reads === n ? await onRead() : undefined;
          return replaced ?? (await store.read(now));
        },
      } as unknown as GrantStore;
    }

    it("when recall is turned off as the brief is kept", async () => {
      const turnsOff = storeThat(2, () => {
        writeFileSync(join(dataDir, RECALL_CONFIG_FILE), `${JSON.stringify({ on: false })}\n`);
        return undefined;
      });
      expect(await refreshBrief(context(() => ok(LINES), { store: turnsOff }))).toBe("off");
      expect(existsSync(lateDirPath())).toBe(false);
    });

    it("when the person forgot something while it asked", async () => {
      const outcome = await refreshBrief(
        context(() => {
          noteForget(dataDir, NOW + 10);
          return ok(LINES);
        }),
      );
      expect(outcome).toBe("failed");
      expect(existsSync(lateDirPath())).toBe(false);
    });

    it("when the sign-in changed as the brief was kept", async () => {
      const other = exampleGrant({ clientId: "client-b" });
      const changes = storeThat(3, async () => other);
      expect(await refreshBrief(context(() => ok(LINES), { store: changes }))).toBe("failed");
      expect(existsSync(lateDirPath())).toBe(false);
    });
  });
});
