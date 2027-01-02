// When the Claude Code process a hook runs under started (told.ts).
//
// Claude Code names its process in CLAUDE_PID, and the system says when that process started. Its
// SessionStart hook can't: a `/resume` or `/tui` inside an old process runs it with the source
// `resume`, as a new process does (seen on 2.1.348 and 2.1.353, where both keep the PID).
//
// The answer must be about this hook's own Claude Code. So the process named must have started the
// hook, itself or through shells alone. That rules out a PID passed down from another run, and one
// the system has given to another process since.
//
// `ps` gives whole seconds, cut off, so a process that started in the second the person was told
// counts as older. Where there is no `/bin/ps` that knows `lstart` (Windows, some small Linux
// images) or it may not run (a macOS sandbox), the start is unknown.

//
// Cursor names no process of its own. startedAbove finds it: the program above this one that runs its
// hooks and tools, through shells alone.

import { execFileSync } from "node:child_process";

const PS_TIMEOUT_MS = 500;
/** Setup alone asks of every process, once. */
const PS_ALL_TIMEOUT_MS = 5_000;
const PID = /^[1-9]\d{0,9}$/;
const LSTART = /^\w{3} \w{3} [ \d]\d \d\d:\d\d:\d\d \d{4}$/;

/** One field of one process. macOS answers for one in 2 ms, and reads every process for two (58 ms). */
function said(ps: string, field: "ppid" | "lstart" | "comm", of: string): string {
  return execFileSync(ps, ["-o", `${field}=`, "-p", of], {
    encoding: "utf8",
    env: { LC_ALL: "C", TZ: "UTC" },
    stdio: ["ignore", "pipe", "ignore"],
    timeout: PS_TIMEOUT_MS,
    killSignal: "SIGKILL",
  }).trim();
}

/** A shell by its name or path. A login shell's name starts with a hyphen. */
const SHELL = /^(?:.*\/|-)?(?:sh|ash|bash|dash|fish|ksh|zsh)$/;

/** More shells than anything runs a program through. Past them nobody can say. */
const MAX_SHELLS = 16;

/**
 * The process that ran this program, for one Claude Code runs without naming itself, as it does the
 * tools' headers helper: the nearest process above it that isn't a shell. Some shells stay for a
 * single command and some don't, and a shell's start would pass for a new Claude Code's. Claude Code
 * runs the helper through one `/bin/sh` (seen on macOS, 2.1.358), and a person's setup may add more.
 * "unclear" is one that can't be found, where undefined means `ps` couldn't be asked, as on Windows.
 */
export function callerPid(
  ps = "/bin/ps",
  parent = String(process.ppid),
): string | "unclear" | undefined {
  let name: string;
  try {
    name = said(ps, "comm", parent);
  } catch {
    return undefined;
  }
  if (name === "") return undefined;
  try {
    let at = parent;
    for (let shells = 0; SHELL.test(name); shells += 1) {
      at = said(ps, "ppid", at);
      if (shells === MAX_SHELLS || !PID.test(at)) return "unclear";
      name = said(ps, "comm", at);
    }
    return name === "" ? "unclear" : at;
  } catch {
    return "unclear";
  }
}

/** An app's own process, and none of its helpers. The bundle it runs from is the first group. */
const APP = /^(\/(?:(?!\.app\/).)*\.app)\/Contents\/MacOS\/[^/]+$/;
/** More processes than an app puts between itself and a program it runs. */
const MAX_ABOVE = 32;

/** An agent that comes as a Mac app and as a terminal program. */
export interface AppAgent {
  /** Whether the bundle an app runs from is the agent's. */
  readonly app: (bundle: string) => boolean;
  /** The terminal program, by its name in `ps`. */
  readonly cli: RegExp;
}

/**
 * When the `agent` that runs this program started, in milliseconds. Undefined unless it is known.
 *
 * Only the app's own process says so, known by its bundle. What lies between is passed over
 * whatever its name: Cursor 3.36 names its helpers by what they do, not by their path, and a later
 * one may name them anew. Another program can look like an app, as Homebrew's Python does, and may be
 * newer than the agent, so no other app says anything. A chain without the agent's app, as where a
 * helper outlived it, is unknown: the helper may have started again inside an app someone had open
 * for days.
 *
 * The terminal program counts where a shell runs it, for a person to type in. One an app runs itself
 * is as old as the app. One with nothing above it is unknown: it may serve another that is open
 * longer.
 */
export function startedAbove(
  agent: AppAgent,
  ps = "/bin/ps",
  parent = String(process.ppid),
): number | undefined {
  try {
    let at = parent;
    let app: string | undefined;
    let program: string | undefined;
    for (let above = 0; at !== "1"; above += 1) {
      if (above === MAX_ABOVE || !PID.test(at)) return undefined;
      const name = said(ps, "comm", at);
      if (app === undefined && agent.cli.test(name)) {
        program = at;
      } else if (program !== undefined && SHELL.test(name)) {
        return startOf(ps, program);
      } else {
        program = undefined;
        const bundle = APP.exec(name)?.[1];
        // The outermost, as the app may run its own program again.
        if (bundle !== undefined && agent.app(bundle)) app = at;
      }
      at = said(ps, "ppid", at);
    }
    return app === undefined ? undefined : startOf(ps, app);
  } catch {
    return undefined;
  }
}

/**
 * When the computer's first process started, in milliseconds. Everything open now started after it.
 * Its start stays as it was when the clock is set, where the system's own time of start moves too.
 */
export function computerStarted(ps = "/bin/ps"): number | undefined {
  try {
    return startOf(ps, "1");
  } catch {
    return undefined;
  }
}

/**
 * When each process that started later than `now` did, in milliseconds: the clock was set back since.
 * None where `ps` can't say.
 */
export function startedAhead(now: number, ps = "/bin/ps"): readonly number[] {
  try {
    const starts = execFileSync(ps, ["-axo", "lstart="], {
      encoding: "utf8",
      env: { LC_ALL: "C", TZ: "UTC" },
      stdio: ["ignore", "pipe", "ignore"],
      timeout: PS_ALL_TIMEOUT_MS,
      killSignal: "SIGKILL",
    })
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => LSTART.test(line))
      .map((line) => Date.parse(`${line} UTC`))
      .filter((at) => at > now);
    return [...new Set(starts)];
  } catch {
    return [];
  }
}

/** When `pid` started, in milliseconds. */
function startOf(ps: string, pid: string): number | undefined {
  const started = said(ps, "lstart", pid);
  const at = LSTART.test(started) ? Date.parse(`${started} UTC`) : Number.NaN;
  return Number.isNaN(at) ? undefined : at;
}

/** Whether `pid` runs this program: its parent, its parent's own, or one with only shells between. */
function runsThis(ps: string, pid: string): boolean {
  const parent = String(process.ppid);
  return parent === pid || said(ps, "ppid", parent) === pid || callerPid(ps, parent) === pid;
}

/**
 * When `pid` started, in milliseconds, or undefined unless it is known to run this hook. `ps` is
 * set only by tests.
 */
export function agentStartedAt(pid: string | undefined, ps = "/bin/ps"): number | undefined {
  if (pid === undefined || !PID.test(pid)) return undefined;
  try {
    if (!runsThis(ps, pid)) return undefined;
    return startOf(ps, pid);
  } catch {
    return undefined;
  }
}
