// What recall keeps between hooks that holds memory content: lines a late recall brought back
// for the session's next prompt ("carry"), and the brief a session starts with. Both sit in the
// conversation cache's folder, so turning recall off removes them with it.
//
//   recall-cache/grant-id                    which sign-in the files below were fetched with
//   recall-cache/carry/<session>.json        {gid, at, mark, lines}: read once, then deleted
//   recall-cache/brief/<gid>.json            {at, mark, lines}: the sign-in's brief, for every
//                                            project
//   recall-cache/brief/failed                {at}: when the last brief fetch failed
//   recall-cache/says-why                    the server reads why a session start added nothing
//   recall-cache/late/<session>              the token of the session's one late recall
//   recall-cache/late/<session>.turn         the prompt hook's word on the session's last prompt
//   recall-cache/forgot-at                   the mark of the last forget or erase seen here, or
//                                            what a forget that couldn't write one left
//   recall-cache/hooks/runs.log              counts of the hooks' runs, no content (hook-stats.ts)
//
// A file is read only when it is a plain file of this user's, readable by them alone, small,
// in date and of the right shape. Anything else is deleted and read as nothing, so a bad cache
// can only cost a prompt its recalled lines. Every folder on the way is checked too (cache-dir.ts),
// so no read or delete follows a link. On Windows there is no POSIX owner or mode to read:
// the data folder sits in the person's profile, which its ACL keeps to them, so only the link,
// size, date and shape checks apply there.

import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  ftruncateSync,
  linkSync,
  lstatSync,
  openSync,
  readdirSync,
  renameSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { cacheDir, discard, discardCached, madeCacheDir, posix, readChecked } from "./cache-dir.ts";
import type { Grant, SessionId } from "./core.ts";
import { cutLine, fitLines } from "./line-room.ts";
import { writeWhole } from "./recall.ts";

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
/** The most characters of lines kept: well over a block's, and within a file's bytes in any script. */
const MAX_CACHED_CHARS = 5000;

/** What is kept of `lines`: long ones cut short, never left out while a later one is kept. */
const cachedLines = (lines: readonly string[]): string[] =>
  fitLines(
    lines.slice(0, MAX_CACHED_LINES).map((line) => cutLine(line, MAX_LINE_CHARS)),
    MAX_CACHED_CHARS,
  );

const ID_CHARS = 32;
const ID = /^[0-9a-f]{32}$/;
const SESSION = /^[A-Za-z0-9_-]{1,128}$/;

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

/** The text of the file at `path` when it passes every check. readChecked says what is removed. */
const readSafe = (path: string, platform: NodeJS.Platform): string | undefined =>
  readChecked(path, MAX_CACHE_FILE_BYTES, platform);

