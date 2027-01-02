// Sign-ins a setup was given and never kept (src/aside.ts). Wherever a setup dies or loses the
// network, the next setup or off ends every sign-in the server gave it.

import { spawnSync } from "node:child_process";
import {
  chmodSync,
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
import { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ASIDE_BUSY_MS, asideLeft, endAside } from "../src/aside.ts";
import { UNCONFIRMED } from "../src/command.ts";
import { commandOutput } from "../src/controls.ts";
import { agentSetup, CLAUDE_CODE, useHost } from "../src/host.ts";
import type { Fetch } from "../src/http.ts";
import { connectAll } from "../src/one-allow.ts";
import type { SessionId } from "../src/payload.ts";
import { printAnswer } from "../src/print.ts";
import { takeLock } from "../src/sender.ts";
import { runSetupCommand } from "../src/setup-command.ts";
import { GrantStore, MAX_GRANT_AGE_MS, type Slot } from "../src/token-store.ts";
import { browser, type FakeServer, fakeServer } from "./fake-server.ts";

const SLOTS: readonly Slot[] = ["tools", "recall", "capture"];
/** The number of a process that has ended. */
const GONE = spawnSync(process.execPath, ["-e", ""]).pid;

let dataDir: string;
let server: FakeServer;

beforeEach(async () => {
  useHost({ ...CLAUDE_CODE, agentStarted: () => Date.now() + 1000 });
  dataDir = join(realpathSync(mkdtempSync(join(tmpdir(), "plugin-aside-"))), "data");
  mkdirSync(dataDir, { mode: 0o700 });
  server = await fakeServer();
});
afterEach(async () => {
  useHost(CLAUDE_CODE);
  chmodSync(dataDir, 0o700);
  await server.close();
  rmSync(join(dataDir, ".."), { recursive: true, force: true });
});

const storeOf = (slot: Slot) => new GrantStore(dataDir, { system: undefined, slot });
const real = globalThis.fetch;
const local: Fetch = async (input, init) => {
  if (new URL(String(input)).hostname !== "127.0.0.1") throw new Error("only localhost");
  return real(input, init);
};
/** Moves on at each look, so a wait for a lock nobody can take is a few polls. */
const hurried = () => {
  let at = Date.now();
  return () => {
    at += 5_000;
    return at;
  };
};
const asides = () => readdirSync(dataDir).filter((name) => name.startsWith("aside-"));
const notes = () => asides().filter((name) => name.endsWith(".json"));
/** The sign-ins the server gave that still work. */
const live = () =>
  server.issued
    .map(({ refreshToken }) => refreshToken)
    .filter((token) => !server.revoked.includes(token) && !server.spent.includes(token));
const kept = async () => {
  const found = await Promise.all(SLOTS.map((slot) => storeOf(slot).read(Date.now())));
  return found.flatMap((grant) => (grant === undefined ? [] : [grant.refreshToken]));
};
const connect = (fetchFn: Fetch) =>
  connectAll(dataDir, { origin: server.origin, open: browser(), storeOf, fetch: fetchFn });
const answer = (words: readonly string[] = [], fetchFn: Fetch = local, now = Date.now) =>
  runSetupCommand(words, {
    dataDir,
    session: "11111111-1111-4111-8111-111111111111" as SessionId,
    storeOf,
    env: { CLAUDE_PLUGIN_DATA: dataDir },
    origin: server.origin,
    open: browser(),
    fetch: fetchFn,
    now,
    startRefresh: () => {},
  });

/** Setup's command, its answer printed as the program does. */
async function setup(...given: Parameters<typeof answer>): Promise<string> {
  let said = "";
  const out = new Writable({
    write(chunk, _encoding, done) {
      said += String(chunk);
      done();
    },
  });
  await printAnswer(() => answer(...given), out);
  return said;
}

/**
 * Runs a setup that stops for good just before its request number `at`, or once the server has
 * answered it. False if it got to the end.
 */
async function killedAt(at: number, answered = false): Promise<boolean> {
  let asked = 0;
  const stopped = new Promise<"stopped">((resolve) => {
    void connect(async (input, init) => {
      asked += 1;
      if (asked < at) return local(input, init);
      if (answered) await local(input, init);
      resolve("stopped");
      return new Promise<Response>(() => {});
    }).then(
      () => resolve("done" as "stopped"),
      () => {},
    );
  });
  if ((await stopped) !== "stopped") return false;
  for (const name of notes()) {
    const path = join(dataDir, name);
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), pid: GONE }));
  }
  // Its locks go with it.
  for (const name of readdirSync(dataDir).filter((each) => each.endsWith(".lock"))) {
    rmSync(join(dataDir, name));
  }
  return true;
}

