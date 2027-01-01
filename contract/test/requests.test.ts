import { describe, expect, it } from "vitest";
import {
  REQUESTS_PAGE,
  RequestEntry,
  RequestPlace,
  RequestSender,
  RequestsPage,
  RequestsQuery,
} from "../src/requests.ts";

const PROJECT = "6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b";

describe("a place whose calls can be asked for", () => {
  it("is the person's own space, theirs in a project, or a project's team's", () => {
    for (const place of ["personal", `own:${PROJECT}`, `team:${PROJECT}`]) {
      expect(RequestPlace.parse(place)).toBe(place);
    }
  });

  it("is never a bare project, another's space, or anything near one", () => {
    for (const place of [
      PROJECT,
      "",
      "own",
      "own:",
      "own:default",
      `own:${PROJECT}\n`,
      `OWN:${PROJECT}`,
      `own:${PROJECT.toUpperCase()}`,
      `own:${PROJECT} `,
      `end-user:${PROJECT}`,
      `personal:${PROJECT}`,
      `p:${"A".repeat(43)}`,
      null,
      ["personal"],
    ]) {
      expect(RequestPlace.safeParse(place).success, String(place)).toBe(false);
    }
  });
});

describe("a query for calls", () => {
  it("opens on the person's own space", () => {
    expect(RequestsQuery.parse({})).toEqual({ space: "personal" });
  });

  it("takes each filter as it stands, and refuses any other value or field", () => {
    const query = {
      space: `own:${PROJECT}`,
      kind: "save",
      answer: "refused",
      sender: "capture",
      before: "c",
    };
    expect(RequestsQuery.parse(query)).toEqual(query);
    for (const over of [
      { kind: "search" },
      { kind: "" },
      { answer: "unknown" },
      { sender: "" },
      { sender: "s".repeat(2_053) },
      { before: "" },
      { before: "c".repeat(513) },
      { person: "someone" },
      { limit: "10" },
    ]) {
      expect(RequestsQuery.safeParse({ ...query, ...over }).success, JSON.stringify(over)).toBe(
        false,
      );
    }
  });
});

describe("a page of calls", () => {
  const entry = {
    id: "abc",
    at: "2026-12-25T06:00:00.000Z",
    kind: "save",
    result: "worked",
    reason: "open-forgets",
    ms: 12,
    tokens: 7,
    sender: { type: "agent", name: "Claude Code" },
  };

  it("holds an entry as it is, and drops what an entry has no place for", () => {
    expect(RequestEntry.parse(entry)).toEqual(entry);
    expect(RequestEntry.parse({ ...entry, seq: 4, memory: "text" })).toEqual(entry);
  });

  it("names a sender only by a type that has a name", () => {
    expect(RequestSender.parse({ type: "key", name: null })).toEqual({ type: "key", name: null });
    expect(RequestSender.parse({ type: "unnamed" })).toEqual({ type: "unnamed" });
    expect(RequestSender.safeParse({ type: "agent" }).success).toBe(false);
  });

  it("holds REQUESTS_PAGE calls at most", () => {
    const page = (length: number) => ({
      business: PROJECT,
      requests: Array.from({ length }, () => entry),
      next: null,
      spaces: [{ id: "personal", project: null }],
      senders: [{ id: "capture", sender: { type: "capture" } }],
    });
    expect(RequestsPage.safeParse(page(REQUESTS_PAGE)).success).toBe(true);
    expect(RequestsPage.safeParse(page(REQUESTS_PAGE + 1)).success).toBe(false);
  });

  it("says that calls could not be read, or nothing of it", () => {
    const page = { business: PROJECT, requests: [], next: null, spaces: [], senders: [] };
    expect(RequestsPage.parse(page)).toEqual(page);
    expect(RequestsPage.parse({ ...page, unread: true })).toEqual({ ...page, unread: true });
    expect(RequestsPage.safeParse({ ...page, unread: false }).success).toBe(false);
  });

  it("always says which business its calls belong to", () => {
    const page = { requests: [], next: null, spaces: [], senders: [] };
    expect(RequestsPage.safeParse({ ...page, business: PROJECT }).success).toBe(true);
    expect(RequestsPage.safeParse(page).success).toBe(false);
    expect(RequestsPage.safeParse({ ...page, business: "" }).success).toBe(false);
  });
});
