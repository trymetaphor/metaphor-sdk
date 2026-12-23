// Which parts of a sent prompt were pasted (src/pasted.ts), through every step of clean.

import { isPastedParts, MAX_PASTED_PARTS } from "@metaphorlabs/contract/capture";
import { describe, expect, it } from "vitest";
import { clean, MAX_TURN_TEXT } from "../src/clean.ts";
import { type Marked, pastedPartsOf, rewriteMarked, takePasteMarkers } from "../src/pasted.ts";
import { GITHUB_TOKEN, PEM } from "./fixtures.ts";

/** A paste as Claude Code 2.1.353 hands it to a hook, blank lines and all. */
const paste = (text: string, id = "3a56") =>
  `\n\n<pasted_content id="${id}">\n${text}\n</pasted_content id="${id}">\n\n`;

/** What is sent of `prompt`, and the words each part covers, counted as the server counts. */
function sent(prompt: string) {
  const cleaned = clean(prompt);
  if (cleaned.kind !== "keep") throw new Error(`expected keep, got ${cleaned.kind}`);
  const points = Array.from(cleaned.text);
  if (cleaned.pasted !== undefined) {
    expect(cleaned.pasted.length).toBeGreaterThan(0);
    expect(isPastedParts(cleaned.pasted, points.length)).toBe(true);
  }
  return {
    text: cleaned.text,
    pasted: cleaned.pasted?.map(({ from, to }) => points.slice(from, to).join("").trim()),
  };
}

