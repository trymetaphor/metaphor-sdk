// `allow` where setup isn't offered: one page for recall and capture, and a sign-in that only the
// chats tied to it may use. Every request goes to the fake server on localhost.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs, {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runBackground } from "../src/background.ts";
import { handle, setCapture } from "../src/capture.ts";
import { ALLOW_PAGE, LEFT_OUT_CHAT, runCommand, startNewChat } from "../src/command.ts";
import { type ControlsContext, runControls } from "../src/controls.ts";
import { CLAUDE_CODE, type PromptId, type SessionId, spooled, useHost } from "../src/core.ts";
import { RECALL_LOCK, TOOLS_LOCK } from "../src/grant-locks.ts";
import { turnKey } from "../src/keys.ts";
import { recordAsked } from "../src/ledger.ts";
import { connectAll } from "../src/one-allow.ts";
import { CONFIG_FILE, RECALL_CONFIG_FILE, readControls, SIGNED_IN_FILE } from "../src/policy.ts";
import { PROMPT_REMOTES_MS } from "../src/prompt-wait.ts";
import { recallAllowed, recallOn, recallWith } from "../src/recall.ts";
import { grantIdOf, LATE_DIR, recallContentGone, useGrantId } from "../src/recall-cache.ts";
import { runRecallCommand } from "../src/recall-command.ts";
import { awaitVerdict, claimLate, dropLate } from "../src/recall-late.ts";
import { runHook } from "../src/run.ts";
import { runSender, STATE_FILE, sendBeforeReplaced, takeLock } from "../src/sender.ts";
import { OTHER_CHATS, setUp, UNSENT_DELETED } from "../src/set-up.ts";
import {
  CHATS_DIR,
  joinChat,
  markedBy,
  markSignIn,
  mayUseSignIn,
  mayUseTools,
  NOT_KEPT_FILE,
  noteBegun,
  noteNotKept,
  SINCE_FILE,
  signInMark,
  TIE_MAX_AGE_MS,
  tieChat,
  toolsServeAll,
} from "../src/signed-in-since.ts";
import { type Backend, GrantStore, type Slot } from "../src/token-store.ts";
import { browser, type FakeServer, fakeServer } from "./fake-server.ts";
import { gitRepo } from "./fixtures.ts";
import { keptBrief } from "./recall-fixtures.ts";

const OLD = "11111111-1111-4111-8111-111111111111" as SessionId;
const NEW = "22222222-2222-4222-8222-222222222222" as SessionId;
const OTHER = "33333333-3333-4333-8333-333333333333" as SessionId;

let root: string;
let dataDir: string;
let server: FakeServer;
let kept: Map<Slot, string>;
let keychainRefuses = false;
let keychainLocks = false;

beforeEach(async () => {
  // As on Linux, where the agent's start may be known, and Windows, where it isn't: neither counts.
  useHost({ ...CLAUDE_CODE, agentStarted: () => Date.now() + 1000 });
  root = realpathSync(mkdtempSync(join(tmpdir(), "plugin-chat-tie-")));
  dataDir = join(root, "data");
  for (const name of ["data", "work", "home"]) mkdirSync(join(root, name), { mode: 0o700 });
  server = await fakeServer();
  kept = new Map();
  keychainRefuses = false;
  keychainLocks = false;
});

afterEach(async () => {
  useHost(CLAUDE_CODE);
  await server.close();
  rmSync(root, { recursive: true, force: true });
});

const backend = (slot: Slot): Backend => ({
  kind: "keychain",
  async read() {
    const record = kept.get(slot);
    return record === undefined ? { status: "missing" } : { status: "kept", record };
  },
  async write(record) {
    if (keychainRefuses) return false;
    kept.set(slot, record);
    if (keychainLocks) throw new Error("locked");
    return true;
  },
  async remove() {
    if (keychainLocks && kept.has(slot)) throw new Error("locked");
    kept.delete(slot);
  },
});
const storeOf = (slot: Slot) => new GrantStore(dataDir, { system: backend(slot), slot });
const env = () => ({
  CLAUDE_PLUGIN_DATA: dataDir,
  CLAUDE_CODE_ENTRYPOINT: "cli",
  CLAUDE_CODE_SESSION_ATTENDED: "1",
  CLAUDE_PID: "100",
});
const controls = (words: string, session?: SessionId, part: Partial<ControlsContext> = {}) =>
  runControls(words.split(" "), {
    dataDir,
    session,
    store: storeOf("capture"),
    recallStore: storeOf("recall"),
    storeOf,
    env: env(),
    origin: server.origin,
    open: browser(),
    setupOffered: false,
    ...part,
  });
const slots = (): Slot[] => [...kept.keys()].sort();
const live = () =>
  server.issued.filter(({ refreshToken }) => !server.revoked.includes(refreshToken));
const pages = () =>
  server.authorizeUrls.filter((url) => url.searchParams.get("prompt") === null).length;

/** SessionStart, as Claude Code's hook gives it. */
const start = (session: SessionId, source: string, now = Date.now() + 5) =>
  runHook(
    JSON.stringify({
      session_id: session,
      hook_event_name: "SessionStart",
      source,
      cwd: join(root, "work"),
    }),
    env(),
    { home: join(root, "home"), now, setupOffered: false },
  );

let turns = 0;
const newTurn = (): PromptId => {
  turns += 1;
  return `10000000-0000-4000-8000-${String(turns).padStart(12, "0")}` as PromptId;
};
/** Types a prompt in `session` and says what waits to be sent since. */
function type(session: SessionId, text: string): string[] {
  const turn = newTurn();
  handle(
    { kind: "prompt", session, turn, cwd: join(root, "work"), subagent: false, text },
    { env: env(), home: join(root, "home"), now: Date.now() },
  );
  return spooled(dataDir).map((each) => each.text);
}
const recalls = (session: SessionId) =>
  recallAllowed(
    { dataDir, env: env(), home: join(root, "home"), now: Date.now() },
    session,
    join(root, "work"),
  );

/** Every turn key kept for `session`'s forget. */
const keysOf = (session: SessionId): string => {
  const hash = createHash("sha256").update(session).digest("hex");
  const dir = join(dataDir, "sessions");
  return readdirSync(dir)
    .filter((name) => name.startsWith(hash) && !/\.(asked|earlier)$/.test(name))
    .map((name) => readFileSync(join(dir, name), "utf8"))
    .join("");
};

/** As where the data folder was cleaned out. */
const loseSettings = () => {
  for (const name of [CONFIG_FILE, RECALL_CONFIG_FILE]) {
    rmSync(join(dataDir, name), { force: true });
  }
};

/** Runs `run`, with `then` run once, beside the first call of `name` on a path that has `part` in it. */
async function during(
  name: "mkdirSync" | "readFileSync" | "unlinkSync",
  part: string,
  then: () => void,
  run: () => unknown,
  when: "before" | "after" = "after",
): Promise<void> {
  const real = fs[name] as (...args: unknown[]) => unknown;
  let met = false;
  Reflect.set(fs, name, (...args: unknown[]) => {
    const now = !met && String(args[0]).includes(part);
    if (now) met = true;
    if (now && when === "before") then();
    const got = real(...args);
    if (now && when === "after") then();
    return got;
  });
  syncBuiltinESMExports();
  try {
    await run();
  } finally {
    Reflect.set(fs, name, real);
    syncBuiltinESMExports();
  }
  expect(met).toBe(true);
}

