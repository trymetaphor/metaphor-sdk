// An import: the folder's files written to a space as memories, each proven by reading it back,
// and the memories of files changed or deleted since the last run forgotten.
//
// The record of what was sent stays in the folder (state.ts), so a run sends only what changed.
// It is saved as the run goes, so a run that stops part way loses nothing it did.

import { createHash, randomBytes } from "node:crypto";
import type { Client } from "@metaphorlabs/sdk";
import { MetaphorApiError, MetaphorConnectionError } from "@metaphorlabs/sdk";
import { historyOf, listFiles, openInside } from "./files.ts";
import { attemptOf, baseIdOf, fileOf, idsOf, memoriesOf, pathRefusal } from "./memories.ts";
import {
  emptyTarget,
  type FileRecord,
  lockState,
  readState,
  type TargetRecord,
  writeState,
} from "./state.ts";

/** The calls an import makes. */
export interface BrainClient {
  remember: Client["remember"];
  forget: Client["forget"];
  memories: Pick<Client["memories"], "list" | "waitUntilWritten">;
}

/** The most memories one page of a list holds. */
const PAGE = 100;

/** The largest file an import reads. */
const FILE_MAX = 1024 * 1024;
/** How many times one write waits on a full inbox before the run stops. */
const FULL_TRIES = 20;
/**
 * The longest one `Retry-After` the run sleeps on, as the SDK's own limit. A longer wait, or
 * `allowance-reached`, which lasts until the plan's month starts again, stops that file instead.
 */
const RETRY_AFTER_MAX_SECONDS = 60;
/** How often one file may take new IDs in a run, after a conflict or a forgotten ID. */
const REKEYS_MAX = 8;
/** The most tries a file's content is named on, which keeps its source IDs short. */
const ATTEMPTS_MAX = 99_999;

export interface ImportOptions {
  /** The folder to import. */
  root: string;
  client: BrainClient;
  /**
   * Names the place the memories go, such as the API's address, the space and the user. Each
   * target keeps its own record, so one folder can be imported to several places.
   */
  target: string;
  /** The source name the memories are written under. Defaults to `brain`. */
  source?: string;
  /** Files to take besides markdown, by path inside the folder. */
  named?: readonly string[];
  /** Says what a run would do, and sends none of the files. */
  dryRun?: boolean;
  /** The most writes left waiting to be proven at once. The API keeps at most 1,000 waiting. */
  waitingMax?: number;
  /** How long to wait for one memory to be written, in milliseconds. Defaults to 10 minutes. */
  proveTimeoutMs?: number;
  signal?: AbortSignal;
  /** Called as each file is proven written, with how many are done of how many to write. */
  onProgress?: (done: number, total: number) => void;
  /** How the run waits, where the API says to. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface ImportReport {
  /** Files the folder lists. */
  files: number;
  /** Files written and read back, or on a dry run, to write. */
  written: number;
  /** Files whose words the space already has. */
  unchanged: number;
  /** Files sent but not yet read back written; the next run checks them again. */
  waiting: number;
  /** Files left out, and why. */
  refused: Array<{ path: string; reason: string }>;
  /**
   * Files the API asked to wait longer than a run waits, as at the plan's monthly limit, and
   * until when, or null where it gave no time. The next run sends them again and finishes them.
   * A file in several parts may be held at a later part: its earlier parts are then written, and
   * a replaced file's earlier parts have already forgotten their older versions.
   */
  held: Array<{ path: string; until: string | null }>;
  /** Files written as the next version of their memories, which the API forgot. */
  replaced: number;
  /** Memories forgotten, or on a dry run, to forget or replace. */
  forgotten: number;
  /** Memories still to forget, on a later run. */
  forgetsLeft: number;
  /**
   * Files to write or written beside memories that this folder's record doesn't name, such as
   * another folder's for the same path. Those stay.
   */
  beside: number;
  /** On a dry run that couldn't read what the space holds, the files it couldn't check. */
  unchecked: number;
  /** Why the run stopped short, or null. */
  stopped: string | null;
}

interface Planned {
  path: string;
  key: string;
  date: number;
  memories: string[];
  hash: string;
}

const sha256 = (text: string | Buffer) => createHash("sha256").update(text).digest("hex");

const defaultSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });

