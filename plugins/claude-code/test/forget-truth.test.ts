// What a forget says it did, and what a session keeps while and after it is forgotten. Also which key
// a prompt gets when its hook runs twice at once, or its session's ledger is full.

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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handle } from "../src/capture.ts";
import { FORGET_EARLIER, runCommand } from "../src/command.ts";
import { turnKey } from "../src/keys.ts";
import { LEDGER_DIR, MAX_LEDGER_BYTES, record } from "../src/ledger.ts";
import { signIn } from "../src/oauth.ts";
import { promptIdOf, sessionIdOf } from "../src/payload.ts";
import { SIGNED_IN_FILE } from "../src/policy.ts";
import { runSender } from "../src/sender.ts";
import { spool, spooled } from "../src/spool.ts";
import { GrantStore } from "../src/token-store.ts";
import { browser, type FakeServer, fakeServer } from "./fake-server.ts";
import { ATTENDED } from "./fixtures.ts";

/** Runs `next` once, just before the ledger read numbered `at`. */
const reads = vi.hoisted(() => ({
  count: 0,
  at: 0,
  next: undefined as (() => void) | undefined,
}));
vi.mock("node:fs", async (original) => {
  const actual = await original<typeof import("node:fs")>();
  return {
    ...actual,
    readFileSync: (...args: Parameters<typeof actual.readFileSync>) => {
      if (reads.next !== undefined && /sessions\/[0-9a-f]{64}\.log$/.test(String(args[0]))) {
        reads.count += 1;
        if (reads.count === reads.at) {
          const { next } = reads;
          reads.next = undefined;
          next();
        }
      }
      return actual.readFileSync(...args);
    },
  };
});

function known<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("not an ID");
  return value;
}
const SESSION = known(sessionIdOf("11111111-1111-4111-8111-111111111111"));
const turnOf = (n: number) => known(promptIdOf(`3333333${n}-3333-4333-8333-333333333333`));
const keyOf = (n: number) => turnKey(SESSION, turnOf(n), "user");

let root: string;
let dataDir: string;
let server: FakeServer;
let store: GrantStore;

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "forget-truth-")));
  dataDir = join(root, "data");
  mkdirSync(join(dataDir, LEDGER_DIR), { recursive: true, mode: 0o700 });
  mkdirSync(join(root, "work"));
  writeFileSync(join(dataDir, "capture.json"), JSON.stringify({ on: true }));
  writeFileSync(join(dataDir, SIGNED_IN_FILE), "");
  server = await fakeServer();
  store = new GrantStore(dataDir, { system: undefined });
});

afterEach(async () => {
  reads.next = undefined;
  await server.close();
  rmSync(root, { recursive: true, force: true });
});

const login = async (): Promise<void> => {
  await store.write(await signIn({ origin: server.origin, open: browser() }));
};
const forget = (...named: string[]): Promise<string> =>
  runCommand(["forget-session", ...named], {
    dataDir,
    store,
    session: named.length === 0 ? SESSION : undefined,
    origin: server.origin,
    env: {},
  });
const say = (kind: "prompt" | "reply", text: string, turn = 0) =>
  handle(
    { kind, session: SESSION, turn: turnOf(turn), cwd: join(root, "work"), subagent: false, text },
    {
      env: {
        CLAUDE_PLUGIN_DATA: dataDir,
        ...ATTENDED,
        CLAUDE_CODE_ENTRYPOINT: "cli",
        CLAUDE_CODE_SESSION_ATTENDED: "1",
      },
      home: join(root, "home"),
      now: Date.now(),
    },
  );
const waiting = (): string[] => spooled(dataDir).map((turn) => turn.text);

describe("what a forget says", () => {
  it("counts a saved turn, and once each one whose answer was lost", async () => {
    await login();
    record(dataDir, SESSION, keyOf(1), undefined);
    // The server has the second too, and it still waits in both places.
    spool(dataDir, { key: keyOf(2), role: "user", text: "two", at: Date.now() });
    record(dataDir, SESSION, keyOf(2), undefined);
    server.waiting.add(keyOf(2));
    const said = await forget();
    expect(said).toContain("Forgot 1 turn this session captured.");
    expect(said).toContain("1 turn had not been sent yet, and was deleted here.");
    expect(said).not.toContain("still waiting to be saved");
  });

  it("still says a session may be another account's when it is run again", async () => {
    record(dataDir, SESSION, keyOf(1), undefined);
    record(dataDir, SESSION, keyOf(2), undefined);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await login();
    for (let run = 0; run < 2; run += 1) {
      server.forgetScript.push(() => new Response("", { status: 429 }));
      await forget();
    }
    expect(await forget()).toContain(FORGET_EARLIER);
  });
});

