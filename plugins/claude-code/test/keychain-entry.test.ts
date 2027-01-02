// The ID a data folder's keychain entries are named by (src/keychain-entry.ts). That two people's
// folders never share one is in two-people-two-folders.test.ts.

import { mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claimEntry, ENTRY_FILE, entryOf, entryUnclear } from "../src/keychain-entry.ts";

/** Run once at the next file written with node's own call: just before it, or once it is made, still empty. */
const race = vi.hoisted(() => ({
  before: undefined as (() => void) | undefined,
  inside: undefined as (() => void) | undefined,
  /** Run once just before the next file is renamed. */
  moving: undefined as (() => void) | undefined,
}));
/** Stands in for what the disk says of the folder. */
const disk = vi.hoisted(() => ({
  stat: undefined as (() => { ino: bigint; birthtimeNs: bigint }) | undefined,
}));
vi.mock("node:fs", async (load) => {
  const real = await load<typeof import("node:fs")>();
  const write: typeof real.writeFileSync = (...args) => {
    const { before, inside } = race;
    race.before = undefined;
    race.inside = undefined;
    before?.();
    if (inside === undefined) return real.writeFileSync(...args);
    const [path, text] = args;
    real.writeFileSync(path, "", args[2]);
    inside();
    real.writeFileSync(path, text);
  };
  const rename: typeof real.renameSync = (...args) => {
    const { moving } = race;
    race.moving = undefined;
    moving?.();
    real.renameSync(...args);
  };
  const stat = (path: string, options: { bigint: true }) =>
    disk.stat?.() ?? real.statSync(path, options);
  return { ...real, writeFileSync: write, renameSync: rename, statSync: stat };
});

let folder: string;

beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "keychain-entry-")));
});

afterEach(() => {
  race.before = undefined;
  race.inside = undefined;
  race.moving = undefined;
  rmSync(folder, { recursive: true, force: true });
});

it("is made at the first sign-in, and stays", () => {
  expect(entryOf(folder)).toBeUndefined();
  const id = claimEntry(folder);
  expect(id).toMatch(/^[0-9a-f]{32}$/);
  expect([entryOf(folder), claimEntry(folder)]).toEqual([id, id]);
});

it("is still this folder's while another claim has it moved aside, or was killed there", () => {
  const id = claimEntry(folder);
  renameSync(join(folder, ENTRY_FILE), join(folder, `${ENTRY_FILE}.${"a".repeat(32)}.old`));
  expect([entryOf(folder), claimEntry(folder), entryUnclear(folder)]).toEqual([id, id, false]);
});

it("is one for three claims at once, two of which move the file", () => {
  const path = join(folder, ENTRY_FILE);
  writeFileSync(path, "{");
  let first = "";
  race.moving = () => {
    first = claimEntry(folder);
    renameSync(path, `${path}.${"b".repeat(32)}.old`);
  };
  expect(claimEntry(folder)).toBe(first);
  expect(entryOf(folder)).toBe(first);
});

it("is never taken from another folder's that was moved aside", () => {
  const other = JSON.stringify({ id: "0".repeat(32), folder: "1" });
  writeFileSync(join(folder, `${ENTRY_FILE}.${"a".repeat(32)}.old`), other);
  expect(entryOf(folder)).toBeUndefined();
  expect(claimEntry(folder)).not.toBe("0".repeat(32));
});

describe.each([
  ["with no file yet", undefined],
  ["over a damaged file", "{"],
  ["over another folder's", JSON.stringify({ id: "0".repeat(32), folder: "1" })],
])("is one for two uses that sign in at the same moment, %s", (_what, text) => {
  it.each(["before", "inside"] as const)("%s the first's write", (when) => {
    if (text !== undefined) writeFileSync(join(folder, ENTRY_FILE), text);
    let first: string | undefined;
    race[when] = () => {
      first = claimEntry(folder);
    };
    const second = claimEntry(folder);
    expect(first).toBeDefined();
    expect([second, entryOf(folder)]).toEqual([first, first]);
    expect(readdirSync(folder)).toEqual([ENTRY_FILE]);
  });
});

it.each([
  ["half written", '{"id":"0123456789abcdef'],
  ["of another shape", '{"id":"a b; delete","folder":"/"}'],
  ["not an object", "null"],
])("is made anew over a file that is %s", (_what, text) => {
  writeFileSync(join(folder, ENTRY_FILE), text);
  expect(entryOf(folder)).toBeUndefined();
  const id = claimEntry(folder);
  expect(entryOf(folder)).toBe(id);
});

it("is made anew where the file doesn't say which folder made it", () => {
  const id = claimEntry(folder);
  writeFileSync(join(folder, ENTRY_FILE), JSON.stringify({ id }));
  expect([entryOf(folder), entryUnclear(folder)]).toEqual([undefined, true]);
  expect(claimEntry(folder)).not.toBe(id);
});

describe("in a folder whose number on the disk", () => {
  afterEach(() => {
    disk.stat = undefined;
  });
  const saying = (ino: bigint, birthtimeNs: bigint) => {
    disk.stat = () => ({ ino, birthtimeNs });
  };

  it("can't be read, is nobody's, and none is made", () => {
    const id = claimEntry(folder);
    disk.stat = () => {
      throw Object.assign(new Error("no"), { code: "EACCES" });
    };
    expect([entryOf(folder), entryUnclear(folder)]).toEqual([undefined, true]);
    expect(() => claimEntry(folder)).toThrow();
    saying(0n, 1n);
    expect([entryOf(folder), entryUnclear(folder)]).toEqual([undefined, true]);
    expect(() => claimEntry(folder)).toThrow();
    disk.stat = undefined;
    expect(entryOf(folder)).toBe(id);
  });

  it("is longer than a double holds, is told from the next one", () => {
    saying(9007199254740993n, 1n);
    const id = claimEntry(folder);
    saying(9007199254740992n, 1n);
    expect(entryOf(folder)).toBeUndefined();
    saying(9007199254740993n, 1n);
    expect(entryOf(folder)).toBe(id);
  });

  it.each([
    { system: "linux", same: false },
    { system: "darwin", same: true },
  ])("is a deleted folder's again, on $system", ({ system, same }) => {
    vi.spyOn(process, "platform", "get").mockReturnValue(system as NodeJS.Platform);
    saying(7n, 1n);
    const id = claimEntry(folder);
    saying(7n, 2n);
    expect(entryOf(folder)).toBe(same ? id : undefined);
    vi.restoreAllMocks();
  });
});
