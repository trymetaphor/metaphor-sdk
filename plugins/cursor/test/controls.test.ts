// The controls a person runs in a terminal (src/controls.ts, and the plugin core's
// recall-command.ts): capture's, from the core, under Cursor's name and folder, and recall's own,
// whose sign-in is kept apart.
// Recall's sign-in runs against the core's stand-in for the MCP host, on 127.0.0.1.

import { createHash } from "node:crypto";
import {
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
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CLAUDE_CODE,
  GrantStore,
  GrantUnreadableError,
  host,
  PRODUCTION_ORIGIN,
  RECALL_SIGNED_IN_FILE,
  SIGNED_IN_FILE,
  SPOOL_DIR,
  spooled,
  takeLock,
  useHost,
} from "@metaphorlabs/claude-code-plugin/core";
import {
  RECALL_CACHE_DIR,
  RECALL_LOCK,
  recallOn,
  setRecall,
} from "@metaphorlabs/plugin-core/recall";
import {
  type RecallCommandContext,
  recallClientName,
  runRecallCommand,
} from "@metaphorlabs/plugin-core/recall-command";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LEDGER_DIR } from "../../claude-code/src/ledger.ts";
import type { Backend, Kept } from "../../claude-code/src/token-store.ts";
import { browser, type FakeServer, fakeServer } from "../../claude-code/test/fake-server.ts";
import { STUCK, stuckStore } from "../../claude-code/test/stuck-keychain.ts";
import { commandOutput } from "../src/controls.ts";
import { cursorDataDir } from "../src/data-dir.ts";
import { ATTENDED_ENV, CURSOR, RECALL_CLIENT_NAME } from "../src/host.ts";
import { holdReply, PENDING_DIR } from "../src/pending.ts";
import { run } from "../src/run.ts";
import { afterAgentResponse, beforeSubmitPrompt, j, SESSION, stop } from "./fixtures.ts";

let root: string;
let dataDir: string;
let env: Record<string, string>;
let server: FakeServer;

const fileStore = (dir: string, slot: "capture" | "recall") =>
  slot === "recall"
    ? new GrantStore(dir, { system: undefined, slot: "recall" })
    : new GrantStore(dir, { system: undefined });

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "cursor-controls-")));
  env = { XDG_DATA_HOME: join(root, "data") };
  dataDir = cursorDataDir(env, "linux", root) as string;
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  server = await fakeServer();
});

afterEach(async () => {
  await server.close();
  rmSync(root, { recursive: true, force: true });
  useHost(CLAUDE_CODE);
});

const controls = (...argv: string[]) =>
  commandOutput(argv, env, { home: root, platform: "linux", storeOf: fileStore });

