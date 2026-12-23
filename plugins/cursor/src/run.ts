// What every Cursor hook's command (hook.ts) does with the hook's JSON on stdin.
//
// Cursor reads a hook's stdout as JSON (https://docs.grok.com/build/agents-window/hooks, read
// 2026-12-08), so each hook prints one JSON object and nothing else, and always exits 0: a
// failure never blocks the editor. No turn text is ever printed, except recall's block, which
// Cursor adds to the prompt as context. An error is counted as `hook_errors` and the turn is
// skipped.
//
// The events, in a turn's order:
// - sessionStart marks a session a person is at (`is_background_agent: false`) by setting
//   ATTENDED_ENV in the session's environment. A background agent's session never gets it, so
//   capture and recall skip it as headless.
// - beforeSubmitPrompt hands the prompt to capture, then asks recall, if it is on, for context.
// - afterAgentResponse holds the agent's latest message as the turn's reply (pending.ts).
// - stop hands the held reply to capture once Cursor says the turn completed, and drops it
//   otherwise.
// - subagentStop is counted as a subagent's reply and never kept.
// - sessionEnd sends what is spooled, and drops the session's held reply and recall cache.
//
// Cursor sets no data folder for a plugin, so every hook names Cursor's own (data-dir.ts) in
// CLAUDE_PLUGIN_DATA, replacing any the environment already holds.

import { homedir } from "node:os";
import {
  type Context,
  count,
  dataDirOf,
  type Fetch,
  type GrantStore,
  handle,
  processStarted,
  type SessionId,
  useHost,
} from "@metaphorlabs/claude-code-plugin/core";
import { dropCache, recallFor, type StartRefresh } from "@metaphorlabs/plugin-core/recall";
import { eraseChecks } from "@metaphorlabs/plugin-core/recall-late";
import { captureOn, sessionContextOf } from "@metaphorlabs/plugin-core/session-context";
import { cursorDataDir, withCursorData } from "./data-dir.ts";
import { ATTENDED_ENV, CURSOR } from "./host.ts";
import { cursorInputOf } from "./payload.ts";
import { dropAll, dropReply, holdReply, takeReply, wouldCapture } from "./pending.ts";

export { sessionContextOf };

/** The most stdin a hook reads. More is not a hook input this plugin acts on. */
export const MAX_STDIN_BYTES = 8 * 1024 * 1024;

type Env = Readonly<Record<string, string | undefined>>;

export interface RunOptions {
  readonly home?: string;
  readonly now?: number;
  /** When the hook started, by the wall clock, in whole milliseconds. `now` unless given. */
  readonly started?: number;
  readonly platform?: NodeJS.Platform;
  /** Recall's, for tests. */
  readonly fetch?: Fetch;
  readonly recallStore?: GrantStore;
  readonly origin?: string;
  readonly startRefresh?: StartRefresh;
  /** A monotonic clock in milliseconds, which recall's deadline counts by; performance.now. */
  readonly clock?: () => number;
}

const PROCEED = { continue: true } as const;

/** What a hook prints when it has nothing to add: Cursor's default for each event. */
function quietFor(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "object" || raw === null) return {};
  const event = Object.getOwnPropertyDescriptor(raw, "hook_event_name")?.value;
  return event === "beforeSubmitPrompt" || event === "sessionStart" ? { ...PROCEED } : {};
}

/**
 * Notes when a session a person is at started. Cursor doesn't say when a prompt sent while it is
 * busy reaches its hook, so only a session begun after the person was told what capture sends
 * carries it (told.ts in the core). A failure is counted, and the session is still marked attended.
 */
function noteStart(session: SessionId, context: Context): void {
  const { env } = context;
  try {
    handle(
      { kind: "session-start", session },
      { ...context, env: { ...env, [ATTENDED_ENV]: "1" } },
    );
  } catch {
    const dataDir = dataDirOf(env);
    if (dataDir !== undefined) count(dataDir, "hook_errors");
  }
}

/** Counts an unreadable input, only while capture is on, so nothing piles up while it is off. */
function countUnreadable(dataDir: string | undefined): void {
  if (dataDir === undefined || !captureOn(dataDir)) return;
  count(dataDir, "skipped_unreadable");
}

/**
 * Runs one hook on `stdin` and returns what it prints. Never throws, and every answer lets the
 * prompt and the agent go on.
 */
