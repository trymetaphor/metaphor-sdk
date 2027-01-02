// Two people at one computer login, on a machine that was set up (src/set-up.ts). Whatever either of
// them runs next, the grants kept are one person's, what is typed goes to whoever typed it or to no
// one, and no command says it did what it couldn't. The kills and stalls are in
// one-allow-killed.test.ts.

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handle, setCapture, turnOff } from "../src/capture.ts";
import { exitCodeOf, runCommand, turnCaptureOn } from "../src/command.ts";
import { type ControlsContext, runControls } from "../src/controls.ts";
import { ALL_LOCKS, keepOne, RECALL_LOCK } from "../src/grant-locks.ts";
import { SIGNED_OUT_TOKEN, toolsHeaders } from "../src/headers.ts";
import { CLAUDE_CODE, type Host, useHost } from "../src/host.ts";
import type { Fetch } from "../src/http.ts";
import { countKeys, LEDGER_DIR, record } from "../src/ledger.ts";
import { RECALL_REQUESTED_SCOPE, REQUESTED_SCOPE, signIn } from "../src/oauth.ts";
import { connectAll, keepAll, signInAll } from "../src/one-allow.ts";
import type { PromptId, SessionId } from "../src/payload.ts";
import { OLDER_SIGNED_IN_FILE, readControls, SIGNED_IN_FILE } from "../src/policy.ts";
import { ask, recallOn, recallWith, setRecall } from "../src/recall.ts";
import { grantIdOf, readBrief, useGrantId } from "../src/recall-cache.ts";
import { runRecallCommand } from "../src/recall-command.ts";
import { claimLate, runLate } from "../src/recall-late.ts";
import { refreshRecall } from "../src/refresh.ts";
import { answerHook } from "../src/run.ts";
import { LOCK_FILE, LOCK_STALE_MS, runSender, takeLock } from "../src/sender.ts";
import { setUp } from "../src/set-up.ts";
import {
  markSignIn,
  mayUseSignIn,
  noteNewSession,
  SINCE_FILE,
  signInMark,
  signInOf,
} from "../src/signed-in-since.ts";
import { dropOthers, type SpooledTurn, spool, spooled } from "../src/spool.ts";
import {
  type Backend,
  GrantStore,
  GrantUnreadableError,
  OLDER_RECALL_SIGNED_IN_FILE,
  RECALL_SIGNED_IN_FILE,
  recallSignedIn,
  type Slot,
} from "../src/token-store.ts";
import { browser, capture403, type FakeServer, fakeServer } from "./fake-server.ts";
import { ledgersIn } from "./fixtures.ts";
import { keptBrief, recallAnswer } from "./recall-fixtures.ts";

const SLOTS: readonly Slot[] = ["tools", "recall", "capture"];
const ADAS = "11111111-1111-4111-8111-111111111111" as SessionId;
const BENS = "22222222-2222-4222-8222-222222222222" as SessionId;
const HOUR = 60 * 60 * 1000;

let root: string;
let dataDir: string;
let server: FakeServer;
let kept: Map<Slot, string>;
let started: Record<string, number>;
/** Who was at the browser when each refresh token was issued. */
let owner: Map<string, string>;

const HOST: Host = { ...CLAUDE_CODE, agentStarted: (env) => started[env.CLAUDE_PID ?? ""] };

beforeEach(async () => {
  useHost(HOST);
  // Ada's Claude Code is process 100, and Ben's 200. Both were open before anyone set up.
  started = { "100": Date.now() - 2 * HOUR, "200": Date.now() - HOUR };
  root = realpathSync(mkdtempSync(join(tmpdir(), "plugin-two-people-")));
  dataDir = join(root, "data");
  for (const name of ["data", "work", "home"]) mkdirSync(join(root, name), { mode: 0o700 });
  server = await fakeServer();
  kept = new Map();
  owner = new Map();
});

afterEach(async () => {
  useHost(CLAUDE_CODE);
  await server.close();
  rmSync(root, { recursive: true, force: true });
});

/** A keychain in memory. */
const backend = (slot: Slot, onWrite?: () => Promise<void>): Backend => ({
  kind: "keychain",
  async read() {
    const entry = kept.get(slot);
    return entry === undefined ? { status: "missing" } : { status: "kept", record: entry };
  },
  async write(entry) {
    await onWrite?.();
    kept.set(slot, entry);
    return true;
  },
  async remove() {
    kept.delete(slot);
  },
});
const storeOf = (slot: Slot) => new GrantStore(dataDir, { system: backend(slot), slot });
const envOf = (pid: string) => ({
  CLAUDE_PLUGIN_DATA: dataDir,
  CLAUDE_CODE_ENTRYPOINT: "cli",
  CLAUDE_CODE_SESSION_ATTENDED: "1",
  CLAUDE_PID: pid,
});

/** Runs `task` with `who` at the browser. */
async function as<T>(who: string, task: () => Promise<T>): Promise<T> {
  const before = server.issued.length;
  try {
    return await task();
  } finally {
    for (const { refreshToken } of server.issued.slice(before)) {
      if (!owner.has(refreshToken)) owner.set(refreshToken, who);
    }
  }
}

/** Whose grant is used for each thing. */
async function holders(): Promise<Partial<Record<Slot, string>>> {
  const found: Partial<Record<Slot, string>> = {};
  for (const slot of SLOTS) {
    const grant = await storeOf(slot).read(Date.now());
    if (grant !== undefined) found[slot] = owner.get(grant.refreshToken) ?? "nobody known";
  }
  return found;
}

const live = (): (string | undefined)[] =>
  server.issued
    .filter(({ refreshToken }) => !server.revoked.includes(refreshToken))
    .map(({ refreshToken }) => owner.get(refreshToken));

const setup = (session: SessionId, pid: string) =>
  connectAll(dataDir, {
    origin: server.origin,
    open: browser(),
    storeOf,
    by: { session, env: envOf(pid) },
  });
/** What `/metaphor:capture <words>` answers in `session`. */
let page: ControlsContext["open"];
const controls = (
  words: string,
  session: SessionId,
  pid: string,
  fetchFn?: Fetch,
  setupOffered = false,
) =>
  runControls(words.split(" "), {
    dataDir,
    session,
    store: storeOf("capture"),
    recallStore: storeOf("recall"),
    storeOf,
    env: envOf(pid),
    origin: server.origin,
    open: page ?? browser(),
    setupOffered,
    ...(fetchFn === undefined ? {} : { fetch: fetchFn }),
  });

/**
 * `allow` for one use alone: as every release before the page made it, and as Cursor and OpenCode
 * still do.
 */
const allowOne = (words: string, session: SessionId, pid: string) =>
  runControls(words.split(" "), {
    dataDir,
    session,
    store: storeOf("capture"),
    recallStore: storeOf("recall"),
    env: envOf(pid),
    origin: server.origin,
    open: browser(),
  });

let turns = 0;
function type(session: SessionId, pid: string, text: string): (reply: string) => void {
  turns += 1;
  const turn = `10000000-0000-4000-8000-${String(turns).padStart(12, "0")}` as PromptId;
  const from = { session, turn, cwd: join(root, "work"), subagent: false };
  const at = { env: envOf(pid), home: join(root, "home"), now: Date.now() };
  handle({ kind: "prompt", ...from, text }, at);
  return (reply) => handle({ kind: "reply", ...from, text: reply }, at);
}

/** Runs the sender: whose token each request to /capture had, and what it carried. */
async function send(
  part: { store?: GrantStore; before?: (path: string) => void; now?: () => number } = {},
): Promise<{ as: string | undefined; body: string }[]> {
  const sent: { as: string | undefined; body: string }[] = [];
  await runSender({
    dataDir,
    origin: server.origin,
    store: part.store ?? storeOf("capture"),
    home: join(root, "home"),
    sleep: async () => {},
    random: () => 0.5,
    ...(part.now === undefined ? {} : { now: part.now }),
    fetch: async (input, init) => {
      const { pathname } = new URL(String(input));
      part.before?.(pathname);
      if (pathname === "/capture") {
        const token = new Headers(init?.headers).get("authorization")?.slice("Bearer ".length);
        const pair = server.issued.find(({ accessToken }) => accessToken === token);
        sent.push({ as: owner.get(pair?.refreshToken ?? ""), body: String(init?.body) });
      }
      return fetch(input, init);
    },
  });
  return sent;
}

/** Refuses each revoke, as a server that is down does, or drops the connection. */
const noRevoke =
  (how: "refuses" | "unreachable"): Fetch =>
  async (input, init) => {
    if (!String(input).endsWith("/revoke")) return fetch(input, init);
    if (how === "unreachable") throw new TypeError("fetch failed");
    return new Response("", { status: 503 });
  };

