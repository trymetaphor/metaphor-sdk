// Which files an import reads, and what git says of each.
//
// git lists the files in every case, so .gitignore is read exactly as git reads it. A folder
// that is no repo is listed through an empty repo made in a temporary folder, with the folder as
// its work tree, so nothing is written into the folder.
//
// git runs with no shell, and with the settings that would run a command of the repo's own
// choosing turned off, since an import may read a repo someone else made.

import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { type FileHandle, lstat, mkdtemp, open, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** The files a person names by `--file` may not be these, which hold credentials. */
const CREDENTIALS =
  /^(\.env.*|.*\.(pem|key|p12|pfx|jks|keystore|asc|gpg|kdbx)|id_(rsa|dsa|ecdsa|ed25519).*|\.npmrc|\.pypirc|\.netrc|\.git-credentials|credentials(\..*)?)$/i;
/** What an import takes by itself: markdown. */
const MARKDOWN = /\.(md|mdx)$/i;
/** Folders an import never reads, whatever git says. */
const NEVER = new Set([".git", ".metaphor", "node_modules"]);

/**
 * Settings that would make git run a command, or read more than the folder, turned off for
 * every call. `core.fsmonitor` runs a command named in the repo's own config.
 */
const SAFE = [
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.untrackedCache=false",
  "-c",
  "log.showSignature=false",
  "-c",
  "core.quotePath=false",
];

const ENV = {
  // No prompt for credentials, no pager, and no editor: nothing here waits on a person.
  GIT_TERMINAL_PROMPT: "0",
  GIT_PAGER: "cat",
  GIT_OPTIONAL_LOCKS: "0",
};

interface Git {
  args: string[];
  env: NodeJS.ProcessEnv;
  done: () => Promise<void>;
}

async function git(git: Git, args: string[]): Promise<string> {
  const { stdout } = await run("git", [...SAFE, ...git.args, ...args], {
    env: git.env,
    maxBuffer: 512 * 1024 * 1024,
    encoding: "utf8",
  });
  return stdout;
}

/** The parent environment without what points git at another repo or config. */
function cleanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (name.startsWith("GIT_")) continue;
    env[name] = value;
  }
  return { ...env, ...ENV };
}

/** How to run git on the folder: in its own repo, or through a temporary empty one. */
async function gitFor(root: string): Promise<{ git: Git; repo: boolean }> {
  const env = cleanEnv();
  try {
    const { stdout } = await run(
      "git",
      [...SAFE, "-C", root, "rev-parse", "--is-inside-work-tree"],
      { env, encoding: "utf8" },
    );
    if (stdout.trim() === "true") {
      return { git: { args: ["-C", root], env, done: async () => {} }, repo: true };
    }
  } catch {
    // Not a repo: list it through an empty one below.
  }
  const dir = await mkdtemp(join(tmpdir(), "metaphor-brain-"));
  const gitDir = join(dir, "git");
  await run("git", [...SAFE, "init", "-q", "--bare", gitDir], { env });
  return {
    git: {
      args: [`--git-dir=${gitDir}`, `--work-tree=${root}`, "-C", root],
      env,
      done: () => rm(dir, { recursive: true, force: true }),
    },
    repo: false,
  };
}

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

  const { git: runner } = await gitFor(folder);
  try {
    const ignore = join(folder, ".metaphorignore");
    const extra = (await stat(ignore).catch(() => null))?.isFile()
      ? [`--exclude-from=${ignore}`]
      : [];
    const listed = await git(runner, [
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
      if (parts.some((part) => NEVER.has(part))) continue;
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
    const ignored = await ignoredOf(runner, named, extra);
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
    await runner.done();
  }
}

/**
 * Paths that .gitignore or .metaphorignore names: tracked files, which `ls-files --cached` lists
 * whatever the patterns say, and the named files, which are taken besides what git lists.
 */
async function ignoredOf(runner: Git, named: string[], extra: string[]): Promise<Set<string>> {
  const tracked = await git(runner, [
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
      : await git(runner, [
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
  if (await linkOnTheWay(folder, path)) return null;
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
  const { git: runner, repo } = await gitFor(folder);
  const history = new Map<string, History>();
  if (!repo) {
    await runner.done();
    return history;
  }
  let log: string;
  try {
    log = await git(runner, [
      "log",
      "-z",
      "--no-renames",
      "--no-ext-diff",
      "--no-textconv",
      "--relative",
      "--name-only",
      "--format=%x1e%cI%x1f%aN",
      "--",
      ".",
    ]);
  } catch {
    // A repo with no commits yet has no history.
    return history;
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
