// Every order of three answers from /capture, to a run that renewed its token first and to one
// that didn't: no one is signed out, and no turn is lost unless an answer refuses the turn itself.
// Then every order of three from the token endpoint: only one that says the grant is gone signs out.

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { turnKey } from "../src/keys.ts";
import { signIn } from "../src/oauth.ts";
import { promptIdOf, sessionIdOf } from "../src/payload.ts";
import { readControls } from "../src/policy.ts";
import type { CaptureBody } from "../src/send.ts";
import { runSender } from "../src/sender.ts";
import { spool, spooled } from "../src/spool.ts";
import { type Grant, GrantStore } from "../src/token-store.ts";
import { browser, type FakeServer, fakeServer } from "./fake-server.ts";
import { SESSION } from "./fixtures.ts";

const refusal = (status: number, code: string) =>
  Response.json({ error: { code, message: "No" } }, { status });

/** What a server, or what stands before it, may answer. `none` is no answer at all. */
const ANSWERS = {
  "400": () => refusal(400, "invalid-request"),
  "401": () => refusal(401, "unauthenticated"),
  "403": () => refusal(403, "forbidden"),
  "429": () => refusal(429, "rate-limited"),
  "503": () => refusal(503, "unavailable"),
  none: () => {
    throw new TypeError("fetch failed");
  },
} as const;
type Answer = keyof typeof ANSWERS;
const NAMES = Object.keys(ANSWERS).filter((name): name is Answer => name in ANSWERS);
const ORDERS = NAMES.flatMap((a) => NAMES.flatMap((b) => NAMES.map((c) => [a, b, c] as const)));

let root: string;
let server: FakeServer;
let signedIn: Grant;

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "answer-orders-")));
  mkdirSync(join(root, "code"));
  server = await fakeServer();
  signedIn = await signIn({ origin: server.origin, open: browser() });
});

afterEach(async () => {
  await server.close();
  rmSync(root, { recursive: true, force: true });
});

/** Runs the sender on three turns until `order` is used up and the rest is sent. */
async function play(
  order: readonly Answer[],
  renewFirst: boolean,
  tokenAnswers: readonly (() => Response)[] = [],
) {
  const fromToken = [...tokenAnswers];
  const dataDir = join(root, "data");
  rmSync(dataDir, { recursive: true, force: true });
  mkdirSync(dataDir, { mode: 0o700 });
  writeFileSync(join(dataDir, "capture.json"), JSON.stringify({ on: true }));
  let clock = Date.now();
  const store = new GrantStore(dataDir, { system: undefined });
  // Tokens here are only names: this fetch stands in for the server's token endpoint too.
  await store.write({ ...signedIn, accessExpiresAt: clock + (renewFirst ? 1_000 : 3_600_000) });
  const session = sessionIdOf(SESSION);
  if (session === undefined) throw new Error("bad fixture");
  for (const id of ["one", "two", "three"]) {
    const turn = promptIdOf(id);
    if (turn === undefined) throw new Error("bad fixture");
    const key = turnKey(session, turn, "user");
    spool(dataDir, {
      key,
      role: "user",
      text: id,
      at: clock,
      session,
      turn,
      cwd: join(root, "code"),
      context: true,
    });
  }
  const left = [...order];
  const kept = new Set<string>();
  let issued = 0;
  // Whether an answer refused the turns themselves.
  let refusedBare = false;
  const fetchFn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    if (String(input).endsWith("/token")) {
      const refused = fromToken.shift();
      if (refused !== undefined) return refused();
      issued += 1;
      return Response.json({
        access_token: `access-${issued}`,
        refresh_token: `refresh-${issued}`,
        token_type: "Bearer",
        expires_in: 3600,
        scope: "capture offline_access",
      });
    }
    const body: CaptureBody = JSON.parse(String(init?.body));
    const name = left.shift();
    if (name === "400" && body.turns.every((turn) => turn.conversation === undefined)) {
      refusedBare = true;
    }
    if (name !== undefined) return ANSWERS[name]();
    for (const { key } of body.turns) kept.add(key);
    return Response.json({ turns: body.turns.map(({ key }) => ({ key, status: "accepted" })) });
  };
  const outcomes: string[] = [];
  for (let runs = 0; runs < 8; runs += 1) {
    const outcome = await runSender({
      origin: server.origin,
      dataDir,
      store,
      home: root,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
      random: () => 0,
      fetch: fetchFn,
    });
    outcomes.push(outcome);
    if (!readControls(dataDir).on || spooled(dataDir).length === 0) break;
    clock += 60 * 60 * 1000 - 120_000;
  }
  const on = readControls(dataDir).on && (await store.read(clock)) !== undefined;
  return { on, kept: kept.size, outcomes, refusedBare };
}

it("a 401 after the resend without the fields renews the token once more, in the same run", async () => {
  const { on, kept, outcomes } = await play(["401", "400", "401"], false);
  expect({ on, kept, outcomes }).toEqual({ on: true, kept: 3, outcomes: ["sent"] });
});

describe.each([
  ["with a token renewed first", true],
  ["with a token that still holds", false],
])("a run %s", (_, renewFirst) => {
  it("keeps the person signed in, and every turn, whatever order the answers come in", async () => {
    const wrong: string[] = [];
    for (const order of ORDERS) {
      const { on, kept, refusedBare } = await play(order, renewFirst);
      // A 400 to turns that carry no new field drops them. Nothing else may.
      if (!on) wrong.push(`${order.join(", ")}: signed out`);
      if (on && kept !== 3 && !refusedBare) wrong.push(`${order.join(", ")}: ${kept} of 3 kept`);
    }
    expect(wrong).toEqual([]);
  }, 60_000);
});

/** What the token endpoint, or what stands before it, may answer a refresh. */
const oauthError = (status: number, error: string) => () => Response.json({ error }, { status });
const PASSING = {
  "403 page": () => new Response("<h1>Forbidden</h1>", { status: 403 }),
  "408": () => new Response(null, { status: 408 }),
  "404": () => new Response("Not found", { status: 404 }),
  "429": oauthError(429, "invalid_grant"),
  "503": oauthError(503, "temporarily_unavailable"),
  "400 page": () => new Response("<h1>Bad request</h1>", { status: 400 }),
  "400 other": oauthError(400, "invalid_request"),
  "403 json": oauthError(403, "invalid_grant"),
  none: () => {
    throw new TypeError("fetch failed");
  },
} as const;

describe("a refresh", () => {
  it.each(Object.entries(PASSING))(
    "answered %s signs no one out, and every turn is sent once it works",
    async (_, answer) => {
      for (const renewFirst of [true, false]) {
        const { on, kept } = await play(["401"], renewFirst, [answer, answer, answer]);
        expect({ on, kept }).toEqual({ on: true, kept: 3 });
      }
    },
  );

  it.each([
    [400, "invalid_grant"],
    [401, "invalid_client"],
    [400, "invalid_client"],
    [400, "unauthorized_client"],
  ])("answered %i %s signs out: the server says the grant is gone", async (status, error) => {
    for (const renewFirst of [true, false]) {
      const { on, kept, outcomes } = await play(["401"], renewFirst, [oauthError(status, error)]);
      expect({ on, kept, outcomes }).toEqual({ on: false, kept: 0, outcomes: ["signed-out"] });
    }
  });
});
