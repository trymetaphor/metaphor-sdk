// The command: what it reads from the command line and the environment, what it refuses, and
// what it prints. The API key comes from the environment alone and is never printed.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MetaphorApiError } from "@metaphorlabs/sdk";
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

  it("writes to the project's shared space for --project, with its own record", async () => {
    expect(await main(["import", root, "--project"], deps())).toBe(0);
    expect(made).toEqual([{ apiKey: KEY, space: "team", source: "brain" }]);
    expect(out.join("\n")).toMatch(/1 file written/);

    // The personal space is another place: its import writes the file again.
    out = [];
    expect(await main(["import", root], deps())).toBe(0);
    expect(out.join("\n")).toMatch(/1 file written/);
  });

  it("names why --project reached no shared space, and only for --project", async () => {
    const noSpace = (over: Partial<CliDeps> = {}): CliDeps => ({
      ...deps(),
      createClient: (options) => {
        made.push(options);
        client = new FakeClient(options.source);
        client.failNext = new MetaphorApiError(404, "not-found", "No such space.", {
          retryAfter: null,
          freesAt: null,
          limit: null,
          forget: null,
        });
        return client;
      },
      ...over,
    });
    expect(await main(["import", root, "--project"], noSpace())).toBe(1);
    expect(err.join("\n")).toMatch(/Shared spaces come later/);
    expect(err.join("\n")).not.toContain("No such space.");

    // Any other space's 404 is the API's own words.
    err = [];
    expect(await main(["import", root, "--space", "personal"], noSpace())).toBe(1);
    expect(err.join("\n")).toBe("No such space.");
  });

  it("refuses --project with --space or --user, and makes no client", async () => {
    expect(await main(["import", root, "--project", "--space", "personal"], deps())).toBe(2);
    expect(await main(["import", root, "--project", "--user", "customer-4821"], deps())).toBe(2);
    expect(err.join("\n")).toMatch(/--project/);
    expect(made).toEqual([]);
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
    const kept = ["capture", "metaphor-import-file", "metaphor-import-list"];
    for (const source of ["Brain", ...kept, "a".repeat(33), "-x"]) {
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
    expect(client.calls).toEqual(["list"]);
    expect(out.join("\n")).toMatch(/2 files to write/);
  });

  it("says on a dry run what it couldn't check, and doesn't answer that all is well", async () => {
    const offline = deps();
    const create = offline.createClient;
    offline.createClient = (options) => {
      const made = create(options);
      made.memories.list = async () => {
        throw new TypeError("fetch failed");
      };
      return made;
    };
    expect(await main(["import", root, "--dry-run"], offline)).toBe(3);
    expect(out.join("\n")).toMatch(/1 file to write/);
    expect(out.join("\n")).toMatch(/Couldn't check what is already there for 1 new file/);
    expect(await main(["import", root], offline)).toBe(1);
    expect(err.join("\n")).toMatch(/nothing was sent or forgotten. fetch failed/);
    expect(client.calls).toEqual([]);
  });

  it("says which files wait past the run, and until when", async () => {
    const held = deps();
    const create = held.createClient;
    held.createClient = (options) => {
      const made = create(options);
      client.failWhen = () =>
        new MetaphorApiError(429, "allowance-reached", "Refused: allowance-reached.", {
          retryAfter: null,
          freesAt: null,
          limit: null,
          forget: null,
        });
      return made;
    };
    const code = await main(["import", root], held);
    expect(code).toBe(0);
    expect(out).toContain(
      "1 file waits longer than an import waits. The next import sends it again:",
    );
    expect(out).toContain("  a.md: no time given");
  });

  it("says what stopped it, without the API key, and fails", async () => {
    client.failNext = null;
    const code = await main(["import", join(root, "missing")], deps());
    expect(code).toBe(1);
    expect(err.join("\n")).toMatch(/not a folder/);
    expect(err.join("\n")).not.toContain(KEY);
  });

  it("exports a file to a folder with no key, and says what it wrote", async () => {
    const file = join(root, "export.jsonl");
    writeFileSync(
      file,
      [
        { type: "project", id: "p1", name: "Acme", exported_at: "2026-12-10T09:00:00Z" },
        {
          type: "memory",
          space: 1,
          id: "a",
          content: "File: a.md\n\nAlpha.\n",
          source: null,
          at: "2026-12-01T00:00:00Z",
        },
        {
          type: "memory",
          space: 1,
          id: "b",
          content: "Beta.",
          source: null,
          at: "2026-12-01T00:00:00Z",
        },
        { type: "end", complete: true },
      ]
        .map((line) => JSON.stringify(line))
        .join("\n"),
    );
    const code = await main(["export", file, join(root, "out")], deps({}));
    expect(code).toBe(0);
    expect(out.join("\n")).toMatch(
      /1 file rebuilt, 1 memory in the log\.\nCommitted as [0-9a-f]+\./,
    );
    expect(made).toEqual([]);
  });

  it("says what a downloaded refusal is, and fails", async () => {
    const file = join(root, "export.jsonl");
    writeFileSync(
      file,
      JSON.stringify({
        error: { code: "rate-limited", message: "x" },
        limit: "exports-per-minute",
      }),
    );
    expect(await main(["export", file, join(root, "out")], deps({}))).toBe(1);
    expect(err.join("\n")).toMatch(/one a minute. Download the export again after a minute/);
  });

  it("refuses import's options and a key for export", async () => {
    const file = join(root, "export.jsonl");
    expect(await main(["export", file, join(root, "out"), "--source", "x"], deps({}))).toBe(2);
    expect(await main(["export", file, join(root, "out"), "--key", KEY], deps({}))).toBe(2);
    expect(err.join("\n")).not.toContain(KEY);
    expect(await main(["import", root, "--partial"], deps())).toBe(2);
    expect(await main(["export", file, join(root, "out"), "--project"], deps({}))).toBe(2);
  });
});
