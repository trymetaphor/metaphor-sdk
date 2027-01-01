// Writes an export file as a folder of markdown, and commits the folder to git, so each
// export is a diff against the last.
//
// The folder is the export's own: new, empty, or made by an earlier export, which leaves a mark
// in `.metaphor/brain-export.json`. Each export takes the place of all it holds but `.git` and
// `.metaphor`, so a memory forgotten since the last export leaves the folder too. It deletes only
// what the folder's last commit has, and stops first if there is anything else (folder.ts). Files
// are made new, never opened through a link, in folders the export makes itself.

import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, realpath, rename, rm } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  type ExportFile,
  ExportFileError,
  foldOf,
  PATH_BYTES_MAX,
  planExport,
  readExport,
} from "./export-plan.ts";
import {
  dropEmpty,
  gitHash,
  type Hashes,
  hashesOf,
  isFromMacos,
  isThere,
  lookAt,
  moveNew,
  remove,
} from "./folder.ts";
import { runGit, settingsOf, wholeBlobs } from "./git.ts";
import { EXPORT_DIR, lockState } from "./state.ts";

const MARK_DIR = EXPORT_DIR;
const MARK = "brain-export.json";
/** A file being written, before it takes its path whole. */
const PART = "brain-export.part";
/** A new repo being made, before it takes its place whole. */
const NEW_REPO = "brain-export.repo";
/** What an export or import makes before a mark. A folder with no more than this is still empty. */
const isBegun = (name: string) => /^(\.gitignore|brain\.lock|.*\.tmp|\._.*)$/.test(name);
/** The commit is the tool's own, so no person's email is written. */
const AUTHOR = ["-c", "user.name=metaphor-brain", "-c", "user.email=metaphor-brain@localhost"];

export interface ExportOptions {
  /** The export file, as the console downloads it. */
  file: string;
  /** The folder to write. */
  folder: string;
  /** Write a file that holds part of an export. Files it lacks leave the folder. */
  partial?: boolean;
}

export interface ExportReport {
  /** Files rebuilt at the path they were imported from. */
  rebuilt: number;
  /** Memories written in the log, under `memories/`. */
  logged: number;
  /** Memories with a `File:` line kept in the log instead, by reason. */
  refused: Array<{ reason: string; count: number }>;
  /** The commit made, or null when nothing changed since the last export. */
  commit: string | null;
}

/**
 * Reads the export file's lines. Only a line feed ends a line: a memory may hold U+2028 or
 * U+2029, which JSON leaves as they are and readline would split on.
 */
async function readExportFile(path: string): Promise<ExportFile> {
  const text = await readFile(path, "utf8").catch((error: unknown) => {
    throw new Error(`Can't read ${path}: ${codeOf(error) ?? "unknown error"}.`);
  });
  return readExport(
    text.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line)),
  );
}

const codeOf = (error: unknown) =>
  error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;

/** Writes the folder and commits it. */
export async function exportBrain(options: ExportOptions): Promise<ExportReport> {
  const file = resolve(options.file);
  const target = resolve(options.folder);
  const exported = await readExportFile(file);
  if (!exported.complete && !options.partial) {
    throw new ExportFileError(
      `The file holds part of an export (${exported.reason ?? "no reason given"}), so files it lacks would leave the folder. Export again, or pass --partial to write it anyway.`,
    );
  }
  const folder = await folderFor(target);
  if (isInside(folder, await realpath(file))) {
    throw new Error("Keep the export file outside the folder, which each export clears.");
  }
  const unlock = await lockState(folder);
  try {
    return await writeExport(folder, exported);
  } finally {
    await unlock();
  }
}

async function writeExport(folder: string, exported: ExportFile): Promise<ExportReport> {
  // A path is refused before anything changes, not when it fails to be made after.
  const plan = planExport(exported.memories, PATH_BYTES_MAX - Buffer.byteLength(`${folder}/`));
  const planned = new Map([...plan.files].map(([path, text]) => [path, gitHash(text)]));
  await refuseBusy(folder);
  const last = await committed(folder);
  const { going, staying } = await lookAt(folder, planned, last, await staged(folder));

  await writeMark(folder);
  // A stopped export may have left one.
  await rm(join(folder, MARK_DIR, PART), { force: true });
  for (const path of going) await remove(folder, path, last);
  await dropEmpty(folder);
  const stays = new Set(staying.map(foldOf));
  for (const [path, text] of [...plan.files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (stays.has(foldOf(path)) && (await isThere(join(folder, path)))) continue;
    await writeInside(folder, path, text);
  }
  const commit = await commitAll(folder, exported, [...plan.files.keys()]);
  return {
    rebuilt: plan.rebuilt,
    logged: plan.logged,
    refused: [...plan.refused].map(([reason, count]) => ({ reason, count })),
    commit,
  };
}

/**
 * The folder, made if it doesn't exist. One that exists must be empty or an earlier export's,
 * and neither it nor its `.git` nor its mark may be a link.
 */
async function folderFor(target: string): Promise<string> {
  const found = await lstat(target).catch(() => null);
  if (!found) {
    await mkdir(target, { mode: 0o700 });
    return realpath(target);
  }
  if (found.isSymbolicLink() || !found.isDirectory()) {
    throw new Error(`${target} is not a folder, or is a link to one.`);
  }
  const folder = await realpath(target);
  const entries: string[] = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (!(await isFromMacos(folder, entry))) entries.push(entry.name);
  }
  if (entries.length === 0) return folder;
  const mark = await lstat(join(folder, MARK_DIR, MARK)).catch(() => null);
  const markDir = await lstat(join(folder, MARK_DIR)).catch(() => null);
  // An export was stopped before it wrote a file.
  if (entries.join() === MARK_DIR && !mark && markDir?.isDirectory()) {
    if ((await readdir(join(folder, MARK_DIR))).every(isBegun)) return folder;
  }
  if (!mark?.isFile() || !markDir?.isDirectory() || markDir.isSymbolicLink()) {
    throw new Error(
      `${target} holds files an export didn't write. Give a new or empty folder, or one an earlier export wrote.`,
    );
  }
  const git = await lstat(join(folder, ".git")).catch(() => null);
  if (git && (git.isSymbolicLink() || !git.isDirectory())) {
    throw new Error(`${target}/.git is not a folder of its own, so the export won't commit there.`);
  }
  if (git && !(await gitIsPlain(folder))) {
    throw new Error(
      `${target}/.git holds a link, attributes or settings an export doesn't make, so the export won't commit there.`,
    );
  }
  return folder;
}

