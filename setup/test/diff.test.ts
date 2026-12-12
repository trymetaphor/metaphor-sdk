// The diff setup shows before it writes. It shows the person's own file, so it masks every
// value that isn't Metaphor's: another server's header may hold a key.

import { describe, expect, it } from "vitest";
import { showDiff } from "../src/diff.ts";

const ADDRESS = "https://mcp.metaphorlabs.io/mcp";

describe("showDiff", () => {
  it("shows a new file as all added lines", () => {
    expect(showDiff(undefined, `{\n  "url": "${ADDRESS}"\n}\n`, [ADDRESS])).toEqual([
      "@@ -0,0 +1,3 @@",
      "+{",
      `+  "url": "${ADDRESS}"`,
      "+}",
    ]);
  });

  it("shows the changed lines with two lines around them", () => {
    const before = ["{", '  "a": 1,', '  "b": 2,', '  "c": 3,', '  "d": 4', "}", ""].join("\n");
    const after = ["{", '  "a": 1,', '  "b": 2,', '  "c": 30,', '  "d": 4', "}", ""].join("\n");
    expect(showDiff(before, after, [])).toEqual([
      "@@ -2,5 +2,5 @@",
      '   "a": 1,',
      '   "b": 2,',
      '-  "c": 3,',
      '+  "c": 30,',
      '   "d": 4',
      " }",
    ]);
  });

  it("masks every string value but Metaphor's own", () => {
    const before = '{\n  "github": { "headers": { "Authorization": "Bearer secret" } }\n}\n';
    const after = `{\n  "github": { "headers": { "Authorization": "Bearer secret" } },\n  "metaphor": { "url": "${ADDRESS}", "type": "remote" }\n}\n`;
    const lines = showDiff(before, after, [ADDRESS, "remote"]);
    expect(lines.join("\n")).not.toContain("secret");
    expect(lines).toContain('-  "github": { "headers": { "Authorization": "…" } }');
    expect(lines).toContain(`+  "metaphor": { "url": "${ADDRESS}", "type": "remote" }`);
  });

  it("masks comments, which may hold anything", () => {
    const before = "{\n  // token abc\n  /* key xyz */\n}\n";
    const after = '{\n  // token abc\n  /* key xyz */\n  "metaphor": {}\n}\n';
    const shown = showDiff(before, after, []).join("\n");
    expect(shown).not.toContain("abc");
    expect(shown).not.toContain("xyz");
    expect(shown).toContain("// …");
  });

  it("masks values with escaped quotes in them", () => {
    const before = '{ "a": "x\\"secret\\"y" }\n';
    const after = '{ "a": "x\\"secret\\"y", "b": 1 }\n';
    expect(showDiff(before, after, []).join("\n")).not.toContain("secret");
  });

  it("never prints a control character from the file", () => {
    const before = '{ "\u001b[31mred": 1 }\n';
    const after = '{ "\u001b[31mred": 2 }\n';
    expect(showDiff(before, after, []).join("\n")).not.toContain("\u001b");
  });

  it("never prints a bidirectional mark from the file", () => {
    for (const mark of ["\u061c", "\u200f", "\u202e", "\u2067"]) {
      const shown = showDiff(`{ "a${mark}b": 1 }\n`, `{ "a${mark}b": 2 }\n`, []).join("\n");
      expect(shown, mark.codePointAt(0)?.toString(16)).not.toContain(mark);
    }
  });

  it("shows nothing of a file it can't parse, since a value there can't be told apart", () => {
    const after = '{ "mcpServers" :\n  "metaphor" : /* c0mment */ { "url": "s3cret" } }\n';
    const shown = showDiff(undefined, after, []).join("\n");
    expect(shown).not.toContain("s3cret");
    expect(shown).not.toContain("c0mment");
  });
});
