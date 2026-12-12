// The command from end to end: what it shows, when it asks, and what it changes.

import { mkdir, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PRODUCTION_MCP_ADDRESS } from "../src/addresses.ts";
import { type Io, main } from "../src/cli.ts";
import { type Machine, machine } from "./fixtures.ts";

let m: Machine;
beforeEach(async () => {
  m = await machine();
});
afterEach(() => m.cleanup());

interface Session extends Io {
  readonly output: () => string;
  readonly asked: string[];
}

function session(answer: string | undefined): Session {
  const chunks: string[] = [];
  const asked: string[] = [];
  return {
    out: (text) => chunks.push(text),
    err: (text) => chunks.push(text),
    ask:
      answer === undefined
        ? undefined
        : async (question) => {
            asked.push(question);
            return answer;
          },
    output: () => chunks.join(""),
    asked,
  };
}

const cursorFile = () => join(m.home, ".cursor", "mcp.json");

async function everyAgent() {
  await m.command("claude");
  await m.command("codex");
  await mkdir(join(m.home, ".cursor"));
}

describe("setup", () => {
  it("prints its usage", async () => {
    const io = session(undefined);
    expect(await main(["--help"], io, m.host)).toBe(0);
    expect(io.output()).toContain("--dry-run");
  });

  it("refuses an option or agent it doesn't know, and an address of any kind", async () => {
    for (const argv of [["--nope"], ["--agent", "vim"], ["--agent"], ["--url", "https://x.test"]]) {
      const io = session(undefined);
      expect(await main(argv, io, m.host)).toBe(2);
    }
  });

  it("gives the name and address when it finds no agent", async () => {
    const io = session("y");
    expect(await main([], io, m.host)).toBe(0);
    expect(io.output()).toContain(`metaphor`);
    expect(io.output()).toContain(PRODUCTION_MCP_ADDRESS);
    expect(io.asked).toEqual([]);
  });

  it("shows every change and makes none on a dry run", async () => {
    await everyAgent();
    const io = session("y");
    expect(await main(["--dry-run"], io, m.host)).toBe(0);
    const shown = io.output();
    expect(shown).toContain(
      `claude mcp add --transport http --scope user metaphor ${PRODUCTION_MCP_ADDRESS}`,
    );
    expect(shown).toContain(`codex mcp add metaphor --url ${PRODUCTION_MCP_ADDRESS}`);
    expect(shown).toContain("~/.cursor/mcp.json");
    expect(shown).toContain(`+    "metaphor": {`);
    expect(io.asked).toEqual([]);
    expect(m.ran).toEqual([]);
    await expect(readFile(cursorFile())).rejects.toThrow();
  });

  it("changes nothing without a terminal to ask in, unless told yes", async () => {
    await everyAgent();
    const io = session(undefined);
    expect(await main([], io, m.host)).toBe(1);
    expect(io.output()).toContain("--yes");
    expect(m.ran).toEqual([]);
    await expect(readFile(cursorFile())).rejects.toThrow();
  });

  it("changes nothing when the person says no", async () => {
    await everyAgent();
    const io = session("n");
    expect(await main([], io, m.host)).toBe(1);
    expect(io.asked).toHaveLength(1);
    expect(m.ran).toEqual([]);
    await expect(readFile(cursorFile())).rejects.toThrow();
  });

  it("makes every change once the person says yes, then says how to sign in", async () => {
    await everyAgent();
    const io = session("y");
    expect(await main([], io, m.host)).toBe(0);
    expect(m.ran.map((run) => run.args.slice(0, 2).join(" "))).toEqual(["mcp add", "mcp add"]);
    expect(JSON.parse(await readFile(cursorFile(), "utf8"))).toEqual({
      mcpServers: { metaphor: { url: PRODUCTION_MCP_ADDRESS } },
    });
    expect(io.output()).toContain("claude mcp login metaphor");
    expect(io.output()).toContain("Cursor: made ~/.cursor/mcp.json.");
  });

  it("says a file it changed was updated", async () => {
    await m.file(".cursor/mcp.json", '{ "mcpServers": {} }\n');
    const io = session(undefined);
    expect(await main(["-y", "--agent", "cursor"], io, m.host)).toBe(0);
    expect(io.output()).toContain("Cursor: updated ~/.cursor/mcp.json.");
  });

  it("makes them without asking under --yes, for the agents named", async () => {
    await everyAgent();
    const io = session(undefined);
    expect(await main(["--yes", "--agent", "cursor"], io, m.host)).toBe(0);
    expect(m.ran).toEqual([]);
    expect(JSON.parse(await readFile(cursorFile(), "utf8")).mcpServers.metaphor.url).toBe(
      PRODUCTION_MCP_ADDRESS,
    );
  });

  it("takes no option for another server, staging's included", async () => {
    await mkdir(join(m.home, ".cursor"));
    const io = session(undefined);
    expect(await main(["--staging", "-y"], io, m.host)).toBe(2);
    await expect(readFile(cursorFile(), "utf8")).rejects.toThrow();
  });

  it("asks nothing when everything is already set up", async () => {
    await m.file(
      ".cursor/mcp.json",
      JSON.stringify({ mcpServers: { metaphor: { url: PRODUCTION_MCP_ADDRESS } } }),
    );
    const io = session("y");
    expect(await main([], io, m.host)).toBe(0);
    expect(io.asked).toEqual([]);
    expect(io.output()).toContain("Already");
  });

  it("goes on to the next agent when one fails, and exits 1", async () => {
    await everyAgent();
    m.exits.set("claude", 1);
    const io = session("y");
    expect(await main([], io, m.host)).toBe(1);
    expect(m.ran).toHaveLength(2);
    expect(JSON.parse(await readFile(cursorFile(), "utf8")).mcpServers.metaphor.url).toBe(
      PRODUCTION_MCP_ADDRESS,
    );
  });

  it("exits 1 when it could set an agent up only by hand", async () => {
    await m.file(".cursor/mcp.json", "{ not json");
    const io = session(undefined);
    expect(await main(["--agent", "cursor", "--yes"], io, m.host)).toBe(1);
    expect(io.output()).toContain("Add this yourself");
  });

  it("exits 1 when one agent needs a hand and the others were set up", async () => {
    await m.command("claude");
    await m.file(".cursor/mcp.json", "{ not json");
    const io = session(undefined);
    expect(await main(["--yes"], io, m.host)).toBe(1);
    expect(m.ran).toHaveLength(1);
  });

  it("prints no control character, even from a file's path", async () => {
    const target = join(m.root, "dot\u001b[2J\u001b]0;x\u0007files.json");
    await writeFile(target, "{}\n");
    await mkdir(join(m.home, ".cursor"));
    await symlink(target, cursorFile());
    const io = session(undefined);
    await main(["--agent", "cursor", "--dry-run"], io, m.host);
    expect(io.output()).toContain("files.json");
    const codes = [...io.output()].map((char) => char.codePointAt(0) ?? 0);
    expect(
      codes.filter((code) => code !== 0x0a && (code < 0x20 || (code >= 0x7f && code <= 0x9f))),
    ).toEqual([]);
  });

  it("prints the commands on Windows and runs none", async () => {
    const win = await machine("win32");
    try {
      await (await import("node:fs/promises")).writeFile(join(win.bin, "claude.cmd"), "");
      const io = session("y");
      expect(await main([], io, { ...win.host, env: { PATH: win.bin } })).toBe(0);
      expect(win.ran).toEqual([]);
      expect(io.output()).toContain("Run it yourself");
    } finally {
      await win.cleanup();
    }
  });

  it("shows each new agent's entry in full, and masks another server's key", async () => {
    const other =
      '"other": { "url": "https://other.test", "headers": { "Authorization": "Bearer hush" } }';
    await m.file(".copilot/mcp-config.json", `{ "mcpServers": { ${other} } }`);
    await m.file(".config/devin/mcp_config.json", `{ "mcpServers": { ${other} } }`);
    await m.file(".gemini/settings.json", `{ "mcpServers": { ${other} } }`);
    const io = session(undefined);
    const argv = ["--dry-run", "--agent", "vscode", "--agent", "windsurf", "--agent", "gemini"];
    expect(await main(argv, io, m.host)).toBe(0);
    const shown = io.output();
    expect(shown).not.toContain("hush");
    expect(shown).not.toContain("other.test");
    expect(shown).toContain('"type":"http"');
    expect(shown).toContain('"tools":["*"]');
    expect(shown).toContain(`"serverUrl":"${PRODUCTION_MCP_ADDRESS}"`);
    expect(shown).toContain(`"httpUrl":"${PRODUCTION_MCP_ADDRESS}"`);
    expect(m.ran).toEqual([]);
  });
});

