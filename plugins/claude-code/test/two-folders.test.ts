// One sign-in in two data folders, as a copy of a folder holds where there is no keychain: both renew
// the same token at once. The server gives a
// token swapped again within 30 seconds the same new tokens (packages/auth), so what the other run
// kept is this run's own, never another person's.

import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runCommand } from "../src/command.ts";
import { readControls } from "../src/policy.ts";
import { runRecallCommand } from "../src/recall-command.ts";
import { refreshRecall } from "../src/refresh.ts";
import { renew } from "../src/sender.ts";
import { type Backend, GrantStore, type Slot } from "../src/token-store.ts";
import { renewTools } from "../src/tools.ts";
import { browser, type FakeServer, fakeServer } from "./fake-server.ts";

let root: string;
let server: FakeServer;
let kept: Map<Slot, string>;
let answers: Map<string, string>;

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "two-folders-")));
  server = await fakeServer();
  kept = new Map();
  answers = new Map();
});
afterEach(async () => {
  await server.close();
  rmSync(root, { recursive: true, force: true });
});

const system = (slot: Slot): Backend => ({
  kind: "keychain",
  read: async () => {
    const record = kept.get(slot);
    return record === undefined ? { status: "missing" } : { status: "kept", record };
  },
  write: async (record) => {
    kept.set(slot, record);
    return true;
  },
  remove: async () => {
    kept.delete(slot);
  },
});
const storeOf = (dir: string, slot: Slot) => new GrantStore(dir, { slot, system: system(slot) });

/** The server, answering one refresh token the same way each time. */
const replaying: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  if (url.hostname !== "127.0.0.1") throw new Error("only localhost may be reached");
  const token = url.pathname.endsWith("/token")
    ? new URLSearchParams(String(init?.body)).get("refresh_token")
    : null;
  const again = token === null ? undefined : answers.get(token);
  if (again !== undefined) {
    return new Response(again, { headers: { "content-type": "application/json" } });
  }
  const answer = await fetch(input, init);
  if (token === null || !answer.ok) return answer;
  const text = await answer.text();
  answers.set(token, text);
  return new Response(text, { headers: { "content-type": "application/json" } });
};

/** `replaying`, running `meanwhile` once the first renewal is answered. */
const during = (meanwhile: () => Promise<unknown>): typeof fetch => {
  let done = false;
  return async (input, init) => {
    const answer = await replaying(input, init);
    if (!done && String(input).endsWith("/token")) {
      done = true;
      await meanwhile();
    }
    return answer;
  };
};

const live = (slot: Slot): boolean => {
  const { refreshToken } = JSON.parse(kept.get(slot) ?? "{}");
  return refreshToken !== undefined && !server.revoked.includes(refreshToken);
};

const later = () => Date.now() + 59 * 60_000 + 30_000;

const folders = async (words: (dir: string) => Promise<unknown>): Promise<[string, string]> => {
  const [a, b] = [join(root, "a"), join(root, "b")];
  mkdirSync(a, { recursive: true, mode: 0o700 });
  await words(a);
  cpSync(a, b, { recursive: true });
  return [a, b];
};

describe("two data folders renewing one sign-in at once", () => {
  it("keeps capture signed in", async () => {
    const [a, b] = await folders((dataDir) =>
      runCommand(["allow"], {
        dataDir,
        session: undefined,
        store: storeOf(dataDir, "capture"),
        origin: server.origin,
        open: browser(),
      }),
    );
    const run = async (dir: string, fetchFn: typeof fetch) => {
      const store = storeOf(dir, "capture");
      const grant = await store.read(Date.now());
      if (grant === undefined) throw new Error("not signed in");
      return renew(fetchFn, store, grant, later(), server.origin, dir, { held: () => true });
    };
    const outer = await run(
      a,
      during(() => run(b, replaying)),
    );
    expect(typeof outer).toBe("object");
    expect([live("capture"), readControls(a).on, readControls(b).on]).toEqual([true, true, true]);
  });

  it("keeps recall signed in", async () => {
    const [a, b] = await folders((dataDir) =>
      runRecallCommand(["allow"], {
        dataDir,
        store: storeOf(dataDir, "recall"),
        origin: server.origin,
        open: browser(),
        startRefresh: () => {},
      }),
    );
    const run = (dir: string, fetchFn: typeof fetch) =>
      refreshRecall({ dataDir: dir, store: storeOf(dir, "recall"), now: later, fetch: fetchFn });
    expect(
      await run(
        a,
        during(() => run(b, replaying)),
      ),
    ).toBe("refreshed");
    expect(live("recall")).toBe(true);
  });

  it("keeps the memory tools signed in", async () => {
    const [a, b] = await folders((dataDir) =>
      runRecallCommand(["allow"], {
        dataDir,
        store: storeOf(dataDir, "recall"),
        origin: server.origin,
        open: browser(),
        startRefresh: () => {},
      }),
    );
    // A grant with `memory`, kept in the tools' place as setup keeps one.
    kept.set("tools", kept.get("recall") ?? "");
    const run = (dir: string, fetchFn: typeof fetch) =>
      renewTools({ dataDir: dir, store: storeOf(dir, "tools"), now: later, fetch: fetchFn });
    expect(
      await run(
        a,
        during(() => run(b, replaying)),
      ),
    ).toBe("refreshed");
    expect(live("tools")).toBe(true);
  });
});