describe("the reply to Ben's prompt, still being written as Ada sets up", () => {
  it.each([
    ["in a window of their own", ADAS, "100"],
    ["in the same window", BENS, "200"],
  ])("never goes to Ada's account: %s", async (_, session, pid) => {
    await as("ben", () => setup(BENS, "200"));
    setCapture(dataDir, true);
    const answer = type(BENS, "200", "Ben's turn about the orchard");
    await as("ada", () => setup(session, pid));
    setCapture(dataDir, true);
    answer("Here is the plan for the orchard.");
    type(session, pid, "Ada's turn about the harbour");
    const sent = await send();
    expect(sent.map((each) => each.as)).toEqual(["ada"]);
    expect(sent[0]?.body).toContain("harbour");
    expect(sent[0]?.body).not.toContain("orchard");
  });
});

describe("another person's `allow`, after Ben set up", () => {
  it.each([
    { words: "allow", off: "capture", others: ["tools", "recall"] },
    { words: "recall allow", off: "recall", others: ["tools", "capture"] },
  ])("$words signs in for everything, and ends Ben's sign-in", async ({ words, off, others }) => {
    server.leftOff = [off];
    await as("ben", () => setup(BENS, "200"));
    expect(await holders()).toEqual(Object.fromEntries(others.map((slot) => [slot, "ben"])));
    server.leftOff = [];
    server.authorizeUrls.length = 0;
    const on = words.replace("allow", "on");
    expect(await controls(on, ADAS, "100")).toContain("its page asks about everything again");

    const said = await as("ada", () => controls(words, ADAS, "100"));
    expect(said).toContain("Metaphor is on: memory tools, auto recall and auto capture (Beta).");
    expect(await holders()).toEqual({ tools: "ada", recall: "ada", capture: "ada" });
    expect(new Set(live())).toEqual(new Set(["ada"]));
    // One page, for everything.
    const pages = server.authorizeUrls.filter((url) => url.searchParams.get("prompt") === null);
    expect(pages.map((url) => url.searchParams.get("scope"))).toEqual([
      "memory recall capture offline_access",
    ]);
    expect([recallOn(dataDir), readControls(dataDir).on]).toEqual([true, true]);
    // Ben's window is left out of it, and Ada's is not.
    type(BENS, "200", "Ben's turn about the orchard");
    type(ADAS, "100", "Ada's turn about the harbour");
    const sent = await send();
    expect(sent.map((each) => each.as)).toEqual(["ada"]);
    expect(sent[0]?.body).not.toContain("orchard");
  });

  it("does so too after `off`, which leaves the rest of Ben's on", async () => {
    await as("ben", () => setup(BENS, "200"));
    setCapture(dataDir, true);
    await controls("off capture", ADAS, "100");
    expect(await holders()).toEqual({ tools: "ben", recall: "ben" });
    await as("ada", () => controls("allow", ADAS, "100"));
    expect(new Set(Object.values(await holders()))).toEqual(new Set(["ada"]));
  });

  it("turns nothing on, and keeps Ben's, when the page is answered no", async () => {
    server.leftOff = ["capture"];
    await as("ben", () => setup(BENS, "200"));
    server.sayNo = true;
    const said = await as("ada", () => controls("allow", ADAS, "100"));
    expect(said).toBe("You said no in the browser, so nothing has changed.");
    expect(await holders()).toEqual({ tools: "ben", recall: "ben" });
    expect(readControls(dataDir).on).toBe(false);
  });

  it("keeps nothing where nothing can run the one sign-in", async () => {
    server.leftOff = ["capture", "recall"];
    await as("ben", () => setup(BENS, "200"));
    server.leftOff = [];
    const part = { dataDir, origin: server.origin, open: browser() };
    const said = [
      await as("ada", () =>
        runCommand(["allow"], { ...part, session: ADAS, store: storeOf("capture") }),
      ),
      await as("ada", () => runRecallCommand(["allow"], { ...part, store: storeOf("recall") })),
    ];
    for (const text of said) expect(text).toContain("so nothing has changed here");
    expect(await holders()).toEqual({ tools: "ben" });
    expect(live()).toEqual(["ben"]);
  });

  it.each(["capture", "recall"] as const)("opens no page for %s there", async (use) => {
    let opened = 0;
    await as("ben", () => setup(BENS, "200"));
    await runCommand(["off"], { dataDir, session: BENS, store: storeOf("capture") });
    await runRecallCommand(["off"], { dataDir, store: storeOf("recall") });
    const part = {
      dataDir,
      origin: server.origin,
      store: storeOf(use),
      open: async (url: URL) => {
        opened += 1;
        await browser()(url);
      },
    };
    const said =
      use === "capture"
        ? await runCommand(["allow"], { ...part, session: BENS })
        : await runRecallCommand(["allow"], part);
    expect(said).toContain("Metaphor was set up in another session meanwhile");
    expect(opened).toBe(0);
  });
});

// A `status` ends a leftover sign-in, but one that stalls past its lock leaves it: it can't know whose
// is kept by then. Either way it is used for nothing.
describe("a `status` that stalls as it clears Ada's leftover sign-in", () => {
  /** Each point the clearing waits at, in order: what it looks at, and the changes it makes. */
  const stalls = ["read 1", "read 2", "read 3", "revoke", "remove"] as const;
  const notes = ["none", "an empty one", "an earlier version's", "Ada's", "Ben's"] as const;
  const cases = (["capture", "recall"] as const).flatMap((slot) =>
    stalls.flatMap((stall) => notes.map((note) => ({ slot, stall, note }))),
  );
  const file = { capture: SIGNED_IN_FILE, recall: RECALL_SIGNED_IN_FILE } as const;
  const older = { capture: OLDER_SIGNED_IN_FILE, recall: OLDER_RECALL_SIGNED_IN_FILE } as const;

  it.each(cases)("uses it for nothing: $slot at $stall, note $note", async (each) => {
    const { slot, stall, note } = each;
    const noteFile = join(dataDir, file[slot]);
    await as("ada", () =>
      controls(slot === "capture" ? "allow" : "recall allow", ADAS, "100", undefined, false),
    );
    const adas = { grant: kept.get(slot) ?? "", client: readFileSync(noteFile, "utf8") };
    const { refreshToken: leftover } = JSON.parse(adas.grant);
    await as("ben", () => setup(BENS, "200"));
    setCapture(dataDir, true);
    setRecall(dataDir, true);
    kept.set(slot, adas.grant);
    server.revoked.splice(0);
    if (note === "none") rmSync(noteFile);
    if (note === "an empty one") writeFileSync(noteFile, "");
    if (note === "an earlier version's") writeFileSync(join(dataDir, older[slot]), "");
    if (note === "Ada's") writeFileSync(noteFile, adas.client);

    let stalled = false;
    let reads = 0;
    const at = (step: string): void => {
      if (stalled || step !== stall) return;
      stalled = true;
      // Asleep past the lock's stale time, and another run has had it since.
      const lock = slot === "capture" ? LOCK_FILE : RECALL_LOCK;
      const old = new Date(Date.now() - LOCK_STALE_MS - 1000);
      if (existsSync(join(dataDir, lock))) utimesSync(join(dataDir, lock), old, old);
      takeLock(dataDir, Date.now(), lock)?.release();
    };
    const real = backend(slot);
    const slow = new GrantStore(dataDir, {
      slot,
      system: {
        ...real,
        read: async () => {
          const found = await real.read();
          reads += 1;
          at(`read ${reads}`);
          return found;
        },
        remove: async () => {
          at("remove");
          await real.remove();
        },
      },
    });
    const context = {
      dataDir,
      store: slow,
      origin: server.origin,
      fetch: (async (input, init) => {
        at("revoke");
        return fetch(input, init);
      }) satisfies Fetch,
    };
    await (slot === "capture"
      ? runCommand(["status"], { ...context, session: BENS })
      : runRecallCommand(["status"], context));
    expect(stalled).toBe(true);

    // Whoever types next, in either window, meets none of Ada's sign-in, nor Ada of Ben's.
    type(BENS, "200", "Ben's turn about the orchard");
    type(ADAS, "100", "Ada's turn about the harbour");
    const asked: (string | undefined)[] = [];
    await ask(
      "Where is the orchard?",
      {
        dataDir,
        env: envOf("200"),
        now: Date.now(),
        origin: server.origin,
        store: storeOf("recall"),
        startRefresh: () => {},
        mayAsk: () => true,
        fetch: async (_input, init) => {
          const token = new Headers(init?.headers).get("authorization")?.slice("Bearer ".length);
          const pair = server.issued.find(({ accessToken }) => accessToken === token);
          asked.push(owner.get(pair?.refreshToken ?? ""));
          return new Response("", { status: 500 });
        },
      },
      AbortSignal.timeout(5_000),
      AbortSignal.timeout(5_000),
    );
    expect(asked.filter((who) => who !== "ben")).toEqual([]);
    const sent = await send();
    expect(sent.filter((one) => one.as !== "ben" || one.body.includes("harbour"))).toEqual([]);
    expect(Object.values(await holders())).not.toContain("ada");
    // And the next run of either ends it.
    await controls("status", BENS, "200");
    await controls("recall status", BENS, "200");
    expect(kept.get(slot) ?? "").not.toContain(leftover);
    expect(server.revoked).toContain(leftover);
  });
});

