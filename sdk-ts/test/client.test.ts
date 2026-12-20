// The client against a local fake of the API: what it sends, how it reads each answer, when it
// sends a call again, and that the API key never leaves the Authorization header.

import { inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, expectTypeOf, it } from "vitest";
import { makeClient, type Waits } from "../src/client.ts";
import {
  createClient,
  type Memory,
  MetaphorApiError,
  MetaphorConnectionError,
  MetaphorResponseError,
} from "../src/index.ts";
import { type FakeServer, refusal, startFakeServer } from "./fake-server.ts";

const KEY = "mk_test_0123456789abcdefTESTONLY";
const MEMORY_ID = "4f1c9a7e2b8d06c3a5e9f17b20d4c8e6";
const FORGET_ID = "b7e04c2a9d3f18e6c5a0f29d4b81e7c3";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const MEMORY = {
  id: MEMORY_ID,
  content: "Prefers small pull requests",
  source: { name: "api", id: "ticket-1042", url: null },
  author: { user_id: "customer-4821", agent: null },
  audience: ["user:customer-4821"],
  audience_omitted: 0,
  occurred_at: "2027-01-31T09:30:00Z",
  received_at: "2027-01-31T09:30:00Z",
  status: "stored",
  last_recalled_at: null,
};

const FORGET = {
  id: FORGET_ID,
  state: "open",
  undo_until: "2027-03-02T09:30:00Z",
  erased_at: null,
};

const REDIRECTED =
  "The Metaphor API's address answered with a redirect, which the client does not follow. Check baseUrl.";

const STARTING = refusal(
  "unavailable",
  "This space is starting. Nothing was done: try again in 30 seconds",
);

let server: FakeServer;
/** Every wait the client asked for, in milliseconds. None really passes. */
let waited: number[];

const waits: Waits = {
  sleep: async (ms, signal) => {
    signal?.throwIfAborted();
    waited.push(ms);
  },
  random: () => 0.5,
};

const client = (options: Partial<Parameters<typeof createClient>[0]> = {}) =>
  makeClient({ apiKey: KEY, baseUrl: server.url, user: "customer-4821", ...options }, waits);

beforeEach(async () => {
  server = await startFakeServer();
  waited = [];
});

afterEach(async () => {
  await server.close();
});

/** The error a call rejects with, so a test can read its fields. */
async function refusedWith(call: Promise<unknown>): Promise<unknown> {
  try {
    await call;
  } catch (error) {
    return error;
  }
  throw new Error("The call did not reject");
}

