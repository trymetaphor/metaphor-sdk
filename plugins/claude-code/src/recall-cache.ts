// What recall keeps between hooks that holds memory content: lines a late recall brought back
// for the session's next prompt ("carry"), and the brief a session starts with. Both sit in the
// conversation cache's folder, so turning recall off removes them with it.
//
//   recall-cache/grant-id                    which sign-in the files below were fetched with
//   recall-cache/carry/<session>.json        {gid, at, lines}: read once, then deleted
//   recall-cache/brief/<gid>.json            {at, lines}: the sign-in's brief, for every project
//   recall-cache/brief/failed                {at}: when the last brief fetch failed
//   recall-cache/says-why                    the server reads why a session start added nothing
//   recall-cache/late/<session>              the token of the session's one late recall
//   recall-cache/late/<session>.turn         the prompt hook's word on the session's last prompt
//   recall-cache/forgot-at                   when the person last forgot something here
//   recall-cache/hooks/runs.log              counts of the hooks' runs, no content (hook-stats.ts)
//
// A file is read only when it is a plain file of this user's, readable by them alone, small,
// in date and of the right shape. Anything else is deleted and read as nothing, so a bad cache
// can only cost a prompt its recalled lines. On Windows there is no POSIX owner or mode to read:
// the data folder sits in the person's profile, which its ACL keeps to them, so only the link,
// size, date and shape checks apply there.

import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import type { Grant, SessionId } from "./core.ts";
import { RECALL_CACHE_DIR, writeWhole } from "./recall.ts";

export const GRANT_ID_FILE = "grant-id";
export const CARRY_DIR = "carry";
export const BRIEF_DIR = "brief";
export const LATE_DIR = "late";
export const FORGOT_FILE = "forgot-at";
export const HOOKS_DIR = "hooks";
export const BRIEF_FAILED_FILE = "failed";
export const SAYS_WHY_FILE = "says-why";

/** How long a late recall's lines wait for the next prompt. Older ones no longer bear on it. */
export const CARRY_TTL_MS = 10 * 60 * 1000;
/** How long a brief is shown without a newer one. The refresher replaces it each session. */
export const BRIEF_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** The largest cache file read. A recall block is at most 1,600 characters. */
export const MAX_CACHE_FILE_BYTES = 16 * 1024;
/** The most lines a cache file may hold, and the longest line. */
export const MAX_CACHED_LINES = 40;
export const MAX_LINE_CHARS = 2000;

const ID = /^[0-9a-f]{32}$/;
const SESSION = /^[A-Za-z0-9_-]{1,128}$/;

/** Whether this platform has POSIX owners and modes to check. */
const posix = (platform: NodeJS.Platform): boolean => platform !== "win32";

const digest = (text: string): string =>
  createHash("sha256").update(text, "utf8").digest("hex").slice(0, 32);

/**
 * The ID of the sign-in `grant` is: the same through every refresh of it, new with each sign-in.
 * It names no person; the server's account and space stand behind the sign-in.
 */
export function grantIdOf(grant: Pick<Grant, "origin" | "clientId" | "grantedAt">): string {
  return digest(`${grant.origin}\n${grant.clientId}\n${grant.grantedAt}`);
}

// --- Reading and writing safely ------------------------------------------------------------

/** Removes `path` whatever it is, link or folder, and never throws. */
function discard(path: string): void {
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

/** Makes the folders from the cache's down to `parts`, each checked, or returns undefined. */
function dirOf(
  dataDir: string,
  parts: readonly string[],
  platform: NodeJS.Platform,
): string | undefined {
  let path = join(dataDir, RECALL_CACHE_DIR);
  for (const part of ["", ...parts]) {
    if (part !== "") path = join(path, part);
    try {
      mkdirSync(path, { mode: 0o700 });
    } catch (error) {
      const code = error instanceof Error ? Reflect.get(error, "code") : undefined;
      if (code === "ENOENT") mkdirSync(path, { recursive: true, mode: 0o700 });
      else if (code !== "EEXIST") return undefined;
    }
    if (!safeDir(path, platform)) return undefined;
  }
  return path;
}

/** The text of the file at `path` when it passes every check; otherwise it is removed. */
function readSafe(path: string, platform: NodeJS.Platform): string | undefined {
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
    if (code !== "ENOENT") discard(path);
    return undefined;
  }
  let text: string | undefined;
  try {
    const stat = fstatSync(fd);
    const ok =
      stat.isFile() &&
      !lstatSync(path).isSymbolicLink() &&
      stat.size <= MAX_CACHE_FILE_BYTES &&
      (!posix(platform) ||
        ((process.getuid === undefined || stat.uid === process.getuid()) &&
          (stat.mode & 0o077) === 0));
    if (ok) text = readFileSync(fd, "utf8");
  } catch {
    text = undefined;
  } finally {
    closeSync(fd);
  }
  if (text === undefined) discard(path);
  return text;
}

