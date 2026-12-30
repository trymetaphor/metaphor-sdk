// Two people who share one computer login: a reply is kept only under the sign-in its prompt was
// typed under (capture.ts). The server is the core's stand-in, on 127.0.0.1.

import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CLAUDE_CODE,
  GrantStore,
  runCommand,
  runSender,
  type Slot,
  turnCaptureOff,
  useHost,
} from "@metaphorlabs/claude-code-plugin/core";
import { afterEach, beforeEach, expect, it } from "vitest";
import { browser, type FakeServer, fakeServer } from "../../claude-code/test/fake-server.ts";
import { Core } from "../src/core.ts";
import { OPENCODE } from "../src/host.ts";
import { assistant, MESSAGE, SESSION, user } from "./fixtures.ts";

/** A message after the one the fixtures name. */
const NEXT = "msg_1b2c3d4e5f6a7b8c9d0e1f2a3c";

let root: string;
let dataDir: string;
let server: FakeServer;
let sent: { by: string; text: string }[];
const fileStore = (dir: string, slot: Slot) => new GrantStore(dir, { system: undefined, slot });

beforeEach(async () => {
  useHost(OPENCODE);
  root = realpathSync(mkdtempSync(join(tmpdir(), "opencode-people-")));
  dataDir = join(root, "data");
  mkdirSync(join(root, "work"), { recursive: true });
  mkdirSync(dataDir, { mode: 0o700 });
  server = await fakeServer();
  sent = [];
});
afterEach(async () => {
  await server.close();
  rmSync(root, { recursive: true, force: true });
  useHost(CLAUDE_CODE);
});
const net: typeof fetch = async (input, init) => {
  if (new URL(String(input)).pathname === "/capture") {
    const bearer = new Headers(init?.headers).get("authorization")?.slice("Bearer ".length);
    const by =
      ["Ben", "Ada"][server.issued.findIndex((each) => each.accessToken === bearer)] ?? "?";
    const { turns } = JSON.parse(String(init?.body)) as { turns: { text: string }[] };
    for (const { text } of turns) sent.push({ by, text });
  }
  return fetch(input, init);
};
const context = () => ({
  dataDir,
  session: undefined,
  store: fileStore(dataDir, "capture"),
  origin: server.origin,
  open: browser(),
  fetch: net,
  env: {},
});

it("the reply to Ben's prompt never goes to Ada's account", async () => {
  const core = new Core({
    dataDir,
    home: root,
    origin: server.origin,
    storeOf: fileStore,
    fetch: net,
    background: () => {},
  });
  const session = { id: SESSION, directory: join(root, "work") };
  await runCommand(["allow"], context());
  await core.onPrompt({ session, messageID: MESSAGE, text: "my salary is 90 lakh, help me plan" });
  await turnCaptureOff(context());
  await runCommand(["allow"], context());
  const turn = core.idleTurn(SESSION, []);
  if (turn !== undefined) {
    core.onReply({
      session,
      turn,
      entries: [user(MESSAGE), assistant("With your salary of 90 lakh, here is the plan.", "stop")],
    });
  }
  await core.onPrompt({ session, messageID: NEXT, text: "plan my harbour visit" });
  await runSender({
    dataDir,
    store: fileStore(dataDir, "capture"),
    origin: server.origin,
    home: root,
    fetch: net,
  });
  expect(server.issued).toHaveLength(2);
  expect(sent).toEqual([{ by: "Ada", text: "plan my harbour visit" }]);
});
