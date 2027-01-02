// An off, an `allow` or the tools' helper, against a setup that ends meanwhile, with two people on one
// computer login. Ada's window is process 100 and Ben's is 200, both open before any setup.

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { disconnectCapture } from "../src/account.ts";
import { RECONNECT_COMMAND } from "../src/agent-setup.ts";
import { handle, setCapture } from "../src/capture.ts";
import { runCommand, turnCaptureOn } from "../src/command.ts";
import { type ControlsContext, runControls } from "../src/controls.ts";
import { dropWaiting, FORGET_PATH, forgetSession } from "../src/forget.ts";
import { ALL_LOCKS, RECALL_LOCK, TOOLS_LOCK } from "../src/grant-locks.ts";
import { toolsHeaders } from "../src/headers.ts";
import { CLAUDE_CODE, type Host, useHost } from "../src/host.ts";
import type { Fetch } from "../src/http.ts";
import type { PromptId, SessionId } from "../src/payload.ts";
import { CONFIG_FILE, OFF_FILE, readControls, SIGNED_IN_FILE, signedIn } from "../src/policy.ts";
import { recallOn, setRecall } from "../src/recall.ts";
import { runRecallCommand } from "../src/recall-command.ts";
import { refreshRecall } from "../src/refresh.ts";
import { LOCK_FILE, LOCK_STALE_MS, runSender, STATE_FILE, takeLock } from "../src/sender.ts";
import { runSetupCommand, type SetupContext } from "../src/setup-command.ts";
import { mayUseSignIn, mayUseTools, SINCE_FILE, signInMark } from "../src/signed-in-since.ts";
import { spooled } from "../src/spool.ts";
import {
  type Backend,
  GrantNotKeptError,
  GrantStore,
  RECALL_SIGNED_IN_FILE,
  type Slot,
  secretService,
  TOOLS_SIGNED_IN_FILE,
} from "../src/token-store.ts";
import { renewTools } from "../src/tools.ts";
import { ownTools } from "../src/tools-owner.ts";
import { browser, type FakeServer, fakeServer } from "./fake-server.ts";

const ADAS = "11111111-1111-4111-8111-111111111111" as SessionId;
const BENS = "22222222-2222-4222-8222-222222222222" as SessionId;
const SLOTS: readonly Slot[] = ["tools", "recall", "capture"];
const HOUR = 60 * 60 * 1000;

type Moment = "reading" | "read" | "write" | "remove" | "removed";
type Hooks = Partial<Record<`${Slot}:${Moment}`, () => Promise<void>>>;

let root: string;
let dataDir: string;
let server: FakeServer;
let kept: Map<Slot, string>;
let started: Record<string, number>;

beforeEach(async () => {
  const host: Host = { ...CLAUDE_CODE, agentStarted: (env) => started[env.CLAUDE_PID ?? ""] };
  useHost(host);
  started = { "100": Date.now() - 2 * HOUR, "200": Date.now() - HOUR };
  root = realpathSync(mkdtempSync(join(tmpdir(), "off-and-setup-")));
  dataDir = join(root, "data");
  mkdirSync(join(root, "plugins", "0.3.0"), { recursive: true });
  server = await fakeServer();
  kept = new Map();
});

afterEach(async () => {
  useHost(CLAUDE_CODE);
  await server.close();
  rmSync(root, { recursive: true, force: true });
});

/** A keychain in memory. Each hook runs as its name says, before the change for write and remove. */
const backend = (slot: Slot, hooks: Hooks): Backend => ({
  kind: "keychain",
  async read() {
    await hooks[`${slot}:reading`]?.();
    const record = kept.get(slot);
    await hooks[`${slot}:read`]?.();
    return record === undefined ? { status: "missing" } : { status: "kept", record };
  },
  async write(record) {
    await hooks[`${slot}:write`]?.();
    kept.set(slot, record);
    return true;
  },
  async remove() {
    await hooks[`${slot}:remove`]?.();
    kept.delete(slot);
    await hooks[`${slot}:removed`]?.();
  },
});
const storesWith =
  (hooks: Hooks = {}) =>
  (slot: Slot) =>
    new GrantStore(dataDir, { system: backend(slot, hooks), slot });

const envOf = (pid: string | undefined) => ({
  CLAUDE_PLUGIN_ROOT: join(root, "plugins", "0.3.0"),
  ...(pid === undefined ? {} : { CLAUDE_PID: pid }),
});

const setup = (
  words: string,
  session: SessionId | undefined,
  pid: string | undefined,
  part: Partial<SetupContext> = {},
) =>
  runSetupCommand(words.split(" "), {
    dataDir,
    session,
    storeOf: storesWith(),
    env: envOf(pid),
    origin: server.origin,
    open: browser(),
    ...part,
  });

const controls = (
  words: string,
  session: SessionId,
  pid: string,
  part: Partial<ControlsContext> = {},
) => {
  const storeOf = part.storeOf ?? storesWith();
  return runControls(words.split(" "), {
    dataDir,
    session,
    store: storeOf("capture"),
    recallStore: storeOf("recall"),
    storeOf,
    env: envOf(pid),
    origin: server.origin,
    open: browser(),
    setupOffered: true,
    ...part,
  });
};

/**
 * `allow` for one use alone: as every release before the page made it, and as Cursor and OpenCode
 * still do.
 */
const allowOne = (
  words: string,
  session: SessionId,
  pid: string,
  storeOf: (slot: Slot) => GrantStore = storesWith(),
) =>
  runControls(words.split(" "), {
    dataDir,
    session,
    store: storeOf("capture"),
    recallStore: storeOf("recall"),
    env: envOf(pid),
    origin: server.origin,
    open: browser(),
  });

const helper = (pid: string) =>
  toolsHeaders({
    dataDir,
    pluginRoot: envOf(pid).CLAUDE_PLUGIN_ROOT,
    env: envOf(pid),
    store: storesWith()("tools"),
    startRenewal: () => {},
  });

/** Whether the server would still take this refresh token: neither revoked nor swapped for a new one. */
const works = (token: string): boolean =>
  !server.revoked.includes(token) && !server.spent.includes(token);
/** The refresh tokens that still work. */
const live = (): string[] => server.issued.map((each) => each.refreshToken).filter(works);
/** The scopes of each grant live on the server that nothing here holds. */
const unheld = (): (string | undefined)[] => {
  const here = [...kept.values()].join();
  return live()
    .filter((each) => !here.includes(each))
    .map((each) => server.scopes.get(each));
};

const gate = () => {
  let open = (): void => {};
  const passed = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, passed };
};

/** Runs `run` at the first request to a path that ends in `path`. */
const atFirst = (path: string, run: () => Promise<void> | void): Fetch => {
  let done = false;
  return async (input, init) => {
    if (!done && new URL(String(input)).pathname.endsWith(path)) {
      done = true;
      await run();
    }
    return fetch(input, init);
  };
};

const on = () => ({ recall: recallOn(dataDir), capture: readControls(dataDir).on });