/** Writes `value` to `name` in `dir` whole, owner-only. False when it could not be written. */
function writeSafe(dir: string, name: string, value: unknown): boolean {
  const text = JSON.stringify(value);
  if (Buffer.byteLength(text, "utf8") > MAX_CACHE_FILE_BYTES) return false;
  try {
    writeWhole(join(dir, name), text);
    return true;
  } catch {
    return false;
  }
}

/** The memory lines in `raw`, or undefined when it is not a list of them within the limits. */
function linesIn(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw) || raw.length > MAX_CACHED_LINES) return undefined;
  const lines: string[] = [];
  for (const each of raw) {
    if (typeof each !== "string" || !each.startsWith("- ") || each.length > MAX_LINE_CHARS) {
      return undefined;
    }
    lines.push(each);
  }
  return lines;
}

/** Parses `text` as an object, or undefined. */
function objectOf(text: string | undefined): object | undefined {
  if (text === undefined) return undefined;
  try {
    const raw: unknown = JSON.parse(text);
    return typeof raw === "object" && raw !== null && !Array.isArray(raw) ? raw : undefined;
  } catch {
    return undefined;
  }
}

/** Whether `at` is a time in the last `ttl` milliseconds before `now`. */
function inDate(at: unknown, now: number, ttl: number): boolean {
  return typeof at === "number" && Number.isFinite(at) && at <= now && now - at < ttl;
}

// --- The sign-in the files belong to -------------------------------------------------------

/** The sign-in the cached lines were fetched with, or undefined when none is noted. */
export function currentGrantId(
  dataDir: string,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const path = join(dataDir, RECALL_CACHE_DIR, GRANT_ID_FILE);
  const text = readSafe(path, platform)?.trim();
  if (text === undefined) return undefined;
  if (ID.test(text)) return text;
  discard(path);
  return undefined;
}

/**
 * Notes `gid` as the sign-in the cache serves. A different one first removes every line kept
 * for the last, so one sign-in never sees what another fetched.
 */
export function useGrantId(
  dataDir: string,
  gid: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!ID.test(gid)) return false;
  if (currentGrantId(dataDir, platform) === gid) return true;
  clearRecallContent(dataDir);
  const dir = dirOf(dataDir, [], platform);
  return dir !== undefined && writeCacheText(dir, GRANT_ID_FILE, gid);
}

/**
 * Notes `gid` as the sign-in the cache serves only when none is noted: for a sign-in a release
 * before left un-noted, so its lines are kept again without a new `recall allow`. The caller has
 * just read that sign-in from the store. Moving the cache from one sign-in to another stays with
 * `recall allow` (useGrantId): the note is linked into place whole, so a sign-in noted first,
 * even a moment before, is never replaced (EEXIST), and one noted after clears this one
 * (useGrantId). True when the cache serves `gid` after the call.
 */
export function noteFirstGrantId(
  dataDir: string,
  gid: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!ID.test(gid)) return false;
  const noted = currentGrantId(dataDir, platform);
  if (noted !== undefined) return noted === gid;
  const dir = dirOf(dataDir, [], platform);
  if (dir === undefined) return false;
  const temp = `${GRANT_ID_FILE}.${randomBytes(6).toString("hex")}.tmp`;
  if (!writeCacheText(dir, temp, gid)) return false;
  try {
    linkSync(join(dir, temp), join(dir, GRANT_ID_FILE));
  } catch {
    // Noted by another process since: only a sign-in already noted stays.
  } finally {
    discard(join(dir, temp));
  }
  return currentGrantId(dataDir, platform) === gid;
}

/** The names in the folder `path`, or none when it can't be read. */
function namesIn(path: string): string[] {
  try {
    return readdirSync(path);
  } catch {
    return [];
  }
}

/**
 * Removes every cached line, carried or brief, the hooks' counts, and the sign-in they belong
 * to. With `keepSignIn`, after a forget or an erase under the same sign-in, the sign-in stays
 * noted, and what its server reads: only `recall allow` notes a sign-in, and a brief is kept only
 * for the one noted (putBrief), so the next brief fetched is kept.
 */