// Ada's Mac slept as the keychain kept one of her grants. It woke locked and offline, so the grant
// can be neither deleted here nor ended on the server, and she is told she isn't signed in.
describe("a sign-in left kept by a Mac that woke locked and offline", () => {
  const all = SLOTS.flatMap((slot) => [
    { slot, words: "setup", before: false },
    { slot, words: "allow", before: true },
  ]);
  it.each(all)(
    "is Ada's to no window: $slot, after $words, set up before: $before",
    async (part) => {
      const { slot, before } = part;
      if (before) await as("ada", () => setup(ADAS, "100"));
      let locked = false;
      const asleep = (each: Slot): GrantStore => {
        const real = backend(each);
        return new GrantStore(dataDir, {
          slot: each,
          system: {
            kind: "keychain",
            read: async () => (locked ? { status: "unreadable" } : real.read()),
            write: async (record) => {
              await real.write(record);
              if (each !== slot) return true;
              locked = true;
              for (const lock of ALL_LOCKS) {
                const old = new Date(Date.now() - LOCK_STALE_MS - 1000);
                utimesSync(join(dataDir, lock), old, old);
                takeLock(dataDir, Date.now(), lock)?.release();
              }
              return false;
            },
            remove: async () => {
              if (!locked) await real.remove();
            },
          },
        });
      };
      const said = await as("ada", () =>
        setUp({
          dataDir,
          session: ADAS,
          storeOf: asleep,
          again: { setUp: "/metaphor:setup", recall: "r", capture: "c" },
          env: envOf("100"),
          origin: server.origin,
          open: browser(),
          fetch: async (input, init) => {
            if (locked) throw new TypeError("fetch failed");
            return fetch(input, init);
          },
        }),
      );
      expect(locked).toBe(true);
      expect(said).not.toContain("Metaphor is on");
      expect(kept.has(slot)).toBe(true);

      // The keychain is unlocked again, and Ben starts a Claude Code of his own.
      started["300"] = Date.now() + 1000;
      const env = envOf("300");
      const headers = await toolsHeaders({
        dataDir,
        pluginRoot: root,
        env,
        store: storeOf("tools"),
        startRenewal: () => {},
      });
      expect(headers).toEqual({ Authorization: `Bearer ${SIGNED_OUT_TOKEN}` });
      type(BENS, "300", "Ben's turn about the orchard");
      expect(await send()).toEqual([]);
      expect(recallOn(dataDir) && recallSignedIn(dataDir)).toBe(false);
      // His own `allow` asks him, and the sign-in left there goes.
      const his = await as("ben", () => controls("allow", BENS, "300", undefined, true));
      expect(his).toContain("Metaphor is on");
      expect(await holders()).toEqual({ tools: "ben", recall: "ben", capture: "ben" });
    },
  );
});

// Once setup is offered, every `allow` goes through the one page, so nobody needs to have set up.
describe("two people who only ever ran `allow`, once setup is offered", () => {
  it.each([true, false])(
    "sends nothing Ada types in her open window as Ben's (hers was the one page: %s)",
    async (onePage) => {
      await as("ada", () => controls("allow", ADAS, "100", undefined, onePage));
      await controls("off", ADAS, "100");
      const said = await as("ben", () => controls("allow", BENS, "200", undefined, true));
      expect(said).toContain("Metaphor is on:");
      type(ADAS, "100", "Ada's turn about the harbour");
      type(BENS, "200", "Ben's turn about the orchard");
      const sent = await send();
      expect(sent.map((each) => each.as)).toEqual(["ben"]);
      expect(sent[0]?.body).toContain("orchard");
      expect(sent[0]?.body).not.toContain("harbour");
    },
  );

  it.each(["allow", "recall allow"])(
    "sends none of Ada's waiting turns as Ben's, with both pages open at once: %s",
    async (words) => {
      const real = browser();
      let bothOpen = (): void => {};
      const open = new Promise<void>((resolve) => {
        bothOpen = resolve;
      });
      let adaTyped = (): void => {};
      const typed = new Promise<void>((resolve) => {
        adaTyped = resolve;
      });
      page = async (url) => {
        await open;
        await real(url);
      };
      const adas = controls("allow", ADAS, "100", undefined, true);
      page = async (url) => {
        bothOpen();
        await typed;
        await real(url);
      };
      const bens = controls(words, BENS, "200", undefined, true);
      page = undefined;
      expect(await adas).toContain("Metaphor is on:");
      const ada = (await storeOf("capture").read(Date.now()))?.clientId;
      type(ADAS, "100", "Ada's turn about the harbour");
      expect(spooled(dataDir)).toHaveLength(1);
      adaTyped();
      expect(await bens).toContain("Metaphor is on:");
      expect(spooled(dataDir)).toEqual([]);
      const clients = new Set<string | undefined>();
      for (const slot of SLOTS) clients.add((await storeOf(slot).read(Date.now()))?.clientId);
      expect([clients.size, clients.has(ada), clients.has(undefined)]).toEqual([1, false, false]);
      type(ADAS, "100", "Ada's next turn about the harbour");
      expect(await send()).toEqual([]);
    },
  );
});

describe("a new install, where nothing has made the data folder", () => {
  it.each(["capture", "recall"] as const)("signs in for %s", async (slot) => {
    rmSync(dataDir, { recursive: true });
    const store = storeOf(slot);
    // A lock that can't be taken would be waited for.
    const sleep = async () => {
      throw new Error("waited");
    };
    const part = { dataDir, origin: server.origin, open: browser(), store, sleep };
    const said = await as("ada", () =>
      slot === "capture"
        ? runCommand(["allow"], { ...part, session: ADAS })
        : runRecallCommand(["allow"], { ...part, startRefresh: () => {} }),
    );
    expect(said).toContain("is on.");
    expect(await holders()).toEqual({ [slot]: "ada" });
  });

  it("has nothing to forget", async () => {
    rmSync(dataDir, { recursive: true });
    const sleep = async () => {
      throw new Error("waited");
    };
    const part = { dataDir, session: ADAS, store: storeOf("capture"), sleep };
    expect(await runCommand(["forget-session"], part)).toBe(
      "This session has no captured turns to forget.",
    );
  });
});

describe("Ben's setup, begun while an `allow` for one use is being kept", () => {
  it.each(["capture", "recall"] as const)("waits for %s, then ends it", async (slot) => {
    let ben: Promise<unknown> | undefined;
    const store = new GrantStore(dataDir, {
      slot,
      system: backend(slot, async () => {
        ben ??= as("ben", () => setup(BENS, "200"));
        // Long enough for it to sign in and come to the lock.
        while (server.issued.length < 4) await new Promise((resolve) => setTimeout(resolve, 5));
      }),
    });
    const part = { dataDir, origin: server.origin, open: browser(), store };
    const said =
      slot === "capture"
        ? await runCommand(["allow"], { ...part, session: ADAS })
        : await runRecallCommand(["allow"], { ...part, startRefresh: () => {} });
    expect(said).toContain("is on.");
    await ben;
    expect(await holders()).toEqual({ tools: "ben", recall: "ben", capture: "ben" });
    // The first one issued was Ada's.
    expect(server.revoked).toEqual([server.issued[0]?.refreshToken]);
  });
});

describe("a setup that stalls until its locks go stale", () => {
  it.each(SLOTS)("while it keeps %s: leaves the other's alone, and ends its own", async (at) => {
    let time = Date.now();
    const now = () => time;
    const ada = await as("ada", () => signInAll({ origin: server.origin, open: browser() }));
    const ben = await as("ben", () => signInAll({ origin: server.origin, open: browser() }));
    let bens: string | undefined;
    const stalling = (slot: Slot) =>
      slot !== at
        ? storeOf(slot)
        : new GrantStore(dataDir, {
            slot,
            system: backend(slot, async () => {
              if (bens !== undefined) return;
              time += LOCK_STALE_MS + 1_000;
              await keepAll(dataDir, ben, { storeOf, now, by: { session: BENS } });
              bens = signInMark(dataDir);
            }),
          });
    await expect(keepAll(dataDir, ada, { storeOf: stalling, now })).rejects.toMatchObject({
      code: "sign-in-replaced",
    });
    expect(bens).toBeDefined();
    expect(signInMark(dataDir)).toBe(bens);
    const found = await holders();
    // The one it was inside the write of is overwritten, and never used.
    expect(found).toEqual({ tools: "ben", recall: "ben", capture: "ben", [at]: undefined });
    for (const slot of SLOTS) {
      expect(server.revoked).toContain(ada[slot]?.refreshToken);
      expect(server.revoked).not.toContain(ben[slot]?.refreshToken);
    }
  });
});

