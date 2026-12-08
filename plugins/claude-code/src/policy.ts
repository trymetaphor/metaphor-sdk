// Whether a turn may be captured (docs/auto-capture-design.md, section 3).
//
// Capture is off unless `capture.json` in the plugin's data directory says it is on. A file that
// is missing, unreadable or not exactly the shape below is off. When it is on, a turn is still
// skipped, in this order, when:
//
// - no person is at the run (headless: `claude -p`, the Agent SDK, a background job, CI);
// - it comes from a subagent;
// - capture is paused, until a time or for one session;
// - its directory or git remote is denied: by the built-in list, the person's deny-list, a
//   `.metaphor/no-capture` file in it or any directory above it, or an allow-list it is not on.
//   Deny wins over allow.
//
// Paths and remotes are matched here and never leave the machine.
//
// Headless runs are told apart by the host the plugin serves (host.ts): Claude Code's check is
// in attended.ts.
//
// Paths are compared after the system resolves symlinks, and without letter case on macOS and
// Windows, whose file systems usually ignore it. Git remotes are read by asking git, so
// includes, insteadOf, pushurl and any spelling of the config are seen as git sees them. When
// git fails or is slow, the turn is skipped.

import { execFile, execFileSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { host } from "./host.ts";
import type { SessionId } from "./payload.ts";

export { attended, INTERACTIVE_ENTRYPOINTS } from "./attended.ts";

/** The controls file, in the plugin's data directory. */
export const CONFIG_FILE = "capture.json";

/** A file that turns capture off for its directory and everything below it. */
export const REPO_OPT_OUT = join(".metaphor", "no-capture");

export interface CaptureConfig {
  readonly on: boolean;
  /** Paused until this time, in milliseconds since the epoch. */
  readonly pausedUntil: number | undefined;
  /** Paused for this one session. */
  readonly pausedSession: string | undefined;
  /** Paths (absolute or starting `~/`) and git remotes never captured. */
  readonly deny: readonly string[];
  /** When not empty, only these paths and remotes are captured. */
  readonly allow: readonly string[];
}

export const OFF: CaptureConfig = {
  on: false,
  pausedUntil: undefined,
  pausedSession: undefined,
  deny: [],
  allow: [],
};

/** The most entries one list may hold, and the longest entry. Beyond them the file is off. */
const MAX_LIST = 500;
const MAX_ENTRY = 1024;
const CONFIG_KEYS = new Set(["on", "paused_until", "paused_session", "deny", "allow"]);

function list(value: unknown): string[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_LIST) return undefined;
  const entries: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || entry.length === 0 || entry.length > MAX_ENTRY) {
      return undefined;
    }
    entries.push(entry);
  }
  return entries;
}

/** The controls `text` holds, or OFF when it is not exactly a controls file. */
export function configOf(text: string): CaptureConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return OFF;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return OFF;
  const read = (name: string): unknown =>
    Object.hasOwn(raw, name) ? Reflect.get(raw, name) : undefined;
  if (Object.keys(raw).some((key) => !CONFIG_KEYS.has(key))) return OFF;
  const on = read("on");
  const pausedUntil = read("paused_until");
  const pausedSession = read("paused_session");
  const deny = list(read("deny"));
  const allow = list(read("allow"));
  if (on !== true) return OFF;
  if (pausedUntil !== undefined && !(typeof pausedUntil === "number" && pausedUntil >= 0)) {
    return OFF;
  }
  if (pausedSession !== undefined && typeof pausedSession !== "string") return OFF;
  if (deny === undefined || allow === undefined) return OFF;
  return { on: true, pausedUntil, pausedSession, deny, allow };
}

/** The controls in `dataDir`, or OFF when there are none or they can't be read. */
export function readConfig(dataDir: string): CaptureConfig {
  let text: string;
  try {
    text = readFileSync(join(dataDir, CONFIG_FILE), "utf8");
  } catch {
    return OFF;
  }
  return configOf(text);
}

/**
 * Present while a capture grant is kept. The grant store writes and deletes it with the grant,
 * so a hook can tell whether anyone is signed in without opening the keychain.
 */
export const SIGNED_IN_FILE = "signed-in";

/** Whether a capture grant is kept. With none, nothing is spooled: no token, no capture. */
export function signedIn(dataDir: string): boolean {
  try {
    return lstatSync(join(dataDir, SIGNED_IN_FILE)).isFile();
  } catch {
    return false;
  }
}

// --- Where a turn happens ------------------------------------------------------------------

/** `path` with symlinks resolved by the system when it exists, so /tmp and /private/tmp match. */
function real(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
}

/** `path` as compared: without letter case where the file systems usually ignore it. */
function folded(path: string, platform: NodeJS.Platform): string {
  return platform === "darwin" || platform === "win32" ? path.toLowerCase() : path;
}

