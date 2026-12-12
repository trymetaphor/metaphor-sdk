// Where a plugin keeps its controls, sign-in file, spool and counts, for a host that gives its
// plugins no data folder of their own, as Cursor and OpenCode don't: a folder of the host's name
// in the person's per-user data folder.

import { homedir } from "node:os";
import { posix, win32 } from "node:path";

type Env = Readonly<Record<string, string | undefined>>;

/** `path` when it is absolute under `paths`' rules, else undefined. */
function absolute(paths: typeof posix, path: string | undefined): string | undefined {
  return path !== undefined && path.length > 0 && paths.isAbsolute(path) ? path : undefined;
}

/** A host's folder name: plain lowercase letters, digits and dashes, never a path. */
const FOLDER_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;

/**
 * The data folder for the plugin of the host `name`, such as "cursor" or "opencode", or undefined
 * when there is no safe place for it.
 */
export function pluginDataDir(
  name: string,
  env: Env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string | undefined {
  if (!FOLDER_NAME.test(name)) throw new Error(`Not a plugin folder name: ${JSON.stringify(name)}`);
  if (platform === "win32") {
    // Windows' own path rules, wherever this runs.
    const local = absolute(win32, env.LOCALAPPDATA);
    return local === undefined ? undefined : win32.join(local, "Metaphor", name);
  }
  const root = absolute(posix, home);
  if (root === undefined) return undefined;
  if (platform === "darwin")
    return posix.join(root, "Library", "Application Support", "Metaphor", name);
  const data = absolute(posix, env.XDG_DATA_HOME) ?? posix.join(root, ".local", "share");
  return posix.join(data, "metaphor", name);
}