/** A sign-in for one use alone, as versions before the page made it. */
const before = {
  capture: () =>
    runCommand(["allow"], {
      dataDir,
      session: OLD,
      store: storeOf("capture"),
      origin: server.origin,
      open: browser(),
    }),
  recall: () =>
    runRecallCommand(["allow"], {
      dataDir,
      store: storeOf("recall"),
      origin: server.origin,
      open: browser(),
    }),
};

describe("the page `allow` opens", () => {
  it.each(["allow", "recall allow"])(
    "%s signs in recall and capture, and no tools",
    async (words) => {
      expect(await controls(words.replace("allow", "on"), OLD)).toContain(ALLOW_PAGE);
      const said = await controls(words, OLD);
      expect(said).toContain("Metaphor is on: auto recall and auto capture (Beta).");
      expect(said).toContain(OTHER_CHATS);
      expect(said).not.toMatch(/memory tools|metaphor:setup|Restart/);
      expect([slots(), pages(), live().length]).toEqual([["capture", "recall"], 1, 2]);
      expect([readControls(dataDir).on, recallOn(dataDir)]).toEqual([true, true]);
      expect(markedBy(dataDir)).toBe("allow");
    },
  );

  it.each([
    { left: "recall", on: "auto capture (Beta)", keeps: ["capture"], set: [true, false] },
    { left: "capture", on: "auto recall", keeps: ["recall"], set: [false, true] },
  ])("lets the person leave $left off", async ({ left, on, keeps, set }) => {
    server.leftOff = [left];
    expect(await controls("allow", OLD)).toContain(`Metaphor is on: ${on}.`);
    expect(slots()).toEqual(keeps);
    expect([readControls(dataDir).on, recallOn(dataDir)]).toEqual(set);
  });

  it("replaces a sign-in each use had of its own", async () => {
    await before.recall();
    await before.capture();
    const old = live();
    expect(old).toHaveLength(2);
    expect(markedBy(dataDir)).toBe("none");
    await controls("allow", OLD);
    expect(server.revoked).toEqual(expect.arrayContaining(old.map((each) => each.refreshToken)));
    expect(live()).toHaveLength(2);
  });

  it.each<[string, () => void, Partial<ControlsContext>]>([
    [
      "is refused",
      () => {
        server.sayNo = true;
      },
      {},
    ],
    [
      "gives nothing",
      () => {
        server.leftOff = ["recall", "capture"];
      },
      {},
    ],
    [
      "never opens",
      () => {},
      {
        open: async () => {
          throw new Error("no browser");
        },
      },
    ],
  ])("changes nothing when it %s", async (_, ready, part) => {
    await before.capture();
    const was = { live: live(), slots: slots() };
    expect(type(OLD, "Where is the orchard ladder?")).toHaveLength(1);
    ready();
    const said = await controls("recall allow", OLD, part);
    expect(said).toContain("nothing has changed");
    expect({ live: live(), slots: slots() }).toEqual(was);
    expect([readControls(dataDir).on, recallOn(dataDir)]).toEqual([true, false]);
    expect(markedBy(dataDir)).toBe("none");
    expect(type(OLD, "Where is the harbour map?")).toHaveLength(2);
  });

  it("leaves a memory tools sign-in kept here alone", async () => {
    await connectAll(dataDir, { origin: server.origin, open: browser(), storeOf });
    const tools = kept.get("tools");
    expect(tools).toBeDefined();
    // Its mark went with the folder's files, so nothing says setup ran.
    rmSync(join(dataDir, SINCE_FILE));
    await controls("allow", OLD);
    expect(kept.get("tools")).toBe(tools);
    expect(live()).toHaveLength(3);
  });

  it("is the page for two where the mark can't be read and no tools were signed in", async () => {
    await controls("allow", OLD);
    writeFileSync(join(dataDir, SINCE_FILE), "{");
    expect(await controls("allow", OLD)).toContain(
      "Metaphor is on: auto recall and auto capture (Beta).",
    );
    expect([slots(), markedBy(dataDir)]).toEqual([["capture", "recall"], "allow"]);
    expect(live()).toHaveLength(2);
  });

  it("stays setup's page where setup signed in", async () => {
    await connectAll(dataDir, { origin: server.origin, open: browser(), storeOf });
    await controls("off", OLD);
    expect(await controls("allow", OLD)).toContain("memory tools");
    expect(markedBy(dataDir)).toBe("setup");
    expect(slots()).toEqual(["capture", "recall", "tools"]);
  });
});