describe("a sign-in for one use whose browser is still open as someone sets up", () => {
  it.each([
    ["capture", LOCK_FILE],
    ["recall", RECALL_LOCK],
  ] as const)("for %s, ends its own grant and none of setup's", async (slot, lock) => {
    const alone = await as("ada", () =>
      signIn({
        origin: server.origin,
        scope: slot === "capture" ? REQUESTED_SCOPE : RECALL_REQUESTED_SCOPE,
        open: browser(),
      }),
    );
    await as("ben", () => setup(BENS, "200"));
    await expect(keepOne(dataDir, storeOf(slot), alone, lock)).rejects.toMatchObject({
      code: "sign-in-replaced",
    });
    expect(server.revoked).toEqual([alone.refreshToken]);
    expect(await holders()).toEqual({ tools: "ben", recall: "ben", capture: "ben" });
  });
});

describe("a setup that stalls as it ends the last sign-in", () => {
  it("removes nothing of the one made meanwhile", async () => {
    let time = Date.now();
    const now = () => time;
    await as("ada", () => setup(ADAS, "100"));
    const ada = await as("ada", () => signInAll({ origin: server.origin, open: browser() }));
    const ben = await as("ben", () => signInAll({ origin: server.origin, open: browser() }));
    let stalled = false;
    const late = keepAll(dataDir, ada, {
      storeOf,
      now,
      fetch: async (input, init) => {
        if (!stalled) {
          stalled = true;
          time += LOCK_STALE_MS + 1_000;
          await keepAll(dataDir, ben, { storeOf, now, by: { session: BENS } });
        }
        return fetch(input, init);
      },
    });
    await expect(late).rejects.toMatchObject({ code: "sign-in-replaced" });
    expect(await holders()).toEqual({ tools: "ben", recall: "ben", capture: "ben" });
  });

  it("removes nothing of the one made meanwhile when its write then fails", async () => {
    const grants = await as("ben", () => signInAll({ origin: server.origin, open: browser() }));
    let stalled = false;
    const failing = (slot: Slot) =>
      new GrantStore(dataDir, {
        slot,
        system: {
          ...backend(slot),
          write: async () => {
            if (stalled) return false;
            stalled = true;
            for (const name of ALL_LOCKS) rmSync(join(dataDir, name), { force: true });
            await as("ada", () => setup(ADAS, "100"));
            return false;
          },
        },
      });
    await expect(
      as("ben", () => keepAll(dataDir, grants, { storeOf: failing })),
    ).rejects.toMatchObject({ code: "sign-in-replaced" });
    expect(await holders()).toEqual({ tools: "ada", recall: "ada", capture: "ada" });
    expect(live()).not.toContain("ben");
  });

  it("keeps its sign-in when it is slow at each step", async () => {
    let time = Date.now();
    const slowly = (slot: Slot) =>
      new GrantStore(dataDir, {
        slot,
        system: backend(slot, async () => {
          time += 80_000;
          // Another command that looks for the lock meanwhile.
          expect(takeLock(dataDir, time, RECALL_LOCK)).toBeUndefined();
        }),
      });
    const grants = await signInAll({ origin: server.origin, open: browser() });
    await keepAll(dataDir, grants, { storeOf: slowly, now: () => time });
    expect([...kept.keys()].sort()).toEqual(["capture", "recall", "tools"]);
  });
});

describe("a setup whose revokes the server doesn't confirm", () => {
  it.each(["refuses", "unreachable"] as const)("%s: says so, and who can end them", async (how) => {
    await as("ada", () => setup(ADAS, "100"));
    await controls("off capture", ADAS, "100");
    const said = await as("ben", () => controls("allow", BENS, "200", noRevoke(how)));
    expect(said).toContain("Metaphor is on: memory tools, auto recall and auto capture (Beta).");
    expect(said).toContain(
      "Metaphor couldn't confirm it ended the last sign-in for the memory tools and auto recall. It is deleted here. Whoever made it can end it with Disconnect, in the console's Agents & MCP page.",
    );
    expect(await holders()).toEqual({ tools: "ben", recall: "ben", capture: "ben" });
    // Nothing of Ada's is kept to try again with.
    for (const entry of kept.values()) {
      expect(owner.get(JSON.parse(entry).refreshToken)).toBe("ben");
    }
  });

  it("says nothing of it when each was confirmed", async () => {
    await as("ada", () => setup(ADAS, "100"));
    await controls("off capture", ADAS, "100");
    expect(await as("ben", () => controls("allow", BENS, "200"))).not.toContain("couldn't confirm");
  });

  it("says so too when the new sign-in then isn't kept", async () => {
    await as("ada", () => setup(ADAS, "100"));
    const ben = await as("ben", () => signInAll({ origin: server.origin, open: browser() }));
    const refusing = (slot: Slot) =>
      new GrantStore(dataDir, {
        slot,
        system: { ...backend(slot), write: async () => false },
      });
    await expect(
      keepAll(dataDir, ben, { storeOf: refusing, fetch: noRevoke("refuses") }),
    ).rejects.toMatchObject({ code: "signed-out", unconfirmed: SLOTS });
  });

  it("tells the person so in that case", async () => {
    await as("ada", () => setup(ADAS, "100"));
    const said = await as("ben", () =>
      setUp({
        dataDir,
        session: BENS,
        storeOf: (slot) =>
          new GrantStore(dataDir, { slot, system: { ...backend(slot), write: async () => false } }),
        again: { setUp: "SETUP", recall: "RECALL", capture: "CAPTURE" },
        env: envOf("200"),
        origin: server.origin,
        open: browser(),
        fetch: noRevoke("refuses"),
      }),
    );
    expect(said).toContain("You are signed out. Run SETUP again.");
    expect(said).toContain(
      "couldn't confirm it ended the last sign-in for the memory tools, auto recall and auto capture.",
    );
  });
});

describe("a use the page leaves off, whose old sign-in the server doesn't confirm it ended", () => {
  const benSetsUp = (fetchFn: Fetch, keeps = true) =>
    as("ben", () =>
      setUp({
        dataDir,
        session: BENS,
        storeOf: (slot) =>
          new GrantStore(dataDir, {
            slot,
            system: keeps ? backend(slot) : { ...backend(slot), write: async () => false },
          }),
        again: { setUp: "SETUP", recall: "RECALL", capture: "CAPTURE" },
        env: envOf("200"),
        origin: server.origin,
        open: browser(),
        fetch: fetchFn,
        startRefresh: () => {},
      }),
    );
  const notEnded = (names: string) =>
    `Metaphor couldn't confirm it ended the last sign-in for ${names}. It is deleted here. Whoever made it can end it with Disconnect, in the console's Agents & MCP page.`;
  const uses = [
    { use: "capture", words: "allow", name: "auto capture" },
    { use: "recall", words: "recall allow", name: "auto recall" },
  ];

  for (const how of ["refuses", "unreachable"] as const) {
    it.each(uses)(`is named when the server ${how}: $use`, async ({ use, words, name }) => {
      // Ada allowed that one before anyone set up.
      await as("ada", () => allowOne(words, ADAS, "100"));
      server.leftOff = [use];
      expect((await benSetsUp(noRevoke(how))).split("\n")).toContain(notEnded(name));
      expect(live()).toContain("ada");
      expect(Object.values(await holders())).not.toContain("ada");
    });
  }

  it.each(uses)("is named too when the new sign-in isn't kept: $use", async ({ use }) => {
    await as("ada", () => setup(ADAS, "100"));
    setCapture(dataDir, true);
    setRecall(dataDir, true);
    server.leftOff = [use];
    const said = await benSetsUp(noRevoke("refuses"), false);
    expect(said).toContain("You are signed out. Run SETUP again.");
    // Each once, whichever step ended it.
    expect(said.split("\n")).toContain(notEnded("the memory tools, auto recall and auto capture"));
  });

  it("is named when that one alone was signed in, and the new sign-in isn't kept", async () => {
    await as("ada", () => allowOne("allow", ADAS, "100"));
    server.leftOff = ["capture"];
    const said = await benSetsUp(noRevoke("refuses"), false);
    expect(said.split("\n")).toEqual([
      "Your keychain didn't keep the sign-in.",
      "Auto capture is off, as you chose on the page.",
      notEnded("auto capture"),
    ]);
  });

  it.each(uses)("isn't named when the server confirmed it: $use", async ({ use, words }) => {
    await as("ada", () => allowOne(words, ADAS, "100"));
    server.leftOff = [use];
    expect(await benSetsUp(fetch)).not.toContain("couldn't confirm");
    expect(live()).not.toContain("ada");
  });

  it("is named when capture was on and its sign-in wasn't found", async () => {
    await as("ada", () => allowOne("allow", ADAS, "100"));
    kept.delete("capture");
    server.leftOff = ["capture"];
    expect(await benSetsUp(fetch)).toContain("couldn't confirm it ended the last sign-in for");
  });
});