describe("an off as another person sets up", () => {
  it("of capture is over before the setup keeps anything", async () => {
    await setup("", ADAS, "100");
    let bens: Promise<string> | undefined;
    const said = await controls("off", ADAS, "100", {
      fetch: atFirst("/revoke", () => {
        bens = setup("", BENS, "200");
      }),
    });
    expect(said).toContain("Auto capture is off.");
    expect(await bens).toContain(
      "Metaphor is on: memory tools, auto recall and auto capture (Beta).",
    );
    expect([[...kept.keys()].sort(), on(), unheld()]).toEqual([
      [...SLOTS].sort(),
      { recall: true, capture: true },
      [],
    ]);
  });

  it.each([
    { words: "off", stands: "Auto capture (Beta) is on.", again: "/metaphor:capture off" },
    {
      words: "recall off",
      stands: "Recall before each prompt is on.",
      again: "/metaphor:capture recall off",
    },
  ])("of one use leaves theirs alone, and says so: $words", async ({ words, stands, again }) => {
    await setup("", ADAS, "100");
    const lock = words === "off" ? ALL_LOCKS[2] : RECALL_LOCK;
    const said = await controls(words, ADAS, "100", {
      fetch: atFirst("/revoke", async () => {
        // The off's process slept past the lock's stale time.
        const old = new Date(Date.now() - LOCK_STALE_MS - 1000);
        utimesSync(join(dataDir, lock ?? ""), old, old);
        await setup("", BENS, "200");
      }),
    });
    expect(said).toContain(
      `Metaphor was set up in another session meanwhile. ${stands} To turn it off, run ${again} again.`,
    );
    expect([kept.size, on(), unheld()]).toEqual([3, { recall: true, capture: true }, []]);
  });

  it.each([
    { words: "off", slot: "capture", typed: "before" },
    { words: "off", slot: "capture", typed: "after" },
    { words: "recall off", slot: "recall", typed: "before" },
    { words: "recall off", slot: "recall", typed: "after" },
  ] as const)(
    "is theirs only when typed after their sign-in was marked: $words, $typed",
    async ({ words, slot, typed }) => {
      await setup("", ADAS, "100");
      const last = signInMark(dataDir);
      let off: Promise<string> | undefined;
      // Both moments are inside the swap, with every lock held, so the off waits until it is over.
      const type = async (): Promise<void> => {
        const marked = signInMark(dataDir) !== last;
        if (off !== undefined || !existsSync(join(dataDir, TOOLS_LOCK))) return;
        if (marked !== (typed === "after")) return;
        off = controls(words, ADAS, "100");
      };
      await setup("", BENS, "200", {
        storeOf: storesWith({ "tools:read": type, "tools:write": type }),
      });
      const said = await off;
      const theirs = typed === "after";
      expect(said?.includes("Metaphor was set up in another session meanwhile.")).toBe(!theirs);
      expect(on()).toEqual({ recall: true, capture: true, ...(theirs ? { [slot]: false } : {}) });
      expect([kept.has(slot), unheld()]).toEqual([!theirs, []]);
    },
  );

  it("of everything deletes no tools grant while their setup holds the lock", async () => {
    await setup("", ADAS, "100");
    const writing = gate();
    const go = gate();
    const bens = setup("", BENS, "200", {
      storeOf: storesWith({
        "tools:write": async () => {
          writing.open();
          await go.passed;
        },
      }),
    });
    await writing.passed;
    // The off waits by a clock of its own, so its waits pass quickly.
    let clock = Date.now();
    const said = await setup("off", ADAS, "100", {
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
    });
    expect(said).toContain("The memory tools are still signed in. Another session is using");
    go.open();
    await bens;
    expect(unheld()).toEqual([]);
    expect(await setup("off", BENS, "200")).toContain("The memory tools are signed out.");
    expect([kept.size, unheld()]).toEqual([0, []]);
  });

  it("never says the tools are signed out while their renewer may still keep a grant", async () => {
    await setup("", ADAS, "100");
    const writing = gate();
    const go = gate();
    const later = Date.now() + 59 * 60 * 1000;
    const store = storesWith({
      "tools:write": async () => {
        writing.open();
        await go.passed;
      },
    })("tools");
    const renewal = renewTools({ dataDir, store, now: () => later });
    await writing.passed;
    let clock = Date.now();
    const said = await setup("off", ADAS, "100", {
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
    });
    go.open();
    await renewal;
    expect(said).not.toContain("The memory tools are signed out.");
    expect(said).toContain("Run /metaphor:setup off again in a minute.");
  });

  it.each(["capture", "recall"] as const)(
    "leaves nothing on when it runs whole at setup's last look at %s",
    async (slot) => {
      let off: string | undefined;
      const said = await setup("", BENS, "200", {
        storeOf: storesWith({
          [`${slot}:read`]: async () => {
            if (off !== undefined || !kept.has(slot)) return;
            off = "running";
            off = await setup("off", ADAS, "100");
          },
        }),
      });
      expect(off).toContain("The memory tools are signed out.");
      expect(said).not.toContain(
        slot === "capture" ? "and auto capture (Beta)." : "auto recall and",
      );
      expect([kept.size, on()]).toEqual([0, { recall: false, capture: false }]);
    },
  );
});

describe("two setups at once", () => {
  it("leave recall and capture as the last page was left", async () => {
    // Ada answers first, and is keeping her tools grant as Ben answers.
    const adaKeeps = gate();
    const benAnswered = gate();
    const adas = setup("", ADAS, "100", {
      storeOf: storesWith({
        "tools:write": async () => {
          adaKeeps.open();
          await benAnswered.passed;
        },
      }),
    });
    await adaKeeps.passed;
    server.leftOff = ["recall", "capture"];
    const bens = setup("", BENS, "200", {
      fetch: async (input, init) => {
        const answer = await fetch(input, init);
        // His one code is swapped, and next he waits for the locks.
        if (String(input).endsWith("/token")) setTimeout(benAnswered.open, 50);
        return answer;
      },
    });
    await adas;
    expect(await bens).toContain("Auto recall is off.");
    expect([[...kept.keys()], on(), unheld()]).toEqual([
      ["tools"],
      { recall: false, capture: false },
      [],
    ]);
  });

  it("makes the tools the plugin's even when it dies as it keeps the grants", async () => {
    // Updated from a version before setup, where Claude Code's own sign-in may be the last person's.
    mkdirSync(join(root, "plugins", "0.2.0"));
    const dead = gate();
    void setup("", BENS, "200", {
      storeOf: storesWith({
        "recall:write": async () => {
          dead.open();
          await new Promise(() => {});
        },
      }),
    });
    await dead.passed;
    for (const lock of ALL_LOCKS) rmSync(join(dataDir, lock), { force: true });
    expect(await setup("off", BENS, "200")).toContain("The memory tools are signed out.");
    expect(await helper("200")).toEqual({ Authorization: "Bearer signed-out" });
  });
});

describe("`allow` as another person sets up", () => {
  it("doesn't say recall is on once their setup left it off", async () => {
    // Her setup's own brief failed, so `recall allow` asks for one.
    await setup("", ADAS, "100", {
      fetch: atFirst("/recall/brief", () => {
        throw new Error("offline");
      }),
    });
    const said = await controls("recall allow", ADAS, "100", {
      fetch: atFirst("/recall/brief", async () => {
        server.leftOff = ["recall"];
        await setup("", BENS, "200");
      }),
    });
    expect(said).toBe(
      "Recall was turned off, or Metaphor was set up, in another session meanwhile. Recall before each prompt is off. Run /metaphor:capture recall allow to turn it on.",
    );
  });

  it("says so when recall is on, but no longer in this window", async () => {
    await setup("", ADAS, "100", {
      fetch: atFirst("/recall/brief", () => {
        throw new Error("offline");
      }),
    });
    const said = await controls("recall allow", ADAS, "100", {
      fetch: atFirst("/recall/brief", async () => {
        await setup("", BENS, "200");
      }),
    });
    expect(said).toContain("but not in this window, which was open before that sign-in.");
  });

  it.each([
    ["allow", "recall allow"],
    ["recall allow", "allow"],
  ])("ends both sign-ins from before setup, whichever is run: %s", async (first, second) => {
    // Each allowed one use, before setup was offered: two people's sign-ins side by side.
    await allowOne("recall allow", ADAS, "100");
    await allowOne("allow", BENS, "200");
    const before = [...kept.values()];
    expect(await controls(first, ADAS, "100")).toContain("Metaphor is on:");
    expect([...kept.values()].filter((each) => before.includes(each))).toEqual([]);
    const now = [...kept.values()];
    await controls(second, BENS, "200");
    expect([[...kept.values()], unheld()]).toEqual([now, []]);
    expect([
      mayUseSignIn(dataDir, ADAS, envOf("100")),
      mayUseSignIn(dataDir, BENS, envOf("200")),
    ]).toEqual([true, false]);
  });
});

describe("the memory tools where setup couldn't say when its own window started", () => {
  it.each([
    ["run in a terminal", undefined],
    ["when `ps` failed", "200"],
  ] as const)("stay out of a window known to be older: %s", async (_, pid) => {
    const at = started["200"] ?? 0;
    delete started["200"];
    await setup("", pid === undefined ? undefined : BENS, pid);
    started["200"] = at;
    expect(await helper("100")).toEqual({ Authorization: "Bearer signed-out" });
    // One opened since is let in.
    started["300"] = Date.now() + 1000;
    expect((await helper("300")).Authorization).not.toBe("Bearer signed-out");
  });

  it("are said to need a restart when setup's own window is kept out too", async () => {
    let asked = 0;
    useHost({ ...CLAUDE_CODE, agentStarted: () => (asked++ === 0 ? undefined : 1) });
    const said = await setup("", BENS, "200");
    expect(said).toContain("To use the memory tools in this window, restart Claude Code.");
    expect(said).not.toContain(RECONNECT_COMMAND);
  });

  it.each([
    ["no start", { pid: "200" }],
    ["no process", { started: 1 }],
    ["a start that isn't a number", { pid: "200", started: "1" }],
  ])("stay out of every window when the mark has %s", (_, part) => {
    mkdirSync(dataDir, { recursive: true });
    const mark = { id: "a", at: 1, client: "c", sessions: [BENS], ...part };
    writeFileSync(join(dataDir, SINCE_FILE), JSON.stringify(mark));
    expect(signInMark(dataDir)).toBe("unreadable");
    expect(mayUseTools(dataDir, envOf("200"))).toBe(false);
    expect(mayUseSignIn(dataDir, BENS, envOf("200"))).toBe(false);
  });
});

