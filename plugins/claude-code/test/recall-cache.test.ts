// The recall cache (src/recall-cache.ts): the only files that hold memory content. Each is
// owner-only, kept per sign-in and project, read once where it should be, and anything odd about
// a file costs its lines and nothing more.

import {
  chmodSync,
  chownSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionId } from "../src/core.ts";
import { RECALL_CACHE_DIR, setRecall } from "../src/recall.ts";
import {
  BRIEF_DIR,
  BRIEF_TTL_MS,
  CARRY_DIR,
  CARRY_TTL_MS,
  clearRecallContent,
  currentGrantId,
  FORGOT_FILE,
  forgotSince,
  GRANT_ID_FILE,
  grantIdOf,
  MAX_CACHE_FILE_BYTES,
  noteForget,
  projectIdOf,
  putBrief,
  putCarry,
  readBrief,
  takeCarry,
  useGrantId,
} from "../src/recall-cache.ts";
import { SESSION } from "./recall-fixtures.ts";

const NOW = 1_800_000_000_000;
const S = SESSION as SessionId;
const GID = grantIdOf({ origin: "https://mcp.example", clientId: "client-1", grantedAt: 1 });
const OTHER_GID = grantIdOf({ origin: "https://mcp.example", clientId: "client-1", grantedAt: 2 });
const LINES = [
  "- Ana prefers short answers (2026-11-02) [from m1]",
  "- The repo uses pnpm [from m2]",
];

/** POSIX owner and mode checks only exist off Windows, where the profile's ACL guards the folder. */
const posixOnly = process.platform === "win32" ? it.skip : it;
/** Only root can give a file to another user, so the owner check runs where the tests run as root. */
const rootOnly = process.platform !== "win32" && process.getuid?.() === 0 ? it : it.skip;
/** Making a link needs a privilege Windows grants only to some accounts. */
const linksOnly = process.platform === "win32" ? it.skip : it;

let root: string;
let dataDir: string;
let project: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "plugin-recall-cache-")));
  dataDir = join(root, "data");
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  setRecall(dataDir, true);
  const folder = join(root, "code");
  mkdirSync(folder);
  project = projectIdOf(folder);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const cache = (...parts: string[]): string => join(dataDir, RECALL_CACHE_DIR, ...parts);
const carryFile = (): string => cache(CARRY_DIR, `${SESSION}.json`);
const briefFile = (gid = GID): string => cache(BRIEF_DIR, gid, `${project}.json`);

describe("keeping lines", () => {
  it("carries lines to the next prompt once, under the sign-in that fetched them", () => {
    expect(useGrantId(dataDir, GID)).toBe(true);
    expect(putCarry(dataDir, S, GID, LINES, NOW)).toBe(true);
    expect(takeCarry(dataDir, S, NOW + 1000)).toEqual(LINES);
    expect(existsSync(carryFile())).toBe(false);
    expect(takeCarry(dataDir, S, NOW + 2000)).toEqual([]);
  });

  it("keeps a brief per sign-in and project, an empty one included", () => {
    expect(putBrief(dataDir, GID, project, LINES, NOW)).toBe(true);
    expect(readBrief(dataDir, project, NOW + 1000)).toEqual({ lines: LINES, at: NOW });
    expect(putBrief(dataDir, GID, project, [], NOW + 5)).toBe(true);
    expect(readBrief(dataDir, project, NOW + 1000)).toEqual({ lines: [], at: NOW + 5 });
  });

  posixOnly("writes every file and folder for its owner alone", () => {
    putBrief(dataDir, GID, project, LINES, NOW);
    putCarry(dataDir, S, GID, LINES, NOW);
    noteForget(dataDir, NOW);
    for (const dir of [cache(), cache(BRIEF_DIR), cache(BRIEF_DIR, GID), cache(CARRY_DIR)]) {
      expect(statSync(dir).mode & 0o777).toBe(0o700);
    }
    for (const file of [briefFile(), carryFile(), cache(GRANT_ID_FILE), cache(FORGOT_FILE)]) {
      expect(statSync(file).mode & 0o777).toBe(0o600);
    }
  });

  it("names no folder or person in its file names, only hashes", () => {
    putBrief(dataDir, GID, project, LINES, NOW);
    expect(project).toMatch(/^[0-9a-f]{32}$/);
    expect(GID).toMatch(/^[0-9a-f]{32}$/);
    expect(briefFile()).not.toContain("code");
  });
});

