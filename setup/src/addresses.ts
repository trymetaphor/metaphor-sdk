// The one MCP server setup points an agent at. There is no option for any other address:
// a command that wrote whatever address it was handed could be used to send someone's agent,
// and its sign-in, to a server that pretends to be Metaphor.

/** Metaphor's MCP server. */
export const PRODUCTION_MCP_ADDRESS = "https://mcp.metaphorlabs.io/mcp";
