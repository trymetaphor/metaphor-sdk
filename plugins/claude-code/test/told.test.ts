// Telling the person what capture now also sends, once, and sending nothing new before that
// (src/told.ts, src/notice.ts).

import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handle, turnOff } from "../src/capture.ts";
import { runCommand } from "../src/command.ts";
import { commandOutput } from "../src/controls.ts";
import { CLAUDE_CODE, useHost } from "../src/host.ts";
import { LEDGER_DIR } from "../src/ledger.ts";
import type { Notice } from "../src/notice.ts";
import { signIn } from "../src/oauth.ts";
import { type SessionId, sessionIdOf } from "../src/payload.ts";
import { printAnswer } from "../src/print.ts";
import { setRecall } from "../src/recall.ts";
import { useGrantId } from "../src/recall-cache.ts";
import { answerHook, runHook } from "../src/run.ts";
import { COUNTS_FILE, spooled } from "../src/spool.ts";
import { GrantStore, RECALL_SIGNED_IN_FILE } from "../src/token-store.ts";
import { readTold, TOLD_FILE } from "../src/told.ts";
import { browser, type FakeServer, fakeServer } from "./fake-server.ts";
import { promptPayload, SESSION, stopPayload, toldLongAgo } from "./fixtures.ts";
import { keptCarry } from "./recall-fixtures.ts";
import { runProgram } from "./told-process.ts";

const LINE =
  "Metaphor capture now also sends which conversation a message belongs to and where in it you pasted text, from the next time you start Claude Code. /metaphor:capture off turns capture off.";
/** What an allow says to someone told before. */
const BEGUN =
  "Metaphor capture now also sends which conversation a message belongs to and where in it you pasted text. /metaphor:capture off turns capture off.";
const PROMPT = "Use pnpm in this repo.";

let root: string;
let dataDir: string;
let repo: string;
let env: Record<string, string>;
let server: FakeServer;
let store: GrantStore;
/** When the Claude Code process the hooks run under started, if that is known. */
let agent: number | undefined;

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "told-")));
  dataDir = join(root, "data");
  repo = join(root, "code");
  mkdirSync(dataDir, { mode: 0o700 });
  mkdirSync(repo);
  server = await fakeServer();
  store = new GrantStore(dataDir, { system: undefined });
  await store.write(await signIn({ origin: server.origin, open: browser() }));
  writeFileSync(join(dataDir, "capture.json"), JSON.stringify({ on: true }));
  env = {
    CLAUDE_PLUGIN_DATA: dataDir,
    CLAUDE_CODE_ENTRYPOINT: "cli",
    CLAUDE_CODE_SESSION_ATTENDED: "1",
    AI_AGENT: "claude-code_2-1-353_harness",
  };
  restart();
  // What the system says of a process is agent-process.test.ts's.
  useHost({ ...CLAUDE_CODE, agentStarted: () => agent });
});

afterEach(async () => {
  useHost(CLAUDE_CODE);
  await server.close();
  rmSync(root, { recursive: true, force: true });
});

/** The time, once it is later than anything done so far: than the last turn kept or mark made. */
const tick = () => {
  const before = Date.now();
  let now = before;
  while (now <= before) now = Date.now();
  return now;
};

/** Starts Claude Code again: its hooks run under a new process from here. */
const restart = () => {
  agent = tick();
  tick();
};

const id = (n: number) => `0a1b2c3d-4e5f-4a6b-8c7d-${String(n).padStart(12, "0")}`;
const typed = (n: number, more: Record<string, unknown> = {}, text = PROMPT) =>
  JSON.stringify(promptPayload(text, { cwd: repo, prompt_id: id(n), ...more }));
const type = (n: number, more?: Record<string, unknown>, text?: string) =>
  runHook(typed(n, more, text), env, { home: root, now: tick() });
const reply = (n: number) =>
  runHook(JSON.stringify(stopPayload("Done.", { cwd: repo, prompt_id: id(n) })), env, {
    home: root,
    now: tick(),
  });
/** Starts a session, as Claude Code says so to its SessionStart hook. */
const start = (source: string, session = SESSION, more: Record<string, string> = {}) =>
  runHook(
    JSON.stringify({ session_id: session, cwd: repo, hook_event_name: "SessionStart", source }),
    { ...env, ...more },
    { home: root, now: tick() },
  );
