// The plugin's skills: the memory skill carries the person's rules word for word, and names the
// words recall's context starts with, so the model can tell recalled lines when it sees them.

import { readFileSync } from "node:fs";
import { RULE_LIST } from "@metaphorlabs/mcp/rules";
import { describe, expect, it } from "vitest";
import { BRIEF_NOTE } from "../src/brief.ts";
import { CARRIED_NOTE, PROMPT_NOTE } from "../src/recall.ts";

const skill = (name: string): string =>
  readFileSync(new URL(`../skills/${name}/SKILL.md`, import.meta.url), "utf8");

const OPENING = "Recalled from the person's Metaphor memory";

describe("skills/metaphor-memory", () => {
  const text = skill("metaphor-memory");

  it("ends with the person's rules, word for word", () => {
    expect(text.endsWith(`\n\n${RULE_LIST}\n`)).toBe(true);
  });

  it("is for the model to read, not a command for the person", () => {
    expect(text).toMatch(/^---\n[\s\S]*\nuser-invocable: false\n[\s\S]*?---\n/);
  });

  it("names the words every recalled block starts with", () => {
    expect(text).toContain(OPENING);
    for (const note of [BRIEF_NOTE, CARRIED_NOTE, PROMPT_NOTE])
      expect(note.startsWith(OPENING)).toBe(true);
  });
});

describe("skills/capture", () => {
  it("never tells the model to turn capture or recall on", () => {
    expect(skill("capture")).toContain("never turn capture or recall on");
  });
});
