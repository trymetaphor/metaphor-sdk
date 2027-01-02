// What is lost without the person asking is said: turns deleted unsent, and a sign-in that ends. And
// nothing that waits is deleted over a file that can't be read for a moment.

import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handle } from "../src/capture.ts";
import { runCommand } from "../src/command.ts";
import { type TurnKey, turnKey } from "../src/keys.ts";
import { droppedLine } from "../src/notice.ts";
import { signIn } from "../src/oauth.ts";
import { keepAll } from "../src/one-allow.ts";
import { promptIdOf, sessionIdOf } from "../src/payload.ts";
import { setRecall } from "../src/recall.ts";
import { refreshRecall } from "../src/refresh.ts";
import { runSender } from "../src/sender.ts";
import { noteSetUp, setupLine } from "../src/setup-line.ts";
import { MAX_SPOOL_AGE_MS, SPOOL_DIR, spool, spooled } from "../src/spool.ts";
import { type Backend, type Grant, GrantStore } from "../src/token-store.ts";
import { browser, capture403, type FakeServer, fakeServer } from "./fake-server.ts";
import { ATTENDED } from "./fixtures.ts";

function known<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("not an ID");
  return value;
}
const SESSION = known(sessionIdOf("11111111-1111-4111-8111-111111111111"));
const turnOf = (n: number) => known(promptIdOf(`3333333${n}-3333-4333-8333-333333333333`));
const HOURS = 60 * 60 * 1000;

let root: string;
let dataDir: string;
let server: FakeServer;
let store: GrantStore;
let clock: number;

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "never-silent-")));
  dataDir = join(root, "data");
  mkdirSync(dataDir, { mode: 0o700 });
  mkdirSync(join(root, "work"));
  server = await fakeServer();
  store = new GrantStore(dataDir, { system: undefined });
  clock = Date.now();
  writeFileSync(join(dataDir, "capture.json"), JSON.stringify({ on: true }));
});

afterEach(async () => {
  await server.close();
  rmSync(root, { recursive: true, force: true });
});

const login = async (into = store, scope?: string): Promise<Grant> => {
  const grant = await signIn({
    origin: server.origin,
    open: browser(),
    ...(scope === undefined ? {} : { scope }),
  });
  await into.write(grant);
  return grant;
};
/** A turn that has waited `age` milliseconds, typed under the sign-in `under`. */
const wait = (n: number, age = 0, under?: string): TurnKey => {
  const key = turnKey(SESSION, turnOf(n), "user");
  spool(dataDir, {
    key,
    role: "user",
    text: `turn ${n}`,
    at: clock,
    ...(under === undefined ? {} : { under }),
  });
  const when = (clock - age) / 1000;
  utimesSync(join(dataDir, SPOOL_DIR, `${key}.json`), when, when);
  return key;
};
const send = (from = store) =>
  runSender({
    dataDir,
    store: from,
    origin: server.origin,
    home: root,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
  });
const say = (text: string) =>
  handle(
    {
      kind: "prompt",
      session: SESSION,
      turn: turnOf(9),
      cwd: join(root, "work"),
      subagent: false,
      text,
    },
    {
      env: { CLAUDE_PLUGIN_DATA: dataDir, ...ATTENDED },
      home: join(root, "home"),
      now: clock,
    },
  );
const command = (word: string, from = store) =>
  runCommand([word], {
    dataDir,
    session: undefined,
    store: from,
    origin: server.origin,
    open: browser(),
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    env: {},
  });

/** A keychain in memory. `onWrite` and `onRemove` run once, as the change is under way. */
function keychain() {
  let kept: string | undefined;
  const hooks: {
    onWrite?: (() => Promise<void>) | undefined;
    onRemove?: (() => Promise<void>) | undefined;
  } = {};
  const system: Backend = {
    kind: "keychain",
    read: async () =>
      kept === undefined ? { status: "missing" } : { status: "kept", record: kept },
    write: async (next) => {
      const run = hooks.onWrite;
      hooks.onWrite = undefined;
      await run?.();
      kept = next;
      return true;
    },
    remove: async () => {
      kept = undefined;
      const run = hooks.onRemove;
      hooks.onRemove = undefined;
      await run?.();
    },
  };
  return { system, hooks };
}