describe.each([
  ["off", ["off"]],
  ["setup", []],
] as const)("the next %s", (_what, words) => {
  it("ends all that a setup killed before any of its requests left live", async () => {
    // Over an earlier sign-in, so it is also killed with all three new ones waiting.
    let most = 0;
    await setup();
    for (let at = 1; await killedAt(at); at += 1) {
      most = Math.max(most, notes().length);
      await setup(words);
      expect((await kept()).length, `request ${at}`).toBe(words.length === 0 ? 3 : 0);
      expect(live().toSorted(), `request ${at}`).toEqual((await kept()).toSorted());
      expect(asides(), `request ${at}`).toEqual([]);
      await setup();
    }
    expect(most).toBe(3);
  });

  it("ends all that a setup which lost the network left live", async () => {
    let swaps = 0;
    const failed = connect(async (input, init) => {
      if (String(input).endsWith("/token")) swaps += 1;
      if (swaps > 2) throw new TypeError("fetch failed");
      return local(input, init);
    });
    await expect(failed).rejects.toThrow("network");
    expect(live()).toHaveLength(2);
    await setup(words);
    expect(live().toSorted()).toEqual((await kept()).toSorted());
    expect(asides()).toEqual([]);
  });
});

it("nothing stays aside after a setup that worked, or one the server refused part way", async () => {
  await setup();
  expect([asides(), live().length]).toEqual([[], 3]);
  server.refuseSwap = 6;
  await expect(connect(local)).rejects.toThrow("exchange-refused");
  expect([asides(), live().length]).toEqual([[], 3]);
});

it("a sign-in that was kept is never ended by the note left beside it", async () => {
  // Killed between keeping the three and taking them from where they waited.
  const { tools } = await connect(local);
  if (tools === undefined) throw new Error("no tools grant");
  const id = "0".repeat(32);
  writeFileSync(join(dataDir, `aside-tools-${id}.grant`), JSON.stringify(tools));
  const note = { client: tools.clientId, pid: GONE, at: Date.now() };
  writeFileSync(join(dataDir, `aside-tools-${id}.json`), JSON.stringify(note));
  const { endAside } = await import("../src/aside.ts");
  expect(await endAside(storeOf("tools"), Date.now(), { fetch: local })).toBe(true);
  expect([asides(), live().length]).toEqual([[], 3]);
});

describe("a sign-in the server gave whose answer never came", () => {
  /** Setup's swap number `at` is answered, and the answer is lost: recall's is the second. */
  const losing = (at = 2): Fetch => {
    let swaps = 0;
    return async (input, init) => {
      const answer = await local(input, init);
      if (!String(input).endsWith("/token")) return answer;
      swaps += 1;
      if (swaps === at) throw new TypeError("fetch failed");
      return answer;
    };
  };
  const OLD_ONE = "Metaphor couldn't confirm it ended the last sign-in for auto recall.";

  it.each([
    ["off", ["off"], UNCONFIRMED],
    ["setup", [], OLD_ONE],
  ] as const)("is told by the next %s, once", async (_what, words, told) => {
    await setup([], losing());
    expect(live()).toHaveLength(1);
    expect((await setup(words)).split(told).length - 1).toBe(1);
    expect(asides()).toEqual([]);
    expect(await setup(words)).not.toContain(told);
  });

  it("is told after a kill at any answer", async () => {
    for (let at = 1; await killedAt(at, true); at += 1) {
      const said = await setup(["off"]);
      expect(live().length === 0 || said.includes(UNCONFIRMED), `request ${at}`).toBe(true);
      expect(asides(), `request ${at}`).toEqual([]);
      // What was told is over with.
      for (const token of live()) server.revoked.push(token);
    }
  });

  it.each([
    ["off", ["off"]],
    ["setup", []],
  ] as const)("waits to be told where the %s never got its answer out", async (_what, words) => {
    await setup([], losing());
    await answer(words);
    expect(await setup(["off"])).toContain(UNCONFIRMED);
  });

  it("waits to be told where the off finds the sign-in busy, and says that instead", async () => {
    await setup();
    await setup([], losing(1));
    const lock = takeLock(dataDir, Date.now(), "tools.lock");
    expect(await setup(["off"], local, hurried())).not.toContain(UNCONFIRMED);
    lock?.release();
    expect(await setup(["off"])).toContain(UNCONFIRMED);
  });

  it("is told beside what the agent itself may hold", async () => {
    const own = { ...agentSetup(), oldAlways: true as const };
    useHost({ ...CLAUDE_CODE, agentStarted: () => Date.now() + 1000, setup: own });
    await setup([], async (input, init) => {
      const given = await local(input, init);
      if (String(input).endsWith("/token")) throw new TypeError("fetch failed");
      return given;
    });
    const said = await setup(["off"]);
    expect(said).toContain(own.oldMayServe);
    expect(said).toContain(UNCONFIRMED);
  });

  it("waits to be told while the next setup fails", async () => {
    await setup([], losing());
    await expect(
      connectAll(dataDir, {
        origin: server.origin,
        open: async () => {
          throw new Error("no browser");
        },
        storeOf,
        fetch: local,
      }),
    ).rejects.toThrow("no browser");
    expect(await setup()).toContain(OLD_ONE);
  });

  it.each([500, 200])("counts an answer of %i that gives nothing to end", async (status) => {
    let swaps = 0;
    await setup([], async (input, init) => {
      if (String(input).endsWith("/token")) swaps += 1;
      if (swaps === 1 && String(input).endsWith("/token")) return new Response("{", { status });
      return local(input, init);
    });
    expect(await setup(["off"])).toContain(UNCONFIRMED);
  });

  it.each([
    ["one that came, and was ended or kept since", () => ({ asked: undefined })],
    ["one that was kept in the end", (client: string) => ({ client })],
    ["one that has run out", () => ({ at: Date.now() - MAX_GRANT_AGE_MS - 1 })],
  ])("is not told of %s", async (_what, changed) => {
    const { recall } = await connect(local);
    const id = "2".repeat(32);
    const note = { client: "another", pid: GONE, at: Date.now(), asked: true };
    const said = { ...note, ...changed(recall?.clientId ?? "") };
    writeFileSync(join(dataDir, `aside-recall-${id}.json`), JSON.stringify(said));
    expect(await setup(["off"])).not.toContain(UNCONFIRMED);
    expect(asides()).toEqual([]);
  });

  it("is marked as asked only until its answer is kept aside", async () => {
    await killedAt(5);
    const asked = notes().map((name) => {
      const note: unknown = JSON.parse(readFileSync(join(dataDir, name), "utf8"));
      return [name.split("-")[1], Reflect.get(Object(note), "asked")];
    });
    expect(new Map(asked as [string, unknown][])).toEqual(
      new Map([
        ["tools", undefined],
        ["recall", undefined],
        ["capture", true],
      ]),
    );
  });

  it("is not told where the server gave none", async () => {
    server.refuseSwap = 2;
    await setup();
    expect(asides()).toEqual([]);
    expect(await setup(["off"])).not.toContain(UNCONFIRMED);
  });
});

