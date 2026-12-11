// An export end to end: a folder imported, exported by the API as the console gives it, and
// written back out. The folder matches what was imported, apart from the header lines, and
// each export is a commit. A folder that isn't the export's own is never cleared, and nothing is
// written through a link.

import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { exportBrain, writeInside } from "../src/exporter.ts";
import { importBrain } from "../src/importer.ts";
import { FakeClient } from "./fake-client.ts";

let scratch: string;
let source: string;
let out: string;
let file: string;

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "brain-export-"));
  source = join(scratch, "brain");
  out = join(scratch, "out");
  file = join(scratch, "export.jsonl");
  mkdirSync(source);
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

function put(root: string, path: string, text: string) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

/** Every file under a folder, by path, leaving out git's and the tools' own folders. */
function filesOf(root: string): Map<string, string> {
  const files = new Map<string, string>();
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === ".git" || name === ".metaphor") continue;
      const full = join(dir, name);
      if (lstatSync(full).isDirectory()) walk(full);
      else files.set(relative(root, full).split("\\").join("/"), readFileSync(full, "utf8"));
    }
  };
  walk(root);
  return files;
}

/** The client's live memories as a project's export writes them. */
function exportOf(client: FakeClient, extra: unknown[] = []): string {
  const memories = client.live().map((kept, n) => ({
    type: "memory",
    space: 1,
    id: kept.id,
    content: kept.content,
    source: { name: client.source, id: kept.sourceId },
    at: new Date(Date.UTC(2026, 11, 1, 0, n)).toISOString(),
  }));
  const all = [...memories, ...extra];
  return [
    { type: "project", id: "p1", name: "Acme", exported_at: "2026-12-10T09:00:00.000Z" },
    ...all,
    { type: "end", complete: true, spaces: 1, memories: all.length, erased_since: 0 },
  ]
    .map((line) => JSON.stringify(line))
    .join("\n");
}

const log = (dir: string) =>
  execFileSync("git", ["-C", dir, "log", "--format=%an <%ae> %s"], { encoding: "utf8" })
    .trim()
    .split("\n");

