// What every hook's command (src/hook.ts) does with the hook's JSON on stdin.
//
// A hook must never block, slow or change the person's session beyond what it adds. It prints
// one thing only: for SessionStart and UserPromptSubmit, when recall has lines or notes to add,
// Claude Code's JSON with them as additionalContext, which the interface doesn't show. Otherwise
// it prints nothing, to stdout or stderr: Claude Code reads a hook's stdout as instructions, and
// its stderr can reach the person or the model. It always exits 0, as soon as its answer is out.
// An error is counted as `hook_errors` and the turn is skipped, so a failure stops capture rather
// than the session. No turn text is ever printed but recalled lines, in the JSON.

import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import { dataDirOf, handle } from "./capture.ts";
import type { Fetch, GrantStore, HookInput } from "./core.ts";
import { host, useHost } from "./host.ts";
import { hookInputOf, otherAgentRan, recallHookInputOf, sessionIdOf } from "./payload.ts";
import { readControls, readRemotes, remotesNeeded, remotesRootOf } from "./policy.ts";
import { marked, type StartRefresh, type Trace } from "./recall.ts";
import {
  endSession,
  type HookContext,
  PROMPT_REMOTES_MS,
  promptRecall,
  sessionStart,
} from "./recall-hook.ts";
import { forgotten } from "./recall-late.ts";
import { count } from "./spool.ts";
import { parsed, readStdin } from "./stdin.ts";
import { dropTyped, pruneStale } from "./typed.ts";

type Env = Readonly<Record<string, string | undefined>>;

/** Counts a hook error where capture's counts are kept. Never throws. */
function countError(env: Env): void {
  try {
    const dataDir = dataDirOf(env);
    if (dataDir !== undefined) count(dataDir, "hook_errors");
  } catch {
    // Nothing more can be done without printing, which a hook must not.
  }
}

/** Captures `input`. Never throws: a failure is counted and the turn is lost. */
function capture(input: HookInput, env: Env, home: string, now: number): void {
  try {
    handle(input, { env, home, now });
  } catch {
    // The error itself may hold a path or text, so it is not written anywhere.
    countError(env);
  }
}

/**
 * Keeps the words kept for /metaphor:capture (typed.ts) from outlasting their use, for `raw`, any
 * hook's input. A prompt deletes its session's words: Claude Code runs this hook before the
 * command's own (UserPromptExpansion), so words kept for an earlier run whose program never ran
 * can't be read as this run's. Any prompt does it, even one the person didn't type: at worst a
 * command then says it couldn't read its words, and changes nothing. A session's end deletes its
 * words, and every hook deletes any session's stale ones. Never throws.
 */
function tidyTyped(raw: unknown, env: Env): void {
  const dataDir = dataDirOf(env);
  if (dataDir === undefined) return;
  // `raw` is parsed JSON, so reading its fields can't throw.
  if (typeof raw === "object" && raw !== null) {
    const event = Reflect.get(raw, "hook_event_name");
    const session = sessionIdOf(Reflect.get(raw, "session_id"));
    if (session !== undefined && (event === "UserPromptSubmit" || event === "SessionEnd")) {
      dropTyped(dataDir, session);
    }
  }
  pruneStale(dataDir, Date.now());
}

/** Runs capture's part of the hook on `stdin`. Never throws. */
export function run(stdin: string | undefined, env: Env): void {
  const input = parsed(stdin);
  if (input === undefined) return;
  const hook = otherAgentRan(input.raw, env)
    ? { kind: "other-agent" as const }
    : hookInputOf(input.raw);
  if (hook !== undefined) capture(hook, env, homedir(), Date.now());
  tidyTyped(input.raw, env);
}

/** What a test may set in place of this machine's. */
export interface RunOptions {
  readonly home?: string;
  readonly now?: number;
  readonly clock?: () => number;
  readonly startedAt?: number;
  readonly deadlineMs?: number;
  readonly fetch?: Fetch;
  readonly recallStore?: GrantStore;
  readonly origin?: string;
  readonly startRefresh?: StartRefresh;
  readonly trace?: Trace;
}

/** How long SessionStart may spend reading a repo's remotes: well inside its 2-second timeout. */
export const SESSION_REMOTES_MS = 1000;

/**
 * Reads the remotes of `cwd`'s repo once, without blocking, and cut off after `ms`, when a list
 * names a remote. Every folder check in this run, capture's and recall's, then answers from that
 * one read (Host.remotes), so git can't hold a prompt past its bound: remotes not read in time
 * deny the turn. Returns what puts the host back.
 */