const shown = (out: string | undefined): unknown =>
  out === undefined ? undefined : Reflect.get(Object(JSON.parse(out)), "systemMessage");
/** Whether each turn kept, oldest first, carries the fields. */
const carries = () => spooled(dataDir).map((turn) => turn.context === true);
/** Runs the command as its program does, and gives what it printed. */
async function command(...words: string[]): Promise<string> {
  const { out, printed } = printer();
  await printAnswer((onNotice) => answer(words, onNotice), out);
  return printed.join("").trimEnd();
}
/** Runs the command, for no one to read unless `onNotice` is given. */
const answer = (words: string[], onNotice?: (notice: Notice) => void) =>
  runCommand(words, {
    ...(onNotice === undefined ? {} : { onNotice }),
    dataDir,
    session: undefined,
    store,
    origin: server.origin,
    home: root,
    open: browser(),
    sleep: async () => {},
  });
/** Somewhere to print to, whose reader may be gone. */
function printer(gone = false) {
  const printed: string[] = [];
  const out = new Writable({
    write(chunk, _, done) {
      if (!gone) printed.push(String(chunk));
      done(gone ? new Error("write EPIPE") : null);
    },
  });
  return { out, printed };
}

describe("a prompt typed in Claude Code's terminal, with capture on from before", () => {
  it("shows the line once, and turns carry the fields once Claude Code is started again", async () => {
    expect(await type(1)).toBe(JSON.stringify({ systemMessage: LINE }));
    await reply(1);
    expect(carries()).toEqual([false, false]);
    expect(spooled(dataDir).some((turn) => turn.pasted !== undefined)).toBe(false);

    expect(await type(2)).toBeUndefined();
    await reply(2);
    expect(carries()).toEqual([false, false, false, false]);

    restart();
    expect(await type(3)).toBeUndefined();
    await reply(3);
    expect(await type(4, { session_id: id(50) })).toBeUndefined();
    expect(carries().slice(4)).toEqual([true, true, true]);
    expect(spooled(dataDir)[4]?.pasted).toEqual([]);
  });

  it("shows it once when sessions start together", async () => {
    // Every hook has its answer before any is out.
    const answers = await Promise.all(
      [1, 2, 3, 4].map((n) => answerHook(typed(n), env, { home: root, now: tick() })),
    );
    expect(answers.map(({ out }) => shown(out)).filter((line) => line !== undefined)).toEqual([
      LINE,
    ]);
    expect(readTold(dataDir)).toBe(false);
    for (const { done } of answers) done?.(true);
    expect(readTold(dataDir)).toBe(true);
    expect(await type(5)).toBeUndefined();
    expect(carries()).toEqual([false, false, false, false, false]);
  });

  it("shows it again when it never went out", async () => {
    const { out, done } = await answerHook(typed(1), env, { home: root, now: tick() });
    expect(shown(out)).toBe(LINE);
    done?.(false);
    expect(readTold(dataDir)).toBe(false);
    expect(shown(await type(2))).toBe(LINE);
    expect(carries()).toEqual([false, false]);
  });

  it("keeps every turn without the fields when the mark can't be written or read", async () => {
    // A folder in its place can be neither.
    mkdirSync(join(dataDir, TOLD_FILE));
    expect(shown(await type(1))).toBe(LINE);
    expect(shown(await type(2))).toBe(LINE);
    expect(carries()).toEqual([false, false]);
  });

  it.each([
    ["empty", (path: string) => writeFileSync(path, "")],
    ["another shape", (path: string) => writeFileSync(path, "{}")],
    ["without its time", (path: string) => writeFileSync(path, "told\n")],
    [
      "a link",
      (path: string) => {
        writeFileSync(join(root, "elsewhere"), "told\n");
        symlinkSync(join(root, "elsewhere"), path);
      },
    ],
    [
      "not readable",
      (path: string) => {
        writeFileSync(path, "{}");
        chmodSync(path, 0);
      },
    ],
  ])("isn't told by a mark that is %s", async (_, write) => {
    write(join(dataDir, TOLD_FILE));
    expect(shown(await type(1))).toBe(LINE);
    expect(carries()).toEqual([false]);
    restart();
    expect(await type(2)).toBeUndefined();
    expect(carries()).toEqual([false, true]);
  });

  it("gives the agent the same recall, byte for byte, with the line and without", async () => {
    setRecall(dataDir, true);
    writeFileSync(join(dataDir, RECALL_SIGNED_IN_FILE), "");
    const now = Date.now();
    const gid = "a".repeat(32);
    useGrantId(dataDir, gid);
    const answer = (n: number) => {
      // A session of its own each time: a line is added to a session once.
      const session = id(100 + n);
      keptCarry(dataDir, session as SessionId, gid, ["- They use pnpm [from m1]"], now);
      return runHook(typed(n, { session_id: session }), env, {
        home: root,
        now,
        startRefresh: () => {},
      });
    };
    const withLine = await answer(1);
    const without = await answer(2);
    expect(without).toContain("They use pnpm");
    expect(withLine).toBe(`${without?.slice(0, -1)},"systemMessage":${JSON.stringify(LINE)}}`);
  });

  it("isn't marked by the hook's own process when its reader is gone", async () => {
    const hook = new URL("../src/hook.ts", import.meta.url);
    const ran = await runProgram(
      hook,
      [],
      { ...env, HOME: root },
      {
        input: typed(1),
        readerGone: true,
      },
    );
    expect(ran).toEqual({ code: 0, out: "", err: "" });
    expect(readTold(dataDir)).toBe(false);
    expect(carries()).toEqual([false]);
  });

  it("shows it from the hook's own process, which marks it once it is out", () => {
    const run = (n: number) =>
      spawnSync(process.execPath, [fileURLToPath(new URL("../src/hook.ts", import.meta.url))], {
        input: typed(n),
        env: { ...env, HOME: root, PATH: process.env.PATH ?? "" },
        encoding: "utf8",
        timeout: 30_000,
      });
    const first = run(1);
    expect(first.status).toBe(0);
    expect(first.stderr).toBe("");
    expect(first.stdout).toBe(`${JSON.stringify({ systemMessage: LINE })}\n`);
    expect(readTold(dataDir)).toBe(true);
    expect(run(2).stdout).toBe("");
    // Nothing says which Claude Code process ran either hook.
    expect(carries()).toEqual([false, false]);
  });
});

