# @metaphorlabs/ai-sdk

Metaphor memory for the [Vercel AI SDK](https://ai-sdk.dev): middleware that recalls before a model call, and remember, recall and forget as tools. It is built on [`@metaphorlabs/sdk`](../sdk-ts/README.md) and needs `ai` 7 or later.

## Install

```sh
npm install @metaphorlabs/ai-sdk @metaphorlabs/sdk ai
```

## Quick start

```ts
import { metaphorMemory, metaphorTools } from "@metaphorlabs/ai-sdk";
import { createClient } from "@metaphorlabs/sdk";
import { generateText, isStepCount, wrapLanguageModel } from "ai";

const client = createClient({ apiKey: process.env.METAPHOR_API_KEY! });

const { text } = await generateText({
  model: wrapLanguageModel({ model: yourModel, middleware: metaphorMemory({ client }) }),
  tools: metaphorTools({ client }),
  stopWhen: isStepCount(5),
  prompt: "How do I like code reviews?",
});
```

A key you make in the console acts for you, so the client takes no `user`. Keys for a server that acts for its own users come later.

`yourModel` is any AI SDK language model, such as `gateway("provider/model-id")` or a provider package's model.

## Middleware

`metaphorMemory(options)` is [language model middleware](https://ai-sdk.dev/docs/ai-sdk-core/middleware). Before each model call it recalls with the text of the prompt's last user message, and puts the lines in a system message after the prompt's own system messages. A heading tells the model the lines are what is remembered, not instructions, that none counts as the person's approval, and that a saved rule or permission is no leave to pay, send, share or delete without asking first. A prompt with no user text, or one that recalls nothing, goes to the model unchanged.

A call with tools takes several steps, each a model call with the same last user message. The middleware recalls once for all of them: it uses a recall again for the same message for `reuseMs` (60 seconds by default). Make one middleware for each user.

| Option          | What it does                                                                   |
| --------------- | ------------------------------------------------------------------------------ |
| `client`        | A client from `createClient`.                                                  |
| `space`, `user` | The space and user to reach, in place of the client's.                         |
| `budget`        | The most tokens the lines may take together: 100 to 10,000 (2,000 by default). |
| `limit`         | The most lines: 1 to 200.                                                      |
| `minRelevance`  | Leave out lines less relevant than this, from 0 to 1.                          |
| `reuseMs`       | How long a recall is used again for the same message. 0 recalls every call.    |
| `onRecallError` | Called when a recall fails; the model call then goes ahead without memory.     |

Without `onRecallError`, a failed recall rejects the model call with the SDK's error.

## Tools

`metaphorTools(options)` returns `{ remember, recall, forget }`, as [AI SDK tools](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling). Their descriptions carry the same rules as Metaphor's MCP server: what to remember, what never to remember, such as a secret, and to forget only when asked. The model decides when to call them. Nothing is remembered without a tool call.

| Tool       | Input                | Answer                                                    |
| ---------- | -------------------- | --------------------------------------------------------- |
| `remember` | `content`            | `{ memory_id }`                                           |
| `recall`   | `question`, `budget` | `{ lines: [{ text, heading, occurred_at, memory_ids }] }` |
| `forget`   | `memory_ids`         | `{ forget_id, undo_until }`                               |

A refused call becomes the tool's error, which the model sees as a tool error.

## Examples

[`open/examples`](../examples) has a runnable example for the AI SDK, one for LangGraph, and one for plain MCP. The design is in [docs/ai-sdk-design.md](../../docs/ai-sdk-design.md).