describe("the controls", () => {
  it("speak as Cursor's, and name Cursor's own command", async () => {
    const help = await controls("help");
    expect(host()).toBe(CURSOR);
    expect(help).toContain(CURSOR.command);
    expect(help).toContain(`${CURSOR.command} recall`);
    for (const words of [["status"], ["on"], ["recall"], ["recall", "on"], ["nonsense"]]) {
      expect(await controls(...words)).not.toMatch(/Claude|\/metaphor:capture/);
    }
  });

  it("keep their state in Cursor's folder, never Claude Code's", async () => {
    env.CLAUDE_PLUGIN_DATA = join(root, "claude-code");
    await controls("off");
    expect(existsSync(join(root, "claude-code"))).toBe(false);
    expect(readdirSync(dataDir)).toContain("capture.json");
  });

  it.each([[["off"]], [["off", "now"]], [["OFF."]]])(
    "turn capture off and drop every held reply, for %j",
    async (words) => {
      writeFileSync(join(dataDir, "capture.json"), '{"on":true}');
      holdReply(
        dataDir,
        "0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e" as never,
        { turn: "a" as never, text: "x" },
        Date.now(),
      );
      expect(existsSync(join(dataDir, PENDING_DIR))).toBe(true);
      expect(await controls(...words)).toContain("Automatic capture is off.");
      expect(JSON.parse(readFileSync(join(dataDir, "capture.json"), "utf8")).on).toBe(false);
      expect(existsSync(join(dataDir, PENDING_DIR))).toBe(false);
    },
  );

  it.each([[["help", "off"]], [["help", "me", "turn", "it", "off"]], [["turn it off"]]])(
    "turn capture off, never answer with the usage, for %j",
    async (words) => {
      const file = join(dataDir, "capture.json");
      writeFileSync(file, '{"on":true}');
      const said = await controls(...words);
      expect(said).toContain("Automatic capture is off.");
      expect(said).not.toContain("Usage:");
      expect(JSON.parse(readFileSync(file, "utf8")).on).toBe(false);
    },
  );

  it("turn capture off alone, and say recall is still on and how to turn it off", async () => {
    writeFileSync(join(dataDir, "capture.json"), '{"on":true}');
    setRecall(dataDir, true);
    const said = await controls("turn", "it", "off");
    expect(said).toContain(
      `Recall before each prompt is still on: ${CURSOR.command} recall off turns it off.`,
    );
    expect(said).toContain(`To turn capture back on, run ${CURSOR.command} allow.`);
    expect(recallOn(dataDir)).toBe(true);
  });

  it("say each line of a plain off once, and nothing of a host without recall", async () => {
    writeFileSync(join(dataDir, "capture.json"), '{"on":true}');
    setRecall(dataDir, true);
    const said = await controls("off");
    expect(said.split(`To turn capture back on, run ${CURSOR.command} allow.`)).toHaveLength(2);
    expect(said.split("Recall before each prompt is still on")).toHaveLength(2);
    expect(said).not.toContain("has no recall");
  });

  it.each([
    [["turn", "recall", "off"]],
    [["off", "recall"]],
    [["is", "recall", "off?"]],
    [["turn", "off", "recalling"]],
    [["stop", "recalling"]],
    [["recall-off"]],
  ])("turn only recall off when recall is named, for %j", async (words) => {
    const file = join(dataDir, "capture.json");
    writeFileSync(file, '{"on":true}');
    setRecall(dataDir, true);
    const said = await controls(...words);
    expect(said).toContain("Recall is off");
    expect(recallOn(dataDir)).toBe(false);
    expect(JSON.parse(readFileSync(file, "utf8")).on).toBe(true);
  });

  it.each([
    [["recall", "and", "capture", "off"]],
    [["recall", "off,", "capture", "off"]],
    // Recall named with any word that could mean capture: both off, never recall alone.
    [["turn", "off", "capturing", "but", "keep", "recall", "on"]],
    [["turn", "capturing", "off,", "recall", "on"]],
    [["off", "so", "you", "never", "recall", "this"]],
    [["turn", "off", "auto-capture", "and", "auto-recall"]],
    [["automatic", "&", "recall", "off"]],
    [
      [
        "turn",
        "it",
        "off,",
        "I",
        "don't",
        "want",
        "my",
        "agents",
        "to",
        "recall",
        "any",
        "of",
        "this",
      ],
    ],
    [["stop", "everything"]],
  ])("turn both off when both are named, or could be, for %j", async (words) => {
    const file = join(dataDir, "capture.json");
    writeFileSync(file, '{"on":true}');
    setRecall(dataDir, true);
    const said = await controls(...words);
    expect(said).toContain("Recall is off");
    expect(said).toContain("Automatic capture is off.");
    expect(recallOn(dataDir)).toBe(false);
    expect(JSON.parse(readFileSync(file, "utf8")).on).toBe(false);
  });

  it("drop every held reply even when signing out fails", async () => {
    writeFileSync(join(dataDir, "capture.json"), '{"on":true}');
    holdReply(
      dataDir,
      "0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e" as never,
      { turn: "a" as never, text: "x" },
      Date.now(),
    );
    const said = await commandOutput(["off"], env, {
      home: root,
      platform: "linux",
      storeOf: (dir, slot) => {
        const store = fileStore(dir, slot);
        store.removeSurely = async () => {
          throw new Error("no keychain program");
        };
        return store;
      },
    });
    expect(said).toContain("Metaphor failed before it finished. Automatic capture is off.");
    expect(existsSync(join(dataDir, PENDING_DIR))).toBe(false);
  });

  it("print a fixed line, never an error's own words", async () => {
    const broken = await commandOutput(["status"], env, {
      home: root,
      platform: "linux",
      storeOf: () => {
        throw new Error(`/Users/someone/secret-path`);
      },
    });
    expect(broken).toBe(
      `Metaphor failed before it finished. Automatic capture is off. Recall before each prompt is off. Run ${CURSOR.command} status to see more.`,
    );
  });
});

