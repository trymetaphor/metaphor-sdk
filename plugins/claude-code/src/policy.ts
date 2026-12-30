// Whether a turn may be captured (docs/auto-capture-design.md, section 3).
//
// `capture.json` in the plugin's data directory holds two things that are read apart: whether
// capture is on, and what the person excludes, their pause and lists. Recall honours the
// exclusions too, so they hold whether capture is on or off.
//
// Capture is off unless the file says it is on. With no file, nothing is excluded. A file that
// can't be read, or is not exactly the shape below, is off and excludes everything, since what
// the person meant to keep out can't be known. When capture is on, a turn is still skipped, in
// this order, when:
//
// - the session's environment says METAPHOR_CAPTURE=off, which keeps one session's turns out
//   while recall and `remember` still work in it (CAPTURE_ENV);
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
/** Recall's own setting: whether it is on. */
export const RECALL_CONFIG_FILE = "recall.json";

/** A file that turns capture off for its directory and everything below it. */
export const REPO_OPT_OUT = join(".metaphor", "no-capture");

/** What the person keeps out of Metaphor, whether capture is on or off. */
export interface Exclusions {
  /** Paused until this time, in milliseconds since the epoch. */
  readonly pausedUntil: number | undefined;
  /** Paused for this one session. */
  readonly pausedSession: string | undefined;
  /** Paths (absolute or starting `~/`) and git remotes never captured or recalled for. */
  readonly deny: readonly string[];
  /** When not empty, only these paths and remotes are captured or recalled for. */
  readonly allow: readonly string[];
}

export const NO_EXCLUSIONS: Exclusions = {
  pausedUntil: undefined,
  pausedSession: undefined,
  deny: [],
  allow: [],
};

/** The controls file. `exclusions` is undefined when the file can't be read as controls. */
export type Controls =
  | { readonly on: true; readonly exclusions: Exclusions }
  | { readonly on: false; readonly exclusions: Exclusions | undefined };

/** No controls file: off, with nothing excluded. */
export const ABSENT: Controls = { on: false, exclusions: NO_EXCLUSIONS };

/** A file that can't be read as controls: off, with everything excluded. */
export const UNREADABLE: Controls = { on: false, exclusions: undefined };

/** The most entries one list may hold, and the longest entry. Beyond them it can't be read. */
const MAX_LIST = 500;
const MAX_ENTRY = 1024;
/** The latest time a pause may end: the latest a Date holds, so it can always be said. */
const MAX_TIME = 8.64e15;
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

/** The controls `text` holds, or UNREADABLE when it is not exactly a controls file. */
export function controlsOf(text: string): Controls {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return UNREADABLE;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return UNREADABLE;
  const read = (name: string): unknown =>
    Object.hasOwn(raw, name) ? Reflect.get(raw, name) : undefined;
  if (Object.keys(raw).some((key) => !CONFIG_KEYS.has(key))) return UNREADABLE;
  const on = read("on");
  const pausedUntil = read("paused_until");
  const pausedSession = read("paused_session");
  const deny = list(read("deny"));
  const allow = list(read("allow"));
  if (on !== undefined && typeof on !== "boolean") return UNREADABLE;
  if (
    pausedUntil !== undefined &&
    !(typeof pausedUntil === "number" && pausedUntil >= 0 && pausedUntil <= MAX_TIME)
  ) {
    return UNREADABLE;
  }
  if (pausedSession !== undefined && typeof pausedSession !== "string") return UNREADABLE;
  if (deny === undefined || allow === undefined) return UNREADABLE;
  return { on: on === true, exclusions: { pausedUntil, pausedSession, deny, allow } };
}

/**
 * Present once capture is turned off, until `allow` turns it on. Written before the controls
 * file, so an off holds when that file can't be written: hooks spool nothing, and a send
 * already running stops at its next turn, though the file may still say on.
 */
export const OFF_FILE = "capture-off";

/**
 * The controls in `dataDir`: ABSENT with no file, UNREADABLE when it can't be read. Off, with
 * the file's pause and lists, while OFF_FILE is present.
 */
export function readControls(dataDir: string): Controls {
  const path = join(dataDir, CONFIG_FILE);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    const missing = error instanceof Error && Reflect.get(error, "code") === "ENOENT";
    return missing && !isLink(path) ? ABSENT : UNREADABLE;
  }
  const controls = controlsOf(text);
  return controls.on && turnedOff(dataDir)
    ? { on: false, exclusions: controls.exclusions }
    : controls;
}

/**
 * Whether capture was turned off by an off, the server's included. A controls file that can't be read,
 * or is gone, stops capture too, but nobody asked for that: people edit the file by hand.
 */
export function turnedOff(dataDir: string): boolean {
  return existsSync(join(dataDir, OFF_FILE));
}

/**
 * Whether what waits must be deleted: capture is off, and not only for a controls file that can't be
 * read just now, as one an editor has half saved. That stops capture and keeps what waits.
 */
export const isOff = (dataDir: string, controls: Controls): boolean =>
  !controls.on && (controls.exclusions !== undefined || turnedOff(dataDir));

/** Whether `path` is a link. One whose target is missing is a file that can't be read. */
function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Present while a capture grant is kept. The grant store writes and deletes it with the grant,
 * so a hook can tell whether anyone is signed in without opening the keychain.
 */
