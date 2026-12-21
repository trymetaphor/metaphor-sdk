// A forget whose mark can't be written, as on a full disk, still stops what began before it, in
// this release and in a session still open on 0.1.6, which reads a missing mark as no forget.

import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cacheDir, discard, madeCacheDir, RECALL_CACHE_DIR } from "../src/cache-dir.ts";
import {
  currentGrantId,
  FORGOT_FILE,
  forgetMark,
  forgotSince,
  GRANT_ID_FILE,
  noteForget,
  putBrief,
  readBrief,
  useGrantId,
} from "../src/recall-cache.ts";

/** Full disks as measured: APFS writes over a byte but makes no file longer, others may do both. */
const disk = vi.hoisted(() => ({
  full: false,
  overwrites: true,
  extends: true,
  noDescriptors: undefined as "EMFILE" | "ENFILE" | undefined,
  /** The mark opens, and reading it fails. */
  markUnreadable: false,
  markFd: undefined as number | undefined,
  /** Runs once, as a file opened to be written over is first looked at. */
  onOpened: undefined as (() => void) | undefined,
  /** Runs before each link and rename. */
  onMove: undefined as (() => void) | undefined,
}));
const failure = vi.hoisted(
  () => (code: string) => Object.assign(new Error(`Injected ${code}`), { code }),
);
vi.mock("node:fs", async (original) => {
  const actual = await original<typeof import("node:fs")>();
  return {
    ...actual,
    writeSync: (...args: Parameters<typeof actual.writeSync>) => {
      const over = args[2] === 0 && actual.fstatSync(args[0]).size > 0;
      if (disk.full && !(over && disk.overwrites)) throw failure("ENOSPC");
      return actual.writeSync(...args);
    },
    fstatSync: ((...args: Parameters<typeof actual.fstatSync>) => {
      const onOpened = disk.onOpened;
      disk.onOpened = undefined;
      onOpened?.();
      return actual.fstatSync(...args);
    }) as typeof actual.fstatSync,
    ftruncateSync: (...args: Parameters<typeof actual.ftruncateSync>) => {
      if (disk.full && !disk.extends) throw failure("ENOSPC");
      actual.ftruncateSync(...args);
    },
    linkSync: (...args: Parameters<typeof actual.linkSync>) => {
      disk.onMove?.();
      actual.linkSync(...args);
    },
    renameSync: (...args: Parameters<typeof actual.renameSync>) => {
      disk.onMove?.();
      actual.renameSync(...args);
    },
    openSync: (...args: Parameters<typeof actual.openSync>) => {
      if (disk.noDescriptors !== undefined) throw failure(disk.noDescriptors);
      const fd = actual.openSync(...args);
      disk.markFd = String(args[0]).endsWith("forgot-at") ? fd : undefined;
      return fd;
    },
    readFileSync: ((...args: Parameters<typeof actual.readFileSync>) => {
      if (disk.markUnreadable && args[0] === disk.markFd) throw failure("EIO");
      return actual.readFileSync(...args);
    }) as typeof actual.readFileSync,
    // As Node's does with no descriptors left: it reads the folder first, and `force` hides only
    // a missing path.
    rmSync: (...args: Parameters<typeof actual.rmSync>) => {
      if (disk.noDescriptors !== undefined) throw failure(disk.noDescriptors);
      actual.rmSync(...args);
    },
  };
});

let root: string;
let dataDir: string;
let mark: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "plugin-full-disk-")));
  dataDir = join(root, "data");
  mkdirSync(dataDir, { mode: 0o700 });
  mark = join(dataDir, RECALL_CACHE_DIR, FORGOT_FILE);
});

afterEach(() => {
  disk.full = false;
  disk.overwrites = true;
  disk.extends = true;
  disk.noDescriptors = undefined;
  disk.onOpened = undefined;
  disk.onMove = undefined;
  disk.markUnreadable = false;
  if (existsSync(join(dataDir, RECALL_CACHE_DIR)))
    chmodSync(join(dataDir, RECALL_CACHE_DIR), 0o700);
  rmSync(root, { recursive: true, force: true });
});

