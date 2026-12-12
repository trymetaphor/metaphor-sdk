// What setup finds on a machine, and the change it works out for each agent before asking.

import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PRODUCTION_MCP_ADDRESS as ADDRESS } from "../src/addresses.ts";
import { detectAgents, planAgent } from "../src/plan.ts";
import { type Machine, machine } from "./fixtures.ts";

let m: Machine;
beforeEach(async () => {
  m = await machine();
});
afterEach(() => m.cleanup());

describe("detectAgents", () => {
  it("finds nothing on an empty machine", async () => {
    expect(await detectAgents(m.host)).toEqual([]);
  });

  it("finds commands on PATH and settings folders", async () => {
    await m.command("claude");
    await m.command("codex");
    await mkdir(join(m.home, ".cursor"));
    await mkdir(join(m.home, ".config", "opencode"), { recursive: true });
    expect(await detectAgents(m.host)).toEqual(["claude-code", "codex", "cursor", "opencode"]);
  });

  it("finds OpenCode's folder under XDG_CONFIG_HOME, and its command", async () => {
    const xdg = join(m.root, "xdg");
    await mkdir(join(xdg, "opencode"), { recursive: true });
    expect(await detectAgents({ ...m.host, env: { ...m.host.env, XDG_CONFIG_HOME: xdg } })).toEqual(
      ["opencode"],
    );
    await m.command("cursor-agent");
    expect(await detectAgents(m.host)).toEqual(["cursor"]);
  });

  it("ignores a file that isn't executable, and PATH entries that aren't absolute", async () => {
    await writeFile(join(m.bin, "claude"), "");
    await chmod(join(m.bin, "claude"), 0o644);
    const host = { ...m.host, env: { PATH: `.:bin::${m.bin}` } };
    expect(await detectAgents(host)).toEqual([]);
  });

  it("finds a command's .cmd on Windows", async () => {
    const win = await machine("win32");
    try {
      await writeFile(join(win.bin, "claude.CMD"), "");
      const host = { ...win.host, env: { Path: win.bin, PATHEXT: ".EXE;.CMD" } };
      expect(await detectAgents(host)).toEqual(["claude-code"]);
    } finally {
      await win.cleanup();
    }
  });
});

describe("Claude Code", () => {
  it("runs Claude Code's own command, at user scope", async () => {
    const claude = await m.command("claude");
    expect(await planAgent("claude-code", ADDRESS, m.host)).toEqual({
      agent: "claude-code",
      kind: "run",
      runnable: true,
      steps: [
        {
          program: "claude",
          path: claude,
          args: ["mcp", "add", "--transport", "http", "--scope", "user", "metaphor", ADDRESS],
        },
      ],
      notes: [],
    });
  });

  it("does nothing when the server is already there", async () => {
    await m.command("claude");
    await m.file(
      ".claude.json",
      JSON.stringify({ mcpServers: { metaphor: { type: "http", url: ADDRESS } } }),
    );
    expect(await planAgent("claude-code", ADDRESS, m.host)).toMatchObject({ kind: "same" });
  });

  it("removes a server at another address before adding", async () => {
    await m.command("claude");
    await m.file(
      ".claude.json",
      JSON.stringify({ mcpServers: { metaphor: { type: "http", url: "https://x.test/mcp" } } }),
    );
    const change = await planAgent("claude-code", ADDRESS, m.host);
    if (change.kind !== "run") throw new Error(change.kind);
    expect(change.steps.map((step) => step.args.slice(0, 2).join(" "))).toEqual([
      "mcp remove",
      "mcp add",
    ]);
  });

  it("removes any entry under the name before adding, whatever its shape", async () => {
    await m.command("claude");
    await m.file(".claude.json", JSON.stringify({ mcpServers: { metaphor: "oops" } }));
    const change = await planAgent("claude-code", ADDRESS, m.host);
    if (change.kind !== "run") throw new Error(change.kind);
    expect(change.steps.map((step) => step.args[1])).toEqual(["remove", "add"]);
  });

  it("treats an empty CLAUDE_CONFIG_DIR as unset, never as the current folder", async () => {
    await m.command("claude");
    await writeFile(
      join(m.root, ".claude.json"),
      JSON.stringify({ mcpServers: { metaphor: { type: "http", url: ADDRESS } } }),
    );
    const host = { ...m.host, env: { ...m.host.env, CLAUDE_CONFIG_DIR: "" } };
    expect(await inFolder(m.root, () => planAgent("claude-code", ADDRESS, host))).toMatchObject({
      kind: "run",
    });
  });

  it("reads CLAUDE_CONFIG_DIR's .claude.json first", async () => {
    await m.command("claude");
    const dir = join(m.root, "claude-config");
    await mkdir(dir);
    await writeFile(
      join(dir, ".claude.json"),
      JSON.stringify({ mcpServers: { metaphor: { type: "http", url: ADDRESS } } }),
    );
    const host = { ...m.host, env: { ...m.host.env, CLAUDE_CONFIG_DIR: dir } };
    expect(await planAgent("claude-code", ADDRESS, host)).toMatchObject({ kind: "same" });
  });

  it("leaves Claude Code alone when Metaphor's plugin brings the server", async () => {
    await m.command("claude");
    await m.file(
      ".claude/settings.json",
      JSON.stringify({ enabledPlugins: { "metaphor@metaphor": true } }),
    );
    expect(await planAgent("claude-code", ADDRESS, m.host)).toMatchObject({
      kind: "same",
      reason: expect.stringContaining("plugin"),
    });
  });

  it("still adds the server when the plugin is installed but off", async () => {
    await m.command("claude");
    await m.file(
      ".claude/settings.json",
      JSON.stringify({ enabledPlugins: { "metaphor@metaphor": false } }),
    );
    expect(await planAgent("claude-code", ADDRESS, m.host)).toMatchObject({ kind: "run" });
  });

  it("says how to add it by hand when claude isn't on PATH", async () => {
    expect(await planAgent("claude-code", ADDRESS, m.host)).toMatchObject({
      kind: "manual",
      snippet: `claude mcp add --transport http --scope user metaphor ${ADDRESS}`,
    });
  });

  it("prints the command on Windows rather than running it", async () => {
    const win = await machine("win32");
    try {
      await writeFile(join(win.bin, "claude.cmd"), "");
      const host = { ...win.host, env: { PATH: win.bin } };
      expect(await planAgent("claude-code", ADDRESS, host)).toMatchObject({
        kind: "run",
        runnable: false,
      });
    } finally {
      await win.cleanup();
    }
  });
});

