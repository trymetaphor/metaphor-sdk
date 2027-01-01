// The session ledger: which turn keys each session spooled, so `/metaphor:capture forget-session`
// can forget one session's captured turns by key (docs/auto-capture-design.md, section 4).
//
// One file per session, `sessions/<hash>.log`, one turn key a line. The file is named by a
// SHA-256 of the session ID, so a path never carries the ID itself. A key is a UUIDv5 and holds
// nothing of the text (keys.ts). A key is written when its turn is spooled, whether or not it
// reaches the server: forgetting a key the server never kept forgets nothing.
//
// Once setup has run (signed-in-since.ts), a ledger's name also says which sign-in its turns were
// typed under, and only that one's are read: another person's keys would be sent under this
// person's sign-in, and said to be forgotten. Setup deletes the ledgers from before it, since the
// sign-in that could forget their turns is ended. The name covers one a hook writes just after.
//
// For an agent whose session's start decides what a turn may carry (told.ts), it also holds the
// starts since the person was told, `start <time>`, and the prompts sent after that, `told <key>`,
// so a reply follows its own prompt. For an agent that may give two prompts one turn ID, it says
// which prompt has each key, `said <key> <hash>`. The hash covers the session's and the turn's IDs
// with the text (spool.ts). Neither is written here, so only someone who can read them elsewhere, as in
// the agent's own transcripts, can try it against guessed text.
// Readers of keys pass over all three. A file beside it, `.asked`, notes every prompt sent under the
// sign-in, so a reply isn't kept under a later one. Once that sign-in is over, `.earlier` holds the key
// of the session's last prompt under it.

//
// An append of a short line is atomic, as counts.log is, so hooks running at once don't lose
// each other's keys. A forget moves a ledger aside before it reads it (takeKeys). Files are 0600
// in a 0700 directory. A ledger not written for 30 days is deleted, and turning capture off
// deletes them all but `.earlier`, which goes after a day. A 403 `capture-off` keeps them, since the grant can still forget what was
// kept before the off.

import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { isTurnKey, type TurnKey } from "./keys.ts";
import type { SessionId } from "./payload.ts";
import { signInMark } from "./signed-in-since.ts";
import { writeAtomic } from "./spool.ts";

export const LEDGER_DIR = "sessions";
/** A ledger not written for this long is deleted. */
export const LEDGER_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** One ledger stops growing here: about 17,000 turns. Keys past it can't be forgotten by session. */
export const MAX_LEDGER_BYTES = 3 * 1024 * 1024;

/** Keys taken by a forget-session that has not finished. */
const TAKING_SUFFIX = ".taking";

const FILE_MODE = 0o600;
const DIR_MODE = 0o700;

function ledgerDir(dataDir: string): string {
  mkdirSync(dataDir, { recursive: true, mode: DIR_MODE });
  const dir = join(dataDir, LEDGER_DIR);
  mkdirSync(dir, { recursive: true, mode: DIR_MODE });
  const stat = lstatSync(dir);
  if (!stat.isDirectory()) throw new Error("The ledger is not a directory");
  if ((stat.mode & 0o777) !== DIR_MODE) chmodSync(dir, DIR_MODE);
  return dir;
}

const digest = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

/** The end of the name of each ledger kept under the sign-in `under`, setup's mark. */
const endOf = (under: string | undefined): string =>
  under === undefined ? ".log" : `.${digest(under).slice(0, 16)}.log`;

/** A session known here only by its ledger: the SHA-256 of its ID, never the ID. */
export interface KeptSession {
  readonly hash: string;
}

const hashOf = (session: SessionId | KeptSession): string =>
  typeof session === "string" ? digest(session) : session.hash;

/** Whether `kept` is the session `session`, by its ID or its hash. */
export function sameSession(session: SessionId, kept: SessionId | KeptSession): boolean {
  return digest(session) === hashOf(kept);
}

const fileOf = (session: SessionId | KeptSession, under: string | undefined): string =>
  `${hashOf(session)}${endOf(under)}`;

