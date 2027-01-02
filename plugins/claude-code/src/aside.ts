// The sign-ins a setup has been given and not kept yet. The server gives them one by one, and setup
// keeps them together at the end. One that is killed in between, or loses the network before it can
// end them, would leave them live with nobody holding them. So each is put aside as it comes, in an
// entry of its own, and taken away once it is kept or ended. The next setup, or an off, ends what a
// setup that is gone left behind.
//
// The note beside each entry is written before the server is asked for the sign-in, and holds no
// secret: which process put it there, when, and the client it is for. While that process runs, nobody
// else touches the entry. A note still marked as asked, with no entry, is a sign-in the server may have
// given and nobody here received. Nothing can end that one, so an off, or a setup that works, says it.
//
// What an off or a setup can't confirm is deleted only once the person has been told (asideTold), so
// one that is killed first, or that finds the sign-in busy and speaks of that, leaves it for the next.

import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Fetch } from "./http.ts";
import { revoke } from "./oauth.ts";
import { running } from "./running.ts";
import { writeAtomic } from "./spool.ts";
import {
  type Backend,
  type Grant,
  type GrantStore,
  grantOf,
  MAX_GRANT_AGE_MS,
} from "./token-store.ts";

/**
 * A setup is over well before this. Past it the process's number may be another program's by now, so
 * it no longer keeps anyone away.
 */
export const ASIDE_BUSY_MS = 60 * 60 * 1000;

const NAME = /^aside-(tools|recall|capture)-([0-9a-f]{32})\.json$/;

/** Stands for a process that is gone. */
const NOBODY = 0;

interface Note {
  readonly client: string;
  readonly pid: number;
  readonly at: number;
  /** The server was asked for it, and its answer isn't in the entry yet. */
  readonly asked: boolean;
}

function noteIn(path: string): Note | undefined {
  try {
    const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof raw !== "object" || raw === null) return undefined;
    const client: unknown = Reflect.get(raw, "client");
    const pid: unknown = Reflect.get(raw, "pid");
    const at: unknown = Reflect.get(raw, "at");
    if (typeof client !== "string" || typeof pid !== "number" || typeof at !== "number") {
      return undefined;
    }
    return { client, pid, at, asked: Reflect.get(raw, "asked") === true };
  } catch {
    return undefined;
  }
}

/** Deletes an entry and its note. One that can't be deleted never stops a setup or an off. */
async function clear(place: Backend, note: string): Promise<void> {
  try {
    await place.remove();
    rmSync(note, { force: true });
  } catch {
    // Left for the next setup or off.
  }
}

/** A sign-in the server is asked for, and then gives. */
export interface PutAside {
  /** The server gave it: `grant` waits here until it is kept. */
  readonly got: (grant: Grant) => Promise<void>;
  /** It is kept for good, or ended, or was never given: takes it away. */
  readonly settled: () => Promise<void>;
  /** It is none of these, and this setup is over: the next setup or off may end it at once. */
  readonly left: () => void;
}

/**
 * Notes that the server is about to be asked for a sign-in of `client`, for `store`'s use. Best
 * effort: where it can't be, setup goes on as it would without.
 */
export function putAside(store: GrantStore, client: string, now: number): PutAside {
  const id = randomBytes(16).toString("hex");
  const note = join(store.dataDir, `aside-${store.slot}-${id}.json`);
  const place = store.entryFor(id);
  let asked = true;
  const say = (pid: number): void =>
    writeAtomic(note, JSON.stringify({ client, pid, at: now, ...(asked ? { asked } : {}) }));
  const again = (pid: number): void => {
    try {
      if (existsSync(note)) say(pid);
    } catch {
      // It waits for this process to end instead.
    }
  };
  try {
    say(process.pid);
  } catch {
    // A folder that can't be written: setup finds that out itself, and says so.
  }
  return {
    async got(grant) {
      // Never an entry with no note, which nobody would look for.
      if (!existsSync(note) || !(await place.write(JSON.stringify(grant)))) return;
      asked = false;
      again(process.pid);
    },
    settled: () => clear(place, note),
    left: () => again(NOBODY),
  };
}