it("a setup that works says so of those it still can't end", async () => {
  const unending: Fetch = async (input, init) =>
    String(input).endsWith("/revoke") ? new Response(null, { status: 503 }) : local(input, init);
  server.refuseSwap = 3;
  await setup([], unending);
  expect(live()).toHaveLength(2);
  expect(await setup([], unending)).toContain(
    "Metaphor couldn't confirm it ended the last sign-in for the memory tools and auto recall.",
  );
});

it("an off says so while a program with the number of a setup that is gone runs", async () => {
  await killedAt(5);
  for (const name of notes()) {
    const path = join(dataDir, name);
    const note = JSON.parse(readFileSync(path, "utf8"));
    writeFileSync(path, JSON.stringify({ ...note, pid: process.ppid }));
  }
  expect((await setup(["off"])).split(UNCONFIRMED).length - 1).toBe(3);
  expect([notes().length, live().length]).toEqual([3, 2]);
});

describe("a setup still under way in another window", () => {
  it("is left alone, until an hour has passed", async () => {
    let go = (): void => {};
    let reached = (): void => {};
    const waits = new Promise<void>((resolve) => {
      go = resolve;
    });
    const third = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let swaps = 0;
    const under = connect(async (input, init) => {
      if (String(input).endsWith("/token")) swaps += 1;
      if (swaps === 3) {
        reached();
        await waits;
      }
      return local(input, init);
    });
    await third;
    expect(notes()).toHaveLength(3);
    await setup(["off"]);
    expect([notes().length, live().length]).toEqual([3, 2]);
    go();
    await under;
    expect([asides(), live().length]).toEqual([[], 3]);
  });

  it("no longer counts once an hour has passed", async () => {
    const { capture } = await connect(local);
    if (capture === undefined) throw new Error("no grant");
    await setup(["off"]);
    const other = await fetchGrant();
    const id = "1".repeat(32);
    writeFileSync(join(dataDir, `aside-capture-${id}.grant`), JSON.stringify(other));
    const at = Date.now() - ASIDE_BUSY_MS - 1;
    const note = { client: other.clientId, pid: process.pid, at };
    writeFileSync(join(dataDir, `aside-capture-${id}.json`), JSON.stringify(note));
    await setup(["off"]);
    expect([asides(), live()]).toEqual([[], []]);
  });
});

/** A sign-in the server gave that nothing here holds. */
async function fetchGrant() {
  const { signIn } = await import("../src/oauth.ts");
  return signIn({ origin: server.origin, open: browser(), fetch: local });
}