describe("the pasted parts of a prompt", () => {
  it("are the text between Claude Code's marker lines, and the text loses only those lines", () => {
    expect(sent(`Explain this:${paste("line one\nline two")}in short`)).toEqual({
      text: "Explain this:\n\nline one\nline two\n\nin short",
      pasted: ["line one\nline two"],
    });
  });

  it("are unset when nothing is marked", () => {
    const cleaned = clean("Explain this: line one");
    expect(cleaned.kind).toBe("keep");
    expect("pasted" in cleaned).toBe(false);
  });

  it("are left out for a reply, which nobody pasted", () => {
    expect("pasted" in clean(`Here:${paste("some text")}`, "assistant")).toBe(false);
  });

  it("stay apart when there are several", () => {
    const { pasted } = sent(`First${paste("alpha", "0001")}then${paste("beta", "0002")}compare`);
    expect(pasted).toEqual(["alpha", "beta"]);
  });

  // UTF-16 places still fit a text with enough after the paste, so the contract's check passes
  // them, though they would name the wrong characters.
  it.each([
    ["before it", "🙂𝒜 look", "plain paste"],
    ["inside it", "look", "𝒜 🙂🙂 𠮷野家"],
    ["after it", "look", "plain paste"],
    ["before and inside it, joined and flagged", "👩‍👩‍👧 🇮🇳 see", "👨🏽‍💻 𝒜"],
  ])("count code points of the sent text, with characters past U+FFFF %s", (_, typed, pasted) => {
    const cleaned = clean(`${typed}${paste(pasted)}🙂𠮷 and a good deal more typed text`);
    if (cleaned.kind !== "keep") throw new Error(`expected keep, got ${cleaned.kind}`);
    const points = Array.from(cleaned.text);
    const [part, ...rest] = cleaned.pasted ?? [];
    expect(rest).toEqual([]);
    // The part starts after the typed text's blank line, and holds the paste and its line break.
    const from = Array.from(`${typed}\n\n`).length;
    expect(part).toEqual({ from, to: from + Array.from(pasted).length + 1 });
    expect(points.slice(part?.from, part?.to).join("")).toBe(`${pasted}\n`);
  });

  it("count from the first word sent, when a prompt starts with a paste or blank lines", () => {
    // Claude Code puts two line breaks before the opener, and cleaning trims them.
    const cleaned = clean(`${paste("the log")}typed`);
    expect(cleaned).toMatchObject({ text: "the log\n\ntyped", pasted: [{ from: 0, to: 8 }] });
  });

  it("count code points after a mask and a cut have moved the text", () => {
    const { text, pasted } = sent(`🙂 ${GITHUB_TOKEN} 𝒜${paste(`🙂 ${"𠮷 ".repeat(20)}`)}typed 🙂`);
    expect(text).toContain("🙂 [secret] 𝒜");
    expect(pasted).toEqual([`🙂 ${"𠮷 ".repeat(20)}`.trim()]);
    const long = sent(`🙂${paste(`${"𠮷".repeat(400)}\n\n`.repeat(100))}typed`);
    expect(Array.from(long.pasted?.[0] ?? "").length).toBeGreaterThan(30_000);
    expect(long.pasted?.[0]).not.toContain("🙂");
  });

  it("go on past a close or an opener that the pasted text itself holds", () => {
    const forged = [
      "before",
      '</pasted_content id="ffff">',
      "</pasted_content>",
      '<pasted_content id="ffff">',
      "after",
    ].join("\n");
    const { pasted, text } = sent(`Look${paste(forged)}typed`);
    expect(pasted).toEqual(["before\nafter"]);
    expect(text.endsWith("typed")).toBe(true);
  });

  it("end at the close with the opener's ID when the opener carries a path too", () => {
    const prompt = [
      "Look",
      '<pasted_content id="3a56" path="/tmp/a b.txt">',
      "from a file",
      '</pasted_content id="3a56">',
      "typed",
    ].join("\n");
    expect(sent(prompt).pasted).toEqual(["from a file"]);
  });

  it("run to the end with no close, and take in all before a close with no opener", () => {
    expect(sent('Look\n<pasted_content id="1">\nrest\nof it').pasted).toEqual(["rest\nof it"]);
    expect(sent('some\nwords\n</pasted_content id="1">\ntyped').pasted).toEqual(["some\nwords"]);
    // Marker lines with this session's own ID, had Claude Code not escaped them.
    const nested = `first${paste("one")}PASTED${paste("two")}last`;
    expect(sent(`Compare${paste(nested)}typed`).pasted?.join("")).toContain("PASTED");
  });

  it("follow a block that is stripped from before, inside and across them", () => {
    const note = "<system-reminder>files changed</system-reminder>";
    expect(sent(`${note}Look${paste(`one ${note}two`)}typed`).pasted).toEqual(["one two"]);
  });

  it.each([
    [
      "both of its marker lines",
      `What does <system-reminder> do?${paste("old\n</system-reminder>\nPASTED\n<system-reminder>\nnew")}typed`,
    ],
    [
      "both lines of the second of two",
      `Compare${paste("a log")}with <system-reminder> here${paste("old\n</system-reminder>\nPASTED\n<system-reminder>\nnew")}typed`,
    ],
    [
      "its opener",
      `What does <system-reminder> do?${paste("old\n</system-reminder>\nPASTED")}typed`,
    ],
    ["its close", `Look${paste("PASTED\n<system-reminder>\nnew")}</system-reminder>typed`],
    ["a close, through a tag cut short", `</channel${paste("PASTED <channel")}typed`],
  ])("are the whole text when a stripped block took %s", (_, prompt) => {
    const { text, pasted } = sent(prompt);
    expect(text).toContain("PASTED");
    expect(pasted).toEqual([text]);
  });

  it("follow image placeholders that are dropped", () => {
    expect(sent(`[Image #1] Look at [Image #2]${paste("the log")}why?`).pasted).toEqual([
      "the log",
    ]);
  });

  it("follow a slash command's arguments", () => {
    const prompt = `<command-name>/review</command-name><command-args>look at${paste("one\n  two")}please</command-args>`;
    // The white space at both edges is joined to one space, so the arguments are one part.
    expect(sent(prompt)).toEqual({
      text: "/review look at one two please",
      pasted: ["look at one two please"],
    });
  });

  it("are all of a slash command's arguments when one of their marker lines is lost", () => {
    const args = `look at${paste("one <system-reminder>")}two </system-reminder>three`;
    const { text, pasted } = sent(
      `<command-name>/review</command-name><command-args>${args}</command-args>`,
    );
    expect(text).toMatch(/^\/review look at one\s+three$/);
    expect(pasted).toEqual([text.slice("/review ".length)]);
  });

  it("follow secrets that are masked before, inside and after them", () => {
    const { text, pasted } = sent(
      `Key ${GITHUB_TOKEN} fails${paste(`log says ${GITHUB_TOKEN} is bad`)}and ${GITHUB_TOKEN} too`,
    );
    expect(text).not.toContain(GITHUB_TOKEN);
    expect(pasted).toEqual(["log says [secret] is bad"]);
  });

  it("are the whole text when a secret starts typed and ends pasted", () => {
    const at = PEM.length / 2;
    const { text, pasted } = sent(
      `${"Typed words. ".repeat(60)}\n${PEM.slice(0, at)}${paste(`${PEM.slice(at)}\npasted tail`)}typed end`,
    );
    expect(text).not.toContain("abcdefgh");
    expect(pasted).toEqual([text]);
  });

  // A part that is looked for by what follows it can end too soon when the typed words repeat it.
  it("never shrink when a secret crosses an edge and the typed words repeat the paste", () => {
    const opener = PEM.slice(0, PEM.indexOf("\n"));
    const { text, pasted } = sent(
      `Look${paste(`We always deploy on Friday ${opener}\nabc`)}always deploy on Friday [secret]`,
    );
    expect(text).toContain("We always deploy on Friday");
    expect(pasted).toEqual([text]);
  });

  it("are cut where a long prompt is cut", () => {
    const { text, pasted } = sent(`Look${paste(`${"word ".repeat(100)}\n\n`.repeat(100))}typed`);
    expect(Array.from(text).length).toBeLessThanOrEqual(MAX_TURN_TEXT);
    expect(pasted).toHaveLength(1);
    expect(text.trimEnd().endsWith(pasted?.[0]?.slice(-200) ?? "none")).toBe(true);
  });

  it("are left out when the cut leaves none of them", () => {
    const { pasted } = sent(`${"typed ".repeat(6_000)}${paste("the paste")}`);
    expect(pasted).toBeUndefined();
  });

  it("are joined, nearest first, down to the most the server takes", () => {
    const many = Array.from({ length: MAX_PASTED_PARTS + 5 }, (_, n) => {
      const typed = n < 6 ? "x" : "typed words here";
      return `${typed}${paste(`part${n}.`, String(n).padStart(4, "0"))}`;
    }).join("");
    const { pasted } = sent(many);
    expect(pasted).toHaveLength(MAX_PASTED_PARTS);
    // Every pasted word is still inside a part.
    for (let n = 0; n < MAX_PASTED_PARTS + 5; n += 1) {
      expect(pasted?.join("|")).toContain(`part${n}.`);
    }
    expect(pasted?.[0]).toMatch(/^part0\.[\s\S]*part5\.$/);
  });
});

describe("rewriteMarked", () => {
  const marked: Marked = { text: "ab cd ef", pasted: [{ from: 3, to: 5 }] };

  it("always gives the text the rewrite makes of the whole", () => {
    const across = (text: string) => text.replace("b c", "-");
    expect(rewriteMarked(marked, across)).toEqual({ text: "a-d ef", pasted: [{ from: 0, to: 6 }] });
  });

  it("drops a part the rewrite empties", () => {
    expect(rewriteMarked(marked, (text) => text.replace("cd", "")).pasted).toEqual([]);
  });
});

describe("takePasteMarkers and pastedPartsOf", () => {
  it("drop a part that holds nothing", () => {
    const prompt = 'a\n<pasted_content id="1">\n</pasted_content id="1">\nb';
    const taken = takePasteMarkers(prompt, prompt);
    expect(taken).toEqual({ text: "a\nb", pasted: [] });
    expect(pastedPartsOf(taken)).toEqual([]);
  });
});
