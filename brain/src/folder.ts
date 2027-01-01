// What an export may take out of the folder, and how each file goes in and out.
//
// The folder is the person's to add to and edit, so what they haven't committed is never moved or
// deleted. A file that is already as the export writes it stays as it is. Any other goes only when
// the folder's last commit has its very bytes. If a file is neither, the export stops before it
// changes anything. So a run that stops at any step leaves nothing of the person's in the tool's
// hands, and the same export run again finishes it.

import { createHash } from "node:crypto";
import type { Dirent } from "node:fs";
import {
  link,
  lstat,
  readdir,
  readFile,
  readlink,
  rename,
  rm,
  rmdir,
  unlink,
} from "node:fs/promises";
import { join } from "node:path";
import { foldOf } from "./export-plan.ts";
import { printable } from "./printable.ts";
import { EXPORT_DIR } from "./state.ts";

/** What an export leaves where it is. */
const KEEP = new Set([".git", EXPORT_DIR]);
/** Where a file stands while it is looked at for the last time. */
const LEAVING = `${EXPORT_DIR}/brain-export.leaving`;
/** The most paths an error names. */
const NAMED_MAX = 20;

/** An export that stopped for files of the person's. Each line is safe to print. */
export class FilesError extends Error {
  readonly lines: readonly string[];
  constructor(lines: readonly string[]) {
    super(lines.join("\n"));
    this.lines = lines;
  }
}

/** git's own hash of a file's bytes, so a file is compared with a commit without running git. */
export const gitHash = (bytes: Uint8Array | string) =>
  createHash("sha1")
    .update(`blob ${Buffer.byteLength(bytes)}\0`)
    .update(bytes)
    .digest("hex");

/**
 * Files by their path, with the git hashes of what each holds. A path is looked up as macOS
 * compares names, in any case and Unicode form: there `README.md` and `Readme.md` are one file. On
 * a disk that tells them apart, a path can have more than one hash.
 */
export type Hashes = ReadonlyMap<string, ReadonlySet<string>>;

export function hashesOf(files: Iterable<readonly [path: string, hash: string]>): Hashes {
  const hashes = new Map<string, Set<string>>();
  for (const [path, hash] of files) {
    const key = foldOf(path);
    hashes.set(key, (hashes.get(key) ?? new Set()).add(hash));
  }
  return hashes;
}

const has = (hashes: Hashes, path: string, hash: string | null) =>
  hash !== null && (hashes.get(foldOf(path))?.has(hash) ?? false);

/**
 * Whether a file is one macOS made: what Finder keeps of a folder's window, or, on a disk that
 * can't hold them, another file's attributes. Neither holds a person's words.
 */
export async function isFromMacos(dir: string, entry: Dirent): Promise<boolean> {
  if (!entry.isFile()) return false;
  if (entry.name === ".DS_Store") return true;
  if (!entry.name.startsWith("._")) return false;
  const start = await readFile(join(dir, entry.name)).catch(() => null);
  return start?.subarray(0, 4).toString("hex") === "00051607";
}

export const isThere = async (path: string) => (await lstat(path).catch(() => null)) !== null;

/** Every path below `folder` that isn't a folder, whatever it is. No link is followed. */
async function filesBelow(folder: string): Promise<string[]> {
  const found: string[] = [];
  const walk = async (inside: string) => {
    const dir = join(folder, inside);
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (inside === "" && KEEP.has(entry.name)) continue;
      const path = inside === "" ? entry.name : `${inside}/${entry.name}`;
      if (entry.isDirectory()) await walk(path);
      else if (!(await isFromMacos(dir, entry))) found.push(path);
    }
  };
  await walk("");
  return found.sort();
}

/** The hash of what is at a path: a link's is of where it points. Null when it can't be read. */
async function hashAt(full: string): Promise<string | null> {
  const found = await lstat(full).catch(() => null);
  const bytes = await (found?.isSymbolicLink()
    ? readlink(full, { encoding: "buffer" })
    : found?.isFile()
      ? readFile(full)
      : null
  )?.catch(() => null);
  return bytes == null ? null : gitHash(bytes);
}

const listed = (paths: readonly string[]) => [
  ...paths.slice(0, NAMED_MAX).map((path) => `  ${printable(path)}`),
  ...(paths.length > NAMED_MAX ? [`  and ${paths.length - NAMED_MAX} more`] : []),
];

