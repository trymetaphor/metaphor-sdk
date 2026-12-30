// Which open sessions the plugin's sign-in is for.
//
// The sign-in belongs to the machine's user, not to a session, and setup may replace one person's
// with another's while a session of the first is still open. What is typed there next must not go to
// the second person's account, and their memory must not be added there. So setup leaves a mark: a
// new ID, when it signed in, and which process it ran in. Capture and recall then run only in that
// process, and in ones that started after it. Nobody can tell here whether the same person signed
// in again, so their other open sessions stay quiet too, until started again.
//
// A process counts, not a session: a `/clear` or `/resume` keeps the process, and whoever is at it.
// Where no one can say when the agent started (Windows, or an agent other than Claude Code), the
// sessions count instead: the one setup ran in, and each that starts as a new one after it.
//
// Every turn waiting to be sent names the mark it was typed under, and the sender drops the others.
// So a hook that checked just before a new sign-in, and spooled just after, sends nothing.
//
// The mark also names the client setup registered, which no other sign-in shares. GrantStore neither
// gives nor keeps a grant of any other client, so one written late is never used beside this
// sign-in's.
//
// Setup writes the mark before it keeps the first new grant. With no mark, setup never ran here,
// and every session may use what is kept. One that can't be read lets none.

import { randomUUID } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { host } from "./host.ts";
import type { SessionId } from "./payload.ts";
import { writeAtomic } from "./spool.ts";

export const SINCE_FILE = "signed-in-since.json";
/** New sessions noted past this drop the oldest, which then needs starting again. */
const MAX_SESSIONS = 200;

type Env = Readonly<Record<string, string | undefined>>;

interface Mark {
  readonly id: string;
  /** When setup signed in, in milliseconds. */
  readonly at: number;
  /** The client setup registered: every grant of the sign-in is its. */
  readonly client: string;
  /** The agent's process setup ran in, when known. */
  readonly pid?: string;
  readonly started?: number;
  /** The session setup ran in, and new ones since whose process has no known start. */
  readonly sessions: readonly string[];
}

function markOf(raw: unknown): Mark | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const id: unknown = Reflect.get(raw, "id");
  const at: unknown = Reflect.get(raw, "at");
  const client: unknown = Reflect.get(raw, "client");
  const pid: unknown = Reflect.get(raw, "pid");
  const started: unknown = Reflect.get(raw, "started");
  const sessions: unknown = Reflect.get(raw, "sessions");
  if (typeof id !== "string" || id.length === 0) return undefined;
  if (typeof at !== "number" || !Number.isSafeInteger(at) || at < 0) return undefined;
  if (typeof client !== "string" || client.length === 0) return undefined;
  if (!Array.isArray(sessions)) return undefined;
  // Both or neither, as setup writes them: with one lost, every window would count as unknown.
  if (pid !== undefined || started !== undefined) {
    if (typeof pid !== "string" || typeof started !== "number") return undefined;
  }
  return {
    id,
    at,
    client,
    ...(typeof pid === "string" && typeof started === "number" ? { pid, started } : {}),
    sessions: sessions.filter((each): each is string => typeof each === "string"),
  };
}

function read(dataDir: string): Mark | "none" | "unreadable" {
  const path = join(dataDir, SINCE_FILE);
  try {
    // A symlink could point the read at a file setup didn't write.
    if (!lstatSync(path).isFile()) return "unreadable";
    return markOf(JSON.parse(readFileSync(path, "utf8"))) ?? "unreadable";
  } catch (error) {
    const code = error instanceof Error ? Reflect.get(error, "code") : undefined;
    return code === "ENOENT" ? "none" : "unreadable";
  }
}

const write = (dataDir: string, mark: Mark): void =>
  writeAtomic(join(dataDir, SINCE_FILE), JSON.stringify(mark));

/** The mark's ID, undefined when setup never ran here, or "unreadable". */
export function signInMark(dataDir: string): string | undefined {
  const mark = read(dataDir);
  if (mark === "none") return undefined;
  return mark === "unreadable" ? mark : mark.id;
}

