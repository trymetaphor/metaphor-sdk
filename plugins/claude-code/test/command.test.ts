import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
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
import {
  alreadyOnText,
  argsOf,
  type CommandContext,
  exitCodeOf,
  noDataText,
  type OneSignIn,
  offTargets,
  runCommand,
  runOff,
  tooLong,
  USAGE,
} from "../src/command.ts";
import { DROP_BUDGET_MS, FORGET_PATH, MAX_DROP_KEYS, MAX_FORGET_KEYS } from "../src/forget.ts";
import { CAPTURE_NAMESPACE, isTurnKey, turnKey, uuidV5 } from "../src/keys.ts";
import { countKeys, LEDGER_DIR, record } from "../src/ledger.ts";
import { claimDropped, DROPPED_TOLD_FILE, droppedLine } from "../src/notice.ts";
import { hookInputOf, type SessionId, sessionIdOf } from "../src/payload.ts";
import { readControls, signedIn } from "../src/policy.ts";
import { RECALL_CACHE_DIR, RECALL_CONFIG_FILE } from "../src/recall.ts";
import { runRecallCommand } from "../src/recall-command.ts";
import { run, runHook } from "../src/run.ts";
import { LOCK_STALE_MS, runSender, SERVER_OFF_FILE, takeLock } from "../src/sender.ts";
import { countDropped, DROPPED_FILE, enforceCaps, SPOOL_DIR, spooled } from "../src/spool.ts";
import { GRANT_FILE, GrantNotKeptError, GrantStore, recallSignedIn } from "../src/token-store.ts";
import { keepTyped, MAX_TYPED_CHARS, TYPED_DIR, TYPED_FRESH_MS, takeTyped } from "../src/typed.ts";
import { browser, capture403, type FakeServer, fakeServer } from "./fake-server.ts";
import { ATTENDED, gitRepo, ledgersIn, promptPayload, stopPayload } from "./fixtures.ts";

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
  expect(await command(["allow"])).toMatch(/^Auto capture \(Beta\) is on[.,]/m);
}

