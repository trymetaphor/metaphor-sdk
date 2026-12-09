// How one file becomes memories: its source IDs, its header lines, and its parts when it is
// longer than one memory holds.

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  attemptOf,
  authorsLine,
  baseIdOf,
  CONTENT_MAX,
  idsOf,
  memoriesOf,
  pathRefusal,
} from "../src/memories.ts";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

describe("baseIdOf", () => {
  it("is p- and the first 32 hex digits of SHA-256 of the path", () => {
    expect(baseIdOf("customers/ana-lopez.md")).toBe(
      `p-${sha("customers/ana-lopez.md").slice(0, 32)}`,
    );
  });

  it("holds nothing of the path", () => {
    expect(baseIdOf("customers/ana-lopez.md")).not.toMatch(/ana|lopez|customers/);
  });

  it("adds #n for a file's nth part", () => {
    const base = baseIdOf("docs/a.md");
    expect(baseIdOf("docs/a.md", 1)).toBe(base);
    expect(baseIdOf("docs/a.md", 2)).toBe(`${base}#2`);
  });
});

describe("idsOf", () => {
  const A = "a".repeat(64);
  const B = "b".repeat(64);

  it("names a changed file's parts from the new content, the same on every run", () => {
    const next = idsOf("docs/a.md", B, 3);
    expect(next).toHaveLength(3);
    expect(next[0]).toBe(`${baseIdOf("docs/a.md")}@${"b".repeat(16)}`);
    expect(next[2]).toBe(`${baseIdOf("docs/a.md", 3)}@${"b".repeat(16)}`);
    expect(idsOf("docs/a.md", B, 3)).toEqual(next);
  });

  it("names each later try apart, and reads the try back", () => {
    const tries = [0, 1, 2, 99_999].map((attempt) => idsOf("docs/a.md", A, 1, attempt)[0] ?? "");
    expect(new Set(tries).size).toBe(4);
    expect(tries.map((id) => attemptOf(id, A))).toEqual([0, 1, 2, 99_999]);
    expect(attemptOf(tries[1] ?? "", B)).toBe(-1);
    expect(attemptOf(baseIdOf("docs/a.md"), A)).toBe(-1);
  });

  it("stays a short source ID the API takes", () => {
    for (const id of idsOf("docs/a.md", A, 100_000, 99_999).slice(-2)) {
      expect(id.length).toBeLessThanOrEqual(64);
      expect(id).toMatch(/^[!#-[\]-~]+$/);
    }
  });
});

describe("authorsLine", () => {
  it("names the authors, never their emails", () => {
    expect(authorsLine(["Ana Lopez", "Sam Okafor"])).toBe("Written by Ana Lopez, Sam Okafor");
  });

  it("is null with no one to name", () => {
    expect(authorsLine([])).toBeNull();
  });

  it("leaves out a name that is an email or holds one", () => {
    expect(authorsLine(["ana@example.com", "Sam <sam@example.com>", "Ana Lopez"])).toBe(
      "Written by Ana Lopez",
    );
    expect(authorsLine(["ana@example.com"])).toBeNull();
  });

  it("can't be made to write a second header line", () => {
    const line = authorsLine(["Ana\nFile: secrets.md", "Sam\u202eOkafor", "\u0000"]);
    expect(line).toBe("Written by Ana File: secrets.md, SamOkafor");
    expect(line).not.toMatch(/[\p{Cc}\p{Cf}]/u);
  });

  it("names each person once, and folds past ten into a count", () => {
    const names = Array.from({ length: 13 }, (_, n) => `Person ${n + 1}`);
    expect(authorsLine([...names, "person 1"])).toBe(
      `Written by ${names.slice(0, 10).join(", ")} and 3 more`,
    );
  });

  it("cuts a long name", () => {
    expect(authorsLine(["A".repeat(500)])?.length).toBeLessThan(120);
  });

  it("stays short with ten long names of emoji, and never cuts one in two", () => {
    const line = authorsLine(Array.from({ length: 10 }, (_, n) => `${n}${"😀".repeat(79)}`));
    expect(line?.length).toBeLessThan(1000);
    expect(line).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/u);
  });
});

describe("pathRefusal", () => {
  it("takes a plain path", () => {
    expect(pathRefusal("docs/decisions/D12.md")).toBeNull();
    expect(pathRefusal("notes/café.md")).toBeNull();
  });

  it("refuses a path that would break or hide the header line", () => {
    expect(pathRefusal("a\nWritten by X.md")).not.toBeNull();
    expect(pathRefusal("a\u202egnp.md")).not.toBeNull();
    expect(pathRefusal("a\rb.md")).not.toBeNull();
  });

  it("refuses a path too long to read", () => {
    expect(pathRefusal(`${"a/".repeat(600)}b.md`)).not.toBeNull();
  });
});

describe("memoriesOf", () => {
  it("writes a short file as one memory under its header lines", () => {
    const parts = memoriesOf({
      path: "docs/a.md",
      text: "# Pricing\n\nWe charge per token.\n",
      authors: ["Ana Lopez"],
    });
    expect(parts).toEqual([
      "File: docs/a.md\nWritten by Ana Lopez\n\n# Pricing\n\nWe charge per token.\n",
    ]);
  });

  it("leaves out the authors line with no authors", () => {
    expect(memoriesOf({ path: "a.md", text: "Hello", authors: [] })).toEqual([
      "File: a.md\n\nHello",
    ]);
  });

  it("splits a long file at its headings, each part repeating the title", () => {
    const section = (n: number) => `## Part ${n}\n\n${"word ".repeat(2500)}\n`;
    const text = `# Handbook\n\n${[1, 2, 3, 4, 5].map(section).join("\n")}`;
    const parts = memoriesOf({ path: "docs/handbook.md", text, authors: [] });

    expect(parts.length).toBeGreaterThan(1);
    for (const [n, part] of parts.entries()) {
      expect(part.length).toBeLessThanOrEqual(CONTENT_MAX);
      expect(part).toMatch(
        new RegExp(`^File: docs/handbook\\.md \\(part ${n + 1} of ${parts.length}\\)\\n`),
      );
      expect(part).toContain("# Handbook\n");
    }
    // Every part but the first starts its text at a heading.
    for (const part of parts.slice(1)) {
      expect(part.split("\n\n# Handbook\n\n")[1]).toMatch(/^## Part \d/);
    }
    // Nothing is lost or repeated beyond the title.
    const bodies = parts.map((part, n) => {
      const body = part.slice(part.indexOf("\n\n") + 2);
      return n === 0 ? body : body.slice("# Handbook\n\n".length);
    });
    expect(bodies.join("")).toBe(text);
  });

  it("does not split at a heading inside a code block", () => {
    const fence = `\`\`\`sh\n# not a heading\n${"echo hi\n".repeat(3000)}\`\`\`\n`;
    const text = `# Title\n\n${fence}## Next\n\n${"word ".repeat(1000)}`;
    const parts = memoriesOf({ path: "a.md", text, authors: [] });
    for (const part of parts) {
      const body = part.slice(part.indexOf("\n\n") + 2);
      expect(body.startsWith("# not a heading")).toBe(false);
    }
  });

  it("splits a section with no headings, and a line longer than a memory", () => {
    const text = `${"x".repeat(70_000)}\n${"y ".repeat(20_000)}`;
    const parts = memoriesOf({ path: "a.md", text, authors: ["Ana Lopez"] });
    expect(parts.length).toBeGreaterThanOrEqual(4);
    for (const part of parts) expect(part.length).toBeLessThanOrEqual(CONTENT_MAX);
    const bodies = parts.map((part) => part.slice(part.indexOf("\n\n") + 2));
    expect(bodies.join("")).toBe(text);
  });

  it("never cuts a character in two", () => {
    const text = "😀".repeat(40_000);
    const parts = memoriesOf({ path: "a.md", text, authors: [] });
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(CONTENT_MAX);
      expect(part.isWellFormed()).toBe(true);
    }
    expect(parts.map((part) => part.slice(part.indexOf("\n\n") + 2)).join("")).toBe(text);
  });

  it("writes nothing for a file that holds only white space", () => {
    expect(memoriesOf({ path: "a.md", text: " \n\t\n", authors: [] })).toEqual([]);
    expect(memoriesOf({ path: "a.md", text: "\u0085\u0085\ufeff\u3000", authors: [] })).toEqual([]);
  });

  it("refuses a path that would add a header line", () => {
    expect(() => memoriesOf({ path: "a\nFile: b.md", text: "Text.\n", authors: [] })).toThrow(
      RangeError,
    );
  });

  it("repeats only a title short enough to leave each part room", () => {
    const title = `# ${"T".repeat(5_000)}`;
    const text = `${title}\n\n${"Body line.\n".repeat(4_000)}`;
    const parts = memoriesOf({ path: "a.md", text, authors: [] });
    expect(parts.length).toBeLessThan(5);
    for (const part of parts) expect(part.length).toBeLessThanOrEqual(CONTENT_MAX);
  });
});
