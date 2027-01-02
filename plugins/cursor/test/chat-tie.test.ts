// Which chats may use a sign-in `allow` made (src/run.ts, noteStart): the ones Cursor said began after
// it, and no other. The server is the core's stand-in, on 127.0.0.1. Ada signs in first, then Ben.

import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CLAUDE_CODE,
  GrantStore,
  runSender,
  type Slot,
  SPOOL_DIR,
  spooled,
  useHost,
} from "@metaphorlabs/claude-code-plugin/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { browser, type FakeServer, fakeServer } from "../../claude-code/test/fake-server.ts";
import { commandOutput } from "../src/controls.ts";
import { cursorDataDir } from "../src/data-dir.ts";
import { ATTENDED_ENV, CURSOR } from "../src/host.ts";
import { type RunOptions, run } from "../src/run.ts";
import { afterAgentResponse, beforeSubmitPrompt, sessionStart, stop } from "./fixtures.ts";

const OLD = "11111111-1111-4111-8111-111111111111";
const NEW = "22222222-2222-4222-8222-222222222222";

let root: string;
let dataDir: string;
let env: Record<string, string>;
let server: FakeServer;
let turns: number;
/** Every request a hook or the sender made: whose token it carried, and its path. */
let asked: { by: string; path: string }[];

const storeOf = (dir: string, slot: Slot) => new GrantStore(dir, { system: undefined, slot });

const net: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  if (url.hostname !== "127.0.0.1") throw new Error("only localhost");
  const bearer = new Headers(init?.headers).get("authorization")?.slice("Bearer ".length);
  // A page gives recall's grant and capture's, two to a person.
  const at = server.issued.findIndex((each) => each.accessToken === bearer);
  if (at >= 0) asked.push({ by: ["Ada", "Ben"][Math.floor(at / 2)] ?? "?", path: url.pathname });
  return fetch(input, init);
};

beforeEach(async () => {
  useHost(CURSOR);
  root = realpathSync(mkdtempSync(join(tmpdir(), "cursor-tie-")));
  env = { XDG_DATA_HOME: join(root, "data"), [ATTENDED_ENV]: "1" };
  dataDir = cursorDataDir(env, "linux", root) ?? "";
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  mkdirSync(join(root, "work"));
  server = await fakeServer();
  asked = [];
  turns = 0;
});
afterEach(async () => {
  await server.close();
  rmSync(root, { recursive: true, force: true });
  useHost(CLAUDE_CODE);
});

const say = (words: string) =>
  commandOutput(words.split(" "), env, {
    home: root,
    platform: "linux",
    storeOf,
    part: { origin: server.origin, fetch: net, open: browser() },
  });

const hook = async (payload: Record<string, unknown>, options: RunOptions = {}) =>
  JSON.parse(
    await run(JSON.stringify({ ...payload, workspace_roots: [join(root, "work")] }), env, {
      home: root,
      platform: "linux",
      recallStore: storeOf(dataDir, "recall"),
      origin: server.origin,
      fetch: net,
      startRefresh: () => {},
      ...options,
    }),
  );

/** Cursor makes a chat, in a hook that started `after` milliseconds from now. */
const begin = (chat: string, after = 5, part: Record<string, unknown> = {}) =>
  hook(sessionStart({ conversation_id: chat, ...part }), { started: Date.now() + after });

/** A whole turn typed in `chat`. Returns whose memory recall asked, and how much waits to be sent. */
async function type(chat: string): Promise<{ recalled: string[]; waits: number }> {
  turns += 1;
  const at = {
    conversation_id: chat,
    generation_id: `10000000-0000-4000-8000-${String(turns).padStart(12, "0")}`,
  };
  const from = asked.length;
  await hook(beforeSubmitPrompt({ ...at, prompt: `Where is ladder ${turns} in the orchard?` }));
  await hook(afterAgentResponse(at));
  await hook(stop(at));
  return {
    recalled: asked.slice(from).map(({ by }) => by),
    waits: existsSync(join(dataDir, SPOOL_DIR)) ? spooled(dataDir).length : 0,
  };
}

const QUIET = { recalled: [], waits: 0 };

const live = () =>
  server.issued.map((each) => each.refreshToken).filter((each) => !server.revoked.includes(each));

describe("a chat and the sign-in it began under", () => {
  it("is quiet when it was open before anyone signed in, and a new one isn't", async () => {
    await begin(OLD);
    await say("allow");
    expect(await type(OLD)).toEqual(QUIET);
    await begin(NEW);
    expect(await type(NEW)).toEqual({ recalled: ["Ada"], waits: 2 });
  });

  it("never goes to the next person, whose own new chats do", async () => {
    await say("allow");
    await begin(OLD);
    expect(await type(OLD)).toEqual({ recalled: ["Ada"], waits: 2 });
    await say("off");
    await say("recall off");
    await say("allow");
    // Ada goes on in the chat they had open.
    expect(await type(OLD)).toEqual(QUIET);
    await begin(NEW);
    expect(await type(NEW)).toEqual({ recalled: ["Ben"], waits: 2 });
    expect(await type(OLD)).toEqual({ recalled: [], waits: 2 });
    asked = [];
    await runSender({
      dataDir,
      store: storeOf(dataDir, "capture"),
      origin: server.origin,
      home: root,
      fetch: net,
    });
    expect(new Set(asked.map(({ by }) => by))).toEqual(new Set(["Ben"]));
  });

  it("stays quiet when its hook started before the sign-in and ran after it", async () => {
    await say("allow");
    await begin(OLD, -60_000);
    expect(await type(OLD)).toEqual(QUIET);
  });

  it("is quiet when Cursor never said it began", async () => {
    await say("allow");
    expect(await type(OLD)).toEqual(QUIET);
  });

  it("isn't tied by a background agent's start", async () => {
    await say("allow");
    await begin(OLD, 5, { is_background_agent: true });
    expect(await type(OLD)).toEqual(QUIET);
  });

  it("is tied to no one when it began while nobody was signed in", async () => {
    await say("allow");
    await say("off");
    await say("recall off");
    await begin(OLD);
    expect(existsSync(join(dataDir, "chats"))).toBe(false);
    await say("allow");
    expect(await type(OLD)).toEqual(QUIET);
  });
});

it.each([
  ["allow", "recall allow"],
  ["recall allow", "allow"],
])("%s, then %s: one page, and never two sign-ins kept", async (first, second) => {
  await say(first);
  // A chat from before the sign-in stays quiet, so the answer never promises its next message.
  const again = await say(second);
  expect(again).toContain("Start a new chat to use it.");
  expect(again).not.toMatch(/your next (message|prompt)/);
  expect(
    server.authorizeUrls.filter((url) => url.searchParams.get("prompt") !== "none"),
  ).toHaveLength(1);
  expect(live()).toHaveLength(2);
});
