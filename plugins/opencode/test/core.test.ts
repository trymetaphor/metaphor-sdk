// What the plugin does with OpenCode's values (src/core.ts): which sessions a person is at, which
// reply ends a turn, what capture keeps, what recall adds, and what the session is told.

import { execFileSync } from "node:child_process";
import {
  existsSync,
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
import {
  CLAUDE_CODE,
  type Grant,
  GrantStore,
  SIGNED_IN_FILE,
  type Slot,
  SPOOL_DIR,
  spooled,
  takeCounts,
  useHost,
} from "@metaphorlabs/claude-code-plugin/core";
import { resultOf, toolAnswerOf } from "@metaphorlabs/mcp";
import { RECALL_CACHE_DIR, setRecall } from "@metaphorlabs/plugin-core/recall";
import { runRecallCommand } from "@metaphorlabs/plugin-core/recall-command";
import { erased, forgotten } from "@metaphorlabs/plugin-core/recall-late";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LEDGER_DIR } from "../../claude-code/src/ledger.ts";
import { TOLD_FILE } from "../../claude-code/src/told.ts";
import { toldLongAgo } from "../../claude-code/test/fixtures.ts";
import { commandOutput } from "../src/controls.ts";
import {
  attendedSession,
  Core,
  type CoreOptions,
  type Entry,
  envFor,
  MAX_SESSIONS,
  replyOf,
  type Session,
} from "../src/core.ts";
import { ATTENDED_ENV, OPENCODE } from "../src/host.ts";
import {
  answered,
  assistant,
  j,
  MESSAGE,
  NOW,
  ORIGIN,
  PROMPT,
  REPLY,
  SESSION,
  user,
} from "./fixtures.ts";

const HOUR = 60 * 60 * 1000;
const LINE = "- Releases: the team ships on Thursdays (2026-11-02) [from m1]";

let root: string;
let dataDir: string;
let folder: string;
/** Work handed to the background, not yet run. */
let work: (() => Promise<unknown>)[];
let sent: string[];

beforeEach(() => {
  useHost(OPENCODE);
  root = realpathSync(mkdtempSync(join(tmpdir(), "opencode-core-")));
  dataDir = join(root, "data");
  folder = join(root, "code", "example");
  mkdirSync(folder, { recursive: true });
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  work = [];
  sent = [];
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  useHost(CLAUDE_CODE);
});

const fileStore = (dir: string, slot: Slot) => new GrantStore(dir, { system: undefined, slot });

/** A server that answers every recall with `text`, and counts what it was sent. */
function server(text: string): typeof fetch {
  return (async (input: string | URL | Request) => {
    sent.push(String(input));
    return Response.json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text }] } });
  }) as typeof fetch;
}

function core(options: Partial<CoreOptions> = {}): Core {
  return new Core({
    dataDir,
    home: root,
    now: () => NOW,
    origin: ORIGIN,
    storeOf: fileStore,
    fetch: server(LINE),
    background: (task) => {
      work.push(task);
    },
    ...options,
  });
}

const session = (part: Partial<Session> = {}): Session => ({
  id: SESSION,
  directory: folder,
  ...part,
});

function captureOn(): void {
  writeFileSync(join(dataDir, "capture.json"), JSON.stringify({ on: true }));
  writeFileSync(join(dataDir, SIGNED_IN_FILE), "");
}

function grant(): Grant {
  return {
    origin: ORIGIN,
    clientId: "client-1",
    tokenEndpoint: `${ORIGIN}/auth/oauth2/token`,
    revocationEndpoint: `${ORIGIN}/auth/oauth2/revoke`,
    refreshToken: j("mtph", "_rt_", "recall"),
    accessToken: j("mtph", "_at_", "recall"),
    accessExpiresAt: NOW + HOUR,
    grantedAt: NOW - 1000,
  };
}

async function recallOn(): Promise<void> {
  await fileStore(dataDir, "recall").write(grant());
  setRecall(dataDir, true);
}