async function readRemotesAhead(
  dataDir: string | undefined,
  cwd: string | undefined,
  ms: number,
): Promise<() => void> {
  const nothing = (): void => {};
  if (dataDir === undefined || cwd === undefined || !isAbsolute(cwd)) return nothing;
  if (!remotesNeeded(readControls(dataDir).exclusions)) return nothing;
  const root = remotesRootOf(cwd);
  if (root === undefined) return nothing;
  const signal = ms > 0 ? AbortSignal.timeout(Math.floor(ms)) : AbortSignal.abort();
  const found = await readRemotes(root, signal);
  const previous = host();
  useHost({ ...previous, remotes: (asked) => (asked === root ? found : undefined) });
  return () => useHost(previous);
}

/** Claude Code's answer adding `text` as context to `event`, or nothing to print. */
function added(
  event: "SessionStart" | "UserPromptSubmit",
  text: string | undefined,
): string | undefined {
  if (text === undefined) return undefined;
  return JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: text } });
}

/** Runs every part of the hook on `stdin`: what to print, or undefined for nothing. Never throws. */
export async function runHook(
  stdin: string | undefined,
  env: Env,
  options: RunOptions = {},
): Promise<string | undefined> {
  const home = options.home ?? homedir();
  const now = options.now ?? Date.now();
  try {
    const input = parsed(stdin);
    marked(options.trace, "parsed");
    if (input === undefined) return undefined;
    // First, before recall can take its time.
    tidyTyped(input.raw, env);
    // Another agent running this plugin's hooks gets nothing from recall, and capture counts it.
    if (otherAgentRan(input.raw, env)) {
      capture({ kind: "other-agent" }, env, home, now);
      return undefined;
    }
    const dataDir = dataDirOf(env);
    const context = (dir: string): HookContext => ({
      dataDir: dir,
      env,
      home,
      now,
      ...(options.clock === undefined ? {} : { clock: options.clock }),
      ...(options.startedAt === undefined ? {} : { startedAt: options.startedAt }),
      ...(options.deadlineMs === undefined ? {} : { deadlineMs: options.deadlineMs }),
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
      ...(options.recallStore === undefined ? {} : { store: options.recallStore }),
      ...(options.origin === undefined ? {} : { origin: options.origin }),
      ...(options.startRefresh === undefined ? {} : { startRefresh: options.startRefresh }),
      ...(options.trace === undefined ? {} : { trace: options.trace }),
    });

    const recallInput = recallHookInputOf(input.raw);
    if (recallInput !== undefined) {
      if (dataDir === undefined) return undefined;
      if (recallInput.kind === "forget-tool") {
        forgotten(dataDir);
        return undefined;
      }
      const restore = await readRemotesAhead(dataDir, recallInput.cwd, SESSION_REMOTES_MS);
      try {
        return added("SessionStart", sessionStart(recallInput, context(dataDir)));
      } finally {
        restore();
      }
    }

    const hook = hookInputOf(input.raw);
    if (hook === undefined) return undefined;
    if (hook.kind !== "prompt") {
      capture(hook, env, home, now);
      if (dataDir !== undefined && hook.kind === "session-end") endSession(dataDir, hook.session);
      return undefined;
    }
    const clock = options.clock ?? (() => performance.now());
    // Git has a bound of its own: recall waits for nothing, but a list that names a remote can't
    // be checked without one.
    const left = PROMPT_REMOTES_MS - (clock() - (options.startedAt ?? 0));
    const restore = await readRemotesAhead(dataDir, hook.cwd, left);
    try {
      capture(hook, env, home, now);
      marked(options.trace, "spooled");
      if (dataDir === undefined || hook.subagent) return undefined;
      const result = await promptRecall(
        { session: hook.session, turn: hook.turn, cwd: hook.cwd, text: hook.text },
        context(dataDir),
      );
      return added("UserPromptSubmit", result.block);
    } finally {
      restore();
    }
  } catch {
    countError(env);
    return undefined;
  }
}

/**
 * Reads the hook's input, runs it, prints the answer and exits. Never rejects.
 *
 * Claude Code waits for the hook to exit, so it exits once its answer is written: a keychain read
 * recall gave up on at its deadline would otherwise keep Node alive. The late recall, the brief
 * fetch and the sign-in's renewal run in the background hooks (background.ts), and the sender
 * detached, so nothing is left to finish by then.
 */
export async function main(): Promise<void> {
  let stdin: string | undefined;
  try {
    stdin = await readStdin();
  } catch {
    stdin = undefined;
  }
  const out = await runHook(stdin, process.env);
  if (out === undefined) process.exit(0);
  process.stdout.write(`${out}\n`, () => process.exit(0));
}
