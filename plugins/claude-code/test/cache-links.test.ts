// No read or delete in recall's cache follows a folder that is a link: what the link points at
// is left as it was, and only the link goes. Making links needs a privilege on Windows.

import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionId } from "../src/core.ts";
import {
  addedBefore,
  CACHE_MAX_AGE_MS,
  dropCache,
  MAX_CACHED,
  noteAdded,
  pruneCaches,
  RECALL_CACHE_DIR,
  setRecall,
} from "../src/recall.ts";
import {
  BRIEF_DIR,
  briefFailedAt,
  CARRY_DIR,
  clearRecallContent,
  currentGrantId,
  dropCarry,
  grantIdOf,
  LATE_DIR,
  noteBriefFailed,
  noteSaysWhy,
  readBrief,
  saysWhy,
  takeCarry,
} from "../src/recall-cache.ts";
import { endSession } from "../src/recall-hook.ts";
import { claimLate, dropLate } from "../src/recall-late.ts";
import { exampleGrant, keptBrief, keptCarry, NOW, SESSION } from "./recall-fixtures.ts";

const S = SESSION as SessionId;
const GID = grantIdOf(exampleGrant());
const LINES = ["- Ana prefers tea"];
const LEFT = "grant-id.0123456789ab.tmp";
let root: string;
let dataDir: string;
let elsewhere: string;

const cache = (...parts: string[]): string => join(dataDir, RECALL_CACHE_DIR, ...parts);

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "plugin-cache-links-")));
  dataDir = join(root, "data");
  elsewhere = join(root, "elsewhere");
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  setRecall(dataDir, true);
  expect(keptBrief(dataDir, GID, LINES, NOW)).toBe(true);
  expect(keptCarry(dataDir, S, GID, LINES, NOW)).toBe(true);
  noteBriefFailed(dataDir, NOW);
  noteSaysWhy(dataDir, true);
  noteAdded(dataDir, S, ["a".repeat(32)]);
  expect(claimLate(dataDir, S)).toBeDefined();
  writeFileSync(cache(LEFT), GID, { mode: 0o600 });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** Moves the cache's folder `parts` elsewhere, whole and with its modes, and links to it. */
function linked(...parts: string[]): void {
  renameSync(cache(...parts), elsewhere);
  symlinkSync(elsewhere, cache(...parts));
}

/** Whether `path` names nothing, not even a link. */
function gone(path: string): boolean {
  try {
    lstatSync(path);
    return false;
  } catch {
    return true;
  }
}

describe.skipIf(process.platform === "win32")("a linked recall-cache", () => {
  const FILES = [
    "grant-id",
    LEFT,
    "says-why",
    `${SESSION}.json`,
    join(BRIEF_DIR, `${GID}.json`),
    join(BRIEF_DIR, "failed"),
    join(CARRY_DIR, `${SESSION}.json`),
    join(LATE_DIR, SESSION),
  ];

  for (const [name, act, none] of [
    ["the noted sign-in", () => currentGrantId(dataDir), undefined],
    ["the brief", () => readBrief(dataDir, NOW), undefined],
    ["the failed note", () => briefFailedAt(dataDir, NOW), undefined],
    ["the carried lines", () => takeCarry(dataDir, S, NOW), []],
    ["the says-why note", () => saysWhy(dataDir), false],
    ["the lines added before", () => addedBefore(dataDir, S), []],
  ] as const) {
    it(`is not read for ${name}`, () => {
      expect(act()).not.toEqual(none);
      // takeCarry and briefFailedAt may take what they read, so it is all kept again.
      keptCarry(dataDir, S, GID, LINES, NOW);
      linked();
      expect(act()).toEqual(none);
      expect(gone(cache())).toBe(true);
      for (const file of FILES) expect(existsSync(join(elsewhere, file)), file).toBe(true);
    });
  }

  for (const [name, act] of [
    ["clearing", () => clearRecallContent(dataDir)],
    ["clearing after a forget", () => clearRecallContent(dataDir, true)],
    ["dropping the carried lines", () => dropCarry(dataDir, S)],
    ["dropping the says-why note", () => noteSaysWhy(dataDir, false)],
    ["dropping a late recall", () => dropLate(dataDir, S)],
    ["dropping every late recall", () => dropLate(dataDir)],
    ["dropping a conversation's cache", () => dropCache(dataDir, S)],
    ["pruning old caches", () => pruneCaches(dataDir, NOW)],
    ["ending a session", () => endSession(dataDir, S)],
  ] as const) {
    it(`is not followed by ${name}`, () => {
      const old = (NOW - 2 * CACHE_MAX_AGE_MS) / 1000;
      utimesSync(cache(`${SESSION}.json`), old, old);
      linked();
      act();
      for (const file of FILES) expect(existsSync(join(elsewhere, file)), file).toBe(true);
    });
  }

  it("is not written through by a conversation's cache", () => {
    linked();
    const before = readFileSync(join(elsewhere, `${SESSION}.json`), "utf8");
    try {
      noteAdded(dataDir, S, ["b".repeat(32)]);
    } catch {
      // Unwritten is as good: nothing went through the link.
    }
    expect(readFileSync(join(elsewhere, `${SESSION}.json`), "utf8")).toBe(before);
  });
});

