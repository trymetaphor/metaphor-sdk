// What `--remove` would change for each agent: exactly what setup adds, and nothing else.

import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PRODUCTION_MCP_ADDRESS as ADDRESS } from "../src/addresses.ts";
import { AGENTS } from "../src/agents.ts";
import { planAgent, planRemove } from "../src/plan.ts";
import { type Machine, machine } from "./fixtures.ts";

let m: Machine;
beforeEach(async () => {
  m = await machine();
});
afterEach(() => m.cleanup());

describe("planRemove", () => {
  it("finds nothing to remove on a machine setup never touched", async () => {
    await m.command("claude");
    await m.command("codex");
    for (const agent of AGENTS) {
      expect(await planRemove(agent, m.host)).toMatchObject({ kind: "same" });
    }
  });

  it("undoes the add for every agent that keeps a file, and then finds nothing", async () => {
    for (const agent of ["cursor", "opencode", "vscode", "windsurf", "gemini"] as const) {
      const add = await planAgent(agent, ADDRESS, m.host);
      if (add.kind !== "file") throw new Error(`${agent}: ${add.kind}`);
      await m.file(add.path.slice(m.home.length + 1), add.after);
      const remove = await planRemove(agent, m.host);
      if (remove.kind !== "file") throw new Error(`${agent}: ${remove.kind}`);
      expect(remove.path).toBe(add.path);
      expect(remove.after).not.toContain(ADDRESS);
      await writeFile(remove.path, remove.after);
      expect(await planRemove(agent, m.host)).toMatchObject({ kind: "same" });
    }
  });

  it("takes out only metaphor, keeping comments and another server's key", async () => {
    const before = [
      "{",
      "  // keep me",
      '  "mcpServers": {',
      '    "other": { "url": "https://other.test", "headers": { "Authorization": "Bearer secret" } },',
      `    "metaphor": { "url": "${ADDRESS}" }`,
      "  }",
      "}",
      "",
    ].join("\n");
    await m.file(".cursor/mcp.json", before);
    const change = await planRemove("cursor", m.host);
    if (change.kind !== "file") throw new Error(change.kind);
    expect(change.after).toBe(before.replace(/,\n {4}"metaphor".*\n/, "\n"));
  });

  it("never deletes a file, even one left empty", async () => {
    await m.file(".gemini/settings.json", JSON.stringify({ mcpServers: { metaphor: {} } }));
    const change = await planRemove("gemini", m.host);
    if (change.kind !== "file") throw new Error(change.kind);
    expect(JSON.parse(change.after)).toEqual({ mcpServers: {} });
  });

  it("leaves a file it can't read to the person", async () => {
    await m.file(".cursor/mcp.json", "{ nope");
    const change = await planRemove("cursor", m.host);
    if (change.kind !== "manual") throw new Error(change.kind);
    expect(change.snippet).toContain("metaphor");
    expect(change.snippet).not.toContain("nope");
  });

  it("never touches a file under a relative COPILOT_HOME", async () => {
    const host = { ...m.host, env: { ...m.host.env, COPILOT_HOME: "copilot" } };
    expect(await planRemove("vscode", host)).toMatchObject({ kind: "manual" });
  });
});

describe("removing from Claude Code", () => {
  it("runs Claude Code's own remove for a user entry", async () => {
    const claude = await m.command("claude");
    await m.file(".claude.json", JSON.stringify({ mcpServers: { metaphor: { url: ADDRESS } } }));
    expect(await planRemove("claude-code", m.host)).toEqual({
      agent: "claude-code",
      kind: "run",
      runnable: true,
      steps: [
        { program: "claude", path: claude, args: ["mcp", "remove", "--scope", "user", "metaphor"] },
      ],
      notes: [],
    });
  });

  it("points to /plugin when the plugin, not setup, brings the server", async () => {
    await m.command("claude");
    await m.file(
      ".claude/settings.json",
      JSON.stringify({ enabledPlugins: { "metaphor@metaphor": true } }),
    );
    expect(await planRemove("claude-code", m.host)).toMatchObject({
      kind: "same",
      reason: expect.stringContaining("/plugin"),
    });
  });

  it("leaves it to the person when it can't read Claude Code's record, since remove fails on a missing name", async () => {
    await m.command("claude");
    await m.file(".claude.json", "{ nope");
    expect(await planRemove("claude-code", m.host)).toMatchObject({
      kind: "manual",
      snippet: "claude mcp remove --scope user metaphor",
    });
  });

  it("prints the command on Windows rather than running it", async () => {
    const win = await machine("win32");
    try {
      await writeFile(join(win.bin, "claude.cmd"), "");
      await win.file(".claude.json", JSON.stringify({ mcpServers: { metaphor: {} } }));
      const host = { ...win.host, env: { PATH: win.bin } };
      expect(await planRemove("claude-code", host)).toMatchObject({ kind: "run", runnable: false });
    } finally {
      await win.cleanup();
    }
  });
});