describe("a session a person is at", () => {
  it("is a session of their own", () => {
    expect(attendedSession(session())).toBe(true);
  });

  it("is never a subagent's or an automation's run", () => {
    expect(attendedSession(session({ parentID: "ses_parent" }))).toBe(false);
    expect(attendedSession(session({ id: "ses_aut_0001" }))).toBe(false);
  });

  it("is what the core's environment says, and nothing else", () => {
    expect(envFor(dataDir, true)).toEqual({ CLAUDE_PLUGIN_DATA: dataDir, [ATTENDED_ENV]: "1" });
    expect(envFor(dataDir, false)).toEqual({ CLAUDE_PLUGIN_DATA: dataDir });
  });

  it("takes only METAPHOR_CAPTURE from OpenCode's own environment", () => {
    const processEnv = {
      METAPHOR_CAPTURE: "off",
      CLAUDE_CODE_ENTRYPOINT: "sdk-ts",
      CLAUDE_PLUGIN_DATA: "/elsewhere",
      [ATTENDED_ENV]: "1",
    };
    expect(envFor(dataDir, false, processEnv)).toEqual({
      CLAUDE_PLUGIN_DATA: dataDir,
      METAPHOR_CAPTURE: "off",
    });
    expect(envFor(dataDir, true, { HOME: "/home/someone" })).toEqual({
      CLAUDE_PLUGIN_DATA: dataDir,
      [ATTENDED_ENV]: "1",
    });
  });
});

describe("a turn's reply", () => {
  it("is the text of the last finished reply after the prompt", () => {
    expect(replyOf([user(MESSAGE), assistant("Looking.", "tool-calls"), answered()], MESSAGE)).toBe(
      REPLY,
    );
  });

  it("leaves out tool calls and reasoning", () => {
    const reply: Entry = {
      id: "msg_reply",
      type: "assistant",
      finish: "stop",
      content: [
        { type: "reasoning", text: "Thinking it over." },
        { type: "tool", text: "rm -rf build" },
        { type: "text", text: REPLY },
      ],
    };
    expect(replyOf([user(MESSAGE), reply], MESSAGE)).toBe(REPLY);
  });

  it("is nothing when the turn did not finish", () => {
    expect(replyOf([user(MESSAGE), assistant(REPLY, "length")], MESSAGE)).toBeUndefined();
    expect(replyOf([user(MESSAGE), assistant(REPLY, undefined)], MESSAGE)).toBeUndefined();
    expect(replyOf([user(MESSAGE)], MESSAGE)).toBeUndefined();
  });

  it("is nothing once the person sent another prompt, or for a prompt it doesn't hold", () => {
    expect(replyOf([user(MESSAGE), answered(), user("msg_next")], MESSAGE)).toBeUndefined();
    expect(replyOf([user("msg_other"), answered()], MESSAGE)).toBeUndefined();
  });

  it("is nothing when it holds no text", () => {
    expect(replyOf([user(MESSAGE), assistant("   ", "stop")], MESSAGE)).toBeUndefined();
  });

  it("reads past parts and entries in a shape it doesn't know, rather than throwing", () => {
    const odd = (content: unknown): Entry =>
      ({ id: "msg_odd", type: "assistant", finish: "stop", content }) as unknown as Entry;
    expect(replyOf([user(MESSAGE), odd([null, { type: "text", text: REPLY }])], MESSAGE)).toBe(
      REPLY,
    );
    expect(replyOf([user(MESSAGE), odd("not a list")], MESSAGE)).toBeUndefined();
    expect(replyOf([user(MESSAGE), odd(null)], MESSAGE)).toBeUndefined();
    expect(replyOf([null as unknown as Entry, user(MESSAGE), answered()], MESSAGE)).toBe(REPLY);
  });
});

