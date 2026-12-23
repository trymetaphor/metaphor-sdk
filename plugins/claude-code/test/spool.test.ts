import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type TurnKey, uuidV5 } from "../src/keys.ts";
import {
  answeredCounts,
  COUNTS_FILE,
  clearSentCounts,
  count,
  deleteSpool,
  FROZEN_COUNTS_FILE,
  MAX_SPOOL_AGE_MS,
  MAX_SPOOL_BYTES,
  MAX_SPOOL_TURNS,
  pendingCounts,
  SENDING_SUFFIX,
  SPOOL_DIR,
  type SpooledTurn,
  spool,
  spooled,
  takeCounts,
} from "../src/spool.ts";

let dataDir: string;
const NOW = Date.now();

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "capture-spool-"));
});

afterEach(() => {
  rmSync(dataDir, { recursive: true, force: true });
});

const keyOf = (n: number) => uuidV5("ac2bdbcb-4648-46d3-b3a9-13203c55fa9d", `t${n}`) as TurnKey;

const turn = (n: number, text = `turn ${n}`, at = NOW + n): SpooledTurn => ({
  key: keyOf(n),
  role: n % 2 === 0 ? "user" : "assistant",
  text,
  at,
});

const [K1, K2, K3] = [keyOf(1), keyOf(2), keyOf(3)];

const spoolFiles = () => readdirSync(join(dataDir, SPOOL_DIR));
const dropped = () => pendingCounts(dataDir).spool_dropped ?? 0;

/** Writes `n` spooled turns straight to disk, each `modified` ms apart, oldest first. */
function fill(n: number, size: number, start = NOW - n): void {
  mkdirSync(join(dataDir, SPOOL_DIR), { recursive: true, mode: 0o700 });
  for (let i = 0; i < n; i += 1) {
    const value = turn(1_000_000 + i, "x".repeat(size), start + i);
    const path = join(dataDir, SPOOL_DIR, `${value.key}.json`);
    writeFileSync(path, JSON.stringify(value), { mode: 0o600 });
    utimesSync(path, (start + i) / 1000, (start + i) / 1000);
  }
}

describe("the spool on disk", () => {
  it("writes each turn as a 0600 file in a 0700 directory", () => {
    spool(dataDir, turn(1));
    expect(statSync(join(dataDir, SPOOL_DIR)).mode & 0o777).toBe(0o700);
    for (const name of spoolFiles()) {
      expect(statSync(join(dataDir, SPOOL_DIR, name)).mode & 0o777).toBe(0o600);
    }
    count(dataDir, "skipped_paused");
    expect(statSync(join(dataDir, COUNTS_FILE)).mode & 0o777).toBe(0o600);
  });

  it("leaves no temporary file behind", () => {
    spool(dataDir, turn(1));
    spool(dataDir, turn(2));
    expect(spoolFiles().sort()).toEqual([`${keyOf(1)}.json`, `${keyOf(2)}.json`].sort());
  });

  it("keeps one file per key, the latest text winning", () => {
    spool(dataDir, turn(1, "first"));
    spool(dataDir, turn(1, "second"));
    expect(spooled(dataDir).map((t) => t.text)).toEqual(["second"]);
  });

  it("lists turns oldest first, a prompt before its reply", () => {
    spool(dataDir, { ...turn(3), at: NOW, role: "assistant" });
    spool(dataDir, { ...turn(2), at: NOW, role: "user" });
    spool(dataDir, { ...turn(1), at: NOW - 5 });
    expect(spooled(dataDir).map((t) => t.key)).toEqual([keyOf(1), keyOf(2), keyOf(3)]);
  });

  it("removes a file that is not a whole turn", () => {
    spool(dataDir, turn(1));
    writeFileSync(join(dataDir, SPOOL_DIR, `${keyOf(9)}.json`), '{"key": "trunc');
    expect(spooled(dataDir).map((t) => t.key)).toEqual([keyOf(1)]);
    expect(spoolFiles()).toEqual([`${keyOf(1)}.json`]);
  });
});