/** The settings `git init` writes, and what each may say. Another could run a command. */
const YES_OR_NO = /^(true|false)$/;
const GIT_SETTINGS = new Map([
  ["core.repositoryformatversion", /^0$/],
  ["core.bare", /^false$/],
  ["core.filemode", YES_OR_NO],
  ["core.logallrefupdates", YES_OR_NO],
  ["core.ignorecase", YES_OR_NO],
  ["core.precomposeunicode", YES_OR_NO],
]);

/**
 * Whether a `.git` is as `git init` and commits leave it: no link anywhere in it, which git
 * would write through, no attributes file, nothing that names another repo, and no setting
 * `git init` doesn't write.
 */
async function gitIsPlain(folder: string): Promise<boolean> {
  const dir = join(folder, ".git");
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() && !entry.isDirectory()) return false;
  }
  for (const path of ["info/attributes", "commondir", "objects/info/alternates"]) {
    if (await lstat(join(dir, path)).catch(() => null)) return false;
  }
  const config = await readFile(join(dir, "config")).catch(() => null);
  if (config === null) return false;
  const settings = await settingsOf(config).catch(() => null);
  return settings?.every(([name, value]) => GIT_SETTINGS.get(name)?.test(value)) ?? false;
}

/** Marks the folder as an export's own. A mark that is there stays, so it is never without one. */
async function writeMark(folder: string): Promise<void> {
  const mark = join(folder, MARK_DIR, MARK);
  if ((await lstat(mark).catch(() => null))?.isFile()) return;
  await writeNew(mark, `${JSON.stringify({ version: 1 })}\n`);
}

/**
 * Writes a file at a path inside the folder, making the folders on the way. Each folder on the
 * way must be a folder and not a link, and the file must not exist yet, so nothing is written
 * outside the folder or over another file.
 */
export async function writeInside(folder: string, path: string, text: string): Promise<void> {
  const parts = path.split("/");
  if (parts.some((part) => part === "" || part === "." || part === ".." || part.includes("\0"))) {
    throw new Error("A path isn't plain. Nothing more is written.");
  }
  let at = folder;
  for (const part of parts.slice(0, -1)) {
    at = join(at, part);
    const found = await lstat(at).catch(() => null);
    if (!found) {
      await mkdir(at, { mode: 0o700 }).catch((error: unknown) => {
        throw new Error(
          `Can't make a folder in the folder (${codeOf(error) ?? "unknown error"}). Nothing more is written.`,
        );
      });
      continue;
    }
    if (found.isSymbolicLink() || !found.isDirectory()) {
      throw new Error(
        "A folder on the way to a file is a link or a file. Nothing more is written.",
      );
    }
  }
  const full = join(at, parts.at(-1) ?? "");
  if (dirname(full) !== at || !isInside(folder, full)) {
    throw new Error("A path left the folder. Nothing more is written.");
  }
  // Whole or not at all, so a run stopped here leaves no half of a file.
  const part = join(folder, MARK_DIR, PART);
  await rm(part, { force: true });
  await writeNew(part, text);
  await moveNew(part, full).catch(() => {
    throw new Error(
      "Can't make a file in the folder: something is there already. Nothing more is written.",
    );
  });
}

/** Makes a file that doesn't exist yet. O_EXCL refuses a link or a file already there. */
async function writeNew(full: string, text: string): Promise<void> {
  const handle = await open(
    full,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  ).catch((error: unknown) => {
    throw new Error(
      `Can't make a file in the folder (${codeOf(error) ?? "unknown error"}). Nothing more is written.`,
    );
  });
  try {
    await handle.writeFile(text, "utf8");
  } finally {
    await handle.close();
  }
}

