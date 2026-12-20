// Cursor keeps the brief `recall allow` fetched (recall-command.ts), though it never shows one.
// A prompt whose recall /mcp answers user-erased must clear it, as Claude Code's does. Every
// request must go to localhost (localOnly); each test checks who was asked.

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
import { afterEach, beforeEach, expect, it } from "vitest";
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
let answered: (path: string) => Response;

const localOnly = (async (input: string | URL | Request) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  hosts.push(url.hostname);
  if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
    throw new Error(`A test asked ${url.hostname}: only localhost may be reached`);
  }
  return answered(url.pathname);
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
