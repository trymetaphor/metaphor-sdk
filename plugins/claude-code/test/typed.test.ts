// The words a hook keeps for `/metaphor:capture` (typed.ts): who may read them, and when.
// skill-command.test.ts runs them through the whole command; these are the file's own guards.

import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionId } from "../src/payload.ts";
import {
  dropTyped,
  keepFromStdin,
  keepTyped,
  pruneStale,
  TYPED_DIR,
  TYPED_FRESH_MS,
  type Typed,
  takeTyped,
} from "../src/typed.ts";

// A stand-in for readFileSync, so a test can run a second reader in the middle of the first.
vi.mock("node:fs", async (original) => {
  const actual = await original<typeof import("node:fs")>();
  return { ...actual, readFileSync: vi.fn(actual.readFileSync) };
});

const SESSION = "11111111-1111-4111-8111-111111111111" as SessionId;
const OTHER = "22222222-2222-4222-8222-222222222222" as SessionId;
const NOW = Date.UTC(2026, 11, 17, 12);

let root: string;
let dataDir: string;
const typedDir = () => join(dataDir, TYPED_DIR);
const kept = () => fs.readdirSync(typedDir()).sort();
const words = (said: string[]): Typed => ({ kind: "words", words: said });
const missing: Typed = { kind: "missing" };

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "plugin-typed-")));
  dataDir = join(root, "data");
  fs.mkdirSync(dataDir, { mode: 0o700 });
});
afterEach(() => {
  vi.mocked(fs.readFileSync).mockClear();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("takeTyped", () => {
  it("gives one set of words to one reader, even when a second reads in the middle", () => {
    keepTyped(dataDir, SESSION, "allow", NOW);
    const readFile = vi.mocked(fs.readFileSync);
    const actual = readFile.getMockImplementation();
    if (actual === undefined) throw new Error("readFileSync is not mocked");
    let second: Typed | undefined;
    // The second program reads while the first has its words read but not yet deleted.
    readFile.mockImplementationOnce((...args: Parameters<typeof fs.readFileSync>) => {
      const read = actual(...args);
      second = takeTyped(dataDir, SESSION, NOW);
      return read;
    });
    const first = takeTyped(dataDir, SESSION, NOW);
    expect([first, second].filter((taken) => taken?.kind === "words")).toEqual([words(["allow"])]);
    expect(kept()).toEqual([]);
  });

  it("never reads words kept later than now: a clock that moved can't place them", () => {
    keepTyped(dataDir, SESSION, "allow", NOW + 60_000);
    expect(takeTyped(dataDir, SESSION, NOW)).toEqual(missing);
    expect(kept()).toEqual([]);
  });

  it("never reads words through a typed folder that is a link", () => {
    const elsewhere = join(root, "elsewhere");
    fs.mkdirSync(elsewhere, { mode: 0o700 });
    fs.writeFileSync(join(elsewhere, `${SESSION}.json`), JSON.stringify({ at: NOW, text: "on" }));
    fs.symlinkSync(elsewhere, typedDir());
    expect(takeTyped(dataDir, SESSION, NOW)).toEqual(missing);
  });
});

/** A typed folder that is a link to a folder holding an old file of the session's name and another. */
function linkedElsewhere(): string {
  const elsewhere = join(root, "elsewhere");
  fs.mkdirSync(elsewhere, { mode: 0o700 });
  const old = new Date(NOW - 365 * 86_400_000);
  for (const name of [`${SESSION}.json`, "notes.txt"]) {
    fs.writeFileSync(join(elsewhere, name), "theirs");
    fs.utimesSync(join(elsewhere, name), old, old);
  }
  fs.symlinkSync(elsewhere, typedDir());
  return elsewhere;
}
const untouched = [`${SESSION}.json`, "notes.txt"];

describe("a typed folder that is a link", () => {
  it("is never written or pruned by keepTyped", () => {
    const elsewhere = linkedElsewhere();
    expect(() => keepTyped(dataDir, SESSION, "off", NOW)).toThrow();
    expect(fs.readdirSync(elsewhere).sort()).toEqual(untouched);
  });

  it("is never deleted from by dropTyped, pruneStale or keepFromStdin", () => {
    const elsewhere = linkedElsewhere();
    dropTyped(dataDir, SESSION);
    pruneStale(dataDir, NOW);
    keepFromStdin(undefined, { CLAUDE_PLUGIN_DATA: dataDir }, NOW);
    keepFromStdin(
      JSON.stringify({ session_id: SESSION, hook_event_name: "UserPromptExpansion" }),
      { CLAUDE_PLUGIN_DATA: dataDir },
      NOW,
    );
    expect(fs.readdirSync(elsewhere).sort()).toEqual(untouched);
  });
});

describe("keepTyped", () => {
  it("deletes other sessions' stale words as it keeps new ones", () => {
    keepTyped(dataDir, OTHER, "allow", NOW - TYPED_FRESH_MS - 1_000);
    const stale = join(typedDir(), `${OTHER}.json`);
    const then = new Date(NOW - TYPED_FRESH_MS - 1_000);
    fs.utimesSync(stale, then, then);
    keepTyped(dataDir, SESSION, "off", NOW);
    expect(kept()).toEqual([`${SESSION}.json`]);
  });
});

describe("keepFromStdin, the UserPromptExpansion hook", () => {
  const env = () => ({ CLAUDE_PLUGIN_DATA: dataDir });
  const input = (args: unknown, extra: Record<string, unknown> = {}) =>
    JSON.stringify({
      session_id: SESSION,
      hook_event_name: "UserPromptExpansion",
      expansion_type: "slash_command",
      command_name: "metaphor:capture",
      command_args: args,
      command_source: "plugin",
      ...extra,
    });

  it("keeps this run's words in place of the last run's", () => {
    keepTyped(dataDir, SESSION, "allow", NOW);
    expect(keepFromStdin(input("off"), env(), NOW)).toBe(true);
    expect(takeTyped(dataDir, SESSION, NOW)).toEqual(words(["off"]));
  });

  it.each([
    ["a number", 42],
    ["a list", ["off"]],
  ])("deletes the last run's words when this run's words are %s", (_, args) => {
    keepTyped(dataDir, SESSION, "allow", NOW);
    expect(keepFromStdin(input(args), env(), NOW)).toBe(false);
    expect(takeTyped(dataDir, SESSION, NOW)).toEqual(missing);
  });

  it("deletes the last run's words for another command in the session", () => {
    keepTyped(dataDir, SESSION, "allow", NOW);
    expect(keepFromStdin(input("off", { command_name: "metaphor:other" }), env(), NOW)).toBe(false);
    expect(takeTyped(dataDir, SESSION, NOW)).toEqual(missing);
  });

  it.each([
    ["more than a hook reads", undefined],
    ["not JSON", "{"],
    ["no session", JSON.stringify({ hook_event_name: "UserPromptExpansion" })],
  ])("deletes every session's words when its input is %s", (_, stdin) => {
    keepTyped(dataDir, SESSION, "allow", NOW);
    keepTyped(dataDir, OTHER, "on", NOW);
    expect(keepFromStdin(stdin, env(), NOW)).toBe(false);
    expect(kept()).toEqual([]);
  });

  it.each([
    ["linux", false],
    ["win32", false],
    ["darwin", true],
  ] as const)("on %s, keeps setup's words only where setup is offered", (system, offered) => {
    vi.spyOn(process, "platform", "get").mockReturnValue(system);
    const typed = input("off", { command_name: "metaphor:setup" });
    expect(keepFromStdin(typed, env(), NOW)).toBe(offered);
    // No empty folder is left where nothing is kept.
    expect(fs.existsSync(typedDir())).toBe(offered);
    vi.restoreAllMocks();
  });

  it("keeps nothing, and deletes nothing, with no data folder", () => {
    keepTyped(dataDir, SESSION, "allow", NOW);
    expect(keepFromStdin(undefined, {}, NOW)).toBe(false);
    expect(kept()).toEqual([`${SESSION}.json`]);
  });
});
