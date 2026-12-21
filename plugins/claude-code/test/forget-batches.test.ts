// forget-session through this host's command: each batch the server has forgotten marks a forget,
// before the next is sent. runCommand is stood in for, as the command takes no origin, so nothing
// is asked of any server: fetch fails the test.
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runControls } from "../src/controls.ts";
import { GrantStore, type SessionId } from "../src/core.ts";
import { forgetMark, forgotSince } from "../src/recall-cache.ts";

const SESSION = "5f0c1b2a-4d5e-4f60-8a7b-9c8d7e6f5a4b" as SessionId;
const ran = vi.hoisted(() => ({
  as: async (_context: { dataDir: string; onForgot?: () => void }): Promise<string> => "",
}));
vi.mock("../src/command.ts", async (original) => ({
  ...(await original<typeof import("../src/command.ts")>()),
  runCommand: async (_words: unknown, context: { dataDir: string; onForgot?: () => void }) =>
    await ran.as(context),
}));

let root: string;
const realFetch = globalThis.fetch;

beforeEach(() => {
  globalThis.fetch = async (input) => {
    throw new Error(`A test asked ${String(input)}: nothing may be reached`);
  };
  root = realpathSync(mkdtempSync(join(tmpdir(), "forget-batches-")));
});

afterEach(() => {
  globalThis.fetch = realFetch;
  rmSync(root, { recursive: true, force: true });
});

it("forget-session marks a forget for each batch the server has forgotten", async () => {
  const seen: boolean[] = [];
  ran.as = async ({ dataDir, onForgot }) => {
    for (let batch = 0; batch < 2; batch += 1) {
      const mark = forgetMark(dataDir);
      onForgot?.();
      seen.push(forgotSince(dataDir, mark));
    }
    return "Forgotten.";
  };
  const dataDir = join(root, "data");
  mkdirSync(dataDir, { mode: 0o700 });
  await runControls(["forget-session", SESSION], {
    dataDir,
    session: SESSION,
    store: new GrantStore(dataDir, { system: undefined }),
    recallStore: new GrantStore(dataDir, { system: undefined, slot: "recall" }),
  });
  expect(seen).toEqual([true, true]);
});