describe("on", () => {
  it("says what is sent and where, and changes nothing", async () => {
    const text = await command(["on"]);
    expect(text).toMatch(/^Auto capture saves what you and Claude say/);
    expect(text).toContain("What is sent");
    expect(text).toContain("Masking can't catch every password, so don't paste one.");
    expect(text).toContain(new URL(server.origin).host);
    expect(text).toContain("/metaphor:capture allow");
    expect(readdirSync(dataDir)).toEqual([]);
    expect(server.requests).toEqual([]);
  });

  it("says that it is on already, and that it is Beta", async () => {
    await allowed();
    expect(await command(["on"])).toMatch(/^Auto capture \(Beta\) is on already\./);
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

  it("says whose account it goes to, and how to change it, when someone is signed in", async () => {
    await allowed();
    const said = await command(["allow"]);
    expect(said).toContain(
      "Auto capture (Beta) is on, for the account already signed in here. To change it, run /metaphor:capture off, then /metaphor:capture allow.",
    );
    expect(server.issued).toHaveLength(1);
  });

  it("never sends turns left from before an off that failed part way", async () => {
    await allowed();
    turn(ONE, 1);
    // An off that turned the controls off but left the spool, as one that failed part way did.
    writeFileSync(join(dataDir, "capture.json"), '{"on":false}');
    expect(spooled(dataDir)).toHaveLength(2);
    await allowed();
    expect(spooled(dataDir)).toHaveLength(0);
    await send();
    expect(server.kept.size).toBe(0);
  });

  it("stays off, and signs nothing in, when turns from before an off can't be deleted", async () => {
    await allowed();
    turn(ONE, 1);
    writeFileSync(join(dataDir, "capture.json"), '{"on":false}');
    rmSync(join(dataDir, GRANT_FILE));
    const issued = server.issued.length;
    chmodSync(dataDir, 0o500);
    try {
      await expect(command(["allow"])).rejects.toThrow();
    } finally {
      chmodSync(dataDir, 0o700);
    }
    expect(server.issued).toHaveLength(issued);
    expect(readControls(dataDir).on).toBe(false);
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
    expect(text).toContain("Auto capture is off.");
    expect(text).not.toContain("couldn't confirm");
    expect(server.revoked).toEqual([refresh]);
    expect(await store.read(clock)).toBeUndefined();
    expect(existsSync(join(dataDir, GRANT_FILE))).toBe(false);
    expect(signedIn(dataDir)).toBe(false);
    expect(spooled(dataDir)).toHaveLength(0);
    expect(ledgersIn(dataDir)).toEqual([]);
    expect(readControls(dataDir).on).toBe(false);
    // Nothing waiting was sent on the way out.
    expect(server.kept.size).toBe(0);
  });

  it("spools nothing after it", async () => {
    await allowed();
    await command(["off"]);
    turn(ONE, 1);
    expect(spooled(dataDir)).toHaveLength(0);
    expect(ledgersIn(dataDir)).toEqual([]);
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

  it("revokes and deletes the grant even when the controls file can't be written", async () => {
    await allowed();
    turn(ONE, 1);
    const locked = join(root, "locked");
    mkdirSync(locked);
    writeFileSync(join(locked, "capture.json"), '{"on":true}');
    chmodSync(locked, 0o500);
    const controls = join(dataDir, "capture.json");
    rmSync(controls, { force: true });
    symlinkSync(join(locked, "capture.json"), controls);
    try {
      await expect(command(["off"])).rejects.toThrow();
    } finally {
      chmodSync(locked, 0o700);
    }
    expect(server.revoked).toHaveLength(1);
    expect(existsSync(join(dataDir, GRANT_FILE))).toBe(false);
    expect(signedIn(dataDir)).toBe(false);
    expect(spooled(dataDir)).toHaveLength(0);
  });

  it("sends nothing a hook spools during the revoke, when the controls file can't be written", async () => {
    await allowed();
    turn(ONE, 1);
    const locked = join(root, "locked");
    mkdirSync(locked);
    writeFileSync(join(locked, "capture.json"), '{"on":true}');
    chmodSync(locked, 0o500);
    const controls = join(dataDir, "capture.json");
    rmSync(controls, { force: true });
    symlinkSync(join(locked, "capture.json"), controls);
    // While the off revokes: a hook spools a turn, and a sender runs. The controls still say on
    // and the grant is still kept.
    let during: string | undefined;
    const revoking: typeof fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.pathname.endsWith("/revoke") && during === undefined) {
        turn(ONE, 2);
        during = await send();
      }
      return fetch(input, init);
    };
    try {
      await expect(command(["off"], { fetch: revoking })).rejects.toThrow();
    } finally {
      chmodSync(locked, 0o700);
    }
    expect(during).toBe("off");
    expect(server.kept.size).toBe(0);
    expect(server.requests).not.toContain("POST /capture");
    expect(spooled(dataDir)).toHaveLength(0);
    expect(signedIn(dataDir)).toBe(false);
  });

  describe("with a controls file it can't write, and a send already running", () => {
    const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
    /** capture.json as a link into a read-only folder, so it keeps saying on. */
    function unwritable(): string {
      const locked = join(root, "locked");
      mkdirSync(locked);
      writeFileSync(join(locked, "capture.json"), '{"on":true}');
      chmodSync(locked, 0o500);
      const controls = join(dataDir, "capture.json");
      rmSync(controls, { force: true });
      symlinkSync(join(locked, "capture.json"), controls);
      return locked;
    }
    /** A send that holds the lock, stopped inside its first POST /capture until `open`. */
    function heldSend() {
      let open = () => {};
      const gate = new Promise<void>((resolve) => {
        open = resolve;
      });
      let reached = () => {};
      const inFlight = new Promise<void>((resolve) => {
        reached = resolve;
      });
      let entered = false;
      const gated: typeof fetch = async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.pathname === "/capture" && !entered) {
          entered = true;
          reached();
          await gate;
        }
        return fetch(input, init);
      };
      const outcome = runSender({
        origin: server.origin,
        dataDir,
        store,
        fetch: gated,
        now: () => clock,
        sleep: async () => {},
        random: () => 0.5,
        log: () => {},
      });
      return { open: () => open(), inFlight, outcome };
    }
    const sentTurn = (n: number) => keysOf(ONE, n).some((key) => server.kept.has(key));

    it("never sends a turn spooled while the off waits for the lock", async () => {
      await allowed();
      turn(ONE, 1);
      const locked = unwritable();
      const held = heldSend();
      await held.inFlight;
      let waits = 0;
      const sleep = async (ms: number) => {
        clock += ms;
        waits += 1;
        if (waits === 1) {
          turn(ONE, 2);
          held.open();
        }
        await tick();
        await tick();
        await tick();
      };
      try {
        await expect(command(["off"], { sleep })).rejects.toThrow();
      } finally {
        chmodSync(locked, 0o700);
      }
      await held.outcome;
      expect(sentTurn(2)).toBe(false);
    });

    it("never sends a turn spooled during the revoke, when the send outlasts the wait", async () => {
      await allowed();
      turn(ONE, 1);
      const locked = unwritable();
      const held = heldSend();
      await held.inFlight;
      let during = false;
      const revoking: typeof fetch = async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.pathname.endsWith("/revoke") && !during) {
          during = true;
          turn(ONE, 2);
          held.open();
          await tick();
          await tick();
          await tick();
          await tick();
        }
        return fetch(input, init);
      };
      try {
        await expect(command(["off"], { fetch: revoking })).rejects.toThrow();
      } finally {
        chmodSync(locked, 0o700);
      }
      await held.outcome;
      expect(sentTurn(2)).toBe(false);
    });

    it("never sends from a send that takes the off's lock over as stale", async () => {
      await allowed();
      turn(ONE, 1);
      const locked = unwritable();
      let outcome: string | undefined;
      const revoking: typeof fetch = async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.pathname.endsWith("/revoke") && outcome === undefined) {
          turn(ONE, 2);
          // A machine that slept through the revoke: the off's lock now looks stale.
          clock += LOCK_STALE_MS + 60_000;
          outcome = await send();
        }
        return fetch(input, init);
      };
      try {
        await expect(command(["off"], { fetch: revoking })).rejects.toThrow();
      } finally {
        chmodSync(locked, 0o700);
      }
      expect(outcome).toBe("off");
      expect(server.requests).not.toContain("POST /capture");
    });

    it("stays off until allow, which turns it on again", async () => {
      await allowed();
      const locked = unwritable();
      try {
        await expect(command(["off"])).rejects.toThrow();
      } finally {
        chmodSync(locked, 0o700);
      }
      expect(readControls(dataDir).on).toBe(false);
      rmSync(join(dataDir, "capture.json"));
      writeFileSync(join(dataDir, "capture.json"), '{"on":true}');
      expect(readControls(dataDir).on).toBe(false);
      await allowed();
      expect(readControls(dataDir).on).toBe(true);
      turn(ONE, 3);
      expect(await send()).toBe("sent");
      expect(sentTurn(3)).toBe(true);
    });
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
    expect(ledgersIn(dataDir)).toEqual([]);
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
    for (const key of older) record(dataDir, session(ONE), key, undefined);
    for (const key of newer) record(dataDir, session(TWO), key, undefined);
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
    expect(text).toContain("Auto capture is off.");
    expect(text).toContain("Some turns sent before the off may still be saved");
    // Nothing is forgotten in the drop's place.
    expect(server.forgets).toEqual([]);
    expect(server.revoked).toHaveLength(1);
    expect(signedIn(dataDir)).toBe(false);
    expect(ledgersIn(dataDir)).toEqual([]);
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

  it("deletes a spool made read-only, so nothing waits after it", async () => {
    await allowed();
    turn(ONE, 1);
    chmodSync(join(dataDir, SPOOL_DIR), 0o500);
    const text = await command(["off"]);
    expect(text).toContain("Auto capture is off.");
    expect(existsSync(join(dataDir, SPOOL_DIR))).toBe(false);
    // Allowed again, nothing from before the off is sent.
    await allowed();
    await send();
    expect(server.kept.size).toBe(0);
  });

  it("that fails to write the controls leaves no turn a later allow sends, even one spooled meanwhile", async () => {
    await allowed();
    const locked = join(root, "locked");
    mkdirSync(locked);
    writeFileSync(join(locked, "capture.json"), '{"on":true}');
    rmSync(join(dataDir, "capture.json"));
    symlinkSync(join(locked, "capture.json"), join(dataDir, "capture.json"));
    chmodSync(locked, 0o500);
    let spooledMeanwhile = false;
    // A prompt lands while the off is under way, after it first deleted the spool.
    const meanwhile: typeof fetch = async (input, init) => {
      if (!spooledMeanwhile) {
        spooledMeanwhile = true;
        turn(TWO, 7);
      }
      return fetch(input, init);
    };
    try {
      await expect(command(["off"], { fetch: meanwhile })).rejects.toThrow();
    } finally {
      chmodSync(locked, 0o700);
    }
    expect(spooledMeanwhile).toBe(true);
    expect(signedIn(dataDir)).toBe(false);
    // Signed out at last, the off deleted what was spooled meanwhile.
    expect(spooled(dataDir)).toEqual([]);
    // The controls still say on: allow signs in again, and must send nothing from before.
    await allowed();
    await send();
    expect(server.kept.size).toBe(0);
  });

  it("that left the controls on and turns in the spool, signed out, sends none of them after allow", async () => {
    await allowed();
    turn(TWO, 7);
    const spool = join(dataDir, SPOOL_DIR);
    const aside = join(root, "aside");
    cpSync(spool, aside, { recursive: true });
    expect(await command(["off"])).toContain("Auto capture is off.");
    // What an off that failed part way can leave: the controls on, signed out, turns waiting.
    writeFileSync(join(dataDir, "capture.json"), '{"on":true}');
    cpSync(aside, spool, { recursive: true });
    expect(spooled(dataDir)).toHaveLength(2);
    await allowed();
    await send();
    expect(server.kept.size).toBe(0);
  });

  it("two at once both end off and signed out, with nothing waiting", async () => {
    await allowed();
    turn(ONE, 1);
    turn(TWO, 1);
    const refresh = server.issued[0]?.refreshToken;
    const texts = await Promise.all([command(["off"]), command(["off"])]);
    for (const text of texts) expect(text).toContain("Auto capture is off.");
    expect(readControls(dataDir).on).toBe(false);
    expect(signedIn(dataDir)).toBe(false);
    expect(await store.read(clock)).toBeUndefined();
    expect(spooled(dataDir)).toHaveLength(0);
    expect(new Set(server.revoked)).toEqual(new Set([refresh]));
    expect(server.kept.size).toBe(0);
    expect(await send()).toBe("off");
  });

  it("racing a send whose request is under way leaves nothing to send, and says what may be saved", async () => {
    await allowed();
    turn(ONE, 1);
    let posted: () => void = () => {};
    const underWay = new Promise<void>((resolve) => {
      posted = resolve;
    });
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // The send's POST /capture waits at the gate until the off is done.
    const held: typeof fetch = async (input, init) => {
      if (init?.method === "POST" && new URL(String(input)).pathname === "/capture") {
        posted();
        await gate;
      }
      return fetch(input, init);
    };
    const sending = runSender({
      origin: server.origin,
      dataDir,
      store,
      fetch: held,
      now: () => clock,
      sleep: async () => {},
      random: () => 0.5,
      log: () => {},
    });
    await underWay;
    const text = await command(["off"]);
    release();
    await sending;
    expect(text).toContain("Auto capture is off.");
    // The turn in flight was taken back, or the person was told it may still be saved.
    if (server.kept.size > 0) expect(text).toContain("may still be saved");
    expect(readControls(dataDir).on).toBe(false);
    expect(signedIn(dataDir)).toBe(false);
    expect(spooled(dataDir)).toHaveLength(0);
    const before = server.requests.length;
    expect(await send()).toBe("off");
    expect(server.requests.length).toBe(before);
  });

  it("with an access token that ran out renews it to take back, then revokes and signs out", async () => {
    await allowed();
    turn(ONE, 1);
    await send();
    turn(ONE, 2);
    // Two hours on, the access token has ended.
    clock += 2 * 60 * 60 * 1000;
    const text = await command(["off"]);
    expect(text).toContain("Auto capture is off.");
    expect(server.revoked.length).toBeGreaterThan(0);
    expect(signedIn(dataDir)).toBe(false);
    expect(await store.read(clock)).toBeUndefined();
    expect(spooled(dataDir)).toHaveLength(0);
  });

  it("with an access token that ran out and a refresh refused still signs out, and says so", async () => {
    await allowed();
    turn(ONE, 1);
    clock += 2 * 60 * 60 * 1000;
    server.refuseRefresh = true;
    const text = await command(["off"]);
    expect(text).toContain("Auto capture is off.");
    expect(text).toContain("may still be saved");
    expect(signedIn(dataDir)).toBe(false);
    expect(await store.read(clock)).toBeUndefined();
    expect(spooled(dataDir)).toHaveLength(0);
  });

  it("still ends off and signed out when the server answers every request with a 5xx", async () => {
    await allowed();
    turn(ONE, 1);
    const failing: typeof fetch = async () => new Response("", { status: 503 });
    const text = await command(["off"], { fetch: failing });
    expect(text).toContain("Auto capture is off.");
    expect(text).toContain("may still be saved");
    expect(text).toContain("Metaphor couldn't confirm the sign-in ended.");
    expect(readControls(dataDir).on).toBe(false);
    expect(signedIn(dataDir)).toBe(false);
    expect(await store.read(clock)).toBeUndefined();
    expect(spooled(dataDir)).toHaveLength(0);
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
    expect(text).toBe("Deleted 2 turns of this session that had not been sent.");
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
    expect(text).toContain("Auto capture is off.");
    expect(text).toContain("not signed in");
    expect(text).toContain("/metaphor:capture on");
    // Status only reads.
    expect(readdirSync(dataDir)).toEqual([]);
  });

  it("says on, what waits and what this session captured", async () => {
    await allowed();
    turn(ONE, 1);
    const text = await command(["status"]);
    expect(text).toContain("Auto capture (Beta) is on.");
    expect(text).toContain("2 turns waiting to be sent.");
    expect(text).toContain("This session captured 2 turns.");
  });
});

