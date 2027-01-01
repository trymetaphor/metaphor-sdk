// The local spool of captured turns (docs/auto-capture-design.md, section 2).
//
// Each side of a turn is one file, `spool/<key>.json`, written whole to a temporary file and
// renamed into place. So a run killed at any point leaves either the whole turn or none of it,
// and two hooks of one session running at once never overwrite each other's turns. A turn
// written twice lands on the same file under the same key; a later reply under one key (a Stop
// hook that made Claude continue) replaces the earlier one.
//
// Files are 0600 in a 0700 directory under ${CLAUDE_PLUGIN_DATA}. The spool keeps at most
// MAX_SPOOL_TURNS turns, MAX_SPOOL_BYTES bytes and MAX_SPOOL_AGE_MS of age; the oldest go first,
// and each drop is counted. Turning capture off, or a 403 `capture-off`, deletes it at once.
//
// Counts of skipped and dropped turns are lines appended to `counts.log`, one name a line. An
// append of a short line is atomic, so hooks running at once don't lose each other's counts. The
// turns dropped unsent are counted once more in `dropped.log`, until the person has been told.

import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { CAPTURE_COUNTS, isPastedParts, type PastedPart } from "@metaphorlabs/contract/capture";
import { isTurnKey, type Role, type TurnKey } from "./keys.ts";
import { type PromptId, promptIdOf, type SessionId, sessionIdOf } from "./payload.ts";

export const SPOOL_DIR = "spool";
export const COUNTS_FILE = "counts.log";
/** Counts taken for a send that has not been answered yet. */
export const SENDING_SUFFIX = ".sending";

export const MAX_SPOOL_TURNS = 1_000;
export const MAX_SPOOL_BYTES = 10 * 1024 * 1024;
export const MAX_SPOOL_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** A temporary file older than this was left by a run that was killed. */
const STALE_TEMP_MS = 60 * 1000;
/** counts.log stops growing here; counts past it are lost, never the turns. */
const MAX_COUNTS_BYTES = 1024 * 1024;

/** The counts the server reads (@metaphorlabs/contract/capture), and the plugin's own. */
export const SENT_COUNTS = CAPTURE_COUNTS;
export const LOCAL_COUNTS = [
  "skipped_no_turn",
  "skipped_injected",
  "hook_errors",
  "send_conflicts",
] as const;
export type Count = (typeof SENT_COUNTS)[number] | (typeof LOCAL_COUNTS)[number];
const ALL_COUNTS: readonly Count[] = [...SENT_COUNTS, ...LOCAL_COUNTS];

function isCount(value: string): value is Count {
  return ALL_COUNTS.some((name) => name === value);
}

export interface SpooledTurn {
  readonly key: TurnKey;
  readonly role: Role;
  readonly text: string;
  /** Set when the person had been told of the conversation ID and paste positions (told.ts). */
  readonly context?: true;
  /** The parts of `text` the agent marked as pasted. Unset when it can't be known to mark them. */
  readonly pasted?: readonly PastedPart[];
  /** When it was spooled, in milliseconds since the epoch. */
  readonly at: number;
  /** The sign-in it was typed under (signed-in-since.ts). Absent where setup never ran. */
  readonly under?: string;
  /**
   * The session and folder it came from, so the sender can check the person's pause and lists
   * again. Kept on this machine and never sent: the session goes only as the conversation ID
   * made from it (keys.ts). Absent from a turn an older release spooled.
   */
  readonly session?: SessionId;
  readonly cwd?: string;
  /** The turn it is a side of, so a reply is held with its prompt. */
  readonly turn?: PromptId;
}

const FILE_MODE = 0o600;
const DIR_MODE = 0o700;

/**
 * The spool directory, made 0700 if it is missing. Refuses a directory that is a symlink,
 * which could point the spool somewhere the person didn't choose.
 */
function spoolDir(dataDir: string): string {
  mkdirSync(dataDir, { recursive: true, mode: DIR_MODE });
  const dir = join(dataDir, SPOOL_DIR);
  mkdirSync(dir, { recursive: true, mode: DIR_MODE });
  const stat = lstatSync(dir);
  if (!stat.isDirectory()) throw new Error("The spool is not a directory");
  if ((stat.mode & 0o777) !== DIR_MODE) chmodSync(dir, DIR_MODE);
  return dir;
}