describe("Codex", () => {
  it("runs Codex's own command, and says it signs in next", async () => {
    const codex = await m.command("codex");
    const change = await planAgent("codex", ADDRESS, m.host);
    expect(change).toMatchObject({
      kind: "run",
      steps: [
        { program: "codex", path: codex, args: ["mcp", "add", "metaphor", "--url", ADDRESS] },
      ],
    });
    if (change.kind !== "run") return;
    expect(change.notes.join(" ")).toContain("browser");
  });

  it("does nothing when the server is already there, in CODEX_HOME", async () => {
    await m.command("codex");
    const dir = join(m.root, "codex-home");
    await mkdir(dir);
    await writeFile(join(dir, "config.toml"), `[mcp_servers.metaphor]\nurl = "${ADDRESS}"\n`);
    const host = { ...m.host, env: { ...m.host.env, CODEX_HOME: dir } };
    expect(await planAgent("codex", ADDRESS, host)).toMatchObject({ kind: "same" });
  });

  it("treats an empty CODEX_HOME as unset, never as the current folder", async () => {
    await m.command("codex");
    await writeFile(join(m.root, "config.toml"), `[mcp_servers.metaphor]\nurl = "${ADDRESS}"\n`);
    const host = { ...m.host, env: { ...m.host.env, CODEX_HOME: "" } };
    expect(await inFolder(m.root, () => planAgent("codex", ADDRESS, host))).toMatchObject({
      kind: "run",
    });
  });

  it("says it replaces a server at another address", async () => {
    await m.command("codex");
    await m.file(".codex/config.toml", '[mcp_servers.metaphor]\nurl = "https://x.test/mcp"\n');
    const change = await planAgent("codex", ADDRESS, m.host);
    if (change.kind !== "run") throw new Error(change.kind);
    expect(change.notes.join(" ")).toContain("replaces");
  });
});