describe("the words kept for /metaphor:capture", () => {
  it("are never read when they can't be deleted, so never twice", () => {
    keepTyped(dataDir, session(ONE), "off", clock);
    chmodSync(join(dataDir, TYPED_DIR), 0o500);
    try {
      expect(takeTyped(dataDir, session(ONE), clock + 1000).kind).toBe("missing");
      expect(takeTyped(dataDir, session(ONE), clock + 2000).kind).toBe("missing");
    } finally {
      chmodSync(join(dataDir, TYPED_DIR), 0o700);
    }
  });

  it("are deleted when their session ends", () => {
    keepTyped(dataDir, session(ONE), "off because of a client's lawsuit", Date.now());
    run(JSON.stringify({ hook_event_name: "SessionEnd", session_id: ONE, reason: "other" }), {
      CLAUDE_PLUGIN_DATA: dataDir,
      ...ATTENDED,
    });
    expect(readdirSync(join(dataDir, TYPED_DIR))).toEqual([]);
  });

  it("are deleted by the next hook once stale, in any session", () => {
    keepTyped(dataDir, session(ONE), "allow", Date.now() - TYPED_FRESH_MS - 1_000);
    const path = join(dataDir, TYPED_DIR, `${ONE}.json`);
    const then = (Date.now() - TYPED_FRESH_MS - 1_000) / 1000;
    utimesSync(path, then, then);
    turn(TWO, 1);
    expect(existsSync(path)).toBe(false);
  });
});