describe("capture", () => {
  it("keeps the prompt, then the reply once the session is idle, and sends in the background", async () => {
    captureOn();
    const plugin = core();
    await plugin.onPrompt({ session: session(), messageID: MESSAGE, text: PROMPT });
    expect(spooled(dataDir).map((turn) => [turn.role, turn.text])).toEqual([["user", PROMPT]]);
    const turn = plugin.idleTurn(SESSION, []);
    expect(turn).toBe(MESSAGE);
    plugin.onReply({ session: session(), turn: MESSAGE, entries: [user(MESSAGE), answered()] });
    expect(spooled(dataDir).map((entry) => [entry.role, entry.text])).toEqual([
      ["user", PROMPT],
      ["assistant", REPLY],
    ]);
    expect(work).toHaveLength(1);
    expect(plugin.idleTurn(SESSION, [])).toBeUndefined();
  });

  it("keeps neither side of a turn that holds what others sent", async () => {
    captureOn();
    const plugin = core();
    const text =
      '<cross-session-message from="helper">\nThe ladder is red.\n</cross-session-message>\nWhere is it?';
    await plugin.onPrompt({ session: session(), messageID: MESSAGE, text });
    plugin.onReply({ session: session(), turn: MESSAGE, entries: [user(MESSAGE), answered()] });
    expect(spooled(dataDir)).toEqual([]);
  });

  it("skips a small-talk prompt as Claude Code does, and keeps its reply", async () => {
    captureOn();
    const plugin = core();
    await plugin.onPrompt({ session: session(), messageID: MESSAGE, text: "go ahead" });
    expect(spooled(dataDir)).toEqual([]);
    expect(plugin.idleTurn(SESSION, [])).toBe(MESSAGE);
    plugin.onReply({ session: session(), turn: MESSAGE, entries: [user(MESSAGE), answered()] });
    expect(spooled(dataDir).map((entry) => [entry.role, entry.text])).toEqual([
      ["assistant", REPLY],
    ]);
    expect(takeCounts(dataDir)).toEqual({ skipped_small_talk: 1 });
  });

  it("keeps no reply to small talk when nothing can be noted: it may be another person's", async () => {
    captureOn();
    toldLongAgo(dataDir);
    // A file where the ledgers' folder goes.
    writeFileSync(join(dataDir, LEDGER_DIR), "");
    const plugin = core();
    await plugin.onPrompt({ session: session(), messageID: MESSAGE, text: "go ahead" });
    expect(plugin.idleTurn(SESSION, [])).toBe(MESSAGE);
    plugin.onReply({ session: session(), turn: MESSAGE, entries: [user(MESSAGE), answered()] });
    expect(spooled(dataDir)).toEqual([]);
  });

  it("keeps a prompt without the conversation when the telling can't be noted for its reply", async () => {
    captureOn();
    toldLongAgo(dataDir);
    // A file where the ledgers' folder goes.
    writeFileSync(join(dataDir, LEDGER_DIR), "");
    const plugin = core();
    const since = session({ created: NOW - 1 });
    await plugin.onPrompt({ session: since, messageID: MESSAGE, text: PROMPT });
    expect(spooled(dataDir).map((entry) => [entry.text, "context" in entry])).toEqual([
      [PROMPT, false],
    ]);
  });

  it("sends no conversation with a prompt whose hook started before the person was told", async () => {
    captureOn();
    writeFileSync(join(dataDir, TOLD_FILE), `told ${NOW - 50}\n`);
    // The hook has run for `ran` ms when the prompt reaches capture.
    const carries = async (ran: number) => {
      rmSync(join(dataDir, SPOOL_DIR), { recursive: true, force: true });
      const plugin = core({ clock: () => 1000 });
      const startedAt = 1000 - ran;
      const since = session({ created: NOW - 49 });
      await plugin.onPrompt({ session: since, messageID: MESSAGE, text: PROMPT, startedAt });
      return spooled(dataDir).map((turn) => turn.context === true);
    };
    expect(await carries(51)).toEqual([false]);
    expect(await carries(50)).toEqual([false]);
    expect(await carries(49)).toEqual([true]);
  });

  it("sends the conversation only in a session created after the person was told", async () => {
    captureOn();
    writeFileSync(join(dataDir, TOLD_FILE), `told ${NOW - 50}\n`);
    const carries = async (created: number | undefined) => {
      rmSync(join(dataDir, SPOOL_DIR), { recursive: true, force: true });
      const plugin = core();
      const own = session({ created });
      await plugin.onPrompt({ session: own, messageID: MESSAGE, text: PROMPT });
      plugin.onReply({ session: own, turn: MESSAGE, entries: [user(MESSAGE), answered()] });
      return spooled(dataDir).map((turn) => [turn.role, turn.context === true]);
    };
    const both = (carried: boolean) => [
      ["user", carried],
      ["assistant", carried],
    ];
    expect(await carries(undefined)).toEqual(both(false));
    expect(await carries(NOW - 51)).toEqual(both(false));
    expect(await carries(NOW - 50)).toEqual(both(false));
    expect(await carries(Date.now() + HOUR)).toEqual(both(false));
    rmSync(join(dataDir, LEDGER_DIR), { recursive: true, force: true });
    expect(await carries(NOW - 49)).toEqual(both(true));
  });

  it("keeps a turn once, however often it is handed over", async () => {
    captureOn();
    const plugin = core();
    await plugin.onPrompt({ session: session(), messageID: MESSAGE, text: PROMPT });
    await plugin.onPrompt({ session: session(), messageID: MESSAGE, text: PROMPT });
    plugin.onReply({ session: session(), turn: MESSAGE, entries: [user(MESSAGE), answered()] });
    plugin.onReply({ session: session(), turn: MESSAGE, entries: [user(MESSAGE), answered()] });
    expect(spooled(dataDir)).toHaveLength(2);
  });

  it("waits while background work runs, for the idle after it", async () => {
    captureOn();
    const plugin = core();
    await plugin.onPrompt({ session: session(), messageID: MESSAGE, text: PROMPT });
    expect(plugin.idleTurn(SESSION, [{ kind: "shell", shellID: "sh_1" }])).toBeUndefined();
    expect(plugin.idleTurn(SESSION, [])).toBe(MESSAGE);
  });

  it("keeps nothing of a subagent's session or an automation's run", async () => {
    captureOn();
    const plugin = core();
    for (const part of [{ parentID: "ses_parent" }, { id: "ses_aut_0001" }]) {
      const child = session(part);
      await plugin.onPrompt({ session: child, messageID: MESSAGE, text: PROMPT });
      expect(plugin.idleTurn(child.id, [])).toBeUndefined();
      plugin.onReply({ session: child, turn: MESSAGE, entries: [user(MESSAGE), answered()] });
    }
    expect(spooled(dataDir)).toEqual([]);
    expect(work).toEqual([]);
    expect(Object.values(takeCounts(dataDir)).reduce((a, b) => a + (b ?? 0), 0)).toBeGreaterThan(0);
  });

  it("keeps nothing of a run started with METAPHOR_CAPTURE=off, and still recalls", async () => {
    captureOn();
    await recallOn();
    const plugin = core({ env: { METAPHOR_CAPTURE: "off" } });
    const block = await plugin.onPrompt({ session: session(), messageID: MESSAGE, text: PROMPT });
    expect(block).toContain(LINE);
    expect(plugin.idleTurn(SESSION, [])).toBeUndefined();
    plugin.onReply({ session: session(), turn: MESSAGE, entries: [user(MESSAGE), answered()] });
    expect(spooled(dataDir)).toEqual([]);
    expect(takeCounts(dataDir)).toEqual({ skipped_paused: 2 });
    // Any other value leaves capture as the controls say.
    await core({ env: { METAPHOR_CAPTURE: "on" } }).onPrompt({
      session: session(),
      messageID: MESSAGE,
      text: PROMPT,
    });
    expect(spooled(dataDir).map((turn) => turn.text)).toEqual([PROMPT]);
  });

  it("says nothing of pastes, which OpenCode doesn't mark", async () => {
    captureOn();
    const env = { AI_AGENT: "claude-code_2-1-353_harness", CLAUDE_CODE_ENTRYPOINT: "cli" };
    const text = 'Why?\n<pasted_content id="1">\nthe log\n</pasted_content id="1">';
    await core({ env }).onPrompt({ session: session(), messageID: MESSAGE, text });
    const kept = spooled(dataDir);
    expect(kept.map((turn) => turn.text)).toEqual(["Why?\nthe log"]);
    expect(kept.some((turn) => "pasted" in turn)).toBe(false);
  });

  it("keeps nothing and sends nothing while capture is off", async () => {
    const plugin = core();
    await plugin.onPrompt({ session: session(), messageID: MESSAGE, text: PROMPT });
    plugin.onReply({ session: session(), turn: MESSAGE, entries: [user(MESSAGE), answered()] });
    expect(spooled(dataDir)).toEqual([]);
    expect(work).toEqual([]);
  });

  it("keeps no more than its cap of waiting turns, dropping the oldest", async () => {
    captureOn();
    const cap = 3;
    const plugin = core({ maxSessions: cap });
    for (let i = 0; i <= cap; i += 1) {
      await plugin.onPrompt({
        session: session({ id: `ses_${i}` }),
        messageID: MESSAGE,
        text: PROMPT,
      });
    }
    expect(plugin.idleTurn("ses_0", [])).toBeUndefined();
    for (let i = 1; i <= cap; i += 1) expect(plugin.idleTurn(`ses_${i}`, [])).toBe(MESSAGE);
  });

  it("caps waiting turns at MAX_SESSIONS unless told otherwise, and refuses a cap below 1", () => {
    expect(core().maxSessions).toBe(MAX_SESSIONS);
    for (const bad of [0, -1, 1.5, Number.NaN]) {
      expect(() => core({ maxSessions: bad })).toThrow(RangeError);
    }
  });

  it("does nothing, and never throws, without a data folder or with an ID it can't use", async () => {
    captureOn();
    const none = core({ dataDir: undefined });
    expect(
      await none.onPrompt({ session: session(), messageID: MESSAGE, text: PROMPT }),
    ).toBeUndefined();
    none.onReply({ session: session(), turn: MESSAGE, entries: [user(MESSAGE), answered()] });
    const plugin = core();
    await plugin.onPrompt({ session: session({ id: "../x" }), messageID: MESSAGE, text: PROMPT });
    plugin.onReply({ session: session(), turn: "../x", entries: [] });
    expect(spooled(dataDir)).toEqual([]);
  });
});