describe("Cursor", () => {
  it("refuses a file that isn't UTF-8 rather than change bytes it didn't edit", async () => {
    const path = await m.file(".cursor/mcp.json", "{}");
    await writeFile(path, Buffer.from([0x7b, 0x0a, 0x2f, 0x2f, 0x20, 0xe9, 0x0a, 0x7d, 0x0a]));
    const change = await planAgent("cursor", ADDRESS, m.host);
    if (change.kind !== "manual") throw new Error(change.kind);
    expect(change.reason).toContain("UTF-8");
  });

  it("adds the entry to ~/.cursor/mcp.json", async () => {
    await mkdir(join(m.home, ".cursor"));
    const change = await planAgent("cursor", ADDRESS, m.host);
    expect(change).toMatchObject({
      kind: "file",
      path: join(m.home, ".cursor", "mcp.json"),
      before: undefined,
    });
    if (change.kind !== "file") return;
    expect(JSON.parse(change.after)).toEqual({ mcpServers: { metaphor: { url: ADDRESS } } });
  });

  it("does nothing when the entry is already there", async () => {
    await m.file(
      ".cursor/mcp.json",
      JSON.stringify({ mcpServers: { metaphor: { url: ADDRESS } } }),
    );
    expect(await planAgent("cursor", ADDRESS, m.host)).toMatchObject({ kind: "same" });
  });

  it("gives the entry to add by hand when the file can't be read", async () => {
    await m.file(".cursor/mcp.json", "{ nope");
    const change = await planAgent("cursor", ADDRESS, m.host);
    expect(change).toMatchObject({ kind: "manual" });
    if (change.kind !== "manual") return;
    expect(change.snippet).toContain(ADDRESS);
    expect(change.snippet).not.toContain("nope");
  });
});

describe("OpenCode", () => {
  it("makes opencode.json with a remote entry", async () => {
    const change = await planAgent("opencode", ADDRESS, m.host);
    expect(change).toMatchObject({
      kind: "file",
      path: join(m.home, ".config", "opencode", "opencode.json"),
    });
    if (change.kind !== "file") return;
    expect(JSON.parse(change.after)).toEqual({
      mcp: { metaphor: { type: "remote", url: ADDRESS } },
    });
  });

  it("edits opencode.jsonc when that is the one there, and opencode.json first", async () => {
    await m.file(".config/opencode/opencode.jsonc", "{}");
    expect(await planAgent("opencode", ADDRESS, m.host)).toMatchObject({
      path: join(m.home, ".config", "opencode", "opencode.jsonc"),
    });
    await m.file(".config/opencode/opencode.json", "{}");
    expect(await planAgent("opencode", ADDRESS, m.host)).toMatchObject({
      path: join(m.home, ".config", "opencode", "opencode.json"),
    });
  });

  it("updates a version 2 entry in place, so there is never one of each", async () => {
    await m.file(
      ".config/opencode/opencode.json",
      JSON.stringify({ mcp: { servers: { metaphor: { type: "remote", url: "https://x.test" } } } }),
    );
    const change = await planAgent("opencode", ADDRESS, m.host);
    if (change.kind !== "file") throw new Error(change.kind);
    expect(JSON.parse(change.after)).toEqual({
      mcp: { servers: { metaphor: { type: "remote", url: ADDRESS } } },
    });
  });

  it("adds a version 1 entry beside version 2's servers, which version 2 merges", async () => {
    await m.file(
      ".config/opencode/opencode.json",
      JSON.stringify({ mcp: { servers: { other: { type: "remote", url: "https://x.test" } } } }),
    );
    const change = await planAgent("opencode", ADDRESS, m.host);
    if (change.kind !== "file") throw new Error(change.kind);
    expect(JSON.parse(change.after).mcp.metaphor).toEqual({ type: "remote", url: ADDRESS });
  });

  it("replaces both entries whole when the file has one of each, so no old key is left", async () => {
    const old = { type: "remote", url: "https://old.test/mcp", headers: { Authorization: "x" } };
    await m.file(
      ".config/opencode/opencode.json",
      JSON.stringify({ mcp: { metaphor: old, servers: { metaphor: old } } }),
    );
    const change = await planAgent("opencode", ADDRESS, m.host);
    if (change.kind !== "file") throw new Error(change.kind);
    const entry = { type: "remote", url: ADDRESS };
    expect(JSON.parse(change.after)).toEqual({
      mcp: { metaphor: entry, servers: { metaphor: entry } },
    });
  });

  it("edits the file that holds the entry, since OpenCode merges both files", async () => {
    await m.file(".config/opencode/opencode.json", "{}");
    await m.file(
      ".config/opencode/opencode.jsonc",
      JSON.stringify({ mcp: { metaphor: { type: "remote", url: "https://old.test/mcp" } } }),
    );
    const change = await planAgent("opencode", ADDRESS, m.host);
    expect(change).toMatchObject({
      kind: "file",
      path: join(m.home, ".config", "opencode", "opencode.jsonc"),
    });
  });

  it("leaves it to the person when more than one file holds an entry", async () => {
    const text = JSON.stringify({ mcp: { metaphor: { type: "remote", url: "https://old.test" } } });
    await m.file(".config/opencode/opencode.json", text);
    await m.file(".config/opencode/opencode.jsonc", text);
    const change = await planAgent("opencode", ADDRESS, m.host);
    if (change.kind !== "manual") throw new Error(change.kind);
    expect(change.reason).toContain("opencode.json and opencode.jsonc");
  });

  it("leaves it to the person when the old config.json holds an entry", async () => {
    await m.file(
      ".config/opencode/config.json",
      JSON.stringify({ mcp: { metaphor: { type: "remote", url: "https://old.test" } } }),
    );
    const change = await planAgent("opencode", ADDRESS, m.host);
    if (change.kind !== "manual") throw new Error(change.kind);
    expect(change.reason).toContain("config.json");
  });

  it("writes beside a config.json that holds no entry", async () => {
    await m.file(".config/opencode/config.json", JSON.stringify({ theme: "x" }));
    expect(await planAgent("opencode", ADDRESS, m.host)).toMatchObject({
      kind: "file",
      path: join(m.home, ".config", "opencode", "opencode.json"),
    });
  });

  it("leaves it to the person when one of the files can't be read", async () => {
    await m.file(".config/opencode/opencode.json", "{}");
    await m.file(".config/opencode/opencode.jsonc", "{ not json");
    expect(await planAgent("opencode", ADDRESS, m.host)).toMatchObject({ kind: "manual" });
  });

  it("never writes under a relative XDG_CONFIG_HOME", async () => {
    await m.command("opencode");
    const host = { ...m.host, env: { ...m.host.env, XDG_CONFIG_HOME: ".config" } };
    const change = await inFolder(m.root, () => planAgent("opencode", ADDRESS, host));
    if (change.kind !== "manual") throw new Error(change.kind);
    expect(change.reason).toContain("XDG_CONFIG_HOME");
  });
});