/** A ledger's name: its session's hash, then what endOf gives. */
const NAME = /^[0-9a-f]{64}((?:\.[0-9a-f]{16})?\.log)(?:\.taking)?$/;

/** Notes that `session` spooled the turn `key`, typed under the sign-in `under`. */
export function record(
  dataDir: string,
  session: SessionId,
  key: TurnKey,
  under: string | undefined,
): void {
  append(dataDir, session, key, under);
}

const TOLD = "told ";

/**
 * Notes that the person had been told before they sent the prompt `key`. False when it can't be
 * written: the turn then goes without the fields, and is still kept.
 */
export function recordTold(dataDir: string, session: SessionId, key: TurnKey): boolean {
  try {
    append(dataDir, session, `${TOLD}${key}`, signInMark(dataDir));
    return true;
  } catch {
    return false;
  }
}

/** Whether recordTold noted `key`. False when it can't be read, or a forget took it. */
export function wasTold(dataDir: string, session: SessionId, key: TurnKey): boolean {
  return linesOf(dataDir, session).includes(`${TOLD}${key}`);
}

const SAID = "said ";

/**
 * Claims `key` for the prompt `words` names, under the sign-in `under`: `mine` for the first to ask,
 * `again` for that prompt's hook run once more, and `taken` once another prompt has it. The first
 * line in the file wins, so of two hooks at once one gets the key and the other sees it taken. `unknown`
 * when the ledger takes no line, full or not writable, and so can't say.
 */
export function claimKey(
  dataDir: string,
  session: SessionId,
  key: TurnKey,
  words: string,
  under: string | undefined,
): "mine" | "again" | "taken" | "unknown" {
  const start = `${SAID}${key} `;
  const holderIn = (lines: readonly string[]): string | undefined =>
    lines.find((line) => line.startsWith(start))?.slice(start.length);
  // Read once: the same hook run at once may write its lines between two reads.
  const lines = linesOf(dataDir, session, under);
  // A forget still under way holds what its keys were said to be of.
  const taken = linesIn(join(dataDir, LEDGER_DIR, `${fileOf(session, under)}${TAKING_SUFFIX}`));
  // And after it: the key is the forgotten prompt's still, and the server takes no other text for it.
  const before = holderIn([...taken, ...askedOf(dataDir, session, under), ...lines]);
  if (before !== undefined) return before === words ? "again" : "taken";
  // Sent by a release before these lines, or its lines went with a forget.
  if (lines.includes(key) || taken.includes(key)) return "taken";
  try {
    if (!append(dataDir, session, `${SAID}${key} ${words}`, under)) return "unknown";
  } catch {
    // No ledger can be written here. The prompt is still kept.
    return "unknown";
  }
  const now = holderIn(linesOf(dataDir, session, under));
  return now === undefined || now === words ? "mine" : "taken";
}

/**
 * Beside a ledger: the prompts sent under its sign-in, those that had no turn kept too, and the
 * `said` lines of those forgotten.
 */
const ASKED_SUFFIX = ".asked";

/** Notes that the prompt `key` was sent under the sign-in `under`. */
export function recordAsked(
  dataDir: string,
  session: SessionId,
  key: TurnKey,
  under: string | undefined,
): void {
  append(dataDir, session, key, under, ASKED_SUFFIX);
}

/**
 * Whether the prompt `key` was sent under the sign-in `under`. Turning capture off and signing in
 * anew delete the notes, so with no setup mark they still tell one sign-in from the next. A forget
 * leaves them.
 */
export function wasAsked(
  dataDir: string,
  session: SessionId,
  key: TurnKey,
  under: string | undefined,
): boolean {
  return askedOf(dataDir, session, under).includes(key);
}

const askedOf = (
  dataDir: string,
  session: SessionId | KeptSession,
  under: string | undefined,
): string[] => linesIn(join(dataDir, LEDGER_DIR, `${fileOf(session, under)}${ASKED_SUFFIX}`));