describe.skipIf(process.platform === "win32")("a linked folder inside it", () => {
  for (const [folder, file, what, act, none] of [
    [BRIEF_DIR, `${GID}.json`, "reading the brief", () => readBrief(dataDir, NOW), undefined],
    [BRIEF_DIR, "failed", "reading the failed note", () => briefFailedAt(dataDir, NOW), undefined],
    [CARRY_DIR, `${SESSION}.json`, "taking the carry", () => takeCarry(dataDir, S, NOW), []],
    [CARRY_DIR, `${SESSION}.json`, "dropping it", () => dropCarry(dataDir, S), undefined],
    [LATE_DIR, SESSION, "dropping a late recall", () => dropLate(dataDir, S), undefined],
  ] as const) {
    it(`${folder} is not followed to ${file} by ${what}`, () => {
      linked(folder);
      expect(act()).toEqual(none);
      expect(gone(cache(folder))).toBe(true);
      expect(existsSync(join(elsewhere, file))).toBe(true);
    });
  }
});

describe.skipIf(process.platform === "win32")("a conversation's cache that is", () => {
  const HASHES = ["c".repeat(32)];
  const text = JSON.stringify({ asked: [], lines: HASHES });
  const file = () => cache(`${SESSION}.json`);

  for (const [what, make] of [
    [
      "a link",
      () => {
        writeFileSync(elsewhere, text, { mode: 0o600 });
        symlinkSync(elsewhere, file());
      },
    ],
    ["open to others", () => writeFileSync(file(), text, { mode: 0o644 })],
    ["too large", () => writeFileSync(file(), text.padEnd(200 * 1024), { mode: 0o600 })],
    [
      "a folder",
      () => {
        mkdirSync(file(), { mode: 0o700 });
        writeFileSync(join(file(), "inner"), "x", { mode: 0o600 });
      },
    ],
  ] as const) {
    it(`${what} is read as none and replaced`, () => {
      rmSync(file());
      make();
      expect(addedBefore(dataDir, S)).toEqual([]);
      expect(gone(file())).toBe(true);
      make();
      noteAdded(dataDir, S, ["d".repeat(32)]);
      expect(addedBefore(dataDir, S)).toEqual(["d".repeat(32)]);
      if (what === "a link") expect(readFileSync(elsewhere, "utf8")).toBe(text);
    });
  }

  it("a FIFO is refused at once", () => {
    rmSync(file());
    execFileSync("mkfifo", ["-m", "600", file()]);
    // In a process of its own: a read that waits for a writer would never end.
    const { signal, stdout } = spawnSync(
      process.execPath,
      [
        "--experimental-strip-types",
        "--no-warnings",
        "--input-type=module",
        "-e",
        `import { addedBefore } from ${JSON.stringify(new URL("../src/recall.ts", import.meta.url).href)};
         console.log(JSON.stringify(addedBefore(${JSON.stringify(dataDir)}, ${JSON.stringify(SESSION)})));`,
      ],
      { encoding: "utf8", timeout: 4000 },
    );
    expect({ signal, stdout }).toEqual({ signal: null, stdout: "[]\n" });
    expect(gone(file())).toBe(true);
  });

  it("full, as recall writes it, is still read whole", () => {
    const many = Array.from({ length: MAX_CACHED }, (_, i) => i.toString(16).padStart(32, "0"));
    writeFileSync(file(), JSON.stringify({ asked: many, lines: many }), { mode: 0o600 });
    expect(addedBefore(dataDir, S)).toEqual(many);
  });
});
