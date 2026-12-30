// The name of a data folder's keychain entries: a random ID, made at the folder's first sign-in and
// kept in it, so a folder that is renamed or moved still finds what it signed in to.
//
// A copy of a folder holds the same ID, and may be for someone else, so the ID counts only in the
// folder it was made in, told by its number on the disk (inode) and never by its name. A copy, a
// folder moved to another disk and one restored from a backup have no entry until someone signs in.
// The disk's own number isn't kept: it can change when the computer restarts.

import { randomBytes } from "node:crypto";
import { lstatSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeAtomic } from "./spool.ts";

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

function entryIn(dataDir: string): Found {
  let raw: unknown;
  let mark: string;
  try {
    raw = JSON.parse(readFileSync(join(dataDir, ENTRY_FILE), "utf8"));
    mark = folderMark(dataDir);
  } catch (error) {
    if (!(error instanceof Error && Reflect.get(error, "code") === "ENOENT")) return "unclear";
    // A link that leads nowhere is there all the same.
    return lstatSync(join(dataDir, ENTRY_FILE), { throwIfNoEntry: false }) === undefined
      ? "none"
      : "unclear";
  }
  if (typeof raw !== "object" || raw === null) return "unclear";
  const id: unknown = Reflect.get(raw, "id");
  const madeIn: unknown = Reflect.get(raw, "folder");
  if (typeof id !== "string" || !ID.test(id) || typeof madeIn !== "string") return "unclear";
  return madeIn === mark ? { id } : "another folder's";
}

/** The ID of this folder's entries, or undefined where nobody has signed in. */
export function entryOf(dataDir: string): string | undefined {
  const found = entryIn(dataDir);
  return typeof found === "object" ? found.id : undefined;
}

/** Whether this folder may have entries that nobody can name, as its ID can't be read. */
export const entryUnclear = (dataDir: string): boolean => entryIn(dataDir) === "unclear";

/** The ID for a new sign-in, making one where this folder has none. The folder must exist. */
export function claimEntry(dataDir: string): string {
  const found = entryIn(dataDir);
  if (typeof found === "object") return found.id;
  const path = join(dataDir, ENTRY_FILE);
  const id = randomBytes(16).toString("hex");
  const text = `${JSON.stringify({ id, folder: folderMark(dataDir) })}\n`;
  if (found !== "none") {
    writeAtomic(path, text);
    return id;
  }
  try {
    // Two uses may sign in at once, each under its own lock: the second takes the first's ID.
    writeFileSync(path, text, { flag: "wx", mode: 0o600 });
    return id;
  } catch (error) {
    const made = entryOf(dataDir);
    if (made === undefined) throw error;
    return made;
  }
}
