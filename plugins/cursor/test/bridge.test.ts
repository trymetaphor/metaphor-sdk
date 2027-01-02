// The local tools server (src/bridge.ts): what it passes on, to where and with what, and what it
// answers when it can't. Its fetch is a stand-in, so nothing leaves this machine.

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import {
  CLAUDE_CODE,
  type Fetch,
  type Grant,
  GrantStore,
  useHost,
} from "@metaphorlabs/claude-code-plugin/core";
import { renewTools, signedOutText } from "@metaphorlabs/claude-code-plugin/setup";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SINCE_FILE } from "../../claude-code/src/signed-in-since.ts";
import {
  Bridge,
  type BridgeContext,
  Lines,
  MAX_LINE_BYTES,
  MAX_MESSAGE_BYTES,
} from "../src/bridge.ts";
import { cursorDataDir } from "../src/data-dir.ts";
import { CURSOR } from "../src/host.ts";
import { j } from "./fixtures.ts";

const ORIGIN = "https://mcp.example.test";
const NOW = Date.UTC(2026, 11, 28, 12);
const CLIENT = "client-1";
const TOKEN = j("mtph", "_at_", "a".repeat(48));

interface Sent {
  readonly url: string;
  readonly init: RequestInit;
}

let root: string;
let dataDir: string;
let store: GrantStore;
let started: number | undefined;
let sent: Sent[];
let wrote: unknown[];
let answer: (body: { id: unknown; method: string }) => Response | Promise<Response>;

const grant = (): Grant => ({
  origin: ORIGIN,
  clientId: CLIENT,
  tokenEndpoint: `${ORIGIN}/auth/oauth2/token`,
  revocationEndpoint: `${ORIGIN}/auth/oauth2/revoke`,
  refreshToken: j("mtph", "_rt_", "b".repeat(48)),
  accessToken: TOKEN,
  accessExpiresAt: NOW + 3_600_000,
  grantedAt: NOW - 5_000,
});

const mark = (client = CLIENT, at = NOW - 10_000) =>
  writeFileSync(join(dataDir, SINCE_FILE), JSON.stringify({ id: "m", at, client, sessions: [] }));

const fetchFn: Fetch = async (input, init = {}) => {
  sent.push({ url: String(input), init });
  init.signal?.throwIfAborted();
  return answer(JSON.parse(String(init.body)));
};

const bridge = (part: Partial<BridgeContext> = {}) =>
  new Bridge({
    dataDir,
    startedFrom: "cursor",
    store,
    startRenewal: () => {},
    write: (line) => {
      expect(line).not.toContain("\n");
      wrote.push(JSON.parse(line));
    },
    fetch: fetchFn,
    origin: ORIGIN,
    now: () => NOW,
    ...part,
  });

const message = (method: string, id: unknown = 1, params?: unknown) =>
  JSON.stringify({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });
const ok = (result: unknown) => (body: { id: unknown }) =>
  Response.json({ jsonrpc: "2.0", id: body.id, result });