describe("VS Code", () => {
  const copilot = () => join(m.home, ".copilot", "mcp-config.json");

  it("is found by its command or its own folder, not by Copilot's", async () => {
    await mkdir(join(m.home, ".copilot"));
    expect(await detectAgents(m.host)).toEqual([]);
    await mkdir(join(m.home, "Library", "Application Support", "Code"), { recursive: true });
    expect(await detectAgents(m.host)).toEqual(["vscode"]);
    const other = await machine("linux");
    try {
      await other.command("code-insiders");
      expect(await detectAgents(other.host)).toEqual(["vscode"]);
    } finally {
      await other.cleanup();
    }
  });

  it("adds an HTTP entry to Copilot's own mcp-config.json, which VS Code's Copilot reads", async () => {
    const change = await planAgent("vscode", ADDRESS, m.host);
    expect(change).toMatchObject({ kind: "file", path: copilot(), before: undefined });
    if (change.kind !== "file") return;
    expect(JSON.parse(change.after)).toEqual({
      mcpServers: { metaphor: { type: "http", url: ADDRESS, tools: ["*"] } },
    });
  });

  it("keeps the person's comments and servers, and does nothing the second time", async () => {
    const before =
      '{\n  // Copilot CLI\n  "mcpServers": { "gh": { "type": "local", "command": "gh" } }\n}\n';
    await m.file(".copilot/mcp-config.json", before);
    const change = await planAgent("vscode", ADDRESS, m.host);
    if (change.kind !== "file") throw new Error(change.kind);
    expect(change.after).toContain("// Copilot CLI");
    expect(change.after).toContain('"gh": { "type": "local", "command": "gh" }');
    await writeFile(copilot(), change.after);
    expect(await planAgent("vscode", ADDRESS, m.host)).toMatchObject({ kind: "same" });
  });

  it("follows COPILOT_HOME, and never writes under a relative one", async () => {
    const folder = join(m.root, "copilot");
    const host = { ...m.host, env: { ...m.host.env, COPILOT_HOME: folder } };
    expect(await planAgent("vscode", ADDRESS, host)).toMatchObject({
      kind: "file",
      path: join(folder, "mcp-config.json"),
    });
    const relative = { ...m.host, env: { ...m.host.env, COPILOT_HOME: "copilot" } };
    const change = await inFolder(m.root, () => planAgent("vscode", ADDRESS, relative));
    if (change.kind !== "manual") throw new Error(change.kind);
    expect(change.reason).toContain("COPILOT_HOME");
    expect(change.snippet).toContain(ADDRESS);
  });
});

