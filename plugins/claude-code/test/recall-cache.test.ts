// The recall cache (src/recall-cache.ts): the only files that hold memory content. Each is
// owner-only, kept per sign-in, read once where it should be, and anything odd about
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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionId } from "../src/core.ts";
import { pick, RECALL_CACHE_DIR, RECALL_LOG_LABELS, setRecall } from "../src/recall.ts";
import {
  BRIEF_DIR,
  BRIEF_TTL_MS,
  briefFailedAt,
  CARRY_DIR,
  CARRY_TTL_MS,
  clearRecallContent,
  currentGrantId,
  FORGOT_FILE,
  forgetMark,
  forgotSince,
  GRANT_ID_FILE,
  grantIdOf,
  MAX_CACHE_FILE_BYTES,
  noteBriefFailed,
  noteForget,
  noteSaysWhy,
  readBrief,
  saysWhy,
  takeCarry,
  useGrantId,
} from "../src/recall-cache.ts";
import { startOutcomeOf } from "../src/recall-hook.ts";
import { keptBrief, keptCarry, SESSION } from "./recall-fixtures.ts";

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

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "plugin-recall-cache-")));
  dataDir = join(root, "data");
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  setRecall(dataDir, true);
  const folder = join(root, "code");
  mkdirSync(folder);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const cache = (...parts: string[]): string => join(dataDir, RECALL_CACHE_DIR, ...parts);
const carryFile = (): string => cache(CARRY_DIR, `${SESSION}.json`);
const briefFile = (gid = GID): string => cache(BRIEF_DIR, `${gid}.json`);

describe("keeping lines", () => {
  it("carries lines to the next prompt once, under the sign-in that fetched them", () => {
    expect(useGrantId(dataDir, GID)).toBe(true);
    expect(keptCarry(dataDir, S, GID, LINES, NOW)).toBe(true);
    expect(takeCarry(dataDir, S, NOW + 1000)).toEqual(LINES);
    expect(existsSync(carryFile())).toBe(false);
    expect(takeCarry(dataDir, S, NOW + 2000)).toEqual([]);
  });

  // A late recall's lines can wait here over an update of the server or the plugin.
  it.each(RECALL_LOG_LABELS)(
    "still knows a carried line labelled %j as a past conversation's",
    (label) => {
      const words = `- ${label}the logo is blue [from ${"a".repeat(32)}]`;
      const empty = `- ${label}[Image #8] [from ${"b".repeat(32)}]`;
      useGrantId(dataDir, GID);
      expect(keptCarry(dataDir, S, GID, [empty, words], NOW)).toBe(true);
      expect(pick(takeCarry(dataDir, S, NOW + 1000), []).lines).toEqual([words]);
    },
  );

  it("keeps a brief per sign-in, an empty one included", () => {
    expect(keptBrief(dataDir, GID, LINES, NOW)).toBe(true);
    expect(readBrief(dataDir, NOW + 1000)).toEqual({ lines: LINES, at: NOW });
    expect(keptBrief(dataDir, GID, [], NOW + 5)).toBe(true);
    expect(readBrief(dataDir, NOW + 1000)).toEqual({ lines: [], at: NOW + 5 });
  });

  posixOnly("writes every file and folder for its owner alone", () => {
    keptBrief(dataDir, GID, LINES, NOW);
    keptCarry(dataDir, S, GID, LINES, NOW);
    noteForget(dataDir);
    for (const dir of [cache(), cache(BRIEF_DIR), cache(CARRY_DIR)]) {
      expect(statSync(dir).mode & 0o777).toBe(0o700);
    }
    for (const file of [briefFile(), carryFile(), cache(GRANT_ID_FILE), cache(FORGOT_FILE)]) {
      expect(statSync(file).mode & 0o777).toBe(0o600);
    }
  });

  it("names no folder or person in its file names, only hashes", () => {
    keptBrief(dataDir, GID, LINES, NOW);
    expect(GID).toMatch(/^[0-9a-f]{32}$/);
    expect(briefFile()).not.toContain("code");
  });
});

describe("what the sign-in's server reads", () => {
  it("is noted, cleared when the server stops saying it, and gone with the sign-in", () => {
    expect(saysWhy(dataDir)).toBe(false);
    noteSaysWhy(dataDir, true);
    expect(saysWhy(dataDir)).toBe(true);
    noteSaysWhy(dataDir, false);
    expect(saysWhy(dataDir)).toBe(false);
    noteSaysWhy(dataDir, true);
    clearRecallContent(dataDir);
    expect(saysWhy(dataDir)).toBe(false);
  });
});

