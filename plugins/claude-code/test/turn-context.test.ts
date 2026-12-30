// The conversation and pasted parts a sent turn carries, and what the sender does when a server
// from before those fields answers 400 (src/send.ts, src/sender.ts).

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { conversationId, type Role, turnKey } from "../src/keys.ts";
import { signIn } from "../src/oauth.ts";
import { promptIdOf, sessionIdOf } from "../src/payload.ts";
import { SIGNED_IN_FILE } from "../src/policy.ts";
import { bodyOf, type CaptureBody, MAX_BATCH_BYTES } from "../src/send.ts";
import { runSender } from "../src/sender.ts";
import { pendingCounts, spool, spooled } from "../src/spool.ts";
import { GRANT_FILE, GrantStore } from "../src/token-store.ts";
import { browser, type FakeServer, fakeServer } from "./fake-server.ts";
import { SESSION } from "./fixtures.ts";

function ids(n: number) {
  const session = sessionIdOf(SESSION);
  const turn = promptIdOf(`0a1b2c3d-4e5f-4a6b-8c7d-${String(n).padStart(12, "0")}`);
  if (session === undefined || turn === undefined) throw new Error("bad fixture");
  return { session, turn };
}

let root: string;
let dataDir: string;
let server: FakeServer;
let store: GrantStore;
/** Every body sent to /capture, in order. */
let bodies: CaptureBody[];

const controls = (on: boolean) =>
  writeFileSync(join(dataDir, "capture.json"), JSON.stringify({ on }));

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "turn-context-")));
  dataDir = join(root, "data");
  mkdirSync(dataDir, { mode: 0o700 });
  // Not the home folder itself, which is never captured. A turn whose folder is gone is held.
  mkdirSync(join(root, "code"));
  server = await fakeServer();
  bodies = [];
  // The file store: tests never touch the machine's keychain.
  store = new GrantStore(dataDir, { system: undefined });
  await store.write(await signIn({ origin: server.origin, open: browser() }));
  controls(true);
});

afterEach(async () => {
  await server.close();
  rmSync(root, { recursive: true, force: true });
});

/** Keeps turn `n`, as after the person was told of the fields unless `told` is false. */
function keep(
  n: number,
  role: Role = "user",
  pasted?: { from: number; to: number }[],
  told = true,
): void {
  const { session, turn } = ids(n);
  spool(dataDir, {
    key: turnKey(session, turn, role),
    role,
    text: `turn ${n} text`,
    ...(told ? { context: true } : {}),
    ...(pasted === undefined ? {} : { pasted }),
    at: Date.now() - 1000 + n,
    session,
    turn,
    cwd: join(root, "code"),
  });
}

const refusal =
  (code: string, status = 400) =>
  () =>
    Response.json({ error: { code, message: "No" } }, { status });

/** Runs the sender with `answers` before the fake server's own, recording each body. */
function run(...answers: (() => Response)[]) {
  server.captureScript.push(...answers);
  return runSender({
    origin: server.origin,
    dataDir,
    store,
    home: root,
    sleep: async () => {},
    fetch: async (input, init) => {
      if (String(input).endsWith("/capture")) bodies.push(JSON.parse(String(init?.body)));
      return fetch(input, init);
    },
  });
}

const fields = (body: CaptureBody | undefined) =>
  body?.turns.map((turn) => Object.keys(turn).sort().join()) ?? [];

const clientId = async () => {
  const grant = await store.read(Date.now());
  if (grant === undefined) throw new Error("not signed in");
  return grant.clientId;
};

