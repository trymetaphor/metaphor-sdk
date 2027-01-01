// Which files an import reads, and what git says of each.
//
// git lists the files in every case, so .gitignore is read exactly as git reads it. It runs in a
// repo of the import's own, in a temporary folder, with the folder as its work tree (git.ts). So
// nothing is written into the folder.

import { constants } from "node:fs";
import { type FileHandle, lstat, open, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { type Reader, readerOf } from "./git.ts";

/** The files a person names by `--file` may not be these, which hold credentials. */
const CREDENTIALS =
  /^(\.env.*|.*\.(pem|key|p12|pfx|jks|keystore|asc|gpg|kdbx)|id_(rsa|dsa|ecdsa|ed25519).*|\.npmrc|\.pypirc|\.netrc|\.git-credentials|credentials(\..*)?)$/i;
/** What an import takes by itself: markdown. */
const MARKDOWN = /\.(md|mdx)$/i;
/** Folders an import never reads, whatever git says. */
const NEVER = new Set([".git", ".metaphor", "node_modules"]);

async function folderOf(root: string): Promise<string> {
  const path = resolve(root);
  const found = await stat(path).catch(() => null);
  if (!found?.isDirectory()) throw new Error(`${root} is not a folder.`);
  return realpath(path);
}

export interface Listing {
  /** Paths inside the folder, with `/` between their parts, sorted. */
  files: string[];
  /** Paths left out, and why. */
  refused: Array<{ path: string; reason: string }>;
}

export interface ListOptions {
  /** Files to take besides markdown, by path inside the folder. */
  named?: readonly string[];
}

/**
 * The files an import reads: markdown in the folder, and the files the person names. What
 * .gitignore names is left out, as is what `.metaphorignore` at the folder's top names, in the
 * same patterns. A link is never followed, so nothing outside the folder is read.
 */
export async function listFiles(root: string, options: ListOptions = {}): Promise<Listing> {
  const folder = await folderOf(root);
  const named = await Promise.all((options.named ?? []).map((path) => namedFile(folder, path)));

  const reader = await readerOf(folder);
  try {
    const ignore = join(folder, ".metaphorignore");
    const extra = (await stat(ignore).catch(() => null))?.isFile()
      ? [`--exclude-from=${ignore}`]
      : [];
    const listed = await reader.git([
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      ...extra,
      "--deduplicate",
    ]);

    const files = new Set<string>();
    const refused: Listing["refused"] = [];
    const candidates = new Set([...listed.split("\0").filter(Boolean), ...named]);
    for (const path of candidates) {
      const parts = path.split("/");
      // git names a repo inside the folder by its folder alone, and lists nothing in it.
      if (path.endsWith("/")) continue;
      if (parts.some((part) => NEVER.has(part))) continue;
      if (!isPlain(parts)) {
        refused.push({ path, reason: "a path that isn't plain" });
        continue;
      }
      const name = parts.at(-1) ?? "";
      if (!named.includes(path) && (!MARKDOWN.test(name) || CREDENTIALS.test(name))) continue;
      // Ignored files that git tracks are listed by --cached: leave out what .metaphorignore
      // names among them too.
      const found = await lstat(join(folder, path)).catch(() => null);
      if (!found) continue; // Tracked, but deleted from the folder.
      if (found.isSymbolicLink() || (await linkOnTheWay(folder, path))) {
        refused.push({ path, reason: "a link" });
        continue;
      }
      if (!found.isFile()) continue;
      files.add(path);
    }
    const ignored = await ignoredOf(reader, named, extra);
    const ignoredNamed = named.find((path) => ignored.has(path));
    if (ignoredNamed !== undefined) {
      throw new Error(
        `${ignoredNamed} is named in .gitignore or .metaphorignore, so an import leaves it out.`,
      );
    }
    return {
      files: [...files].filter((path) => !ignored.has(path)).sort(byPath),
      refused: refused.sort((a, b) => byPath(a.path, b.path)),
    };
  } finally {
    await reader.done();
  }
}

/**
 * Paths that .gitignore or .metaphorignore names: tracked files, which `ls-files --cached` lists
 * whatever the patterns say, and the named files, which are taken besides what git lists.
 */
async function ignoredOf(reader: Reader, named: string[], extra: string[]): Promise<Set<string>> {
  const tracked = await reader.git([
    "ls-files",
    "-z",
    "--cached",
    "--ignored",
    "--exclude-standard",
    ...extra,
  ]);
  const others =
    named.length === 0
      ? ""
      : await reader.git([
          "ls-files",
          "-z",
          "--others",
          "--ignored",
          "--exclude-standard",
          ...extra,
          "--",
          ...named.map((path) => `:(literal)${path}`),
        ]);
  return new Set([...tracked.split("\0"), ...others.split("\0")].filter(Boolean));
}

/** Whether a path is plain: no part of it is empty, `.` or `..`. */
const isPlain = (parts: readonly string[]) =>
  parts.every((part) => part !== "" && part !== "." && part !== "..");

/** Whether a folder on the way to a path inside the folder is a link, or not a folder. */
async function linkOnTheWay(folder: string, path: string): Promise<boolean> {
  const parts = path.split("/").slice(0, -1);
  let at = folder;
  for (const part of parts) {
    at = join(at, part);
    const found = await lstat(at).catch(() => null);
    if (!found || found.isSymbolicLink() || !found.isDirectory()) return true;
  }
  return false;
}

/**
 * Opens a file inside the folder to read, never through a link: neither the file nor a folder
 * on the way may be one. Returns null when that does not hold.
 */
export async function openInside(root: string, path: string): Promise<FileHandle | null> {
  const folder = await folderOf(root);
  if (!isPlain(path.split("/")) || (await linkOnTheWay(folder, path))) return null;
  const handle = await open(join(folder, path), constants.O_RDONLY | constants.O_NOFOLLOW).catch(
    () => null,
  );
  if (!handle) return null;
  if (!(await handle.stat()).isFile()) {
    await handle.close();
    return null;
  }
  return handle;
}

const byPath = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** A file the person named, as a path inside the folder. */
async function namedFile(folder: string, path: string): Promise<string> {
  const full = isAbsolute(path) ? path : join(folder, path);
  const inside = relative(folder, full);
  if (inside === "" || inside.startsWith("..") || isAbsolute(inside)) {
    throw new Error(`${path} is not inside the folder.`);
  }
  const found = await lstat(full).catch(() => null);
  if (!found) throw new Error(`There is no file ${path}.`);
  if (found.isSymbolicLink()) throw new Error(`${path} is a link, which an import never follows.`);
  if (!found.isFile()) throw new Error(`${path} is not a file.`);
  const posix = inside.split(sep).join("/");
  if (posix.split("/").some((part) => NEVER.has(part) || CREDENTIALS.test(part))) {
    throw new Error(`${path} may hold credentials, so it is never imported.`);
  }
  if (await linkOnTheWay(folder, posix)) {
    throw new Error(`${path} is reached through a link, which an import never follows.`);
  }
  return posix;
}

export interface History {
  /** The latest date of a commit that changed it, in milliseconds. */
  date: number;
  /** Authors' names as git maps them, newest first, each once. */
  authors: string[];
}

/** What git says of each file in the folder's history, by path inside the folder. */
export async function historyOf(root: string): Promise<Map<string, History>> {
  const folder = await folderOf(root);
  const reader = await readerOf(folder);
  const history = new Map<string, History>();
  let log: string;
  try {
    if (reader.head === null) return history;
    log = await reader.git([
      "log",
      "-z",
      "--no-renames",
      "--no-ext-diff",
      "--no-textconv",
      "--relative",
      "--name-only",
      "--format=%x1e%cI%x1f%aN",
      reader.head,
      "--",
      ".",
    ]);
  } catch {
    throw new Error(
      "Can't read the folder's git history, so nothing was sent. Part of it may not be on this computer. Import a full clone, or a copy without .git.",
    );
  } finally {
    await reader.done();
  }
  for (const record of log.split("\x1e")) {
    const end = record.indexOf("\0");
    if (end < 0) continue;
    const [when, name] = record.slice(0, end).split("\x1f");
    const date = Date.parse(when ?? "");
    if (!Number.isFinite(date)) continue;
    const paths = record
      .slice(end + 1)
      .replace(/^\n/, "")
      .split("\0")
      .filter(Boolean);
    for (const path of paths) {
      const seen = history.get(path);
      if (!seen) {
        history.set(path, { date, authors: name ? [name] : [] });
      } else {
        // Commits can be dated out of order, so the last change is the latest date, not the first seen.
        seen.date = Math.max(seen.date, date);
        if (name && !seen.authors.includes(name)) seen.authors.push(name);
      }
    }
  }
  return history;
}