describe("a chat, once `allow` has signed someone in", () => {
  it("goes on where `allow` was run in it, from the next prompt", async () => {
    await start(OLD, "startup");
    const said = await controls("allow", OLD);
    expect(said).toContain(OTHER_CHATS);
    expect(said).not.toContain(startNewChat());
    expect(type(OLD, "Where is the orchard ladder?")).toEqual(["Where is the orchard ladder?"]);
    expect(recalls(OLD)).toBe(true);
    expect(await controls("status", OLD)).not.toContain(LEFT_OUT_CHAT);
  });

  it("is told to in the agent's own words", () => {
    expect(startNewChat()).toBe("Type /clear or start a new chat to use it.");
    useHost({ ...CLAUDE_CODE, newChat: "Start a new chat" });
    expect(startNewChat()).toBe("Start a new chat to use it.");
  });

  it("is told to start again where `allow` can't tell which chat it is", async () => {
    expect(await controls("allow")).toContain(startNewChat());
    expect(type(OLD, "Where is the orchard ladder?")).toEqual([]);
  });

  // The last is a person alone who sets up and goes on with `claude --continue`.
  it.each(["startup", "clear", "fork", "resume"])(
    "with no tie takes the sign-in kept as it starts: %s",
    async (source) => {
      await controls("allow", OLD);
      expect(recalls(NEW)).toBe(false);
      await start(NEW, source);
      expect(type(NEW, "Where is the orchard ladder?")).toEqual(["Where is the orchard ladder?"]);
      expect(recalls(NEW)).toBe(true);
    },
  );

  it.each(["compact", "something new"])("isn't begun by a %s", async (source) => {
    await controls("allow", OLD);
    await start(NEW, source);
    expect(type(NEW, "Where is the orchard ladder?")).toEqual([]);
    expect(recalls(NEW)).toBe(false);
  });

  it("that was open elsewhere stays quiet, and is told why", async () => {
    await controls("allow", OLD);
    expect(type(NEW, "Where is the orchard ladder?")).toEqual([]);
    for (const words of ["status", "recall status", "on", "recall on"]) {
      expect(await controls(words, NEW)).toContain(LEFT_OUT_CHAT);
    }
    expect(pages()).toBe(1);
  });

  it.each([
    { words: "allow", too: "Auto recall is on in this chat too." },
    { words: "recall allow", too: "Auto capture (Beta) is on in this chat too." },
  ])("with no tie goes on with no page once `$words` is run in it", async ({ words, too }) => {
    await controls("allow", OLD);
    const said = await controls(words, NEW);
    expect(said).toContain("the account this computer is signed in to");
    expect(said).toContain(too);
    expect(said).not.toContain(LEFT_OUT_CHAT);
    // The chat that signed in goes on too.
    for (const chat of [NEW, OLD]) {
      expect(type(chat, "Where is the orchard ladder?")).not.toEqual([]);
      expect(recalls(chat)).toBe(true);
    }
    expect(spooled(dataDir)).toHaveLength(2);
    expect(pages()).toBe(1);
    expect(await controls(words, NEW)).not.toContain(too);
  });

  it.each([
    { words: "allow", left: "recall" },
    { words: "recall allow", left: "capture" },
  ])("that joins by `$words` isn't told of $left, which is off", async ({ words, left }) => {
    server.leftOff = [left];
    await controls("allow", OLD);
    expect(await controls(words, NEW)).not.toContain("in this chat too");
  });

  it("is let in by `recall allow` with no page, where only recall is on", async () => {
    server.leftOff = ["capture"];
    await controls("allow", OLD);
    await controls("recall allow", NEW);
    expect([recalls(NEW), recalls(OLD), pages()]).toEqual([true, true, 1]);
  });

  it("started with METAPHOR_CAPTURE=off isn't told that capture is on", async () => {
    await controls("allow", OLD);
    const off = { env: { ...env(), METAPHOR_CAPTURE: "off" } };
    expect(await controls("recall allow", NEW, off)).not.toContain("Auto capture (Beta) is on");
  });

  it("tied to another sign-in isn't moved by `allow` while one is kept", async () => {
    await controls("allow", OLD);
    await start(NEW, "startup");
    await controls("off", NEW);
    await controls("allow", OTHER);
    for (const words of ["allow", "recall allow"]) {
      expect(await controls(words, NEW)).toContain(LEFT_OUT_CHAT);
    }
    expect([recalls(NEW), pages()]).toEqual([false, 2]);
  });

  it("joins only the sign-in it asked for", () => {
    markSignIn(dataDir, 1000, "client", {}, "allow");
    const under = signInMark(dataDir);
    if (under === undefined) throw new Error("no mark");
    markSignIn(dataDir, 2000, "client", {}, "allow");
    expect(joinChat(dataDir, NEW, under)).toBe(false);
    expect(mayUseSignIn(dataDir, NEW, env())).toBe(false);
  });

  // It may be another person's, and the agent doesn't say which chat a fork came from.
  describe.each(["resume", "fork"])("with no tie, after a %s", (source) => {
    it("stays quiet once a second sign-in was made, until `allow`", async () => {
      await controls("allow", OLD);
      await controls("off", OLD);
      await controls("allow", OLD);
      await start(NEW, source);
      expect(type(NEW, "Where is the orchard ladder?")).toEqual([]);
      expect(recalls(NEW)).toBe(false);
      expect(await controls("status", NEW)).toContain(LEFT_OUT_CHAT);
      await controls("allow", NEW);
      expect([recalls(NEW), recalls(OLD), pages()]).toEqual([true, true, 2]);
    });

    it("stays quiet where the last sign-in was one use's own", async () => {
      await before.capture();
      await controls("allow", OLD);
      await start(NEW, source);
      expect(recalls(NEW)).toBe(false);
    });

    it("stays quiet where only the keychain tells of the last sign-in", async () => {
      await before.capture();
      loseSettings();
      await controls("allow", OLD);
      await start(NEW, source);
      expect(recalls(NEW)).toBe(false);
    });

    // An earlier version's sign-in leaves no mark, so its settings tell of it once it has ended.
    it.each<[string, () => Promise<unknown>]>([
      [
        "ended by `off`",
        async () => {
          await before.capture();
          await controls("off", OLD);
        },
      ],
      [
        "for recall, which this page leaves off",
        async () => {
          await before.recall();
          server.leftOff = ["recall"];
        },
      ],
      [
        "for capture, which this page leaves off",
        async () => {
          await before.capture();
          server.leftOff = ["capture"];
        },
      ],
      [
        "ended by the server",
        async () => {
          await before.capture();
          type(OLD, "Where is the harbour map?");
          server.captureScript.push(() => new Response(null, { status: 401 }));
          server.refuseRefresh = true;
        },
      ],
      [
        "past its days",
        async () => {
          await before.capture();
          const raw = JSON.parse(kept.get("capture") ?? "{}") as object;
          kept.set("capture", JSON.stringify({ ...raw, grantedAt: Date.now() - 200 * 86_400_000 }));
        },
      ],
    ])("stays quiet after an earlier version's sign-in %s", async (_, end) => {
      await end();
      await controls("allow", OTHER);
      await start(NEW, source);
      expect(type(NEW, "Where is the orchard ladder?")).toEqual([]);
      expect(recalls(NEW)).toBe(false);
    });

    it("uses the first sign-in that was kept, after one the keychain refused", async () => {
      keychainRefuses = true;
      expect(await controls("allow", OTHER)).toContain("nothing has changed");
      keychainRefuses = false;
      await controls("allow", NEW);
      // The chat it failed in goes on too.
      await start(OTHER, source);
      expect([recalls(NEW), recalls(OTHER)]).toEqual([true, true]);
    });

    it("stays quiet after one that failed and may still be kept", async () => {
      keychainLocks = true;
      await controls("allow", OTHER);
      expect(slots()).not.toEqual([]);
      expect(existsSync(join(dataDir, SINCE_FILE))).toBe(true);
      // The keychain works again, and what it kept is gone: only the mark tells of it.
      keychainLocks = false;
      kept.clear();
      loseSettings();
      expect(await controls("allow", OTHER)).toContain("Metaphor is on");
      await start(NEW, source);
      expect(recalls(NEW)).toBe(false);
    });

    it("stays quiet after a second sign-in the keychain refused", async () => {
      await controls("allow", OTHER);
      await controls("off", OTHER);
      await controls("recall off", OTHER);
      keychainRefuses = true;
      await controls("allow", OTHER);
      keychainRefuses = false;
      expect(existsSync(join(dataDir, SINCE_FILE))).toBe(true);
      await controls("allow", OTHER);
      await start(NEW, source);
      expect(recalls(NEW)).toBe(false);
    });

    it.each<[string, () => void]>([
      ["mark", () => rmSync(join(dataDir, SINCE_FILE))],
      ["ties", () => rmSync(join(dataDir, CHATS_DIR), { recursive: true })],
    ])("stays quiet where the last sign-in's %s went", async (_, lose) => {
      await controls("allow", OLD);
      await controls("off", OLD);
      await controls("recall off", OLD);
      expect(slots()).toEqual([]);
      lose();
      loseSettings();
      await controls("allow", OTHER);
      await start(NEW, source);
      expect(recalls(NEW)).toBe(false);
    });
  });

  it.each(["startup", "clear"])("begun after a second sign-in uses it: %s", async (source) => {
    await controls("allow", OLD);
    await controls("off", OLD);
    await controls("allow", OLD);
    await start(NEW, source);
    expect(recalls(NEW)).toBe(true);
  });

  it("stays quiet a year on, once its note is gone", async () => {
    await controls("allow", OLD);
    await controls("off", OLD);
    const dir = join(dataDir, CHATS_DIR);
    const old = new Date(Date.now() - TIE_MAX_AGE_MS - 60_000);
    for (const name of readdirSync(dir)) utimesSync(join(dir, name), old, old);
    await controls("allow", OTHER);
    expect(readdirSync(dir)).toHaveLength(1);
    await start(OLD, "resume");
    expect(recalls(OLD)).toBe(false);
  });

  it("can be signed in from beside a folder no version made", async () => {
    await controls("allow", OLD);
    const folder = join(dataDir, CHATS_DIR, "folder");
    mkdirSync(folder);
    const old = new Date(Date.now() - TIE_MAX_AGE_MS - 60_000);
    utimesSync(folder, old, old);
    await controls("off", OLD);
    expect(await controls("allow", OLD)).toContain("Metaphor is on");
  });

  it.each(["recall", "capture"])("is told why with %s off", async (left) => {
    server.leftOff = [left];
    await controls("allow", OLD);
    expect(await controls("status", NEW)).toContain(LEFT_OUT_CHAT);
    expect(await controls("status", OLD)).not.toContain(LEFT_OUT_CHAT);
  });

  it("is told why once the same person signs in again elsewhere, also after a resume", async () => {
    await controls("allow", OLD);
    await start(NEW, "startup");
    await controls("off", NEW);
    await controls("allow", NEW);
    await start(OLD, "resume");
    for (const words of ["status", "recall status"]) {
      expect(await controls(words, OLD)).toContain(LEFT_OUT_CHAT);
    }
  });

  // The agent resumes by itself too, as after an update, and its hook doesn't say so.
  it.each(["resume", "startup", "clear", "fork", "compact"])(
    "tied to one sign-in is never moved to the next by a %s",
    async (source) => {
      await controls("allow", OLD);
      await start(NEW, "startup");
      expect(type(NEW, "Where is the orchard ladder?")).toHaveLength(1);
      await controls("off", NEW);
      await controls("allow", OTHER);
      await start(NEW, source);
      await start(OLD, source);
      for (const chat of [NEW, OLD]) {
        expect(type(chat, "Where is the harbour map?")).toEqual([]);
        expect(recalls(chat)).toBe(false);
      }
    },
  );

  it("moves when the person signs in from it", async () => {
    await controls("allow", OLD);
    await start(NEW, "startup");
    await controls("off", OLD);
    await controls("allow", NEW);
    expect([recalls(NEW), recalls(OLD)]).toEqual([true, false]);
  });

  it("whose hook was already running as they signed in is from before", async () => {
    await controls("allow", OLD);
    const mark = JSON.parse(readFileSync(join(dataDir, SINCE_FILE), "utf8")) as object;
    const at: unknown = Reflect.get(mark, "at");
    if (typeof at !== "number") throw new Error("no time in the mark");
    await start(NEW, "startup", at);
    expect(recalls(NEW)).toBe(false);
    await start(OTHER, "startup", at + 1);
    expect(recalls(OTHER)).toBe(true);
  });

  // Claude Code runs the hook too for a plugin it loads into an open session.
  it.each([
    { when: "before they signed in", started: 1000, tied: false },
    { when: "after they signed in", started: 1001, tied: true },
    { when: "at a time no one can say", started: undefined, tied: true },
  ])("that starts up in an agent begun $when is tied: $tied", ({ started, tied }) => {
    useHost({ ...CLAUDE_CODE, agentStarted: () => started });
    markSignIn(dataDir, 1000, "client", {}, "allow");
    noteBegun(dataDir, { session: NEW, source: "startup" }, env(), 2000, true);
    expect(mayUseSignIn(dataDir, NEW, env())).toBe(tied);
    // A chat begun there by the person is new whenever the agent started.
    noteBegun(dataDir, { session: OTHER, source: "clear" }, env(), 2000, true);
    expect(mayUseSignIn(dataDir, OTHER, env())).toBe(true);
  });

  it("is noted by the background hook too, which may run first", async () => {
    markSignIn(dataDir, 1000, "client", {}, "allow");
    // As while the page's sign-in is being kept: its mark is written before its grants.
    const lock = takeLock(dataDir, 1000, TOOLS_LOCK);
    lock?.touch(Date.now());
    const said = { hook_event_name: "SessionStart", session_id: NEW, cwd: join(root, "work") };
    await runBackground(JSON.stringify({ ...said, source: "clear" }), env(), {
      clock: () => 2000,
      fetch: async () => {
        throw new Error("nothing to fetch here");
      },
    });
    expect(mayUseSignIn(dataDir, NEW, env())).toBe(true);
  });

  it("saves by the time it was made, where the agent says it", () => {
    const at = Date.now();
    setCapture(dataDir, true);
    writeFileSync(join(dataDir, SIGNED_IN_FILE), "client");
    markSignIn(dataDir, at, "client", {}, "allow");
    const say = (turn: string, sessionStarted: number) =>
      handle(
        {
          kind: "prompt",
          session: NEW,
          turn: turn as PromptId,
          cwd: join(root, "work"),
          subagent: false,
          text: "Where is the orchard ladder?",
        },
        { env: env(), home: join(root, "home"), now: at + 10, sessionStarted },
      );
    say("10000000-0000-4000-8000-0000000000a1", at - 1);
    expect(spooled(dataDir)).toHaveLength(0);
    say("10000000-0000-4000-8000-0000000000a2", at + 1);
    expect(spooled(dataDir)).toHaveLength(1);
  });

  it("counts by the time it was made, where the agent says it", () => {
    markSignIn(dataDir, 1000, "client", {}, "allow");
    expect([999, 1000, 1001].map((at) => mayUseSignIn(dataDir, NEW, env(), at))).toEqual([
      false,
      false,
      true,
    ]);
  });

  it("is noted beside any number of others, and by no ID", () => {
    markSignIn(dataDir, 1000, "client", {}, "allow");
    const chats = Array.from({ length: 300 }, (_, at) => `chat-${at}` as SessionId);
    for (const chat of chats) tieChat(dataDir, chat, 1001);
    expect(chats.every((chat) => mayUseSignIn(dataDir, chat, env()))).toBe(true);
    const names = readdirSync(join(dataDir, CHATS_DIR));
    expect(names).toHaveLength(300);
    expect(names.every((name) => /^[0-9a-f]{64}$/.test(name))).toBe(true);
  });

  it("whose note can't be read is quiet, and stays so", () => {
    markSignIn(dataDir, 1000, "client", { session: OLD }, "allow");
    const [name] = readdirSync(join(dataDir, CHATS_DIR));
    if (name === undefined) throw new Error("no note");
    const path = join(dataDir, CHATS_DIR, name);
    rmSync(path);
    mkdirSync(path);
    tieChat(dataDir, OLD, 1001);
    expect(mayUseSignIn(dataDir, OLD, env())).toBe(false);
  });

  it("is forgotten a year after its note", () => {
    const now = Date.now();
    markSignIn(dataDir, now, "client", { session: OLD }, "allow");
    const dir = join(dataDir, CHATS_DIR);
    const [name] = readdirSync(dir);
    if (name === undefined) throw new Error("no note");
    for (const [age, left] of [
      [TIE_MAX_AGE_MS - 60_000, 1],
      [TIE_MAX_AGE_MS + 60_000, 0],
    ] as const) {
      utimesSync(join(dir, name), new Date(now - age), new Date(now - age));
      markSignIn(dataDir, now, "client", {}, "allow");
      expect(readdirSync(dir)).toHaveLength(left);
    }
  });
});