export function clearRecallContent(dataDir: string, keepSignIn = false): void {
  const root = join(dataDir, RECALL_CACHE_DIR);
  discard(join(root, CARRY_DIR));
  discard(join(root, BRIEF_DIR));
  if (!keepSignIn) {
    discard(join(root, GRANT_ID_FILE));
    // A note's temp file a crash left behind (noteFirstGrantId). Nothing reads one, but it names
    // the sign-in, so it goes with the note.
    for (const name of namesIn(root)) {
      if (name.startsWith(`${GRANT_ID_FILE}.`) && name.endsWith(".tmp")) discard(join(root, name));
    }
    // Learned from this sign-in's server, which the counts go to: a new one is asked again.
    discard(join(root, SAYS_WHY_FILE));
  }
  // Counts, not content, but kept for one sign-in: they ride only with that sign-in's recalls.
  discard(join(root, HOOKS_DIR));
}

// --- Forgetting -----------------------------------------------------------------------------

/**
 * Notes that the person forgot something at `now`. A late recall or brief fetch that started
 * before then may hold what was forgotten, so it keeps nothing (forgotSince).
 */
export function noteForget(
  dataDir: string,
  now: number,
  platform: NodeJS.Platform = process.platform,
): void {
  const dir = dirOf(dataDir, [], platform);
  if (dir !== undefined) writeCacheText(dir, FORGOT_FILE, String(now));
}

/**
 * Whether the person forgot something at or after `since`. An unreadable note counts as a
 * forget, so a bad file can only cost lines, never keep a forgotten one.
 */
export function forgotSince(
  dataDir: string,
  since: number,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const path = join(dataDir, RECALL_CACHE_DIR, FORGOT_FILE);
  let exists = true;
  try {
    lstatSync(path);
  } catch {
    exists = false;
  }
  if (!exists) return false;
  const text = readSafe(path, platform);
  if (text === undefined) return true;
  const at = Number(text);
  return !Number.isFinite(at) || at >= since;
}

// --- Lines carried to the next prompt ------------------------------------------------------

/** Keeps `lines`, a late recall's answer, for `session`'s next prompt. */
export function putCarry(
  dataDir: string,
  session: SessionId,
  gid: string,
  lines: readonly string[],
  now: number,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!SESSION.test(session) || !ID.test(gid)) return false;
  const kept = linesIn(lines.slice(0, MAX_CACHED_LINES).filter((l) => l.length <= MAX_LINE_CHARS));
  if (kept === undefined || kept.length === 0) return false;
  const dir = dirOf(dataDir, [CARRY_DIR], platform);
  return dir !== undefined && writeSafe(dir, `${session}.json`, { gid, at: now, lines: kept });
}

/**
 * The lines a late recall kept for `session`, once: the file is deleted as it is read. Lines from
 * another sign-in, or older than CARRY_TTL_MS, are read as none.
 */
export function takeCarry(
  dataDir: string,
  session: SessionId,
  now: number,
  platform: NodeJS.Platform = process.platform,
): string[] {
  if (!SESSION.test(session)) return [];
  const path = join(dataDir, RECALL_CACHE_DIR, CARRY_DIR, `${session}.json`);
  const raw = objectOf(readSafe(path, platform));
  discard(path);
  if (raw === undefined) return [];
  const gid: unknown = Reflect.get(raw, "gid");
  if (typeof gid !== "string" || gid !== currentGrantId(dataDir, platform)) return [];
  if (!inDate(Reflect.get(raw, "at"), now, CARRY_TTL_MS)) return [];
  return linesIn(Reflect.get(raw, "lines")) ?? [];
}

/** Removes `session`'s carried lines, as its end does. */
export function dropCarry(dataDir: string, session: SessionId): void {
  if (!SESSION.test(session)) return;
  discard(join(dataDir, RECALL_CACHE_DIR, CARRY_DIR, `${session}.json`));
}

// --- The brief a session starts with -------------------------------------------------------
//
// The server gives one brief for a sign-in, whatever folder the session starts in, so one is
// kept for the sign-in and every project starts with it. A release before kept one a project,
// in brief/<gid>/; that folder is removed when the sign-in's brief is next kept.

/**
 * Keeps `lines` as the brief for the sign-in `gid`, and clears a failed fetch's note. Only while
 * the cache serves `gid`: a brief never notes a sign-in, so a fetch under an earlier one never
 * takes the cache back from a newer. `recall allow` notes the sign-in (useGrantId).
 */