/** 0.1.6's forgotSince, for a plain owner-only file: a missing one is no forget, a bad one is. */
function forgotSince016(since: number): boolean {
  if (!existsSync(mark)) return false;
  expect(lstatSync(mark).isFile()).toBe(true);
  expect(lstatSync(mark).mode & 0o077).toBe(0);
  const at = Number(readFileSync(mark, "utf8"));
  return !Number.isFinite(at) || at >= since;
}

it("counts for what began before it, and what begins next is held to a mark of its own", () => {
  const before = forgetMark(dataDir);
  expect(forgotSince(dataDir, before)).toBe(false);
  disk.full = true;
  noteForget(dataDir);
  expect(forgotSince(dataDir, before)).toBe(true);
  // Nothing can be marked, so nothing begun now is kept or shown.
  expect(forgetMark(dataDir)).toBeUndefined();
  disk.full = false;
  const after = forgetMark(dataDir);
  expect(forgotSince(dataDir, after)).toBe(false);
  expect(forgotSince(dataDir, before)).toBe(true);
});

describe("0.1.6 reads a forget after one that couldn't be written", () => {
  const FUTURE = Date.now() + 1e9;

  it.each([
    ["the first mark", () => {}],
    ["a later mark", () => noteForget(dataDir)],
    [
      "a later mark over 0.1.6's own",
      () => {
        madeCacheDir(dataDir);
        writeFileSync(mark, String(Date.now()), { mode: 0o600 });
      },
    ],
  ])("%s", (_, before) => {
    before();
    disk.full = true;
    noteForget(dataDir);
    // Whenever the fetch it reads for began.
    expect(forgotSince016(FUTURE)).toBe(true);
    noteForget(dataDir);
    expect(forgotSince016(FUTURE)).toBe(true);
  });

  // To 0.1.6 either is a forget once, and is then removed, as when its own mark can't be written.
  it.each([
    ["folder", () => mkdirSync(mark)],
    ["link", () => symlinkSync(join(root, "theirs"), mark)],
  ])("a %s in the mark's place, which stays and is not followed", (_, put) => {
    writeFileSync(join(root, "theirs"), "theirs");
    const before = forgetMark(dataDir);
    rmSync(mark);
    put();
    disk.full = true;
    noteForget(dataDir);
    expect(lstatSync(mark).isFile()).toBe(false);
    expect(readFileSync(join(root, "theirs"), "utf8")).toBe("theirs");
    expect(forgotSince(dataDir, before)).toBe(true);
  });

  it.each([
    ["writes over a byte and makes no file longer, as APFS", true, false],
    ["makes a file longer and writes over no byte", false, true],
  ])("on a disk that %s", (_, overwrites, extended) => {
    noteForget(dataDir);
    Object.assign(disk, { full: true, overwrites, extends: extended });
    noteForget(dataDir);
    expect(forgotSince016(FUTURE)).toBe(true);
    noteForget(dataDir);
    expect(forgotSince016(FUTURE)).toBe(true);
  });

  it("and until this release can write a mark, whose time covers what began before it", () => {
    disk.full = true;
    noteForget(dataDir);
    disk.full = false;
    const began = Date.now();
    expect(forgetMark(dataDir)).toBeDefined();
    expect(forgotSince016(began)).toBe(true);
    expect(forgotSince016(FUTURE)).toBe(false);
  });
});

it("spoils the mark in a folder that can't be written to", () => {
  const before = forgetMark(dataDir);
  chmodSync(join(dataDir, RECALL_CACHE_DIR), 0o500);
  noteForget(dataDir);
  chmodSync(join(dataDir, RECALL_CACHE_DIR), 0o700);
  expect(forgotSince(dataDir, before)).toBe(true);
});

/** This process, or the whole machine, has no file descriptor left. */
const NO_DESCRIPTORS = ["EMFILE", "ENFILE"] as const;

const BROKEN = [
  ["on a disk that takes no byte", { full: true, overwrites: false, extends: false }],
  ...NO_DESCRIPTORS.map((code) => [`on ${code}`, { noDescriptors: code }] as const),
] as const;