// A keychain command can outlast its program, and land once someone else has signed in.
describe("a sign-in the note doesn't name, where setup never ran", () => {
  /** Ada's sign-in is kept again after Ben's off, which the server didn't confirm, and his allow. */
  async function adasLandsLate(slot: "capture" | "recall"): Promise<string> {
    const use = slot === "capture" ? "" : "recall ";
    await as("ada", () => allowOne(`${use}allow`, ADAS, "100"));
    const adas = kept.get(slot) ?? "";
    await controls(`${use}off`, BENS, "200", noRevoke("unreachable"));
    await as("ben", () => allowOne(`${use}allow`, BENS, "200"));
    expect(await holders()).toEqual({ [slot]: "ben" });
    kept.set(slot, adas);
    return JSON.parse(adas).refreshToken;
  }

  it("sends nothing of the next person's, and is ended", async () => {
    const adas = await adasLandsLate("capture");
    type(BENS, "200", "Ben's turn about the orchard");
    expect(await send()).toEqual([]);
    expect(server.revoked).toContain(adas);
    expect([kept.has("capture"), readControls(dataDir).on]).toEqual([false, false]);
    expect(spooled(dataDir)).toEqual([]);
  });

  it("is ended by a send that was going on, and nothing is sent as it", async () => {
    await as("ada", () => allowOne("allow", ADAS, "100"));
    const adas = kept.get("capture") ?? "";
    await controls("off", BENS, "200", noRevoke("unreachable"));
    await as("ben", () => allowOne("allow", BENS, "200"));
    const bens = JSON.parse(kept.get("capture") ?? "");
    kept.set("capture", JSON.stringify({ ...bens, accessExpiresAt: Date.now() - 1 }));
    type(BENS, "200", "Ben's turn about the orchard");
    let reads = 0;
    const system: Backend = {
      ...backend("capture"),
      read: async () => {
        reads += 1;
        // After this run read Ben's, and before it renews it.
        if (reads === 2) kept.set("capture", adas);
        return backend("capture").read();
      },
    };
    expect(await send({ store: new GrantStore(dataDir, { system }) })).toEqual([]);
    expect(server.revoked).toContain(JSON.parse(adas).refreshToken);
    expect([kept.has("capture"), readControls(dataDir).on]).toEqual([false, false]);
  });

  it("recalls nothing, and is ended by the next command", async () => {
    const adas = await adasLandsLate("recall");
    expect(await holders()).toEqual({});
    expect(await refreshRecall({ dataDir, store: storeOf("recall"), fetch })).toBe("none");
    expect(kept.has("recall")).toBe(true);
    await controls("recall status", BENS, "200");
    expect([server.revoked.includes(adas), kept.has("recall")]).toEqual([true, false]);
  });

  it.each(["capture", "recall"] as const)(
    "is left alone while a new one is kept and not noted yet: %s",
    async (slot) => {
      const use = slot === "capture" ? "" : "recall ";
      const noteFile = join(dataDir, slot === "capture" ? SIGNED_IN_FILE : RECALL_SIGNED_IN_FILE);
      await as("ada", () => allowOne(`${use}allow`, ADAS, "100"));
      const adasNote = readFileSync(noteFile, "utf8");
      await controls(`${use}off`, BENS, "200");
      await as("ben", () => allowOne(`${use}allow`, BENS, "200"));
      const [bens, bensNote] = [kept.get(slot), readFileSync(noteFile, "utf8")];

      // As it is between the two writes, both made under the use's lock.
      writeFileSync(noteFile, adasNote);
      const lock = takeLock(dataDir, Date.now(), slot === "capture" ? LOCK_FILE : RECALL_LOCK);
      expect(await holders()).toEqual({});
      if (slot === "capture") type(BENS, "200", "Ben's turn");
      expect(await send()).toEqual([]);
      expect(await refreshRecall({ dataDir, store: storeOf("recall"), fetch })).not.toBe(
        "refreshed",
      );
      expect(kept.get(slot)).toBe(bens);
      expect(server.revoked).not.toContain(JSON.parse(bens ?? "").refreshToken);
      writeFileSync(noteFile, bensNote);
      lock?.release();
      expect(await holders()).toEqual({ [slot]: "ben" });
    },
  );
});

// The next command turns the use off, whatever its words, and must say so.
describe("a command that finds another sign-in than setup's", () => {
  const cases = [
    {
      use: "capture",
      allow: "allow",
      wrong: "stauts",
      stands: "Auto capture is off.",
      ended:
        "The sign-in it had was not from this computer's last setup, so it was ended. Run /metaphor:capture allow to sign in again.",
    },
    {
      use: "recall",
      allow: "recall allow",
      wrong: "recall stauts",
      stands: "Recall before each prompt is off.",
      ended:
        "The sign-in it had was not from this computer's last setup, so it was ended. Run /metaphor:capture recall allow to sign in again.",
    },
  ] as const;
  const isOn = () => ({ capture: readControls(dataDir).on, recall: recallOn(dataDir) });

  /** Ben sets up with both left off, then Ada's window allows one as if nobody had set up. */
  async function olderAllow(words: string): Promise<void> {
    server.leftOff = ["capture", "recall"];
    await as("ben", () => setup(BENS, "200"));
    server.leftOff = [];
    const mark = join(dataDir, SINCE_FILE);
    renameSync(mark, `${mark}.aside`);
    await as("ada", () => allowOne(words, ADAS, "100"));
    renameSync(`${mark}.aside`, mark);
  }

  it.each(cases)(
    "a mistyped word says what was turned off: $use",
    async ({ use, allow, wrong, stands, ended }) => {
      for (const words of [wrong, `${allow} now`]) {
        await olderAllow(allow);
        expect(isOn()[use]).toBe(true);
        const said = await controls(words, BENS, "200");
        expect(said.split("\n")[0]).toBe(`Metaphor doesn't know that command. ${stands} ${ended}`);
        expect(exitCodeOf(said)).toBe(1);
        expect(isOn()[use]).toBe(false);
        expect(live()).not.toContain("ada");
        // Only the once: nothing changes the next time.
        expect(await controls(words, BENS, "200")).toContain("so nothing changed.");
      }
    },
  );

  it.each(cases)(
    "a no on the page says what was turned off: $use",
    async ({ use, allow, stands, ended }) => {
      await olderAllow(allow);
      server.sayNo = true;
      expect(await controls(allow, BENS, "200")).toBe(
        `You said no in the browser.\n${stands} ${ended}`,
      );
      expect(isOn()[use]).toBe(false);
      expect(await holders()).toEqual({ tools: "ben" });
    },
  );

  it.each(cases)("a yes on the page says only what is on: $use", async ({ allow, ended }) => {
    await olderAllow(allow);
    const said = await as("ben", () => controls(allow, BENS, "200"));
    expect(said).toContain("Metaphor is on: memory tools, auto recall and auto capture (Beta).");
    expect(said).not.toContain(ended);
    expect(new Set(live())).toEqual(new Set(["ben"]));
  });

  it.each(cases)(
    "says so where nothing can run the one sign-in: $use",
    async ({ use, allow, stands, ended }) => {
      await olderAllow(allow);
      const part = { dataDir, origin: server.origin, open: browser(), store: storeOf(use) };
      const said =
        use === "capture"
          ? await runCommand(["allow"], { ...part, session: BENS })
          : await runRecallCommand(["allow"], part);
      expect(said).toBe(`Metaphor was set up in another session meanwhile.\n${stands} ${ended}`);
    },
  );

  it.each(cases)(
    "ends it while a send or a refresh holds the use's own lock: $use",
    async ({ use, allow, stands, ended }) => {
      await olderAllow(allow);
      let time = Date.now();
      const lock = takeLock(dataDir, time, use === "capture" ? LOCK_FILE : RECALL_LOCK);
      const part = {
        dataDir,
        store: storeOf(use),
        now: () => time,
        sleep: async (ms: number) => {
          time += ms;
          lock?.touch(time);
        },
      };
      const said =
        use === "capture"
          ? await runCommand(["status"], { ...part, session: BENS })
          : await runRecallCommand(["status"], part);
      expect(said).toContain(stands);
      expect(said).toContain(ended);
      expect(live()).not.toContain("ada");
      lock?.release();
    },
  );

  it("forget-session says what was turned off", async () => {
    await olderAllow("allow");
    const said = await controls("forget-session", BENS, "200");
    expect(said.split("\n").at(-1)).toBe(`${cases[0].stands} ${cases[0].ended}`);
  });

  it.each(cases)(
    "none says the sign-in was ended when the server didn't confirm it: $use",
    async ({ allow, wrong, stands }) => {
      for (const words of [wrong, wrong.replace("stauts", "status"), allow]) {
        server.sayNo = false;
        await olderAllow(allow);
        server.sayNo = true;
        const said = await controls(words, BENS, "200", noRevoke("refuses"));
        expect(said).toContain(stands);
        expect(said).toContain("Metaphor couldn't confirm it ended that sign-in.");
        expect(said).not.toContain("so it was ended");
        expect(said).not.toMatch(/nothing (has )?changed/i);
      }
      server.sayNo = false;
      await olderAllow(allow);
      const yes = await as("ben", () => controls(allow, BENS, "200", noRevoke("refuses")));
      expect(yes).toContain("Metaphor is on:");
      expect(yes).toContain("Metaphor couldn't confirm the old sign-in ended.");
    },
  );
});