/** Holds a session's last prompts that the sign-in kept now may not have: their keys, and nothing more. */
const EARLIER_SUFFIX = ".earlier";
/** How many: a chat open in several windows has a turn running in each. */
const EARLIER_KEPT = 20;
/** By then the turn is long over. */
export const EARLIER_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Whether the turn of the prompt `key` began under a sign-in other than `under`. A message sent into it
 * since shares its key (Claude Code), and its one reply answers both. A sign-in ends the notes of the
 * last one, but a hook that was running then can still write one after.
 */
export function beganEarlier(
  dataDir: string,
  session: SessionId,
  key: TurnKey,
  under: string | undefined,
): boolean {
  const dir = join(dataDir, LEDGER_DIR);
  if (linesIn(join(dir, `${digest(session)}${EARLIER_SUFFIX}`)).includes(key)) return true;
  if (!(lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() ?? false)) return false;
  const own = `${fileOf(session, under)}${ASKED_SUFFIX}`;
  return readdirSync(dir).some(
    (name) =>
      name.startsWith(digest(session)) &&
      name.endsWith(ASKED_SUFFIX) &&
      name !== own &&
      linesIn(join(dir, name)).includes(key),
  );
}

/**
 * Notes that the prompt `key` was typed where the sign-in kept now isn't for the chat: whoever signs in
 * from it next, or lets it in, may send a message into the same turn.
 */
export function recordEarlier(dataDir: string, session: SessionId, key: TurnKey): void {
  const dir = join(dataDir, LEDGER_DIR);
  mkdirSync(dir, { recursive: true, mode: DIR_MODE });
  if (!lstatSync(dir).isDirectory()) return;
  keepEarlier(join(dir, `${digest(session)}${EARLIER_SUFFIX}`), [key]);
}

function keepEarlier(path: string, keys: readonly TurnKey[]): void {
  const all = [...new Set([...linesIn(path).filter(isTurnKey), ...keys])].slice(-EARLIER_KEPT);
  writeAtomic(path, all.map((key) => `${key}\n`).join(""));
}

/**
 * Ends every note of recordAsked, before someone signs in. Each session's last prompts are kept as an
 * earlier sign-in's: only their turns may still run, so only their replies could come later.
 */
export function dropAsked(dataDir: string): void {
  const dir = join(dataDir, LEDGER_DIR);
  if (!(lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() ?? false)) return;
  const last = new Map<string, TurnKey[]>();
  const asked = readdirSync(dir).filter((name) => name.endsWith(ASKED_SUFFIX));
  for (const name of asked) {
    const keys = linesIn(join(dir, name)).filter(isTurnKey).slice(-EARLIER_KEPT);
    const hash = name.slice(0, name.indexOf("."));
    if (keys.length > 0) last.set(hash, [...(last.get(hash) ?? []), ...keys]);
  }
  for (const [hash, keys] of last) {
    keepEarlier(join(dir, `${hash}${EARLIER_SUFFIX}`), keys);
  }
  for (const name of asked) rmSync(join(dir, name), { force: true });
}

const START = /^start (\d{1,16})$/;

/** Notes that `session` was started or resumed at `at`. */
export function recordStart(dataDir: string, session: SessionId, at: number): void {
  append(dataDir, session, `start ${at}`, signInMark(dataDir));
}

/** When `session` was last started, or undefined with no start that can be read. */
export function startedAt(dataDir: string, session: SessionId): number | undefined {
  const last = linesOf(dataDir, session)
    .flatMap((line) => START.exec(line)?.[1] ?? [])
    .at(-1);
  return last === undefined ? undefined : Number(last);
}

function linesOf(
  dataDir: string,
  session: SessionId,
  under: string | undefined = signInMark(dataDir),
): string[] {
  return linesIn(join(dataDir, LEDGER_DIR, fileOf(session, under)));
}

function linesIn(path: string): string[] {
  try {
    return lstatSync(path).isFile() ? readFileSync(path, "utf8").split("\n") : [];
  } catch {
    return [];
  }
}

