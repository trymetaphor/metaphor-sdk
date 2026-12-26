// The shapes the console and the api share for imports (src/import.ts).

import { describe, expect, it } from "vitest";
import {
  IMPORT_AUDIT_EVENTS,
  IMPORT_LIMITS,
  IMPORT_PARTS_MAX,
  IMPORT_SOURCES,
  Import,
  ImportAsk,
  ImportCheck,
  ImportHeld,
  ImportId,
  ImportItems,
  ImportList,
  ImportListAsk,
  ImportPlace,
  ImportPlaceList,
  ImportRefusal,
  ImportSent,
  ImportStart,
  ImportStarted,
  ImportState,
  ImportTurned,
} from "../src/import.ts";
import { Source } from "../src/index.ts";

const PROJECT = "3f2b8c1e-5d47-4a90-b6e2-9c0d1f7a8b34";
const NIL = "00000000-0000-0000-0000-000000000000";
const ID = "6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const DAY = "2026-12-24T08:00:00.000Z";

const own = { space: "own", project_id: null };
const team = { space: "team", project_id: PROJECT };
const file = {
  kind: "file",
  place: own,
  name: "pricing.md",
  type: "markdown",
  changed_at: DAY,
  sha256: "a".repeat(64),
  cutter: 1,
  parts: 3,
  bytes: 2_400,
};
const list = { kind: "list", place: own, assistant: "chatgpt", lines: 12 };

const past = {
  id: ID,
  of: { kind: "file", name: "pricing.md" },
  by: { name: "Ana", you: true },
  started_at: DAY,
  memories: 3,
  state: { kind: "imported" },
  back: null,
};