describe("the keys of captured turns, after someone else set up", () => {
  beforeEach(async () => {
    await as("ada", () => setup(ADAS, "100"));
    setCapture(dataDir, true);
    type(ADAS, "100", "Ada's turn about the harbour");
    await send();
    expect(countKeys(dataDir, ADAS)).toBe(1);
    await as("ben", () => setup(BENS, "200"));
    setCapture(dataDir, true);
  });

  it("are gone, and `forget-session` never says it forgot them", async () => {
    expect(ledgersIn(dataDir)).toEqual([]);
    expect(countKeys(dataDir, ADAS)).toBe(0);
    expect(await controls("status", ADAS, "100")).not.toContain("This session captured");
    const said = await controls("forget-session", ADAS, "100");
    expect(said).not.toMatch(/Forgot|Deleted/);
    expect(said).toContain("The account it went to can do that with Forget captured");
    expect(server.forgets).toEqual([]);
  });

  it("aren't sent under Ben's sign-in when a hook wrote them late", async () => {
    const key = "30000000-0000-5000-8000-000000000001" as SpooledTurn["key"];
    // Under Ada's mark, and as a version from before the marks names it.
    record(dataDir, ADAS, key, "adas-mark");
    record(dataDir, ADAS, key, undefined);
    expect(countKeys(dataDir, ADAS)).toBe(0);
    expect(await controls("forget-session", ADAS, "100")).not.toMatch(/Forgot|Deleted/);
    await controls("off capture", BENS, "200");
    expect([server.forgets, server.drops]).toEqual([[], []]);
  });

  it("still forgets Ben's own", async () => {
    type(BENS, "200", "Ben's turn about the orchard");
    await send();
    expect(await controls("forget-session", BENS, "200")).toBe(
      "Forgot 1 turn this session captured.",
    );
    expect(server.forgets).toHaveLength(1);
  });

  it.each(["forget-session", "off capture"])(
    "aren't sent when setup finishes as %s reads the sign-in",
    async (words) => {
      type(BENS, "200", "Ben's turn about the orchard");
      const store = storeOf("capture");
      const read = store.read.bind(store);
      let raced = false;
      store.read = async (now) => {
        if (!raced && countKeys(dataDir, BENS) === 0) return read(now);
        if (!raced) {
          raced = true;
          const before = join(root, "adas-ledgers");
          renameSync(join(dataDir, LEDGER_DIR), before);
          // Past the lock this holds, as after a stall.
          rmSync(join(dataDir, "send.lock"), { force: true });
          await as("ada", () => setup(ADAS, "100"));
        }
        return read(now);
      };
      const session = BENS;
      const said = await runControls(words.split(" "), {
        dataDir,
        session,
        store,
        recallStore: storeOf("recall"),
        origin: server.origin,
      });
      expect(raced).toBe(true);
      expect(said).not.toMatch(/Forgot/);
      if (words === "forget-session") {
        expect(said).toContain("Metaphor was set up again while this ran.");
      }
      expect([server.forgets, server.drops]).toEqual([[], []]);
    },
  );
});

// Each has Ben at work under Ben's sign-in, and Ada's setup finishing in the middle of one request
// or read, past the lock Ben's process held, as after a stall.
describe("a renewal, send or forget that Ada's setup overtakes", () => {
  /** Ada signs in and turns everything on, past the lock `name`. Once only. */
  function overtake(name: string) {
    let done = false;
    return {
      done: () => done,
      async run(): Promise<void> {
        if (done) return;
        done = true;
        server.refuseRefresh = false;
        rmSync(join(dataDir, name), { force: true });
        await as("ada", () => setup(ADAS, "100"));
        setCapture(dataDir, true);
        setRecall(dataDir, true);
      },
    };
  }
  /** Runs `task`'s requests, with `then` just after the first one to `path` is answered. */
  const after =
    (path: string, then: () => Promise<void>): Fetch =>
    async (input, init) => {
      const answer = await fetch(input, init);
      if (new URL(String(input)).pathname.endsWith(path)) await then();
      return answer;
    };
  const nearItsEnd = async (slot: Slot): Promise<void> => {
    const grant = await storeOf(slot).read(Date.now());
    if (grant === undefined) throw new Error("no grant");
    await storeOf(slot).write({ ...grant, accessExpiresAt: Date.now() + 1 });
  };
  const onlyAdas = async (): Promise<void> => {
    expect(await holders()).toEqual({ tools: "ada", recall: "ada", capture: "ada" });
    expect([recallOn(dataDir), readControls(dataDir).on]).toEqual([true, true]);
    expect(new Set(live())).toEqual(new Set(["ada"]));
  };
  const sender = (fetchFn: Fetch, store = storeOf("capture")) =>
    as("ben", () =>
      runSender({
        dataDir,
        origin: server.origin,
        store,
        home: join(root, "home"),
        sleep: async () => {},
        random: () => 0.5,
        fetch: fetchFn,
      }),
    );

  beforeEach(async () => {
    await as("ben", () => setup(BENS, "200"));
    setCapture(dataDir, true);
    setRecall(dataDir, true);
    type(BENS, "200", "Ben's turn about the orchard");
  });

  it("ends the grant a send's renewal got", async () => {
    await nearItsEnd("capture");
    const ada = overtake("send.lock");
    await sender(after("/token", ada.run));
    expect(ada.done()).toBe(true);
    expect(server.kept.size).toBe(0);
    await onlyAdas();
  });

  it("turns nothing of Ada's off when a send's renewal is refused", async () => {
    await nearItsEnd("capture");
    server.refuseRefresh = true;
    const ada = overtake("send.lock");
    expect(await sender(after("/token", ada.run))).toBe("locked");
    await onlyAdas();
  });

  it("turns nothing of Ada's off when the server says Ben's capture is off", async () => {
    server.captureScript.push(() => capture403());
    const ada = overtake("send.lock");
    expect(await sender(after("/capture", ada.run))).toBe("locked");
    await onlyAdas();
  });

  it("deletes no turn of Ada's when the server says off of Ben's sign-in", async () => {
    server.captureScript.push(() => capture403());
    const ada = overtake("send.lock");
    const outcome = await sender(
      after("/capture", async () => {
        await ada.run();
        type(ADAS, "100", "Ada's turn about the vineyard");
      }),
    );
    expect(outcome).toBe("locked");
    expect(spooled(dataDir).map(({ text }) => text)).toContain("Ada's turn about the vineyard");
    await onlyAdas();
  });

  it("deletes no turn of Ada's after Ben's off during a renewal", async () => {
    await nearItsEnd("capture");
    const ada = overtake("send.lock");
    let off = false;
    const outcome = await sender(async (input, init) => {
      const answer = await fetch(input, init);
      const { pathname } = new URL(String(input));
      if (pathname.endsWith("/token") && !off) {
        off = true;
        turnOff(dataDir);
      } else if (pathname.endsWith("/revoke") && !ada.done()) {
        await ada.run();
        turnCaptureOn(dataDir);
        type(ADAS, "100", "Ada's turn about the vineyard");
      }
      return answer;
    });
    expect([outcome, ada.done()]).toEqual(["locked", true]);
    expect(spooled(dataDir).map(({ text }) => text)).toContain("Ada's turn about the vineyard");
  });

  it("turns nothing of Ada's off when a send found no grant", async () => {
    const store = storeOf("capture");
    const ada = overtake("send.lock");
    store.read = async () => {
      await ada.run();
      return undefined;
    };
    expect(await sender(fetch, store)).toBe("locked");
    await onlyAdas();
  });

  it("sends nothing with a grant read before the mark was", async () => {
    const store = storeOf("capture");
    const read = store.read.bind(store);
    // Only the mark is new, and the lock still held: the send must go by the client alone.
    store.read = async (now) => {
      const grant = await read(now);
      markSignIn(dataDir, now, "adas-client", { session: ADAS, env: envOf("100") });
      return grant;
    };
    expect(await sender(fetch, store)).toBe("locked");
    expect(server.requests.filter((line) => line.endsWith("/capture"))).toEqual([]);
  });

  it("forgets nothing with Ada's grant, read for a renewal", async () => {
    await sender(fetch);
    expect(server.kept.size).toBe(1);
    await nearItsEnd("capture");
    const store = storeOf("capture");
    const read = store.read.bind(store);
    const ada = overtake("send.lock");
    let reads = 0;
    store.read = async (now) => {
      reads += 1;
      if (reads === 2) await ada.run();
      return read(now);
    };
    const said = await runCommand(["forget-session"], {
      dataDir,
      session: BENS,
      store,
      origin: server.origin,
    });
    expect(ada.done()).toBe(true);
    expect(said).not.toContain("Forgot");
    expect(server.forgets).toEqual([]);
    await onlyAdas();
  });

  it.each(["kept", "refused"])("leaves Ada's when recall's renewal is %s", async (how) => {
    await nearItsEnd("recall");
    server.refuseRefresh = how === "refused";
    const ada = overtake("recall.lock");
    const outcome = await as("ben", () =>
      refreshRecall({ dataDir, store: storeOf("recall"), fetch: after("/token", ada.run) }),
    );
    expect(ada.done()).toBe(true);
    expect(outcome).toBe("replaced");
    expect((await holders()).recall).toBe("ada");
    expect(recallOn(dataDir)).toBe(true);
  });

  it("turns nothing of Ada's off when a grant just renewed is refused", async () => {
    await nearItsEnd("capture");
    server.captureScript.push(() => new Response("{}", { status: 401 }));
    const ada = overtake("send.lock");
    expect(await sender(after("/capture", ada.run))).toBe("locked");
    expect(ada.done()).toBe(true);
    // The spent refresh token counts as live in this fake server, so not onlyAdas().
    expect(await holders()).toEqual({ tools: "ada", recall: "ada", capture: "ada" });
    expect(readControls(dataDir).on).toBe(true);
  });

  it("turns nothing of Ada's off when the renewal after a refusal is refused", async () => {
    server.captureScript.push(() => new Response("{}", { status: 401 }));
    server.refuseRefresh = true;
    const ada = overtake("send.lock");
    expect(await sender(after("/token", ada.run))).toBe("locked");
    expect(ada.done()).toBe(true);
    await onlyAdas();
  });

  /** Leaves a grant of another client than setup's, for one use. */
  async function strayRecall(): Promise<void> {
    const mark = join(dataDir, SINCE_FILE);
    renameSync(mark, `${mark}.aside`);
    const stray = await signIn({
      origin: server.origin,
      open: browser(),
      scope: "memory offline_access",
    });
    kept.delete("recall");
    await storeOf("recall").write(stray);
    renameSync(`${mark}.aside`, mark);
    expect(await storeOf("recall").refused(Date.now())).toBe(true);
  }

  it("keeps the grant of a setup that finishes while a command waits to end another", async () => {
    await strayRecall();
    const held = takeLock(dataDir, Date.now(), RECALL_LOCK);
    let set = false;
    const said = await runRecallCommand(["status"], {
      dataDir,
      store: storeOf("recall"),
      sleep: async () => {
        if (set) return;
        set = true;
        held?.release();
        await as("ada", () => setup(ADAS, "100"));
        setRecall(dataDir, true);
      },
    });
    expect(set).toBe(true);
    expect(said).not.toContain("not from this computer's last setup");
    expect((await holders()).recall).toBe("ada");
    expect(recallOn(dataDir)).toBe(true);
  });

  it("removes nothing of Ada's when a command stalls as it ends another", async () => {
    await strayRecall();
    const ada = overtake(RECALL_LOCK);
    await runRecallCommand(["status"], {
      dataDir,
      store: storeOf("recall"),
      fetch: after("/revoke", ada.run),
    }).catch(() => undefined);
    expect(ada.done()).toBe(true);
    expect((await holders()).recall).toBe("ada");
  });

  it("ends the grant a recall renewal got, overtaken after its last look", async () => {
    const grant = await storeOf("recall").read(Date.now());
    if (grant === undefined) throw new Error("no grant");
    await storeOf("recall").write({ ...grant, accessExpiresAt: Date.now() + 1 });
    let renewed: string | undefined;
    const store = storeOf("recall");
    const read = store.read.bind(store);
    let raced = false;
    // Just after the renewal's last look at what is kept.
    store.read = async (now) => {
      const found = await read(now);
      if (renewed !== undefined && !raced) {
        raced = true;
        rmSync(join(dataDir, RECALL_LOCK), { force: true });
        await as("ada", () => setup(ADAS, "100"));
      }
      return found;
    };
    const outcome = await refreshRecall({
      dataDir,
      store,
      fetch: async (input, init) => {
        const answer = await fetch(input, init);
        if (String(input).endsWith("/token")) renewed = server.issued.at(-1)?.refreshToken;
        return answer;
      },
    });
    expect(outcome).toBe("replaced");
    expect((await holders()).recall).toBe("ada");
    expect(server.revoked).toContain(renewed);
  });

  it("ends another client's grant that a send finds", async () => {
    const mark = join(dataDir, SINCE_FILE);
    renameSync(mark, `${mark}.aside`);
    const stray = await signIn({
      origin: server.origin,
      open: browser(),
      scope: "capture offline_access",
    });
    kept.delete("capture");
    await storeOf("capture").write(stray);
    renameSync(`${mark}.aside`, mark);
    type(BENS, "200", "Ben's turn about the orchard");
    expect(await send()).toEqual([]);
    expect(server.revoked).toContain(stray.refreshToken);
  });
});

