// The Vercel AI SDK with Metaphor memory: the middleware recalls before each model call, and
// the tools let the model remember and forget.
//
// Run with your own keys, never committed:
//   METAPHOR_API_KEY=... METAPHOR_USER=... AI_GATEWAY_API_KEY=... AI_GATEWAY_MODEL=... \
//     node src/vercel-ai-sdk.ts "What do I prefer for code review?"
// AI_GATEWAY_MODEL is a model ID from the Vercel AI Gateway. Any other AI SDK provider's model
// works the same way in place of `gateway(...)`.

import { metaphorMemory, metaphorTools } from "@metaphorlabs/ai-sdk";
import { type Client, createClient } from "@metaphorlabs/sdk";
import { gateway, generateText, isStepCount, type LanguageModel, wrapLanguageModel } from "ai";

/** The model a call goes to, as `wrapLanguageModel` takes it. */
type Model = Parameters<typeof wrapLanguageModel>[0]["model"];

export async function answer(options: {
  model: Model;
  client: Client;
  question: string;
}): Promise<string> {
  const model: LanguageModel = wrapLanguageModel({
    model: options.model,
    middleware: metaphorMemory({ client: options.client }),
  });
  const { text } = await generateText({
    model,
    tools: metaphorTools({ client: options.client }),
    // One step for each tool call, and one for the answer.
    stopWhen: isStepCount(5),
    system: "Answer in a few sentences.",
    prompt: options.question,
  });
  return text;
}

if (import.meta.main) {
  const client = createClient({
    apiKey: process.env.METAPHOR_API_KEY ?? "",
    // A key of your own server acts for the user it names. A key held to one user may leave it out.
    ...(process.env.METAPHOR_USER === undefined ? {} : { user: process.env.METAPHOR_USER }),
  });
  const modelId = process.env.AI_GATEWAY_MODEL;
  if (modelId === undefined) throw new Error("Set AI_GATEWAY_MODEL to an AI Gateway model ID.");
  const question = process.argv[2] ?? "What do I prefer for code review?";
  console.log(await answer({ model: gateway(modelId), client, question }));
}