describe("a forget whose mark can be neither written nor spoiled", () => {
  const GID = "0123456789abcdef0123456789abcdef";
  const FUTURE = Date.now() + 1e9;

  it.each(BROKEN)("counts, with a sign-in noted, in this release and 0.1.6, %s", (_, broken) => {
    useGrantId(dataDir, GID);
    const before = forgetMark(dataDir);
    Object.assign(disk, broken);
    noteForget(dataDir);
    expect(forgotSince016(FUTURE)).toBe(true);
    noteForget(dataDir);
    expect(forgotSince016(FUTURE)).toBe(true);
    Object.assign(disk, { full: true, overwrites: true, noDescriptors: undefined });
    // Nor does a byte written over then reach the sign-in's note.
    noteForget(dataDir);
    disk.full = false;
    expect(forgotSince(dataDir, before)).toBe(true);
    expect(currentGrantId(dataDir)).toBe(GID);
    // What begins next is held to a mark of its own.
    expect(forgotSince(dataDir, forgetMark(dataDir))).toBe(false);
    // And no other name for the sign-in's note is left.
    expect(lstatSync(join(dataDir, RECALL_CACHE_DIR, GRANT_ID_FILE)).nlink).toBe(1);
  });

  it("spares the sign-in's note when a new mark takes the linked one's place meanwhile", () => {
    useGrantId(dataDir, GID);
    disk.noDescriptors = "EMFILE";
    noteForget(dataDir);
    disk.noDescriptors = undefined;
    disk.full = true;
    // The file open by then has one name left, the note's.
    disk.onOpened = () => {
      disk.full = false;
      noteForget(dataDir);
    };
    noteForget(dataDir);
    expect(disk.onOpened).toBeUndefined();
    expect(currentGrantId(dataDir)).toBe(GID);
  });

  it.each([
    ["empty", "", 0o600],
    ["open to others", GID, 0o644],
  ])("leaves an earlier forget's mark when the sign-in's note is %s", (_, text, mode) => {
    noteForget(dataDir);
    const kept = readFileSync(mark, "utf8");
    const note = join(dataDir, RECALL_CACHE_DIR, GRANT_ID_FILE);
    writeFileSync(note, text);
    chmodSync(note, mode);
    disk.noDescriptors = "EMFILE";
    noteForget(dataDir);
    disk.noDescriptors = undefined;
    expect(readFileSync(mark, "utf8")).toBe(kept);
  });

  // macOS links to the file a link names. On Windows no mode is checked, so "win32" also covers
  // Linux, where a link's own mode is open to all.
  describe.each(["darwin", "win32"] as const)("when the sign-in's note is a link (%s)", (on) => {
    const NAME = `../${"n".repeat(25)}.txt`;
    let theirs: string;

    beforeEach(() => {
      // As long as an ID, and open to the person alone, so only its kind tells it from a note.
      expect(NAME).toHaveLength(GID.length);
      const dir = madeCacheDir(dataDir) ?? "";
      theirs = join(dir, NAME);
      const umask = process.umask(0o077);
      try {
        symlinkSync(NAME, join(dir, GRANT_ID_FILE));
      } finally {
        process.umask(umask);
      }
    });

    it("never links or writes over the file it names", () => {
      writeFileSync(theirs, "THEIR OWN FILE", { mode: 0o600 });
      disk.noDescriptors = "EMFILE";
      noteForget(dataDir, on);
      disk.noDescriptors = undefined;
      expect.soft(existsSync(mark)).toBe(false);
      expect.soft(lstatSync(theirs).nlink).toBe(1);
      disk.full = true;
      noteForget(dataDir, on);
      expect(readFileSync(theirs, "utf8")).toBe("THEIR OWN FILE");
    });

    it("leaves an earlier forget's mark for 0.1.6", () => {
      writeFileSync(theirs, "", { mode: 0o600 });
      const began = Date.now();
      noteForget(dataDir, on);
      const kept = readFileSync(mark, "utf8");
      disk.noDescriptors = "EMFILE";
      noteForget(dataDir, on);
      disk.noDescriptors = undefined;
      expect(readFileSync(mark, "utf8")).toBe(kept);
      expect(forgotSince016(began)).toBe(true);
    });
  });

  it("links the sign-in's note on Windows, where every file's mode reads as open to others", () => {
    useGrantId(dataDir, GID, "win32");
    chmodSync(join(dataDir, RECALL_CACHE_DIR, GRANT_ID_FILE), 0o666);
    const before = forgetMark(dataDir, "win32");
    disk.noDescriptors = "EMFILE";
    noteForget(dataDir, "win32");
    disk.noDescriptors = undefined;
    expect(readFileSync(mark, "utf8")).toBe(GID);
    expect(forgotSince(dataDir, before, "win32")).toBe(true);
  });

  // 0.1.6 would miss the earlier forget in a moment with no mark.
  it("keeps the earlier mark in place until the sign-in's note takes it", () => {
    useGrantId(dataDir, GID);
    noteForget(dataDir);
    const kept = readFileSync(mark, "utf8");
    const seen: (string | undefined)[] = [];
    disk.onMove = () => seen.push(existsSync(mark) ? readFileSync(mark, "utf8") : undefined);
    disk.noDescriptors = "EMFILE";
    noteForget(dataDir);
    // Before the link, and before the rename.
    expect(seen).toEqual([kept, kept]);
    expect(readFileSync(mark, "utf8")).toBe(GID);
  });

  // 0.1.6 reads a missing mark as nothing forgotten, so deleting one hides the forget it tells of.
  it.each(BROKEN)("leaves an earlier forget's mark, with no sign-in noted, %s", (_, broken) => {
    const began = Date.now();
    noteForget(dataDir);
    const kept = readFileSync(mark, "utf8");
    Object.assign(disk, broken);
    noteForget(dataDir);
    expect(readFileSync(mark, "utf8")).toBe(kept);
    expect(forgotSince016(began)).toBe(true);
  });
});

