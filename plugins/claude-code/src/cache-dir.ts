// The folder recall keeps its cache in (recall-cache.ts, recall.ts), and the one way in: every
// read, write and delete first checks each folder from the cache's down to the file's own. Each
// must be a real folder of this user's, open to them alone. A link would send a read, or a
// delete, to files the person never chose, so a folder that fails is removed, never followed.
// On Windows only the link check applies (recall-cache.ts).

import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";

export const RECALL_CACHE_DIR = "recall-cache";

/** Whether this platform has POSIX owners and modes to check. */
export const posix = (platform: NodeJS.Platform): boolean => platform !== "win32";

/** Removes `path` whatever it is, link or folder, and never throws. A link's target stays. */
export function discard(path: string): void {
  try {
    // First, as it needs no file descriptor: rmSync opens the path's folder, and fails with none
    // left.
    unlinkSync(path);
    return;
  } catch {
    // A folder, or nothing there: rmSync takes both.
  }
  try {
    rmSync(path, { recursive: true, force: true });
  } catch {
    // Left for the next clear: reading it again fails the same checks.
  }
}

/** Whether `path` is a real folder of this user's, open to them alone. Removes anything else. */
function safeDir(path: string, platform: NodeJS.Platform): boolean {
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(path);
  } catch {
    return false;
  }
  const ok =
    stat.isDirectory() &&
    (!posix(platform) ||
      ((process.getuid === undefined || stat.uid === process.getuid()) &&
        (stat.mode & 0o077) === 0));
  if (!ok) discard(path);
  return ok;
}

/** The folder `parts` down from the cache's, each on the way checked, or undefined. Makes none. */
export function cacheDir(
  dataDir: string,
  parts: readonly string[] = [],
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  let path = join(dataDir, RECALL_CACHE_DIR);
  if (!safeDir(path, platform)) return undefined;
  for (const part of parts) {
    path = join(path, part);
    if (!safeDir(path, platform)) return undefined;
  }
  return path;
}

/** Makes the folders from the cache's down to `parts`, each checked, or returns undefined. */
export function madeCacheDir(
  dataDir: string,
  parts: readonly string[] = [],
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  let path = join(dataDir, RECALL_CACHE_DIR);
  for (const part of ["", ...parts]) {
    if (part !== "") path = join(path, part);
    try {
      mkdirSync(path, { mode: 0o700 });
    } catch (error) {
      const code = error instanceof Error ? Reflect.get(error, "code") : undefined;
      if (code === "ENOENT") {
        try {
          mkdirSync(path, { recursive: true, mode: 0o700 });
        } catch {
          return undefined;
        }
      } else if (code !== "EEXIST") return undefined;
    }
    if (!safeDir(path, platform)) return undefined;
  }
  return path;
}

/** Removes `name` from the folder `parts` down from the cache's, following no link to it. */
export function discardCached(
  dataDir: string,
  parts: readonly string[],
  name: string,
  platform: NodeJS.Platform = process.platform,
): void {
  const dir = cacheDir(dataDir, parts, platform);
  if (dir !== undefined) discard(join(dir, name));
}

/**
 * The text of the file at `path` when it is a plain file of this user's, readable by them alone
 * and at most `maxBytes`. Anything else is removed, and so is a file that fails to open, unless no
 * file descriptor is left. Then it stays, as does one that opens and can't be read, though a caller
 * may remove either (readBrief). Its folder must be checked first (cacheDir).
 */
export function readChecked(
  path: string,
  maxBytes: number,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  let fd: number;
  try {
    // O_NOFOLLOW refuses a link, which could point the read at a file the person didn't choose.
    // Windows has no such flag; the lstat below refuses links there.
    // O_NONBLOCK opens a FIFO at once, for the checks below to refuse, instead of waiting for a
    // writer and hanging the hook.
    fd = openSync(
      path,
      constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0),
    );
  } catch (error) {
    const code = error instanceof Error ? Reflect.get(error, "code") : undefined;
    // With no file descriptor left the file may be good, so it stays: 0.1.6 would read a forget
    // mark removed here as nothing forgotten.
    if (code !== "ENOENT" && code !== "EMFILE" && code !== "ENFILE") discard(path);
    return undefined;
  }
  let ok: boolean;
  let text: string | undefined;
  try {
    const stat = fstatSync(fd);
    ok =
      stat.isFile() &&
      !lstatSync(path).isSymbolicLink() &&
      stat.size <= maxBytes &&
      (!posix(platform) ||
        ((process.getuid === undefined || stat.uid === process.getuid()) &&
          (stat.mode & 0o077) === 0));
    if (ok) text = readFileSync(fd, "utf8");
  } catch {
    // It failed no check, only the read, so it may be a good mark too and stays.
    return undefined;
  } finally {
    closeSync(fd);
  }
  if (!ok) discard(path);
  return text;
}
