// A turn waits in the spool until a send. The sender checks the person's pause and lists again
// then (src/sender.ts), so what they exclude after a turn was captured is not sent.

import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handle } from "../src/capture.ts";
import { runCommand } from "../src/command.ts";
import { turnKey } from "../src/keys.ts";
import { signIn } from "../src/oauth.ts";
import { promptIdOf, sessionIdOf } from "../src/payload.ts";
import { NO_EXCLUSIONS, REPO_OPT_OUT, SIGNED_IN_FILE } from "../src/policy.ts";
import { bodyOf, heldKeys } from "../src/send.ts";
import { runSender } from "../src/sender.ts";
import { MAX_SPOOL_AGE_MS, spool, spooled } from "../src/spool.ts";
import { GrantStore } from "../src/token-store.ts";
import { browser, type FakeServer, fakeServer } from "./fake-server.ts";
import { ATTENDED, gitRepo } from "./fixtures.ts";

const SESSION = "6f1c2d3e-4a5b-4c6d-8e7f-9a0b1c2d3e4f";
const OTHER = "0a9b8c7d-6e5f-4a3b-9c2d-1e0f9a8b7c6d";
const SECRET_TEXT = "The plan for the secret project.";
const OPEN_TEXT = "The plan for the open project.";

let home: string;
let dataDir: string;
let secret: string;
let open: string;
let server: FakeServer;
let store: GrantStore;

beforeEach(async () => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "spooled-consent-")));
  dataDir = join(home, "data");
  mkdirSync(dataDir, { mode: 0o700 });
  secret = gitRepo(join(home, "code", "secret"), "git@git.example.com:Acme/Secret.git");
  open = gitRepo(join(home, "code", "open"), "git@git.example.com:Acme/Open.git");
  server = await fakeServer();
  // The file store: tests never touch the machine's keychain.
  store = new GrantStore(dataDir, { system: undefined });
  await signIn({ origin: server.origin, open: browser() }).then((grant) => store.write(grant));
  writeFileSync(join(dataDir, SIGNED_IN_FILE), "");
  controls({});
});

afterEach(async () => {
  await server.close();
  rmSync(home, { recursive: true, force: true });
});

function controls(excluded: Record<string, unknown>): void {
  writeFileSync(join(dataDir, "capture.json"), JSON.stringify({ on: true, ...excluded }));
}

/** Captures a prompt through the hook. A prompt starts no send, so it waits in the spool. */
function prompt(text: string, cwd: string, session = SESSION): void {
  side("prompt", text, cwd, session);
}

/** A turn for each folder a prompt is typed in; a reply takes its session's last prompt's. */
const turns = new Map<string, string>();
function folderTurn(cwd: string, kind: "prompt" | "reply", session: string): string {
  if (kind === "prompt")
    turns.set(session, String((turns.size + 1) * 7 + cwd.length).padStart(12, "0"));
  return turns.get(session) ?? "000000000000";
}

/** Captures one side of a turn. A reply's hook would also start a send, so it is spooled here. */
function side(kind: "prompt" | "reply", text: string, cwd: string, session = SESSION): void {
  const id = sessionIdOf(session);
  const turn = promptIdOf(`0a1b2c3d-4e5f-4a6b-8c7d-${folderTurn(cwd, kind, session)}`);
  if (id === undefined || turn === undefined) throw new Error("bad fixture");
  if (kind === "reply") {
    spool(dataDir, {
      key: turnKey(id, turn, "assistant"),
      role: "assistant",
      text,
      at: Date.now(),
      session: id,
      turn,
      cwd,
    });
    return;
  }
  handle(
    { kind: "prompt", session: id, turn, cwd, subagent: false, text },
    {
      env: { CLAUDE_PLUGIN_DATA: dataDir, ...ATTENDED },
      home,
      now: Date.now(),
      started: Date.now(),
    },
  );
}

const send = () =>
  runSender({ origin: server.origin, dataDir, store, home, sleep: async () => {} });

const sent = () => [...server.kept.values()].map((turn) => turn.text).sort();
const waiting = () => spooled(dataDir).map((turn) => turn.text);