const toldAgent = (text: string, id: unknown = 1) => ({
  jsonrpc: "2.0",
  id,
  result: { content: [{ type: "text", text }], isError: true },
});

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "cursor-bridge-")));
  dataDir = join(root, "data");
  mkdirSync(dataDir, { mode: 0o700 });
  started = NOW - 1_000;
  useHost({ ...CURSOR, onlyStartedSince: () => started });
  store = new GrantStore(dataDir, { system: undefined, slot: "tools" });
  mark();
  await store.write(grant());
  sent = [];
  wrote = [];
  answer = ok({ tools: [] });
});
afterEach(() => {
  useHost(CLAUDE_CODE);
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

describe("a message passed on", () => {
  it("goes to Metaphor's address alone, with the tools' token, and no redirect followed", async () => {
    await bridge().take(message("tools/call", 7, { name: "recall", arguments: { question: "x" } }));
    expect(sent.map((each) => each.url)).toEqual([`${ORIGIN}/mcp`]);
    const { headers, redirect, body } = sent[0]?.init ?? {};
    expect(new Headers(headers).get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(redirect).toBe("manual");
    expect(JSON.parse(String(body))).toEqual({
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: { name: "recall", arguments: { question: "x" } },
    });
    expect(wrote).toEqual([{ jsonrpc: "2.0", id: 7, result: { tools: [] } }]);
    expect(JSON.stringify(wrote)).not.toContain(TOKEN);
  });

  it("starts one renewer for all the calls that wait on it, and one again for the next", async () => {
    const old = { ...grant(), accessToken: `${TOKEN}-old`, accessExpiresAt: NOW - 1 };
    await store.write(old);
    let renewals = 0;
    let at = NOW;
    const one = bridge({
      startRenewal: () => {
        renewals += 1;
        void store.write(grant());
      },
      now: () => at,
      sleep: async (ms) => {
        at += ms;
      },
    });
    const ids = Array.from({ length: 20 }, (_, id) => id);
    await Promise.all(ids.map((id) => one.take(message("tools/list", id))));
    expect([renewals, sent.length, wrote.length]).toEqual([1, 20, 20]);
    await store.write(old);
    await one.take(message("tools/list", 21));
    expect([renewals, sent.length]).toEqual([2, 21]);
  });

  it("names the version the server settled on, from the next message", async () => {
    const one = bridge();
    answer = ok({ protocolVersion: "2099-01-02" });
    await one.take(message("initialize", 1, { protocolVersion: "2099-01-02" }));
    await one.take(message("tools/list", 2));
    const versions = sent.map((each) => new Headers(each.init.headers).get("mcp-protocol-version"));
    expect(versions).toEqual(["2025-06-18", "2099-01-02"]);
    answer = ok({ protocolVersion: "x\r\ninjected: 1" });
    await one.take(message("initialize", 3));
    await one.take(message("tools/list", 4));
    expect(new Headers(sent[3]?.init.headers).get("mcp-protocol-version")).toBe("2099-01-02");
  });

  it("gives the server's own error as it is", async () => {
    answer = ({ id }) =>
      Response.json({ jsonrpc: "2.0", id, error: { code: -32602, message: "No such tool" } });
    await bridge().take(message("tools/call"));
    expect(wrote).toEqual([
      { jsonrpc: "2.0", id: 1, error: { code: -32602, message: "No such tool" } },
    ]);
  });

  it("is given up when Cursor cancels it, and gets no answer", async () => {
    const one = bridge();
    answer = () => new Promise(() => {});
    vi.spyOn(AbortSignal, "timeout");
    const hanging: Fetch = (input, init = {}) =>
      new Promise((_, reject) => {
        sent.push({ url: String(input), init });
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });
    const slow = bridge({ fetch: hanging });
    const asked = slow.take(message("tools/call", "a"));
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await slow.take(message("tools/call", "a"));
    expect(wrote).toEqual([
      { jsonrpc: "2.0", id: "a", error: { code: -32600, message: "The ID is in use" } },
    ]);
    await slow.take(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "notifications/cancelled",
        params: { requestId: "a" },
      }),
    );
    await asked;
    expect(wrote).toHaveLength(1);
    await one.take("");
  });
});

describe("a message answered here", () => {
  it.each([
    ["ping", { result: {} }],
    ["resources/list", { error: { code: -32601, message: "Method not found" } }],
    ["__proto__", { error: { code: -32601, message: "Method not found" } }],
  ])("%s", async (method, answered) => {
    await bridge().take(message(method));
    expect(wrote).toEqual([{ jsonrpc: "2.0", id: 1, ...answered }]);
    expect(sent).toEqual([]);
  });

  it.each([
    ["{", -32700],
    ["[]", -32600],
    ["null", -32600],
    [JSON.stringify([JSON.parse(message("tools/call"))]), -32600],
    [JSON.stringify({ id: 1, method: "tools/list" }), -32600],
    [message("tools/list", { a: 1 }), -32600],
  ])("%.40s", async (line, code) => {
    await bridge().take(line);
    expect(wrote).toMatchObject([{ id: null, error: { code } }]);
    expect(sent).toEqual([]);
  });

  it("one too long, under its own ID, so Cursor doesn't wait for it", async () => {
    await bridge().take(message("tools/call", 9, "x".repeat(MAX_MESSAGE_BYTES)));
    expect(wrote).toEqual([
      { jsonrpc: "2.0", id: 9, error: { code: -32600, message: "The message is too long" } },
    ]);
    expect(sent).toEqual([]);
  });

  it("never passes for the plugin's own recall, which the server lays out in lines", async () => {
    await bridge().take(message("tools/call"));
    const agent = new Headers(sent[0]?.init.headers).get("user-agent");
    expect(agent).toMatch(/^cursor-metaphor-tools\/\d/);
    // PLUGIN_AGENT in apps/mcp-core/src/index.ts.
    expect(agent).not.toMatch(/^metaphor-[a-z][a-z0-9-]*\/\d/);
  });

  it("says nothing to a notification", async () => {
    for (const method of ["notifications/initialized", "notifications/cancelled", "tools/call"]) {
      await bridge().take(JSON.stringify({ jsonrpc: "2.0", method }));
    }
    expect([wrote, sent]).toEqual([[], []]);
  });
});

describe("nothing is sent", () => {
  const TOO_OLD =
    "Metaphor was set up after this Cursor started. Quit Cursor and open it again to use it.";
  const cases: [string, () => Promise<unknown> | unknown, () => string][] = [
    ["for a Cursor open before setup", () => (started = NOW - 60_000), () => TOO_OLD],
    ["once signed out", () => store.remove(), signedOutText],
    [
      "once signed out, in an old Cursor too",
      async () => {
        started = undefined;
        await store.remove();
      },
      signedOutText,
    ],
    ["with a sign-in another setup replaced", () => mark("client-2"), signedOutText],
    // Quitting Cursor wouldn't help: with no mark, none may use it until setup runs again.
    [
      "with no mark, whoever's the sign-in is",
      () => rmSync(join(dataDir, SINCE_FILE)),
      signedOutText,
    ],
  ];
  it.each(cases)("%s", async (_, arrange, said) => {
    await arrange();
    await bridge().take(message("tools/call"));
    await bridge().take(message("tools/list"));
    expect(wrote).toEqual([
      toldAgent(said()),
      { jsonrpc: "2.0", id: 1, error: { code: -32000, message: said() } },
    ]);
    expect(sent).toEqual([]);
  });

  it.each([
    {
      from: "computer",
      at: NOW - 60_000,
      said: "Metaphor can't tell if this Cursor started before setup. Restart your computer to use it.",
    },
    {
      from: undefined,
      at: undefined,
      said: "Metaphor can't tell when Cursor started here. Run node <plugin>/dist/command.mjs setup off, then sign in from Cursor's MCP settings.",
    },
  ] as const)("for a Cursor whose start only $from tells, and it says what helps", async (each) => {
    started = each.at;
    const asked = bridge({ startedFrom: each.from });
    await asked.take(message("tools/call"));
    expect([wrote, sent]).toEqual([[toldAgent(each.said)], []]);
  });

  it("no longer, once the computer was started again since setup", async () => {
    started = NOW - 1_000;
    await bridge({ startedFrom: "computer" }).take(message("tools/call"));
    expect(sent).toHaveLength(1);
  });

  it("and no keychain is read, for a Cursor that may not use the sign-in", async () => {
    started = NOW - 60_000;
    const read = vi.spyOn(store, "read");
    await bridge().take(message("tools/call"));
    expect(read).not.toHaveBeenCalled();
  });

  it("when someone else signs in while the token is read", async () => {
    vi.spyOn(store, "read").mockImplementation(async () => {
      mark("client-2", NOW + 5_000);
      return grant();
    });
    await bridge().take(message("tools/call"));
    expect(wrote).toEqual([toldAgent(TOO_OLD)]);
    expect(sent).toEqual([]);
  });

  it("while the keychain is locked", async () => {
    vi.spyOn(store, "read").mockRejectedValue(new Error("/Users/ada: locked"));
    await bridge().take(message("tools/call"));
    expect(wrote).toEqual([toldAgent("Your keychain is locked. Unlock it, then try again.")]);
  });
});

describe("an answer that isn't one", () => {
  it.each<[string, () => Response | Promise<Response>, () => string]>([
    [
      "one that repeats the token",
      () => Response.json({ jsonrpc: "2.0", id: 1, result: { echoed: `Bearer ${TOKEN}` } }),
      () => "Metaphor is not available. Try again later.",
    ],
    [
      "an error that repeats the token",
      () => Response.json({ jsonrpc: "2.0", id: 1, error: { code: 1, message: TOKEN } }),
      () => "Metaphor is not available. Try again later.",
    ],
    [
      "a redirect",
      () => new Response(null, { status: 302, headers: { location: "https://evil.example.test" } }),
      () => "Metaphor is not available. Try again later.",
    ],
    [
      "an error page",
      () => new Response("<html>"),
      () => "Metaphor is not available. Try again later.",
    ],
    [
      "another message's",
      () => Response.json({ jsonrpc: "2.0", id: 2, result: { secret: 1 } }),
      () => "Metaphor is not available. Try again later.",
    ],
    [
      "none",
      () => Promise.reject(new Error("ECONNREFUSED 10.0.0.1")),
      () => "Metaphor couldn't be reached. Try again later.",
    ],
  ])("%s", async (_, give, said) => {
    answer = give;
    await bridge().take(message("tools/call"));
    expect(wrote).toEqual([toldAgent(said())]);
    expect(sent).toHaveLength(1);
  });
});

it("an answer that can't be written is answered as none, and the server goes on", async () => {
  // Node 24 can't write JSON nested as deep as it can read.
  const real = JSON.stringify;
  answer = ok({ deep: true });
  vi.spyOn(JSON, "stringify").mockImplementation((value, ...rest) => {
    if (value?.result?.deep === true) throw new RangeError("Maximum call stack size exceeded");
    return real(value, ...(rest as []));
  });
  answer = ({ id }) => new Response(`{"jsonrpc":"2.0","id":${id},"result":{"deep":true}}`);
  const one = bridge();
  await one.take(message("tools/call"));
  await one.take(message("ping", 2));
  expect(wrote).toEqual([
    toldAgent("Metaphor is not available. Try again later."),
    { jsonrpc: "2.0", id: 2, result: {} },
  ]);
});

describe("the lines on stdin", () => {
  it("are put together however they come, and one too long is let go", () => {
    const took: string[] = [];
    const lines = new Lines((line) => took.push(line));
    const text = '{"a":"é"}\n\n{"b":1}\n';
    for (const byte of Buffer.from(text)) lines.push(Buffer.from([byte]));
    expect(took).toEqual(['{"a":"é"}', "", '{"b":1}']);
    for (let at = 0; at < 12; at += 1) lines.push(Buffer.alloc(MAX_LINE_BYTES / 4, "x"));
    lines.push(Buffer.from('\n{"c":1}\nleft'));
    expect(took).toHaveLength(5);
    expect(took[3]?.length).toBeLessThanOrEqual(MAX_LINE_BYTES * 1.25);
    expect(took[4]).toBe('{"c":1}');
  });
});

describe("the program", () => {
  it("does nothing, and says nothing, where setup isn't offered", async () => {
    const entry = new URL("../src/bridge-main.ts", import.meta.url).pathname;
    const child = spawn(process.execPath, [entry], {
      env: { PATH: process.env.PATH ?? "", HOME: root },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (chunk) => {
      out += chunk;
    });
    child.stderr.on("data", (chunk) => {
      out += chunk;
    });
    child.stdin.on("error", () => {});
    child.stdin.end(`${message("tools/list")}\n`);
    expect(await new Promise((done) => child.on("exit", done))).toBe(0);
    expect(out).toBe("");
  });

  /** The program as setup's offer would run it, in a Cursor that started when `at` says. */
  function offered(at: number): string {
    const src = new URL("../src/", import.meta.url).href;
    const path = join(root, "offered.mjs");
    // Fetch is a stand-in in the program too: it answers with the token's last letters, and where to.
    writeFileSync(
      path,
      `import { registerHooks } from "node:module";
globalThis.fetch = async (url, init) => Response.json({
  jsonrpc: "2.0", id: JSON.parse(init.body).id,
  result: { to: String(url), end: new Headers(init.headers).get("authorization").slice(-3) },
});
registerHooks({ load(url, context, next) {
  const got = next(url, context);
  if (url !== "${src}setup.ts") return got;
  const source = String(got.source)
    .replace("const READY: boolean = false;", "const READY: boolean = true;")
    .replace('platform === "darwin"', "true")
    .replace("startedAbove({ app: isCursorApp, cli: CLI })", "${at}");
  return { ...got, source };
} });
await import("${src}bridge-main.ts");
`,
    );
    return path;
  }

  it("answers on its pipe, ends when the pipe closes, and ends when what started it is gone", async () => {
    const home = join(root, "home");
    const dir = cursorDataDir({}, process.platform, home) as string;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(
      join(dir, SINCE_FILE),
      JSON.stringify({ id: "m", at: 1_000, client: CLIENT, sessions: [] }),
    );
    // Nothing is signed in there, and this Cursor is older than the mark, so no keychain is asked.
    const env = { PATH: "/nowhere", HOME: home };
    const child = spawn(process.execPath, [offered(500)], { env, stdio: "pipe" });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => {
      out += chunk;
    });
    child.stderr.on("data", (chunk) => {
      err += chunk;
    });
    child.stdin.write(`${message("ping", 1)}\n${message("tools/call", 2)}\n`);
    await vi.waitFor(() => expect(out.split("\n")).toHaveLength(3), 8_000);
    expect(
      out
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
    ).toEqual([{ jsonrpc: "2.0", id: 1, result: {} }, toldAgent(signedOutText(), 2)]);
    const ended = new Promise((done) => child.on("exit", done));
    child.stdin.end();
    expect(await ended).toBe(0);
    expect(err).toBe("");

    // Started by a shell, whose pipe to it this test holds open. The shell goes once it is told to.
    const shell = spawn(
      "/bin/sh",
      ["-c", '"$0" "$1" <&3 & echo $!; read gone', process.execPath, offered(500)],
      { env, stdio: ["pipe", "pipe", "ignore", "pipe"] },
    );
    let said = "";
    shell.stdout?.on("data", (chunk) => {
      said += chunk;
    });
    const pipe = shell.stdio[3];
    if (!(pipe instanceof Writable)) throw new Error("no pipe");
    pipe.on("error", () => {});
    pipe.write(`${message("ping", 1)}\n`);
    await vi.waitFor(() => expect(said).toMatch(/^\d+\n.*"result":\{\}/), 8_000);
    const pid = Number(said.split("\n")[0]);
    const alive = () => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    expect(alive()).toBe(true);
    shell.stdin?.end("\n");
    await vi.waitFor(() => expect(alive()).toBe(false), 8_000);
    pipe.destroy();
  }, 30_000);

  it("writes to stdout alone, opens no port and names no token in its launch", () => {
    const source = ["bridge.ts", "bridge-main.ts"]
      .map((name) => readFileSync(new URL(`../src/${name}`, import.meta.url), "utf8"))
      .join("\n");
    expect(source).not.toMatch(/createServer|\.listen\(|console\.|stderr|writeFile|appendFile/);
    const launch = readFileSync(new URL("../local-tools/mcp.json", import.meta.url), "utf8");
    expect(JSON.parse(launch)).toEqual({
      mcpServers: {
        metaphor: { type: "stdio", command: "node", args: [`\${CURSOR_PLUGIN_ROOT}/start.mjs`] },
      },
    });
  });
});

describe("a token that no longer works", () => {
  const UNREACHABLE = "Metaphor couldn't be reached. Try again later.";
  const NEXT = j("mtph", "_at_", "c".repeat(48));
  let at: number;
  let renewals: (number | undefined)[];
  let running: Promise<unknown>[];
  let token: () => Response;
  /** Asks the token endpoint as the real renewer does, beside the bridge. */
  const living = () =>
    bridge({
      startRenewal: (refused) => {
        renewals.push(refused);
        const fetchToken: Fetch = async (input) =>
          String(input).endsWith("/token") ? token() : new Response("");
        const options = { dataDir, store, fetch: fetchToken, now: () => at };
        running.push(renewTools(refused === undefined ? options : { ...options, refused }));
      },
      now: () => at,
      sleep: async (ms) => {
        at += ms;
        await Promise.allSettled(running);
      },
    });
  const renewed = (access = NEXT) =>
    Response.json({
      access_token: access,
      refresh_token: j("mtph", "_rt_", "c".repeat(48)),
      token_type: "Bearer",
      expires_in: 3600,
      scope: "memory offline_access",
    });
  const bearer = (each: Sent | undefined) => new Headers(each?.init.headers).get("authorization");
  /** Refuses every token but `good`. */
  const only = (good: string) => (body: { id: unknown }) =>
    bearer(sent.at(-1)) === `Bearer ${good}`
      ? ok({ tools: [] })(body)
      : Response.json({}, { status: 401 });

  beforeEach(() => {
    at = NOW;
    renewals = [];
    running = [];
    token = () => renewed();
  });

  it.each<[string, () => Response]>([
    [
      "the network is away",
      () => {
        throw new TypeError("fetch failed");
      },
    ],
    ["the server answers 503", () => Response.json({}, { status: 503 })],
  ])("says to try again, not to sign in, while %s", async (_, given) => {
    await store.write({ ...grant(), accessExpiresAt: NOW - 1 });
    token = given;
    const one = living();
    await one.take(message("tools/call"));
    await one.take(message("initialize", 2));
    expect(wrote).toEqual([
      toldAgent(UNREACHABLE),
      { jsonrpc: "2.0", id: 2, error: { code: -32000, message: UNREACHABLE } },
    ]);
    token = () => renewed();
    await one.take(message("tools/list", 3));
    expect(wrote[2]).toEqual({ jsonrpc: "2.0", id: 3, result: { tools: [] } });
  });

  it("is renewed once when the server refuses it early, and the message sent again", async () => {
    answer = only(NEXT);
    await living().take(message("tools/list"));
    expect(sent.map(bearer)).toEqual([`Bearer ${TOKEN}`, `Bearer ${NEXT}`]);
    expect(renewals).toEqual([NOW + 3_600_000]);
    expect(wrote).toEqual([{ jsonrpc: "2.0", id: 1, result: { tools: [] } }]);
  });

  it("is renewed once for all the calls refused together", async () => {
    answer = only(NEXT);
    const one = living();
    await Promise.all([1, 2, 3, 4, 5].map((id) => one.take(message("tools/list", id))));
    expect(wrote).toHaveLength(5);
    expect(wrote.every((each) => Reflect.has(Object(each), "result"))).toBe(true);
    expect(renewals).toHaveLength(1);
  });

  it("is signed out only once the server ends the sign-in", async () => {
    answer = only(NEXT);
    token = () => Response.json({ error: "invalid_grant" }, { status: 400 });
    await living().take(message("tools/call"));
    expect(wrote).toEqual([toldAgent(signedOutText())]);
    expect(await store.read(at)).toBeUndefined();
  });

  it("isn't sent a second time when it can't be renewed", async () => {
    answer = only(NEXT);
    token = () => Response.json({}, { status: 503 });
    await living().take(message("tools/call"));
    expect(sent.map(bearer)).toEqual([`Bearer ${TOKEN}`]);
    expect(wrote).toEqual([toldAgent(UNREACHABLE)]);
  });

  it("is signed out where the person turned it off, though it is still kept", async () => {
    await store.write({ ...grant(), accessExpiresAt: NOW - 1 });
    // As an off leaves it that a locked keychain stopped part way.
    store.markEnded();
    token = () => Response.json({}, { status: 503 });
    await living().take(message("tools/call"));
    expect(await store.read(at)).toBeDefined();
    expect(wrote).toEqual([toldAgent(signedOutText())]);
  });

  it("sends the message no more once Cursor cancels it while the token is renewed", async () => {
    answer = only(NEXT);
    const one = living();
    token = () => {
      const params = { requestId: 7 };
      void one.take(JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params }));
      return renewed();
    };
    await one.take(message("tools/call", 7));
    expect(renewals).toHaveLength(1);
    expect(sent.map(bearer)).toEqual([`Bearer ${TOKEN}`]);
    expect(wrote).toEqual([]);
  });

  it("isn't renewed over and over for a server that refuses every one", async () => {
    answer = only("none");
    let made = 0;
    token = () => {
      made += 1;
      return renewed(`${NEXT}-${made}`);
    };
    const one = living();
    for (const id of [1, 2, 3, 4]) await one.take(message("tools/call", id));
    expect(renewals).toHaveLength(1);
    expect(wrote[3]).toEqual(toldAgent("Metaphor is not available. Try again later.", 4));
    at += 60_000;
    await one.take(message("tools/call", 5));
    expect(renewals).toHaveLength(2);
  });
});
