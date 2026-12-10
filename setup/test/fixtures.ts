// A person's machine in a temporary folder: a home, a PATH of fake commands that are never
// run, and a host that records what setup would run instead of running it.

import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Host } from "../src/host.ts";

export interface Machine {
  readonly root: string;
  readonly home: string;
  readonly bin: string;
  readonly host: Host;
  /** Each command setup ran, as its program and arguments. */
  readonly ran: { program: string; args: readonly string[] }[];
  /** The exit code each run returns, by program name. */
  readonly exits: Map<string, number>;
  /** Puts a fake command on PATH. */
  command(name: string): Promise<string>;
  /** Writes a file under home. */
  file(path: string, text: string): Promise<string>;
  cleanup(): Promise<void>;
}

export async function machine(platform: NodeJS.Platform = "darwin"): Promise<Machine> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "metaphor-setup-")));
  const home = join(root, "home");
  const bin = join(root, "bin");
  await mkdir(home);
  await mkdir(bin);
  const ran: Machine["ran"] = [];
  const exits = new Map<string, number>();
  const host: Host = {
    platform,
    home,
    env: { PATH: bin },
    async run(program, args) {
      ran.push({ program, args });
      const name = program.split(/[\\/]/).pop() ?? program;
      return exits.get(name) ?? 0;
    },
  };
  return {
    root,
    home,
    bin,
    host,
    ran,
    exits,
    async command(name) {
      const path = join(bin, name);
      await writeFile(path, "#!/bin/sh\nexit 99\n");
      await chmod(path, 0o755);
      return path;
    },
    async file(path, text) {
      const full = join(home, path);
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, text);
      return full;
    },
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}