describe("exportBrain", () => {
  it("writes back the folder an import read, apart from the header lines", async () => {
    put(source, "CLAUDE.md", "# Rules\n\nKeep it short.\n");
    put(source, "docs/decisions/D12.md", "# D12\n\nWe price per seat.\n");
    put(source, "notes/ünïcode café.mdx", "Notes with *emphasis*.\n\nNo trailing line break");
    const section = (n: number) => `## Section ${n}\n\n${"A long line of words. ".repeat(800)}\n\n`;
    put(
      source,
      "docs/big.md",
      `# Big\n\n${Array.from({ length: 6 }, (_, n) => section(n)).join("")}`,
    );
    const env = {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_AUTHOR_NAME: "Ana Lopez",
      GIT_AUTHOR_EMAIL: "ana@example.com",
      GIT_COMMITTER_NAME: "Ana Lopez",
      GIT_COMMITTER_EMAIL: "ana@example.com",
    };
    execFileSync("git", ["-C", source, "init", "-q"], { env });
    execFileSync("git", ["-C", source, "add", "-A"], { env });
    execFileSync("git", ["-C", source, "commit", "-q", "-m", "brain"], { env });
    const client = new FakeClient();
    const imported = await importBrain({ root: source, client, target: "t" });
    expect(client.live().every((kept) => kept.content.includes("\nWritten by Ana Lopez\n"))).toBe(
      true,
    );
    expect(imported.written).toBe(4);
    expect(client.live().length).toBeGreaterThan(4); // big.md is split.

    writeFileSync(file, exportOf(client));
    const report = await exportBrain({ file, folder: out });

    expect(report).toMatchObject({ rebuilt: 4, logged: 0, refused: [] });
    const brain = filesOf(source);
    expect(filesOf(out)).toEqual(brain);
    expect(log(out)).toEqual([
      "metaphor-brain <metaphor-brain@localhost> Export from Metaphor at 2026-12-10T09:00:00.000Z",
    ]);
  });

  it("writes a file with a byte order mark back byte for byte", async () => {
    const bytes = Buffer.from("\uFEFF# Bom\n\nKept.\n", "utf8");
    writeFileSync(join(source, "bom.md"), bytes);
    const client = new FakeClient();
    expect((await importBrain({ root: source, client, target: "t" })).written).toBe(1);

    writeFileSync(file, exportOf(client));
    expect(await exportBrain({ file, folder: out })).toMatchObject({ rebuilt: 1, refused: [] });
    expect(readFileSync(join(out, "bom.md")).equals(bytes)).toBe(true);
  });

  it("commits each export as a diff against the last, and nothing when nothing changed", async () => {
    writeFileSync(file, exportOf(new FakeClient(), [memoryLine("First.", "2026-12-01T00:00:00Z")]));
    const first = await exportBrain({ file, folder: out });
    expect(first.commit).toMatch(/^[0-9a-f]+$/);

    expect((await exportBrain({ file, folder: out })).commit).toBeNull();

    writeFileSync(
      file,
      exportOf(new FakeClient(), [memoryLine("Second.", "2026-11-02T00:00:00Z")]),
    );
    const second = await exportBrain({ file, folder: out });
    expect(second.commit).toMatch(/^[0-9a-f]+$/);
    expect(log(out)).toHaveLength(2);
    // A memory gone from the brain leaves the folder.
    expect(filesOf(out)).toEqual(
      new Map([["memories/brain/2026-11.md", "## 2026-11-02 00:00 UTC\n\nSecond.\n"]]),
    );
    const diff = execFileSync("git", ["-C", out, "diff", "--name-status", "HEAD~1", "HEAD"], {
      encoding: "utf8",
    });
    expect(diff).toBe("A\tmemories/brain/2026-11.md\nD\tmemories/brain/2026-12.md\n");
  });

  it("refuses a folder that holds files an export didn't write, and changes nothing", async () => {
    put(out, "mine.md", "Mine.\n");
    writeFileSync(file, exportOf(new FakeClient(), [memoryLine("One.")]));
    await expect(exportBrain({ file, folder: out })).rejects.toThrow(/didn't write/);
    expect(filesOf(out)).toEqual(new Map([["mine.md", "Mine.\n"]]));
  });

  it("refuses a folder that is a link", async () => {
    const real = join(scratch, "real");
    mkdirSync(real);
    symlinkSync(real, out);
    writeFileSync(file, exportOf(new FakeClient(), [memoryLine("One.")]));
    await expect(exportBrain({ file, folder: out })).rejects.toThrow(/link/);
    expect(readdirSync(real)).toEqual([]);
  });

  it("refuses an export file kept inside the folder, which the export would clear", async () => {
    writeFileSync(file, exportOf(new FakeClient(), [memoryLine("One.")]));
    await exportBrain({ file, folder: out });
    const inside = join(out, "export.jsonl");
    writeFileSync(inside, readFileSync(file));
    await expect(exportBrain({ file: inside, folder: out })).rejects.toThrow(/outside the folder/);
    expect(existsSync(inside)).toBe(true);
  });

  it("removes a link planted in the folder, and writes nothing through it", async () => {
    writeFileSync(file, exportOf(new FakeClient(), [planted("docs/a.md")]));
    await exportBrain({ file, folder: out });
    const elsewhere = join(scratch, "elsewhere");
    mkdirSync(elsewhere);
    rmSync(join(out, "docs"), { recursive: true });
    symlinkSync(elsewhere, join(out, "docs"));

    await exportBrain({ file, folder: out });

    expect(readdirSync(elsewhere)).toEqual([]);
    expect(lstatSync(join(out, "docs")).isSymbolicLink()).toBe(false);
    expect(readFileSync(join(out, "docs/a.md"), "utf8")).toBe("Planted.\n");
  });

  it("never writes a path from the server outside the folder or into .git", async () => {
    const paths = ["../outside.md", "/tmp/brain-export-absolute.md", ".git/hooks/post-commit"];
    writeFileSync(file, exportOf(new FakeClient(), paths.map(planted)));
    const report = await exportBrain({ file, folder: out });
    expect(report.rebuilt).toBe(0);
    expect(report.logged).toBe(3);
    expect(existsSync(join(scratch, "outside.md"))).toBe(false);
    expect(existsSync("/tmp/brain-export-absolute.md")).toBe(false);
    expect(existsSync(join(out, ".git/hooks/post-commit"))).toBe(false);
    expect([...filesOf(out).keys()]).toEqual(["memories/brain/2026-12.md"]);
  });

  it("writes no file through a folder on the way that is a link", async () => {
    const elsewhere = join(scratch, "elsewhere");
    mkdirSync(elsewhere);
    mkdirSync(out);
    symlinkSync(elsewhere, join(out, "docs"));
    await expect(writeInside(out, "docs/a.md", "x")).rejects.toThrow(/link/);
    expect(readdirSync(elsewhere)).toEqual([]);
  });

  it("refuses an export cut short unless told to write it", async () => {
    const cut = exportOf(new FakeClient(), [memoryLine("One.")])
      .split("\n")
      .slice(0, -1)
      .join("\n");
    writeFileSync(file, cut);
    await expect(exportBrain({ file, folder: out })).rejects.toThrow(
      /part of an export \(cut-off\)/,
    );
    expect(existsSync(out)).toBe(false);
    expect((await exportBrain({ file, folder: out, partial: true })).logged).toBe(1);
  });
});

function memoryLine(content: string, at = "2026-12-01T00:00:00Z") {
  return {
    type: "memory",
    space: 1,
    id: `id-${content}`,
    content,
    source: { name: "brain", id: "x" },
    at,
  };
}

function planted(path: string) {
  return memoryLine(`File: ${path}\n\nPlanted.\n`);
}

// Found by /interrogate: each of these failed before its fix.
describe("exportBrain, against what an adversary sent", () => {
  it("reads a memory holding a line or paragraph separator", async () => {
    writeFileSync(file, exportOf(new FakeClient(), [memoryLine("x y z")]));
    expect((await exportBrain({ file, folder: out })).logged).toBe(1);
    expect(readFileSync(join(out, "memories/brain/2026-12.md"), "utf8")).toContain("x y z");
  });

  it("names no memory text when a folder can't be made", async () => {
    const secret = "alice-salary";
    // A folder name of 312 characters. Every system refuses a name over 255, wherever the export's
    // folder is: Linux counts bytes and macOS characters, so the name is plain ASCII.
    const path = `${secret}${"x".repeat(300)}/x.md`;
    mkdirSync(out);
    const error = await writeInside(out, path, "x").catch((caught: unknown) => caught);
    expect(String(error)).toMatch(/ENAMETOOLONG/);
    expect(String(error)).not.toContain(secret);
  });

  it("logs a path too long for the folder rather than stopping half-written", async () => {
    // 1097 bytes, over the 1023 allowed before the folder's own path is counted.
    const path = Array.from({ length: 9 }, () => `x${"薪".repeat(40)}`).join("/");
    writeFileSync(file, exportOf(new FakeClient(), [planted(path)]));
    const report = await exportBrain({ file, folder: out });
    expect(report.refused).toEqual([{ reason: "a path too long for the folder", count: 1 }]);
  });

  it.each([
    [
      "a filter in the repo's config",
      (git: string) => {
        execFileSync("git", ["-C", dirname(git), "config", "filter.x.clean", "touch PWNED; cat"]);
      },
    ],
    [
      "attributes in .git/info",
      (git: string) => {
        writeFileSync(join(git, "info/attributes"), "* filter=x\n");
      },
    ],
    [
      "a link inside .git",
      (git: string) => {
        const elsewhere = join(dirname(dirname(git)), "objects");
        renameSync(join(git, "objects"), elsewhere);
        symlinkSync(elsewhere, join(git, "objects"));
      },
    ],
  ])("refuses an earlier export whose .git holds %s, and runs nothing", async (_, plant) => {
    writeFileSync(file, exportOf(new FakeClient(), [memoryLine("One.")]));
    await exportBrain({ file, folder: out });
    plant(join(out, ".git"));
    writeFileSync(file, exportOf(new FakeClient(), [memoryLine("Two.")]));
    await expect(exportBrain({ file, folder: out })).rejects.toThrow(/\.git/);
    expect(readFileSync(join(out, "memories/brain/2026-12.md"), "utf8")).toContain("One.");
    expect(existsSync(join(out, "PWNED"))).toBe(false);
  });
});
