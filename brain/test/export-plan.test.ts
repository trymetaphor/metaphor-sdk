// How an export file is read and laid out as a folder: which memories go back to a file,
// which go in the log, and which paths are refused because the server's word isn't trusted.

import { describe, expect, it } from "vitest";
import {
  type ExportedMemory,
  ExportFileError,
  exportPathRefusal,
  planExport,
  readExport,
} from "../src/export-plan.ts";
import { baseIdOf, memoriesOf } from "../src/memories.ts";

let next = 0;
function memory(content: string, fields: Partial<ExportedMemory> = {}): ExportedMemory {
  next++;
  return {
    line: next,
    space: 1,
    id: `m${String(next).padStart(4, "0")}`,
    content,
    source: { name: "brain", id: `s-${next}` },
    at: "2026-12-01T10:00:00Z",
    ...fields,
  };
}

/** A file's memories as an import writes them. */
function imported(path: string, text: string, authors: string[] = [], at = "2026-12-01T10:00:00Z") {
  return memoriesOf({ path, text, authors }).map((content, n) =>
    memory(content, {
      source: { name: "brain", id: `${baseIdOf(path, n + 1)}@0123456789abcdef` },
      at,
    }),
  );
}

const lines = (...values: unknown[]) => values.map((value) => JSON.stringify(value));
const head = { type: "project", id: "p1", name: "Acme", exported_at: "2026-12-10T09:00:00Z" };

describe("readExport", () => {
  it("reads a project's export, keeping memory lines and nothing else", () => {
    const file = readExport(
      lines(
        head,
        {
          type: "memory",
          space: 1,
          id: "a",
          content: "Alpha",
          source: null,
          at: "2026-12-01T00:00:00Z",
        },
        { type: "end", complete: true, spaces: 1, memories: 1, erased_since: 0 },
      ),
    );
    expect(file).toMatchObject({ exportedAt: head.exported_at, complete: true, reason: null });
    expect(file.memories.map((each) => each.content)).toEqual(["Alpha"]);
  });

  it("reads an account's export and leaves out the account's own lines", () => {
    const file = readExport(
      lines(
        {
          type: "account",
          name: "Ana",
          email: "ana@example.com",
          exported_at: "2026-12-10T09:00:00Z",
        },
        { type: "business", name: "Acme", role: "owner" },
        { type: "space", space: 1, project: null },
        {
          type: "memory",
          space: 1,
          id: "a",
          content: "Alpha",
          source: null,
          at: "2026-12-01T00:00:00Z",
        },
        { type: "end", complete: true },
      ),
    );
    expect(file.memories).toHaveLength(1);
    expect(JSON.stringify(file)).not.toContain("ana@example.com");
  });

  it("reads an account's export that holds calls, and leaves them out", () => {
    const at = "2026-12-25T06:00:00.000Z";
    const file = readExport(
      lines(
        { type: "account", exported_at: at },
        { type: "space", space: 1, project: null },
        { type: "memory", space: 1, id: "a", content: "Alpha", source: null, at },
        {
          type: "request",
          space: 1,
          id: "b",
          at,
          kind: "save",
          result: "worked",
          reason: null,
          ms: 12,
          tokens: 9,
          sender: { type: "playground" },
        },
        { type: "end", complete: true, spaces: 1, memories: 1, requests: 1, erased_since: 0 },
      ),
    );
    expect(file).toMatchObject({ complete: true, reason: null });
    expect(file.memories.map((each) => each.content)).toEqual(["Alpha"]);
  });

  it("says a file with no last line was cut off", () => {
    const file = readExport(lines(head));
    expect(file).toMatchObject({ complete: false, reason: "cut-off" });
  });

  it("explains a downloaded 429 from the one-export-a-minute limit", () => {
    const refusal = {
      error: {
        code: "rate-limited",
        message: "Your business exported a project under a minute ago",
      },
      limit: "exports-per-minute",
    };
    expect(() => readExport(lines(refusal))).toThrow(/an export a minute|one a minute/);
    expect(() => readExport(lines(refusal))).toThrow(ExportFileError);
  });

  it("names the line, never what it holds, when a line is wrong", () => {
    const secret = "the launch is on 3 March";
    const bad = lines(head, {
      type: "memory",
      space: 1,
      id: "a",
      content: 7,
      source: secret,
      at: "x",
    });
    expect(() => readExport(bad)).toThrow(/Line 2/);
    try {
      readExport(bad);
    } catch (error) {
      expect(String(error)).not.toContain(secret);
    }
    expect(() => readExport([JSON.stringify(head), `{"content":"${secret}"`])).toThrow(
      /Line 2 is not JSON/,
    );
  });
});

