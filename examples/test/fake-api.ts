// A stand-in for the Metaphor API, as the `fetch` a client is made with. It answers remember,
// recall and forget the way the API does, records every request, and holds no real key.

import { type Client, createClient, type Recall } from "@metaphorlabs/sdk";

export interface Seen {
  readonly method: string;
  readonly path: string;
  readonly headers: Headers;
  readonly body: unknown;
}

export interface FakeApi {
  readonly client: Client;
  readonly seen: Seen[];
  /** What the next recalls answer, in order. Once they run out, a recall answers no lines. */
  readonly recalls: Array<Recall | { status: number; code: string }>;
}

/** A placeholder in the shape of a key. It opens nothing. */
export const PLACEHOLDER_KEY = "mk_test_placeholder";

export const MEMORY_ID = "4f1c9a7e2b8d06c3a5e9f17b20d4c8e6";
export const FORGET_ID = "b7e04c2a9d3f18e6c5a0f29d4b81e7c3";

export function fakeApi(options: { user?: string; space?: string } = {}): FakeApi {
  const seen: Seen[] = [];
  const recalls: FakeApi["recalls"] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const text = await request.text();
    const path = new URL(request.url).pathname;
    seen.push({
      method: request.method,
      path,
      headers: request.headers,
      body: text === "" ? undefined : JSON.parse(text),
    });
    if (path.endsWith("/memories")) {
      return Response.json({ id: MEMORY_ID, status: "accepted" }, { status: 202 });
    }
    if (path.endsWith("/recall")) {
      const next = recalls.shift() ?? { items: [] };
      if ("code" in next) {
        return Response.json(
          { error: { code: next.code, message: "Refused by the test" } },
          { status: next.status },
        );
      }
      return Response.json(next);
    }
    if (path.endsWith("/forget")) {
      return Response.json({
        id: FORGET_ID,
        state: "open",
        undo_until: "2026-12-10T12:00:00Z",
        erased_at: null,
      });
    }
    return Response.json(
      { error: { code: "not-found", message: "No such path" } },
      { status: 404 },
    );
  };
  const client = createClient({ apiKey: PLACEHOLDER_KEY, fetch, maxRetries: 0, ...options });
  return { client, seen, recalls };
}

/** A recall that answers one line. */
export function oneLine(text: string): Recall {
  return {
    items: [
      {
        text,
        heading: "Preferences",
        occurred_at: "2026-12-01T09:00:00Z",
        memory_ids: [MEMORY_ID],
        relevance: 0.9,
      },
    ],
  };
}