describe("a prompt Claude Code held from before the line", () => {
  const TERMINAL = "cli";
  const PANEL = "claude-vscode";
  /**
   * The hooks that real Claude Code (2.1.348 and 2.1.353) ran once it stopped holding a prompt, in
   * order. A hook says none of what held it. `enter` is a prompt's hook that ran as it was sent.
   */
  const HELD: [string, string, ("enter" | "prompt" | "reply" | `start ${string}`)[]][] = [
    ["behind a `!` command", TERMINAL, ["prompt", "reply"]],
    ["behind a slow SessionStart hook", TERMINAL, ["prompt", "reply"]],
    ["behind /compact", TERMINAL, ["start compact", "prompt", "reply"]],
    ["behind a queued /clear", TERMINAL, ["start clear", "prompt", "reply"]],
    ["behind /resume", TERMINAL, ["start resume", "prompt", "reply"]],
    ["behind a /tui, which restarts Claude Code in place", TERMINAL, ["start resume", "prompt"]],
    ["behind a tool call, its hook run at Enter", TERMINAL, ["enter", "reply"]],
    ["in the VS Code panel's queue", PANEL, ["prompt", "reply"]],
  ];
  const run = async (events: (typeof HELD)[number][2]) => {
    for (const event of events) {
      if (event === "enter" || event === "prompt") await type(2);
      else if (event === "reply") await reply(2);
      else await start(event.slice("start ".length));
    }
  };

  it.each(HELD)("goes without the fields %s", async (_, entrypoint, events) => {
    env.CLAUDE_CODE_ENTRYPOINT = entrypoint;
    await start("startup");
    // Sent here, and held. The person sees the line elsewhere, and then its hooks run.
    await run(events.filter((event) => event === "enter"));
    await command("status");
    await run(events.filter((event) => event !== "enter"));
    const turns = events.filter((event) => !event.startsWith("start"));
    expect(carries()).toEqual(turns.map(() => false));
    expect(spooled(dataDir).some((turn) => turn.pasted !== undefined)).toBe(false);
  });

  it.each(HELD)("carries them %s in a process started after it", async (_, entrypoint, events) => {
    env.CLAUDE_CODE_ENTRYPOINT = entrypoint;
    await command("status");
    restart();
    await start("startup");
    await run(events);
    const turns = events.filter((event) => !event.startsWith("start"));
    expect(carries()).toEqual(turns.map(() => true));
    // The panel was not run, so where text was pasted stays unsaid.
    const pasted = spooled(dataDir)[0]?.pasted;
    expect(pasted).toEqual(entrypoint === TERMINAL ? [] : undefined);
  });

  it("goes without them in the terminal whose own first prompt shows the line", async () => {
    expect(shown(await type(1))).toBe(LINE);
    await type(
      2,
      {},
      'We deploy on Friday\n\n<pasted_content id="1">\na log\n</pasted_content id="1">',
    );
    expect(carries()).toEqual([false, false]);
    expect(spooled(dataDir)[1]?.pasted).toBeUndefined();
  });

  it("is not kept at all in a fork to the background, which takes the queue along", async () => {
    await command("status");
    restart();
    const job = { CLAUDE_CODE_SESSION_ATTENDED: "0", CLAUDE_JOB_DIR: "/tmp/job" };
    await start("fork", id(50), job);
    // Either variable alone is enough, and so it stays when the person opens the job again.
    for (const [name, value] of Object.entries(job)) {
      const before = env[name];
      env[name] = value;
      await type(1, { session_id: id(50) });
      if (before === undefined) delete env[name];
      else env[name] = before;
    }
    expect(spooled(dataDir)).toEqual([]);
  });
});