describe("exportPathRefusal", () => {
  it.each([
    ["docs/a.md", null],
    ["CLAUDE.md", null],
    ["notes/..hidden.md", null],
    ["/etc/passwd", "an absolute path"],
    ["C:/x.md", "an absolute path"],
    ["../x.md", "a path that isn't plain"],
    ["docs/../../x.md", "a path that isn't plain"],
    ["docs//x.md", "a path that isn't plain"],
    ["./x.md", "a path that isn't plain"],
    ["docs\\x.md", "a path with a backslash"],
    [".git/hooks/pre-commit", "a path git or the export keeps"],
    ["sub/.GIT/config", "a path git or the export keeps"],
    [".gitattributes", "a path git or the export keeps"],
    ["a/.gitignore", "a path git or the export keeps"],
    [".metaphor/brain-export.json", "a path git or the export keeps"],
    ["memories/brain/2026-12.md", "a path in the log's folder"],
    ["Memories/x.md", "a path in the log's folder"],
    ["a\u200c.md", "a path with a control character"],
    [`${"x".repeat(256)}.md`, "a name over 255 bytes"],
  ])("%s", (path, reason) => {
    expect(exportPathRefusal(path)).toBe(reason);
  });
});

describe("planExport", () => {
  it("puts a file back at its path, without its header lines", () => {
    const plan = planExport(imported("docs/a.md", "# A\n\nAlpha.\n", ["Ana Lopez"]));
    expect(plan.files).toEqual(new Map([["docs/a.md", "# A\n\nAlpha.\n"]]));
    expect(plan).toMatchObject({ rebuilt: 1, logged: 0 });
  });

  it("joins a split file's parts in order, dropping the title each part repeats", () => {
    const section = (n: number) => `## Part ${n}\n\n${"word ".repeat(3000)}\n\n`;
    const text = `# Big\n\n${[1, 2, 3, 4, 5, 6, 7].map(section).join("")}`;
    const parts = imported("big.md", text, ["Sam Okafor"]);
    expect(parts.length).toBeGreaterThan(2);
    const plan = planExport(parts.reverse());
    expect(plan.files.get("big.md")).toBe(text);
  });

  it("joins a split file with no title", () => {
    const text = `${"line of words\n".repeat(5000)}`;
    const plan = planExport(imported("plain.md", text));
    expect(plan.files.get("plain.md")).toBe(text);
  });

  it("keeps a split file that is missing a part in the log, whole", () => {
    const text = `# Big\n\n${"word ".repeat(20000)}`;
    const parts = imported("big.md", text);
    const plan = planExport(parts.slice(1));
    expect(plan.files.has("big.md")).toBe(false);
    expect(plan.refused).toEqual(
      new Map([["a split file missing a part or not joining back", parts.length - 1]]),
    );
    expect([...plan.files.values()].join("")).toContain(parts[1]?.content);
  });

  it("gives a path to a file's newest version and keeps the older in the log", () => {
    const old = imported("a.md", "Old.\n", [], "2026-11-01T00:00:00Z");
    const now = imported("a.md", "New.\n", [], "2026-12-01T00:00:00Z").map((each) => ({
      ...each,
      source: { name: "brain", id: `${baseIdOf("a.md")}@fedcba9876543210` },
    }));
    const plan = planExport([...now, ...old]);
    expect(plan.files.get("a.md")).toBe("New.\n");
    expect(plan.files.get("memories/brain/2026-11.md")).toContain("Old.");
  });

  // Paths that climb out are joined, so tooling/checks/package-edges.test.ts doesn't read them as
  // a path from this package to another.
  it.each([
    ["..", "..", "outside.md"].join("/"),
    "/tmp/outside.md",
    ".git/hooks/post-commit",
    "memories/brain/2026-12.md",
  ])("never writes %s, and keeps the memory in the log", (path) => {
    const content = `File: ${path}\n\nPlanted.\n`;
    const plan = planExport([memory(content)]);
    expect([...plan.files.keys()]).toEqual(["memories/brain/2026-12.md"]);
    expect(plan.files.get("memories/brain/2026-12.md")).toContain(content);
    expect(plan.logged).toBe(1);
  });

  it("never lets two paths that differ only in case or Unicode form take one file", () => {
    const plan = planExport([
      ...imported("Readme.md", "One.\n", [], "2026-12-02T00:00:00Z"),
      ...imported("README.md", "Two.\n", [], "2026-12-01T00:00:00Z"),
      ...imported("caf\u00e9.md", "Three.\n", [], "2026-12-02T00:00:00Z"),
      ...imported("cafe\u0301.md", "Four.\n", [], "2026-12-01T00:00:00Z"),
      ...imported("x.md", "Five.\n", [], "2026-12-02T00:00:00Z"),
      ...imported("x.md/y.md", "Six.\n", [], "2026-12-01T00:00:00Z"),
    ]);
    expect([...plan.files.keys()].filter((path) => !path.startsWith("memories/")).sort()).toEqual([
      "Readme.md",
      "caf\u00e9.md",
      "x.md",
    ]);
    expect(plan.logged).toBe(3);
  });

  it("writes every other memory in its source's log by month, newest first, with time and agent", () => {
    const plan = planExport([
      memory("Older.", { at: "2026-12-01T08:00:00Z" }),
      memory("Newer.", { at: "2026-12-03T09:30:00Z", agent: "client-7f3a" }),
      memory("November.", { at: "2026-11-30T23:59:00Z" }),
      memory("No source.", { source: null }),
      memory("Odd source.", { source: { name: ["..", "..", "x"].join("/"), id: "1" } }),
    ]);
    expect(plan.files.get("memories/brain/2026-12.md")).toBe(
      "## 2026-12-03 09:30 UTC\n\nWritten by agent client-7f3a\n\nNewer.\n\n## 2026-12-01 08:00 UTC\n\nOlder.\n",
    );
    expect(plan.files.get("memories/brain/2026-11.md")).toBe(
      "## 2026-11-30 23:59 UTC\n\nNovember.\n",
    );
    expect(plan.files.has("memories/_none/2026-12.md")).toBe(true);
    expect(plan.files.has("memories/_other/2026-12.md")).toBe(true);
  });
});

