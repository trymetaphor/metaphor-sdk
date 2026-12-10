// The lock as the plugin's release before claims took it: send.lock, the send.lock.takeover
// guard and nothing else. A sender of that release can still run beside a new one while a
// session started before the update stays open, so the tests race the two. Copied from
// src/sender.ts as it was; never change it to match the new code.

import { randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  linkSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { LOCK_FILE, LOCK_STALE_MS, type Lock } from "../src/sender.ts";

interface LockFile {
  text: string;
  ino: number;
  touched: number;
}

/** Reads the lock file at `path`, or undefined when there is none (or it is a link). */
function readLock(path: string): LockFile | undefined {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    return undefined;
  }
  try {
    const stats = fstatSync(fd);
    const text = stats.isFile() ? readFileSync(fd, "utf8") : "";
    return { text, ino: stats.ino, touched: stats.mtimeMs };
  } finally {
    closeSync(fd);
  }
}

/**
 * Makes a file at `path` holding `text`, or returns false when one is there already. The text
 * is written to a file of this sender's own first and then linked into place, so no one ever
 * reads the lock half written.
 */
function makeWith(path: string, text: string, id: string): boolean {
  const own = `${path}.${id}`;
  try {
    writeFileSync(own, text, { mode: 0o600, flag: "wx" });
    linkSync(own, path);
    return true;
  } catch {
    return false;
  } finally {
    rmSync(own, { force: true });
  }
}

/** Whether process `pid` is running. EPERM means it runs as someone else. */
function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && Reflect.get(error, "code") === "EPERM";
  }
}

/** Whether `lock` was left by a dead sender: untouched for too long, or its process gone. */
function stale(lock: LockFile, now: number): boolean {
  if (now - lock.touched > LOCK_STALE_MS) return true;
  let pid: unknown;
  try {
    const raw: unknown = JSON.parse(lock.text);
    pid = typeof raw === "object" && raw !== null ? Reflect.get(raw, "pid") : undefined;
  } catch {
    // Not a lock this sender wrote: only age can make it stale.
    return false;
  }
  return Number.isSafeInteger(pid) && typeof pid === "number" && pid > 0 && !running(pid);
}

/**
 * A takeover guard older than this was left by a sender that died while holding it, which
 * takes a crash in the few microseconds the guard is held.
 */
const GUARD_STALE_MS = 10_000;

/**
 * Removes the stale lock `seen` from `path`, one sender at a time: under a guard file made
 * like the lock, it moves the lock aside only if it is still the same file, and puts back a
 * lock that changed in the meantime. Returns false when another sender is taking it over.
 */
function removeStale(path: string, seen: LockFile, id: string): boolean {
  const guard = `${path}.takeover`;
  const left = readLock(guard);
  if (left !== undefined && Date.now() - left.touched > GUARD_STALE_MS) {
    rmSync(guard, { force: true });
  }
  if (!makeWith(guard, id, `${id}.guard`)) return false;
  const aside = `${path}.${id}.aside`;
  try {
    const current = readLock(path);
    if (current === undefined) return true;
    if (current.ino !== seen.ino || current.text !== seen.text) return false;
    renameSync(path, aside);
    // Only its owner removes a lock otherwise, so this is still `seen` unless the owner woke.
    if (readLock(aside)?.ino === seen.ino) return true;
    try {
      // A hard link puts it back only if no lock has been made since, never over one.
      linkSync(aside, path);
    } catch {
      // A new lock was made in the gap; the owner of the moved one sees it lost.
    }
    return false;
  } catch {
    return false;
  } finally {
    rmSync(aside, { force: true });
    rmSync(guard, { force: true });
  }
}

/** A lock's name: one plain file name in the data directory, never a path. */
const LOCK_NAME = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,64}$/;

/**
 * Takes the sender lock, or returns undefined when a live sender holds it. The lock is a file
 * holding a random id and this process's pid. One not touched for LOCK_STALE_MS, or whose
 * process has exited, is taken over through removeStale. `name` takes a lock of another name in
 * the same way, such as one another agent's plugin refreshes its recall grant under.
 */
export function takeOldLock(
  dataDir: string,
  now: number,
  name: string = LOCK_FILE,
): Lock | undefined {
  if (!LOCK_NAME.test(name)) throw new Error("A lock name is one plain file name.");
  const path = join(dataDir, name);
  const id = randomBytes(16).toString("hex");
  const record = JSON.stringify({ id, pid: process.pid });
  const lock: Lock = {
    held: () => readLock(path)?.text === record,
    touch(at) {
      if (lock.held()) utimesSync(path, new Date(at), new Date(at));
    },
    release() {
      // Only our own: a lock taken over as stale is another sender's now.
      if (lock.held()) rmSync(path, { force: true });
    },
  };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (makeWith(path, record, id)) {
      lock.touch(now);
      return lock.held() ? lock : undefined;
    }
    const seen = readLock(path);
    if (seen === undefined) continue;
    if (!stale(seen, now)) return undefined;
    if (!removeStale(path, seen, id)) return undefined;
  }
  return undefined;
}