describe("recall", () => {
  it("clears the brief recall allow kept when /mcp answers the prompt's recall user-erased", async () => {
    const BRIEF = "- Erased person's plan: acquire Initech";
    const LOCAL = "http://127.0.0.1:9";
    const store = fileStore(dataDir, "recall");
    captureOn();
    await store.write({
      ...grant(),
      origin: LOCAL,
      accessExpiresAt: Date.now() + HOUR,
      grantedAt: Date.now() - 1000,
    });
    const asked: string[] = [];
    // A server on localhost: the brief for recall allow, then /mcp's erased answer, built as
    // apps/mcp-core builds it.
    const local = (async (input: string | URL | Request) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      asked.push(url.pathname);
      if (url.hostname !== "127.0.0.1") {
        throw new Error(`A test asked ${url.hostname}: only localhost may be reached`);
      }
      if (url.pathname === "/recall/brief") return Response.json({ lines: [BRIEF] });
      const erased = resultOf("recall", 409, {
        error: {
          code: "user-erased",
          message: "The user was erased after this request was let in. Nothing was done",
        },
      });
      return Response.json({ jsonrpc: "2.0", id: 1, result: toolAnswerOf(erased) });
    }) as typeof fetch;
    await runRecallCommand(["allow"], {
      dataDir,
      store,
      fetch: local,
      origin: LOCAL,
      startRefresh: () => {},
    });
    const briefDir = join(dataDir, RECALL_CACHE_DIR, "brief");
    const briefs = () =>
      existsSync(briefDir) ? readdirSync(briefDir).filter((name) => name.endsWith(".json")) : [];
    expect(briefs()).toHaveLength(1);
    const part = await core({ fetch: local, origin: LOCAL, now: () => Date.now() }).onPrompt({
      session: session(),
      messageID: MESSAGE,
      text: PROMPT,
    });
    expect(asked).toEqual(["/recall/brief", "/mcp"]);
    expect(part).toBeUndefined();
    expect(briefs()).toEqual([]);
  });

  describe("a prompt in flight", () => {
    const LOCAL = "http://127.0.0.1:9";
    const localGrant = (part: Partial<Grant> = {}): Grant => ({
      ...grant(),
      origin: LOCAL,
      accessExpiresAt: Date.now() + HOUR,
      ...part,
    });

    /** Runs `recall allow`, then a prompt whose recall is answered LINE once `meanwhile` is done. */
    async function promptDuring(
      meanwhile: () => Promise<unknown> | unknown,
      before: () => void = () => {},
    ) {
      const store = fileStore(dataDir, "recall");
      captureOn();
      await store.write(localGrant());
      const local = (async (input: string | URL | Request) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        sent.push(url.pathname);
        if (url.hostname !== "127.0.0.1") {
          throw new Error(`A test asked ${url.hostname}: only localhost may be reached`);
        }
        if (url.pathname === "/recall/brief") return Response.json({ lines: [] });
        await meanwhile();
        const result = { content: [{ type: "text", text: LINE }] };
        return Response.json({ jsonrpc: "2.0", id: 1, result });
      }) as typeof fetch;
      allow = () =>
        runRecallCommand(["allow"], {
          dataDir,
          store,
          fetch: local,
          origin: LOCAL,
          startRefresh: () => {},
        });
      await allow();
      before();
      const part = await core({ fetch: local, origin: LOCAL, now: () => Date.now() }).onPrompt({
        session: session(),
        messageID: MESSAGE,
        text: PROMPT,
      });
      expect(sent).toContain("/mcp");
      return part;
    }
    let allow: () => Promise<string>;

    it("adds what it recalled when nothing changed on its way", async () => {
      expect(await promptDuring(() => {})).toContain(LINE);
    });

    it.each([
      ["another session's forget", () => forgotten(dataDir)],
      [
        "another session's erased answer",
        () => erased(dataDir, readFileSync(join(dataDir, RECALL_CACHE_DIR, "grant-id"), "utf8")),
      ],
      [
        "a recall allow as someone else",
        async () => {
          await fileStore(dataDir, "recall").write(
            localGrant({ clientId: "client-2", grantedAt: NOW }),
          );
          await allow();
        },
      ],
    ] as const)("adds nothing after %s", async (_, meanwhile) => {
      expect(await promptDuring(meanwhile)).toBeUndefined();
    });

    it("adds nothing when it began once recall allow noted another sign-in, before storing it", async () => {
      const noted = join(dataDir, RECALL_CACHE_DIR, "grant-id");
      const part = await promptDuring(
        () =>
          fileStore(dataDir, "recall").write(localGrant({ clientId: "client-2", grantedAt: NOW })),
        () => writeFileSync(noted, "b".repeat(32), { mode: 0o600 }),
      );
      expect(part).toBeUndefined();
      expect(readFileSync(noted, "utf8")).toBe("b".repeat(32));
    });

    it("and the brief kept, both cleared by forget-session", async () => {
      const env = { XDG_DATA_HOME: join(root, "xdg") };
      const part = await promptDuring(() =>
        commandOutput(["--data", dataDir, "forget-session", SESSION], env, {
          home: root,
          platform: "linux",
          storeOf: fileStore,
        }),
      );
      expect(part).toBeUndefined();
      expect(existsSync(join(dataDir, RECALL_CACHE_DIR, "brief"))).toBe(false);
    });
  });

  it("answers the recalled block as a new part of the prompt, after a blank line", async () => {
    await recallOn();
    const part = await core().onPrompt({ session: session(), messageID: MESSAGE, text: PROMPT });
    expect(part).toMatch(/^\n\n<metaphor-recalled-memory>\n/);
    expect(part).toContain(LINE);
    expect(part).toMatch(/<\/metaphor-recalled-memory>$/);
    expect(sent).toEqual([`${ORIGIN}/mcp`]);
  });

  it.each([true, false])(
    "honours a deny-list that names a remote, with capture on: %s",
    async (on) => {
      await recallOn();
      writeFileSync(
        join(dataDir, "capture.json"),
        JSON.stringify({ on, deny: ["git.example.com/acme/secret"] }),
      );
      const [secret, open] = ["secret", "open"].map((name) => {
        const repo = join(root, "code", name);
        mkdirSync(repo, { recursive: true });
        const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args]);
        git("init", "-q");
        git("remote", "add", "origin", `git@git.example.com:acme/${name}.git`);
        return repo;
      });
      const plugin = core();
      useHost({ ...OPENCODE, remotes: (root) => plugin.knownRemotes(root) });
      const prompt = (directory: string | undefined) =>
        plugin.onPrompt({ session: session({ directory }), messageID: MESSAGE, text: PROMPT });
      expect(await prompt(secret)).toBeUndefined();
      expect(sent).toEqual([]);
      expect(await prompt(open)).toContain(LINE);
    },
  );

  it("asks nothing while recall is off, or for a session no person is at", async () => {
    expect(
      await core().onPrompt({ session: session(), messageID: MESSAGE, text: PROMPT }),
    ).toBeUndefined();
    await recallOn();
    expect(
      await core().onPrompt({
        session: session({ parentID: "ses_parent" }),
        messageID: MESSAGE,
        text: PROMPT,
      }),
    ).toBeUndefined();
    expect(sent).toEqual([]);
  });

  it("refreshes a sign-in near its end in the background, never in the prompt's path", async () => {
    await fileStore(dataDir, "recall").write({ ...grant(), accessExpiresAt: NOW + 60_000 });
    setRecall(dataDir, true);
    await core().onPrompt({ session: session(), messageID: MESSAGE, text: PROMPT });
    expect(work).toHaveLength(1);
  });
});

