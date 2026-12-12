// A file system held in memory, for tests that run the lock through thousands of orders of steps.
// On disk each order costs about 50 system calls, and on macOS a link or a rename takes 250 µs
// even on an idle machine and far longer while other processes use the same volume, so the
// interleaving tests took a minute and timed out under load. Only the calls the lock makes are
// here, each with the outcome and error code a real file system gives; memory-fs.test.ts runs the
// same steps on both and compares them. Any other call throws, so a lock that starts using one
// fails loudly instead of reaching the disk.
//
// What it leaves out: permissions (mode is accepted and ignored) and symbolic links (none are
// made). Each file system lists a directory in its own order, sorted on APFS and by hash on ext4,
// so a listing comes in whatever order `order` gives: seededOrder shuffles each one.
//
// macOS and Linux make the same checks in link and rename but in a different order, so a call
// that fails two of them gets a different code on each. The model answers as the platform it runs
// on, so the disk can check it there, and as either when a test names one.

import { randomBytes } from "node:crypto";
import type { Stats } from "node:fs";

interface File {
  kind: "file";
  ino: number;
  data: Buffer;
  atimeMs: number;
  mtimeMs: number;
}

interface Directory {
  kind: "dir";
  ino: number;
  entries: Map<string, Node>;
  atimeMs: number;
  mtimeMs: number;
}

type Node = File | Directory;

/** The subset of a Stats the lock and its tests read. */
export type MemoryStats = Pick<Stats, "ino" | "mtimeMs" | "atimeMs" | "size" | "mtime" | "atime"> &
  Pick<Stats, "isFile" | "isDirectory" | "isSymbolicLink">;

type WriteOptions =
  | BufferEncoding
  | { encoding?: BufferEncoding | null; flag?: string; mode?: number }
  | undefined;

/** An error without a stack: the lock throws and catches thousands, and none is read. */
function bare(message: string): Error {
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = 0;
  try {
    return new Error(message);
  } finally {
    Error.stackTraceLimit = limit;
  }
}

/** An error shaped as Node's own for a failed system call. */
function failed(code: string, syscall: string, path: string, dest?: string): Error {
  const target = dest === undefined ? `'${path}'` : `'${path}' -> '${dest}'`;
  return Object.assign(bare(`${code}: ${syscall} ${target}`), {
    code,
    syscall,
    path,
    ...(dest === undefined ? {} : { dest }),
  });
}

/** The platforms whose answers the model gives. */
export type Platform = "darwin" | "linux";

function nativePlatform(): Platform {
  const { platform } = process;
  if (platform === "darwin" || platform === "linux") return platform;
  throw new Error(`memory-fs answers as macOS or Linux, not ${platform}`);
}

/** The parts of an absolute path. Relative paths are refused: the lock joins every path it uses. */
function partsOf(path: string, syscall: string): string[] {
  if (!path.startsWith("/")) throw failed("EINVAL", syscall, path);
  return path.split("/").filter((part) => part !== "" && part !== ".");
}

function statsOf(node: Node): MemoryStats {
  return {
    ino: node.ino,
    mtimeMs: node.mtimeMs,
    atimeMs: node.atimeMs,
    size: node.kind === "file" ? node.data.length : 0,
    mtime: new Date(node.mtimeMs),
    atime: new Date(node.atimeMs),
    isFile: () => node.kind === "file",
    isDirectory: () => node.kind === "dir",
    isSymbolicLink: () => false,
  };
}

/** Seconds as a number, or a Date, as utimes takes them; returned in milliseconds. */
function msOf(time: number | string | Date): number {
  if (time instanceof Date) return time.getTime();
  return Number(time) * 1000;
}

/** The open flags that write or create, which memory doesn't hold. */
export interface WriteFlags {
  O_WRONLY: number;
  O_RDWR: number;
  O_CREAT: number;
  O_TRUNC: number;
  O_APPEND: number;
}

/** Whether `inner` lies under `outer`, not at it. */
function isBelow(inner: readonly string[], outer: readonly string[]): boolean {
  return inner.length > outer.length && outer.every((part, i) => inner[i] === part);
}

/** Whether `flags` opens for reading only, as the lock does. */
function readOnly(flags: number | string | undefined, constants: WriteFlags): boolean {
  if (flags === undefined || flags === "r") return true;
  if (typeof flags === "string") return false;
  const { O_WRONLY, O_RDWR, O_CREAT, O_TRUNC, O_APPEND } = constants;
  return (flags & (O_WRONLY | O_RDWR | O_CREAT | O_TRUNC | O_APPEND)) === 0;
}

/**
 * Puts each listing it is given in a new order, drawn from `seed`: the same seed gives the same
 * orders, call by call. Every order of a listing can come up, sorted and ext4's among them.
 */
