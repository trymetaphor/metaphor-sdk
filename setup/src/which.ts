// Finding a command on PATH the way a shell would, without running anything.

import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { join, posix, win32 } from "node:path";
import type { Host } from "./host.ts";

/** The absolute path of `name` on the host's PATH, or undefined. */
export async function which(name: string, host: Host): Promise<string | undefined> {
  const windows = host.platform === "win32";
  const pathKey = windows
    ? Object.keys(host.env).find((key) => key.toUpperCase() === "PATH")
    : "PATH";
  const path = pathKey === undefined ? undefined : host.env[pathKey];
  if (path === undefined) return undefined;
  const absolute = windows ? win32.isAbsolute : posix.isAbsolute;
  const extensions = windows ? (host.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";") : [""];
  for (const dir of path.split(windows ? ";" : ":")) {
    // An empty or relative entry means the current folder, which may be a project someone
    // cloned: a `claude` there is not the person's Claude Code.
    if (dir === "" || !absolute(dir)) continue;
    for (const extension of extensions) {
      const variants = new Set([extension, extension.toLowerCase()]);
      for (const variant of variants) {
        const candidate = join(dir, name + variant);
        if (await runnable(candidate, windows)) return candidate;
      }
    }
  }
  return undefined;
}

async function runnable(path: string, windows: boolean): Promise<boolean> {
  try {
    if (!(await stat(path)).isFile()) return false;
    if (!windows) await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
