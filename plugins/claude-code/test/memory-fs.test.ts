// memory-fs.ts stands in for the disk in the lock's interleaving tests, so it must answer as the
// disk does. The same calls run on both, edge cases first and then a seeded random run, and after
// each call the outcome and every file's kind, text, shared inode and stamp must match.

import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type MemoryFs, memoryFs, type Platform, seededOrder } from "./memory-fs.ts";

type Fs = Pick<
  MemoryFs,
  | "openSync"
  | "closeSync"
  | "fstatSync"
  | "statSync"
  | "readFileSync"
  | "writeFileSync"
  | "linkSync"
  | "renameSync"
  | "rmSync"
  | "utimesSync"
  | "readdirSync"
>;

const disk: Fs = {
  openSync: (path, flags) => fs.openSync(path, flags ?? "r"),
  closeSync: (fd) => fs.closeSync(fd),
  fstatSync: (fd) => fs.fstatSync(fd),
  statSync: (path) => fs.statSync(path),
  readFileSync: (target, encoding) =>
    encoding === undefined ? fs.readFileSync(target) : fs.readFileSync(target, encoding),
  writeFileSync: (path, data, options) => fs.writeFileSync(path, data, options),
  linkSync: (existing, path) => fs.linkSync(existing, path),
  renameSync: (from, to) => fs.renameSync(from, to),
  rmSync: (path, options) => fs.rmSync(path, options),
  utimesSync: (path, atime, mtime) => fs.utimesSync(path, atime, mtime),
  readdirSync: (path) => fs.readdirSync(path),
};

/** The names calls are made on: files, a directory, a name under it and one under a file. */
const NAMES = ["a", "b", "c", "sub", "sub/x", "a/x", "gone/x"];
/** The stamps utimes sets, far from the wall clock, so a stamp a call kept is told from a new one. */
const STAMPS = [1_700_000_000_000, 1_700_000_001_000, 1_700_000_002_500];
const READ = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW;

type Op =
  | { op: "write"; name: string; text: string; flag: "w" | "wx" }
  | { op: "link" | "rename"; from: string; to: string }
  | { op: "rm"; name: string; force: boolean }
  | { op: "utimes"; name: string; stamp: number }
  | { op: "read" | "hold"; name: string }
  | { op: "readHeld" | "list" | "dropHeld" };

/** One side: a file system, a directory on it and an fd held across calls. */
interface Side {
  fs: Fs;
  dir: string;
  held: number | undefined;
}

function codeOf(error: unknown): string {
  return String(Reflect.get(Object(error), "code"));
}

function apply(side: Side, op: Op): unknown {
  const at = (name: string) => join(side.dir, name);
  try {
    switch (op.op) {
      case "write":
        side.fs.writeFileSync(at(op.name), op.text, { flag: op.flag, mode: 0o600 });
        return "ok";
      case "link":
        side.fs.linkSync(at(op.from), at(op.to));
        return "ok";
      case "rename":
        side.fs.renameSync(at(op.from), at(op.to));
        return "ok";
      case "rm":
        side.fs.rmSync(at(op.name), { force: op.force });
        return "ok";
      case "utimes":
        side.fs.utimesSync(at(op.name), new Date(op.stamp), new Date(op.stamp));
        return "ok";
      case "read": {
        const fd = side.fs.openSync(at(op.name), READ);
        try {
          const stats = side.fs.fstatSync(fd);
          return stats.isFile() ? side.fs.readFileSync(fd, "utf8") : "<dir>";
        } finally {
          side.fs.closeSync(fd);
        }
      }
      case "hold":
        if (side.held !== undefined) side.fs.closeSync(side.held);
        side.held = undefined;
        side.held = side.fs.openSync(at(op.name), READ);
        return "ok";
      case "readHeld":
        if (side.held === undefined) return "none held";
        return side.fs.fstatSync(side.held).isFile()
          ? side.fs.readFileSync(side.held, "utf8")
          : "<dir>";
      case "dropHeld":
        if (side.held !== undefined) side.fs.closeSync(side.held);
        side.held = undefined;
        return "ok";
      // A set of names: each file system lists in its own order, and memory in a shuffled one.
      case "list":
        return [...side.fs.readdirSync(side.dir)].sort();
    }
  } catch (error) {
    return codeOf(error);
  }
}

/**
 * Each name's kind, text, which names share its inode, and its stamp: one utimes set, or "new"
 * for one the clock gave, which must lie between `since` and now.
 */
function snapshot(side: Side, since: number): string[] {
  const inodes = new Map<number, string>();
  return NAMES.map((name) => {
    const path = join(side.dir, name);
    try {
      const stats = side.fs.statSync(path);
      if (stats.isDirectory()) return `${name}: dir`;
      const shared = inodes.get(stats.ino) ?? name;
      inodes.set(stats.ino, shared);
      const stamp = STAMPS.indexOf(stats.mtimeMs);
      // Linux stamps files from a coarse clock, a tick behind Date.now.
      const fresh = stats.mtimeMs >= since - 1000 && stats.mtimeMs <= Date.now() + 1000;
      const when = stamp >= 0 ? `stamp ${stamp}` : fresh ? "new" : `off clock ${stats.mtimeMs}`;
      const text = String(side.fs.readFileSync(path, "utf8"));
      return `${name}: file "${text}" as ${shared}, ${when}`;
    } catch (error) {
      return `${name}: ${codeOf(error)}`;
    }
  });
}