describe("the line about turns deleted unsent", () => {
  it("outlives a sign-in that ends by itself, and the next prompt", async () => {
    await login();
    wait(1, MAX_SPOOL_AGE_MS + HOURS);
    wait(2);
    server.refuseRefresh = true;
    clock += 2 * HOURS;
    expect(await send()).toBe("signed-out");
    say("a prompt typed while signed out");
    expect(droppedLine(dataDir)).toContain("1 captured turn was deleted here");
  });

  it("outlives the server turning capture off, and an allow under the same sign-in", async () => {
    await login();
    wait(1, MAX_SPOOL_AGE_MS + HOURS);
    wait(2);
    server.captureScript.push(() => capture403());
    expect(await send()).toBe("capture-off");
    say("a prompt typed while it is off");
    expect(await command("allow")).toContain("Auto capture (Beta) is on");
    expect(droppedLine(dataDir)).toContain("1 captured turn was deleted here");
  });

  it("is never said to someone who signs in after", async () => {
    await login();
    wait(1, MAX_SPOOL_AGE_MS + HOURS);
    wait(2);
    server.refuseRefresh = true;
    clock += 2 * HOURS;
    expect(await send()).toBe("signed-out");
    server.refuseRefresh = false;
    await command("allow");
    expect(droppedLine(dataDir)).toBeUndefined();
  });

  it("is never said to someone setup signs in", async () => {
    await login();
    wait(1, MAX_SPOOL_AGE_MS + HOURS);
    wait(2);
    expect(droppedLine(dataDir)).toContain("1 captured turn was deleted here");
    const capture = await signIn({ origin: server.origin, open: browser() });
    await keepAll(
      dataDir,
      { capture, tools: capture },
      { storeOf: (slot) => new GrantStore(dataDir, { system: undefined, slot }) },
    );
    expect(droppedLine(dataDir)).toBeUndefined();
  });
});

describe("a controls file caught half saved", () => {
  const half = () => writeFileSync(join(dataDir, "capture.json"), '{"on": true, "deny": [');

  it("stops capture and sending, and deletes nothing that waits", async () => {
    await login();
    const key = wait(1);
    half();
    expect(say("a prompt nobody can say is allowed")).toBe("done");
    expect(await send()).toBe("off");
    expect(spooled(dataDir).map((turn) => turn.key)).toEqual([key]);
    expect(server.kept.size).toBe(0);
  });

  it("ends a run on its way, and deletes nothing that waits", async () => {
    await login();
    const key = wait(1);
    server.captureScript.push(() => {
      half();
      return new Response("", { status: 503 });
    });
    expect(await send()).toBe("off");
    expect(spooled(dataDir).map((turn) => turn.key)).toEqual([key]);
  });

  it("keeps no turn past its days", async () => {
    await login();
    wait(1, MAX_SPOOL_AGE_MS + HOURS);
    half();
    say("a prompt nobody can say is allowed");
    expect(spooled(dataDir)).toEqual([]);
    expect(droppedLine(dataDir)).toContain("1 captured turn was deleted here");
  });

  it("deletes what waits once the person turned capture off", async () => {
    await login();
    wait(1);
    half();
    writeFileSync(join(dataDir, "capture-off"), "");
    say("a prompt typed after the off");
    expect(spooled(dataDir)).toEqual([]);
  });
});

describe("a sign-in that ends with nobody asking", () => {
  it("is said when the sender dies as it removes the grant", async () => {
    const { system, hooks } = keychain();
    const kept = new GrantStore(dataDir, { system });
    await login(kept);
    wait(1);
    server.refuseRefresh = true;
    clock += 2 * HOURS;
    await new Promise<void>((resolve) => {
      hooks.onRemove = () => {
        resolve();
        // The process dies here.
        return new Promise<never>(() => {});
      };
      void send(kept);
    });
    expect(setupLine(dataDir, root)?.line).toContain("signed out of auto capture");
  });

  it("isn't said of the sign-in before once setup has signed someone in", () => {
    for (const file of ["capture-lost", "recall-lost"]) writeFileSync(join(dataDir, file), "");
    expect(setupLine(dataDir, root)?.line).toContain("signed out of auto recall and auto capture");
    noteSetUp(dataDir);
    expect(readdirSync(dataDir)).not.toContain("capture-lost");
    expect(readdirSync(dataDir)).not.toContain("recall-lost");
  });

  it("is said when recall's renewal dies there", async () => {
    const { system, hooks } = keychain();
    const kept = new GrantStore(dataDir, { system, slot: "recall" });
    await login(kept, "memory offline_access");
    setRecall(dataDir, true);
    server.refuseRefresh = true;
    clock += 2 * HOURS;
    await new Promise<void>((resolve) => {
      hooks.onRemove = () => {
        resolve();
        return new Promise<never>(() => {});
      };
      void refreshRecall({ dataDir, store: kept, now: () => clock });
    });
    expect(readdirSync(dataDir)).toContain("recall-lost");
  });

  it("is said when another's late write lands over it", async () => {
    const { system, hooks } = keychain();
    const kept = new GrantStore(dataDir, { system });
    await login(kept);
    wait(1);
    clock += 2 * HOURS;
    // The first person's renewal stalls in the keychain, past its lock, while a second signs in.
    hooks.onWrite = async () => {
      clock += 4 * 60_000;
      await command("off", kept);
      expect(await command("allow", kept)).toContain("Auto capture (Beta) is on");
    };
    await send(kept);
    expect(kept.noted()).toBe(false);
    expect(setupLine(dataDir, root)?.line).toContain("signed out of auto capture");
  });
});

it("a turn typed under another sign-in leaves the disk at the next send", async () => {
  await login();
  wait(1, 0, "the sign-in before this one");
  expect(await send()).toBe("sent");
  expect(spooled(dataDir)).toEqual([]);
  expect(server.kept.size).toBe(0);
  // Whoever is here now isn't told that another person's turns waited.
  expect(droppedLine(dataDir)).toBeUndefined();
});