export const SIGNED_IN_FILE = "sign-in";
/** The name earlier versions use. A new sign-in or an off removes it, and nothing here writes it. */
export const OLDER_SIGNED_IN_FILE = "signed-in";
/** Capture's grant, where there is no keychain to keep it in. */
export const GRANT_FILE = "grant.json";

/** Whether any of `names` is a file in `dataDir`. */
export const anyFile = (dataDir: string, names: readonly string[]): boolean =>
  names.some((name) => {
    try {
      return lstatSync(join(dataDir, name)).isFile();
    } catch {
      return false;
    }
  });

/**
 * Whether a use is noted as signed in. An earlier version's note counts only beside the grant file it
 * kept in this folder: what it kept in the keychain is never used (GrantStore).
 */
export const noted = (dataDir: string, note: string, older: string, grantFile: string): boolean =>
  anyFile(dataDir, [note]) || (anyFile(dataDir, [older]) && anyFile(dataDir, [grantFile]));

/** Whether a capture grant is kept. With none, nothing is spooled: no token, no capture. */
export const signedIn = (dataDir: string): boolean =>
  noted(dataDir, SIGNED_IN_FILE, OLDER_SIGNED_IN_FILE, GRANT_FILE);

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
export function remotesNeeded(exclusions: Exclusions | undefined): boolean {
  if (exclusions === undefined) return false;
  return [...exclusions.deny, ...exclusions.allow].some((entry) => !isPathEntry(entry));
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
  exclusions: Exclusions,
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
  if (remotesNeeded(exclusions)) {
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
  if (exclusions.deny.some(matches)) return true;
  if (exclusions.allow.length === 0) return false;
  return !exclusions.allow.some(matches);
}

// --- The decision --------------------------------------------------------------------------

export type Skip = "off" | "headless" | "subagent" | "paused" | "denied";

/**
 * The environment variable that keeps a session's turns out of capture: `METAPHOR_CAPTURE=off`.
 * Hooks inherit the session's environment, so a person or a script that starts Claude Code with
 * it set captures nothing from that session. Only capture reads it, here in decide(): recall and
 * the `remember` tool keep working. Any other value, or none, leaves capture as the controls say.
 */
export const CAPTURE_ENV = "METAPHOR_CAPTURE";

/** Whether the session's environment turns capture off (CAPTURE_ENV). */
export function captureEnvOff(env: Readonly<Record<string, string | undefined>>): boolean {
  return env[CAPTURE_ENV]?.trim().toLowerCase() === "off";
}

export interface Where {
  readonly session: SessionId;
  readonly cwd: string | undefined;
  readonly subagent: boolean;
}

/**
 * Why the person's exclusions keep `where` out, or undefined when they don't. Capture and recall
 * both ask this, whether capture is on or off.
 */
export function excluded(
  exclusions: Exclusions | undefined,
  where: Pick<Where, "session" | "cwd">,
  home: string,
  now: number,
  platform: NodeJS.Platform = process.platform,
): "paused" | "denied" | undefined {
  if (exclusions === undefined) return "denied";
  if (exclusions.pausedUntil !== undefined && now < exclusions.pausedUntil) return "paused";
  if (exclusions.pausedSession !== undefined && exclusions.pausedSession === where.session) {
    return "paused";
  }
  // With no directory there is nothing to check against the lists, so it is denied.
  if (where.cwd === undefined || !isAbsolute(where.cwd)) return "denied";
  return denied(where.cwd, exclusions, home, platform) ? "denied" : undefined;
}

/**
 * Whether a turn spooled earlier may still be sent, under the pause and lists as they stand now.
 * A turn that doesn't say where it came from is held while any of them could apply to it. So is
 * one whose folder is gone: moved or renamed, its old path says nothing of what now covers it.
 */
export function stillAllowed(
  exclusions: Exclusions,
  from: { readonly session?: SessionId; readonly cwd?: string },
  home: string,
  now: number,
): boolean {
  const { session, cwd } = from;
  if (session === undefined || cwd === undefined) {
    const { pausedUntil, pausedSession, deny, allow } = exclusions;
    const paused = (pausedUntil !== undefined && now < pausedUntil) || pausedSession !== undefined;
    return !paused && deny.length === 0 && allow.length === 0;
  }
  if (!existsSync(cwd)) return false;
  return excluded(exclusions, { session, cwd }, home, now) === undefined;
}

/** Whether to capture a turn at `where`, or why it is skipped. */
export function decide(
  where: Where,
  controls: Controls,
  env: Readonly<Record<string, string | undefined>>,
  home: string,
  now: number,
  platform: NodeJS.Platform = process.platform,
): { readonly capture: true } | { readonly capture: false; readonly skip: Skip } {
  if (!controls.on) return { capture: false, skip: "off" };
  if (captureEnvOff(env)) return { capture: false, skip: "paused" };
  if (!host().attended(env)) return { capture: false, skip: "headless" };
  if (where.subagent) return { capture: false, skip: "subagent" };
  const skip = excluded(controls.exclusions, where, home, now, platform);
  return skip === undefined ? { capture: true } : { capture: false, skip };
}