export function putBrief(
  dataDir: string,
  gid: string,
  lines: readonly string[],
  now: number,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!ID.test(gid)) return false;
  if (currentGrantId(dataDir, platform) !== gid) return false;
  const kept = linesIn(lines.slice(0, MAX_CACHED_LINES).filter((l) => l.length <= MAX_LINE_CHARS));
  if (kept === undefined) return false;
  const dir = dirOf(dataDir, [BRIEF_DIR], platform);
  if (dir === undefined) return false;
  discard(join(dir, gid));
  // An empty brief is kept too: it says the server has none, so the session starts with none.
  if (!writeSafe(dir, `${gid}.json`, { at: now, lines: kept })) return false;
  discard(join(dir, BRIEF_FAILED_FILE));
  return true;
}

/** A brief as kept: its lines and when they were fetched. */
export interface Brief {
  readonly lines: string[];
  readonly at: number;
}

/** The brief under the noted sign-in, or undefined when it is missing, old or bad. */
export function readBrief(
  dataDir: string,
  now: number,
  platform: NodeJS.Platform = process.platform,
): Brief | undefined {
  const gid = currentGrantId(dataDir, platform);
  if (gid === undefined) return undefined;
  const path = join(dataDir, RECALL_CACHE_DIR, BRIEF_DIR, `${gid}.json`);
  const raw = objectOf(readSafe(path, platform));
  if (raw === undefined) {
    discard(path);
    return undefined;
  }
  const lines = linesIn(Reflect.get(raw, "lines"));
  const at: unknown = Reflect.get(raw, "at");
  if (lines === undefined || typeof at !== "number" || !inDate(at, now, BRIEF_TTL_MS)) {
    discard(path);
    return undefined;
  }
  return { lines, at };
}

/** Notes that a brief fetch failed at `now`. A later brief kept clears it (putBrief). */
export function noteBriefFailed(
  dataDir: string,
  now: number,
  platform: NodeJS.Platform = process.platform,
): void {
  const dir = dirOf(dataDir, [BRIEF_DIR], platform);
  if (dir !== undefined) writeSafe(dir, BRIEF_FAILED_FILE, { at: now });
}

/** When the last brief fetch failed, if one did since a brief was last kept. */
export function briefFailedAt(
  dataDir: string,
  now: number,
  platform: NodeJS.Platform = process.platform,
): number | undefined {
  const path = join(dataDir, RECALL_CACHE_DIR, BRIEF_DIR, BRIEF_FAILED_FILE);
  const at: unknown = Reflect.get(objectOf(readSafe(path, platform)) ?? {}, "at");
  if (!inDate(at, now, BRIEF_TTL_MS)) {
    discard(path);
    return undefined;
  }
  return typeof at === "number" ? at : undefined;
}

/**
 * Notes whether the sign-in's server reads why a session start added nothing: the `empty` and
 * `uncached` hook outcomes, which a server from before them counts as dropped. Its brief says so.
 */
export function noteSaysWhy(
  dataDir: string,
  says: boolean,
  platform: NodeJS.Platform = process.platform,
): void {
  if (!says) {
    discard(join(dataDir, RECALL_CACHE_DIR, SAYS_WHY_FILE));
    return;
  }
  const dir = dirOf(dataDir, [], platform);
  if (dir !== undefined) writeCacheText(dir, SAYS_WHY_FILE, "1");
}

/** Whether the sign-in's server was last seen reading `empty` and `uncached` (noteSaysWhy). */
export function saysWhy(dataDir: string, platform: NodeJS.Platform = process.platform): boolean {
  return readSafe(join(dataDir, RECALL_CACHE_DIR, SAYS_WHY_FILE), platform)?.trim() === "1";
}

/** The late recall folder for a session's token, made and checked, or undefined. */
export function lateDir(
  dataDir: string,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  return dirOf(dataDir, [LATE_DIR], platform);
}

/** The folder of the hooks' counts (hook-stats.ts), made and checked, or undefined. */
export function hooksDir(
  dataDir: string,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  return dirOf(dataDir, [HOOKS_DIR], platform);
}

/** Reads a small cache file safely: what late recall's token check uses. */
export function readCacheText(
  path: string,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  return readSafe(path, platform);
}

/** Writes a small cache file whole, owner-only. `durable` as writeWhole's. */
export function writeCacheText(dir: string, name: string, text: string, durable = true): boolean {
  try {
    writeWhole(join(dir, name), text, durable);
    return true;
  } catch {
    return false;
  }
}

/** Removes a cache file or folder, never throwing. */
export function removeCached(path: string): void {
  discard(path);
}
