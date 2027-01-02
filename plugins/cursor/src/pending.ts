// The reply Cursor last sent in a turn, held until the turn ends.
//
// Cursor's afterAgentResponse runs after each message the agent writes, and a turn that calls
// tools writes several. Capture keeps only the turn's final reply, so each message replaces the
// one before, and stop hands the last to capture once Cursor says the turn completed. An aborted
// or failed turn drops it.
//
// The file is held only while capture would keep the turn: on, signed in, a person at the
// session, not paused and not in a folder the lists deny. It is the person's own, 0600 in a 0700
// folder, written whole or not at all, and a file left by a session that never stopped is removed
// after a day. It names the sign-in it was typed under (signed-in-since.ts), and is dropped under any
// other: that one may be someone else's.

import { randomBytes } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import {
  captureEnvOff,
  excluded,
  host,
  type PromptId,
  promptIdOf,
  readControls,
  type SessionId,
  sessionIdOf,
  signedIn,
} from "@metaphorlabs/claude-code-plugin/core";
import { mayUseSignIn, signInMark } from "@metaphorlabs/claude-code-plugin/setup";

export const PENDING_DIR = "pending";

/** How long a reply waits for its turn's stop before it is removed unread. */
export const PENDING_MAX_AGE_MS = 24 * 60 * 60 * 1000;

type Env = Readonly<Record<string, string | undefined>>;

export interface Pending {
  readonly turn: PromptId;
  readonly text: string;
  /** signInMark, read before wouldCapture was asked: a new sign-in may come right after. */
  readonly mark?: string | undefined;
}

/** Where a session's reply is held. Session IDs are a closed shape, so this stays in the folder. */
function pathOf(dataDir: string, session: SessionId): string {
  return join(dataDir, PENDING_DIR, `${session}.json`);
}

/** Whether capture would keep a turn in `cwd` of `session` now. Counts nothing: handle does. */
export function wouldCapture(
  dataDir: string,
  where: { readonly session: SessionId; readonly cwd: string | undefined },
  env: Env,
  home: string,
  now: number,
): boolean {
  if (captureEnvOff(env)) return false;
  const controls = readControls(dataDir);
  if (!controls.on || !signedIn(dataDir) || !host().attended(env)) return false;
  if (excluded(controls.exclusions, where, home, now) !== undefined) return false;
  // Last, as it may ask the system when Cursor started.
  return mayUseSignIn(dataDir, where.session, env);
}

/** Holds `text` as `session`'s latest reply in `turn`, replacing any before it. */
export function holdReply(
  dataDir: string,
  session: SessionId,
  pending: Pending,
  now: number,
): void {
  const dir = join(dataDir, PENDING_DIR);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  prune(dir, now);
  const path = pathOf(dataDir, session);
  const temp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  const fd = openSync(temp, "wx", 0o600);
  try {
    writeSync(fd, JSON.stringify({ turn: pending.turn, text: pending.text, mark: pending.mark }));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/** Takes `session`'s held reply, which is removed whatever it holds. */
export function takeReply(dataDir: string, session: SessionId): Pending | undefined {
  const path = pathOf(dataDir, session);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
  rmSync(path, { force: true });
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof raw !== "object" || raw === null) return undefined;
  const mark = signInMark(dataDir);
  if (Reflect.get(raw, "mark") !== mark) return undefined;
  const turn = promptIdOf(Reflect.get(raw, "turn"));
  const reply = Reflect.get(raw, "text");
  return turn !== undefined && typeof reply === "string" ? { turn, text: reply, mark } : undefined;
}

/** Removes `session`'s held reply, if any. */
export function dropReply(dataDir: string, session: SessionId): void {
  rmSync(pathOf(dataDir, session), { force: true });
}

/** The session of each held reply, and when it was held. */
export function heldReplies(dataDir: string): { session: SessionId; at: number }[] {
  const dir = join(dataDir, PENDING_DIR);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const session = name.endsWith(".json")
      ? sessionIdOf(name.slice(0, -".json".length))
      : undefined;
    const at = statSync(join(dir, name), { throwIfNoEntry: false })?.mtimeMs;
    return session === undefined || at === undefined ? [] : [{ session, at }];
  });
}

/**
 * Removes the reply held for each session `is` answers true for, half-written ones too, and
 * returns how many replies that was.
 */
export function dropReplies(dataDir: string, is: (session: SessionId) => boolean): number {
  const dir = join(dataDir, PENDING_DIR);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return 0;
  }
  let dropped = 0;
  for (const name of names) {
    const [id, ...rest] = name.split(".");
    const session = sessionIdOf(id);
    if (session === undefined || !is(session)) continue;
    rmSync(join(dir, name), { force: true });
    if (rest.join(".") === "json") dropped += 1;
  }
  return dropped;
}

/** Removes every held reply, as turning capture off or a new sign-in does. */
export function dropAll(dataDir: string): void {
  rmSync(join(dataDir, PENDING_DIR), { recursive: true, force: true });
}

/** Removes held replies and half-written files older than PENDING_MAX_AGE_MS. */
function prune(dir: string, now: number): void {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const path = join(dir, name);
    try {
      if (now - statSync(path).mtimeMs > PENDING_MAX_AGE_MS) rmSync(path, { force: true });
    } catch {
      // Gone already, or not ours to read.
    }
  }
}