describe("a prompt from before the line that a process started after it was given", () => {
  // A scheduled prompt sent again once its session is resumed, or a prompt on the command line of a
  // Claude Code that started late. Its hook says nothing of that, so the ID goes (told.ts).
  const given = async (text: string) => {
    await type(1);
    restart();
    await start("resume");
    await type(2, {}, text);
    const { context, pasted } = spooled(dataDir)[1] ?? {};
    return { context, pasted };
  };

  it("carries the ID and no paste position when its text holds no paste marker", async () => {
    expect(await given(PROMPT)).toEqual({ context: true, pasted: [] });
  });

  it("says nothing of pastes when a paste in it went unmarked", async () => {
    const text = `Watch this log each minute ${"x".repeat(801)}`;
    expect(await given(text)).toEqual({ context: true, pasted: undefined });
  });

  it("carries a paste position when the model copied Claude Code's markers into the job", async () => {
    const log = "x".repeat(801);
    const text = `Watch this log\n\n<pasted_content id="4117">\n${log}\n</pasted_content id="4117">`;
    expect(await given(text)).toEqual({ context: true, pasted: [{ from: 16, to: 817 }] });
  });
});

describe("when Claude Code started", () => {
  it.each([
    ["isn't known", () => undefined, false],
    ["is before the line", (told: number) => told - 1, false],
    ["is the line's own millisecond", (told: number) => told, false],
    ["is after the line", (told: number) => told + 1, true],
    ["is later than now", () => Date.now() + 60_000, false],
  ])("%s: its turns carry the fields or not", async (_, at, carried) => {
    await command("status");
    const told = Number(/\d+/.exec(readFileSync(join(dataDir, TOLD_FILE), "utf8"))?.[0]);
    tick();
    agent = at(told);
    await type(1);
    await reply(1);
    expect(carries()).toEqual([carried, carried]);
  });

  it("is not asked before the person was told", async () => {
    let asked = 0;
    useHost({
      ...CLAUDE_CODE,
      agentStarted: () => {
        asked += 1;
        return agent;
      },
    });
    await type(1);
    expect(asked).toBe(0);
    await type(2);
    expect(asked).toBe(1);
  });

  it("is asked of the system by the hook's own process, for the process that ran it", async () => {
    toldLongAgo(dataDir);
    const hook = new URL("../src/hook.ts", import.meta.url);
    const run = (n: number, pid: number) =>
      runProgram(hook, [], { ...env, HOME: root, CLAUDE_PID: String(pid) }, { input: typed(n) });
    // This process stands for Claude Code's. The one that started it didn't run the hook itself.
    expect(await run(1, process.pid)).toEqual({ code: 0, out: "", err: "" });
    expect(await run(2, 1)).toEqual({ code: 0, out: "", err: "" });
    expect(carries()).toEqual([true, false]);
  });

  it("isn't known to a hook run without CLAUDE_PID, which still keeps the turn", async () => {
    toldLongAgo(dataDir);
    const hook = new URL("../src/hook.ts", import.meta.url);
    expect(env.CLAUDE_PID).toBeUndefined();
    const ran = await runProgram(hook, [], { ...env, HOME: root }, { input: typed(1) });
    expect(ran).toEqual({ code: 0, out: "", err: "" });
    const turns = spooled(dataDir);
    expect(turns.map((turn) => turn.text)).toEqual([PROMPT]);
    expect(turns[0]?.context).toBeUndefined();
    expect(turns[0]?.pasted).toBeUndefined();
  });

  it("holds the fields back until the next start when the line was said again after an off", async () => {
    await command("status");
    restart();
    await command("off");
    await command("allow");
    await type(1);
    restart();
    await type(2);
    expect(carries()).toEqual([false, true]);
  });

  it("counts each of two open at once by its own start, as the line says", async () => {
    const before = agent;
    expect(shown(await type(1))).toBe(LINE);
    restart();
    const after = agent;
    await type(2);
    await reply(2);
    // The first is still open, and goes on without the fields.
    agent = before;
    await type(3);
    await reply(3);
    agent = after;
    await type(4);
    expect(carries()).toEqual([false, true, true, false, false, true]);
  });

  it("goes on counting through another allow under the same sign-in", async () => {
    await command("allow");
    restart();
    expect(await command("allow")).toContain(BEGUN);
    await type(1);
    expect(carries()).toEqual([true]);
  });

  it("counts from an allow that signed in again", async () => {
    await command("allow");
    restart();
    await store.remove();
    await command("allow");
    await type(1);
    restart();
    await type(2);
    expect(carries()).toEqual([false, true]);
  });

  it("counts again once the clock was set back past the mark and the person told again", async () => {
    writeFileSync(join(dataDir, TOLD_FILE), `told ${Date.now() + 60 * 60 * 1000}\n`);
    expect(shown(await type(1))).toBe(LINE);
    restart();
    expect(await type(2)).toBeUndefined();
    expect(carries()).toEqual([false, true]);
  });

  it("matters to a reply alone, whose prompt was small talk", async () => {
    await command("status");
    await type(1, {}, "thanks");
    await reply(1);
    restart();
    await type(2, {}, "thanks");
    await reply(2);
    expect(carries()).toEqual([false, true]);
  });

  it("needs nothing kept in the session's ledger", async () => {
    await command("status");
    restart();
    await start("startup");
    expect(existsSync(join(dataDir, LEDGER_DIR))).toBe(false);
    await type(1);
    await command("forget-session");
    await reply(1);
    expect(carries().at(-1)).toBe(true);
  });
});

