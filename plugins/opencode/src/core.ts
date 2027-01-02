// What the OpenCode plugin does with a prompt, a finished turn and a session, in plain values.
//
// Nothing here imports OpenCode. plugin.ts reads OpenCode's hooks and hands their values in, so a
// plugin for another version of OpenCode's API would call this file unchanged.
//
// OpenCode runs a plugin inside its own server, one process for every session, so this file
// differs from Cursor's hooks in three ways:
// - Nothing is spawned. The sender and recall's refresher run in this process, after the hook has
//   returned, and a hook never waits on them.
// - The process has no environment per session. Each call builds one (envFor), which says where
//   the plugin keeps its files, whether a person is at the session and, from the process's own
//   environment, whether METAPHOR_CAPTURE=off keeps every session of this run out of capture.
// - A prompt's turn is kept in memory until the session goes idle, when its reply is read.
// - git never runs while the process waits. Each prompt reads its repo's remotes as a child it
//   awaits, within recall's deadline, and capture's and recall's checks answer from what it read
//   (Host.remotes). A read that fails or runs out denies the turn.

import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import {
  CAPTURE_ENV,
  count,
  type Fetch,
  GrantStore,
  handle,
  promptIdOf,
  promptOf,
  readControls,
  readRemotes,
  remotesNeeded,
  remotesRootOf,
  runSender,
  type Slot,
  SPOOL_DIR,
  sessionIdOf,
  turnKey,
} from "@metaphorlabs/claude-code-plugin/core";
import { RECALL_DEADLINE_MS, recallFor, type StartRefresh } from "@metaphorlabs/plugin-core/recall";
import { eraseChecks } from "@metaphorlabs/plugin-core/recall-late";
import { refreshRecall } from "@metaphorlabs/plugin-core/refresh";
import { captureOn, sessionContextOf } from "@metaphorlabs/plugin-core/session-context";
import { ATTENDED_ENV } from "./host.ts";

type Env = Readonly<Record<string, string | undefined>>;

/** The sessions whose waiting turn is kept at once. The oldest goes first past this. */
export const MAX_SESSIONS = 1000;

/** An automation's run, which no person is at (OpenCode's own `isRunSession`). */
export const RUN_SESSION_PREFIX = "ses_aut_";

/**
 * What OpenCode says of a session: its ID, its parent if it is a subagent's, its folder, and when it
 * was created, in milliseconds.
 */
export interface Session {
  readonly id: string;
  readonly parentID?: string | undefined;
  readonly directory?: string | undefined;
  readonly created?: number | undefined;
}

/** One entry of what a session holds, as OpenCode's `session.context` lists it. */
export interface Entry {
  readonly id: string;
  readonly type: string;
  readonly finish?: string | undefined;
  readonly content?:
    | ReadonlyArray<{ readonly type: string; readonly text?: string | null | undefined }>
    | undefined;
}

export interface CoreOptions {
  /** Where the plugin keeps its controls, spool and counts. Undefined turns capture and recall off. */
  readonly dataDir: string | undefined;
  readonly home: string;
  readonly now?: () => number;
  /** A monotonic clock in milliseconds, for recall's deadline. */
  readonly clock?: () => number;
  readonly fetch?: Fetch;
  readonly origin?: string;
  /** The store for a sign-in. The keychain's by default. */
  readonly storeOf?: (dataDir: string, slot: Slot) => GrantStore;
  /** Runs work after the hook has returned. Never awaited by a hook. */
  readonly background?: (work: () => Promise<unknown>) => void;
  /** The sessions whose waiting turn, remotes and instructions line are kept. MAX_SESSIONS by default. */
  readonly maxSessions?: number;
  /**
   * The OpenCode process's environment, as plugin.ts reads it. Only METAPHOR_CAPTURE is taken
   * from it (envFor): set to `off` when OpenCode started, it keeps the run's sessions out of
   * capture while recall still works, as in Claude Code. None by default.
   */
  readonly env?: Env;
}

