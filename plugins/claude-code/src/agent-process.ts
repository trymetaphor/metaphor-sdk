// When the Claude Code process a hook runs under started (told.ts).
//
// Claude Code names its process in CLAUDE_PID, and the system says when that process started. Its
// SessionStart hook can't: a `/resume` or `/tui` inside an old process runs it with the source
// `resume`, as a new process does (seen on 2.1.348 and 2.1.353, where both keep the PID).
//
// The answer must be about this hook's own Claude Code. So the process named must have started the
// hook, itself or through one shell. That rules out a PID passed down from another run, and one
// the system has given to another process since.
//
// `ps` gives whole seconds, cut off, so a process that started in the second the person was told
// counts as older. Where there is no `/bin/ps` that knows `lstart` (Windows, some small Linux
// images) or it may not run (a macOS sandbox), the start is unknown.

import { execFileSync } from "node:child_process";

const PS_TIMEOUT_MS = 500;
const PID = /^[1-9]\d{0,9}$/;
const LSTART = /^\w{3} \w{3} [ \d]\d \d\d:\d\d:\d\d \d{4}$/;

/**
 * When `pid` started, in milliseconds, or undefined unless it is known to run this hook. `ps` is
 * set only by tests.
 */
export function agentStartedAt(pid: string | undefined, ps = "/bin/ps"): number | undefined {
  if (pid === undefined || !PID.test(pid)) return undefined;
  // One process a call: macOS answers for one in 2 ms, and reads every process for two (58 ms).
  const said = (field: "ppid" | "lstart", of: string): string =>
    execFileSync(ps, ["-o", `${field}=`, "-p", of], {
      encoding: "utf8",
      env: { LC_ALL: "C", TZ: "UTC" },
      stdio: ["ignore", "pipe", "ignore"],
      timeout: PS_TIMEOUT_MS,
      killSignal: "SIGKILL",
    }).trim();
  try {
    const parent = String(process.ppid);
    if (parent !== pid && said("ppid", parent) !== pid) return undefined;
    const started = said("lstart", pid);
    const at = LSTART.test(started) ? Date.parse(`${started} UTC`) : Number.NaN;
    return Number.isNaN(at) ? undefined : at;
  } catch {
    return undefined;
  }
}