/** Adds `line`, and says whether there was room for it. `suffix` names a file beside the ledger. */
function append(
  dataDir: string,
  session: SessionId | KeptSession,
  line: string,
  under: string | undefined,
  suffix = "",
): boolean {
  const path = join(ledgerDir(dataDir), `${fileOf(session, under)}${suffix}`);
  // O_NOFOLLOW refuses a ledger that is a symlink, which could append somewhere else.
  const fd = openSync(
    path,
    constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW,
    FILE_MODE,
  );
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error("A ledger is not a file");
    if (stat.size >= MAX_LEDGER_BYTES) return false;
    writeSync(fd, `${line}\n`);
    return true;
  } finally {
    closeSync(fd);
  }
}

function keysIn(path: string): TurnKey[] {
  return [...new Set(linesIn(path).filter(isTurnKey))];
}

/** The lines of `lines` that say which prompt has a key of `keys`. */
const saidOf = (lines: readonly string[], keys: ReadonlySet<string>): string[] =>
  lines.filter((line) => line.startsWith(SAID) && keys.has(line.split(" ")[1] ?? ""));

/** In a file of taken keys: when the ledger they came from was begun. */
const BEGAN = /^began (\d{1,16})$/m;

/**
 * Writes the keys a forget took, with when their ledger was begun, as this file is newer, and with
 * the lines of `lines` that say which prompt has each. Without those, a prompt whose hook runs again
 * before the forget is done would get a key the forget doesn't know, and be saved after it.
 */
function writeTaking(
  path: string,
  keys: ReadonlySet<TurnKey>,
  lines: readonly string[],
  began: number | undefined,
): void {
  const first = began === undefined ? [] : [`began ${Math.floor(began)}`];
  const all = [...first, ...new Set(saidOf(lines, keys)), ...keys];
  writeAtomic(path, all.map((line) => `${line}\n`).join(""));
}

/**
 * Takes `session`'s ledger for a forget, and returns its keys, each once. The ledger is moved
 * aside first, so a hook that spools meanwhile starts a new one and no key is lost. Keys taken by
 * a forget that never finished are taken again. Only the holder of the sender lock calls this.
 */
export function takeKeys(
  dataDir: string,
  session: SessionId | KeptSession,
  under: string | undefined,
): TurnKey[] {
  const dir = ledgerDir(dataDir);
  const name = fileOf(session, under);
  const taking = join(dir, `${name}${TAKING_SUFFIX}`);
  const part = join(dir, `.${randomBytes(8).toString("hex")}.part`);
  const began = ledgerBegan(dataDir, session, under);
  try {
    renameSync(join(dir, name), part);
  } catch {
    // Nothing spooled since the last take.
  }
  const keys = new Set([...keysIn(taking), ...keysIn(part)]);
  if (keys.size === 0) {
    rmSync(part, { force: true });
    rmSync(taking, { force: true });
    return [];
  }
  writeTaking(taking, keys, [...linesIn(taking), ...linesIn(part)], began);
  rmSync(part, { force: true });
  return [...keys];
}

/** Takes `forgotten` out of the keys taken for `session`'s forget; the file goes once empty. */
export function forgotten(
  dataDir: string,
  session: SessionId | KeptSession,
  keys: Iterable<TurnKey>,
  under: string | undefined,
): void {
  const taking = join(ledgerDir(dataDir), `${fileOf(session, under)}${TAKING_SUFFIX}`);
  const gone = new Set(keys);
  const left = new Set(keysIn(taking).filter((key) => !gone.has(key)));
  const began = beganAt(taking);
  // First, so that no moment is without them.
  for (const line of saidOf(linesIn(taking), gone)) {
    append(dataDir, session, line, under, ASKED_SUFFIX);
  }
  if (left.size === 0) rmSync(taking, { force: true });
  else writeTaking(taking, left, linesIn(taking), began);
}

/** The keys `session` spooled under the sign-in `under`, taken by a forget or not. */
export function keysOf(
  dataDir: string,
  session: SessionId,
  under: string | undefined,
): ReadonlySet<TurnKey> {
  const path = join(dataDir, LEDGER_DIR, fileOf(session, under));
  return new Set([...keysIn(path), ...keysIn(`${path}${TAKING_SUFFIX}`)]);
}

/** How many keys `session` has to forget under the sign-in kept now, taken or not. */
export function countKeys(dataDir: string, session: SessionId): number {
  return keysOf(dataDir, session, signInMark(dataDir)).size;
}

