// Where the Cursor plugin keeps its controls, sign-in file, spool and counts.
//
// Cursor gives a plugin's hooks no data folder of its own, so the plugin names one in the
// person's per-user data folder. The capture core reads its folder from CLAUDE_PLUGIN_DATA. Cursor
// also runs Claude Code's settings hooks, so that variable may already hold Claude Code's folder:
// every entry point replaces it with Cursor's, or removes it when there is none, and never reads
// what was there.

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

/** The Cursor plugin's data folder on this machine, or undefined when there is no safe place for it. */
export function cursorDataDir(
  env: Env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string | undefined {
  return pluginDataDir("cursor", env, platform, home);
}

/** `env` with CLAUDE_PLUGIN_DATA set to Cursor's folder, whatever it held before. */
export function withCursorData(env: Env, dataDir: string | undefined): Env {
  const next: Record<string, string | undefined> = { ...env };
  if (dataDir === undefined) delete next.CLAUDE_PLUGIN_DATA;
  else next.CLAUDE_PLUGIN_DATA = dataDir;
  return next;
}
