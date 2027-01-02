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
// `allow`, where setup isn't offered, leaves the mark too, and says so in it: its page gives recall
// and capture and no memory tools. There each chat is tied to one sign-in, in a file of its own, and
// may use no other: the one `allow` ran in to the sign-in it made, and any other to the one kept as
// the chat is begun or resumed, unless it has a tie already. A chat open since before with no tie is
// quiet until then. A tie outlives its sign-in, so a resume never moves a chat to someone else's.
// Once a second sign-in is made here, a chat with no tie that is resumed or forked may be another
// person's, so it stays quiet until `allow` is run in it.
// Nothing the server gives says whose account a sign-in is for, so the same person's next one is
// another too.
//
// Where one process holds every window and nobody can say who is at which (Cursor), only a process
// that started after setup counts, and one whose start isn't known never does
// (Host.onlyStartedSince). Setup's own terminal may be inside it, so it gets no exception.
//
// Every turn waiting to be sent names the mark it was typed under, and the sender drops the others.
// So a hook that checked just before a new sign-in, and spooled just after, sends nothing.
//
// The mark also names the client setup registered, which no other sign-in shares. GrantStore neither
// gives nor keeps a grant of any other client, so one written late is never used beside this
// sign-in's.
//
// A first sign-in that isn't kept, as where the keychain refuses it, leaves its mark in place, and its
// ID is noted: the next is then the first, and a tie to it counts as none. Nothing is deleted for it. A
// process that slept meanwhile could delete the mark or the tie of someone who signed in since.
//
// The mark is written before the first new grant is kept. With no mark, no page has signed anyone in
// here, and every session may use what is kept. One that can't be read lets none.

import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { host } from "./host.ts";
import type { SessionId, SessionSource } from "./payload.ts";
import { CONFIG_FILE, RECALL_CONFIG_FILE } from "./policy.ts";
import { addLine, writeAtomic } from "./spool.ts";

export const SINCE_FILE = "signed-in-since.json";
/** Each chat's tie: a file named by a hash of the chat's ID, which holds its sign-in's mark. */
export const CHATS_DIR = "chats";
/** The mark of each first sign-in that was never kept, one on a line. */
export const NOT_KEPT_FILE = "signed-in-not-kept";
/** A tie this old is dropped. The chat then counts as one with none. */
export const TIE_MAX_AGE_MS = 365 * 24 * 60 * 60 * 1000;
/** New sessions noted past this drop the oldest, which then needs starting again. */
const MAX_SESSIONS = 200;

type Env = Readonly<Record<string, string | undefined>>;

interface Mark {
  readonly id: string;
  /** Set when `allow` left it, for recall and capture alone. */
  readonly from?: "allow";
  /** Set by `allow` when nothing here told of an earlier sign-in. */
  readonly first?: true;
  /** When they signed in, in milliseconds. */
  readonly at: number;
  /** The client setup registered: every grant of the sign-in is its. */
  readonly client: string;
  /** The agent's process setup ran in, when known. */
  readonly pid?: string;
  readonly started?: number;
  /** When each process started that was running then and seems newer, as the clock was set back. */
  readonly ahead?: readonly number[];
  /** The session setup ran in, and new ones since whose process has no known start. */
  readonly sessions: readonly string[];
}

const isNumbers = (value: unknown): value is readonly number[] =>
  Array.isArray(value) && value.every((each) => typeof each === "number");