/** The text of `name` in the folder `parts` down from the cache's, each on the way checked. */
export function readCached(
  dataDir: string,
  parts: readonly string[],
  name: string,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const dir = cacheDir(dataDir, parts, platform);
  return dir === undefined ? undefined : readSafe(join(dir, name), platform);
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
  const text = readCached(dataDir, [], GRANT_ID_FILE, platform)?.trim();
  if (text === undefined) return undefined;
  if (ID.test(text)) return text;
  discardCached(dataDir, [], GRANT_ID_FILE, platform);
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
  const dir = madeCacheDir(dataDir, [], platform);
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
  const dir = madeCacheDir(dataDir, [], platform);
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
  const root = cacheDir(dataDir);
  if (root === undefined) return;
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

/** Whether no line, carried or brief, and no note of whose they are is kept, as after a clear. */
export function recallContentGone(dataDir: string): boolean {
  const root = cacheDir(dataDir);
  // A folder that fails its checks is never read either.
  if (root === undefined) return true;
  return [CARRY_DIR, BRIEF_DIR, GRANT_ID_FILE].every(
    (name) => lstatSync(join(root, name), { throwIfNoEntry: false }) === undefined,
  );
}

// --- Forgetting -----------------------------------------------------------------------------
//
// Each forget or erase leaves a new mark. Whatever asks the server for lines, or takes kept ones
// to show, reads the mark first (forgetMark), and shows or keeps nothing once the mark is another
// (forgotSince). The marks are compared, never their times: a clock set back can't hide a forget,
// one set ahead can't stop the lines fetched after it, and whichever of two hooks writes last
// still leaves a mark no one before them holds.

declare const FORGET_MARK: unique symbol;
/** What forgot-at held when something began. */
export type ForgetMark = string & { readonly [FORGET_MARK]: true };

/**
 * A mark's form: the time it was made, a point and 20 random digits. A release before wrote the
 * time alone, and still reads the whole as a time, so one that runs beside this one, in a session
 * opened before an update, goes on seeing this one's forgets.
 */
const MARK = /^\d{1,16}(?:\.\d{20})?$/;

const isMark = (text: string | undefined): text is ForgetMark =>
  text !== undefined && MARK.test(text);

/** The mark kept now, or undefined when there is none or it can't be read. */
function markNow(dataDir: string, platform: NodeJS.Platform): ForgetMark | undefined {
  const text = readCached(dataDir, [], FORGOT_FILE, platform);
  return isMark(text) ? text : undefined;
}

/** Writes a new mark in place of any other. When it can't be written, any other stays. */
function writeMark(
  dataDir: string,
  platform: NodeJS.Platform,
  durable: boolean,
): ForgetMark | undefined {
  const dir = madeCacheDir(dataDir, [], platform);
  if (dir === undefined) return undefined;
  const random = randomBytes(8).readBigUInt64BE().toString().padStart(20, "0");
  const mark = `${Date.now()}.${random}`;
  return isMark(mark) && writeCacheText(dir, FORGOT_FILE, mark, durable) ? mark : undefined;
}

/**
 * Leaves what it can in the cache folder `dir` for a forget whose mark can't be written, to read
 * as a forget to all that began before.
 *
 * It deletes no mark, even one it can't change: 0.1.6, in a session opened before an update, reads
 * a missing mark as nothing forgotten, and so would miss the earlier forget that left it.
 */
function markUnwritten(dir: string, platform: NodeJS.Platform): void {
  const path = join(dir, FORGOT_FILE);
  const note = join(dir, GRANT_ID_FILE);
  if (spoilMark(path, note)) return;
  const temp = join(dir, `${GRANT_ID_FILE}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    // The sign-in's note, linked and renamed into place, needs no file descriptor and leaves no
    // moment without a file. Every release reads the ID in it as a forget: it is no mark, and as
    // a number it is none or far past any time, but for the few in a billion like 0e12. One of
    // another size, or that a read would remove for its kind or mode, must not replace a good
    // mark. A link least of all: macOS links to the file it names, which may be outside the cache.
    // Text of an ID's size that is none, such as 32 blanks, still can. The plugin never writes
    // that, and reading the note to tell would need a file descriptor.
    const stat = lstatSync(note);
    if (!stat.isFile() || stat.size !== ID_CHARS) return;
    if (posix(platform) && (stat.mode & 0o077) !== 0) return;
    linkSync(note, temp);
    renameSync(temp, path);
  } catch {
    // No sign-in is noted, or the folder can't be written to: what is there stays.
  } finally {
    // A rename onto another link to the same file does nothing, and leaves this one.
    discard(temp);
  }
}

/**
 * Leaves a file at `path` that no release reads as a mark or a time. False when it can't.
 *
 * One byte is written over, which a full disk still takes where it refuses a new or longer file,
 * as APFS does. With no byte to write over, the file is made one zero byte long without writing
 * data, which some full disks still take. Neither ever leaves a mark empty on the way, which
 * 0.1.6 reads as the time 0. The sign-in's own `note` is left alone, linked here by an earlier
 * forget (markUnwritten). The two are compared by inode, not by a count of names, which another
 * process's new mark lowers between the open and the write.
 */
function spoilMark(path: string, note: string): boolean {
  const flags = constants.O_RDWR | constants.O_CREAT;
  const safely = (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0);
  try {
    const fd = openSync(path, flags | safely, 0o600);
    try {
      const { ino, size } = fstatSync(fd);
      if (lstatSync(note, { throwIfNoEntry: false })?.ino === ino) return false;
      try {
        writeSync(fd, "x", 0);
      } catch {
        ftruncateSync(fd, size + 1);
      }
    } finally {
      closeSync(fd);
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Notes that the person forgot something, or was erased. What began before then, in any process,
 * may hold it, so it keeps and shows nothing (forgotSince). Called once the server has done it.
 */
export function noteForget(dataDir: string, platform: NodeJS.Platform = process.platform): void {
  if (writeMark(dataDir, platform, true) !== undefined) return;
  const dir = cacheDir(dataDir, [], platform);
  if (dir !== undefined) markUnwritten(dir, platform);
}

/**
 * The mark something that begins now is held to, read before it asks the server or takes a kept
 * line. One that is missing or can't be read is made anew, so it counts as a forget for all that
 * began before. Undefined when none can be made: then nothing is kept or shown.
 */
export function forgetMark(
  dataDir: string,
  platform: NodeJS.Platform = process.platform,
): ForgetMark | undefined {
  return markNow(dataDir, platform) ?? writeMark(dataDir, platform, false);
}

/** Whether the person forgot something, or was erased, since `mark` was read (forgetMark). */
export function forgotSince(
  dataDir: string,
  mark: ForgetMark | undefined,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return mark === undefined || markNow(dataDir, platform) !== mark;
}

/**
 * Whether `raw`, a kept file, holds lines fetched before the last forget or erase. One kept by a
 * release before names no mark, and counts as such.
 */
function keptBeforeForget(raw: object, dataDir: string, platform: NodeJS.Platform): boolean {
  const mark: unknown = Reflect.get(raw, "mark");
  return typeof mark !== "string" || !isMark(mark) || forgotSince(dataDir, mark, platform);
}

// --- Lines carried to the next prompt ------------------------------------------------------

/**
 * Keeps `lines`, a late recall's answer, for `session`'s next prompt. `mark` was read before the
 * recall asked: a forget since then leaves them never shown, even if this process dies here.
 */
export function putCarry(
  dataDir: string,
  session: SessionId,
  gid: string,
  lines: readonly string[],
  now: number,
  mark: ForgetMark,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!SESSION.test(session) || !ID.test(gid)) return false;
  const kept = linesIn(cachedLines(lines));
  if (kept === undefined || kept.length === 0) return false;
  const dir = madeCacheDir(dataDir, [CARRY_DIR], platform);
  return (
    dir !== undefined && writeSafe(dir, `${session}.json`, { gid, at: now, mark, lines: kept })
  );
}

/**
 * The lines a late recall kept for `session`, once: the file is deleted as it is read. Lines from
 * another sign-in, from before a forget, or older than CARRY_TTL_MS, are read as none.
 */
export function takeCarry(
  dataDir: string,
  session: SessionId,
  now: number,
  platform: NodeJS.Platform = process.platform,
): string[] {
  if (!SESSION.test(session)) return [];
  const dir = cacheDir(dataDir, [CARRY_DIR], platform);
  if (dir === undefined) return [];
  const path = join(dir, `${session}.json`);
  const raw = objectOf(readSafe(path, platform));
  discard(path);
  if (raw === undefined || keptBeforeForget(raw, dataDir, platform)) return [];
  const gid: unknown = Reflect.get(raw, "gid");
  if (typeof gid !== "string" || gid !== currentGrantId(dataDir, platform)) return [];
  if (!inDate(Reflect.get(raw, "at"), now, CARRY_TTL_MS)) return [];
  return linesIn(Reflect.get(raw, "lines")) ?? [];
}

/** Removes `session`'s carried lines, as its end does. */
export function dropCarry(dataDir: string, session: SessionId): void {
  if (!SESSION.test(session)) return;
  discardCached(dataDir, [CARRY_DIR], `${session}.json`);
}

// --- The brief a session starts with -------------------------------------------------------
//
// The server gives one brief for a sign-in, whatever folder the session starts in, so one is
// kept for the sign-in and every project starts with it. A release before kept one a project,
// in brief/<gid>/; that folder is removed when the sign-in's brief is next kept.

/**
 * Keeps `lines` as the brief for the sign-in `gid`, and clears a failed fetch's note. Only while
 * the cache serves `gid`: a brief never notes a sign-in, so a fetch under an earlier one never
 * takes the cache back from a newer. `recall allow` notes the sign-in (useGrantId). `mark` was read
 * before the fetch asked, as putCarry's.
 */
export function putBrief(
  dataDir: string,
  gid: string,
  lines: readonly string[],
  now: number,
  mark: ForgetMark,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!ID.test(gid)) return false;
  if (currentGrantId(dataDir, platform) !== gid) return false;
  const kept = linesIn(cachedLines(lines));
  if (kept === undefined) return false;
  const dir = madeCacheDir(dataDir, [BRIEF_DIR], platform);
  if (dir === undefined) return false;
  discard(join(dir, gid));
  // An empty brief is kept too: it says the server has none, so the session starts with none.
  if (!writeSafe(dir, `${gid}.json`, { at: now, mark, lines: kept })) return false;
  discard(join(dir, BRIEF_FAILED_FILE));
  return true;
}

/**
 * Deletes every brief kept. For a machine signed out of recall, where none is shown again: an
 * update can sign it out with no command that clears them.
 */
export function dropBriefs(dataDir: string): void {
  const root = cacheDir(dataDir);
  if (root !== undefined) discard(join(root, BRIEF_DIR));
}

/** A brief as kept: its lines and when they were fetched. */
export interface Brief {
  readonly lines: string[];
  readonly at: number;
}

/**
 * The brief under the noted sign-in, or undefined when it is missing, old, bad or from before a
 * forget.
 */
export function readBrief(
  dataDir: string,
  now: number,
  platform: NodeJS.Platform = process.platform,
): Brief | undefined {
  const gid = currentGrantId(dataDir, platform);
  if (gid === undefined) return undefined;
  const dir = cacheDir(dataDir, [BRIEF_DIR], platform);
  if (dir === undefined) return undefined;
  const path = join(dir, `${gid}.json`);
  const raw = objectOf(readSafe(path, platform));
  if (raw === undefined || keptBeforeForget(raw, dataDir, platform)) {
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
  const dir = madeCacheDir(dataDir, [BRIEF_DIR], platform);
  if (dir !== undefined) writeSafe(dir, BRIEF_FAILED_FILE, { at: now });
}

/** When the last brief fetch failed, if one did since a brief was last kept. */
export function briefFailedAt(
  dataDir: string,
  now: number,
  platform: NodeJS.Platform = process.platform,
): number | undefined {
  const text = readCached(dataDir, [BRIEF_DIR], BRIEF_FAILED_FILE, platform);
  const at: unknown = Reflect.get(objectOf(text) ?? {}, "at");
  if (!inDate(at, now, BRIEF_TTL_MS)) {
    discardCached(dataDir, [BRIEF_DIR], BRIEF_FAILED_FILE, platform);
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
    discardCached(dataDir, [], SAYS_WHY_FILE, platform);
    return;
  }
  const dir = madeCacheDir(dataDir, [], platform);
  if (dir !== undefined) writeCacheText(dir, SAYS_WHY_FILE, "1");
}

/** Whether the sign-in's server was last seen reading `empty` and `uncached` (noteSaysWhy). */
export function saysWhy(dataDir: string, platform: NodeJS.Platform = process.platform): boolean {
  return readCached(dataDir, [], SAYS_WHY_FILE, platform)?.trim() === "1";
}

/** The late recall folder for a session's token, made and checked, or undefined. */
export function lateDir(
  dataDir: string,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  return madeCacheDir(dataDir, [LATE_DIR], platform);
}

/** The folder of the hooks' counts (hook-stats.ts), made and checked, or undefined. */
export function hooksDir(
  dataDir: string,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  return madeCacheDir(dataDir, [HOOKS_DIR], platform);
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
