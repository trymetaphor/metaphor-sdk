// Two people who share one computer login, with no mark of setup's: `allow` is how each signs in on
// Windows and Linux. A reply is kept only under the sign-in its prompt was typed under (capture.ts).
// The server is the stand-in on 127.0.0.1.

import {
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
import { afterEach, beforeEach, expect, it } from "vitest";
import { handle, setCapture } from "../src/capture.ts";
import { runCommand } from "../src/command.ts";
import { turnKey } from "../src/keys.ts";
import { EARLIER_MAX_AGE_MS, LEDGER_DIR } from "../src/ledger.ts";
import { signIn } from "../src/oauth.ts";
import { hookInputOf, MAX_HOOK_TEXT, type PromptId, type SessionId } from "../src/payload.ts";
import { runSender } from "../src/sender.ts";
import { markSignIn, signInMark } from "../src/signed-in-since.ts";
import { spooled } from "../src/spool.ts";
import { GrantStore } from "../src/token-store.ts";
import { browser, type FakeServer, fakeServer } from "./fake-server.ts";
import { ATTENDED } from "./fixtures.ts";

const SESSION = "11111111-1111-4111-8111-111111111111" as SessionId;
const BENS = "33333333-3333-4333-8333-333333333333" as PromptId;
const ADAS = "44444444-4444-4444-8444-444444444444" as PromptId;

let root: string;
let dataDir: string;
let server: FakeServer;

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "reply-sign-in-")));
  dataDir = join(root, "data");
  mkdirSync(dataDir, { mode: 0o700 });
  mkdirSync(join(root, "work"));
  server = await fakeServer();
});

afterEach(async () => {
  await server.close();
  rmSync(root, { recursive: true, force: true });
});

const capture = (word: string, store = new GrantStore(dataDir, { system: undefined })) =>
  runCommand([word], {
    dataDir,
    store,
    session: undefined,
    origin: server.origin,
    open: browser(),
  });

const say = (kind: "prompt" | "reply", turn: PromptId, text: string) =>
  handle(
    { kind, session: SESSION, turn, cwd: join(root, "work"), subagent: false, text },
    {
      env: { ...ATTENDED, CLAUDE_PLUGIN_DATA: dataDir },
      home: join(root, "home"),
      now: Date.now(),
    },
  );

const waiting = () => spooled(dataDir).map(({ text }) => text);

it("keeps no reply to Ben's prompt once Ada has signed in", async () => {
  await capture("allow");
  say("prompt", BENS, "my salary is 90 lakh, help me plan");
  expect(waiting()).toHaveLength(1);
  await capture("off");
  await capture("allow");
  say("reply", BENS, "With your salary of 90 lakh, here is the plan.");
  expect(waiting()).toEqual([]);
  say("prompt", ADAS, "ok");
  say("reply", ADAS, "Here is the plan for the harbour.");
  expect(waiting()).toEqual(["Here is the plan for the harbour."]);
});

it("keeps none when Ada signs in after Ben's sign-in was lost, with no off between", async () => {
  await capture("allow");
  say("prompt", BENS, "my salary is 90 lakh, help me plan");
  await new GrantStore(dataDir, { system: undefined }).remove(() => true);
  await capture("allow");
  say("reply", BENS, "With your salary of 90 lakh, here is the plan.");
  expect(waiting()).toEqual([]);
});

it("keeps no reply to a prompt sent while capture was off", async () => {
  await capture("allow");
  setCapture(dataDir, false);
  say("prompt", BENS, "my salary is 90 lakh, help me plan");
  setCapture(dataDir, true);
  say("reply", BENS, "With your salary of 90 lakh, here is the plan.");
  expect(waiting()).toEqual([]);
});

it.each([
  ["an off", true],
  ["a lost sign-in", false],
])("keeps no reply to a turn of Ben's that Ada sent a message into, after %s", async (_, off) => {
  await capture("allow");
  say("prompt", BENS, "my salary is 90 lakh, help me plan");
  if (off) await capture("off");
  else await new GrantStore(dataDir, { system: undefined }).remove(() => true);
  await capture("allow");
  // Claude Code gives it the ID of the turn still running.
  say("prompt", BENS, "keep it to one page please");
  say("reply", BENS, "With your salary of 90 lakh, here is a one-page plan.");
  expect(waiting()).toEqual(["keep it to one page please"]);
  say("prompt", ADAS, "and what of the harbour?");
  say("reply", ADAS, "Here is the plan for the harbour.");
  expect(waiting()).toContain("Here is the plan for the harbour.");
});

