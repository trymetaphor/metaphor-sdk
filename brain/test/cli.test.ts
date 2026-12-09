// The command: what it reads from the command line and the environment, what it refuses, and
// what it prints. The API key comes from the environment alone and is never printed.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type CliDeps, main } from "../src/cli.ts";
import { FakeClient } from "./fake-client.ts";

// Made at run time, so no secret-looking string sits in the repo.
const KEY = ["mk", "test", "0".repeat(24)].join("_");

let root: string;
let out: string[];
let err: string[];
let made: Array<{ apiKey: string; baseUrl?: string; space?: string; user?: string }>;
let client: FakeClient;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "brain-cli-"));
  writeFileSync(join(root, "a.md"), "Alpha.");
  out = [];
  err = [];
  made = [];
  client = new FakeClient();
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function deps(env: Record<string, string | undefined> = { METAPHOR_API_KEY: KEY }): CliDeps {
  return {
    env,
    stdout: (line) => out.push(line),
    stderr: (line) => err.push(line),
    createClient: (options) => {
      made.push(options);
      if (options.source !== undefined) client = new FakeClient(options.source);
      return client;
    },
  };
}

describe("metaphor-brain", () => {
  it("imports a folder with the key from METAPHOR_API_KEY", async () => {
    const code = await main(["import", root], deps());
    expect(code).toBe(0);
    expect(made).toEqual([{ apiKey: KEY, source: "brain" }]);
    expect(client.live()).toHaveLength(1);
    expect(out.join("\n")).toMatch(/1 file written/);
    expect([...out, ...err].join("\n")).not.toContain(KEY);
  });

  it("takes the address, space, user and source it is given", async () => {
    const code = await main(
      [
        "import",
        root,
        "--base-url",
        "http://localhost:8787",
        "--space",
        "personal",
        "--user",
        "customer-4821",
        "--source",
        "sofar",
      ],
      deps(),
    );
    expect(code).toBe(0);
    expect(made).toEqual([
      {
        apiKey: KEY,
        baseUrl: "http://localhost:8787",
        space: "personal",
        user: "customer-4821",
        source: "sofar",
      },
    ]);
  });

  it("refuses to run without a key, and makes no client", async () => {
    const code = await main(["import", root], deps({}));
    expect(code).toBe(2);
    expect(err.join("\n")).toMatch(/METAPHOR_API_KEY/);
    expect(made).toEqual([]);
  });

  it("refuses a key on the command line, where the shell's history keeps it", async () => {
    for (const flag of ["--api-key", "--key"]) {
      err = [];
      const code = await main(["import", root, flag, KEY], deps());
      expect(code).toBe(2);
      expect(err.join("\n")).toMatch(/METAPHOR_API_KEY/);
      expect(err.join("\n")).not.toContain(KEY);
    }
    expect(made).toEqual([]);
  });

  it("refuses a source name the API would refuse", async () => {
    for (const source of ["Brain", "capture", "a".repeat(33), "-x"]) {
      expect(await main(["import", root, "--source", source], deps())).toBe(2);
    }
    expect(made).toEqual([]);
  });

  it("says how to use it, for help, no command or a flag it doesn't know", async () => {
    expect(await main(["--help"], deps())).toBe(0);
    expect(out.join("\n")).toMatch(/metaphor-brain import <folder>/);
    expect(await main([], deps())).toBe(2);
    expect(await main(["export", root], deps())).toBe(2);
    expect(await main(["import", root, "--wat"], deps())).toBe(2);
    expect(await main(["import"], deps())).toBe(2);
    expect(made).toEqual([]);
  });

  it("takes named files and a dry run", async () => {
    writeFileSync(join(root, "voice.txt"), "Plain and short.");
    const code = await main(["import", root, "--file", "voice.txt", "--dry-run"], deps());
    expect(code).toBe(0);
    expect(client.calls).toEqual([]);
    expect(out.join("\n")).toMatch(/2 files to write/);
  });

  it("says what stopped it, without the API key, and fails", async () => {
    client.failNext = null;
    const code = await main(["import", join(root, "missing")], deps());
    expect(code).toBe(1);
    expect(err.join("\n")).toMatch(/not a folder/);
    expect(err.join("\n")).not.toContain(KEY);
  });
});