function recallContext(part: Partial<RecallCommandContext> = {}): RecallCommandContext {
  return {
    dataDir,
    store: fileStore(dataDir, "recall"),
    origin: server.origin,
    open: browser(),
    sleep: async () => undefined,
    ...part,
  };
}

const recall = (words: string[], part: Partial<RecallCommandContext> = {}) => {
  useHost(CURSOR);
  return runRecallCommand(words, recallContext(part));
};

describe("recall's controls", () => {
  it("are off until allowed, and say what recall sends before anything is", async () => {
    expect(await recall([])).toContain("Recall before each prompt is off.");
    const said = await recall(["on"]);
    expect(said).toContain("about 400 tokens");
    expect(said).toContain("1.5 seconds");
    expect(said).toContain("allow");
    expect(recallOn(dataDir)).toBe(false);
    expect(server.requests).toEqual([]);
  });

  it("signs in for memory alone, under recall's own name, and turns on", async () => {
    const said = await recall(["allow"]);
    expect(said).toContain("Recall is on.");
    expect(server.authorizeUrls[0]?.searchParams.get("scope")).toBe("memory offline_access");
    expect(recallOn(dataDir)).toBe(true);
    expect(existsSync(join(dataDir, RECALL_SIGNED_IN_FILE))).toBe(true);
    // Capture is not signed in by recall's sign-in.
    expect(existsSync(join(dataDir, SIGNED_IN_FILE))).toBe(false);
    expect(RECALL_CLIENT_NAME).toBe("Metaphor recall for Cursor");
    expect(recallClientName()).toBe(RECALL_CLIENT_NAME);
    // Allowing again needs no second sign-in.
    await recall(["allow"]);
    expect(server.authorizeUrls).toHaveLength(1);
  });

  it("stays off when the person keeps memory out of the sign-in, in recall's own words", async () => {
    server.grantScope = "offline_access";
    expect(await recall(["allow"])).toBe(
      "The sign-in didn't allow access to your memory, so recall stays off.",
    );
    expect(recallOn(dataDir)).toBe(false);
    expect(existsSync(join(dataDir, RECALL_SIGNED_IN_FILE))).toBe(false);
  });

  it("says the keychain is locked rather than signing in again", async () => {
    const locked = {
      read: async () => {
        throw new GrantUnreadableError();
      },
      refused: async () => false,
      spent: async () => false,
    } as unknown as GrantStore;
    expect(await recall(["allow"], { store: locked })).toContain("keychain is locked");
    expect(server.authorizeUrls).toEqual([]);
  });

  it("turns off, revokes the sign-in and deletes it, and forgets the conversations' cache", async () => {
    await recall(["allow"]);
    mkdirSync(join(dataDir, RECALL_CACHE_DIR), { recursive: true });
    const said = await recall(["off"]);
    expect(said).toBe("Recall is off, and this machine is signed out of recall.");
    expect(server.revoked).toEqual([server.issued[0]?.refreshToken]);
    expect(recallOn(dataDir)).toBe(false);
    expect(existsSync(join(dataDir, RECALL_SIGNED_IN_FILE))).toBe(false);
    expect(existsSync(join(dataDir, RECALL_CACHE_DIR))).toBe(false);
  });

  it("waits for a refresher before it revokes, and then still signs out", async () => {
    await recall(["allow"]);
    const held = takeLock(dataDir, Date.now(), RECALL_LOCK);
    let clock = 0;
    let waits = 0;
    const said = await recall(["off"], {
      now: () => clock,
      sleep: async (ms) => {
        waits += 1;
        clock += ms;
        if (clock >= 1000) held?.release();
      },
    });
    expect(waits).toBe(10);
    expect(said).toBe("Recall is off, and this machine is signed out of recall.");
  });

  it("revokes a grant left in the file once a keychain appears, as well as the keychain's", async () => {
    // Signed in where no keychain answered, so the grant went to the file.
    await recall(["allow"]);
    let record: string | undefined;
    const keychain: Backend = {
      kind: "keychain",
      read: async (): Promise<Kept> =>
        record === undefined ? { status: "missing" } : { status: "kept", record },
      write: async (next) => {
        record = next;
        return true;
      },
      remove: async () => {
        record = undefined;
      },
    };
    const withKeychain = new GrantStore(dataDir, { system: keychain, slot: "recall" });
    // A keychain answers now: the file is ignored, and a second grant lives in the keychain.
    const filed = await fileStore(dataDir, "recall").read(Date.now());
    record = JSON.stringify({ ...filed, refreshToken: "second" });
    const said = await recall(["off"], { store: withKeychain });
    expect(said).toBe("Recall is off, and this machine is signed out of recall.");
    expect(server.revoked.sort()).toEqual([server.issued[0]?.refreshToken, "second"].sort());
    expect(existsSync(join(dataDir, RECALL_SIGNED_IN_FILE))).toBe(false);
    expect(record).toBeUndefined();
  });

  it("says when the server couldn't confirm the sign-out", async () => {
    await recall(["allow"]);
    const down = (async () => new Response("", { status: 503 })) as typeof fetch;
    const said = await recall(["off"], { fetch: down });
    expect(said).toContain("couldn't confirm");
    expect(existsSync(join(dataDir, RECALL_SIGNED_IN_FILE))).toBe(false);
  });

  it("leaves capture's sign-in alone, and capture's off leaves recall's", async () => {
    await recall(["allow"]);
    setRecall(dataDir, true);
    await controls("off");
    expect(existsSync(join(dataDir, RECALL_SIGNED_IN_FILE))).toBe(true);
    expect(recallOn(dataDir)).toBe(true);
  });

  it("answers extra words with the usage", async () => {
    expect(await recall(["on", "now"])).toContain("Usage:");
    expect(await recall(["maybe"])).toContain("Usage:");
  });

  it.each([[["off", "now"]], [["OFF."]], [["off now"]]])("turns off for %j", async (words) => {
    setRecall(dataDir, true);
    expect(await recall(words)).toContain("Recall is off");
    expect(recallOn(dataDir)).toBe(false);
  });
});