describe("a failed fetch", () => {
  it("is noted, and the note goes once a brief is kept", () => {
    // The sign-in noted first: noting a new one clears what the last one left.
    useGrantId(dataDir, GID);
    noteBriefFailed(dataDir, NOW);
    expect(briefFailedAt(dataDir, NOW)).toBe(NOW);
    keptBrief(dataDir, GID, [], NOW + 1);
    expect(briefFailedAt(dataDir, NOW + 1)).toBeUndefined();
  });

  it("older than the brief kept is not what a session start says", () => {
    keptBrief(dataDir, GID, [], NOW);
    // A note the brief's write could not clear, or one written late by a slower fetch.
    noteBriefFailed(dataDir, NOW - 1);
    noteSaysWhy(dataDir, true);
    expect(startOutcomeOf(dataDir, readBrief(dataDir, NOW), 0, NOW)).toBe("empty");
    noteBriefFailed(dataDir, NOW + 1);
    expect(startOutcomeOf(dataDir, readBrief(dataDir, NOW + 1), 0, NOW + 1)).toBe("failed");
  });
});

describe("one sign-in never sees another's lines", () => {
  it("removes every kept line when a new sign-in is used", () => {
    keptBrief(dataDir, GID, LINES, NOW);
    keptCarry(dataDir, S, GID, LINES, NOW);
    expect(useGrantId(dataDir, OTHER_GID)).toBe(true);
    expect(currentGrantId(dataDir)).toBe(OTHER_GID);
    expect(existsSync(cache(BRIEF_DIR, GID))).toBe(false);
    expect(existsSync(carryFile())).toBe(false);
    expect(readBrief(dataDir, NOW)).toBeUndefined();
  });

  it("reads carried lines from another sign-in as none", () => {
    useGrantId(dataDir, GID);
    keptCarry(dataDir, S, GID, LINES, NOW);
    writeFileSync(cache(GRANT_ID_FILE), OTHER_GID, { mode: 0o600 });
    expect(takeCarry(dataDir, S, NOW)).toEqual([]);
  });
});

describe("a bad cache costs its lines, and nothing else", () => {
  it("reads carried lines past CARRY_TTL_MS, or from the future, as none", () => {
    useGrantId(dataDir, GID);
    keptCarry(dataDir, S, GID, LINES, NOW);
    expect(takeCarry(dataDir, S, NOW + CARRY_TTL_MS)).toEqual([]);
    keptCarry(dataDir, S, GID, LINES, NOW + 60_000);
    expect(takeCarry(dataDir, S, NOW)).toEqual([]);
  });

  it("reads a brief past BRIEF_TTL_MS as none, and removes it", () => {
    keptBrief(dataDir, GID, LINES, NOW);
    expect(readBrief(dataDir, NOW + BRIEF_TTL_MS)).toBeUndefined();
    expect(existsSync(briefFile())).toBe(false);
  });

  it("removes a file that is not JSON, or not the right shape", () => {
    keptBrief(dataDir, GID, LINES, NOW);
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
      expect(readBrief(dataDir, NOW)).toBeUndefined();
      expect(existsSync(briefFile())).toBe(false);
    }
  });

  it("removes a file over MAX_CACHE_FILE_BYTES unread", () => {
    keptBrief(dataDir, GID, LINES, NOW);
    // Well-formed lines, each within MAX_LINE_CHARS, so only the size can refuse it.
    const lines = Array.from({ length: 10 }, (_, i) => `- ${i} ${"x".repeat(1900)}`);
    const big = JSON.stringify({ at: NOW, lines });
    expect(big.length).toBeGreaterThan(MAX_CACHE_FILE_BYTES);
    writeFileSync(briefFile(), big, { mode: 0o600 });
    expect(readBrief(dataDir, NOW)).toBeUndefined();
    expect(existsSync(briefFile())).toBe(false);
  });

  it("cuts long lines short, so what it keeps stays readable", () => {
    useGrantId(dataDir, GID);
    const newer = `- The depot opens at nine. ${"y".repeat(3000)}`;
    expect(keptCarry(dataDir, S, GID, [newer, ...LINES], NOW)).toBe(true);
    const [first, ...rest] = takeCarry(dataDir, S, NOW);
    expect(first).toMatch(/^- The depot opens at nine\. y+…$/);
    expect(rest).toEqual(LINES);
    // Three bytes a character, and as many lines as it takes.
    const many = Array.from({ length: 40 }, (_, i) => `- ${i} ${"倉".repeat(1900)}`);
    expect(keptCarry(dataDir, S, GID, many, NOW)).toBe(true);
    expect(takeCarry(dataDir, S, NOW).length).toBeGreaterThan(10);
  });

  posixOnly("removes a file others can read, unread", () => {
    keptBrief(dataDir, GID, LINES, NOW);
    chmodSync(briefFile(), 0o644);
    expect(readBrief(dataDir, NOW)).toBeUndefined();
    expect(existsSync(briefFile())).toBe(false);
  });

  posixOnly("removes a folder others can open, with what it holds", () => {
    keptBrief(dataDir, GID, LINES, NOW);
    chmodSync(cache(BRIEF_DIR), 0o755);
    // A write checks each folder on its way down.
    expect(keptBrief(dataDir, GID, LINES, NOW)).toBe(false);
    expect(existsSync(cache(BRIEF_DIR))).toBe(false);
  });

  rootOnly("removes a file another user owns, unread", () => {
    keptBrief(dataDir, GID, LINES, NOW);
    chownSync(briefFile(), 65534, 65534);
    expect(readBrief(dataDir, NOW)).toBeUndefined();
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
    expect(keptCarry(dataDir, S, GID, LINES, NOW)).toBe(false);
    expect(existsSync(join(elsewhere, `${SESSION}.json`))).toBe(false);
    expect(() => lstatSync(cache(CARRY_DIR))).toThrow();
  });

  it("refuses a session or ID that could name a path", () => {
    useGrantId(dataDir, GID);
    expect(keptCarry(dataDir, "../x" as SessionId, GID, LINES, NOW)).toBe(false);
    expect(keptBrief(dataDir, "../x", LINES, NOW)).toBe(false);
    expect(useGrantId(dataDir, "../x")).toBe(false);
    expect(takeCarry(dataDir, "../x" as SessionId, NOW)).toEqual([]);
  });
});