// Found by /interrogate: each of these failed before its fix.
describe("what an adversary sent", () => {
  it("refuses a path macOS folds into the log's folder or onto another file", () => {
    expect(exportPathRefusal("memorieſ/_none/2025-01.md")).toBe("a path in the log's folder");
    const plan = planExport([
      ...imported("notes/σ.md", "One.\n"),
      ...imported("notes/ς.md", "Two.\n", [], "2026-11-01T10:00:00Z"),
      ...imported("a/ﬀ.md", "Three.\n"),
      ...imported("a/ff.md", "Four.\n", [], "2026-11-01T10:00:00Z"),
    ]);
    expect([...plan.files.keys()].filter((path) => !path.startsWith("memories/"))).toEqual([
      "notes/σ.md",
      "a/ﬀ.md",
    ]);
    expect(plan.refused.get("a path another file takes")).toBe(2);
  });

  it("refuses a path too long for the folder it goes in, counted in bytes", () => {
    const path = Array.from({ length: 8 }, () => `x${"薪".repeat(40)}`).join("/");
    expect(path.length).toBeLessThan(1024);
    const plan = planExport(imported(path, "Pay.\n"), 900);
    expect(plan.rebuilt).toBe(0);
    expect(plan.refused.get("a path too long for the folder")).toBe(1);
  });

  it("rebuilds a file whose own name ends like a part of a split file", () => {
    for (const path of ["notes (part 1 of 2)", "x (part 2 of 2)"]) {
      const plan = planExport(imported(path, "Whole.\n"));
      expect(plan.files.get(path)).toBe("Whole.\n");
    }
  });

  it("refuses a line of a kind an export doesn't write, and a refusal after the first line", () => {
    const end = { type: "end", complete: true };
    expect(() => readExport(lines(head, { error: { code: "rate-limited" } }, end))).toThrow(
      /Line 2 is not an export line/,
    );
    expect(() => readExport(lines(head, { type: "note", content: "x" }, end))).toThrow(
      /Line 2 is not an export line/,
    );
    const account = { type: "account", exported_at: "2026-12-10T09:00:00Z" };
    const kept = readExport(
      lines(
        account,
        { type: "business" },
        { type: "sign_in_event" },
        { type: "sign_in_events_end" },
        { type: "space", space: 1 },
        { type: "waiting", space: 1, id: "w1", content: "The club meets on Mondays." },
        end,
      ),
    );
    expect(kept.memories).toEqual([]);
  });

  it("reads a file that begins with a byte order mark", () => {
    const [first = "", ...rest] = lines(head, { type: "end", complete: true });
    expect(readExport([`﻿${first}`, ...rest]).complete).toBe(true);
  });

  it("refuses a memory whose space isn't a positive whole number or whose time isn't a time", () => {
    const end = { type: "end", complete: true };
    const line = {
      type: "memory",
      space: 1,
      id: "a",
      content: "x",
      source: null,
      at: "2026-12-01T00:00:00Z",
    };
    for (const wrong of [{ space: -1 }, { space: 1.5 }, { space: 0 }, { at: "not a time" }]) {
      expect(() => readExport(lines(head, { ...line, ...wrong }, end))).toThrow(
        /Line 2 is not a memory/,
      );
    }
  });

  it("makes the same folder whatever order the memories come in", () => {
    const a = imported("f.md", "A\n");
    const b = imported("f.md", "B\n").map((m) => ({ ...m, space: 2, id: a[0]?.id ?? "" }));
    const one = planExport([...a, ...b]).files;
    const two = planExport([...b, ...a]).files;
    expect([...two]).toEqual([...one]);
  });

  it("files a memory under the month its UTC time falls in", () => {
    const plan = planExport([memory("Late.", { at: "2026-12-01T00:30:00+05:00" })]);
    expect([...plan.files.keys()]).toEqual(["memories/brain/2026-11.md"]);
  });
});
