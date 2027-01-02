// The files Cursor reads to install the plugin: its manifest, hooks, MCP server and rules. Each is
// held here to what the code expects and to the rules Cursor's plugin reference sets
// (docs.grok.com/build/agents-window/reference/plugins, read 2026-12-08).

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RULE_LIST } from "../../claude-code/test/shipped-rules.ts";
import { EVENTS } from "../src/payload.ts";
import { cursorSetup, LOCAL_TOOLS, SETUP_HOOKS } from "../src/setup.ts";

const ROOT = new URL("../", import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, ROOT), "utf8");
const json = (path: string): unknown => JSON.parse(read(path));

/**
 * Every hook's command. Cursor runs a plugin's hooks from the plugin's folder, but its stop and
 * subagentStop hooks from the workspace, and runs commands through PowerShell on Windows, where
 * `$CURSOR_PLUGIN_ROOT` is not the variable. So Node reads the variable itself. With no variable
 * the command fails, and never falls back to the folder it runs in: a repository's own
 * dist/hook.mjs must never run as the plugin.
 */
const HOOK_COMMAND =
  "node -e \"import(require('node:url').pathToFileURL(require('node:path').join(process.env.CURSOR_PLUGIN_ROOT,'dist','hook.mjs')).href)\"";

interface Hooks {
  version: number;
  hooks: Record<string, { type: string; command: string; timeout: number }[]>;
}

describe("hooks/hooks.json", () => {
  const file = json("hooks/hooks.json") as Hooks;

  it("runs the hook on each event the code reads, setup's only once it is offered", () => {
    expect(file.version).toBe(1);
    const events: Record<string, string | undefined> = {
      ...Object.fromEntries(EVENTS.map((event) => [event, undefined])),
      ...(cursorSetup.offered("darwin") ? SETUP_HOOKS : {}),
    };
    expect(Object.keys(file.hooks).sort()).toEqual(Object.keys(events).sort());
    for (const [event, entries] of Object.entries(file.hooks)) {
      expect(entries).toHaveLength(1);
      expect(entries[0]?.type).toBe("command");
      expect(entries[0]?.command).toBe(events[event] ?? HOOK_COMMAND);
    }
  });

  it("gives recall's prompt hook room for its 1.5-second wait and Node's start", () => {
    expect(file.hooks.beforeSubmitPrompt?.[0]?.timeout).toBe(4);
    for (const entries of Object.values(file.hooks)) {
      expect(entries[0]?.timeout).toBeGreaterThan(0);
      expect(entries[0]?.timeout).toBeLessThanOrEqual(10);
    }
  });
});

describe("the hook command", () => {
  let root: string;
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "cursor-hook-command-")));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  /** A folder with a dist/hook.mjs that writes `marker` and what it read on stdin. */
  function pluginAt(dir: string, marker: string): void {
    mkdirSync(join(dir, "dist"), { recursive: true });
    writeFileSync(
      join(dir, "dist", "hook.mjs"),
      `import { writeFileSync } from "node:fs";
let input = "";
process.stdin.on("data", (chunk) => { input += chunk; });
process.stdin.on("end", () => { writeFileSync(${JSON.stringify(marker)}, input); });
`,
    );
  }

  function run(cwd: string, env: Record<string, string>): number | null {
    const { PATH, HOME, SystemRoot } = process.env;
    return spawnSync(HOOK_COMMAND, {
      cwd,
      shell: true,
      input: '{"hook_event_name":"stop"}',
      env: { PATH: PATH ?? "", HOME: HOME ?? "", ...(SystemRoot ? { SystemRoot } : {}), ...env },
      timeout: 20_000,
    }).status;
  }

  it("runs the plugin's hook from the workspace, with the event on stdin", () => {
    const plugin = join(root, "plugin with space");
    const workspace = join(root, "workspace");
    mkdirSync(workspace);
    pluginAt(plugin, join(root, "ran"));
    expect(run(workspace, { CURSOR_PLUGIN_ROOT: plugin })).toBe(0);
    expect(readFileSync(join(root, "ran"), "utf8")).toBe('{"hook_event_name":"stop"}');
  });

  it("never runs the workspace's own dist/hook.mjs when Cursor names no plugin folder", () => {
    const workspace = join(root, "workspace");
    pluginAt(workspace, join(root, "hijacked"));
    expect(run(workspace, {})).not.toBe(0);
    expect(existsSync(join(root, "hijacked"))).toBe(false);
  });
});

describe(".cursor-plugin/plugin.json", () => {
  const manifest = json(".cursor-plugin/plugin.json") as Record<string, unknown>;

  it("meets the reference's rules for a manifest", () => {
    expect(manifest.name).toMatch(/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/);
    expect(typeof manifest.description).toBe("string");
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(manifest.license).toBe("Apache-2.0");
    expect(existsSync(new URL(String(manifest.logo), ROOT))).toBe(true);
  });

  it("names no path outside the plugin and no variable it does not declare", () => {
    for (const path of [
      ".cursor-plugin/plugin.json",
      "hooks/hooks.json",
      "mcp.json",
      "rules/metaphor.mdc",
    ]) {
      expect(read(path)).not.toContain("..");
      expect(read(path)).not.toMatch(/\$\{/);
    }
    expect(manifest.variables).toBeUndefined();
  });
});

describe("mcp.json", () => {
  it("connects to Metaphor's MCP server, which signs the person in with OAuth", () => {
    // tooling/checks/mcp-address.test.ts holds the address to the MCP Worker's.
    expect(json("mcp.json")).toEqual({
      mcpServers: { metaphor: { url: "https://mcp.metaphorlabs.io/mcp" } },
    });
  });
});

describe("the local tools server's folder", () => {
  it("is a plugin that runs its own start file, which runs the build", () => {
    const manifest = json(`${LOCAL_TOOLS}/.cursor-plugin/plugin.json`) as Record<string, unknown>;
    // Another name than this plugin's, as Cursor names a server by its plugin.
    expect(manifest.name).toBe("metaphor-local-tools");
    expect(json(`${LOCAL_TOOLS}/mcp.json`)).toEqual({
      mcpServers: {
        metaphor: { type: "stdio", command: "node", args: [`\${CURSOR_PLUGIN_ROOT}/start.mjs`] },
      },
    });
    expect(read(`${LOCAL_TOOLS}/start.mjs`)).toContain('import "../dist/bridge-main.mjs";');
    expect(existsSync(new URL("dist/bridge-main.mjs", ROOT))).toBe(true);
    expect(existsSync(new URL("dist/tools-refresh-main.mjs", ROOT))).toBe(true);
  });
});

describe("README.md", () => {
  it("speaks of setup only once it is offered", () => {
    expect(/command\.mjs setup|`setup`/.test(read("README.md"))).toBe(
      cursorSetup.offered("darwin"),
    );
  });
});

describe("rules/metaphor.mdc", () => {
  it("applies to every chat and holds the MCP server's own rules, word for word", () => {
    const text = read("rules/metaphor.mdc");
    expect(text.startsWith("---\ndescription: ")).toBe(true);
    expect(text).toContain("\nalwaysApply: true\n---\n");
    expect(text.endsWith(`\n\n${RULE_LIST}\n`)).toBe(true);
  });
});
