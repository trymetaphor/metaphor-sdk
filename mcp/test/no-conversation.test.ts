// Remember and recall never carry a whole conversation, either way. OpenAI's app review asks
// that a tool neither request nor reconstruct a full conversation history (open/plugins/chatgpt),
// and the same holds for every client: a tool takes one fact or one question, and its answer
// to the model is only the fields resultOf reads.

import { describe, expect, it } from "vitest";
import { z } from "zod";
import { BOUND_TOOLS, NO_LEAVE_NOTE, resultOf, TEAM_TOOLS, TOOLS } from "../src/index.ts";

const ID = "0123456789abcdef0123456789abcdef";

/** Words a whole conversation would carry, set in the fields resultOf must not read. */
const CONVERSATION = [
  { role: "user", content: "CONVERSATION-USER-TURN: book the flight to Porto" },
  { role: "assistant", content: "CONVERSATION-ASSISTANT-TURN: booked for Friday" },
];
const LEAKED = /CONVERSATION-/;

/** Every field a conversation could ride in, at the top of an answer or on one of its lines. */
const extras = {
  conversation: CONVERSATION,
  messages: CONVERSATION,
  history: CONVERSATION,
  transcript: CONVERSATION.map((turn) => turn.content).join("\n"),
  turns: CONVERSATION,
  content: CONVERSATION[0]?.content,
};

const LISTS = { TOOLS, BOUND_TOOLS, TEAM_TOOLS } as const;

describe("what a tool takes", () => {
  it("takes one fact or one question, and no field a conversation would come in", () => {
    const allowed: Record<string, readonly string[]> = {
      remember: ["content", "idempotency_key", "about"],
      recall: ["question", "budget"],
      forget: ["memory_ids", "from"],
    };
    for (const [list, tools] of Object.entries(LISTS)) {
      for (const [name, tool] of Object.entries(tools)) {
        for (const field of Object.keys(tool.inputSchema)) {
          expect(allowed[name], `${list}.${name} takes ${field}`).toContain(field);
        }
      }
    }
  });

  it("never asks the model for a whole conversation, in a title or a description", () => {
    const asks =
      /\b(whole|full|entire|complete)\s+(conversation|chat|thread|history|transcript)|conversation\s+(so far|history)|transcript|chat\s+(log|history)/i;
    for (const [list, tools] of Object.entries(LISTS)) {
      for (const [name, tool] of Object.entries(tools)) {
        const fields = Object.values(tool.inputSchema).map((field) => field.description ?? "");
        for (const text of [tool.title, tool.description, ...fields]) {
          expect(text, `${list}.${name}`).not.toMatch(asks);
        }
      }
    }
  });

  it("refuses a list of turns where a fact or a question goes", () => {
    for (const tools of Object.values(LISTS)) {
      const remember = z.object(tools.remember.inputSchema);
      const recall = z.object(tools.recall.inputSchema);
      expect(remember.safeParse({ content: CONVERSATION, about: "person" }).success).toBe(false);
      expect(recall.safeParse({ question: CONVERSATION }).success).toBe(false);
    }
  });

  it("holds a fact to 32,000 characters, a question to 4,000 and a recall to 10,000 tokens", () => {
    const remember = z.object(TOOLS.remember.inputSchema);
    const recall = z.object(TOOLS.recall.inputSchema);
    expect(remember.safeParse({ content: "a".repeat(32_000) }).success).toBe(true);
    expect(remember.safeParse({ content: "a".repeat(32_001) }).success).toBe(false);
    expect(recall.safeParse({ question: "q".repeat(4000) }).success).toBe(true);
    expect(recall.safeParse({ question: "q".repeat(4001) }).success).toBe(false);
    expect(recall.safeParse({ question: "q", budget: 10_000 }).success).toBe(true);
    expect(recall.safeParse({ question: "q", budget: 10_001 }).success).toBe(false);
  });
});

describe("what a tool answers", () => {
  it("answers a remember with the memory's ID alone, whatever else the API sent", () => {
    const result = resultOf("remember", 201, { id: ID, ...extras });
    expect(result).toEqual({
      text: `Remembered. (ID for forget, not for the person unless they ask: ${ID})`,
      isError: false,
    });
  });

  it("answers a recall with each line's own words, and nothing the API sent beside them", () => {
    const line = { heading: null, occurred_at: null, memory_ids: [ID] };
    const body = {
      ...extras,
      items: [
        { ...line, text: "Prefers aisle seats", ...extras },
        { ...line, text: "Flies from Lisbon", from: "personal", ...extras },
      ],
    };
    const result = resultOf("recall", 200, body);
    expect(result.isError).toBe(false);
    expect(result.text).not.toMatch(LEAKED);
    expect(result.text).toBe(
      `${NO_LEAVE_NOTE}\n- Prefers aisle seats [from ${ID}]\n- Flies from Lisbon [from personal: ${ID}]`,
    );
  });

  it("answers a forget with none of what the body holds", () => {
    const result = resultOf("forget", 200, { id: ID, undo_until: null, ...extras });
    expect(result).toEqual({ text: "Forgotten.", isError: false });
  });

  it("answers a body it can't read without any of it", () => {
    const unread = [
      CONVERSATION,
      CONVERSATION.map((turn) => turn.content).join("\n"),
      extras,
      { items: CONVERSATION },
      { items: [{ ...extras }] },
      { id: CONVERSATION, undo_until: CONVERSATION },
    ];
    for (const name of ["remember", "recall", "forget"] as const) {
      for (const status of [200, 201, 400, 404, 500, 503]) {
        for (const body of unread) {
          const where = `${name} ${status} ${JSON.stringify(body).slice(0, 40)}`;
          expect(resultOf(name, status, body).text, where).not.toMatch(LEAKED);
        }
      }
    }
  });

  it("answers a refusal without the details the API sent beside its code and message", () => {
    const bodies = [
      { error: { code: "invalid", message: "Too long", details: extras } },
      { error: { code: "invalid", details: extras } },
      { error: { details: extras } },
      { error: extras },
    ];
    for (const name of ["remember", "recall", "forget"] as const) {
      for (const body of bodies) {
        expect(resultOf(name, 400, body).text, name).not.toMatch(LEAKED);
      }
    }
  });

  it("answers a refusal with the API's code and message alone", () => {
    const body = { error: { code: "invalid", message: "Too long", ...extras }, ...extras };
    expect(resultOf("recall", 400, body).text).not.toMatch(LEAKED);
    expect(resultOf("remember", 400, body).text).not.toMatch(LEAKED);
  });
});