/** A small seeded generator, so a failing run can be run again. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomOp(next: () => number): Op {
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T;
  const name = () => pick(NAMES);
  switch (
    pick([
      "write",
      "write",
      "link",
      "link",
      "rename",
      "rm",
      "utimes",
      "read",
      "hold",
      "readHeld",
      "dropHeld",
      "list",
    ] as const)
  ) {
    case "write":
      return {
        op: "write",
        name: name(),
        text: pick(["1", "22", '{"pid":0}']),
        flag: pick(["w", "wx"] as const),
      };
    case "link":
      return { op: "link", from: name(), to: name() };
    case "rename":
      return { op: "rename", from: name(), to: name() };
    case "rm":
      return { op: "rm", name: name(), force: next() < 0.7 };
    case "utimes":
      return { op: "utimes", name: name(), stamp: pick(STAMPS) };
    case "read":
      return { op: "read", name: name() };
    case "hold":
      return { op: "hold", name: name() };
    case "readHeld":
      return { op: "readHeld" };
    case "dropHeld":
      return { op: "dropHeld" };
    case "list":
      return { op: "list" };
  }
}

const EDGES: Op[] = [
  { op: "write", name: "a", text: "1", flag: "wx" },
  { op: "write", name: "a", text: "2", flag: "wx" },
  { op: "utimes", name: "a", stamp: STAMPS[0] ?? 0 },
  { op: "link", from: "a", to: "b" },
  { op: "link", from: "a", to: "b" },
  { op: "link", from: "gone/x", to: "c" },
  { op: "link", from: "c", to: "b" },
  // Two names of one file: rename leaves both.
  { op: "rename", from: "a", to: "b" },
  { op: "write", name: "c", text: "3", flag: "wx" },
  // Over another file: replaced, and the stamp travels with the file.
  { op: "rename", from: "a", to: "c" },
  { op: "hold", name: "c" },
  { op: "rm", name: "c", force: false },
  { op: "readHeld" },
  { op: "rm", name: "c", force: false },
  { op: "rm", name: "c", force: true },
  { op: "write", name: "b", text: "44", flag: "w" },
  { op: "read", name: "b" },
  { op: "list" },
  { op: "write", name: "a/x", text: "1", flag: "wx" },
  { op: "write", name: "gone/x", text: "1", flag: "wx" },
  { op: "read", name: "sub" },
  { op: "write", name: "sub", text: "1", flag: "wx" },
  { op: "write", name: "sub", text: "1", flag: "w" },
  { op: "link", from: "sub", to: "c" },
  { op: "rename", from: "b", to: "sub" },
  { op: "rm", name: "sub", force: true },
  { op: "utimes", name: "gone/x", stamp: STAMPS[1] ?? 0 },
  { op: "read", name: "a/x" },
  { op: "dropHeld" },
];

/**
 * Calls that fail more than one of link's or rename's checks, so their code depends on which
 * check comes first, with the code each platform gives. macOS's are APFS's; Linux's follow
 * fs/namei.c, and the first four seeded runs on CI's ext4 gave three of them.
 */
const ACROSS: { op: Op; darwin: string; linux: string }[] = [
  { op: { op: "write", name: "a", text: "1", flag: "wx" }, darwin: "ok", linux: "ok" },
  { op: { op: "write", name: "sub/x", text: "1", flag: "wx" }, darwin: "ok", linux: "ok" },
  // A directory: macOS refuses it first, Linux only once the new name is free.
  { op: { op: "link", from: "sub", to: "a" }, darwin: "EPERM", linux: "EEXIST" },
  { op: { op: "link", from: "sub", to: "sub/x" }, darwin: "EPERM", linux: "EEXIST" },
  { op: { op: "link", from: "sub", to: "gone/x" }, darwin: "EPERM", linux: "ENOENT" },
  { op: { op: "link", from: "sub", to: "a/x" }, darwin: "EPERM", linux: "ENOTDIR" },
  { op: { op: "link", from: "sub", to: "c" }, darwin: "EPERM", linux: "EPERM" },
  // A missing file: macOS says so first, Linux once it has found the new parent.
  { op: { op: "rename", from: "b", to: "a/x" }, darwin: "ENOENT", linux: "ENOTDIR" },
  { op: { op: "rename", from: "b", to: "gone/x" }, darwin: "ENOENT", linux: "ENOENT" },
  // Over a file under itself: macOS checks what is there first, Linux the two paths.
  { op: { op: "rename", from: "sub", to: "sub/x" }, darwin: "ENOTDIR", linux: "EINVAL" },
  // Onto the directory it is in.
  { op: { op: "rename", from: "sub/x", to: "sub" }, darwin: "EISDIR", linux: "ENOTEMPTY" },
  { op: { op: "rename", from: "a", to: "a/x" }, darwin: "ENOTDIR", linux: "ENOTDIR" },
  { op: { op: "rename", from: "sub", to: "sub/gone/x" }, darwin: "ENOENT", linux: "ENOENT" },
  { op: { op: "rm", name: "sub/x", force: true }, darwin: "ok", linux: "ok" },
  { op: { op: "rename", from: "sub", to: "sub/x" }, darwin: "EINVAL", linux: "EINVAL" },
  { op: { op: "rename", from: "sub", to: "sub" }, darwin: "ok", linux: "ok" },
  { op: { op: "rename", from: "a", to: "sub" }, darwin: "EISDIR", linux: "EISDIR" },
];