describe("recall on", () => {
  it("says what is sent, and that masking can't catch every password", async () => {
    const text = await runRecallCommand(["on"], {
      dataDir,
      store: new GrantStore(dataDir, { system: undefined, slot: "recall" }),
      env: {},
    });
    expect(text).toContain("What is sent");
    expect(text).toContain("Masking can't catch every password, so don't paste one.");
  });
});

describe("recall off", () => {
  it("revokes and deletes recall's sign-in even when recall.json can't be written, then fails", async () => {
    await allowed();
    const grant = await store.read(clock);
    if (grant === undefined) throw new Error("no grant");
    const recallStore = new GrantStore(dataDir, { system: undefined, slot: "recall" });
    await recallStore.write(grant);
    expect(recallSignedIn(dataDir)).toBe(true);
    const cache = join(dataDir, RECALL_CACHE_DIR);
    mkdirSync(cache);
    writeFileSync(join(cache, "kept"), "a memory line");
    // A folder where recall.json should be: the setting can't be written.
    mkdirSync(join(dataDir, RECALL_CONFIG_FILE));
    await expect(
      runRecallCommand(["off"], {
        dataDir,
        store: recallStore,
        now: () => clock,
        sleep: async (ms) => {
          clock += ms;
        },
      }),
    ).rejects.toThrow();
    expect(server.revoked).toEqual([grant.refreshToken]);
    expect(recallSignedIn(dataDir)).toBe(false);
    expect(await recallStore.read(clock)).toBeUndefined();
    expect(existsSync(cache)).toBe(false);
  });
});