/** Marks a session forgotten from outside it. Holds nothing. */
const FORGOTTEN_SUFFIX = ".forgotten";

const forgottenMark = (dataDir: string, session: SessionId | KeptSession): string =>
  join(dataDir, LEDGER_DIR, `${hashOf(session)}${FORGOTTEN_SUFFIX}`);

/**
 * Marks `session` forgotten while a turn of it may still run, as when the forget comes from a
 * terminal: that turn's reply may repeat what was forgotten, so it isn't kept (capture.ts).
 */
export function markForgotten(dataDir: string, session: SessionId | KeptSession): void {
  ledgerDir(dataDir);
  writeAtomic(forgottenMark(dataDir, session), "");
}

/** Whether `session` was forgotten since its last prompt. */
export function wasForgotten(dataDir: string, session: SessionId): boolean {
  return existsSync(forgottenMark(dataDir, session));
}

/** Ends markForgotten: a prompt sent after the forget starts a turn of its own. */
export function clearForgotten(dataDir: string, session: SessionId): void {
  // Looked for first: a ledger folder that can't be used costs no prompt.
  if (wasForgotten(dataDir, session)) rmSync(forgottenMark(dataDir, session), { force: true });
}

/** When the ledger at `path` was begun, by what a forget noted or else by the file. */
function beganAt(path: string): number | undefined {
  try {
    const stat = lstatSync(path);
    if (!stat.isFile()) return undefined;
    const noted = path.endsWith(TAKING_SUFFIX) ? BEGAN.exec(readFileSync(path, "utf8")) : null;
    if (noted?.[1] !== undefined) return Number(noted[1]);
    // Where the disk keeps no time of birth, the last write is the nearest known.
    return stat.birthtimeMs > 0 ? stat.birthtimeMs : stat.mtimeMs;
  } catch {
    return undefined;
  }
}

/** When the ledger of `session` under the sign-in `under` was begun, or undefined with none. */
export function ledgerBegan(
  dataDir: string,
  session: SessionId | KeptSession,
  under: string | undefined,
): number | undefined {
  const path = join(dataDir, LEDGER_DIR, fileOf(session, under));
  const began = [path, `${path}${TAKING_SUFFIX}`].flatMap((file) => beganAt(file) ?? []);
  return began.length === 0 ? undefined : Math.min(...began);
}

/** How much of a session's hash a person types to name it. */
const CODE_LENGTH = 12;

/** A session with keys to forget, as a person in a terminal picks one. */
export interface SessionToForget extends KeptSession {
  /** The start of its hash: what `forget-session` takes in place of the ID. */
  readonly code: string;
  readonly turns: number;
  /** When its ledger was last written. */
  readonly at: number;
}

/** Whether `word` could be a session's code, or more or less of its hash than that. */
export const isSessionCode = (word: string): boolean => /^[0-9a-f]{8,64}$/i.test(word);

/** A turn a host holds outside the spool: the session it is of, and when it was put there. */
export interface HeldTurn {
  readonly session: SessionId;
  readonly at: number;
}

/**
 * The sessions with keys to forget under the sign-in kept now, taken or not, or with a turn in
 * `held`, oldest first. Reads only, and follows no link.
 */
export function sessionsToForget(
  dataDir: string,
  held: readonly HeldTurn[] = [],
): SessionToForget[] {
  const kept = keptSessions(dataDir);
  for (const { session, at } of held) {
    const hash = digest(session);
    const before = kept.get(hash);
    kept.set(hash, { turns: (before?.turns ?? 0) + 1, at: Math.max(before?.at ?? 0, at) });
  }
  return [...kept]
    .map(([hash, { turns, at }]) => ({ hash, code: hash.slice(0, CODE_LENGTH), turns, at }))
    .sort((a, b) => a.at - b.at);
}

