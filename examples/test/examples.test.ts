// The examples run against a stand-in API and mock models: no real key, no paid model call.

import { AIMessage, HumanMessage, SystemMessage } from "@langchain/core/messages";
import { fakeModel } from "@langchain/core/testing";
import { TOOLS } from "@metaphorlabs/mcp";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import { buildGraph } from "../src/langgraph.ts";
import { recallOverMcp } from "../src/mcp.ts";
import { answer } from "../src/vercel-ai-sdk.ts";
import { fakeApi, MEMORY_ID, oneLine } from "./fake-api.ts";

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};
const finished = (unified: "stop" | "tool-calls") => ({ unified, raw: undefined });

describe("vercel-ai-sdk", () => {
  it("answers with recalled memory, and remembers through a tool", async () => {
    const api = fakeApi({ user: "user-1" });
    api.recalls.push(oneLine("Ana prefers short code reviews"));
    const model = new MockLanguageModelV4({
      doGenerate: [
        {
          content: [
            {
              type: "tool-call",
              toolCallId: "call-1",
              toolName: "remember",
              input: JSON.stringify({ content: "Ana asked about code reviews" }),
            },
          ],
          finishReason: finished("tool-calls"),
          usage,
          warnings: [],
        },
        {
          content: [{ type: "text", text: "Keep it short." }],
          finishReason: finished("stop"),
          usage,
          warnings: [],
        },
      ],
    });

    const text = await answer({ model, client: api.client, question: "How should I review?" });

    expect(text).toBe("Keep it short.");
    expect(api.seen.map((each) => each.path)).toEqual([
      "/v1/spaces/personal/recall",
      "/v1/spaces/personal/memories",
    ]);
    const first = model.doGenerateCalls[0]?.prompt ?? [];
    expect(JSON.stringify(first)).toContain("Ana prefers short code reviews");
  });
});

describe("langgraph", () => {
  it("recalls, calls the remember tool, then answers", async () => {
    const api = fakeApi({ user: "user-1" });
    api.recalls.push(oneLine("Ana prefers short code reviews"));
    const model = fakeModel()
      .respondWithTools([
        { name: "remember", args: { content: "Ana asked about code reviews" }, id: "call-1" },
      ])
      .respond(new AIMessage("Keep it short."));

    const graph = buildGraph({ model, client: api.client });
    const result = await graph.invoke({ messages: [new HumanMessage("How should I review?")] });

    expect(result.messages.at(-1)?.text).toBe("Keep it short.");
    expect(result.messages.at(-2)?.text).toContain(MEMORY_ID);
    expect(api.seen.map((each) => each.path)).toEqual([
      "/v1/spaces/personal/recall",
      "/v1/spaces/personal/memories",
    ]);
    // Every model call starts with the recalled lines, which the graph does not keep.
    for (const call of model.calls) {
      const [system] = call.messages;
      expect(system).toBeInstanceOf(SystemMessage);
      expect(system?.text).toContain("Ana prefers short code reviews");
    }
    expect(result.messages.some((message) => message instanceof SystemMessage)).toBe(false);
  });

  it("calls the model without memory when recall finds nothing", async () => {
    const api = fakeApi();
    const model = fakeModel().respond(new AIMessage("I don't know yet."));

    const graph = buildGraph({ model, client: api.client });
    await graph.invoke({ messages: [new HumanMessage("What do I prefer?")] });

    expect(model.calls[0]?.messages.map((message) => message.type)).toEqual(["human"]);
  });
});

describe("mcp", () => {
  it("lists the tools and recalls", async () => {
    const server = new McpServer({ name: "stand-in", version: "0.0.0" });
    const questions: string[] = [];
    server.registerTool(
      "recall",
      { description: TOOLS.recall.description, inputSchema: TOOLS.recall.inputSchema },
      async ({ question }) => {
        questions.push(question);
        return { content: [{ type: "text", text: "- Preferences: Ana prefers short reviews" }] };
      },
    );
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: "test", version: "0.0.0" });
    await client.connect(clientSide);

    const result = await recallOverMcp(client, "What do I prefer?");

    expect(result).toEqual({
      tools: ["recall"],
      text: "- Preferences: Ana prefers short reviews",
    });
    expect(questions).toEqual(["What do I prefer?"]);
    await client.close();
  });
});