/** Whether a person is at `session`: a session of their own, not a subagent's or an automation's. */
export function attendedSession(session: Session): boolean {
  return session.parentID === undefined && !session.id.startsWith(RUN_SESSION_PREFIX);
}

/**
 * The environment the capture core reads for one call. `processEnv` is the OpenCode process's:
 * only METAPHOR_CAPTURE is copied from it, so nothing else there changes what capture decides.
 */
export function envFor(dataDir: string, attended: boolean, processEnv: Env = {}): Env {
  const env: Record<string, string> = { CLAUDE_PLUGIN_DATA: dataDir };
  if (attended) env[ATTENDED_ENV] = "1";
  const capture = processEnv[CAPTURE_ENV];
  if (capture !== undefined) env[CAPTURE_ENV] = capture;
  return env;
}

/**
 * The reply to the prompt `turn`, from what the session holds: the text of the last assistant
 * entry after it, only when the turn finished (`stop`) and no later prompt came. Tool calls and
 * their output are never part of it.
 */
export function replyOf(entries: readonly Entry[], turn: string): string | undefined {
  const start = lastPromptOf(entries);
  if (start < 0 || entries[start]?.id !== turn) return undefined;
  for (let i = entries.length - 1; i > start; i -= 1) {
    const entry = entries[i];
    if (entry?.type !== "assistant") continue;
    if (entry.finish !== "stop" || !Array.isArray(entry.content)) return undefined;
    const content: readonly unknown[] = entry.content;
    const text = content
      .map((part) => {
        if (typeof part !== "object" || part === null) return undefined;
        const value: unknown = Reflect.get(part, "text");
        return Reflect.get(part, "type") === "text" && typeof value === "string"
          ? value
          : undefined;
      })
      .filter((value) => value !== undefined)
      .join("\n")
      .trim();
    return text.length === 0 ? undefined : text;
  }
  return undefined;
}

/** Where the session's last prompt is, or -1 when it holds none. */
function lastPromptOf(entries: readonly Entry[]): number {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    if (entries[i]?.type === "user") return i;
  }
  return -1;
}

/** What to do with the session's instructions entry: put a line, remove it, or nothing. */
export type InstructionsChange = { readonly put: string } | { readonly remove: true } | undefined;

const keychainStore = (dataDir: string, slot: Slot): GrantStore =>
  slot === "recall" ? new GrantStore(dataDir, { slot: "recall" }) : new GrantStore(dataDir);

/** Puts `key` last in `map`, dropping the oldest past `max`. */
function remember<V>(map: Map<string, V>, key: string, value: V, max: number): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > max) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

export class Core {
  readonly #options: CoreOptions;
  readonly #storeOf: (dataDir: string, slot: Slot) => GrantStore;
  readonly #background: (work: () => Promise<unknown>) => void;
  /** The most sessions each map keeps. */
  readonly maxSessions: number;
  /** Each session's prompt still waiting for its reply. */
  readonly #waiting = new Map<string, string>();
  /** The sessions whose reply is being read now, so a second idle reads nothing. */
  readonly #reading = new Set<string>();
  /** Each repo's remotes, as its last prompt read them. */
  readonly #remotes = new Map<string, readonly string[]>();
  /** The line each session's instructions entry holds, as last put. */
  readonly #lines = new Map<string, string>();

  constructor(options: CoreOptions) {
    this.#options = options;
    this.#storeOf = options.storeOf ?? keychainStore;
    const max = options.maxSessions ?? MAX_SESSIONS;
    if (!Number.isSafeInteger(max) || max < 1) {
      throw new RangeError("maxSessions must be a whole number of 1 or more.");
    }
    this.maxSessions = max;
    this.#background =
      options.background ??
      ((work) => {
        void work().catch(() => this.countError());
      });
  }

  #now(): number {
    return (this.#options.now ?? Date.now)();
  }

  #clock(): number {
    return (this.#options.clock ?? (() => performance.now()))();
  }

