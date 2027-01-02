// What the background hooks do: hooks.json's `async` SessionStart and UserPromptSubmit commands,
// `node dist/background-main.mjs`. Claude Code starts each beside the event's own hook, with the
// same input, and doesn't wait for it, so it does the slow work no prompt should wait on:
//
// - SessionStart: prunes conversations' old caches, deletes the brief of a sign-in that isn't used
//   any more, and fetches a newer brief for the next
//   session (brief.ts) when the sign-in's cached one is old.
// - UserPromptSubmit: runs the late recall the prompt hook named (recall-late.ts), and renews
//   recall's sign-in when the prompt hook asked (refresh.ts).
//
// A Claude Code too old to know `async` would run these as ordinary hooks and wait for them.
// hooks.json gives each a 1-second timeout: Claude Code enforces it on a hook it waits for, and
// stops enforcing it once a hook runs in the background. On such a version a prompt waits a
// second at most, and the late recall or brief that needed longer is dropped.
//
// They print nothing and always exit 0.

import { homedir } from "node:os";
import { BRIEF_FRESH_MS, type BriefOutcome, refreshBrief } from "./brief.ts";
import { dataDirOf } from "./capture.ts";
import { type Fetch, GrantStore, recallSignedIn, type SessionId } from "./core.ts";
import { signInKept } from "./grant-locks.ts";
import { takeHookStats } from "./hook-stats.ts";
import { host } from "./host.ts";
import { hookInputOf, otherAgentRan, recallHookInputOf } from "./payload.ts";
import { pruneCaches, questionOf, recallAllowed, recallOn } from "./recall.ts";
import { dropBriefs, readBrief } from "./recall-cache.ts";
import { awaitVerdict, type LateOutcome, runLate, type VerdictWait } from "./recall-late.ts";
import { type RefreshOutcome, refreshRecall } from "./refresh.ts";
import { noteBegun, processStart } from "./signed-in-since.ts";
import { parsed, readStdin } from "./stdin.ts";
import { PLUGIN_VERSION } from "./version.ts";

type Env = Readonly<Record<string, string | undefined>>;

/** What a test may set in place of this machine's. */
export interface BackgroundOptions {
  readonly home?: string;
  /** Milliseconds since the epoch, as time passes. */
  readonly clock?: () => number;
  readonly fetch?: Fetch;
  readonly store?: GrantStore;
  readonly origin?: string;
  readonly wait?: VerdictWait;
  /** Override LATE_MAX_MS, LATE_CHECK_MS and BRIEF_MAX_MS. */
  readonly lateMaxMs?: number;
  readonly lateCheckMs?: number;
  readonly briefMaxMs?: number;
}

/** What a background hook did, for tests. Empty when it had nothing to do. */
export interface BackgroundResult {
  /** "none" when the prompt hook left no word on the turn in time. */
  readonly verdict?: "none" | "done" | "late";
  readonly late?: LateOutcome;
  readonly brief?: BriefOutcome | "fresh";
  readonly refreshed?: RefreshOutcome;
}

/** Runs a background hook on `stdin`. Never throws. */
export async function runBackground(
  stdin: string | undefined,
  env: Env,
  options: BackgroundOptions = {},
): Promise<BackgroundResult> {
  try {
    const input = parsed(stdin);
    if (input === undefined || otherAgentRan(input.raw, env)) return {};
    const dataDir = dataDirOf(env);
    if (dataDir === undefined) return {};
    const work = new Work(dataDir, env, options);
    const recallInput = recallHookInputOf(input.raw);
    if (recallInput?.kind === "session-start") {
      // The other hook notes it too, but may run after this one.
      const began = options.clock?.() ?? processStart();
      noteBegun(dataDir, recallInput, env, began, signInKept(dataDir));
      return await work.sessionStart(recallInput.session, recallInput.cwd);
    }
    const hook = hookInputOf(input.raw);
    if (hook?.kind !== "prompt" || hook.subagent || hook.turn === undefined) return {};
    // The prompt hook leaves no word while recall is off or signed out: nothing to wait for.
    if (!recallOn(dataDir) || !recallSignedIn(dataDir)) return {};
    const verdict = await awaitVerdict(dataDir, hook.session, hook.turn, options.wait);
    if (verdict === undefined) return { verdict: "none" };
    let late: LateOutcome | undefined;
    if (verdict.token !== undefined) {
      // The prompt hook asked this same question, from this same input.
      const question = questionOf(hook.text);
      if (question !== undefined) {
        late = await work.late(hook.session, hook.cwd, question, verdict.token);
      }
    }
    const refreshed = verdict.refresh || work.refreshWanted ? await work.refresh() : undefined;
    return {
      verdict: verdict.token === undefined ? "done" : "late",
      ...(late === undefined ? {} : { late }),
      ...(refreshed === undefined ? {} : { refreshed }),
    };
  } catch {
    return {};
  }
}