/** Ben sets up from start to end while the process that waits for this sleeps: its locks go stale. */
async function benWhileAsleep(): Promise<void> {
  const old = new Date(Date.now() - LOCK_STALE_MS - 1000);
  for (const name of ALL_LOCKS) {
    const path = join(dataDir, name);
    if (existsSync(path)) utimesSync(path, old, old);
  }
  expect(await setup("", BENS, "200")).toContain(
    "Metaphor is on: memory tools, auto recall and auto capture (Beta).",
  );
  type(BENS, "200");
}

/** `run` at the `nth` time it is asked, and nothing at the others. */
const atNth = (nth: number, run: () => Promise<void>) => {
  let asked = 0;
  return async (): Promise<void> => {
    asked += 1;
    if (asked === nth) await run();
  };
};

let turns = 0;
/** One turn typed in `session`, and kept to be sent. */
function type(session: SessionId, pid: string): void {
  for (const name of ["work", "home"]) mkdirSync(join(root, name), { recursive: true });
  turns += 1;
  const turn = `10000000-0000-4000-8000-${String(turns).padStart(12, "0")}` as PromptId;
  handle(
    { kind: "prompt", session, turn, cwd: join(root, "work"), subagent: false, text: "A turn" },
    {
      env: {
        ...envOf(pid),
        CLAUDE_PLUGIN_DATA: dataDir,
        CLAUDE_CODE_ENTRYPOINT: "cli",
        CLAUDE_CODE_SESSION_ATTENDED: "1",
      },
      home: join(root, "home"),
      now: Date.now(),
    },
  );
}

/** A clock of the caller's own, so its waits pass at once. */
const ownClock = () => {
  let clock = Date.now();
  return {
    now: () => clock,
    sleep: async (ms: number) => {
      clock += ms;
    },
  };
};

/** One use's own command, with waits on the clock it is given. */
function alone(
  words: string,
  part: { readonly storeOf?: (slot: Slot) => GrantStore } & Partial<
    ReturnType<typeof ownClock>
  > = {},
): Promise<string> {
  const { storeOf = storesWith(), ...clock } = part;
  const context = { dataDir, origin: server.origin, open: browser(), env: envOf("100"), ...clock };
  const [first, ...rest] = words.split(" ");
  return first === "recall"
    ? runRecallCommand(rest, { ...context, store: storeOf("recall") })
    : runCommand([first ?? "", ...rest], { ...context, session: ADAS, store: storeOf("capture") });
}

/** Changes what is kept for `slot` in place, as time or damage would. */
const change = (slot: Slot, part: object): void => {
  kept.set(slot, JSON.stringify({ ...JSON.parse(kept.get(slot) ?? "{}"), ...part }));
};
const liveIn = (slot: Slot): boolean => {
  const { refreshToken } = JSON.parse(kept.get(slot) ?? "{}");
  return refreshToken !== undefined && works(refreshToken);
};
const bensStands = (): void => {
  expect([SLOTS.map(liveIn), on(), spooled(dataDir).length]).toEqual([
    [true, true, true],
    { recall: true, capture: true },
    1,
  ]);
  const noted = [SIGNED_IN_FILE, RECALL_SIGNED_IN_FILE, TOOLS_SIGNED_IN_FILE];
  expect(noted.filter((name) => !existsSync(join(dataDir, name)))).toEqual([]);
};

describe("a process that sleeps past its lock's stale time, as another person sets up", () => {
  it.each([
    // The off reads capture once before its own look, to take back what waits.
    ["off", "capture:reading", 2],
    ["off", "capture:removed", 1],
    ["recall off", "recall:reading", 1],
    ["recall off", "recall:removed", 1],
    ["setup off", "tools:reading", 1],
    ["setup off", "tools:removed", 1],
  ] as const)("leaves theirs alone and says so: %s at %s", async (words, moment, nth) => {
    await setup("", ADAS, "100");
    type(ADAS, "100");
    const storeOf = storesWith({ [moment]: atNth(nth, benWhileAsleep) });
    const said =
      words === "setup off"
        ? await setup("off", ADAS, "100", { storeOf })
        : await controls(words, ADAS, "100", { storeOf });
    expect(said).toContain("Metaphor was set up in another session meanwhile");
    expect(said).not.toContain("keychain");
    if (words !== "setup off") bensStands();
    else expect(liveIn("tools")).toBe(true);
  });

  it.each([
    ["status", "capture", "spent", "reading", 3],
    ["status", "capture", "spent", "read", 3],
    ["status", "capture", "spent", "read", 4],
    ["recall status", "recall", "spent", "reading", 3],
    ["recall status", "recall", "spent", "read", 3],
    ["recall status", "recall", "spent", "read", 4],
    ["status", "capture", "stray", "reading", 3],
    ["status", "capture", "stray", "reading", 4],
    ["status", "capture", "stray", "removed", 1],
    ["recall status", "recall", "stray", "reading", 3],
    ["recall status", "recall", "stray", "reading", 4],
    ["recall status", "recall", "stray", "removed", 1],
  ] as const)(
    "leaves theirs alone: %s, with %s's %s, at %s %i",
    async (words, slot, how, moment, nth) => {
      await setup("", ADAS, "100");
      change(slot, how === "spent" ? { grantedAt: 1 } : { clientId: "older" });
      const asleep = atNth(nth, benWhileAsleep);
      const part = { storeOf: storesWith({ [`${slot}:${moment}`]: asleep }) };
      await controls(words, ADAS, "100", part);
      bensStands();
    },
  );

  it.each([
    ["tools", "reading"],
    ["tools", "read"],
    ["recall", "reading"],
    ["recall", "read"],
  ] as const)("a renewer that found %s past its days, %s it again", async (slot, moment) => {
    await setup("", ADAS, "100");
    change(slot, { grantedAt: 1 });
    const store = storesWith({ [`${slot}:${moment}`]: atNth(2, benWhileAsleep) })(slot);
    const renewed =
      slot === "tools"
        ? await renewTools({ dataDir, store })
        : await refreshRecall({ dataDir, store });
    expect(renewed).toBe("none");
    bensStands();
  });

  it.each([
    ["capture", "status"],
    ["recall", "recall status"],
  ] as const)("a status that is ending %s's stray sign-in", async (slot, words) => {
    await setup("", ADAS, "100");
    change(slot, { clientId: "older" });
    await controls(words, ADAS, "100", { fetch: atFirst("/revoke", benWhileAsleep) });
    bensStands();
  });

  it("a sender that is ending a stray sign-in", async () => {
    await setup("", ADAS, "100");
    change("capture", { clientId: "older" });
    const store = storesWith({})("capture");
    const fetch = atFirst("/revoke", benWhileAsleep);
    expect(await runSender({ dataDir, store, origin: server.origin, fetch })).toBe("locked");
    bensStands();
  });

  it("a sender that found a stray sign-in", async () => {
    await setup("", ADAS, "100");
    change("capture", { clientId: "older" });
    const store = storesWith({ "capture:reading": atNth(3, benWhileAsleep) })("capture");
    expect(await runSender({ dataDir, store, origin: server.origin })).toBe("locked");
    bensStands();
  });

  it.each([
    ["tools", "as it asks"],
    ["recall", "as it asks"],
    ["capture", "as it asks"],
    ["tools", "as it deletes the sign-in"],
    ["recall", "as it deletes the sign-in"],
    ["capture", "as it deletes the sign-in"],
  ] as const)("a renewal of %s the server refused, %s", async (slot, when) => {
    await setup("", ADAS, "100");
    type(ADAS, "100");
    const later = Date.now() + 59 * 60 * 1000 + 30_000;
    const part = {
      dataDir,
      now: () => later,
      store: storesWith({
        [`${slot}:removed`]: atNth(when === "as it asks" ? 0 : 1, benWhileAsleep),
      })(slot),
      fetch: async () => {
        if (when === "as it asks") await benWhileAsleep();
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      },
    };
    const run = {
      tools: () => renewTools(part),
      recall: () => refreshRecall(part),
      capture: () =>
        runSender({
          ...part,
          origin: server.origin,
          home: join(root, "home"),
          sleep: async () => {},
        }),
    };
    expect(await run[slot]()).toBe(slot === "capture" ? "locked" : "replaced");
    bensStands();
  });

  it("the tools' renewer, refused by the server", async () => {
    await setup("", ADAS, "100");
    const later = Date.now() + 59 * 60 * 1000;
    const outcome = await renewTools({
      dataDir,
      now: () => later,
      // The last look before it deletes.
      store: storesWith({ "tools:read": atNth(2, benWhileAsleep) })("tools"),
      fetch: async () => Response.json({ error: "invalid_grant" }, { status: 400 }),
    });
    expect(outcome).toBe("replaced");
    bensStands();
  });

  it("the tools' renewer, whose keychain wouldn't keep the new grant", async () => {
    await setup("", ADAS, "100");
    const later = Date.now() + 59 * 60 * 1000;
    const refusing: Backend = {
      ...backend("tools", {}),
      write: async () => {
        await benWhileAsleep();
        return false;
      },
    };
    const store = new GrantStore(dataDir, { slot: "tools", system: refusing });
    const sleep = async (): Promise<void> => {};
    expect(await renewTools({ dataDir, store, now: () => later, sleep })).toBe("replaced");
    bensStands();
  });

  it("a setup whose keychain refused one sign-in, as it deletes the others", async () => {
    let refused = false;
    let slept = false;
    const storeOf = storesWith({
      "recall:write": async () => {
        refused = true;
        throw new GrantNotKeptError();
      },
      "tools:removed": async () => {
        if (!refused || slept) return;
        slept = true;
        await benWhileAsleep();
      },
    });
    expect(await setup("", ADAS, "100", { storeOf })).not.toContain("Metaphor is on");
    expect(slept).toBe(true);
    bensStands();
  });

  it.each(["setup", "the tools' renewal"])("%s, as its write lands over theirs", async (what) => {
    if (what !== "setup") await setup("", ADAS, "100");
    const storeOf = storesWith({ "tools:write": atNth(1, benWhileAsleep) });
    if (what === "setup") await setup("", ADAS, "100", { storeOf });
    else {
      const later = Date.now() + 59 * 60 * 1000;
      expect(await renewTools({ dataDir, store: storeOf("tools"), now: () => later })).toBe(
        "replaced",
      );
    }
    // Taken out again, and ended. The other two are Ben's still.
    expect([kept.has("tools"), liveIn("recall"), liveIn("capture")]).toEqual([false, true, true]);
    expect([existsSync(join(dataDir, TOOLS_SIGNED_IN_FILE)), on()]).toEqual([
      false,
      { recall: true, capture: true },
    ]);
    expect(unheld()).toHaveLength(1);
  });

  it("setup, as its write of capture lands over theirs: capture goes off", async () => {
    const storeOf = storesWith({ "capture:write": atNth(1, benWhileAsleep) });
    await setup("", ADAS, "100", { storeOf });
    expect([liveIn("tools"), liveIn("recall"), kept.has("capture")]).toEqual([true, true, false]);
    expect(on()).toEqual({ recall: true, capture: false });
  });

  it("`allow`, as it reads the sign-in it replaces", async () => {
    // Before setup, so this `allow` signs in for capture alone.
    await allowOne("allow", ADAS, "100");
    change("capture", { origin: "https://elsewhere.example" });
    const said = await allowOne(
      "allow",
      ADAS,
      "100",
      storesWith({ "capture:reading": atNth(5, benWhileAsleep) }),
    );
    expect(said).toContain("Metaphor was set up in another session meanwhile");
    bensStands();
  });
});