describe("in a folder that can't be written, with the server down", () => {
  const down: Fetch = async () => new Response(null, { status: 503 });
  const command = async (...words: string[]) => {
    const argv = ["--data", dataDir, "--", ...words];
    const store = (_: string, slot: Slot) => storeOf(slot);
    return commandOutput(argv, { CLAUDE_PLUGIN_DATA: dataDir }, store, hurried());
  };
  beforeEach(async () => {
    await setup();
    vi.stubGlobal("fetch", down);
    chmodSync(dataDir, 0o500);
    // Each look for a lock comes at once: none can be made here.
    const wait = globalThis.setTimeout;
    const soon = (run: (...given: unknown[]) => void, ms = 0, ...given: unknown[]) =>
      wait(run, ms <= 1_000 ? 0 : ms, ...given);
    vi.spyOn(globalThis, "setTimeout").mockImplementation(soon as typeof setTimeout);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("each off says what may still be signed in, the second one too", async () => {
    for (let time = 0; time < 2; time += 1) {
      const said = await setup(["off"], down, hurried());
      expect(said.split(UNCONFIRMED).length - 1, said).toBe(3);
    }
  });

  it.each(["off", "recall off", "everything off"])("so does `%s`", async (words) => {
    for (let time = 0; time < 2; time += 1) {
      const said = await command(...words.split(" "));
      expect(said).toContain("Metaphor failed before it finished.");
      expect(said.split(UNCONFIRMED).length - 1, said).toBe(1);
    }
  });

  it("says so of capture though recall's was confirmed", async () => {
    let revokes = 0;
    vi.stubGlobal("fetch", (async (input) => {
      if (String(input).endsWith("/revoke")) revokes += 1;
      return new Response(null, { status: revokes === 1 ? 200 : 503 });
    }) satisfies Fetch);
    expect(await command("everything", "off")).toContain(UNCONFIRMED);
    expect(revokes).toBe(2);
  });

  it("says nothing of it once the server confirms", async () => {
    vi.stubGlobal("fetch", local);
    chmodSync(dataDir, 0o700);
    await setup(["off"]);
    chmodSync(dataDir, 0o500);
    expect(await setup(["off"], local, hurried())).not.toContain(UNCONFIRMED);
  });
});

it("an off says so when the server can't confirm it, and keeps no token", async () => {
  // With no earlier sign-in, and before its third grant.
  await killedAt(5);
  expect(notes()).toHaveLength(3);
  const down: Fetch = async () => new Response(null, { status: 503 });
  const said = await setup(["off"], down);
  expect(said.split(UNCONFIRMED).length - 1).toBe(3);
  expect(asides()).toEqual([]);
});

describe("what can't be read counts as unsure", () => {
  const name = `aside-tools-${"a".repeat(32)}.json`;

  it("a note, which stays until it is said", async () => {
    writeFileSync(join(dataDir, name), "{");
    expect(await endAside(storeOf("tools"), Date.now(), { fetch: local })).toBe(false);
    expect(notes()).toEqual([name]);
    expect(await setup(["off"])).toContain(UNCONFIRMED);
    expect(notes()).toEqual([]);
  });

  it("the folder, but not one that isn't there", async () => {
    chmodSync(dataDir, 0o300);
    expect(await endAside(storeOf("tools"), Date.now(), { fetch: local })).toBe(false);
    expect(asideLeft(storeOf("tools"))).toBe(true);
    chmodSync(dataDir, 0o700);
    const none = new GrantStore(join(dataDir, "none"), { system: undefined, slot: "tools" });
    expect(await endAside(none, Date.now(), { fetch: local })).toBe(true);
    expect(asideLeft(none)).toBe(false);
  });
});

it("a setup killed before it prints leaves the next off to say so of the sign-in it replaced", async () => {
  const away: Fetch = async (input, init) => {
    if (String(input).endsWith("/revoke")) throw new TypeError("fetch failed");
    return local(input, init);
  };
  await connect(local);
  // Answered, but never printed.
  await connect(away);
  expect(await setup(["off"])).toContain(UNCONFIRMED);
  expect(await setup(["off"])).not.toContain(UNCONFIRMED);
});

it("an off killed before it prints leaves the next one to say what it couldn't confirm", async () => {
  await connect(local);
  const away: Fetch = async (input, init) => {
    if (String(input).endsWith("/revoke")) throw new TypeError("fetch failed");
    return local(input, init);
  };
  // Answered, but never printed.
  expect(await answer(["off"], away)).toContain(UNCONFIRMED);
  expect(await kept()).toEqual([]);
  expect(await setup(["off"])).toContain(UNCONFIRMED);
  expect(await setup(["off"])).not.toContain(UNCONFIRMED);
});
