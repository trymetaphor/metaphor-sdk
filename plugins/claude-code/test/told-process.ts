// Runs a plugin's own programs as processes, for the tests of when a person counts as told
// (src/told.ts): each plugin has a command and a hook, and each settles that itself.

import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SIGNED_IN_FILE } from "../src/policy.ts";

export interface Ran {
  readonly code: number | null;
  readonly out: string;
  readonly err: string;
}

/** Capture on and signed in, in `dataDir`: someone who has not been told yet. */
export function captureOnIn(dataDir: string): void {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dataDir, "capture.json"), JSON.stringify({ on: true }));
  writeFileSync(join(dataDir, SIGNED_IN_FILE), "");
}

/** Prints to stderr once the process runs its first code, which is after its start time is set. */
const SAYS_UP = `--import=data:text/javascript,${encodeURIComponent('process.stderr.write("up")')}`;

/**
 * Runs `program` on `input`. With `readerGone`, what it prints has no reader. `whileWaiting` runs
 * once the process has started and before it gets its input.
 */
export async function runProgram(
  program: URL,
  args: readonly string[],
  env: Readonly<Record<string, string>>,
  options: {
    readonly input?: string;
    readonly readerGone?: boolean;
    readonly whileWaiting?: () => void;
  } = {},
): Promise<Ran> {
  const { input = "", readerGone = false, whileWaiting } = options;
  const child = spawn(process.execPath, [program.pathname, ...args], {
    env: {
      PATH: process.env.PATH ?? "",
      ...(whileWaiting === undefined ? {} : { NODE_OPTIONS: SAYS_UP }),
      ...env,
    },
    stdio: ["pipe", "pipe", "pipe"],
    timeout: 30_000,
  });
  let out = "";
  let err = "";
  if (readerGone) child.stdout.destroy();
  else child.stdout.on("data", (data) => (out += String(data)));
  const up = new Promise<void>((resolve) => {
    child.stderr.on("data", (data) => {
      err += String(data);
      resolve();
    });
  });
  const closed = new Promise<number | null>((resolve) => child.on("close", resolve));
  if (whileWaiting !== undefined) {
    await Promise.race([up, closed]);
    whileWaiting();
  }
  child.stdin.on("error", () => {});
  child.stdin.end(input);
  return { code: await closed, out, err };
}
