// Small talk (src/small-talk.ts): prompts that never need a recall, so none is asked.

import { describe, expect, it } from "vitest";
import { isSmallTalk } from "../src/small-talk.ts";

describe("small talk", () => {
  it("skips acknowledgements and go-aheads", () => {
    for (const text of [
      "ok",
      "OK!",
      "thanks",
      "Thank you.",
      "yes",
      "go ahead",
      "lgtm",
      "hi",
      "k",
    ]) {
      expect(isSmallTalk(text)).toBe(true);
    }
  });

  it("asks about anything with a subject", () => {
    for (const text of [
      "ok, rename the parse helper",
      "yes but use pnpm",
      "What did Ana prefer?",
      "thanks, now fix the build",
      "deploy",
    ]) {
      expect(isSmallTalk(text)).toBe(false);
    }
  });
});
