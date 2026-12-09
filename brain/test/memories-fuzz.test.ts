// Seeded fuzzing of how a file becomes memories: lengths, headers, splitting, source IDs and
// authors' names, over thousands of generated files. The same seeds run every time.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { authorsLine, baseIdOf, CONTENT_MAX, idsOf, memoriesOf } from "../src/memories.ts";

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS = [
  "alpha",
  "Ana",
  "naïve",
  "日本語",
  "😀",
  "𝒜𝒷𝒸",
  "🇯🇵",
  "👨‍👩‍👧",
  "é",
  "x",
  "*",
  "`",
  "~",
  "|",
  "---",
  "<!-- c -->",
  "[l](http://x)",
  "‮",
  "‍",
  "\t",
  "ß",
  "Ω",
];
const ASTRAL = ["😀", "𝒜", "🇯🇵", "𠀀", "\u{1F600}", "\u{10FFFF}", "🧑🏽‍💻"];
const SEG = [
  "notes",
  "Ana López",
  "日本",
  "😀 docs",
  "a-b_c",
  "v1.2",
  "ß",
  "ét",
  "  spaced  ",
  "customers",
  "x".repeat(200),
];
const NAMES = [
  "Ana Lopez",
  "ana@example.com",
  "<ana@x.io>",
  "@ana",
  "ana@",
  "x@@y",
  "Ana\nEvil: header",
  "Ana\r\nX",
  " odd ",
  "tab\there",
  "‮rtl",
  "​zw",
  "😀 emoji",
  "x".repeat(300),
  "",
  "   ",
  "Ana Lopez",
  "ANA LOPEZ",
  "Ms. 日本語",
  "a\u0085b",
  "naïve",
  "a\u0000b",
];

