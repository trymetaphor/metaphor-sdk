// Cursor keeps the brief `recall allow` fetched (recall-command.ts), though it never shows one.
// A prompt whose recall /mcp answers user-erased must clear it, as Claude Code's does, and so must
// forget-session. A prompt in flight while another session forgets, sees an erase or signs in as
// someone else adds nothing. Every request must go to localhost (localOnly); each test checks who was asked.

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
  useHost,
} from "@metaphorlabs/claude-code-plugin/core";
import { resultOf, toolAnswerOf } from "@metaphorlabs/mcp";
import { RECALL_CACHE_DIR, setRecall } from "@metaphorlabs/plugin-core/recall";
import { runRecallCommand } from "@metaphorlabs/plugin-core/recall-command";
import { erased, forgotten } from "@metaphorlabs/plugin-core/recall-late";
import { afterEach, beforeEach, expect, it } from "vitest";
import { commandOutput } from "../src/controls.ts";
import { cursorDataDir } from "../src/data-dir.ts";
import { ATTENDED_ENV, CURSOR } from "../src/host.ts";
import { run } from "../src/run.ts";
import { beforeSubmitPrompt, j } from "./fixtures.ts";

const ORIGIN = "http://127.0.0.1:9";
const NOW = Date.now();
const LINE = "- Erased person's plan: acquire Initech";
let root: string;
let dataDir: string;
let env: Record<string, string>;
let hosts: string[];
let answered: (path: string) => Promise<Response> | Response;

const localOnly = (async (input: string | URL | Request) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  hosts.push(url.hostname);
  if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
    throw new Error(`A test asked ${url.hostname}: only localhost may be reached`);
  }
  return await answered(url.pathname);
}) as typeof fetch;

const grant = (): Grant => ({
  origin: ORIGIN,
  clientId: "client-1",
  tokenEndpoint: `${ORIGIN}/auth/oauth2/token`,
  revocationEndpoint: `${ORIGIN}/auth/oauth2/revoke`,
  refreshToken: j("mtph", "_rt_", "recall"),
  accessToken: j("mtph", "_at_", "recall"),
  accessExpiresAt: NOW + 3_600_000,
  grantedAt: NOW - 1000,
});

beforeEach(() => {
  hosts = [];
  root = realpathSync(mkdtempSync(join(tmpdir(), "cursor-erase-")));
  env = { XDG_DATA_HOME: join(root, "data"), [ATTENDED_ENV]: "1" };
  dataDir = cursorDataDir(env, "linux", root) as string;
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, "capture.json"), JSON.stringify({ on: true }));
  writeFileSync(join(dataDir, SIGNED_IN_FILE), "");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  useHost(CLAUDE_CODE);
  expect(hosts.length).toBeGreaterThan(0);
  expect(hosts.every((h) => h === "127.0.0.1")).toBe(true);
});

it("a prompt answered user-erased by /mcp clears the brief recall allow kept", async () => {
  useHost(CURSOR);
  const store = new GrantStore(dataDir, { system: undefined, slot: "recall" });
  await store.write(grant());
  answered = (path) =>
    path === "/recall/brief"
      ? Response.json({ lines: [LINE] })
      : Response.json({ error: "unexpected" }, { status: 500 });
  await runRecallCommand(["allow"], {
    dataDir,
    store,
    fetch: localOnly,
    origin: ORIGIN,
    startRefresh: () => {},
  });
  setRecall(dataDir, true);
  const briefDir = join(dataDir, RECALL_CACHE_DIR, "brief");
  const name = readdirSync(briefDir).find((n) => n.endsWith(".json")) ?? "none";
  const briefFile = join(briefDir, name);
  expect(readFileSync(briefFile, "utf8")).toContain("Initech");

  // /mcp's answer, built as apps/mcp-core builds it.
  const erased = toolAnswerOf(
    resultOf("recall", 409, {
      error: {
        code: "user-erased",
        message: "The user was erased after this request was let in. Nothing was done",
      },
    }),
  );
  answered = () => Response.json({ jsonrpc: "2.0", id: 1, result: erased });
  const out = await run(
    JSON.stringify(beforeSubmitPrompt({ prompt: "What is the plan for Initech and who owns it?" })),
    env,
    {
      home: root,
      now: NOW,
      platform: "linux",
      origin: ORIGIN,
      fetch: localOnly,
      recallStore: store,
    },
  );
  expect(out).not.toContain("Initech");
  expect(existsSync(briefFile)).toBe(false);
});