/** Writes `text` to `path` whole: a new 0600 file, renamed over `path`. */
export function writeAtomic(path: string, text: string): void {
  const temp = join(dirname(path), `.${randomBytes(8).toString("hex")}.tmp`);
  const fd = openSync(temp, "wx", FILE_MODE);
  try {
    writeSync(fd, text);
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

/** Adds one to the count `name`. */
export function count(dataDir: string, name: Count): void {
  addLine(dataDir, COUNTS_FILE, name);
}

/** Appends `line` to `file` in the data folder, until it holds MAX_COUNTS_BYTES. */
export function addLine(dataDir: string, file: string, line: string): void {
  mkdirSync(dataDir, { recursive: true, mode: DIR_MODE });
  const path = join(dataDir, file);
  // O_NOFOLLOW refuses a file that is a symlink, which could append somewhere else.
  const fd = openSync(
    path,
    constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW,
    FILE_MODE,
  );
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error(`${file} is not a file`);
    if (stat.size >= MAX_COUNTS_BYTES) return;
    writeSync(fd, `${line}\n`);
  } finally {
    closeSync(fd);
  }
}

/** Turns dropped unsent that the person hasn't been told of, one reason a line. */
export const DROPPED_FILE = "dropped.log";
/** `unsent` for a turn past the spool's limits, `refused` for one the server wouldn't take. */
export type DropReason = "unsent" | "refused";

/** Counts a turn dropped unsent: for the server, and for the person (notice.ts). */
export function countDropped(dataDir: string, reason: DropReason): void {
  count(dataDir, "spool_dropped");
  try {
    addLine(dataDir, DROPPED_FILE, reason);
  } catch {
    // Something else is at its place. The count above holds, and the turn being kept matters more.
  }
}

export interface Dropped {
  readonly unsent: number;
  readonly refused: number;
}

/** The turns dropped unsent since the person was last told. */
export function readDropped(dataDir: string): Dropped {
  let lines: string[];
  try {
    const path = join(dataDir, DROPPED_FILE);
    lines = lstatSync(path).isFile() ? readFileSync(path, "utf8").split("\n") : [];
  } catch {
    return { unsent: 0, refused: 0 };
  }
  const of = (reason: DropReason) => lines.filter((line) => line === reason).length;
  return { unsent: of("unsent"), refused: of("refused") };
}

/** Forgets the drops the person was told of. With more since, all are kept, to be told again. */
export function clearDropped(dataDir: string, told: Dropped): void {
  const now = readDropped(dataDir);
  if (now.unsent !== told.unsent || now.refused !== told.refused) return;
  rmSync(join(dataDir, DROPPED_FILE), { force: true });
}

/** Forgets every drop, told of or not: the person turned capture off, or someone signs in. */
export function forgetDropped(dataDir: string): void {
  rmSync(join(dataDir, DROPPED_FILE), { force: true });
}

/** The counts in one counts file, by name. Lines it doesn't know are ignored. */
export function tally(text: string): Partial<Record<Count, number>> {
  const counts: Partial<Record<Count, number>> = {};
  for (const line of text.split("\n")) {
    if (isCount(line)) counts[line] = (counts[line] ?? 0) + 1;
  }
  return counts;
}

function turnOf(text: string): SpooledTurn | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof raw !== "object" || raw === null) return undefined;
  const key: unknown = Reflect.get(raw, "key");
  const role: unknown = Reflect.get(raw, "role");
  const body: unknown = Reflect.get(raw, "text");
  const at: unknown = Reflect.get(raw, "at");
  if (!isTurnKey(key)) return undefined;
  if (role !== "user" && role !== "assistant") return undefined;
  if (typeof body !== "string" || typeof at !== "number" || !Number.isFinite(at)) return undefined;
  const session = sessionIdOf(Reflect.get(raw, "session"));
  const cwd: unknown = Reflect.get(raw, "cwd");
  const from = session !== undefined && typeof cwd === "string" ? { session, cwd } : {};
  const turn = promptIdOf(Reflect.get(raw, "turn"));
  const under: unknown = Reflect.get(raw, "under");
  const parts: unknown = Reflect.get(raw, "pasted");
  const pasted =
    role === "user" && parts !== undefined && isPastedParts(parts, Array.from(body).length)
      ? { pasted: parts }
      : {};
  return {
    key,
    role,
    text: body,
    ...(Reflect.get(raw, "context") === true ? { context: true } : {}),
    ...pasted,
    at,
    ...(typeof under === "string" ? { under } : {}),
    ...from,
    ...(turn === undefined ? {} : { turn }),
  };
}