describe("an off, or a status, that gets no lock", () => {
  /** Ben's setup, held at its first look at what is kept: it has every lock, and no mark yet. */
  async function benHalfway() {
    const inside = gate();
    const go = gate();
    const look = atNth(1, async () => {
      inside.open();
      await go.passed;
    });
    const bens = setup("", BENS, "200", {
      storeOf: storesWith({
        "tools:reading": async () => {
          if (existsSync(join(dataDir, TOOLS_LOCK))) await look();
        },
      }),
    });
    await inside.passed;
    return async (): Promise<void> => {
      go.open();
      expect(await bens).toContain("Metaphor is on:");
    };
  }

  it.each(["off", "recall off"])("ends nothing that is kept: %s", async (words) => {
    await setup("", ADAS, "100");
    const slot = words === "off" ? "capture" : "recall";
    const benEnds = await benHalfway();
    const said = await alone(words, ownClock());
    expect(said).toContain("is off.");
    expect(said).toContain("Another session is using the sign-in, so it couldn't be deleted.");
    expect([liveIn(slot), on()[slot]]).toEqual([true, false]);
    await benEnds();
    type(BENS, "200");
    bensStands();
  });

  it.each(["status", "recall status"])("leaves it to setup: %s", async (words) => {
    await setup("", ADAS, "100");
    const slot = words === "status" ? "capture" : "recall";
    change(slot, { clientId: "older" });
    const benEnds = await benHalfway();
    const said = await alone(words, ownClock());
    expect(said).not.toContain("The sign-in it had");
    await benEnds();
    type(BENS, "200");
    bensStands();
  });

  it("still turns the use off, once more, as it ends", async () => {
    await setup("", ADAS, "100");
    type(ADAS, "100");
    const holding = ALL_LOCKS.map((name) => takeLock(dataDir, Date.now(), name));
    const clock = ownClock();
    let waited = 0;
    const said = await alone("off", {
      ...clock,
      sleep: async (ms) => {
        await clock.sleep(ms);
        for (const lock of holding) lock?.touch(clock.now());
        waited += 1;
        // A setup that was ending as the off began turns it on again.
        if (waited === 5) turnCaptureOn(dataDir);
      },
    });
    for (const lock of holding) lock?.release();
    expect(said).toContain("Auto capture is off.");
    expect([on().capture, spooled(dataDir).length, liveIn("capture")]).toEqual([false, 0, true]);
  });

  it.each([
    ["off", "Auto capture is off."],
    ["recall off", "Recall before each prompt is off."],
  ])("doesn't say how to turn off what their setup left off: %s", async (words, stands) => {
    await setup("", ADAS, "100");
    server.leftOff = ["recall", "capture"];
    const benEnds = await benHalfway();
    let waited = 0;
    const said = await alone(words, {
      sleep: async (ms) => {
        waited += 1;
        if (waited === 3) await benEnds();
        else await new Promise((resolve) => setTimeout(resolve, Math.min(ms, 5)));
      },
    });
    expect(said).toContain(`Metaphor was set up in another session meanwhile. ${stands}`);
    expect(said).not.toContain("To turn it off");
  });

  it("of everything says the tools are another sign-in's by now", async () => {
    await setup("", ADAS, "100");
    const benEnds = await benHalfway();
    let ended: Promise<void> | undefined;
    const said = await setup("off", ADAS, "100", {
      sleep: async () => {
        ended ??= benEnds();
        await ended;
      },
    });
    expect(said).toContain(
      "Metaphor was set up in another session meanwhile, and its memory tools are signed in. To sign them out, run /metaphor:setup off again.",
    );
    expect(liveIn("tools")).toBe(true);
  });

  it("takes back none of the turns typed under the sign-in that replaced it", async () => {
    await setup("", ADAS, "100");
    const mark = signInMark(dataDir);
    await setup("", BENS, "200");
    type(BENS, "200");
    const store = storesWith()("capture");
    const onRenewed = (): void => {};
    expect((await dropWaiting({ dataDir, store, mark, onRenewed })).taken).toBe(0);
    expect(server.drops).toEqual([]);
    expect(signInMark(dataDir)).not.toBe(mark);
    await dropWaiting({ dataDir, store, mark: signInMark(dataDir), onRenewed });
    expect(server.drops).toHaveLength(1);
  });
});