describe("a session's start, for an agent that doesn't say when its process started", () => {
  /** Notes a start at `started`, as Cursor's and Codex's hooks do. */
  const startAt = (started: number, more: Record<string, string> = {}) => {
    const session = sessionIdOf(SESSION);
    if (session === undefined) throw new Error("no session");
    handle(
      { kind: "session-start", session },
      { env: { ...env, ...more }, home: root, now: Date.now(), started },
    );
  };

  beforeEach(() => {
    const { agentStarted: _, ...others } = CLAUDE_CODE;
    useHost(others);
  });

  it("counts only when a person is at it, since another process may hold an older queue", async () => {
    toldLongAgo(dataDir);
    startAt(tick(), { CLAUDE_CODE_SESSION_ATTENDED: "0" });
    await type(1);
    expect(carries()).toEqual([false]);
    startAt(tick());
    await type(2);
    expect(carries()).toEqual([false, true]);
  });

  it("is noted only once the person was told", () => {
    startAt(tick());
    expect(existsSync(join(dataDir, LEDGER_DIR))).toBe(false);
    toldLongAgo(dataDir);
    startAt(tick());
    expect(existsSync(join(dataDir, LEDGER_DIR))).toBe(true);
  });
});

describe("an off while a prompt's hook runs", () => {
  it("shows no line and leaves no mark when it comes before the line", async () => {
    const { out, done } = await answerHook(typed(1), env, {
      home: root,
      trace: (name) => {
        if (name === "spooled") turnOff(dataDir);
      },
    });
    done?.(true);
    expect(out).toBeUndefined();
    expect(existsSync(join(dataDir, TOLD_FILE))).toBe(false);
  });

  it("leaves no mark when it comes after the line", async () => {
    const { out, done } = await answerHook(typed(1), env, { home: root, now: tick() });
    expect(shown(out)).toBe(LINE);
    turnOff(dataDir);
    done?.(true);
    expect(existsSync(join(dataDir, TOLD_FILE))).toBe(false);
  });
});

