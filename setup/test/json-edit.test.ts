// Adding Metaphor's entry to a JSON or JSONC settings file, changing nothing else.

import { describe, expect, it } from "vitest";
import { planEntry, planRemoval } from "../src/json-edit.ts";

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

  it("adds lines that end as the file's do, at LF, CRLF and lone CR line ends", () => {
    const layouts = [
      // Another server already there.
      ["{", '  "mcpServers": {', '    "a": 1', "  }", "}", ""],
      // No mcpServers yet, under a tab indent.
      ["{", '\t"theme": "dark"', "}", ""],
      // An old entry, replaced.
      [
        "{",
        "  // mine",
        '  "mcpServers": {',
        '    "metaphor": { "url": "https://old.test" }',
        "  }",
        "}",
        "",
      ],
    ];
    for (const rows of layouts) {
      const lf = planEntry(rows.join("\n"), PATH, ENTRY);
      if (lf.kind !== "write") throw new Error(lf.kind);
      for (const eol of ["\r\n", "\r"]) {
        const before = rows.join(eol);
        expect(planEntry(before, PATH, ENTRY), JSON.stringify(before)).toEqual({
          kind: "write",
          after: lf.after.replaceAll("\n", eol),
        });
      }
    }
  });
});

describe("planRemoval", () => {
  it("does nothing when there is no file, or no entry", () => {
    expect(planRemoval(undefined, PATH)).toEqual({ kind: "same" });
    expect(planRemoval("", PATH)).toEqual({ kind: "same" });
    expect(planRemoval('{ "mcpServers": { "other": {} } }', PATH)).toEqual({ kind: "same" });
    expect(planRemoval('{ "mcpServers": [] }', PATH)).toEqual({ kind: "same" });
  });

  it("takes out the entry alone, keeping other servers, comments and indentation", () => {
    const before = [
      "// Cursor's servers",
      "{",
      '    "mcpServers": {',
      '        "other": { "url": "https://other.test", "headers": { "Authorization": "Bearer k" } },',
      "        // ours",
      `        "metaphor": { "url": "${ADDRESS}" },`,
      '        "last": { "url": "https://last.test" }',
      "    },",
      '    "theme": "dark"',
      "}",
      "",
    ].join("\n");
    const plan = planRemoval(before, PATH);
    if (plan.kind !== "write") throw new Error(plan.kind);
    expect(plan.after).not.toContain("metaphor");
    expect(plan.after).toContain("// Cursor's servers");
    expect(plan.after).toContain('        "other": { "url": "https://other.test", "headers"');
    expect(plan.after).toContain('        "last": { "url": "https://last.test" }');
    expect(plan.after).toContain('    "theme": "dark"');
    expect(JSON.parse(plan.after.replace(/^\s*\/\/.*$/gm, ""))).toEqual({
      mcpServers: {
        other: { url: "https://other.test", headers: { Authorization: "Bearer k" } },
        last: { url: "https://last.test" },
      },
      theme: "dark",
    });
  });

  it("leaves an empty mcpServers, and keeps Windows line ends", () => {
    const before = `{\r\n  "mcpServers": {\r\n    "metaphor": { "url": "${ADDRESS}" }\r\n  }\r\n}\r\n`;
    const plan = planRemoval(before, PATH);
    if (plan.kind !== "write") throw new Error(plan.kind);
    expect(JSON.parse(plan.after)).toEqual({ mcpServers: {} });
    expect(plan.after.replace(/\r\n/g, "")).not.toContain("\n");
  });

  it("takes the entry's whole line, leaving no blank one, at LF, CRLF and lone CR line ends", () => {
    for (const eol of ["\n", "\r\n", "\r"]) {
      const lines = (...rows: string[]) => [...rows, ""].join(eol);
      for (const [before, after] of [
        [
          lines("{", '  "mcpServers": {', '    "a": 1,', `    "metaphor": {}`, "  }", "}"),
          lines("{", '  "mcpServers": {', '    "a": 1', "  }", "}"),
        ],
        [
          lines("{", '  "mcpServers": {', `    "metaphor": {},`, '    "a": 1', "  }", "}"),
          lines("{", '  "mcpServers": {', '    "a": 1', "  }", "}"),
        ],
        [
          lines("{", '  "mcpServers": {', '    "a": 1, // a', `    "metaphor": {} `, "  }", "}"),
          lines("{", '  "mcpServers": {', '    "a": 1 // a', "  }", "}"),
        ],
      ]) {
        expect(planRemoval(before, PATH), JSON.stringify(before)).toEqual({
          kind: "write",
          after,
        });
      }
    }
  });

  it("undoes what planEntry added", () => {
    const before =
      '{\n  // mine\n  "mcpServers": { "other": { "url": "https://other.test" } }\n}\n';
    const added = planEntry(before, PATH, ENTRY);
    if (added.kind !== "write") throw new Error(added.kind);
    const removed = planRemoval(added.after, PATH);
    if (removed.kind !== "write") throw new Error(removed.kind);
    expect(removed.after).toContain("// mine");
    expect(planRemoval(removed.after, PATH)).toEqual({ kind: "same" });
  });

  it("never leaves a trailing comma, which Gemini CLI's parser rejects, and keeps every comment", () => {
    const before = [
      "{",
      '  "mcpServers": {',
      '    "other": { "url": "https://other.test" }, // a, b',
      `    /* x, y */ "metaphor": { "url": "${ADDRESS}" }`,
      "  }",
      "}",
      "",
    ].join("\n");
    const plan = planRemoval(before, PATH);
    if (plan.kind !== "write") throw new Error(plan.kind);
    expect(plan.after).toBe(
      [
        "{",
        '  "mcpServers": {',
        '    "other": { "url": "https://other.test" } // a, b',
        "    /* x, y */ ",
        "  }",
        "}",
        "",
      ].join("\n"),
    );
    for (const text of [
      `{"mcpServers":{"a":1, "metaphor":{}}}`,
      `{"mcpServers":{"metaphor":{}, "a":1}}`,
      `{ "mcpServers": { "metaphor": {} } }`,
    ]) {
      const one = planRemoval(text, PATH);
      if (one.kind !== "write") throw new Error(one.kind);
      expect(one.after).not.toMatch(/,\s*[}\]]/);
      expect(Object.keys(JSON.parse(one.after).mcpServers)).not.toContain("metaphor");
    }
  });

  it("ends a line comment where the parser does, even at a lone carriage return", () => {
    const before =
      '{"x": [1,], "mcpServers": {"a": 1 // a\r , /* note\n , keep */ "metaphor": {}}}';
    const plan = planRemoval(before, PATH);
    if (plan.kind !== "write") throw new Error(plan.kind);
    expect(plan.after).toBe('{"x": [1,], "mcpServers": {"a": 1 // a\r  /* note\n , keep */ }}');
  });

  it("takes a comment between the entry and its comma with the entry", () => {
    const plan = planRemoval('{"mcpServers": {"a": 1, "metaphor": {} /* ours */, "b": 2}}', PATH);
    expect(plan).toEqual({ kind: "write", after: '{"mcpServers": {"a": 1, "b": 2}}' });
  });

  it("refuses a file that ends inside a comment or a string", () => {
    for (const before of [
      '{"mcpServers": {"metaphor": {}} /*',
      '{"mcpServers": {"metaphor": {}} "',
    ]) {
      expect(planRemoval(before, PATH)).toMatchObject({ kind: "unreadable" });
      expect(planEntry(before, PATH, {})).toMatchObject({ kind: "unreadable" });
    }
  });

  it("refuses a file nested deeper than any settings go, rather than running out of stack", () => {
    const deep = `{"other": ${"[".repeat(5000)}${"]".repeat(5000)}, "mcpServers": {"metaphor": {}}}`;
    expect(planRemoval(deep, PATH)).toMatchObject({ kind: "unreadable" });
    expect(planEntry(deep, PATH, {})).toMatchObject({ kind: "unreadable" });
  });

  it("never takes a comma inside a comment for the one to cut", () => {
    const before = `{\n  "mcpServers": {\n    "a": 1, /* one, */\n    "metaphor": {} // ours, for now\n  }\n}\n`;
    const plan = planRemoval(before, PATH);
    if (plan.kind !== "write") throw new Error(plan.kind);
    expect(plan.after).toBe(
      `{\n  "mcpServers": {\n    "a": 1 /* one, */\n     // ours, for now\n  }\n}\n`,
    );
  });

  it("keeps a trailing comma only where the file already had one", () => {
    const plan = planRemoval(
      '{\n  "mcpServers": {\n    "a": 1,\n    "metaphor": {},\n  }\n}\n',
      PATH,
    );
    if (plan.kind !== "write") throw new Error(plan.kind);
    expect(plan.after).toBe('{\n  "mcpServers": {\n    "a": 1,\n  }\n}\n');
  });

  it("leaves a file it can't read, or one with the key twice", () => {
    expect(planRemoval("{ nope", PATH).kind).toBe("unreadable");
    expect(
      planRemoval(`{ "mcpServers": { "metaphor": {}, "metaphor": { "url": "${ADDRESS}" } } }`, PATH)
        .kind,
    ).toBe("unreadable");
    expect(planRemoval('{ "mcpServers": {}, "mcpServers": { "metaphor": {} } }', PATH).kind).toBe(
      "unreadable",
    );
  });
});
