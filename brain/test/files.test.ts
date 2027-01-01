// Which files an import reads, and what git says of each: its last commit's date and its
// authors' names. Each test makes its own folder, and some their own git repo.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { historyOf, listFiles } from "../src/files.ts";

let root: string;
let outside: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "brain-files-"));
  outside = mkdtempSync(join(tmpdir(), "brain-outside-"));
});

afterEach(() => {
  vi.unstubAllEnvs();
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

describe("a folder in a repo of any shape git makes", () => {
  const dates = async (folder = root) => [...(await historyOf(folder)).keys()].sort();
  const linked = () => join(outside, "linked");
  beforeEach(() => {
    git(["init", "-q", "-b", "main"]);
    put("a.md");
    commit("Ana Lopez", "2024-01-02T03:04:05Z");
  });

  it("reads a branch git packed, one with a slash, and a commit with no branch", async () => {
    git(["checkout", "-q", "-b", "ana/work.1"]);
    expect(await dates()).toEqual(["a.md"]);
    git(["pack-refs", "--all"]);
    expect(await dates()).toEqual(["a.md"]);
    git(["checkout", "-q", "--detach"]);
    expect(await dates()).toEqual(["a.md"]);
    git(["checkout", "-q", "--orphan", "new"]);
    expect(await dates()).toEqual([]);
    expect((await listFiles(root)).files).toEqual(["a.md"]);
  });

  it("reads a worktree's own branch, and what its repo ignores", async () => {
    git(["worktree", "add", "-q", "-b", "other", linked()]);
    writeFileSync(join(linked(), "b.md"), "text");
    execFileSync("git", ["-C", linked(), "add", "b.md"], { env: ENV });
    mkdirSync(join(root, ".git/info"), { recursive: true });
    writeFileSync(join(root, ".git/info/exclude"), "c.md\n");
    writeFileSync(join(linked(), "c.md"), "text");
    expect((await listFiles(linked())).files).toEqual(["a.md", "b.md"]);
    expect(await dates(linked())).toEqual(["a.md"]);
  });

  it("reads a shallow clone, one that shares its objects, and one with SHA-256", async () => {
    put("b.md");
    commit("Sam Okafor", "2025-06-07T08:09:10Z");
    for (const [name, ...how] of [
      ["shallow", "--depth=1"],
      ["shared", "--shared"],
    ] as const) {
      const clone = join(outside, name);
      execFileSync(
        "git",
        ["clone", "-q", ...how, `file://${root}`.slice(name === "shared" ? 7 : 0), clone],
        { env: ENV },
      );
      expect(await dates(clone)).toEqual(["a.md", "b.md"]);
    }
    const other = join(outside, "sha256");
    execFileSync("git", ["init", "-q", "--object-format=sha256", other], { env: ENV });
    writeFileSync(join(other, "a.md"), "text");
    execFileSync("git", ["-C", other, "add", "-A"], { env: ENV });
    const by = { ...ENV, GIT_AUTHOR_NAME: "Ana" };
    execFileSync("git", ["-C", other, "commit", "-q", "-m", "x"], { env: by });
    expect(await dates(other)).toEqual(["a.md"]);
  });

  it("leaves out what the person's own ignore file names, or the repo's setting", async () => {
    put("private.md");
    const mine = join(outside, "ignore");
    writeFileSync(mine, "private.md\n");
    git(["config", "core.excludesFile", mine]);
    expect((await listFiles(root)).files).toEqual(["a.md"]);
    git(["config", "--unset", "core.excludesFile"]);
    expect((await listFiles(root)).files).toEqual(["a.md", "private.md"]);
    vi.stubEnv("HOME", outside);
    writeFileSync(join(outside, ".gitconfig"), "[core]\n\texcludesFile = ~/ignore\n");
    expect((await listFiles(root)).files).toEqual(["a.md"]);
  });

  it("takes the person's ignore file and names where their settings depend on the repo", async () => {
    put("private.md");
    vi.stubEnv("HOME", outside);
    writeFileSync(join(outside, "ignore"), "private.md\n");
    writeFileSync(join(outside, "names"), "Ana Maria <author@example.com>\n");
    const more = "[core]\n\texcludesFile = ~/ignore\n[mailmap]\n\tfile = ~/names\n";
    writeFileSync(join(outside, "more"), more);
    for (const when of [`gitdir:${realpathSync(root)}/`, "onbranch:main"]) {
      writeFileSync(join(outside, ".gitconfig"), `[includeIf "${when}"]\n\tpath = ~/more\n`);
      expect((await listFiles(root)).files).toEqual(["a.md"]);
      expect((await historyOf(root)).get("a.md")?.authors).toEqual(["Ana Maria"]);
    }
    writeFileSync(join(outside, ".gitconfig"), '[includeIf "onbranch:x"]\n\tpath = ~/more\n');
    expect((await listFiles(root)).files).toEqual(["a.md", "private.md"]);
  });

  it("reads a worktree's own settings, and stops where an include names an ignore file", async () => {
    put("private.md");
    writeFileSync(join(outside, "ignore"), "private.md\n");
    git(["config", "extensions.worktreeConfig", "true"]);
    git(["config", "--worktree", "core.excludesFile", join(outside, "ignore")]);
    expect((await listFiles(root)).files).toEqual(["a.md"]);
    git(["config", "--worktree", "--unset", "core.excludesFile"]);
    const more = join(outside, "more");
    git(["config", "include.path", more]);
    writeFileSync(more, `[include]\n\tpath = ${more}\n[user]\n\tname = x\n`);
    expect((await listFiles(root)).files).toEqual(["a.md", "private.md"]);
    writeFileSync(more, "[core]\n\texcludesFile = ignore\n");
    await expect(listFiles(root)).rejects.toThrow("names an ignore file");
  });

  it("reads a branch that stands for another", async () => {
    git(["branch", "-m", "main", "trunk"]);
    git(["symbolic-ref", "refs/heads/main", "refs/heads/trunk"]);
    writeFileSync(join(root, ".git/HEAD"), "ref: refs/heads/main\n");
    expect(await dates()).toEqual(["a.md"]);
  });

  it("passes over a repo inside the folder", async () => {
    put("inner/b.md");
    execFileSync("git", ["init", "-q", join(root, "inner")], { env: ENV });
    execFileSync("git", ["-C", join(root, "inner"), "add", "-A"], { env: ENV });
    expect(await listFiles(root)).toEqual({ files: ["a.md"], refused: [] });
  });

  it("changes nothing in .git", async () => {
    const seen = () =>
      execFileSync("find", [join(root, ".git"), "-type", "f", "-exec", "cksum", "{}", "+"], {
        encoding: "utf8",
      });
    const before = seen();
    await listFiles(root);
    await historyOf(root);
    expect(seen()).toBe(before);
  });

  it("takes a .git file that leads nowhere for no repo", async () => {
    rmSync(join(root, ".git"), { recursive: true });
    writeFileSync(join(root, ".git"), "gitdir: ../gone\n");
    expect((await listFiles(root)).files).toEqual(["a.md"]);
    expect(await dates()).toEqual([]);
  });

  it.each<[string, () => void]>([
    ["holds a link", () => symlinkSync(outside, join(root, ".git/refs/heads/x"))],
    ["names another repo", () => writeFileSync(join(root, ".git/commondir"), "../..\n")],
    ["names no branch", () => writeFileSync(join(root, ".git/HEAD"), "ref: refs/heads/../../x\n")],
    ["names no commit", () => writeFileSync(join(root, ".git/refs/heads/main"), "ref: x\n")],
    ["a newer format", () => git(["config", "extensions.refStorage", "reftable"])],
    ["an unknown format", () => git(["config", "extensions.objectFormat", "md5"])],
  ])("stops at a .git that %s", async (words, change) => {
    if (words === "holds a link") git(["symbolic-ref", "HEAD", "refs/heads/x/y"]);
    change();
    await expect(listFiles(root)).rejects.toThrow(words);
    await expect(historyOf(root)).rejects.toThrow(words);
  });

  it("stops where part of the history is missing", async () => {
    put("a.md", "2");
    commit("Ana Lopez", "2025-01-02T03:04:05Z");
    const first = execFileSync("git", ["-C", root, "rev-parse", "HEAD~1"], { encoding: "utf8" });
    rmSync(join(root, ".git/objects", first.slice(0, 2), first.trim().slice(2)));
    await expect(historyOf(root)).rejects.toThrow("Can't read the folder's git history");
  });
});