describe("no line is shown, and nothing new is kept", () => {
  it.each([
    ["in the VS Code panel", { CLAUDE_CODE_ENTRYPOINT: "claude-vscode" }, 1],
    ["in claude -p", { CLAUDE_CODE_ENTRYPOINT: "sdk-cli", CLAUDE_CODE_SESSION_ATTENDED: "0" }, 0],
    ["in a background job", { CLAUDE_JOB_DIR: "/tmp/job" }, 0],
    ["with METAPHOR_CAPTURE=off", { METAPHOR_CAPTURE: "off" }, 0],
  ])("%s", async (_, more, turns) => {
    Object.assign(env, more);
    expect(await type(1)).toBeUndefined();
    expect(readTold(dataDir)).toBe(false);
    expect(carries()).toEqual(Array.from({ length: turns }, () => false));
  });

  it("with capture off, signed out, or in a folder kept out", async () => {
    mkdirSync(join(repo, ".metaphor"));
    writeFileSync(join(repo, ".metaphor", "no-capture"), "");
    expect(await type(1)).toBeUndefined();
    rmSync(join(repo, ".metaphor"), { recursive: true });
    writeFileSync(join(dataDir, "capture.json"), JSON.stringify({ on: false }));
    expect(await type(2)).toBeUndefined();
    writeFileSync(join(dataDir, "capture.json"), JSON.stringify({ on: true }));
    await store.remove();
    expect(await type(3)).toBeUndefined();
    expect(existsSync(join(dataDir, TOLD_FILE))).toBe(false);
  });

  it("for small talk, which is not kept", async () => {
    expect(await type(1, {}, "thanks")).toBeUndefined();
    expect(readTold(dataDir)).toBe(false);
  });
});

