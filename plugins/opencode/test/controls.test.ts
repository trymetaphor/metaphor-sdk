// The controls a person runs in a terminal (src/controls.ts): capture's and recall's, under
// OpenCode's name and in the folder the plugin uses inside OpenCode.

import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLAUDE_CODE, GrantStore, host, useHost } from "@metaphoriclabs/claude-code-plugin/core";
import { pluginDataDir } from "@metaphoriclabs/cursor-plugin/data-dir";
import { recallOn } from "@metaphoriclabs/cursor-plugin/recall";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { commandOutput } from "../src/controls.ts";
import { OPENCODE } from "../src/host.ts";

let root: string;
let dataDir: string;
let env: Record<string, string>;

const fileStore = (dir: string, slot: "capture" | "recall") =>
  slot === "recall"
    ? new GrantStore(dir, { system: undefined, slot: "recall" })
    : new GrantStore(dir, { system: undefined });

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "opencode-controls-")));
  env = { XDG_DATA_HOME: join(root, "data") };
  dataDir = pluginDataDir("opencode", env, "linux", root) as string;
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  useHost(CLAUDE_CODE);
});

const controls = (...argv: string[]) =>
  commandOutput(argv, env, { home: root, platform: "linux", storeOf: fileStore });

describe("the controls", () => {
  it("speak as OpenCode's, and name OpenCode's own command", async () => {
    const help = await controls("help");
    expect(host()).toBe(OPENCODE);
    expect(help).toContain(OPENCODE.command);
    expect(help).toContain(`${OPENCODE.command} recall`);
    for (const words of [["status"], ["on"], ["recall"], ["recall", "on"], ["nonsense"]]) {
      expect(await controls(...words)).not.toMatch(/Claude|Cursor|\/metaphor:capture/);
    }
  });

  it("keep their state in the folder the plugin uses inside OpenCode, never Claude Code's", async () => {
    env.CLAUDE_PLUGIN_DATA = join(root, "claude-code");
    await controls("off");
    expect(existsSync(join(root, "claude-code"))).toBe(false);
    expect(readdirSync(dataDir)).toContain("capture.json");
  });

  it("leave recall off until the person allows it", async () => {
    const said = await controls("recall", "on");
    expect(said).toContain("about 400 tokens");
    expect(said).toContain("allow");
    expect(recallOn(dataDir)).toBe(false);
  });

  it("say so where there is no safe data folder", async () => {
    const said = await commandOutput(["status"], {}, { home: "relative", platform: "linux" });
    expect(said).toBe("Metaphor couldn't find its data folder.");
  });

  it("print a fixed line, never an error's own words", async () => {
    const broken = await commandOutput(["status"], env, {
      home: root,
      platform: "linux",
      storeOf: () => {
        throw new Error("/Users/someone/secret-path");
      },
    });
    expect(broken).toBe(
      `Metaphor failed. Run ${OPENCODE.command} status to see where capture stands.`,
    );
  });
});
