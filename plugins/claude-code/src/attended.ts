// Whether a person is at a Claude Code run: Claude Code's half of the headless check (policy.ts).
//
// Claude Code gives no hook field that says a run is headless, so this reads
// three variables Claude Code sets in the processes it starts. None of them is in the
// environment-variable reference (https://code.claude.com/docs/en/env-vars.md, read
// 2026-12-03), so a missing or unknown value is a skip: a change on Claude Code's side stops
// capture rather than widening it. A turn is captured only when all three hold:
//
// - CLAUDE_CODE_ENTRYPOINT is `cli` or `claude-vscode`, the interactive terminal and IDE. Its
//   values are documented only as the `app.entrypoint` telemetry attribute
//   (https://code.claude.com/docs/en/monitoring-usage.md). A real `claude -p` reports `sdk-cli`.
// - CLAUDE_CODE_SESSION_ATTENDED is exactly `1`. A real `claude -p` and a background job set it
//   to `0`.
// - CLAUDE_JOB_DIR is unset. A background job sets it, and reports CLAUDE_CODE_ENTRYPOINT=cli.
//
// These values were observed by running Claude Code 2.1.334, not read in its documentation,
// and must be checked again when Claude Code changes.

/** The variables Claude Code sets, named above. */
const SET = ["CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SESSION_ATTENDED", "CLAUDE_JOB_DIR"] as const;

/** The entry points that are a person at an interactive session. */
export const INTERACTIVE_ENTRYPOINTS: ReadonlySet<string> = new Set(["cli", "claude-vscode"]);

/** Whether a person is at this run. All three variables in the header must say so. */
export function attended(env: Readonly<Record<string, string | undefined>>): boolean {
  const entrypoint = env.CLAUDE_CODE_ENTRYPOINT;
  return (
    entrypoint !== undefined &&
    INTERACTIVE_ENTRYPOINTS.has(entrypoint) &&
    env.CLAUDE_CODE_SESSION_ATTENDED === "1" &&
    env.CLAUDE_JOB_DIR === undefined
  );
}

/**
 * Whether a person may read what a command started with `env` prints: one is at the run, or Claude
 * Code didn't start it, as when they run it in a terminal of their own.
 */
export function mayBeRead(env: Readonly<Record<string, string | undefined>>): boolean {
  return attended(env) || SET.every((name) => env[name] === undefined);
}