describe("a chat begun while nobody is signed in", () => {
  it("is let in by `allow` once someone has signed in elsewhere", async () => {
    await controls("allow", OLD);
    await controls("off", OLD);
    await controls("recall off", OLD);
    await start(NEW, "startup");
    await start(OTHER, "startup");
    expect(readdirSync(join(dataDir, CHATS_DIR))).toHaveLength(1);
    await controls("allow", NEW);
    expect(type(OTHER, "Where is the orchard ladder?")).toEqual([]);
    await controls("allow", OTHER);
    expect(type(OTHER, "Where is the harbour map?")).toEqual(["Where is the harbour map?"]);
  });

  it("is free of a first sign-in that wasn't kept, though its hook tied it late", async () => {
    markSignIn(dataDir, 1000, "client", { session: OLD }, "allow");
    const id = signInMark(dataDir) ?? "";
    // The hook has read the mark; the sign-in turns out not to be kept before it ties the chat.
    await during(
      "mkdirSync",
      CHATS_DIR,
      () => noteNotKept(dataDir, id),
      () => tieChat(dataDir, NEW, 2000),
    );
    markSignIn(dataDir, 3000, "another", {}, "allow");
    for (const chat of [OLD, NEW]) {
      expect(mayUseSignIn(dataDir, chat, env())).toBe(false);
      tieChat(dataDir, chat, 4000, true);
      expect(mayUseSignIn(dataDir, chat, env())).toBe(true);
    }
  });

  it("isn't tied to the last sign-in while the next is on its page", async () => {
    await controls("allow", OLD);
    await controls("off", OLD);
    await controls("recall off", OLD);
    const lock = takeLock(dataDir, Date.now() + 5, TOOLS_LOCK);
    await start(NEW, "startup", Date.now() + 10);
    lock?.release();
    expect(await controls("allow", OTHER)).toContain("Metaphor is on");
    await controls("allow", NEW);
    expect(recalls(NEW)).toBe(true);
  });

  it("isn't tied to a sign-in whose process died before it was kept", async () => {
    const gone = spawnSync(process.execPath, ["-e", ""]).pid;
    const at = Date.now();
    writeFileSync(join(dataDir, TOOLS_LOCK), JSON.stringify({ id: "id", pid: gone, at }));
    markSignIn(dataDir, at, "client", { session: OTHER }, "allow");
    await start(NEW, "startup", at + 5);
    rmSync(join(dataDir, TOOLS_LOCK));
    await controls("allow", OLD);
    await controls("allow", NEW);
    expect(recalls(NEW)).toBe(true);
  });
});