describe("remember", () => {
  it("writes text to the personal space as the acting user, with a new source ID", async () => {
    server.answer({ status: 202, body: { id: MEMORY_ID, status: "accepted" } });
    const written = await client().remember("Prefers small pull requests");
    expect(written).toEqual({ id: MEMORY_ID, status: "accepted" });

    const [sent] = server.seen;
    expect(sent?.method).toBe("POST");
    expect(sent?.path).toBe("/v1/spaces/personal/memories");
    expect(sent?.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(sent?.headers["metaphor-user"]).toBe("customer-4821");
    expect(sent?.headers["content-type"]).toBe("application/json");
    expect(sent?.body).toEqual({
      content: "Prefers small pull requests",
      source: { name: "api", id: expect.stringMatching(UUID) },
    });
  });

  it("sends the caller's source, audience and space as given", async () => {
    server.answer({ status: 202, body: { id: MEMORY_ID, status: "accepted" } });
    await client().remember(
      {
        content: "Quarterly close is on the 5th",
        source: { name: "slack", id: "C01-1712" },
        audience: ["group:api:finance"],
      },
      { space: "support", user: "metaphor:u1" },
    );
    const [sent] = server.seen;
    expect(sent?.path).toBe("/v1/spaces/support/memories");
    expect(sent?.headers["metaphor-user"]).toBe("metaphor:u1");
    expect(sent?.body).toEqual({
      content: "Quarterly close is on the 5th",
      source: { name: "slack", id: "C01-1712" },
      audience: ["group:api:finance"],
    });
  });

  it("sends a write again with the same source ID, so the retry keeps one memory", async () => {
    server.answer(
      {
        status: 429,
        body: refusal("inbox-full", "The inbox is full"),
        headers: { "retry-after": "2" },
      },
      { status: 202, body: { id: MEMORY_ID, status: "accepted" } },
    );
    await client().remember("Moved to Lisbon");
    expect(waited).toEqual([2000]);
    const [first, second] = server.seen.map((seen) => seen.body);
    expect(second).toEqual(first);
  });

  it("waits out a Free business's write rate and sends the same write again", async () => {
    const pastRate = (seconds: string) => ({
      status: 429,
      body: refusal("rate-limited", "Faster than the per-minute rate", {
        limit: "writes-per-minute",
      }),
      headers: { "retry-after": seconds },
    });
    server.answer(pastRate("40"), pastRate("12"), {
      status: 202,
      body: { id: MEMORY_ID, status: "accepted" },
    });
    const written = await client().remember({
      content: "Moved to Lisbon",
      source: { name: "notes", id: "lisbon" },
    });
    expect(written.id).toBe(MEMORY_ID);
    expect(waited).toEqual([40_000, 12_000]);
    const [first, ...again] = server.seen.map((seen) => seen.body);
    for (const body of again) expect(body).toEqual(first);
  });

  it("leaves the acting user out when none is set, for a key held to one user", async () => {
    server.answer({ status: 202, body: { id: MEMORY_ID, status: "accepted" } });
    await makeClient({ apiKey: KEY, baseUrl: server.url }, waits).remember("Likes tea");
    expect(server.seen[0]?.headers["metaphor-user"]).toBeUndefined();
  });
});

describe("recall", () => {
  it("asks a question and reads the lines", async () => {
    const items = [
      {
        text: "Prefers small pull requests",
        heading: "Code review",
        occurred_at: null,
        memory_ids: [MEMORY_ID],
        relevance: 0.82,
      },
    ];
    server.answer({ body: { items } });
    expect(await client().recall("How do they like reviews?")).toEqual({ items });
    expect(server.seen[0]?.path).toBe("/v1/spaces/personal/recall");
    expect(server.seen[0]?.body).toEqual({ question: "How do they like reviews?" });
  });

  it("passes the budget and limits through", async () => {
    server.answer({ body: { items: [] } });
    await client().recall({ question: "Where do they live?", budget: 500, limit: 3 });
    expect(server.seen[0]?.body).toEqual({
      question: "Where do they live?",
      budget: 500,
      limit: 3,
    });
  });
});

describe("next", () => {
  const ITEM = {
    text: "I need to call the bank at 3pm.",
    kind: "timed",
    status: "due",
    due_at: "2027-01-31T15:00:00+01:00",
    due_until: null,
    has_time: true,
    told_at: "2027-01-31T09:30:00+01:00",
    memory_ids: [MEMORY_ID],
  };
  const NEXT = { as_of: "2027-01-31T14:30:00+01:00", time_zone: "Europe/Berlin", items: [ITEM] };

  it("reads what's next, with nothing in its query by default", async () => {
    server.answer({ body: NEXT });
    expect(await client().next()).toEqual(NEXT);
    expect(server.seen[0]?.method).toBe("GET");
    expect(server.seen[0]?.path).toBe("/v1/spaces/personal/next");
    expect(server.seen[0]?.headers["metaphor-user"]).toBe("customer-4821");
  });

  it("passes the budget, limit, instant and time zone in the query", async () => {
    server.answer({ body: NEXT });
    await client().next({
      budget: 500,
      limit: 5,
      before: "2027-02-01T00:00:00Z",
      timeZone: "Europe/Berlin",
    });
    const asked = new URL(server.seen[0]?.path ?? "", "http://x").searchParams;
    expect(Object.fromEntries(asked)).toEqual({
      budget: "500",
      limit: "5",
      before: "2027-02-01T00:00:00Z",
      time_zone: "Europe/Berlin",
    });
  });

  it("refuses an answer that is not what's next", async () => {
    server.answer({ body: { items: [{ text: "x" }] } });
    await expect(client({ maxRetries: 0 }).next()).rejects.toBeInstanceOf(MetaphorResponseError);
  });
});

describe("forget", () => {
  it("sends a new idempotency key, and the same one when it sends the forget again", async () => {
    server.answer(
      { status: 503, body: STARTING, headers: { "retry-after": "30" } },
      { status: 202, body: FORGET },
    );
    expect(await client().forget({ memory_ids: [MEMORY_ID] })).toEqual(FORGET);
    const [first, second] = server.seen;
    expect(first?.headers["idempotency-key"]).toMatch(UUID);
    expect(second?.headers["idempotency-key"]).toBe(first?.headers["idempotency-key"]);
    expect(first?.path).toBe("/v1/spaces/personal/forget");
  });

  it("uses the caller's idempotency key", async () => {
    server.answer({ status: 202, body: FORGET });
    await client().forget(
      { source: { name: "api", id: "ticket-1042" } },
      { idempotencyKey: "k-1" },
    );
    expect(server.seen[0]?.headers["idempotency-key"]).toBe("k-1");
  });

  it("refuses an idempotency key the API would refuse, and sends nothing", async () => {
    await expect(
      client().forget({ memory_ids: [MEMORY_ID] }, { idempotencyKey: "has space" }),
    ).rejects.toThrow(TypeError);
    expect(server.seen).toHaveLength(0);
  });

  it("reads a forget sent again after it was undone, with the forget", async () => {
    const undone = { ...FORGET, state: "undone" };
    server.answer({
      status: 409,
      body: refusal("forget-undone", "That forget was undone", { forget: undone }),
    });
    const error = await refusedWith(client().forget({ memory_ids: [MEMORY_ID] }));
    expect(error).toBeInstanceOf(MetaphorApiError);
    expect(error).toMatchObject({ status: 409, code: "forget-undone", forget: undone });
  });

  it("does not wait on a space holding too many open forgets, and says when one frees", async () => {
    server.answer({
      status: 429,
      body: refusal("open-forgets", "Too many forgets are open", {
        frees_at: "2027-02-14T00:00:00Z",
      }),
    });
    const error = await refusedWith(client().forget({ memory_ids: [MEMORY_ID] }));
    expect(error).toMatchObject({
      code: "open-forgets",
      freesAt: "2027-02-14T00:00:00Z",
      retryAfter: null,
    });
    expect(server.seen).toHaveLength(1);
  });

  it("names the hourly forget limit", async () => {
    server.answer({
      status: 429,
      body: refusal("rate-limited", "This space made 200 forgets this hour", {
        limit: "forgets-per-hour",
      }),
      headers: { "retry-after": "1800" },
    });
    const error = await refusedWith(client().forget({ memory_ids: [MEMORY_ID] }));
    expect(error).toMatchObject({
      code: "rate-limited",
      limit: "forgets-per-hour",
      retryAfter: 1800,
    });
    expect(server.seen).toHaveLength(1);
  });

  it("reads and undoes a forget", async () => {
    server.answer({ body: FORGET }, { body: { ...FORGET, state: "undone" } });
    expect(await client().forgets.get(FORGET_ID)).toEqual(FORGET);
    expect((await client().forgets.undo(FORGET_ID)).state).toBe("undone");
    expect(server.seen.map((seen) => `${seen.method} ${seen.path}`)).toEqual([
      `GET /v1/spaces/personal/forgets/${FORGET_ID}`,
      `POST /v1/spaces/personal/forgets/${FORGET_ID}/undo`,
    ]);
  });
});

describe("the write inbox", () => {
  it("reads a memory still waiting to be written as not-ready", async () => {
    server.answer({
      status: 404,
      body: refusal("not-ready", "The memory is waiting to be written"),
    });
    const error = await refusedWith(client().memories.get(MEMORY_ID));
    expect(error).toBeInstanceOf(MetaphorApiError);
    expect(error).toMatchObject({ status: 404, code: "not-ready" });
    expect(server.seen).toHaveLength(1);
  });

  it("waits until a memory is written", async () => {
    const notReady = { status: 404, body: refusal("not-ready", "Waiting") };
    server.answer(notReady, notReady, { body: MEMORY });
    expect(await client().memories.waitUntilWritten(MEMORY_ID, { intervalMs: 250 })).toEqual(
      MEMORY,
    );
    expect(waited).toEqual([250, 250]);
  });

  it("stops waiting on a memory that could not be saved", async () => {
    server.answer({ status: 404, body: refusal("not-saved", "It was dropped. Write it again") });
    const error = await refusedWith(client().memories.waitUntilWritten(MEMORY_ID));
    expect(error).toMatchObject({ code: "not-saved" });
    expect(server.seen).toHaveLength(1);
  });

  it("gives up waiting at its deadline with the last not-ready", async () => {
    let now = 0;
    const timed = makeClient(
      { apiKey: KEY, baseUrl: server.url },
      {
        ...waits,
        now: () => now,
        sleep: async (ms) => {
          waited.push(ms);
          now += ms;
        },
      },
    );
    const notReady = { status: 404, body: refusal("not-ready", "Waiting") };
    server.answer(notReady, notReady, notReady);
    const error = await refusedWith(
      timed.memories.waitUntilWritten(MEMORY_ID, { timeoutMs: 2000, intervalMs: 1000 }),
    );
    expect(error).toMatchObject({ code: "not-ready" });
    // A third read would start at the deadline, with no time left to answer.
    expect(server.seen).toHaveLength(2);
  });

  it("does not wait out a Retry-After that ends past its deadline", async () => {
    server.answer({ status: 503, body: STARTING, headers: { "retry-after": "2" } });
    const error = await refusedWith(
      client().memories.waitUntilWritten(MEMORY_ID, { timeoutMs: 100 }),
    );
    expect(error).toMatchObject({ code: "unavailable", retryAfter: 2 });
    expect(waited).toEqual([]);
    expect(server.seen).toHaveLength(1);
  });

  it("cuts a send that would run past its deadline", async () => {
    server.answer({ status: 404, body: refusal("not-ready", "Waiting"), delayMs: 1500 });
    const started = Date.now();
    const error = await refusedWith(
      client().memories.waitUntilWritten(MEMORY_ID, { timeoutMs: 100 }),
    );
    expect(error).toBeInstanceOf(MetaphorConnectionError);
    expect(error).toMatchObject({ timedOut: true });
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("lists memories a page at a time", async () => {
    server.answer({ body: { data: [MEMORY], next: "c2" } });
    const page = await client().memories.list({ limit: 10, after: "c1", agent: "claude-code" });
    expect(page).toEqual({ data: [MEMORY], next: "c2" });
    expect(server.seen[0]?.path).toBe(
      "/v1/spaces/personal/memories?after=c1&limit=10&agent=claude-code",
    );
  });

  it("lists the conversation log, each turn with kind log, when asked to include it", async () => {
    const turn = { ...MEMORY, kind: "log" };
    server.answer({ body: { data: [turn], next: null } });
    const page = await client().memories.list({ include: "log" });
    expect(page).toEqual({ data: [turn], next: null });
    expectTypeOf<Memory["kind"]>().toEqualTypeOf<string | undefined>();
    expect(server.seen[0]?.path).toBe("/v1/spaces/personal/memories?include=log");
  });

  it("lists forgotten memories with the forget to undo, when asked to include them", async () => {
    const forgotten = {
      ...MEMORY,
      status: "forgotten",
      forget_id: FORGET_ID,
      undo_until: "2027-03-02T09:30:00Z",
    };
    // A forget the user did not make, such as the retention period's, names neither.
    const retired = { ...MEMORY, status: "forgotten", forget_id: null, undo_until: null };
    const kept = { ...MEMORY, forget_id: null, undo_until: null };
    server.answer({ body: { data: [forgotten, retired, kept], next: "c2" } });
    const page = await client().memories.list({ include: "forgotten", after: "c1" });
    expect(page).toEqual({ data: [forgotten, retired, kept], next: "c2" });
    expectTypeOf<Memory["forget_id"]>().toEqualTypeOf<string | null | undefined>();
    expectTypeOf<Memory["undo_until"]>().toEqualTypeOf<string | null | undefined>();
    expect(server.seen[0]?.path).toBe("/v1/spaces/personal/memories?after=c1&include=forgotten");
  });

  it("rejects with the API's refusal when the team list is asked for forgotten memories", async () => {
    server.answer({ status: 400, body: refusal("invalid-request", "include: not served here") });
    const error = await refusedWith(
      client().memories.list({ include: "forgotten" }, { space: "team" }),
    );
    expect(error).toMatchObject({ status: 400, code: "invalid-request" });
    expect(server.seen.map(({ path }) => path)).toEqual([
      "/v1/spaces/team/memories?include=forgotten",
    ]);
  });

  it("rejects the same for a space the caller can't see as for one that doesn't exist", async () => {
    const calls = [
      (space: string) => client().memories.list({ include: "forgotten" }, { space }),
      (space: string) => client().memories.versions(MEMORY_ID, {}, { space }),
    ];
    for (const call of calls) {
      const absent = { status: 404, body: refusal("not-found", "No such space") };
      server.answer(absent, absent);
      const hidden = await refusedWith(call("project-hidden"));
      const missing = await refusedWith(call("project-missing"));
      expect(hidden).toBeInstanceOf(MetaphorApiError);
      expect(hidden).toMatchObject({ status: 404, code: "not-found" });
      expect(JSON.stringify(hidden)).toBe(JSON.stringify(missing));
      expect(String(hidden)).toBe(String(missing));
    }
    // Neither refusal is sent again, so the number of sends tells nothing either.
    expect(server.seen).toHaveLength(4);
  });

  it("lists a memory's versions a page at a time", async () => {
    server.answer({ body: { data: [MEMORY], next: "c2" } });
    const page = await client().memories.versions(MEMORY_ID, { limit: 10, after: "c1" });
    expect(page).toEqual({ data: [MEMORY], next: "c2" });
    expect(server.seen[0]?.method).toBe("GET");
    expect(server.seen[0]?.path).toBe(
      `/v1/spaces/personal/memories/${MEMORY_ID}/versions?after=c1&limit=10`,
    );
    expect(server.seen[0]?.headers["metaphor-user"]).toBe("customer-4821");
  });

  it("rejects a memory's versions as a read does while it waits to be written", async () => {
    server.answer({ status: 404, body: refusal("not-ready", "The memory is waiting") });
    const error = await refusedWith(client().memories.versions(MEMORY_ID, {}, { space: "team" }));
    expect(error).toMatchObject({ status: 404, code: "not-ready" });
    expect(server.seen[0]?.path).toBe(`/v1/spaces/team/memories/${MEMORY_ID}/versions`);
  });
});

describe("waiting and sending again", () => {
  it("waits out a starting space, as often as it allows, then returns the refusal", async () => {
    const starting = { status: 503, body: STARTING, headers: { "retry-after": "30" } };
    server.answer(starting, starting, starting, starting);
    const error = await refusedWith(client().recall("Anything?"));
    expect(error).toMatchObject({ status: 503, code: "unavailable", retryAfter: 30 });
    expect(server.seen).toHaveLength(4);
    expect(waited).toEqual([30_000, 30_000, 30_000]);
  });

  it("never sleeps past 60 seconds: it returns the wait instead", async () => {
    server.answer({
      status: 429,
      body: refusal("rate-limited", "Too many requests"),
      headers: { "retry-after": "61" },
    });
    const error = await refusedWith(client().recall("Anything?"));
    expect(error).toMatchObject({ code: "rate-limited", retryAfter: 61 });
    expect(waited).toEqual([]);
  });

  it("does not send again when Retry-After is past what a number holds", async () => {
    server.answer({
      status: 503,
      body: STARTING,
      headers: { "retry-after": "99999999999999999999" },
    });
    const error = await refusedWith(client().recall("Anything?"));
    expect(error).toMatchObject({ code: "unavailable", retryAfter: Number.MAX_SAFE_INTEGER });
    expect(server.seen).toHaveLength(1);
    expect(waited).toEqual([]);
  });

  it("reads Retry-After as a date", async () => {
    const at = new Date(Date.now() + 5000).toUTCString();
    server.answer(
      { status: 429, body: refusal("rate-limited", "Slow down"), headers: { "retry-after": at } },
      { body: { items: [] } },
    );
    await client().recall("Anything?");
    expect(waited).toHaveLength(1);
    expect(waited[0]).toBeGreaterThan(3000);
    expect(waited[0]).toBeLessThanOrEqual(6000);
  });

  it("sends a read again after a server error, waiting longer each time", async () => {
    const failed = { status: 500, body: refusal("internal", "Something went wrong") };
    server.answer(failed, failed, { status: 502, raw: "Bad gateway" }, { body: { items: [] } });
    await client().recall("Anything?");
    expect(server.seen).toHaveLength(4);
    expect(waited).toEqual([375, 750, 1500]);
  });

  it("sends a read again when the connection drops", async () => {
    server.answer({ drop: true }, { body: MEMORY });
    expect(await client().memories.get(MEMORY_ID)).toEqual(MEMORY);
    expect(server.seen).toHaveLength(2);
  });

  it("returns a connection error once the sends run out", async () => {
    server.answer({ drop: true }, { drop: true });
    const error = await refusedWith(client({ maxRetries: 1 }).memories.get(MEMORY_ID));
    expect(error).toBeInstanceOf(MetaphorConnectionError);
  });

  it("sends nothing again with maxRetries 0", async () => {
    server.answer({ status: 503, body: STARTING, headers: { "retry-after": "30" } });
    await expect(client({ maxRetries: 0 }).recall("Anything?")).rejects.toBeInstanceOf(
      MetaphorApiError,
    );
    expect(server.seen).toHaveLength(1);
  });

  it("does not send a refusal that will not change again", async () => {
    server.answer({ status: 400, body: refusal("invalid-request", "question is required") });
    await expect(client().recall("x")).rejects.toMatchObject({ code: "invalid-request" });
    expect(server.seen).toHaveLength(1);
  });

  it("never sends a new key twice, whatever the answer", async () => {
    for (const answer of [
      { status: 429, body: refusal("rate-limited", "Slow down"), headers: { "retry-after": "1" } },
      { status: 503, body: STARTING, headers: { "retry-after": "1" } },
      { status: 500, body: refusal("internal", "Something went wrong") },
      { drop: true },
    ]) {
      server.answer(answer);
      await expect(
        client().keys.create({ name: "ci", scopes: ["memories:read"] }),
      ).rejects.toBeInstanceOf(Error);
    }
    expect(server.seen).toHaveLength(4);
    expect(waited).toEqual([]);
  });

  it("times out a send that gets no answer", async () => {
    server.answer({ body: MEMORY, delayMs: 500 });
    const error = await refusedWith(
      client({ timeoutMs: 50, maxRetries: 0 }).memories.get(MEMORY_ID),
    );
    expect(error).toBeInstanceOf(MetaphorConnectionError);
    expect(error).toMatchObject({ timedOut: true });
  });

  it("stops at once when the caller aborts, and sends nothing more", async () => {
    const abort = new AbortController();
    const stopping = makeClient(
      { apiKey: KEY, baseUrl: server.url },
      {
        ...waits,
        sleep: async () => {
          abort.abort(new Error("stopped by the caller"));
          abort.signal.throwIfAborted();
        },
      },
    );
    server.answer({ status: 503, body: STARTING, headers: { "retry-after": "30" } });
    await expect(stopping.recall("Anything?", { signal: abort.signal })).rejects.toThrow(
      "stopped by the caller",
    );
    expect(server.seen).toHaveLength(1);
  });
});

describe("reading answers", () => {
  it("reads a code it does not know by its status", async () => {
    server.answer({ status: 409, body: refusal("some-new-code", "Something new") });
    const error = await refusedWith(client().recall("Anything?"));
    expect(error).toMatchObject({ status: 409, code: "some-new-code", message: "Something new" });
  });

  it("reads a refusal that is not the API's own shape", async () => {
    server.answer({ status: 403, raw: "<html>Forbidden</html>" });
    const error = await refusedWith(client().recall("Anything?"));
    expect(error).toMatchObject({ status: 403, code: "unknown" });
  });

  it("refuses an answer that is not the shape the contract gives", async () => {
    server.answer({ body: { items: "not a list" } });
    const error = await refusedWith(client().recall("Anything?"));
    expect(error).toBeInstanceOf(MetaphorResponseError);
    expect(error).toMatchObject({ status: 200 });
  });

  it("gives a write the server keeps waiting as accepted, with when it waits until, sent once", async () => {
    const held = { reason: "monthly-limit", until: "2027-01-01T00:00:00.000Z" };
    server.answer({ status: 202, body: { id: MEMORY_ID, status: "accepted", held } });
    expect(await client().remember("x")).toEqual({ id: MEMORY_ID, status: "accepted", held });
    expect(server.seen).toHaveLength(1);
  });

  it("keeps a field the contract does not name yet out of the way", async () => {
    server.answer({ status: 202, body: { id: MEMORY_ID, status: "accepted", extra: 1 } });
    expect(await client().remember("x")).toEqual({ id: MEMORY_ID, status: "accepted" });
  });
});

describe("keys", () => {
  it("makes, lists and revokes keys, with no acting user", async () => {
    const key = {
      id: "9f2c4e6a8b0d1f35",
      name: "ci",
      scopes: ["memories:read"],
      user_id: null,
      held_to_user: false,
      created_at: "2027-01-31T09:30:00Z",
      expires_at: null,
      revoked_at: null,
      last_used_at: null,
      made_by: null,
    };
    server.answer(
      { status: 201, body: { ...key, key: "mk_new_TESTONLY" } },
      { body: { data: [key] } },
      { status: 204 },
    );
    expect((await client().keys.create({ name: "ci", scopes: ["memories:read"] })).key).toBe(
      "mk_new_TESTONLY",
    );
    expect(await client().keys.list()).toEqual({ data: [key] });
    await client().keys.revoke(key.id);
    expect(server.seen.map((seen) => `${seen.method} ${seen.path}`)).toEqual([
      "POST /v1/keys",
      "GET /v1/keys",
      `DELETE /v1/keys/${key.id}`,
    ]);
    for (const seen of server.seen) expect(seen.headers["metaphor-user"]).toBeUndefined();
  });
});

describe("addresses", () => {
  it("keeps a path the base URL holds, and escapes each part of the path", async () => {
    server.answer({ status: 404, body: refusal("not-found", "No such memory") });
    await refusedWith(
      makeClient({ apiKey: KEY, baseUrl: `${server.url}/proxy/` }, waits).memories.get("a/b?c"),
    );
    expect(server.seen[0]?.path).toBe("/proxy/v1/spaces/personal/memories/a%2Fb%3Fc");
  });

  it.each(["", ".", ".."])(
    "refuses %j as an ID, since the address would read it as another route",
    async (id) => {
      const made = client();
      const calls = [
        made.memories.get(id),
        made.memories.waitUntilWritten(id),
        made.memories.versions(id),
        made.forgets.get(id),
        made.forgets.undo(id),
        made.keys.revoke(id),
      ];
      for (const call of calls) expect(await refusedWith(call)).toBeInstanceOf(TypeError);
      expect(server.seen).toEqual([]);
    },
  );

  it("checks /health without sending the key", async () => {
    server.answer({ body: { status: "ok" } });
    expect(await client().health()).toEqual({ status: "ok" });
    expect(server.seen[0]?.headers.authorization).toBeUndefined();
  });

  it("defaults to the production API", () => {
    expect(() => createClient({ apiKey: KEY })).not.toThrow();
  });

  it.each([
    "http://api.example.com",
    "ftp://127.0.0.1",
    "https://user:pass@api.example.com",
    "https://api.example.com/?q=1",
    "not a url",
  ])("refuses the base URL %s", (baseUrl) => {
    expect(() => createClient({ apiKey: KEY, baseUrl })).toThrow(TypeError);
  });

  it.each(["http://127.0.0.1:8787", "http://localhost:8787", "http://[::1]:8787"])(
    "takes plain http on this machine: %s",
    (baseUrl) => {
      expect(() => createClient({ apiKey: KEY, baseUrl })).not.toThrow();
    },
  );
});

describe("the API key", () => {
  it.each([301, 302, 303, 307, 308])("is never followed through a %i redirect", async (status) => {
    const elsewhere = await startFakeServer();
    try {
      for (const origin of [elsewhere.url, server.url]) {
        server.seen.length = 0;
        server.answer({ status, headers: { location: `${origin}/moved` } });
        const error = await refusedWith(client({ maxRetries: 0 }).recall("Anything?"));
        expect(error).toBeInstanceOf(MetaphorConnectionError);
        expect(error).toMatchObject({ message: REDIRECTED, timedOut: false });
        expect(inspect(error, { depth: null, showHidden: true })).not.toContain("/moved");
        expect(elsewhere.seen).toEqual([]);
        expect(server.seen.map((sent) => sent.path)).toEqual(["/v1/spaces/personal/recall"]);
      }
    } finally {
      await elsewhere.close();
    }
  });

  it("is refused a redirect that names no address, or that a browser hides", async () => {
    server.answer({ status: 307 });
    const nowhere = await refusedWith(client({ maxRetries: 0 }).keys.list());
    expect(nowhere).toBeInstanceOf(MetaphorConnectionError);
    expect(nowhere).toMatchObject({ message: REDIRECTED });

    // What a browser answers to `redirect: "manual"`, which no constructor makes.
    const asked: unknown[] = [];
    const browser: typeof fetch = async (_input, init) => {
      asked.push(init?.redirect);
      return Object.defineProperties(new Response(null), {
        type: { value: "opaqueredirect" },
        status: { value: 0 },
        ok: { value: false },
      });
    };
    const hidden = await refusedWith(client({ fetch: browser, maxRetries: 0 }).keys.list());
    expect(hidden).toBeInstanceOf(MetaphorConnectionError);
    expect(hidden).toMatchObject({ message: REDIRECTED });
    expect(asked).toEqual(["manual"]);
  });

  it("goes only to the API when a redirected call is sent again", async () => {
    const elsewhere = await startFakeServer();
    try {
      const redirect = { status: 307, headers: { location: `${elsewhere.url}/v1/keys` } };
      server.answer(redirect, redirect, redirect);
      const error = await refusedWith(client({ maxRetries: 2 }).recall("Anything?"));
      expect(error).toMatchObject({ message: REDIRECTED });
      expect(server.seen).toHaveLength(3);
      expect(waited).toHaveLength(2);
      expect(elsewhere.seen).toEqual([]);
    } finally {
      await elsewhere.close();
    }
  });

  it("lets go of a refused redirect's body", async () => {
    let cancelled = 0;
    const redirecting: typeof fetch = async () =>
      new Response(new ReadableStream({ cancel: () => void cancelled++ }), { status: 302 });
    const error = await refusedWith(client({ fetch: redirecting, maxRetries: 0 }).keys.list());
    expect(error).toMatchObject({ message: REDIRECTED });
    expect(cancelled).toBe(1);
  });

  it.each([
    ["never settles", () => new Promise<void>(() => {})],
    ["fails", () => Promise.reject(new Error("Not let go"))],
  ])("is refused a redirect whose body's cancel %s", async (_, cancel) => {
    const redirecting: typeof fetch = async () =>
      new Response(new ReadableStream({ cancel }), { status: 302 });
    const error = await refusedWith(client({ fetch: redirecting, maxRetries: 0 }).keys.list());
    expect(error).toMatchObject({ message: REDIRECTED, timedOut: false });
  });

  it("is refused a redirect that comes after the time limit, and says it was a redirect", async () => {
    const late: typeof fetch = async (_input, init) => {
      await new Promise((resolve) => init?.signal?.addEventListener("abort", resolve));
      return new Response(null, { status: 302 });
    };
    const made = client({ fetch: late, maxRetries: 0, timeoutMs: 5 });
    const error = await refusedWith(made.keys.list());
    expect(error).toMatchObject({ message: REDIRECTED, timedOut: false });
  });

  it("is taken out of an API message that repeats it", async () => {
    server.answer({ status: 401, body: refusal("unauthenticated", `Bad key ${KEY} sent`) });
    const error = await refusedWith(client().recall("Anything?"));
    expect(String(error)).not.toContain(KEY);
    expect(error).toMatchObject({ message: "Bad key [redacted] sent" });
  });

  it("is in no error, its stack or its JSON, and not on the client", async () => {
    const answers = [
      { status: 401, body: refusal("unauthenticated", "A valid API key is required") },
      { status: 200, body: { nope: true } },
      { drop: true },
    ];
    for (const answer of answers) {
      server.answer(answer);
      const error = await refusedWith(client({ maxRetries: 0 }).recall("Anything?"));
      const seen = [String(error), JSON.stringify(error), (error as Error).stack ?? ""];
      for (const text of seen) expect(text).not.toContain(KEY);
    }
    const made = client();
    expect(JSON.stringify(made)).not.toContain(KEY);
    expect(String(made)).not.toContain(KEY);
    expect(Object.values(made)).not.toContain(KEY);
  });

  it.each(["", "has space", "line\nbreak", "ключ"])(
    "is checked before anything is sent, and not repeated when refused: %j",
    (apiKey) => {
      let thrown: unknown;
      try {
        createClient({ apiKey, baseUrl: server.url });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(TypeError);
      if (apiKey) expect(String(thrown)).not.toContain(apiKey);
    },
  );

  it("is not in a connection error's cause, whatever the fetch put there", async () => {
    const echoing: typeof fetch = async (_input, init) => {
      throw new TypeError(`fetch failed for ${KEY}`, {
        cause: Object.assign(new Error("connect ECONNREFUSED", { cause: init }), {
          code: "ECONNREFUSED",
        }),
      });
    };
    const error = await refusedWith(client({ fetch: echoing, maxRetries: 0 }).recall("Anything?"));
    expect(error).toBeInstanceOf(MetaphorConnectionError);
    const shown = inspect(error, { depth: null, showHidden: true });
    expect(shown).not.toContain(KEY);
    expect(shown).not.toContain("customer-4821");
    expect(shown).toContain("TypeError: fetch failed for [redacted]");
    expect(shown).toContain("Error: connect ECONNREFUSED (ECONNREFUSED)");
  });

  it("is not kept from a forget an answer names", async () => {
    server.answer({
      status: 409,
      body: refusal("forget-undone", "That forget was undone", {
        forget: { ...FORGET, state: `echo ${KEY}` },
      }),
    });
    const error = await refusedWith(client().forget({ memory_ids: [MEMORY_ID] }));
    expect(error).toMatchObject({ code: "forget-undone", forget: null });
    expect(inspect(error, { depth: null })).not.toContain(KEY);
  });

  it("is not read from the environment", () => {
    process.env.METAPHOR_API_KEY = KEY;
    try {
      expect(() => createClient({} as never)).toThrow(TypeError);
    } finally {
      delete process.env.METAPHOR_API_KEY;
    }
  });

  it("refuses an acting user the API would refuse, without repeating it", async () => {
    const user = "Jane Doe <jane@example.com>";
    const error = await refusedWith(client().recall("Anything?", { user }));
    expect(error).toBeInstanceOf(TypeError);
    expect(String(error)).not.toContain("jane");
    expect(server.seen).toHaveLength(0);
  });
});