const READS: ReadonlySet<Op["op"]> = new Set(["read", "hold", "readHeld", "dropHeld", "list"]);

let dir: string;

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "memory-fs-")));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Runs `ops` on the disk and in memory, and returns the first call they answer differently. */
function firstDifference(ops: readonly Op[]): string | undefined {
  // The same directory on both, each with "sub" in it, so their answers read alike.
  fs.mkdirSync(join(dir, "sub"));
  const memory = memoryFs(
    [dir, join(dir, "sub")],
    () => performance.timeOrigin + performance.now(),
    fs.constants,
    seededOrder(1),
  );
  const sides: Side[] = [
    { fs: disk, dir, held: undefined },
    { fs: memory, dir, held: undefined },
  ];
  const since = Date.now();
  try {
    for (const [index, op] of ops.entries()) {
      const [onDisk, inMemory] = sides.map((side) => JSON.stringify(apply(side, op)));
      const call = `call ${index}, ${JSON.stringify(op)}`;
      if (onDisk !== inMemory) return `${call}: disk ${onDisk}, memory ${inMemory}`;
      // Reads change nothing the snapshot holds, so the files are compared after writes only.
      if (READS.has(op.op)) continue;
      const [diskFiles, memoryFiles] = sides.map((side) => JSON.stringify(snapshot(side, since)));
      if (diskFiles !== memoryFiles) return `${call}: disk ${diskFiles}, memory ${memoryFiles}`;
    }
    return undefined;
  } finally {
    for (const side of sides) apply(side, { op: "dropHeld" });
  }
}

describe("memory-fs", () => {
  it("answers the edge cases as the disk does", () => {
    expect(firstDifference(EDGES)).toBeUndefined();
  });

  it("answers the calls whose code depends on the platform as the disk does", () => {
    expect(firstDifference(ACROSS.map(({ op }) => op))).toBeUndefined();
  });

  // The disk checks the platform the tests run on; this checks the other one too.
  it.each(["darwin", "linux"] as const)(
    "gives %s's code for each of them",
    (platform: Platform) => {
      fs.mkdirSync(join(dir, "sub"));
      const memory = memoryFs([dir, join(dir, "sub")], Date.now, fs.constants, undefined, platform);
      const side: Side = { fs: memory, dir, held: undefined };
      expect(ACROSS.map(({ op }) => apply(side, op))).toEqual(ACROSS.map((call) => call[platform]));
    },
  );

  // Four short runs rather than one long one, so each stays well inside its time on a busy disk.
  it.each([20261212, 20261213, 20261214, 20261215])(
    "answers a seeded run of random calls as the disk does (seed %i)",
    (seed) => {
      const next = seeded(seed);
      const ops = Array.from({ length: 250 }, () => randomOp(next));
      expect(firstDifference(ops)).toBeUndefined();
    },
  );

  it("lists a directory in every order, the same orders for the same seed", () => {
    const names = ["a", "b", "c"];
    const orders = (seed: number) => {
      const order = seededOrder(seed);
      return Array.from({ length: 60 }, () => order(names).join(""));
    };
    expect(new Set(orders(1))).toEqual(new Set(["abc", "acb", "bac", "bca", "cab", "cba"]));
    expect(orders(1)).toEqual(orders(1));
    expect(orders(1)).not.toEqual(orders(2));
  });

  it("lists a directory in the order it is given", () => {
    const memory = memoryFs(["/m"], Date.now, fs.constants, (names) => [...names].reverse());
    for (const name of ["b", "a", "c"]) memory.writeFileSync(`/m/${name}`, "", { flag: "wx" });
    expect(memory.readdirSync("/m")).toEqual(["c", "b", "a"]);
  });

  it("refuses calls the lock doesn't make, so none reaches the disk unmodelled", () => {
    const memory = memoryFs(["/m"], Date.now, fs.constants);
    expect(() => memory.openSync("/m/a", fs.constants.O_WRONLY | fs.constants.O_CREAT)).toThrow(
      /reading only/,
    );
    expect(() => memory.writeFileSync("/m/a", "1", { flag: "a" })).toThrow(/w or wx/);
    expect(() => memory.readdirSync("m")).toThrow(expect.objectContaining({ code: "EINVAL" }));
  });
});