describe("the command", () => {
  it.each(["status", "on"])("says the line in %s until it has been said", async (word) => {
    expect((await command(word)).split("\n")).toContain(LINE);
    expect(await command(word)).not.toContain(LINE);
    restart();
    expect(await type(1)).toBeUndefined();
    expect(carries()).toEqual([true]);
  });

  it("doesn't say it while a prompt's hook is showing it", async () => {
    const { out, done } = await answerHook(typed(1), env, { home: root, now: tick() });
    expect(shown(out)).toBe(LINE);
    expect(await command("status")).not.toContain(LINE);
    done?.(true);
    expect(await command("status")).not.toContain(LINE);
  });

  /** What `status` prints when run with `more` as its environment. */
  async function statusIn(more: Record<string, string>): Promise<string> {
    const { out, printed } = printer();
    await printAnswer(
      (onNotice) =>
        commandOutput(["--data", dataDir, "--", "status"], more, () => store, Date.now, onNotice),
      out,
    );
    return printed.join("");
  }
  const TERMINAL = { CLAUDE_CODE_ENTRYPOINT: "cli", CLAUDE_CODE_SESSION_ATTENDED: "1" };

  it.each([
    ["claude -p", { CLAUDE_CODE_ENTRYPOINT: "sdk-cli", CLAUDE_CODE_SESSION_ATTENDED: "0" }],
    ["a background job", { ...TERMINAL, CLAUDE_CODE_SESSION_ATTENDED: "0", CLAUDE_JOB_DIR: "/j" }],
    ["a job that says it is attended", { ...TERMINAL, CLAUDE_JOB_DIR: "/j" }],
    ["a run that doesn't say it is attended", { CLAUDE_CODE_ENTRYPOINT: "cli" }],
    ["a job that says nothing else", { CLAUDE_JOB_DIR: "/j" }],
  ])("neither says it nor marks it in %s, where no one may read the answer", async (_, more) => {
    expect(await statusIn(more)).not.toContain(LINE);
    expect(readTold(dataDir)).toBe(false);
  });

  it.each([
    ["Claude Code's terminal", TERMINAL],
    ["the VS Code panel", { ...TERMINAL, CLAUDE_CODE_ENTRYPOINT: "claude-vscode" }],
    ["a terminal of the person's own", {}],
  ])("says it and marks it in %s", async (_, more) => {
    expect(await statusIn(more)).toContain(LINE);
    expect(readTold(dataDir)).toBe(true);
  });

  it("marks nothing at an allow no one may read", async () => {
    await answer(["allow"]);
    expect(readTold(dataDir)).toBe(false);
  });

  it.each(["status", "on", "allow"])("marks nothing when %s never went out", async (word) => {
    const code = await printAnswer((onNotice) => answer([word], onNotice), printer(true).out);
    expect(code).toBe(1);
    expect(readTold(dataDir)).toBe(false);
    expect(shown(await type(1))).toBe(LINE);
    expect(carries()).toEqual([false]);
  });

  it("exits 1 for words it doesn't know, and 0 for those it does", async () => {
    const exit = (word: string) =>
      printAnswer((onNotice) => answer([word], onNotice), printer().out);
    expect(await exit("stauts")).toBe(1);
    expect(await exit("status")).toBe(0);
  });

  it("marks nothing before the text is out", async () => {
    const seen: boolean[] = [];
    const out = new Writable({
      write(_, __, done) {
        seen.push(readTold(dataDir));
        done();
      },
    });
    await printAnswer((onNotice) => answer(["status"], onNotice), out);
    await printAnswer((onNotice) => answer(["allow"], onNotice), out);
    expect(seen).toEqual([false, true]);
  });

  it("marks nothing when a failure's text is printed in place of the line", async () => {
    await printAnswer(async (onNotice) => {
      await answer(["status"], onNotice);
      return "Metaphor failed before it finished.";
    }, printer().out);
    expect(readTold(dataDir)).toBe(false);
    expect(await command("status")).toContain(LINE);
  });

  it("marks it from the program itself only when its text had a reader", async () => {
    const program = new URL("../src/command-main.ts", import.meta.url);
    const args = ["--data", dataDir, "--", "status"];
    const gone = await runProgram(program, args, { ...env, HOME: root }, { readerGone: true });
    expect(gone).toEqual({ code: 1, out: "", err: "" });
    expect(readTold(dataDir)).toBe(false);
    const read = await runProgram(program, args, { ...env, HOME: root });
    expect(read.code).toBe(0);
    expect(read.out).toContain(LINE);
    expect(readTold(dataDir)).toBe(true);
  });

  it("says it at every allow, and an off forgets it was said", async () => {
    expect(await command("allow")).toContain(LINE);
    expect(await command("allow")).toContain(BEGUN);
    expect(readTold(dataDir)).toBe(true);
    await command("off");
    expect(readTold(dataDir)).toBe(false);
    expect(await command("status")).not.toContain(LINE);
    expect(await command("on")).toContain("an ID that ties one conversation's turns together");
    expect(await command("allow")).toContain(LINE);
    expect(readTold(dataDir)).toBe(true);
  });

  it("says when it begins at an allow that tells the person, and not at one after", async () => {
    expect(await command("allow")).toContain(LINE);
    const again = await command("allow");
    expect(again).toContain(BEGUN);
    expect(again).not.toContain("next time you start");
    await store.remove();
    expect(await command("allow")).toContain(LINE);
  });

  it("promises no start on Windows, where the fields are never sent", async () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    try {
      expect(await command("allow")).toContain(BEGUN);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("forgets it was said even when what waits can't be deleted, and still fails", async () => {
    await command("allow");
    // A folder in the counts' place, which deleteSpool can't delete.
    mkdirSync(join(dataDir, COUNTS_FILE));
    expect(() => turnOff(dataDir)).toThrow();
    expect(readTold(dataDir)).toBe(false);
  });

  it("turns capture off even when the mark can't be deleted", () => {
    mkdirSync(join(dataDir, TOLD_FILE));
    writeFileSync(join(dataDir, TOLD_FILE, "kept"), "");
    expect(() => turnOff(dataDir)).not.toThrow();
    expect(JSON.parse(readFileSync(join(dataDir, "capture.json"), "utf8")).on).toBe(false);
  });

  it("leaves pastes out where the agent marks none", async () => {
    const { marksPastes: _, agentStarted: __, ...rest } = CLAUDE_CODE;
    useHost({ ...rest, product: "Cursor", command: "node command.mjs" });
    expect(await command("status")).toContain(
      "Metaphor capture now also sends which conversation a message belongs to, from the next session you start in Cursor. node command.mjs off turns capture off.",
    );
  });
});
