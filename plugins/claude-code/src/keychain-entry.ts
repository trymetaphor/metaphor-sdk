// The name of a data folder's keychain entries: a random ID, made at the folder's first sign-in and
// kept in it, so a folder that is renamed or moved still finds what it signed in to.
//
// A copy of a folder holds the same ID, and may be for someone else, so the ID counts only in the
// folder it was made in, told by its number on the disk (inode) and never by its name. A copy, a
// folder moved to another disk and one restored from a backup have no entry until someone signs in.
// The disk's own number isn't kept: it can change when the computer restarts.

import { randomBytes } from "node:crypto";
import {
  linkSync,
  lstatSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

export const ENTRY_FILE = "keychain-entry";

/** Letters and digits alone, safe to put in a keychain command. */
const ID = /^[0-9a-f]{32}$/;

/** Which folder this is. Throws when the system can't say. */
function folderMark(dataDir: string): string {
  const { ino, birthtimeNs } = statSync(dataDir, { bigint: true });
  if (ino === 0n) throw new Error("the folder has no number");
  // Linux may give a deleted folder's number to a new one, so there the time it was made counts too.
  // On macOS numbers aren't used again, and a copy keeps that time.
  return process.platform === "darwin" ? String(ino) : `${ino}-${birthtimeNs}`;
}

/** The ID this folder made, "none" or "another folder's", and "unclear" where nobody can say. */
type Found = { readonly id: string } | "none" | "another folder's" | "unclear";

function entryIn(dataDir: string, name: string = ENTRY_FILE): Found {
  let raw: unknown;
  let mark: string;
  try {
    raw = JSON.parse(readFileSync(join(dataDir, name), "utf8"));
    mark = folderMark(dataDir);
  } catch (error) {
    if (!(error instanceof Error && Reflect.get(error, "code") === "ENOENT")) return "unclear";
    // A link that leads nowhere is there all the same.
    return lstatSync(join(dataDir, name), { throwIfNoEntry: false }) === undefined
      ? "none"
      : "unclear";
  }
  if (typeof raw !== "object" || raw === null) return "unclear";
  const id: unknown = Reflect.get(raw, "id");
  const madeIn: unknown = Reflect.get(raw, "folder");
  if (typeof id !== "string" || !ID.test(id) || typeof madeIn !== "string") return "unclear";
  return madeIn === mark ? { id } : "another folder's";
}

const MOVED = /^keychain-entry\.[0-9a-f]{32}\.old$/;

/**
 * What the file says. With none there, a claim may have moved this folder's own aside and not put it
 * back yet, or been killed first (setAside): its entries are still that one's.
 */
function found(dataDir: string): Found {
  const said = entryIn(dataDir);
  if (said !== "none") return said;
  let names: string[];
  try {
    names = readdirSync(dataDir);
  } catch (error) {
    return error instanceof Error && Reflect.get(error, "code") === "ENOENT" ? "none" : "unclear";
  }
  for (const name of names.filter((each) => MOVED.test(each))) {
    const moved = entryIn(dataDir, name);
    if (typeof moved === "object") return moved;
  }
  // Again: it may have been put back between the two looks.
  return entryIn(dataDir);
}

/** The ID of this folder's entries, or undefined where nobody has signed in. */
export function entryOf(dataDir: string): string | undefined {
  const entry = found(dataDir);
  return typeof entry === "object" ? entry.id : undefined;
}

/** Whether this folder may have entries that nobody can name, as its ID can't be read. */
export const entryUnclear = (dataDir: string): boolean => found(dataDir) === "unclear";

/** How often a claim looks again after another process made or moved the file. */
const CLAIM_TRIES = 10;

/**
 * The ID for a new sign-in, making one where this folder has none. The folder must exist.
 *
 * Two uses may sign in at once, each under its own lock, and both must get one ID: the entry of an
 * ID that is replaced can't be found again. So the file is linked into place whole, which only the
 * first can do, and the second takes the first's.
 */
export function claimEntry(dataDir: string): string {
  const path = join(dataDir, ENTRY_FILE);
  // Asked first: where nobody can say which folder this is, what is there is left.
  const folder = folderMark(dataDir);
  for (let tries = 0; tries < CLAIM_TRIES; tries += 1) {
    const now = found(dataDir);
    if (typeof now === "object") return now.id;
    if (now !== "none") {
      setAside(dataDir);
      // Looks again: another claim may have moved this folder's own aside meanwhile.
      continue;
    }
    const id = randomBytes(16).toString("hex");
    const own = `${path}.${id}.tmp`;
    try {
      writeFileSync(own, `${JSON.stringify({ id, folder })}\n`, { flag: "wx", mode: 0o600 });
      linkSync(own, path);
      return id;
    } catch (error) {
      if (!(error instanceof Error && Reflect.get(error, "code") === "EEXIST")) throw error;
    } finally {
      rmSync(own, { force: true });
    }
  }
  throw new Error("the folder's entry couldn't be made");
}

/** Takes away a file that names no entry of this folder, unless another process has replaced it. */
function setAside(dataDir: string): void {
  const name = `${ENTRY_FILE}.${randomBytes(16).toString("hex")}.old`;
  const path = join(dataDir, ENTRY_FILE);
  const aside = join(dataDir, name);
  try {
    renameSync(path, aside);
  } catch (error) {
    if (error instanceof Error && Reflect.get(error, "code") === "ENOENT") return;
    throw error;
  }
  try {
    if (typeof entryIn(dataDir, name) === "object") linkSync(aside, path);
  } finally {
    rmSync(aside, { force: true });
  }
}
