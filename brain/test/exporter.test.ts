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
import { deflateSync, inflateSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exportBrain, writeInside } from "../src/exporter.ts";
import { FilesError, gitHash, hashesOf, moveNew, remove } from "../src/folder.ts";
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

/** Where a test stops a run: after each of its first changes to the disk, one test for each. */
const STOPS = Array.from({ length: 30 }, (_, n) => n);

/** Stops every change to the disk after the first few, as a run that is killed. */
const killed = vi.hoisted(() => ({ after: Number.POSITIVE_INFINITY, done: 0 }));
vi.mock(import("node:fs/promises"), async (actual) => {
  const real = await actual();
  const counted = <T extends (...args: never[]) => unknown>(change: T): T =>
    ((...args: never[]) => {
      if (killed.done >= killed.after) return Promise.reject(new Error("Killed"));
      killed.done++;
      return change(...args);
    }) as T;
  return {
    ...real,
    link: counted(real.link),
    mkdir: counted(real.mkdir),
    open: counted(real.open),
    rename: counted(real.rename),
    rm: counted(real.rm),
    rmdir: counted(real.rmdir),
    unlink: counted(real.unlink),
  };
});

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

/** Commits all of a folder as the person would. */
function commit(dir: string) {
  execFileSync("git", ["-C", dir, "add", "-A", "-f"]);
  execFileSync("git", [
    ...["-C", dir, "-c", "user.name=Ada", "-c", "user.email=ada@example.com"],
    ...["commit", "-q", "-m", "Mine"],
  ]);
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

  it("stops at a link in the folder, and writes nothing through it", async () => {
    writeFileSync(file, exportOf(new FakeClient(), [planted("docs/a.md")]));
    await exportBrain({ file, folder: out });
    const elsewhere = join(scratch, "elsewhere");
    mkdirSync(elsewhere);
    rmSync(join(out, "docs"), { recursive: true });
    symlinkSync(elsewhere, join(out, "docs"));

    await expect(exportBrain({ file, folder: out })).rejects.toThrow("\n  docs\n");
    expect(readdirSync(elsewhere)).toEqual([]);
    // In git, the link is kept, and goes like any file.
    commit(out);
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
        mkdirSync(join(git, "info"), { recursive: true });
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

describe("a file of the person's in an export's folder", () => {
  const exports = () => exportBrain({ file, folder: out });
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", out, ...args], { encoding: "utf8" });
  const write = (...paths: string[]) =>
    writeFileSync(file, exportOf(new FakeClient(), paths.map(planted)));

  beforeEach(async () => {
    write("a.md", "b.md", "sub/c.md");
    await exports();
    write("a.md", "d.md");
  });

  it.each<[string, string, () => void]>([
    ["new", "n.md", () => put(out, "n.md", "Mine\n")],
    ["new, in a folder of its own", "sub/deep/n.md", () => put(out, "sub/deep/n.md", "Mine\n")],
    ["new, and no markdown", "photo.png", () => put(out, "photo.png", "Mine\n")],
    ["edited", "b.md", () => put(out, "b.md", "Mine\n")],
    ["edited where the export has the file too", "a.md", () => put(out, "a.md", "Mine\n")],
    ["made where the export has a file", "d.md", () => put(out, "d.md", "Mine\n")],
    ["renamed", "z.md", () => renameSync(join(out, "b.md"), join(out, "z.md"))],
    [
      "staged",
      "n.md",
      () => {
        put(out, "n.md", "Mine\n");
        git("add", "n.md");
      },
    ],
    [
      "staged, and then put back in the folder",
      "b.md",
      () => {
        const before = readFileSync(join(out, "b.md"), "utf8");
        put(out, "b.md", "Mine\n");
        git("add", "b.md");
        put(out, "b.md", before);
      },
    ],
    [
      "ignored",
      "n.md",
      () => {
        mkdirSync(join(out, ".git/info"), { recursive: true });
        put(out, ".git/info/exclude", "n.md\n");
        put(out, "n.md", "Mine\n");
      },
    ],
    ["a link", "l.md", () => symlinkSync(join(out, "a.md"), join(out, "l.md"))],
  ])("stops the export, and nothing changes: one that is %s", async (_, path, change) => {
    change();
    const before = filesOf(out);
    for (let n = 0; n < 2; n++) {
      await expect(exports()).rejects.toThrow(
        `1 file is neither in the folder's last commit nor in this export:\n  ${path}\nNothing`,
      );
      expect(filesOf(out)).toEqual(before);
      expect(log(out)).toHaveLength(1);
    }
    // Committed, git keeps it, and the export goes on.
    commit(out);
    await exports();
    expect([...filesOf(out).keys()].sort()).toEqual(["a.md", "d.md"]);
    expect(log(out)).toHaveLength(3);
    expect(git("status", "--porcelain")).toBe("");
  });

  it("stops where the folder has no commit, unless the export has the very words", async () => {
    rmSync(join(out, ".git"), { recursive: true });
    await expect(exports()).rejects.toThrow("2 files are neither");
    expect([...filesOf(out).keys()].sort()).toEqual(["a.md", "b.md", "sub/c.md"]);
    write("a.md", "b.md", "sub/c.md", "d.md");
    await exports();
    expect(log(out)).toHaveLength(1);
  });

  it("takes no commit of a repo around the folder for the folder's own", async () => {
    rmSync(join(out, ".git"), { recursive: true });
    execFileSync("git", ["-C", scratch, "init", "-q"]);
    commit(scratch);
    await expect(exports()).rejects.toThrow("2 files are neither");
  });

  it("passes over what Finder writes", async () => {
    put(out, ".DS_Store", "x");
    put(out, "sub/.DS_Store", "x");
    await exports();
    expect(existsSync(join(out, "sub"))).toBe(false);
    expect((await exports()).commit).toBeNull();
    expect(git("ls-files")).not.toContain("DS_Store");
  });

  it("names 20 at most, each on a line of its own", async () => {
    for (let n = 10; n < 33; n++) put(out, `f${n}\n.md`, "x");
    const error = await exports().catch((thrown: unknown) => thrown);
    if (!(error instanceof FilesError)) throw new Error("It didn't stop for the files");
    expect(error.lines).toHaveLength(23);
    expect(error.lines[1]).toBe("  f10\\u000a.md");
    expect(error.lines[21]).toBe("  and 3 more");
  });

  it("puts back a file that changed after the export looked", async () => {
    put(out, "b.md", "Changed\n");
    const last = hashesOf([["b.md", gitHash("Planted.\n")]]);
    await expect(remove(out, "b.md", last)).rejects.toThrow("\n  b.md\n");
    expect(readFileSync(join(out, "b.md"), "utf8")).toBe("Changed\n");
  });

  it("never moves a file onto another", async () => {
    put(scratch, "from.md", "New.\n");
    put(scratch, "to.md", "Mine.\n");
    symlinkSync("from.md", join(scratch, "link.md"));
    // A link is moved by a rename alone, which would take the place of the file.
    for (const from of ["from.md", "link.md"]) {
      await expect(moveNew(join(scratch, from), join(scratch, "to.md"))).rejects.toThrow(/taken/);
      expect(readFileSync(join(scratch, "to.md"), "utf8")).toBe("Mine.\n");
      expect(readFileSync(join(scratch, from), "utf8")).toBe("New.\n");
    }
  });

  it("never writes a file onto another", async () => {
    put(out, "docs/a.md", "Mine.\n");
    await expect(writeInside(out, "docs/a.md", "New.\n")).rejects.toThrow(/already/);
    expect(readFileSync(join(out, "docs/a.md"), "utf8")).toBe("Mine.\n");
  });

  it("keeps what a stopped export left aside, unless the last commit has it", async () => {
    const left = join(out, ".metaphor/brain-export.leaving");
    writeFileSync(left, "Mine\n");
    await expect(exports()).rejects.toThrow("brain-export.leaving");
    expect(readFileSync(left, "utf8")).toBe("Mine\n");
    writeFileSync(left, "Planted.\n");
    await exports();
    expect(existsSync(left)).toBe(false);
  });

  it.each(STOPS)(
    "is safe where an export stops after %i changes, and the next one finishes",
    async (stop) => {
      Object.assign(killed, { after: stop, done: 0 });
      const ended = await exports().then(
        () => true,
        () => false,
      );
      killed.after = Number.POSITIVE_INFINITY;
      if (stop === STOPS.at(-1)) expect(ended).toBe(true);
      // Whatever is gone from the folder is in its last commit, or in the one before the export's.
      const before = log(out).length === 1 ? "HEAD" : "HEAD~1";
      expect(git("show", `${before}:b.md`)).toBe("Planted.\n");
      expect(git("show", `${before}:sub/c.md`)).toBe("Planted.\n");
      for (const text of filesOf(out).values()) expect(text).toBe("Planted.\n");
      rmSync(join(out, ".metaphor/brain.lock"), { force: true });
      await exports();
      expect([...filesOf(out).keys()].sort()).toEqual(["a.md", "d.md"]);
      expect(git("status", "--porcelain")).toBe("");
      expect(
        readdirSync(join(out, ".metaphor")).filter((name) => /leaving|part/.test(name)),
      ).toEqual([]);
    },
  );

  it.each(STOPS)("finishes a first export that stopped after %i changes", async (stop) => {
    const first = join(scratch, "first");
    Object.assign(killed, { after: stop, done: 0 });
    const ended = await exportBrain({ file, folder: first }).then(
      () => true,
      () => false,
    );
    killed.after = Number.POSITIVE_INFINITY;
    if (stop === STOPS.at(-1)) expect(ended).toBe(true);
    rmSync(join(first, ".metaphor/brain.lock"), { force: true });
    await exportBrain({ file, folder: first });
    expect([...filesOf(first).keys()].sort()).toEqual(["a.md", "d.md"]);
  });

  it("goes on where a file or a folder changed only its case", async () => {
    write("README.md", "docs/a.md");
    const client = new FakeClient();
    await exports();
    for (const [n, name] of ["Readme.md", "README.md", "readme.md"].entries()) {
      const line = memoryLine(`File: ${name}\n\nVersion ${n}\n`);
      writeFileSync(file, exportOf(client, [line, planted(n % 2 ? "docs/a.md" : "Docs/a.md")]));
      await exports();
      expect(readFileSync(join(out, name), "utf8")).toBe(`Version ${n}\n`);
      expect(git("status", "--porcelain")).toBe("");
      expect(git("ls-files")).toContain(name);
    }
  });

  const half = (bytes: Buffer) => bytes.subarray(0, bytes.length >> 1);
  it.each<[string, (bytes: Buffer) => Buffer | null]>([
    ["gone", () => null],
    ["empty", () => Buffer.alloc(0)],
    ["cut in half", half],
    // As long as it was, and read without an error.
    ["other words", (bytes) => deflateSync(inflateSync(bytes).fill("x", 100, 120))],
  ])("stops at a file whose copy in git is %s", async (_, damage) => {
    const words = Array.from({ length: 2000 }, (_, n) => `Line ${n * n}\n`).join("");
    put(out, "b.md", words);
    // After it in git's answer, and whole.
    put(out, "sub/z.md", `${words}Z\n`);
    commit(out);
    const hash = git("rev-parse", "HEAD:b.md").trim();
    const object = join(out, ".git/objects", hash.slice(0, 2), hash.slice(2));
    const left = damage(readFileSync(object));
    rmSync(object);
    if (left) writeFileSync(object, left);
    await expect(exports()).rejects.toThrow("1 file is neither in the folder's last commit");
    expect(readFileSync(join(out, "b.md"), "utf8")).toBe(words);
    // Saved whole again, it goes.
    rmSync(object, { force: true });
    git("hash-object", "-w", "b.md");
    await exports();
    expect(existsSync(join(out, "sub/z.md"))).toBe(false);
  });

  it("passes over the files macOS keeps beside others on some disks", async () => {
    const attributes = Buffer.from("0005160700020000", "hex");
    for (const name of ["._a.md", "._.metaphor", "sub/._c.md"]) {
      writeFileSync(join(out, name), attributes);
    }
    await exports();
    expect(git("ls-files")).not.toContain("._");
    expect(existsSync(join(out, "sub"))).toBe(false);
    put(out, "._mine.md", "Mine\n");
    await expect(exports()).rejects.toThrow("\n  ._mine.md\n");
  });

  it.each([".DS_Store", "docs/._a.md", "docs/\ud800.md"])(
    "keeps a memory in the log whose path is %j",
    async (path) => {
      write(path, "docs/b.md");
      for (let n = 0; n < 2; n++) expect(await exports()).toMatchObject({ rebuilt: 1, logged: 1 });
    },
  );

  it("commits the words as they are, whatever the person's attributes say", async () => {
    vi.stubEnv("XDG_CONFIG_HOME", scratch);
    put(scratch, "git/attributes", "* text=auto\n");
    for (const words of ["One\r\nTwo\r\n", "One\r\nThree\r\n"]) {
      writeFileSync(file, exportOf(new FakeClient(), [memoryLine(`File: crlf.md\n\n${words}`)]));
      await exports();
      expect(git("cat-file", "blob", "HEAD:crlf.md")).toBe(words);
    }
    vi.unstubAllEnvs();
  });

  it.each<[string, string, string]>([
    ["git is at work", "index.lock", "delete .git/index.lock"],
    ["a merge isn't finished", "MERGE_HEAD", "in the middle of a merge"],
    ["a pick isn't finished", "CHERRY_PICK_HEAD", "in the middle of a merge"],
  ])("stops before it changes a thing where %s", async (_, name, words) => {
    const before = filesOf(out);
    writeFileSync(join(out, ".git", name), "");
    await expect(exports()).rejects.toThrow(words);
    expect(filesOf(out)).toEqual(before);
  });

  it("makes its repo again where one was left half made", async () => {
    const first = join(scratch, "first");
    mkdirSync(join(first, ".metaphor"), { recursive: true });
    writeFileSync(join(first, ".metaphor/brain-export.json"), '{"version":1}\n');
    put(first, ".metaphor/brain-export.repo/.git/HEAD", "ref: ");
    await exportBrain({ file, folder: first });
    expect(log(first)).toHaveLength(1);
    expect(readdirSync(join(first, ".metaphor")).sort()).toEqual([
      ".gitignore",
      "brain-export.json",
    ]);
  });

  it("commits only what it wrote, though a file came meanwhile", async () => {
    put(out, "sub/c.md", "Planted.\n");
    const lock = join(out, ".metaphor/brain-export.part");
    mkdirSync(lock);
    await exports().catch(() => {});
    rmSync(lock, { recursive: true, force: true });
    git("update-index", "--assume-unchanged", "a.md");
    await exports();
    expect(git("ls-files").trim().split("\n")).toEqual([
      ".metaphor/brain-export.json",
      "a.md",
      "d.md",
    ]);
  });

  it("holds the folder, so an import never reads it half written", async () => {
    writeFileSync(join(out, ".metaphor/brain.lock"), "");
    await expect(exports()).rejects.toThrow("Another import or export is running");
  });
});
