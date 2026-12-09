// Metaphor's remote MCP server from plain MCP, with no AI framework: list the tools, then call
// recall. Any MCP client reaches the same server and tools.
//
// The server takes an OAuth access token for one person, never an API key. An MCP client gets
// one when the person signs in to Metaphor from it; the MCP SDK's OAuth support runs that
// sign-in. For a server that acts for its users, use the API with an API key, as the other
// examples do. Run with a token of your own, never committed:
//   METAPHOR_MCP_TOKEN=... node src/mcp.ts "What do I prefer for code review?"

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export const MCP_URL = "https://mcp.metaphorlabs.io/mcp";

/** Connects to the server with a person's access token. Close the client when done. */
export async function connect(options: { token: string; url?: string }): Promise<Client> {
  const client = new Client({ name: "metaphor-example", version: "0.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(options.url ?? MCP_URL), {
    requestInit: { headers: { Authorization: `Bearer ${options.token}` } },
  });
  await client.connect(transport);
  return client;
}

/** The tools' names, then the text of a recall for the question. */
export async function recallOverMcp(
  client: Client,
  question: string,
): Promise<{ tools: string[]; text: string }> {
  const { tools } = await client.listTools();
  const result = await client.callTool({ name: "recall", arguments: { question } });
  if (result.isError === true) throw new Error(`recall failed: ${textOf(result.content)}`);
  return { tools: tools.map((each) => each.name), text: textOf(result.content) };
}

function textOf(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((part: unknown) =>
      typeof part === "object" && part !== null && "text" in part && typeof part.text === "string"
        ? [part.text]
        : [],
    )
    .join("\n");
}

if (import.meta.main) {
  const token = process.env.METAPHOR_MCP_TOKEN;
  if (token === undefined) throw new Error("Set METAPHOR_MCP_TOKEN to an OAuth access token.");
  const client = await connect({ token });
  try {
    console.log(
      await recallOverMcp(client, process.argv[2] ?? "What do I prefer for code review?"),
    );
  } finally {
    await client.close();
  }
}