describe("a renewal another `recall allow` overtakes, where nobody set up", () => {
  it("keeps nothing in its place", async () => {
    const mine = (slot: Slot) => storeOf(slot);
    const part = { dataDir, origin: server.origin, open: browser(), startRefresh: () => {} };
    await as("ben", () => runRecallCommand(["allow"], { ...part, store: mine("recall") }));
    const grant = await mine("recall").read(Date.now());
    if (grant === undefined) throw new Error("no grant");
    await mine("recall").write({ ...grant, accessExpiresAt: Date.now() + 1 });
    const store = mine("recall");
    const read = store.read.bind(store);
    let renewed = false;
    let raced = false;
    // Just after the renewal's last look at what is kept.
    store.read = async (now) => {
      const found = await read(now);
      if (renewed && !raced) {
        raced = true;
        rmSync(join(dataDir, "recall.lock"), { force: true });
        await as("ada", async () => {
          const theirs = await signIn({ ...part, scope: "memory offline_access" });
          await keepOne(dataDir, mine("recall"), theirs, "recall.lock");
        });
      }
      return found;
    };
    const outcome = await as("ben", () =>
      refreshRecall({
        dataDir,
        store,
        fetch: async (input, init) => {
          const answer = await fetch(input, init);
          if (String(input).endsWith("/token")) renewed = true;
          return answer;
        },
      }),
    );
    expect([raced, outcome]).toEqual([true, "replaced"]);
    expect(await holders()).toEqual({ recall: "ada" });
  });

  it("`recall allow` keeps nothing when the old sign-in can't be read once the page is answered", async () => {
    const part = { dataDir, origin: server.origin, startRefresh: () => {} };
    await as("ben", () =>
      runRecallCommand(["allow"], { ...part, open: browser(), store: storeOf("recall") }),
    );
    const before = kept.get("recall");
    const locked = backend("recall");
    let answered = false;
    const store = new GrantStore(dataDir, {
      slot: "recall",
      system: {
        ...locked,
        read: async () => (answered ? { status: "unreadable" } : locked.read()),
      } as Backend,
    });
    const theirs = await signIn({ ...part, open: browser(), scope: "memory offline_access" });
    answered = true;
    await expect(keepOne(dataDir, store, theirs, RECALL_LOCK)).rejects.toMatchObject({
      code: "keychain-locked",
    });
    expect(kept.get("recall")).toBe(before);
    expect(server.revoked).toEqual([theirs.refreshToken]);
  });
});

describe("what setup clears", () => {
  it("stops a late recall, and drops the lines kept, when the new sign-in has no recall", async () => {
    const { recall } = await as("ada", () => setup(ADAS, "100"));
    if (recall === undefined) throw new Error("no recall grant");
    setRecall(dataDir, true);
    useGrantId(dataDir, grantIdOf(recall));
    keptBrief(dataDir, grantIdOf(recall), ["- Ada keeps the lighthouse key"], Date.now());
    expect(readBrief(dataDir, Date.now())).toBeDefined();
    const token = claimLate(dataDir, ADAS);
    if (token === undefined) throw new Error("no token");
    server.leftOff = ["recall"];
    await as("ben", () => setup(BENS, "200"));
    expect(readBrief(dataDir, Date.now())).toBeUndefined();
    const late = await runLate(
      { session: ADAS, question: "Where is the lighthouse key?", token },
      { dataDir, env: envOf("100"), now: Date.now(), allowed: () => true, startRefresh: () => {} },
    );
    expect(late).toBe("replaced");
  });

  it("keeps no new grant when it can't tell whether an old one is gone", async () => {
    await as("ada", () => setup(ADAS, "100"));
    const ben = await as("ben", () => signInAll({ origin: server.origin, open: browser() }));
    let removed = false;
    const locksAfterRemove = (slot: Slot) => {
      const store = storeOf(slot);
      if (slot !== "capture") return store;
      const { removeSurely, readAll } = store;
      store.removeSurely = async (now, held) => {
        removed = true;
        return removeSurely.call(store, now, held);
      };
      store.readAll = async (now) =>
        removed ? { grants: [], past: [], unreadable: true } : readAll.call(store, now);
      return store;
    };
    await expect(keepAll(dataDir, ben, { storeOf: locksAfterRemove })).rejects.toMatchObject({
      code: "signed-out",
    });
    expect(Object.values(await holders())).not.toContain("ben");
  });
});

