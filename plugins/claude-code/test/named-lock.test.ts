// A lock under its own name. Another agent's plugin refreshes recall's grant under a lock of its
// own, so two of its hooks never spend one refresh token twice, and recall never waits on a
// sender that holds capture's lock for minutes.

import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LOCK_FILE as CORE_LOCK_FILE, takeLock as coreTakeLock } from "../src/core.ts";
import { LOCK_FILE, takeLock } from "../src/sender.ts";

let dataDir: string;

beforeEach(() => {
  dataDir = realpathSync(mkdtempSync(join(tmpdir(), "named-lock-")));
});

afterEach(() => {
  rmSync(dataDir, { recursive: true, force: true });
});

describe("a lock under its own name", () => {
  it("is held apart from the sender's", () => {
    const sender = takeLock(dataDir, Date.now());
    const recall = takeLock(dataDir, Date.now(), "recall.lock");
    expect(sender?.held()).toBe(true);
    expect(recall?.held()).toBe(true);
    expect(existsSync(join(dataDir, "recall.lock"))).toBe(true);
    expect(takeLock(dataDir, Date.now(), "recall.lock")).toBeUndefined();
    recall?.release();
    expect(existsSync(join(dataDir, "recall.lock"))).toBe(false);
    expect(existsSync(join(dataDir, LOCK_FILE))).toBe(true);
    sender?.release();
  });

  it("takes the sender's own lock when no name is given, as before", () => {
    const lock = takeLock(dataDir, Date.now());
    expect(existsSync(join(dataDir, LOCK_FILE))).toBe(true);
    lock?.release();
  });

  it("refuses a name that is not one plain file name", () => {
    for (const name of ["", ".", "..", "../recall.lock", "a/b.lock", "a\\b.lock", "x\0.lock"]) {
      expect(() => takeLock(dataDir, Date.now(), name)).toThrow("lock name");
    }
  });

  it("is part of the core's surface", () => {
    expect(coreTakeLock).toBe(takeLock);
    expect(CORE_LOCK_FILE).toBe(LOCK_FILE);
  });
});
