// What setup needs from the machine it runs on. Tests pass their own, with a home in a
// temporary folder and a runner that records commands instead of running them.

import { spawn } from "node:child_process";
import { homedir } from "node:os";

export interface Host {
  readonly platform: NodeJS.Platform;
  readonly home: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Runs a program by its absolute path, with no shell, and resolves to its exit code. */
  run(program: string, args: readonly string[]): Promise<number>;
}

export function nodeHost(): Host {
  return {
    platform: process.platform,
    home: homedir(),
    env: process.env,
    run: (program, args) =>
      new Promise((resolve, reject) => {
        const child = spawn(program, args, { stdio: "inherit", shell: false });
        child.once("error", reject);
        child.once("close", (code) => resolve(code ?? 1));
      }),
  };
}
