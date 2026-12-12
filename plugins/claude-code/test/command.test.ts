import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { argsOf, type CommandContext, runCommand, USAGE } from "../src/command.ts";
import { DROP_BUDGET_MS, FORGET_PATH, MAX_DROP_KEYS, MAX_FORGET_KEYS } from "../src/forget.ts";
import { CAPTURE_NAMESPACE, isTurnKey, turnKey, uuidV5 } from "../src/keys.ts";
import { countKeys, LEDGER_DIR, record } from "../src/ledger.ts";
import { hookInputOf, type SessionId, sessionIdOf } from "../src/payload.ts";
import { readControls, signedIn } from "../src/policy.ts";
import { runRecallCommand } from "../src/recall-command.ts";
import { run } from "../src/run.ts";
import { runSender, SERVER_OFF_FILE, takeLock } from "../src/sender.ts";
import { spooled } from "../src/spool.ts";
import { GRANT_FILE, GrantNotKeptError, GrantStore } from "../src/token-store.ts";
import { browser, capture403, type FakeServer, fakeServer } from "./fake-server.ts";
import { ATTENDED, gitRepo, promptPayload, stopPayload } from "./fixtures.ts";

let root: string;
let dataDir: string;
let repo: string;
let server: FakeServer;
let store: GrantStore;
let clock: number;

const ONE = "11111111-1111-4111-8111-111111111111";
const TWO = "22222222-2222-4222-8222-222222222222";

function session(id: string): SessionId {
  const value = sessionIdOf(id);
  if (value === undefined) throw new Error("not a session");
  return value;
}

const promptId = (n: number) => `0a1b2c3d-4e5f-4a6b-8c7d-${n.toString(16).padStart(12, "0")}`;

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "capture-command-")));
  dataDir = join(root, "data");
  mkdirSync(dataDir, { mode: 0o700 });
  repo = gitRepo(join(root, "repo"), "git@git.example.com:acme/app");
  server = await fakeServer();
  // The file store: tests never touch the machine's keychain.
  store = new GrantStore(dataDir, { system: undefined });
  clock = Date.UTC(2026, 11, 3);
});

afterEach(async () => {
  await server.close();
  rmSync(root, { recursive: true, force: true });
});

function context(extra: Partial<CommandContext> = {}): CommandContext {
  return {
    dataDir,
    session: session(ONE),
    store,
    origin: server.origin,
    open: browser(),
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    ...extra,
  };
}

const command = (words: string[], extra: Partial<CommandContext> = {}) =>
  runCommand(words, context(extra));

/** One turn of `id`: the person's prompt and Claude's reply, through the real hooks. */
function turn(id: string, n: number): void {
  const env = { CLAUDE_PLUGIN_DATA: dataDir, ...ATTENDED };
  const extra = { session_id: id, prompt_id: promptId(n), cwd: repo };
  run(JSON.stringify(promptPayload(`Prompt ${n} of ${id}`, extra)), env);
  run(JSON.stringify(stopPayload(`Reply ${n} of ${id}`, extra)), env);
}

/** The two keys of turn `n` of `id`, as the hooks make them. */
function keysOf(id: string, n: number): string[] {
  const input = hookInputOf(promptPayload("x", { session_id: id, prompt_id: promptId(n) }));
  if (input?.kind !== "prompt" || input.turn === undefined) throw new Error("no turn");
  return [
    turnKey(input.session, input.turn, "user"),
    turnKey(input.session, input.turn, "assistant"),
  ];
}

const send = () =>
  runSender({
    origin: server.origin,
    dataDir,
    store,
    now: () => clock,
    sleep: async () => {},
    random: () => 0.5,
    log: () => {},
  });

async function allowed(): Promise<void> {
  expect(await command(["allow"])).toContain("Automatic capture is on.");
}

describe("on", () => {
  it("says what is sent and where, and changes nothing", async () => {
    const text = await command(["on"]);
    expect(text).toContain("What is sent");
    expect(text).toContain(new URL(server.origin).host);
    expect(text).toContain("/metaphor:capture allow");
    expect(readdirSync(dataDir)).toEqual([]);
    expect(server.requests).toEqual([]);
  });
});

