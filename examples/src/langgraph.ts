// LangGraph with Metaphor memory: a graph that recalls for the person's latest message, then
// runs a model that can remember, recall and forget with tools, until it answers.
//
// Run with your own keys, never committed:
//   METAPHOR_API_KEY=... METAPHOR_USER=... LANGCHAIN_MODEL=... node src/langgraph.ts "What do I prefer?"
// LANGCHAIN_MODEL is a model as `initChatModel` takes it, such as `provider:model-id`. Install
// that provider's LangChain package and set its key as its docs say.

import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { SystemMessage } from "@langchain/core/messages";
import { type StructuredToolInterface, tool } from "@langchain/core/tools";
import { Annotation, END, MessagesAnnotation, START, StateGraph } from "@langchain/langgraph";
import { ToolNode, toolsCondition } from "@langchain/langgraph/prebuilt";
import { contextOf } from "@metaphorlabs/ai-sdk";
import { TOOLS } from "@metaphorlabs/mcp";
import { type Client, createClient } from "@metaphorlabs/sdk";
import { initChatModel } from "langchain/chat_models/universal";
import { z } from "zod";

/** Remember, recall and forget as LangChain tools, with the MCP server's descriptions and inputs. */
export function metaphorLangChainTools(client: Client): StructuredToolInterface[] {
  return [
    tool(
      async ({ content }) => {
        const written = await client.remember({ content });
        return JSON.stringify({ memory_id: written.id });
      },
      {
        name: "remember",
        description: TOOLS.remember.description,
        schema: z.object({ content: TOOLS.remember.inputSchema.content }),
      },
    ),
    tool(
      async ({ question, budget }) => {
        const recall = await client.recall({ question, budget });
        return JSON.stringify({ lines: recall.items });
      },
      {
        name: "recall",
        description: TOOLS.recall.description,
        schema: z.object(TOOLS.recall.inputSchema),
      },
    ),
    tool(
      async ({ memory_ids }) => {
        const forget = await client.forget({ memory_ids });
        return JSON.stringify({ forget_id: forget.id, undo_until: forget.undo_until });
      },
      {
        name: "forget",
        description: TOOLS.forget.description,
        schema: z.object(TOOLS.forget.inputSchema),
      },
    ),
  ];
}

/** The graph's state: the messages, and what was recalled for the latest one. */
const State = Annotation.Root({
  ...MessagesAnnotation.spec,
  memory: Annotation<string | null>({ reducer: (_, next) => next, default: () => null }),
});

/**
 * START → recall → agent ⇄ tools → END. The recalled lines go to the model as a system message
 * at the start of every call, and are not added to the messages the graph keeps.
 */
export function buildGraph(options: { model: BaseChatModel; client: Client }) {
  const tools = metaphorLangChainTools(options.client);
  if (options.model.bindTools === undefined) {
    throw new TypeError("The model must take tools (bindTools).");
  }
  const model = options.model.bindTools(tools);

  return new StateGraph(State)
    .addNode("recall", async (state) => {
      const question = state.messages.findLast((message) => message.type === "human")?.text;
      if (question === undefined || question.trim() === "") return { memory: null };
      const recall = await options.client.recall(question.slice(-4000));
      return { memory: recall.items.length === 0 ? null : contextOf(recall) };
    })
    .addNode("agent", async (state) => {
      const memory = state.memory === null ? [] : [new SystemMessage(state.memory)];
      return { messages: [await model.invoke([...memory, ...state.messages])] };
    })
    .addNode("tools", new ToolNode(tools))
    .addEdge(START, "recall")
    .addEdge("recall", "agent")
    .addConditionalEdges("agent", toolsCondition, ["tools", END])
    .addEdge("tools", "agent")
    .compile();
}

if (import.meta.main) {
  const client = createClient({
    apiKey: process.env.METAPHOR_API_KEY ?? "",
    ...(process.env.METAPHOR_USER === undefined ? {} : { user: process.env.METAPHOR_USER }),
  });
  const modelName = process.env.LANGCHAIN_MODEL;
  if (modelName === undefined) throw new Error("Set LANGCHAIN_MODEL, such as provider:model-id.");
  const graph = buildGraph({ model: await initChatModel(modelName), client });
  const question = process.argv[2] ?? "What do I prefer for code review?";
  const result = await graph.invoke({ messages: [{ role: "user", content: question }] });
  console.log(result.messages.at(-1)?.text);
}
