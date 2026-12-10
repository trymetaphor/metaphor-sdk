// Adding Metaphor's entry to a JSON or JSONC settings file, changing nothing else.

import { describe, expect, it } from "vitest";
import { planEntry } from "../src/json-edit.ts";

const ADDRESS = "https://mcp.metaphorlabs.io/mcp";
const PATH = ["mcpServers", "metaphor"];
const ENTRY = { url: ADDRESS };

describe("planEntry", () => {
  it("makes a new file with the entry alone", () => {
    const plan = planEntry(undefined, PATH, ENTRY);
    expect(plan).toEqual({
      kind: "write",
      after: `{\n  "mcpServers": {\n    "metaphor": {\n      "url": "${ADDRESS}"\n    }\n  }\n}\n`,
    });
  });

  it("treats an empty file as a new one", () => {
    expect(planEntry("  \n", PATH, ENTRY)).toEqual(planEntry(undefined, PATH, ENTRY));
  });

  it("does nothing when the entry is already there", () => {
    const text = `{"mcpServers": {"metaphor": {"url": "${ADDRESS}"}}}`;
    expect(planEntry(text, PATH, ENTRY)).toEqual({ kind: "same" });
  });

  it("keeps other servers, comments and the file's indentation", () => {
    const before = [
      "{",
      "    // Servers I use",
      '    "mcpServers": {',
      '        "github": { "url": "https://example.test/mcp" } // work',
      "    },",
      '    "theme": "dark",',
      "}",
      "",
    ].join("\n");
    const plan = planEntry(before, PATH, ENTRY);
    expect(plan.kind).toBe("write");
    if (plan.kind !== "write") return;
    expect(plan.after).toContain("    // Servers I use");
    expect(plan.after).toContain('"github": { "url": "https://example.test/mcp" }, // work');
    expect(plan.after).toContain('"theme": "dark",');
    expect(plan.after).toContain(
      `        "metaphor": {\n            "url": "${ADDRESS}"\n        }`,
    );
    expect(plan.after.endsWith("}\n")).toBe(true);
  });

  it("keeps tabs and Windows line ends", () => {
    const before = '{\r\n\t"mcpServers": {}\r\n}';
    const plan = planEntry(before, PATH, ENTRY);
    if (plan.kind !== "write") throw new Error(plan.kind);
    expect(plan.after).toContain('\t\t"metaphor": {\r\n\t\t\t"url"');
    expect(plan.after).not.toMatch(/[^\r]\n/);
  });

  it("adds to an object written on one line, and keeps a trailing comma", () => {
    const plan = planEntry('{"mcpServers": {"a": 1,}}', PATH, ENTRY);
    if (plan.kind !== "write") throw new Error(plan.kind);
    expect(plan.after).toBe(`{"mcpServers": {"a": 1, "metaphor": {"url":"${ADDRESS}"}}}`);
  });

  it("adds the parents it needs", () => {
    const plan = planEntry('{\n  "theme": "dark"\n}\n', PATH, ENTRY);
    if (plan.kind !== "write") throw new Error(plan.kind);
    expect(plan.after).toBe(
      `{\n  "theme": "dark",\n  "mcpServers": {\n    "metaphor": {\n      "url": "${ADDRESS}"\n    }\n  }\n}\n`,
    );
  });

  it("replaces an old entry whole, headers and all", () => {
    const before = JSON.stringify({
      mcpServers: {
        metaphor: { url: "https://old.example.test/mcp", headers: { Authorization: "Bearer x" } },
      },
    });
    const plan = planEntry(before, PATH, ENTRY);
    if (plan.kind !== "write") throw new Error(plan.kind);
    expect(JSON.parse(plan.after)).toEqual({ mcpServers: { metaphor: ENTRY } });
  });

  it("leaves a file it can't read", () => {
    expect(planEntry('{"mcpServers": ', PATH, ENTRY)).toMatchObject({ kind: "unreadable" });
    expect(planEntry("[]", PATH, ENTRY)).toMatchObject({ kind: "unreadable" });
    expect(planEntry('{"mcpServers": []}', PATH, ENTRY)).toMatchObject({ kind: "unreadable" });
    expect(planEntry('{"mcpServers": "x"}', PATH, ENTRY)).toMatchObject({ kind: "unreadable" });
  });

  it("refuses a file with the same key twice, since agents read one and it can't say which", () => {
    const before = '{"mcpServers": {}, "mcpServers": {"x": {}}}';
    expect(planEntry(before, PATH, ENTRY)).toMatchObject({ kind: "unreadable" });
  });
});