describe("a session forgotten while the agent still replies", () => {
  it.each([
    ["", undefined],
    [", with a notice of the agent's own", "<task-notification>\ndone\n</task-notification>"],
  ])("keeps nothing of that reply%s", async (_, notice) => {
    await login();
    say("prompt", "my salary is 90 lakh, help me plan");
    await forget(SESSION);
    if (notice !== undefined) say("prompt", notice);
    say("reply", "With your salary of 90 lakh, here is the plan.");
    expect(waiting()).toEqual([]);
    say("prompt", "now write to the landlord about the lease", 1);
    say("reply", "Here is the letter to the landlord.", 1);
    expect(waiting()).toHaveLength(2);
  });
});

describe("the key a prompt gets", () => {
  it("is another's no more once the ledger is full", () => {
    record(dataDir, SESSION, keyOf(1), undefined);
    const [name] = readdirSync(join(dataDir, LEDGER_DIR));
    const line = `${keyOf(1)}\n`;
    writeFileSync(
      join(dataDir, LEDGER_DIR, known(name)),
      line.repeat(Math.ceil(MAX_LEDGER_BYTES / line.length)),
    );
    say("prompt", "deploy on Friday please");
    say("prompt", "and use the Mumbai region");
    say("prompt", "and use the Mumbai region");
    expect(waiting().sort()).toEqual(["and use the Mumbai region", "deploy on Friday please"]);
  });

  it("is given where no ledger can be written, so both prompts are kept", () => {
    rmSync(join(dataDir, LEDGER_DIR), { recursive: true });
    writeFileSync(join(dataDir, LEDGER_DIR), "");
    for (const text of ["deploy on Friday please", "and use the Mumbai region"]) {
      // The key can't be noted after the turn is kept: the entry point counts that.
      expect(() => say("prompt", text)).toThrow();
    }
    expect(waiting().sort()).toEqual(["and use the Mumbai region", "deploy on Friday please"]);
  });

  it.each([1, 2, 3, 4])("is one when its hook runs twice at once: read %i", (at) => {
    record(dataDir, SESSION, keyOf(9), undefined);
    reads.count = 0;
    reads.at = at;
    reads.next = () => say("prompt", "our launch is on 3 March");
    say("prompt", "our launch is on 3 March");
    expect(waiting()).toEqual(["our launch is on 3 March"]);
    expect(existsSync(join(dataDir, LEDGER_DIR))).toBe(true);
  });
});

describe("a message queued behind a session that is forgotten", () => {
  const saved = () => [...server.kept.values()].map((turn) => turn.text);
  const send = () => runSender({ dataDir, store, origin: server.origin, home: root });

  it("is saved, under a key the server never forgot", async () => {
    await login();
    say("prompt", "our launch is on 3 March");
    await send();
    await forget(SESSION);
    say("prompt", "deploy to the Mumbai region only");
    expect(spooled(dataDir).map((turn) => turn.key)).not.toContain(keyOf(0));
    await send();
    expect(saved()).toEqual(["deploy to the Mumbai region only"]);
  });

  it("keeps no reply that may repeat what was forgotten", async () => {
    await login();
    say("prompt", "my salary is 90 lakh, help me plan");
    await forget(SESSION);
    say("prompt", "and keep it to one page please");
    say("reply", "With your salary of 90 lakh, here is a one-page plan.");
    expect(waiting().join()).not.toContain("90 lakh");
  });

  it("isn't saved twice when its hook runs again after a forget that stopped", async () => {
    await login();
    say("prompt", "our launch is on 3 March");
    await send();
    server.forgetScript.push(() => new Response("", { status: 429 }));
    await forget();
    say("prompt", "our launch is on 3 March");
    expect(waiting()).toEqual([]);
  });

  it("stays forgotten when its hook runs again while the forget is out", async () => {
    await login();
    say("prompt", "our launch is on 3 March");
    await send();
    server.forgetScript.push(() => {
      say("prompt", "our launch is on 3 March");
      return undefined;
    });
    await forget();
    await send();
    expect(saved()).toEqual([]);
  });

  it("takes no key that a release before the claims used", async () => {
    await login();
    record(dataDir, SESSION, keyOf(0), undefined);
    say("prompt", "deploy to the Mumbai region only");
    expect(spooled(dataDir).map((turn) => turn.key)).not.toContain(keyOf(0));
    expect(waiting()).toEqual(["deploy to the Mumbai region only"]);
  });
});