function markOf(raw: unknown): Mark | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const id: unknown = Reflect.get(raw, "id");
  const from: unknown = Reflect.get(raw, "from");
  const first: unknown = Reflect.get(raw, "first");
  const at: unknown = Reflect.get(raw, "at");
  const client: unknown = Reflect.get(raw, "client");
  const pid: unknown = Reflect.get(raw, "pid");
  const started: unknown = Reflect.get(raw, "started");
  const sessions: unknown = Reflect.get(raw, "sessions");
  const ahead: unknown = Reflect.get(raw, "ahead");
  if (ahead !== undefined && !isNumbers(ahead)) return undefined;
  if (typeof id !== "string" || id.length === 0) return undefined;
  if (from !== undefined && from !== "allow") return undefined;
  if (first !== undefined && first !== true) return undefined;
  if (typeof at !== "number" || !Number.isSafeInteger(at) || at < 0) return undefined;
  if (typeof client !== "string" || client.length === 0) return undefined;
  if (!Array.isArray(sessions)) return undefined;
  // Both or neither, as setup writes them: with one lost, every window would count as unknown.
  if (pid !== undefined || started !== undefined) {
    if (typeof pid !== "string" || typeof started !== "number") return undefined;
  }
  return {
    id,
    ...(from === undefined ? {} : { from }),
    ...(first === undefined ? {} : { first }),
    at,
    client,
    ...(typeof pid === "string" && typeof started === "number" ? { pid, started } : {}),
    ...(ahead === undefined ? {} : { ahead }),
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

/** The mark's ID, undefined when no page signed anyone in here, or "unreadable". */
export function signInMark(dataDir: string): string | undefined {
  const mark = read(dataDir);
  if (mark === "none") return undefined;
  return mark === "unreadable" ? mark : mark.id;
}

/** Which page the sign-in kept now came from: setup's, for everything, or `allow`'s. */
export function markedBy(dataDir: string): "setup" | "allow" | "none" | "unreadable" {
  const mark = read(dataDir);
  return typeof mark === "string" ? mark : (mark.from ?? "setup");
}

/** The sign-in kept now: its mark's ID and its client. */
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

/** When the sign-in marked now was marked, undefined with no mark that can be read. */
export function markedAt(dataDir: string): number | undefined {
  const mark = read(dataDir);
  return typeof mark === "string" ? undefined : mark.at;
}

/** The marks that noteNotKept noted. A note that can't be read names none, which keeps chats quiet. */
function notKept(dataDir: string): ReadonlySet<string> {
  const path = join(dataDir, NOT_KEPT_FILE);
  try {
    if (!lstatSync(path).isFile()) return new Set();
    return new Set(readFileSync(path, "utf8").split("\n"));
  } catch {
    return new Set();
  }
}

const tieFile = (dataDir: string, session: SessionId): string =>
  join(dataDir, CHATS_DIR, createHash("sha256").update(session).digest("hex"));

/**
 * The mark of the sign-in `session` is tied to, or "none", as where that sign-in was never kept. A tie
 * that can't be read is to no sign-in.
 */
function tieOf(dataDir: string, session: SessionId): string | "none" | "unreadable" {
  const path = tieFile(dataDir, session);
  try {
    if (!lstatSync(path).isFile()) return "unreadable";
    const mark = readFileSync(path, "utf8");
    return notKept(dataDir).has(mark) ? "none" : mark;
  } catch (error) {
    const code = error instanceof Error ? Reflect.get(error, "code") : undefined;
    return code === "ENOENT" ? "none" : "unreadable";
  }
}

function tie(dataDir: string, session: SessionId, mark: string): void {
  mkdirSync(join(dataDir, CHATS_DIR), { recursive: true, mode: 0o700 });
  writeAtomic(tieFile(dataDir, session), mark);
}

/** The name of each tie's file, or "unreadable" where their folder can't be listed. */
function tieNames(dataDir: string): readonly string[] | "unreadable" {
  try {
    return readdirSync(join(dataDir, CHATS_DIR));
  } catch (error) {
    const code = error instanceof Error ? Reflect.get(error, "code") : undefined;
    return code === "ENOENT" ? [] : "unreadable";
  }
}

/**
 * Whether a tie is kept, which tells of a sign-in whose mark is gone. So does a folder that can't be
 * read. A tie to a sign-in that was never kept tells of none.
 */
const hasTies = (dataDir: string): boolean => {
  const names = tieNames(dataDir);
  if (names === "unreadable") return true;
  const failed = notKept(dataDir);
  if (failed.size === 0) return names.length > 0;
  return names.some((name) => {
    try {
      return !failed.has(readFileSync(join(dataDir, CHATS_DIR, name), "utf8"));
    } catch {
      return true;
    }
  });
};

/** Whether a sign-in is marked, other than one that was never kept. */
const hasMark = (dataDir: string): boolean => {
  const mark = read(dataDir);
  return mark !== "none" && (mark === "unreadable" || !notKept(dataDir).has(mark.id));
};

/** What stands where the ties' folder goes: that folder, nothing, or something else. */
export function tiesFolder(dataDir: string): "folder" | "none" | "damaged" {
  const path = join(dataDir, CHATS_DIR);
  if (lstatSync(path, { throwIfNoEntry: false }) === undefined) return "none";
  return statSync(path, { throwIfNoEntry: false })?.isDirectory() === true ? "folder" : "damaged";
}

/**
 * Makes room for a new sign-in's ties: takes away what stands in their folder's place, and what isn't
 * a file where `session`'s own goes. Every other tie that can't be read stays, and keeps its chat
 * quiet. A chat whose tie went with the folder has none, and is quiet too: this is never the first
 * sign-in here (hasTies).
 */
function mendTies(dataDir: string, session: SessionId | undefined): void {
  if (tiesFolder(dataDir) === "damaged") rmSync(join(dataDir, CHATS_DIR), { force: true });
  if (session === undefined) return;
  const path = tieFile(dataDir, session);
  if (lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true) {
    rmSync(path, { recursive: true, force: true });
  }
}

/** What every sign-in leaves, also one made before there were marks and ended since. */
const SETTINGS = [CONFIG_FILE, RECALL_CONFIG_FILE];

/** Whether anything here tells that someone has signed in on this computer. */
export const signedInBefore = (dataDir: string): boolean =>
  hasMark(dataDir) ||
  SETTINGS.some(
    (name) => lstatSync(join(dataDir, name), { throwIfNoEntry: false }) !== undefined,
  ) ||
  hasTies(dataDir);

function pruneTies(dataDir: string, now: number): void {
  const names = tieNames(dataDir);
  if (names === "unreadable") return;
  for (const name of names) {
    const path = join(dataDir, CHATS_DIR, name);
    const found = lstatSync(path, { throwIfNoEntry: false });
    // Only what this wrote: a folder put here can't be removed so, and must not stop a sign-in.
    if (found?.isFile() && now - found.mtimeMs > TIE_MAX_AGE_MS) rmSync(path, { force: true });
  }
}

/** The session and environment setup ran in. */
export interface SetupBy {
  readonly session?: SessionId | undefined;
  readonly env?: Env;
}

/**
 * Marks a new sign-in, before any of it is kept. A first one too: nobody can tell here whether the
 * sessions already open are the same person's. `replaces` says that it takes the place of one kept.
 */
export function markSignIn(
  dataDir: string,
  now: number,
  client: string,
  by: SetupBy,
  from?: "allow",
  replaces = false,
): void {
  const id = randomUUID();
  if (from === "allow") {
    const first = !replaces && !signedInBefore(dataDir);
    const { session } = by;
    const was = session === undefined ? undefined : tieOf(dataDir, session);
    mendTies(dataDir, session);
    pruneTies(dataDir, now);
    // First: one that fails leaves the last sign-in as it was. The person at that chat signed in from
    // it, so it moves to this sign-in whatever it was tied to.
    if (session !== undefined) tie(dataDir, session, id);
    try {
      write(dataDir, { id, from, ...(first ? { first } : {}), at: now, client, sessions: [] });
    } catch (error) {
      // Tied to a mark that was never written, it would be quiet for good.
      if (session !== undefined && was === "none")
        rmSync(tieFile(dataDir, session), { force: true });
      else if (session !== undefined && was !== undefined && was !== "unreadable") {
        tie(dataDir, session, was);
      }
      throw error;
    }
    return;
  }
  const pid = by.env?.CLAUDE_PID;
  const started = by.env === undefined ? undefined : host().agentStarted?.(by.env);
  const ahead = host().startedAhead?.(now) ?? [];
  write(dataDir, {
    id,
    at: now,
    client,
    ...(pid === undefined || started === undefined ? {} : { pid, started }),
    ...(ahead.length === 0 ? {} : { ahead }),
    sessions: by.session === undefined ? [] : [by.session],
  });
}

/**
 * Notes that the first sign-in, marked `id`, was never kept: no one has signed in here yet, so the next
 * sign-in is the first, and a chat tied to this one is free to use it. Any other mark is left out. Run
 * only once none of its grants is kept. It only adds a line, so it does no harm however late it runs.
 */
export function noteNotKept(dataDir: string, id: string): void {
  const mark = read(dataDir);
  if (typeof mark === "string" || mark.id !== id || mark.first !== true) return;
  addLine(dataDir, NOT_KEPT_FILE, id);
}

const startedSince = (mark: Mark, started: number | undefined): boolean =>
  started !== undefined && started >= mark.at && mark.ahead?.includes(started) !== true;

/**
 * Whether what is typed in `session`, in the agent `env` names, may use the sign-in kept now.
 * `began` is when the chat was made, for an agent that says so, such as OpenCode.
 */
export function mayUseSignIn(
  dataDir: string,
  session: SessionId,
  env: Env,
  began?: number,
): boolean {
  const mark = read(dataDir);
  if (mark === "none") return true;
  if (mark === "unreadable") return false;
  if (mark.from === "allow") {
    // The same millisecond is before.
    return tieOf(dataDir, session) === mark.id || (began !== undefined && began > mark.at);
  }
  const { onlyStartedSince } = host();
  if (onlyStartedSince !== undefined) return startedSince(mark, onlyStartedSince());
  const started = host().agentStarted?.(env);
  if (started === undefined) return mark.sessions.includes(session);
  if (startedSince(mark, started)) return true;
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
 * After `allow`, none is let in: its page signs in no tools here. With no mark, none either: only
 * setup keeps a tools sign-in, so its mark was deleted, as with the data folder of a plugin that was
 * removed, and the keychain can't say whose it is.
 */
export function mayUseTools(dataDir: string, env: Env): boolean {
  const mark = read(dataDir);
  if (typeof mark === "string" || mark.from === "allow") return false;
  const { onlyStartedSince } = host();
  if (onlyStartedSince !== undefined) return startedSince(mark, onlyStartedSince());
  const started = host().agentStarted?.(env);
  if (started === undefined) return mark.started === undefined;
  return startedSince(mark, started) || (mark.pid === env.CLAUDE_PID && mark.started === started);
}

/** Whether mayUseTools lets in every window whose start it can't tell, as setup couldn't its own. */
export function toolsServeAll(dataDir: string): boolean {
  if (host().onlyStartedSince !== undefined) return false;
  const mark = read(dataDir);
  return typeof mark !== "string" && mark.from === undefined && mark.started === undefined;
}

/**
 * Ties a chat to the sign-in `allow` keeps now, unless it is tied to one already. One that is `old`,
 * resumed or forked, is tied only to the first sign-in made here: after another, nobody can tell
 * under whose it began. `began` is when the hook that says so started: one that was running before
 * they signed in tells of a chat from before.
 *
 * An agent also resumes chats by itself, as after an update, and its hook doesn't say so: that can't
 * move a chat with a tie. Nor does it name the chat a fork was made from, so a fork has no tie.
 */
export function tieChat(dataDir: string, session: SessionId, began: number, old = false): void {
  const mark = read(dataDir);
  if (typeof mark === "string" || mark.from !== "allow" || began <= mark.at) return;
  if (old && mark.first !== true) return;
  // Should someone else sign in just now, the tie is to the last sign-in, and the chat stays quiet.
  if (tieOf(dataDir, session) !== "none") return;
  tie(dataDir, session, mark.id);
}

/**
 * Ties a chat with no tie to the sign-in marked `under`, as the person asks from it with `allow`. One
 * tied to another sign-in keeps that. Returns whether it did.
 */
export function joinChat(dataDir: string, session: SessionId, under: string): boolean {
  const mark = read(dataDir);
  if (typeof mark === "string" || mark.from !== "allow" || mark.id !== under) return false;
  if (tieOf(dataDir, session) !== "none") return false;
  tie(dataDir, session, under);
  return true;
}

/** When this process started: a hook's, just after what it tells of. */
export const processStart = (): number => Math.floor(performance.timeOrigin);

/**
 * Whether a "startup" comes from an agent that was running as `allow` signed someone in. Claude Code
 * also runs this hook for a plugin it loads into an open session, so the chat may be from before. Where
 * no one can say when the agent started (Windows), it counts as a new chat.
 */
function joinedLate(dataDir: string, source: SessionSource, env: Env): boolean {
  const mark = read(dataDir);
  if (source !== "startup" || typeof mark === "string" || mark.from !== "allow") return false;
  const started = host().agentStarted?.(env);
  return started !== undefined && started <= mark.at;
}

/**
 * What the start of a session, told by a hook that began at `began`, means for the sign-in kept now.
 * `kept` says whether one is kept, or on its way in (token-store.ts signInKept). A chat begun while
 * nobody is signed in is no one's: tied to the last sign-in, `allow` run in it later couldn't let it
 * in.
 */
export function noteBegun(
  dataDir: string,
  start: { readonly session: SessionId; readonly source: SessionSource },
  env: Env,
  began: number,
  kept: boolean,
): void {
  const { session, source } = start;
  // A compaction goes on with the same chat, and one this version doesn't know may too.
  if (kept && source !== "compact" && source !== "other" && !joinedLate(dataDir, source, env)) {
    tieChat(dataDir, session, began, source === "resume" || source === "fork");
  }
  if (source === "startup") noteNewSession(dataDir, session, env);
}

/**
 * Notes a session that starts as a new one after setup, where the agent's own start isn't known. Two
 * that start at once may lose one of the notes: that session stays quiet until it is started again.
 */
export function noteNewSession(dataDir: string, session: SessionId, env: Env): void {
  // Only where setup ran: asking when the agent started can take half a second.
  const first = read(dataDir);
  if (typeof first === "string" || first.from === "allow") return;
  if (host().agentStarted?.(env) !== undefined) return;
  // Read again after asking, just before the write: setup may have signed someone in meanwhile. The
  // last mark must never go back over theirs, and this session, open before it, isn't in theirs.
  const mark = read(dataDir);
  if (typeof mark === "string" || mark.id !== first.id || mark.sessions.includes(session)) return;
  write(dataDir, { ...mark, sessions: [...mark.sessions, session].slice(-MAX_SESSIONS) });
}