describe("allow", () => {
  it("signs in through the browser and turns capture on", async () => {
    const text = await command(["allow"]);
    expect(text).toContain("Signed in, kept in a file only you can read");
    expect(readControls(dataDir).on).toBe(true);
    expect(signedIn(dataDir)).toBe(true);
    expect(server.authorizeUrls).toHaveLength(1);
  });

  it("doesn't sign in again when a grant for the host is kept", async () => {
    await allowed();
    await command(["off"]);
    await allowed();
    expect(server.authorizeUrls).toHaveLength(2);
    await command(["allow"]);
    expect(server.authorizeUrls).toHaveLength(2);
  });

  it("stays off when the sign-in fails", async () => {
    const text = await command(["allow"], {
      open: async () => {
        throw new Error("no browser");
      },
    });
    expect(text).toMatch(/stays off|didn't finish/);
    expect(readControls(dataDir).on).toBe(false);
    expect(signedIn(dataDir)).toBe(false);
  });

  it("clears Metaphor's off, and says the console may still be off", async () => {
    await allowed();
    turn(ONE, 1);
    server.captureScript.push(() => capture403());
    expect(await send()).toBe("capture-off");
    expect(await command(["status"])).toContain("Metaphor turned capture off");

    const text = await command(["allow"]);
    expect(text).toContain("still off in the console");
    expect(existsSync(join(dataDir, SERVER_OFF_FILE))).toBe(false);
    expect(readControls(dataDir).on).toBe(true);
    // The grant was kept through the off, so no second sign-in.
    expect(server.authorizeUrls).toHaveLength(1);
  });
});

describe("the person's pause and lists", () => {
  const file = () => join(dataDir, "capture.json");
  const kept = {
    paused_until: Date.UTC(2027, 0, 1),
    paused_session: TWO,
    deny: ["~/secret"],
    allow: ["git.example.com/acme"],
  };
  const controls = (): unknown => JSON.parse(readFileSync(file(), "utf8"));

  it("survive turning capture on and off, and on again", async () => {
    writeFileSync(file(), JSON.stringify(kept));
    await allowed();
    expect(controls()).toEqual({ on: true, ...kept });
    await command(["off"]);
    expect(controls()).toEqual({ on: false, ...kept });
    await allowed();
    expect(controls()).toEqual({ on: true, ...kept });
  });

  it("say a pause wherever a command would say something is on", async () => {
    await allowed();
    writeFileSync(file(), JSON.stringify({ on: true, paused_until: clock + 60_000 }));
    const paused = `Paused until ${new Date(clock + 60_000).toISOString()}`;
    for (const words of [["status"], ["on"], ["allow"]]) {
      const text = await command(words);
      expect(text, words.join(" ")).toContain(paused);
      expect(text, words.join(" ")).not.toContain("from your next message");
    }
    writeFileSync(file(), JSON.stringify({ on: true, paused_session: ONE }));
    expect(await command(["status"])).toContain("This session is paused");
  });

  it("are said by recall's commands, which sign in nowhere for a file they can't read", async () => {
    const recall = (verb: string) =>
      runRecallCommand([verb], {
        dataDir,
        store: new GrantStore(dataDir, { system: undefined, slot: "recall" }),
        origin: server.origin,
        open: async () => {
          throw new Error("no browser in tests");
        },
        now: () => clock,
      });
    writeFileSync(file(), JSON.stringify({ paused_until: clock + 60_000 }));
    expect(await recall("status")).toContain("Paused until");
    writeFileSync(file(), "{");
    for (const verb of ["status", "on", "allow"]) {
      expect(await recall(verb), verb).toContain(`can't read ${file()}`);
    }
    expect(server.requests).toEqual([]);
  });

  it("keep a linked file a link, and hold when its target is missing", async () => {
    const target = join(root, "controls.json");
    writeFileSync(target, JSON.stringify({ deny: ["~/secret"] }));
    symlinkSync(target, file());
    await allowed();
    expect(lstatSync(file()).isSymbolicLink()).toBe(true);
    expect(JSON.parse(readFileSync(target, "utf8"))).toEqual({ on: true, deny: ["~/secret"] });
    rmSync(target);
    expect(await command(["status"])).toContain("can't read");
    await command(["off"]);
    expect(lstatSync(file()).isSymbolicLink()).toBe(true);
    expect(existsSync(target)).toBe(false);
  });

  it.each(["1e999", "1e300"])("refuse a pause that ends at %s", async (when) => {
    const broken = `{"paused_until": ${when}, "deny": ["~/secret"]}`;
    writeFileSync(file(), broken);
    expect(await command(["allow"])).toContain("can't read");
    expect(readFileSync(file(), "utf8")).toBe(broken);
  });

  it("are never written over when the file can't be read", async () => {
    const broken = '{"deny": ["~/secret"],}';
    writeFileSync(file(), broken);
    expect(await command(["status"])).toContain("can't read");
    const text = await command(["allow"]);
    expect(text).toContain(`can't read ${file()}, so capture stays off`);
    expect(text).toContain("delete it to reset: that also removes your pause and lists");
    // Where it is and how to reset it, never what it holds.
    expect(text).not.toContain("secret");
    // Nobody is signed in for capture that couldn't be turned on.
    expect(server.authorizeUrls).toEqual([]);
    expect(await command(["on"])).toContain("can't read");
    expect(await command(["off"])).toContain("was left as it is");
    expect(readFileSync(file(), "utf8")).toBe(broken);
  });
});

describe("off", () => {
  it("revokes and deletes the grant, and deletes the spool and the session ledger", async () => {
    await allowed();
    turn(ONE, 1);
    turn(TWO, 1);
    expect(spooled(dataDir)).toHaveLength(4);
    expect(countKeys(dataDir, session(ONE))).toBe(2);
    const refresh = server.issued[0]?.refreshToken;

    const text = await command(["off"]);
    expect(text).toContain("Automatic capture is off.");
    expect(text).not.toContain("couldn't confirm");
    expect(server.revoked).toEqual([refresh]);
    expect(await store.read(clock)).toBeUndefined();
    expect(existsSync(join(dataDir, GRANT_FILE))).toBe(false);
    expect(signedIn(dataDir)).toBe(false);
    expect(spooled(dataDir)).toHaveLength(0);
    expect(existsSync(join(dataDir, LEDGER_DIR))).toBe(false);
    expect(readControls(dataDir).on).toBe(false);
    // Nothing waiting was sent on the way out.
    expect(server.kept.size).toBe(0);
  });

  it("spools nothing after it", async () => {
    await allowed();
    await command(["off"]);
    turn(ONE, 1);
    expect(spooled(dataDir)).toHaveLength(0);
    expect(existsSync(join(dataDir, LEDGER_DIR))).toBe(false);
  });

  it("revokes and deletes the grant even when the ledger can't be deleted", async () => {
    await allowed();
    turn(ONE, 1);
    const stuck = join(dataDir, LEDGER_DIR, "stuck");
    mkdirSync(stuck);
    writeFileSync(join(stuck, "turn"), "");
    chmodSync(stuck, 0o000);
    try {
      await expect(command(["off"])).rejects.toThrow();
    } finally {
      chmodSync(stuck, 0o700);
    }
    expect(server.revoked).toHaveLength(1);
    expect(existsSync(join(dataDir, GRANT_FILE))).toBe(false);
    expect(signedIn(dataDir)).toBe(false);
    expect(readControls(dataDir).on).toBe(false);
  });

  it("takes back the turns sent but not yet saved before it signs out, and forgets nothing", async () => {
    await allowed();
    turn(ONE, 1);
    turn(TWO, 1);
    expect(await send()).toBe("sent");
    for (const key of keysOf(ONE, 1)) server.waiting.add(key);

    const text = await command(["off"]);
    expect(text).toContain("2 turns were still waiting to be saved, and never will be.");
    expect(text).not.toContain("may still be saved");
    expect(server.drops.flat().sort()).toEqual([...keysOf(ONE, 1), ...keysOf(TWO, 1)].sort());
    // What was written stays: nothing is forgotten.
    expect(server.forgets).toEqual([]);
    expect(server.kept.size).toBe(4);
    // Taken back while the grant still worked, then revoked.
    const forget = server.requests.indexOf("POST /capture/forget");
    const revoke = server.requests.indexOf("POST /auth/oauth2/revoke");
    expect(forget).toBeGreaterThan(-1);
    expect(forget).toBeLessThan(revoke);
    expect(existsSync(join(dataDir, LEDGER_DIR))).toBe(false);
  });

  it("asks nothing of the server when no turn was spooled", async () => {
    await allowed();
    const text = await command(["off"]);
    expect(server.requests).not.toContain("POST /capture/forget");
    expect(text).not.toContain("may still be saved");
  });

  it("sends at most 2,000 keys, newest first, and says some may still be saved past them", async () => {
    await allowed();
    const keysFor = (name: string, count: number) =>
      Array.from({ length: count }, (_, n) => {
        const value = uuidV5(CAPTURE_NAMESPACE, `${name} ${n}`);
        if (!isTurnKey(value)) throw new Error("not a key");
        return value;
      });
    const older = keysFor("older", 100);
    const newer = keysFor("newer", MAX_DROP_KEYS - 50);
    for (const key of older) record(dataDir, session(ONE), key);
    for (const key of newer) record(dataDir, session(TWO), key);
    const ledgers = join(dataDir, LEDGER_DIR);
    const [oldFile] = readdirSync(ledgers).filter((name) =>
      readFileSync(join(ledgers, name), "utf8").includes(older[0] ?? "-"),
    );
    const day = 24 * 60 * 60 * 1000;
    utimesSync(join(ledgers, oldFile ?? "-"), new Date(clock - 2 * day), new Date(clock - 2 * day));

    const text = await command(["off"]);
    const sent = server.drops.flat();
    expect(sent).toHaveLength(MAX_DROP_KEYS);
    expect(new Set(sent).size).toBe(MAX_DROP_KEYS);
    expect(server.drops.every((keys) => keys.length <= MAX_FORGET_KEYS)).toBe(true);
    // Every key of the newer ledger, then the older ledger's last 50 written.
    expect(new Set(sent)).toEqual(new Set([...newer, ...older.slice(50)]));
    expect(text).toContain("Some turns sent before the off may still be saved");
    expect(server.revoked).toHaveLength(1);
  });

  it("leaves out a ledger not written for 8 days, since none of its turns can still wait", async () => {
    await allowed();
    turn(ONE, 1);
    const ledgers = join(dataDir, LEDGER_DIR);
    const day = 24 * 60 * 60 * 1000;
    for (const name of readdirSync(ledgers)) {
      utimesSync(join(ledgers, name), new Date(clock - 8 * day - 1), new Date(clock - 8 * day - 1));
    }
    const text = await command(["off"]);
    expect(server.requests).not.toContain("POST /capture/forget");
    expect(text).not.toContain("may still be saved");
  });

  it("still signs out when an older server refuses the drop, and says some may still be saved", async () => {
    await allowed();
    turn(ONE, 1);
    server.refuseDrops = true;
    const text = await command(["off"]);
    expect(text).toContain("Automatic capture is off.");
    expect(text).toContain("Some turns sent before the off may still be saved");
    // Nothing is forgotten in the drop's place.
    expect(server.forgets).toEqual([]);
    expect(server.revoked).toHaveLength(1);
    expect(signedIn(dataDir)).toBe(false);
    expect(existsSync(join(dataDir, LEDGER_DIR))).toBe(false);
  });

  it("signs in again once when the access token is refused, then takes them back", async () => {
    await allowed();
    turn(ONE, 1);
    server.forgetScript.push(() =>
      Response.json({ error: { code: "unauthenticated" } }, { status: 401 }),
    );
    const text = await command(["off"]);
    expect(server.drops.flat().sort()).toEqual(keysOf(ONE, 1).sort());
    expect(server.requests.filter((one) => one === "POST /auth/oauth2/token").length).toBe(2);
    expect(text).not.toContain("may still be saved");
  });

  it("revokes a grant it renewed that the keychain refused to keep", async () => {
    await allowed();
    for (let n = 0; n < 60; n += 1) turn(ONE, n);
    for (let n = 0; n < 60; n += 1) for (const key of keysOf(ONE, n)) server.waiting.add(key);
    // The first drop goes through, the second finds its access token refused.
    server.forgetScript.push(() => undefined);
    server.forgetScript.push(() =>
      Response.json({ error: { code: "unauthenticated" } }, { status: 401 }),
    );
    store.write = async () => {
      throw new GrantNotKeptError();
    };
    const text = await command(["off"]);
    expect(server.issued).toHaveLength(2);
    // Both refresh tokens: the one kept, now spent, and the one only this off held.
    expect([...server.revoked].sort()).toEqual(server.issued.map((one) => one.refreshToken).sort());
    expect(text).toContain("120 turns were still waiting to be saved, and never will be.");
    expect(text).not.toContain("couldn't confirm");
  });

  it("keeps the count and revokes the renewed grant when keeping it fails part way", async () => {
    await allowed();
    for (let n = 0; n < 60; n += 1) turn(ONE, n);
    for (let n = 0; n < 60; n += 1) for (const key of keysOf(ONE, n)) server.waiting.add(key);
    server.forgetScript.push(() => undefined);
    server.forgetScript.push(() =>
      Response.json({ error: { code: "unauthenticated" } }, { status: 401 }),
    );
    store.write = async () => {
      throw new Error("The disk is full");
    };
    const text = await command(["off"]);
    const first = server.drops[0]?.length ?? 0;
    expect(first).toBe(MAX_FORGET_KEYS);
    expect(text).toContain(`${first} turns were still waiting to be saved, and never will be.`);
    expect(text).toContain("Some turns sent before the off may still be saved");
    expect([...server.revoked].sort()).toEqual(server.issued.map((one) => one.refreshToken).sort());
    expect(signedIn(dataDir)).toBe(false);
  });

  it("reads no ledger through a link, and says some may still be saved", async () => {
    await allowed();
    const outside = join(root, "outside");
    mkdirSync(outside);
    const key = uuidV5(CAPTURE_NAMESPACE, "outside");
    writeFileSync(join(outside, "planted.log"), `${key}\n`);
    symlinkSync(outside, join(dataDir, LEDGER_DIR));
    const text = await command(["off"]);
    expect(server.requests).not.toContain("POST /capture/forget");
    expect(text).toContain("Some turns sent before the off may still be saved");
    // The link goes with the ledgers; what it pointed to stays.
    expect(() => lstatSync(join(dataDir, LEDGER_DIR))).toThrow();
    expect(readFileSync(join(outside, "planted.log"), "utf8")).toBe(`${key}\n`);
  });

  it("still signs out when the server can't be reached, and says some may still be saved", async () => {
    await allowed();
    turn(ONE, 1);
    server.forgetScript.push(() => new Response("", { status: 503 }));
    const text = await command(["off"]);
    expect(text).toContain("Some turns sent before the off may still be saved");
    expect(server.revoked).toHaveLength(1);
  });

  it("stops taking back on a slow server in time to sign out, and says some may still be saved", async () => {
    await allowed();
    // 200 keys, four drops.
    for (let n = 0; n < 100; n += 1) turn(ONE, n);
    // Every drop takes 20 seconds to answer.
    for (let n = 0; n < 4; n += 1) {
      server.forgetScript.push(() => {
        clock += 20_000;
        return undefined;
      });
    }
    const text = await command(["off"]);
    expect(server.drops).toHaveLength(Math.ceil(DROP_BUDGET_MS / 20_000));
    expect(text).toContain("Some turns sent before the off may still be saved");
    expect(server.revoked).toHaveLength(1);
  });

  it("says some may still be saved when no grant is left to take them back with", async () => {
    await allowed();
    turn(ONE, 1);
    rmSync(join(dataDir, GRANT_FILE));
    const text = await command(["off"]);
    expect(server.requests).not.toContain("POST /capture/forget");
    expect(text).toContain("Some turns sent before the off may still be saved");
  });

  it("waits for a send under way, and says some may still be saved when it never ends", async () => {
    await allowed();
    turn(ONE, 1);
    const held = takeLock(dataDir, clock);
    expect(held).toBeDefined();
    const text = await command(["off"]);
    expect(text).toContain("Some turns sent before the off may still be saved");
    // It still tried, and still signed out.
    expect(server.drops.flat().sort()).toEqual(keysOf(ONE, 1).sort());
    expect(server.revoked).toHaveLength(1);
    held?.release();
  });

  it("deletes the server's off", async () => {
    await allowed();
    turn(ONE, 1);
    server.captureScript.push(() => capture403());
    await send();
    await command(["off"]);
    expect(existsSync(join(dataDir, SERVER_OFF_FILE))).toBe(false);
  });
});

describe("forget-session", () => {
  it("forgets exactly this session's captured turns, and none of another's", async () => {
    await allowed();
    for (let n = 0; n < 30; n += 1) turn(ONE, n);
    for (let n = 0; n < 3; n += 1) turn(TWO, n);
    expect(await send()).toBe("sent");
    expect(server.kept.size).toBe(66);

    const text = await command(["forget-session"]);
    expect(text).toContain("Forgot 60 turns this session captured.");
    const mine = Array.from({ length: 30 }, (_, n) => keysOf(ONE, n)).flat();
    const theirs = Array.from({ length: 3 }, (_, n) => keysOf(TWO, n)).flat();
    // In batches of at most 50, each key once.
    expect(server.forgets.map((keys) => keys.length)).toEqual([MAX_FORGET_KEYS, 10]);
    expect(server.forgets.flat().sort()).toEqual([...mine].sort());
    expect([...server.kept.keys()].sort()).toEqual([...theirs].sort());
    expect(countKeys(dataDir, session(ONE))).toBe(0);
    expect(countKeys(dataDir, session(TWO))).toBe(6);
    // A second forget has nothing left to send.
    expect(await command(["forget-session"])).toBe("This session has no captured turns to forget.");
    expect(server.forgets).toHaveLength(2);
  });

  it("deletes this session's unsent turns here, and leaves another's to be sent", async () => {
    await allowed();
    turn(ONE, 1);
    turn(TWO, 1);
    const text = await command(["forget-session"]);
    expect(text).toContain("2 turns had not been sent yet, and were deleted here.");
    expect(
      spooled(dataDir)
        .map((entry) => entry.key)
        .sort(),
    ).toEqual(keysOf(TWO, 1).sort());
    expect(await send()).toBe("sent");
    expect([...server.kept.keys()].sort()).toEqual(keysOf(TWO, 1).sort());
  });

  it("says which turns were taken back before they were saved, and clears them all", async () => {
    await allowed();
    for (let n = 0; n < 3; n += 1) turn(ONE, n);
    expect(await send()).toBe("sent");
    for (const key of keysOf(ONE, 2)) server.waiting.add(key);

    const text = await command(["forget-session"]);
    expect(text).toContain("Forgot 4 turns this session captured.");
    expect(text).toContain("2 turns were still waiting to be saved, and never will be.");
    expect(countKeys(dataDir, session(ONE))).toBe(0);
  });

  it("counts as forgotten what an answer names that it was not sent", async () => {
    await allowed();
    turn(ONE, 1);
    await send();
    const [first] = keysOf(ONE, 1);
    server.forgetScript.push(() =>
      Response.json(
        { id: "f1", state: "pending", dropped: [first, first, "other", 7] },
        { status: 202 },
      ),
    );
    const text = await command(["forget-session"]);
    expect(text).toContain("Forgot 1 turn this session captured.");
    expect(text).toContain("1 turn was still waiting to be saved, and never will be.");
  });

  it("forgets a session named by its ID", async () => {
    await allowed();
    turn(TWO, 1);
    await send();
    expect(await command(["forget-session", TWO])).toContain("Forgot 2 turns");
    expect(server.kept.size).toBe(0);
  });

  it("refuses a session ID that isn't one, and sends nothing", async () => {
    await allowed();
    // Built from parts, as the package-edges check reads a literal one as an import.
    const climb = ["..", "..", "etc"].join("/");
    expect(await command(["forget-session", climb])).toBe("That is not a session ID.");
    expect(server.requests.filter((r) => r.endsWith(FORGET_PATH))).toEqual([]);
  });

  it("still forgets after Metaphor turned capture off", async () => {
    await allowed();
    turn(ONE, 1);
    await send();
    turn(ONE, 2);
    server.captureScript.push(() => capture403());
    expect(await send()).toBe("capture-off");

    const text = await command(["forget-session"]);
    expect(text).toContain("Forgot 4 turns");
    expect(server.forgets.flat().sort()).toEqual([...keysOf(ONE, 1), ...keysOf(ONE, 2)].sort());
  });

  it("keeps what is left when the server limits forgets, and finishes later", async () => {
    await allowed();
    for (let n = 0; n < 30; n += 1) turn(ONE, n);
    await send();
    server.forgetScript.push(
      () => undefined,
      () =>
        Response.json(
          { error: { code: "rate-limited" } },
          { status: 429, headers: { "retry-after": "120" } },
        ),
    );

    const first = await command(["forget-session"]);
    expect(first).toContain("Forgot 50 turns");
    expect(first).toContain("10 turns are left to forget");
    expect(first).toContain("try again in 2 minutes");
    expect(countKeys(dataDir, session(ONE))).toBe(10);

    const second = await command(["forget-session"]);
    expect(second).toContain("Forgot 10 turns");
    expect(countKeys(dataDir, session(ONE))).toBe(0);
    expect(server.kept.size).toBe(0);
  });

  it("refreshes once on 401 and forgets", async () => {
    await allowed();
    turn(ONE, 1);
    await send();
    server.forgetScript.push(() =>
      Response.json({ error: { code: "unauthenticated" } }, { status: 401 }),
    );
    expect(await command(["forget-session"])).toContain("Forgot 2 turns");
    expect(server.issued).toHaveLength(2);
  });

  it("keeps the keys and says so when the sign-in is over", async () => {
    await allowed();
    turn(ONE, 1);
    await send();
    server.refuseRefresh = true;
    server.forgetScript.push(() =>
      Response.json({ error: { code: "unauthenticated" } }, { status: 401 }),
    );
    const text = await command(["forget-session"]);
    expect(text).toContain("isn't signed in");
    expect(countKeys(dataDir, session(ONE))).toBe(2);
  });

  it("waits for a send under way, and says so when it doesn't finish", async () => {
    await allowed();
    turn(ONE, 1);
    const lock = takeLock(dataDir, clock);
    expect(lock).toBeDefined();
    expect(await command(["forget-session"])).toContain("Capture is sending just now");
    // Nothing was taken while the send held the lock.
    expect(spooled(dataDir)).toHaveLength(2);
    lock?.release();
  });
});

describe("status", () => {
  it("says off, and how to see what capture sends", async () => {
    const text = await command([]);
    expect(text).toContain("Automatic capture is off.");
    expect(text).toContain("not signed in");
    expect(text).toContain("/metaphor:capture on");
    // Status only reads.
    expect(readdirSync(dataDir)).toEqual([]);
  });

  it("says on, what waits and what this session captured", async () => {
    await allowed();
    turn(ONE, 1);
    const text = await command(["status"]);
    expect(text).toContain("Automatic capture is on.");
    expect(text).toContain("2 turns waiting to be sent.");
    expect(text).toContain("This session captured 2 turns.");
  });
});

describe("the words it reads", () => {
  it("answers anything else with how to use it", async () => {
    for (const words of [["start"], ["on", "now"], ["forget-session", ONE, TWO], ["--help"]]) {
      expect(await command(words)).toBe(USAGE);
    }
    expect(readdirSync(dataDir)).toEqual([]);
  });

  it("takes the data folder and session from its flags, and only an absolute folder", () => {
    expect(argsOf(["--data", "/d", "--session", ONE, "--", "off", ""], {})).toEqual({
      dataDir: "/d",
      session: ONE,
      words: ["off", ""],
    });
    expect(argsOf(["--data", "rel", "--", "status"], {}).dataDir).toBeUndefined();
    expect(argsOf(["--data", "", "--"], { CLAUDE_PLUGIN_DATA: "/env" }).dataDir).toBe("/env");
    expect(argsOf(["--session", "a b", "--"], {}).session).toBeUndefined();
  });
});