describe("a sent turn", () => {
  it("says its conversation by an ID made from the session's, and its pasted parts", async () => {
    keep(1, "user", [{ from: 0, to: 4 }]);
    keep(2, "assistant");
    keep(3, "user", []);
    keep(4);
    expect(await run()).toBe("sent");
    const conversation = conversationId(await clientId(), ids(1).session);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]?.turns.map(({ key: _, ...turn }) => turn)).toEqual([
      { role: "user", text: "turn 1 text", conversation, pasted: [{ from: 0, to: 4 }] },
      { role: "assistant", text: "turn 2 text", conversation },
      { role: "user", text: "turn 3 text", conversation, pasted: [] },
      { role: "user", text: "turn 4 text", conversation },
    ]);
    expect(JSON.stringify(bodies)).not.toContain(SESSION);
    expect(JSON.stringify(bodies)).not.toContain(root);
  });

  it("has another conversation ID under another sign-in, and the same one once renewed", async () => {
    keep(1);
    await run();
    const first = await clientId();
    keep(2);
    await run(refusal("unauthenticated", 401));
    expect(await clientId()).toBe(first);
    await store.write(await signIn({ origin: server.origin, open: browser() }));
    expect(await clientId()).not.toBe(first);
    keep(3);
    await run();
    const [one, two, again, three] = bodies.map((body) => body.turns[0]?.conversation);
    expect(one).toBeDefined();
    expect([two, again]).toEqual([one, one]);
    expect(three).toBeDefined();
    expect(three).not.toBe(one);
    expect(JSON.stringify(bodies)).not.toContain(first);
  });

  it("has the new account's ID once the sign-in is replaced while the sender runs", async () => {
    for (let n = 1; n <= 25; n += 1) keep(n);
    const first = await clientId();
    const other = await signIn({ origin: server.origin, open: browser() });
    // The second batch is refused, as the first sign-in is gone, and goes again under the new one.
    server.captureScript.push(
      () => {
        writeFileSync(join(dataDir, GRANT_FILE), JSON.stringify(other), { mode: 0o600 });
        writeFileSync(join(dataDir, SIGNED_IN_FILE), other.clientId);
        return undefined;
      },
      refusal("unauthenticated", 401),
    );
    expect(await run()).toBe("sent");
    expect(other.clientId).not.toBe(first);
    const session = ids(1).session;
    const said = bodies.map((body) => new Set(body.turns.map((turn) => turn.conversation)));
    expect(said).toEqual([
      new Set([conversationId(first, session)]),
      new Set([conversationId(first, session)]),
      new Set([conversationId(other.clientId, session)]),
    ]);
    expect(spooled(dataDir)).toEqual([]);
  });

  it("says neither field when it was kept before the person was told", async () => {
    keep(1, "user", [{ from: 0, to: 4 }], false);
    keep(2);
    await run();
    expect(fields(bodies[0])).toEqual(["key,role,text", "conversation,key,role,text"]);
  });

  it("is sized with the fields, so no request is over the server's limit", async () => {
    // Fifty places near the end of a long text are about 1,200 bytes a turn: twenty turns that fit
    // without them don't fit with them.
    const { session } = ids(1);
    const text = "x".repeat(12_900);
    const pasted = Array.from({ length: 50 }, (_, at) => ({
      from: 12_000 + at * 10,
      to: 12_005 + at * 10,
    }));
    for (let n = 1; n <= 20; n += 1) {
      const { turn } = ids(n);
      spool(dataDir, {
        key: turnKey(session, turn, "user"),
        role: "user",
        text,
        context: true,
        pasted,
        at: Date.now() - 1000 + n,
        session,
        turn,
        cwd: join(root, "code"),
      });
    }
    const sized = (body: unknown) => new TextEncoder().encode(JSON.stringify(body)).byteLength;
    expect(sized(bodyOf(spooled(dataDir), {}))).toBeLessThan(MAX_BATCH_BYTES - 1024);
    expect(await run()).toBe("sent");
    expect(bodies.length).toBeGreaterThan(1);
    for (const body of bodies) expect(sized(body)).toBeLessThanOrEqual(MAX_BATCH_BYTES);
    expect(server.kept.size).toBe(20);
  });

  it("isn't sent while capture is off", async () => {
    keep(1, "user", []);
    controls(false);
    expect(await run()).toBe("off");
    expect(bodies).toEqual([]);
  });
});

describe("a server from before the fields", () => {
  it("gets the batch once more without them, and the rest of the run too", async () => {
    for (let n = 1; n <= 21; n += 1) keep(n, "user", []);
    expect(await run(refusal("invalid-request"))).toBe("sent");
    expect(bodies).toHaveLength(3);
    expect(fields(bodies[0])[0]).toBe("conversation,key,pasted,role,text");
    expect(new Set([...fields(bodies[1]), ...fields(bodies[2])])).toEqual(
      new Set(["key,role,text"]),
    );
    expect(bodies[1]?.turns.map((turn) => turn.key)).toEqual(
      bodies[0]?.turns.map((turn) => turn.key),
    );
    expect(server.kept.size).toBe(21);
    expect(spooled(dataDir)).toEqual([]);
    expect(pendingCounts(dataDir).spool_dropped).toBeUndefined();
  });

  it("is told the fields again by the next run", async () => {
    keep(1);
    await run(refusal("invalid-request"));
    keep(2);
    await run();
    expect(fields(bodies[2])).toEqual(["conversation,key,role,text"]);
  });

  it("that always answers 400 gets no turn a third time, in this run or the next", async () => {
    for (let n = 1; n <= 21; n += 1) keep(n, "user", []);
    const always = Array.from({ length: 10 }, () => refusal("invalid-request"));
    expect(await run(...always)).toBe("sent");
    // The first batch with the fields and without, then the second without.
    expect(bodies.map((body) => body.turns.length)).toEqual([20, 20, 1]);
    expect(spooled(dataDir)).toEqual([]);
    expect(pendingCounts(dataDir).spool_dropped).toBe(21);

    expect(await run()).toBe("sent");
    expect(bodies).toHaveLength(3);
    expect(server.kept.size).toBe(0);
  });

  it("gets nothing more once capture is turned off between the two", async () => {
    keep(1);
    const outcome = await run(() => {
      controls(false);
      return refusal("invalid-request")();
    });
    expect(outcome).toBe("off");
    expect(bodies).toHaveLength(1);
  });
});

describe("any other refusal", () => {
  it.each([
    ["a 400 with another code", refusal("too-many-turns")],
    ["a 400 with no code", () => new Response("Bad request", { status: 400 })],
    ["another status with the same code", refusal("invalid-request", 422)],
  ])("keeps the batch and stops, as it says nothing of the turns: %s", async (_, answer) => {
    keep(1);
    expect(await run(answer)).toBe("stopped");
    expect(bodies).toHaveLength(1);
    expect(spooled(dataDir)).toHaveLength(1);
    expect(pendingCounts(dataDir).spool_dropped).toBeUndefined();
  });

  it("drops the batch at once where it is too large", async () => {
    keep(1);
    expect(await run(refusal("too-large", 413))).toBe("sent");
    expect(bodies).toHaveLength(1);
    expect(spooled(dataDir)).toEqual([]);
    expect(pendingCounts(dataDir).spool_dropped).toBe(1);
  });

  it("drops a batch that never carried the fields, as an older release spooled it", async () => {
    const { session, turn } = ids(1);
    const key = turnKey(session, turn, "user");
    spool(dataDir, { key, role: "user", text: "old turn", at: Date.now() });
    expect(await run(refusal("invalid-request"))).toBe("sent");
    expect(bodies).toHaveLength(1);
    expect(fields(bodies[0])).toEqual(["key,role,text"]);
    expect(pendingCounts(dataDir).spool_dropped).toBe(1);
  });
});