describe("Windsurf", () => {
  it("is found by its command or its old folder", async () => {
    await mkdir(join(m.home, ".codeium", "windsurf"), { recursive: true });
    expect(await detectAgents(m.host)).toEqual(["windsurf"]);
  });

  it("adds a serverUrl entry to the file Cascade reads, not the old discovery one", async () => {
    await m.file(".codeium/windsurf/mcp_config.json", "{}");
    const change = await planAgent("windsurf", ADDRESS, m.host);
    expect(change).toMatchObject({
      kind: "file",
      path: join(m.home, ".config", "devin", "mcp_config.json"),
    });
    if (change.kind !== "file") return;
    expect(JSON.parse(change.after)).toEqual({ mcpServers: { metaphor: { serverUrl: ADDRESS } } });
  });

  it("follows XDG_CONFIG_HOME, and never writes under a relative one", async () => {
    const xdg = join(m.root, "xdg");
    expect(
      await planAgent("windsurf", ADDRESS, {
        ...m.host,
        env: { ...m.host.env, XDG_CONFIG_HOME: xdg },
      }),
    ).toMatchObject({ kind: "file", path: join(xdg, "devin", "mcp_config.json") });
    const relative = { ...m.host, env: { ...m.host.env, XDG_CONFIG_HOME: "xdg" } };
    const change = await inFolder(m.root, () => planAgent("windsurf", ADDRESS, relative));
    expect(change).toMatchObject({ kind: "manual" });
  });

  it("uses APPDATA on Windows, and asks for a hand without one", async () => {
    const win = await machine("win32");
    try {
      // On this test machine the Windows path is never there, so setup only reads and finds nothing.
      const appData = "C:\\Users\\dev\\AppData\\Roaming";
      const host = { ...win.host, env: { ...win.host.env, APPDATA: appData } };
      const change = await planAgent("windsurf", ADDRESS, host);
      expect(change).toMatchObject({
        kind: "file",
        path: join(appData, "devin", "mcp_config.json"),
      });
      const none = await planAgent("windsurf", ADDRESS, win.host);
      if (none.kind !== "manual") throw new Error(none.kind);
      expect(none.reason).toContain("APPDATA");
      const relative = { ...win.host, env: { ...win.host.env, APPDATA: "Roaming" } };
      expect(await planAgent("windsurf", ADDRESS, relative)).toMatchObject({ kind: "manual" });
    } finally {
      await win.cleanup();
    }
  });
});

describe("Gemini CLI", () => {
  it("is found by its command or its settings file, not the folder Google's other tools share", async () => {
    await mkdir(join(m.home, ".gemini", "antigravity"), { recursive: true });
    expect(await detectAgents(m.host)).toEqual([]);
    await m.file(".gemini/settings.json", "{}");
    expect(await detectAgents(m.host)).toEqual(["gemini"]);
  });

  it("adds an httpUrl entry, which Gemini CLI reads as streamable HTTP", async () => {
    await m.file(".gemini/settings.json", '{\n  // mine\n  "ui": { "theme": "GitHub" }\n}\n');
    const change = await planAgent("gemini", ADDRESS, m.host);
    if (change.kind !== "file") throw new Error(change.kind);
    expect(change.path).toBe(join(m.home, ".gemini", "settings.json"));
    expect(change.after).toContain("// mine");
    expect(change.after).toContain(`"httpUrl": "${ADDRESS}"`);
    expect(change.after).not.toContain('"url"');
  });

  it("follows GEMINI_CLI_HOME, and never writes under a relative one", async () => {
    const home = join(m.root, "gemini-home");
    const host = { ...m.host, env: { ...m.host.env, GEMINI_CLI_HOME: home } };
    expect(await planAgent("gemini", ADDRESS, host)).toMatchObject({
      kind: "file",
      path: join(home, ".gemini", "settings.json"),
    });
    const relative = { ...m.host, env: { ...m.host.env, GEMINI_CLI_HOME: "gemini-home" } };
    const change = await inFolder(m.root, () => planAgent("gemini", ADDRESS, relative));
    if (change.kind !== "manual") throw new Error(change.kind);
    expect(change.reason).toContain("GEMINI_CLI_HOME");
  });
});

/** Runs `work` with `folder` as the current folder. */
async function inFolder<T>(folder: string, work: () => Promise<T>): Promise<T> {
  const before = process.cwd();
  process.chdir(folder);
  try {
    return await work();
  } finally {
    process.chdir(before);
  }
}