describe("the note of a first sign-in that wasn't kept", () => {
  const note = () => join(dataDir, NOT_KEPT_FILE);

  it("is never of someone else's sign-in", () => {
    markSignIn(dataDir, 1000, "client", {}, "allow");
    noteNotKept(dataDir, "00000000-0000-4000-8000-000000000000");
    expect(existsSync(note())).toBe(false);
    noteNotKept(dataDir, signInMark(dataDir) ?? "");
    expect(existsSync(note())).toBe(true);
  });

  it("is never of a second sign-in", () => {
    markSignIn(dataDir, 1000, "client", {}, "allow");
    markSignIn(dataDir, 2000, "another", {}, "allow");
    noteNotKept(dataDir, signInMark(dataDir) ?? "");
    expect(existsSync(note())).toBe(false);
  });

  it("changes nothing the person is told where it can't be written", async () => {
    mkdirSync(note());
    keychainRefuses = true;
    expect(await controls("allow", OLD)).toBe(
      "Your keychain didn't keep the sign-in, so nothing has changed.",
    );
  });
});

describe("a process that slept as someone else signed in", () => {
  it("leaves their mark and ties, after a first sign-in of its own that wasn't kept", async () => {
    markSignIn(dataDir, 1000, "client", { session: OLD }, "allow");
    const id = signInMark(dataDir) ?? "";
    let theirs: string | undefined;
    const signIn = () => {
      markSignIn(dataDir, 2000, "another", { session: OLD }, "allow");
      theirs = signInMark(dataDir);
    };
    await during("readFileSync", SINCE_FILE, signIn, () => noteNotKept(dataDir, id));
    expect(theirs).toBeDefined();
    expect(signInMark(dataDir)).toBe(theirs);
    expect(mayUseSignIn(dataDir, OLD, env())).toBe(true);
    expect(mayUseSignIn(dataDir, NEW, env())).toBe(false);
  });

  it("doesn't hand its question to a late recall", async () => {
    await controls("allow", OLD);
    const prompt = {
      session_id: OLD,
      hook_event_name: "UserPromptSubmit",
      cwd: join(root, "work"),
    };
    // As if it slept with its prompt taken and nothing of its recall done.
    const ask = async (question: string, signIn: () => void) => {
      const turn = newTurn();
      claimLate(dataDir, OLD);
      await during(
        "unlinkSync",
        `/${LATE_DIR}/`,
        signIn,
        () =>
          runHook(JSON.stringify({ ...prompt, prompt_id: turn, prompt: question }), env(), {
            home: join(root, "home"),
            deadlineMs: 0,
            recallStore: storeOf("recall"),
            origin: server.origin,
          }),
        "before",
      );
      return await awaitVerdict(dataDir, OLD, turn, { waitMs: 0 });
    };
    expect((await ask("Where is the orchard ladder?", () => {}))?.token).toBeDefined();
    const signIn = () => {
      markSignIn(dataDir, Date.now(), "another", { session: OLD }, "allow");
      dropLate(dataDir);
    };
    expect((await ask("Where is the harbour map?", signIn))?.token).toBeUndefined();
    expect((await ask("Where is the lantern oil?", () => {}))?.token).toBeDefined();
    // Also one that leaves no new mark, as an earlier version's `recall allow`.
    const mark = signInMark(dataDir);
    const another = grantIdOf({ origin: server.origin, clientId: "third", grantedAt: 1 });
    const recallAlone = () => expect(useGrantId(dataDir, another)).toBe(true);
    expect((await ask("Where is the winter hay?", recallAlone))?.token).toBeUndefined();
    expect(signInMark(dataDir)).toBe(mark);
  });

  it("doesn't hand it over either where they signed in while git was asked", async () => {
    await controls("allow", OLD);
    gitRepo(join(root, "work"), "git@git.example.com:Acme/App.git");
    writeFileSync(
      join(dataDir, CONFIG_FILE),
      JSON.stringify({ on: true, deny: ["git.example.com/other"], allow: [] }),
    );
    const ask = async (text: string, signIn: () => void) => {
      const turn = newTurn();
      // The hook sets git's time just before it runs git. That time never ends here, so a busy
      // machine can't use it up.
      const never = new AbortController().signal;
      const waits = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
        if (ms === PROMPT_REMOTES_MS) signIn();
        return never;
      });
      try {
        await runHook(
          JSON.stringify({
            session_id: OLD,
            hook_event_name: "UserPromptSubmit",
            prompt_id: turn,
            prompt: text,
            cwd: join(root, "work"),
          }),
          env(),
          {
            home: join(root, "home"),
            startedAt: 0,
            clock: () => 0,
            recallStore: storeOf("recall"),
            origin: server.origin,
          },
        );
        expect(waits).toHaveBeenCalledWith(PROMPT_REMOTES_MS);
      } finally {
        waits.mockRestore();
      }
      return await awaitVerdict(dataDir, OLD, turn, { waitMs: 0 });
    };
    expect((await ask("Where is the orchard ladder?", () => {}))?.token).toBeDefined();
    const signIn = () => markSignIn(dataDir, Date.now(), "another", { session: OLD }, "allow");
    expect((await ask("Where is the harbour map?", signIn))?.token).toBeUndefined();
  });
});

describe("a prompt whose hook slept as someone else signed in from its chat", () => {
  it("isn't handed to a late recall, where they signed in as it was asked", async () => {
    await controls("allow", OLD);
    const turn = "10000000-0000-4000-8000-0000000000b2" as PromptId;
    let asked = 0;
    await runHook(
      JSON.stringify({
        session_id: OLD,
        hook_event_name: "UserPromptSubmit",
        prompt_id: turn,
        prompt: "Where is the orchard ladder?",
        cwd: join(root, "work"),
      }),
      env(),
      {
        home: join(root, "home"),
        startedAt: performance.now(),
        deadlineMs: 500,
        recallStore: storeOf("recall"),
        origin: server.origin,
        // They sign in, and the answer comes past the hook's time.
        fetch: async (_, init) => {
          asked += 1;
          markSignIn(dataDir, Date.now(), "another", { session: OLD }, "allow");
          dropLate(dataDir);
          return await new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new Error("late")));
          });
        },
      },
    );
    expect(asked).toBe(1);
    expect(await awaitVerdict(dataDir, OLD, turn, { waitMs: 0 })).toMatchObject({
      token: undefined,
    });
  });

  it("isn't asked as them", async () => {
    await controls("allow", OLD);
    const asked: string[] = [];
    let since = false;
    const ask = (text: string) =>
      recallWith(
        { session: OLD, cwd: join(root, "work"), text },
        {
          dataDir,
          env: env(),
          home: join(root, "home"),
          now: Date.now(),
          origin: server.origin,
          store: storeOf("recall"),
          signedInSince: () => since,
          fetch: async (input) => {
            asked.push(String(input));
            return new Response(null, { status: 500 });
          },
        },
      );
    await ask("Where is the orchard ladder?");
    expect(asked).toHaveLength(1);
    since = true;
    expect((await ask("Where is the harbour map?")).outcome).toBe("off");
    expect(asked).toHaveLength(1);
  });
});

