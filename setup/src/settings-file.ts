// Reading and writing an agent's settings file. A write is never half done, keeps the file's
// mode and any link to it, and is dropped if the file changed after the person saw the diff.

import { randomBytes } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  open,
  readFile,
  realpath,
  rename,
  stat,
  unlink,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";

const MIB = 1024 * 1024;

export type Settings =
  | { readonly kind: "missing"; readonly path: string }
  | { readonly kind: "file"; readonly path: string; readonly text: string; readonly mode: number }
  | { readonly kind: "unreadable"; readonly path: string; readonly reason: string };

/** Reads a settings file through any link, up to `limit` bytes. */
export async function readSettings(path: string, limit = MIB): Promise<Settings> {
  let real: string;
  try {
    real = await realpath(path);
  } catch (error) {
    if (code(error) !== "ENOENT") return { kind: "unreadable", path, reason: "it can't be opened" };
    try {
      await lstat(path);
      return { kind: "unreadable", path, reason: "it links to a file that isn't there" };
    } catch {
      return { kind: "missing", path };
    }
  }
  try {
    const info = await stat(real);
    if (!info.isFile()) return { kind: "unreadable", path: real, reason: "it isn't a file" };
    if (info.size > limit) {
      return { kind: "unreadable", path: real, reason: `it is over ${limit / MIB} MiB` };
    }
    let text: string;
    try {
      // Fatal, so a byte that isn't UTF-8 is never turned into U+FFFD and written back changed.
      text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        await readFile(real),
      );
    } catch {
      return { kind: "unreadable", path: real, reason: "it isn't UTF-8 text" };
    }
    return { kind: "file", path: real, text, mode: info.mode & 0o777 };
  } catch {
    return { kind: "unreadable", path: real, reason: "it can't be read" };
  }
}

/**
 * Replaces the file at `path` with `text`, if it still holds `expected` (undefined: if it still
 * doesn't exist). Writes a new file beside it and renames it over, so a crash leaves the old
 * file or the new one, never part of either.
 */
export async function writeSettings(
  path: string,
  expected: string | undefined,
  text: string,
): Promise<void> {
  const now = await readSettings(path);
  const unchanged =
    expected === undefined ? now.kind === "missing" : now.kind === "file" && now.text === expected;
  if (!unchanged) {
    throw new Error(`${path} changed after setup read it, so setup left it as it is.`);
  }
  const target = now.path;
  const mode = now.kind === "file" ? now.mode : 0o600;
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  const temporary = join(
    dirname(target),
    `.${basename(target)}.${randomBytes(6).toString("hex")}.tmp`,
  );
  try {
    const handle = await open(temporary, "wx", mode);
    try {
      await handle.writeFile(text, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await chmod(temporary, mode);
    await rename(temporary, target);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
}

function code(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
}