/** The work a background hook does, with what it needs to reach the server. */
class Work {
  /** Set when an ask finds the sign-in near its end or refused. */
  refreshWanted = false;
  readonly dataDir: string;
  readonly env: Env;
  readonly options: BackgroundOptions;
  readonly #clock: () => number;
  readonly #store: GrantStore;

  constructor(dataDir: string, env: Env, options: BackgroundOptions) {
    this.dataDir = dataDir;
    this.env = env;
    this.options = options;
    this.#clock = options.clock ?? Date.now;
    this.#store = options.store ?? new GrantStore(dataDir, { slot: "recall" });
  }

  /** What an ask needs, renewing the sign-in in this process, after the ask. */
  #ask() {
    const { fetch, origin } = this.options;
    return {
      dataDir: this.dataDir,
      env: this.env,
      now: this.#clock(),
      store: this.#store,
      startRefresh: () => {
        this.refreshWanted = true;
      },
      ...(fetch === undefined ? {} : { fetch }),
      ...(origin === undefined ? {} : { origin }),
    };
  }

  async sessionStart(session: SessionId, cwd: string | undefined): Promise<BackgroundResult> {
    const now = this.#clock();
    pruneCaches(this.dataDir, now);
    if (!recallSignedIn(this.dataDir)) dropBriefs(this.dataDir);
    const home = this.options.home ?? homedir();
    if (cwd === undefined) return {};
    if (!recallAllowed({ dataDir: this.dataDir, env: this.env, home, now }, session, cwd)) {
      return {};
    }
    const cached = readBrief(this.dataDir, now);
    if (cached !== undefined && now - cached.at < BRIEF_FRESH_MS) return { brief: "fresh" };
    const { briefMaxMs } = this.options;
    const brief = await refreshBrief({
      ...this.#ask(),
      ...(briefMaxMs === undefined ? {} : { maxMs: briefMaxMs }),
    });
    const refreshed = this.refreshWanted ? await this.refresh() : undefined;
    return { brief, ...(refreshed === undefined ? {} : { refreshed }) };
  }

  late(
    session: SessionId,
    cwd: string | undefined,
    question: string,
    token: string,
  ): Promise<LateOutcome> {
    const { lateMaxMs, lateCheckMs } = this.options;
    const { dataDir, env } = this;
    const home = this.options.home ?? homedir();
    return runLate(
      { session, question, token },
      {
        ...this.#ask(),
        clock: this.#clock,
        allowed: () => recallAllowed({ dataDir, env, home, now: this.#clock() }, session, cwd),
        // The prompt hook asks nothing itself (D713), so a prompt's counts go out with this.
        hookStats: () => takeHookStats(this.dataDir, host().client, PLUGIN_VERSION),
        ...(lateMaxMs === undefined ? {} : { maxMs: lateMaxMs }),
        ...(lateCheckMs === undefined ? {} : { checkMs: lateCheckMs }),
      },
    );
  }

  refresh(): Promise<RefreshOutcome> {
    const { fetch } = this.options;
    return refreshRecall({
      dataDir: this.dataDir,
      store: this.#store,
      now: this.#clock,
      ...(fetch === undefined ? {} : { fetch }),
    });
  }
}

/**
 * Reads the hook's input, runs it and exits, printing nothing. Never rejects. It exits at once
 * when done: a keychain child an ask gave up on would otherwise keep Node alive.
 */
export async function main(): Promise<void> {
  let stdin: string | undefined;
  try {
    stdin = await readStdin();
  } catch {
    stdin = undefined;
  }
  await runBackground(stdin, process.env);
  process.exit(0);
}
