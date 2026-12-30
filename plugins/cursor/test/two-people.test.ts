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
  spooled,
  useHost,
} from "@metaphorlabs/claude-code-plugin/core";
import { afterEach, beforeEach, expect, it } from "vitest";
import { browser, type FakeServer, fakeServer } from "../../claude-code/test/fake-server.ts";
import { commandOutput } from "../src/controls.ts";
import { cursorDataDir } from "../src/data-dir.ts";
import { ATTENDED_ENV, CURSOR } from "../src/host.ts";
import { run } from "../src/run.ts";
import { afterAgentResponse, beforeSubmitPrompt, stop } from "./fixtures.ts";

/** A turn after the one the fixtures name. */
const NEXT = "5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b";

let root: string;
let dataDir: string;
let env: Record<string, string>;
let server: FakeServer;
let sent: { by: string; text: string }[];
const fileStore = (dir: string, slot: "capture" | "recall") =>
  new GrantStore(dir, { system: undefined, slot });

beforeEach(async () => {
  useHost(CURSOR);
  root = realpathSync(mkdtempSync(join(tmpdir(), "cursor-people-")));
  env = { XDG_DATA_HOME: join(root, "data"), [ATTENDED_ENV]: "1" };
  dataDir = cursorDataDir(env, "linux", root) ?? "";
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  mkdirSync(join(root, "work"));
  server = await fakeServer();
  sent = [];
});
afterEach(async () => {
  await server.close();
  rmSync(root, { recursive: true, force: true });
  useHost(CLAUDE_CODE);
});

/** Notes whose token each turn went out with: Ben signs in first, then Ada. */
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
// `allow` goes through runCommand, as controls.ts does, since only it takes a stand-in's origin.
const allow = () =>
  runCommand(["allow"], {
    dataDir,
    session: undefined,
    store: fileStore(dataDir, "capture"),
    origin: server.origin,
    open: browser(),
    fetch: net,
  });
const off = () =>
  commandOutput(["off"], env, { home: root, platform: "linux", storeOf: fileStore });
const hook = (payload: Record<string, unknown>) =>
  run(JSON.stringify({ ...payload, workspace_roots: [join(root, "work")] }), env, {
    home: root,
    platform: "linux",
    recallStore: fileStore(dataDir, "recall"),
    origin: server.origin,
    fetch: net,
  });
const send = () =>
  runSender({
    dataDir,
    store: fileStore(dataDir, "capture"),
    origin: server.origin,
    home: root,
    fetch: net,
  });

it("the reply to Ben's prompt never goes to Ada's account", async () => {
  await allow();
  await hook(beforeSubmitPrompt({ prompt: "my salary is 90 lakh, help me plan" }));
  expect(spooled(dataDir)).toHaveLength(1);
  await off();
  await allow();
  await hook(afterAgentResponse({ text: "With your salary of 90 lakh, here is the plan." }));
  await hook(stop());
  await hook(beforeSubmitPrompt({ generation_id: NEXT, prompt: "plan my harbour visit" }));
  await send();
  expect(server.issued).toHaveLength(2);
  expect(sent).toEqual([{ by: "Ada", text: "plan my harbour visit" }]);
});