describe.each(NO_DESCRIPTORS)("with no file descriptor left (%s)", (code) => {
  it("a read leaves a good mark", () => {
    const before = forgetMark(dataDir);
    disk.noDescriptors = code;
    // Unread, it counts as a forget for that read alone.
    expect(forgotSince(dataDir, before)).toBe(true);
    disk.noDescriptors = undefined;
    expect(forgotSince(dataDir, before)).toBe(false);
  });

  it("what begins then is held to no mark, and leaves the good one", () => {
    const before = forgetMark(dataDir);
    disk.noDescriptors = code;
    expect(forgetMark(dataDir)).toBeUndefined();
    disk.noDescriptors = undefined;
    expect(forgotSince(dataDir, before)).toBe(false);
  });
});

it("a mark that opens but can't be read stays, and shows nothing kept meanwhile", () => {
  const GID = "0123456789abcdef0123456789abcdef";
  const now = Date.now();
  useGrantId(dataDir, GID);
  noteForget(dataDir);
  const before = forgetMark(dataDir);
  if (before === undefined) throw new Error("No mark was made");
  expect(putBrief(dataDir, GID, ["- Kept"], now, before)).toBe(true);
  const kept = readFileSync(mark, "utf8");
  disk.markUnreadable = true;
  expect(forgotSince(dataDir, before)).toBe(true);
  expect(readBrief(dataDir, now)).toBeUndefined();
  disk.markUnreadable = false;
  expect(readFileSync(mark, "utf8")).toBe(kept);
  expect(forgotSince016(now)).toBe(true);
});

it("makes nothing where only a read began and no mark can be written", () => {
  disk.full = true;
  expect(forgetMark(dataDir)).toBeUndefined();
  expect(existsSync(mark)).toBe(false);
});

it("discards a link and not its target, a full folder, and nothing at all", () => {
  const dir = madeCacheDir(dataDir) ?? "";
  expect(cacheDir(dataDir)).toBe(dir);
  const target = join(root, "target");
  mkdirSync(target);
  writeFileSync(join(target, "file"), "theirs");
  symlinkSync(target, join(dir, "link"));
  mkdirSync(join(dir, "full", "inner"), { recursive: true });
  for (const name of ["link", "full", "gone"]) {
    discard(join(dir, name));
    expect(() => lstatSync(join(dir, name))).toThrow();
  }
  expect(readFileSync(join(target, "file"), "utf8")).toBe("theirs");
});