describe("the spool's caps", () => {
  it("holds at most MAX_SPOOL_TURNS turns, dropping the oldest and counting each", () => {
    fill(MAX_SPOOL_TURNS, 10);
    spool(dataDir, turn(1));
    expect(spoolFiles()).toHaveLength(MAX_SPOOL_TURNS);
    expect(spoolFiles()).toContain(`${keyOf(1)}.json`);
    expect(spoolFiles()).not.toContain(`${keyOf(1_000_000)}.json`);
    expect(dropped()).toBe(1);
  });

  it("holds at most MAX_SPOOL_BYTES", () => {
    const size = 1024 * 1024;
    fill(10, size);
    spool(dataDir, turn(1, "y".repeat(size)));
    const total = spoolFiles().reduce(
      (sum, name) => sum + statSync(join(dataDir, SPOOL_DIR, name)).size,
      0,
    );
    expect(total).toBeLessThanOrEqual(MAX_SPOOL_BYTES);
    expect(spoolFiles()).toContain(`${keyOf(1)}.json`);
    expect(dropped()).toBeGreaterThanOrEqual(1);
  });

  it("drops turns older than MAX_SPOOL_AGE_MS", () => {
    fill(3, 10, NOW - MAX_SPOOL_AGE_MS - 10_000);
    spool(dataDir, turn(1));
    expect(spoolFiles()).toEqual([`${keyOf(1)}.json`]);
    expect(dropped()).toBe(3);
  });

  it("clears a stale temporary file a killed run left", () => {
    mkdirSync(join(dataDir, SPOOL_DIR), { recursive: true });
    const temp = join(dataDir, SPOOL_DIR, ".deadbeef.tmp");
    writeFileSync(temp, '{"partial');
    utimesSync(temp, (NOW - 120_000) / 1000, (NOW - 120_000) / 1000);
    spool(dataDir, turn(1));
    expect(spoolFiles()).toEqual([`${keyOf(1)}.json`]);
  });
});

describe("counts", () => {
  it("adds up across hooks, and sends unanswered counts again as they were", () => {
    count(dataDir, "skipped_paused");
    count(dataDir, "skipped_paused");
    expect(takeCounts(dataDir, [K1])).toEqual({ skipped_paused: 2, anchor: K1 });
    count(dataDir, "skipped_denied");
    // No answer yet: the same counts and anchor, and the new count waits.
    expect(takeCounts(dataDir, [K1, K2])).toEqual({ skipped_paused: 2, anchor: K1 });
    expect(pendingCounts(dataDir)).toEqual({ skipped_paused: 2, skipped_denied: 1 });
    clearSentCounts(dataDir);
    expect(takeCounts(dataDir, [K2])).toEqual({ skipped_denied: 1, anchor: K2 });
  });

  it("holds frozen counts while their anchor is spooled outside the batch", () => {
    count(dataDir, "retries");
    expect(takeCounts(dataDir, [K1], [K1, K2, K3])).toEqual({ retries: 1, anchor: K1 });
    count(dataDir, "skipped_paused");
    expect(takeCounts(dataDir, [K2, K3], [K1, K2, K3])).toEqual({});
    expect(takeCounts(dataDir, [K1], [K1])).toEqual({ retries: 1, anchor: K1 });
  });

  it("drops frozen counts once their anchor leaves the spool, never moving them", () => {
    count(dataDir, "retries");
    expect(takeCounts(dataDir, [K1])).toEqual({ retries: 1, anchor: K1 });
    count(dataDir, "skipped_paused");
    // K1 may have been kept with its counts, so they never ride with another turn.
    expect(takeCounts(dataDir, [K2, K3])).toEqual({ skipped_paused: 1, anchor: K3 });
    expect(takeCounts(dataDir, [K2, K3])).toEqual({ skipped_paused: 1, anchor: K3 });
  });

  it("takes the place of a directory at the frozen path", () => {
    mkdirSync(join(dataDir, FROZEN_COUNTS_FILE));
    count(dataDir, "retries");
    expect(takeCounts(dataDir, [K1])).toEqual({ retries: 1, anchor: K1 });
    expect(takeCounts(dataDir, [K1])).toEqual({ retries: 1, anchor: K1 });
  });

  it("sums the unanswered counts a plugin before anchors left, and sends them once", () => {
    writeFileSync(join(dataDir, `counts.0123456789abcdef${SENDING_SUFFIX}`), "retries\nretries\n");
    count(dataDir, "retries");
    expect(takeCounts(dataDir, [K1])).toEqual({ retries: 3, anchor: K1 });
    expect(takeCounts(dataDir, [K1])).toEqual({ retries: 3, anchor: K1 });
    expect(readdirSync(dataDir).filter((name) => name.endsWith(SENDING_SUFFIX))).toEqual([
      FROZEN_COUNTS_FILE,
    ]);
  });

  it("anchors only on a turn not sent since the last answer, and keeps counts that wait", () => {
    // Sent with no counts, and no answer: the server may have kept K1 and K2 already.
    expect(takeCounts(dataDir, [K1, K2])).toEqual({});
    count(dataDir, "retries");
    expect(takeCounts(dataDir, [K1, K2])).toEqual({});
    expect(takeCounts(dataDir, [K1, K2, K3])).toEqual({ retries: 1, anchor: K3 });
    // A 200 for a send that offered no counts keeps them for the next.
    clearSentCounts(dataDir);
    count(dataDir, "retries");
    expect(takeCounts(dataDir, [K1])).toEqual({ retries: 1, anchor: K1 });
    count(dataDir, "skipped_paused");
    // K1 is still spooled, so its counts wait for it; a 200 for K2 alone keeps them, anchored.
    expect(takeCounts(dataDir, [K2], [K1, K2])).toEqual({});
    answeredCounts(dataDir, false);
    expect(takeCounts(dataDir, [K1])).toEqual({ retries: 1, anchor: K1 });
    answeredCounts(dataDir, true);
    expect(takeCounts(dataDir, [K3])).toEqual({ skipped_paused: 1, anchor: K3 });
  });

  it("reads a frozen file that is not JSON, or a symlink, as no frozen counts", () => {
    writeFileSync(join(dataDir, FROZEN_COUNTS_FILE), "not json");
    count(dataDir, "retries");
    expect(takeCounts(dataDir, [K1])).toEqual({ retries: 1, anchor: K1 });
    clearSentCounts(dataDir);
    const target = join(dataDir, "elsewhere.json");
    writeFileSync(target, JSON.stringify({ anchor: K1, counts: { retries: 9 } }));
    symlinkSync(target, join(dataDir, FROZEN_COUNTS_FILE));
    expect(pendingCounts(dataDir)).toEqual({});
  });

  it("refuses a counts.log that is a symlink, and writes nothing through it", () => {
    const target = join(dataDir, "elsewhere.txt");
    writeFileSync(target, "");
    symlinkSync(target, join(dataDir, COUNTS_FILE));
    expect(() => count(dataDir, "skipped_paused")).toThrow();
    expect(readFileSync(target, "utf8")).toBe("");
  });

  it("ignores a line it doesn't know", () => {
    writeFileSync(join(dataDir, COUNTS_FILE), "skipped_paused\nsomething else\n");
    expect(takeCounts(dataDir)).toEqual({ skipped_paused: 1 });
  });
});

