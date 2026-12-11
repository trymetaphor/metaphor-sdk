// An import end to end against a fake of the API: what it writes, in what order, what a re-run
// sends, how a changed or deleted file is replaced, and where it stops.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MetaphorApiError } from "@metaphorlabs/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { importBrain } from "../src/importer.ts";
import { baseIdOf } from "../src/memories.ts";
import { readState } from "../src/state.ts";
import { FakeClient, memoryIdOf } from "./fake-client.ts";

let root: string;
let client: FakeClient;

const TARGET = "https://api.example.test personal";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "brain-import-"));
  client = new FakeClient();
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function put(path: string, text: string) {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
}

const run = (options: Partial<Parameters<typeof importBrain>[0]> = {}) =>
  importBrain({ root, client, target: TARGET, ...options });

const ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_EMAIL: "author@example.com",
  GIT_COMMITTER_NAME: "Committer",
  GIT_COMMITTER_EMAIL: "committer@example.com",
};

function commit(name: string, date: string) {
  const env = { ...ENV, GIT_AUTHOR_NAME: name, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
  execFileSync("git", ["-C", root, "add", "-A"], { env });
  execFileSync("git", ["-C", root, "commit", "-q", "-m", "change"], { env });
}

describe("importBrain", () => {
  it("writes each file as a memory and proves it was written", async () => {
    put("a.md", "# A\n\nAlpha.\n");
    put("docs/b.md", "Beta.\n");

    const report = await run();

    expect(report).toMatchObject({ files: 2, written: 2, unchanged: 0, waiting: 0, refused: [] });
    expect(client.live().map((kept) => [kept.sourceId, kept.content])).toEqual([
      [baseIdOf("a.md"), "File: a.md\n\n# A\n\nAlpha.\n"],
      [baseIdOf("docs/b.md"), "File: docs/b.md\n\nBeta.\n"],
    ]);
    for (const kept of client.live()) expect(client.calls).toContain(`read ${kept.id}`);
  });

  it("writes the oldest file first, and names each file's authors", async () => {
    execFileSync("git", ["-C", root, "init", "-q"], { env: ENV });
    put("new.md", "New.");
    put("old.md", "Old.");
    commit("Ana Lopez", "2025-01-01T00:00:00Z");
    put("old.md", "Old, edited.");
    put("older.md", "Older.");
    commit("Sam Okafor", "2023-01-01T00:00:00Z");
    put("untracked.md", "Not committed.");

    await run();

    const written = client.calls.filter((call) => call.startsWith("remember"));
    expect(written).toEqual([
      `remember ${baseIdOf("older.md")}`,
      `remember ${baseIdOf("new.md")}`,
      `remember ${baseIdOf("old.md")}`,
      `remember ${baseIdOf("untracked.md")}`,
    ]);
    expect(client.kept.get(baseIdOf("new.md"))?.content).toBe(
      "File: new.md\nWritten by Ana Lopez\n\nNew.",
    );
    expect(client.kept.get(baseIdOf("untracked.md"))?.content).toBe(
      "File: untracked.md\n\nNot committed.",
    );
  });

  it("sends nothing again for a file that has not changed", async () => {
    put("a.md", "Alpha.");
    await run();
    client.calls.length = 0;

    const report = await run();
    expect(report).toMatchObject({ files: 1, written: 0, unchanged: 1 });
    expect(client.calls).toEqual([]);
  });

  it("keeps no content and no path in its record", async () => {
    put("customers/ana-lopez.md", "Ana Lopez prefers email.");
    await run();
    const text = JSON.stringify(await readState(root));
    expect(text).not.toMatch(/ana|lopez|customers|prefers/i);
  });

  it("replaces a changed file: writes it under a new ID, then forgets the old one", async () => {
    put("a.md", "Alpha.");
    await run();
    put("a.md", "Alpha, changed.");

    const report = await run();

    expect(report).toMatchObject({ written: 1, forgotten: 1 });
    const live = client.live();
    expect(live).toHaveLength(1);
    expect(live[0]?.content).toBe("File: a.md\n\nAlpha, changed.");
    expect(live[0]?.sourceId).toMatch(new RegExp(`^${baseIdOf("a.md")}@`));
    const calls = client.calls.slice(client.calls.indexOf(`remember ${live[0]?.sourceId}`));
    expect(calls.at(-1)).toBe(`forget ${baseIdOf("a.md")}`);
  });

  it("keeps a file that changed back to what it once was", async () => {
    put("a.md", "One.");
    await run();
    put("a.md", "Two.");
    await run();
    put("a.md", "One.");
    await run();

    expect(client.live().map((kept) => kept.content)).toEqual(["File: a.md\n\nOne."]);
  });

  it("forgets a file deleted from the folder", async () => {
    put("a.md", "Alpha.");
    put("b.md", "Beta.");
    await run();
    unlinkSync(join(root, "b.md"));

    const report = await run();

    expect(report).toMatchObject({ files: 1, forgotten: 1 });
    expect(client.live().map((kept) => kept.sourceId)).toEqual([baseIdOf("a.md")]);
  });

  it("forgets nothing when the folder lists no files at all", async () => {
    put("a.md", "Alpha.");
    await run();
    unlinkSync(join(root, "a.md"));

    await expect(run()).rejects.toThrow(/no files/);
    expect(client.live()).toHaveLength(1);
  });

  it("forgets every part of a long file that changed, and writes its new parts", async () => {
    const long = (word: string) =>
      `# Long\n\n${[1, 2].map((n) => `## ${n}\n\n${`${word} `.repeat(4000)}\n`).join("")}`;
    put("long.md", long("alpha"));
    await run();
    const before = client.live().map((kept) => kept.sourceId);
    expect(before).toEqual([baseIdOf("long.md"), baseIdOf("long.md", 2)]);

    put("long.md", long("beta"));
    const report = await run();

    expect(report).toMatchObject({ forgotten: 2 });
    const after = client.live();
    expect(after).toHaveLength(2);
    for (const kept of after) expect(kept.content).toContain("beta");
  });

  it("finds a changed file with no record of it, by the API's conflict", async () => {
    put("a.md", "Alpha.");
    await run();
    rmSync(join(root, ".metaphor"), { recursive: true });
    put("a.md", "Alpha, changed.");

    const report = await run();

    expect(report).toMatchObject({ written: 1, forgotten: 1, refused: [] });
    expect(client.live().map((kept) => kept.content)).toEqual(["File: a.md\n\nAlpha, changed."]);
  });

  it("keeps at most the given number of writes waiting", async () => {
    for (let n = 0; n < 12; n++) put(`${String(n).padStart(2, "0")}.md`, `File ${n}.`);
    client.writes = false;

    const report = await run({ waitingMax: 3 });

    expect(client.mostWaiting).toBeLessThanOrEqual(3);
    expect(report).toMatchObject({ written: 12, waiting: 0 });
  });

  it("refuses a file the space could not write, and sends it again on the next run", async () => {
    put("a.md", "Alpha.");
    put("b.md", "Beta.");
    client.dropped.add(memoryIdOf(baseIdOf("a.md")));

    const report = await run();
    expect(report.refused).toEqual([{ path: "a.md", reason: "not-saved" }]);
    expect(report.written).toBe(1);

    client.dropped.clear();
    client.calls.length = 0;
    const again = await run();
    expect(again).toMatchObject({ written: 1, unchanged: 1 });
    expect(client.calls).toContain(`remember ${baseIdOf("a.md")}`);
  });

  it("leaves forgets past the hour's limit for the next run", async () => {
    put("a.md", "A.");
    put("b.md", "B.");
    put("c.md", "C.");
    await run();
    put("a.md", "A2.");
    put("b.md", "B2.");
    put("c.md", "C2.");
    client.forgetsLeft = 1;

    const report = await run();
    expect(report).toMatchObject({ written: 3, forgotten: 1, forgetsLeft: 2 });
    expect(report.stopped).toMatch(/forgets/);

    client.forgetsLeft = Number.POSITIVE_INFINITY;
    const next = await run();
    expect(next).toMatchObject({ written: 0, forgotten: 2, forgetsLeft: 0, stopped: null });
    expect(client.live()).toHaveLength(3);
  });

  it("refuses one file the API refuses, and goes on", async () => {
    put("a.md", "Alpha.");
    put("b.md", "Beta.");
    client.failNext = new MetaphorApiError(400, "invalid-request", "content is wrong.", {
      retryAfter: null,
      freesAt: null,
      limit: null,
      forget: null,
    });

    const report = await run();
    expect(report.refused).toEqual([{ path: "a.md", reason: "invalid-request" }]);
    expect(report.written).toBe(1);
  });

  it("stops at a refusal that would refuse every file, keeping what it has done", async () => {
    put("a.md", "Alpha.");
    put("b.md", "Beta.");
    await run();
    put("b.md", "Beta, changed.");
    put("c.md", "Gamma.");
    client.failNext = new MetaphorApiError(401, "unauthenticated", "No valid API key.", {
      retryAfter: null,
      freesAt: null,
      limit: null,
      forget: null,
    });

    await expect(run()).rejects.toThrow(/No valid API key/);
    const state = await readState(root);
    expect(Object.keys(state.targets[TARGET]?.files ?? {})).toHaveLength(2);
  });

  it("refuses a file that isn't UTF-8 text or is too large, and goes on", async () => {
    put("a.md", "Alpha.");
    writeFileSync(join(root, "binary.md"), Buffer.from([0xff, 0xfe, 0x00, 0x80]));
    put("huge.md", "x".repeat(1024 * 1024 + 1));

    const report = await run();
    expect(report.refused).toEqual([
      { path: "binary.md", reason: "not UTF-8 text" },
      { path: "huge.md", reason: "over 1 MiB" },
    ]);
    expect(report.written).toBe(1);
  });

  it("keeps a file's byte order mark in its memory", async () => {
    writeFileSync(join(root, "bom.md"), Buffer.from("\uFEFF# Bom\n", "utf8"));

    await run();
    expect(client.live().map((kept) => kept.content)).toEqual(["File: bom.md\n\n\uFEFF# Bom\n"]);
  });

  // An import before the byte order mark was kept sent the file without it, as this first run
  // does. The next run replaces that memory by the file's path: the user keeps one, not two.
  it("replaces a memory sent without the byte order mark, and keeps one", async () => {
    put("bom.md", "# Bom\n");
    await run();
    const before = client.live().map((kept) => kept.sourceId);

    writeFileSync(join(root, "bom.md"), Buffer.from("\uFEFF# Bom\n", "utf8"));
    const report = await run();

    expect(report).toMatchObject({ written: 1, forgotten: 1, forgetsLeft: 0 });
    const live = client.live();
    expect(live.map((kept) => kept.content)).toEqual(["File: bom.md\n\n\uFEFF# Bom\n"]);
    expect(live.map((kept) => kept.sourceId)).not.toEqual(before);
    expect((await run()).written).toBe(0);
  });

  it("keeps a separate record for each place it writes to", async () => {
    put("a.md", "Alpha.");
    await run();
    const other = new FakeClient();
    const report = await importBrain({
      root,
      client: other,
      target: "https://other.test personal",
    });
    expect(report.written).toBe(1);
    expect(other.live()).toHaveLength(1);
  });

  it("sends nothing on a dry run, and says what it would do", async () => {
    put("a.md", "Alpha.");
    put("b.md", "Beta.");
    await run();
    put("a.md", "Alpha, changed.");
    unlinkSync(join(root, "b.md"));
    put("c.md", "Gamma.");
    client.calls.length = 0;

    const report = await run({ dryRun: true });

    expect(client.calls).toEqual([]);
    expect(report).toMatchObject({ files: 2, written: 2, unchanged: 0, forgotten: 2 });
  });

  it("writes under the source name it is given", async () => {
    const sofar = new FakeClient("sofar");
    put("a.md", "Alpha.");
    await importBrain({ root, client: sofar, target: TARGET, source: "sofar" });
    expect(sofar.live()).toHaveLength(1);
  });
});