describe("an off whose sign-in the keychain keeps", () => {
  const cases = STUCK.flatMap((fault) => [
    { fault, slot: "capture" as const, words: ["off"] },
    { fault, slot: "recall" as const, words: ["recall", "off"] },
  ]);
  it.each(cases)("never says $slot is signed out: $fault", async ({ fault, slot, words }) => {
    useHost(CURSOR);
    const store = await stuckStore(dataDir, slot, fault, server.origin);
    const said = await commandOutput(words, env, {
      home: root,
      platform: "linux",
      storeOf: (dir, use) => (use === slot ? store : fileStore(dir, use)),
    });
    expect(said).toContain("so the sign-in couldn't be deleted.");
    expect(said).not.toMatch(/signed out|deleted here/);
    expect(store.ended()).toBe(true);
  });
});

describe("forget-session, from the terminal Cursor's person has", () => {
  const OTHER = "0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e";
  const realFetch = globalThis.fetch;
  let forgets: string[][];

  beforeEach(async () => {
    forgets = [];
    // The command takes no origin, so the server is this stand-in, and nothing else is asked.
    globalThis.fetch = async (input, init) => {
      if (String(input) !== `${PRODUCTION_ORIGIN}/capture/forget`) {
        throw new Error(`A test asked ${String(input)}: nothing may be reached`);
      }
      forgets.push(JSON.parse(String(init?.body)).keys);
      return Response.json({ id: "f", state: "pending" }, { status: 202 });
    };
    writeFileSync(join(dataDir, "capture.json"), '{"on":true}');
    await fileStore(dataDir, "capture").write({
      origin: PRODUCTION_ORIGIN,
      clientId: "client",
      tokenEndpoint: `${PRODUCTION_ORIGIN}/auth/token`,
      revocationEndpoint: undefined,
      accessToken: j("access", "-token"),
      refreshToken: j("refresh", "-token"),
      accessExpiresAt: Date.now() + 3_600_000,
      grantedAt: Date.now(),
    });
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  const hook = (payload: Record<string, unknown>) =>
    run(
      JSON.stringify(payload),
      { ...env, [ATTENDED_ENV]: "1" },
      { home: root, platform: "linux" },
    );

  it("forgets the session picked: its turns, and the reply still held", async () => {
    await hook(beforeSubmitPrompt());
    await hook(afterAgentResponse());
    await hook(beforeSubmitPrompt({ conversation_id: OTHER, prompt: "Keep this other one." }));
    await hook(afterAgentResponse({ conversation_id: OTHER }));
    const later = new Date(Date.now() + 60_000);
    const ledgers = join(dataDir, LEDGER_DIR);
    const mine = createHash("sha256").update(SESSION).digest("hex");
    const name = readdirSync(ledgers).find((file) => file.startsWith(mine)) ?? "?";
    utimesSync(join(ledgers, name), later, later);

    const listed = await controls("forget-session");
    expect(listed).toContain(`${CURSOR.command} forget-session with its code.`);
    const codes = [...listed.matchAll(/^ {2}([0-9a-f]{12}) /gm)].map((row) => row[1]);
    expect(codes).toHaveLength(2);
    expect(codes[1]).toBe(mine.slice(0, 12));

    const said = await controls("forget-session", codes[1] ?? "?");
    // Neither was sent, so neither is said to be forgotten too.
    expect(said).toBe("Deleted 2 turns of that session that had not been sent.");
    expect(forgets).toHaveLength(1);
    expect(spooled(dataDir).map((turn) => turn.text)).toEqual(["Keep this other one."]);
    expect(readdirSync(join(dataDir, PENDING_DIR))).toEqual([`${OTHER}.json`]);
    // The turn ends after the forget: its reply is gone, so nothing of it is kept.
    await hook(stop());
    expect(spooled(dataDir)).toHaveLength(1);
  });

  it("lists a session that holds only a reply, and forgets it", async () => {
    await hook(beforeSubmitPrompt({ prompt: "ok" }));
    await hook(afterAgentResponse());
    const listed = await controls("forget-session");
    const code = /^ {2}([0-9a-f]{12}) .*, 1 turn$/m.exec(listed)?.[1] ?? "?";
    expect(await controls("forget-session", code)).toBe(
      "Deleted 1 turn of that session that had not been sent.",
    );
    await hook(stop());
    expect(spooled(dataDir)).toEqual([]);
  });

  it("keeps no reply of a turn still running at the forget, and the next turn whole", async () => {
    await hook(beforeSubmitPrompt());
    await controls("forget-session", SESSION);
    await hook(afterAgentResponse());
    await hook(stop());
    expect(spooled(dataDir)).toEqual([]);
    const next = "b7b8c9d0-e1f2-4a3b-8c4d-5e6f7a8b9c0d";
    await hook(beforeSubmitPrompt({ generation_id: next, prompt: "Rename it back, please." }));
    await hook(afterAgentResponse({ generation_id: next }));
    await hook(stop({ generation_id: next }));
    expect(spooled(dataDir)).toHaveLength(2);
  });

  it("says a session from before the last sign-in may be in another account", async () => {
    await hook(beforeSubmitPrompt());
    const sent = () => rmSync(join(dataDir, SPOOL_DIR), { recursive: true });
    sent();
    const store = fileStore(dataDir, "capture");
    const kept = await store.read(Date.now());
    if (kept === undefined) throw new Error("no grant");
    await store.write({ ...kept, grantedAt: Date.now() + 1000 });
    expect(await controls("forget-session", SESSION)).toContain(
      "If that was another account, what went to it is still there",
    );
    await hook(beforeSubmitPrompt());
    sent();
    await store.write({ ...kept, grantedAt: Date.now() - 60_000 });
    expect(await controls("forget-session", SESSION)).toBe("Forgot 1 turn that session captured.");
  });

  it("holds no reply on disk under METAPHOR_CAPTURE=off, and status says the setting", async () => {
    env.METAPHOR_CAPTURE = "off";
    await hook(beforeSubmitPrompt());
    await hook(afterAgentResponse());
    expect(existsSync(join(dataDir, PENDING_DIR))).toBe(false);
    expect(await controls("status")).toContain(
      "METAPHOR_CAPTURE=off is set here: Cursor captures nothing when it is started with that.",
    );
  });
});
