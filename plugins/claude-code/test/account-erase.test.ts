// What an erase on the server does to this machine's sign-in and what it cached.
//
// - A person who erases their account loses every token of the plugin's sign-in in the same
//   transaction (erasePerson in packages/auth/src/erase.ts). The next brief fetch gets 401, the
//   renewal is refused, and the plugin signs recall out and clears what it kept.
// - A member the owner removes keeps their sign-in, and the brief answers 404 `no-business`
//   (answerMcpBrief in apps/api/src/playground-routes.ts), which replaces the kept brief.
//
// The server here is on 127.0.0.1; a request to any other host throws.

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { runBackground } from "../src/background.ts";
import { CLAUDE_CODE, GrantStore, type SessionId, useHost } from "../src/core.ts";
import { setRecall } from "../src/recall.ts";
import { currentGrantId, grantIdOf, readBrief, takeCarry } from "../src/recall-cache.ts";
import { ATTENDED } from "./fixtures.ts";
import { exampleGrant, keptBrief, keptCarry, SESSION } from "./recall-fixtures.ts";

const ORIGIN = "http://127.0.0.1:9";
const LINE = "- Erased person's plan: acquire Initech";
const S = SESSION as SessionId;
let root: string;
let dataDir: string;
let folder: string;
let store: GrantStore;
let gid: string;
let asked: string[];

/** A server that answers each path with `answers`, on localhost alone. */
const server = (answers: Record<string, () => Response>) =>
  (async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== "127.0.0.1") {
      throw new Error(`A test asked ${url.hostname}: only localhost may be reached`);
    }
    asked.push(url.pathname);
    const answer = answers[url.pathname];
    if (answer === undefined) throw new Error(`Unexpected request to ${url.pathname}`);
    return answer();
  }) as typeof fetch;

/** The background hook beside a session start, once the kept brief is due a fetch. */
const startsWith = (fetchFn: typeof fetch) =>
  runBackground(
    JSON.stringify({
      session_id: SESSION,
      cwd: folder,
      hook_event_name: "SessionStart",
      source: "startup",
    }),
    { ...ATTENDED, CLAUDE_PLUGIN_DATA: dataDir },
    { home: root, fetch: fetchFn, store, origin: ORIGIN },
  );

beforeEach(async () => {
  useHost(CLAUDE_CODE);
  asked = [];
  root = realpathSync(mkdtempSync(join(tmpdir(), "plugin-account-erase-")));
  dataDir = join(root, "data");
  folder = join(root, "code", "a");
  mkdirSync(folder, { recursive: true });
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  setRecall(dataDir, true);
  writeFileSync(join(dataDir, "recall-signed-in"), "", { mode: 0o600 });
  store = new GrantStore(dataDir, { system: undefined, slot: "recall" });
  const now = Date.now();
  const grant = exampleGrant({
    origin: ORIGIN,
    tokenEndpoint: `${ORIGIN}/auth/oauth2/token`,
    accessExpiresAt: now + 3_600_000,
    grantedAt: now - 3_600_000,
  });
  await store.write(grant);
  gid = grantIdOf(grant);
  expect(keptBrief(dataDir, gid, [LINE], now - 10 * 60_000)).toBe(true);
  expect(keptCarry(dataDir, S, gid, [LINE], now)).toBe(true);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

it("an erased account's next brief fetch signs recall out and clears every kept line", async () => {
  const result = await startsWith(
    server({
      "/recall/brief": () =>
        Response.json({ error: { code: "unauthenticated", message: "Sign in" } }, { status: 401 }),
      "/auth/oauth2/token": () => Response.json({ error: "invalid_grant" }, { status: 400 }),
    }),
  );
  expect(asked).toEqual(["/recall/brief", "/auth/oauth2/token"]);
  expect(result).toEqual({ brief: "failed", refreshed: "signed-out" });
  expect(await store.read(Date.now())).toBeUndefined();
  expect(currentGrantId(dataDir)).toBeUndefined();
  expect(readBrief(dataDir, Date.now())).toBeUndefined();
  expect(takeCarry(dataDir, S, Date.now())).toEqual([]);
});

it("a removed member's next brief fetch replaces the kept brief with none", async () => {
  const result = await startsWith(
    server({
      "/recall/brief": () =>
        Response.json(
          { error: { code: "no-business", message: "Make a business first" } },
          { status: 404 },
        ),
    }),
  );
  expect(result).toEqual({ brief: "none" });
  expect(readBrief(dataDir, Date.now())?.lines).toEqual([]);
});
