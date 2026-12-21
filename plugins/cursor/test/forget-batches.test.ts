// forget-session through this host's command: each batch the server has forgotten marks a forget,
// before the next is sent. runCommand is stood in for, as the command takes no origin, so nothing
// is asked of any server: fetch fails the test.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GrantStore } from "@metaphorlabs/claude-code-plugin/core";
import { RECALL_CACHE_DIR } from "@metaphorlabs/plugin-core/recall";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { commandOutput } from "../src/controls.ts";

const SESSION = "5f0c1b2a-4d5e-4f60-8a7b-9c8d7e6f5a4b";
const ran = vi.hoisted(() => ({
  as: async (_context: { dataDir: string; onForgot?: () => void }): Promise<string> => "",
}));
vi.mock("@metaphorlabs/claude-code-plugin/core", async (original) => ({
  ...(await original<typeof import("@metaphorlabs/claude-code-plugin/core")>()),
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
      const mark = () => readFileSync(join(dataDir, RECALL_CACHE_DIR, "forgot-at"), "utf8");
      const before = mark();
      onForgot?.();
      seen.push(mark() !== before);
    }
    return "Forgotten.";
  };
  mkdirSync(join(root, "data"), { mode: 0o700 });
  const env = { XDG_DATA_HOME: join(root, "xdg") };
  await commandOutput(["--data", join(root, "data"), "forget-session", SESSION], env, {
    home: root,
    platform: "linux",
    storeOf: (dir) => new GrantStore(dir, { system: undefined }),
  });
  expect(seen).toEqual([true, true]);
});