/**
 * Looks at each file of the folder, and stops where one would be lost: it is neither as `planned`
 * nor in `committed`. Nothing has changed by then. Answers the files that must go before the export
 * is written, and those that stay.
 */
export async function lookAt(
  folder: string,
  planned: ReadonlyMap<string, string>,
  committed: Hashes,
  staged: ReadonlyArray<readonly [path: string, hash: string]>,
): Promise<{ going: string[]; staying: string[] }> {
  await dropLeft(folder, committed);
  const plan = hashesOf(planned);
  const byName = new Map([...planned].map(([path, hash]) => [path.normalize("NFC"), hash]));
  const staying: string[] = [];
  const going: string[] = [];
  const found = new Set<string>();
  for (const path of await filesBelow(folder)) {
    const hash = await hashAt(join(folder, path));
    if (hash !== null && byName.get(path.normalize("NFC")) === hash) staying.push(path);
    else if (has(committed, path, hash)) going.push(path);
    // A run that stopped wrote it, on a disk that had its folder in another case.
    else if (has(plan, path, hash)) staying.push(path);
    else found.add(path);
  }
  // The export's own commit takes the place of what is staged.
  for (const [path, hash] of staged) {
    if (KEEP.has(path.split("/")[0] ?? "")) continue;
    if (!has(plan, path, hash) && !has(committed, path, hash)) found.add(path);
  }
  const lost = [...found].sort();
  if (lost.length === 0) return { going, staying };
  const [which, them] =
    lost.length === 1 ? ["1 file is", "it"] : [`${lost.length} files are`, "them"];
  throw new FilesError([
    `${which} neither in the folder's last commit nor in this export:`,
    ...listed(lost),
    `Nothing was changed. Import ${them} and download the export again later, commit ${them}, or move ${them} out of the folder.`,
  ]);
}

/** Clears what a run that was killed left at LEAVING, unless a commit doesn't have it. */
async function dropLeft(folder: string, committed: Hashes): Promise<void> {
  const left = join(folder, LEAVING);
  if (!(await isThere(left))) return;
  const hash = await hashAt(left);
  if (hash === null || ![...committed.values()].some((each) => each.has(hash))) throw stillThere();
  await unlink(left);
}

const stillThere = () =>
  new FilesError([
    `A file changed while an export ran, so what you wrote is at ${LEAVING}. Move it out of ${EXPORT_DIR}, then run the export again.`,
  ]);

/**
 * Deletes one file, if it still holds what the last commit has. It is moved to one place first and
 * looked at there, so a change saved in between is found, and goes back.
 */
export async function remove(folder: string, path: string, committed: Hashes): Promise<void> {
  const [full, left] = [join(folder, path), join(folder, LEAVING)];
  await rename(full, left);
  if (has(committed, path, await hashAt(left))) return unlink(left);
  await moveNew(left, full).catch(() => {
    throw stillThere();
  });
  throw new FilesError([
    "1 file changed while the export ran:",
    ...listed([path]),
    "It is as you left it. Run the export again.",
  ]);
}

/** Moves a file to where nothing is. A plain rename would replace what is there. */
export async function moveNew(from: string, to: string): Promise<void> {
  const isLink = (await lstat(from)).isSymbolicLink();
  // A disk without hard links, as many a USB drive, refuses. A link itself has none on a Mac.
  const linked =
    !isLink &&
    (await link(from, to).then(
      () => true,
      () => false,
    ));
  if (linked) return unlink(from);
  if (await isThere(to)) throw new Error("A path is taken.");
  await rename(from, to);
}

/** Takes out folders that hold nothing, or only what macOS left in them. */
export async function dropEmpty(folder: string): Promise<void> {
  const walk = async (dir: string, isTop: boolean): Promise<boolean> => {
    let isEmpty = true;
    const left: string[] = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (isTop && KEEP.has(entry.name)) continue;
      if (entry.isDirectory()) isEmpty = (await walk(join(dir, entry.name), false)) && isEmpty;
      else if (await isFromMacos(dir, entry)) left.push(entry.name);
      else isEmpty = false;
    }
    if (isTop || !isEmpty) return false;
    for (const name of left) await rm(join(dir, name), { force: true });
    // It fails where something came meanwhile, and then the folder stays.
    return rmdir(dir).then(
      () => true,
      () => false,
    );
  };
  await walk(folder, true);
}
