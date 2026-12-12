// How each agent adds Metaphor's server. The console's setup prompt shows the same commands
// and settings (apps/console/src/lib/agent-prompt.ts), so these strings are what a person sees
// there too.

import { readdir, readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { PRODUCTION_MCP_ADDRESS } from "../src/addresses.ts";
import {
  AGENT_NAMES,
  AGENTS,
  CLAUDE_CODE_REMOVE_ARGS,
  CODEX_LOGOUT_ARGS,
  CODEX_REMOVE_ARGS,
  claudeCodeAddArgs,
  codexAddArgs,
  commandLine,
  cursorEntry,
  ENTRY_WORDS,
  geminiEntry,
  opencodeEntry,
  SERVER_NAME,
  SIGN_IN,
  vscodeEntry,
  windsurfEntry,
} from "../src/agents.ts";

const ADDRESS = PRODUCTION_MCP_ADDRESS;

describe("the address", () => {
  it("is Metaphor's MCP server, over https, at /mcp", () => {
    expect(PRODUCTION_MCP_ADDRESS).toBe("https://mcp.metaphorlabs.io/mcp");
  });

  // open/ is published, and staging is Metaphor's own (the console keeps its address).
  it("is the only one the published package names", async () => {
    const root = new URL("../", import.meta.url);
    const files = [
      "README.md",
      "package.json",
      ...(await readdir(new URL("src/", root))).map((name) => `src/${name}`),
    ];
    for (const file of files) {
      const text = await readFile(new URL(file, root), "utf8");
      expect(text, file).not.toMatch(/staging|workers\.dev/i);
    }
  });
});

describe("the agents", () => {
  it("know the server as metaphor", () => {
    expect(SERVER_NAME).toBe("metaphor");
  });

  it("add it for the person in every project, over HTTP, in Claude Code", () => {
    expect(commandLine("claude", claudeCodeAddArgs(ADDRESS))).toBe(
      `claude mcp add --transport http --scope user metaphor ${ADDRESS}`,
    );
    expect(commandLine("claude", CLAUDE_CODE_REMOVE_ARGS)).toBe(
      "claude mcp remove --scope user metaphor",
    );
  });

  it("add it by its address in Codex, and log out before removing it", () => {
    expect(commandLine("codex", codexAddArgs(ADDRESS))).toBe(
      `codex mcp add metaphor --url ${ADDRESS}`,
    );
    expect(commandLine("codex", CODEX_LOGOUT_ARGS)).toBe("codex mcp logout metaphor");
    expect(commandLine("codex", CODEX_REMOVE_ARGS)).toBe("codex mcp remove metaphor");
  });

  it("write only the address, never a header or key", () => {
    expect(cursorEntry(ADDRESS)).toEqual({ url: ADDRESS });
    expect(opencodeEntry(ADDRESS)).toEqual({ type: "remote", url: ADDRESS });
    expect(vscodeEntry(ADDRESS)).toEqual({ type: "http", url: ADDRESS, tools: ["*"] });
    expect(windsurfEntry(ADDRESS)).toEqual({ serverUrl: ADDRESS });
    expect(geminiEntry(ADDRESS)).toEqual({ httpUrl: ADDRESS });
  });

  it("name every string an entry holds but the address, so a diff shows them", () => {
    const entries = [
      cursorEntry(ADDRESS),
      opencodeEntry(ADDRESS),
      vscodeEntry(ADDRESS),
      windsurfEntry(ADDRESS),
      geminiEntry(ADDRESS),
    ];
    const words = entries.flatMap((entry) =>
      Object.values(entry).flatMap((value: unknown) => (Array.isArray(value) ? value : [value])),
    );
    for (const word of words) expect([ADDRESS, ...ENTRY_WORDS]).toContain(word);
  });

  it("each have a name and a way to sign in", () => {
    for (const agent of AGENTS) {
      expect(AGENT_NAMES[agent]).not.toBe("");
      expect(SIGN_IN[agent]).toMatch(/\.$/);
    }
    expect(SIGN_IN["claude-code"]).toContain("claude mcp login metaphor");
    expect(SIGN_IN.codex).toContain("codex mcp login metaphor");
    expect(SIGN_IN.opencode).toContain("opencode mcp auth metaphor");
    expect(SIGN_IN.gemini).toContain("/mcp auth metaphor");
  });
});
