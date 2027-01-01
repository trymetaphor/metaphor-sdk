// How this package runs git, and how an import reads the repo a folder is in.
//
// An import runs git in an empty repo of its own, in a temporary folder. That one gets what it
// needs as data: the index, the ignore patterns, where the objects are and which commit is checked
// out. Each is read here, as a plain file that no link leads to. So nothing is written into the
// folder's own `.git`, and none of its settings apply.

import { execFile, spawn } from "node:child_process";
import { createHash, type Hash } from "node:crypto";
import { constants } from "node:fs";
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { devNull, homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** Settings for every call. Each one names what git would otherwise look for by itself. */
const SAFE = [
  "core.fsmonitor=false",
  "core.untrackedCache=false",
  `core.hooksPath=${devNull}`,
  `core.attributesFile=${devNull}`,
  "core.quotePath=false",
  "core.autocrlf=false",
  "core.safecrlf=false",
  "log.showSignature=false",
  "commit.gpgSign=false",
].flatMap((setting) => ["-c", setting]);

/** The parent environment without what points git at another repo or settings. */
function cleanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (!name.toUpperCase().startsWith("GIT_")) env[name] = value;
  }
  return {
    ...env,
    // No prompt, no pager and no editor: nothing here waits on a person.
    GIT_TERMINAL_PROMPT: "0",
    GIT_PAGER: "cat",
    GIT_OPTIONAL_LOCKS: "0",
    // Nothing here needs a network.
    GIT_ALLOW_PROTOCOL: "none",
    GIT_NO_LAZY_FETCH: "1",
    GIT_NO_REPLACE_OBJECTS: "1",
  };
}

/** The same, with only the settings this package gives. */
const ownEnv = (): NodeJS.ProcessEnv => ({
  ...cleanEnv(),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: devNull,
  GIT_ATTR_NOSYSTEM: "1",
});

export async function runGit(
  args: readonly string[],
  { env = ownEnv(), input = "" }: { env?: NodeJS.ProcessEnv; input?: Uint8Array | string } = {},
): Promise<string> {
  const ran = run("git", [...SAFE, ...args], {
    env,
    maxBuffer: 512 * 1024 * 1024,
    encoding: "utf8",
  });
  // git may end before it has read it all. What it says of that is the error to show.
  ran.child.stdin?.on("error", () => {});
  ran.child.stdin?.end(input);
  return (await ran).stdout;
}

/**
 * Which of these files git can give back whole. Each is read to its end and hashed: a damaged one
 * can still say what it is and how long.
 */
export async function wholeBlobs(
  args: readonly string[],
  hashes: Iterable<string>,
): Promise<Set<string>> {
  const whole = new Set<string>();
  let left = [...new Set(hashes)];
  while (left.length > 0) {
    const answered = await readBlobs([...args, "cat-file", "--batch"], left, whole);
    // git ends at one it can't read. The ones after it are asked for again.
    left = left.slice(answered + 1);
  }
  return whole;
}

/** Adds each file that is whole to `whole`, and says how many git answered for before it ended. */
function readBlobs(
  args: readonly string[],
  asked: readonly string[],
  whole: Set<string>,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const git = spawn("git", [...SAFE, ...args], {
      env: ownEnv(),
      stdio: ["pipe", "pipe", "ignore"],
    });
    let answered = 0;
    let head = "";
    let body: { hash: Hash; left: number } | null = null;
    git.stdout.on("data", (chunk: Buffer) => {
      let at = 0;
      while (at < chunk.length) {
        if (body === null) {
          // `<hash> blob <size>`, or `<hash> missing`, on a line of its own.
          const end = chunk.indexOf("\n", at);
          head += chunk.toString("latin1", at, end < 0 ? chunk.length : end);
          if (end < 0) return;
          at = end + 1;
          const size = / blob ([0-9]+)$/.exec(head)?.[1];
          head = "";
          if (size === undefined) answered++;
          else body = { hash: createHash("sha1").update(`blob ${size}\0`), left: Number(size) };
        } else if (body.left > 0) {
          const part = chunk.subarray(at, at + body.left);
          body.hash.update(part);
          body.left -= part.length;
          at += part.length;
        } else {
          // The line end after the bytes.
          at++;
          const hash = body.hash.digest("hex");
          if (hash === asked[answered]) whole.add(hash);
          answered++;
          body = null;
        }
      }
    });
    // git may end before it has read it all.
    git.stdin.on("error", () => {});
    git.on("error", reject);
    git.on("close", () => resolve(answered));
    git.stdin.end(asked.map((hash) => `${hash}\n`).join(""));
  });
}