describe("notes of chats that are damaged", () => {
  const ties = () => join(dataDir, CHATS_DIR);
  const noteOf = (session: SessionId) =>
    join(ties(), createHash("sha256").update(session).digest("hex"));

  it("are made again by the next sign-in where a file stands in their place", async () => {
    await controls("allow", OLD);
    await start(OTHER, "startup");
    rmSync(ties(), { recursive: true });
    writeFileSync(ties(), "not a folder");
    expect(type(OLD, "Where is the orchard ladder?")).toEqual([]);
    await controls("off", OLD);
    expect(await controls("allow", NEW)).toContain("Metaphor is on");
    expect(type(NEW, "Where is the harbour map?")).toHaveLength(1);
    // Its own note went with the folder, so nobody can tell whose it is.
    await start(OTHER, "resume");
    expect(mayUseSignIn(dataDir, OTHER, env())).toBe(false);
  });

  it("are made again also where they alone tell of an earlier sign-in", () => {
    writeFileSync(ties(), "not a folder");
    markSignIn(dataDir, 1000, "client", {}, "allow");
    tieChat(dataDir, OTHER, 2000, true);
    expect(mayUseSignIn(dataDir, OTHER, env())).toBe(false);
  });

  it("tell of an earlier sign-in where one can't be read, beside one that wasn't kept", () => {
    markSignIn(dataDir, 1000, "client", {}, "allow");
    noteNotKept(dataDir, signInMark(dataDir) ?? "");
    rmSync(join(dataDir, SINCE_FILE));
    mkdirSync(noteOf(OLD), { recursive: true });
    markSignIn(dataDir, 2000, "another", {}, "allow");
    tieChat(dataDir, OTHER, 3000, true);
    expect(mayUseSignIn(dataDir, OTHER, env())).toBe(false);
  });

  it("are put right for the chat `allow` runs in, and for no other", async () => {
    await controls("allow", OLD);
    for (const chat of [NEW, OTHER]) {
      rmSync(noteOf(chat), { recursive: true, force: true });
      mkdirSync(join(noteOf(chat), "inside"), { recursive: true });
    }
    await controls("off", OLD);
    expect(await controls("allow", NEW)).toContain("Metaphor is on");
    expect(type(NEW, "Where is the harbour map?")).toHaveLength(1);
    await start(OTHER, "clear");
    await controls("allow", OTHER);
    expect(mayUseSignIn(dataDir, OTHER, env())).toBe(false);
  });

  it("that can't be written stop the sign-in before any turn's key is deleted", async () => {
    await controls("allow", OLD);
    type(OLD, "Where is the orchard ladder?");
    const [turn] = spooled(dataDir);
    const was = { mark: signInMark(dataDir), grants: slots() };
    chmodSync(ties(), 0o500);
    let said: string;
    try {
      said = await controls("recall off", OLD).then(() => controls("recall allow", NEW));
    } finally {
      chmodSync(ties(), 0o700);
    }
    expect(said).toContain("Metaphor couldn't write to its folder on this computer");
    expect(signInMark(dataDir)).toBe(was.mark);
    expect(slots()).toContain("capture");
    expect(keysOf(OLD)).toContain(turn?.key);
  });
});

describe("turns still waiting as another sign-in is made", () => {
  const asked = "Where is the orchard ladder?";
  /** Signed in as before the page, with one turn waiting. */
  const waiting = async () => {
    await before.capture();
    expect(type(OLD, asked)).toHaveLength(1);
    return live()[0];
  };
  const texts = () => [...server.kept.values()].map((each) => each.text);

  it.each(["allow", "recall allow"])("go under their own sign-in first: %s", async (words) => {
    const own = await waiting();
    const sent: unknown[] = [];
    server.captureScript.push((request) => {
      sent.push([request.headers.authorization, server.revoked.length]);
      return undefined;
    });
    // An earlier try failed and said to wait.
    writeFileSync(
      join(dataDir, STATE_FILE),
      JSON.stringify({ failures: 3, notBefore: Date.now() + 600_000 }),
    );
    const said =
      words === "allow" ? await controls("allow", OLD) : await controls("recall allow", OLD);
    expect(said).toContain("Metaphor is on: auto recall and auto capture (Beta).");
    expect(said).not.toContain(UNSENT_DELETED);
    expect(texts()).toEqual([asked]);
    // With that sign-in's token, before it ended.
    expect(sent).toEqual([[`Bearer ${own?.accessToken}`, 0]]);
    expect(server.revoked).toContain(own?.refreshToken);
    expect(spooled(dataDir)).toEqual([]);
  });

  it("are waited for while another run sends them", async () => {
    await waiting();
    const lock = takeLock(dataDir, Date.now());
    if (lock === undefined) throw new Error("no lock");
    setTimeout(() => lock.release(), 400);
    expect(await controls("recall allow", OLD)).not.toContain(UNSENT_DELETED);
    expect(texts()).toEqual([asked]);
  });

  it("are deleted, and that is said, where the server had turned capture off", async () => {
    await waiting();
    server.captureScript.push(() =>
      Response.json({ error: { code: "capture-off" } }, { status: 403 }),
    );
    const said = await controls("recall allow", OLD);
    expect(said).toContain("Metaphor is on: auto recall and auto capture (Beta).");
    expect(said).toContain(UNSENT_DELETED);
  });

  it("hold up the sign-in for seconds at most", async () => {
    await waiting();
    server.captureScript.push(
      () => new Response(null, { status: 503, headers: { "retry-after": "30" } }),
    );
    const slept: number[] = [];
    const lost = await sendBeforeReplaced({
      dataDir,
      store: storeOf("capture"),
      origin: server.origin,
      sleep: async (ms) => {
        slept.push(ms);
      },
    });
    expect([lost, slept, spooled(dataDir).length]).toEqual([false, [], 1]);
  });

  it("wait on where the page is refused", async () => {
    await waiting();
    server.sayNo = true;
    await controls("recall allow", OLD);
    expect([spooled(dataDir).length, texts()]).toEqual([1, []]);
  });

  it("are deleted, and that is said, where capture is left off", async () => {
    await waiting();
    server.leftOff = ["capture"];
    const said = await controls("recall allow", OLD);
    expect(said).toContain(UNSENT_DELETED);
    expect([spooled(dataDir).length, texts()]).toEqual([0, []]);
  });

  it("are deleted, and that is said, where a pause holds them", async () => {
    await waiting();
    const path = join(dataDir, CONFIG_FILE);
    const config = JSON.parse(readFileSync(path, "utf8")) as object;
    writeFileSync(path, JSON.stringify({ ...config, paused_until: Date.now() + 3_600_000 }));
    const said = await controls("recall allow", OLD);
    expect(said).toContain(UNSENT_DELETED);
    expect([spooled(dataDir).length, texts()]).toEqual([0, []]);
  });
});

