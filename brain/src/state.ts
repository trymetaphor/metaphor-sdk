// The importer's record of what it sent, in .metaphor/brain.json inside the folder.
//
// It holds source IDs, which are hashes of paths, the content's hash and the memories' IDs.
// Never content, and never a path. It is kept where only its owner reads it, and the folder
// it sits in tells git to leave it out, so a team never shares one person's record.

import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";

/** The folder an import or export keeps its own files in, inside the brain's. */
export const EXPORT_DIR = ".metaphor";
const DIR = EXPORT_DIR;
const FILE = "brain.json";
const LOCK = "brain.lock";

/** What was sent for one file. */
export interface FileRecord {
  /** SHA-256 of the file's bytes, in hex. */
  content: string;
  /** The source IDs of its parts, in order. */
  ids: string[];
  /** The memories' IDs the API gave its parts, in order. */
  memories: string[];
  /** Whether every part was read back written. */
  written: boolean;
  /** Source IDs of the version before, forgotten once this one is written. */
  replaces: string[];
}

/** What was sent to one place: an address, a space and a source. */
export interface TargetRecord {
  /** By the file's first source ID. */
  files: Record<string, FileRecord>;
  /** Source IDs still to forget. */
  forget: string[];
  /**
   * Random, and part of every source ID this folder makes, so no other folder makes the same one.
   * A record without one keeps the IDs it names.
   */
  tag?: string;
}

export interface State {
  version: 1;
  targets: Record<string, TargetRecord>;
}

const errnoOf = (error: unknown) =>
  error instanceof Error && "code" in error ? error.code : undefined;

export const emptyTarget = (): TargetRecord => ({ files: {}, forget: [] });

const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function isFileRecord(value: unknown): value is FileRecord {
  return (
    isObject(value) &&
    typeof value.content === "string" &&
    /^[0-9a-f]{64}$/.test(value.content) &&
    isStrings(value.ids) &&
    value.ids.length > 0 &&
    isStrings(value.memories) &&
    typeof value.written === "boolean" &&
    isStrings(value.replaces)
  );
}

function isTarget(value: unknown): value is TargetRecord {
  return (
    isObject(value) &&
    isObject(value.files) &&
    Object.values(value.files).every(isFileRecord) &&
    isStrings(value.forget) &&
    (value.tag === undefined || (typeof value.tag === "string" && /^[0-9a-f]{32}$/.test(value.tag)))
  );
}

function isState(value: unknown): value is State {
  return (
    isObject(value) &&
    value.version === 1 &&
    isObject(value.targets) &&
    Object.values(value.targets).every(isTarget)
  );
}

/**
 * The record in the folder, or an empty one where there is none. A record that can't be read
 * is refused, never taken as empty: that would send every file again.
 */
export async function readState(root: string): Promise<State> {
  await checkDir(root);
  const path = join(root, DIR, FILE);
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (errnoOf(error) === "ENOENT") return { version: 1, targets: {} };
    throw error;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    value = null;
  }
  if (!isState(value)) {
    throw new Error(
      `${join(DIR, FILE)} is not a record this importer can read. Move it away to import every file again.`,
    );
  }
  return value;
}

/**
 * The record's folder must be a folder of its own: a link there would make a run read or write
 * outside the folder it imports.
 */
async function checkDir(root: string): Promise<boolean> {
  const found = await lstat(join(root, DIR)).catch((error: unknown) => {
    if (errnoOf(error) === "ENOENT") return null;
    throw error;
  });
  if (!found) return false;
  if (found.isSymbolicLink() || !found.isDirectory()) {
    throw new Error(`${DIR} is not a folder. Move it away to import into this folder.`);
  }
  return true;
}

async function ensureDir(root: string): Promise<string> {
  const dir = join(root, DIR);
  if (!(await checkDir(root))) await mkdir(dir, { mode: 0o700 });
  await place(dir, ".gitignore", "*\n");
  return dir;
}

/**
 * Writes a file whole: to a new file first, made only if nothing is there, so a link put in its
 * place is never followed, then renamed over the old one, which replaces a link rather than
 * writing through it.
 */
async function place(dir: string, name: string, text: string): Promise<void> {
  const temporary = join(dir, `${name}.${process.pid}.${randomUUID()}.tmp`);
  const handle = await open(temporary, "wx", 0o600);
  try {
    await handle.writeFile(text, "utf8");
  } finally {
    await handle.close();
  }
  try {
    await rename(temporary, join(dir, name));
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/** Writes the record whole, in place of the old one. */
export async function writeState(root: string, state: State): Promise<void> {
  const dir = await ensureDir(root);
  await place(dir, FILE, `${JSON.stringify(state, null, 2)}\n`);
}

/**
 * Holds the folder for one import or export, so neither works on what the other is changing. Returns
 * what lets it go. A run that was killed leaves its lock, which the error says how to clear.
 */
export async function lockState(root: string): Promise<() => Promise<void>> {
  const dir = await ensureDir(root);
  const path = join(dir, LOCK);
  try {
    const handle = await open(path, "wx", 0o600);
    await handle.close();
  } catch (error) {
    if (errnoOf(error) === "EEXIST") {
      throw new Error(
        `Another import or export is running in this folder. If none is, delete ${join(DIR, LOCK)}.`,
      );
    }
    throw error;
  }
  return () => rm(path, { force: true });
}
