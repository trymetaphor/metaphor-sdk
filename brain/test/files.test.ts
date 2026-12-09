// Which files an import reads, and what git says of each: its last commit's date and its
// authors' names. Each test makes its own folder, and some their own git repo.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { historyOf, listFiles } from "../src/files.ts";

let root: string;
let outside: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "brain-files-"));
  outside = mkdtempSync(join(tmpdir(), "brain-outside-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

function put(path: string, text = "text") {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
}

const ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_EMAIL: "author@example.com",
  GIT_COMMITTER_NAME: "Committer",
  GIT_COMMITTER_EMAIL: "committer@example.com",
};

function git(args: string[], env: Record<string, string> = {}) {
  execFileSync("git", ["-C", root, ...args], { env: { ...ENV, ...env }, stdio: "pipe" });
}

function commit(name: string, date: string, message = "change") {
  git(["add", "-A"]);
  git(["commit", "-q", "--allow-empty", "-m", message], {
    GIT_AUTHOR_NAME: name,
    GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_DATE: date,
  });
}

describe("listFiles", () => {
  it("takes markdown in a plain folder and leaves out everything else", async () => {
    put("README.md");
    put("docs/a.mdx");
    put("docs/B.MD");
    put("CLAUDE.md");
    put("AGENTS.md");
    put("src/index.ts");
    put("notes.txt");
    put(".env");
    put(".env.md");
    put("node_modules/pkg/README.md");
    put(".metaphor/brain.json");
    put(".metaphor/notes.md");

    const { files } = await listFiles(root);
    expect(files).toEqual(["AGENTS.md", "CLAUDE.md", "README.md", "docs/B.MD", "docs/a.mdx"]);
  });

  it("leaves out what .gitignore and .metaphorignore name, in a plain folder", async () => {
    put("keep.md");
    put("drafts/a.md");
    put("private/b.md");
    put("private/keep.md");
    put(".gitignore", "drafts/\n");
    put(".metaphorignore", "private/*\n!private/keep.md\n");

    const { files } = await listFiles(root);
    expect(files).toEqual(["keep.md", "private/keep.md"]);
  });

  it("writes nothing into a plain folder", async () => {
    put("a.md");
    await listFiles(root);
    expect(execFileSync("ls", ["-A", root], { encoding: "utf8" })).toBe("a.md\n");
  });

  it("takes tracked and untracked markdown in a repo, and leaves out what git ignores", async () => {
    git(["init", "-q"]);
    put("tracked.md");
    put(".gitignore", "ignored.md\n");
    commit("Ana Lopez", "2024-01-02T03:04:05Z");
    put("untracked.md");
    put("ignored.md");

    const { files } = await listFiles(root);
    expect(files).toEqual(["tracked.md", "untracked.md"]);
  });

  it("leaves out a tracked file that .gitignore now names", async () => {
    git(["init", "-q"]);
    put("private.md");
    commit("Ana Lopez", "2024-01-02T03:04:05Z");
    put(".gitignore", "private.md\n");

    const { files } = await listFiles(root);
    expect(files).toEqual([]);
  });

  it("refuses a tracked file reached through a folder that is now a link", async () => {
    git(["init", "-q"]);
    put("docs/secret.md");
    commit("Ana Lopez", "2024-01-02T03:04:05Z");
    rmSync(join(root, "docs"), { recursive: true });
    writeFileSync(join(outside, "secret.md"), "outside");
    symlinkSync(outside, join(root, "docs"));

    const { files, refused } = await listFiles(root);
    expect(files).toEqual([]);
    expect(refused).toEqual([{ path: "docs/secret.md", reason: "a link" }]);
  });

  it("lists a repo's subfolder by its own paths", async () => {
    git(["init", "-q"]);
    put("docs/a.md");
    put("other.md");
    put("docs/.metaphorignore", "skip.md\n");
    put("docs/skip.md");
    commit("Ana Lopez", "2024-01-02T03:04:05Z");

    const { files } = await listFiles(join(root, "docs"));
    expect(files).toEqual(["a.md"]);
  });

  it("never follows a link, inside or out of the folder", async () => {
    writeFileSync(join(outside, "secret.md"), "outside");
    put("a.md");
    symlinkSync(join(outside, "secret.md"), join(root, "linked.md"));
    symlinkSync(outside, join(root, "linked-dir"));

    const { files, refused } = await listFiles(root);
    expect(files).toEqual(["a.md"]);
    expect(refused).toEqual([{ path: "linked.md", reason: "a link" }]);
  });

  it("takes a file the person names, even one not markdown", async () => {
    put("a.md");
    put("voice.txt");
    const { files } = await listFiles(root, { named: ["voice.txt"] });
    expect(files).toEqual(["a.md", "voice.txt"]);
  });

  it("refuses a named file outside the folder, a link or a credential", async () => {
    put("a.md");
    put(".env");
    put("key.pem");
    writeFileSync(join(outside, "x.md"), "outside");
    symlinkSync(join(outside, "x.md"), join(root, "link.md"));

    await expect(listFiles(root, { named: ["../x.md"] })).rejects.toThrow(/inside the folder/);
    await expect(listFiles(root, { named: [join(outside, "x.md")] })).rejects.toThrow(
      /inside the folder/,
    );
    await expect(listFiles(root, { named: ["link.md"] })).rejects.toThrow(/a link/);
    await expect(listFiles(root, { named: [".env"] })).rejects.toThrow(/credentials/);
    await expect(listFiles(root, { named: ["key.pem"] })).rejects.toThrow(/credentials/);
    await expect(listFiles(root, { named: ["missing.md"] })).rejects.toThrow(/no file/);
  });

  it("refuses a named file that git ignores, or one reached through a link", async () => {
    git(["init", "-q"]);
    put(".gitignore", "private.txt\n");
    put("private.txt");
    symlinkSync(join(root, ".git"), join(root, "gl"));

    await expect(listFiles(root, { named: ["private.txt"] })).rejects.toThrow(/\.gitignore/);
    await expect(listFiles(root, { named: ["gl/config"] })).rejects.toThrow(/through a link/);
  });

  it("refuses a folder that is not one", async () => {
    await expect(listFiles(join(root, "missing"))).rejects.toThrow(/not a folder/);
  });

  it("runs no command a repo's own config names", async () => {
    git(["init", "-q"]);
    put("a.md");
    const proof = join(outside, "ran");
    commit("Ana Lopez", "2024-01-02T03:04:05Z");
    git(["config", "core.fsmonitor", `touch ${proof}; false`]);

    await listFiles(root);
    await historyOf(root);
    expect(() => execFileSync("test", ["-e", proof])).toThrow();
  });
});

describe("historyOf", () => {
  it("is empty for a plain folder", async () => {
    put("a.md");
    expect((await historyOf(root)).size).toBe(0);
  });

  it("gives each file its last commit's date and its authors, newest first", async () => {
    git(["init", "-q"]);
    put("a.md", "1");
    put("b.md", "1");
    commit("Ana Lopez", "2024-01-02T03:04:05Z");
    put("a.md", "2");
    commit("Sam Okafor", "2025-06-07T08:09:10Z");
    commit("Nobody Here", "2025-07-07T08:09:10Z", "empty");

    const history = await historyOf(root);
    expect(history.get("a.md")).toEqual({
      date: Date.parse("2025-06-07T08:09:10Z"),
      authors: ["Sam Okafor", "Ana Lopez"],
    });
    expect(history.get("b.md")).toEqual({
      date: Date.parse("2024-01-02T03:04:05Z"),
      authors: ["Ana Lopez"],
    });
  });

  it("reads a subfolder's history by its own paths", async () => {
    git(["init", "-q"]);
    put("docs/a.md");
    put("b.md");
    commit("Ana Lopez", "2024-01-02T03:04:05Z");

    const history = await historyOf(join(root, "docs"));
    expect([...history.keys()]).toEqual(["a.md"]);
  });

  it("reads names git maps, and never an email", async () => {
    git(["init", "-q"]);
    put(".mailmap", "Ana Lopez <author@example.com>\n");
    put("a.md");
    commit("ana", "2024-01-02T03:04:05Z");

    const history = await historyOf(root);
    expect(history.get("a.md")?.authors).toEqual(["Ana Lopez"]);
    expect(JSON.stringify([...history])).not.toContain("@");
  });

  it("reads a path with spaces and characters git would quote", async () => {
    git(["init", "-q"]);
    put("notes/café menu.md");
    commit("Ana Lopez", "2024-01-02T03:04:05Z");
    expect([...(await historyOf(root)).keys()]).toEqual(["notes/café menu.md"]);
  });
});