describe("a turn still running as someone else signs in", () => {
  const ASKED = "My salary is 90 lakh, help me plan.";
  const ANSWER = "With your salary of 90 lakh, here is a one-page plan.";
  const QUEUED = "Keep it to one page please.";
  const say = (kind: "prompt" | "reply", turn: string, text: string, session = OLD) =>
    handle(
      { kind, session, turn: turn as PromptId, cwd: join(root, "work"), subagent: false, text },
      { env: env(), home: join(root, "home"), now: Date.now() },
    );
  const T = "10000000-0000-4000-8000-0000000000b1";
  const T2 = "10000000-0000-4000-8000-0000000000b2";
  const queuedThen = (turn: string): string[] => {
    say("prompt", turn, QUEUED);
    say("reply", turn, ANSWER);
    return spooled(dataDir).map((each) => each.text);
  };

  it("keeps no reply to a prompt typed while the chat was left out", async () => {
    await controls("allow", OTHER);
    say("prompt", T, ASKED);
    await controls("off", OLD);
    await controls("allow", OLD);
    expect(queuedThen(T)).toEqual([QUEUED]);
  });

  it("keeps none to the older of two prompts typed while it was left out", async () => {
    await controls("allow", OTHER);
    say("prompt", T, ASKED);
    say("prompt", T2, "What is the harbour's depth?");
    await controls("off", OLD);
    await controls("allow", OLD);
    expect(queuedThen(T)).toEqual([QUEUED]);
  });

  it("keeps none where `allow` let the chat in", async () => {
    await controls("allow", OTHER);
    say("prompt", T, ASKED);
    await controls("allow", OLD);
    expect(queuedThen(T)).toEqual([QUEUED]);
  });

  it("keeps none to a prompt typed while capture was off", async () => {
    await controls("allow", OLD);
    await controls("off", OLD);
    say("prompt", T, ASKED);
    await controls("allow", OLD);
    expect(queuedThen(T)).toEqual([QUEUED]);
  });

  it("keeps none to a prompt typed under a recall sign-in of an earlier version", async () => {
    await before.recall();
    say("prompt", T, ASKED);
    await controls("allow", OLD);
    expect(queuedThen(T)).toEqual([QUEUED]);
  });

  it("keeps none to a prompt typed during a pause", async () => {
    await controls("allow", OLD);
    const path = join(dataDir, CONFIG_FILE);
    const config = JSON.parse(readFileSync(path, "utf8")) as object;
    writeFileSync(path, JSON.stringify({ ...config, paused_until: Date.now() + 60_000 }));
    say("prompt", T, ASKED);
    writeFileSync(path, JSON.stringify(config));
    await controls("off", OLD);
    await controls("allow", OLD);
    expect(queuedThen(T)).toEqual([QUEUED]);
  });

  it("keeps none to a prompt typed in a folder capture skips", async () => {
    await controls("allow", OLD);
    const skipped = join(root, "work", ".metaphor");
    mkdirSync(skipped);
    writeFileSync(join(skipped, "no-capture"), "");
    say("prompt", T, ASKED);
    rmSync(skipped, { recursive: true });
    await controls("off", OLD);
    await controls("allow", OLD);
    expect(queuedThen(T)).toEqual([QUEUED]);
  });

  it("keeps the reply beside a subagent's prompt", async () => {
    await controls("allow", OLD);
    say("prompt", T, ASKED);
    handle(
      {
        kind: "prompt",
        session: OLD,
        turn: T as PromptId,
        cwd: join(root, "work"),
        subagent: true,
        text: "Look it up.",
      },
      { env: env(), home: join(root, "home"), now: Date.now() },
    );
    say("reply", T, ANSWER);
    expect(spooled(dataDir)).toHaveLength(2);
  });

  it("keeps none to a prompt whose hook noted it just after the sign-in", async () => {
    await controls("allow", OLD);
    const last = signInMark(dataDir);
    await controls("off", OLD);
    await controls("allow", OLD);
    recordAsked(dataDir, OLD, turnKey(OLD, T as PromptId, "user"), last);
    expect(queuedThen(T)).toEqual([QUEUED]);
  });

  it("notes nothing where each message has a turn of its own", async () => {
    await controls("allow", OTHER);
    await controls("off", OTHER);
    const { promptsShareTurn: _, ...apart } = CLAUDE_CODE;
    useHost(apart);
    say("prompt", T, ASKED);
    expect(existsSync(join(dataDir, "sessions"))).toBe(false);
  });

  it("notes nothing for someone who never signed in", () => {
    say("prompt", T, ASKED);
    expect(readdirSync(dataDir)).toEqual([]);
  });

  it("keeps none to the older of two turns, in two windows on one chat", async () => {
    await controls("allow", OLD);
    say("prompt", T, ASKED);
    say("prompt", T2, "What is the harbour's depth?");
    await controls("off", OLD);
    await controls("allow", OLD);
    expect(queuedThen(T)).toEqual([QUEUED]);
  });

  it("keeps nothing typed while the page is open, with the last grant gone", async () => {
    await controls("allow", OLD);
    kept.delete("capture");
    const yes = browser();
    await controls("allow", OLD, {
      open: async (url) => {
        say("prompt", T, ASKED);
        await yes(url);
      },
    });
    say("reply", T, ANSWER);
    expect(spooled(dataDir)).toEqual([]);
    expect(server.kept.size).toBe(0);
  });

  it("forgets the keys of a quiet chat a day after its last message", async () => {
    await controls("allow", OTHER);
    say("prompt", T, ASKED);
    const dir = join(dataDir, "sessions");
    const [name = ""] = readdirSync(dir).filter((each) => each.endsWith(".earlier"));
    const path = join(dir, name);
    const before = readFileSync(path, "utf8").trim();
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
    utimesSync(path, old, old);
    say("prompt", T2, "Where is the harbour map?");
    expect(readFileSync(path, "utf8")).not.toContain(before);
  });

  it("keeps the reply to a prompt typed since", async () => {
    await controls("allow", OTHER);
    say("prompt", T, ASKED);
    await controls("allow", OLD);
    say("prompt", T2, "Where is the harbour map?");
    say("reply", T2, "In the shed.");
    expect(spooled(dataDir)).toHaveLength(2);
  });
});