describe("one sign-in never sees another's lines", () => {
  it("removes every kept line when a new sign-in is used", () => {
    putBrief(dataDir, GID, project, LINES, NOW);
    putCarry(dataDir, S, GID, LINES, NOW);
    expect(useGrantId(dataDir, OTHER_GID)).toBe(true);
    expect(currentGrantId(dataDir)).toBe(OTHER_GID);
    expect(existsSync(cache(BRIEF_DIR, GID))).toBe(false);
    expect(existsSync(carryFile())).toBe(false);
    expect(readBrief(dataDir, project, NOW)).toBeUndefined();
  });

  it("reads carried lines from another sign-in as none", () => {
    useGrantId(dataDir, GID);
    putCarry(dataDir, S, GID, LINES, NOW);
    writeFileSync(cache(GRANT_ID_FILE), OTHER_GID, { mode: 0o600 });
    expect(takeCarry(dataDir, S, NOW)).toEqual([]);
  });
});

describe("a bad cache costs its lines, and nothing else", () => {
  it("reads carried lines past CARRY_TTL_MS, or from the future, as none", () => {
    useGrantId(dataDir, GID);
    putCarry(dataDir, S, GID, LINES, NOW);
    expect(takeCarry(dataDir, S, NOW + CARRY_TTL_MS)).toEqual([]);
    putCarry(dataDir, S, GID, LINES, NOW + 60_000);
    expect(takeCarry(dataDir, S, NOW)).toEqual([]);
  });

  it("reads a brief past BRIEF_TTL_MS as none, and removes it", () => {
    putBrief(dataDir, GID, project, LINES, NOW);
    expect(readBrief(dataDir, project, NOW + BRIEF_TTL_MS)).toBeUndefined();
    expect(existsSync(briefFile())).toBe(false);
  });

  it("removes a file that is not JSON, or not the right shape", () => {
    putBrief(dataDir, GID, project, LINES, NOW);
    for (const text of [
      "not json",
      "[]",
      JSON.stringify({ at: NOW, lines: "- one" }),
      JSON.stringify({ at: NOW, lines: ["no dash"] }),
      JSON.stringify({ at: NOW, lines: [1] }),
      JSON.stringify({ at: "now", lines: LINES }),
      JSON.stringify({ at: NOW, lines: Array.from({ length: 41 }, (_, i) => `- ${i}`) }),
    ]) {
      writeFileSync(briefFile(), text, { mode: 0o600 });
      expect(readBrief(dataDir, project, NOW)).toBeUndefined();
      expect(existsSync(briefFile())).toBe(false);
    }
  });

  it("removes a file over MAX_CACHE_FILE_BYTES unread", () => {
    putBrief(dataDir, GID, project, LINES, NOW);
    // Well-formed lines, each within MAX_LINE_CHARS, so only the size can refuse it.
    const lines = Array.from({ length: 10 }, (_, i) => `- ${i} ${"x".repeat(1900)}`);
    const big = JSON.stringify({ at: NOW, lines });
    expect(big.length).toBeGreaterThan(MAX_CACHE_FILE_BYTES);
    writeFileSync(briefFile(), big, { mode: 0o600 });
    expect(readBrief(dataDir, project, NOW)).toBeUndefined();
    expect(existsSync(briefFile())).toBe(false);
  });

  it("drops what would make a file too large rather than write it", () => {
    useGrantId(dataDir, GID);
    const long = Array.from({ length: 40 }, (_, i) => `- ${i} ${"y".repeat(1900)}`);
    expect(putCarry(dataDir, S, GID, long, NOW)).toBe(false);
    expect(existsSync(carryFile())).toBe(false);
  });

  posixOnly("removes a file others can read, unread", () => {
    putBrief(dataDir, GID, project, LINES, NOW);
    chmodSync(briefFile(), 0o644);
    expect(readBrief(dataDir, project, NOW)).toBeUndefined();
    expect(existsSync(briefFile())).toBe(false);
  });

  posixOnly("removes a folder others can open, with what it holds", () => {
    putBrief(dataDir, GID, project, LINES, NOW);
    chmodSync(cache(BRIEF_DIR, GID), 0o755);
    // A write checks each folder on its way down.
    expect(putBrief(dataDir, GID, project, LINES, NOW)).toBe(false);
    expect(existsSync(cache(BRIEF_DIR, GID))).toBe(false);
  });

  rootOnly("removes a file another user owns, unread", () => {
    putBrief(dataDir, GID, project, LINES, NOW);
    chownSync(briefFile(), 65534, 65534);
    expect(readBrief(dataDir, project, NOW)).toBeUndefined();
  });

  linksOnly("never follows a link in place of a file, and removes it", () => {
    useGrantId(dataDir, GID);
    const elsewhere = join(root, "elsewhere.json");
    writeFileSync(elsewhere, JSON.stringify({ gid: GID, at: NOW, lines: LINES }), { mode: 0o600 });
    mkdirSync(cache(CARRY_DIR), { mode: 0o700 });
    symlinkSync(elsewhere, carryFile());
    expect(takeCarry(dataDir, S, NOW)).toEqual([]);
    expect(existsSync(carryFile())).toBe(false);
    expect(readFileSync(elsewhere, "utf8")).toContain("Ana");
  });

  linksOnly("never writes through a linked folder, and removes the link", () => {
    useGrantId(dataDir, GID);
    const elsewhere = join(root, "elsewhere");
    mkdirSync(elsewhere, { mode: 0o700 });
    symlinkSync(elsewhere, cache(CARRY_DIR));
    expect(putCarry(dataDir, S, GID, LINES, NOW)).toBe(false);
    expect(existsSync(join(elsewhere, `${SESSION}.json`))).toBe(false);
    expect(() => lstatSync(cache(CARRY_DIR))).toThrow();
  });

  it("refuses a session or ID that could name a path", () => {
    useGrantId(dataDir, GID);
    expect(putCarry(dataDir, "../x" as SessionId, GID, LINES, NOW)).toBe(false);
    expect(putBrief(dataDir, GID, "../x", LINES, NOW)).toBe(false);
    expect(useGrantId(dataDir, "../x")).toBe(false);
    expect(takeCarry(dataDir, "../x" as SessionId, NOW)).toEqual([]);
  });
});

