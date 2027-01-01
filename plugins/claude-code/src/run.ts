// What every hook's command (src/hook.ts) does with the hook's JSON on stdin.
//
// A hook must never block, slow or change the person's session beyond what it adds. It prints
// Claude Code's JSON, with at most two things in it. For SessionStart and UserPromptSubmit, when
// recall has lines or notes to add, they go as additionalContext, which the interface doesn't
// show. A line for the person goes as systemMessage, which the interface shows and the agent isn't
// given: once, what capture now sends, at most daily, that turns were lost (notice.ts), and at a session's start, what is left to set up
// (setup-line.ts). Otherwise it prints nothing, to stdout or stderr: Claude Code reads a hook's stdout as instructions, and
// its stderr can reach the person or the model. It always exits 0, as soon as its answer is out.
// An error is counted as `hook_errors` and the turn is skipped, so a failure stops capture rather
// than the session. No turn text is ever printed but recalled lines, in the JSON.

import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import { dataDirOf, type Handled, handle } from "./capture.ts";
import type { Fetch, GrantStore, HookInput } from "./core.ts";
import { signInKept } from "./grant-locks.ts";
import { host, useHost } from "./host.ts";
import { claimDroppedDaily, claimNotice, type Notice } from "./notice.ts";
import { hookInputOf, otherAgentRan, recallHookInputOf, sessionIdOf } from "./payload.ts";
import { readControls, readRemotes, remotesNeeded, remotesRootOf } from "./policy.ts";
import { marked, type StartRefresh, type Trace } from "./recall.ts";
import {
  endSession,
  type HookContext,
  PROMPT_REMOTES_MS,
  promptRecall,
  sessionStart,
  watchSignIn,
} from "./recall-hook.ts";
import { forgotten } from "./recall-late.ts";
import { type SetupLine, setupLine, setupOffered } from "./setup-line.ts";
import { noteBegun, processStart } from "./signed-in-since.ts";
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
function capture(
  input: HookInput,
  env: Env,
  at: { readonly home: string; readonly now: number },
): Handled | undefined {
  try {
    return handle(input, { env, ...at });
  } catch {
    // The error itself may hold a path or text, so it is not written anywhere.
    countError(env);
    return undefined;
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
  if (hook !== undefined) capture(hook, env, { home: homedir(), now: Date.now() });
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
  /** Overrides whether setup is offered on this machine. */
  readonly setupOffered?: boolean;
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

/**
 * Claude Code's answer adding `text` as context to `event` and showing the person `line`, or
 * nothing to print.
 */
function added(
  event: "SessionStart" | "UserPromptSubmit",
  text: string | undefined,
  line?: string,
): string | undefined {
  if (text === undefined && line === undefined) return undefined;
  return JSON.stringify({
    ...(text === undefined
      ? {}
      : { hookSpecificOutput: { hookEventName: event, additionalContext: text } }),
    ...(line === undefined ? {} : { systemMessage: line }),
  });
}

/** The notice to print with a prompt that was just kept. Never throws: recall's answer goes out. */
function noticeWith(dataDir: string, env: Env): Notice | undefined {
  if (env.CLAUDE_CODE_ENTRYPOINT !== "cli") return undefined;
  try {
    return claimNotice(dataDir) ?? claimDroppedDaily(dataDir);
  } catch {
    countError(env);
    return undefined;
  }
}

/** The line about setup for a person starting a session in the terminal. Never throws. */
function setupLineFor(dataDir: string, env: Env, offered: boolean): SetupLine | undefined {
  const root = env.CLAUDE_PLUGIN_ROOT;
  if (!offered || env.CLAUDE_CODE_ENTRYPOINT !== "cli" || root === undefined) return undefined;
  try {
    return setupLine(dataDir, root);
  } catch {
    countError(env);
    return undefined;
  }
}

/** What a hook prints, and what to call once it is out, or failed to go out. */
export interface HookAnswer {
  readonly out: string | undefined;
  readonly done?: (shown: boolean) => void;
}

const NOTHING: HookAnswer = { out: undefined };

/** answerHook, for a caller that has shown the answer once it has it. */
export async function runHook(
  stdin: string | undefined,
  env: Env,
  options: RunOptions = {},
): Promise<string | undefined> {
  const { out, done } = await answerHook(stdin, env, options);
  done?.(true);
  return out;
}

/** Runs every part of the hook on `stdin`. Never throws. */
export async function answerHook(
  stdin: string | undefined,
  env: Env,
  options: RunOptions = {},
): Promise<HookAnswer> {
  const home = options.home ?? homedir();
  const now = options.now ?? Date.now();
  const at = { home, now };
  try {
    const input = parsed(stdin);
    marked(options.trace, "parsed");
    if (input === undefined) return NOTHING;
    // First, before recall can take its time.
    tidyTyped(input.raw, env);
    // Another agent running this plugin's hooks gets nothing from recall, and capture counts it.
    if (otherAgentRan(input.raw, env)) {
      capture({ kind: "other-agent" }, env, at);
      return NOTHING;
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
      if (dataDir === undefined) return NOTHING;
      if (recallInput.kind === "forget-tool") {
        forgotten(dataDir);
        return NOTHING;
      }
      noteBegun(dataDir, recallInput, env, options.now ?? processStart(), signInKept(dataDir));
      const restore = await readRemotesAhead(dataDir, recallInput.cwd, SESSION_REMOTES_MS);
      try {
        const said = sessionStart(recallInput, context(dataDir));
        const line =
          recallInput.source === "startup"
            ? setupLineFor(dataDir, env, options.setupOffered ?? setupOffered())
            : undefined;
        const out = added("SessionStart", said, line?.line);
        return line === undefined ? { out } : { out, done: line.done };
      } finally {
        restore();
      }
    }

    const hook = hookInputOf(input.raw);
    if (hook === undefined) return NOTHING;
    if (hook.kind !== "prompt") {
      capture(hook, env, at);
      if (dataDir !== undefined && hook.kind === "session-end") endSession(dataDir, hook.session);
      return NOTHING;
    }
    const signedInSince = dataDir === undefined ? undefined : watchSignIn(dataDir);
    const clock = options.clock ?? (() => performance.now());
    // Git has a bound of its own: recall waits for nothing, but a list that names a remote can't
    // be checked without one.
    const left = PROMPT_REMOTES_MS - (clock() - (options.startedAt ?? 0));
    const restore = await readRemotesAhead(dataDir, hook.cwd, left);
    try {
      const handled = capture(hook, env, at);
      marked(options.trace, "spooled");
      if (dataDir === undefined || hook.subagent) return NOTHING;
      const result = await promptRecall(
        { session: hook.session, turn: hook.turn, cwd: hook.cwd, text: hook.text },
        { ...context(dataDir), ...(signedInSince === undefined ? {} : { signedInSince }) },
      );
      // After recall, so it takes none of recall's time.
      const notice = handled === "kept" ? noticeWith(dataDir, env) : undefined;
      const out = added("UserPromptSubmit", result.block, notice?.line);
      return notice === undefined ? { out } : { out, done: notice.done };
    } finally {
      restore();
    }
  } catch {
    countError(env);
    return NOTHING;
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
  const { out, done } = await answerHook(stdin, process.env);
  if (out === undefined) process.exit(0);
  process.stdout.write(`${out}\n`, (error) => {
    try {
      done?.(error === undefined || error === null);
    } finally {
      process.exit(0);
    }
  });
}