describe("what recall holds as someone else signs in", () => {
  const LINE = "- The orchard gate code changed on Friday";
  const cached = async (): Promise<string> => {
    const grant = await storeOf("recall").read(Date.now());
    if (grant === undefined) throw new Error("no grant");
    const gid = grantIdOf(grant);
    expect(keptBrief(dataDir, gid, [LINE], Date.now())).toBe(true);
    return gid;
  };

  it("is gone before the new sign-in is marked, should the process die there", async () => {
    await controls("allow", OLD);
    await cached();
    const mark = signInMark(dataDir);
    const seen: boolean[] = [];
    await connectAll(dataDir, {
      origin: server.origin,
      open: browser(),
      storeOf: (slot) => {
        // Asked for at each step: whenever the mark is new, nothing of the last one is left.
        if (signInMark(dataDir) !== mark) seen.push(recallContentGone(dataDir));
        return storeOf(slot);
      },
      tools: false,
    });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[0]).toBe(true);
  });

  it("stops the sign-in where it can't be deleted, and leaves the last one", async () => {
    await controls("allow", OLD);
    await cached();
    const was = { mark: signInMark(dataDir), live: live() };
    const brief = join(dataDir, "recall-cache", "brief");
    // As a file another program holds open is on Windows.
    chmodSync(brief, 0o500);
    let said: string;
    try {
      said = await controls("off", OLD).then(() => controls("allow", NEW));
    } finally {
      if (existsSync(brief)) chmodSync(brief, 0o700);
    }
    expect(said).toContain("Some recalled lines from the last sign-in couldn't be deleted");
    expect(signInMark(dataDir)).toBe(was.mark);
  });

  it("stops it before the keys a forget needs are deleted", async () => {
    // Each use signed in on its own, as before the page: `allow` opens it over both.
    await before.capture();
    await before.recall();
    type(OLD, "Where is the orchard ladder?");
    const [turn] = spooled(dataDir);
    await cached();
    const brief = join(dataDir, "recall-cache", "brief");
    chmodSync(brief, 0o500);
    let said: string;
    try {
      said = await controls("allow", NEW);
    } finally {
      if (existsSync(brief)) chmodSync(brief, 0o700);
    }
    expect(said).toContain("couldn't be deleted, so nothing has changed");
    expect(keysOf(OLD)).toContain(turn?.key);
  });

  it("is gone too where a hook keeps some just before the mark", async () => {
    await controls("allow", OLD);
    const gid = await cached();
    const mark = signInMark(dataDir);
    let late = 0;
    let gone: boolean | undefined;
    await connectAll(dataDir, {
      origin: server.origin,
      open: browser(),
      storeOf,
      tools: false,
      now: () => {
        // The last clock read before the mark is markSignIn's own.
        if (recallContentGone(dataDir) && signInMark(dataDir) === mark) {
          late += 1;
          expect(keptBrief(dataDir, gid, [LINE], Date.now())).toBe(true);
        }
        return Date.now();
      },
      onMarked: () => {
        gone = recallContentGone(dataDir);
      },
    });
    expect(late).toBeGreaterThan(0);
    expect(gone).toBe(true);
  });
});

it("a mark that can't be written leaves the chat as it was", async () => {
  await controls("allow", OLD);
  const path = join(dataDir, SINCE_FILE);
  const mark = readFileSync(path, "utf8");
  for (const [chat, tied] of [
    [OLD, true],
    [NEW, false],
  ] as const) {
    // A folder in its place takes no file.
    const under = JSON.parse(mark) as object;
    rmSync(path);
    mkdirSync(path);
    expect(() => markSignIn(dataDir, 1, "client", { session: chat }, "allow")).toThrow();
    rmSync(path, { recursive: true });
    writeFileSync(path, JSON.stringify(under));
    expect(mayUseSignIn(dataDir, chat, env())).toBe(tied);
  }
  expect(readdirSync(join(dataDir, CHATS_DIR))).toHaveLength(1);
});

describe("what `allow` and `on` say", () => {
  it("a fork of a chat begun since the sign-in isn't told it began before", async () => {
    await controls("allow", OLD);
    await controls("off", OLD);
    await controls("allow", OLD);
    await start(NEW, "clear");
    await start(OTHER, "fork");
    expect(await controls("status", OTHER)).toContain(
      "This chat isn't linked to your sign-in. Start a new chat.",
    );
  });

  it("names the off that ends the sign-in it left", async () => {
    await controls("allow", OLD);
    await controls("off", OLD);
    server.leftOff = ["recall"];
    const held = [TOOLS_LOCK, RECALL_LOCK].map((name) => takeLock(dataDir, Date.now(), name));
    let clock = Date.now();
    const said = await setUp({
      dataDir,
      session: OLD,
      storeOf,
      tools: false,
      again: { setUp: "again", recall: "again", capture: "again" },
      env: env(),
      origin: server.origin,
      open: browser(),
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
    });
    for (const lock of held) lock?.release();
    expect(said).toContain(
      "The last sign-in for auto recall is still kept here. /metaphor:capture recall off ends it.",
    );
    await controls("recall off", OLD);
    expect(slots()).toEqual([]);
  });

  it("`on` says no page opens where Metaphor turned capture off and the sign-in is kept", async () => {
    await controls("allow", OLD);
    type(OLD, "Where is the orchard ladder?");
    server.captureScript.push(() =>
      Response.json({ error: { code: "capture-off" } }, { status: 403 }),
    );
    await runSender({ dataDir, store: storeOf("capture"), origin: server.origin });
    const opened = pages();
    const said = await controls("on", OLD);
    expect(said).toContain("It uses the account this computer is signed in to.");
    expect(said).not.toMatch(/browser opens|ends when you allow it/);
    await controls("allow", OLD);
    expect(pages()).toBe(opened);
    await controls("off", OLD);
    expect(await controls("on", OLD)).toContain("Your browser opens to sign in.");
  });
});

describe("what is said of a use left off", () => {
  it.each([
    {
      left: "recall",
      words: "allow",
      off: "Auto recall is off. Run /metaphor:capture recall allow",
    },
    {
      left: "capture",
      words: "recall allow",
      off: "Auto capture is off. Run /metaphor:capture allow",
    },
  ])("`$words`, run again with $left off", async ({ left, words, off }) => {
    server.leftOff = [left];
    await controls(words, OLD);
    for (const chat of [OLD, NEW]) {
      expect(await controls(words, chat)).toContain(`${off} to turn it on.`);
    }
    server.leftOff = [];
    await controls(left === "recall" ? "recall allow" : "allow", OLD);
    expect(await controls(words, OLD)).not.toContain(off);
  });

  it("`on` says a page opens after an off that was cut short", async () => {
    await controls("allow", OLD);
    storeOf("capture").markEnded();
    setCapture(dataDir, false);
    const said = await controls("on", OLD);
    expect(said).toContain("Your browser opens to sign in.");
    expect(said).not.toContain("It uses the account this computer is signed in to.");
    const opened = pages();
    await controls("allow", OLD);
    expect(pages()).toBe(opened + 1);
  });
});

describe("a sign-in from before this version", () => {
  it("works in every chat until the next `allow`", async () => {
    await before.capture();
    await before.recall();
    expect(type(OLD, "Where is the orchard ladder?")).toHaveLength(1);
    expect(recalls(OLD)).toBe(true);
    expect(await controls("status", OLD)).not.toContain(LEFT_OUT_CHAT);
    await controls("allow", NEW);
    // The turn that waited went with the sign-in it was typed under.
    expect(type(OLD, "Where is the harbour map?")).toEqual([]);
    expect(recalls(OLD)).toBe(false);
  });
});

describe("the mark `allow` leaves", () => {
  it("lets in no memory tools", () => {
    markSignIn(dataDir, 1000, "client", {}, "allow");
    expect([mayUseTools(dataDir, env()), toolsServeAll(dataDir)]).toEqual([false, false]);
  });

  it("isn't read when it names a page this version doesn't know", () => {
    markSignIn(dataDir, 1000, "client", {}, "allow");
    const path = join(dataDir, SINCE_FILE);
    writeFileSync(path, readFileSync(path, "utf8").replace('"allow"', '"later"'));
    expect(markedBy(dataDir)).toBe("unreadable");
    expect(mayUseSignIn(dataDir, NEW, env(), 2000)).toBe(false);
  });

  it("is setup's own to note windows for, and the other way round", () => {
    markSignIn(dataDir, 1000, "client", { session: OLD });
    noteBegun(dataDir, { session: NEW, source: "clear" }, env(), 2000, true);
    expect(existsSync(join(dataDir, CHATS_DIR))).toBe(false);
    markSignIn(dataDir, 1000, "client", {}, "allow");
    noteBegun(dataDir, { session: NEW, source: "startup" }, env(), 2000, true);
    const mark = JSON.parse(readFileSync(join(dataDir, SINCE_FILE), "utf8")) as object;
    expect(Reflect.get(mark, "sessions")).toEqual([]);
  });
});