function rng(seed: number) {
  const r = mulberry32(seed);
  const int = (n: number) => Math.floor(r() * n);
  const pick = <T>(xs: readonly T[]): T => {
    const x = xs[int(xs.length)];
    if (x === undefined) throw new Error("An empty choice.");
    return x;
  };
  const chance = (p: number) => r() < p;
  const chars = (n: number) => {
    let s = "";
    while (s.length < n) {
      const k = int(3);
      s += k === 0 ? "x" : k === 1 ? pick(ASTRAL) : pick(WORDS);
    }
    return s;
  };
  const plain = () =>
    chance(0.05) ? "# not heading" : Array.from({ length: int(9) }, () => pick(WORDS)).join(" ");
  const heading = () =>
    " ".repeat(int(4)) + "#".repeat(1 + int(7)) + (chance(0.9) ? " " : "") + plain();
  const title = (len: number) => `# ${chars(len)}`;
  const fenceOpen = (ch: string) =>
    " ".repeat(int(4)) + ch.repeat(3 + int(3)) + (chance(0.3) ? " js" : "");
  const fenceClose = (ch: string, n: number) =>
    " ".repeat(int(4)) +
    (chance(0.1) ? (ch === "`" ? "~" : "`") : ch).repeat(n + int(2)) +
    (chance(0.2) ? "  " : "");
  const blank = () => pick(["", " ", "\t", "  \t "]);

  function docText(big: boolean): string {
    const lines: string[] = [];
    let total = 0;
    const target = big ? CONTENT_MAX * (1 + r() * 3) : 0;
    if (chance(0.08)) lines.push(title(15000 + int(10000)));
    let fence: { ch: string; n: number } | null = null;
    while (big ? total < target : lines.length < 1 + int(30)) {
      let line: string;
      if (fence) {
        if (chance(0.15)) {
          line = fenceClose(fence.ch, fence.n);
          fence = null;
        } else {
          const k = r();
          line = k < 0.3 ? heading() : k < 0.4 ? chars(int(5000)) : plain();
        }
      } else {
        const k = r();
        if (k < 0.15) line = heading();
        else if (k < 0.25) {
          const ch = chance(0.5) ? "`" : "~";
          const n = 3 + int(3);
          line = fenceOpen(ch);
          fence = { ch, n };
        } else if (k < 0.3) line = blank();
        else if (k < 0.33) line = chars(1000 + int(big ? 36000 : 4000));
        else if (k < 0.36) line = chars(int(200));
        else line = plain();
      }
      lines.push(line);
      total += line.length + 2;
    }
    const mode = pick(["lf", "lf", "lf", "crlf", "mixed"] as const);
    const eol = () => (mode === "crlf" ? "\r\n" : mode === "mixed" ? pick(["\n", "\r\n"]) : "\n");
    let out = "";
    lines.forEach((line, i) => {
      out += line + (i < lines.length - 1 || chance(0.5) ? eol() : "");
    });
    return out;
  }

  const pathOf = () => {
    const segs = 1 + int(4);
    return Array.from({ length: segs }, () => pick(SEG)).join("/") + (chance(0.8) ? ".md" : "");
  };
  const randomName = () => {
    // Any code point, surrogates left out, so each name is well formed.
    let s = "";
    for (let i = int(20); i > 0; i--) {
      let cp = int(0x110000);
      if (cp >= 0xd800 && cp <= 0xdfff) cp = 0x41;
      s += String.fromCodePoint(cp);
    }
    return s;
  };
  const authorsOf = () =>
    Array.from({ length: int(14) }, () => (chance(0.3) ? randomName() : pick(NAMES)));
  return { r, int, pick, chance, chars, docText, pathOf, randomName, authorsOf, blank };
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const CASES = 3000;

/** Title by the file's own rule: first `# ` line outside fenced code (oracle for the lead line). */
function titleOracle(text: string): string | null {
  let fence: string | null = null;
  for (const line of text.split(/(?<=\n)/)) {
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence === null && open?.[1]) {
      fence = open[1];
      continue;
    }
    if (fence !== null) {
      if (new RegExp(`^ {0,3}${fence[0]}{${fence.length},}\\s*$`).test(line)) fence = null;
      continue;
    }
    if (/^# \S/.test(line)) return line.trimEnd();
  }
  return null;
}

describe("memoriesOf fuzz", () => {
  it("P1 length 1..32000, P2 header shape, P3 rejoin, P4 no lone surrogate", () => {
    const failures: string[] = [];
    const stats = { docs: 0, multipart: 0, multipartWithTitle: 0, crlf: 0, over32k: 0 };
    for (let seed = 1; seed <= CASES; seed++) {
      const g = rng(seed);
      const text = g.docText(g.chance(0.2));
      const path = g.pathOf();
      const authors = g.authorsOf();
      const memories = memoriesOf({ path, text, authors });
      const byLine = authorsLine(authors);
      const label = (i: number, n: number) => (n > 1 ? ` (part ${i + 1} of ${n})` : "");
      const tag = `seed=${seed} path=${JSON.stringify(path)} len=${text.length}`;

      if (!/\S/.test(text) && memories.length !== 0) {
        failures.push(`${tag} P5 whitespace-only text gave ${memories.length} memories`);
        continue;
      }
      if (/\S/.test(text) && memories.length === 0) {
        failures.push(`${tag} P5 non-whitespace text gave none`);
        continue;
      }
      if (memories.length === 0) continue;
      stats.docs++;
      if (memories.length > 1) stats.multipart++;
      if (memories.length > 1 && titleOracle(text) !== null) stats.multipartWithTitle++;
      if (text.includes("\r\n")) stats.crlf++;
      if (text.length > CONTENT_MAX) stats.over32k++;

      const title = titleOracle(text);
      const lead = title === null || title.length > 500 ? "" : `${title}\n\n`;
      let joined = "";
      memories.forEach((m, i) => {
        if (m.length < 1 || m.length > CONTENT_MAX)
          failures.push(`${tag} P1 part ${i + 1} length ${m.length}`);
        if (LONE_SURROGATE.test(m)) failures.push(`${tag} P4 part ${i + 1} has a lone surrogate`);
        const head = `File: ${path}`;
        if (!m.startsWith(head)) {
          failures.push(`${tag} P2 part ${i + 1} does not start with File line`);
          return;
        }
        const hm = /^( \(part \d+ of \d+\))?\n(Written by [^\n]*\n)?\n/.exec(m.slice(head.length));
        if (!hm) {
          failures.push(
            `${tag} P2 part ${i + 1} header is not File, optional Written, blank: ${JSON.stringify(m.slice(0, 160))}`,
          );
          return;
        }
        if ((hm[1] ?? "") !== label(i, memories.length))
          failures.push(`${tag} P2 part label ${hm[1]} != ${label(i, memories.length)}`);
        if ((hm[2] ?? null) !== (byLine === null ? null : `${byLine}\n`))
          failures.push(`${tag} P2 Written line differs`);
        let body = m.slice(head.length + hm[0].length);
        if (i > 0 && memories.length > 1) {
          if (lead !== "") {
            if (!body.startsWith(lead)) {
              failures.push(`${tag} P3 part ${i + 1} lacks repeated title`);
              return;
            }
            body = body.slice(lead.length);
          }
        }
        joined += body;
      });
      if (memories.length > 1 && joined !== text) {
        failures.push(`${tag} P3 rejoined bodies (${joined.length}) != text (${text.length})`);
      }
      if (
        memories.length === 1 &&
        memories[0] !== `File: ${path}${byLine ? `\n${byLine}` : ""}\n\n${text}`
      ) {
        failures.push(`${tag} single memory is not header + text`);
      }
    }
    expect(failures.length, failures.slice(0, 6).join("\n")).toBe(0);
    // The run reached the cases that matter: files split in parts, with a title, and CRLF.
    expect(stats.multipartWithTitle).toBeGreaterThan(100);
    expect(stats.crlf).toBeGreaterThan(100);
  }, 600_000);

  it("P1 on a title over CONTENT_MAX (33,000 code units, no other headings)", () => {
    const text = `# ${"x".repeat(33_000)}\n\nbody\n`;
    const memories = memoriesOf({ path: "a.md", text, authors: [] });
    const over = memories.filter((m) => m.length > CONTENT_MAX).length;
    expect(over, `${over} of ${memories.length} parts are over ${CONTENT_MAX} code units`).toBe(0);
  }, 600_000);

  it("P2 refuses a path with a control character or line break, or keeps one header line", () => {
    const failures: string[] = [];
    for (let seed = 1; seed <= 500; seed++) {
      const g = rng(seed * 7919);
      const bad = ["\n", "\r", " ", "\u0000", "‮", "\t", "\u0085"];
      const path = `a${g.pick(bad)}${g.pathOf()}`;
      let memories: string[];
      try {
        memories = memoriesOf({ path, text: "Hello there.\n", authors: [] });
      } catch {
        continue; // Refused: a path that could add a header line.
      }
      const m = memories[0] ?? "";
      const lines = m.split("\n");
      // A header is `File: ...` then at most one `Written by` line, then a blank line. More lines than that
      // before the body means the path added a header line.
      if (lines.indexOf("") > 1) {
        failures.push(
          `seed=${seed} path=${JSON.stringify(path)} header lines ${JSON.stringify(lines.slice(0, 3))}`,
        );
      }
    }
    expect(failures.length, failures.slice(0, 3).join("\n")).toBe(0);
  });

  it("P5 whitespace-only gives [], non-whitespace gives >= 1", () => {
    const failures: string[] = [];
    const WS = [" ", "\t", "\n", "\r", "\v", "\f", " ", " ", "　", "﻿", " ", " ", "\r\n"];
    for (let seed = 1; seed <= CASES; seed++) {
      const g = rng(seed * 31);
      let text = "";
      for (let i = g.int(40); i > 0; i--) text += g.pick(WS);
      if (memoriesOf({ path: "a.md", text, authors: [] }).length !== 0)
        failures.push(`seed=${seed} ws=${JSON.stringify(text)}`);
      const nonWs = text + g.pick(["x", "😀", "​", "#", " x"]);
      if (memoriesOf({ path: "a.md", text: nonWs, authors: [] }).length === 0)
        failures.push(`seed=${seed} nonws=${JSON.stringify(nonWs)}`);
    }
    expect(failures.length, failures.slice(0, 3).join("\n")).toBe(0);
  });

  it("P6 source IDs match the charset and are at most 256 characters", () => {
    const re = /^[!#-[\]-~]+$/;
    const failures: string[] = [];
    for (let seed = 1; seed <= 300; seed++) {
      const g = rng(seed * 101);
      const path = g.pathOf() + g.randomName();
      const ids = [baseIdOf(path)];
      for (let p = 1; p <= 100_000; p += 997) ids.push(baseIdOf(path, p));
      ids.push(baseIdOf(path, 100_000));
      const hash = createHash("sha256").update(g.randomName()).digest("hex");
      ids.push(...idsOf(path, hash, 1 + g.int(50), g.int(100_000)));
      for (const id of ids) {
        if (!re.test(id) || id.length > 256) failures.push(`seed=${seed} id=${JSON.stringify(id)}`);
      }
    }
    expect(failures.length, failures.slice(0, 3).join("\n")).toBe(0);
  });

  it("P7 authorsLine has no @, control, format, line break; length under ~1,000", () => {
    const failures: string[] = [];
    let longest = 0;
    for (let seed = 1; seed <= CASES; seed++) {
      const g = rng(seed * 53);
      const names = g.authorsOf();
      const out = authorsLine(names);
      if (out === null) continue;
      longest = Math.max(longest, out.length);
      if (out.includes("@"))
        failures.push(`seed=${seed} has @: ${JSON.stringify(out.slice(0, 120))}`);
      if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(out))
        failures.push(`seed=${seed} control/format char: ${JSON.stringify(out.slice(0, 120))}`);
      if (/[\r\n]/.test(out)) failures.push(`seed=${seed} line break`);
      if (out.length >= 1000) failures.push(`seed=${seed} length ${out.length}`);
    }
    // Ten names of 80 emoji each: 80 code points, 160 UTF-16 units per name.
    const worst = authorsLine(Array.from({ length: 10 }, (_, i) => `${i}${"😀".repeat(79)}`));
    expect(worst?.length).toBeLessThan(1000);
    expect(failures.length, failures.slice(0, 4).join("\n")).toBe(0);
  });
});