const FRESH = "- Dana prefers the Friday release";
/** The sign-in the cache has noted. */
const notedNow = () => readFileSync(join(dataDir, RECALL_CACHE_DIR, "grant-id"), "utf8");
const store = () => new GrantStore(dataDir, { system: undefined, slot: "recall" });
/** `recall allow` under the sign-in the store holds: notes it and keeps its brief. */
const allow = () =>
  runRecallCommand(["allow"], {
    dataDir,
    store: store(),
    fetch: localOnly,
    origin: ORIGIN,
    startRefresh: () => {},
  });
/** Signs recall in, then runs a prompt whose recall is answered FRESH once `meanwhile` is done. */
async function promptDuring(
  meanwhile: () => Promise<unknown> | unknown,
  before: () => void = () => {},
): Promise<string> {
  useHost(CURSOR);
  await store().write(grant());
  let asked = false;
  answered = async (path) => {
    if (path === "/recall/brief") return Response.json({ lines: [LINE] });
    asked = true;
    await meanwhile();
    const result = { content: [{ type: "text", text: FRESH }] };
    return Response.json({ jsonrpc: "2.0", id: 1, result });
  };
  await allow();
  before();
  const out = await run(
    JSON.stringify(beforeSubmitPrompt({ prompt: "Which day does Dana like to release on?" })),
    env,
    {
      home: root,
      now: NOW,
      platform: "linux",
      origin: ORIGIN,
      fetch: localOnly,
      recallStore: store(),
    },
  );
  expect(asked).toBe(true);
  return out;
}

it("a prompt adds what it recalled when nothing changed on its way", async () => {
  expect(await promptDuring(() => {})).toContain(FRESH.slice(2));
});

for (const [what, meanwhile] of [
  ["another session's forget", () => forgotten(dataDir)],
  ["another session's erased answer", () => erased(dataDir, notedNow())],
  [
    "a recall allow as someone else",
    async () => {
      await store().write({ ...grant(), clientId: "client-2", grantedAt: NOW });
      await allow();
    },
  ],
] as const) {
  it(`a prompt in flight during ${what} adds nothing`, async () => {
    expect(await promptDuring(meanwhile)).not.toContain(FRESH.slice(2));
  });
}

it("a prompt begun once recall allow noted another sign-in, before storing it, adds nothing", async () => {
  const noteOther = () =>
    writeFileSync(join(dataDir, RECALL_CACHE_DIR, "grant-id"), "b".repeat(32), { mode: 0o600 });
  const storeOther = () => store().write({ ...grant(), clientId: "client-2", grantedAt: NOW });
  expect(await promptDuring(storeOther, noteOther)).not.toContain(FRESH.slice(2));
  expect(notedNow()).toBe("b".repeat(32));
});

it("forget-session clears the brief recall allow kept", async () => {
  useHost(CURSOR);
  await store().write(grant());
  answered = () => Response.json({ lines: [LINE] });
  await allow();
  const briefs = () => {
    const dir = join(dataDir, RECALL_CACHE_DIR, "brief");
    return existsSync(dir) ? readdirSync(dir) : [];
  };
  expect(briefs()).toHaveLength(1);
  await commandOutput(["forget-session", "5f0c1b2a-4d5e-4f60-8a7b-9c8d7e6f5a4b"], env, {
    home: root,
    platform: "linux",
    storeOf: (dir, slot) =>
      slot === "recall"
        ? new GrantStore(dir, { system: undefined, slot: "recall" })
        : new GrantStore(dir, { system: undefined }),
  });
  expect(briefs()).toEqual([]);
});