interface Entry {
  readonly name: string;
  readonly path: string;
  readonly size: number;
  readonly modified: number;
}

function entries(dir: string): { turns: Entry[]; temps: Entry[] } {
  const turns: Entry[] = [];
  const temps: Entry[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    let stat: ReturnType<typeof lstatSync>;
    try {
      stat = lstatSync(path);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    const entry = { name, path, size: stat.size, modified: stat.mtimeMs };
    if (name.endsWith(".tmp")) temps.push(entry);
    else if (name.endsWith(".json")) turns.push(entry);
  }
  return { turns, temps };
}

/** Removes what is past the spool's limits, oldest first, counting each turn dropped. */
export function enforceCaps(dataDir: string, now: number): void {
  const dir = spoolDir(dataDir);
  const { turns, temps } = entries(dir);
  for (const temp of temps) {
    if (now - temp.modified > STALE_TEMP_MS) rmSync(temp.path, { force: true });
  }
  turns.sort((a, b) => a.modified - b.modified || a.name.localeCompare(b.name));
  let bytes = turns.reduce((sum, entry) => sum + entry.size, 0);
  let left = turns.length;
  for (const entry of turns) {
    const expired = now - entry.modified > MAX_SPOOL_AGE_MS;
    if (!expired && left <= MAX_SPOOL_TURNS && bytes <= MAX_SPOOL_BYTES) break;
    rmSync(entry.path, { force: true });
    bytes -= entry.size;
    left -= 1;
    countDropped(dataDir, "unsent");
  }
}

/** Spools one side of a turn and keeps the spool within its limits. */
export function spool(dataDir: string, turn: SpooledTurn): void {
  const dir = spoolDir(dataDir);
  writeAtomic(join(dir, `${turn.key}.json`), JSON.stringify(turn));
  enforceCaps(dataDir, turn.at);
}

/**
 * Spools a prompt for an agent that may give two prompts one turn ID, and returns the key it got.
 * The first takes `keyAt(0)`, and one with other words the next key no other has. `claim` says who
 * has a key (ledger.ts, claimKey). The same words under one turn ID are that prompt again: they are
 * spooled once more only while `used`, the keys known to be spooled, lacks theirs. Where the ledger
 * can't say, the prompts still waiting say which keys are taken.
 */
export function spoolPrompt(
  dataDir: string,
  prompt: SpooledTurn,
  keyAt: (nth: number) => TurnKey,
  claim: (key: TurnKey, words: string) => "mine" | "again" | "taken" | "unknown",
  used: ReadonlySet<TurnKey>,
): TurnKey {
  const words = createHash("sha256")
    .update(JSON.stringify([prompt.session, prompt.turn, prompt.text]), "utf8")
    .digest("hex");
  for (let nth = 0; ; nth += 1) {
    const key = keyAt(nth);
    const claimed = claim(key, words);
    if (claimed === "taken") continue;
    if (claimed === "unknown") {
      const waits = spooled(dataDir).find((turn) => turn.key === key);
      if (waits !== undefined && waits.text !== prompt.text) continue;
    }
    if (claimed !== "again" || !used.has(key)) spool(dataDir, { ...prompt, key });
    return key;
  }
}

/**
 * Deletes each turn typed under another sign-in than the one kept now, which `markNow` reads after
 * the turns are listed: a caller that stalled while someone signed in deletes none of theirs.
 *
 * It isn't counted with the turns deleted unsent. The person here now may be someone else, who
 * mustn't learn that another person's turns waited here.
 */
export function dropOthers(
  dataDir: string,
  markNow: () => string | "unreadable" | undefined,
): void {
  const dir = spoolDir(dataDir);
  const turns = spooled(dataDir);
  const mark = markNow();
  if (mark === "unreadable") return;
  for (const turn of turns) {
    if (turn.under !== mark) rmSync(join(dir, `${turn.key}.json`), { force: true });
  }
}

/** Every turn in the spool, oldest first and a prompt before its reply. Bad files are removed. */
export function spooled(dataDir: string): SpooledTurn[] {
  const dir = spoolDir(dataDir);
  const turns: SpooledTurn[] = [];
  for (const entry of entries(dir).turns) {
    let text: string;
    try {
      text = readFileSync(entry.path, "utf8");
    } catch {
      continue;
    }
    const turn = turnOf(text);
    if (turn === undefined || `${turn.key}.json` !== entry.name) {
      rmSync(entry.path, { force: true });
      continue;
    }
    turns.push(turn);
  }
  const order = (role: Role) => (role === "user" ? 0 : 1);
  return turns.sort((a, b) => a.at - b.at || order(a.role) - order(b.role));
}

/**
 * Removes each of `turns` from the spool only if its file still holds that very turn. A turn
 * spooled again under the same key while the batch was out (a reply that grew) is newer than
 * what the server answered for, so it stays and goes with the next send. The file is moved
 * aside before it is compared, so a turn spooled during the compare is never the one removed.
 */
export function unspoolSent(dataDir: string, turns: Iterable<SpooledTurn>): void {
  const dir = spoolDir(dataDir);
  for (const turn of turns) {
    if (!isTurnKey(turn.key)) continue;
    const path = join(dir, `${turn.key}.json`);
    const aside = join(dir, `.${randomBytes(8).toString("hex")}.sent.tmp`);
    try {
      renameSync(path, aside);
    } catch {
      continue;
    }
    let held: SpooledTurn | undefined;
    try {
      held = turnOf(readFileSync(aside, "utf8"));
    } catch {
      held = undefined;
    }
    const same =
      held !== undefined &&
      held.key === turn.key &&
      held.role === turn.role &&
      held.text === turn.text &&
      held.at === turn.at;
    if (!same) {
      try {
        // Never over a turn spooled since: that one is newer still.
        linkSync(aside, path);
      } catch {
        // A newer one is in place.
      }
    }
    rmSync(aside, { force: true });
  }
}

/**
 * Removes the turns spooled under `keys`, whatever they hold, and returns the keys of those there were.
 * A forget-session runs this, under the sender lock, so no send has them out.
 */
export function dropKeys(dataDir: string, keys: Iterable<TurnKey>): ReadonlySet<TurnKey> {
  const dir = spoolDir(dataDir);
  const dropped = new Set<TurnKey>();
  for (const key of keys) {
    if (!isTurnKey(key)) continue;
    try {
      unlinkSync(join(dir, `${key}.json`));
      dropped.add(key);
    } catch {
      // Sent already, or never spooled.
    }
  }
  return dropped;
}

/** The counts taken for a send that no 200 has answered yet, with the turn they ride with. */
export const FROZEN_COUNTS_FILE = `counts.anchored${SENDING_SUFFIX}`;

/** Counts taken for a send, and the key of the turn they ride with (CAPTURE_ANCHOR). */
export type TakenCounts = Partial<Record<Count, number>> & { anchor?: TurnKey };

interface Frozen {
  readonly anchor?: TurnKey;
  readonly counts: Partial<Record<Count, number>>;
  /** The keys sent since the last answer: the server may have kept any of them already. */
  readonly sent: readonly TurnKey[];
}

function readFrozen(path: string): Frozen | undefined {
  let text: string;
  try {
    // O_NOFOLLOW: a frozen file that is a symlink is read as none.
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      if (!fstatSync(fd).isFile()) return undefined;
      text = readFileSync(fd, "utf8");
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null) return undefined;
  const anchor = Reflect.get(value, "anchor");
  const found = Reflect.get(value, "counts");
  const sent = Reflect.get(value, "sent");
  const counts: Partial<Record<Count, number>> = {};
  if (typeof found === "object" && found !== null) {
    for (const name of ALL_COUNTS) {
      const number = Reflect.get(found, name);
      if (Number.isSafeInteger(number) && number > 0) counts[name] = number;
    }
  }
  return {
    ...(isTurnKey(anchor) ? { anchor } : {}),
    counts,
    sent: Array.isArray(sent) ? sent.filter(isTurnKey) : [],
  };
}

function writeFrozen(path: string, frozen: Frozen): void {
  // A directory in its place, never made by the plugin, would fail every write and stop sending.
  if (lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) {
    rmSync(path, { recursive: true, force: true });
  }
  writeAtomic(path, JSON.stringify(frozen));
}

/** Moves counts.log and any counts a plugin before anchors left into one sum, and returns it. */
function takeLogged(dataDir: string): Partial<Record<Count, number>> {
  try {
    renameSync(
      join(dataDir, COUNTS_FILE),
      join(dataDir, `counts.${randomBytes(8).toString("hex")}${SENDING_SUFFIX}`),
    );
  } catch {
    // No counts since the last send.
  }
  const counts: Partial<Record<Count, number>> = {};
  for (const name of readdirSync(dataDir)) {
    if (!name.endsWith(SENDING_SUFFIX) || name === FROZEN_COUNTS_FILE) continue;
    const found = tally(readFileSync(join(dataDir, name), "utf8"));
    for (const count of ALL_COUNTS) {
      const value = found[count];
      if (value !== undefined) counts[count] = (counts[count] ?? 0) + value;
    }
  }
  return counts;
}

function removeLogged(dataDir: string): void {
  for (const name of readdirSync(dataDir)) {
    if (name.endsWith(SENDING_SUFFIX) && name !== FROZEN_COUNTS_FILE) {
      rmSync(join(dataDir, name), { force: true });
    }
  }
}

/**
 * The counts for the next send of the batch `keys`, and the batch turn they ride with.
 *
 * Counts sent with no answer are frozen: they go again as they were, with the same anchor, until
 * a 200 for them comes, and new counts wait in counts.log meanwhile. The server writes counts only
 * when it newly keeps their anchor, so counts whose 200 was lost are written once.
 *
 * Frozen counts never move to another turn, since the server may have written them already
 * under their anchor. While the anchor is still spooled but not in this batch, the batch goes
 * without counts. Once it has left the spool unanswered, as a forget-session or the spool's cap
 * takes it, its counts are dropped: they may have been written, and must not be twice.
 *
 * New counts are anchored on the batch's last turn not sent since the last answer: the last,
 * since a capture stopped partway keeps the turns before the refusal, and one not sent, since
 * the server may have kept a sent one already. With none in the batch, the counts wait.
 *
 * `spooledKeys` is every turn still spooled; it defaults to `keys`. With no `keys`, it returns
 * what would be sent, unanchored, as a reading for tests.
 */
export function takeCounts(dataDir: string): Partial<Record<Count, number>>;
export function takeCounts(
  dataDir: string,
  keys: readonly TurnKey[],
  spooledKeys?: readonly TurnKey[],
): TakenCounts;
export function takeCounts(
  dataDir: string,
  keys: readonly TurnKey[] = [],
  spooledKeys: readonly TurnKey[] = keys,
): TakenCounts {
  mkdirSync(dataDir, { recursive: true, mode: DIR_MODE });
  const path = join(dataDir, FROZEN_COUNTS_FILE);
  const before = readFrozen(path) ?? { counts: {}, sent: [] };
  const sent = [...new Set([...before.sent, ...keys])].slice(-MAX_SPOOL_TURNS);
  if (keys.length === 0) {
    return Object.keys(before.counts).length > 0 ? before.counts : takeLogged(dataDir);
  }
  if (before.anchor !== undefined) {
    if (keys.includes(before.anchor)) {
      writeFrozen(path, { ...before, sent });
      return { ...before.counts, anchor: before.anchor };
    }
    if (spooledKeys.includes(before.anchor)) {
      writeFrozen(path, { ...before, sent });
      return {};
    }
  }
  // Frozen counts with no anchor never went out, so they may take one now.
  let counts = before.anchor === undefined ? before.counts : {};
  const fresh = Object.keys(counts).length === 0;
  // Only with nothing frozen are new counts taken, so frozen counts never grow.
  if (fresh) counts = takeLogged(dataDir);
  const anchor = keys.findLast((key) => !before.sent.includes(key));
  const empty = Object.keys(counts).length === 0;
  // Written before the logged files are removed: a crash between leaves both, and the next
  // answer clears every one, so a count may be lost but is never sent twice.
  writeFrozen(path, { ...(anchor && !empty ? { anchor } : {}), counts, sent });
  if (fresh) removeLogged(dataDir);
  return anchor === undefined || empty ? {} : { ...counts, anchor };
}

/**
 * Applies a 200: the counts sent with it are the server's now. Counts that went without, whether
 * waiting for a turn or for their anchor's, stay frozen with their anchor.
 */
export function answeredCounts(dataDir: string, countsSent: boolean): void {
  const path = join(dataDir, FROZEN_COUNTS_FILE);
  const frozen = readFrozen(path);
  if (countsSent || frozen === undefined || Object.keys(frozen.counts).length === 0) {
    clearSentCounts(dataDir);
    return;
  }
  writeFrozen(path, { ...frozen, sent: [] });
  removeLogged(dataDir);
}

/** Every count not yet answered, frozen or new, without taking any. */
export function pendingCounts(dataDir: string): Partial<Record<Count, number>> {
  const counts = { ...readFrozen(join(dataDir, FROZEN_COUNTS_FILE))?.counts };
  let names: string[];
  try {
    names = readdirSync(dataDir);
  } catch {
    return counts;
  }
  for (const name of names) {
    if (name !== COUNTS_FILE && !(name.endsWith(SENDING_SUFFIX) && name !== FROZEN_COUNTS_FILE)) {
      continue;
    }
    const found = tally(readFileSync(join(dataDir, name), "utf8"));
    for (const count of ALL_COUNTS) {
      const value = found[count];
      if (value !== undefined) counts[count] = (counts[count] ?? 0) + value;
    }
  }
  return counts;
}

/** Forgets the counts taken for sends, once the server has them. */
export function clearSentCounts(dataDir: string): void {
  for (const name of readdirSync(dataDir)) {
    if (name.endsWith(SENDING_SUFFIX)) unlinkSync(join(dataDir, name));
  }
}

/**
 * Makes `dir` and the folders in it writable by this user, never through a link, so they can be
 * deleted. False when `dir` is not a real folder or one of them can't be changed.
 */
function openUp(dir: string): boolean {
  try {
    if (!lstatSync(dir).isDirectory()) return false;
    chmodSync(dir, DIR_MODE);
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && !openUp(join(dir, entry.name))) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** Whether any turn waits here. Only reads: spooled() would make the folder. */
export const waitingHere = (dataDir: string): boolean =>
  lstatSync(join(dataDir, SPOOL_DIR), { throwIfNoEntry: false })?.isDirectory() === true &&
  spooled(dataDir).length > 0;

/**
 * Deletes the spool and every count. Run when capture is turned off or the server says off. A
 * spool this user made read-only is opened back up and deleted; one that still can't be deleted
 * throws, and capture deletes it before it is turned on again (command.ts's allow).
 */
export function deleteSpool(dataDir: string): void {
  const dir = join(dataDir, SPOOL_DIR);
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch (error) {
    if (!openUp(dir)) throw error;
    rmSync(dir, { recursive: true, force: true });
  }
  rmSync(join(dataDir, COUNTS_FILE), { force: true });
  let names: string[];
  try {
    names = readdirSync(dataDir);
  } catch {
    return;
  }
  for (const name of names) {
    if (name.endsWith(SENDING_SUFFIX)) rmSync(join(dataDir, name), { force: true });
  }
}
