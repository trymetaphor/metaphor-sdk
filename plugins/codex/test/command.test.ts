import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CLAUDE_CODE,
  GrantStore,
  runCommand,
  usageOf,
  useHost,
} from "@metaphorlabs/claude-code-plugin/core";
import { wordsLast } from "@metaphorlabs/plugin-core/args";
import { afterEach, describe, expect, it } from "vitest";
import { CODEX } from "../src/host.ts";

let dataDir: string | undefined;

afterEach(() => {
  if (dataDir !== undefined) rmSync(dataDir, { recursive: true, force: true });
  useHost(CLAUDE_CODE);
});

describe("Codex's capture controls", () => {
  it("name the command a person runs in Codex, never Claude Code's", async () => {
    useHost(CODEX);
    dataDir = mkdtempSync(join(tmpdir(), "codex-command-"));
    const text = await runCommand(["nonsense"], {
      dataDir,
      session: undefined,
      store: new GrantStore(dataDir),
    });
    expect(text).toBe(usageOf(CODEX.command));
    expect(text).not.toContain("/metaphor:capture");
  });

  it.each([["status"], ["on"], ["forget-session"]])(
    "say Codex, never Claude, for %s",
    async (word) => {
      useHost(CODEX);
      dataDir = mkdtempSync(join(tmpdir(), "codex-command-"));
      const text = await runCommand([word], {
        dataDir,
        session: undefined,
        store: new GrantStore(dataDir),
      });
      expect(text).not.toMatch(/Claude/);
    },
  );

  it("names Codex in what capture keeps and in a session to forget", async () => {
    useHost(CODEX);
    dataDir = mkdtempSync(join(tmpdir(), "codex-command-"));
    const context = { dataDir, session: undefined, store: new GrantStore(dataDir) };
    expect(await runCommand(["on"], context)).toContain("what you and Codex say");
    expect(await runCommand(["forget-session"], context)).toBe(
      "No session to forget: run this inside a Codex session.",
    );
  });
});

describe("the words a person types in a terminal", () => {
  it("are read before or after the flags, with or without --", () => {
    expect(wordsLast(["on", "--data", "/d"])).toEqual(["--data", "/d", "--", "on"]);
    expect(wordsLast(["--data", "/d", "forget-session", "s1"])).toEqual([
      "--data",
      "/d",
      "--",
      "forget-session",
      "s1",
    ]);
    expect(wordsLast(["--data", "/d", "--", "off"])).toEqual(["--data", "/d", "--", "off"]);
    expect(wordsLast(["status", "--session", "s1"])).toEqual(["--session", "s1", "--", "status"]);
  });

  it("keep a trailing flag with no value as a word, so it never names the data folder", () => {
    expect(wordsLast(["on", "--data"])).toEqual(["--", "on", "--data"]);
  });
});
