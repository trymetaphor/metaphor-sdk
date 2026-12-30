// The ID a data folder's keychain entries are named by (src/keychain-entry.ts). That two people's
// folders never share one is in two-people-two-folders.test.ts.

import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claimEntry, ENTRY_FILE, entryOf, entryUnclear } from "../src/keychain-entry.ts";

/** Runs once, just before the next file is written with node's own call. */
const race = vi.hoisted(() => ({ before: undefined as (() => void) | undefined }));
/** Stands in for what the disk says of the folder. */
const disk = vi.hoisted(() => ({
  stat: undefined as (() => { ino: bigint; birthtimeNs: bigint }) | undefined,
}));
vi.mock("node:fs", async (load) => {
  const real = await load<typeof import("node:fs")>();
  const write: typeof real.writeFileSync = (...args) => {
    const { before } = race;
    race.before = undefined;
    before?.();
    real.writeFileSync(...args);
  };
  const stat = (path: string, options: { bigint: true }) =>
    disk.stat?.() ?? real.statSync(path, options);
  return { ...real, writeFileSync: write, statSync: stat };
});

let folder: string;

beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "keychain-entry-")));
});

afterEach(() => {
  race.before = undefined;
  rmSync(folder, { recursive: true, force: true });
});

it("is made at the first sign-in, and stays", () => {
  expect(entryOf(folder)).toBeUndefined();
  const id = claimEntry(folder);
  expect(id).toMatch(/^[0-9a-f]{32}$/);
  expect([entryOf(folder), claimEntry(folder)]).toEqual([id, id]);
});

it("is one for two uses that sign in at the same moment", () => {
  let first: string | undefined;
  race.before = () => {
    first = claimEntry(folder);
  };
  const second = claimEntry(folder);
  expect(first).toBeDefined();
  expect([second, entryOf(folder)]).toEqual([first, first]);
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
