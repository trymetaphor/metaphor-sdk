// Small talk (src/small-talk.ts): prompts that never need a recall, so none is asked. And what a
// recall answer becomes (src/recall.ts). A plugin with its own copy of either runs the same cases.

import { describe, expect, it } from "vitest";
import { blockOf, linesOf, pick } from "../src/recall.ts";
import { isSmallTalk } from "../src/small-talk.ts";
import cases from "./recall-cases.json" with { type: "json" };

describe("small talk", () => {
  it("skips acknowledgements and go-aheads", () => {
    for (const text of cases.small_talk) expect(isSmallTalk(text), text).toBe(true);
  });

  it("asks about anything with a subject", () => {
    for (const text of cases.asked) expect(isSmallTalk(text), text).toBe(false);
  });
});

describe("a recall answer", () => {
  for (const { name, answer, block } of cases.answers) {
    it(`adds the lines it should: ${name}`, () => {
      const { lines } = pick(linesOf(answer), []);
      expect(lines.length === 0 ? null : blockOf(lines)).toBe(block);
    });
  }
});