export function seededOrder(seed: number): (names: readonly string[]) => string[] {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return (names) => {
    const shuffled = [...names].sort();
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(next() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j] as string, shuffled[i] as string];
    }
    return shuffled;
  };
}

/**
 * A new file system holding only the directories in `dirs`, with their parents. `clock` gives the
 * wall time a file is written at: pass the real one, as the kernel's is never mocked. `constants`
 * are node:fs's, passed in since a mock of node:fs can't import it again. `order` puts each
 * listing, given sorted, in the order it comes back in. `platform` is whose error codes it gives.
 */
export function memoryFs(
  dirs: readonly string[],
  clock: () => number,
  constants: WriteFlags,
  order: (names: readonly string[]) => string[] = (names) => [...names],
  platform: Platform = nativePlatform(),
) {
  const linux = platform === "linux";
  let nextIno = 1;
  const directory = (): Directory => {
    const at = clock();
    return { kind: "dir", ino: nextIno++, entries: new Map(), atimeMs: at, mtimeMs: at };
  };
  const root = directory();
  // Each open file and how far it has been read: a read through an fd goes on from there.
  const fds = new Map<number, { node: Node; position: number }>();
  let nextFd = 3;

  function lookup(path: string, syscall: string): Node | undefined {
    let node: Node = root;
    for (const part of partsOf(path, syscall)) {
      if (node.kind !== "dir") throw failed("ENOTDIR", syscall, path);
      const next = node.entries.get(part);
      if (next === undefined) return undefined;
      node = next;
    }
    return node;
  }

  function existing(path: string, syscall: string): Node {
    const node = lookup(path, syscall);
    if (node === undefined) throw failed("ENOENT", syscall, path);
    return node;
  }

  /** The directory `path` goes in, and its last name. */
  function parentOf(path: string, syscall: string): { dir: Directory; name: string } {
    const parts = partsOf(path, syscall);
    const name = parts.pop();
    if (name === undefined) throw failed("EEXIST", syscall, path);
    let node: Node = root;
    for (const part of parts) {
      if (node.kind !== "dir") throw failed("ENOTDIR", syscall, path);
      const next = node.entries.get(part);
      if (next === undefined) throw failed("ENOENT", syscall, path);
      node = next;
    }
    if (node.kind !== "dir") throw failed("ENOTDIR", syscall, path);
    return { dir: node, name };
  }

  function makeDir(path: string): void {
    let node: Directory = root;
    for (const part of partsOf(path, "mkdir")) {
      let next = node.entries.get(part);
      if (next === undefined) {
        next = directory();
        node.entries.set(part, next);
      }
      if (next.kind !== "dir") throw failed("ENOTDIR", "mkdir", path);
      node = next;
    }
  }

  for (const dir of dirs) makeDir(dir);

  const fs = {
    openSync(path: string, flags?: number | string): number {
      if (!readOnly(flags, constants)) throw new Error(`memory-fs opens for reading only: ${path}`);
      const node = existing(path, "open");
      const fd = nextFd++;
      fds.set(fd, { node, position: 0 });
      return fd;
    },

    closeSync(fd: number): void {
      if (!fds.delete(fd)) throw failed("EBADF", "close", String(fd));
    },

    fstatSync(fd: number): MemoryStats {
      const open = fds.get(fd);
      if (open === undefined) throw failed("EBADF", "fstat", String(fd));
      return statsOf(open.node);
    },

    statSync(path: string): MemoryStats {
      return statsOf(existing(path, "stat"));
    },

    readFileSync(target: number | string, encoding?: BufferEncoding): string | Buffer {
      const open = typeof target === "number" ? fds.get(target) : undefined;
      const node = typeof target === "number" ? open?.node : existing(target, "open");
      if (node === undefined) throw failed("EBADF", "read", String(target));
      if (node.kind !== "file") throw failed("EISDIR", "read", String(target));
      const from = open?.position ?? 0;
      if (open !== undefined) open.position = Math.max(from, node.data.length);
      const bytes = node.data.subarray(Math.min(from, node.data.length));
      return encoding === undefined ? Buffer.from(bytes) : bytes.toString(encoding);
    },

    writeFileSync(path: string, data: string | Uint8Array, options?: WriteOptions): void {
      const flag = typeof options === "object" ? (options.flag ?? "w") : "w";
      if (flag !== "w" && flag !== "wx") throw new Error(`memory-fs writes with w or wx: ${flag}`);
      const encoding = typeof options === "string" ? options : (options?.encoding ?? "utf8");
      const bytes = typeof data === "string" ? Buffer.from(data, encoding) : Buffer.from(data);
      const { dir, name } = parentOf(path, "open");
      const at = clock();
      const found = dir.entries.get(name);
      if (found !== undefined) {
        if (flag === "wx") throw failed("EEXIST", "open", path);
        if (found.kind === "dir") throw failed("EISDIR", "open", path);
        found.data = bytes;
        found.mtimeMs = at;
        return;
      }
      dir.entries.set(name, {
        kind: "file",
        ino: nextIno++,
        data: bytes,
        atimeMs: at,
        mtimeMs: at,
      });
    },

    linkSync(existingPath: string, newPath: string): void {
      const node = lookup(existingPath, "link");
      if (node === undefined) throw failed("ENOENT", "link", existingPath, newPath);
      // macOS refuses a directory before it looks at the new name; Linux after.
      if (!linux && node.kind === "dir") throw failed("EPERM", "link", existingPath, newPath);
      const { dir, name } = parentOf(newPath, "link");
      if (dir.entries.has(name)) throw failed("EEXIST", "link", existingPath, newPath);
      if (node.kind === "dir") throw failed("EPERM", "link", existingPath, newPath);
      dir.entries.set(name, node);
    },

    renameSync(oldPath: string, newPath: string): void {
      const [oldParts, newParts] = [partsOf(oldPath, "rename"), partsOf(newPath, "rename")];
      const from = parentOf(oldPath, "rename");
      // Linux finds both parents before it looks for the file; macOS looks for the file first.
      let to = linux ? parentOf(newPath, "rename") : undefined;
      const node = from.dir.entries.get(from.name);
      if (node === undefined) throw failed("ENOENT", "rename", oldPath, newPath);
      to ??= parentOf(newPath, "rename");
      // Linux checks the two paths against each other before it looks at what is there: into its
      // own path is EINVAL, and onto a directory the file lies under is ENOTEMPTY. macOS checks
      // what is there first, and has no check of its own for the second.
      if (linux && isBelow(newParts, oldParts)) throw failed("EINVAL", "rename", oldPath, newPath);
      if (linux && isBelow(oldParts, newParts)) {
        throw failed("ENOTEMPTY", "rename", oldPath, newPath);
      }
      const there = to.dir.entries.get(to.name);
      // Two names of one file: rename leaves both, as POSIX says.
      if (there === node) return;
      if (there?.kind === "dir" && node.kind === "file") {
        throw failed("EISDIR", "rename", oldPath, newPath);
      }
      if (there?.kind === "file" && node.kind === "dir") {
        throw failed("ENOTDIR", "rename", oldPath, newPath);
      }
      if (isBelow(newParts, oldParts)) throw failed("EINVAL", "rename", oldPath, newPath);
      if (there?.kind === "dir" && there.entries.size > 0) {
        throw failed("ENOTEMPTY", "rename", oldPath, newPath);
      }
      from.dir.entries.delete(from.name);
      to.dir.entries.set(to.name, node);
    },

    rmSync(path: string, options?: { force?: boolean; recursive?: boolean }): void {
      const force = options?.force === true;
      let place: { dir: Directory; name: string };
      try {
        place = parentOf(path, "rm");
      } catch (error) {
        // Force passes over a missing parent as over a missing file, though not a file as parent.
        if (force && Reflect.get(Object(error), "code") === "ENOENT") return;
        throw error;
      }
      const { dir, name } = place;
      const node = dir.entries.get(name);
      if (node === undefined) {
        if (force) return;
        throw failed("ENOENT", "rm", path);
      }
      if (node.kind === "dir" && options?.recursive !== true) {
        throw Object.assign(bare(`Path is a directory: rm returned EISDIR ${path}`), {
          code: "ERR_FS_EISDIR",
          syscall: "rm",
          path,
        });
      }
      dir.entries.delete(name);
    },

    utimesSync(path: string, atime: number | string | Date, mtime: number | string | Date): void {
      const node = existing(path, "utime");
      node.atimeMs = msOf(atime);
      node.mtimeMs = msOf(mtime);
    },

    readdirSync(path: string): string[] {
      const node = existing(path, "scandir");
      if (node.kind !== "dir") throw failed("ENOTDIR", "scandir", path);
      return order([...node.entries.keys()].sort());
    },

    mkdtempSync(prefix: string): string {
      for (;;) {
        const path = `${prefix}${randomBytes(6).toString("base64url").replace(/[-_]/g, "x").slice(0, 6)}`;
        const { dir, name } = parentOf(path, "mkdtemp");
        if (dir.entries.has(name)) continue;
        dir.entries.set(name, directory());
        return path;
      }
    },

    realpathSync(path: string): string {
      existing(path, "realpath");
      return `/${partsOf(path, "realpath").join("/")}`;
    },

    existsSync(path: string): boolean {
      try {
        return lookup(path, "access") !== undefined;
      } catch {
        return false;
      }
    },
  };
  return fs;
}

export type MemoryFs = ReturnType<typeof memoryFs>;