describe("a renewal still keeping its grant as an off gives up on the lock", () => {
  const HOUR_LATER = 59 * 60 * 1000 + 30_000;
  it.each([
    ["a send", true],
    ["a send", false],
    ["a forget", true],
    ["a forget", false],
  ] as const)("keeps nothing once capture is off: %s, set up: %s", async (what, setUp) => {
    if (setUp) await setup("", ADAS, "100");
    else await allowOne("allow", ADAS, "100");
    type(ADAS, "100");
    const writing = gate();
    const go = gate();
    const store = storesWith({
      "capture:write": async () => {
        writing.open();
        await go.passed;
      },
    })("capture");
    const later = Date.now() + HOUR_LATER;
    const part = { dataDir, store, origin: server.origin, now: () => later };
    if (what === "a forget") {
      // Sent already, so there is a turn for the server to forget.
      await runSender({ ...part, store: storesWith()("capture"), now: Date.now });
      type(ADAS, "100");
    }
    const run =
      what === "a send"
        ? runSender({ ...part, home: join(root, "home"), sleep: async () => {} })
        : forgetSession({ ...part, session: ADAS });
    await writing.passed;
    const off = await disconnectCapture(dataDir, { store: storesWith()("capture"), ...ownClock() });
    expect(off.left).toBeUndefined();
    go.open();
    const outcome = await run;
    expect(typeof outcome === "string" ? outcome : outcome.stop).toBe(
      what === "a send" ? "off" : "signed-out",
    );
    expect([kept.has("capture"), signedIn(dataDir), unheld()]).toEqual([false, false, []]);
  });

  it.each(["a send", "a send the server refused", "a forget", "a forget after capture went off"])(
    "renews nothing once setup has read what it is to end: %s",
    async (what) => {
      const sends = what.startsWith("a send");
      await setup("", ADAS, "100");
      type(ADAS, "100");
      if (!sends) {
        await runSender({ dataDir, store: storesWith()("capture"), origin: server.origin });
        type(ADAS, "100");
      }
      if (what === "a forget after capture went off") setCapture(dataDir, false);
      const read = gate();
      const go = gate();
      let bens = Promise.resolve("");
      // Asleep past its lock's stale time, until Ben's setup has read the grants it is to revoke.
      const asleep = async (): Promise<void> => {
        const old = new Date(Date.now() - LOCK_STALE_MS - 1000);
        utimesSync(join(dataDir, LOCK_FILE), old, old);
        const holding = async (): Promise<void> => {
          read.open();
          await go.passed;
        };
        const storeOf = storesWith({ "tools:read": atNth(2, holding) });
        bens = setup("", BENS, "200", { storeOf });
        await read.passed;
      };
      const refused = what === "a send the server refused";
      const later = Date.now() + (refused ? 0 : HOUR_LATER);
      const store = storesWith({ "capture:read": atNth(2, asleep) })("capture");
      const part = {
        dataDir,
        store,
        origin: server.origin,
        now: () => later,
        ...(refused ? { fetch: async () => new Response(null, { status: 401 }) } : {}),
      };
      const outcome = sends
        ? await runSender({ ...part, home: join(root, "home"), sleep: async () => {} })
        : await forgetSession({ ...part, session: ADAS });
      expect(typeof outcome === "string" ? outcome : outcome.stop).toBe(
        sends ? "locked" : "unavailable",
      );
      // A wait written now would hold back Ben's first send.
      expect(existsSync(join(dataDir, STATE_FILE))).toBe(false);
      go.open();
      expect(await bens).toContain("Metaphor is on");
      expect([SLOTS.map(liveIn), unheld()]).toEqual([[true, true, true], []]);
    },
  );

  it("a forget keeps its renewed grant when capture was off before it began", async () => {
    await setup("", ADAS, "100");
    type(ADAS, "100");
    setCapture(dataDir, false);
    const later = Date.now() + HOUR_LATER;
    const store = storesWith()("capture");
    await forgetSession({ dataDir, store, origin: server.origin, session: ADAS, now: () => later });
    expect([liveIn("capture"), server.issued.length]).toEqual([true, 4]);
  });
});