/**
 * The settings a config file holds, in order, each name in lower case but for its middle part. git
 * is given the bytes to parse and nothing else, so it acts on none of them and follows no include.
 */
export async function settingsOf(config: Uint8Array): Promise<Array<[string, string]>> {
  const listed = await runGit(["config", "--file", "-", "--no-includes", "--null", "--list"], {
    input: config,
  }).catch(() => {
    throw refusal("has settings that can't be read");
  });
  return listed
    .split("\0")
    .filter(Boolean)
    .map((line) => {
      const end = line.indexOf("\n");
      // A name alone is git's short way to say true.
      return end < 0 ? [line, "true"] : [line.slice(0, end), line.slice(end + 1)];
    });
}

const refusal = (what: string) =>
  new Error(
    `The folder's .git ${what}, which an import doesn't read, so nothing was sent. Import a fresh clone, or a copy without .git.`,
  );

/**
 * A file inside a `.git`, or null if there is none or a folder has its name. It must be plain, with
 * no link on the way.
 */
export async function readPlain(dir: string, path: string): Promise<Buffer | null> {
  let at = dir;
  const parts = path.split("/");
  for (const [n, part] of parts.entries()) {
    at = join(at, part);
    const found = await lstat(at).catch(() => null);
    if (!found) return null;
    if (found.isSymbolicLink()) throw refusal("holds a link");
    if (found.isDirectory() !== n < parts.length - 1) return null;
    if (!found.isDirectory() && !found.isFile()) throw refusal("holds what is no file");
  }
  const handle = await open(at, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

interface Repo {
  /** The folder that holds `.git`. */
  top: string;
  /** Where HEAD and the index are. */
  dir: string;
  /** Where the rest is. It is another place in a worktree made by `git worktree`. */
  common: string;
}

const oneLine = (text: Buffer | null) => text?.toString("utf8").replace(/[\r\n]+$/, "");

/** The repo whose `.git` is in this folder. Null where git would look further up. */
async function repoAt(top: string): Promise<Repo | "broken" | null> {
  const path = join(top, ".git");
  const found = await lstat(path).catch(() => null);
  if (!found) return null;
  if (found.isSymbolicLink()) throw refusal("is a link");
  let dir = path;
  if (found.isFile()) {
    const to = /^gitdir: ([^\0\r\n]+)$/.exec(oneLine(await readPlain(top, ".git")) ?? "")?.[1];
    const real = to === undefined ? null : await realpath(resolve(top, to)).catch(() => null);
    // As where a worktree's repo was deleted, or is on another computer.
    if (real === null) return "broken";
    dir = real;
  }
  if (!(await lstat(join(dir, "HEAD")).catch(() => null))) return found.isFile() ? "broken" : null;
  const other = oneLine(await readPlain(dir, "commondir"));
  if (other !== undefined && !found.isFile()) throw refusal("names another repo");
  const common = other === undefined ? dir : await realpath(resolve(dir, other)).catch(() => null);
  const objects = common && (await lstat(join(common, "objects")).catch(() => null));
  if (!common || !objects) return found.isFile() ? "broken" : null;
  if (!objects.isDirectory()) throw refusal("holds a link");
  return { top, dir, common };
}

/** The repo a folder is in, found as git finds it: up to the disk's own top, and no further. */
async function repoOf(folder: string): Promise<Repo | null> {
  const { dev } = await stat(folder);
  for (let at = folder; ; at = dirname(at)) {
    if ((await stat(at)).dev !== dev) return null;
    const repo = await repoAt(at);
    if (repo !== null) return repo === "broken" ? null : repo;
    if (dirname(at) === at) return null;
  }
}

const HASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
/** A branch's name, by git's own rules for one. */
const BRANCH =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: a branch's name may hold none.
  /^refs\/heads\/(?!.*(?:\.\.|\/\/|@\{|\/\.|\.lock(?:\/|$)|[/.]$))[^./\x00-\x20\x7f~^:?*[\\][^\x00-\x20\x7f~^:?*[\\]*$/;

/** The commit that is checked out. Null in a repo with no commit yet. */
async function headOf({ dir, common }: Repo): Promise<string | null> {
  const head = oneLine(await readPlain(dir, "HEAD")) ?? "";
  if (HASH.test(head)) return head;
  let name = branchIn(head);
  if (name === null) throw refusal("has a HEAD that names no branch");
  // A branch can stand for another one.
  for (let hop = 0; hop < 5; hop++) {
    const loose = oneLine(await readPlain(common, name));
    if (loose === undefined) return packedIn(common, name);
    if (HASH.test(loose)) return loose;
    name = branchIn(loose);
    if (name === null) break;
  }
  throw refusal("has a branch that names no commit");
}

const branchIn = (text: string): string | null => {
  const name = /^ref: *(.+)$/.exec(text)?.[1] ?? "";
  return BRANCH.test(name) ? name : null;
};

/** A branch's commit in the one file git packs many branches into. */
async function packedIn(common: string, branch: string): Promise<string | null> {
  const packed = (await readPlain(common, "packed-refs"))?.toString("utf8") ?? "";
  const line = packed.split("\n").find((each) => each.slice(each.indexOf(" ") + 1) === branch);
  if (line === undefined) return null;
  const hash = line.slice(0, line.indexOf(" "));
  if (!HASH.test(hash)) throw refusal("has a branch that names no commit");
  return hash;
}

/** Settings that name a file which says what an import takes, or whose name an author has. */
const FILES = ["core.excludesfile", "mailmap.file"];

/** A repo's own settings, by name, the last value of each. Nothing here acts on them. */
async function settingsIn(repo: Repo): Promise<Map<string, string>> {
  const listed = await settingsOf((await readPlain(repo.common, "config")) ?? Buffer.alloc(0));
  const settings = new Map(listed);
  if (isYes(settings.get("extensions.worktreeconfig"))) {
    const own = await settingsOf((await readPlain(repo.dir, "config.worktree")) ?? Buffer.alloc(0));
    listed.push(...own);
    for (const [name, value] of own) settings.set(name, value);
  }
  // An include isn't followed. It matters only where it names one of these files.
  await refuseIncluded(listed, repo.common, new Set());
  return settings;
}

const isYes = (value: string | undefined) => /^(true|yes|on|1)$/i.test(value ?? "");
const isInclude = (name: string) => /^include(if\..*)?\.path$/s.test(name);

async function refuseIncluded(
  settings: ReadonlyArray<readonly [string, string]>,
  dir: string,
  seen: Set<string>,
): Promise<void> {
  for (const [name, value] of settings) {
    if (!isInclude(name)) continue;
    const path = await fileAt(value, dir);
    if (path === null || seen.has(path)) continue;
    seen.add(path);
    const included = await settingsOf(await readFile(path));
    if (included.some(([each]) => FILES.includes(each))) {
      throw refusal("names an ignore file or a mailmap in settings it includes");
    }
    await refuseIncluded(included, dirname(path), seen);
  }
}

/** A file that a setting names, or null if there is no plain file there. */
async function fileAt(named: string, from: string): Promise<string | null> {
  const value = named.replace(/^:\(optional\)/, "");
  if (value === "") return null;
  const path = value.startsWith("~/") ? join(homedir(), value.slice(2)) : resolve(from, value);
  return (await stat(path).catch(() => null))?.isFile() ? path : null;
}

/**
 * A file the person's own settings name. Those can depend on where a repo is and on its branch, so
 * git is told where it is. It takes the repo's own settings from `own`, which holds none.
 */
async function mineOf(name: string, own: string, repo: Repo | null): Promise<string> {
  const env = { ...cleanEnv(), GIT_DIR: repo?.dir ?? own, GIT_COMMON_DIR: own };
  const said = await runGit(["config", "--type=path", "--get", name], { env }).catch(() => "");
  return said.replace(/\n$/, "");
}

export interface Reader {
  /** Runs git from the folder, in a repo of the import's own. */
  git: (args: readonly string[]) => Promise<string>;
  /** The commit the folder has checked out. Null if it is in no repo, or in one with no commit. */
  head: string | null;
  done: () => Promise<void>;
}

/** What reads a folder with git, whether or not it is in a repo. Nothing is written in either. */
export async function readerOf(folder: string): Promise<Reader> {
  const repo = await repoOf(folder);
  const temporary = await mkdtemp(join(tmpdir(), "metaphor-brain-"));
  const done = () => rm(temporary, { recursive: true, force: true });
  try {
    const own = join(temporary, "git");
    const theirs = repo ? await settingsIn(repo) : new Map<string, string>();
    const format = (theirs.get("extensions.objectformat") ?? "sha1").toLowerCase();
    if (format !== "sha1" && format !== "sha256") throw refusal("has objects of an unknown format");
    if ((theirs.get("extensions.refstorage") ?? "files").toLowerCase() !== "files") {
      throw refusal("keeps its branches in a newer format");
    }
    await runGit([
      ...["init", "-q", "--bare", "--template="],
      ...(format === "sha256" ? ["--object-format=sha256"] : []),
      own,
    ]);

    const head = repo && (await headOf(repo));
    const top = repo?.top ?? folder;
    const args: string[] = [];
    for (const name of FILES) {
      const path = await fileAt(theirs.get(name) ?? (await mineOf(name, own, repo)), top);
      if (path !== null) args.push("-c", `${name}=${path}`);
    }
    // Where a repo doesn't say, git takes no for an answer.
    if (repo) {
      for (const name of ["core.ignorecase", "core.precomposeunicode"]) {
        args.push("-c", `${name}=${isYes(theirs.get(name))}`);
      }
    }
    args.push("-C", folder, `--git-dir=${own}`, `--work-tree=${top}`);
    const env = ownEnv();
    if (repo) {
      await copyInto(own, repo);
      // git finds the objects there, and would write any of its own to the temporary repo.
      const objects = join(repo.common, "objects").replace(/["\\]/g, "\\$&");
      env.GIT_ALTERNATE_OBJECT_DIRECTORIES = `"${objects}"`;
    }
    return { git: (rest) => runGit([...args, ...rest], { env }), head, done };
  } catch (error) {
    await done();
    throw error;
  }
}

/** Copies what git reads of a repo as data: its index, its own ignore patterns, and its end. */
async function copyInto(own: string, { dir, common }: Repo): Promise<void> {
  const copy = async (from: string, path: string, to: string) => {
    const bytes = await readPlain(from, path);
    if (bytes) await writeFile(join(own, to), bytes, { mode: 0o600 });
  };
  await copy(dir, "index", "index");
  // An index can be kept in two files.
  for (const name of await readdir(dir)) {
    if (/^sharedindex\.[0-9a-f]+$/.test(name)) await copy(dir, name, name);
  }
  // Where the history of a shallow clone ends.
  await copy(common, "shallow", "shallow");
  await mkdir(join(own, "info"), { recursive: true });
  await copy(common, "info/exclude", "info/exclude");
}
