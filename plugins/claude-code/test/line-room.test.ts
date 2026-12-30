// A recalled line too long for the block's room is cut short, never skipped: it may be the newer of
// two, and the agent would then get the older one alone.

import { describe, expect, it } from "vitest";
import { cutLine, fitLines, SHORTEST_LINE } from "../src/line-room.ts";
import { blockOf, MAX_INJECTED_CHARS, pick } from "../src/recall.ts";

const NEW_TIME = " (2026-12-29T06:46:00.000Z)";
const NEW_SOURCE = ` [from personal: ${"b".repeat(32)}]`;
const OLDER = `- The depot opens at seven. (2026-12-01T06:46:00.000Z) [from ${"a".repeat(32)}]`;
const newer = (words: number): string =>
  `- The depot opens at nine from now on. ${"The drivers asked for it. ".repeat(words)}`.trimEnd() +
  NEW_TIME +
  NEW_SOURCE;

describe("the lines a prompt's block holds", () => {
  it.each([
    ["newer first", [newer(100), OLDER]],
    ["older first", [OLDER, newer(100)]],
  ])("keep the newer of two that is too long for the block: %s", (_, raw) => {
    const { lines, hashes } = pick(raw, []);
    expect([lines.length, hashes.length]).toEqual([2, 2]);
    expect(lines).toContain(OLDER);
    const cut = lines.find((line) => line.startsWith("- The depot opens at nine"));
    expect(cut?.endsWith(`…${NEW_TIME}${NEW_SOURCE}`)).toBe(true);
    expect(blockOf(lines).length).toBeLessThanOrEqual(MAX_INJECTED_CHARS);
  });

  it("aren't added again once one was shown cut short", () => {
    const { hashes } = pick([newer(100)], []);
    expect(pick([newer(100)], hashes).lines).toEqual([]);
  });

  it("count only what was shown as shown", () => {
    const raw = Array.from({ length: 30 }, (_, n) => `- Fact ${n}: ${"x".repeat(300)}`);
    const { lines, hashes } = pick(raw, []);
    expect(lines.length).toBeLessThan(30);
    expect(hashes).toHaveLength(lines.length);
    expect(pick(raw, hashes).lines[0]).toMatch(new RegExp(`^- Fact ${lines.length}:`));
  });
});

describe("fitting lines in a room", () => {
  it("leaves lines that fit as they are", () => {
    expect(fitLines(["- a", "- bb"], 9)).toEqual(["- a", "- bb"]);
  });

  it("cuts only the long ones, to one length, and uses the room", () => {
    const fitted = fitLines(["- short", `- ${"a".repeat(900)}`, `- ${"b".repeat(700)}`], 1000);
    expect(fitted.map((line) => line.length)).toEqual([7, 495, 495]);
  });

  it("drops lines from the end rather than cut any under the shortest", () => {
    const lines = Array.from({ length: 10 }, () => `- ${"x".repeat(500)}`);
    const fitted = fitLines(lines, 1000);
    expect(fitted).toHaveLength(4);
    expect(Math.min(...fitted.map((line) => line.length))).toBeGreaterThanOrEqual(SHORTEST_LINE);
    expect(fitLines(lines, 100)).toEqual([]);
  });
});

describe("cutting a line", () => {
  it("never leaves half a character", () => {
    for (let limit = 200; limit < 210; limit += 1) {
      const cut = cutLine(`- ${"🚚".repeat(300)}`, limit);
      expect(cut.isWellFormed()).toBe(true);
      expect(cut.length).toBeLessThanOrEqual(limit);
    }
  });

  it("gives up a source too long to leave room for the words", () => {
    const ids = Array.from({ length: 10 }, () => "c".repeat(32)).join(", ");
    const cut = cutLine(`- The depot opens at nine. ${"x".repeat(400)} [from ${ids}]`, 200);
    expect(cut).toHaveLength(200);
    expect(cut.startsWith("- The depot opens at nine.")).toBe(true);
  });
});
