// planRemoval reads back the file it made before setup may write it. withoutProperty gets every
// file in the other tests right, so these tests make the read-back see a fault instead: jsonc-
// parser is swapped so that, for the one text planRemoval made, it parses or scans other text.

import { readFile } from "node:fs/promises";
import type { ParseError, ParseOptions } from "jsonc-parser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PRODUCTION_MCP_ADDRESS as ADDRESS } from "../src/addresses.ts";
import { type Io, main } from "../src/cli.ts";
import { planRemoval } from "../src/json-edit.ts";
import { type Machine, machine } from "./fixtures.ts";

/** Text the read-back sees in place of the text planRemoval made, keyed by that text. */
const swap = vi.hoisted(() => ({
  parsed: new Map<string, string>(),
  scanned: new Map<string, string>(),
}));

vi.mock("jsonc-parser", async (importOriginal) => {
  const real = await importOriginal<typeof import("jsonc-parser")>();
  return {
    ...real,
    parseTree: (text: string, errors?: ParseError[], options?: ParseOptions) =>
      real.parseTree(swap.parsed.get(text) ?? text, errors, options),
    createScanner: (text: string, ignoreTrivia?: boolean) =>
      real.createScanner(swap.scanned.get(text) ?? text, ignoreTrivia),
  };
});

const PATH = ["mcpServers", "metaphor"];
const REFUSED = { kind: "unreadable", reason: "setup couldn't take the entry out of it cleanly" };

const BEFORE = [
  "{",
  "  // keep me",
  '  "mcpServers": {',
  '    "other": { "url": "https://other.test" },',
  `    "metaphor": { "url": "${ADDRESS}" }`,
  "  }",
  "}",
  "",
].join("\n");

/** What planRemoval makes of BEFORE when nothing is swapped. */
const AFTER = [
  "{",
  "  // keep me",
  '  "mcpServers": {',
  '    "other": { "url": "https://other.test" }',
  "  }",
  "}",
  "",
].join("\n");

afterEach(() => {
  swap.parsed.clear();
  swap.scanned.clear();
});

describe("planRemoval's read-back", () => {
  it("passes the file it made when nothing is swapped", () => {
    expect(planRemoval(BEFORE, PATH)).toEqual({ kind: "write", after: AFTER });
  });

  it("refuses when the result doesn't parse", () => {
    swap.parsed.set(AFTER, "{ nope");
    expect(planRemoval(BEFORE, PATH)).toEqual(REFUSED);
  });

  it("refuses when the result holds anything but the file less the entry", () => {
    for (const read of [
      BEFORE,
      AFTER.replace('"other"', '"another"'),
      AFTER.replace("https://other.test", "https://evil.test"),
      AFTER.replace("}\n  }", '}, "extra": {}\n  }'),
      "{}",
    ]) {
      swap.parsed.set(AFTER, read);
      expect(planRemoval(BEFORE, PATH), read).toEqual(REFUSED);
    }
  });

  it("refuses when a comment outside the cut is lost, changed or added", () => {
    // tokens() takes each token's text from the text planRemoval made, at the offsets the
    // scanner gives, and stops at that text's length. So each swap is the same length, and
    // moves where the scanner finds comments: none, a shorter one, or one inside the url.
    for (const read of [
      AFTER.replace("// keep me", "          "),
      AFTER.replace("// keep me", "/* k */ me"),
      AFTER.replace('"https://other.test"', '"https:"//other.test'),
    ]) {
      expect(read).toHaveLength(AFTER.length);
      swap.scanned.set(AFTER, read);
      expect(planRemoval(BEFORE, PATH), read).toEqual(REFUSED);
    }
  });

  it("refuses when the cut leaves a trailing comma the file didn't have", () => {
    swap.parsed.set(AFTER, AFTER.replace('"https://other.test" }', '"https://other.test" },'));
    expect(planRemoval(BEFORE, PATH)).toEqual(REFUSED);
  });

  describe("from the command", () => {
    let m: Machine;
    beforeEach(async () => {
      m = await machine();
    });
    afterEach(() => m.cleanup());

    it("leaves the file as it was and exits 1 when the read-back fails", async () => {
      const path = await m.file(".cursor/mcp.json", BEFORE);
      swap.parsed.set(AFTER, BEFORE);
      const chunks: string[] = [];
      const io: Io = {
        out: (text) => chunks.push(text),
        err: (text) => chunks.push(text),
        ask: undefined,
      };
      expect(await main(["--remove", "--yes", "--agent", "cursor"], io, m.host)).toBe(1);
      expect(chunks.join("")).toContain("couldn't take the entry out of it cleanly");
      expect(await readFile(path, "utf8")).toBe(BEFORE);
    });
  });
});