it("leaves nothing after an off but the keys of the session's last prompts", async () => {
  await capture("allow");
  say("prompt", ADAS, "our launch is on 3 March");
  say("prompt", BENS, "my salary is 90 lakh, help me plan");
  await capture("off");
  const dir = join(dataDir, LEDGER_DIR);
  const names = readdirSync(dir);
  expect(names).toEqual([expect.stringMatching(/^[0-9a-f]{64}\.earlier$/)]);
  expect(names.map((name) => readFileSync(join(dir, name), "utf8"))).toEqual([
    `${turnKey(SESSION, ADAS, "user")}\n${turnKey(SESSION, BENS, "user")}\n`,
  ]);
  // Capture is still off: the next hook after a day deletes it.
  for (const [ago, left] of [
    [EARLIER_MAX_AGE_MS - 60_000, 1],
    [EARLIER_MAX_AGE_MS + 60_000, 0],
  ] as const) {
    const then = new Date(Date.now() - ago);
    for (const name of names) utimesSync(join(dir, name), then, then);
    say("reply", ADAS, "written while capture is off");
    expect(readdirSync(dir)).toHaveLength(left);
  }
});

const send = () =>
  runSender({
    dataDir,
    store: new GrantStore(dataDir, { system: undefined }),
    origin: server.origin,
    home: root,
  });

it.each([
  ["with setup's mark", true],
  ["with none", false],
])("keeps the reply once its prompt was sent, %s", async (_, setup) => {
  const store = new GrantStore(dataDir, { system: undefined });
  const grant = await signIn({ origin: server.origin, open: browser() });
  // From before any window here, so that this one counts as opened since.
  if (setup) markSignIn(dataDir, 0, grant.clientId, { session: SESSION });
  await store.write(grant);
  setCapture(dataDir, true);
  expect(signInMark(dataDir) !== undefined).toBe(setup);
  say("prompt", BENS, "our launch is on 3 March");
  expect(await send()).toBe("sent");
  expect(waiting()).toEqual([]);
  say("reply", BENS, "Here is the plan for the launch.");
  expect(waiting()).toEqual(["Here is the plan for the launch."]);
});

it("keeps the reply while its prompt waits, where nothing can be noted", async () => {
  await capture("allow");
  rmSync(join(dataDir, LEDGER_DIR), { recursive: true, force: true });
  writeFileSync(join(dataDir, LEDGER_DIR), "");
  // The key can't be noted after the turn is kept: the entry point counts that.
  expect(() => say("prompt", BENS, "our launch is on 3 March")).toThrow();
  expect(() => say("reply", BENS, "Here is the plan for the launch.")).toThrow();
  expect(waiting().sort()).toEqual([
    "Here is the plan for the launch.",
    "our launch is on 3 March",
  ]);
});

it("keeps no reply there once another sign-in is made, though the prompt still waits", async () => {
  const store = new GrantStore(dataDir, { system: undefined });
  const signInAs = async (at: number) => {
    const grant = await signIn({ origin: server.origin, open: browser() });
    markSignIn(dataDir, at, grant.clientId, { session: SESSION });
    await store.write(grant);
  };
  await signInAs(0);
  setCapture(dataDir, true);
  rmSync(join(dataDir, LEDGER_DIR), { recursive: true, force: true });
  writeFileSync(join(dataDir, LEDGER_DIR), "");
  expect(() => say("prompt", BENS, "my salary is 90 lakh, help me plan")).toThrow();
  await signInAs(1);
  expect(waiting()).toEqual(["my salary is 90 lakh, help me plan"]);
  expect(say("reply", BENS, "With your salary of 90 lakh, here is the plan.")).toBe("done");
  expect(waiting()).toEqual(["my salary is 90 lakh, help me plan"]);
});

it("keeps the reply to a prompt too long to read", async () => {
  await capture("allow");
  const input = hookInputOf({
    hook_event_name: "UserPromptSubmit",
    session_id: SESSION,
    prompt_id: BENS,
    cwd: join(root, "work"),
    prompt: "x".repeat(MAX_HOOK_TEXT + 1),
  });
  if (input === undefined) throw new Error("no input");
  handle(input, {
    env: { ...ATTENDED, CLAUDE_PLUGIN_DATA: dataDir },
    home: join(root, "home"),
    now: Date.now(),
  });
  expect(waiting()).toEqual([]);
  say("reply", BENS, "Here is what the log says.");
  expect(waiting()).toEqual(["Here is what the log says."]);
});