describe("the words it reads", () => {
  it("answers anything else with how to use it", async () => {
    for (const words of [["start"], ["on", "now"], ["forget-session", ONE, TWO], ["--help"]]) {
      const text = await command(words);
      expect(text).toBe(
        `Metaphor doesn't know that command, so nothing changed. Auto capture is off.\n\n${USAGE}`,
      );
      expect(exitCodeOf(text)).toBe(1);
    }
    expect(readdirSync(dataDir)).toEqual([]);
  });

  const capture = { capture: true, recall: false };
  const recall = { capture: false, recall: true };
  const both = { capture: true, recall: true };
  it.each([
    // The commands themselves.
    [["off"], capture],
    [["OFF."], capture],
    [["ｏｆｆ"], capture],
    [["off-"], capture],
    [["_off"], capture],
    [["recall", "off"], recall],
    // Other words for an off, in their plain forms.
    [["stop"], capture],
    [["stop", "capturing"], capture],
    [["disable", "capture"], capture],
    [["capture", "disabled"], capture],
    [["pause"], capture],
    [["opt", "out"], capture],
    [["opted", "out"], capture],
    [["opt-out"], capture],
    [["turn-off"], capture],
    // Each form of opt out, and an off joined to other words by hyphens.
    [["opt", "me", "out"], capture],
    [["please", "opt", "me", "out", "of", "capture"], capture],
    [["I'm", "opting-out"], capture],
    [["opts-out"], capture],
    [["capture", "turned-off", "please"], capture],
    [["capture-off"], capture],
    [["disable-capture"], capture],
    // Invisible and combining marks, and a Turkish capital İ, never hide an off.
    [["of\u200bf"], capture],
    [["st\u00adop"], capture],
    [["di\u200dsable"], capture],
    [["pa\u2060use"], capture],
    [["of\u0301f"], capture],
    [["o\u0301ff"], capture],
    [["DİSABLE"], capture],
    // A sentence with no recall in it is capture's.
    [["turn it off"], capture],
    [["turn", "it", "off,", "I", "don't", "want", "this", "recorded"], capture],
    [["capture", "off"], capture],
    [["is", "capture", "off?"], capture],
    // Recall's own off, in any form, and nothing else: recall alone.
    [["turn", "recall", "off"], recall],
    [["off", "recall"], recall],
    [["turn", "off", "recalling"], recall],
    [["stop", "recalling"], recall],
    [["recalls", "off", "please"], recall],
    [["is", "recall", "off?"], recall],
    [["recall-off"], recall],
    [["turn-off-recall"], recall],
    [["stop-recall"], recall],
    // Recall named with anything that could mean capture: both, never recall alone.
    [["turn", "off", "capturing", "but", "keep", "recall", "on"], both],
    [["turn", "capturing", "off,", "recall", "on"], both],
    [["off", "so", "you", "never", "recall", "this"], both],
    [["turn", "off", "capture", "but", "keep", "recall", "on"], both],
    [["recall", "and", "capture", "off"], both],
    [["recall", "off,", "capture", "off"], both],
    [["turn", "recall", "off", "and", "stop", "recording"], both],
    // Recall named inside a hyphenated word, and capture called automatic.
    [["turn", "off", "auto-capture", "and", "auto-recall"], both],
    [["turn", "off", "auto-recall"], both],
    [["stop", "memory-recall"], both],
    [["turn", "automatic", "&", "recall", "off"], both],
    [["auto", "+", "recall", "off"], both],
    [["pause", "automatic,", "recall"], both],
    // An opt out beside recall is unclear about its target, so it turns off more: both.
    [["stop", "recall,", "opt", "out"], both],
    [["recall", "off", "opt-out"], both],
    [["turn", "recall", "off.", "opted", "out."], both],
    [["recall", "optout"], both],
    [["opt", "out", "of", "recall"], both],
    // Everything named at once.
    [["turn", "everything", "off"], both],
    [["stop", "all"], both],
    [["turn", "metaphor", "off"], both],
  ])("reads %j as an off of %j", (words, targets) => {
    expect(offTargets(words)).toMatchObject(targets);
  });

  it("turns capture off for every off where the host has no recall", () => {
    for (const words of [
      ["recall", "off"],
      ["turn", "off", "recalling"],
      ["stop", "all"],
    ]) {
      expect(offTargets(words, false)).toMatchObject({ capture: true, recall: false });
    }
    expect(offTargets(["recall", "off"], false)?.recallNamed).toBe(true);
    expect(offTargets(["stop", "all"], false)?.recallNamed).toBe(false);
  });

  it.each([
    [["off-topic"]],
    [["off-line", "notes"]],
    [["opt", "in"]],
    [["opt", "a", "b", "c", "d", "out"]],
  ])("reads no off in %j", (words) => {
    expect(offTargets(words)).toBeUndefined();
  });

  it("counts the length in characters, not UTF-16 units", () => {
    expect(tooLong(["😀".repeat(MAX_TYPED_CHARS)])).toBe(false);
    expect(tooLong(["😀".repeat(MAX_TYPED_CHARS + 1)])).toBe(true);
    expect(tooLong(["a".repeat(500), "b".repeat(499)])).toBe(false);
    expect(tooLong(["a".repeat(500), "b".repeat(500)])).toBe(true);
  });

  it("knows the command itself from a sentence", () => {
    expect(offTargets(["off"])?.plain).toBe(true);
    expect(offTargets(["OFF"])?.plain).toBe(true);
    expect(offTargets(["recall", "off"])?.plain).toBe(true);
    expect(offTargets(["recall", "off"], false)?.plain).toBe(false);
    expect(offTargets(["off", "now"])?.plain).toBe(false);
    expect(offTargets(["is", "capture", "off?"])?.plain).toBe(false);
  });

  it.each([
    [[]],
    [["status"]],
    [["offline"]],
    [["off-topic"]],
    [["kickoff"]],
    [["recall"]],
    [["out"]],
    [["opt", "in"]],
    [["start"]],
    [["enable"]],
    [["stopwatch"]],
  ])("reads no off in %j", (words) => {
    expect(offTargets(words)).toBeUndefined();
  });

  it("reads a long run of hyphens in linear time", () => {
    const word = `a${"-".repeat(200_000)}b`;
    const started = performance.now();
    expect(offTargets([word, "off"])).toMatchObject(capture);
    // The quadratic trim this replaced took seconds on 100,000 hyphens.
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("refuses words longer than it reads, changing nothing", async () => {
    writeFileSync(join(dataDir, "capture.json"), '{"on":true}');
    const text = await command(["off", "x".repeat(1_000)]);
    expect(text).toContain("Metaphor reads at most 1000 characters, so nothing changed.");
    expect(text).toContain("Auto capture (Beta) is on.");
    expect(exitCodeOf(text)).toBe(1);
    expect(readControls(dataDir).on).toBe(true);
    // At the limit it reads them.
    expect(await command(["off", "x".repeat(996)])).toContain("Auto capture is off.");
  });

  it("runs each off even when the other fails, then fails", async () => {
    const ran: string[] = [];
    const failing = async (): Promise<string> => {
      ran.push("recall");
      throw new Error("recall failed");
    };
    const working = async () => {
      ran.push("capture");
      return "capture off";
    };
    const targets = { capture: true, recall: true, recallNamed: true, plain: false };
    const on = () => true;
    await expect(
      runOff(targets, { capture: working, recall: { off: failing, on } }, dataDir),
    ).rejects.toThrow("recall failed");
    await expect(
      runOff(targets, { capture: failing, recall: { off: working, on } }, dataDir),
    ).rejects.toThrow("recall failed");
    expect(ran).toEqual(["recall", "capture", "capture", "recall"]);
  });

  it("says what it turned off, what is still on, and how to turn it back on", async () => {
    writeFileSync(join(dataDir, "capture.json"), '{"on":true}');
    let recallIsOn = true;
    const offs = {
      capture: async () => "c",
      recall: { off: async () => "r", on: () => recallIsOn },
    };
    const read = (capture: boolean, recall: boolean, plain = false) => ({
      capture,
      recall,
      recallNamed: recall,
      plain,
    });
    expect(await runOff(read(true, false, true), offs, dataDir)).toBe(
      [
        "c",
        "Recall before each prompt is still on: /metaphor:capture recall off turns it off.",
        "To turn capture back on, run /metaphor:capture allow.",
      ].join("\n"),
    );
    expect(await runOff(read(true, false), offs, dataDir)).toBe(
      [
        "Metaphor read an off in what you typed, so it turned off capture.",
        "c",
        "Recall before each prompt is still on: /metaphor:capture recall off turns it off.",
        "To turn capture back on, run /metaphor:capture allow.",
      ].join("\n"),
    );
    expect(await runOff(read(false, true), offs, dataDir)).toBe(
      [
        "Metaphor read an off in what you typed, so it turned off recall.",
        "r",
        "Auto capture (Beta) is still on: /metaphor:capture off turns it off.",
        "To turn recall back on, run /metaphor:capture recall allow.",
      ].join("\n"),
    );
    expect(await runOff(read(true, true), offs, dataDir)).toBe(
      [
        "Metaphor read an off in what you typed, so it turned off capture and recall.",
        "r",
        "c",
        "To turn capture back on, run /metaphor:capture allow.",
        "To turn recall back on, run /metaphor:capture recall allow.",
      ].join("\n"),
    );
    recallIsOn = false;
    expect(await runOff(read(true, false, true), offs, dataDir)).toBe(
      "c\nRecall before each prompt is off.\nTo turn capture back on, run /metaphor:capture allow.",
    );
    // A host without recall turns capture off, even for recall's own off, and says it has none.
    expect(await runOff(read(false, true, true), { capture: offs.capture }, dataDir)).toBe(
      "c\nClaude Code has no recall to turn off.\nTo turn capture back on, run /metaphor:capture allow.",
    );
  });

  it("fails when there is no data folder", () => {
    expect(exitCodeOf(noDataText())).toBe(1);
  });

  it("takes the data folder and session from its flags, and only an absolute folder", () => {
    expect(argsOf(["--data", "/d", "--session", ONE, "--", "off", ""], {})).toEqual({
      dataDir: "/d",
      session: ONE,
      typed: false,
      words: ["off", ""],
    });
    // With --typed the words come from the hook, never from the command line.
    expect(argsOf(["--data", "/d", "--typed", "--", "allow"], {})).toMatchObject({
      typed: true,
      words: [],
    });
    expect(argsOf(["--data", "rel", "--", "status"], {}).dataDir).toBeUndefined();
    expect(argsOf(["--data", "", "--"], { CLAUDE_PLUGIN_DATA: "/env" }).dataDir).toBe("/env");
    expect(argsOf(["--session", "a b", "--"], {}).session).toBeUndefined();
  });
});

describe("forget-session in a terminal, which is in no session", () => {
  const terminal = (words: string[], extra: Partial<CommandContext> = {}) =>
    command(words, { session: undefined, ...extra });

  it("lists the sessions to pick from, the latest last, then forgets the one picked", async () => {
    await allowed();
    turn(ONE, 1);
    turn(TWO, 1);
    turn(TWO, 2);
    await send();
    const files = readdirSync(join(dataDir, LEDGER_DIR)).filter((name) => name.endsWith(".log"));
    expect(files).toHaveLength(2);
    // The ledger's own time says when a session was last used, so the older is set back an hour.
    const older = files.find((name) =>
      readFileSync(join(dataDir, LEDGER_DIR, name), "utf8").includes(keysOf(ONE, 1)[0] ?? "?"),
    );
    const back = new Date(Date.now() - 3_600_000);
    utimesSync(join(dataDir, LEDGER_DIR, older ?? "?"), back, back);

    const listed = await terminal(["forget-session"]);
    expect(server.forgets).toEqual([]);
    const rows = [...listed.matchAll(/^ {2}([0-9a-f]{12}) {2}(.*), (\d+) turns$/gm)];
    expect(rows.map((row) => row[3])).toEqual(["2", "4"]);
    expect(rows[0]?.[2]).toBe(
      new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(back),
    );
    expect(listed).not.toContain(ONE);
    expect(listed).toContain("/metaphor:capture forget-session with its code.");

    const said = await terminal(["forget-session", rows[1]?.[1] ?? "?"]);
    expect(said).toBe("Forgot 4 turns that session captured.");
    expect([...server.kept.keys()].sort()).toEqual(keysOf(ONE, 1).sort());
    expect(await terminal(["forget-session"])).toContain(rows[0]?.[1]);
    expect(await terminal(["forget-session"])).not.toContain(rows[1]?.[1]);
  });

  it("forgets neither of two sessions a code fits", async () => {
    await allowed();
    mkdirSync(join(dataDir, LEDGER_DIR), { recursive: true, mode: 0o700 });
    const code = "0123456789ab";
    // No real pair is known, so the two ledgers' names are made up.
    for (const [n, last] of ["c", "d"].entries()) {
      const name = `${code}${last.repeat(64 - code.length)}.log`;
      writeFileSync(join(dataDir, LEDGER_DIR, name), `${keysOf(ONE, n + 1).join("\n")}\n`);
    }
    const listed = await terminal(["forget-session"]);
    expect(listed.split(`  ${code}  `)).toHaveLength(3);
    expect(await terminal(["forget-session", code])).not.toContain("Forgot");
    expect(server.forgets).toEqual([]);
    // More of the hash names one.
    expect(await terminal(["forget-session", `${code}cccc`])).toContain("Forgot 2 turns");
  });

  it("finishes a forget that a limit stopped, by the same code", async () => {
    await allowed();
    turn(ONE, 1);
    await send();
    server.forgetScript.push(() => Response.json({}, { status: 429 }));
    const code = /^ {2}([0-9a-f]{12})/m.exec(await terminal(["forget-session"]))?.[1] ?? "?";
    expect(await terminal(["forget-session", code])).toContain("2 turns are left to forget");
    expect(await terminal(["forget-session"])).toContain(code);
    expect(await terminal(["forget-session", code])).toContain("Forgot 2 turns");
    expect(server.kept.size).toBe(0);
  });

  it("says Metaphor refused, never signed out, when a new token is refused too", async () => {
    await allowed();
    turn(ONE, 1);
    await send();
    const no = () => Response.json({}, { status: 401 });
    server.forgetScript.push(no, no);
    const said = await command(["forget-session"]);
    expect(said).toBe(
      "2 turns are left to forget. Metaphor refused the forget: forget them in the console.",
    );
    expect(signedIn(dataDir)).toBe(true);
    expect(await command(["forget-session"])).toContain("Forgot 2 turns");
  });

  it("says so when there is nothing to pick, or no session has the code", async () => {
    expect(await terminal(["forget-session"])).toBe(
      "No session here has captured turns to forget.",
    );
    for (const code of ["0123456789ab", "0123456789AB", "0123456789abc", "0123456789"]) {
      expect(await terminal(["forget-session", code])).toBe(
        `No session here has the code ${code}. /metaphor:capture forget-session lists them.`,
      );
    }
  });

  it("takes a code in capitals, and an ID that looks like a code", async () => {
    await allowed();
    const hex = "0a1b2c3d4e5f";
    turn(ONE, 1);
    turn(hex, 1);
    const code = createHash("sha256").update(ONE).digest("hex").slice(0, 12);
    expect(await terminal(["forget-session"])).toContain(code);
    const deleted = "Deleted 2 turns of that session that had not been sent.";
    expect(await terminal(["forget-session", code.toUpperCase()])).toBe(deleted);
    expect(await terminal(["forget-session", hex])).toBe(deleted);
    expect(spooled(dataDir)).toEqual([]);
  });
});

describe("METAPHOR_CAPTURE=off", () => {
  const env = { METAPHOR_CAPTURE: "off" };

  it("is said in a session wherever capture is said to be on", async () => {
    await allowed();
    const line = "METAPHOR_CAPTURE=off is set, so nothing from this session is captured.";
    for (const words of [["status"], ["on"], ["allow"]]) {
      expect(await command(words, { env })).toContain(line);
      expect(await command(words, { env: { METAPHOR_CAPTURE: "on" } })).not.toContain(line);
    }
    const said = await command(["allow"], { env });
    expect(said).toContain(`Auto capture (Beta) is on. ${line}`);
    expect(said).not.toContain("from your next message");
    // In a window open before the sign-in too.
    const once = { leftOut: true } as OneSignIn;
    expect(alreadyOnText("Auto capture (Beta)", "", once, line)).toContain(line);
  });

  it("is said of what is started from a terminal, not of a session", async () => {
    await allowed();
    expect(await command(["status"], { env, session: undefined })).toContain(
      "METAPHOR_CAPTURE=off is set here: Claude Code captures nothing when it is started with that.",
    );
  });
});

describe("turns deleted here unsent", () => {
  const LINE =
    "3 captured turns were deleted here before Metaphor took them. Turns wait at most 7 days, and at most 1,000 of them or 10 MB.";
  const age = () => {
    for (const name of readdirSync(join(dataDir, SPOOL_DIR))) {
      const old = new Date(clock - 8 * 24 * 60 * 60 * 1000);
      utimesSync(join(dataDir, SPOOL_DIR, name), old, old);
    }
  };

  it("are said by status until a person has read it, then no more", async () => {
    await allowed();
    turn(ONE, 1);
    turn(ONE, 2);
    age();
    // The next turn's own spool deletes the old ones.
    enforceCaps(dataDir, clock);
    expect(await command(["status"])).toContain("4 captured turns were deleted here");
    // No one may have read that answer, so it is said again.
    let shown = () => {};
    const said = await command(["status"], {
      onNotice: (notice) => {
        if (notice.line.includes("deleted here")) shown = () => notice.done(true);
        else notice.done(false);
      },
    });
    expect(said).toContain("4 captured turns were deleted here");
    shown();
    expect(await command(["status"])).not.toContain("deleted here");
  });

  it("counts drops since the answer was made as not told", async () => {
    await allowed();
    for (let n = 0; n < 3; n += 1) countDropped(dataDir, "unsent");
    const notice = claimDropped(dataDir);
    expect(notice?.line).toBe(LINE);
    // Another process is saying it.
    expect(claimDropped(dataDir)).toBeUndefined();
    notice?.done(false);
    // It didn't go out, so it is still to be said.
    expect(droppedLine(dataDir)).toBe(LINE);
    const again = claimDropped(dataDir);
    expect(again?.line).toBe(LINE);
    countDropped(dataDir, "refused");
    again?.done(true);
    expect(droppedLine(dataDir)).toBe(
      `${LINE} 1 captured turn was refused by Metaphor, so it isn't saved.`,
    );
  });

  it("are said under a prompt typed in Claude Code's terminal, once a day", async () => {
    await allowed();
    writeFileSync(join(dataDir, "capture-context-told"), `told ${Date.now() - 1000}\n`);
    const env = { CLAUDE_PLUGIN_DATA: dataDir, ...ATTENDED, CLAUDE_CODE_ENTRYPOINT: "cli" };
    const typed = async (n: number) => {
      countDropped(dataDir, "unsent");
      const payload = promptPayload(`Prompt ${n} says a thing`, {
        prompt_id: promptId(n),
        cwd: repo,
      });
      const out = await runHook(JSON.stringify(payload), env, { home: root });
      return out === undefined ? undefined : JSON.parse(out).systemMessage;
    };
    expect(await typed(1)).toBe(
      "1 captured turn was deleted here before Metaphor took it. Turns wait at most 7 days, and at most 1,000 of them or 10 MB. /metaphor:capture status says whether sending works now.",
    );
    expect(await typed(2)).toBeUndefined();
    const yesterday = new Date(Date.now() - 25 * 60 * 60 * 1000);
    utimesSync(join(dataDir, DROPPED_TOLD_FILE), yesterday, yesterday);
    expect(await typed(3)).toContain("2 captured turns were deleted here");
    // A mark dated ahead, by a clock since set back, holds nothing back.
    const ahead = new Date(Date.now() + 60 * 60 * 1000);
    utimesSync(join(dataDir, DROPPED_TOLD_FILE), ahead, ahead);
    expect(await typed(4)).toContain("deleted here");
  });

  it("never stop a turn from being kept when they can't be noted", async () => {
    await allowed();
    mkdirSync(join(dataDir, DROPPED_FILE));
    turn(ONE, 1);
    age();
    turn(ONE, 2);
    const left = spooled(dataDir).map((entry) => entry.key);
    expect(left.sort()).toEqual(keysOf(ONE, 2).sort());
    // Noted for a forget as well, which comes after the drop.
    const session = sessionIdOf(ONE);
    expect(session === undefined ? 0 : countKeys(dataDir, session)).toBe(4);
  });

  it("go with the spool when capture is turned off", async () => {
    await allowed();
    countDropped(dataDir, "unsent");
    await command(["off"]);
    expect(droppedLine(dataDir)).toBeUndefined();
  });
});