describe("deleting", () => {
  it("removes the spool and every count", () => {
    spool(dataDir, turn(1));
    count(dataDir, "skipped_paused");
    takeCounts(dataDir);
    count(dataDir, "skipped_denied");
    deleteSpool(dataDir);
    expect(readdirSync(dataDir)).toEqual([]);
  });

  it("is safe to run twice, and on a directory that doesn't exist", () => {
    deleteSpool(dataDir);
    deleteSpool(dataDir);
    deleteSpool(join(dataDir, "missing"));
    expect(readdirSync(dataDir)).toEqual([]);
  });

  it("keeps the controls file", () => {
    writeFileSync(join(dataDir, "capture.json"), '{"on": false}');
    spool(dataDir, turn(1));
    deleteSpool(dataDir);
    expect(readdirSync(dataDir)).toEqual(["capture.json"]);
    expect(readFileSync(join(dataDir, "capture.json"), "utf8")).toBe('{"on": false}');
  });
});

describe("a turn's pasted parts", () => {
  const file = () => join(dataDir, SPOOL_DIR, spoolFiles()[0] ?? "");

  it("are read back as they were kept, an empty list too", () => {
    for (const pasted of [[], [{ from: 0, to: 4 }]]) {
      spool(dataDir, { ...turn(2), pasted });
      expect(spooled(dataDir).map((kept) => kept.pasted)).toEqual([pasted]);
    }
  });

  it("are left out when the file holds parts the server would refuse, and the turn stays", () => {
    spool(dataDir, { ...turn(2), pasted: [{ from: 0, to: 4 }] });
    const raw = JSON.parse(readFileSync(file(), "utf8"));
    for (const pasted of [[{ from: 0, to: 99 }], [{ from: 3, to: 3 }], "all", [{ from: 0 }]]) {
      writeFileSync(file(), JSON.stringify({ ...raw, pasted }));
      expect(spooled(dataDir)).toEqual([turn(2)]);
    }
  });

  it("are left out of a reply", () => {
    spool(dataDir, { ...turn(1), pasted: [] });
    expect(spooled(dataDir)).toEqual([turn(1)]);
  });
});