describe("clearing", () => {
  it("removes every kept line and the sign-in, but not the note of a forget", () => {
    putBrief(dataDir, GID, project, LINES, NOW);
    putCarry(dataDir, S, GID, LINES, NOW);
    noteForget(dataDir, NOW);
    clearRecallContent(dataDir);
    expect(existsSync(cache(BRIEF_DIR))).toBe(false);
    expect(existsSync(cache(CARRY_DIR))).toBe(false);
    expect(existsSync(cache(GRANT_ID_FILE))).toBe(false);
    expect(forgotSince(dataDir, NOW)).toBe(true);
  });

  it("removes everything when recall is turned off", () => {
    putBrief(dataDir, GID, project, LINES, NOW);
    putCarry(dataDir, S, GID, LINES, NOW);
    setRecall(dataDir, false);
    expect(existsSync(cache())).toBe(false);
  });
});

describe("forgetting", () => {
  it("says whether the person forgot something since a time", () => {
    expect(forgotSince(dataDir, NOW)).toBe(false);
    noteForget(dataDir, NOW);
    expect(forgotSince(dataDir, NOW - 1)).toBe(true);
    expect(forgotSince(dataDir, NOW)).toBe(true);
    expect(forgotSince(dataDir, NOW + 1)).toBe(false);
  });

  it("counts a note it can't read as a forget, so a bad file never keeps a line", () => {
    noteForget(dataDir, NOW);
    writeFileSync(cache(FORGOT_FILE), "garbage", { mode: 0o600 });
    expect(forgotSince(dataDir, NOW + 1000)).toBe(true);
  });
});