/** Whether `path` is `root` or inside it. */
function within(path: string, root: string, platform: NodeJS.Platform): boolean {
  const p = folded(path, platform);
  const r = folded(root, platform);
  return p === r || p.startsWith(r.endsWith(sep) ? r : `${r}${sep}`);
}

/** The repo root holding `cwd`: the nearest directory with a `.git`, or undefined. */
export function repoRoot(cwd: string): string | undefined {
  let dir = cwd;
  for (let depth = 0; depth < 4096; depth += 1) {
    if (existsSync(join(dir, ".git"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
  return undefined;
}

/**
 * A git remote URL as `host/path`, lowercase, without scheme, user, password, port or `.git`:
 * `git@github.com:Acme/App.git` and `https://github.com/acme/app` are both `github.com/acme/app`.
 */
export function normalizeRemote(url: string): string {
  let rest = url.trim().toLowerCase();
  const scheme = /^[a-z][a-z0-9+.-]*:\/\//.exec(rest);
  if (scheme !== null) {
    rest = rest.slice(scheme[0].length);
    const slash = rest.indexOf("/");
    const authority = slash === -1 ? rest : rest.slice(0, slash);
    const host = authority.slice(authority.lastIndexOf("@") + 1).replace(/:\d*$/, "");
    rest = `${host}${slash === -1 ? "" : rest.slice(slash)}`;
  } else {
    // scp-like: user@host:path
    const colon = rest.indexOf(":");
    if (colon !== -1) {
      const host = rest.slice(0, colon);
      rest = `${host.slice(host.lastIndexOf("@") + 1)}/${rest.slice(colon + 1)}`;
    }
  }
  return rest
    .replace(/\/+$/, "")
    .replace(/\.git$/, "")
    .replace(/\/+/g, "/");
}

/** How long one git command may take before the turn is skipped. */
const GIT_TIMEOUT_MS = 1_500;

/** This process's environment with its GIT_* settings removed, so they can't redirect git. */
function gitEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && !name.startsWith("GIT_")) env[name] = value;
  }
  env.GIT_TERMINAL_PROMPT = "0";
  return env;
}

/** Each fetch and push URL after insteadOf. No output is a repo with no remotes. */
const LISTED = ["remote", "-v"] as const;
/** The URLs as written, which an entry may name instead. Exit 1 means there are none. */
const WRITTEN = ["config", "--get-regexp", "^remote\\..*\\.(url|pushurl)$"] as const;

/** Runs git in `root`. */
function git(root: string, args: readonly string[]): string {
  return execFileSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    env: gitEnv(),
    stdio: ["ignore", "pipe", "ignore"],
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: 1024 * 1024,
  });
}

/** Whether `error` is git exiting with `status`. */
function exited(error: unknown, status: number): boolean {
  return error instanceof Error && Reflect.get(error, "status") === status;
}

/**
 * The remotes of the repo at `root`, normalized: every url and pushurl as written, and as git
 * rewrites them with insteadOf. Undefined when git fails or times out.
 */
export function remotesOf(root: string): string[] | undefined {
  try {
    const listed = git(root, LISTED);
    let written = "";
    try {
      written = git(root, WRITTEN);
    } catch (error) {
      if (!exited(error, 1)) throw error;
    }
    return remotesIn(listed, written);
  } catch {
    return undefined;
  }
}

/** The remotes in git's two answers, normalized. */
function remotesIn(listed: string, written: string): string[] {
  const urls = new Set<string>();
  for (const line of listed.split("\n")) {
    const url = /^\S+\t(\S+)/.exec(line)?.[1];
    if (url !== undefined) urls.add(normalizeRemote(url));
  }
  for (const line of written.split("\n")) {
    const url = /^\S+\s+(.+)$/.exec(line)?.[1];
    if (url !== undefined) urls.add(normalizeRemote(url));
  }
  return [...urls];
}

/**
 * Runs git in `root` as a child the caller awaits, killed at GIT_TIMEOUT_MS or once `signal`
 * ends. Answers git's exit status with its output; rejects when it was killed or couldn't start.
 */
function gitWithoutBlocking(
  root: string,
  args: readonly string[],
  signal: AbortSignal,
): Promise<{ readonly status: number; readonly out: string }> {
  return new Promise((answer, fail) => {
    execFile(
      "git",
      ["-C", root, ...args],
      {
        encoding: "utf8",
        env: gitEnv(),
        timeout: GIT_TIMEOUT_MS,
        killSignal: "SIGKILL",
        maxBuffer: 1024 * 1024,
        signal,
      },
      (error, out) => {
        if (error === null) answer({ status: 0, out });
        else if (typeof error.code === "number" && error.killed !== true) {
          answer({ status: error.code, out: "" });
        } else fail(error);
      },
    ).stdin?.end();
  });
}

