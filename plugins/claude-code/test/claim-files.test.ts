// Claim files the sender did not make, as a crash, a copy or a hand could leave them in the data
// directory. Whatever is there, taking the lock and claiming a spend never throw, and a stranger
// file never lets two in.

import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claimSpend, takeLock } from "../src/sender.ts";

const DAY = 24 * 60 * 60 * 1000;
const clock = Date.now();
const kept = async () => true;
let dataDir: string;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "claim-files-"));
});

afterEach(() => {
  rmSync(dataDir, { recursive: true, force: true });
});

/** Puts a file, or a directory, at `name`, last touched `age` ago. */
function plant(name: string, text: string, age: number, asDirectory = false): void {
  const path = join(dataDir, name);
  if (asDirectory) mkdirSync(path);
  else writeFileSync(path, text);
  utimesSync(path, new Date(clock - age), new Date(clock - age));
}

const live = JSON.stringify({ id: "other", pid: process.pid });

/** A lock left by a sender that died ten minutes ago, and the base of claims to take it over. */
function staleLock(): string {
  plant("send.lock", JSON.stringify({ id: "gone", pid: 2 ** 22 - 3 }), 10 * 60 * 1000);
  const path = join(dataDir, "send.lock");
  const key = createHash("sha256")
    .update(`${statSync(path).ino}\n${readFileSync(path, "utf8")}`)
    .digest("hex");
  return `send.lock.takeover-${key.slice(0, 32)}`;
}

const spendBase = (token: string) =>
  `refresh-${createHash("sha256").update(token).digest("hex").slice(0, 32)}`;

describe("claim files the sender did not make", () => {
  it("reads a claim numbered with leading zeros as the claim it is", async () => {
    plant(`${staleLock()}.007`, live, 0);
    expect(takeLock(dataDir, clock)).toBeUndefined();
    plant(`${spendBase("token-a")}.007`, live, 0);
    expect(await claimSpend(dataDir, "token-a", clock, kept)).toBeUndefined();
  });

  it("makes no claim past the last number it reads, and gives way once that one is pruned", async () => {
    plant(`${staleLock()}.999999999`, live, 2 * 60 * 60 * 1000);
    plant(`${spendBase("token-a")}.999999999`, live, 2 * 60 * 60 * 1000);
    expect(takeLock(dataDir, clock)).toBeUndefined();
    expect(await claimSpend(dataDir, "token-a", clock, kept)).toBeUndefined();
    expect(takeLock(dataDir, clock + DAY)?.held()).toBe(true);
    expect(await claimSpend(dataDir, "token-a", clock + DAY, kept)).toBeDefined();
  });

  it("does not throw on a directory named as an old claim", async () => {
    const base = staleLock();
    plant(`${base}.0`, "", 2 * DAY, true);
    plant(`${base}.1`, live, 2 * DAY);
    plant(`${spendBase("token-a")}.0`, "", 2 * DAY, true);
    expect(() => takeLock(dataDir, clock)).not.toThrow();
    await expect(claimSpend(dataDir, "token-a", clock, kept)).resolves.not.toThrow();
  });

  it("does not throw on a directory at the takeover guard", () => {
    staleLock();
    plant("send.lock.takeover", "", 10 * 60 * 1000, true);
    expect(() => takeLock(dataDir, clock)).not.toThrow();
  });
});