/** Each session with keys to forget, by its hash. */
function keptSessions(dataDir: string): Map<string, { turns: number; at: number }> {
  const dir = join(dataDir, LEDGER_DIR);
  const end = endOf(signInMark(dataDir));
  let names: string[];
  try {
    if (!lstatSync(dir).isDirectory()) return new Map();
    names = readdirSync(dir);
  } catch {
    return new Map();
  }
  const found = new Map<string, { keys: Set<TurnKey>; at: number }>();
  for (const name of names) {
    if (NAME.exec(name)?.[1] !== end) continue;
    const path = join(dir, name);
    const keys = keysIn(path);
    if (keys.length === 0) continue;
    let at: number;
    try {
      at = lstatSync(path).mtimeMs;
    } catch {
      // Gone since: a forget or an off took it.
      continue;
    }
    const hash = name.slice(0, 64);
    const before = found.get(hash);
    found.set(hash, {
      keys: new Set([...(before?.keys ?? []), ...keys]),
      at: Math.max(before?.at ?? 0, at),
    });
  }
  return new Map([...found].map(([hash, { keys, at }]) => [hash, { turns: keys.size, at }]));
}

/**
 * The keys of every ledger under the sign-in `under` written in the last `maxAgeMs`, taken or not,
 * newest first: the ledgers by when they were last written, and each one's keys from its last line
 * back. At most `limit`, each once; `more` says keys were left out past it, or that the ledgers'
 * place is not a directory. Reads only, and follows no link.
 * Run when capture is turned off, under the sender lock, to take back the turns still waiting.
 */
export function recentKeys(
  dataDir: string,
  now: number,
  maxAgeMs: number,
  limit: number,
  under: string | undefined,
): { keys: TurnKey[]; more: boolean } {
  const dir = join(dataDir, LEDGER_DIR);
  let names: string[];
  try {
    // A link in the ledgers' place is never followed: no ledger is written through one, so its
    // keys can't be this machine's, and some turns may wait that it can't name.
    if (!lstatSync(dir).isDirectory()) return { keys: [], more: true };
    names = readdirSync(dir);
  } catch {
    return { keys: [], more: false };
  }
  const ledgers: { path: string; at: number }[] = [];
  for (const name of names) {
    if (NAME.exec(name)?.[1] !== endOf(under)) continue;
    const path = join(dir, name);
    try {
      const stat = lstatSync(path);
      if (stat.isFile() && now - stat.mtimeMs <= maxAgeMs) ledgers.push({ path, at: stat.mtimeMs });
    } catch {
      // Gone already.
    }
  }
  ledgers.sort((a, b) => b.at - a.at);
  const keys = new Set<TurnKey>();
  for (const { path } of ledgers) {
    for (const key of keysIn(path).reverse()) {
      if (keys.has(key)) continue;
      if (keys.size === limit) return { keys: [...keys], more: true };
      keys.add(key);
    }
  }
  return { keys: [...keys], more: false };
}

/** Deletes every ledger not written for LEDGER_MAX_AGE_MS. */
export function pruneLedgers(dataDir: string, now: number): void {
  let names: string[];
  try {
    names = readdirSync(join(dataDir, LEDGER_DIR));
  } catch {
    return;
  }
  for (const name of names) {
    const path = join(dataDir, LEDGER_DIR, name);
    try {
      const most = name.endsWith(EARLIER_SUFFIX) ? EARLIER_MAX_AGE_MS : LEDGER_MAX_AGE_MS;
      if (now - lstatSync(path).mtimeMs > most) rmSync(path, { force: true });
    } catch {
      // Gone already.
    }
  }
}

/** Deletes every ledger, but for what dropAsked keeps. Run when the person turns capture off. */
export function deleteLedgers(dataDir: string): void {
  const dir = join(dataDir, LEDGER_DIR);
  try {
    dropAsked(dataDir);
  } finally {
    // A link or a file in the folder's place goes whole.
    const names = lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() ? readdirSync(dir) : [];
    const kept = names.filter((name) => name.endsWith(EARLIER_SUFFIX));
    if (kept.length === 0) rmSync(dir, { recursive: true, force: true });
    for (const name of names) {
      if (!kept.includes(name)) rmSync(join(dir, name), { recursive: true, force: true });
    }
  }
}