describe("a process that sleeps past its lock's stale time where nobody ran setup", () => {
  const HOUR_LATER = 59 * 60 * 1000 + 30_000;
  /** Whoever holds the lock, if anyone still does, has slept past it. */
  const lockGoesStale = (): void => {
    const lock = join(dataDir, LOCK_FILE);
    const old = new Date(Date.now() - LOCK_STALE_MS - 1000);
    if (existsSync(lock)) utimesSync(lock, old, old);
  };
  /** Ben signs in for capture alone, and types. */
  async function bensAllow(): Promise<void> {
    lockGoesStale();
    const said = await allowOne("allow", BENS, "200");
    expect(said).toContain("Auto capture (Beta) is on.");
    bens = JSON.parse(kept.get("capture") ?? "{}").clientId;
    type(BENS, "200");
  }
  let bens: string | undefined;
  const bensIsKept = (): void => {
    expect(bens).toBeDefined();
    expect(JSON.parse(kept.get("capture") ?? "{}").clientId).toBe(bens);
    expect([liveIn("capture"), on().capture, signedIn(dataDir)]).toEqual([true, true, true]);
  };
  /** Runs `run` once the server has answered the first renewal, before the answer is read. */
  const asRenewed = (run: () => Promise<void> | void): Fetch => {
    let done = false;
    return async (input, init) => {
      const answer = await fetch(input, init);
      if (!done && new URL(String(input)).pathname.endsWith("/token")) {
        done = true;
        await run();
      }
      return answer;
    };
  };
  const stopOf = (outcome: Awaited<ReturnType<typeof renewing>>): unknown =>
    typeof outcome === "string" ? outcome : "stop" in outcome ? outcome.stop : outcome;
  /** Ada's sign-in, near its end, in a run of `what` that renews it with `fetch`. */
  async function renewing(
    what: string,
    fetchFn: Fetch,
    system: Partial<Backend> = {},
    { unnoted = false } = {},
  ) {
    await allowOne("allow", ADAS, "100");
    type(ADAS, "100");
    let later = Date.now() + HOUR_LATER;
    const store = new GrantStore(dataDir, {
      slot: "capture",
      system: { ...backend("capture", {}), ...system },
    });
    const part = { dataDir, store, origin: server.origin, now: () => later, fetch: fetchFn };
    const sleep = async (ms: number) => {
      later += ms;
    };
    const send = { home: join(root, "home"), sleep };
    // With or without its note.
    const unnote = (): void => {
      if (unnoted) rmSync(join(dataDir, SIGNED_IN_FILE));
    };
    if (what === "a send") {
      unnote();
      return runSender({ ...part, ...send });
    }
    // Sent already, so there is a turn for the server to take back.
    await runSender({ ...part, ...send, now: Date.now, fetch });
    unnote();
    return what === "a forget"
      ? forgetSession({ ...part, session: ADAS })
      : dropWaiting({ ...part, mark: undefined, onRenewed: () => {} });
  }

  it.each([
    ["a send", "locked"],
    ["a forget", "unavailable"],
    ["an off", { taken: 0, incomplete: true }],
  ])("keeps no renewed sign-in over the next person's: %s", async (what, stop) => {
    const outcome = await renewing(
      what,
      asRenewed(async () => {
        await alone("off", ownClock());
        await bensAllow();
      }),
    );
    expect(stopOf(outcome)).toEqual(stop);
    bensIsKept();
    // What Ben typed waits for his own send.
    expect([spooled(dataDir).length, unheld()]).toEqual([1, []]);
  });

  it("keeps none when it can't read whose is kept by then", async () => {
    let locked = false;
    const outcome = await renewing(
      "a send",
      asRenewed(async () => {
        await alone("off", ownClock());
        await bensAllow();
        locked = true;
      }),
      { read: async () => (locked ? { status: "unreadable" } : backend("capture", {}).read()) },
    );
    expect(outcome).toBe("locked");
    bensIsKept();
    expect(unheld()).toEqual([]);
  });

  it("keeps none once an off has ended the sign-in", async () => {
    const outcome = await renewing(
      "a send",
      asRenewed(async () => {
        lockGoesStale();
        await alone("off", ownClock());
      }),
    );
    expect(outcome).toBe("locked");
    expect([kept.has("capture"), signedIn(dataDir), unheld()]).toEqual([false, false, []]);
  });

  it("keeps the renewed sign-in when only the lock is another's, and sends nothing", async () => {
    const outcome = await renewing(
      "a send",
      asRenewed(() => {
        lockGoesStale();
        expect(takeLock(dataDir, Date.now(), LOCK_FILE)).toBeDefined();
      }),
    );
    expect(outcome).toBe("locked");
    const { refreshToken } = JSON.parse(kept.get("capture") ?? "{}");
    expect(refreshToken).toBe(server.issued.at(-1)?.refreshToken);
    expect([liveIn("capture"), spooled(dataDir).length, server.kept.size]).toEqual([true, 1, 0]);
  });

  /** A keychain write that takes so long that `meanwhile` runs whole, and then lands. */
  const landsAfter = (slot: Slot, meanwhile: () => Promise<void>): Partial<Backend> => ({
    write: async (record) => {
      await meanwhile();
      kept.set(slot, record);
      return true;
    },
  });
  const adasOffThenBens = async (): Promise<void> => {
    await alone("off", ownClock());
    await bensAllow();
  };
  it.each([
    ["a send", "locked"],
    ["a forget", "unavailable"],
    ["an off", { taken: 0, incomplete: true }],
  ])("takes its sign-in out again when it lands over the next person's: %s", async (what, stop) => {
    const outcome = await renewing(what, fetch, landsAfter("capture", adasOffThenBens));
    expect(stopOf(outcome)).toEqual(stop);
    expect([kept.has("capture"), on().capture, signedIn(dataDir)]).toEqual([false, false, false]);
    // Only Ben's is live, which the write went over: he signs in again.
    expect(live()).toEqual([server.issued.at(-1)?.refreshToken]);
    const before = server.kept.size;
    const store = storesWith()("capture");
    expect(await runSender({ dataDir, store, origin: server.origin })).toBe("off");
    expect(server.kept.size).toBe(before);
    expect(await alone("allow")).toContain("Auto capture (Beta) is on.");
    expect([liveIn("capture"), spooled(dataDir).length]).toEqual([true, 0]);
  });

  /** The look at what is kept, once renewed, takes so long that `meanwhile` runs whole. */
  const looksBefore = (meanwhile: () => Promise<void>): [Fetch, Partial<Backend>] => {
    let next = false;
    const system: Partial<Backend> = {
      read: async () => {
        const found = await backend("capture", {}).read();
        if (next) {
          next = false;
          await meanwhile();
        }
        return found;
      },
    };
    return [
      asRenewed(() => {
        next = true;
      }),
      system,
    ];
  };
  it.each([
    ["a send", "locked"],
    ["a forget", "unavailable"],
    ["an off", { taken: 0, incomplete: true }],
  ])("keeps none over a sign-in made while it looked at what is kept: %s", async (what, stop) => {
    const outcome = await renewing(what, ...looksBefore(adasOffThenBens));
    expect(stopOf(outcome)).toEqual(stop);
    bensIsKept();
    expect([spooled(dataDir).length, unheld()]).toEqual([1, []]);
  });

  it.each(["a send", "a forget", "an off"])(
    "keeps none over a sign-in made while it looked, with none noted as it began: %s",
    async (what) => {
      const [fetchFn, system] = looksBefore(adasOffThenBens);
      await renewing(what, fetchFn, system, { unnoted: true });
      bensIsKept();
      expect(unheld()).toEqual([]);
    },
  );

  it.each(["a send", "a forget"])(
    "notes no sign-in that nothing noted, renewing it: %s",
    async (what) => {
      await renewing(what, fetch, {}, { unnoted: true });
      expect([kept.has("capture"), signedIn(dataDir)]).toEqual([true, false]);
      const opened = server.authorizeUrls.length;
      await allowOne("allow", ADAS, "100");
      expect(server.authorizeUrls.length).toBe(opened + 1);
    },
  );

  /** An off, as far as deleting what is kept: it holds the lock, and is yet to delete the note. */
  const offPartWay = (slot: "capture" | "recall") => async (): Promise<void> => {
    const lock = slot === "capture" ? LOCK_FILE : RECALL_LOCK;
    const old = new Date(Date.now() - LOCK_STALE_MS - 1000);
    utimesSync(join(dataDir, lock), old, old);
    expect(takeLock(dataDir, Date.now(), lock)).toBeDefined();
    if (slot === "recall") setRecall(dataDir, false);
    else writeFileSync(join(dataDir, OFF_FILE), "");
    kept.delete(slot);
  };
  it.each(["a send", "a forget"])(
    "leaves no ended sign-in for `allow` to find: %s",
    async (what) => {
      const outcome = await renewing(what, ...looksBefore(offPartWay("capture")));
      // The off holds the lock by then, so the spool is left to it.
      expect(stopOf(outcome)).toBe(what === "a send" ? "locked" : "signed-out");
      expect([kept.has("capture"), signedIn(dataDir), live()]).toEqual([false, false, []]);
    },
  );

  it("leaves no ended sign-in for `recall allow` to find", async () => {
    await allowOne("recall allow", ADAS, "100");
    const store = storesWith({ "recall:write": offPartWay("recall") })("recall");
    const later = Date.now() + HOUR_LATER;
    expect(await refreshRecall({ dataDir, store, now: () => later })).toBe("off");
    const noted = existsSync(join(dataDir, RECALL_SIGNED_IN_FILE));
    expect([kept.has("recall"), noted, live()]).toEqual([false, false, []]);
  });

  it.each([
    { use: "capture", allow: "allow", lock: LOCK_FILE, file: SIGNED_IN_FILE },
    { use: "recall", allow: "recall allow", lock: RECALL_LOCK, file: RECALL_SIGNED_IN_FILE },
  ] as const)("an `allow` for $use that loses its lock leaves nothing it ended", async (each) => {
    const { use, allow, lock, file } = each;
    const storeOf = storesWith({
      [`${use}:write`]: async () => {
        const old = new Date(Date.now() - LOCK_STALE_MS - 1000);
        utimesSync(join(dataDir, lock), old, old);
        expect(takeLock(dataDir, Date.now(), lock)).toBeDefined();
      },
    });
    const said = await allowOne(allow, ADAS, "100", storeOf);
    expect(said).toContain("Another session is using the sign-in. Run");
    expect([kept.has(use), existsSync(join(dataDir, file)), live()]).toEqual([false, false, []]);
  });

  it("leaves the next person's sign-in when that is what it finds", async () => {
    const outcome = await renewing("a send", fetch, {
      write: async (record) => {
        kept.set("capture", record);
        await adasOffThenBens();
        return true;
      },
    });
    expect(outcome).toBe("locked");
    bensIsKept();
    expect([spooled(dataDir).length, unheld()]).toEqual([1, []]);
  });

  /** Deletes what is kept, and Ben signs in before the deletion returns. */
  const removesBefore: Partial<Backend> = {
    remove: async () => {
      kept.delete("capture");
      await bensAllow();
    },
  };
  it("leaves the sign-in made as it takes its own out", async () => {
    const outcome = await renewing("a send", fetch, {
      ...landsAfter("capture", adasOffThenBens),
      ...removesBefore,
    });
    expect(outcome).toBe("locked");
    bensIsKept();
  });

  it("leaves the sign-in made as it deletes one it has ended", async () => {
    const [fetchFn, system] = looksBefore(offPartWay("capture"));
    expect(await renewing("a send", fetchFn, { ...system, ...removesBefore })).toBe("locked");
    bensIsKept();
    expect(unheld()).toEqual([]);
  });

  it("deletes nothing it can't read, ends its own and turns capture off", async () => {
    let locked = false;
    const outcome = await renewing("a send", fetch, {
      ...landsAfter("capture", async () => {
        await adasOffThenBens();
        locked = true;
      }),
      read: async () => (locked ? { status: "unreadable" } : backend("capture", {}).read()),
    });
    expect(outcome).toBe("locked");
    expect([kept.has("capture"), on().capture, signedIn(dataDir)]).toEqual([true, false, false]);
    expect(live()).toEqual([server.issued.at(-1)?.refreshToken]);
  });

  it.each([
    ["slept through it, and their next send took the lock", undefined],
    ["ran an older version during it, which notes no client", ""],
  ])("signs nobody out who is alone and %s", async (_why, note) => {
    const takenOver = async (): Promise<void> => {
      if (note !== undefined) writeFileSync(join(dataDir, SIGNED_IN_FILE), note);
      lockGoesStale();
      expect(takeLock(dataDir, Date.now(), LOCK_FILE)).toBeDefined();
    };
    const outcome = await renewing("a send", fetch, landsAfter("capture", takenOver));
    expect(outcome).toBe("locked");
    const { refreshToken } = JSON.parse(kept.get("capture") ?? "{}");
    expect(refreshToken).toBe(server.issued.at(-1)?.refreshToken);
    expect([liveIn("capture"), on().capture, signedIn(dataDir)]).toEqual([true, true, true]);
    expect(unheld()).toEqual([]);
  });

  /** The person's own next run has taken `lock`, which went stale as their Mac slept. */
  const nextRunTakes = (lock: string): void => {
    const old = new Date(Date.now() - LOCK_STALE_MS - 1000);
    utimesSync(join(dataDir, lock), old, old);
    expect(takeLock(dataDir, Date.now(), lock)).toBeDefined();
  };

  it.each([
    ["recall", RECALL_LOCK, refreshRecall],
    ["tools", TOOLS_LOCK, renewTools],
  ] as const)(
    "keeps %s signed in for one person asleep as it is renewed",
    async (slot, lock, renew) => {
      await (slot === "tools" ? setup("", ADAS, "100") : allowOne("recall allow", ADAS, "100"));
      const outcome = await renew({
        dataDir,
        store: storesWith()(slot),
        now: () => Date.now() + HOUR_LATER,
        fetch: asRenewed(() => nextRunTakes(lock)),
      });
      expect([outcome, liveIn(slot), unheld()]).toEqual(["refreshed", true, []]);
    },
  );

  it.each([
    ["recall", RECALL_LOCK, refreshRecall],
    ["tools", TOOLS_LOCK, renewTools],
  ] as const)("keeps no renewed %s sign-in over one it can't read", async (slot, lock, renew) => {
    await (slot === "tools" ? setup("", ADAS, "100") : allowOne("recall allow", ADAS, "100"));
    let theirs: string | undefined;
    const store = new GrantStore(dataDir, {
      slot,
      system: {
        ...backend(slot, {}),
        read: async () =>
          theirs === undefined ? backend(slot, {}).read() : { status: "unreadable" },
      },
    });
    const outcome = await renew({
      dataDir,
      store,
      now: () => Date.now() + HOUR_LATER,
      fetch: asRenewed(async () => {
        const old = new Date(Date.now() - LOCK_STALE_MS - 1000);
        utimesSync(join(dataDir, lock), old, old);
        if (slot === "recall") await alone("recall off", ownClock());
        await (slot === "tools" ? setup("", BENS, "200") : allowOne("recall allow", BENS, "200"));
        theirs = kept.get(slot);
      }),
    });
    expect([outcome, kept.get(slot) === theirs, liveIn(slot)]).toEqual(["replaced", true, true]);
    expect(unheld()).toEqual([]);
  });

  it("keeps none after an off from another data folder, once the lock is lost", async () => {
    await renewing(
      "a send",
      asRenewed(() => {
        kept.delete("capture");
        nextRunTakes(LOCK_FILE);
      }),
    );
    expect([kept.has("capture"), unheld()]).toEqual([false, []]);
  });

  it("keeps a send's sign-in for one person who wakes to a locked keychain", async () => {
    let locked = false;
    const outcome = await renewing(
      "a send",
      asRenewed(() => {
        nextRunTakes(LOCK_FILE);
        locked = true;
      }),
      { read: async () => (locked ? { status: "unreadable" } : backend("capture", {}).read()) },
    );
    expect(outcome).toBe("locked");
    expect([liveIn("capture"), on().capture, signedIn(dataDir)]).toEqual([true, true, true]);
    expect(unheld()).toEqual([]);
  });

  it.each(["allow", "recall allow"])(
    "opens the page again after `%s` ended one the keychain kept",
    async (allow) => {
      const slot = allow === "allow" ? "capture" : "recall";
      const storeOf = (each: Slot): GrantStore =>
        new GrantStore(dataDir, {
          slot: each,
          system: {
            ...backend(each, {}),
            // Kept, though the answer that said so was lost.
            write: async (record) => {
              kept.set(each, record);
              return each !== slot;
            },
          },
        });
      const said = await allowOne(allow, ADAS, "100", storeOf);
      expect(said).toContain("Your keychain didn't keep the sign-in");
      expect([kept.has(slot), live()]).toEqual([false, []]);
      const pages = server.authorizeUrls.length;
      expect(await allowOne(allow, ADAS, "100")).toContain(" is on.");
      expect([server.authorizeUrls.length, liveIn(slot)]).toEqual([pages + 1, true]);
    },
  );

  it("leaves none of a setup's sign-ins that it ended, asleep as it kept them", async () => {
    await setup("", ADAS, "100");
    const storeOf = storesWith({ "capture:write": async () => nextRunTakes(LOCK_FILE) });
    expect(await setup("", ADAS, "100", { storeOf })).toContain("You are signed out");
    expect([[...kept.keys()], live()]).toEqual([[], []]);
  });

  it.each([
    { use: "capture", allow: "allow", lock: LOCK_FILE },
    { use: "recall", allow: "recall allow", lock: RECALL_LOCK },
  ] as const)("an `allow` for $use that lands over the next person's", async (each) => {
    const { use, allow, lock } = each;
    let bensToken: string | undefined;
    const storeOf = storesWith({
      [`${use}:write`]: async () => {
        const old = new Date(Date.now() - LOCK_STALE_MS - 1000);
        utimesSync(join(dataDir, lock), old, old);
        expect(await allowOne(allow, BENS, "200")).toContain(" is on.");
        bensToken = server.issued.at(-1)?.refreshToken;
      },
    });
    const said = await allowOne(allow, ADAS, "100", storeOf);
    expect(said).toContain("Another session is using the sign-in. Run");
    const noted = use === "capture" ? SIGNED_IN_FILE : RECALL_SIGNED_IN_FILE;
    expect([kept.has(use), existsSync(join(dataDir, noted))]).toEqual([false, false]);
    if (use === "capture") expect(on().capture).toBe(false);
    expect(live()).toEqual([bensToken]);
  });

  it("recall's renewal that lands over the next person's", async () => {
    await allowOne("recall allow", ADAS, "100");
    const store = storesWith({
      "recall:write": async () => {
        await alone("recall off", ownClock());
        const old = new Date(Date.now() - LOCK_STALE_MS - 1000);
        utimesSync(join(dataDir, RECALL_LOCK), old, old);
        await allowOne("recall allow", BENS, "200");
      },
    })("recall");
    const later = Date.now() + HOUR_LATER;
    expect(await refreshRecall({ dataDir, store, now: () => later })).toBe("replaced");
    expect([kept.has("recall"), existsSync(join(dataDir, RECALL_SIGNED_IN_FILE))]).toEqual([
      false,
      false,
    ]);
    expect(live()).toEqual([server.issued.at(-1)?.refreshToken]);
  });

  it("deletes a sign-in and leaves the next person's noted", async () => {
    await allowOne("allow", ADAS, "100");
    const lock = takeLock(dataDir, Date.now(), LOCK_FILE);
    const store = storesWith({ "capture:read": atNth(1, bensAllow) })("capture");
    expect(await store.removeSurely(Date.now(), () => lock?.held() === true)).toBe(false);
    bensIsKept();
  });

  it.each([
    ["a send", "half typed", '{"on":true,"deny":["/work/clien'],
    ["a send", "gone", undefined],
    ["a send", "edited to say off", '{"on":false}'],
    ["a forget", "half typed", '{"on":true,"deny":["/work/clien'],
    ["a forget", "gone", undefined],
    ["a forget", "edited to say off", '{"on":false}'],
  ])("%s signs nobody out for a controls file that is %s", async (what, _, text) => {
    const path = join(dataDir, CONFIG_FILE);
    let good = "";
    const outcome = await renewing(
      what,
      asRenewed(() => {
        good = readFileSync(path, "utf8");
        if (text === undefined) rmSync(path);
        else writeFileSync(path, text);
      }),
    );
    if (what === "a send") expect([outcome, server.kept.size]).toEqual(["off", 0]);
    writeFileSync(path, good);
    expect([liveIn("capture"), signedIn(dataDir), on().capture]).toEqual([true, true, true]);
    expect(unheld()).toEqual([]);
  });
});