/** The sign-in setup made: its mark's ID and its client. */
export function signInOf(
  dataDir: string,
): { readonly id: string; readonly client: string } | "none" | "unreadable" {
  const mark = read(dataDir);
  return typeof mark === "string" ? mark : { id: mark.id, client: mark.client };
}

/** Whether a grant of `client` may be used here: any may until setup has run, then its own alone. */
export function mayUseClient(dataDir: string, client: string): boolean | "unreadable" {
  const now = signInOf(dataDir);
  if (now === "unreadable") return now;
  return now === "none" || now.client === client;
}

/** The session and environment setup ran in. */
export interface SetupBy {
  readonly session?: SessionId | undefined;
  readonly env?: Env;
}

/**
 * Marks a new sign-in, before any of it is kept. A first one too: nobody can tell here whether the
 * sessions already open are the same person's.
 */
export function markSignIn(dataDir: string, now: number, client: string, by: SetupBy): void {
  const pid = by.env?.CLAUDE_PID;
  const started = by.env === undefined ? undefined : host().agentStarted?.(by.env);
  write(dataDir, {
    id: randomUUID(),
    at: now,
    client,
    ...(pid === undefined || started === undefined ? {} : { pid, started }),
    sessions: by.session === undefined ? [] : [by.session],
  });
}

/** Whether what is typed in `session`, in the agent `env` names, may use the sign-in kept now. */
export function mayUseSignIn(dataDir: string, session: SessionId, env: Env): boolean {
  const mark = read(dataDir);
  if (mark === "none") return true;
  if (mark === "unreadable") return false;
  const started = host().agentStarted?.(env);
  if (started === undefined) return mark.sessions.includes(session);
  if (started >= mark.at) return true;
  // Setup couldn't say when its own agent started, so only its session is known. With a known start
  // the session doesn't count: any window can resume it.
  if (mark.started === undefined) return mark.sessions.includes(session);
  return mark.pid === env.CLAUDE_PID && mark.started === started;
}

/**
 * Whether the agent `env` names may use the memory tools' sign-in kept now. Claude Code doesn't
 * tell the tools' helper which session asks, so where neither setup nor the helper can say when its
 * agent started (Windows) every agent is let in: kept out, the tools would never work there. Where
 * setup could, an agent whose start can't be read is kept out. Where only the helper can, setup's
 * own window can't be told from one open before it, and both are kept out.
 *
 * With no mark, none is let in: only setup keeps a tools sign-in, so its mark was deleted, as with
 * the data folder of a plugin that was removed, and the keychain can't say whose it is.
 */
export function mayUseTools(dataDir: string, env: Env): boolean {
  const mark = read(dataDir);
  if (typeof mark === "string") return false;
  const started = host().agentStarted?.(env);
  if (started === undefined) return mark.started === undefined;
  return started >= mark.at || (mark.pid === env.CLAUDE_PID && mark.started === started);
}

/** Whether mayUseTools lets in every window whose start it can't tell, as setup couldn't its own. */
export function toolsServeAll(dataDir: string): boolean {
  const mark = read(dataDir);
  return typeof mark !== "string" && mark.started === undefined;
}

/**
 * Notes a session that starts as a new one, where the agent's own start isn't known. Two that start
 * at once may lose one of the notes: that session stays quiet until it is started again.
 */
export function noteNewSession(dataDir: string, session: SessionId, env: Env): void {
  // Only where setup ran: asking when the agent started can take half a second.
  const first = read(dataDir);
  if (typeof first === "string") return;
  if (host().agentStarted?.(env) !== undefined) return;
  // Read again after asking, just before the write: setup may have signed someone in meanwhile. The
  // last mark must never go back over theirs, and this session, open before it, isn't in theirs.
  const mark = read(dataDir);
  if (typeof mark === "string" || mark.id !== first.id || mark.sessions.includes(session)) return;
  write(dataDir, { ...mark, sessions: [...mark.sessions, session].slice(-MAX_SESSIONS) });
}