/** When a wait of `seconds` from now ends, or null for none or one past what a date holds. */
function untilOf(seconds: number | null): string | null {
  if (seconds === null) return null;
  const at = Date.now() + seconds * 1000;
  return Number.isFinite(at) && Math.abs(at) <= MAX_DATE_MS ? new Date(at).toISOString() : null;
}

/** The latest time a Date holds. */
const MAX_DATE_MS = 8.64e15;

const codeOf = (error: unknown) => (error instanceof MetaphorApiError ? error.code : null);

/** A refusal that is about this one file, so the run goes on without it. */
const FILE_REFUSALS = new Set(["invalid-request", "content-too-large", "payload-too-large"]);

const isForgetLimit = (error: unknown) =>
  error instanceof MetaphorApiError &&
  error.status === 429 &&
  (error.limit === "forgets-per-hour" || error.code === "open-forgets");

/** What a file reads as, or why it is left out. */
async function readText(root: string, path: string): Promise<string | { refused: string }> {
  const refusal = pathRefusal(path);
  if (refusal) return { refused: refusal };
  const handle = await openInside(root, path);
  if (!handle) return { refused: "a link" };
  let bytes: Buffer;
  try {
    if ((await handle.stat()).size > FILE_MAX) return { refused: "over 1 MiB" };
    bytes = await handle.readFile();
  } finally {
    await handle.close();
  }
  if (bytes.length > FILE_MAX) return { refused: "over 1 MiB" };
  try {
    // ignoreBOM keeps a leading byte order mark as text, so an export writes the file back
    // byte for byte. By default the decoder drops it.
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return { refused: "not UTF-8 text" };
  }
}