describe("clearing", () => {
  it("removes every kept line and the sign-in, but not the note of a forget", () => {
    keptBrief(dataDir, GID, LINES, NOW);
    keptCarry(dataDir, S, GID, LINES, NOW);
    const mark = forgetMark(dataDir);
    noteForget(dataDir);
    clearRecallContent(dataDir);
    expect(existsSync(cache(BRIEF_DIR))).toBe(false);
    expect(existsSync(cache(CARRY_DIR))).toBe(false);
    expect(existsSync(cache(GRANT_ID_FILE))).toBe(false);
    expect(existsSync(cache(FORGOT_FILE))).toBe(true);
    expect(forgotSince(dataDir, mark)).toBe(true);
  });

  it("removes everything when recall is turned off", () => {
    keptBrief(dataDir, GID, LINES, NOW);
    keptCarry(dataDir, S, GID, LINES, NOW);
    setRecall(dataDir, false);
    expect(existsSync(cache())).toBe(false);
  });
});

describe("forgetting", () => {
  it("says whether the person forgot something since a mark was read", () => {
    const before = forgetMark(dataDir);
    expect(forgotSince(dataDir, before)).toBe(false);
    expect(forgetMark(dataDir)).toBe(before);
    noteForget(dataDir);
    expect(forgotSince(dataDir, before)).toBe(true);
    const after = forgetMark(dataDir);
    expect(forgotSince(dataDir, after)).toBe(false);
  });

  it("tells two forgets in the same millisecond apart", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      noteForget(dataDir);
      const mark = forgetMark(dataDir);
      noteForget(dataDir);
      expect(forgotSince(dataDir, mark)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("counts a mark that is gone, bad or was never read as a forget", () => {
    const gone = forgetMark(dataDir);
    rmSync(cache(FORGOT_FILE));
    expect(forgotSince(dataDir, gone)).toBe(true);
    for (const text of ["garbage", "", "NaN", "-1", "1e400", "1.5", "9".repeat(17)]) {
      const mark = forgetMark(dataDir);
      writeFileSync(cache(FORGOT_FILE), text, { mode: 0o600 });
      expect(forgotSince(dataDir, mark), text).toBe(true);
      expect(forgetMark(dataDir), text).toMatch(/^\d+\.\d{20}$/);
    }
    expect(forgotSince(dataDir, undefined)).toBe(true);
  });

  it("leaves a mark a release before reads as the time of the forget", () => {
    const start = Date.now();
    noteForget(dataDir);
    // As 0.1.6's forgotSince reads it, in a session opened before the update.
    const at = Number(readFileSync(cache(FORGOT_FILE), "utf8"));
    expect(at).toBeGreaterThanOrEqual(start);
    expect(at).toBeLessThan(Date.now() + 1);
  });

  it("reads a release before's mark, and the forget it notes next", () => {
    mkdirSync(cache(), { mode: 0o700, recursive: true });
    writeFileSync(cache(FORGOT_FILE), String(NOW), { mode: 0o600 });
    const mark = forgetMark(dataDir);
    expect(forgotSince(dataDir, mark)).toBe(false);
    writeFileSync(cache(FORGOT_FILE), String(NOW + 1), { mode: 0o600 });
    expect(forgotSince(dataDir, mark)).toBe(true);
  });

  it("shows no line a release before kept, which names no mark", () => {
    keptBrief(dataDir, GID, LINES, NOW);
    writeFileSync(briefFile(), JSON.stringify({ at: NOW, lines: LINES }), { mode: 0o600 });
    expect(readBrief(dataDir, NOW)).toBeUndefined();
  });

  it("gives no mark, and so shows nothing, where none can be written", () => {
    // Neither the cache's folder nor its parent can be made.
    const file = join(root, "a-file");
    writeFileSync(file, "x");
    const nowhere = join(file, "data");
    expect(forgetMark(nowhere)).toBeUndefined();
    expect(() => noteForget(nowhere)).not.toThrow();
  });
});
