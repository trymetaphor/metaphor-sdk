// Writes an export file as a folder of markdown, and commits the folder to git, so each
// export is a diff against the last.
//
// The folder is the export's own: new, empty, or made by an earlier export, which leaves a mark
// in `.metaphor/brain-export.json`. Each export clears it, all but `.git` and `.metaphor`, and
// writes it again, so a memory forgotten since the last export leaves the folder too. Files are
// made new, never opened through a link, in folders the export makes itself.

import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, realpath, rm } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import {
  type ExportFile,
  ExportFileError,
  PATH_BYTES_MAX,
  planExport,
  readExport,
} from "./export-plan.ts";

const run = promisify(execFile);

const MARK_DIR = ".metaphor";
const MARK = "brain-export.json";
/** What the export leaves when it clears the folder. */
const KEEP = new Set([".git", MARK_DIR]);

/**
 * git's settings for every call, on a `.git` already checked by `gitIsPlain`: nothing runs a
 * command of the repo's choosing, a file is
 * committed byte for byte, and the commit is the tool's own, so no person's email is written.
 */
const SAFE = [
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.autocrlf=false",
  "-c",
  "core.safecrlf=false",
  "-c",
  "commit.gpgSign=false",
  "-c",
  "user.name=metaphor-brain",
  "-c",
  "user.email=metaphor-brain@localhost",
];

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
  // A path is refused before the folder is cleared, not when it fails to be made after.
  const plan = planExport(exported.memories, PATH_BYTES_MAX - Buffer.byteLength(`${folder}/`));

  await clear(folder);
  await writeMark(folder);
  for (const [path, text] of [...plan.files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    await writeInside(folder, path, text);
  }
  const commit = await commitAll(folder, exported, plan.files.size);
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
  const entries = await readdir(folder);
  if (entries.length === 0) return folder;
  const mark = await lstat(join(folder, MARK_DIR, MARK)).catch(() => null);
  const markDir = await lstat(join(folder, MARK_DIR)).catch(() => null);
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

/** The settings `git init` writes, and no others: another could run a command, as a filter does. */
const GIT_SETTINGS = new Set([
  "core.repositoryformatversion",
  "core.filemode",
  "core.bare",
  "core.logallrefupdates",
  "core.ignorecase",
  "core.precomposeunicode",
]);

/**
 * Whether a `.git` is as `git init` and commits leave it: no link anywhere in it, which git
 * would write through, no attributes file, and no setting `git init` doesn't write.
 */
async function gitIsPlain(folder: string): Promise<boolean> {
  const dir = join(folder, ".git");
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isSymbolicLink()) return false;
  }
  if (await lstat(join(dir, "info", "attributes")).catch(() => null)) return false;
  const settings = await git(folder, [
    "config",
    "--local",
    "--no-includes",
    "--name-only",
    "--list",
  ]);
  return settings
    .split("\n")
    .filter((name) => name !== "")
    .every((name) => GIT_SETTINGS.has(name));
}

/** Removes all but `.git` and `.metaphor`. A link is removed, never followed. */
async function clear(folder: string): Promise<void> {
  for (const entry of await readdir(folder)) {
    if (KEEP.has(entry)) continue;
    await rm(join(folder, entry), { recursive: true, force: true });
  }
}

async function writeMark(folder: string): Promise<void> {
  const dir = join(folder, MARK_DIR);
  if (!(await lstat(dir).catch(() => null))) await mkdir(dir, { mode: 0o700 });
  await rm(join(dir, MARK), { force: true });
  await writeNew(join(dir, MARK), `${JSON.stringify({ version: 1 })}\n`);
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
  await writeNew(full, text);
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

/** The environment for git, without what points it at another repo or config. */
function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (name.startsWith("GIT_")) continue;
    env[name] = value;
  }
  return { ...env, GIT_TERMINAL_PROMPT: "0", GIT_PAGER: "cat", GIT_CONFIG_NOSYSTEM: "1" };
}

async function git(folder: string, args: string[]): Promise<string> {
  const { stdout } = await run("git", [...SAFE, "-C", folder, ...args], {
    env: gitEnv(),
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return stdout;
}

/** Commits the folder as it now is, or answers null when nothing changed. */
async function commitAll(
  folder: string,
  exported: ExportFile,
  files: number,
): Promise<string | null> {
  if (!(await lstat(join(folder, ".git")).catch(() => null))) {
    await git(folder, ["init", "-q", "--initial-branch=main"]);
  }
  // -f: what a global or the repo's own ignore names is still the brain's, so it is committed.
  await git(folder, ["add", "-A", "-f", "--", "."]);
  const status = await git(folder, ["status", "--porcelain", "-z"]);
  if (status === "") return null;
  const when = Number.isFinite(Date.parse(exported.exportedAt))
    ? new Date(Date.parse(exported.exportedAt)).toISOString()
    : "an unknown time";
  const subject = `Export from Metaphor at ${when}`;
  const body = exported.complete ? `${files} files.` : `${files} files, from part of an export.`;
  await git(folder, ["commit", "-q", "--no-verify", "-m", subject, "-m", body]);
  return (await git(folder, ["rev-parse", "--short", "HEAD"])).trim();
}

/** Whether `path` is below `folder`, not the folder itself. */
function isInside(folder: string, path: string): boolean {
  const rel = relative(folder, path);
  return rel !== "" && !isAbsolute(rel) && rel.split(sep)[0] !== "..";
}