const takes = (schema: { safeParse(value: unknown): { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;

describe("the names an import saves under", () => {
  it("never change, are apart, and are names a source may have", () => {
    expect(IMPORT_SOURCES).toEqual({
      file: "metaphor-import-file",
      list: "metaphor-import-list",
    });
    for (const name of Object.values(IMPORT_SOURCES)) {
      expect(takes(Source, { name, id: `${ID}.1` })).toBe(true);
    }
  });
});

describe("the audit events' names", () => {
  it("are the four, and never change", () => {
    expect(IMPORT_AUDIT_EVENTS).toEqual([
      "import.started",
      "import.finished",
      "import.undone",
      "import.brought_back",
    ]);
  });
});

describe("a place an import goes to", () => {
  it("is the person's own in any project, or a project's shared one, never the default's", () => {
    expect(takes(ImportPlace, own)).toBe(true);
    expect(takes(ImportPlace, { ...own, project_id: PROJECT })).toBe(true);
    expect(takes(ImportPlace, team)).toBe(true);
    for (const wrong of [
      { ...team, project_id: null },
      { space: "end-user", project_id: PROJECT },
      { space: "own" },
      { ...own, user_id: "customer-4821" },
      // UUIDs, but not of the one shape an audit event takes.
      ...[PROJECT.toUpperCase(), PROJECT.replace("-4a90", "-1a90"), NIL].flatMap((project_id) => [
        { ...own, project_id },
        { ...team, project_id },
      ]),
    ]) {
      expect(takes(ImportPlace, wrong), JSON.stringify(wrong)).toBe(false);
      expect(takes(ImportStart, { ...list, place: wrong }), JSON.stringify(wrong)).toBe(false);
    }
  });
});

describe("a start", () => {
  it("takes a file into either space, and pasted text, which has no date", () => {
    expect(takes(ImportStart, file)).toBe(true);
    expect(takes(ImportStart, { ...file, place: team })).toBe(true);
    expect(takes(ImportStart, { ...file, type: "text", changed_at: null })).toBe(true);
  });

  it("takes another assistant's list into the person's own space, never a team's", () => {
    expect(takes(ImportStart, list)).toBe(true);
    expect(takes(ImportStart, { ...list, place: { ...own, project_id: PROJECT } })).toBe(true);
    expect(takes(ImportStart, { ...list, place: team })).toBe(false);
  });

  it("refuses what is over a limit, empty, or not of its kind", () => {
    for (const more of [
      { parts: 0 },
      { parts: IMPORT_PARTS_MAX + 1 },
      { bytes: IMPORT_LIMITS.fileTextBytes + 1 },
      { sha256: "A".repeat(64) },
      { type: "pptx" },
      { cutter: 0 },
      { text: "the file itself" },
    ]) {
      expect(takes(ImportStart, { ...file, ...more }), JSON.stringify(more)).toBe(false);
    }
    expect(takes(ImportStart, { ...list, lines: IMPORT_LIMITS.listLines + 1 })).toBe(false);
    expect(takes(ImportStart, { ...list, name: "memories.txt" })).toBe(false);
  });

  it("refuses a name that shows nothing, breaks its line or reorders text", () => {
    const names = [
      "",
      " \u200b",
      "\u2800",
      "a\nb.md",
      "a\u2028b.md",
      "invoice\u202efdp.md",
      "\ud800.md",
    ];
    for (const name of [...names, "a".repeat(256)]) {
      expect(takes(ImportStart, { ...file, name }), JSON.stringify(name)).toBe(false);
    }
    expect(takes(ImportStart, { ...file, name: "Prix d'été 🚲 (2).md" })).toBe(true);
  });
});

describe("the items of an import", () => {
  const items = (kind: string, all: unknown[]) => ({ kind, items: all });
  const upTo = (count: number) => Array.from({ length: count }, (_, at) => ({ at, text: "x" }));

  it("are a hundred of a file at once, or all of a list, each place once", () => {
    expect(takes(ImportItems, items("list", upTo(200)))).toBe(true);
    expect(takes(ImportItems, items("list", upTo(201)))).toBe(false);
    expect(takes(ImportItems, items("file", upTo(100)))).toBe(true);
    expect(takes(ImportItems, items("file", upTo(101)))).toBe(false);
    expect(takes(ImportItems, items("file", []))).toBe(false);
    expect(takes(ImportItems, items("file", [...upTo(1), ...upTo(1)]))).toBe(false);
  });

  it("hold text up to their kind's length, counted as a string's, and never a blank", () => {
    const one = (text: string, at = 0) => [{ at, text }];
    expect(takes(ImportItems, items("file", one("x".repeat(900))))).toBe(true);
    expect(takes(ImportItems, items("file", one("x".repeat(901))))).toBe(false);
    expect(takes(ImportItems, items("file", one("🚲".repeat(451))))).toBe(false);
    expect(takes(ImportItems, items("list", one("x".repeat(1_000))))).toBe(true);
    expect(takes(ImportItems, items("list", one("x".repeat(1_001))))).toBe(false);
    expect(takes(ImportItems, items("list", one("x", 199)))).toBe(true);
    expect(takes(ImportItems, items("list", one("x", 200)))).toBe(false);
    for (const text of ["", " \n\t", "\u200b", "\u2800", "\u0007", "half \ud83d"]) {
      expect(takes(ImportItems, items("file", one(text))), JSON.stringify(text)).toBe(false);
    }
  });

  it("fit a memory with the line api writes above them", () => {
    expect(IMPORT_LIMITS.partText + IMPORT_LIMITS.partLine).toBe(1_000);
  });
});

describe("a past import", () => {
  it("is read in each state", () => {
    for (const state of [
      { kind: "importing", saved: 1, total: 3 },
      { kind: "waiting", saved: 1, held: 2, total: 3, until: null },
      { kind: "stopped", saved: 0, total: 3 },
      { kind: "imported" },
      { kind: "undone", until: DAY },
    ]) {
      expect(takes(Import, { ...past, state }), state.kind).toBe(true);
    }
  });

  it("never says more is saved than there is", () => {
    for (const kind of ["importing", "stopped"]) {
      expect(takes(ImportState, { kind, saved: 4, total: 3 }), kind).toBe(false);
    }
    const waiting = { kind: "waiting", total: 3, until: DAY };
    expect(takes(ImportState, { ...waiting, saved: 1, held: 2 })).toBe(true);
    expect(takes(ImportState, { ...waiting, saved: 2, held: 2 })).toBe(false);
    expect(takes(ImportState, { ...waiting, saved: 1 })).toBe(false);
  });

  it("is read with its name gone, and its maker gone", () => {
    expect(takes(Import, { ...past, of: { kind: "file", name: null } })).toBe(true);
    expect(takes(Import, { ...past, by: { name: null, you: false } })).toBe(true);
    expect(takes(Import, { ...past, of: { kind: "list", assistant: null } })).toBe(true);
  });

  it("has an ID of api's making, and is listed at most a hundred at once", () => {
    expect(takes(ImportId, ID)).toBe(true);
    for (const wrong of [ID.toUpperCase(), ID.replace("-4f60", "-1f60"), `${ID}\n`, "pricing"]) {
      expect(takes(ImportId, wrong), wrong).toBe(false);
    }
    const all = (count: number) => ({ imports: Array(count).fill(past), cursor: null });
    expect(takes(ImportList, all(100))).toBe(true);
    expect(takes(ImportList, all(101))).toBe(false);
  });

  it("is asked for by its space, from the start or from the last answer's cursor", () => {
    expect(takes(ImportList, { imports: [past], cursor: "next" })).toBe(true);
    for (const cursor of [null, "next"]) {
      expect(takes(ImportListAsk, { place: team, cursor })).toBe(true);
    }
    for (const wrong of [
      { place: own },
      { cursor: null },
      { place: own, cursor: "" },
      { place: own, cursor: "x".repeat(513) },
      { place: own, cursor: null, id: ID },
    ]) {
      expect(takes(ImportListAsk, wrong), JSON.stringify(wrong)).toBe(false);
    }
  });
});

describe("a check", () => {
  const one = { sha256: "a".repeat(64), parts: 3, bytes: 2_400 };
  const files = (all: unknown[], place: object = own) => ({ kind: "file", place, files: all });
  const lines = (all: unknown[], place: object = own) => ({ kind: "list", place, lines: all });
  const big = { ...one, bytes: IMPORT_LIMITS.fileTextBytes };

  it("asks about files for either space, up to a number and a size", () => {
    expect(takes(ImportAsk, files([one]))).toBe(true);
    expect(takes(ImportAsk, files(Array(20).fill(one), team))).toBe(true);
    expect(takes(ImportAsk, files([]))).toBe(false);
    expect(takes(ImportAsk, files(Array(21).fill(one)))).toBe(false);
    expect(takes(ImportAsk, files([big, big, { ...one, bytes: 400_000 }]))).toBe(true);
    expect(takes(ImportAsk, files([big, big, { ...one, bytes: 400_001 }]))).toBe(false);
    expect(takes(ImportAsk, files([{ ...one, name: "pricing.md" }]))).toBe(false);
  });

  it("asks about a list's lines for the person's own space, never a team's", () => {
    expect(takes(ImportAsk, lines(["I like trams."]))).toBe(true);
    expect(takes(ImportAsk, lines(Array(200).fill("x")))).toBe(true);
    expect(takes(ImportAsk, lines(Array(201).fill("x")))).toBe(false);
    expect(takes(ImportAsk, lines(["x".repeat(1_001)]))).toBe(false);
    expect(takes(ImportAsk, lines([" "]))).toBe(false);
    expect(takes(ImportAsk, lines(["I like trams."], team))).toBe(false);
  });

  it("hears what would happen, and names a line by its place alone", () => {
    const check = {
      takes_files: true,
      tokens: 31_000,
      share: { left: 94_000, until: DAY },
      room: { fits: true },
      before: [{ sha256: one.sha256, import: past }],
      saved: [0, 199],
      forgotten: [1],
    };
    expect(takes(ImportCheck, check)).toBe(true);
    expect(takes(ImportCheck, { ...check, share: null })).toBe(true);
    // One that fits in no month has no day to name.
    const never = { ...check, tokens: 900_000, share: { left: 94_000, until: null } };
    expect(takes(ImportCheck, never)).toBe(true);
    expect(takes(ImportCheck, { ...check, share: { left: 94_000 } })).toBe(false);
    const twenty = Array(20).fill({ sha256: one.sha256, import: past });
    expect(takes(ImportCheck, { ...check, before: twenty })).toBe(true);
    expect(takes(ImportCheck, { ...check, room: { fits: false, until: null } })).toBe(true);
    for (const wrong of [
      { room: { fits: false } },
      { room: { fits: true, until: DAY } },
      { before: Array(21).fill({ sha256: one.sha256, import: past }) },
      { saved: [0, 0] },
      { saved: [200] },
      { forgotten: ["I like trams."] },
      { tokens: -1 },
    ]) {
      expect(takes(ImportCheck, { ...check, ...wrong }), JSON.stringify(wrong)).toBe(false);
    }
  });
});

describe("the places a person can pick", () => {
  it("are each a place and its project's name, 200 at most", () => {
    const place = { place: own, project: "Support" };
    expect(takes(ImportPlaceList, { places: [] })).toBe(true);
    expect(takes(ImportPlaceList, { places: [{ ...place, project: null }] })).toBe(true);
    expect(takes(ImportPlaceList, { places: Array(200).fill(place) })).toBe(true);
    expect(takes(ImportPlaceList, { places: Array(201).fill(place) })).toBe(false);
    expect(takes(ImportPlaceList, { places: [own] })).toBe(false);
  });
});

describe("a bring back that stopped part way", () => {
  it("says what is left and until when, and never beside an undone import", () => {
    const back = { left: 2, until: DAY };
    for (const state of [
      { kind: "imported" },
      { kind: "stopped", saved: 1, total: 3 },
      { kind: "waiting", saved: 1, held: 1, total: 3, until: null },
    ]) {
      expect(takes(Import, { ...past, state, back }), state.kind).toBe(true);
    }
    const undone = { ...past, state: { kind: "undone", until: DAY } };
    expect(takes(Import, undone)).toBe(true);
    expect(takes(Import, { ...undone, back })).toBe(false);
    expect(takes(Import, { ...past, back: { ...back, left: 0 } })).toBe(false);
    expect(takes(Import, { ...past, back: { left: 2 } })).toBe(false);
    const { back: _, ...without } = past;
    expect(takes(Import, without)).toBe(false);
  });
});

describe("a time", () => {
  it("is written to the millisecond in UTC, so it can't be of any length", () => {
    const of = (changed_at: string) =>
      takes(ImportStarted, { import: past, resumed: false, cutter: 1, changed_at });
    expect(of(new Date(0).toISOString())).toBe(true);
    for (const wrong of [
      "2026-12-24T08:00:00Z",
      `2026-12-24T08:00:00.${"0".repeat(1_000_000)}Z`,
      "2026-12-24T08:00:00.000+05:30",
    ]) {
      expect(of(wrong), wrong.slice(0, 40)).toBe(false);
    }
  });
});

describe("what a call hears", () => {
  it("is the import, and what a page needs to go on with it", () => {
    const started = { import: past, resumed: true, cutter: 1, changed_at: DAY };
    expect(takes(ImportStarted, started)).toBe(true);
    expect(takes(ImportStarted, { ...started, cutter: null, changed_at: null })).toBe(true);
    expect(takes(ImportStarted, { import: past, resumed: false })).toBe(false);
    expect(takes(ImportSent, { import: past })).toBe(true);
    expect(takes(ImportTurned, { import: past, more: true })).toBe(true);
    expect(takes(ImportTurned, { import: past })).toBe(false);
  });

  it("names the lines that stay forgotten, each with why", () => {
    const line = { text: "I like trams.", why: "saved" };
    expect(takes(ImportHeld, { held: [] })).toBe(true);
    expect(takes(ImportHeld, { held: [line, { ...line, why: "forgotten" }] })).toBe(true);
    expect(takes(ImportHeld, { held: [{ ...line, by: "Ben" }] })).toBe(false);
    expect(takes(ImportHeld, { held: Array(201).fill(line) })).toBe(false);
    const of = (text: string) => takes(ImportHeld, { held: [{ ...line, text }] });
    expect(of("a".repeat(32_000))).toBe(true);
    for (const text of ["", "a".repeat(32_001), "😀".repeat(16_001), "\ud83d"]) {
      expect(of(text), `${text.length} characters`).toBe(false);
    }
  });
});

describe("a refusal", () => {
  it("is one of a fixed few, and only a wait says for how long", () => {
    for (const why of [
      "not-found",
      "no-files",
      "over-share",
      "no-room",
      "changed",
      "newer-import",
      "maker-erased",
    ]) {
      expect(takes(ImportRefusal, { why }), why).toBe(true);
      expect(takes(ImportRefusal, { why, seconds: 5 }), why).toBe(false);
    }
    expect(takes(ImportRefusal, { why: "wait", seconds: 1 })).toBe(true);
    expect(takes(ImportRefusal, { why: "wait", seconds: 31 * 86_400 })).toBe(true);
    for (const seconds of [0, 1.5, 31 * 86_400 + 1]) {
      expect(takes(ImportRefusal, { why: "wait", seconds }), `${seconds}`).toBe(false);
    }
    expect(takes(ImportRefusal, { why: "wait" })).toBe(false);
    expect(takes(ImportRefusal, { why: "not-yours" })).toBe(false);
  });
});