/**
 * What remotesOf answers, read without blocking this process: for a host whose hooks run inside
 * the agent's own process (Host.remotes). Undefined when git fails, times out or is cut off by
 * `signal`, which kills it.
 */
export async function readRemotes(
  root: string,
  signal: AbortSignal,
): Promise<string[] | undefined> {
  if (signal.aborted) return undefined;
  try {
    const listed = await gitWithoutBlocking(root, LISTED, signal);
    if (listed.status !== 0) return undefined;
    const written = await gitWithoutBlocking(root, WRITTEN, signal);
    if (written.status !== 0 && written.status !== 1) return undefined;
    return remotesIn(listed.out, written.out);
  } catch {
    return undefined;
  }
}

/** The folder whose remotes decide a turn in `cwdPath`: the top of its repo, as denied() finds it. */
export function remotesRootOf(cwdPath: string): string | undefined {
  return repoRoot(real(cwdPath));
}

/** Whether an entry names a remote, so a repo's remotes are read to decide a turn. */
export function remotesNeeded(config: CaptureConfig): boolean {
  return [...config.deny, ...config.allow].some((entry) => !isPathEntry(entry));
}

/** Whether a list entry is a path rather than a remote. */
function isPathEntry(entry: string): boolean {
  return isAbsolute(entry) || entry === "~" || entry.startsWith("~/");
}

function expand(entry: string, home: string): string {
  return entry === "~" ? home : entry.startsWith("~/") ? join(home, entry.slice(2)) : entry;
}

/**
 * Whether a `.metaphor/no-capture` file sits in `cwd` or any directory above it, up to the
 * file system's root. It covers everything below it, nested repos and submodules included.
 */
function optedOut(cwd: string): boolean {
  let dir = cwd;
  for (let depth = 0; depth < 4096; depth += 1) {
    if (existsSync(join(dir, REPO_OPT_OUT))) return true;
    const parent = dirname(dir);
    if (parent === dir) return false;
    dir = parent;
  }
  // Deeper than any real path: denied rather than half checked.
  return true;
}

/** Whether the directory `cwd` is denied, by the built-in list, the person's or the repo's. */
export function denied(
  cwdPath: string,
  config: CaptureConfig,
  homePath: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const cwd = real(cwdPath);
  const home = real(homePath);
  if (folded(cwd, platform) === folded(home, platform)) return true;
  for (const secret of [".ssh", ".aws", ".config"]) {
    if (within(cwd, join(home, secret), platform)) return true;
  }
  if (optedOut(cwd)) return true;
  let remotes: readonly string[] = [];
  if (remotesNeeded(config)) {
    const root = repoRoot(cwd);
    if (root !== undefined) {
      const found = (host().remotes ?? remotesOf)(root);
      // The remotes can't be checked, so the turn is denied.
      if (found === undefined) return true;
      remotes = found;
    }
  }
  const matches = (entry: string): boolean => {
    if (isPathEntry(entry)) return within(cwd, real(expand(entry, home)), platform);
    const pattern = normalizeRemote(entry);
    return remotes.some((remote) => remote === pattern || remote.startsWith(`${pattern}/`));
  };
  if (config.deny.some(matches)) return true;
  if (config.allow.length === 0) return false;
  return !config.allow.some(matches);
}

// --- The decision --------------------------------------------------------------------------

export type Skip = "off" | "headless" | "subagent" | "paused" | "denied";

export interface Where {
  readonly session: SessionId;
  readonly cwd: string | undefined;
  readonly subagent: boolean;
}

/** Whether to capture a turn at `where`, or why it is skipped. */
export function decide(
  where: Where,
  config: CaptureConfig,
  env: Readonly<Record<string, string | undefined>>,
  home: string,
  now: number,
  platform: NodeJS.Platform = process.platform,
): { readonly capture: true } | { readonly capture: false; readonly skip: Skip } {
  if (!config.on) return { capture: false, skip: "off" };
  if (!host().attended(env)) return { capture: false, skip: "headless" };
  if (where.subagent) return { capture: false, skip: "subagent" };
  if (config.pausedUntil !== undefined && now < config.pausedUntil) {
    return { capture: false, skip: "paused" };
  }
  if (config.pausedSession !== undefined && config.pausedSession === where.session) {
    return { capture: false, skip: "paused" };
  }
  // A turn with no directory can't be checked against the lists, so it is denied.
  if (where.cwd === undefined || !isAbsolute(where.cwd)) return { capture: false, skip: "denied" };
  if (denied(where.cwd, config, home, platform)) return { capture: false, skip: "denied" };
  return { capture: true };
}
