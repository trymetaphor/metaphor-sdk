// An import end to end against a fake of the API: what it writes, in what order, what a re-run
// sends, how a changed or deleted file is replaced, and where it stops.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MetaphorApiError } from "@metaphorlabs/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

  it("sends every write with replace", async () => {
    put("a.md", "Alpha.");
    await run();
    put("a.md", "Alpha, changed.");
    await run();
    expect(client.calls.filter((call) => call.startsWith("remember"))).toHaveLength(3);
    expect(client.sentWithoutReplace).toBe(0);
  });

  it("replaces a changed file under the same source ID where the space replaces", async () => {
    client.replaces = true;
    put("a.md", "Alpha.");
    await run();
    const first = client.live()[0]?.id;
    put("a.md", "Alpha, changed.");
    client.calls.length = 0;

    const report = await run();

    expect(report).toMatchObject({ written: 1, replaced: 1, forgotten: 0, refused: [] });
    const live = client.live();
    expect(live.map((kept) => [kept.sourceId, kept.content])).toEqual([
      [baseIdOf("a.md"), "File: a.md\n\nAlpha, changed."],
    ]);
    // The new version has a new memory ID, and the old one reads as forgotten.
    expect(live[0]?.id).not.toBe(first);
    expect(client.calls.some((call) => call.startsWith("forget"))).toBe(false);
    expect((await readState(root)).targets[TARGET]?.forget).toEqual([]);
  });

  it("replaces a file that changed back to what it once was, keeping one memory", async () => {
    client.replaces = true;
    for (const text of ["One.", "Two.", "One."]) {
      put("a.md", text);
      await run();
    }
    expect(client.live().map((kept) => [kept.sourceId, kept.content])).toEqual([
      [baseIdOf("a.md"), "File: a.md\n\nOne."],
    ]);
    expect(client.all()).toHaveLength(3);
  });

  it("replaces a long file's kept parts, and forgets the parts it no longer has", async () => {
    client.replaces = true;
    const long = (word: string, parts: number) =>
      `# Long\n\n${Array.from({ length: parts }, (_, n) => `## ${n}\n\n${`${word} `.repeat(4000)}\n`).join("")}`;
    put("long.md", long("alpha", 2));
    await run();

    put("long.md", "Short now.");
    const report = await run();

    expect(report).toMatchObject({ written: 1, replaced: 1, forgotten: 1 });
    expect(client.live().map((kept) => [kept.sourceId, kept.content])).toEqual([
      [baseIdOf("long.md"), "File: long.md\n\nShort now."],
    ]);
    expect(client.calls.at(-1)).toBe(`forget ${baseIdOf("long.md", 2)}`);
  });

  it("forgets every version of a deleted file that was replaced", async () => {
    client.replaces = true;
    put("a.md", "Alpha.");
    put("b.md", "Beta.");
    await run();
    put("a.md", "Alpha, changed.");
    await run();
    unlinkSync(join(root, "a.md"));

    const report = await run();

    expect(report).toMatchObject({ forgotten: 1 });
    expect(
      client
        .all()
        .filter((kept) => !kept.forgotten)
        .map((kept) => kept.sourceId),
    ).toEqual([baseIdOf("b.md")]);
  });

  it("writes the new version before it forgets the old, where the space does not replace", async () => {
    put("a.md", "Alpha.");
    await run();
    put("a.md", "Alpha, changed.");
    client.calls.length = 0;

    await run();

    // The replace is refused as a conflict, so the file takes new IDs, and the old one is
    // forgotten only after the new one reads back written.
    const fresh = client.live()[0]?.sourceId ?? "";
    expect(client.calls).toEqual([
      `remember ${baseIdOf("a.md")}`,
      `remember ${fresh}`,
      `read ${memoryIdOf(fresh)}`,
      `forget ${baseIdOf("a.md")}`,
    ]);
  });

  it("never forgets the old version when the new one fails to write", async () => {
    put("a.md", "Alpha.");
    await run();
    put("a.md", "Alpha, changed.");
    const refuse = (status: number, code: string) =>
      new MetaphorApiError(status, code, `Refused: ${code}.`, {
        retryAfter: null,
        freesAt: null,
        limit: null,
        forget: null,
      });

    // Refused outright, after the conflict sends it to new IDs: the run stops.
    client.failWhen = (id) => (id.includes("@") ? refuse(500, "internal") : null);
    await expect(run()).rejects.toThrow(/internal/);
    // Refused as this file alone: the run goes on without it.
    client.failWhen = (id) => (id.includes("@") ? refuse(422, "invalid-request") : null);
    expect((await run()).refused).toEqual([{ path: "a.md", reason: "invalid-request" }]);
    // Taken, but the space could not write it.
    client.failWhen = null;
    client.dropWhen = (id) => id.includes("@");
    expect((await run()).refused).toEqual([{ path: "a.md", reason: "not-saved" }]);

    expect(client.calls.some((call) => call.startsWith("forget"))).toBe(false);
    expect(client.kept.get(baseIdOf("a.md"))).toMatchObject({
      content: "File: a.md\n\nAlpha.",
      forgotten: false,
    });

    // Once it writes, the old version goes.
    client.dropWhen = null;
    await run();
    expect(client.live().map((kept) => kept.content)).toEqual(["File: a.md\n\nAlpha, changed."]);
  });

  it("sends a replace again when the version it replaces is not written yet", async () => {
    client.replaces = true;
    put("a.md", "Alpha.");
    await run();
    put("a.md", "Alpha, changed.");
    client.failNext = new MetaphorApiError(503, "unavailable", "Refused: unavailable.", {
      retryAfter: 5,
      freesAt: null,
      limit: null,
      forget: null,
    });
    const slept: number[] = [];

    const report = await run({ sleep: async (ms) => void slept.push(ms) });

    expect(slept).toEqual([5000]);
    expect(report).toMatchObject({ written: 1, replaced: 1 });
    expect(client.live().map((kept) => kept.content)).toEqual(["File: a.md\n\nAlpha, changed."]);
  });

  it("slows down under a Free business's write rate and finishes, losing no file", async () => {
    // 100 files against 30 new memories a minute: the importer waits each Retry-After and sends
    // the same write again, so the run takes minutes and every file goes in once.
    client.perMinute = 30;
    for (let n = 0; n < 100; n++) put(`notes/${n}.md`, `Note ${n}.`);
    const slept: number[] = [];

    const report = await run({
      sleep: async (ms) => {
        slept.push(ms);
        client.now += ms;
      },
    });

    expect(report).toMatchObject({ files: 100, written: 100, waiting: 0, refused: [] });
    expect(client.live()).toHaveLength(100);
    expect(client.keptAt).toHaveLength(100);
    expect(slept.length).toBeGreaterThan(0);
    for (const ms of slept) expect(ms).toBeLessThanOrEqual(60_000);
    // Never more than 30 in any minute.
    for (const at of client.keptAt) {
      const minute = client.keptAt.filter((other) => other >= at && other < at + 60_000);
      expect(minute.length).toBeLessThanOrEqual(30);
    }
  });

  it("never replaces under a source ID a queued forget would take", async () => {
    client.replaces = true;
    const long = (word: string) =>
      `# Long\n\n${[0, 1].map((n) => `## ${n}\n\n${`${word} `.repeat(4000)}\n`).join("")}`;
    put("long.md", long("alpha"));
    await run();
    // The file shrinks to one part, and its second part's forget is left for a later run.
    put("long.md", "Short now.");
    client.forgetsLeft = 0;
    await run();
    expect((await readState(root)).targets[TARGET]?.forget).toEqual([baseIdOf("long.md", 2)]);

    // It grows back. Sent under its second part's old ID, the new text would be taken by the
    // forget still queued for it, so the file takes new IDs.
    put("long.md", long("beta"));
    client.forgetsLeft = Number.POSITIVE_INFINITY;
    await run();

    const live = client.live();
    expect(live).toHaveLength(2);
    for (const kept of live) {
      expect(kept.content).toContain("beta");
      expect(kept.sourceId).toMatch(new RegExp(`^${baseIdOf("long.md")}`));
      expect(kept.sourceId).not.toBe(baseIdOf("long.md", 2));
    }
    expect((await readState(root)).targets[TARGET]?.forget).toEqual([]);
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

describe("an answer that asks for a long wait", () => {
  const NOW = Date.UTC(2027, 0, 10, 12);
  const DAYS_20 = 20 * 24 * 3600;

  const refused = (status: number, code: string, retryAfter: number | null) =>
    new MetaphorApiError(status, code, `Refused: ${code}.`, {
      retryAfter,
      freesAt: null,
      limit: null,
      forget: null,
    });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    // No request leaves localhost: the fake client sends none, and a fetch elsewhere fails.
    vi.stubGlobal("fetch", async (input: string | URL | Request) => {
      const host = new URL(input instanceof Request ? input.url : String(input)).hostname;
      if (host !== "localhost" && host !== "127.0.0.1") throw new Error(`Blocked ${host}`);
      throw new Error("No server in this test");
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("stops a held replace's file without sleeping, and sends it on the next run", async () => {
    client.replaces = true;
    put("a.md", "Alpha.");
    put("b.md", "Beta.");
    await run();
    put("a.md", "Alpha, changed.");
    put("b.md", "Beta, changed.");
    const a = baseIdOf("a.md", 1);
    client.failWhen = (id) => (id === a ? refused(429, "allowance-reached", DAYS_20) : null);
    const callsBefore = client.calls.length;
    const slept: number[] = [];

    const report = await run({ sleep: async (ms) => void slept.push(ms) });

    expect(slept).toEqual([]);
    expect(report).toMatchObject({
      written: 1,
      replaced: 1,
      held: [{ path: "a.md", until: new Date(NOW + DAYS_20 * 1000).toISOString() }],
    });
    const sent = client.calls.slice(callsBefore);
    expect(sent.filter((call) => call === `remember ${a}`)).toHaveLength(1);
    expect(client.live().map((kept) => kept.content)).toEqual([
      "File: a.md\n\nAlpha.",
      "File: b.md\n\nBeta, changed.",
    ]);

    client.failWhen = null;
    const next = await run();
    expect(next).toMatchObject({ written: 1, held: [] });
    expect(client.live().map((kept) => kept.content)).toEqual([
      "File: a.md\n\nAlpha, changed.",
      "File: b.md\n\nBeta, changed.",
    ]);
  });

  it("stops on allowance-reached even where the wait is short", async () => {
    put("a.md", "Alpha.");
    client.failWhen = () => refused(429, "allowance-reached", 30);
    const slept: number[] = [];

    const report = await run({ sleep: async (ms) => void slept.push(ms) });

    expect(slept).toEqual([]);
    expect(report).toMatchObject({
      written: 0,
      held: [{ path: "a.md", until: new Date(NOW + 30_000).toISOString() }],
    });
  });

  it("stops on any wait over 60 seconds, and sleeps one of 60", async () => {
    put("a.md", "Alpha.");
    put("b.md", "Beta.");
    const b = baseIdOf("b.md", 1);
    const answers = [refused(503, "unavailable", 60), null];
    client.failWhen = (id) =>
      id === b ? refused(503, "unavailable", 61) : (answers.shift() ?? null);
    const slept: number[] = [];

    const report = await run({ sleep: async (ms) => void slept.push(ms) });

    expect(slept).toEqual([60_000]);
    expect(report).toMatchObject({
      written: 1,
      held: [{ path: "b.md", until: new Date(NOW + 61_000).toISOString() }],
    });
  });

  it("names no time where none is given or it is past what a date holds", async () => {
    put("a.md", "Alpha.");
    put("b.md", "Beta.");
    const a = baseIdOf("a.md", 1);
    client.failWhen = (id) =>
      id === a
        ? refused(429, "allowance-reached", null)
        : refused(429, "rate-limited", Number.MAX_SAFE_INTEGER);
    const slept: number[] = [];

    const report = await run({ sleep: async (ms) => void slept.push(ms) });

    expect(slept).toEqual([]);
    expect(report).toMatchObject({
      written: 0,
      held: [
        { path: "a.md", until: null },
        { path: "b.md", until: null },
      ],
    });
  });
});