/** Has git work in the folder's own `.git`, already checked by `gitIsPlain`, and in no other. */
const inFolder = (folder: string) => [
  ...AUTHOR,
  ...["-C", folder, `--git-dir=${join(folder, ".git")}`, "--work-tree=."],
];
const git = (folder: string, args: string[], input = "") =>
  runGit([...inFolder(folder), ...args], { input });

const hasGit = async (folder: string) =>
  (await lstat(join(folder, ".git")).catch(() => null)) !== null;

/** What git leaves in `.git` while it works, or while a person has yet to finish something. */
const BUSY = ["index.lock", "HEAD.lock"];
const UNFINISHED = [
  ...["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD"],
  ...["rebase-merge", "rebase-apply"],
];

/** Stops before anything changes where git could not commit, or would commit more than this. */
async function refuseBusy(folder: string): Promise<void> {
  const inGit = (name: string) => isThere(join(folder, ".git", name));
  for (const name of BUSY) {
    if (!(await inGit(name))) continue;
    throw new Error(
      `git is at work in the folder, or was stopped there. Nothing was changed. If it isn't running, delete .git/${name}, then run the export again.`,
    );
  }
  for (const name of UNFINISHED) {
    if (!(await inGit(name))) continue;
    throw new Error(
      "The folder's git is in the middle of a merge, a rebase or a pick. Nothing was changed. Finish or abort it, then run the export again.",
    );
  }
}

/** The files the folder's last commit holds, and git can give back. None where there is no commit. */
async function committed(folder: string): Promise<Hashes> {
  if (!(await hasGit(folder))) return new Map();
  const isCommit = await git(folder, ["rev-parse", "-q", "--verify", "HEAD^{commit}"]).then(
    () => true,
    () => false,
  );
  if (!isCommit) return new Map();
  const tree = await git(folder, ["ls-tree", "-r", "-z", "--full-tree", "HEAD"]);
  const files = tree.split("\0").flatMap((line): Array<[string, string]> => {
    const [, hash, path] = /^[0-7]+ blob ([0-9a-f]+)\t(.+)$/s.exec(line) ?? [];
    return hash === undefined || path === undefined ? [] : [[path, hash]];
  });
  // A commit can name what a bad copy of the repo lost or damaged.
  const whole = await wholeBlobs(
    inFolder(folder),
    files.map(([, hash]) => hash),
  );
  return hashesOf(files.filter(([, hash]) => whole.has(hash)));
}

/** What `git add` holds for the next commit, which may be kept nowhere else. */
async function staged(folder: string): Promise<Array<[path: string, hash: string]>> {
  if (!(await hasGit(folder))) return [];
  const listed = await git(folder, ["ls-files", "-z", "--stage"]);
  return listed.split("\0").flatMap((line): Array<[string, string]> => {
    const [, hash, path] = /^[0-7]+ ([0-9a-f]+) [0-3]\t(.+)$/s.exec(line) ?? [];
    return hash === undefined || path === undefined ? [] : [[path, hash]];
  });
}

/** Makes the folder's repo, whole or not at all. */
async function makeRepo(folder: string): Promise<void> {
  const made = join(folder, MARK_DIR, NEW_REPO);
  await rm(made, { recursive: true, force: true });
  await runGit(["init", "-q", "--initial-branch=main", "--template=", made]);
  await rename(join(made, ".git"), join(folder, ".git"));
  await rm(made, { recursive: true, force: true });
}

/**
 * Commits the export's files and its mark, and nothing else that is or came into the folder.
 * Answers null when nothing changed.
 */
async function commitAll(
  folder: string,
  exported: ExportFile,
  written: readonly string[],
): Promise<string | null> {
  if (!(await hasGit(folder))) await makeRepo(folder);
  // Of `.metaphor`, only the mark: the importer's record is its owner's. git on a Mac keeps a path
  // in one Unicode form, and would take another for a second file.
  const paths = [...written, `${MARK_DIR}/${MARK}`]
    .map((path) => (process.platform === "darwin" ? path.normalize("NFC") : path))
    .map((path) => `${path}\0`);
  await git(folder, ["read-tree", "--empty"]);
  await git(folder, ["update-index", "--add", "-z", "--stdin"], paths.join(""));
  const changed = await git(folder, ["diff", "--cached", "--no-ext-diff", "--name-only", "-z"]);
  if (changed === "") return null;
  const when = Number.isFinite(Date.parse(exported.exportedAt))
    ? new Date(Date.parse(exported.exportedAt)).toISOString()
    : "an unknown time";
  const subject = `Export from Metaphor at ${when}`;
  const body = exported.complete
    ? `${written.length} files.`
    : `${written.length} files, from part of an export.`;
  await git(folder, ["commit", "-q", "--no-verify", "-m", subject, "-m", body]);
  return (await git(folder, ["rev-parse", "--short", "HEAD"])).trim();
}

/** Whether `path` is below `folder`, not the folder itself. */
function isInside(folder: string, path: string): boolean {
  const rel = relative(folder, path);
  return rel !== "" && !isAbsolute(rel) && rel.split(sep)[0] !== "..";
}
