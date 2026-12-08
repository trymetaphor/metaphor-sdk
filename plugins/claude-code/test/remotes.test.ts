// A host that reads a repo's remotes its own way (Host.remotes), as OpenCode does so that git never
// runs synchronously inside its process. A host that names no reader keeps git's.

import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CLAUDE_CODE, useHost } from "../src/host.ts";
import {
  type CaptureConfig,
  denied,
  OFF,
  readRemotes,
  remotesNeeded,
  remotesOf,
  remotesRootOf,
} from "../src/policy.ts";
import { gitRepo, runGit } from "./fixtures.ts";

// A made-up host, so no insteadOf in the machine's own git config can rewrite it.
const REMOTE = "git@git.example.com:Acme/App.git";

let home: string;
let repo: string;

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "capture-remotes-")));
  repo = gitRepo(join(home, "code", "app"), REMOTE);
});

const path = process.env.PATH;

afterEach(() => {
  process.env.PATH = path;
  useHost(CLAUDE_CODE);
  rmSync(home, { recursive: true, force: true });
});

const ON: CaptureConfig = { ...OFF, on: true };

describe("a host's own reader of remotes", () => {
  it("leaves git's reader in place where the host names none", () => {
    expect(CLAUDE_CODE.remotes).toBeUndefined();
    expect(denied(repo, { ...ON, deny: ["git.example.com/acme"] }, home)).toBe(true);
    expect(denied(repo, { ...ON, deny: ["git.example.com/other"] }, home)).toBe(false);
  });

  it("answers from the host's reader, keyed by the repo's top folder", () => {
    const asked: string[] = [];
    useHost({
      ...CLAUDE_CODE,
      remotes: (root) => {
        asked.push(root);
        return ["git.example.com/secret/x"];
      },
    });
    const sub = join(repo, "src");
    expect(denied(sub, { ...ON, deny: ["git.example.com/secret"] }, home)).toBe(true);
    expect(asked).toEqual([remotesRootOf(sub)]);
    expect(remotesRootOf(sub)).toBe(repo);
  });

  it("denies where the host's reader has no answer", () => {
    useHost({ ...CLAUDE_CODE, remotes: () => undefined });
    expect(denied(repo, { ...ON, deny: ["git.example.com/other"] }, home)).toBe(true);
    expect(denied(repo, { ...ON, allow: ["git.example.com/acme"] }, home)).toBe(true);
  });

  it("is never asked when every entry is a path", () => {
    let asked = 0;
    useHost({
      ...CLAUDE_CODE,
      remotes: () => {
        asked += 1;
        return undefined;
      },
    });
    expect(denied(repo, { ...ON, deny: ["~/secret"] }, home)).toBe(false);
    expect(asked).toBe(0);
    expect(remotesNeeded({ ...ON, deny: ["~/secret", "/tmp/x"] })).toBe(false);
    expect(remotesNeeded({ ...ON, allow: ["git.example.com/acme"] })).toBe(true);
  });
});

describe("reading remotes without blocking", () => {
  it("reads what git's reader reads", async () => {
    runGit(repo, "config", "url.git@git.example.com:.insteadOf", "corp:");
    runGit(repo, "remote", "add", "fork", "corp:someone/app.git");
    runGit(repo, "config", "remote.origin.pushurl", "git@git.example.com:acme/push.git");
    const read = await readRemotes(repo, AbortSignal.timeout(5_000));
    expect(read?.sort()).toEqual(remotesOf(repo)?.sort());
    expect(read).toContain("git.example.com/someone/app");
  });

  it("answers undefined once the signal ends, and leaves no git running", async () => {
    const stopped = new AbortController();
    stopped.abort();
    await expect(readRemotes(repo, stopped.signal)).resolves.toBeUndefined();
  });

  it("stops a git that hangs once the signal ends, and answers undefined", async () => {
    const bin = join(home, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "git"), "#!/bin/sh\nexec sleep 30\n");
    chmodSync(join(bin, "git"), 0o755);
    process.env.PATH = `${bin}:${path ?? ""}`;
    const started = performance.now();
    await expect(readRemotes(repo, AbortSignal.timeout(200))).resolves.toBeUndefined();
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it("answers undefined where the folder is no repo", async () => {
    await expect(readRemotes(join(home, "nowhere"), AbortSignal.timeout(5_000))).resolves.toBe(
      undefined,
    );
  });
});