describe("a window that isn't in the new sign-in", () => {
  it("asks nothing when setup finishes after recall's first check", async () => {
    await as("ada", () => setup(ADAS, "100"));
    setRecall(dataDir, true);
    const store = storeOf("recall");
    const read = store.read.bind(store);
    let raced = false;
    // Setup's grant is the one it then reads, so only the window's own check can stop it.
    store.read = async (now) => {
      if (!raced) {
        raced = true;
        await as("ben", () => setup(BENS, "200"));
      }
      return read(now);
    };
    let asked = 0;
    const got = await recallWith(
      { session: ADAS, cwd: join(root, "work"), text: "Where did we put the orchard ladder?" },
      {
        dataDir,
        env: envOf("100"),
        home: join(root, "home"),
        now: Date.now(),
        origin: server.origin,
        deadlineMs: 10_000,
        startRefresh: () => {},
        store,
        fetch: async () => {
          asked += 1;
          return recallAnswer("- Ben keeps the ladder in the barn");
        },
      },
    );
    expect(raced).toBe(true);
    expect([asked, got.block]).toEqual([0, undefined]);
  });

  it("sends nothing it spooled after the sender last looked", async () => {
    await as("ben", () => setup(BENS, "200"));
    setCapture(dataDir, true);
    type(BENS, "200", "Ben's turn about the orchard");
    const [turn] = spooled(dataDir);
    if (turn === undefined) throw new Error("no turn");
    const grant = await storeOf("capture").read(Date.now());
    if (grant === undefined) throw new Error("no grant");
    // Near its end, so the sender renews it between its look at the spool and the send.
    await storeOf("capture").write({ ...grant, accessExpiresAt: Date.now() + 1 });
    const late: SpooledTurn = {
      ...turn,
      key: "30000000-0000-5000-8000-000000000002" as SpooledTurn["key"],
      text: "Ada's turn about the harbour",
      under: "adas-mark",
    };
    let landed = false;
    const sent = await as("ben", () =>
      send({
        before: (path) => {
          if (landed || !path.endsWith("/token")) return;
          landed = true;
          spool(dataDir, late);
        },
      }),
    );
    expect(landed).toBe(true);
    expect(sent.length).toBeGreaterThan(0);
    for (const { body } of sent) expect(body).not.toContain("harbour");
  });

  it("sends nothing another window keeps spooling as the sender runs", async () => {
    await as("ben", () => setup(BENS, "200"));
    setCapture(dataDir, true);
    type(BENS, "200", "Ben's turn about the orchard");
    const [turn] = spooled(dataDir);
    if (turn === undefined) throw new Error("no turn");
    const late: SpooledTurn = {
      ...turn,
      key: "30000000-0000-5000-8000-000000000003" as SpooledTurn["key"],
      text: "Ada's turn about the harbour",
      under: "adas-mark",
    };
    // Each time the sender looks at the clock, which it does between its look at the spool and the
    // send too.
    const now = (): number => {
      spool(dataDir, late);
      return Date.now();
    };
    const sent = await as("ben", () => send({ now }));
    expect(sent.map((each) => each.as)).toEqual(["ben"]);
    expect(sent[0]?.body).toContain("orchard");
    expect(sent[0]?.body).not.toContain("harbour");
  });

  it("stays out when its process has the number setup's had", async () => {
    await as("ben", () => setup(BENS, "200"));
    expect(mayUseSignIn(dataDir, BENS, envOf("200"))).toBe(true);
    started["200"] = Date.now() - 3 * HOUR;
    expect(mayUseSignIn(dataDir, BENS, envOf("200"))).toBe(false);
  });

  it.skipIf(process.platform === "win32")("is kept out by a mark that is a link", async () => {
    await as("ben", () => setup(BENS, "200"));
    const path = join(dataDir, SINCE_FILE);
    renameSync(path, join(root, "elsewhere.json"));
    symlinkSync(join(root, "elsewhere.json"), path);
    expect(signInMark(dataDir)).toBe("unreadable");
    expect(mayUseSignIn(dataDir, BENS, envOf("200"))).toBe(false);
  });

  it("never puts the last person's mark back, when setup finishes as it is noted", async () => {
    await as("ada", () => setup(ADAS, "100"));
    let bens: string | undefined;
    // Asking the system when a process started can take half a second.
    const slow: Host = {
      ...HOST,
      agentStarted: () => {
        if (bens === undefined) {
          bens = "being made";
          markSignIn(dataDir, Date.now(), "bens-client", { session: BENS });
          bens = signInMark(dataDir);
        }
        return undefined;
      },
    };
    useHost(slow);
    const next = "33333333-3333-4333-8333-333333333333" as SessionId;
    noteNewSession(dataDir, next, envOf("300"));
    expect(bens).toBeDefined();
    expect(signInOf(dataDir)).toEqual({ id: bens, client: "bens-client" });
    expect(mayUseSignIn(dataDir, BENS, envOf("200"))).toBe(true);
    expect(mayUseSignIn(dataDir, next, envOf("300"))).toBe(false);
  });

  it("sends nothing as Ben from a window of Ada's noted as his setup finishes", async () => {
    await as("ada", () => setup(ADAS, "100"));
    const next = "33333333-3333-4333-8333-333333333333" as SessionId;
    const file = join(dataDir, SINCE_FILE);
    const adas = readFileSync(file, "utf8");
    // Ben's whole setup, where no start is known, ends while the note asks when the agent started.
    const unknown: Host = { ...HOST, agentStarted: () => undefined };
    useHost(unknown);
    await as("ben", () => setup(BENS, "200"));
    setCapture(dataDir, true);
    const bens = readFileSync(file, "utf8");
    writeFileSync(file, adas);
    useHost({
      ...HOST,
      agentStarted: () => {
        writeFileSync(file, bens);
        return undefined;
      },
    });
    noteNewSession(dataDir, next, envOf("300"));
    useHost(unknown);
    expect(mayUseSignIn(dataDir, next, envOf("300"))).toBe(false);
    type(next, "300", "Ada's turn about the lighthouse");
    expect(await send()).toEqual([]);
    // Ben's own window still sends, so the send above had a sign-in to use.
    type(BENS, "200", "Ben's turn about the orchard");
    expect((await send()).map((each) => each.as)).toEqual(["ben"]);
  });

  it("doesn't ask when the agent started where nobody set up", () => {
    let asked = 0;
    useHost({
      ...HOST,
      agentStarted: () => {
        asked += 1;
        return undefined;
      },
    });
    noteNewSession(dataDir, ADAS, envOf("100"));
    expect([asked, existsSync(join(dataDir, SINCE_FILE))]).toEqual([0, false]);
  });

  it("joins as a new session, never a resumed one, where no start is known", async () => {
    await as("ben", () => setup(BENS, "200"));
    started = {};
    const start = (session: SessionId, source: string) =>
      answerHook(
        JSON.stringify({
          session_id: session,
          cwd: join(root, "work"),
          hook_event_name: "SessionStart",
          source,
        }),
        envOf("100"),
        { home: join(root, "home") },
      );
    for (const source of ["resume", "clear", "compact"]) {
      await start(ADAS, source);
      expect(mayUseSignIn(dataDir, ADAS, envOf("100")), source).toBe(false);
    }
    const next = "33333333-3333-4333-8333-333333333333" as SessionId;
    await start(next, "startup");
    expect(mayUseSignIn(dataDir, next, envOf("100"))).toBe(true);
  });

  it("stays out when it started in the same second as setup's", async () => {
    await as("ben", () => setup(BENS, "200"));
    started["100"] = started["200"] ?? 0;
    expect(mayUseSignIn(dataDir, BENS, envOf("200"))).toBe(true);
    expect(mayUseSignIn(dataDir, ADAS, envOf("100"))).toBe(false);
  });
});

describe("a mark that can't be read", () => {
  beforeEach(async () => {
    await as("ben", () => setup(BENS, "200"));
    setCapture(dataDir, true);
    setRecall(dataDir, true);
  });
  const spoil = () => writeFileSync(join(dataDir, SINCE_FILE), "{");

  it.each(SLOTS)("gives out no grant: %s", async (slot) => {
    spoil();
    await expect(storeOf(slot).read(Date.now())).rejects.toThrow(GrantUnreadableError);
    expect([...kept.keys()].sort()).toEqual(["capture", "recall", "tools"]);
  });

  it("has a send delete no waiting turn", async () => {
    type(BENS, "200", "Ben's turn about the orchard");
    const waiting = spooled(dataDir).length;
    expect(waiting).toBeGreaterThan(0);
    dropOthers(dataDir, () => {
      spoil();
      return signInMark(dataDir);
    });
    expect(spooled(dataDir)).toHaveLength(waiting);
  });

  it.each(["allow", "recall allow"])("has `%s` sign in for everything", async (words) => {
    spoil();
    const said = await as("ben", () => controls(words, BENS, "200"));
    expect(said).toContain("Metaphor is on:");
    expect(await holders()).toEqual({ tools: "ben", recall: "ben", capture: "ben" });
  });
});