describe("the tools' token with no mark of setup's", () => {
  it.each(["the data folder", "the mark"])(
    "is given to no window once %s is gone",
    async (what) => {
      await setup("", ADAS, "100");
      rmSync(what === "the mark" ? join(dataDir, SINCE_FILE) : dataDir, { recursive: true });
      if (what === "the mark") ownTools(dataDir);
      for (const pid of ["100", "200"])
        expect(await helper(pid)).toEqual({ Authorization: "Bearer signed-out" });
    },
  );
});

describe("an off with the keychain locked", () => {
  const locked = (slot: Slot): GrantStore =>
    new GrantStore(dataDir, {
      slot,
      system: {
        ...backend(slot, {}),
        read: async () => ({ status: "unreadable" }),
        remove: async () => {},
      },
    });
  const cases = [
    { use: "capture", allow: "allow", off: "off", noted: SIGNED_IN_FILE },
    { use: "recall", allow: "recall allow", off: "recall off", noted: RECALL_SIGNED_IN_FILE },
  ] as const;

  /** A keychain that answers, but whose delete runs past its time and changes nothing. */
  const timedOut = (slot: Slot): GrantStore =>
    new GrantStore(dataDir, {
      slot,
      system: { ...backend(slot, {}), remove: async () => {} },
    });
  const faults = [
    { fault: "locked", storeOf: locked },
    { fault: "timing out", storeOf: timedOut },
  ];
  const both = cases.flatMap((use) => faults.map((fault) => ({ ...use, ...fault })));

  it.each(both)("opens the page at $allow after an off with the keychain $fault", async (each) => {
    const { use, allow, off, noted, storeOf } = each;
    await alone(allow);
    const said = await alone(off, { storeOf, ...ownClock() });
    expect(said).toContain("so the sign-in couldn't be deleted.");
    expect(said).not.toMatch(/signed out|deleted here/);
    // Still kept, and no version's hooks use it: the released one reads no record of the off.
    expect([kept.has(use), existsSync(join(dataDir, noted))]).toEqual([true, false]);
    const opened = server.authorizeUrls.length;
    expect(await alone(allow)).toMatch(/(Recall|Auto capture \(Beta\)) is on\./);
    expect(server.authorizeUrls.length).toBe(opened + 1);
    expect([on()[use], existsSync(join(dataDir, noted)), unheld()]).toEqual([true, true, []]);
    // The page's sign-in is the one kept now: the next `allow` takes it without asking.
    await alone(allow);
    expect(server.authorizeUrls.length).toBe(opened + 1);
  });

  it.each(both)(
    "ends and deletes it at a second $off, the keychain $fault no more",
    async (each) => {
      const { use, allow, off, storeOf } = each;
      await alone(allow);
      await alone(off, { storeOf, ...ownClock() });
      expect(await alone(off, ownClock())).toMatch(/signed out/);
      expect([kept.has(use), live()]).toEqual([false, []]);
    },
  );

  it.each(both)("stays off at $allow where the page is refused: $fault", async (each) => {
    const { use, allow, off, storeOf } = each;
    await alone(allow);
    await alone(off, { storeOf, ...ownClock() });
    server.sayNo = true;
    expect(await alone(allow)).toContain("You said no in the browser");
    expect(on()[use]).toBe(false);
  });

  it.each(cases)(
    "opens the page at $allow for a sign-in an older version left unnoted",
    async (each) => {
      const { allow } = each;
      await alone(allow);
      // What its off did when the keychain kept the grant.
      await alone(each.off, { storeOf: locked, ...ownClock() });
      rmSync(join(dataDir, `${each.use}-ended`));
      const opened = server.authorizeUrls.length;
      await alone(allow);
      expect(server.authorizeUrls.length).toBe(opened + 1);
    },
  );

  it.each(both)(
    "opens the page at $allow past the old token's hour, after an off with the keychain $fault",
    async (each) => {
      const { use, allow, off, storeOf } = each;
      await alone(allow);
      const old = kept.get(use);
      await alone(off, { storeOf, ...ownClock() });
      const opened = server.authorizeUrls.length;
      const later = Date.now() + 2 * 60 * 60 * 1000;
      await alone(allow, { now: () => later });
      expect(server.authorizeUrls.length).toBe(opened + 1);
      expect(JSON.parse(kept.get(use) ?? "{}").clientId).not.toBe(JSON.parse(old ?? "{}").clientId);
      expect([on()[use], unheld()]).toEqual([true, []]);
    },
  );

  it.each(cases)("opens the page at $allow after an off that got no lock", async (each) => {
    const { use, allow, off } = each;
    await alone(allow);
    const clock = ownClock();
    const locks = [LOCK_FILE, RECALL_LOCK, TOOLS_LOCK].map((name) =>
      takeLock(dataDir, clock.now(), name),
    );
    await alone(off, {
      now: clock.now,
      sleep: async (ms) => {
        await clock.sleep(ms);
        for (const lock of locks) lock?.touch(clock.now());
      },
    });
    for (const lock of locks) lock?.release();
    const opened = server.authorizeUrls.length;
    await alone(allow);
    expect([server.authorizeUrls.length, on()[use]]).toEqual([opened + 1, true]);
  });

  const lost = cases.flatMap((each) =>
    ["the next `allow`", "another run"].map((taker) => ({ ...each, taker })),
  );
  it.each(lost)(
    "keeps none of the old sign-in where a stalled $off lost its lock to $taker",
    async (each) => {
      const { use, allow, off, taker } = each;
      await alone(allow);
      const old = JSON.parse(kept.get(use) ?? "{}").clientId;
      const name = use === "capture" ? LOCK_FILE : RECALL_LOCK;
      const opened = server.authorizeUrls.length;
      const storeOf = storesWith({
        // The off's own look at what is kept: the last read before it ends it.
        [`${use}:read`]: atNth(1, async () => {
          const stale = new Date(Date.now() - LOCK_STALE_MS - 1000);
          utimesSync(join(dataDir, name), stale, stale);
          if (taker === "another run") takeLock(dataDir, Date.now(), name)?.release();
          else await alone(allow);
        }),
      });
      await alone(off, { storeOf, ...ownClock() });
      if (taker === "another run") await alone(allow);
      expect(server.authorizeUrls.length).toBeGreaterThan(opened);
      expect(JSON.parse(kept.get(use) ?? "{}").clientId).not.toBe(old);
    },
  );

  // A command that runs past its time is killed where it stands, the drop's requests included.
  it("has recorded a capture off before it takes back what waits", async () => {
    await alone("allow");
    type(ADAS, "100");
    const store = storesWith()("capture");
    await runSender({ dataDir, store, origin: server.origin, home: join(root, "home") });
    const recorded: boolean[] = [];
    await runCommand(["off"], {
      dataDir,
      session: undefined,
      store,
      origin: server.origin,
      fetch: async (input, init) => {
        if (String(input).endsWith(FORGET_PATH)) recorded.push(store.ended());
        return fetch(input, init);
      },
    });
    expect(recorded).toEqual([true]);
  });

  it.each(faults)(
    "gives the memory tools no token after a setup off with the keychain $fault",
    async ({ storeOf }) => {
      await setup("", ADAS, "100");
      expect((await helper("100")).Authorization).not.toBe("Bearer signed-out");
      const said = await setup("off", ADAS, "100", { storeOf, ...ownClock() });
      expect(said).toContain("still signed in");
      expect(said).not.toContain("The memory tools are signed out.");
      expect(await helper("100")).toEqual({ Authorization: "Bearer signed-out" });
      await setup("", ADAS, "100");
      expect((await helper("100")).Authorization).not.toBe("Bearer signed-out");
    },
  );

  it.each([
    ["off", "Auto capture is off. Nothing waiting here was sent."],
    ["recall off", "Recall is off."],
    ["setup off", "The memory tools may still be signed in."],
  ])("claims no sign-in for someone who never signed in: %s", async (words, stands) => {
    // Linux with secret-tool, and no keyring to answer it.
    const storeOf = (slot: Slot) =>
      new GrantStore(dataDir, {
        slot,
        system: secretService(
          async () => ({ code: 1, stdout: "", stderr: "Cannot autolaunch D-Bus" }),
          "/usr/bin/secret-tool",
        ),
      });
    const said =
      words === "setup off"
        ? await setup("off", ADAS, "100", { storeOf })
        : await alone(words, { storeOf });
    const again = { off: "/metaphor:capture off", "recall off": "/metaphor:capture recall off" };
    expect(said).toContain(
      `${stands} Your keychain couldn't be opened, so Metaphor can't tell whether a sign-in is still kept in it. If it is locked, unlock it, then run ${Reflect.get(again, words) ?? "/metaphor:setup off"} again.`,
    );
    expect(said).not.toContain("couldn't be deleted");
  });

  it("isn't said to have ended a sign-in it couldn't read as it began", async () => {
    await alone("recall allow");
    let asked = 0;
    const real = backend("recall", {});
    const opens: Backend = {
      ...real,
      read: async () => (asked++ === 0 ? { status: "unreadable" } : real.read()),
    };
    const said = await alone("recall off", {
      storeOf: (slot) =>
        slot === "recall" ? new GrantStore(dataDir, { slot, system: opens }) : storesWith()(slot),
    });
    expect(said).toContain("Metaphor couldn't confirm the sign-in ended.");
    expect(kept.has("recall")).toBe(false);
  });
});