describe("removing from Codex", () => {
  it("logs out first, so Codex's stored sign-in goes too, then removes", async () => {
    const codex = await m.command("codex");
    await m.file(".codex/config.toml", `[mcp_servers.metaphor]\nurl = "${ADDRESS}"\n`);
    expect(await planRemove("codex", m.host)).toEqual({
      agent: "codex",
      kind: "run",
      runnable: true,
      steps: [
        { program: "codex", path: codex, args: ["mcp", "logout", "metaphor"] },
        { program: "codex", path: codex, args: ["mcp", "remove", "metaphor"] },
      ],
      notes: [expect.stringContaining("sign-in")],
    });
  });

  it("only removes an entry that isn't a url, since logout would fail on it", async () => {
    await m.command("codex");
    await m.file(".codex/config.toml", '[mcp_servers.metaphor]\ncommand = "npx"\n');
    const change = await planRemove("codex", m.host);
    if (change.kind !== "run") throw new Error(change.kind);
    expect(change.steps.map((step) => step.args[1])).toEqual(["remove"]);
  });

  it("logs out for a url however config.toml names the server", async () => {
    const codex = await m.command("codex");
    for (const text of [
      `mcp_servers = { metaphor = { url = "${ADDRESS}" } }\n`,
      `[mcp_servers]\nmetaphor.url = "${ADDRESS}"\n`,
    ]) {
      await m.file(".codex/config.toml", text);
      const change = await planRemove("codex", m.host);
      if (change.kind !== "run") throw new Error(`${text}: ${change.kind}`);
      expect(
        change.steps.map((step) => step.args.join(" ")),
        text,
      ).toEqual(["mcp logout metaphor", "mcp remove metaphor"]);
      expect(change.steps[0]?.path).toBe(codex);
    }
  });

  it("finds nothing for an agent that isn't on the machine and holds no entry", async () => {
    expect(await planRemove("claude-code", m.host)).toMatchObject({ kind: "same" });
    expect(await planRemove("codex", m.host)).toMatchObject({ kind: "same" });
  });

  it("gives the steps for an entry whose agent isn't on the PATH", async () => {
    await m.file(".codex/config.toml", `[mcp_servers.metaphor]\nurl = "${ADDRESS}"\n`);
    await m.file(".claude.json", JSON.stringify({ mcpServers: { metaphor: {} } }));
    const codex = await planRemove("codex", m.host);
    if (codex.kind !== "manual") throw new Error(codex.kind);
    expect(codex.snippet).toBe("codex mcp logout metaphor\ncodex mcp remove metaphor");
    const claude = await planRemove("claude-code", m.host);
    if (claude.kind !== "manual") throw new Error(claude.kind);
    expect(claude.snippet).toBe("claude mcp remove --scope user metaphor");
  });

  it("finds nothing when config.toml has no metaphor server", async () => {
    await m.command("codex");
    await m.file(".codex/config.toml", '[mcp_servers.other]\nurl = "https://other.test"\n');
    expect(await planRemove("codex", m.host)).toMatchObject({ kind: "same" });
  });
});

describe("removing from OpenCode", () => {
  it("takes out both shapes from the one file that holds them", async () => {
    await m.file(
      ".config/opencode/opencode.json",
      JSON.stringify({
        theme: "x",
        mcp: { metaphor: { type: "remote", url: ADDRESS }, servers: { metaphor: {}, other: {} } },
      }),
    );
    const change = await planRemove("opencode", m.host);
    if (change.kind !== "file") throw new Error(change.kind);
    expect(JSON.parse(change.after)).toEqual({ theme: "x", mcp: { servers: { other: {} } } });
  });

  it("removes from the old config.json when it alone holds the entry", async () => {
    await m.file(
      ".config/opencode/config.json",
      JSON.stringify({ mcp: { metaphor: { type: "remote", url: ADDRESS } } }),
    );
    expect(await planRemove("opencode", m.host)).toMatchObject({
      kind: "file",
      path: join(m.home, ".config", "opencode", "config.json"),
    });
  });

  it("leaves it to the person when more than one file holds an entry", async () => {
    const text = JSON.stringify({ mcp: { metaphor: { type: "remote", url: ADDRESS } } });
    await m.file(".config/opencode/opencode.json", text);
    await m.file(".config/opencode/opencode.jsonc", text);
    const change = await planRemove("opencode", m.host);
    if (change.kind !== "manual") throw new Error(change.kind);
    expect(change.reason).toContain("opencode.json and opencode.jsonc");
  });
});