describe("a turn spooled before the person excluded it", () => {
  it.each([
    ["a pause of its session", () => ({ paused_session: OTHER })],
    ["its folder on the deny list", () => ({ deny: [secret] })],
    ["its remote on the deny list", () => ({ deny: ["git.example.com/acme/secret"] })],
    ["an allow list without its folder", () => ({ allow: [open] })],
    ["an allow list without its remote", () => ({ allow: ["git.example.com/acme/open"] })],
  ])("is held, and the rest is sent: %s", async (_, excluded) => {
    prompt(OPEN_TEXT, open);
    prompt(SECRET_TEXT, secret, OTHER);
    controls(excluded());
    expect(await send()).toBe("sent");
    expect(sent()).toEqual([OPEN_TEXT]);
    expect(waiting()).toEqual([SECRET_TEXT]);
    // Lifted, what was held goes.
    controls({});
    expect(await send()).toBe("sent");
    expect(sent()).toEqual([OPEN_TEXT, SECRET_TEXT].sort());
    expect(waiting()).toEqual([]);
  });

  it("is held by its session, though another session's turn from the same folder goes", async () => {
    prompt(OPEN_TEXT, open);
    prompt(SECRET_TEXT, open, OTHER);
    controls({ paused_session: OTHER });
    await send();
    expect(sent()).toEqual([OPEN_TEXT]);
    expect(waiting()).toEqual([SECRET_TEXT]);
  });

  it("is held once its repo takes a no-capture file", async () => {
    prompt(SECRET_TEXT, secret);
    mkdirSync(join(secret, ".metaphor"));
    writeFileSync(join(secret, REPO_OPT_OUT), "");
    await send();
    expect(sent()).toEqual([]);
    expect(waiting()).toEqual([SECRET_TEXT]);
  });

  it("is held when its folder has moved, so its old path says nothing", async () => {
    prompt(SECRET_TEXT, secret);
    renameSync(secret, join(home, "private"));
    controls({ deny: [join(home, "private")] });
    await send();
    expect(sent()).toEqual([]);
    expect(waiting()).toEqual([SECRET_TEXT]);
  });

  // A turn an older release spooled names no session or folder.
  it.each([
    ["capture is paused until later", { paused_until: Date.now() + 3_600_000 }],
    ["a session is paused", { paused_session: OTHER }],
    ["a folder is denied", { deny: ["~/elsewhere"] }],
    ["there is an allow list", { allow: ["~/code"] }],
  ])("that doesn't say where it came from is held while %s", async (_, excluded) => {
    const id = sessionIdOf(SESSION);
    const turn = promptIdOf("0a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3d");
    if (id === undefined || turn === undefined) throw new Error("bad fixture");
    spool(dataDir, {
      key: turnKey(id, turn, "user"),
      role: "user",
      text: OPEN_TEXT,
      at: Date.now(),
    });
    controls(excluded);
    await send();
    expect(sent()).toEqual([]);
    controls({});
    await send();
    expect(sent()).toEqual([OPEN_TEXT]);
  });

  it("holds a reply with its prompt, wherever the reply came from", async () => {
    prompt(SECRET_TEXT, secret);
    side("reply", OPEN_TEXT, open);
    controls({ deny: [secret] });
    await send();
    expect(sent()).toEqual([]);
    expect(waiting()).toHaveLength(2);
  });

  it("is said to be held, not waiting to be sent", async () => {
    prompt(SECRET_TEXT, secret);
    prompt(OPEN_TEXT, open);
    controls({ deny: [secret] });
    const said = await runCommand(["status"], {
      dataDir,
      session: undefined,
      store,
      origin: server.origin,
      home,
    });
    expect(said).toContain("1 turn waiting to be sent.");
    expect(said).toContain("1 turn held back by your pause or lists");
  });

  it("is deleted, not sent, once it has waited out the spool's age", async () => {
    prompt(SECRET_TEXT, secret);
    const [name] = readdirSync(join(dataDir, "spool"));
    const old = new Date(Date.now() - MAX_SPOOL_AGE_MS - 60_000);
    utimesSync(join(dataDir, "spool", name ?? ""), old, old);
    await send();
    expect(sent()).toEqual([]);
    expect(waiting()).toEqual([]);
  });

  it("judges a turn captured while the batch was being read", () => {
    prompt(SECRET_TEXT, secret);
    const exclusions = { ...NO_EXCLUSIONS, deny: [secret] };
    expect(heldKeys(spooled(dataDir), exclusions, home, Date.now()).size).toBe(1);
    expect(heldKeys(spooled(dataDir), undefined, home, Date.now()).size).toBe(1);
  });

  // The sender stops for a timed pause before a run renews the sign-in, so one made while it
  // renews reaches only the check of each turn.
  it("that doesn't say where it came from waits out a pause made as the sign-in renews", async () => {
    const id = sessionIdOf(SESSION);
    const turn = promptIdOf("0a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3d");
    if (id === undefined || turn === undefined) throw new Error("bad fixture");
    spool(dataDir, {
      key: turnKey(id, turn, "user"),
      role: "user",
      text: OPEN_TEXT,
      at: Date.now(),
    });
    const later = Date.now() + 2 * 3_600_000;
    let renewed = false;
    await runSender({
      origin: server.origin,
      dataDir,
      store,
      home,
      // Past the access token's end, so the run renews it first.
      now: () => later,
      sleep: async () => {},
      fetch: async (input, init) => {
        if (String(input).includes("/token")) {
          renewed = true;
          controls({ paused_until: later + 60_000 });
        }
        return await fetch(input, init);
      },
    });
    expect(renewed).toBe(true);
    expect(sent()).toEqual([]);
    expect(waiting()).toEqual([OPEN_TEXT]);
  });

  it("keeps its session and folder on this machine", () => {
    prompt(SECRET_TEXT, secret);
    const [turn] = spooled(dataDir);
    expect(turn).toMatchObject({ session: SESSION, cwd: secret });
    const body = JSON.stringify(bodyOf(spooled(dataDir), {}));
    expect(body).not.toContain(SESSION);
    expect(body).not.toContain(home);
  });
});