/** Writes a folder to a space, and forgets what it no longer holds. */
export async function importBrain(options: ImportOptions): Promise<ImportReport> {
  const {
    root,
    client,
    target,
    source = "brain",
    dryRun = false,
    waitingMax = 900,
    proveTimeoutMs = 600_000,
    signal,
    onProgress,
    sleep = defaultSleep,
  } = options;
  const call = signal === undefined ? {} : { signal };
  if (!Number.isSafeInteger(waitingMax) || waitingMax < 1) {
    throw new RangeError("waitingMax must be a whole number of at least 1.");
  }

  // Listing first: it checks the folder is one before anything is written into it.
  const listing = await listFiles(
    root,
    options.named === undefined ? {} : { named: options.named },
  );
  const history = await historyOf(root);
  const unlock = dryRun ? async () => {} : await lockState(root);
  try {
    const state = await readState(root);
    const record: TargetRecord = state.targets[target] ?? emptyTarget();
    const report: ImportReport = {
      files: listing.files.length,
      written: 0,
      unchanged: 0,
      waiting: 0,
      refused: [...listing.refused],
      held: [],
      replaced: 0,
      forgotten: 0,
      forgetsLeft: 0,
      beside: 0,
      unchecked: 0,
      stopped: null,
    };

    if (listing.files.length === 0 && Object.keys(record.files).length > 0) {
      throw new Error(
        "The folder lists no files to import, so nothing was forgotten. Check the folder and its ignore files.",
      );
    }

    // Each file's memories, in the order they are written: oldest first by their last change in
    // git, then files git has no history of, each in path order.
    const planned: Planned[] = [];
    for (const path of listing.files) {
      const text = await readText(root, path);
      if (typeof text !== "string") {
        report.refused.push({ path, reason: text.refused });
        continue;
      }
      const seen = history.get(path);
      const memories = memoriesOf({ path, text, authors: seen?.authors ?? [] });
      planned.push({
        path,
        key: baseIdOf(path),
        date: seen?.date ?? Number.POSITIVE_INFINITY,
        memories,
        hash: sha256(memories.join("\0")),
      });
    }
    planned.sort((a, b) => a.date - b.date || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

    // A file the folder no longer lists is forgotten. One it lists but left out, such as one
    // grown over 1 MiB, keeps its memories until it is deleted.
    const listed = new Set([
      ...listing.files.map((path) => baseIdOf(path)),
      ...listing.refused.map(({ path }) => baseIdOf(path)),
    ]);
    const forget = [...record.forget];
    for (const [key, file] of Object.entries(record.files)) {
      if (listed.has(key)) continue;
      forget.push(...file.replaces, ...file.ids);
      if (!dryRun) delete record.files[key];
    }

    // A file emptied of text holds no memory now: its old ones go as a deleted file's do.
    for (const file of planned) {
      const before = record.files[file.key];
      if (file.memories.length > 0 || !before) continue;
      forget.push(...before.replaces, ...before.ids);
      if (!dryRun) delete record.files[file.key];
    }

    const changed = planned.filter((file) => {
      const before = record.files[file.key];
      const same = before !== undefined && before.content === file.hash && before.written;
      if (same || file.memories.length === 0) report.unchanged++;
      return !same && file.memories.length > 0;
    });

    // The space may already have memories for a file the record doesn't name: another folder's,
    // or this one's from a record that is gone. The two can't be told apart, so an import never
    // takes them for its own. It sends nothing where the words are the same, as after an export,
    // and looks again on each run. Else it writes beside them.
    const unknown = changed.filter((file) => !record.files[file.key]);
    let there: Held = new Map();
    if (unknown.length > 0) {
      try {
        there = await heldNow(client, source, new Set(forget), call);
      } catch (error) {
        signal?.throwIfAborted();
        if (!dryRun) throw new UnreadError(error);
        report.unchecked = unknown.length;
      }
    }
    const toWrite = changed.filter((file) => {
      const held = there.get(file.key);
      if (record.files[file.key] || held === undefined) return true;
      if (file.memories.every((words) => held.has(wordsOf(words)))) {
        report.unchanged++;
        return false;
      }
      report.beside++;
      return true;
    });

    if (dryRun) {
      report.written = toWrite.length;
      for (const file of toWrite) {
        const before = record.files[file.key];
        // Replaced or forgotten, each old memory goes: a dry run cannot know which the API does.
        if (before && before.content !== file.hash) forget.push(...before.replaces, ...before.ids);
      }
      report.forgotten = new Set(forget).size;
      report.refused.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
      return report;
    }

    record.forget = unique(forget);
    record.tag ??= randomBytes(16).toString("hex");
    const { tag } = record;
    // What a file's new IDs are made from: no other folder makes the same.
    const seedOf = (file: Planned) => sha256(`${tag}\0${file.hash}`);
    state.targets[target] = record;
    const save = () => writeState(root, state);
    await save();

    // Files sent and not yet proven, oldest first, and how many memories they hold.
    const pending: Planned[] = [];
    let waiting = 0;

    // How often each file took new IDs this run: a few at most, so a run always ends.
    const rekeys = new Map<string, number>();
    const mayRekey = (file: Planned) => (rekeys.get(file.key) ?? 0) < REKEYS_MAX;
    // Files sent under the IDs they had, as their next version, until the API refuses that.
    const replacingNow = new Set<string>();
    const rekeyed = (file: Planned) => rekeys.set(file.key, (rekeys.get(file.key) ?? 0) + 1);

    const prove = async (file: Planned): Promise<"done" | "rekey"> => {
      const entry = record.files[file.key];
      if (!entry) return "done";
      try {
        for (const id of entry.memories) {
          await client.memories.waitUntilWritten(id, {
            timeoutMs: proveTimeoutMs,
            ...(signal === undefined ? {} : { signal }),
          });
        }
      } catch (error) {
        const code = codeOf(error);
        if (code === "not-found" && mayRekey(file)) {
          // The memory under this ID was forgotten, by a run whose record is gone or before the
          // file came back, and the same content sent again leaves it forgotten. Take new IDs.
          return "rekey";
        }
        if (code === "not-saved" || code === "not-found") {
          report.refused.push({ path: file.path, reason: code });
          return "done";
        }
        if (code === "not-ready" || error instanceof MetaphorConnectionError) {
          // Not written within the wait: the next run reads it again.
          report.waiting++;
          return "done";
        }
        throw error;
      }
      entry.written = true;
      // The new version is in the space: only now is the old one forgotten. Words put back after
      // a run that stopped can be under an ID they had before, which then stays.
      const old = entry.replaces.filter((id) => !entry.ids.includes(id));
      record.forget = unique([...record.forget, ...old]);
      entry.replaces = [];
      report.written++;
      if (replacingNow.delete(file.key)) report.replaced++;
      onProgress?.(report.written, toWrite.length);
      return "done";
    };

    const proveOldest = async () => {
      const file = pending.shift();
      if (!file) return;
      waiting -= file.memories.length;
      if ((await prove(file)) === "rekey") {
        const entry = record.files[file.key];
        if (entry) {
          rekeyed(file);
          replacingNow.delete(file.key);
          await sendAndQueue(
            file,
            freshIds(file, entry.ids),
            unique([...entry.replaces, ...entry.ids]),
          );
        }
      }
      await save();
    };

    /**
     * New IDs for a file's content: the first try after any of these IDs made for the same
     * content, that no forget waiting in the record would take.
     */
    const freshIds = (file: Planned, before: readonly string[]): string[] => {
      const queued = new Set([...record.forget, ...before]);
      const seed = seedOf(file);
      let attempt = Math.max(0, ...before.map((id) => attemptOf(id, seed) + 1));
      let ids = idsOf(file.path, seed, file.memories.length, attempt);
      while (ids.some((id) => queued.has(id)) && attempt < ATTEMPTS_MAX) {
        attempt++;
        ids = idsOf(file.path, seed, file.memories.length, attempt);
      }
      return ids;
    };

    const sendAndQueue = async (file: Planned, ids: string[], replaces: string[]) => {
      if ((await send(file, ids, replaces)) !== "sent") return;
      pending.push(file);
      waiting += file.memories.length;
    };

    for (const file of toWrite) {
      signal?.throwIfAborted();
      while (pending.length > 0 && waiting + file.memories.length > waitingMax) {
        await proveOldest();
      }

      const before = record.files[file.key];
      let ids: string[];
      let replaces: string[];
      if (!before) {
        // A file deleted and added again may still have its old memories waiting to be
        // forgotten: freshIds never gives an ID a waiting forget would take.
        ids = freshIds(file, []);
        replaces = [];
      } else if (before.content === file.hash) {
        // Sent before and never proven: send the same memories again.
        ids = before.ids;
        replaces = before.replaces;
      } else {
        const kept = replacing(file, before, new Set(record.forget), seedOf(file));
        ids = kept.ids ?? freshIds(file, before.ids);
        replaces = kept.replaces;
        if (kept.ids) replacingNow.add(file.key);
      }

      await sendAndQueue(file, ids, replaces);
    }
    while (pending.length > 0) await proveOldest();

    async function send(
      file: Planned,
      firstIds: string[],
      replaces: string[],
    ): Promise<"sent" | "refused" | "held"> {
      let ids = firstIds;
      const entry: FileRecord = { content: file.hash, ids, memories: [], written: false, replaces };
      // Kept before the first send, so a run that stops here still knows what to forget.
      record.files[file.key] = entry;
      await save();
      for (let part = 0; part < file.memories.length; part++) {
        const content = file.memories[part];
        for (let tries = 0; ; tries++) {
          signal?.throwIfAborted();
          const id = ids[part];
          if (content === undefined || id === undefined) throw new Error("A part with no ID.");
          try {
            // `replace` makes new content under a used ID that ID's next version. An API that does
            // not serve it yet answers `conflict`, as for any used ID, and the file takes new IDs.
            const written = await client.remember(
              { content, source: { name: source, id }, replace: true },
              call,
            );
            entry.memories[part] = written.id;
            break;
          } catch (error) {
            const code = codeOf(error);
            if (code === "conflict" && mayRekey(file)) {
              // A memory under this ID holds other content, and the API does not replace it: it
              // does not serve replacing yet. Write the file under the next IDs, and forget these
              // only once it is in, so a write that fails never leaves the file with none.
              rekeyed(file);
              replacingNow.delete(file.key);
              const old = ids;
              ids = freshIds(file, old);
              entry.ids = ids;
              entry.replaces = unique([...replaces, ...old]);
              replaces = entry.replaces;
              entry.memories = [];
              part = -1;
              await save();
              break;
            }
            if (code !== null && FILE_REFUSALS.has(code)) {
              report.refused.push({ path: file.path, reason: code });
              await save();
              return "refused";
            }
            if (
              error instanceof MetaphorApiError &&
              (error.status === 429 || error.status === 503) &&
              (code === "allowance-reached" ||
                (error.retryAfter !== null && error.retryAfter > RETRY_AFTER_MAX_SECONDS))
            ) {
              // Past what a run waits: the file stays as sent, unproven, so the next run sends it
              // again, and the rest of this run goes on.
              report.held.push({ path: file.path, until: untilOf(error.retryAfter) });
              await save();
              return "held";
            }
            if (
              error instanceof MetaphorApiError &&
              (error.status === 429 || error.status === 503) &&
              tries < FULL_TRIES
            ) {
              // The space has too much waiting, the business is past its write rate, or the
              // version this replaces is not written yet.
              // Prove what this run sent, then wait as it says.
              if (pending.length > 0) {
                while (pending.length > 0) await proveOldest();
              } else if (error.retryAfter !== null) {
                await sleep(error.retryAfter * 1000, signal);
              } else {
                throw error;
              }
              continue;
            }
            throw error;
          }
        }
      }
      await save();
      return "sent";
    }

    // Forgets last, after every new version is in.
    while (record.forget.length > 0) {
      signal?.throwIfAborted();
      const id = record.forget[0];
      if (id === undefined) break;
      try {
        await client.forget({ source: { name: source, id } }, call);
      } catch (error) {
        if (isForgetLimit(error)) {
          report.stopped =
            codeOf(error) === "open-forgets"
              ? "The space has too many forgets open. The rest are forgotten on a later run."
              : "The space's forgets for this hour are used. The rest are forgotten on a later run.";
          break;
        }
        throw error;
      }
      record.forget.shift();
      report.forgotten++;
      await save();
    }
    report.forgetsLeft = record.forget.length;
    report.refused.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    report.held.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    await save();
    return report;
  } finally {
    await unlock();
  }
}

/**
 * The IDs a changed file is sent under, and those to forget once it is in. Each part keeps the
 * ID it was sent under, and a new part takes a new one: sent with `replace`, the API writes the
 * new text as that ID's next version and forgets the old one itself. Parts the file no longer has
 * are forgotten here, as a deleted file's are. A forget waiting on one of those IDs would take the
 * new version with the old, so then `ids` is undefined and the file takes new IDs: its old ones
 * are forgotten once it is in, as when the API does not replace.
 */
function replacing(
  file: Planned,
  before: FileRecord,
  queued: ReadonlySet<string>,
  seed: string,
): { ids: string[] | undefined; replaces: string[] } {
  const ids = idsOf(file.path, seed, file.memories.length).map((id, n) => before.ids[n] ?? id);
  const waiting = new Set([...queued, ...before.replaces]);
  if (ids.some((id) => waiting.has(id)) || new Set(ids).size !== ids.length) {
    return { ids: undefined, replaces: unique([...before.replaces, ...before.ids]) };
  }
  return { ids, replaces: unique([...before.replaces, ...before.ids.slice(ids.length)]) };
}

/** An import that couldn't read what the space holds, and so changed nothing. */
export class UnreadError extends Error {
  constructor(cause: unknown) {
    const why = cause instanceof Error ? cause.message : String(cause);
    const needs =
      cause instanceof MetaphorApiError && cause.status === 403
        ? "The key needs memories:read. "
        : "";
    super(
      `Couldn't read which memories the space already has, so nothing was sent or forgotten. ${needs}${why}`,
      { cause },
    );
  }
}

/** A file's memory without the line that names its authors, which an export's commit changes. */
const wordsOf = (content: string) => content.replace(/^(File: [^\n]*\n)Written by [^\n]*\n/, "$1");

/** What a space holds under a source: by a file's base ID, what its memories say. */
type Held = ReadonlyMap<string, ReadonlySet<string>>;

/** What the space holds now but for what is `going`, read to its last page or not at all. */
async function heldNow(
  client: BrainClient,
  source: string,
  going: ReadonlySet<string>,
  call: { signal?: AbortSignal },
): Promise<Held> {
  const held = new Map<string, Set<string>>();
  let after: string | null = null;
  do {
    const page: Awaited<ReturnType<BrainClient["memories"]["list"]>> = await client.memories.list(
      { limit: PAGE, ...(after === null ? {} : { after }) },
      call,
    );
    for (const { content, source: from } of page.data) {
      if (from.name !== source || from.id === null || going.has(from.id)) continue;
      const key = fileOf(from.id);
      held.set(key, (held.get(key) ?? new Set<string>()).add(wordsOf(content)));
    }
    after = page.next;
  } while (after !== null);
  return held;
}

function unique(ids: readonly string[]): string[] {
  return [...new Set(ids)];
}