/** The notes for `store`'s use, with the ID of each entry. None is known of a folder that can't be read. */
function notesOf(
  store: GrantStore,
): { readonly id: string; readonly path: string }[] | "unreadable" {
  let names: string[];
  try {
    names = readdirSync(store.dataDir);
  } catch (error) {
    return error instanceof Error && Reflect.get(error, "code") === "ENOENT" ? [] : "unreadable";
  }
  return names.flatMap((name) => {
    const [, slot, id] = NAME.exec(name) ?? [];
    return slot === store.slot && id !== undefined ? [{ id, path: join(store.dataDir, name) }] : [];
  });
}

/** Whether the process that wrote `note` may still be using its entry. */
const busy = (note: Note, now: number): boolean =>
  Math.abs(now - note.at) < ASIDE_BUSY_MS && running(note.pid);

const mayLive = (grantedAt: number, now: number): boolean => now - grantedAt <= MAX_GRANT_AGE_MS;

/** Whether the server may have given the sign-in `note` is for, and its answer never came. */
const lost = (store: GrantStore, note: Note | undefined, now: number): boolean =>
  note?.asked === true && mayLive(note.at, now) && store.notedFor() !== note.client;

/** What this command couldn't confirm, by its note, and whether its answer says so. */
const untold = new Map<
  string,
  { readonly store: GrantStore; readonly clear: () => Promise<void>; said: boolean }
>();

/** Whether a setup may have left a sign-in for `store`'s use that nobody has ended or been told of. */
export const asideLeft = (store: GrantStore): boolean => {
  const notes = notesOf(store);
  return notes === "unreadable" || notes.length > 0;
};

/**
 * Notes that the server didn't confirm it ended a sign-in of `client`, before it is deleted here. The
 * next off or setup then says so, where this one is killed before it can. Best effort, as putAside is.
 */
export function noteUnended(store: GrantStore, client: string, now: number): void {
  const id = randomBytes(16).toString("hex");
  const path = join(store.dataDir, `aside-${store.slot}-${id}.json`);
  try {
    writeAtomic(path, JSON.stringify({ client, pid: NOBODY, at: now, asked: true }));
  } catch {
    return;
  }
  untold.set(path, { store, clear: () => clear(store.entryFor(id), path), said: false });
}

/** The command's answer says that a sign-in for `store`'s use may still be live. */
export function sayUnconfirmed(store: GrantStore): void {
  for (const each of untold.values()) {
    if (each.store.dataDir === store.dataDir && each.store.slot === store.slot) each.said = true;
  }
}

/** The answer is out: deletes what it told of. */
export async function asideTold(): Promise<void> {
  for (const [path, { said, clear: remove }] of [...untold]) {
    if (!said) continue;
    untold.delete(path);
    await remove();
  }
}

/**
 * Ends what setups that are gone left aside for `store`'s use, and says whether that is certain of
 * each: not while another setup is still under way. One the server didn't confirm, or that was lost,
 * stays for the next try, or with `last` goes once the person has been told. Never one that was kept
 * in the end: the note of who is signed in names its client.
 */
export async function endAside(
  store: GrantStore,
  now: number,
  options: { readonly fetch?: Fetch; readonly last?: boolean } = {},
): Promise<boolean> {
  const notes = notesOf(store);
  if (notes === "unreadable") return false;
  let confirmed = true;
  for (const { id, path } of notes) {
    const note = noteIn(path);
    // Another off has just settled it.
    if (note === undefined && !existsSync(path)) continue;
    if (note !== undefined && busy(note, now)) {
      confirmed = false;
      continue;
    }
    const place = store.entryFor(id);
    const kept = await place.read();
    if (kept.status === "unreadable") {
      confirmed = false;
      continue;
    }
    const grant = kept.status === "kept" ? grantOf(kept.record) : undefined;
    const remove = (): Promise<void> => clear(place, path);
    const unsure = (): void => {
      confirmed = false;
      if (options.last === true) untold.set(path, { store, clear: remove, said: false });
    };
    // A note that can't be read may be of one that was lost.
    if (grant === undefined && (note === undefined || lost(store, note, now))) {
      unsure();
      continue;
    }
    if (
      grant !== undefined &&
      mayLive(grant.grantedAt, now) &&
      store.notedFor() !== grant.clientId
    ) {
      if (!(await revoke(options.fetch ?? fetch, grant))) {
        unsure();
        continue;
      }
    }
    await remove();
  }
  return confirmed;
}