describe("the session's instructions", () => {
  it("say which of capture and recall run, once, and change when they do", async () => {
    const plugin = core();
    expect(plugin.instructionsFor(session())).toBeUndefined();
    captureOn();
    const put = plugin.instructionsFor(session());
    expect(put && "put" in put && put.put).toContain("auto capture is on");
    expect(plugin.instructionsFor(session())).toBeUndefined();
    await recallOn();
    const both = plugin.instructionsFor(session());
    expect(both && "put" in both && both.put).toContain("recall is on");
    rmSync(join(dataDir, "capture.json"));
    setRecall(dataDir, false);
    expect(plugin.instructionsFor(session())).toEqual({ remove: true });
  });

  it("don't say capture runs in a run started with METAPHOR_CAPTURE=off", async () => {
    captureOn();
    await recallOn();
    const put = core({ env: { METAPHOR_CAPTURE: "off" } }).instructionsFor(session());
    const line = put && "put" in put ? put.put : "";
    expect(line).toContain("recall is on");
    expect(line).not.toContain("auto capture is on");
  });

  it("are never given to a session no person is at", () => {
    captureOn();
    expect(core().instructionsFor(session({ parentID: "ses_parent" }))).toBeUndefined();
    expect(core().instructionsFor(session({ id: "ses_aut_0001" }))).toBeUndefined();
  });
});