describe("setup --remove", () => {
  it("says there is nothing to remove, and exits 0, when nothing is set up", async () => {
    await everyAgent();
    const io = session("y");
    expect(await main(["--remove"], io, m.host)).toBe(0);
    expect(io.output()).toContain("Nothing to remove");
    expect(io.asked).toEqual([]);
    expect(m.ran).toEqual([]);
  });

  it("exits 0 when it finds no agent", async () => {
    const io = session("y");
    expect(await main(["--remove"], io, m.host)).toBe(0);
    expect(io.output()).toContain("nothing to remove");
  });

  it("exits 0 for a named agent that isn't on the machine", async () => {
    for (const agent of ["codex", "claude-code", "cursor"]) {
      const io = session("y");
      expect(await main(["--remove", "--agent", agent], io, m.host), agent).toBe(0);
      expect(io.output()).toContain("Nothing to remove");
    }
  });

  it("takes out an entry left for an agent it doesn't find", async () => {
    const entry = `{ "mcpServers": { "metaphor": { "serverUrl": "${PRODUCTION_MCP_ADDRESS}" } } }`;
    await m.file(".config/devin/mcp_config.json", entry);
    await m.file(".copilot/mcp-config.json", entry);
    const io = session("y");
    expect(await main(["--remove", "--yes"], io, m.host)).toBe(0);
    expect(io.output()).toContain("Windsurf: updated");
    expect(io.output()).toContain("VS Code: updated");
    expect(io.output()).not.toContain("Gemini CLI");
    for (const file of [".config/devin/mcp_config.json", ".copilot/mcp-config.json"]) {
      expect(await readFile(join(m.home, file), "utf8")).not.toContain(PRODUCTION_MCP_ADDRESS);
    }
  });

  it("shows what it would take out and changes nothing on a dry run", async () => {
    const before = `{ "mcpServers": { "metaphor": { "url": "${PRODUCTION_MCP_ADDRESS}" } } }`;
    await m.file(".cursor/mcp.json", before);
    const io = session("y");
    expect(await main(["--remove", "--dry-run"], io, m.host)).toBe(0);
    expect(io.output()).toContain(`"metaphor"`);
    expect(io.asked).toEqual([]);
    expect(await readFile(cursorFile(), "utf8")).toBe(before);
  });

  it("asks once, then takes the server out of each agent, with no sign-in after", async () => {
    await everyAgent();
    await m.file(".claude.json", JSON.stringify({ mcpServers: { metaphor: {} } }));
    await m.file(
      ".codex/config.toml",
      `[mcp_servers.metaphor]\nurl = "${PRODUCTION_MCP_ADDRESS}"\n`,
    );
    await m.file(
      ".cursor/mcp.json",
      JSON.stringify({ mcpServers: { metaphor: { url: PRODUCTION_MCP_ADDRESS }, other: {} } }),
    );
    const io = session("y");
    expect(await main(["--remove"], io, m.host)).toBe(0);
    expect(io.asked).toHaveLength(1);
    expect(m.ran.map((run) => run.args.join(" "))).toEqual([
      "mcp remove --scope user metaphor",
      "mcp logout metaphor",
      "mcp remove metaphor",
    ]);
    expect(JSON.parse(await readFile(cursorFile(), "utf8"))).toEqual({ mcpServers: { other: {} } });
    expect(io.output()).toContain("Claude Code: removed.");
    expect(io.output()).not.toContain("sign in");
  });

  it("leaves a file that changed, became unreadable or went away while it asked", async () => {
    const before = `{ "mcpServers": { "metaphor": { "url": "${PRODUCTION_MCP_ADDRESS}" }, "other": {} } }\n`;
    const edited = '{ "mcpServers": { "other": {} } }\n';
    const notText = Buffer.from([0x7b, 0xff, 0x7d]);
    const cases: { name: string; edit: () => Promise<void>; check: () => Promise<void> }[] = [
      {
        name: "edited",
        edit: () => writeFile(cursorFile(), edited),
        check: async () => expect(await readFile(cursorFile(), "utf8")).toBe(edited),
      },
      {
        name: "not UTF-8",
        edit: () => writeFile(cursorFile(), notText),
        check: async () => expect(await readFile(cursorFile())).toEqual(notText),
      },
      {
        name: "a folder",
        edit: async () => {
          await rm(cursorFile());
          await mkdir(cursorFile());
        },
        check: async () => expect((await stat(cursorFile())).isDirectory()).toBe(true),
      },
      {
        name: "deleted",
        edit: () => rm(cursorFile()),
        check: () => expect(stat(cursorFile())).rejects.toThrow(),
      },
    ];
    for (const { name, edit, check } of cases) {
      await rm(join(m.home, ".cursor"), { recursive: true, force: true });
      await m.file(".cursor/mcp.json", before);
      const chunks: string[] = [];
      const io: Io = {
        out: (text) => chunks.push(text),
        err: (text) => chunks.push(text),
        ask: async () => {
          await edit();
          return "y";
        },
      };
      expect(await main(["--remove", "--agent", "cursor"], io, m.host), name).toBe(1);
      expect(chunks.join(""), name).toContain("changed after setup read it");
      await check();
      // No half-written file is left beside it.
      expect(await readdir(join(m.home, ".cursor")), name).toEqual(
        name === "deleted" ? [] : ["mcp.json"],
      );
    }
  });

  it("stops an agent's steps at the first that fails, and exits 1", async () => {
    await m.command("codex");
    await m.file(
      ".codex/config.toml",
      `[mcp_servers.metaphor]\nurl = "${PRODUCTION_MCP_ADDRESS}"\n`,
    );
    m.exits.set("codex", 1);
    const io = session(undefined);
    expect(await main(["--remove", "-y"], io, m.host)).toBe(1);
    expect(m.ran.map((run) => run.args[1])).toEqual(["logout"]);
  });

  it("prints the commands on Windows and runs none", async () => {
    const win = await machine("win32");
    try {
      await writeFile(join(win.bin, "claude.cmd"), "");
      await win.file(".claude.json", JSON.stringify({ mcpServers: { metaphor: {} } }));
      const io = session("y");
      expect(await main(["--remove"], io, { ...win.host, env: { PATH: win.bin } })).toBe(0);
      expect(win.ran).toEqual([]);
      expect(io.output()).toContain("Run it yourself");
      expect(io.output()).toContain("claude mcp remove --scope user metaphor");
    } finally {
      await win.cleanup();
    }
  });
});
