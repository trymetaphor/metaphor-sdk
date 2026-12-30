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
// so a reply follows its own prompt. Readers of keys pass over both.
//
// An append of a short line is atomic, as counts.log is, so hooks running at once don't lose
// each other's keys. A forget moves a ledger aside before it reads it (takeKeys). Files are 0600
// in a 0700 directory. A ledger not written for 30 days is deleted, and turning capture off
// deletes them all. A 403 `capture-off` keeps them, since the grant can still forget what was
// kept before the off.

import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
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
/** One ledger stops growing here: about 18,000 keys. Keys past it can't be forgotten by session. */
const MAX_LEDGER_BYTES = 1024 * 1024;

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

const fileOf = (session: SessionId, under: string | undefined): string =>
  `${digest(session)}${endOf(under)}`;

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

function linesOf(dataDir: string, session: SessionId): string[] {
  try {
    const path = join(dataDir, LEDGER_DIR, fileOf(session, signInMark(dataDir)));
    return lstatSync(path).isFile() ? readFileSync(path, "utf8").split("\n") : [];
  } catch {
    return [];
  }
}

function append(
  dataDir: string,
  session: SessionId,
  line: string,
  under: string | undefined,
): void {
  const path = join(ledgerDir(dataDir), fileOf(session, under));
  // O_NOFOLLOW refuses a ledger that is a symlink, which could append somewhere else.
  const fd = openSync(
    path,
    constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW,
    FILE_MODE,
  );
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error("A ledger is not a file");
    if (stat.size >= MAX_LEDGER_BYTES) return;
    writeSync(fd, `${line}\n`);
  } finally {
    closeSync(fd);
  }
}

function keysIn(path: string): TurnKey[] {
  let text: string;
  try {
    if (!lstatSync(path).isFile()) return [];
    text = readFileSync(path, "utf8");
  } catch {
    return [];
  }
  const keys = new Set<TurnKey>();
  for (const line of text.split("\n")) if (isTurnKey(line)) keys.add(line);
  return [...keys];
}

/**
 * Takes `session`'s ledger for a forget, and returns its keys, each once. The ledger is moved
 * aside first, so a hook that spools meanwhile starts a new one and no key is lost. Keys taken by
 * a forget that never finished are taken again. Only the holder of the sender lock calls this.
 */
export function takeKeys(
  dataDir: string,
  session: SessionId,
  under: string | undefined,
): TurnKey[] {
  const dir = ledgerDir(dataDir);
  const name = fileOf(session, under);
  const taking = join(dir, `${name}${TAKING_SUFFIX}`);
  const part = join(dir, `.${randomBytes(8).toString("hex")}.part`);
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
  writeAtomic(taking, [...keys].map((key) => `${key}\n`).join(""));
  rmSync(part, { force: true });
  return [...keys];
}

/** Takes `forgotten` out of the keys taken for `session`'s forget; the file goes once empty. */
export function forgotten(
  dataDir: string,
  session: SessionId,
  keys: Iterable<TurnKey>,
  under: string | undefined,
): void {
  const taking = join(ledgerDir(dataDir), `${fileOf(session, under)}${TAKING_SUFFIX}`);
  const gone = new Set(keys);
  const left = keysIn(taking).filter((key) => !gone.has(key));
  if (left.length === 0) rmSync(taking, { force: true });
  else writeAtomic(taking, left.map((key) => `${key}\n`).join(""));
}

/** How many keys `session` has to forget under the sign-in kept now, taken or not. */
export function countKeys(dataDir: string, session: SessionId): number {
  const dir = join(dataDir, LEDGER_DIR);
  const name = fileOf(session, signInMark(dataDir));
  return new Set([...keysIn(join(dir, name)), ...keysIn(join(dir, `${name}${TAKING_SUFFIX}`))])
    .size;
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
      if (now - lstatSync(path).mtimeMs > LEDGER_MAX_AGE_MS) rmSync(path, { force: true });
    } catch {
      // Gone already.
    }
  }
}

/** Deletes every ledger. Run when the person turns capture off. */
export function deleteLedgers(dataDir: string): void {
  rmSync(join(dataDir, LEDGER_DIR), { recursive: true, force: true });
}
