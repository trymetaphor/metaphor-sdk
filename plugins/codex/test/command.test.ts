import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CLAUDE_CODE,
  exitCodeOf,
  GrantStore,
  runCommand,
  usageOf,
  useHost,
} from "@metaphorlabs/claude-code-plugin/core";
import { wordsLast } from "@metaphorlabs/plugin-core/args";
import { afterEach, describe, expect, it } from "vitest";
import { fakeServer } from "../../claude-code/test/fake-server.ts";
import { STUCK, stuckStore } from "../../claude-code/test/stuck-keychain.ts";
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
    expect(text).toContain(usageOf(CODEX.command));
    expect(exitCodeOf(text)).toBe(1);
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

  it.each([[["off"]], [["off", "now"]], [["OFF."]]])("turn capture off for %j", async (words) => {
    useHost(CODEX);
    dataDir = mkdtempSync(join(tmpdir(), "codex-command-"));
    const file = join(dataDir, "capture.json");
    writeFileSync(file, '{"on":true}');
    // Never the keychain: a working off deletes the sign-in it finds.
    const store = new GrantStore(dataDir, { system: undefined });
    const text = await runCommand(words, { dataDir, session: undefined, store });
    expect(text).toContain("Automatic capture is off.");
    expect(JSON.parse(readFileSync(file, "utf8")).on).toBe(false);
  });

  it.each([
    [["recall", "off"]],
    [["turn", "recall", "off"]],
    [["recall", "off,", "capture", "off"]],
    [["off", "so", "you", "never", "recall", "this"]],
    [
      [
        "turn",
        "it",
        "off,",
        "I",
        "don't",
        "want",
        "my",
        "agents",
        "to",
        "recall",
        "any",
        "of",
        "this",
      ],
    ],
  ])(
    "turn capture off for an off that names recall, which Codex doesn't have, for %j",
    async (words) => {
      useHost(CODEX);
      dataDir = mkdtempSync(join(tmpdir(), "codex-command-"));
      const file = join(dataDir, "capture.json");
      writeFileSync(file, '{"on":true}');
      const store = new GrantStore(dataDir, { system: undefined });
      const text = await runCommand(words, { dataDir, session: undefined, store });
      expect(text).toContain("Automatic capture is off.");
      expect(text).toContain("Codex has no recall to turn off.");
      expect(text).toContain("so it turned off capture.");
      expect(exitCodeOf(text)).toBe(0);
      expect(JSON.parse(readFileSync(file, "utf8")).on).toBe(false);
    },
  );

  it.each([
    [["stop"]],
    [["disable"]],
    [["opt", "out"]],
    [["opt", "me", "out"]],
    [["opting-out"]],
    [["capture-off"]],
    [["turned-off"]],
    [["is", "capture", "off?"]],
  ])("turn capture off for %j, and say how to turn it back on", async (words) => {
    useHost(CODEX);
    dataDir = mkdtempSync(join(tmpdir(), "codex-command-"));
    const file = join(dataDir, "capture.json");
    writeFileSync(file, '{"on":true}');
    const store = new GrantStore(dataDir, { system: undefined });
    const text = await runCommand(words, { dataDir, session: undefined, store });
    expect(text).toContain("Automatic capture is off.");
    expect(text).toContain(`To turn capture back on, run ${CODEX.command} allow.`);
    expect(text).not.toContain("recall");
    expect(JSON.parse(readFileSync(file, "utf8")).on).toBe(false);
  });

  it.each([[["start"]], [["enable"]], [["turn", "on"]], [["$1", "on"]]])(
    "turn nothing on for %j",
    async (words) => {
      useHost(CODEX);
      dataDir = mkdtempSync(join(tmpdir(), "codex-command-"));
      const store = new GrantStore(dataDir, { system: undefined });
      const text = await runCommand(words, { dataDir, session: undefined, store });
      expect(text).toContain("so nothing changed. Automatic capture is off.");
      expect(exitCodeOf(text)).toBe(1);
      expect(existsSync(join(dataDir, "capture.json"))).toBe(false);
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

describe("an off whose sign-in the keychain keeps", () => {
  it.each(STUCK)("never says capture is signed out: %s", async (fault) => {
    useHost(CODEX);
    dataDir = mkdtempSync(join(tmpdir(), "codex-command-"));
    const server = await fakeServer();
    try {
      const store = await stuckStore(dataDir, "capture", fault, server.origin);
      const said = await runCommand(["off"], { dataDir, session: undefined, store });
      expect(said).toContain("so the sign-in couldn't be deleted.");
      expect(said).not.toMatch(/signed out|deleted here/);
      expect(store.ended()).toBe(true);
    } finally {
      await server.close();
    }
  });
});