  /** The remotes of the repo at `root` as this process last read them; undefined denies. */
  knownRemotes(root: string): readonly string[] | undefined {
    return this.#remotes.get(root);
  }

  /**
   * Reads again the remotes of the repo holding `cwd`, when an entry of the lists names a remote,
   * by recall's deadline from `startedAt`. What was read before is dropped first, so a read that
   * fails or runs out leaves nothing, which denies the turn.
   */
  async #readRemotes(dataDir: string, cwd: string | undefined, startedAt: number): Promise<void> {
    if (cwd === undefined || !isAbsolute(cwd) || !remotesNeeded(readControls(dataDir).exclusions))
      return;
    const root = remotesRootOf(cwd);
    if (root === undefined) return;
    this.#remotes.delete(root);
    const left = Math.floor(RECALL_DEADLINE_MS - (this.#clock() - startedAt));
    if (left <= 0) return;
    const found = await readRemotes(root, AbortSignal.timeout(left));
    if (found !== undefined) remember(this.#remotes, root, found, this.maxSessions);
  }

  /** Counts an error a hook caught. A count that can't be kept is dropped. */
  countError(): void {
    const { dataDir } = this.#options;
    if (dataDir === undefined) return;
    try {
      count(dataDir, "hook_errors");
    } catch {
      // Nothing more to do: the hook must never fail OpenCode's prompt.
    }
  }

  /**
   * Hands a prompt to capture and asks recall about it. Answers the text to add to the prompt for
   * the agent, or undefined. Never throws.
   */
  async onPrompt(input: {
    readonly session: Session;
    readonly messageID: string;
    readonly text: string;
    /** When the hook started, by `clock`: recall's deadline counts from here. */
    readonly startedAt?: number;
  }): Promise<string | undefined> {
    const { dataDir, home, fetch, origin, clock } = this.#options;
    const session = sessionIdOf(input.session.id);
    if (dataDir === undefined || session === undefined) return undefined;
    const attended = attendedSession(input.session);
    const env = envFor(dataDir, attended, this.#options.env);
    const cwd = input.session.directory;
    const turn = promptIdOf(input.messageID);
    const startedAt = input.startedAt ?? this.#clock();
    // The same moment by the wall clock: reading the remotes can take a while.
    const started = Math.floor(this.#now() - (this.#clock() - startedAt));
    try {
      await this.#readRemotes(dataDir, cwd, startedAt);
    } catch {
      this.countError();
    }
    try {
      const handled = handle(
        {
          kind: "prompt",
          session,
          turn,
          cwd,
          subagent: input.session.parentID !== undefined,
          ...promptOf(input.text),
        },
        // OpenCode's hook runs at Enter, but its desktop app sends a queued prompt again when one
        // before it is edited. So a prompt carries the new fields only in a session created after
        // the person was told (told.ts in the core). The queue is OpenCode's own and outlives it,
        // so opening a session again is no start. With no time, the ledger holds none either.
        {
          env,
          home,
          now: this.#now(),
          started,
          ...(input.session.created === undefined ? {} : { sessionStarted: input.session.created }),
        },
      );
      // Only a prompt capture kept, or skipped as small talk, has a reply to wait for. So a reply
      // is never kept alone when capture was off at the prompt and turned on before the reply, nor
      // when the prompt was denied or empty. The reply to "ok" is kept, as on the other hosts. The
      // check runs before any await, so no sender can take the file first.
      if (
        turn !== undefined &&
        attended &&
        (handled === "small-talk" ||
          existsSync(join(dataDir, SPOOL_DIR, `${turnKey(session, turn, "user")}.json`)))
      ) {
        remember(this.#waiting, session, turn, this.maxSessions);
      } else this.#waiting.delete(session);
    } catch {
      this.countError();
    }
    const refresh: StartRefresh = (dir) => {
      this.#background(() =>
        refreshRecall({
          dataDir: dir,
          store: this.#storeOf(dir, "recall"),
          ...(fetch === undefined ? {} : { fetch }),
          now: () => this.#now(),
        }),
      );
    };
    const now = this.#now();
    const block = await recallFor(
      { session, cwd, text: input.text },
      {
        dataDir,
        env,
        home,
        now,
        ...eraseChecks(dataDir),
        store: this.#storeOf(dataDir, "recall"),
        startRefresh: refresh,
        ...(fetch === undefined ? {} : { fetch }),
        ...(origin === undefined ? {} : { origin }),
        ...(clock === undefined ? {} : { clock }),
        startedAt,
      },
    );
    // OpenCode joins a message's text parts with nothing between them.
    return block === undefined ? undefined : `\n\n${block}`;
  }

  /**
   * What the session's instructions entry should hold now: which of capture and recall run in it.
   * Only a session a person is at is told, and only when the line changed.
   */
  instructionsFor(session: Session): InstructionsChange {
    const { dataDir } = this.#options;
    if (dataDir === undefined || !attendedSession(session)) return undefined;
    let line: string | undefined;
    try {
      line = sessionContextOf(dataDir, envFor(dataDir, true, this.#options.env));
    } catch {
      this.countError();
      return undefined;
    }
    const before = this.#lines.get(session.id);
    if (line === before) return undefined;
    if (line === undefined) {
      this.#lines.delete(session.id);
      return { remove: true };
    }
    remember(this.#lines, session.id, line, this.maxSessions);
    return { put: line };
  }

  /**
   * The prompt whose reply to read now the session is idle, or undefined. While background work
   * runs, the turn waits for the idle after it. The turn is the caller's to read until it calls
   * `doneReading`, and any idle meanwhile answers undefined.
   */
  idleTurn(sessionID: string, background: ReadonlyArray<unknown>): string | undefined {
    if (background.length > 0 || this.#reading.has(sessionID)) return undefined;
    const turn = this.#waiting.get(sessionID);
    if (turn !== undefined) this.#reading.add(sessionID);
    return turn;
  }

  /** Ends the read idleTurn began. */
  doneReading(sessionID: string): void {
    this.#reading.delete(sessionID);
  }

  /**
   * Hands the reply to `turn` to capture, then sends what waits. A turn whose reply isn't finished
   * keeps waiting for the next idle, until a later prompt ends it. Never throws.
   */
  onReply(input: {
    readonly session: Session;
    readonly turn: string;
    readonly entries: readonly Entry[];
  }): void {
    const { dataDir, home, fetch, origin } = this.#options;
    const session = sessionIdOf(input.session.id);
    const turn = promptIdOf(input.turn);
    if (dataDir === undefined || session === undefined || turn === undefined) return;
    const waiting = this.#waiting.get(session) === turn;
    const read = (): void => {
      if (waiting) this.#waiting.delete(session);
    };
    // Only a session a person is at keeps its prompt, so no other has a turn to end.
    if (!attendedSession(input.session)) {
      read();
      return;
    }
    let text: string | undefined;
    try {
      text = replyOf(input.entries, turn);
    } catch {
      this.countError();
      return;
    }
    if (text === undefined) {
      // A later prompt ended the turn, or OpenCode no longer holds it: there is no reply to wait for.
      const last = lastPromptOf(input.entries);
      if (last < 0 || input.entries[last]?.id !== turn) read();
      return;
    }
    read();
    const now = this.#now();
    try {
      handle(
        {
          kind: "reply",
          session,
          turn,
          cwd: input.session.directory,
          subagent: input.session.parentID !== undefined,
          text,
        },
        { env: envFor(dataDir, true, this.#options.env), home, now, started: now },
      );
      if (!captureOn(dataDir)) return;
    } catch {
      this.countError();
      return;
    }
    this.#background(() =>
      runSender({
        dataDir,
        store: this.#storeOf(dataDir, "capture"),
        now: () => this.#now(),
        ...(fetch === undefined ? {} : { fetch }),
        ...(origin === undefined ? {} : { origin }),
      }),
    );
  }
}