export async function run(
  stdin: string | undefined,
  env: Env,
  options: RunOptions = {},
): Promise<string> {
  const clock = options.clock ?? (() => performance.now());
  // Recall's deadline counts from here, so the work before it is counted too.
  const startedAt = clock();
  const home = options.home ?? homedir();
  const now = options.now ?? Date.now();
  let raw: unknown;
  let dataDir: string | undefined;
  try {
    useHost(CURSOR);
    dataDir = cursorDataDir(env, options.platform ?? process.platform, home);
    const hookEnv = withCursorData(env, dataDir);
    if (stdin === undefined) {
      countUnreadable(dataDir);
      return JSON.stringify({});
    }
    try {
      raw = JSON.parse(stdin);
    } catch {
      countUnreadable(dataDir);
      return JSON.stringify({});
    }
    const input = cursorInputOf(raw);
    if (input === "ignore") return JSON.stringify(quietFor(raw));
    if (input === "unreadable") {
      countUnreadable(dataDir);
      return JSON.stringify(quietFor(raw));
    }
    // A reply held while capture was on is never kept once it is off.
    if (dataDir !== undefined && !captureOn(dataDir)) dropAll(dataDir);
    const context = { env: hookEnv, home, now, started: options.started ?? now };

    switch (input.kind) {
      case "session-start": {
        // Only Cursor's own word that a person is at the session marks it attended.
        if (input.background) return JSON.stringify(PROCEED);
        if (input.session !== undefined) noteStart(input.session, context);
        const said = dataDir === undefined ? undefined : sessionContextOf(dataDir, hookEnv);
        return JSON.stringify({
          ...PROCEED,
          env: { [ATTENDED_ENV]: "1" },
          ...(said === undefined ? {} : { additional_context: said }),
        });
      }

      case "prompt": {
        handle(
          {
            kind: "prompt",
            session: input.session,
            turn: input.turn,
            cwd: input.cwd,
            subagent: false,
            text: input.text,
          },
          context,
        );
        if (dataDir === undefined) return JSON.stringify(PROCEED);
        const added = await recallFor(
          { session: input.session, cwd: input.cwd, text: input.text },
          {
            dataDir,
            env: hookEnv,
            home,
            now,
            startedAt,
            clock,
            ...eraseChecks(dataDir),
            ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
            ...(options.recallStore === undefined ? {} : { store: options.recallStore }),
            ...(options.origin === undefined ? {} : { origin: options.origin }),
            ...(options.startRefresh === undefined ? {} : { startRefresh: options.startRefresh }),
          },
        );
        return JSON.stringify(
          added === undefined ? PROCEED : { ...PROCEED, additional_context: added },
        );
      }

      case "response":
        if (
          dataDir !== undefined &&
          wouldCapture(dataDir, { session: input.session, cwd: input.cwd }, hookEnv, home, now)
        ) {
          holdReply(dataDir, input.session, { turn: input.turn, text: input.text }, now);
        }
        return JSON.stringify({});

      case "stop": {
        if (dataDir === undefined) return JSON.stringify({});
        const held = takeReply(dataDir, input.session);
        if (held !== undefined && input.status === "completed" && held.turn === input.turn) {
          handle(
            {
              kind: "reply",
              session: input.session,
              turn: input.turn,
              cwd: input.cwd,
              subagent: false,
              text: held.text,
            },
            context,
          );
        }
        return JSON.stringify({});
      }

      case "subagent-stop":
        handle({ kind: "subagent-reply" }, context);
        return JSON.stringify({});

      case "session-end":
        if (dataDir !== undefined) {
          dropReply(dataDir, input.session);
          dropCache(dataDir, input.session);
        }
        handle({ kind: "session-end", session: input.session }, context);
        return JSON.stringify({});
    }
  } catch {
    // The turn is lost; the count says so. The error may hold a path or text, so it is not
    // written anywhere.
    try {
      if (dataDir !== undefined) count(dataDir, "hook_errors");
    } catch {
      // Nothing more can be done without printing, which a hook must not.
    }
    return JSON.stringify(quietFor(raw));
  }
}

async function readStdin(): Promise<string | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += buffer.byteLength;
    if (size > MAX_STDIN_BYTES) return undefined;
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Reads the hook's input, runs it, prints the answer and exits. Never rejects.
 *
 * Cursor waits for the hook to exit, so the hook exits once its answer is written: a keychain
 * read recall gave up on at its deadline would otherwise keep Node alive for up to its own 10
 * seconds. Nothing else is left to finish by then, since the sender and refresher run detached.
 */
export async function main(): Promise<void> {
  let stdin: string | undefined;
  try {
    stdin = await readStdin();
  } catch {
    stdin = undefined;
  }
  const out = await run(stdin, process.env, { started: processStarted() });
  process.stdout.write(`${out}\n`, () => process.exit(0));
}
